import { hexToUnit } from '../engine/colorScience';
import { resolveGrid } from './grid';
import type { CellMesh } from './scene';
import { DEFAULT_FOLD, depthOf, nodeKey, type NetDepth, type NetFold, type NetMesh, type Vec2 } from './types';

/* ═══════════ Fold & depth engine (2.5D sheet) ═══════════
 * The mesh is edited in 2D, but every tessellated vertex also carries a height z (px, growing toward the viewer) and a surface normal.
 * Three sources of height add up:
 *   • turned-over parts  quads whose orientation is opposite to the sheet's (the handles pushed the patch back over itself) are found by
 *                        the sign of their area. Walking from a right-way-up quad, every crossing into a turned-over region (or out of
 *                        one) is one more layer, so a flap lies on top of the rest and a second turn lies on top of the flap. The layer
 *                        heights are blurred over `autoSoft`, which is what makes a crease bend instead of step.
 *   • explicit folds     mountain / valley ridges whose path lives in the mesh's own column / row space (so they follow every deformation)
 *                        and whose profile is built from width, softness, falloff, asymmetry, taper and wobble.
 *   • node depth         a manual height per node, blended smoothly over the cells around it.
 * The rasteriser (raster.ts) then keeps a depth buffer: the frontmost surface covers the rear one at every pixel whatever order the cells
 * are drawn in. Everything here works on the global vertex lattice of the whole mesh (cells of a column band share their divisions, so the
 * lattice is regular), which is why neighbouring cells always agree on height, normal and facing along their common edge.
 *
 * Lighting is applied per vertex and is *relative to a flat sheet*: a surface that stays flat keeps exactly its colours, only the tilt
 * and bend that folds add shows up as light, shine, shadow and occlusion. A mesh without folds or turned-over parts takes the old path.
 */

/** Floats per vertex in CellMesh.dep: height (px), normal x, normal y (the visible normal, z follows), back-ness 0…1, explicit-fold influence 0…1. */
export const DEP = 5;

export interface DepthStats {
  /** quads that are turned over (opposite orientation to the sheet) */
  flipped: number;
  /** deepest layer count found (0 = the sheet never turns over) */
  layers: number;
  folds: number;
  /** lowest / highest vertex height, px */
  zMin: number; zMax: number;
}

export interface SceneDepth {
  cfg: NetDepth;
  stats: DepthStats;
  /** some vertex is translucent: the rasteriser then draws opaque samples first and translucent ones after, both tested against the depth buffer */
  translucent: boolean;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const rad = (d: number) => (d * Math.PI) / 180;
const h00 = (t: number) => (2 * t - 3) * t * t + 1;
const h01 = (t: number) => (3 - 2 * t) * t * t;
const MAX_LAYERS = 8;
/** height value that marks "no surface here" in the per-pixel depth image */
export const NO_Z = -1e9;

/* ───────────── lattice helpers ───────────── */

/** Separable box blur of a (w × h) float field, `iters` times, edges clamped. */
function boxBlur(a: Float32Array, w: number, h: number, r: number, iters = 2): void {
  if (r < 1) return;
  const tmp = new Float32Array(Math.max(w, h)), n = 2 * r + 1;
  for (let it = 0; it < iters; it++) {
    for (let y = 0; y < h; y++) {
      const o = y * w; let s = 0;
      for (let k = -r; k <= r; k++) s += a[o + clamp(k, 0, w - 1)];
      for (let x = 0; x < w; x++) { tmp[x] = s / n; s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; }
      for (let x = 0; x < w; x++) a[o + x] = tmp[x];
    }
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[clamp(k, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) { tmp[y] = s / n; s += a[Math.min(h - 1, y + r + 1) * w + x] - a[Math.max(0, y - r) * w + x]; }
      for (let y = 0; y < h; y++) a[y * w + x] = tmp[y];
    }
  }
}

/* ───────────── explicit folds ───────────── */

interface FoldGeom {
  fold: NetFold;
  pts: Float64Array; cum: Float64Array; total: number;
  x0: number; y0: number; x1: number; y1: number;
  wL: number; wR: number; depthPx: number; sign: number; wobble: number; phase: number;
}

const SEGMENTS = 24;

/** The fold's path as a polyline in the mesh's own px space (mesh % × the mesh's rest size), with curve, direction and position applied. */
function foldGeom(fold: NetFold, spanW: number, spanH: number, w: number): FoldGeom | null {
  const p = fold.path.map(q => ({ x: (q.x / 100) * spanW, y: (q.y / 100) * spanH }));
  if (p.length < 2 || p.some(q => !Number.isFinite(q.x) || !Number.isFinite(q.y))) return null;
  const cx = p.reduce((s, q) => s + q.x, 0) / p.length, cy = p.reduce((s, q) => s + q.y, 0) / p.length;
  const rot = rad(fold.direction), cr = Math.cos(rot), sr = Math.sin(rot);
  for (const q of p) { const dx = q.x - cx, dy = q.y - cy; q.x = cx + dx * cr - dy * sr; q.y = cy + dx * sr + dy * cr; }
  const a = p[0], b = p[p.length - 1], chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 1e-6) return null;
  const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord;
  const bow = fold.curve * chord * 0.5, shift = (fold.position / 100) * w;
  const bowed = p.map((q, i) => {
    // the bow is strongest in the middle of the path, zero at its ends
    const k = p.length === 2 ? 0.5 : i / (p.length - 1), s = p.length === 2 ? 1 : Math.sin(Math.PI * k);
    return { x: q.x + nx * (bow * s + shift), y: q.y + ny * (bow * s + shift) };
  });
  if (p.length === 2 && fold.curve !== 0) bowed.splice(1, 0, { x: (bowed[0].x + bowed[1].x) / 2 + nx * bow, y: (bowed[0].y + bowed[1].y) / 2 + ny * bow });
  const pts = new Float64Array((SEGMENTS + 1) * 2), cum = new Float64Array(SEGMENTS + 1);
  const at = (t: number): Vec2 => {
    const n = bowed.length;
    if (n === 2) return { x: bowed[0].x + (bowed[1].x - bowed[0].x) * t, y: bowed[0].y + (bowed[1].y - bowed[0].y) * t };
    const s = 1 - t;
    if (n === 3) return { x: s * s * bowed[0].x + 2 * s * t * bowed[1].x + t * t * bowed[2].x, y: s * s * bowed[0].y + 2 * s * t * bowed[1].y + t * t * bowed[2].y };
    return {
      x: s * s * s * bowed[0].x + 3 * s * s * t * bowed[1].x + 3 * s * t * t * bowed[2].x + t * t * t * bowed[3].x,
      y: s * s * s * bowed[0].y + 3 * s * s * t * bowed[1].y + 3 * s * t * t * bowed[2].y + t * t * t * bowed[3].y,
    };
  };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i <= SEGMENTS; i++) {
    const q = at(i / SEGMENTS);
    pts[2 * i] = q.x; pts[2 * i + 1] = q.y;
    if (i) cum[i] = cum[i - 1] + Math.hypot(q.x - pts[2 * i - 2], q.y - pts[2 * i - 1]);
    if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y;
  }
  const width = (fold.width / 100) * w, reach = width * (1 + Math.abs(fold.asymmetry)) + width * fold.wobble * 0.5;
  return {
    fold, pts, cum, total: Math.max(cum[SEGMENTS], 1e-9),
    x0: x0 - reach, y0: y0 - reach, x1: x1 + reach, y1: y1 + reach,
    wL: Math.max(1e-6, width * (1 + fold.asymmetry)), wR: Math.max(1e-6, width * (1 - fold.asymmetry)),
    depthPx: (fold.depth / 100) * w, sign: fold.kind === 'valley' ? -1 : 1, wobble: fold.wobble,
    // a stable phase per fold so two wobbling folds do not wobble in unison
    phase: (parseInt(fold.id.slice(1), 36) || 1) * 1.7,
  };
}

/** Height (px, signed) and influence (0…1) of one fold at a point of the mesh's px space. */
function foldAt(g: FoldGeom, x: number, y: number, out: { z: number; inf: number }): void {
  out.z = 0; out.inf = 0;
  if (x < g.x0 || x > g.x1 || y < g.y0 || y > g.y1) return;
  const { pts, cum } = g;
  let best = Infinity, arc = 0, side = 1;
  for (let s = 0; s < SEGMENTS; s++) {
    const ax = pts[2 * s], ay = pts[2 * s + 1], bx = pts[2 * s + 2], by = pts[2 * s + 3], dx = bx - ax, dy = by - ay, ll = dx * dx + dy * dy;
    const t = ll > 1e-12 ? clamp(((x - ax) * dx + (y - ay) * dy) / ll, 0, 1) : 0, px = ax + dx * t - x, py = ay + dy * t - y, d2 = px * px + py * py;
    if (d2 < best) { best = d2; arc = cum[s] + t * (cum[s + 1] - cum[s]); side = dx * (y - ay) - dy * (x - ax) >= 0 ? 1 : -1; }
  }
  const f = g.fold, T = arc / g.total;
  let sd = Math.sqrt(best) * side;
  if (g.wobble > 0) sd -= g.wobble * (g.wL + g.wR) * 0.225 * (Math.sin(T * 9.4 + g.phase) * 0.6 + Math.sin(T * 21.7 + g.phase * 2.3) * 0.4);
  const d = Math.abs(sd) / (sd >= 0 ? g.wL : g.wR);
  if (d >= 1) return;
  const sharp = 1 - d, soft = 0.5 * (1 + Math.cos(Math.PI * d));
  let hgt = sharp + (soft - sharp) * f.softness;
  if (f.falloff !== 1) hgt = Math.pow(hgt, f.falloff);
  if (f.taper > 0) { const e = Math.min(T, 1 - T) / (0.5 * f.taper + 1e-6); hgt *= smooth(e); }
  hgt *= f.strength;
  out.z = g.sign * g.depthPx * hgt; out.inf = hgt;
}

/* ───────────── the depth pass ───────────── */

interface Lattice {
  GX: number; GY: number; VX: number; ox: number[]; oy: number[];
}

/** Signed area of the quad (p00, p10, p11, p01): positive for the normal top-left → bottom-right layout. */
const quadArea = (xy: ArrayLike<number>, a: number, b: number, c: number, d: number) =>
  0.5 * ((xy[c * 2] - xy[a * 2]) * (xy[d * 2 + 1] - xy[b * 2 + 1]) - (xy[c * 2 + 1] - xy[a * 2 + 1]) * (xy[d * 2] - xy[b * 2]));

/**
 * Computes height, normal, facing and fold influence for every vertex of the scene, lights the vertex colours and attaches `dep` to the
 * cells. Returns null (and touches nothing) when the mesh has nothing for the depth engine to do, so ordinary meshes render exactly as before.
 * `cells` are in grid order (row-major), `S` is the colour stride of CellMesh.col.
 */
export function applyDepth(net: NetMesh, cells: CellMesh[], S: number, w: number, h: number, nr: number, nc: number): SceneDepth | null {
  const cfg = depthOf(net);
  if (!cfg.on || !cells.length) return null;
  const folds = cfg.folds.filter(f => f.enabled && f.strength > 0 && f.depth > 0 && f.path.length >= 2);
  const nodeZ = new Float64Array(nr * nc);
  let manual = false;
  if (cfg.manualGain > 0) for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const d = net.nodes[nodeKey(net.rows[r], net.cols[c])]?.depth;
    if (d) { nodeZ[r * nc + c] = (d / 100) * w * cfg.manualGain; manual = true; }
  }

  // 1. orientation of the quads, cell by cell (cheap), to learn whether the sheet turns over anywhere
  let signed = 0, absSum = 0, quads = 0;
  for (const cell of cells) {
    const st = cell.nu + 1;
    for (let k = 0; k < cell.nv; k++) for (let q = 0; q < cell.nu; q++) {
      const a = k * st + q, A = quadArea(cell.xy, a, a + 1, a + st + 1, a + st);
      signed += A; absSum += Math.abs(A); quads++;
    }
  }
  const sigma = signed < 0 ? -1 : 1, eps = Math.max(1e-6, (absSum / Math.max(1, quads)) * 0.03);
  let flippedCount = 0;
  if (cfg.auto && cfg.autoDepth > 0) {
    for (const cell of cells) {
      const st = cell.nu + 1;
      for (let k = 0; k < cell.nv; k++) for (let q = 0; q < cell.nu; q++) {
        const a = k * st + q, A = quadArea(cell.xy, a, a + 1, a + st + 1, a + st);
        if (A * sigma < -eps) flippedCount++;
      }
    }
  }
  const useAuto = flippedCount > 0;
  if (!useAuto && !folds.length && !manual) return null;

  // 2. the global vertex lattice
  const lat: Lattice = { GX: 0, GY: 0, VX: 0, ox: [], oy: [] };
  const cw = nc - 1, ch = nr - 1;
  for (let j = 0; j < cw; j++) { lat.ox.push(lat.GX); lat.GX += cells[j].nu; }
  for (let i = 0; i < ch; i++) { lat.oy.push(lat.GY); lat.GY += cells[i * cw].nv; }
  const { GX, GY, ox, oy } = lat, VX = GX + 1, VY = GY + 1, NV = VX * VY;
  lat.VX = VX;
  const lxy = new Float64Array(NV * 2), gx = new Float64Array(VX), gy = new Float64Array(VY);
  for (let i = 0; i < ch; i++) for (let j = 0; j < cw; j++) {
    const cell = cells[i * cw + j], st = cell.nu + 1;
    for (let k = 0; k <= cell.nv; k++) for (let q = 0; q <= cell.nu; q++) {
      const o = ((oy[i] + k) * VX + ox[j] + q) * 2, s = (k * st + q) * 2;
      lxy[o] = cell.xy[s]; lxy[o + 1] = cell.xy[s + 1];
      gx[ox[j] + q] = j + q / cell.nu; gy[oy[i] + k] = i + k / cell.nv;
    }
  }

  const z = new Float32Array(NV), back = new Float32Array(NV), foldInf = new Float32Array(NV);
  let layers = 0;

  // 3. turned-over parts → layers
  if (useAuto) {
    const Q = GX * GY, ori = new Int8Array(Q);
    for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) {
      const a = y * VX + x, A = quadArea(lxy, a, a + 1, a + VX + 1, a + VX) * sigma;
      ori[y * GX + x] = A > eps ? 1 : A < -eps ? -1 : 0;
    }
    const lay = new Int16Array(Q).fill(-1), eff = new Int8Array(Q), pend = new Uint8Array(Q);
    let root = ori.indexOf(1);
    if (root < 0) root = 0;
    let cur = new Int32Array(Q), next = new Int32Array(Q), nCur = 1, nNext = 0;
    const stack = new Int32Array(Q);
    cur[0] = root; eff[root] = ori[root] || 1; pend[root] = 1;
    for (let layer = 0; nCur > 0; layer++) {
      let top = 0;
      for (let i = 0; i < nCur; i++) { const q = cur[i]; if (lay[q] === -1) { lay[q] = layer; stack[top++] = q; } }
      nNext = 0;
      while (top > 0) {
        const q = stack[--top], qx = q % GX, qy = (q / GX) | 0;
        for (let n = 0; n < 4; n++) {
          const nx = n === 0 ? qx - 1 : n === 1 ? qx + 1 : qx, ny = n === 2 ? qy - 1 : n === 3 ? qy + 1 : qy;
          if (nx < 0 || ny < 0 || nx >= GX || ny >= GY) continue;
          const nb = ny * GX + nx;
          if (lay[nb] !== -1) continue;
          const e = ori[nb] !== 0 ? ori[nb] : eff[q];
          if (e === eff[q]) { lay[nb] = layer; eff[nb] = e; stack[top++] = nb; }
          else if (!pend[nb]) { pend[nb] = 1; eff[nb] = e; next[nNext++] = nb; }
        }
      }
      const t = cur; cur = next; next = t; nCur = nNext;
      layers = layer;
    }
    const side = cfg.autoSide === 'back' ? -1 : 1, dPx = (cfg.autoDepth / 100) * w;
    const cnt = new Uint8Array(NV);
    for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) {
      const q = y * GX + x, L = Math.min(Math.max(lay[q], 0), MAX_LAYERS), zq = side * dPx * L, bq = eff[q] === 1 ? 0 : 1, a = y * VX + x;
      for (const v of [a, a + 1, a + VX, a + VX + 1]) { z[v] += zq; back[v] += bq; cnt[v]++; }
    }
    for (let v = 0; v < NV; v++) { if (cnt[v]) { z[v] /= cnt[v]; back[v] /= cnt[v]; } }
    const step = Math.sqrt(absSum / Math.max(1, quads)) || 1, soft = (cfg.autoSoft / 100) * w;
    const R = clamp(Math.round(soft / step / 2), 0, 48);
    boxBlur(z, VX, VY, R);
    boxBlur(back, VX, VY, Math.max(R > 0 ? 1 : 0, Math.round(R * 0.4)));
    flippedCount = 0;
    for (let q = 0; q < Q; q++) if (ori[q] === -1) flippedCount++;
  }

  // 4. explicit folds
  if (folds.length) {
    const b = resolveGrid(net, { w, h });
    let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
    for (const p of b.P) { if (p.x < bx0) bx0 = p.x; if (p.x > bx1) bx1 = p.x; if (p.y < by0) by0 = p.y; if (p.y > by1) by1 = p.y; }
    const spanW = Math.max(1, bx1 - bx0), spanH = Math.max(1, by1 - by0);
    const geoms = folds.map(f => foldGeom(f, spanW, spanH, w)).filter((g): g is FoldGeom => !!g);
    const mx = new Float64Array(VX), my = new Float64Array(VY), o2 = { z: 0, inf: 0 };
    for (let X = 0; X < VX; X++) mx[X] = (gx[X] / Math.max(1, cw)) * spanW;
    for (let Y = 0; Y < VY; Y++) my[Y] = (gy[Y] / Math.max(1, ch)) * spanH;
    for (const g of geoms) for (let Y = 0; Y < VY; Y++) {
      const y = my[Y];
      if (y < g.y0 || y > g.y1) continue;
      for (let X = 0; X < VX; X++) {
        foldAt(g, mx[X], y, o2);
        if (o2.inf > 0) { const v = Y * VX + X; z[v] += o2.z; if (o2.inf > foldInf[v]) foldInf[v] = o2.inf; }
      }
    }
  }

  // 5. node depth, blended with the same smooth weights the colour regions use
  if (manual) {
    for (let i = 0; i < ch; i++) for (let j = 0; j < cw; j++) {
      const cell = cells[i * cw + j], n00 = nodeZ[i * nc + j], n10 = nodeZ[i * nc + j + 1], n01 = nodeZ[(i + 1) * nc + j], n11 = nodeZ[(i + 1) * nc + j + 1];
      if (!n00 && !n10 && !n01 && !n11) continue;
      for (let k = 0; k <= cell.nv; k++) {
        const v = k / cell.nv, fv0 = h00(v), fv1 = h01(v);
        // a vertex on an edge shared with the next cell right / below belongs to that cell (so it is counted once)
        if (k === cell.nv && i < ch - 1) continue;
        for (let q = 0; q <= cell.nu; q++) {
          if (q === cell.nu && j < cw - 1) continue;
          const u = q / cell.nu, fu0 = h00(u), fu1 = h01(u);
          z[(oy[i] + k) * VX + ox[j] + q] += fu0 * fv0 * n00 + fu1 * fv0 * n10 + fu0 * fv1 * n01 + fu1 * fv1 * n11;
        }
      }
    }
  }

  // 6. Area-weighted vertex normals from the same triangles the rasteriser paints.
  const normalSum = new Float64Array(NV * 3);
  const addTriangleNormal = (a: number, b: number, c: number) => {
    const ax = lxy[a * 2], ay = lxy[a * 2 + 1], az = z[a];
    const ux = lxy[b * 2] - ax, uy = lxy[b * 2 + 1] - ay, uz = z[b] - az;
    const vx = lxy[c * 2] - ax, vy = lxy[c * 2 + 1] - ay, vz = z[c] - az;
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
    if (nx * nx + ny * ny + nz * nz <= 1e-24) return;
    let o = a * 3;
    normalSum[o] += nx; normalSum[o + 1] += ny; normalSum[o + 2] += nz;
    o = b * 3;
    normalSum[o] += nx; normalSum[o + 1] += ny; normalSum[o + 2] += nz;
    o = c * 3;
    normalSum[o] += nx; normalSum[o + 1] += ny; normalSum[o + 2] += nz;
  };
  for (let i = 0; i < ch; i++) for (let j = 0; j < cw; j++) {
    const cell = cells[i * cw + j];
    for (let k = 0; k < cell.nv; k++) for (let q = 0; q < cell.nu; q++) {
      const a = (oy[i] + k) * VX + ox[j] + q, b = a + 1, c = a + VX, d = c + 1;
      addTriangleNormal(a, b, d);
      addTriangleNormal(a, d, c);
    }
  }
  const nrm = new Float32Array(NV * 2);
  let zMin = Infinity, zMax = -Infinity;
  for (let Y = 0; Y < VY; Y++) for (let X = 0; X < VX; X++) {
    const v = Y * VX + X, nx = normalSum[v * 3], ny = normalSum[v * 3 + 1], nz = normalSum[v * 3 + 2], len = Math.hypot(nx, ny, nz);
    if (len > 1e-9) { nrm[v * 2] = nx / len; nrm[v * 2 + 1] = ny / len; }
    if (z[v] < zMin) zMin = z[v]; if (z[v] > zMax) zMax = z[v];
  }

  // 7. light the vertex colours and hand every cell its share of the lattice
  const lightRgb = hexToUnit(cfg.lightColor), backRgb = hexToUnit(cfg.backColor);
  const la = rad(cfg.lightAngle), le = rad(clamp(cfg.lightElev, 5, 89));
  const Lx = Math.sin(la) * Math.cos(le), Ly = -Math.cos(la) * Math.cos(le), Lz = Math.sin(le);
  const wrap = cfg.lightSoft * 0.8, amb = cfg.lightAmbient, d0 = clamp((Lz + wrap) / (1 + wrap), 0, 1);
  const hl = Math.hypot(Lx, Ly, Lz + 1), Hx = Lx / hl, Hy = Ly / hl, Hz = (Lz + 1) / hl, shin = 6 + cfg.gloss * 140, sp0 = Math.pow(Hz, shin);
  const zRange = Math.max(1e-6, zMax - zMin);
  let translucent = false;
  for (let i = 0; i < ch; i++) for (let j = 0; j < cw; j++) {
    const cell = cells[i * cw + j], st = cell.nu + 1, count = st * (cell.nv + 1), dep = new Float32Array(count * DEP), col = cell.col;
    for (let k = 0; k <= cell.nv; k++) for (let q = 0; q <= cell.nu; q++) {
      const vi = k * st + q, lv = (oy[i] + k) * VX + ox[j] + q, o = vi * DEP, c = vi * S;
      const nx = nrm[lv * 2], ny = nrm[lv * 2 + 1], nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)), b = clamp(back[lv], 0, 1), fi = foldInf[lv];
      dep[o] = z[lv]; dep[o + 1] = nx; dep[o + 2] = ny; dep[o + 3] = b; dep[o + 4] = fi;
      const a = col[c + 3];
      if (a < 0.9999) translucent = true;
      if (a <= 0) continue;
      let r = col[c] / a, g = col[c + 1] / a, bl = col[c + 2] / a;
      if (cfg.debug !== 'off') {
        if (cfg.debug === 'depth') { const t = 0.12 + 0.8 * (z[lv] - zMin) / zRange; r = g = bl = t; }
        else if (cfg.debug === 'normals') { r = nx * 0.5 + 0.5; g = ny * 0.5 + 0.5; bl = nz * 0.5 + 0.5; }
        else if (cfg.debug === 'faces') { r = 0.15 + 0.8 * b; g = 0.85 - 0.65 * b; bl = 0.9 - 0.15 * b; }
        else if (cfg.debug === 'folds') {
          const dim = 0.22 + 0.18 * (0.2126 * r + 0.7152 * g + 0.0722 * bl);
          r = dim; g = dim; bl = dim;
          r = r + (1 - r) * fi; g = g + (0.85 - g) * fi; bl = bl + (0.1 - bl) * fi;
          const rb = clamp(b * 1.6, 0, 1); r = r + (1 - r) * rb; g = g + (0.2 - g) * rb; bl = bl + (0.15 - bl) * rb;
        } else if (cfg.debug === 'zbuffer') { /* the picture itself is replaced after rasterising */ }
      } else {
        if (cfg.lit) {
          const dif = clamp((nx * Lx + ny * Ly + nz * Lz + wrap) / (1 + wrap), 0, 1);
          const f = clamp(1 + cfg.lightStrength * 1.6 * (1 - amb) * (dif - d0), 0.45, 1.5);
          if (f >= 1) { r += r * (f - 1) * lightRgb[0]; g += g * (f - 1) * lightRgb[1]; bl += bl * (f - 1) * lightRgb[2]; }
          else { r *= f; g *= f; bl *= f; }
          const ns = nx * Hx + ny * Hy + nz * Hz;
          const spec = Math.max(0, (ns > 0 ? Math.pow(ns, shin) : 0) - sp0) * cfg.shine * 0.9 * (1 + b * (cfg.backShine - 1));
          if (spec > 0) { r += spec * lightRgb[0]; g += spec * lightRgb[1]; bl += spec * lightRgb[2]; }
        }
        if (b > 0) {
          if (cfg.backMode === 'darken') { const k2 = 1 - cfg.backDarken * b; r *= k2; g *= k2; bl *= k2; }
          else if (cfg.backMode === 'custom') {
            const keep = cfg.backKeep, lum = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
            const tr = backRgb[0] * (1 - keep) + r * keep, tg = backRgb[1] * (1 - keep) + g * keep, tb = backRgb[2] * (1 - keep) + bl * keep;
            // the custom back keeps the light and shade of the front so folds on the back still read
            const shade = 0.55 + 0.9 * lum;
            r += (tr * shade - r) * b; g += (tg * shade - g) * b; bl += (tb * shade - bl) * b;
          }
        }
      }
      let fa = 1;
      if (b > 0 && cfg.backOpacity < 1 && cfg.debug === 'off') fa = 1 - b * (1 - cfg.backOpacity);
      const na = a * fa;
      col[c] = clamp(r, 0, 1) * na; col[c + 1] = clamp(g, 0, 1) * na; col[c + 2] = clamp(bl, 0, 1) * na; col[c + 3] = na;
      for (let e = 4; e < S; e++) col[c + e] *= fa;
      if (na < 0.9999) translucent = true;
    }
    cell.dep = dep;
  }

  return { cfg, translucent, stats: { flipped: flippedCount, layers, folds: folds.length, zMin: Number.isFinite(zMin) ? zMin : 0, zMax: Number.isFinite(zMax) ? zMax : 0 } };
}

/* ───────────── shadows and ambient occlusion (screen space, from the depth image) ───────────── */

/** Blurs `v` (weighted by `ok`) over a (lw × lh) low-resolution field so values spread only over valid cells. */
function blurMasked(v: Float32Array, ok: Uint8Array, lw: number, lh: number, r: number): void {
  if (r < 1) return;
  const m = new Float32Array(lw * lh);
  for (let i = 0; i < m.length; i++) { m[i] = ok[i] ? v[i] : 0; }
  const wgt = new Float32Array(lw * lh);
  for (let i = 0; i < wgt.length; i++) wgt[i] = ok[i];
  boxBlur(m, lw, lh, r); boxBlur(wgt, lw, lh, r);
  for (let i = 0; i < v.length; i++) v[i] = wgt[i] > 1e-4 ? m[i] / wgt[i] : 0;
}

/**
 * Darkens the finished picture (premultiplied float RGBA, w × h) with shadows cast by the folds and with ambient occlusion in the creases.
 * `zImg` is the per-pixel height of the visible surface (NO_Z where there is none). Both effects read real heights: a shadow is only cast
 * where the surface towards the light rises above the light ray, so it has the length and darkness the fold's height gives it, and its edge
 * softens with distance from the object that casts it (hard where the fold touches the surface, soft further away).
 */
export function shadeDepth(pic: Float32Array, zImg: Float32Array, w: number, h: number, cfg: NetDepth): void {
  const wantShadow = cfg.shadow && cfg.shadowOpacity > 0 && cfg.shadowSpread > 0, wantAo = cfg.ao && cfg.aoStrength > 0 && cfg.aoRadius > 0;
  if (!wantShadow && !wantAo) return;
  const k = clamp(Math.round(Math.max(w, h) / 320), 1, 8), lw = Math.ceil(w / k), lh = Math.ceil(h / k);
  const zs = new Float32Array(lw * lh), cnt = new Uint16Array(lw * lh), ok = new Uint8Array(lw * lh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const z = zImg[y * w + x];
    if (z <= NO_Z / 2) continue;
    const li = ((y / k) | 0) * lw + ((x / k) | 0);
    zs[li] += z; cnt[li]++;
  }
  for (let i = 0; i < zs.length; i++) { if (cnt[i]) { zs[i] /= cnt[i]; ok[i] = 1; } }
  let any = false;
  for (let i = 0; i < ok.length; i++) if (ok[i]) { any = true; break; }
  if (!any) return;

  const shadow = new Float32Array(lw * lh), occ = new Float32Array(lw * lh);
  if (wantShadow) {
    const a = rad(cfg.shadowFollow ? cfg.lightAngle : cfg.shadowAngle), Lx = Math.sin(a), Ly = -Math.cos(a), tanE = Math.tan(rad(clamp(cfg.shadowElev, 5, 85)));
    const spreadPx = (cfg.shadowSpread / 100) * w, steps = clamp(Math.ceil(spreadPx / k), 1, 96), blurPx = (cfg.shadowBlur / 100) * w;
    for (let cy = 0; cy < lh; cy++) for (let cx = 0; cx < lw; cx++) {
      const li = cy * lw + cx;
      if (!ok[li]) continue;
      const zp = zs[li];
      let o = 0;
      for (let s = 1; s <= steps; s++) {
        const qx = Math.round(cx + Lx * s), qy = Math.round(cy + Ly * s);
        if (qx < 0 || qy < 0 || qx >= lw || qy >= lh) break;
        const qi = qy * lw + qx;
        if (!ok[qi]) continue;
        const tpx = s * k, e = zs[qi] - (zp + tpx * tanE);
        if (e <= 0) continue;
        const v = clamp(e / (0.6 + blurPx * 0.5 + tpx * 0.12), 0, 1) * (1 - tpx / spreadPx);
        if (v > o) o = v;
      }
      shadow[li] = o;
    }
    blurMasked(shadow, ok, lw, lh, Math.round(blurPx / k / 2));
  }
  if (wantAo) {
    const aoPx = (cfg.aoRadius / 100) * w, rC = clamp(Math.ceil(aoPx / k), 1, 24), dirs = 8;
    for (let cy = 0; cy < lh; cy++) for (let cx = 0; cx < lw; cx++) {
      const li = cy * lw + cx;
      if (!ok[li]) continue;
      const zp = zs[li];
      let sum = 0;
      for (let d = 0; d < dirs; d++) {
        const ax = Math.cos((d * Math.PI * 2) / dirs), ay = Math.sin((d * Math.PI * 2) / dirs);
        for (let s = 1; s <= 3; s++) {
          const rr = Math.max(1, Math.round((rC * s) / 3)), qx = Math.round(cx + ax * rr), qy = Math.round(cy + ay * rr);
          if (qx < 0 || qy < 0 || qx >= lw || qy >= lh) continue;
          const qi = qy * lw + qx;
          if (!ok[qi]) continue;
          const e = zs[qi] - zp - 0.15 * rr * k;
          if (e > 0) sum += clamp(e / (aoPx * 0.6), 0, 1) * (1 - 0.45 * rr / rC);
        }
      }
      occ[li] = clamp(sum / 10, 0, 1);
    }
    blurMasked(occ, ok, lw, lh, Math.max(1, Math.round(rC / 3)));
  }

  const sc = hexToUnit(cfg.shadowColor), op = cfg.shadowOpacity, aoK = cfg.aoStrength * 0.85;
  const sample = (arr: Float32Array, x: number, y: number): number => {
    const fx = (x + 0.5) / k - 0.5, fy = (y + 0.5) / k - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    let sum = 0, ws = 0;
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
      const cx = x0 + i, cy = y0 + j;
      if (cx < 0 || cy < 0 || cx >= lw || cy >= lh || !ok[cy * lw + cx]) continue;
      const wt = (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
      sum += arr[cy * lw + cx] * wt; ws += wt;
    }
    return ws > 1e-6 ? sum / ws : 0;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (pic[o + 3] <= 0) continue;
    let mr = 1, mg = 1, mb = 1;
    if (wantShadow) {
      const s = sample(shadow, x, y) * op;
      if (s > 0) { mr *= 1 - s * (1 - sc[0]); mg *= 1 - s * (1 - sc[1]); mb *= 1 - s * (1 - sc[2]); }
    }
    if (wantAo) { const f = 1 - aoK * sample(occ, x, y); mr *= f; mg *= f; mb *= f; }
    pic[o] *= mr; pic[o + 1] *= mg; pic[o + 2] *= mb;
  }
}

/* ───────────── automatic fold detection ───────────── */

/** The creases the handles have made: for every connected run of vertices where the sheet turns over, a straight fold fitted along it
 *  (in mesh space), so the creases found automatically can be turned into folds that are edited and animated like any other. */
export function detectFolds(net: NetMesh, cells: CellMesh[], nr: number, nc: number, w: number, h: number, nextId: () => string): NetFold[] {
  const cw = nc - 1, ch = nr - 1;
  if (!cells.length || cw < 1 || ch < 1) return [];
  const ox: number[] = [], oy: number[] = [];
  let GX = 0, GY = 0;
  for (let j = 0; j < cw; j++) { ox.push(GX); GX += cells[j].nu; }
  for (let i = 0; i < ch; i++) { oy.push(GY); GY += cells[i * cw].nv; }
  const VX = GX + 1, VY = GY + 1, lxy = new Float64Array(VX * VY * 2), gx = new Float64Array(VX), gy = new Float64Array(VY);
  for (let i = 0; i < ch; i++) for (let j = 0; j < cw; j++) {
    const cell = cells[i * cw + j], st = cell.nu + 1;
    for (let k = 0; k <= cell.nv; k++) for (let q = 0; q <= cell.nu; q++) {
      const o = ((oy[i] + k) * VX + ox[j] + q) * 2, s = (k * st + q) * 2;
      lxy[o] = cell.xy[s]; lxy[o + 1] = cell.xy[s + 1]; gx[ox[j] + q] = j + q / cell.nu; gy[oy[i] + k] = i + k / cell.nv;
    }
  }
  let signed = 0, absSum = 0;
  const area = new Float64Array(GX * GY);
  for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) { const a = y * VX + x, A = quadArea(lxy, a, a + 1, a + VX + 1, a + VX); area[y * GX + x] = A; signed += A; absSum += Math.abs(A); }
  const sigma = signed < 0 ? -1 : 1, eps = Math.max(1e-6, (absSum / Math.max(1, GX * GY)) * 0.03);
  const crease = new Uint8Array(VX * VY);
  const sgn = (A: number) => (A * sigma > eps ? 1 : A * sigma < -eps ? -1 : 0);
  for (let y = 0; y < GY; y++) for (let x = 0; x < GX; x++) {
    const s = sgn(area[y * GX + x]);
    if (!s) continue;
    for (const [dx, dy] of [[1, 0], [0, 1]]) {
      const x2 = x + dx, y2 = y + dy;
      if (x2 >= GX || y2 >= GY) continue;
      const s2 = sgn(area[y2 * GX + x2]);
      if (s2 && s2 !== s) {
        // the shared edge's two vertices
        const e = dx ? [(y) * VX + x + 1, (y + 1) * VX + x + 1] : [(y + 1) * VX + x, (y + 1) * VX + x + 1];
        crease[e[0]] = 1; crease[e[1]] = 1;
      }
    }
  }
  const seen = new Uint8Array(VX * VY), out: { n: number; fold: NetFold }[] = [];
  for (let v0 = 0; v0 < crease.length; v0++) {
    if (!crease[v0] || seen[v0]) continue;
    const comp: number[] = [], stack = [v0];
    seen[v0] = 1;
    while (stack.length) {
      const v = stack.pop()!, x = v % VX, y = (v / VX) | 0;
      comp.push(v);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x2 = x + dx, y2 = y + dy;
        if (x2 < 0 || y2 < 0 || x2 >= VX || y2 >= VY) continue;
        const n = y2 * VX + x2;
        if (crease[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    if (comp.length < 6) continue;
    // principal axis of the crease in mesh % (the mesh's own column / row space)
    let mx = 0, my = 0;
    const pts = comp.map(v => ({ x: (gx[v % VX] / cw) * 100, y: (gy[(v / VX) | 0] / ch) * 100 }));
    for (const p of pts) { mx += p.x; my += p.y; }
    mx /= pts.length; my /= pts.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (const p of pts) { const dx = p.x - mx, dy = p.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
    let tMin = Infinity, tMax = -Infinity, dev = 0;
    for (const p of pts) { const t = (p.x - mx) * ux + (p.y - my) * uy; if (t < tMin) tMin = t; if (t > tMax) tMax = t; dev += Math.abs(-(p.x - mx) * uy + (p.y - my) * ux); }
    dev /= pts.length;
    const fold: NetFold = {
      ...DEFAULT_FOLD, id: nextId(), name: 'Crease', kind: 'mountain',
      path: [{ x: mx + ux * tMin, y: my + uy * tMin }, { x: mx + ux * tMax, y: my + uy * tMax }].map(p => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 })),
      width: clamp(Math.round((6 + dev * 0.5) * 10) / 10, 3, 24), strength: 0.7,
    };
    out.push({ n: comp.length, fold });
  }
  void h;
  return out.sort((a, b) => b.n - a.n).slice(0, 4).map(o => o.fold);
}
