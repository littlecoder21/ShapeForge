import { pngDataUri } from '../engine/png';
import { applyLocalEffects, hasLocalEffects, type LocalEffectsReport } from './effects';
import { rasterizeAnimationMask, rasterizeNodeFxMask, renderNetPixels, type RenderStats } from './raster';
import { buildScene, type RenderOpts } from './scene';
import { netFxOf, type NetMesh } from './types';

/* Browser side of the renderer: paints the CPU result into a canvas, adds the local (region / cell) effects and bakes still images. */

export interface NetCanvasOpts extends RenderOpts {
  /** the project canvas width the mesh belongs to; effect lengths (blur radii) scale by w / refW */
  refW?: number;
  /** false skips region / cell effects (interaction frames) */
  effects?: boolean;
  /** Include masks for node-scoped layer Effects and Texture. */
  nodeFxMasks?: boolean;
}

/** Draws the mesh into `canvas` at w × h. The canvas is only resized when it has to be (resizing clears it and flickers). */
export function renderNetToCanvas(canvas: HTMLCanvasElement, net: NetMesh, w: number, h: number, o: NetCanvasOpts = {}): {
  stats: RenderStats; fx: LocalEffectsReport;
  animationMask?: { data: Uint8ClampedArray; w: number; h: number };
  nodeFxMasks?: { effects: { data: Uint8ClampedArray; w: number; h: number }; texture: { data: Uint8ClampedArray; w: number; h: number } };
} {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create a canvas context for the net mesh');
  const { data, stats, scene } = renderNetPixels(net, w, h, o);
  const image = ctx.createImageData(w, h);
  image.data.set(data);
  ctx.putImageData(image, 0, 0);
  const fx = o.effects !== false && hasLocalEffects(net) ? applyLocalEffects(ctx, net, scene, w, h, w / Math.max(1, o.refW ?? w)) : { applied: 0, skipped: [] };
  const nodeFxMasks = o.nodeFxMasks && netFxOf(net).scope === 'nodes'
    ? { effects: rasterizeNodeFxMask(scene, 'effects', 1280), texture: rasterizeNodeFxMask(scene, 'texture', 1280) }
    : undefined;
  return { stats, fx, ...(o.animationMask ? { animationMask: rasterizeAnimationMask(scene) } : {}), ...(nodeFxMasks ? { nodeFxMasks } : {}) };
}

/** Paints the mesh into an existing 2D context at the project's pixel size × scale (used by the PNG exporter). */
export function drawNetIntoContext(ctx: CanvasRenderingContext2D, net: NetMesh, canvas: { w: number; h: number }, scale = 1): void {
  const w = Math.max(1, Math.round(canvas.w * scale)), h = Math.max(1, Math.round(canvas.h * scale));
  const tmp = document.createElement('canvas');
  renderNetToCanvas(tmp, net, w, h, { quality: 'full', refW: canvas.w });
  ctx.drawImage(tmp, 0, 0, canvas.w, canvas.h);
}

const bakeCache = new Map<string, string>();
const nodeFxMaskCache = new Map<string, string>();
const hashOf = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };

/** The mesh as a PNG data URI (what CSS / SVG exports embed). Cached by content. In a browser the PNG is compressed; elsewhere it is a stored PNG at reduced size. */
export function netBakeUri(net: NetMesh, canvas: { w: number; h: number }, maxEdge = 1280): string {
  const hasDom = typeof document !== 'undefined';
  const edge = hasDom ? maxEdge : 384, k = Math.min(1, edge / Math.max(canvas.w, canvas.h)), w = Math.max(1, Math.round(canvas.w * k)), h = Math.max(1, Math.round(canvas.h * k));
  const json = JSON.stringify(net), key = `${hashOf(json)}:${json.length}:${w}x${h}`;
  const hit = bakeCache.get(key);
  if (hit) return hit;
  let uri: string;
  if (hasDom) { const c = document.createElement('canvas'); renderNetToCanvas(c, net, w, h, { quality: 'full', refW: canvas.w }); uri = c.toDataURL('image/png'); }
  else { uri = pngDataUri(renderNetPixels(net, w, h, { quality: 'full' }).data, w, h); }
  if (bakeCache.size > 8) bakeCache.delete(bakeCache.keys().next().value as string);
  bakeCache.set(key, uri);
  return uri;
}

/** The grid mesh's per-node shader-motion mask, sized like its baked shader source. */
export function netAnimationMaskUri(net: NetMesh, canvas: { w: number; h: number }, maxEdge = 512): string {
  const k = Math.min(1, maxEdge / Math.max(canvas.w, canvas.h));
  const w = Math.max(1, Math.round(canvas.w * k)), h = Math.max(1, Math.round(canvas.h * k));
  const scene = buildScene(net, w, h, { quality: 'full', maxQuads: 120_000, animationMask: true });
  const mask = rasterizeAnimationMask(scene, maxEdge);
  return pngDataUri(mask.data, mask.w, mask.h);
}

/** The selected node-following amount as a PNG alpha mask for CSS / SVG output. */
export function netNodeFxMaskUri(net: NetMesh, canvas: { w: number; h: number }, key: 'effects' | 'texture', maxEdge = 1280): string {
  const k = Math.min(1, maxEdge / Math.max(canvas.w, canvas.h)), w = Math.max(1, Math.round(canvas.w * k)), h = Math.max(1, Math.round(canvas.h * k));
  const json = JSON.stringify(net), cacheKey = `${key}:${hashOf(json)}:${json.length}:${w}x${h}`;
  const hit = nodeFxMaskCache.get(cacheKey);
  if (hit) return hit;
  const scene = buildScene(net, w, h, { quality: 'full', maxQuads: 120_000 });
  const mask = rasterizeNodeFxMask(scene, key, maxEdge), uri = pngDataUri(mask.data, mask.w, mask.h);
  if (nodeFxMaskCache.size > 8) nodeFxMaskCache.delete(nodeFxMaskCache.keys().next().value as string);
  nodeFxMaskCache.set(cacheKey, uri);
  return uri;
}
