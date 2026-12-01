import { createFieldEvaluator, fieldFalloff } from './fields';
import { clamp, curlNoise, DEG, fbm, lerp, TAU } from './math';
import { createGate, type ZoneFn } from './masks';
import type { FieldConfig, WarpConfig, WarpItem } from './types';

/* ═══════════ Universal pattern warp ═══════════
 * A warp is a composable stack of position transforms that is applied to the points of ANY pattern after it was
 * generated. Items run in order, each one seeing the position the items before it produced, so reordering the stack
 * changes the result. The warp is pure (same configuration → same output) and has no knowledge of the pattern type.
 *
 * `frame()` also reports how the warp stretches and turns the neighbourhood of a point (a finite-difference Jacobian),
 * which lets the generator keep dots evenly packed (pitch) and aligned (direction) inside a warped region.
 */

export interface PointWarp {
  /** the largest displacement (px) found over the canvas, used to grow the area a pattern is generated over */
  maxDisplacement: number;
  /** warped position → out[0], out[1] */
  point(x: number, y: number, out: Float64Array): void;
  /** warped position → out[0], out[1]; local pitch scale → out[2]; local rotation (rad) → out[3] */
  frame(x: number, y: number, pitch: number, out: Float64Array): void;
  follow: boolean;
}

type Disp = (x: number, y: number, out: Float64Array) => void;

function compile(w: WarpItem, fields: FieldConfig[], W: number, H: number, time: number): Disp {
  const minSide = Math.min(W, H);
  const cx = (w.x / 100) * W, cy = (w.y / 100) * H, R = Math.max(2, (w.radius / 100) * minSide);
  const dir = w.direction * DEG, cd = Math.cos(dir), sd = Math.sin(dir), ph = w.phase / 360;
  const s = w.strength, A = w.amplitude, L = Math.max(4, w.scale / Math.max(0.1, w.frequency));
  const fo = (r: number) => fieldFalloff(w.falloff, r / R, 0);
  switch (w.type) {
    case 'wave': return (x, y, o) => { const d = A * s * Math.sin(TAU * ((x * cd + y * sd) / L + ph)); o[0] = -sd * d; o[1] = cd * d; };
    case 'radial': return (x, y, o) => {
      const dx = x - cx, dy = y - cy, r = Math.hypot(dx, dy) || 1e-6, d = A * s * Math.sin(TAU * (r / L - ph)) * fo(r);
      o[0] = (dx / r) * d; o[1] = (dy / r) * d;
    };
    case 'twist': return (x, y, o) => {
      const dx = x - cx, dy = y - cy, t = clamp(Math.hypot(dx, dy) / (2 * R)), ang = s * Math.PI * 4 * t * (1 - t), c = Math.cos(ang), sn = Math.sin(ang);
      o[0] = dx * c - dy * sn - dx; o[1] = dx * sn + dy * c - dy;
    };
    case 'swirl': return (x, y, o) => {
      const dx = x - cx, dy = y - cy, ang = s * Math.PI * fo(Math.hypot(dx, dy)), c = Math.cos(ang), sn = Math.sin(ang);
      o[0] = dx * c - dy * sn - dx; o[1] = dx * sn + dy * c - dy;
    };
    case 'turbulence': return (x, y, o) => {
      const u = x / L + ph * 3.7, v = y / L;
      o[0] = (fbm(u + 3.1, v + 7.7, w.seed, w.octaves) - 0.5) * 2 * A * s; o[1] = (fbm(u + 41.3, v + 19.9, w.seed + 13, w.octaves) - 0.5) * 2 * A * s;
    };
    case 'curl': return (x, y, o) => {
      const [gx, gy] = curlNoise(x / L + ph * 3.7, y / L, w.seed, w.octaves), m = Math.hypot(gx, gy) || 1;
      o[0] = (gx / m) * A * s; o[1] = (gy / m) * A * s;
    };
    case 'pinch': return (x, y, o) => { const dx = x - cx, dy = y - cy, f = fo(Math.hypot(dx, dy)), k = Math.max(0.05, 1 - s * f * f) - 1; o[0] = dx * k; o[1] = dy * k; };
    case 'bulge': return (x, y, o) => { const dx = x - cx, dy = y - cy, k = Math.max(-0.95, s * fo(Math.hypot(dx, dy))); o[0] = dx * k; o[1] = dy * k; };
    case 'perspective': {
      const half = Math.hypot(W, H) / 2;
      return (x, y, o) => {
        const dx = x - cx, dy = y - cy, a = dx * cd + dy * sd, b = -dx * sd + dy * cd, k = clamp(1 / Math.max(0.2, 1 + (s * a) / half), 0.2, 5), d = b * k - b;
        o[0] = -sd * d; o[1] = cd * d;
      };
    }
    case 'stretch': return (x, y, o) => {
      const dx = x - cx, dy = y - cy, a = dx * cd + dy * sd, k = Math.max(-0.95, s * fo(Math.hypot(dx, dy))) * a;
      o[0] = cd * k; o[1] = sd * k;
    };
    case 'field': {
      const list = w.fieldId ? fields.filter(f => f.id === w.fieldId) : fields;
      const fe = createFieldEvaluator(list, W, H, time);
      if (!fe.enabled) return (_x, _y, o) => { o[0] = 0; o[1] = 0; };
      return (x, y, o) => { const v = fe.vectorAt(x, y); o[0] = v[0] * A * s; o[1] = v[1] * A * s; };
    }
  }
}

export interface WarpOptions {
  /** extra per-position multiplier on every item's strength (pattern regions' "warp influence") */
  strengthAt?: ZoneFn | null;
}

/** Build the warp for a layer, or null when it is off / empty / has no effect. */
export function createWarp(cfg: WarpConfig, fields: FieldConfig[], W: number, H: number, time: number, opts: WarpOptions = {}): PointWarp | null {
  if (!cfg.enabled) return null;
  const items = cfg.items.filter(i => i.enabled && (i.type === 'field' ? true : i.strength !== 0)).map(i => ({ item: i, fn: compile(i, fields, W, H, time), gate: createGate(i.influence, W, H) }));
  if (!items.length) return null;
  const tmp = new Float64Array(2), strengthAt = opts.strengthAt ?? null;

  const point = (x: number, y: number, out: Float64Array) => {
    let dx = 0, dy = 0;
    const sw = strengthAt ? strengthAt(x, y) : 1;
    for (const it of items) {
      const px = x + dx, py = y + dy;
      it.fn(px, py, tmp);
      const g = (it.gate ? it.gate(px, py) : 1) * sw;
      switch (it.item.blend) {
        case 'replace': dx = lerp(dx, tmp[0], clamp(g)); dy = lerp(dy, tmp[1], clamp(g)); break;
        case 'max': { const ex = tmp[0] * g, ey = tmp[1] * g; if (ex * ex + ey * ey > dx * dx + dy * dy) { dx = ex; dy = ey; } break; }
        case 'average': dx = lerp(dx, tmp[0] * g, 0.5); dy = lerp(dy, tmp[1] * g, 0.5); break;
        default: dx += tmp[0] * g; dy += tmp[1] * g;
      }
    }
    out[0] = x + dx; out[1] = y + dy;
  };

  // largest displacement over the canvas (and a ring just outside it)
  let maxD = 0;
  const o = new Float64Array(2), nx = 28, ny = 20;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const x = ((i / nx) * 1.3 - 0.15) * W, y = ((j / ny) * 1.3 - 0.15) * H;
    point(x, y, o);
    const d = Math.hypot(o[0] - x, o[1] - y);
    if (d > maxD) maxD = d;
  }

  const a = new Float64Array(2), b = new Float64Array(2), c = new Float64Array(2);
  const frame = (x: number, y: number, pitch: number, out: Float64Array) => {
    point(x, y, a);
    out[0] = a[0]; out[1] = a[1];
    if (!cfg.follow) { out[2] = 1; out[3] = 0; return; }
    const e = Math.max(1, pitch * 0.5);
    point(x + e, y, b); point(x, y + e, c);
    const j11 = (b[0] - a[0]) / e, j21 = (b[1] - a[1]) / e, j12 = (c[0] - a[0]) / e, j22 = (c[1] - a[1]) / e;
    out[2] = clamp(Math.sqrt(Math.abs(j11 * j22 - j12 * j21)), 0.25, 4);
    out[3] = Math.atan2(j21, j11);
  };
  return { maxDisplacement: maxD, point, frame, follow: cfg.follow };
}

