import { detectFolds } from './depth';
import { MAX_FOLDS, NODE_DEPTH_RANGE, cloneNet, nextId, normalizeDepth } from './normalize';
import { buildScene } from './scene';
import { DEFAULT_FOLD, DEFAULT_FOLD_PATH, type FoldKind, type Frame, type NetDepth, type NetFold, type NetMesh } from './types';

/* Editing folds and depth. Every function returns a new mesh (or the same one when nothing changes, so it records no undo step) and goes
 * through normalizeDepth, so out-of-range values are clamped and settings equal to the defaults are never stored. */

/** Applies a patch to the fold & depth settings. */
export function patchDepth(net: NetMesh, patch: Partial<NetDepth>): NetMesh {
  const n = cloneNet(net);
  const next = normalizeDepth({ ...net.depth, ...patch }, n);
  if (JSON.stringify(next ?? null) === JSON.stringify(net.depth ?? null)) return net;
  if (next) n.depth = next; else delete n.depth;
  return n;
}

export const foldsOf = (net: NetMesh): NetFold[] => net.depth?.folds ?? [];

/** Adds a fold (a mountain by default) with a path across the middle of the mesh; returns the new mesh and the id of the fold. */
export function addFold(net: NetMesh, kind: FoldKind = 'mountain', over: Partial<NetFold> = {}): { net: NetMesh; id: string | null } {
  if (foldsOf(net).length >= MAX_FOLDS) return { net, id: null };
  const scratch = cloneNet(net), id = nextId(scratch, 'f');
  const fold: NetFold = { ...DEFAULT_FOLD, kind, id, path: DEFAULT_FOLD_PATH.map(p => ({ ...p })), name: `${kind === 'valley' ? 'Valley' : 'Mountain'} ${foldsOf(net).length + 1}`, ...over };
  const next = patchDepth({ ...scratch, depth: net.depth }, { folds: [...foldsOf(net), fold] });
  if (next === net) return { net, id: null };
  next.seq = Math.max(next.seq, scratch.seq);
  return { net: next, id };
}

/** Changes one fold. */
export function patchFold(net: NetMesh, id: string, patch: Partial<NetFold>): NetMesh {
  const list = foldsOf(net);
  if (!list.some(f => f.id === id)) return net;
  return patchDepth(net, { folds: list.map(f => (f.id === id ? { ...f, ...patch, id } : f)) });
}

export function removeFold(net: NetMesh, id: string): NetMesh {
  return patchDepth(net, { folds: foldsOf(net).filter(f => f.id !== id) });
}

export function duplicateFold(net: NetMesh, id: string): { net: NetMesh; id: string | null } {
  const src = foldsOf(net).find(f => f.id === id);
  if (!src) return { net, id: null };
  // the copy sits a little to the side, so it does not hide behind the original
  return addFold(net, src.kind, { ...src, name: `${src.name ?? 'Fold'} copy`, path: src.path.map(p => ({ x: p.x + 4, y: p.y + 4 })) });
}

/** Sets the manual depth of the given nodes (% of the canvas width, positive toward the viewer; 0 removes it). */
export function setNodeDepth(net: NetMesh, keys: Iterable<string>, value: number): NetMesh {
  const v = Math.round(Math.max(NODE_DEPTH_RANGE[0], Math.min(NODE_DEPTH_RANGE[1], value)) * 1000) / 1000;
  let n: NetMesh | null = null;
  for (const k of keys) {
    const node = (n ?? net).nodes[k];
    if (!node || (node.depth ?? 0) === v) continue;
    n ??= cloneNet(net);
    if (v === 0) delete n.nodes[k].depth; else n.nodes[k].depth = v;
  }
  return n ?? net;
}

export const nodesWithDepth = (net: NetMesh): string[] => Object.keys(net.nodes).filter(k => (net.nodes[k].depth ?? 0) !== 0);

/** Finds the creases the handles have made (where the sheet turns over) and returns the mesh with a fold along each. */
export function addDetectedFolds(net: NetMesh, frame: Frame): { net: NetMesh; count: number } {
  const w = 360, h = Math.max(60, Math.round((360 * frame.h) / Math.max(1, frame.w)));
  const flat = { ...net, depth: { ...net.depth, on: false } };
  const scene = buildScene(flat, w, h, { quality: 'draft', target: 4 });
  const scratch = cloneNet(net);
  const found = detectFolds(net, scene.cells, net.rows.length, net.cols.length, w, h, () => nextId(scratch, 'f'))
    .slice(0, Math.max(0, MAX_FOLDS - foldsOf(net).length));
  if (!found.length) return { net, count: 0 };
  const next = patchDepth({ ...scratch, depth: net.depth }, { folds: [...foldsOf(net), ...found] });
  if (next === net) return { net, count: 0 };
  next.seq = Math.max(next.seq, scratch.seq);
  return { net: next, count: found.length };
}

/** Takes the fold & depth settings and every manual node depth away. */
export function removeDepth(net: NetMesh): NetMesh {
  const keys = nodesWithDepth(net);
  if (!net.depth && !keys.length) return net;
  const n = cloneNet(net);
  delete n.depth;
  for (const k of keys) delete n.nodes[k].depth;
  return n;
}
