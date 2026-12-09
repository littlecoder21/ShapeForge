import { gnoise, hash2 } from '../engine/fieldNoise';
import type { NetReliefImage, ReliefPattern, ReliefProfile } from './types';

/* ═══════════ Surface layer: height fields ═══════════
 * A height field gives, for any point of the canvas, how high the glass stands there (0…1) and how steeply it slopes (per pitch, along the
 * screen x and y axes). Everything the surface does afterwards (refraction, light, rim, shadow) follows from those slopes. Patterns are
 * written in "pitch space": one unit is one rib / tile, so a pattern looks the same at every canvas size. Slopes are analytic wherever the
 * shape allows it (ribs, tiles, hammered cells, facets, waves, images) so creases stay razor sharp; a warped pattern and the hexagons use
 * a half-pixel central difference instead. */

const TAU = Math.PI * 2, R3 = 0.8660254037844386;
const sstep = (x: number) => x * x * (3 - 2 * x);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** One evaluation of the field. */
export interface HeightSample {
  /** height 0…1 */
  h: number;
  /** slope of the height per pitch, along screen x / y (y points down) */
  gx: number; gy: number;
  /** centre of the tile the point belongs to, in canvas px (only meaningful when `HeightField.cells`) */
  cx: number; cy: number;
}
export const newSample = (): HeightSample => ({ h: 0, gx: 0, gy: 0, cx: 0, cy: 0 });

/** Everything the field needs, already resolved for one output size. */
export interface FieldSpec {
  pattern: ReliefPattern; profile: ReliefProfile;
  /** length of one rib / tile in output px */
  pitch: number;
  /** pattern rotation, radians */
  angle: number;
  aspect: number; gap: number; corner: number; bevel: number; dome: number; stagger: number; warp: number; invert: boolean;
  /** pattern-space offset (drift) */
  ou: number; ov: number;
  seed: number;
  /** output size, px */
  w: number; h: number;
  imageFit: 'cover' | 'tile';
  image?: DecodedHeight | null;
}

export interface HeightField {
  /** true when `cx`, `cy` of a sample are the tile centre (tiles, hexagons, hammered cells, facets) */
  cells: boolean;
  at(x: number, y: number, o: HeightSample): void;
}

/* ───────── picture as height map ───────── */

export interface DecodedHeight {
  w: number; h: number;
  /** height 0…1 (stretched to the full range) */
  hgt: Float32Array;
  /** d height / d u and d height / d v, u and v running 0…1 across the width / height */
  du: Float32Array; dv: Float32Array;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => { const t = new Int16Array(128).fill(-1); for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i; return t; })();

/** Base64 → bytes without atob, so the surface renders the same in a page, a worker and Node. */
export function base64ToBytes(s: string): Uint8Array {
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0, n = (s.length / 4) * 3 - pad, out = new Uint8Array(Math.max(0, n));
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const a = B64_INDEX[s.charCodeAt(i)], b = B64_INDEX[s.charCodeAt(i + 1)], c = B64_INDEX[s.charCodeAt(i + 2)] ?? -1, d = B64_INDEX[s.charCodeAt(i + 3)] ?? -1;
    if (o < n) out[o++] = (a << 2) | (b >> 4);
    if (o < n) out[o++] = ((b & 15) << 4) | ((c < 0 ? 0 : c) >> 2);
    if (o < n) out[o++] = (((c < 0 ? 0 : c) & 3) << 6) | (d < 0 ? 0 : d);
  }
  return out;
}
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)] + (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < bytes.length ? B64[c & 63] : '=');
  }
  return out;
}

const decodeCache = new Map<string, DecodedHeight>();

/** Bytes → smoothed, auto-levelled height map with its derivatives. Cached by content (a drag redraws the surface every frame). */
export function decodeReliefImage(img: NetReliefImage): DecodedHeight {
  const key = `${img.w}x${img.h}:${img.data.length}:${img.data.slice(0, 48)}:${img.data.slice(-48)}`;
  const hit = decodeCache.get(key);
  if (hit) return hit;
  const { w, h } = img, bytes = base64ToBytes(img.data), n = w * h;
  let a = new Float32Array(n), b = new Float32Array(n);
  let lo = 255, hi = 0;
  for (let i = 0; i < n; i++) { const v = bytes[i] ?? 0; if (v < lo) lo = v; if (v > hi) hi = v; a[i] = v; }
  const span = Math.max(8, hi - lo);
  for (let i = 0; i < n; i++) a[i] = (a[i] - lo) / span;
  // two binomial passes take the stair-steps of an 8-bit picture out of the slopes
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const l = a[y * w + Math.max(0, x - 1)], c = a[y * w + x], r = a[y * w + Math.min(w - 1, x + 1)]; b[y * w + x] = (l + 2 * c + r) * 0.25; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const t = b[Math.max(0, y - 1) * w + x], c = b[y * w + x], d = b[Math.min(h - 1, y + 1) * w + x]; a[y * w + x] = (t + 2 * c + d) * 0.25; }
  }
  const du = new Float32Array(n), dv = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = (x + w - 1) % w, x1 = (x + 1) % w, y0 = (y + h - 1) % h, y1 = (y + 1) % h;
    du[y * w + x] = (a[y * w + x1] - a[y * w + x0]) * 0.5 * w;
    dv[y * w + x] = (a[y1 * w + x] - a[y0 * w + x]) * 0.5 * h;
  }
  const out = { w, h, hgt: a, du, dv };
  if (decodeCache.size > 6) decodeCache.delete(decodeCache.keys().next().value as string);
  decodeCache.set(key, out);
  return out;
}

/* ───────── scratch values ───────── */

interface PS { h: number; hu: number; hv: number; cu: number; cv: number }
const mk = (): PS => ({ h: 0, hu: 0, hv: 0, cu: 0, cv: 0 });

/* ───────── ribs ───────── */

/** One rib period at w ∈ [0,1): height and d height / d w. `soft` rounds the creases of the straight-sided profiles. */
function ribProfile(profile: ReliefProfile, w: number, soft: number, o: PS): void {
  let h: number, d: number;
  switch (profile) {
    case 'round': { const x = 2 * w - 1, q = 1 - x * x; o.h = q > 0 ? Math.sqrt(q) : 0; o.hu = (-2 * x) / Math.sqrt(Math.max(q, 0.0009)); return; }
    case 'sine': o.h = 0.5 - 0.5 * Math.cos(TAU * w); o.hu = Math.PI * Math.sin(TAU * w); return;
    case 'blade': { const t = 1 - Math.abs(2 * w - 1), s = w < 0.5 ? 2 : -2; h = Math.pow(t, 1.8); d = 1.8 * Math.pow(t, 0.8) * s; break; }
    case 'trapezoid': {
      const t = Math.abs(2 * w - 1), a = 0.3;
      if (t <= a) { h = 1; d = 0; } else { h = (1 - t) / (1 - a); d = (w < 0.5 ? 2 : -2) / (1 - a); }
      break;
    }
    case 'sawtooth': {   // a curved slope that eases onto the crest, then a short steep face: the shape of a prism / lens strip
      const r = 0.95;
      if (w < r) { const t = w / r; h = 1 - (1 - t) * (1 - t); d = (2 * (1 - t)) / r; } else { h = (1 - w) / (1 - r); d = -1 / (1 - r); }
      break;
    }
    default: h = 1 - Math.abs(2 * w - 1); d = w < 0.5 ? 2 : -2; break;   // fold
  }
  if (soft > 0) { const k = soft * 0.9; d *= 1 + (6 * h * (1 - h) - 1) * k; h += (sstep(h) - h) * k; }
  o.h = h; o.hu = d;
}

/* ───────── tiles, hexagons: bevelled blocks ───────── */

const BH = { h: 0, d: 0, r: 0, dr: 0 };
/** The bevelled rim profile at ρ (0 centre … 1 rim): BH.r rises from 0 at the rim to 1 across the bevel width `b`, BH.dr is d r / d ρ. */
function bevelRim(rho: number, b: number): void {
  if (rho >= 1) { BH.r = 0; BH.dr = 0; return; }
  const t = Math.min(1, (1 - rho) / b);
  BH.r = 1 - (1 - t) * (1 - t); BH.dr = t < 1 ? (-2 * (1 - t)) / b : 0;
}
/** Height of a bevelled, pillowed block at ρ (0 centre … 1 rim) and d height / d ρ; the pillow follows the same contours as the block. */
function bevelHeight(rho: number, b: number, dome: number): void {
  bevelRim(rho, b);
  const plate = 1 - 0.6 * dome * rho * rho, dplate = -1.2 * dome * rho;
  BH.h = BH.r * plate; BH.d = BH.dr * plate + BH.r * dplate;
}

/* ───────── cells: hammered glass and facets ───────── */

const V = { f1: 0, f2: 0, x1: 0, y1: 0, x2: 0, y2: 0, i1: 0, j1: 0, i2: 0, j2: 0 };
/** Two nearest feature points of a jittered grid: distances f1 ≤ f2, their positions and their cell ids. */
function voronoi(u: number, v: number, seed: number): void {
  const iu = Math.floor(u), iv = Math.floor(v);
  let f1 = 9, f2 = 9, x1 = 0, y1 = 0, x2 = 0, y2 = 0, i1 = 0, j1 = 0, i2 = 0, j2 = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const ci = iu + i, cj = iv + j, px = ci + 0.5 + (hash2(ci, cj, seed) - 0.5) * 0.9, py = cj + 0.5 + (hash2(ci, cj, seed + 97) - 0.5) * 0.9;
    const d = Math.hypot(u - px, v - py);
    if (d < f1) { f2 = f1; x2 = x1; y2 = y1; i2 = i1; j2 = j1; f1 = d; x1 = px; y1 = py; i1 = ci; j1 = cj; }
    else if (d < f2) { f2 = d; x2 = px; y2 = py; i2 = ci; j2 = cj; }
  }
  V.f1 = f1; V.f2 = f2; V.x1 = x1; V.y1 = y1; V.x2 = x2; V.y2 = y2; V.i1 = i1; V.j1 = j1; V.i2 = i2; V.j2 = j2;
}

/** Slope of the plane tilted at random in cell (i, j). */
function facetTilt(i: number, j: number, seed: number, out: number[]): void {
  const a = hash2(i, j, seed + 5) * TAU, m = 0.45 + hash2(i, j, seed + 6) * 1.35;
  out[0] = Math.cos(a) * m; out[1] = Math.sin(a) * m;
}

/* ───────── the field ───────── */

const FD_SCRATCH = mk(), TILT_A = [0, 0], TILT_B = [0, 0];
const WAVES: readonly (readonly [number, number, number, number])[] = [[1, 0.2, 0, 1], [1.37, 1.28, 1.9, 0.55], [0.71, -0.82, 4.1, 0.7]];

export function makeHeightField(s: FieldSpec): HeightField {
  const P = Math.max(1, s.pitch), ca = Math.cos(s.angle), sa = Math.sin(s.angle), x0 = (s.w - 1) / 2, y0 = (s.h - 1) / 2, e = 0.7 / P;
  const ar = Math.max(0.1, s.aspect), gap = Math.min(0.6, Math.max(0, s.gap)), a = 0.5 * (1 - gap), bevel = Math.max(0.04, Math.min(1, s.bevel));
  const dome = Math.min(1, Math.max(0, s.dome)), corner = Math.min(1, Math.max(0, s.corner)), stag = Math.min(1, Math.max(0, s.stagger));
  const m = 2 + 30 * Math.pow(1 - corner, 3), hp = 4 + 28 * (1 - corner) * (1 - corner), seed = s.seed | 0;
  const hexNorm = (() => { const c = Math.pow(0.5, hp) + 2 * Math.pow(0.25, hp); return Math.pow(c, 1 / hp); })();
  const cells = s.pattern === 'tiles' || s.pattern === 'hex' || s.pattern === 'hammered' || s.pattern === 'crumple';
  const img = s.pattern === 'image' ? s.image ?? null : null;

  let raw: (u: number, v: number, o: PS) => void, analytic = true;
  switch (s.pattern) {
    case 'ridges': raw = (u, v, o) => { ribProfile(s.profile, u - Math.floor(u), corner, o); o.hv = 0; o.cu = Math.floor(u) + 0.5; o.cv = v; }; break;
    case 'tiles': raw = (u, v, o) => {
      const rowF = v / ar, row = Math.floor(rowF), fy = rowF - row - 0.5, off = row & 1 ? stag * 0.5 : 0, uu = u + off, col = Math.floor(uu), fx = uu - col - 0.5;
      const px = fx / a, py = fy / a, ax = Math.abs(px), ay = Math.abs(py), rho = Math.pow(Math.pow(ax, m) + Math.pow(ay, m), 1 / m);
      o.cu = col + 0.5 - off; o.cv = (row + 0.5) * ar;
      if (rho >= 1) { o.h = 0; o.hu = 0; o.hv = 0; return; }
      // the pillow is round (circular contours), so a squarish tile bulges like a cushion instead of rising into a pyramid
      bevelRim(rho, bevel);
      const plate = 1 - 0.3 * dome * (px * px + py * py);
      o.h = BH.r * plate;
      if (rho < 1e-6) { o.hu = 0; o.hv = 0; return; }
      const k = BH.dr * plate * Math.pow(rho, 1 - m), dp = 0.6 * dome * BH.r;
      o.hu = (k * Math.pow(ax, m - 1) * Math.sign(px) - dp * px) / a; o.hv = (k * Math.pow(ay, m - 1) * Math.sign(py) - dp * py) / (a * ar);
    }; break;
    case 'hex': analytic = false; raw = (u, v, o) => {
      const sy = v / ar / R3, j0 = Math.floor(sy), vv = v / ar;
      let best = 1e9, bu = 0, bv = 0;
      for (let j = j0; j <= j0 + 1; j++) { const off = (j & 1) * 0.5, cu = Math.round(u - off) + off, cv = j * R3, d = (u - cu) * (u - cu) + (vv - cv) * (vv - cv); if (d < best) { best = d; bu = cu; bv = cv; } }
      const dx = u - bu, dy = vv - bv;
      const d0 = Math.abs(dx), d1 = Math.abs(0.5 * dx + R3 * dy), d2 = Math.abs(-0.5 * dx + R3 * dy);
      const rho = Math.pow(Math.pow(d0, hp) + Math.pow(d1, hp) + Math.pow(d2, hp), 1 / hp) / (hexNorm * (1 - gap));
      o.cu = bu; o.cv = bv * ar;
      bevelHeight(rho, bevel, dome); o.h = BH.h;
    }; break;
    case 'hammered': raw = (u, v, o) => {
      voronoi(u, v, seed);
      const { f1, f2 } = V, g0 = gap * 0.35, wb = bevel * 0.45 + 0.03, edge = f2 - f1, t = clamp01((edge - g0) / wb), rim = 1 - (1 - t) * (1 - t);
      const pr = Math.min(1, f1 / 0.55), pillow = 1 - 0.6 * dome * pr * pr;
      o.h = rim * pillow; o.cu = V.x1; o.cv = V.y1;
      const dx1 = f1 > 1e-6 ? (u - V.x1) / f1 : 0, dy1 = f1 > 1e-6 ? (v - V.y1) / f1 : 0, dx2 = f2 > 1e-6 ? (u - V.x2) / f2 : 0, dy2 = f2 > 1e-6 ? (v - V.y2) / f2 : 0;
      const drim = t > 0 && t < 1 ? 2 * (1 - t) / wb : 0, dpl = pr < 1 ? (-1.2 * dome * pr) / 0.55 : 0;
      o.hu = drim * (dx2 - dx1) * pillow + rim * dpl * dx1; o.hv = drim * (dy2 - dy1) * pillow + rim * dpl * dy1;
    }; break;
    case 'crumple': raw = (u, v, o) => {
      voronoi(u, v, seed);
      facetTilt(V.i1, V.j1, seed, TILT_A); facetTilt(V.i2, V.j2, seed, TILT_B);
      // soft creases blend the tilt of the two nearest facets across a band (corner = 0 keeps the crease razor sharp)
      const band = 0.004 + corner * 0.16, k = sstep(clamp01(0.5 + (V.f2 - V.f1) / (2 * band)));
      o.hu = TILT_B[0] + (TILT_A[0] - TILT_B[0]) * k; o.hv = TILT_B[1] + (TILT_A[1] - TILT_B[1]) * k;
      o.h = clamp01(0.5 + 0.5 * (TILT_A[0] * (u - V.x1) + TILT_A[1] * (v - V.y1)));
      o.cu = V.x1; o.cv = V.y1;
    }; break;
    case 'waves': raw = (u, v, o) => {
      const c = dome, amps = [1, 0.2 + 0.8 * c, 0.1 + 0.9 * c];
      let sum = 0, du = 0, dv = 0, norm = 0;
      for (let i = 0; i < 3; i++) {
        const [f, th, ph] = WAVES[i], kx = TAU * f * Math.cos(th), ky = (TAU * f * Math.sin(th)) / ar, arg = kx * u + ky * v + ph, w = amps[i];
        sum += w * Math.sin(arg); const cs = w * Math.cos(arg); du += cs * kx; dv += cs * ky; norm += w;
      }
      o.h = 0.5 + (0.5 * sum) / norm; o.hu = (0.5 * du) / norm; o.hv = (0.5 * dv) / norm; o.cu = u; o.cv = v;
    }; break;
    default: raw = (u, v, o) => {   // 'image'
      o.cu = u; o.cv = v;
      if (!img) { o.h = 0.5; o.hu = 0; o.hv = 0; return; }
      const ihw = img.h / img.w;
      let iu: number, iv: number, kx: number, ky: number, wrap = false;
      if (s.imageFit === 'tile') { iu = u - Math.floor(u); iv = v / (ihw * ar); iv -= Math.floor(iv); kx = 1; ky = 1 / (ihw * ar); wrap = true; }
      else {
        const ca0 = s.w / s.h, IW = ihw * ca0 < 1 ? s.h / ihw : s.w, IH = IW * ihw;
        iu = (u * P) / IW + 0.5; iv = (v * P) / IH + 0.5; kx = P / IW; ky = P / IH;
        iu = Math.min(1, Math.max(0, iu)); iv = Math.min(1, Math.max(0, iv));
      }
      const fx = iu * img.w - 0.5, fy = iv * img.h - 0.5, x0i = Math.floor(fx), y0i = Math.floor(fy), tx = fx - x0i, ty = fy - y0i;
      const ix = (i: number) => (wrap ? ((i % img.w) + img.w) % img.w : i < 0 ? 0 : i >= img.w ? img.w - 1 : i), iy = (j: number) => (wrap ? ((j % img.h) + img.h) % img.h : j < 0 ? 0 : j >= img.h ? img.h - 1 : j);
      const p00 = iy(y0i) * img.w + ix(x0i), p10 = iy(y0i) * img.w + ix(x0i + 1), p01 = iy(y0i + 1) * img.w + ix(x0i), p11 = iy(y0i + 1) * img.w + ix(x0i + 1);
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      o.h = img.hgt[p00] * w00 + img.hgt[p10] * w10 + img.hgt[p01] * w01 + img.hgt[p11] * w11;
      o.hu = (img.du[p00] * w00 + img.du[p10] * w10 + img.du[p01] * w01 + img.du[p11] * w11) * kx;
      o.hv = (img.dv[p00] * w00 + img.dv[p10] * w10 + img.dv[p01] * w01 + img.dv[p11] * w11) * ky;
    };
  }

  const warp = Math.min(1, Math.max(0, s.warp)), warped = warp > 0;
  const shaped = !warped ? raw : (u: number, v: number, o: PS) => {
    const wu = warp * 0.42 * gnoise(u * 0.31 + 11.3, v * 0.31 + 4.7, seed), wv = warp * 0.42 * gnoise(u * 0.31 + 2.1, v * 0.31 + 19.9, seed + 1);
    raw(u + wu, v + wv, o); o.cu -= wu; o.cv -= wv;
  };
  const useFd = warped || !analytic, ps = mk();
  const eval0 = useFd ? (u: number, v: number, o: PS) => {
    shaped(u, v, o);
    const h0 = o.h, cu = o.cu, cv = o.cv, t = FD_SCRATCH;
    shaped(u + e, v, t); const a1 = t.h; shaped(u, v + e, t); const c1 = t.h;
    o.h = h0; o.hu = (a1 - h0) / e; o.hv = (c1 - h0) / e; o.cu = cu; o.cv = cv;
  } : shaped;
  const { ou, ov, invert } = s;
  return {
    cells,
    at(x: number, y: number, o: HeightSample) {
      const dx = x - x0, dy = y - y0, u = (dx * ca + dy * sa) / P + ou, v = (-dx * sa + dy * ca) / P + ov;
      eval0(u, v, ps);
      let h = ps.h, hu = ps.hu, hv = ps.hv;
      if (invert) { h = 1 - h; hu = -hu; hv = -hv; }
      o.h = h; o.gx = hu * ca - hv * sa; o.gy = hu * sa + hv * ca;
      const du = ps.cu - ou, dv = ps.cv - ov;
      o.cx = x0 + (du * ca - dv * sa) * P; o.cy = y0 + (du * sa + dv * ca) * P;
    },
  };
}
