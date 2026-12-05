import { useMemo } from 'react';
import { newLayer, type GradientLayer } from '../../engine/model';
import type { StudioStore } from '../../engine/store';
import { alignNodes, allNodeKeys, colKeys, copyNodeSettings, distributeNodes, moveNodes, nodeKeysOfCell, patchNodes, pasteNodeSettings, rowKeys, type AlignMode } from '../../net/edit';
import { resetHandles, retractHandles, setNodeMode } from '../../net/handles';
import { indexOfKey } from '../../net/grid';
import { NET_LIMITS } from '../../net/normalize';
import { buildNetPreset, presetById } from '../../net/presets';
import { cellIndex, createRegion } from '../../net/regions';
import { adaptiveSubdivide, createNet, evenSpacing, insertCol, insertRow, removeCol, removeRow, subdivideAll, subdivideCell } from '../../net/topology';
import { cellKey, HANDLE_MODE_INFO, nodeKey, type HandleMode, type NetMesh } from '../../net/types';
import { useStudio } from '../studioContext';
import { makeNetEditor, useNetUi, type NetUi } from './netUi';

/* Every operation the grid editor offers, written once and shared by the stage (keyboard, context menu, gestures) and the panels.
 * Each one is a single undo step. Operations that cannot run say why (a toast) instead of silently doing nothing. */

export const DEFAULT_PRESET = 'smooth-aurora';

/** A fresh grid-mesh layer carrying `net`. It is an ordinary layer (type 'linear' placeholder), like the halftone layers. */
export function makeNetLayer(net: NetMesh, name = 'Grid Mesh'): GradientLayer {
  return newLayer('linear', { name, net });
}

export function makeNetActions(store: StudioStore, ui: NetUi, announce: (m: string) => void) {
  const editor = makeNetEditor(store);
  const netNow = () => editor.layer()?.net ?? null;
  const sel = () => [...ui.get().nodes];
  const say = (m: string) => announce(m);
  const needSel = (what = 'nodes') => { const s = sel(); if (!s.length) say(`Select ${what} first`); return s; };

  /** Adds a new grid-mesh layer on top of the stack and selects it. `hide` lists layers to hide (conversion keeps the source untouched). */
  const addNetLayer = (net: NetMesh, name?: string, o: { hide?: string[]; above?: string } = {}) => {
    const layer = makeNetLayer(net, name ?? net.name ?? 'Grid Mesh');
    store.update(p => {
      const at = o.above ? Math.max(0, p.layers.findIndex(l => l.id === o.above)) : 0;
      const layers = p.layers.map(l => (o.hide?.includes(l.id) ? { ...l, visible: false } : l));
      layers.splice(at, 0, layer);
      return { ...p, layers };
    });
    store.select(layer.id);
    ui.clearSelection();
    return layer;
  };

  const ensureLayer = (): GradientLayer | null => {
    const existing = editor.layer();
    if (existing) return existing;
    return addNetLayer(buildNetPreset(presetById(DEFAULT_PRESET), 1), 'Smooth Aurora');
  };

  /** keeps the selection valid after a topology change: nodes are addressed by row / column ids, so only removed ones disappear */
  const pruneSelection = () => {
    const net = netNow(); if (!net) return;
    const s = ui.get(), keep = [...s.nodes].filter(k => net.nodes[k]);
    ui.set({ nodes: new Set(keep), primary: s.primary && net.nodes[s.primary] ? s.primary : keep[keep.length - 1] ?? null, cells: new Set([...s.cells].filter(k => cellIndex(net, k))) });
  };

  const insertLine = (axis: 'row' | 'col', index: number, t = 0.5, select = true) => {
    const net = netNow(); if (!net) return;
    if ((axis === 'row' ? net.rows : net.cols).length >= NET_LIMITS.maxLines) { say(`A grid can have at most ${NET_LIMITS.maxLines} ${axis}s`); return; }
    editor.edit((n, f) => (axis === 'row' ? insertRow(n, f, index, t) : insertCol(n, f, index, t)));
    const after = netNow();
    if (select && after && after !== net) ui.selectNodes(axis === 'row' ? rowKeys(after, index + 1) : colKeys(after, index + 1));
  };

  /** cells the user has picked, or every cell whose four corner nodes are selected */
  const cellsOfSelection = (): string[] => {
    const n = netNow(); if (!n) return [];
    const { cells, nodes } = ui.get(), out = new Set(cells);
    for (let i = 0; i < n.rows.length - 1; i++) for (let j = 0; j < n.cols.length - 1; j++) if (nodeKeysOfCell(n, i, j).every(k => nodes.has(k))) out.add(cellKey(n.rows[i], n.cols[j]));
    return [...out];
  };

  const deleteLine = (axis: 'row' | 'col', index: number) => {
    const net = netNow(); if (!net) return;
    if ((axis === 'row' ? net.rows : net.cols).length <= NET_LIMITS.minLines) { say(`A grid needs at least ${NET_LIMITS.minLines} ${axis}s`); return; }
    let error = 0;
    editor.edit((n, f) => { const r = axis === 'row' ? removeRow(n, f, index) : removeCol(n, f, index); error = r.error; return r.net; });
    pruneSelection();
    say(error > 1.5 ? `${axis === 'row' ? 'Row' : 'Column'} removed — neighbouring curves re-fitted (≈${Math.round(error)} px shape change)` : `${axis === 'row' ? 'Row' : 'Column'} removed — the surface keeps its shape`);
  };

  const indicesOf = (keys: string[]) => {
    const net = netNow(); const rows = new Set<number>(), cols = new Set<number>();
    if (net) for (const k of keys) { const a = indexOfKey(net, k); if (a) { rows.add(a.r); cols.add(a.c); } }
    return { rows: [...rows].sort((a, b) => a - b), cols: [...cols].sort((a, b) => a - b) };
  };

  return {
    editor, addNetLayer, ensureLayer, insertLine, deleteLine, pruneSelection, indicesOf, netNow,
    /** keyboard / button: remove the row or column the selection lies on */
    deleteSelectedLine() {
      const { rows, cols } = indicesOf(sel());
      if (!rows.length) { say('Select a node, then delete its row or column'); return; }
      if (rows.length === 1 && cols.length > 1) deleteLine('row', rows[0]);
      else if (cols.length === 1 && rows.length > 1) deleteLine('col', cols[0]);
      else if (rows.length === 1 && cols.length === 1) say('Use “Delete row” or “Delete column” from the Mesh tab or the right-click menu');
      else say('Select the nodes of one row or one column to delete it');
    },
    subdivide() { const n = netNow(); if (!n) return; if (n.rows.length * 2 - 1 > NET_LIMITS.maxLines || n.cols.length * 2 - 1 > NET_LIMITS.maxLines) { say('Subdividing again would exceed the maximum grid size'); return; } editor.edit((m, f) => subdivideAll(m, f)); ui.clearSelection(); say('Grid subdivided — the surface looks the same'); },
    subdivideCellAt(i: number, j: number) { const n = netNow(); if (!n) return; if (n.rows.length >= NET_LIMITS.maxLines || n.cols.length >= NET_LIMITS.maxLines) { say('The grid is at its maximum size'); return; } editor.edit((m, f) => subdivideCell(m, f, i, j)); ui.clearSelection(); },
    adaptive(threshold = 0.12) { const before = netNow(); editor.edit((m, f) => adaptiveSubdivide(m, f, threshold)); const after = netNow(); say(after && before && after.rows.length + after.cols.length > before.rows.length + before.cols.length ? `Added ${after.rows.length + after.cols.length - before.rows.length - before.cols.length} line(s) where colours change fastest` : 'No fast colour changes found at this threshold'); },
    evenSpacing(axis: 'both' | 'rows' | 'cols' = 'both') { editor.edit(m => evenSpacing(m, axis)); },
    selectRow(i: number) { const n = netNow(); if (n) ui.selectNodes(rowKeys(n, i)); },
    selectCol(j: number) { const n = netNow(); if (n) ui.selectNodes(colKeys(n, j)); },
    selectAll() { const n = netNow(); if (n) ui.selectNodes(allNodeKeys(n)); },
    invertSelection() { const n = netNow(); if (!n) return; const cur = ui.get().nodes; ui.selectNodes(allNodeKeys(n).filter(k => !cur.has(k))); },
    selectBorder() { const n = netNow(); if (!n) return; ui.selectNodes(allNodeKeys(n).filter(k => { const a = indexOfKey(n, k)!; return a.r === 0 || a.c === 0 || a.r === n.rows.length - 1 || a.c === n.cols.length - 1; })); },
    nudge(dx: number, dy: number) {
      const keys = needSel(); if (!keys.length) return;
      editor.edit(n => moveNodes(n, keys, dx, dy), { coalesce: 'net-nudge' });
    },
    setMode(mode: HandleMode) {
      const keys = needSel(); if (!keys.length) return;
      editor.edit((n, f) => setNodeMode(n, f, keys, mode));
      say(`Handles: ${HANDLE_MODE_INFO[mode].label}`);
    },
    resetHandlesOfSelection() { const keys = needSel(); if (keys.length) editor.edit(n => resetHandles(n, keys)); },
    retractSelection() { const keys = needSel(); if (keys.length) editor.edit((n, f) => retractHandles(n, f, keys)); },
    setLocked(locked: boolean, keys = sel()) { if (!keys.length) { say('Select nodes first'); return; } editor.edit(n => patchNodes(n, keys, { locked })); },
    setHidden(hidden: boolean, keys = sel()) { if (!keys.length) { say('Select nodes first'); return; } editor.edit(n => patchNodes(n, keys, { hidden })); if (hidden) ui.set(s => ({ nodes: new Set([...s.nodes].filter(k => !keys.includes(k))) })); },
    showAllNodes() { const n = netNow(); if (!n) return; editor.edit(m => patchNodes(m, allNodeKeys(m), { hidden: false })); },
    copySettings() { const n = netNow(), key = ui.get().primary ?? sel()[0]; const clip = n && key ? copyNodeSettings(n, key) : null; if (!clip) { say('Select a node to copy from'); return; } ui.set({ clip }); say('Node settings copied'); },
    pasteSettings(groups?: Parameters<typeof pasteNodeSettings>[3]) { const { clip } = ui.get(), keys = needSel(); if (!clip) { say('Copy a node’s settings first'); return; } if (keys.length) editor.edit(n => pasteNodeSettings(n, keys, clip, groups)); },
    align(how: AlignMode) { const keys = sel(); if (keys.length < 2) { say('Select two or more nodes to align'); return; } editor.edit(n => alignNodes(n, keys, how)); },
    distribute(axis: 'x' | 'y') { const keys = sel(); if (keys.length < 3) { say('Select three or more nodes to distribute'); return; } editor.edit(n => distributeNodes(n, keys, axis)); },
    cellsOfSelection,
    createRegionFromSelection(name?: string) {
      const cells = cellsOfSelection();
      if (!cells.length) { say('Select cells (click inside a cell) or a block of nodes first'); return null; }
      let id: string | null = null;
      editor.edit(n => { const r = createRegion(n, cells, name); id = r.id; return r.net; });
      ui.set({ region: id, tab: 'regions' });
      return id;
    },
    newBlank(rows = 4, cols = 4) { addNetLayer(createNet({ rows, cols, margin: 6, colors: ['#7c5cff', '#22d3ee', '#ff7ad9', '#fcd34d'], seed: 1, name: 'Grid Mesh' }), 'Grid Mesh'); },
    nodeKey,
  };
}
export type NetActions = ReturnType<typeof makeNetActions>;

export function useNetActions(): NetActions {
  const { store, announce } = useStudio();
  const ui = useNetUi();
  return useMemo(() => makeNetActions(store, ui, announce), [store, ui, announce]);
}
