import { clearHalftoneCache, generateDoc, type GenerateOptions, type InkGeometry, type LayerGeometry } from './generate';
import { DEG, TAU } from './math';
import { buildOutline, deformOutline, isOrganicShape, morphOutlines, primitiveOf, type Outline } from './shapes';
import { defaultDeform } from './defaults';
import { getRaster, paperRasterKey } from './sources';
import type { DeformItem, ExportProfile, HalftoneDoc, HTBlend, ShapeConfig, ShapeType } from './types';

/* ═══════════ Renderers ═══════════
 * Both renderers consume the same LayerGeometry, so a canvas preview, a PNG export and an SVG export of one document
 * are the same picture. Shapes come from the ElementShaper: it builds (and caches) outlines, morphs them toward the
 * morph target and deforms them, so morphing and deformation change the geometry that is drawn — never an opacity.
 */

/* ───────────── element shaping (shared) ───────────── */

export interface ShapedElement { pts: Float32Array; hole: number; strokeOnly: boolean }

export class ElementShaper {
  private cache = new Map<string, Outline>();
  private items: DeformItem[];
  private implicit: DeformItem;
  readonly explicit: boolean;
  constructor(readonly cfg: ShapeConfig, readonly detail: number) {
    this.items = cfg.deform.filter(d => d.enabled);
    this.explicit = this.items.length > 0;
    this.implicit = defaultDeform('organic', { amount: 1, frequency: 3, randomness: 0.5, xStrength: 1, yStrength: 1 });
  }
  outline(type: ShapeType, variant: number): Outline {
    const v = isOrganicShape(type) ? Math.floor(variant * 12) % 12 : 0;
    const key = `${type}:${v}`;
    let o = this.cache.get(key);
    if (!o) { o = buildOutline(this.cfg, type, this.detail, v); this.cache.set(key, o); }
    return o;
  }
  /** native primitive (circle / ellipse / rect) that can draw this shape exactly */
  primitive(type: ShapeType) { return primitiveOf(this.cfg, type); }
  /** does this element need its own outline (morphed or deformed) rather than the shared one? */
  custom(morph: number, def: number): boolean { return morph > 0.002 || (this.explicit ? def > 0.002 && this.items.some(d => Math.abs(d.amount) > 1e-4 && d.type !== 'morph') : def > 0.01); }
  /** the outline of one element: base shape → morph toward the target → deformation */
  shape(ink: InkGeometry, shapeIdx: number, morph: number, def: number, rand: number, nx: number, ny: number, flow: number): ShapedElement {
    const base = this.outline(ink.shapes[shapeIdx] ?? ink.shapes[0], rand);
    let pts = base.pts, hole = base.hole;
    if (morph > 0.002) {
      const tgt = this.outline(ink.morphTarget, rand);
      pts = morphOutlines(base.pts, tgt.pts, Math.min(1, morph));
      hole = base.hole + (tgt.hole - base.hole) * Math.min(1, morph);
    }
    if (this.explicit ? def > 0.002 : def > 0.01) {
      if (pts === base.pts) pts = new Float32Array(pts);
      else if (pts.length && pts === base.pts) pts = new Float32Array(pts);
      deformOutline(pts, this.explicit ? this.items : [{ ...this.implicit, amount: Math.min(1.5, def) }], { rand, nx, ny, scale: this.explicit ? def : 1, flow });
    }
    return { pts, hole, strokeOnly: base.strokeOnly };
  }
}

/* ───────────── helpers ───────────── */

/** Everything the generator needs from render options. (Dropping the source raster / trail here would draw mesh-sourced
 *  colours and TrailFX in the live preview but not in PNG / SVG exports — they must always be forwarded.) */
const genOptions = (o: GenerateOptions): GenerateOptions => ({ W: o.W, H: o.H, time: o.time, pointer: o.pointer, draft: o.draft, interactive: o.interactive, sourceRaster: o.sourceRaster, sourceKey: o.sourceKey, trailPath: o.trailPath, trailKey: o.trailKey });

const r2 = (v: number) => Math.round(v * 100) / 100;
const hex2 = (n: number) => (n < 16 ? '0' : '') + n.toString(16);
const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const CANVAS_BLEND: Record<HTBlend, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten', 'color-dodge': 'color-dodge', 'color-burn': 'color-burn',
  'hard-light': 'hard-light', 'soft-light': 'soft-light', difference: 'difference', exclusion: 'exclusion', 'plus-lighter': 'lighter',
};
const paperCanvases = new Map<string, HTMLCanvasElement>();

function paperImageCanvas(imageData: string): HTMLCanvasElement | null {
  const key = paperRasterKey(imageData), raster = getRaster(key);
  if (!raster) return null;
  const hit = paperCanvases.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = raster.w; canvas.height = raster.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create an image-background canvas context');
  const pixels = ctx.createImageData(raster.w, raster.h);
  pixels.data.set(raster.data);
  ctx.putImageData(pixels, 0, 0);
  if (paperCanvases.size > 8) paperCanvases.delete(paperCanvases.keys().next().value as string);
  paperCanvases.set(key, canvas);
  return canvas;
}

function drawPaperImage(ctx: Ctx2D, doc: Pick<HalftoneDoc, 'paper'>, W: number, H: number, scale: number) {
  const data = doc.paper.imageData ?? '';
  if (!data) return;
  const image = paperImageCanvas(data);
  if (!image) return;
  const fit = doc.paper.imageFit ?? 'cover';
  if (fit === 'stretch') { ctx.drawImage(image, 0, 0, W * scale, H * scale); return; }
  const k = fit === 'cover' ? Math.max(W / image.width, H / image.height) : Math.min(W / image.width, H / image.height);
  const width = image.width * k, height = image.height * k;
  ctx.drawImage(image, ((W - width) / 2) * scale, ((H - height) / 2) * scale, width * scale, height * scale);
}

const xmlEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function paperSvgBackground(doc: Pick<HalftoneDoc, 'paper'>, W: number, H: number, includePaper = true): string {
  const paper = includePaper && doc.paper.enabled ? `<rect width="${W}" height="${H}" fill="${doc.paper.color}"/>` : '';
  const imageData = doc.paper.imageData ?? '';
  if (!imageData) return paper;
  const fit = doc.paper.imageFit ?? 'cover';
  const preserve = fit === 'stretch' ? 'none' : fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice';
  return `${paper}<image x="0" y="0" width="${W}" height="${H}" href="${xmlEscape(imageData)}" preserveAspectRatio="${preserve}"/>`;
}

/** print mode with overprint off means later inks cover earlier ones instead of mixing */
const effectiveBlend = (g: LayerGeometry, ink: InkGeometry): HTBlend => (g.printMode === 'print' && !g.overprint ? 'normal' : ink.blend);
const strokeWidthOf = (cfg: ShapeConfig) => Math.max(0.4, cfg.strokeWidth);

/* ───────────── canvas renderer ───────────── */

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof document !== 'undefined') { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
  return new OffscreenCanvas(w, h);
}
const scratch: { layer?: AnyCanvas; ink?: AnyCanvas } = {};
function getScratch(kind: 'layer' | 'ink', w: number, h: number): { canvas: AnyCanvas; ctx: Ctx2D } {
  let c = scratch[kind];
  if (!c || c.width !== w || c.height !== h) { c = makeCanvas(w, h); scratch[kind] = c; }
  const ctx = c.getContext('2d') as Ctx2D;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; ctx.clearRect(0, 0, w, h);
  return { canvas: c, ctx };
}

/** One batch of same-coloured dots. A bucket is drawn as several small paths ("chunks") rather than one path with every dot in it:
 *  a single path with tens of thousands of sub-paths is silently not drawn by some phone GPUs / canvas back-ends, which showed up as
 *  a preview (and a PNG export) that drew fine as a quick draft and then went blank once the full-quality dots arrived. */
interface Bucket { chunks: Path2D[]; inChunk: number; color: string; alpha: number }
/** dots per path: opaque batches have identical pixels however they are split; translucent ones keep bigger chunks so overlaps still merge */
const CHUNK_OPAQUE = 900, CHUNK_ALPHA = 2500;
/** how much smaller the chunks get on each retry when a pass is detected as blank */
const CHUNK_RETRY = [1, 0.1, 0.02];
const unitPaths = new WeakMap<Outline, Path2D>();
function unitPath(o: Outline): Path2D {
  let p = unitPaths.get(o);
  if (p) return p;
  p = new Path2D();
  const n = o.pts.length / 2;
  p.moveTo(o.pts[0], o.pts[1]); for (let k = 1; k < n; k++) p.lineTo(o.pts[k * 2], o.pts[k * 2 + 1]); p.closePath();
  if (o.hole > 0.01) { p.moveTo(o.pts[0] * o.hole, o.pts[1] * o.hole); for (let k = n - 1; k >= 1; k--) p.lineTo(o.pts[k * 2] * o.hole, o.pts[k * 2 + 1] * o.hole); p.closePath(); }
  unitPaths.set(o, p);
  return p;
}

/** Build the batched paths of one ink: elements sharing colour and (quantised) opacity are drawn with a single fill. */
function buildBuckets(g: LayerGeometry, ink: InkGeometry, shaper: ElementShaper, chunkScale = 1): Map<number, Bucket> {
  const el = ink.elements, cfg = shaper.cfg, W = g.W, H = g.H, buckets = new Map<number, Bucket>();
  const inkRgb = ink.color, rgb = el.rgb;
  const limitOpaque = Math.max(12, Math.round(CHUNK_OPAQUE * chunkScale)), limitAlpha = Math.max(40, Math.round(CHUNK_ALPHA * chunkScale));
  for (let i = 0; i < el.n; i++) {
    const ob = Math.max(1, Math.round(Math.min(1, el.opacity[i] * ink.opacity) * 24));
    let ck = 0, colour = inkRgb;
    if (rgb) { const r = rgb[i * 3] & 0xfc, gg = rgb[i * 3 + 1] & 0xfc, b = rgb[i * 3 + 2] & 0xfc; ck = ((r << 10) | (gg << 4) | (b >> 2)) + 1; colour = rgbHex(r | 2, gg | 2, b | 2); }
    const key = ck * 32 + ob;
    let bucket = buckets.get(key);
    if (!bucket) { bucket = { chunks: [], inChunk: 0, color: colour, alpha: ob / 24 }; buckets.set(key, bucket); }
    if (!bucket.chunks.length || bucket.inChunk >= (bucket.alpha >= 0.999 ? limitOpaque : limitAlpha)) { bucket.chunks.push(new Path2D()); bucket.inChunk = 0; }
    bucket.inChunk++;
    const path = bucket.chunks[bucket.chunks.length - 1], x = el.x[i], y = el.y[i], size = el.size[i], sx = size * cfg.width * (el.stretch ? el.stretch[i] : 1), sy = size * cfg.height, rot = el.rot[i], c = Math.cos(rot), s = Math.sin(rot);
    const type = ink.shapes[el.shape[i]] ?? ink.shapes[0], prim = shaper.primitive(type);
    if (prim && !shaper.custom(el.morph[i], el.def[i])) {
      const rx = prim.rx * sx, ry = prim.ry * sy;
      if (prim.kind === 'ellipse') { path.moveTo(x + c * rx, y + s * rx); path.ellipse(x, y, Math.max(0.01, rx), Math.max(0.01, ry), rot, 0, TAU); path.closePath(); }
      else {
        path.moveTo(x + c * -rx - -s * -ry, y + s * -rx + c * -ry); path.lineTo(x + c * rx - -s * -ry, y + s * rx + c * -ry);
        path.lineTo(x + c * rx - -s * ry, y + s * rx + c * ry); path.lineTo(x + c * -rx - -s * ry, y + s * -rx + c * ry); path.closePath();
      }
      continue;
    }
    if (!shaper.custom(el.morph[i], el.def[i])) {
      const o = shaper.outline(type, el.rand[i]);
      path.addPath(unitPath(o), { a: c * sx, b: s * sx, c: -s * sy, d: c * sy, e: x, f: y } as DOMMatrix2DInit);
      continue;
    }
    const sh = shaper.shape(ink, el.shape[i], el.morph[i], el.def[i], el.rand[i], x / W, y / H, el.flow[i]), p = sh.pts, n = p.length / 2;
    const tx = (u: number, v: number): [number, number] => [x + c * sx * u - s * sy * v, y + s * sx * u + c * sy * v];
    let q = tx(p[0], p[1]); path.moveTo(q[0], q[1]);
    for (let k = 1; k < n; k++) { q = tx(p[k * 2], p[k * 2 + 1]); path.lineTo(q[0], q[1]); }
    path.closePath();
    if (sh.hole > 0.01) { q = tx(p[0] * sh.hole, p[1] * sh.hole); path.moveTo(q[0], q[1]); for (let k = n - 1; k >= 1; k--) { q = tx(p[k * 2] * sh.hole, p[k * 2 + 1] * sh.hole); path.lineTo(q[0], q[1]); } path.closePath(); }
  }
  return buckets;
}

function paintBuckets(ctx: Ctx2D, g: LayerGeometry, ink: InkGeometry, shaper: ElementShaper, extraOpacity = 1, chunkScale = 1) {
  const buckets = buildBuckets(g, ink, shaper, chunkScale), cfg = shaper.cfg;
  const strokeOnly = shaper.outline(ink.shapes[0], 0).strokeOnly;
  for (const b of buckets.values()) {
    ctx.globalAlpha = b.alpha * extraOpacity;
    if (cfg.fill && !strokeOnly) ctx.fillStyle = b.color;
    if (strokeOnly) { ctx.strokeStyle = b.color; ctx.lineWidth = strokeWidthOf(cfg); ctx.lineJoin = 'round'; }
    else if (cfg.stroke) { ctx.strokeStyle = cfg.strokeColor; ctx.lineWidth = strokeWidthOf(cfg); ctx.lineJoin = 'round'; }
    for (const path of b.chunks) {
      if (cfg.fill && !strokeOnly) ctx.fill(path as Path2D, 'nonzero');
      if (strokeOnly || cfg.stroke) ctx.stroke(path as Path2D);
    }
  }
  ctx.globalAlpha = 1;
}

/* ───────────── blank-draw guard ─────────────
 * Some devices accept a draw call and paint nothing (a path that is too complex, a lost GPU context, memory pressure). The geometry is
 * fine — the SVG export of the same document is perfect — so after a full-quality pass we look at a handful of pixels where a dot
 * must have landed; if they still show bare paper the pass is redone with much smaller paths. */

const hexRgb = (c: string | undefined): [number, number, number] | null => {
  const m = c ? /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c.trim()) : null;
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, d => d + d) : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
};
const PROBE = 3, MAX_PROBES = 12;

/** pixel positions (device px) where the last-drawn ink of the top layer must have left a clearly visible mark */
function pickProbes(geoms: LayerGeometry[], paper: [number, number, number] | null, pw: number, ph: number, scale: number): { x: number; y: number }[] {
  for (let gi = geoms.length - 1; gi >= 0; gi--) {
    const g = geoms[gi];
    if (g.blend !== 'normal' || g.opacity < 0.9) continue;
    const cfg = g.layer.shape;
    if (!cfg.fill || cfg.hollow > 0.01) continue;
    const shaper = new ElementShaper(cfg, 12);
    for (let ii = g.inks.length - 1; ii >= 0; ii--) {
      const ink = g.inks[ii], el = ink.elements;
      if (!el.n) continue;
      const base = shaper.outline(ink.shapes[0], 0);
      if (base.strokeOnly || base.hole > 0.01) continue;
      const blend = effectiveBlend(g, ink);
      if (blend !== 'normal' && blend !== 'multiply') continue;
      const flat = hexRgb(ink.color), found: { x: number; y: number }[] = [];
      const scan = Math.min(el.n, 600);
      for (let j = 0; j < scan; j++) {
        const i = Math.floor((j * el.n) / scan);
        const a = el.opacity[i] * ink.opacity;
        if (a < 0.6 || el.size[i] * Math.min(cfg.width, cfg.height) * scale < 1.6) continue;      // thinner than ~1.6 device px: coverage too faint to read reliably
        const px = Math.round((el.x[i] + ink.dx) * scale), py = Math.round((el.y[i] + ink.dy) * scale);
        if (px < 3 || py < 3 || px > pw - 4 || py > ph - 4) continue;
        if (paper) {
          const rgb: [number, number, number] | null = el.rgb ? [el.rgb[i * 3], el.rgb[i * 3 + 1], el.rgb[i * 3 + 2]] : flat;
          if (!rgb) continue;
          let diff = 0;
          for (let k = 0; k < 3; k++) {
            const target = blend === 'multiply' ? (paper[k] * rgb[k]) / 255 : rgb[k];
            diff = Math.max(diff, Math.abs((target - paper[k]) * Math.min(1, a)));
          }
          if (diff < 40) continue;
        }
        found.push({ x: px, y: py });
      }
      if (found.length) {
        const step = Math.max(1, Math.floor(found.length / MAX_PROBES)), out: { x: number; y: number }[] = [];
        for (let k = 0; k < found.length && out.length < MAX_PROBES; k += step) out.push(found[k]);
        return out;
      }
    }
    return [];            // only the top layer is probed: anything above it could legitimately cover the probes
  }
  return [];
}

/** true = at least half of the probed dots are visible, false = most show bare paper (a blank or mostly blank pass), null = could not tell */
function dotsVisible(ctx: Ctx2D, probes: { x: number; y: number }[], paper: [number, number, number] | null): boolean | null {
  if (!probes.length) return null;
  try {
    const src = (ctx as { canvas?: AnyCanvas }).canvas;
    if (!src) return null;
    // copy the probe pixels into one tiny canvas and read that back once: the big canvas is never read, so it keeps its GPU path
    const w = probes.length * PROBE, probe = makeCanvas(w, PROBE), pctx = probe.getContext('2d') as Ctx2D | null;
    if (!pctx) return null;
    probes.forEach((p, k) => pctx.drawImage(src as CanvasImageSource, p.x - 1, p.y - 1, PROBE, PROBE, k * PROBE, 0, PROBE, PROBE));
    const d = pctx.getImageData(0, 0, w, PROBE).data;
    let seen = 0;
    for (let k = 0; k < probes.length; k++) {
      let hit = false;
      for (let y = 0; y < PROBE && !hit; y++) for (let x = 0; x < PROBE && !hit; x++) {
        const i = (y * w + k * PROBE + x) * 4;
        hit = paper ? Math.max(Math.abs(d[i] - paper[0]), Math.abs(d[i + 1] - paper[1]), Math.abs(d[i + 2] - paper[2])) > 10 : d[i + 3] > 60;
      }
      if (hit) seen++;
    }
    return seen * 2 >= probes.length;
  } catch { return null; }
}

export interface CanvasRenderOptions extends GenerateOptions {
  /** device-pixel scale of the canvas relative to W × H */
  scale?: number;
  /** leave the paper colour out so the picture is transparent */
  transparent?: boolean;
}

/** One full paint of the geometry (paper, then every layer). `chunk` scales how many dots go into one path. */
function paintAll(ctx: Ctx2D, geoms: LayerGeometry[], doc: Pick<HalftoneDoc, 'paper'>, o: { W: number; H: number; scale: number; transparent?: boolean }, chunk: number): void {
  const { W, H, scale } = o, pw = Math.max(1, Math.round(W * scale)), ph = Math.max(1, Math.round(H * scale));
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, pw, ph);
  if (doc.paper.enabled && !o.transparent) { ctx.fillStyle = doc.paper.color; ctx.fillRect(0, 0, pw, ph); }
  drawPaperImage(ctx, doc, W, H, scale);
  for (const g of geoms) {
    const shaper = new ElementShaper(g.layer.shape, g.draft && g.layer.advanced.adaptiveQuality ? Math.max(12, Math.round(g.layer.advanced.detail * 0.6)) : g.layer.advanced.detail);
    const direct = g.blend === 'normal' && g.opacity >= 0.999;
    const layerSurface = direct ? null : getScratch('layer', pw, ph);
    const target: Ctx2D = layerSurface ? layerSurface.ctx : ctx;
    for (const ink of g.inks) {
      if (!ink.elements.n) continue;
      const blend = effectiveBlend(g, ink), bleed = g.bleed;
      if (bleed > 0.05) {
        const s = getScratch('ink', pw, ph);
        s.ctx.setTransform(scale, 0, 0, scale, ink.dx * scale, ink.dy * scale);
        paintBuckets(s.ctx, g, ink, shaper, 1, chunk);
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0); target.globalCompositeOperation = CANVAS_BLEND[blend];
        if ('filter' in target) (target as CanvasRenderingContext2D).filter = `blur(${r2(bleed * 0.6 * scale)}px)`;
        target.drawImage(s.canvas as CanvasImageSource, 0, 0);
        target.restore();
      } else {
        target.save();
        target.setTransform(scale, 0, 0, scale, ink.dx * scale, ink.dy * scale); target.globalCompositeOperation = CANVAS_BLEND[blend];
        paintBuckets(target, g, ink, shaper, 1, chunk);
        target.restore();
      }
    }
    if (layerSurface) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = g.opacity; ctx.globalCompositeOperation = CANVAS_BLEND[g.blend];
      ctx.drawImage(layerSurface.canvas as CanvasImageSource, 0, 0);
      ctx.restore();
    }
  }
}

/** Draw pre-generated layer geometry onto a 2D context. The canvas must be W·scale × H·scale pixels.
 *  Returns false only when a full-quality pass was verified blank on every attempt (see "blank-draw guard"). */
export function drawGeometry(ctx: Ctx2D, geoms: LayerGeometry[], doc: Pick<HalftoneDoc, 'paper'>, o: { W: number; H: number; scale: number; transparent?: boolean }): boolean {
  const { W, H, scale } = o, pw = Math.max(1, Math.round(W * scale)), ph = Math.max(1, Math.round(H * scale));
  // quick draft passes are not verified (no read-back while dragging); only a full pass with enough dots to be at risk is
  const total = geoms.reduce((n, g) => n + g.inks.reduce((m, ink) => m + ink.elements.n, 0), 0);
  const verify = total >= 2500 && !geoms.some(g => g.draft) && !doc.paper.imageData;
  const paper = doc.paper.enabled && !o.transparent ? hexRgb(doc.paper.color) : null;
  const opaquePaper = doc.paper.enabled && !o.transparent;
  if (verify && opaquePaper && !paper) { paintAll(ctx, geoms, doc, o, 1); return true; }   // paper colour we cannot read: nothing to compare against
  const probes = verify ? pickProbes(geoms, paper, pw, ph, scale) : [];
  for (let attempt = 0; attempt < CHUNK_RETRY.length; attempt++) {
    paintAll(ctx, geoms, doc, o, CHUNK_RETRY[attempt]);
    if (!probes.length || dotsVisible(ctx, probes, paper) !== false) return true;
  }
  return false;
}

/** Generate + draw a document onto a canvas that is already sized to W·scale × H·scale. Returns the geometry (for stats / handles). */
export function renderHalftoneCanvas(canvas: AnyCanvas, doc: HalftoneDoc, o: CanvasRenderOptions): LayerGeometry[] {
  const scale = o.scale ?? 1;
  const geoms = generateDoc(doc, genOptions(o));
  const ctx = canvas.getContext('2d') as Ctx2D;
  const drawn = drawGeometry(ctx, geoms, doc, { W: o.W, H: o.H, scale, transparent: o.transparent });
  if (!drawn && !o.draft) {
    // last resort: the full-quality dots would not paint on this device, so draw the lighter draft version rather than a blank picture
    const lite = generateDoc(doc, genOptions({ ...o, draft: true }));
    if (lite.some(g => g.draft)) drawGeometry(ctx, lite, doc, { W: o.W, H: o.H, scale, transparent: o.transparent });
  }
  return geoms;
}

/* ───────────── SVG renderer ───────────── */

export interface SvgOptions extends GenerateOptions {
  transparent?: boolean;
  /** prefix for ids so several halftone SVGs can live in one page */
  idPrefix?: string;
  /** cap on elements written, protecting the DOM / file size (the canvas has no such limit) */
  maxElements?: number;
  /** export profile; default = each layer's own `advanced.exportProfile` */
  profile?: ExportProfile;
}
export interface SvgFragment { defs: string; body: string; count: number; truncated: boolean }

const pathD = (pts: Float32Array, hole: number, x: number, y: number, sx: number, sy: number, c: number, s: number, R: (v: number) => number = r2) => {
  const n = pts.length / 2, tx = (u: number, v: number) => `${R(x + c * sx * u - s * sy * v)} ${R(y + s * sx * u + c * sy * v)}`;
  let d = `M${tx(pts[0], pts[1])}`;
  for (let k = 1; k < n; k++) d += `L${tx(pts[k * 2], pts[k * 2 + 1])}`;
  d += 'Z';
  if (hole > 0.01) { d += `M${tx(pts[0] * hole, pts[1] * hole)}`; for (let k = n - 1; k >= 1; k--) d += `L${tx(pts[k * 2] * hole, pts[k * 2 + 1] * hole)}`; d += 'Z'; }
  return d;
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const q24 = (v: number) => Math.max(1, Math.round(v * 24)) / 24;

/** `d` of a rectangle (kept for the merged-path profiles) */
const rectD = (x: number, y: number, rx: number, ry: number, rot: number, R: (v: number) => number) => {
  const c = Math.cos(rot), s = Math.sin(rot), p = (u: number, v: number) => `${R(x + c * u - s * v)} ${R(y + s * u + c * v)}`;
  return `M${p(-rx, -ry)}L${p(rx, -ry)}L${p(rx, ry)}L${p(-rx, ry)}Z`;
};

/** Hybrid profile, browser only: the finest dots are painted into one PNG instead of thousands of vector nodes. */
function rasterTiny(g: LayerGeometry, ink: InkGeometry, tiny: Uint8Array, W: number, H: number): string | null {
  if (typeof document === 'undefined') return null;
  const scale = Math.max(1, Math.min(2, Math.sqrt(4_000_000 / (W * H))));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(W * scale)); canvas.height = Math.max(1, Math.round(H * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const el = ink.elements, n = tiny.reduce((a, b) => a + b, 0);
  const sub = { n, x: new Float32Array(n), y: new Float32Array(n), size: new Float32Array(n), rot: new Float32Array(n), opacity: new Float32Array(n), morph: new Float32Array(n), shape: new Uint8Array(n), rand: new Float32Array(n), def: new Float32Array(n), flow: new Float32Array(n), rgb: el.rgb ? new Uint8Array(n * 3) : null, stretch: el.stretch ? new Float32Array(n) : null };
  let k = 0;
  for (let i = 0; i < el.n; i++) {
    if (!tiny[i]) continue;
    sub.x[k] = el.x[i]; sub.y[k] = el.y[i]; sub.size[k] = el.size[i]; sub.rot[k] = el.rot[i]; sub.opacity[k] = el.opacity[i]; sub.morph[k] = el.morph[i]; sub.shape[k] = el.shape[i]; sub.rand[k] = el.rand[i]; sub.def[k] = el.def[i]; sub.flow[k] = el.flow[i];
    if (sub.rgb && el.rgb) { sub.rgb[k * 3] = el.rgb[i * 3]; sub.rgb[k * 3 + 1] = el.rgb[i * 3 + 1]; sub.rgb[k * 3 + 2] = el.rgb[i * 3 + 2]; }
    if (sub.stretch && el.stretch) sub.stretch[k] = el.stretch[i];
    k++;
  }
  const shaper = new ElementShaper(g.layer.shape, g.layer.advanced.detail);
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  paintBuckets(ctx as Ctx2D, g, { ...ink, opacity: 1, elements: sub }, shaper);
  return canvas.toDataURL('image/png');
}

/** SVG markup (defs + body) for pre-generated geometry. The body is a list of <g> layers; wrap it in your own <svg>.
 *  Profiles (per layer, or forced with `o.profile`):
 *   · balanced — native circle / ellipse / rect where a shape allows it, shared <use> definitions elsewhere (the default);
 *   · compact — the smallest file: every shape shared as a size-bucketed definition (~20 % size steps, 4 organic variants, 1-decimal coordinates);
 *   · maximum — each element written out on its own, 3-decimal coordinates, no <use> indirection;
 *   · hybrid — balanced for visible dots; dots under ~1.4 px are merged into one speck path (browser: painted into one PNG). */
export function geometryToSvg(geoms: LayerGeometry[], o: { W: number; H: number; idPrefix?: string; maxElements?: number; profile?: ExportProfile }): SvgFragment {
  const pre = o.idPrefix ?? 'ht', limit = o.maxElements ?? 250000;
  let defs = '', body = '', count = 0, truncated = false;
  geoms.forEach((g, li) => {
    const P: ExportProfile = o.profile ?? g.layer.advanced.exportProfile ?? 'balanced';
    const R = P === 'compact' ? r1 : P === 'maximum' ? r3 : r2, merge = P === 'compact';
    const shaper = new ElementShaper(g.layer.shape, g.layer.advanced.detail), cfg = shaper.cfg;
    const used = new Map<string, string>();
    let layerBody = '';
    g.inks.forEach((ink, ii) => {
      const el = ink.elements;
      if (!el.n) return;
      const blend = effectiveBlend(g, ink), strokeOnly = shaper.outline(ink.shapes[0], 0).strokeOnly;
      let inner = '';
      const buckets = new Map<string, string>();      // compact: attrs → merged d
      const specks = new Map<string, string>();       // hybrid: attrs → merged d
      const tiny = P === 'hybrid' ? new Uint8Array(el.n) : null;
      let tinyCount = 0;
      if (tiny) for (let i = 0; i < el.n; i++) if (el.size[i] * Math.max(cfg.width, cfg.height) * (el.stretch ? Math.max(1, el.stretch[i]) : 1) < 1.4 && el.morph[i] < 0.002) { tiny[i] = 1; tinyCount++; }
      const rasterised = tiny && tinyCount >= 400 ? rasterTiny(g, ink, tiny, g.W, g.H) : null;
      if (rasterised) { inner += `<image href="${rasterised}" x="0" y="0" width="${g.W}" height="${g.H}"/>`; }
      for (let i = 0; i < el.n; i++) {
        if (rasterised && tiny![i]) continue;
        if (count >= limit) { truncated = true; break; }
        count++;
        const x = el.x[i], y = el.y[i], size = el.size[i], sx = size * cfg.width * (el.stretch ? el.stretch[i] : 1), sy = size * cfg.height, rot = el.rot[i], c = Math.cos(rot), s = Math.sin(rot);
        const op = el.opacity[i], opacityAttr = op < 0.995 ? ` opacity="${r2(merge ? q24(op) : op)}"` : '';
        const attrs = (el.rgb ? ` fill="${rgbHex(el.rgb[i * 3], el.rgb[i * 3 + 1], el.rgb[i * 3 + 2])}"` : '') + opacityAttr + (strokeOnly && el.rgb ? ` stroke="${rgbHex(el.rgb[i * 3], el.rgb[i * 3 + 1], el.rgb[i * 3 + 2])}"` : '');
        const type = ink.shapes[el.shape[i]] ?? ink.shapes[0], prim = shaper.primitive(type), custom = shaper.custom(el.morph[i], el.def[i]);
        const into = (map: Map<string, string>, d: string) => { map.set(attrs, (map.get(attrs) ?? '') + d); };
        if (tiny && tiny[i]) { into(specks, rectD(x, y, size * cfg.width * 0.443, size * cfg.height * 0.443, rot, R)); continue; }
        if (merge && !custom && !prim) {
          // compact: shared definitions baked at a ~20 % size step (one def per shape × size bucket; 4 organic variants; outlines
          // thinned for small dots; plain circles / rectangles stay native, just at 1-decimal precision) and placed with x / y — far fewer bytes than a matrix per dot
          const qx = Math.round(Math.log(Math.max(1e-3, sx)) / 0.18), qy = Math.round(Math.log(Math.max(1e-3, sy)) / 0.18);
          const organic = isOrganicShape(type), variant = organic ? Math.floor(el.rand[i] * 4) % 4 : 0;
          const key = `${type}:${variant}:${qx}:${qy}`;
          let id = used.get(key);
          if (!id) {
            id = `${pre}${li}c${used.size.toString(36)}`; used.set(key, id);
            const bx = Math.exp(qx * 0.18), by = Math.exp(qy * 0.18);
            {
              const o3 = shaper.outline(type, organic ? (variant + 0.5) / 4 : 0);
              const stride = Math.max(bx, by) < 4 ? 3 : Math.max(bx, by) < 9 ? 2 : 1;
              let pts = o3.pts;
              if (stride > 1 && pts.length / 2 >= stride * 6) { const m = Math.floor(pts.length / 2 / stride), t = new Float32Array(m * 2); for (let k = 0; k < m; k++) { t[k * 2] = pts[k * stride * 2]; t[k * 2 + 1] = pts[k * stride * 2 + 1]; } pts = t; }
              defs += `<path id="${id}" d="${pathD(pts, o3.hole, 0, 0, bx, by, 1, 0, r1)}"/>`;
            }
          }
          const deg = Math.round(rot / DEG);
          inner += deg % 360 === 0 ? `<use href="#${id}" x="${r1(x)}" y="${r1(y)}"${attrs}/>` : `<use href="#${id}" transform="translate(${r1(x)} ${r1(y)})rotate(${deg})"${attrs}/>`;
          continue;
        }
        if (prim && !custom) {
          const rx = prim.rx * sx, ry = prim.ry * sy, deg = R(rot / DEG);
          if (prim.kind === 'ellipse') {
            inner += Math.abs(rx - ry) < 1e-3 ? `<circle cx="${R(x)}" cy="${R(y)}" r="${R(rx)}"${attrs}/>` : `<ellipse cx="${R(x)}" cy="${R(y)}" rx="${R(rx)}" ry="${R(ry)}"${deg ? ` transform="rotate(${deg} ${R(x)} ${R(y)})"` : ''}${attrs}/>`;
          } else inner += `<rect x="${R(x - rx)}" y="${R(y - ry)}" width="${R(rx * 2)}" height="${R(ry * 2)}"${deg ? ` transform="rotate(${deg} ${R(x)} ${R(y)})"` : ''}${attrs}/>`;
          continue;
        }
        if (!custom) {
          const o2 = shaper.outline(type, el.rand[i]);
          if (P === 'maximum') { inner += `<path d="${pathD(o2.pts, o2.hole, x, y, sx, sy, c, s, R)}"${attrs}/>`; continue; }
          const key = `${type}:${isOrganicShape(type) ? Math.floor(el.rand[i] * 12) % 12 : 0}`;
          let id = used.get(key);
          if (!id) {
            id = `${pre}${li}s${used.size}`; used.set(key, id);
            defs += `<path id="${id}" d="${pathD(o2.pts, o2.hole, 0, 0, 1, 1, 1, 0, r2)}"/>`;
          }
          inner += `<use href="#${id}" transform="matrix(${r2(c * sx * 1000) / 1000} ${r2(s * sx * 1000) / 1000} ${r2(-s * sy * 1000) / 1000} ${r2(c * sy * 1000) / 1000} ${r2(x)} ${r2(y)})"${attrs}/>`;
          continue;
        }
        const sh = shaper.shape(ink, el.shape[i], el.morph[i], el.def[i], el.rand[i], x / g.W, y / g.H, el.flow[i]);
        const d = pathD(sh.pts, sh.hole, x, y, sx, sy, c, s, R);
        if (merge) into(buckets, d); else inner += `<path d="${d}"${attrs}/>`;
      }
      for (const [a, d] of buckets) inner += `<path d="${d}"${a}/>`;
      for (const [a, d] of specks) inner += `<path d="${d}"${a}/>`;
      const fid = g.bleed > 0.05 ? `${pre}b${li}_${ii}` : '';
      if (fid) defs += `<filter id="${fid}" x="-5%" y="-5%" width="110%" height="110%"><feGaussianBlur stdDeviation="${r2(g.bleed * 0.6)}"/></filter>`;
      const style = [blend !== 'normal' ? `mix-blend-mode:${blend}` : ''].filter(Boolean).join(';');
      const stroke = strokeOnly ? ` fill="none" stroke="${ink.color}" stroke-width="${r2(strokeWidthOf(cfg))}" stroke-linejoin="round"` : cfg.stroke ? ` stroke="${cfg.strokeColor}" stroke-width="${r2(strokeWidthOf(cfg))}" stroke-linejoin="round"` : '';
      const fill = cfg.fill && !strokeOnly ? ` fill="${ink.color}"` : strokeOnly ? '' : ' fill="none"';
      const op = ink.opacity < 0.995 ? ` opacity="${r2(ink.opacity)}"` : '';
      const tf = ink.dx || ink.dy ? ` transform="translate(${r2(ink.dx)} ${r2(ink.dy)})"` : '';
      layerBody += `<g data-ink="${ii}"${fill}${stroke}${op}${tf}${style ? ` style="${style}"` : ''}${fid ? ` filter="url(#${fid})"` : ''}>${inner}</g>`;
    });
    const lstyle = g.blend !== 'normal' ? ` style="mix-blend-mode:${g.blend}"` : '';
    // named, editable layers: Illustrator / Figma / Inkscape show the id (or data-name) as the layer name
    const nm = g.layer.name ?? '', slug = nm.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
    body += `<g id="${pre}_${slug ? `${slug}_` : 'layer_'}${li}"${nm ? ` data-name="${xmlEscape(nm)}"` : ''} data-layer="${li}" data-profile="${P}"${g.opacity < 0.995 ? ` opacity="${r2(g.opacity)}"` : ''}${lstyle}>${layerBody}</g>`;
  });
  return { defs, body, count, truncated };
}

/** A complete standalone SVG document for a halftone doc. */
export function renderHalftoneSvg(doc: HalftoneDoc, o: SvgOptions): string {
  const geoms = generateDoc(doc, genOptions(o));
  const frag = geometryToSvg(geoms, { W: o.W, H: o.H, idPrefix: o.idPrefix, maxElements: o.maxElements, profile: o.profile });
  const bg = paperSvgBackground(doc, o.W, o.H, !o.transparent);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${o.W} ${o.H}" width="${o.W}" height="${o.H}"${doc.layers.length ? '' : ''}>${frag.defs ? `<defs>${frag.defs}</defs>` : ''}${bg}${frag.body}</svg>`;
}

export { clearHalftoneCache };
