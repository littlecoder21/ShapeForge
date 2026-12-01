import { clamp, lerp } from './math';
import { createZone, type ZoneFn } from './masks';
import type { PatternRegion, RegionBlend } from './types';

/* ═══════════ Pattern regions: per-position overrides ═══════════
 * A region is a zone (same shapes as density zones and hybrid masks) with numeric overrides. Regions that bring their own
 * pattern are handled by the hybrid engine (compose.ts); this module answers the other half — "inside this region, how
 * should density, dot size, variation, tone, warp strength and opacity change?" — by blending every region's overrides
 * with its zone coverage, in order, through each region's blend mode.
 */

export interface RegionValues { density: number; dotSize: number; variation: number; tone: number; warpInfluence: number; opacity: number }
export interface RegionField {
  at(x: number, y: number, out: RegionValues): void;
  /** which overrides can differ from neutral (so the generator can skip work) */
  touches: { density: boolean; dotSize: boolean; variation: boolean; tone: boolean; warp: boolean; opacity: boolean };
}
export const neutralRegion = (): RegionValues => ({ density: 1, dotSize: 1, variation: 0, tone: 0, warpInfluence: 1, opacity: 1 });

function combine(acc: number, value: number, neutral: number, cov: number, blend: RegionBlend): number {
  switch (blend) {
    case 'add': return acc + (value - neutral) * cov;
    case 'multiply': return neutral === 1 ? acc * lerp(1, value, cov) : acc + (value - neutral) * cov;
    default: return lerp(acc, value, cov);
  }
}

export function createRegionField(regions: PatternRegion[], W: number, H: number): RegionField | null {
  const list = regions.filter(r => r.enabled);
  if (!list.length) return null;
  const zones = list.map(r => ({ r, z: createZone(r.zone, W, H) as ZoneFn }));
  const touches = {
    density: list.some(r => r.density !== 1), dotSize: list.some(r => r.dotSize !== 1), variation: list.some(r => r.variation !== 0),
    tone: list.some(r => r.tone !== 0), warp: list.some(r => r.warpInfluence !== 1), opacity: list.some(r => r.opacity !== 1),
  };
  if (!Object.values(touches).some(Boolean)) return null;
  return {
    touches,
    at(x, y, out) {
      out.density = 1; out.dotSize = 1; out.variation = 0; out.tone = 0; out.warpInfluence = 1; out.opacity = 1;
      for (const { r, z } of zones) {
        const c = z(x, y);
        if (c <= 0) continue;
        out.density = combine(out.density, r.density, 1, c, r.blend);
        out.dotSize = combine(out.dotSize, r.dotSize, 1, c, r.blend);
        out.variation = combine(out.variation, r.variation, 0, c, r.blend);
        out.tone = combine(out.tone, r.tone, 0, c, r.blend);
        out.warpInfluence = combine(out.warpInfluence, r.warpInfluence, 1, c, r.blend);
        out.opacity = combine(out.opacity, r.opacity, 1, c, r.blend);
      }
      out.density = clamp(out.density, 0, 3); out.dotSize = clamp(out.dotSize, 0, 4); out.variation = clamp(out.variation, 0, 1);
      out.tone = clamp(out.tone, -1, 1); out.warpInfluence = clamp(out.warpInfluence, 0, 3); out.opacity = clamp(out.opacity, 0, 1);
    },
  };
}
