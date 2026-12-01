import { clamp, DEG, smoothstep } from './math';
import { createSampler } from './sources';
import type { ZoneConfig, ZoneCurvePoint, ZoneFalloff, ZoneInfluence } from './types';

/* ═══════════ Zones ═══════════
 * One region shape used everywhere the engine needs "this part of the canvas": density zones, pattern regions, hybrid
 * pattern masks, warp / shape-behaviour influence. `createZone` returns a function that answers coverage 0…1 for a point,
 * so every feature shares the same shapes, feathering and falloff curves instead of re-implementing them.
 */

export type ZoneFn = (x: number, y: number) => number;

/** coverage of an edge band: 1 inside `1 − feather`, easing to 0 at the boundary (r = 1) */
function edge(r: number, feather: number, falloff: ZoneFalloff): number {
  if (r >= 1) return 0;
  if (falloff === 'none' || feather <= 0.0005) return 1;
  const inner = 1 - feather;
  if (r <= inner) return 1;
  const u = (r - inner) / feather;
  switch (falloff) {
    case 'linear': return 1 - u;
    case 'gaussian': return Math.max(0, (Math.exp(-4.5 * u * u) - 0.011) / 0.989);
    default: return 1 - u * u * (3 - 2 * u);
  }
}
const ramp = (t: number, falloff: ZoneFalloff): number => {
  const c = clamp(t);
  switch (falloff) {
    case 'none': return c >= 0.5 ? 1 : 0;
    case 'linear': return c;
    case 'gaussian': return c * c * c * (c * (c * 6 - 15) + 10);
    default: return c * c * (3 - 2 * c);
  }
};

export function curveLoopPoints(points: readonly ZoneCurvePoint[], steps = 12): ZoneCurvePoint[] {
  if (points.length < 3) return [];
  const outline: ZoneCurvePoint[] = [];
  const count = Math.max(2, Math.floor(steps));
  for (let i = 0; i < points.length; i++) {
    const p0 = points[(i + points.length - 1) % points.length], p1 = points[i];
    const p2 = points[(i + 1) % points.length], p3 = points[(i + 2) % points.length];
    const c1: ZoneCurvePoint = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: ZoneCurvePoint = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    for (let j = 0; j < count; j++) {
      const t = j / count, u = 1 - t;
      outline.push([
        u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0],
        u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1],
      ]);
    }
  }
  return outline;
}

function insideLoop(x: number, y: number, points: readonly ZoneCurvePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function distanceToLoop(x: number, y: number, points: readonly ZoneCurvePoint[]): number {
  let min = Infinity;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i], [bx, by] = points[(i + 1) % points.length];
    const dx = bx - ax, dy = by - ay, lengthSq = dx * dx + dy * dy;
    const t = lengthSq ? clamp(((x - ax) * dx + (y - ay) * dy) / lengthSq) : 0;
    min = Math.min(min, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return min;
}

export function createZone(zone: ZoneConfig, W: number, H: number): ZoneFn {
  const minSide = Math.min(W, H);
  const cx = (zone.x / 100) * W, cy = (zone.y / 100) * H;
  const a = Math.max(0.5, (zone.width / 100) * minSide), b = Math.max(0.5, (zone.height / 100) * minSide);
  const rot = zone.rotation * DEG, c = Math.cos(rot), s = Math.sin(rot);
  const { feather, falloff, invert } = zone;
  const fin = invert ? (v: number) => 1 - v : (v: number) => v;
  switch (zone.shape) {
    case 'circle': return (x, y) => fin(edge(Math.hypot(x - cx, y - cy) / a, feather, falloff));
    case 'radial': return (x, y) => fin(edge(Math.hypot(x - cx, y - cy) / a, 1, falloff === 'none' ? 'smooth' : falloff));
    case 'ellipse': return (x, y) => { const dx = x - cx, dy = y - cy; return fin(edge(Math.hypot((dx * c + dy * s) / a, (-dx * s + dy * c) / b), feather, falloff)); };
    case 'rect': return (x, y) => { const dx = x - cx, dy = y - cy; return fin(edge(Math.max(Math.abs(dx * c + dy * s) / a, Math.abs(-dx * s + dy * c) / b), feather, falloff)); };
    case 'curve': {
      const outline = curveLoopPoints(zone.curvePoints);
      if (outline.length < 3) return () => fin(0);
      return (x, y) => {
        const dx = x - cx, dy = y - cy;
        const px = (dx * c + dy * s) / a, py = (-dx * s + dy * c) / b;
        if (!insideLoop(px, py, outline)) return fin(0);
        if (feather <= 0.0005) return fin(1);
        const distance = distanceToLoop(px, py, outline);
        return fin(edge(1 - distance / feather, 1, falloff));
      };
    }
    case 'linear': {
      const k = 1 / (2 * a * Math.max(0.02, feather));
      return (x, y) => fin(ramp(0.5 + ((x - cx) * c + (y - cy) * s) * k, falloff));
    }
    case 'mask': {
      const src = zone.source;
      if (!src) return () => fin(0);
      const sampler = createSampler(src, W, H), soft = Math.max(0.001, feather * 0.5), thr = zone.threshold;
      return (x, y) => fin(smoothstep(thr - soft, thr + soft, sampler.scalar(x, y)));
    }
  }
}

/** A gate for an effect: 1 everywhere when the influence is off, otherwise lerp(1, coverage, amount). */
export function createGate(infl: ZoneInfluence, W: number, H: number): ZoneFn | null {
  if (!infl.enabled) return null;
  const z = createZone(infl.zone, W, H), amount = infl.amount;
  return (x, y) => 1 + (z(x, y) - 1) * amount;
}
