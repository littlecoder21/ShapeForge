import { clamp, r3 } from './geometry';
import { indexOfKey } from './grid';
import { cloneNet } from './normalize';
import { NET_LIMITS } from './normalize';
import { nodeKey, type NetMesh, type NetNode, type NodeFx } from './types';

/* Selection-based node editing: move, align, distribute, copy / paste settings, lock, hide. Every function returns a new mesh and
 * skips locked nodes, so a locked node can never be nudged by a group operation. */

export const allNodeKeys = (net: NetMesh): string[] => net.rows.flatMap(r => net.cols.map(c => nodeKey(r, c)));
export const rowKeys = (net: NetMesh, i: number): string[] => (net.rows[i] ? net.cols.map(c => nodeKey(net.rows[i], c)) : []);
export const colKeys = (net: NetMesh, j: number): string[] => (net.cols[j] ? net.rows.map(r => nodeKey(r, net.cols[j])) : []);
export const nodeKeysOfCell = (net: NetMesh, i: number, j: number): string[] =>
  net.rows[i + 1] && net.cols[j + 1] ? [nodeKey(net.rows[i], net.cols[j]), nodeKey(net.rows[i], net.cols[j + 1]), nodeKey(net.rows[i + 1], net.cols[j]), nodeKey(net.rows[i + 1], net.cols[j + 1])] : [];
export const isBorderNode = (net: NetMesh, key: string) => { const a = indexOfKey(net, key); return !!a && (a.r === 0 || a.c === 0 || a.r === net.rows.length - 1 || a.c === net.cols.length - 1); };

const lim = (v: number) => r3(clamp(v, NET_LIMITS.pos[0], NET_LIMITS.pos[1]));

/** Moves nodes by (dx, dy) in canvas %. */
export function moveNodes(net: NetMesh, keys: Iterable<string>, dx: number, dy: number): NetMesh {
  const nodes = { ...net.nodes };
  let changed = false;
  for (const key of keys) {
    const node = net.nodes[key];
    if (!node || node.locked) continue;
    const x = lim(node.x + dx), y = lim(node.y + dy);
    if (x === node.x && y === node.y) continue;
    nodes[key] = { ...node, x, y };
    changed = true;
  }
  return changed ? { ...net, nodes } : net;
}
/** Sets absolute positions (used while dragging from a snapshot). */
export function setNodePositions(net: NetMesh, pos: Record<string, { x: number; y: number }>): NetMesh {
  const n = cloneNet(net);
  for (const [k, p] of Object.entries(pos)) { const node = n.nodes[k]; if (node && !node.locked) { node.x = lim(p.x); node.y = lim(p.y); } }
  return n;
}

export type NodePatch = Partial<Pick<NetNode, 'color' | 'alpha' | 'influence' | 'dominance' | 'tension' | 'softness' | 'spread' | 'falloff' | 'customFalloff' | 'boundarySharpness' | 'stretch' | 'shaderMotion' | 'locked' | 'hidden' | 'label'>>;
export function patchNodes(net: NetMesh, keys: Iterable<string>, patch: NodePatch): NetMesh {
  const n = cloneNet(net);
  for (const k of keys) {
    const node = n.nodes[k];
    if (!node) continue;
    // lock state itself must stay editable on a locked node; everything else is protected
    if (node.locked && !('locked' in patch) && !('shaderMotion' in patch)) continue;
    for (const [f, v] of Object.entries(patch) as [keyof NodePatch, unknown][]) {
      if (v === undefined || (v === false && f !== 'shaderMotion') || (v === '' && f === 'label') ||
        ((f === 'influence' || f === 'dominance' || f === 'tension' || f === 'spread' || f === 'stretch' || f === 'customFalloff') && v === 1) ||
        ((f === 'softness' || f === 'boundarySharpness') && v === 0.5) ||
        (f === 'falloff' && v === 'smoothstep')) delete (node as unknown as Record<string, unknown>)[f];
      else (node as unknown as Record<string, unknown>)[f] = v;
    }
    if (node.alpha === undefined) node.alpha = 1;
  }
  return n;
}

/** Sets the lock state of every outer / edge node while leaving interior nodes unchanged. */
export function setOuterNodesFixed(net: NetMesh, fixed: boolean): NetMesh {
  const n = cloneNet(net);
  const nr = n.rows.length, nc = n.cols.length;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    if (r === 0 || r === nr - 1 || c === 0 || c === nc - 1) {
      const node = n.nodes[nodeKey(n.rows[r], n.cols[c])];
      if (!node) continue;
      if (fixed) node.locked = true;
      else node.locked = false;
    }
  }
  return n;
}

export function outerNodesFixed(net: NetMesh): boolean {
  const nr = net.rows.length, nc = net.cols.length;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    if (r === 0 || r === nr - 1 || c === 0 || c === nc - 1) {
      if (!net.nodes[nodeKey(net.rows[r], net.cols[c])]?.locked) return false;
    }
  }
  return true;
}

export const ALIGN_MODES = ['left', 'centerX', 'right', 'top', 'centerY', 'bottom'] as const;
export type AlignMode = (typeof ALIGN_MODES)[number];
export function alignNodes(net: NetMesh, keys: string[], how: AlignMode): NetMesh {
  const n = cloneNet(net), nodes = keys.map(k => n.nodes[k]).filter((x): x is NetNode => !!x);
  if (nodes.length < 2) return n;
  const xs = nodes.map(p => p.x), ys = nodes.map(p => p.y);
  const target = how === 'left' ? Math.min(...xs) : how === 'right' ? Math.max(...xs) : how === 'centerX' ? (Math.min(...xs) + Math.max(...xs)) / 2
    : how === 'top' ? Math.min(...ys) : how === 'bottom' ? Math.max(...ys) : (Math.min(...ys) + Math.max(...ys)) / 2;
  for (const p of nodes) { if (p.locked) continue; if (how === 'left' || how === 'right' || how === 'centerX') p.x = lim(target); else p.y = lim(target); }
  return n;
}

/** Spaces the selected nodes evenly between the outermost two along an axis. */
export function distributeNodes(net: NetMesh, keys: string[], axis: 'x' | 'y'): NetMesh {
  const n = cloneNet(net), nodes = keys.map(k => n.nodes[k]).filter((x): x is NetNode => !!x).sort((a, b) => a[axis] - b[axis]);
  if (nodes.length < 3) return n;
  const a = nodes[0][axis], b = nodes[nodes.length - 1][axis];
  nodes.forEach((p, i) => { if (!p.locked) p[axis] = lim(a + ((b - a) * i) / (nodes.length - 1)); });
  return n;
}

export function snapNodes(net: NetMesh, keys: Iterable<string>, step: number): NetMesh {
  const n = cloneNet(net);
  for (const k of keys) { const p = n.nodes[k]; if (p && !p.locked) { p.x = lim(Math.round(p.x / step) * step); p.y = lim(Math.round(p.y / step) * step); } }
  return n;
}

export function selectionBounds(net: NetMesh, keys: Iterable<string>): { x0: number; y0: number; x1: number; y1: number } | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const k of keys) { const p = net.nodes[k]; if (!p) continue; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return x0 === Infinity ? null : { x0, y0, x1, y1 };
}

/** Scales / rotates a selection about its centre (the transform box). */
export function transformNodes(net: NetMesh, keys: string[], o: { sx?: number; sy?: number; rotate?: number; cx?: number; cy?: number; frame: { w: number; h: number } }): NetMesh {
  const n = cloneNet(net), b = selectionBounds(n, keys);
  if (!b) return n;
  const cx = o.cx ?? (b.x0 + b.x1) / 2, cy = o.cy ?? (b.y0 + b.y1) / 2, a = ((o.rotate ?? 0) * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a), { w, h } = o.frame;
  for (const k of keys) {
    const p = n.nodes[k];
    if (!p || p.locked) continue;
    // rotate in px so a rotation keeps its shape on a non-square canvas
    const dx = ((p.x - cx) / 100) * w * (o.sx ?? 1), dy = ((p.y - cy) / 100) * h * (o.sy ?? 1);
    p.x = lim(cx + ((dx * ca - dy * sa) / w) * 100); p.y = lim(cy + ((dx * sa + dy * ca) / h) * 100);
    for (const d of ['t', 'r', 'b', 'l'] as const) {
      const hx = (p.h[d].x / 100) * w * (o.sx ?? 1), hy = (p.h[d].y / 100) * h * (o.sy ?? 1);
      p.h[d] = { x: r3(((hx * ca - hy * sa) / w) * 100), y: r3(((hx * sa + hy * ca) / h) * 100) };
    }
  }
  return n;
}

/* ───────── copy / paste node settings ───────── */
export const SETTING_GROUPS = ['color', 'handles', 'colorFlow', 'effects'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];
export interface NodeClipboard { color: string; alpha: number; mode: NetNode['mode']; h: NetNode['h']; off?: NetNode['off']; influence?: number; dominance?: number; tension?: number; softness?: number; spread?: number; falloff?: NetNode['falloff']; customFalloff?: number; boundarySharpness?: number; stretch?: number; fx?: NodeFx }
export function copyNodeSettings(net: NetMesh, key: string): NodeClipboard | null {
  const p = net.nodes[key];
  return p ? JSON.parse(JSON.stringify({ color: p.color, alpha: p.alpha, mode: p.mode, h: p.h, off: p.off, influence: p.influence, dominance: p.dominance, tension: p.tension, softness: p.softness, spread: p.spread, falloff: p.falloff, customFalloff: p.customFalloff, boundarySharpness: p.boundarySharpness, stretch: p.stretch, fx: p.fx })) : null;
}
export function pasteNodeSettings(net: NetMesh, keys: string[], clip: NodeClipboard, groups: readonly SettingGroup[] = SETTING_GROUPS): NetMesh {
  const n = cloneNet(net);
  for (const k of keys) {
    const p = n.nodes[k];
    if (!p || p.locked) continue;
    if (groups.includes('color')) { p.color = clip.color; p.alpha = clip.alpha; }
    if (groups.includes('handles')) { p.mode = clip.mode; p.h = JSON.parse(JSON.stringify(clip.h)); if (clip.off) p.off = [...clip.off]; else delete p.off; if (clip.tension !== undefined) p.tension = clip.tension; else delete p.tension; }
    if (groups.includes('colorFlow')) {
      if (clip.influence !== undefined) p.influence = clip.influence; else delete p.influence;
      if (clip.dominance !== undefined) p.dominance = clip.dominance; else delete p.dominance;
      if (clip.softness !== undefined) p.softness = clip.softness; else delete p.softness;
      if (clip.spread !== undefined) p.spread = clip.spread; else delete p.spread;
      if (clip.falloff !== undefined) p.falloff = clip.falloff; else delete p.falloff;
      if (clip.customFalloff !== undefined) p.customFalloff = clip.customFalloff; else delete p.customFalloff;
      if (clip.boundarySharpness !== undefined) p.boundarySharpness = clip.boundarySharpness; else delete p.boundarySharpness;
      if (clip.stretch !== undefined) p.stretch = clip.stretch; else delete p.stretch;
    }
    if (groups.includes('effects')) { if (clip.fx && Object.keys(clip.fx).length) p.fx = { ...clip.fx }; else delete p.fx; }
  }
  return n;
}

/** Marquee: the keys of every node whose position (in canvas %) lies inside the rectangle. Hidden nodes are skipped. */
export function nodesInRect(net: NetMesh, x0: number, y0: number, x1: number, y1: number): string[] {
  const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
  return allNodeKeys(net).filter(k => { const p = net.nodes[k]; return !p.hidden && p.x >= lx && p.x <= hx && p.y >= ly && p.y <= hy; });
}
