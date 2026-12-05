import type { Vec2 } from './types';

/* Small 2D / cubic-Bézier toolkit. Pure functions; no allocation tricks beyond what the editor needs per pointer move. */

export type Cubic = [Vec2, Vec2, Vec2, Vec2];

export const v2 = (x = 0, y = 0): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const lerp2 = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const len = (a: Vec2) => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
export const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
export const unit = (a: Vec2): Vec2 => { const l = Math.hypot(a.x, a.y); return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }; };
export const finite = (a: Vec2) => Number.isFinite(a.x) && Number.isFinite(a.y);

/** The cubic that is exactly the straight segment a→b (control points at the thirds). */
export const straight = (a: Vec2, b: Vec2): Cubic => [a, lerp2(a, b, 1 / 3), lerp2(a, b, 2 / 3), b];

export function cubicAt(c: Cubic, t: number): Vec2 {
  const s = 1 - t, a = s * s * s, b = 3 * s * s * t, d = 3 * s * t * t, e = t * t * t;
  return { x: a * c[0].x + b * c[1].x + d * c[2].x + e * c[3].x, y: a * c[0].y + b * c[1].y + d * c[2].y + e * c[3].y };
}

export function cubicTangent(c: Cubic, t: number): Vec2 {
  const s = 1 - t;
  return {
    x: 3 * s * s * (c[1].x - c[0].x) + 6 * s * t * (c[2].x - c[1].x) + 3 * t * t * (c[3].x - c[2].x),
    y: 3 * s * s * (c[1].y - c[0].y) + 6 * s * t * (c[2].y - c[1].y) + 3 * t * t * (c[3].y - c[2].y),
  };
}

/** de Casteljau split: two cubics that together trace exactly the original curve. */
export function splitCubic(c: Cubic, t: number): [Cubic, Cubic] {
  const ab = lerp2(c[0], c[1], t), bc = lerp2(c[1], c[2], t), cd = lerp2(c[2], c[3], t);
  const abc = lerp2(ab, bc, t), bcd = lerp2(bc, cd, t), m = lerp2(abc, bcd, t);
  return [[c[0], ab, abc, m], [m, bcd, cd, c[3]]];
}

/** Polyline of n+1 points along the curve. */
export function flattenCubic(c: Cubic, n: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) out.push(cubicAt(c, i / n));
  return out;
}

export function cubicLength(c: Cubic, n = 16): number {
  let total = 0, prev = c[0];
  for (let i = 1; i <= n; i++) { const p = cubicAt(c, i / n); total += dist(prev, p); prev = p; }
  return total;
}

/** Closest point on a cubic to p (coarse sampling, then golden refinement). */
export function closestOnCubic(c: Cubic, p: Vec2, samples = 24): { t: number; d: number; p: Vec2 } {
  let bestT = 0, bestD = Infinity;
  for (let i = 0; i <= samples; i++) {
    const t = i / samples, q = cubicAt(c, t), d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
    if (d < bestD) { bestD = d; bestT = t; }
  }
  let lo = Math.max(0, bestT - 1 / samples), hi = Math.min(1, bestT + 1 / samples);
  for (let i = 0; i < 14; i++) {
    const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3, qa = cubicAt(c, a), qb = cubicAt(c, b);
    if ((qa.x - p.x) ** 2 + (qa.y - p.y) ** 2 < (qb.x - p.x) ** 2 + (qb.y - p.y) ** 2) hi = b; else lo = a;
  }
  const t = (lo + hi) / 2, q = cubicAt(c, t);
  return { t, d: dist(q, p), p: q };
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const roundTo = (v: number, step: number) => Math.round(v / step) * step;
/** Rounds to 3 decimals: stored geometry stays compact and JSON diffs stay readable. */
export const r3 = (v: number) => Math.round(v * 1000) / 1000 + 0; // `+ 0` turns -0 into 0 so saved files and comparisons never see a negative zero

/** Even-odd test: is p inside the polygon? */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x, aby = b.y - a.y, l2 = abx * abx + aby * aby;
  const t = l2 > 0 ? clamp(((p.x - a.x) * abx + (p.y - a.y) * aby) / l2, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}
