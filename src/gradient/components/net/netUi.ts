import { createContext, useContext, useRef, useSyncExternalStore } from 'react';
import type { GradientLayer, GradientProject } from '../../engine/model';
import type { StudioStore } from '../../engine/store';
import { usesNet } from '../../net/bridge';
import type { NodeClipboard } from '../../net/edit';
import type { Frame, NetMesh } from '../../net/types';

/* Grid-editor UI state. It is deliberately NOT part of the project (selection, tool and view options are not history and not saved);
 * the mesh itself always goes through the studio store so undo / redo, persistence and export see every change. */

export type NetTab = 'mesh' | 'node' | 'color' | 'surface' | 'depth' | 'regions' | 'deform' | 'animation' | 'presets' | 'convert' | 'fx' | 'shader';
export const NET_TABS: { id: NetTab; label: string }[] = [
  { id: 'presets', label: 'Presets' }, { id: 'mesh', label: 'Mesh' }, { id: 'node', label: 'Node' }, { id: 'color', label: 'Color' }, { id: 'surface', label: 'Surface' }, { id: 'depth', label: 'Fold & Depth' },
  { id: 'regions', label: 'Regions' }, { id: 'deform', label: 'Deform' }, { id: 'animation', label: 'Animation' }, { id: 'fx', label: 'Effects' }, { id: 'shader', label: 'Shader' }, { id: 'convert', label: 'Convert' },
];

export interface NetUiState {
  /** the grid editor replaces the main preview */
  grid: boolean;
  nodes: ReadonlySet<string>;
  /** the node whose handles the inspector edits (last clicked) */
  primary: string | null;
  cells: ReadonlySet<string>;
  /** "h:<rowId>:<colId>" or "v:<rowId>:<colId>" */
  edge: string | null;
  region: string | null;
  tool: 'select' | 'hand';
  /** touch: one finger drags a selection box instead of panning */
  box: boolean;
  tab: NetTab;
  showNet: boolean; showHandles: 'selected' | 'all' | 'none'; showCells: boolean; showRegions: boolean; solo: boolean;
  snapGrid: boolean; snapStep: number; snapNodes: boolean;
  /** a dragged node / handle glides after the pointer instead of jumping to it (off by default when the system asks for reduced motion) */
  smoothDrag: boolean;
  clip: NodeClipboard | null;
  /** favourite preset ids (saved in the browser) */
  favorites: readonly string[];
}

const EMPTY: ReadonlySet<string> = new Set();
export const FAV_KEY = 'shapeforge.net.favorites';
export const CUSTOM_KEY = 'shapeforge.net.custom';

export function readStored<T>(key: string, fallback: T): T {
  try { const raw = window.localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; }
}
/** false when the browser refuses (private mode, quota): favourites and saved presets then last for the session only. */
export function writeStored(key: string, value: unknown): boolean {
  try { window.localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export function createNetUi() {
  let state: NetUiState = {
    grid: false, nodes: EMPTY, primary: null, cells: EMPTY, edge: null, region: null, tool: 'select', box: false, tab: 'presets',
    showNet: true, showHandles: 'selected', showCells: true, showRegions: true, solo: false,
    snapGrid: false, snapStep: 5, snapNodes: true, clip: null,
    smoothDrag: typeof window === 'undefined' || !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    favorites: typeof window === 'undefined' ? [] : readStored<string[]>(FAV_KEY, []),
  };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<NetUiState> | ((s: NetUiState) => Partial<NetUiState>)) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      listeners.forEach(l => l());
    },
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
    /** clears every selection kind and optionally selects nodes */
    selectNodes(keys: Iterable<string>, primary?: string | null) {
      const nodes = new Set(keys);
      state = { ...state, nodes, primary: primary === undefined ? [...nodes].pop() ?? null : primary, cells: EMPTY, edge: null };
      listeners.forEach(l => l());
    },
    clearSelection() { state = { ...state, nodes: EMPTY, primary: null, cells: EMPTY, edge: null }; listeners.forEach(l => l()); },
  };
}
export type NetUi = ReturnType<typeof createNetUi>;

export const NetUiCtx = createContext<NetUi | null>(null);
export function useNetUi(): NetUi {
  const ui = useContext(NetUiCtx);
  if (!ui) throw new Error('Grid editor controls must be rendered inside Gradient Studio.');
  return ui;
}
/** Optional access for components that only link to the grid editor (the layer panel). */
export const useMaybeNetUi = () => useContext(NetUiCtx);

export function useNetUiState<T>(ui: NetUi, selector: (s: NetUiState) => T): T {
  const cache = useRef<{ v: T } | null>(null);
  const get = () => {
    const next = selector(ui.get());
    if (cache.current && Object.is(cache.current.v, next)) return cache.current.v;
    cache.current = { v: next };
    return next;
  };
  return useSyncExternalStore(ui.subscribe, get, get);
}

/** The net layer the grid editor works on: the selected layer if it is a grid mesh, else the top visible one. */
export function activeNetLayer(project: GradientProject, layerId: string | null): GradientLayer | null {
  const picked = project.layers.find(l => l.id === layerId);
  if (picked && usesNet(picked)) return picked;
  return project.layers.find(l => usesNet(l) && l.visible) ?? project.layers.find(usesNet) ?? null;
}

export interface NetEditor {
  /** the current active layer (read from the store at call time, never stale) */
  layer(): GradientLayer | null;
  frame(): Frame;
  /** applies a change to the active mesh; returning the same object records nothing */
  edit(fn: (net: NetMesh, frame: Frame) => NetMesh, opts?: { coalesce?: string }): void;
  begin(): void;
  end(): void;
}

export function makeNetEditor(store: StudioStore): NetEditor {
  const layer = () => { const s = store.getState(); return activeNetLayer(s.project, s.layerId); };
  const frame = () => store.getState().project.canvas;
  return {
    layer, frame,
    edit(fn, opts) {
      const l = layer();
      if (!l?.net) return;
      const next = fn(l.net, frame());
      if (next === l.net) return;
      store.updateLayer(l.id, { net: next }, opts);
    },
    begin: () => store.begin(),
    end: () => store.end(),
  };
}
