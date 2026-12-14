import { clamp, curlNoise, DEG, evalCurve, fbm, fract, hexToRgb, lerp, smoothstep, TAU, type RGB } from './math';
import type { FieldBlend, FieldConfig, ModConfig } from './types';

/* ═══════════ Field engine + modulation ═══════════
 * Fields are independent objects that influence halftone elements by position. Each field computes a scalar `v` and a
 * vector at a point, then distributes them to its targets (position, size, rotation …) with per-target weights. Several
 * fields combine through their blend mode; the generator clamps the totals so stacking fields can never blow up.
 */

export interface FieldResult {
  /** position displacement in px */
  px: number; py: number;
  /** sum of additive size / shape / deformation factors (0 = no change) */
  size: number; shape: number; deform: number;
  rot: number;
  /** opacity & density deltas (≤ 0 reduces) */
  opacity: number; density: number;
  distort: number;
  colorMix: number; cr: number; cg: number; cb: number;
  /** summed vector of all fields (for vector-field pattern / size mode) */
  vx: number; vy: number;
}
export const newFieldResult = (): FieldResult => ({ px: 0, py: 0, size: 0, shape: 0, deform: 0, rot: 0, opacity: 0, density: 0, distort: 0, colorMix: 0, cr: 0, cg: 0, cb: 0, vx: 0, vy: 0 });
const reset = (o: FieldResult) => { o.px = o.py = o.size = o.shape = o.deform = o.rot = o.opacity = o.density = o.distort = o.colorMix = o.cr = o.cg = o.cb = o.vx = o.vy = 0; };

interface Raw { v: number; vx: number; vy: number; ang: number; swirl: number }

function falloff(kind: FieldConfig['falloff'], n: number, smooth: number): number {
  let f: number;
  switch (kind) {
    case 'none': return 1;
    case 'gaussian': f = Math.exp(-n * n * 3.2); break;
    case 'inverse': f = 1 / (1 + 4 * n * n); break;
    case 'smooth': f = 1 - smoothstep(0, 1, n); break;
    default: f = clamp(1 - n);
  }
  return lerp(f, f * f * (3 - 2 * f), smooth);
}

/** the field falloff curve, shared with the warp stack: 1 at the centre → 0 at n = 1 */
export const fieldFalloff = falloff;

function rawField(f: FieldConfig, x: number, y: number, W: number, H: number, time: number, R: number): Raw {
  const cx = (f.x / 100) * W, cy = (f.y / 100) * H, dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy), n = d / R, ux = d > 1e-6 ? dx / d : 0, uy = d > 1e-6 ? dy / d : 0;
  const dir = f.direction * DEG, cd = Math.cos(dir), sd = Math.sin(dir), fo = falloff(f.falloff, n, f.smoothness), ph = f.phase / 360 + f.speed * time;
  switch (f.type) {
    case 'radial': return { v: fo, vx: ux * fo, vy: uy * fo, ang: fo * Math.PI / 2, swirl: 0 };
    case 'directional': return { v: fo, vx: cd * fo, vy: sd * fo, ang: dir * fo, swirl: 0 };
    case 'wave': {
      const proj = dx * cd + dy * sd, w = Math.sin(TAU * (f.frequency * proj / f.scale / Math.max(1, f.frequency) + ph));
      const g = Math.cos(TAU * (proj / f.scale + ph));
      return { v: w * fo, vx: cd * g * fo, vy: sd * g * fo, ang: w * fo * Math.PI / 2, swirl: 0 };
    }
    case 'spiral': {
      const w = Math.sin(f.frequency * (Math.atan2(dy, dx) + (d / f.scale) * TAU * 0.5) + ph * TAU);
      return { v: w * fo, vx: -uy * w * fo, vy: ux * w * fo, ang: w * fo * Math.PI / 2, swirl: 0 };
    }
    case 'vortex': return { v: fo, vx: -uy * fo, vy: ux * fo, ang: (Math.atan2(uy, ux) + Math.PI / 2) * fo, swirl: fo };
    case 'noise': {
      const s = f.scale, v = (fbm((x + ph * s) / s, y / s, f.seed, 3) - 0.5) * 2;
      const [gx, gy] = curlNoise((x + ph * s) / s, y / s, f.seed, 3), m = Math.hypot(gx, gy) || 1;
      return { v: v * fo, vx: (gx / m) * fo, vy: (gy / m) * fo, ang: v * fo * Math.PI, swirl: 0 };
    }
    case 'ripple': {
      const arg = TAU * (f.frequency * n - ph) + 0, w = Math.sin(arg) * fo;
      return { v: w, vx: ux * Math.cos(arg) * fo, vy: uy * Math.cos(arg) * fo, ang: w * Math.PI / 2, swirl: 0 };
    }
    case 'circular': {
      const band = 0.16 * (1 + f.smoothness * 2), w = 1 - smoothstep(0, band, Math.abs(n - 1));
      return { v: w, vx: ux * w, vy: uy * w, ang: w * Math.PI / 2, swirl: 0 };
    }
    case 'linear': {
      const proj = (dx * cd + dy * sd) / (2 * R) + 0.5, t = clamp(proj), v = t * 2 - 1;
      return { v: lerp(v, v * v * Math.sign(v), f.smoothness * 0.8), vx: cd * 0.5, vy: sd * 0.5, ang: v * Math.PI / 2, swirl: 0 };
    }
    case 'vector': return { v: fo, vx: cd * fo, vy: sd * fo, ang: dir * fo, swirl: 0 };
    case 'flow': {
      const s = f.scale, [gx, gy] = curlNoise((x + ph * s) / s, y / s, f.seed, 3), m = Math.hypot(gx, gy) || 1;
      return { v: fo, vx: (gx / m) * fo, vy: (gy / m) * fo, ang: Math.atan2(gy, gx) * fo, swirl: 0 };
    }
    case 'attraction': return { v: fo, vx: -ux * fo, vy: -uy * fo, ang: Math.atan2(-uy, -ux) * fo, swirl: 0 };
    case 'repulsion': return { v: fo, vx: ux * fo, vy: uy * fo, ang: Math.atan2(uy, ux) * fo, swirl: 0 };
  }
}

function blendInto(acc: number, c: number, mode: FieldBlend, count: number): number {
  switch (mode) {
    case 'add': return acc + c;
    case 'multiply': return (1 + acc) * (1 + c) - 1;
    case 'max': return count === 0 ? c : Math.max(acc, c);
    case 'min': return count === 0 ? c : Math.min(acc, c);
    case 'average': return (acc * count + c) / (count + 1);
    case 'replace': return c;
  }
}

export interface FieldEvaluator {
  enabled: boolean;
  /** evaluate every field at (x, y); `unit` is the element's cell size in px */
  eval(x: number, y: number, unit: number, out: FieldResult): void;
  /** raw scalar of one field (for modulation "field input"), mapped to 0…1 */
  scalarOf(id: string, x: number, y: number): number;
  /** summed influence vector (px-free, unit-ish) */
  vectorAt(x: number, y: number): [number, number];
}

export function createFieldEvaluator(fields: FieldConfig[], W: number, H: number, time: number): FieldEvaluator {
  const available = fields.filter(f => f.enabled);
  const list = available.filter(f => f.influence > 0);
  const minSide = Math.min(W, H);
  const rad = (f: FieldConfig) => Math.max(2, (f.radius / 100) * minSide);
  const colors = new Map<string, RGB>(list.map(f => [f.id, hexToRgb(f.color)]));
  const counts: Record<string, number> = {};

  return {
    enabled: list.length > 0,
    eval(x, y, unit, out) {
      reset(out);
      if (!list.length) return;
      for (const k in counts) counts[k] = 0;
      let cw = 0;
      for (const f of list) {
        const R = rad(f), r = rawField(f, x, y, W, H, time, f.type === 'wave' || f.type === 'noise' || f.type === 'flow' || f.type === 'spiral' ? Math.max(R, f.scale) : R);
        const att = f.attenuation > 0 ? 1 - f.attenuation * clamp(Math.hypot(x - (f.x / 100) * W, y - (f.y / 100) * H) / (R * 2)) : 1;
        const gain = f.strength * f.influence * att;
        out.vx += r.vx * gain; out.vy += r.vy * gain;
        const t = f.targets;
        const add = (k: 'size' | 'shape' | 'deform' | 'rot' | 'distort', value: number) => {
          const cnt = counts[k] ?? 0;
          out[k] = blendInto(out[k], value, f.blend, cnt);
          counts[k] = cnt + 1;
        };
        if (t.size) add('size', t.size * gain * r.v);
        if (t.shape) add('shape', t.shape * gain * r.v);
        if (t.deformation) add('deform', t.deformation * gain * r.v);
        if (t.rotation) add('rot', t.rotation * gain * r.ang);
        if (t.distortion) add('distort', Math.abs(t.distortion * gain) * Math.abs(r.v));
        if (t.opacity) { const c = t.opacity * gain, v = c >= 0 ? r.v : 1 - r.v; out.opacity = blendInto(out.opacity, Math.abs(c) * (clamp(v, -1, 1) - 1), f.blend, counts.opacity ?? 0); counts.opacity = (counts.opacity ?? 0) + 1; }
        if (t.density) { const c = t.density * gain, v = c >= 0 ? r.v : 1 - r.v; out.density = blendInto(out.density, Math.abs(c) * (clamp(v, -1, 1) - 1), f.blend, counts.density ?? 0); counts.density = (counts.density ?? 0) + 1; }
        if (t.color) {
          const a = clamp(Math.abs(t.color * gain * Math.max(0, r.v)));
          if (a > 0) { const c = colors.get(f.id)!; out.colorMix += a; cw += a; out.cr += c[0] * a; out.cg += c[1] * a; out.cb += c[2] * a; }
        }
        if (t.position) {
          const s = t.position * gain * unit * 2;
          out.px += r.vx * s; out.py += r.vy * s;
          if (r.swirl) {
            const ang = r.swirl * t.position * gain * Math.PI * 0.6, c = Math.cos(ang), s2 = Math.sin(ang), dx = x - (f.x / 100) * W, dy = y - (f.y / 100) * H;
            out.px += (c - 1) * dx - s2 * dy - (-r.vy * s); out.py += s2 * dx + (c - 1) * dy - (r.vx * s);
          }
        }
        if (t.spacing) {
          // lattice warp: move elements along the field's gradient so spacing compresses where the field is strong
          const e = Math.max(1, unit * 0.6), r1 = rawField(f, x + e, y, W, H, time, R), r2 = rawField(f, x, y + e, W, H, time, R);
          const gx = (r1.v - r.v) / e, gy = (r2.v - r.v) / e, k = t.spacing * gain * R * unit * 0.5;
          out.px += gx * k; out.py += gy * k;
        }
      }
      if (cw > 0) { out.cr /= cw; out.cg /= cw; out.cb /= cw; out.colorMix = clamp(out.colorMix); }
      out.size = clamp(out.size, -0.95, 3); out.shape = clamp(out.shape, -1, 1); out.deform = clamp(out.deform, -0.95, 3);
      out.rot = clamp(out.rot, -TAU, TAU); out.opacity = clamp(out.opacity, -1, 0); out.density = clamp(out.density, -1, 0); out.distort = clamp(out.distort, 0, 2);
    },
    scalarOf(id, x, y) {
      const f = (id && available.find(q => q.id === id)) || (!id ? available[0] : undefined);
      if (!f) return 0.5;
      const R = rad(f), r = rawField(f, x, y, W, H, time, f.type === 'wave' || f.type === 'noise' || f.type === 'flow' || f.type === 'spiral' ? Math.max(R, f.scale) : R);
      return clamp((r.v * f.strength + 1) / 2);
    },
    vectorAt(x, y) {
      let vx = 0, vy = 0;
      for (const f of list) {
        const R = rad(f), r = rawField(f, x, y, W, H, time, f.type === 'wave' || f.type === 'noise' || f.type === 'flow' || f.type === 'spiral' ? Math.max(R, f.scale) : R);
        vx += r.vx * f.strength * f.influence; vy += r.vy * f.strength * f.influence;
      }
      return [vx, vy];
    },
  };
}

/* ───────────── modulation ───────────── */

export interface ModResult { size: number; spacing: number; rotation: number; positionX: number; positionY: number; orbit: number; opacity: number; shape: number; color: number; density: number; deformation: number; frequency: number }
export const newModResult = (): ModResult => ({ size: 0, spacing: 0, rotation: 0, positionX: 0, positionY: 0, orbit: 0, opacity: 0, shape: 0, color: 0, density: 0, deformation: 0, frequency: 0 });
export const resetModResult = (o: ModResult) => { o.size = o.spacing = o.rotation = o.positionX = o.positionY = o.orbit = o.opacity = o.shape = o.color = o.density = o.deformation = o.frequency = 0; };

const tri = (t: number) => { const f = fract(t); return f < 0.5 ? f * 2 : 2 - f * 2; };

/** 0…1 value of one modulation source at a position / time */
export function modSourceValue(m: ModConfig, x: number, y: number, W: number, H: number, time: number, ox: number, oy: number, fields: FieldEvaluator | null): number {
  const a = m.direction * DEG, ca = Math.cos(a), sa = Math.sin(a), len = Math.abs(W * ca) + Math.abs(H * sa) || 1;
  const proj = ((x - W / 2) * ca + (y - H / 2) * sa) / len + 0.5, ph = m.phase / 360 + m.speed * time;
  const R = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy)) || 1;
  switch (m.source) {
    case 'sine': return 0.5 + 0.5 * Math.sin(TAU * (m.frequency * proj + ph));
    case 'triangle': return tri(m.frequency * proj + ph);
    case 'saw': return fract(m.frequency * proj + ph);
    case 'noise': return fbm(proj * m.frequency * 3 + ph * 2 + x / (W * 3), y / H * m.frequency * 3 + ph, m.seed, 3);
    case 'gradient': return m.frequency > 1 || m.speed !== 0 ? tri(m.frequency * 0.5 * proj + ph) : clamp(proj);
    case 'radial': { const n = Math.hypot(x - ox, y - oy) / R; return m.frequency > 1 || m.speed !== 0 ? tri(m.frequency * 0.5 * n - ph) : clamp(n); }
    case 'angular': { const t = (Math.atan2(y - oy, x - ox) + Math.PI) / TAU; return m.frequency > 1 || m.speed !== 0 ? tri(Math.round(m.frequency) * t + ph) : t; }
    case 'envelope': { const p = fract(ph - proj * 0.5), atk = 0.18; return p < atk ? p / atk : Math.pow(1 - (p - atk) / (1 - atk), 2); }
    case 'curve': return evalCurve(m.curve, fract(m.frequency * proj + ph));
    case 'field': {
      if (!fields) return 0.5;
      const travel = Math.min(Math.min(W, H) * 0.45, Math.min(W, H) / Math.max(1, m.frequency));
      const offset = Math.sin(TAU * ph) * travel;
      return fields.scalarOf(m.fieldId, x - ca * offset, y - sa * offset);
    }
    case 'orbit': {
      const dx = x - ox, dy = y - oy, radius = Math.hypot(dx, dy) / R, angle = Math.atan2(dy, dx) - a;
      const arms = Math.max(1, Math.round(m.frequency));
      return 0.5 + 0.5 * Math.sin(TAU * (m.frequency * radius - ph) + arms * angle);
    }
  }
}

function blendValue(current: number, signal: number, blend: ModConfig['blend'], count: number): number {
  if (blend === 'add') return current + signal;
  if (blend === 'multiply') return (1 + current) * (1 + signal) - 1;
  if (blend === 'replace') return signal;
  if (blend === 'max') return count === 0 ? signal : Math.max(current, signal);
  return count === 0 ? signal : Math.min(current, signal);
}

/** Evaluate all modulations at a point and blend them per target. */
export function evalModulation(mods: ModConfig[], x: number, y: number, W: number, H: number, time: number, ox: number, oy: number, fields: FieldEvaluator | null, out: ModResult, targets?: Set<string>): void {
  resetModResult(out);
  const counts: Record<string, number> = {};
  for (const m of mods) {
    if (!m.enabled || (targets && !targets.has(m.target))) continue;
    const raw = modSourceValue(m, x, y, W, H, time, ox, oy, fields);
    const response = m.source === 'curve' ? raw : evalCurve(m.curve, raw);
    const shaped = lerp(m.rangeLo, m.rangeHi, response), signal = m.amount * (shaped * 2 - 1) + m.offset;
    if (m.target === 'position') {
      const angle = m.direction * DEG, xKey = 'positionX', yKey = 'positionY';
      out.positionX = blendValue(out.positionX, signal * Math.cos(angle), m.blend, counts[xKey] ?? 0);
      out.positionY = blendValue(out.positionY, signal * Math.sin(angle), m.blend, counts[yKey] ?? 0);
      counts[xKey] = (counts[xKey] ?? 0) + 1;
      counts[yKey] = (counts[yKey] ?? 0) + 1;
      continue;
    }
    const key = m.target, cur = out[key], c = counts[key] ?? 0;
    out[key] = blendValue(cur, signal, m.blend, c);
    counts[key] = c + 1;
  }
}
