import { cloneNet, nextId } from './normalize';
import { cellKey, type NetCell, type NetEffect, type NetGrade, type NetMesh, type NetRegion } from './types';

/* ═══════════ Regions ═══════════
 * A region is a named set of cells. Cells are addressed by stable ids ("<rowId>|<colId>"), so a region keeps its cells through any
 * topology edit, and its outline is always the curved edges of those cells (it follows the geometry, never an approximation).
 */

export const REGION_COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#fcc419', '#cc5de8', '#ff922b', '#22b8cf', '#f06595'] as const;

export function cellIndex(net: NetMesh, key: string): { i: number; j: number } | null {
  const p = key.indexOf('|');
  if (p < 0) return null;
  const i = net.rows.indexOf(key.slice(0, p)), j = net.cols.indexOf(key.slice(p + 1));
  return i < 0 || j < 0 || i >= net.rows.length - 1 || j >= net.cols.length - 1 ? null : { i, j };
}
export const cellKeyAt = (net: NetMesh, i: number, j: number) => cellKey(net.rows[i], net.cols[j]);
export function allCellKeys(net: NetMesh): string[] {
  const out: string[] = [];
  for (let i = 0; i < net.rows.length - 1; i++) for (let j = 0; j < net.cols.length - 1; j++) out.push(cellKeyAt(net, i, j));
  return out;
}
/** All cells in the inclusive rectangle of cell indices. */
export function cellsInRect(net: NetMesh, i0: number, j0: number, i1: number, j1: number): string[] {
  const out: string[] = [];
  for (let i = Math.max(0, Math.min(i0, i1)); i <= Math.min(net.rows.length - 2, Math.max(i0, i1)); i++)
    for (let j = Math.max(0, Math.min(j0, j1)); j <= Math.min(net.cols.length - 2, Math.max(j0, j1)); j++) out.push(cellKeyAt(net, i, j));
  return out;
}

export function createRegion(net: NetMesh, cells: string[], name?: string): { net: NetMesh; id: string } {
  const n = cloneNet(net), id = nextId(n, 'g');
  const valid = new Set(allCellKeys(n));
  n.regions.push({
    id, name: name ?? `Region ${n.regions.length + 1}`, color: REGION_COLORS[n.regions.length % REGION_COLORS.length],
    cells: Array.from(new Set(cells.filter(c => valid.has(c)))), visible: true, opacity: 1, feather: 0, expand: 0, adjust: {}, effects: [],
  });
  return { net: n, id };
}

export function updateRegion(net: NetMesh, id: string, patch: Partial<Omit<NetRegion, 'id'>>): NetMesh {
  const n = cloneNet(net), g = n.regions.find(x => x.id === id);
  if (g) Object.assign(g, patch);
  return n;
}
export function setRegionAdjust(net: NetMesh, id: string, patch: NetGrade): NetMesh {
  const n = cloneNet(net), g = n.regions.find(x => x.id === id);
  if (!g) return n;
  const next: NetGrade = { ...g.adjust, ...patch };
  for (const k of Object.keys(next) as (keyof NetGrade)[]) if (next[k] === undefined) delete next[k];
  g.adjust = next;
  return n;
}
export function deleteRegion(net: NetMesh, id: string): NetMesh {
  const n = cloneNet(net);
  n.regions = n.regions.filter(g => g.id !== id);
  for (const d of n.deform) if (d.mask === id) d.mask = null;
  return n;
}
export function duplicateRegion(net: NetMesh, id: string): { net: NetMesh; id: string } {
  const n = cloneNet(net), src = n.regions.find(g => g.id === id), nid = nextId(n, 'g');
  if (src) n.regions.push({ ...JSON.parse(JSON.stringify(src)), id: nid, name: `${src.name} copy` });
  return { net: n, id: nid };
}
export function addCellsToRegion(net: NetMesh, id: string, cells: string[]): NetMesh {
  const n = cloneNet(net), g = n.regions.find(x => x.id === id), valid = new Set(allCellKeys(n));
  if (g) g.cells = Array.from(new Set([...g.cells, ...cells.filter(c => valid.has(c))]));
  return n;
}
export function removeCellsFromRegion(net: NetMesh, id: string, cells: string[]): NetMesh {
  const n = cloneNet(net), g = n.regions.find(x => x.id === id), drop = new Set(cells);
  if (g) g.cells = g.cells.filter(c => !drop.has(c));
  return n;
}
export const regionsOfCell = (net: NetMesh, key: string) => net.regions.filter(g => g.cells.includes(key));

/* ───────── per-cell overrides ───────── */
export function setCellGrade(net: NetMesh, keys: string[], patch: NetGrade): NetMesh {
  const n = cloneNet(net), valid = new Set(allCellKeys(n));
  for (const k of keys) {
    if (!valid.has(k)) continue;
    const next = { ...(n.cells?.[k] ?? {}), ...patch };
    for (const f of Object.keys(next) as (keyof typeof next)[]) if (next[f] === undefined) delete next[f];
    if (Object.keys(next).length) (n.cells ??= {})[k] = next; else if (n.cells) delete n.cells[k];
  }
  if (n.cells && !Object.keys(n.cells).length) delete n.cells;
  return n;
}
/** Replaces the local effect stack of the given cells (an empty list clears it). */
export function setCellEffects(net: NetMesh, keys: string[], effects: readonly NetEffect[]): NetMesh {
  const n = cloneNet(net), valid = new Set(allCellKeys(n));
  for (const k of keys) {
    if (!valid.has(k)) continue;
    const next: NetCell = { ...(n.cells?.[k] ?? {}) };
    if (effects.length) next.effects = effects.map(e => ({ ...e, params: { ...e.params } })); else delete next.effects;
    if (Object.keys(next).length) (n.cells ??= {})[k] = next; else if (n.cells) delete n.cells[k];
  }
  if (n.cells && !Object.keys(n.cells).length) delete n.cells;
  return n;
}
export function resetCells(net: NetMesh, keys: string[]): NetMesh {
  const n = cloneNet(net);
  if (n.cells) { for (const k of keys) delete n.cells[k]; if (!Object.keys(n.cells).length) delete n.cells; }
  return n;
}

/* ───────── runtime weights (used by the renderer) ───────── */

export interface RegionRuntime {
  region: NetRegion; cells: Set<string>;
  /** 1 on every node touching a region cell (the feather grows outward by one cell) */
  grown: Float32Array;
  /** share of the cells around a node that belong to the region (a continuous mask that never leaves the region) */
  fraction: Float32Array;
}

export function buildRegionRuntime(net: NetMesh): Map<string, RegionRuntime> {
  const nr = net.rows.length, nc = net.cols.length, out = new Map<string, RegionRuntime>();
  for (const region of net.regions) {
    const cells = new Set(region.cells), grown = new Float32Array(nr * nc), fraction = new Float32Array(nr * nc), count = new Uint8Array(nr * nc);
    for (let i = 0; i < nr - 1; i++) for (let j = 0; j < nc - 1; j++) {
      const inside = cells.has(cellKey(net.rows[i], net.cols[j]));
      for (const [a, b] of [[i, j], [i, j + 1], [i + 1, j], [i + 1, j + 1]] as const) {
        const k = a * nc + b; count[k]++;
        if (inside) { grown[k] = 1; fraction[k]++; }
      }
    }
    for (let k = 0; k < fraction.length; k++) fraction[k] = count[k] ? fraction[k] / count[k] : 0;
    out.set(region.id, { region, cells, grown, fraction });
  }
  return out;
}
