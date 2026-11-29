import { clamp, DEG, hash1, lerp, mulberry32, smoothstep, TAU, valueNoise } from './math';
import type { DeformItem, ShapeConfig, ShapeType } from './types';

/* ═══════════ Shape engine ═══════════
 * Every shape is a closed outline of N points normalised so its bounding box is ±0.5 (a shape of "size s" is s wide).
 * All shapes resample to the same N, so ANY two shapes can be morphed point-by-point, and deformation operates on the
 * outline itself — which means morphing and deformation change the geometry that is actually drawn and exported.
 */

export type Pt = [number, number];
export interface Outline {
  /** interleaved x,y of the outer contour (counter-clockwise) */
  pts: Float32Array;
  /** scale of the inner contour (0 = solid). The hole is the same outline scaled about the centre. */
  hole: number;
  /** draw as an outline only (hollow circle / hollow square) */
  strokeOnly: boolean;
}

const poly = (n: number, r = 0.5, rot = -Math.PI / 2): Pt[] => Array.from({ length: n }, (_, i) => [Math.cos(rot + (i / n) * TAU) * r, Math.sin(rot + (i / n) * TAU) * r]);
const star = (points: number, inner: number, r = 0.5): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i < points * 2; i++) { const a = -Math.PI / 2 + (i / (points * 2)) * TAU, rr = i % 2 ? r * inner : r; out.push([Math.cos(a) * rr, Math.sin(a) * rr]); }
  return out;
};
const plus = (arm = 0.17): Pt[] => {
  const a = arm, b = 0.5;
  return [[-a, -b], [a, -b], [a, -a], [b, -a], [b, a], [a, a], [a, b], [-a, b], [-a, a], [-b, a], [-b, -a], [-a, -a]];
};
const rotatePts = (p: Pt[], deg: number): Pt[] => { const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG); return p.map(([x, y]) => [x * c - y * s, x * s + y * c]); };

/* ───────────── polygon utilities ───────────── */

const signedArea = (p: Pt[]) => { let a = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; a += x1 * y2 - x2 * y1; } return a / 2; };

/** Round every corner of a closed polygon. `radius` is a fraction (0…1) of the shortest adjacent half-edge. */
export function roundCorners(p: Pt[], radius: number, segs = 6): Pt[] {
  if (radius <= 0.001 || p.length < 3) return p;
  const out: Pt[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length];
    const l1 = Math.hypot(a[0] - b[0], a[1] - b[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 < 1e-6 || l2 < 1e-6) { out.push(b); continue; }
    const d = Math.min(l1, l2) * 0.5 * clamp(radius);
    const p1: Pt = [b[0] + ((a[0] - b[0]) / l1) * d, b[1] + ((a[1] - b[1]) / l1) * d], p2: Pt = [b[0] + ((c[0] - b[0]) / l2) * d, b[1] + ((c[1] - b[1]) / l2) * d];
    for (let s = 0; s <= segs; s++) { const t = s / segs, u = 1 - t; out.push([u * u * p1[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p1[1] + 2 * u * t * b[1] + t * t * p2[1]]); }
  }
  return out;
}

/**
 * Resample a closed polygon to exactly n points. Polygons with few vertices (triangle, star, diamond …) keep every
 * original corner, so tips stay crisp; polygons with many vertices (circles, organic contours) are sampled evenly by arc
 * length. The result starts at the point nearest the +x axis so any two shapes line up for point-wise morphing.
 */
export function resample(p: Pt[], n: number): Float32Array {
  const pts = signedArea(p) < 0 ? [...p].reverse() : p;
  const m = pts.length, len: number[] = [0];
  for (let i = 0; i < m; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % m]; len.push(len[i] + Math.hypot(x2 - x1, y2 - y1)); }
  const total = len[m] || 1;
  const out = new Float32Array(n * 2);
  if (m < n) {
    // vertex-preserving: every edge gets a share of the n points proportional to its length, starting on its vertex
    const counts = new Array<number>(m);
    let sum = 0;
    for (let i = 0; i < m; i++) { counts[i] = Math.max(1, Math.floor((n * (len[i + 1] - len[i])) / total)); sum += counts[i]; }
    while (sum < n) { let bi = 0, bv = -1; for (let i = 0; i < m; i++) { const v = (len[i + 1] - len[i]) / counts[i]; if (v > bv) { bv = v; bi = i; } } counts[bi]++; sum++; }
    while (sum > n) { let bi = -1, bv = Infinity; for (let i = 0; i < m; i++) if (counts[i] > 1) { const v = (len[i + 1] - len[i]) / counts[i]; if (v < bv) { bv = v; bi = i; } } if (bi < 0) break; counts[bi]--; sum--; }
    let k = 0;
    for (let i = 0; i < m && k < n; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % m];
      for (let c = 0; c < counts[i] && k < n; c++, k++) { const t = c / counts[i]; out[k * 2] = x1 + (x2 - x1) * t; out[k * 2 + 1] = y1 + (y2 - y1) * t; }
    }
  } else {
    let seg = 0;
    for (let k = 0; k < n; k++) {
      const d = ((k / n) * total) % total;
      while (seg < m - 1 && len[seg + 1] < d) seg++;
      const [x1, y1] = pts[seg], [x2, y2] = pts[(seg + 1) % m], span = len[seg + 1] - len[seg], t = span > 1e-9 ? (d - len[seg]) / span : 0;
      out[k * 2] = x1 + (x2 - x1) * t; out[k * 2 + 1] = y1 + (y2 - y1) * t;
    }
  }
  // rotate the ring so index 0 is the point nearest the +x axis (measured from the centroid)
  let cx = 0, cy = 0; for (let k = 0; k < n; k++) { cx += out[k * 2]; cy += out[k * 2 + 1]; } cx /= n; cy /= n;
  let first = 0, best = Infinity;
  for (let k = 0; k < n; k++) { const a = Math.atan2(out[k * 2 + 1] - cy, out[k * 2] - cx), v = Math.abs(a); if (v < best - 1e-6) { best = v; first = k; } }
  if (first === 0) return out;
  const rot = new Float32Array(n * 2);
  for (let k = 0; k < n; k++) { const j = (k + first) % n; rot[k * 2] = out[j * 2]; rot[k * 2 + 1] = out[j * 2 + 1]; }
  return rot;
}

function normalise(a: Float32Array): void {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < a.length; i += 2) { x0 = Math.min(x0, a[i]); x1 = Math.max(x1, a[i]); y0 = Math.min(y0, a[i + 1]); y1 = Math.max(y1, a[i + 1]); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, k = 1 / Math.max(1e-6, Math.max(x1 - x0, y1 - y0));
  for (let i = 0; i < a.length; i += 2) { a[i] = (a[i] - cx) * k; a[i + 1] = (a[i + 1] - cy) * k; }
}

/* ───────────── SVG path import ───────────── */

/** Flatten an SVG path `d` string to a single closed polygon (first sub-path). Supports M L H V C S Q T A Z, absolute and relative. */
export function flattenSvgPath(d: string): Pt[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  const out: Pt[] = [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, prev = '';
  const nextNum = () => Number(tokens[i++]);
  const hasNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]);
  const cubic = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    for (let s = 1; s <= 14; s++) { const t = s / 14, u = 1 - t; out.push([u ** 3 * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t ** 3 * x3, u ** 3 * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t ** 3 * y3]); }
  };
  let guard = 0;
  while (i < tokens.length && guard++ < 20000) {
    if (/^[a-zA-Z]$/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    if (C === 'Z') { x = sx; y = sy; if (out.length > 2) break; continue; }
    if (!hasNum()) { if (!/^[a-zA-Z]$/.test(tokens[i] ?? '')) break; continue; }
    switch (C) {
      case 'M': { const nx = nextNum() + (rel ? x : 0), ny = nextNum() + (rel ? y : 0); if (out.length > 2) { i = tokens.length; break; } x = sx = nx; y = sy = ny; out.push([x, y]); cmd = rel ? 'l' : 'L'; prev = 'M'; break; }
      case 'L': { x = nextNum() + (rel ? x : 0); y = nextNum() + (rel ? y : 0); out.push([x, y]); prev = 'L'; break; }
      case 'H': { x = nextNum() + (rel ? x : 0); out.push([x, y]); prev = 'L'; break; }
      case 'V': { y = nextNum() + (rel ? y : 0); out.push([x, y]); prev = 'L'; break; }
      case 'C': { const x1 = nextNum() + (rel ? x : 0), y1 = nextNum() + (rel ? y : 0), x2 = nextNum() + (rel ? x : 0), y2 = nextNum() + (rel ? y : 0), x3 = nextNum() + (rel ? x : 0), y3 = nextNum() + (rel ? y : 0); cubic(x, y, x1, y1, x2, y2, x3, y3); px = x2; py = y2; x = x3; y = y3; prev = 'C'; break; }
      case 'S': { const x2 = nextNum() + (rel ? x : 0), y2 = nextNum() + (rel ? y : 0), x3 = nextNum() + (rel ? x : 0), y3 = nextNum() + (rel ? y : 0); const x1 = prev === 'C' ? 2 * x - px : x, y1 = prev === 'C' ? 2 * y - py : y; cubic(x, y, x1, y1, x2, y2, x3, y3); px = x2; py = y2; x = x3; y = y3; prev = 'C'; break; }
      case 'Q': { const qx = nextNum() + (rel ? x : 0), qy = nextNum() + (rel ? y : 0), x3 = nextNum() + (rel ? x : 0), y3 = nextNum() + (rel ? y : 0); cubic(x, y, x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x3 + (2 / 3) * (qx - x3), y3 + (2 / 3) * (qy - y3), x3, y3); px = qx; py = qy; x = x3; y = y3; prev = 'Q'; break; }
      case 'T': { const x3 = nextNum() + (rel ? x : 0), y3 = nextNum() + (rel ? y : 0); const qx = prev === 'Q' ? 2 * x - px : x, qy = prev === 'Q' ? 2 * y - py : y; cubic(x, y, x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), x3 + (2 / 3) * (qx - x3), y3 + (2 / 3) * (qy - y3), x3, y3); px = qx; py = qy; x = x3; y = y3; prev = 'Q'; break; }
      case 'A': {
        let rx = Math.abs(nextNum()), ry = Math.abs(nextNum()); const rot = nextNum() * DEG, large = nextNum() !== 0, sweep = nextNum() !== 0;
        const ex = nextNum() + (rel ? x : 0), ey = nextNum() + (rel ? y : 0);
        if (rx < 1e-9 || ry < 1e-9) { out.push([ex, ey]); x = ex; y = ey; break; }
        const c = Math.cos(rot), s = Math.sin(rot), dx = (x - ex) / 2, dy = (y - ey) / 2, x1p = c * dx + s * dy, y1p = -s * dx + c * dy;
        const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
        if (lam > 1) { const k = Math.sqrt(lam); rx *= k; ry *= k; }
        const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p, den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
        const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (den || 1)));
        const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx, cx = c * cxp - s * cyp + (x + ex) / 2, cy = s * cxp + c * cyp + (y + ey) / 2;
        const ang = (ux: number, uy: number, vx: number, vy: number) => { const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy); return a; };
        const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry); let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
        if (!sweep && dth > 0) dth -= TAU; else if (sweep && dth < 0) dth += TAU;
        for (let k = 1; k <= 18; k++) { const t = th1 + (dth * k) / 18, ex2 = rx * Math.cos(t), ey2 = ry * Math.sin(t); out.push([c * ex2 - s * ey2 + cx, s * ex2 + c * ey2 + cy]); }
        x = ex; y = ey; prev = 'A'; break;
      }
      default: i = tokens.length;
    }
  }
  return out.filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
}

/* ───────────── shape library ───────────── */

/** random smooth radial contour: harmonics 2…hMax with seeded amplitude / phase */
function harmonicContour(seed: number, amount: number, hMax: number, smooth: number, n = 72, bias = 0): Pt[] {
  const rng = mulberry32(seed * 977 + 5);
  const coef: [number, number][] = [];
  for (let k = 1; k <= hMax; k++) coef.push([(rng() - 0.5) * 2 / Math.pow(k, 0.6 + smooth * 1.4), rng() * TAU]);
  return Array.from({ length: n }, (_, i) => {
    const th = (i / n) * TAU;
    let r = 1 + bias * Math.cos(th);
    coef.forEach(([a, ph], j) => { r += amount * 0.55 * a * Math.cos((j + 1 + (bias ? 0 : 1)) * th + ph); });
    r = clamp(r, 0.35, 1.8) * 0.5;
    return [Math.cos(th) * r, Math.sin(th) * r] as Pt;
  });
}
function superellipse(p: number, n = 72): Pt[] {
  return Array.from({ length: n }, (_, i) => { const th = (i / n) * TAU, c = Math.cos(th), s = Math.sin(th); return [Math.sign(c) * Math.abs(c) ** (2 / p) * 0.5, Math.sign(s) * Math.abs(s) ** (2 / p) * 0.5] as Pt; });
}

const ROUNDED = new Set<ShapeType>(['rounded-square', 'rounded-rectangle']);
const ORGANIC = new Set<ShapeType>(['blob', 'pebble', 'soft-irregular', 'organic-polygon', 'liquid', 'distorted-circle', 'random-contour']);
export const isOrganicShape = (t: ShapeType) => ORGANIC.has(t);

/** the un-rounded base polygon of a shape, bounding box ≈ ±0.5 */
function basePolygon(cfg: ShapeConfig, type: ShapeType, variant: number): Pt[] {
  const seed = cfg.seed + variant * 131;
  switch (type) {
    case 'circle': case 'ring': case 'hollow-circle': return poly(72, 0.5, 0);
    case 'ellipse': return poly(72, 0.5, 0).map(([x, y]) => [x, y * 0.62] as Pt);
    case 'square': case 'rounded-square': case 'hollow-square': return [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
    case 'rectangle': case 'rounded-rectangle': return [[-0.5, -0.31], [0.5, -0.31], [0.5, 0.31], [-0.5, 0.31]];
    case 'diamond': return [[0, -0.5], [0.5, 0], [0, 0.5], [-0.5, 0]];
    case 'triangle': return poly(3);
    case 'hexagon': return poly(6, 0.5, 0);
    case 'pentagon': return poly(5);
    case 'octagon': return poly(8, 0.5, Math.PI / 8);
    case 'polygon': return poly(Math.max(3, cfg.sides), 0.5, -Math.PI / 2);
    case 'star': return star(Math.max(3, cfg.points), cfg.innerRatio);
    case 'plus': return plus(0.17);
    case 'cross': return rotatePts(plus(0.17), 45);
    case 'chevron': return [[-0.5, -0.5], [0, 0.05], [0.5, -0.5], [0.5, -0.1], [0, 0.5], [-0.5, -0.1]];
    case 'burst': return star(Math.max(5, cfg.arms), Math.min(0.75, cfg.innerRatio + 0.2));
    case 'radiating': {
      const n = Math.max(4, cfg.arms), out: Pt[] = [], w = (Math.PI / n) * 0.34;
      for (let k = 0; k < n; k++) { const a = -Math.PI / 2 + (k / n) * TAU; out.push([Math.cos(a - w) * 0.5 * cfg.innerRatio, Math.sin(a - w) * 0.5 * cfg.innerRatio], [Math.cos(a) * 0.5, Math.sin(a) * 0.5], [Math.cos(a + w) * 0.5 * cfg.innerRatio, Math.sin(a + w) * 0.5 * cfg.innerRatio]); }
      return out;
    }
    case 'blob': return harmonicContour(seed, cfg.irregularity * 1.3, 4, cfg.smoothness);
    case 'pebble': return superellipse(2.6).map(([x, y]) => { const k = 1 + cfg.irregularity * 0.12 * Math.sin(Math.atan2(y, x) * 2 + seed); return [x * k, y * k * 0.86] as Pt; });
    case 'soft-irregular': return harmonicContour(seed + 3, cfg.irregularity * 0.75, 5, Math.max(0.55, cfg.smoothness));
    case 'organic-polygon': {
      const rng = mulberry32(seed + 17), n = Math.max(4, cfg.sides + 1);
      return Array.from({ length: n }, (_, i) => { const a = (i / n) * TAU + (rng() - 0.5) * cfg.irregularity * (TAU / n), r = 0.5 * (1 - cfg.irregularity * 0.4 * rng()); return [Math.cos(a) * r, Math.sin(a) * r] as Pt; });
    }
    case 'liquid': return harmonicContour(seed + 29, cfg.irregularity * 0.9, 3, cfg.smoothness, 72, 0.22 + cfg.irregularity * 0.25);
    case 'distorted-circle': {
      const rng = mulberry32(seed + 41), ph = Array.from({ length: 4 }, () => rng() * TAU);
      return Array.from({ length: 96 }, (_, i) => { const th = (i / 96) * TAU; let r = 1; for (let k = 0; k < 4; k++) r += cfg.edgeIrregularity * 0.9 * (0.5 / (k + 1)) * Math.sin((6 + k * 3) * th + ph[k]); return [Math.cos(th) * 0.5 * r, Math.sin(th) * 0.5 * r] as Pt; });
    }
    case 'random-contour': return harmonicContour(seed + 53, cfg.irregularity * 1.5, 7, cfg.smoothness * 0.5);
    case 'custom-svg': { const p = flattenSvgPath(cfg.customPath); return p.length >= 3 ? p : poly(72, 0.5, 0); }
    case 'custom-polygon': return cfg.customPoints.length >= 3 ? cfg.customPoints.map(([x, y]) => [x, y] as Pt) : poly(3);
  }
}

/** Build the outline of one shape. `n` is the vertex count; `variant` selects a seeded variation of organic shapes. */
export function buildOutline(cfg: ShapeConfig, type: ShapeType, n: number, variant = 0): Outline {
  let p = basePolygon(cfg, type, variant);
  const hasCorners = !isOrganicShape(type) && type !== 'circle' && type !== 'ellipse' && type !== 'ring' && type !== 'hollow-circle';
  const cornerR = ROUNDED.has(type) ? Math.max(cfg.cornerRadius, 0.55) : cfg.cornerRadius;
  if (hasCorners && cornerR > 0.001) p = roundCorners(p, cornerR);
  let pts = resample(p, n);
  normalise(pts);
  // roundness: blend toward the ellipse that has the same bounding box
  if (cfg.roundness > 0.001) {
    let ax = 0, ay = 0;
    for (let i = 0; i < pts.length; i += 2) { ax = Math.max(ax, Math.abs(pts[i])); ay = Math.max(ay, Math.abs(pts[i + 1])); }
    for (let k = 0; k < n; k++) {
      const th = Math.atan2(pts[k * 2 + 1] / Math.max(ay, 1e-6), pts[k * 2] / Math.max(ax, 1e-6)), ex = Math.cos(th) * ax, ey = Math.sin(th) * ay;
      pts[k * 2] = lerp(pts[k * 2], ex, cfg.roundness); pts[k * 2 + 1] = lerp(pts[k * 2 + 1], ey, cfg.roundness);
    }
  }
  // edge irregularity on any non-organic shape
  if (cfg.edgeIrregularity > 0.001 && type !== 'distorted-circle') {
    for (let k = 0; k < n; k++) {
      const r = 1 + (valueNoise(k * 0.55, cfg.seed + variant * 7, 3) - 0.5) * cfg.edgeIrregularity * 0.9;
      pts[k * 2] *= r; pts[k * 2 + 1] *= r;
    }
  }
  const forcedHollow = type === 'ring' ? Math.max(cfg.hollow, 1) : cfg.hollow;
  return { pts, hole: forcedHollow > 0.01 ? clamp(cfg.innerScale * forcedHollow, 0.02, 0.96) : 0, strokeOnly: type === 'hollow-circle' || type === 'hollow-square' };
}

export function morphOutlines(a: Float32Array, b: Float32Array, t: number): Float32Array {
  if (t <= 0) return a;
  const out = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] + (b[i] - a[i]) * t;
  return out;
}

/** True when the shape can be drawn with a native primitive (fast path + compact SVG). */
export function primitiveOf(cfg: ShapeConfig, type: ShapeType): { kind: 'ellipse' | 'rect'; rx: number; ry: number; r: number } | null {
  if (cfg.edgeIrregularity > 0.001 || cfg.roundness > 0.001 || cfg.hollow > 0.01) return null;
  if (type === 'circle') return { kind: 'ellipse', rx: 0.5, ry: 0.5, r: 0 };
  if (type === 'ellipse') return { kind: 'ellipse', rx: 0.5, ry: 0.31, r: 0 };
  if (type === 'square' && cfg.cornerRadius <= 0.001) return { kind: 'rect', rx: 0.5, ry: 0.5, r: 0 };
  if (type === 'rectangle' && cfg.cornerRadius <= 0.001) return { kind: 'rect', rx: 0.5, ry: 0.31, r: 0 };
  return null;
}

/** Cache of outlines so organic variants are built once and reused by every element. */
export class ShapeBank {
  private cache = new Map<string, Outline>();
  constructor(private cfg: ShapeConfig, readonly n: number, readonly variants = 12) {}
  get(type: ShapeType, variant: number): Outline {
    const v = isOrganicShape(type) ? ((variant % this.variants) + this.variants) % this.variants : 0;
    const key = `${type}:${v}`;
    let o = this.cache.get(key);
    if (!o) { o = buildOutline(this.cfg, type, this.n, v); this.cache.set(key, o); }
    return o;
  }
}

/* ───────────── deformation ───────────── */

export interface DeformContext {
  /** per-element random 0…1 */
  rand: number;
  /** element position as 0…1 of the canvas */
  nx: number; ny: number;
  /** field-driven multiplier for all deformation (1 = none) */
  scale: number;
  /** local flow / pattern direction in radians, used by "directional" */
  flow: number;
}

const rot2 = (x: number, y: number, a: number): Pt => { const c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
const noise1 = (t: number, seed: number) => valueNoise(t, seed * 0.37, seed) * 2 - 1;

/** Deform an outline in place (points are in ±0.5 space). */
export function deformOutline(pts: Float32Array, items: DeformItem[], ctx: DeformContext): void {
  for (const item of items) {
    if (!item.enabled || Math.abs(item.amount) < 1e-4) continue;
    const r1 = hash1(Math.floor(ctx.rand * 1e6), item.seed), r2 = hash1(Math.floor(ctx.rand * 1e6) + 7, item.seed);
    let spatial = 1;
    switch (item.spatial) {
      case 'x': spatial = ctx.nx; break;
      case 'y': spatial = ctx.ny; break;
      case 'radial': spatial = clamp(Math.hypot(ctx.nx - 0.5, ctx.ny - 0.5) * 2); break;
      case 'noise': spatial = valueNoise(ctx.nx * 4 + item.seed, ctx.ny * 4, item.seed + 2); break;
    }
    const a = item.amount * ctx.scale * spatial * (1 + (r1 * 2 - 1) * item.randomness);
    const dir = item.direction * DEG, xs = item.xStrength, ys = item.yStrength, f = item.frequency, ph = item.phase * DEG, sc = item.scale;
    const flowDir = item.type === 'directional' ? ctx.flow : dir;
    for (let i = 0; i < pts.length; i += 2) {
      const u = pts[i] * 2, v = pts[i + 1] * 2, rho = Math.hypot(u, v), th = Math.atan2(v, u);
      let nx = u, ny = v;
      const [s0, t0] = rot2(u, v, -flowDir);
      let s = s0, t = t0;
      switch (item.type) {
        case 'squeeze': s *= 1 - a * xs * 0.6; t *= 1 + a * ys * 0.35; [nx, ny] = rot2(s, t, flowDir); break;
        case 'stretch': s *= 1 + a * xs * 0.8; t *= 1 - a * ys * 0.25; [nx, ny] = rot2(s, t, flowDir); break;
        case 'directional': s *= 1 + a * xs * 0.9; t /= 1 + Math.abs(a) * ys * 0.4; [nx, ny] = rot2(s, t, flowDir); break;
        case 'twist': [nx, ny] = rot2(u, v, a * Math.PI * 0.5 * (0.3 + rho) * xs); break;
        case 'taper': t *= 1 - a * 0.7 * (s + 1) / 2 * xs; [nx, ny] = rot2(s, t, flowDir); break;
        case 'bulge': { const k = 1 + a * 0.6 * Math.max(0, Math.cos(th - dir)) * xs; nx = u * k; ny = v * k; break; }
        case 'pinch': { const k = 1 - a * 0.5 * Math.max(0, Math.cos(th - dir)) ** 2 * xs; nx = u * k; ny = v * k; break; }
        case 'ripple': { const k = 1 + a * 0.25 * Math.sin(f * th + ph + r2 * TAU * item.randomness); nx = u * k; ny = v * k; break; }
        case 'wave': nx = u + a * 0.3 * xs * Math.sin(f * v * sc + ph); ny = v + a * 0.3 * ys * Math.sin(f * u * sc + ph); break;
        case 'organic': nx = u + (valueNoise(u * f * 0.6 * sc + item.seed, v * f * 0.6 * sc, item.seed) - 0.5) * a * xs * 1.1; ny = v + (valueNoise(u * f * 0.6 * sc + 41, v * f * 0.6 * sc + 17, item.seed + 1) - 0.5) * a * ys * 1.1; break;
        case 'noise': nx = u + (valueNoise(u * f * 1.8 * sc + r1 * 50, v * f * 1.8 * sc, item.seed + 3) - 0.5) * a * xs * 0.8; ny = v + (valueNoise(u * f * 1.8 * sc + 9, v * f * 1.8 * sc + r2 * 50, item.seed + 4) - 0.5) * a * ys * 0.8; break;
        case 'roughness': { const k = 1 + a * 0.3 * noise1(th * f * (1.4 - item.smoothness) * sc + r1 * 40, item.seed); nx = u * k; ny = v * k; break; }
        case 'asymmetry': { const side = r2 < 0.5 ? -1 : 1, k = 1 + a * 0.4 * Math.tanh(s * 1.6 * side) * xs; s *= k; [nx, ny] = rot2(s, t, flowDir); break; }
        case 'irregular': {
          let k = 1;
          for (let h = 2; h <= 4; h++) k += a * 0.18 * ((hash1(h * 31 + Math.floor(ctx.rand * 1e5), item.seed) * 2 - 1) / Math.pow(h, 0.5 + item.smoothness)) * Math.cos(h * th + hash1(h + 9, item.seed + Math.floor(ctx.rand * 1e5)) * TAU);
          nx = u * k; ny = v * k; break;
        }
        case 'morph': break; // handled by the morph engine
      }
      // limit where the deformation acts: centre vs edge
      let w = 1;
      if (item.center > 0) w *= lerp(1, 1 - smoothstep(0, 1.1, rho), item.center);
      if (item.edge > 0) w *= lerp(1, smoothstep(0.25, 1.1, rho), item.edge);
      nx = u + (nx - u) * w; ny = v + (ny - v) * w;
      const m = Math.hypot(nx, ny);
      if (m > 2.6) { nx *= 2.6 / m; ny *= 2.6 / m; }
      pts[i] = nx / 2; pts[i + 1] = ny / 2;
    }
  }
}
