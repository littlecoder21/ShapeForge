import { newLayer, type GradientLayer } from '../engine/model';
import { defaultDoc } from './defaults';
import { generateDoc, isTimeDependent } from './generate';
import { geometryToSvg, renderHalftoneCanvas, renderHalftoneSvg } from './render';
import type { SourceRaster } from './sources';
import type { HalftoneDoc } from './types';

/* ═══════════ Bridge: Halftone Studio ⇄ the existing gradient pipeline ═══════════
 * A halftone is stored on an ordinary GradientLayer (`layer.halftone`). That keeps every layer feature working — opacity,
 * blend mode, effects, transform, mask, texture, undo, project JSON — and lets each output path pick the halftone up:
 *   live preview  → HalftoneCanvas (canvas)            css.ts  → baked SVG as the layer background
 *   svg.ts        → real inline geometry               raster.ts → the canvas renderer, scaled for PNG
 */

type Size = { w: number; h: number };

/** True when the layer is drawn by the halftone engine. */
export const usesHalftone = (layer: GradientLayer): boolean => !!layer.halftone && layer.halftone.layers.length > 0 && layer.solidColor === undefined && !layer.text;

export const HALFTONE_CSS_ELEMENT_LIMIT = 40000;
export const HALFTONE_SVG_ELEMENT_LIMIT = 200000;

const opts = (doc: HalftoneDoc, c: Size, sourceRaster?: SourceRaster, sourceKey?: string) => ({ W: c.w, H: c.h, time: doc.time, pointer: doc.pointer, sourceRaster, sourceKey });

/** Minimal data-URI escaping for SVG (smaller than percent-encoding everything). */
export const svgDataUri = (svg: string): string => `data:image/svg+xml,${svg.replace(/"/g, "'").replace(/%/g, '%25').replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/\s+/g, ' ')}`;

const bakeCache = new Map<string, { uri: string; truncated: boolean }>();
/** The halftone as a still-frame SVG data URI — what the CSS export (and thumbnails) use as the layer background. */
export function halftoneBake(doc: HalftoneDoc, canvas: Size, sourceRaster?: SourceRaster, sourceKey?: string): { uri: string; truncated: boolean } {
  const key = `${JSON.stringify(doc)}|${canvas.w}x${canvas.h}|${sourceKey ?? ''}`;
  const hit = bakeCache.get(key);
  if (hit) return hit;
  const geoms = generateDoc(doc, opts(doc, canvas, sourceRaster, sourceKey));
  const frag = geometryToSvg(geoms, { W: canvas.w, H: canvas.h, idPrefix: 'hb', maxElements: HALFTONE_CSS_ELEMENT_LIMIT });
  const paper = doc.paper.enabled ? `<rect width="${canvas.w}" height="${canvas.h}" fill="${doc.paper.color}"/>` : '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas.w} ${canvas.h}" preserveAspectRatio="none">${frag.defs ? `<defs>${frag.defs}</defs>` : ''}${paper}${frag.body}</svg>`;
  const out = { uri: svgDataUri(svg), truncated: frag.truncated };
  if (bakeCache.size > 6) bakeCache.delete(bakeCache.keys().next().value as string);
  bakeCache.set(key, out);
  return out;
}

/** Inline SVG geometry for svg.ts (defs + body), with ids prefixed so several layers can share one file. */
export function halftoneSvgParts(doc: HalftoneDoc, canvas: Size, id: string, sourceRaster?: SourceRaster, sourceKey?: string): { defs: string; body: string; truncated: boolean } {
  const geoms = generateDoc(doc, opts(doc, canvas, sourceRaster, sourceKey));
  const frag = geometryToSvg(geoms, { W: canvas.w, H: canvas.h, idPrefix: `${id}-h`, maxElements: HALFTONE_SVG_ELEMENT_LIMIT });
  const paper = doc.paper.enabled ? `<rect width="${canvas.w}" height="${canvas.h}" fill="${doc.paper.color}"/>` : '';
  return { defs: frag.defs, body: `<g>${paper}${frag.body}</g>`, truncated: frag.truncated };
}

/** Draw the halftone into a layer canvas for PNG export (the context already carries the layer / export transform). */
export function drawHalftoneIntoContext(ctx: CanvasRenderingContext2D, doc: HalftoneDoc, canvas: Size, scale: number, sourceRaster?: SourceRaster, sourceKey?: string): void {
  const px = Math.min(scale, 4096 / Math.max(canvas.w, canvas.h, 1));
  const off = document.createElement('canvas');
  off.width = Math.max(1, Math.round(canvas.w * px)); off.height = Math.max(1, Math.round(canvas.h * px));
  renderHalftoneCanvas(off, doc, { ...opts(doc, canvas, sourceRaster, sourceKey), scale: px });
  ctx.drawImage(off, 0, 0, canvas.w, canvas.h);
}

/** Standalone exports straight from a document (the Studio's own Export section). */
export const halftoneSvgFile = (doc: HalftoneDoc, canvas: Size, transparent = false, sourceRaster?: SourceRaster, sourceKey?: string): string => renderHalftoneSvg(doc, { ...opts(doc, canvas, sourceRaster, sourceKey), transparent, maxElements: HALFTONE_SVG_ELEMENT_LIMIT });

export function halftonePng(doc: HalftoneDoc, canvas: Size, scale = 1, transparent = false, sourceRaster?: SourceRaster, sourceKey?: string): Promise<Blob> {
  const c = document.createElement('canvas');
  const px = Math.min(scale, 8192 / Math.max(canvas.w, canvas.h, 1));
  c.width = Math.max(1, Math.round(canvas.w * px)); c.height = Math.max(1, Math.round(canvas.h * px));
  renderHalftoneCanvas(c, doc, { ...opts(doc, canvas, sourceRaster, sourceKey), scale: px, transparent });
  return new Promise((resolve, reject) => c.toBlob(b => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png'));
}

export const halftoneIsAnimated = (doc: HalftoneDoc): boolean => doc.layers.some(l => l.visible && isTimeDependent(l));

/** True when a visible sub-layer has a route driven by the pointer (the live canvas then listens for it). */
export const halftoneUsesPointer = (doc: HalftoneDoc): boolean => doc.layers.some(l => l.visible && (l.pointerEffect.style !== 'none' || l.mapping.routes.some(r => r.enabled && r.source === 'pointer')));

/** A new GradientLayer that carries a halftone document. */
export function newHalftoneLayer(doc: HalftoneDoc = defaultDoc(), name = 'Halftone'): GradientLayer {
  return newLayer('linear', { name, halftone: doc });
}
