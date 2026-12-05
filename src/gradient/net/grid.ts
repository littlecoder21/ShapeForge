import { add, cubicAt, len, scale, sub, unit, straight, type Cubic } from './geometry';
import { OPPOSITE, hEdgeKey, nodeKey, vEdgeKey, type Frame, type HandleDir, type NetMesh, type NetNode, type Vec2 } from './types';

/* Resolves a mesh to concrete geometry in pixels of a frame: node positions, the four effective handles of every node and the
 * cubic Bézier of every edge. Every renderer, hit test and topology operation goes through this, so they cannot disagree.
 *
 *   hE[r * (nc-1) + c]  edge from node (r,c) to node (r,c+1)   control points: node, node + right handle, next + left handle, next
 *   vE[r * nc + c]      edge from node (r,c) to node (r+1,c)   control points: node, node + bottom handle, next + top handle, next
 */

export interface Grid {
  nr: number; nc: number; w: number; h: number;
  P: Vec2[];
  /** effective handle vectors in px, relative to the node */
  HV: Record<HandleDir, Vec2[]>;
  hE: Cubic[]; vE: Cubic[];
}

export const pctToPx = (v: Vec2, f: Frame): Vec2 => ({ x: (v.x / 100) * f.w, y: (v.y / 100) * f.h });
export const pxToPct = (v: Vec2, f: Frame): Vec2 => ({ x: (v.x / f.w) * 100, y: (v.y / f.h) * 100 });

export const nodeAt = (net: NetMesh, r: number, c: number): NetNode => net.nodes[nodeKey(net.rows[r], net.cols[c])];
export const keyAt = (net: NetMesh, r: number, c: number) => nodeKey(net.rows[r], net.cols[c]);
export function indexOfKey(net: NetMesh, key: string): { r: number; c: number } | null {
  const i = key.indexOf(':');
  if (i < 0) return null;
  const r = net.rows.indexOf(key.slice(0, i)), c = net.cols.indexOf(key.slice(i + 1));
  return r < 0 || c < 0 ? null : { r, c };
}

/** Handle length multiplier of a node: global surface tension × node tension. */
export const handleFactor = (net: NetMesh, n: NetNode) => net.surface.tension * (n.tension ?? 1);

const ZERO: Vec2 = { x: 0, y: 0 };

/** Smooth handle of node (r,c) in direction d, computed from its neighbours (Catmull-Rom direction, a third of the chord to the neighbour). */
export function autoVector(P: Vec2[], nr: number, nc: number, r: number, c: number, d: HandleDir): Vec2 {
  const horizontal = d === 'l' || d === 'r';
  const at = (rr: number, cc: number) => P[rr * nc + cc];
  const n = horizontal ? (c + 1 < nc ? at(r, c + 1) : null) : (r + 1 < nr ? at(r + 1, c) : null);
  const p = horizontal ? (c > 0 ? at(r, c - 1) : null) : (r > 0 ? at(r - 1, c) : null);
  const me = at(r, c);
  const t = unit(sub(n ?? me, p ?? me));
  if (d === 'r' || d === 'b') return n ? scale(t, len(sub(n, me)) / 3) : ZERO;
  return p ? scale(t, -len(sub(me, p)) / 3) : ZERO;
}

/** The effective handle vector (px, relative to the node) of one handle. */
export function effectiveVector(net: NetMesh, P: Vec2[], f: Frame, r: number, c: number, d: HandleDir): Vec2 {
  const n = nodeAt(net, r, c);
  if (net.surface.mode === 'straight' || n.off?.includes(d)) return ZERO;
  const k = handleFactor(net, n);
  const v = n.mode === 'auto' ? autoVector(P, net.rows.length, net.cols.length, r, c, d) : pctToPx(n.h[d], f);
  return k === 1 ? v : scale(v, k);
}

export function resolveGrid(net: NetMesh, f: Frame): Grid {
  const nr = net.rows.length, nc = net.cols.length;
  const P: Vec2[] = new Array(nr * nc);
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) { const n = nodeAt(net, r, c); P[r * nc + c] = { x: (n.x / 100) * f.w, y: (n.y / 100) * f.h }; }
  const HV = { t: new Array<Vec2>(nr * nc), r: new Array<Vec2>(nr * nc), b: new Array<Vec2>(nr * nc), l: new Array<Vec2>(nr * nc) };
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) for (const d of ['t', 'r', 'b', 'l'] as const) HV[d][r * nc + c] = effectiveVector(net, P, f, r, c, d);
  const hE: Cubic[] = new Array(nr * (nc - 1)), vE: Cubic[] = new Array((nr - 1) * nc), straightAll = net.surface.mode === 'straight';
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc - 1; c++) {
    const a = P[r * nc + c], b = P[r * nc + c + 1];
    if (straightAll || net.edges?.[hEdgeKey(net.rows[r], net.cols[c])]?.mode === 'linear') { hE[r * (nc - 1) + c] = straight(a, b); continue; }
    hE[r * (nc - 1) + c] = [a, add(a, HV.r[r * nc + c]), add(b, HV.l[r * nc + c + 1]), b];
  }
  for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc; c++) {
    const a = P[r * nc + c], b = P[(r + 1) * nc + c];
    if (straightAll || net.edges?.[vEdgeKey(net.rows[r], net.cols[c])]?.mode === 'linear') { vE[r * nc + c] = straight(a, b); continue; }
    vE[r * nc + c] = [a, add(a, HV.b[r * nc + c]), add(b, HV.t[(r + 1) * nc + c]), b];
  }
  return { nr, nc, w: f.w, h: f.h, P, HV, hE, vE };
}

/** Absolute control point (px) of a handle. */
export const handlePoint = (g: Grid, r: number, c: number, d: HandleDir): Vec2 => add(g.P[r * g.nc + c], g.HV[d][r * g.nc + c]);

/** Whether a handle belongs to an edge (outer handles of border nodes control nothing, so editors hide them). */
export function handleHasEdge(g: Grid, r: number, c: number, d: HandleDir): boolean {
  if (d === 't') return r > 0;
  if (d === 'b') return r < g.nr - 1;
  if (d === 'l') return c > 0;
  return c < g.nc - 1;
}

/** The Coons patch of cell (i,j) at (u,v): the exact surface point the renderer tessellates (boundaries are the shared edge curves). */
export function coonsPoint(g: Grid, i: number, j: number, u: number, v: number): Vec2 {
  const e = cellEdges(g, i, j), nc = g.nc;
  const T = cubicAt(e.top, u), B = cubicAt(e.bottom, u), L = cubicAt(e.left, v), R = cubicAt(e.right, v);
  const P00 = g.P[i * nc + j], P10 = g.P[i * nc + j + 1], P01 = g.P[(i + 1) * nc + j], P11 = g.P[(i + 1) * nc + j + 1];
  const a = (1 - u) * (1 - v), b = u * (1 - v), c = (1 - u) * v, d = u * v;
  return {
    x: (1 - v) * T.x + v * B.x + (1 - u) * L.x + u * R.x - (a * P00.x + b * P10.x + c * P01.x + d * P11.x),
    y: (1 - v) * T.y + v * B.y + (1 - u) * L.y + u * R.y - (a * P00.y + b * P10.y + c * P01.y + d * P11.y),
  };
}

/** The cell edge curves of cell (i,j): top, right, bottom, left, each oriented left→right / top→bottom. */
export function cellEdges(g: Grid, i: number, j: number) {
  return { top: g.hE[i * (g.nc - 1) + j], bottom: g.hE[(i + 1) * (g.nc - 1) + j], left: g.vE[i * g.nc + j], right: g.vE[i * g.nc + j + 1] };
}

export { OPPOSITE };
