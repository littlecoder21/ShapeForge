import type { CurveSpec, RampStop } from './types';

/* Small, dependency-free maths used by every halftone subsystem. Everything here is deterministic: the same inputs
 * (including seeds) always produce the same numbers, which is what makes a halftone reproducible. */

export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;
export const clamp = (v: number, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, x: number) => {
  if (e0 === e1) return x < e0 ? 0 : 1;
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
export const fract = (v: number) => v - Math.floor(v);
export const mod = (a: number, n: number) => ((a % n) + n) % n;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer hash → 0…1. Stable per (x, y, seed): used for per-element randomness so it never flickers. */
export function hash2(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
export const hash1 = (n: number, seed = 0) => hash2(n, 0x1f3d, seed);

/** Smooth value noise, 0…1. */
export function valueNoise(x: number, y: number, seed = 0): number {
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed), c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
}
export function fbm(x: number, y: number, seed = 0, octaves = 4): number {
  let sum = 0, amp = 0.5, norm = 0, fx = x, fy = y;
  const oct = Math.max(1, Math.min(8, Math.round(octaves)));
  for (let i = 0; i < oct; i++) {
    sum += amp * valueNoise(fx, fy, seed + i * 101);
    norm += amp; amp *= 0.5; fx = fx * 2.03 + 17.1; fy = fy * 2.03 + 9.7;
  }
  return sum / norm;
}
export const ridged = (x: number, y: number, seed = 0, octaves = 4) => {
  let sum = 0, amp = 0.5, norm = 0, fx = x, fy = y;
  const oct = Math.max(1, Math.min(8, Math.round(octaves)));
  for (let i = 0; i < oct; i++) {
    sum += amp * (1 - Math.abs(valueNoise(fx, fy, seed + i * 53) * 2 - 1));
    norm += amp; amp *= 0.5; fx = fx * 2.1 + 3.3; fy = fy * 2.1 + 11.9;
  }
  return sum / norm;
};
/** Worley noise: distance to the nearest jittered cell point (0…~1) and that point's cell hash. */
export function cellular(x: number, y: number, seed = 0): { d: number; id: number } {
  const ix = Math.floor(x), iy = Math.floor(y);
  let best = 9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = ix + i, cy = iy + j;
    const px = cx + hash2(cx, cy, seed), py = cy + hash2(cx, cy, seed + 77);
    const d = Math.hypot(px - x, py - y);
    if (d < best) { best = d; id = hash2(cx, cy, seed + 5); }
  }
  return { d: Math.min(1, best), id };
}
/** Divergence-free direction from a noise potential (used by flow-style patterns and fields). */
export function curlNoise(x: number, y: number, seed = 0, octaves = 3): [number, number] {
  const e = 0.12;
  const n1 = fbm(x, y + e, seed, octaves), n2 = fbm(x, y - e, seed, octaves), n3 = fbm(x + e, y, seed, octaves), n4 = fbm(x - e, y, seed, octaves);
  return [(n1 - n2) / (2 * e), -(n3 - n4) / (2 * e)];
}

/* ───────────── curves ───────────── */

export const DEFAULT_CURVE: CurveSpec = { kind: 'linear', x1: 0.25, y1: 0.1, x2: 0.75, y2: 0.9, steps: 5, threshold: 0.5, invert: false };
export const curve = (over: Partial<CurveSpec> = {}): CurveSpec => ({ ...DEFAULT_CURVE, ...over });
const BEZIER: Record<string, [number, number, number, number]> = {
  'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1], 's-curve': [0.72, 0, 0.28, 1],
};
const LUT_SIZE = 256;
const lutCache = new Map<string, Float32Array>();

function bezierY(x1: number, y1: number, x2: number, y2: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  let u = x;
  for (let i = 0; i < 6; i++) {
    const fx = ((ax * u + bx) * u + cx) * u - x, dx = (3 * ax * u + 2 * bx) * u + cx;
    if (Math.abs(fx) < 1e-5) break;
    if (Math.abs(dx) < 1e-6) break;
    u -= fx / dx;
  }
  if (u < 0 || u > 1 || !Number.isFinite(u)) {
    let lo = 0, hi = 1; u = x;
    for (let i = 0; i < 24; i++) { const fx = ((ax * u + bx) * u + cx) * u; if (fx < x) lo = u; else hi = u; u = (lo + hi) / 2; }
  }
  return clamp(((ay * u + by) * u + cy) * u);
}

function curveKey(c: CurveSpec) {
  return c.kind === 'bezier' ? `b${c.x1.toFixed(3)},${c.y1.toFixed(3)},${c.x2.toFixed(3)},${c.y2.toFixed(3)}` : c.kind;
}
function lutFor(c: CurveSpec): Float32Array {
  const key = curveKey(c);
  let lut = lutCache.get(key);
  if (lut) return lut;
  lut = new Float32Array(LUT_SIZE + 1);
  const [x1, y1, x2, y2] = c.kind === 'bezier' ? [c.x1, c.y1, c.x2, c.y2] : BEZIER[c.kind] ?? [0, 0, 1, 1];
  for (let i = 0; i <= LUT_SIZE; i++) lut[i] = c.kind === 'linear' ? i / LUT_SIZE : bezierY(x1, y1, x2, y2, i / LUT_SIZE);
  if (lutCache.size > 200) lutCache.clear();
  lutCache.set(key, lut);
  return lut;
}

/** Evaluate a tonal response curve at t ∈ [0,1]. */
export function evalCurve(c: CurveSpec, t: number): number {
  const x = clamp(t);
  let y: number;
  switch (c.kind) {
    case 'threshold': y = smoothstep(c.threshold - 0.012, c.threshold + 0.012, x); break;
    case 'step': { const n = Math.max(2, Math.round(c.steps)); y = Math.min(n - 1, Math.floor(x * n)) / (n - 1); break; }
    case 'linear': y = x; break;
    default: {
      const lut = lutFor(c), f = x * LUT_SIZE, i = Math.min(LUT_SIZE - 1, Math.floor(f));
      y = lut[i] + (lut[i + 1] - lut[i]) * (f - i);
    }
  }
  return c.invert ? 1 - y : y;
}
export const isIdentityCurve = (c: CurveSpec) => c.kind === 'linear' && !c.invert;

/** Sample points of a curve for the editor preview. */
export function curveSamples(c: CurveSpec, n = 48): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) out.push([i / n, evalCurve(c, i / n)]);
  return out;
}

/* ───────────── colour ───────────── */

export type RGB = [number, number, number];
const hexCache = new Map<string, RGB>();
export function hexToRgb(hex: string): RGB {
  const hit = hexCache.get(hex);
  if (hit) return hit;
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  const rgb: RGB = Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [0, 0, 0];
  if (hexCache.size > 500) hexCache.clear();
  hexCache.set(hex, rgb);
  return rgb;
}
export const rgbToHex = (r: number, g: number, b: number) => `#${[r, g, b].map(v => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('')}`;
export const luminance = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
export const mixRgb = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export function rotateHue(rgb: RGB, degrees: number): RGB {
  const a = degrees * DEG, c = Math.cos(a), s = Math.sin(a);
  const [r, g, b] = rgb;
  return [
    clamp((0.213 + c * 0.787 - s * 0.213) * r + (0.715 - c * 0.715 - s * 0.715) * g + (0.072 - c * 0.072 + s * 0.928) * b, 0, 255),
    clamp((0.213 - c * 0.213 + s * 0.143) * r + (0.715 + c * 0.285 + s * 0.14) * g + (0.072 - c * 0.072 - s * 0.283) * b, 0, 255),
    clamp((0.213 - c * 0.213 - s * 0.787) * r + (0.715 - c * 0.715 + s * 0.715) * g + (0.072 + c * 0.928 + s * 0.072) * b, 0, 255),
  ];
}

/** 256-entry colour lookup for a ramp (flat Float32 r,g,b per entry, 0…255). */
export function buildRampLut(ramp: RampStop[]): Float32Array {
  const stops = [...ramp].sort((a, b) => a.pos - b.pos);
  const lut = new Float32Array(256 * 3);
  const list = stops.length ? stops : [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }];
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = list[0], b = list[list.length - 1];
    if (t <= a.pos) b = a; else if (t >= b.pos) a = b; else for (let k = 0; k < list.length - 1; k++) if (t >= list[k].pos && t <= list[k + 1].pos) { a = list[k]; b = list[k + 1]; break; }
    const span = b.pos - a.pos, f = span > 1e-6 ? (t - a.pos) / span : 0;
    const c = mixRgb(hexToRgb(a.color), hexToRgb(b.color), f);
    lut[i * 3] = c[0]; lut[i * 3 + 1] = c[1]; lut[i * 3 + 2] = c[2];
  }
  return lut;
}

/** Stable short hash of a string (used as a raster cache key). */
export function hashString(s: string): string {
  let h1 = 0xdeadbeef ^ s.length, h2 = 0x41c6ce57 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
