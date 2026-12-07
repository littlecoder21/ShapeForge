import { encodeColor, hexToUnit, unitToHex } from '../engine/colorScience';
import { buildColorField } from './color';
import { add, clamp, cubicAt, dist, len, lerp2, r3, splitCubic, sub, type Cubic } from './geometry';
import { nodeAt, pxToPct, resolveGrid, type Grid } from './grid';
import { bakeAutoRows, constrainNode, storeHandle } from './handles';
import { NET_LIMITS, cloneNet, defaultNode, nextId, pruneNet } from './normalize';
import { CH } from './color';
import { cellKey, nodeKey, type Frame, type HandleMode, type NetMesh, type NetNode, type NodeFx, type Vec2 } from './types';

/* ═══════════ Topology ═══════════
 * Rows and columns are inserted, removed and subdivided without changing what the mesh looks like:
 *  • An inserted line splits every crossing edge with de Casteljau, and each new edge between two new nodes is the exact iso-curve of
 *    the Coons patch it cuts through (an iso-curve of a Coons patch is itself a cubic), so the surface stays identical.
 *  • New nodes take their colour from the colour surface at that spot. Existing nodes keep every setting.
 *  • Stable ids mean regions, cell overrides and edge settings survive: a split cell's children inherit its region membership and data.
 * Column operations run on the transposed mesh (rows ↔ columns, handle names swapped), so there is one implementation to get right.
 */

/** Swaps the roles of rows and columns. The geometry is untouched; it is an involution (transposing twice restores the original). */
export function transposeNet(net: NetMesh): NetMesh {
  const n = cloneNet(net), swap = { t: 'l', l: 't', b: 'r', r: 'b' } as const;
  const nodes: Record<string, NetNode> = {};
  for (const [k, node] of Object.entries(n.nodes)) {
    const i = k.indexOf(':'), a = k.slice(0, i), b = k.slice(i + 1);
    node.h = { t: node.h[swap.t], r: node.h[swap.r], b: node.h[swap.b], l: node.h[swap.l] };
    if (node.off) node.off = node.off.map(d => swap[d]);
    nodes[`${b}:${a}`] = node;
  }
  n.nodes = nodes;
  [n.rows, n.cols] = [n.cols, n.rows];
  if (n.edges) {
    const e: NonNullable<NetMesh['edges']> = {};
    for (const [k, v] of Object.entries(n.edges)) { const [kind, a, b] = k.split(':'); e[`${kind === 'h' ? 'v' : 'h'}:${b}:${a}`] = v; }
    n.edges = e;
  }
  const flip = (k: string) => { const p = k.indexOf('|'); return `${k.slice(p + 1)}|${k.slice(0, p)}`; };
  if (n.cells) { const c: NonNullable<NetMesh['cells']> = {}; for (const [k, v] of Object.entries(n.cells)) c[flip(k)] = v; n.cells = c; }
  for (const g of n.regions) g.cells = g.cells.map(flip);
  return n;
}

/* ───────── creation ───────── */

export interface CreateOpts {
  rows: number; cols: number;
  /** a list (cycled across the grid) or a function of (row, col, rows, cols) */
  colors?: readonly string[] | ((r: number, c: number, nr: number, nc: number) => string);
  /** % of the canvas the outer lines extend beyond the frame on every side */
  margin?: number; mode?: HandleMode; seed?: number; name?: string;
}
const DEFAULT_COLORS = ['#7c5cff', '#22d3ee', '#ff7ad9', '#fcd34d', '#34d399', '#f97316'] as const;

export function createNet(o: CreateOpts): NetMesh {
  const nr = clamp(Math.round(o.rows), 2, NET_LIMITS.maxLines), nc = clamp(Math.round(o.cols), 2, NET_LIMITS.maxLines), m = o.margin ?? 0;
  const net: NetMesh = {
    v: 1, seq: 0, rows: [], cols: [], nodes: {}, regions: [], deform: [], base: '', seed: o.seed ?? 1,
    surface: { mode: 'curved', tension: 1, detail: 1 },
    color: { space: 'oklab', huePath: 'shortest', smooth: 1, tension: 0, spread: 1, overshoot: 0, brightness: 0, contrast: 1, saturation: 1, gamma: 1, hue: 0, grain: 0, dither: true },
  };
  if (o.name) net.name = o.name;
  for (let r = 0; r < nr; r++) net.rows.push(nextId(net, 'r'));
  for (let c = 0; c < nc; c++) net.cols.push(nextId(net, 'c'));
  const list = Array.isArray(o.colors) && o.colors.length ? o.colors : DEFAULT_COLORS;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const col = typeof o.colors === 'function' ? o.colors(r, c, nr, nc) : (list as readonly string[])[(r * nc + c) % list.length];
    const node = defaultNode(r3(-m + ((100 + 2 * m) * c) / (nc - 1)), r3(-m + ((100 + 2 * m) * r) / (nr - 1)), col);
    node.mode = o.mode ?? 'auto';
    if (r === 0 || r === nr - 1 || c === 0 || c === nc - 1) node.locked = true;
    net.nodes[nodeKey(net.rows[r], net.cols[c])] = node;
  }
  return net;
}

/* ───────── insertion ───────── */

function colourAt(net: NetMesh, g: Grid, i: number, j: number, u: number, v: number): { color: string; alpha: number; fx?: NodeFx } {
  const field = buildColorField(net, g), out = new Float64Array(field.channels);
  field.cell(i, j).at(u, v, out);
  // effect amounts travel with the colour, so a new node carries what the surface has at that spot and the look does not change
  const fx: NodeFx = {};
  field.fx.forEach((k, q) => { const a = Math.round(clamp(out[CH + q], 0, 1) * 1000) / 1000; if (a > 0) fx[k] = a; });
  return { color: unitToHex(field.decode(out)), alpha: clamp(out[3], 0, 1), ...(Object.keys(fx).length ? { fx } : {}) };
}

/** The exact iso-curve of the Coons patch of cell (i,j) at v = t, as a cubic (left → right). */
export function isoCurve(g: Grid, i: number, j: number, t: number): Cubic {
  const nc = g.nc, T = g.hE[i * (nc - 1) + j], B = g.hE[(i + 1) * (nc - 1) + j], L = g.vE[i * nc + j], R = g.vE[i * nc + j + 1];
  const P00 = g.P[i * nc + j], P10 = g.P[i * nc + j + 1], P01 = g.P[(i + 1) * nc + j], P11 = g.P[(i + 1) * nc + j + 1];
  const Lt = cubicAt(L, t), Rt = cubicAt(R, t);
  const l0 = sub(Lt, lerp2(P00, P01, t)), l1 = sub(Rt, lerp2(P10, P11, t));
  const q = (k: number): Vec2 => add({ x: (1 - t) * T[k].x + t * B[k].x, y: (1 - t) * T[k].y + t * B[k].y }, lerp2(l0, l1, k / 3));
  return [q(0), q(1), q(2), q(3)];
}

/** Two handles of a node are one smooth line only when they really are (to within the 0.001 % storage precision); anything else keeps its corner so the surface is preserved exactly. */
const collinear = (a: Vec2, b: Vec2) => { const la = len(a), lb = len(b); return la < 1e-9 || lb < 1e-9 || (-(a.x * b.x + a.y * b.y)) / (la * lb) > 1 - 1e-7; };

/** Inserts a row between rows[index] and rows[index + 1] at fraction t of every crossing edge. Looks exactly the same afterwards. */
export function insertRow(net: NetMesh, f: Frame, index: number, t = 0.5): NetMesh {
  const nr0 = net.rows.length, nc = net.cols.length;
  if (index < 0 || index >= nr0 - 1 || nr0 >= NET_LIMITS.maxLines) return net;
  t = clamp(t, 0.02, 0.98);
  const n = cloneNet(net), straightAll = n.surface.mode === 'straight';
  if (!straightAll) bakeAutoRows(n, f, [index, index + 1]);
  const g = resolveGrid(n, f), rid = nextId(n, 'r'), top = n.rows[index], bottom = n.rows[index + 1];
  const created: NetNode[] = [];
  for (let c = 0; c < nc; c++) {
    const E: Cubic = g.vE[index * nc + c], [lo, hi] = splitCubic(E, t), pos = lo[3];
    const col = c < nc - 1 ? colourAt(n, g, index, c, 0, t) : colourAt(n, g, index, nc - 2, 1, t);
    const p = pxToPct(pos, f), node = defaultNode(r3(p.x), r3(p.y), col.color);
    node.alpha = col.alpha;
    if (col.fx) node.fx = col.fx;
    const a = nodeAt(n, index, c), b = nodeAt(n, index + 1, c);
    if (!straightAll) {
      node.mode = 'aligned';
      storeHandle(n, node, 't', sub(lo[2], lo[3]), f); storeHandle(n, node, 'b', sub(hi[1], hi[0]), f);
      if (!a.off?.includes('b')) { storeHandle(n, a, 'b', sub(lo[1], lo[0]), f); }
      if (!b.off?.includes('t')) { storeHandle(n, b, 't', sub(hi[2], hi[3]), f); }
      if (a.mode === 'symmetric') a.mode = 'aligned';
      if (b.mode === 'symmetric') b.mode = 'aligned';
    }
    created.push(node);
  }
  if (!straightAll) {
    for (let c = 0; c < nc - 1; c++) {
      const q = isoCurve(g, index, c, t);
      storeHandle(n, created[c], 'r', sub(q[1], q[0]), f);
      storeHandle(n, created[c + 1], 'l', sub(q[2], q[3]), f);
    }
    for (let c = 0; c < nc; c++) {
      const node = created[c];
      if (!collinear(node.h.l, node.h.r)) node.mode = 'independent';
      constrainNode(node, f, undefined, 0);
    }
  } else for (const node of created) node.mode = 'auto';
  // register the new row
  n.rows.splice(index + 1, 0, rid);
  created.forEach((node, c) => { n.nodes[nodeKey(rid, n.cols[c])] = node; });
  // children of the split cells inherit their data, region membership and edge modes
  for (let c = 0; c < nc - 1; c++) {
    const from = cellKey(top, n.cols[c]), to = cellKey(rid, n.cols[c]);
    if (n.cells?.[from]) (n.cells ??= {})[to] = JSON.parse(JSON.stringify(n.cells[from]));
    for (const reg of n.regions) if (reg.cells.includes(from)) reg.cells.push(to);
    const e1 = n.edges?.[`h:${top}:${n.cols[c]}`], e2 = n.edges?.[`h:${bottom}:${n.cols[c]}`];
    if (e1?.mode === 'linear' && e2?.mode === 'linear') (n.edges ??= {})[`h:${rid}:${n.cols[c]}`] = { mode: 'linear' };
  }
  for (let c = 0; c < nc; c++) { const e = n.edges?.[`v:${top}:${n.cols[c]}`]; if (e) (n.edges ??= {})[`v:${rid}:${n.cols[c]}`] = { ...e }; }
  return pruneNet(n);
}

export const insertCol = (net: NetMesh, f: Frame, index: number, t = 0.5) => transposeNet(insertRow(transposeNet(net), f, index, t));

/* ───────── removal ───────── */

/** Removes a row. The two neighbouring rows' handles are re-fitted so the merged edge follows the old curve as closely as it can. */
export function removeRow(net: NetMesh, f: Frame, index: number): { net: NetMesh; error: number } {
  const nr = net.rows.length, nc = net.cols.length;
  if (nr <= NET_LIMITS.minLines || index < 0 || index >= nr) return { net, error: 0 };
  const n = cloneNet(net);
  let error = 0;
  if (index > 0 && index < nr - 1) {
    bakeAutoRows(n, f, [index - 1, index + 1]);
    const g = resolveGrid(n, f);
    for (let c = 0; c < nc; c++) {
      const E1 = g.vE[(index - 1) * nc + c], E2 = g.vE[index * nc + c];
      const h1 = len(sub(E1[3], E1[2])), h2 = len(sub(E2[1], E2[0])), c1 = dist(E1[0], E1[3]), c2 = dist(E2[0], E2[3]);
      const t = h1 + h2 > 1e-9 ? h1 / (h1 + h2) : c1 / Math.max(1e-9, c1 + c2);
      const tt = clamp(t, 0.05, 0.95);
      const q1 = add(E1[0], { x: (E1[1].x - E1[0].x) / tt, y: (E1[1].y - E1[0].y) / tt });
      const q2 = add(E2[3], { x: (E2[2].x - E2[3].x) / (1 - tt), y: (E2[2].y - E2[3].y) / (1 - tt) });
      const merged: Cubic = [E1[0], q1, q2, E2[3]], [s1, s2] = splitCubic(merged, tt);
      for (let k = 0; k <= 8; k++) { error = Math.max(error, dist(cubicAt(E1, k / 8), cubicAt(s1, k / 8)), dist(cubicAt(E2, k / 8), cubicAt(s2, k / 8))); }
      const a = nodeAt(n, index - 1, c), b = nodeAt(n, index + 1, c);
      if (!a.off?.includes('b')) storeHandle(n, a, 'b', sub(q1, merged[0]), f);
      if (!b.off?.includes('t')) storeHandle(n, b, 't', sub(q2, merged[3]), f);
      if (a.mode === 'symmetric') a.mode = 'aligned';
      if (b.mode === 'symmetric') b.mode = 'aligned';
      const ea = n.edges?.[`v:${n.rows[index - 1]}:${n.cols[c]}`], eb = n.edges?.[`v:${n.rows[index]}:${n.cols[c]}`];
      if (n.edges && ea && eb?.mode !== 'linear') delete n.edges[`v:${n.rows[index - 1]}:${n.cols[c]}`];
    }
  }
  const rid = n.rows[index];
  n.rows.splice(index, 1);
  for (const c of n.cols) delete n.nodes[nodeKey(rid, c)];
  return { net: pruneNet(n), error };
}
export function removeCol(net: NetMesh, f: Frame, index: number): { net: NetMesh; error: number } {
  const r = removeRow(transposeNet(net), f, index);
  return { net: transposeNet(r.net), error: r.error };
}

/* ───────── subdivision ───────── */

/** Doubles the resolution: inserts a line in the middle of every row band and column band. */
export function subdivideAll(net: NetMesh, f: Frame): NetMesh {
  let n = net;
  for (let i = n.rows.length - 2; i >= 0; i--) n = insertRow(n, f, i, 0.5);
  for (let j = n.cols.length - 2; j >= 0; j--) n = insertCol(n, f, j, 0.5);
  return n;
}

/** Splits just the chosen cell's row band and column band at their middle (a structured net subdivides by whole lines). */
export function subdivideCell(net: NetMesh, f: Frame, i: number, j: number): NetMesh {
  return insertCol(insertRow(net, f, i, 0.5), f, j, 0.5);
}

/** OKLab distance between two node colours. */
export function colourDistance(a: string, b: string): number {
  const A = encodeColor(hexToUnit(a), 'oklab'), B = encodeColor(hexToUnit(b), 'oklab');
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

/** Adds lines where the colour changes fastest, up to `maxAdded` lines (adaptive subdivision). */
export function adaptiveSubdivide(net: NetMesh, f: Frame, threshold = 0.12, maxAdded = 6): NetMesh {
  const nr = net.rows.length, nc = net.cols.length;
  const rowScore: number[] = [], colScore: number[] = [];
  for (let i = 0; i < nr - 1; i++) { let m = 0; for (let c = 0; c < nc; c++) m = Math.max(m, colourDistance(nodeAt(net, i, c).color, nodeAt(net, i + 1, c).color)); rowScore.push(m); }
  for (let j = 0; j < nc - 1; j++) { let m = 0; for (let r = 0; r < nr; r++) m = Math.max(m, colourDistance(nodeAt(net, r, j).color, nodeAt(net, r, j + 1).color)); colScore.push(m); }
  const picks = [
    ...rowScore.map((s, i) => ({ axis: 'row' as const, i, s })), ...colScore.map((s, i) => ({ axis: 'col' as const, i, s })),
  ].filter(p => p.s > threshold).sort((a, b) => b.s - a.s).slice(0, maxAdded);
  let n = net;
  // insert from the highest index down so the remaining indices stay valid
  for (const p of picks.filter(p => p.axis === 'row').sort((a, b) => b.i - a.i)) n = insertRow(n, f, p.i, 0.5);
  for (const p of picks.filter(p => p.axis === 'col').sort((a, b) => b.i - a.i)) n = insertCol(n, f, p.i, 0.5);
  return n;
}

/** Puts every node on a regular grid inside the current bounds of the mesh and returns the handles to smooth automatic mode. */
export function evenSpacing(net: NetMesh, axis: 'both' | 'rows' | 'cols' = 'both'): NetMesh {
  const n = cloneNet(net), nr = n.rows.length, nc = n.cols.length;
  const xs = Object.values(n.nodes).map(p => p.x), ys = Object.values(n.nodes).map(p => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const node = n.nodes[nodeKey(n.rows[r], n.cols[c])];
    if (node.locked) continue;
    if (axis !== 'rows') node.x = r3(x0 + ((x1 - x0) * c) / (nc - 1));
    if (axis !== 'cols') node.y = r3(y0 + ((y1 - y0) * r) / (nr - 1));
    node.mode = 'auto'; delete node.off;
    node.h = { t: { x: 0, y: 0 }, r: { x: 0, y: 0 }, b: { x: 0, y: 0 }, l: { x: 0, y: 0 } };
  }
  return n;
}
