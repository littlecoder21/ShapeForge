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
    case 'multiWave': {
      const s = ox * c.dx + oy * c.dy, lam = c.w / Math.max(0.1, d.frequency);
      const wave = 0.68 * Math.sin(TAU * (s / lam + t) + c.phase) + 0.32 * Math.sin(TAU * (s / (lam * 0.47) - t * 0.7) + c.phase * 1.7);
      const k = c.amp * wave * influence(c, dist);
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
    case 'fisheye': {
      const R = c.R > 0 ? c.R : c.w * 0.5;
      if (dist < R && dist > 1e-6) {
        const amount = d.strength * influence(c, dist), lens = 1 + 4 * amount;
        const profile = R * Math.atan((dist / R) * lens) / Math.atan(lens);
        const mapped = dist + (profile - dist) * amount, f = mapped / dist;
        nx = c.cx + ox * f; ny = c.cy + oy * f;
      } break;
    }
    case 'perspective': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const amount = d.strength * influence(c, dist), depth = along / c.w;
      const divisor = Math.max(0.35, 1 + depth * amount * 1.8);
      const mapped = along / divisor;
      nx = c.cx + c.dx * (along + (mapped - along) * amount) - c.dy * across;
      ny = c.cy + c.dy * (along + (mapped - along) * amount) + c.dx * across;
      break;
    }
    case 'shear': {
      const along = ox * c.dx + oy * c.dy, reach = c.R > 0 ? c.R : c.w * 0.5;
      const amount = clamp(along / reach, -2, 2) * c.amp * 2 * influence(c, dist);
      nx += -c.dy * amount; ny += c.dx * amount; break;
    }
    case 'taper': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const reach = c.R > 0 ? c.R : c.w * 0.5, amount = d.strength * influence(c, dist);
      const widthScale = clamp(1 + amount * clamp(along / reach, -1.5, 1.5), 0.15, 3);
      const mapped = across * widthScale;
      nx = c.cx + c.dx * along - c.dy * (across + (mapped - across) * influence(c, dist));
      ny = c.cy + c.dy * along + c.dx * (across + (mapped - across) * influence(c, dist));
      break;
    }
    case 'elastic': {
      const R = c.R > 0 ? c.R : c.w * 0.65, lam = c.w / Math.max(0.1, d.scale);
      const damping = Math.exp(-dist / Math.max(1, R)), k = c.amp * Math.sin(TAU * (dist / lam) + c.phase + t * TAU) * damping * influence(c, dist);
      if (dist > 1e-6) { nx += (ox / dist) * k; ny += (oy / dist) * k; }
      break;
    }
    case 'melt': {
      const along = ox * c.dx + oy * c.dy, depth = clamp(0.5 + along / c.w, 0, 1);
      const cells = Math.max(0.1, d.scale) * 2, noise = fbm((x / c.w) * cells, (y / c.w) * cells, d.seed, 3, 2, 0.55);
      const k = c.amp * depth * depth * (0.65 + 0.35 * noise) * influence(c, dist);
      nx += c.dx * k; ny += c.dy * k; break;
    }
    case 'fractalWarp': {
      const cells = Math.max(0.1, d.scale) * 2, px = (x / c.w) * cells + c.phase * 0.01, py = (y / c.w) * cells;
      const octaves = d.octaves ?? 4, roughness = d.roughness ?? 0.55;
      const qx = fbm(px, py, d.seed, octaves, 2, roughness), qy = fbm(px + 7.1, py + 3.4, d.seed + 11, octaves, 2, roughness);
      const wx = fbm(px + qx * 2.4 + 1.7, py + qy * 2.4 + 9.2, d.seed + 23, octaves, 2, roughness);
      const wy = fbm(px + qx * 2.4 + 8.3, py + qy * 2.4 + 2.8, d.seed + 37, octaves, 2, roughness);
      const k = c.amp * influence(c, dist);
      nx += wx * k; ny += wy * k; break;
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
    case 'shockwave': {
      const wavelength = c.w / Math.max(0.1, d.frequency);
      const front = (t - Math.floor(t)) * c.w * 0.72;
      const envelope = Math.exp(-Math.pow((dist - front) / (c.w * 0.2), 2));
      const k = c.amp * Math.sin(TAU * (dist / wavelength - t) + c.phase) * envelope * influence(c, dist);
      if (dist > 1e-6) { nx += (ox / dist) * k; ny += (oy / dist) * k; }
      break;
    }
    case 'spiral': {
      const angle = Math.atan2(oy, ox), wavelength = c.w / Math.max(0.1, d.frequency);
      const wave = TAU * (dist / wavelength + angle / TAU - t) + c.phase;
      const radial = c.amp * Math.sin(wave) * influence(c, dist);
      const tangent = c.amp * 0.35 * Math.cos(wave) * influence(c, dist);
      if (dist > 1e-6) {
        nx += (ox / dist) * radial - (oy / dist) * tangent;
        ny += (oy / dist) * radial + (ox / dist) * tangent;
      }
      break;
    }
    case 'vortex': {
      const R = c.R > 0 ? c.R : c.w * 0.5, edge = clamp(1 - dist / R, 0, 1);
      const angle = (d.strength * TAU * edge * edge + 0.2 * Math.sin(TAU * t + c.phase) * edge) * influence(c, dist);
      const ca = Math.cos(angle), sa = Math.sin(angle);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca;
      break;
    }
    case 'pulse': {
      const oscillation = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(TAU * t + c.phase));
      const scale = 1 + d.strength * 0.22 * oscillation * influence(c, dist);
      nx = c.cx + ox * scale; ny = c.cy + oy * scale;
      break;
    }
    case 'breathe': {
      const swell = 0.5 + 0.5 * Math.sin(TAU * t + c.phase);
      const scale = 1 + d.strength * 0.18 * swell * influence(c, dist);
      nx = c.cx + ox * scale; ny = c.cy + oy * scale;
      break;
    }
    case 'ribbon': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const wavelength = c.w / Math.max(0.1, d.frequency);
      const envelope = 0.4 + 0.6 * Math.cos(TAU * across / c.h);
      const k = c.amp * Math.sin(TAU * (along / wavelength - t) + d.phase) * envelope * influence(c, dist);
      nx += -c.dy * k; ny += c.dx * k;
      break;
    }
    case 'sineFold': {
      const along = ox * c.dx + oy * c.dy, wavelength = c.w / Math.max(0.1, d.frequency);
      const fold = Math.asin(Math.sin(TAU * (along / wavelength - t) + d.phase)) * (2 / Math.PI);
      const k = c.amp * fold * influence(c, dist);
      nx += -c.dy * k; ny += c.dx * k;
      break;
    }
    case 'waveGrid': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const wavelength = c.w / Math.max(0.1, d.frequency);
      const a = c.amp * Math.sin(TAU * (along / wavelength - t) + d.phase) * influence(c, dist);
      const b = c.amp * Math.sin(TAU * (across / wavelength + t * 0.83) + d.phase * 1.31) * influence(c, dist);
      nx += c.dx * a - c.dy * b; ny += c.dy * a + c.dx * b;
      break;
    }
    case 'interference': {
      const wavelength = c.w / Math.max(0.1, d.frequency);
      const cx2 = c.cx + Math.cos(d.seed * 12.9898) * c.w * 0.18;
      const cy2 = c.cy + Math.sin(d.seed * 78.233) * c.h * 0.18;
      const dist2 = Math.hypot(x - cx2, y - cy2);
      const wave = 0.58 * Math.sin(TAU * (dist / wavelength - t) + d.phase)
        + 0.42 * Math.sin(TAU * (dist2 / (wavelength * 0.73) + t * 0.7) + d.phase * 1.7);
      const k = c.amp * wave * influence(c, dist);
      if (dist > 1e-6) { nx += (ox / dist) * k; ny += (oy / dist) * k; }
      break;
    }
    case 'orbit': {
      const wavelength = c.w / Math.max(0.1, d.scale);
      const angle = d.strength * 0.55 * Math.sin(TAU * (dist / wavelength + t) + d.phase) * influence(c, dist);
      const ca = Math.cos(angle), sa = Math.sin(angle);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca;
      break;
    }
    case 'pendulum': {
      const angle = d.strength * 0.32 * Math.sin(TAU * t + d.phase) * influence(c, dist);
      const ca = Math.cos(angle), sa = Math.sin(angle);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca;
      break;
    }
    case 'squashStretch': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const amount = d.strength * 0.16 * (0.5 + 0.5 * Math.sin(TAU * t + d.phase)) * influence(c, dist);
      const stretch = 1 + amount, squash = 1 / stretch;
      nx = c.cx + c.dx * along * stretch - c.dy * across * squash;
      ny = c.cy + c.dy * along * stretch + c.dx * across * squash;
      break;
    }
    case 'sway': {
      const along = ox * c.dx + oy * c.dy, wavelength = c.w / Math.max(0.1, d.frequency);
      const k = c.amp * clamp(along / c.w, -1.5, 1.5) * Math.sin(TAU * (along / wavelength - t) + d.phase) * influence(c, dist);
      nx += -c.dy * k; ny += c.dx * k;
      break;
    }
    case 'tunnel': {
      const radialPhase = Math.log1p(dist / Math.max(1, c.w * 0.04)) * Math.max(0.1, d.frequency);
      const scale = 1 + d.strength * 0.16 * Math.sin(TAU * t - radialPhase + d.phase) * influence(c, dist);
      nx = c.cx + ox * scale; ny = c.cy + oy * scale;
      break;
    }
    case 'magnetic': {
      const oscillation = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(TAU * t + d.phase));
      const pull = d.strength * 0.24 * oscillation * influence(c, dist);
      nx = c.cx + ox * (1 - pull); ny = c.cy + oy * (1 - pull);
      break;
    }
    case 'gravityWell': {
      const R = c.R > 0 ? c.R : c.w * 0.6;
      const oscillation = 0.5 + 0.5 * Math.sin(TAU * (t - dist / c.w) + d.phase);
      const pull = d.strength * 0.32 * (R / (R + dist)) * oscillation * influence(c, dist);
      nx = c.cx + ox * (1 - pull); ny = c.cy + oy * (1 - pull);
      break;
    }
    case 'liquid': {
      const cells = Math.max(0.1, d.scale) * 1.7;
      curl((x / c.w) * cells + t * 0.31, (y / c.w) * cells - t * 0.23, d.seed, tmp, 0.008, 4);
      const k = c.amp * 7 * influence(c, dist);
      nx += tmp[0] * k; ny += tmp[1] * k;
      break;
    }
    case 'advect': {
      const cells = Math.max(0.1, d.scale) * 2;
      const px = (x / c.w) * cells + t * c.dx * 0.45, py = (y / c.w) * cells + t * c.dy * 0.45;
      const ax = fbm(px, py, d.seed, 4, 2, 0.55), ay = fbm(px + 13.7, py + 7.3, d.seed + 11, 4, 2, 0.55);
      const k = c.amp * influence(c, dist);
      nx += ax * k; ny += ay * k;
      break;
    }
    case 'pinwheel': {
      const angle = Math.atan2(oy, ox), lobes = Math.max(1, Math.round(d.frequency));
      const rotation = d.strength * 0.35 * Math.sin(angle * lobes - TAU * t + d.phase) * influence(c, dist);
      const ca = Math.cos(rotation), sa = Math.sin(rotation);
      nx = c.cx + ox * ca - oy * sa; ny = c.cy + ox * sa + oy * ca;
      break;
    }
    case 'accordion': {
      const along = ox * c.dx + oy * c.dy, across = -ox * c.dy + oy * c.dx;
      const wavelength = c.w / Math.max(0.1, d.frequency);
      const fold = Math.sin(TAU * (along / wavelength + t) + d.phase);
      const envelope = 0.35 + 0.65 * Math.cos(TAU * across / c.h) ** 2;
      const k = c.amp * fold * envelope * influence(c, dist);
      nx += c.dx * k; ny += c.dy * k;
      break;
    }
  }
  out[0] = nx; out[1] = ny;
}

/** Whether any deformation changes with time (the live preview only needs a frame loop then). */
export const isAnimated = (deform: readonly NetDeform[]) => deform.some(d => d.enabled && d.speed !== 0);
