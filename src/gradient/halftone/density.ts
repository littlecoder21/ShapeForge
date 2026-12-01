import { cellular, clamp, DEG, evalCurve, fbm, isIdentityCurve, lerp, ridged, smoothstep, TAU } from './math';
import { createGate, createZone, type ZoneFn } from './masks';
import { decodePaint, samplePaint } from './paint';
import type { DensityConfig, DensityOp, DensityZone } from './types';

/* ═══════════ Spatial density engine ═══════════
 * Density is "how likely a dot of the pattern is to survive" at a position. The pattern gives every dot a stable random
 * rank; a dot is kept when rank < density(x, y). The engine computes that value from a stack of operations (increase,
 * reduce, multiply, offset, threshold, invert, remap, smooth, quantize, falloff, clamp — each driven by a source such as
 * noise, a gradient, the image tone or the painted map), then density zones, then the painted density channel. The ops stack
 * and reorder exactly like warp items. Values above 1 are meaningful: they ask for finer infill dots (see `canBoost`).
 */

export interface DensityEnv {
  W: number; H: number;
  /** mapped tone (0…1) of the layer source at a position */
  tone?: (x: number, y: number) => number;
  /** summed field strength (0…1) at a position */
  field?: (x: number, y: number) => number;
}
export interface DensityEngine {
  /** density at (x, y) starting from `base`; `rand` is the element's stable random (0…1) */
  at(x: number, y: number, base: number, rand: number): number;
  /** painted dot-size multiplier (1 = none) */
  sizeAt: ((x: number, y: number) => number) | null;
  /** painted spacing displacement in px (needs the local pitch) */
  spacingAt: ((x: number, y: number, pitch: number, out: Float64Array) => void) | null;
  /** can the density exceed 1 somewhere? then finer infill dots are worth generating */
  canBoost: boolean;
  /** does any op read the image tone (so the point cache must depend on the source)? */
  usesTone: boolean;
}

type Src = (x: number, y: number, rand: number) => number;

function opSource(op: DensityOp, env: DensityEnv, paintDensity: ((x: number, y: number) => number) | null): Src {
  const { W, H } = env, minSide = Math.min(W, H);
  const scale = Math.max(4, op.scale), ang = op.angle * DEG, ca = Math.cos(ang), sa = Math.sin(ang), seed = op.seed;
  const cx = (op.cx / 100) * W, cy = (op.cy / 100) * H, R = Math.max(1, (op.radius / 100) * minSide);
  const len = Math.abs(W * ca) + Math.abs(H * sa) || 1;
  let f: Src;
  switch (op.source) {
    case 'none': f = () => 1; break;
    case 'tone': f = env.tone ? (x, y) => env.tone!(x, y) : () => 0.5; break;
    case 'noise': f = (x, y) => fbm(x / scale + 3.1, y / scale + 7.7, seed, 3); break;
    case 'ridged': f = (x, y) => ridged(x / scale + 3.1, y / scale + 7.7, seed, 3); break;
    case 'cellular': f = (x, y) => clamp(cellular(x / scale, y / scale, seed).d); break;
    case 'linear': f = (x, y) => clamp(((x - W / 2) * ca + (y - H / 2) * sa) / len + 0.5); break;
    case 'radial': f = (x, y) => clamp(Math.hypot(x - cx, y - cy) / R); break;
    case 'angular': f = (x, y) => { const t = (Math.atan2(y - cy, x - cx) - ang) / TAU; return t - Math.floor(t); }; break;
    case 'stripes': f = (x, y) => 0.5 + 0.5 * Math.sin(TAU * (((x - cx) * ca + (y - cy) * sa) / scale)); break;
    case 'waves': f = (x, y) => 0.5 + 0.5 * Math.sin(TAU * (((x - cx) * ca + (y - cy) * sa) / scale) + 2 * Math.sin(TAU * ((-(x - cx) * sa + (y - cy) * ca) / (scale * 1.7)))); break;
    case 'checker': f = (x, y) => (((Math.floor(((x - cx) * ca + (y - cy) * sa) / scale) + Math.floor((-(x - cx) * sa + (y - cy) * ca) / scale)) & 1) ? 1 : 0); break;
    case 'edge': f = (x, y) => clamp(Math.min(x, W - x, y, H - y) / (minSide / 2)); break;
    case 'random': f = (_x, _y, r) => r; break;
    case 'paint': f = paintDensity ? (x, y) => clamp((paintDensity(x, y) + 1) / 2) : () => 0.5; break;
    case 'field': f = env.field ? (x, y) => clamp(env.field!(x, y)) : () => 0.5; break;
  }
  const shaped = !isIdentityCurve(op.curve);
  return (x, y, r) => {
    let s = f(x, y, r);
    if (op.invert) s = 1 - s;
    return shaped ? evalCurve(op.curve, clamp(s)) : s;
  };
}

function applyOp(op: DensityOp, v: number, s: number, x: number, y: number, W: number, H: number): number {
  const a = op.amount, a1 = Math.min(1, Math.abs(a));
  switch (op.type) {
    case 'increase': return v + a * s;
    case 'reduce': return v - a * s;
    case 'multiply': return v * Math.max(0, 1 + a * (s * 2 - 1));
    case 'offset': return v + (op.source === 'none' ? a : a * (s * 2 - 1));
    case 'threshold': { const soft = Math.max(0.001, op.softness * 0.5); return lerp(v, smoothstep(op.threshold - soft, op.threshold + soft, v), a1); }
    case 'invert': return lerp(v, 1 - v, a1);
    case 'remap': { const t = clamp((v - op.lo) / Math.max(1e-3, op.hi - op.lo)); return lerp(v, op.outLo + (op.outHi - op.outLo) * t, a1); }
    case 'smooth': { const c = clamp(v); return lerp(v, c * c * (3 - 2 * c), a1); }
    case 'quantize': { const n = Math.max(2, op.steps), c = clamp(v); return lerp(v, Math.min(n - 1, Math.floor(c * n)) / (n - 1), a1); }
    case 'falloff': {
      const minSide = Math.min(W, H), n = Math.hypot(x - (op.cx / 100) * W, y - (op.cy / 100) * H) / Math.max(1, (op.radius / 100) * minSide), t = smoothstep(0, 1, n);
      return v * (1 - a * (op.invert ? 1 - t : t));
    }
    case 'clamp': return clamp(v, op.lo, op.hi);
  }
}

function applyZone(z: DensityZone, cov: number, v: number): number {
  const s = cov * z.strength;
  if (s <= 0) return v;
  switch (z.blend) {
    case 'add': return v + z.offset * s;
    case 'replace': return lerp(v, z.offset, s);
    case 'max': return Math.max(v, lerp(v, v * z.multiplier + z.offset, s));
    case 'min': return Math.min(v, lerp(v, v * z.multiplier + z.offset, s));
    default: return lerp(v, v * z.multiplier + z.offset, s);
  }
}

/** Build the engine for a layer, or null when density control is off and nothing is painted. */
export function createDensityEngine(cfg: DensityConfig, env: DensityEnv): DensityEngine | null {
  const { W, H } = env;
  const paint = cfg.paintEnabled ? decodePaint(cfg.paint) : null;
  const hasPaint = !!paint && (cfg.paint.density || cfg.paint.size || cfg.paint.spacing);
  const ops = cfg.enabled ? cfg.ops.filter(o => o.enabled) : [];
  const zones = cfg.enabled ? cfg.zones.filter(z => z.enabled && z.strength > 0) : [];
  if (!ops.length && !zones.length && !hasPaint) return null;

  const ps = Math.max(0, cfg.paintStrength);
  const sampleD = hasPaint && cfg.paint.density ? (x: number, y: number) => samplePaint(paint!.density, paint!.w, paint!.h, x / W, y / H) : null;
  const sampleS = hasPaint && cfg.paint.size ? (x: number, y: number) => samplePaint(paint!.size, paint!.w, paint!.h, x / W, y / H) : null;
  const sampleP = hasPaint && cfg.paint.spacing ? (x: number, y: number) => samplePaint(paint!.spacing, paint!.w, paint!.h, x / W, y / H) : null;

  const compiled = ops.map(op => ({ op, src: opSource(op, env, sampleD), gate: createGate(op.influence, W, H) }));
  const zoneFns = zones.map(z => ({ z, fn: createZone(z.zone, W, H) as ZoneFn }));
  const canBoost = cfg.infill && (compiled.some(c => c.op.type === 'increase' || c.op.type === 'offset' && c.op.amount > 0 || c.op.type === 'multiply' || c.op.type === 'remap' && c.op.outHi > 1)
    || zoneFns.some(({ z }) => (z.blend === 'multiply' || z.blend === 'max') && z.multiplier > 1 || z.blend === 'add' && z.offset > 0 || z.blend === 'replace' && z.offset > 1)
    || (!!sampleD && ps > 0));

  const engine: DensityEngine = {
    at(x, y, base, rand) {
      let v = base;
      for (const c of compiled) {
        const next = applyOp(c.op, v, c.src(x, y, rand), x, y, W, H);
        v = c.gate ? lerp(v, next, clamp(c.gate(x, y))) : next;
      }
      for (const { z, fn } of zoneFns) v = applyZone(z, fn(x, y), v);
      if (sampleD) v += sampleD(x, y) * ps;
      return v < 0 ? 0 : v > 2 ? 2 : v;
    },
    sizeAt: sampleS && ps > 0 ? (x, y) => Math.max(0.05, 1 + sampleS(x, y) * 0.9 * Math.min(1.5, ps)) : null,
    spacingAt: sampleP && ps > 0 ? (x, y, pitch, out) => {
      // push dots down the gradient of the spacing channel: away from "spread" strokes, toward "tighten" strokes
      const e = Math.max(W, H) / (paint!.w * 1.2), gx = (sampleP(x + e, y) - sampleP(x - e, y)) / (2 * e), gy = (sampleP(x, y + e) - sampleP(x, y - e)) / (2 * e);
      const k = -ps * e * pitch * 0.9;
      out[0] = gx * k * 6; out[1] = gy * k * 6;
      const m = Math.hypot(out[0], out[1]), lim = pitch * 0.95;
      if (m > lim) { out[0] *= lim / m; out[1] *= lim / m; }
    } : null,
    canBoost,
    usesTone: compiled.some(c => c.op.source === 'tone'),
  };
  return engine;
}
