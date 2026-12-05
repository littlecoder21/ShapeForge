import { add, clamp, closestOnCubic, dist, flattenCubic, pointInPolygon, type Cubic } from './geometry';
import { cellEdges, handleHasEdge, keyAt, type Grid } from './grid';
import { dragHandle } from './handles';
import { cellKey, hEdgeKey, HANDLE_DIRS, vEdgeKey, type Frame, type HandleDir, type NetMesh, type Vec2 } from './types';

/* Pure helpers behind the grid editor's canvas: what is under the pointer, where a dragged node snaps, how dragging an edge bends it,
 * and the SVG path strings of the net. Kept free of React and the DOM so they can be tested in Node. */

export type Hit =
  | { kind: 'handle'; key: string; dir: HandleDir }
  | { kind: 'node'; key: string }
  | { kind: 'edge'; axis: 'h' | 'v'; r: number; c: number; t: number; key: string; at: Vec2 }
  | { kind: 'cell'; i: number; j: number; key: string };

export interface PickOpts {
  /** coarse pointer: larger targets */
  touch: boolean;
  selected: ReadonlySet<string>;
  handles: 'selected' | 'all' | 'none';
}

const NODE_R = 13, HANDLE_R = 11;

/** The topmost thing under `p` (canvas px). Priority: handle, node, edge, cell. `zoom` converts screen pixels to canvas pixels. */
export function pickAt(net: NetMesh, g: Grid, p: Vec2, zoom: number, o: PickOpts): Hit | null {
  const { nr, nc } = g, k = o.touch ? 1.9 : 1;
  if (o.handles !== 'none' && net.surface.mode !== 'straight') {
    let best: Hit | null = null, bd = Infinity;
    for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
      const key = keyAt(net, r, c);
      if (o.handles === 'selected' && !o.selected.has(key)) continue;
      for (const d of HANDLE_DIRS) {
        if (!handleHasEdge(g, r, c, d)) continue;
        const hv = g.HV[d][r * nc + c];
        if (Math.hypot(hv.x, hv.y) * zoom < 9) continue; // a retracted handle sits on its node: the node wins
        const dd = dist(add(g.P[r * nc + c], hv), p) * zoom;
        if (dd <= HANDLE_R * k && dd < bd) { bd = dd; best = { kind: 'handle', key, dir: d }; }
      }
    }
    if (best) return best;
  }
  let node: Hit | null = null, nd = Infinity;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const key = keyAt(net, r, c), n = net.nodes[key];
    if (n.hidden && !o.selected.has(key)) continue;
    const dd = dist(g.P[r * nc + c], p) * zoom;
    if (dd <= NODE_R * k && dd < nd) { nd = dd; node = { kind: 'node', key }; }
  }
  if (node) return node;
  let edge: Hit | null = null, ed = Infinity;
  const edgeR = (o.touch ? 18 : 9) / zoom;
  const consider = (cubic: Cubic, axis: 'h' | 'v', r: number, c: number) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of cubic) { x0 = Math.min(x0, q.x); x1 = Math.max(x1, q.x); y0 = Math.min(y0, q.y); y1 = Math.max(y1, q.y); }
    if (p.x < x0 - edgeR || p.x > x1 + edgeR || p.y < y0 - edgeR || p.y > y1 + edgeR) return;
    const hit = closestOnCubic(cubic, p, 16);
    if (hit.d <= edgeR && hit.d < ed) { ed = hit.d; edge = { kind: 'edge', axis, r, c, t: hit.t, key: axis === 'h' ? hEdgeKey(net.rows[r], net.cols[c]) : vEdgeKey(net.rows[r], net.cols[c]), at: hit.p }; }
  };
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc - 1; c++) consider(g.hE[r * (nc - 1) + c], 'h', r, c);
  for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc; c++) consider(g.vE[r * nc + c], 'v', r, c);
  if (edge) return edge;
  for (let i = 0; i < nr - 1; i++) for (let j = 0; j < nc - 1; j++) {
    if (pointInPolygon(p, cellPolygon(g, i, j, 8))) return { kind: 'cell', i, j, key: cellKey(net.rows[i], net.cols[j]) };
  }
  return null;
}

/** Outline of cell (i, j) as a polygon (each side sampled n times). */
export function cellPolygon(g: Grid, i: number, j: number, n = 8): Vec2[] {
  const e = cellEdges(g, i, j);
  const top = flattenCubic(e.top, n), right = flattenCubic(e.right, n), bottom = flattenCubic(e.bottom, n).reverse(), left = flattenCubic(e.left, n).reverse();
  return [...top, ...right.slice(1), ...bottom.slice(1), ...left.slice(1, -1)];
}

const f1 = (v: number) => Math.round(v * 10) / 10;
const pt = (q: Vec2) => `${f1(q.x)} ${f1(q.y)}`;
export const cubicPath = (c: Cubic) => `M${pt(c[0])}C${pt(c[1])} ${pt(c[2])} ${pt(c[3])}`;

/** Closed SVG path of cell (i, j) following its four curved edges. */
export function cellPath(g: Grid, i: number, j: number): string {
  const e = cellEdges(g, i, j);
  return `M${pt(e.top[0])}C${pt(e.top[1])} ${pt(e.top[2])} ${pt(e.top[3])}C${pt(e.right[1])} ${pt(e.right[2])} ${pt(e.right[3])}C${pt(e.bottom[2])} ${pt(e.bottom[1])} ${pt(e.bottom[0])}C${pt(e.left[2])} ${pt(e.left[1])} ${pt(e.left[0])}Z`;
}

/** Every row line and every column line of the net as two SVG path strings. */
export function netPaths(g: Grid): { h: string; v: string } {
  return { h: g.hE.map(cubicPath).join(''), v: g.vE.map(cubicPath).join('') };
}

/* ───────── snapping ───────── */

export interface SnapOpts { grid: boolean; step: number; nodes: boolean; canvas: boolean; /** capture distance, canvas % */ tol: number }
export interface SnapResult { x: number; y: number; guideX: number | null; guideY: number | null }

/** Snaps a position (canvas %) to alignment guides (other nodes, canvas edges / centre) first and to the grid otherwise. */
export function snapPoint(net: NetMesh, exclude: ReadonlySet<string>, p: Vec2, o: SnapOpts): SnapResult {
  let x = p.x, y = p.y, guideX: number | null = null, guideY: number | null = null;
  const xs: number[] = [], ys: number[] = [];
  if (o.canvas) { xs.push(0, 50, 100); ys.push(0, 50, 100); }
  if (o.nodes) for (const [key, n] of Object.entries(net.nodes)) { if (exclude.has(key)) continue; xs.push(n.x); ys.push(n.y); }
  let bx = o.tol, by = o.tol;
  for (const v of xs) { const d = Math.abs(v - p.x); if (d <= bx) { bx = d; guideX = v; } }
  for (const v of ys) { const d = Math.abs(v - p.y); if (d <= by) { by = d; guideY = v; } }
  if (guideX !== null) x = guideX; else if (o.grid) x = Math.round(p.x / o.step) * o.step;
  if (guideY !== null) y = guideY; else if (o.grid) y = Math.round(p.y / o.step) * o.step;
  return { x, y, guideX, guideY };
}

/* ───────── bending an edge ───────── */

/** Drags a curved edge so it passes through `to` (canvas px) instead of the point `from` it was grabbed at (parameter t). The two
 *  handles that shape the edge move together (the usual "drag the curve" gesture); each node's handle mode still decides what its
 *  other handle does, so smooth joins stay smooth. */
export function bendEdge(net: NetMesh, f: Frame, g: Grid, edge: { axis: 'h' | 'v'; r: number; c: number }, t: number, from: Vec2, to: Vec2): NetMesh {
  const { axis, r, c } = edge, nc = g.nc;
  const cubic = axis === 'h' ? g.hE[r * (nc - 1) + c] : g.vE[r * nc + c];
  const tt = clamp(t, 0.15, 0.85), k = 1 / (3 * tt * (1 - tt));
  const dx = (to.x - from.x) * k, dy = (to.y - from.y) * k;
  const a = keyAt(net, r, c), b = axis === 'h' ? keyAt(net, r, c + 1) : keyAt(net, r + 1, c);
  const da: HandleDir = axis === 'h' ? 'r' : 'b', db: HandleDir = axis === 'h' ? 'l' : 't';
  let out = dragHandle(net, f, a, da, { x: cubic[1].x + dx, y: cubic[1].y + dy });
  out = dragHandle(out, f, b, db, { x: cubic[2].x + dx, y: cubic[2].y + dy });
  return out;
}
