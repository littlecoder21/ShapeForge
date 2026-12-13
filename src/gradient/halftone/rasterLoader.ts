import { analyzeRaster, processRaster, type Plane, type RasterStats } from './rasterProc';
import { MAX_SOURCE_DATA } from './defaults';
import { baseKey, getRaster, hasRaster, isRasterKind, paperRasterKey, rasterFamily, rasterKey, registerRaster } from './sources';
import { getProc, isFileSource, MAX_EDGE, svgEdge } from './sourceProc';
import { isSvgDataUrl, markVerifiedSvgUrl, MAX_SVG_CHARS, prepareSvgForRaster, sanitizeSvg, svgFromDataUrl, svgToDataUrl, type SanitizedSvg } from './svgSafe';
import type { HalftoneDoc, SourceFit, SourceMeta, SourceSpec, SvgReport } from './types';

/* ═══════════ Browser-side raster sources (image / SVG / text) ═══════════
 * The generator itself is DOM-free: it reads pixels from a registry. This module is the only place that touches the DOM.
 * It decodes the stored file, renders an SVG at the requested resolution, runs the processing stack (rasterProc) and registers
 * the result. Every stage is cached, so dragging a slider re-runs only the stages that slider affects:
 *   file → decode / render (keyed by file, crop, size, SVG parts) → process (keyed by every pixel-changing setting) → registry
 * The stored file is never altered; an SVG stays vector text and is re-rendered (never magnified) when the zoom or resolution grows.
 */

const PAPER_EDGE = 1600;
const MAX_PIXELS = 12_000_000;
/** longest edge kept when a picture is imported (it is never enlarged) */
export const IMPORT_EDGE = 2048;
/** stored size budget of an imported picture, in characters of its data URL: large enough for a sharp photo, small enough for browser storage */
export const IMPORT_BUDGET = 1_400_000;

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

/* ───────────── decoding ───────────── */

const loadImage = (url: string) => new Promise<HTMLImageElement>((resolve, reject) => {
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('The image could not be decoded'));
  img.src = url;
});

const canvasOf = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const ctxOf = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

/** Draw a region of `src` into a w×h canvas. Large reductions go through repeated halving, which averages every source pixel
 *  (a single drawImage at a high ratio skips pixels and aliases fine detail — the "crunchy photo" look). */
function drawScaled(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, w: number, h: number): HTMLCanvasElement {
  let cur: CanvasImageSource = src, cx = sx, cy = sy, cw = sw, ch = sh;
  while (cw / 2 >= w && ch / 2 >= h) {
    const nw = Math.max(w, Math.ceil(cw / 2)), nh = Math.max(h, Math.ceil(ch / 2));
    const t = canvasOf(nw, nh), tc = ctxOf(t);
    tc.imageSmoothingEnabled = true; tc.imageSmoothingQuality = 'high';
    tc.drawImage(cur, cx, cy, cw, ch, 0, 0, nw, nh);
    cur = t; cx = 0; cy = 0; cw = nw; ch = nh;
  }
  const out = canvasOf(w, h), oc = ctxOf(out);
  oc.imageSmoothingEnabled = true; oc.imageSmoothingQuality = 'high';
  oc.drawImage(cur, cx, cy, cw, ch, 0, 0, w, h);
  return out;
}
function sizeWithin(w: number, h: number, edge: number): { w: number; h: number } {
  let k = Math.min(1, edge / Math.max(w, h, 1));
  if (w * h * k * k > MAX_PIXELS) k = Math.sqrt(MAX_PIXELS / (w * h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** decoded pictures, remembered per file so changing the crop or size does not decode the file again */
const pictures = new Map<string, HTMLImageElement>();
async function picture(family: string, data: string): Promise<HTMLImageElement> {
  const hit = pictures.get(family);
  if (hit) { pictures.delete(family); pictures.set(family, hit); return hit; }
  const img = await loadImage(data);
  pictures.set(family, img);
  if (pictures.size > 3) pictures.delete(pictures.keys().next().value as string);
  return img;
}
/** sanitised SVG per file: parsed once, however many times it is re-rendered */
const svgs = new Map<string, SanitizedSvg>();
function sanitised(family: string, data: string): SanitizedSvg {
  const hit = svgs.get(family);
  if (hit) return hit;
  const s = sanitizeSvg(svgFromDataUrl(data));
  svgs.set(family, s);
  if (svgs.size > 4) svgs.delete(svgs.keys().next().value as string);
  return s;
}

interface Decoded { plane: Plane; w: number; h: number; natural: { w: number; h: number } }
const bases = new Map<string, Decoded>();
let baseBytes = 0;
const rememberBase = (key: string, d: Decoded) => {
  bases.set(key, d); baseBytes += d.plane.data.byteLength;
  while (baseBytes > 96 * 1024 * 1024 && bases.size > 1) { const k = bases.keys().next().value as string; baseBytes -= bases.get(k)!.plane.data.byteLength; bases.delete(k); }
};

/** The picture or the SVG rendered at the requested size, transparency intact. */
async function decodeBase(spec: SourceSpec): Promise<Decoded> {
  const key = baseKey(spec);
  const hit = bases.get(key);
  if (hit) { bases.delete(key); bases.set(key, hit); return hit; }
  const p = getProc(spec), family = rasterFamily(spec), c = p.crop;
  let decoded: Decoded;
  if (spec.kind === 'svg' || isSvgDataUrl(spec.imageData)) {
    const { svg, viewBox } = sanitised(family, spec.imageData);
    const [vx, vy, vw, vh] = viewBox;
    // a crop is a new viewBox: the artwork is re-rendered from its geometry, so it stays sharp at any crop
    const box: [number, number, number, number] = [vx + (vw * c.l) / 100, vy + (vh * c.t) / 100, vw * (1 - (c.l + c.r) / 100), vh * (1 - (c.t + c.b) / 100)];
    const size = sizeWithin(box[2], box[3], svgEdge(spec));
    const aspect = box[2] / box[3];
    const w = aspect >= 1 ? size.w : Math.max(1, Math.round(size.h * aspect)), h = aspect >= 1 ? Math.max(1, Math.round(size.w / aspect)) : size.h;
    const markup = prepareSvgForRaster(svg, { viewBox: box, width: w, height: h, parts: spec.svg?.parts ?? 'all' });
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
    try {
      const img = await loadImage(url);
      const cv = canvasOf(w, h), cx = ctxOf(cv);
      cx.drawImage(img, 0, 0, w, h);
      decoded = { plane: { w, h, data: cx.getImageData(0, 0, w, h).data }, w, h, natural: { w: vw, h: vh } };
    } finally { URL.revokeObjectURL(url); }
  } else {
    const img = await picture(family, spec.imageData);
    const nw = img.naturalWidth || 1, nh = img.naturalHeight || 1;
    const sx = (nw * c.l) / 100, sy = (nh * c.t) / 100, sw = Math.max(1, nw * (1 - (c.l + c.r) / 100)), sh = Math.max(1, nh * (1 - (c.t + c.b) / 100));
    const { w, h } = sizeWithin(sw, sh, p.resolution);
    const cv = drawScaled(img, sx, sy, sw, sh, w, h);
    decoded = { plane: { w, h, data: ctxOf(cv).getImageData(0, 0, w, h).data }, w, h, natural: { w: nw, h: nh } };
  }
  rememberBase(key, decoded);
  return decoded;
}

/* ───────────── text ───────────── */

function rasteriseText(spec: SourceSpec, W: number, H: number) {
  const { w, h } = sizeWithin(W, H, 768);
  const c = canvasOf(w, h);
  const ctx = ctxOf(c);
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

async function rasteriseBackground(imageData: string) {
  const img = await loadImage(imageData);
  const { w, h } = sizeWithin(img.naturalWidth || PAPER_EDGE, img.naturalHeight || PAPER_EDGE, PAPER_EDGE);
  const cv = drawScaled(img, 0, 0, img.naturalWidth || w, img.naturalHeight || h, w, h);
  return { w, h, data: ctxOf(cv).getImageData(0, 0, w, h).data };
}

/* ───────────── the registry feed ───────────── */

/** raster keys the latest ensure call asked for: work for a key nobody wants any more (a slider moved on) is skipped */
let wanted = new Set<string>();
const inflight = new Map<string, Promise<boolean>>();

async function buildFile(spec: SourceSpec, key: string): Promise<boolean> {
  const decoded = await decodeBase(spec);
  if (!wanted.has(key)) return false;                       // superseded while decoding
  await new Promise(r => setTimeout(r, 0));                 // let the frame that asked for this paint before the heavy work
  if (!wanted.has(key)) return false;
  const raster = processRaster(decoded.plane, getProc(spec), !!spec.proc);
  registerRaster(key, raster, rasterFamily(spec));
  return true;
}

/** Make sure every raster source of the document is decoded, processed and registered. Resolves true when something new was
 *  registered (the caller should re-render, because the geometry that was generated without the pixels was a placeholder). */
export async function ensureRasters(doc: HalftoneDoc, W: number, H: number): Promise<boolean> {
  const specs = rasterSpecs(doc);
  const keys = new Set<string>();
  for (const spec of specs) { const k = rasterKey(spec, W, H); if (k) keys.add(k); }
  wanted = keys;
  let added = false;
  for (const spec of specs) {
    const key = rasterKey(spec, W, H);
    if (!key || hasRaster(key)) continue;
    try {
      if (spec.kind === 'text') { registerRaster(key, rasteriseText(spec, W, H)); added = true; continue; }
      if (!spec.imageData) continue;
      let job = inflight.get(key);
      if (!job) { job = buildFile(spec, key).finally(() => inflight.delete(key)); inflight.set(key, job); }
      if (await job) added = true;
    } catch { /* an undecodable file keeps the neutral placeholder; the panel shows the load error separately */ }
  }
  const paperKey = paperRasterKey(doc.paper.imageData ?? '');
  if (paperKey && !hasRaster(paperKey)) {
    try { registerRaster(paperKey, await rasteriseBackground(doc.paper.imageData!)); added = true; }
    catch { /* the image upload validates decoding before it is saved */ }
  }
  return added;
}

/** Register the text rasters of a document right now. Text is drawn synchronously, so unlike a file it needs no await — and this touches
 *  nothing else (in particular not the "wanted" set of the main canvas), so small side renders such as preset thumbnails can use it safely. */
export function ensureTextRastersSync(doc: HalftoneDoc, W: number, H: number): boolean {
  let added = false;
  for (const spec of rasterSpecs(doc)) {
    if (spec.kind !== 'text') continue;
    const key = rasterKey(spec, W, H);
    if (!key || hasRaster(key)) continue;
    try { registerRaster(key, rasteriseText(spec, W, H)); added = true; } catch { /* keeps the neutral placeholder */ }
  }
  return added;
}

/** True while some raster source is waiting to be decoded. */
export const needsRasters = (doc: HalftoneDoc, W: number, H: number): boolean =>
  rasterSpecs(doc).some(spec => { const k = rasterKey(spec, W, H); return !!k && !getRaster(k); })
  || !!paperRasterKey(doc.paper.imageData ?? '') && !getRaster(paperRasterKey(doc.paper.imageData ?? ''));

/** Statistics of a source's processed raster (for the panel's histogram hints and "Auto-tune"). Null until it is registered. */
export function sourceStats(spec: SourceSpec, W: number, H: number): RasterStats | null {
  const k = rasterKey(spec, W, H);
  const r = k ? getRaster(k) : undefined;
  return r ? analyzeRaster(r) : null;
}
/** Stats of the file as imported — before the processing stack — so "Auto-tune" always starts from the original tones. */
export async function sourceBaseStats(spec: SourceSpec): Promise<RasterStats> {
  const d = await decodeBase(spec);
  return analyzeRaster(processRaster(d.plane, { ...getProc(spec), alpha: 'keep', blur: 0, exposure: 0, brightness: 0, contrast: 0, gamma: 1, autoLevels: 0, sharpen: 0, detail: 0, edgeMode: 'off', thresholdOn: false, invert: false, grayscale: 0, saturation: 0, hue: 0, extractOn: false, channel: 'off' }, true));
}

/* ───────────── import ───────────── */

export interface ImportedSource { imageData: string; kind: 'image' | 'svg'; fit: SourceFit; meta: SourceMeta; report?: SvgReport }

const isSvgFile = (f: File) => f.type === 'image/svg+xml' || /\.svg$/i.test(f.name);

/** Read an uploaded file for use as a halftone source. A picture keeps up to 2048 px and its transparency; an SVG is sanitised
 *  (scripts, event handlers, external references and DOCTYPE removed — see svgSafe) and kept as vector text. */
export async function importSourceFile(file: File, budget = IMPORT_BUDGET): Promise<ImportedSource> {
  if (isSvgFile(file)) {
    if (file.size > MAX_SVG_CHARS * 1.1) throw new Error(`That SVG is too large (${(file.size / 1e6).toFixed(1)} MB, limit ${MAX_SVG_CHARS / 1e6} MB)`);
    const s = sanitizeSvg(await file.text());
    const url = svgToDataUrl(s.svg);
    if (url.length > MAX_SOURCE_DATA) throw new Error('That SVG is too large to store in the project — simplify it or reduce its paths');
    markVerifiedSvgUrl(url);
    return { imageData: url, kind: 'svg', fit: 'contain', report: s.report, meta: { name: file.name, type: 'svg', width: s.viewBox[2], height: s.viewBox[3], hasAlpha: true, bytes: url.length, svg: s.report } };
  }
  if (!file.type.startsWith('image/')) throw new Error('Choose a picture (PNG, JPG, WebP) or an SVG file');
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const nw = img.naturalWidth, nh = img.naturalHeight;
    let { w, h } = sizeWithin(nw, nh, IMPORT_EDGE);
    let canvas = drawScaled(img, 0, 0, nw, nh, w, h);
    // is there real transparency? (decides lossless vs. JPEG storage and the default alpha handling)
    const px = ctxOf(canvas).getImageData(0, 0, w, h).data;
    let hasAlpha = false;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 250) { hasAlpha = true; break; }
    const encode = (q: number) => {
      if (!hasAlpha) return canvas.toDataURL('image/jpeg', q);
      const webp = canvas.toDataURL('image/webp', q);
      return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
    };
    let quality = 0.9, data = encode(quality);
    // stay inside the storage budget: lower the quality first, then the size
    for (let guard = 0; data.length > budget && guard < 14; guard++) {
      if (quality > 0.66 && (hasAlpha ? data.startsWith('data:image/webp') : true)) quality -= 0.06;
      else { w = Math.max(64, Math.round(w * 0.86)); h = Math.max(64, Math.round(h * 0.86)); canvas = drawScaled(img, 0, 0, nw, nh, w, h); }
      data = encode(quality);
    }
    if (data.length > MAX_SOURCE_DATA) throw new Error('That picture is too large to store in the project');
    return { imageData: data, kind: 'image', fit: 'cover', meta: { name: file.name, type: 'image', width: nw, height: nh, hasAlpha, bytes: data.length } };
  } finally { URL.revokeObjectURL(objectUrl); }
}

/** Kept for callers that only need the data URL. */
export const readSourceFile = async (file: File): Promise<string> => (await importSourceFile(file)).imageData;

/** Paper backgrounds keep their transparency and a modest size. */
export async function readBackgroundFile(file: File): Promise<string> {
  if (isSvgFile(file)) { const url = svgToDataUrl(sanitizeSvg(await file.text()).svg); markVerifiedSvgUrl(url); return url; }
  if (!file.type.startsWith('image/')) throw new Error('Choose an image (PNG, JPG, WebP) or an SVG file');
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const { w, h } = sizeWithin(img.naturalWidth, img.naturalHeight, 1600);
    const c = drawScaled(img, 0, 0, img.naturalWidth, img.naturalHeight, w, h);
    const webp = c.toDataURL('image/webp', 0.86);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
  } finally { URL.revokeObjectURL(url); }
}
export { MAX_EDGE };
