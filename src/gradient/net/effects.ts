import { EFFECTS } from '../engine/effects';
import type { NetEffect, NetMesh } from './types';
import type { Scene } from './scene';
import { applyLocalEffectsWith, hasLocalEffects, scaleFilterLengths, type LocalEffectsReport } from './localEffects';

/* ═══════════ Local effects (region / cell) ═══════════
 * Region and cell effects reuse the studio's own effect registry (src/gradient/engine/effects.ts): no second effect engine. The
 * registry's canvas filter strings (blur, brightness, contrast, saturation, hue, grayscale, bloom, colour bleed, colour drift) are
 * applied to a copy of the rendered mesh, masked by the exact curved outline of the region's cells, and composited back (that part
 * lives in localEffects.ts, which the exported page script shares). Effects that only exist as SVG filters (grain, turbulence,
 * iridescence …) cannot run on a canvas and are skipped here; they remain available on the whole layer, where the layer's own effect
 * stack drives them.
 */

export type { LocalEffectsReport };
export { hasLocalEffects };

/** The canvas filter of an effect with its px lengths left at project scale ('' when the effect has no canvas form). */
export function canvasFilterTemplate(e: NetEffect): string {
  const def = EFFECTS[e.type];
  if (!def || !e.enabled) return '';
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.key] = e.params[p.key] ?? p.def;
  return def.canvas(params);
}

/** Canvas filter for an effect, with every px length scaled to the render size. '' when the effect has no canvas form. */
export function canvasFilterOf(e: NetEffect, scale: number): string {
  const template = canvasFilterTemplate(e);
  return template ? scaleFilterLengths(template, scale) : '';
}

/** Applies every region / cell effect of the mesh on top of what is already drawn in `ctx` (a w × h canvas). `scale` = render px per project px. */
export function applyLocalEffects(ctx: CanvasRenderingContext2D, net: NetMesh, scene: Scene, w: number, h: number, scale: number): LocalEffectsReport {
  return applyLocalEffectsWith(ctx, net, scene, w, h, scale, canvasFilterOf);
}
