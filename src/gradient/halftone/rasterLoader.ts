import { getRaster, hasRaster, isRasterKind, paperRasterKey, rasterKey, registerRaster } from './sources';
import type { HalftoneDoc, SourceSpec } from './types';

/* ═══════════ Browser-side raster sources (image / text / SVG) ═══════════
 * The generator itself is DOM-free: it reads pixels from a registry. This module is the only place that touches the DOM —
 * it decodes uploaded files, draws text, and registers the pixels so the generator can sample them. Nothing here runs
 * during tests or on the server.
 */

const MAX_EDGE = 768;

/** Every raster-backed source used by a document (layer source, mask source, per-ink sources). */
export function rasterSpecs(doc: HalftoneDoc): SourceSpec[] {
  const out: SourceSpec[] = [];
  for (const l of doc.layers) {
    out.push(l.mapping.source);
    if (l.mapping.mask.enabled) out.push(l.mapping.mask.source);
    for (const ink of l.color.inks) if (ink.source) out.push(ink.source);
  }
  return out.filter(isRasterKind);
}

const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('The image could not be decoded'));
  img.src = url;
});

function fitSize(w: number, h: number, max = MAX_EDGE) {
  const k = Math.min(1, max / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

async function rasteriseFile(spec: SourceSpec) {
  const img = await loadImage(spec.imageData);
  const natural = { w: img.naturalWidth || MAX_EDGE, h: img.naturalHeight || MAX_EDGE };
  const { w, h } = fitSize(natural.w, natural.h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  // transparent regions read as white paper, so a logo on a transparent background halftones the logo only
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

async function rasteriseBackground(imageData: string) {
  const img = await loadImage(imageData);
  const natural = { w: img.naturalWidth || MAX_EDGE, h: img.naturalHeight || MAX_EDGE };
  const { w, h } = fitSize(natural.w, natural.h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

function rasteriseText(spec: SourceSpec, W: number, H: number) {
  const { w, h } = fitSize(W, H);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#000000'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const lines = (spec.text || ' ').split('\n').slice(0, 8);
  const family = spec.fontFamily || 'system-ui, sans-serif', weight = spec.fontWeight || 800;
  // largest font size at which every line fits the canvas
  let size = h * 0.6;
  const measure = (s: number) => { ctx.font = `${weight} ${s}px ${family}`; return Math.max(...lines.map(l => ctx.measureText(l).width)); };
  const widest = measure(size);
  if (widest > w * 0.9) size *= (w * 0.9) / widest;
  size = Math.min(size, (h * 0.9) / (lines.length * 1.05));
  ctx.font = `${weight} ${size}px ${family}`;
  const lh = size * 1.05, y0 = h / 2 - ((lines.length - 1) * lh) / 2;
  lines.forEach((l, i) => ctx.fillText(l, w / 2, y0 + i * lh));
  return { w, h, data: ctx.getImageData(0, 0, w, h).data };
}

/** Make sure every raster source of the document is decoded and registered. Resolves true when something new was registered
 *  (the caller should re-render, because the geometry that was generated without the pixels was a placeholder). */
export async function ensureRasters(doc: HalftoneDoc, W: number, H: number): Promise<boolean> {
  let added = false;
  for (const spec of rasterSpecs(doc)) {
    const key = rasterKey(spec, W, H);
    if (!key || hasRaster(key)) continue;
    try {
      if (spec.kind === 'text') registerRaster(key, rasteriseText(spec, W, H));
      else if (spec.imageData) registerRaster(key, await rasteriseFile(spec));
      else continue;
      added = true;
    } catch { /* an undecodable file keeps the neutral placeholder; the panel shows the load error separately */ }
  }
  const paperKey = paperRasterKey(doc.paper.imageData ?? '');
  if (paperKey && !hasRaster(paperKey)) {
    try { registerRaster(paperKey, await rasteriseBackground(doc.paper.imageData!)); added = true; }
    catch { /* the image upload validates decoding before it is saved */ }
  }
  return added;
}

/** True while some raster source is waiting to be decoded. */
export const needsRasters = (doc: HalftoneDoc, W: number, H: number): boolean =>
  rasterSpecs(doc).some(spec => { const k = rasterKey(spec, W, H); return !!k && !getRaster(k); })
  || !!paperRasterKey(doc.paper.imageData ?? '') && !getRaster(paperRasterKey(doc.paper.imageData ?? ''));

/** Read an uploaded file into a compact data URL; ordinary sources are flattened, paper images retain transparency. */
async function readFile(file: File, preserveAlpha: boolean): Promise<string> {
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    const text = await file.text();
    if (!/<svg[\s>]/i.test(text)) throw new Error('That file is not a valid SVG');
    return `data:image/svg+xml;utf8,${encodeURIComponent(text)}`;
  }
  if (!file.type.startsWith('image/')) throw new Error('Choose an image (PNG, JPG, WebP) or an SVG file');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const { w, h } = fitSize(img.naturalWidth, img.naturalHeight, 1024);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d')!;
    if (!preserveAlpha) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
    ctx.drawImage(img, 0, 0, w, h);
    if (!preserveAlpha) return c.toDataURL('image/jpeg', 0.84);
    const webp = c.toDataURL('image/webp', 0.84);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
  } finally { URL.revokeObjectURL(url); }
}

/** Source images are flattened to white; paper backgrounds keep transparent pixels. */
export const readSourceFile = (file: File): Promise<string> => readFile(file, false);
export const readBackgroundFile = (file: File): Promise<string> => readFile(file, true);
