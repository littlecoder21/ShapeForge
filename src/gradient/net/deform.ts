import { curl, fbm } from '../engine/fieldNoise';
import { clamp } from './geometry';
import type { Frame, NetDeform } from './types';

/* ═══════════ Non-destructive deformation stack ═══════════
 * Deformations never touch the stored nodes or handles. They move the *tessellated surface points* after the Coons patches are
 * evaluated, so the underlying net stays fully editable and every deformation can be toggled, reordered or removed at any time.
 * A deformation is a pure function of position (and time), so two cells that share an edge deform it identically: no cracks.
 *
 * Units: positions in px of the render frame; `strength` is a fraction of the frame width (see AMP), angles come from `strength` in
 * half-turns for the rotating kinds.
 */

const TAU = Math.PI * 2;
const AMP = 0.12; // strength 1 moves a point by 12% of the frame width
const smooth01 = (t: number) => { const c = clamp(t, 0, 1); return c * c * (3 - 2 * c); };

export interface Compiled {
  d: NetDeform; cx: number; cy: number; R: number; dx: number; dy: number; amp: number; phase: number; w: number; h: number;
}

export const compileDeform = (d: NetDeform, f: Frame): Compiled => {
  const a = (d.direction * Math.PI) / 180;
  return { d, cx: (d.cx / 100) * f.w, cy: (d.cy / 100) * f.h, R: (d.radius / 100) * f.w, dx: Math.cos(a), dy: Math.sin(a), amp: d.strength * AMP * f.w, phase: d.phase, w: f.w, h: f.h };
};

/** Radius-based influence: 1 inside, falling to 0 at the radius (`falloff` blends a hard cut into a smooth ramp). */
function influence(c: Compiled, dist: number): number {
  const inf = c.d.influence;
  if (c.R <= 0) return inf;
  if (dist >= c.R) return 0;
  const hard = 1, soft = smooth01(1 - dist / c.R);
  return inf * (hard + (soft - hard) * c.d.falloff);
}

const tmp = [0, 0];

/** Displaced position of (x, y); writes into `out` and returns nothing. `time` is in seconds. */
export function displace(c: Compiled, x: number, y: number, time: number, out: number[]): void {
  const d = c.d, ox = x - c.cx, oy = y - c.cy, dist = Math.hypot(ox, oy);
  const t = time * d.speed;
  let nx = x, ny = y;
  switch (d.kind) {
    case 'wave': {
      const s = ox * c.dx + oy * c.dy, lam = c.w / Math.max(0.1, d.frequency);
      const k = c.amp * Math.sin(TAU * (s / lam + t) + c.phase) * influence(c, dist);
      nx += -c.dy * k; ny += c.dx * k; break;
    }
    case 'ripple': {
      const lam = c.w / Math.max(0.1, d.frequency);
      const k = c.amp * Math.sin(TAU * (dist / lam - t) + c.phase) * influence(c, dist);
      if (dist > 1e-6) { nx += (ox / dist) * k; ny += (oy / dist) * k; } break;
    }
    case 'twist': {
      const s = (ox * c.dx + oy * c.dy) / (c.w / 2), a = d.strength * Math.PI * s * influence(c, dist) + t * TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca; break;
    }
    case 'swirl': {
      const R = c.R > 0 ? c.R : c.w * 0.5, k = clamp(1 - dist / R, 0, 1), a = d.strength * TAU * k * k * d.influence + t * TAU * k;
      const ca = Math.cos(a), sa = Math.sin(a);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca; break;
    }
    case 'bulge': case 'pinch': {
      const R = c.R > 0 ? c.R : c.w * 0.5, k = clamp(1 - dist / R, 0, 1), sign = d.kind === 'bulge' ? 1 : -1;
      const f = 1 + sign * d.strength * (sign > 0 ? 1.4 : 0.85) * k * k * d.influence;
      nx = c.cx + ox * f; ny = c.cy + oy * f; break;
    }
    case 'spherize': {
      const R = c.R > 0 ? c.R : c.w * 0.5;
      if (dist < R && dist > 1e-6) {
        const target = R * Math.sin((dist / R) * Math.PI * 0.5), f = 1 + (target / dist - 1) * d.strength * d.influence;
        nx = c.cx + ox * f; ny = c.cy + oy * f;
      } break;
    }
    case 'displace': case 'turbulence': {
      const cells = d.scale * (d.kind === 'turbulence' ? 3 : 2), px = (x / c.w) * cells + t * 0.5, py = (y / c.w) * cells + c.phase * 0.01;
      const oct = d.kind === 'turbulence' ? 5 : 2, g = d.kind === 'turbulence' ? 0.55 : 0.5, k = c.amp * influence(c, dist);
      nx += fbm(px, py, d.seed, oct, 2, g) * k; ny += fbm(px + 31.7, py + 17.1, d.seed + 1, oct, 2, g) * k; break;
    }
    case 'flow': {
      const cells = d.scale * 1.5;
      curl((x / c.w) * cells + t * 0.3, (y / c.w) * cells, d.seed, tmp, 0.01, 3);
      const k = c.amp * 8 * influence(c, dist);
      nx += tmp[0] * k; ny += tmp[1] * k; break;
    }
    case 'radial': {
      const a = Math.atan2(oy, ox), lobes = Math.max(1, Math.round(d.frequency));
      const f = 1 + 0.5 * d.strength * Math.sin(a * lobes + c.phase + t * TAU) * influence(c, dist);
      nx = c.cx + ox * f; ny = c.cy + oy * f; break;
    }
    case 'directional': {
      const s = ox * c.dx + oy * c.dy, k = s * d.strength * 0.6 * influence(c, dist);
      nx += c.dx * k; ny += c.dy * k; break;
    }
  }
  out[0] = nx; out[1] = ny;
}

/** Whether any deformation changes with time (the live preview only needs a frame loop then). */
export const isAnimated = (deform: readonly NetDeform[]) => deform.some(d => d.enabled && d.speed !== 0);
