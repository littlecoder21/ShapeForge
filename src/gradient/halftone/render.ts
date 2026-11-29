import { clearHalftoneCache, generateDoc, type GenerateOptions, type InkGeometry, type LayerGeometry } from './generate';
import { DEG, TAU } from './math';
import { buildOutline, deformOutline, isOrganicShape, morphOutlines, primitiveOf, type Outline } from './shapes';
import { defaultDeform } from './defaults';
import type { DeformItem, HalftoneDoc, HTBlend, ShapeConfig, ShapeType } from './types';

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

const r2 = (v: number) => Math.round(v * 100) / 100;
const hex2 = (n: number) => (n < 16 ? '0' : '') + n.toString(16);
const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const CANVAS_BLEND: Record<HTBlend, GlobalCompositeOperation> = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten', 'color-dodge': 'color-dodge', 'color-burn': 'color-burn',
  'hard-light': 'hard-light', 'soft-light': 'soft-light', difference: 'difference', exclusion: 'exclusion', 'plus-lighter': 'lighter',
};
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

interface Bucket { path: Path2D; color: string; alpha: number }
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
function buildBuckets(g: LayerGeometry, ink: InkGeometry, shaper: ElementShaper): Map<number, Bucket> {
  const el = ink.elements, cfg = shaper.cfg, W = g.W, H = g.H, buckets = new Map<number, Bucket>();
  const inkRgb = ink.color, rgb = el.rgb;
  for (let i = 0; i < el.n; i++) {
    const ob = Math.max(1, Math.round(Math.min(1, el.opacity[i] * ink.opacity) * 24));
    let ck = 0, colour = inkRgb;
    if (rgb) { const r = rgb[i * 3] & 0xfc, gg = rgb[i * 3 + 1] & 0xfc, b = rgb[i * 3 + 2] & 0xfc; ck = ((r << 10) | (gg << 4) | (b >> 2)) + 1; colour = rgbHex(r | 2, gg | 2, b | 2); }
    const key = ck * 32 + ob;
    let bucket = buckets.get(key);
    if (!bucket) { bucket = { path: new Path2D(), color: colour, alpha: ob / 24 }; buckets.set(key, bucket); }
    const path = bucket.path, x = el.x[i], y = el.y[i], size = el.size[i], sx = size * cfg.width, sy = size * cfg.height, rot = el.rot[i], c = Math.cos(rot), s = Math.sin(rot);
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

function paintBuckets(ctx: Ctx2D, g: LayerGeometry, ink: InkGeometry, shaper: ElementShaper, extraOpacity = 1) {
  const buckets = buildBuckets(g, ink, shaper), cfg = shaper.cfg;
  const strokeOnly = shaper.outline(ink.shapes[0], 0).strokeOnly;
  for (const b of buckets.values()) {
    ctx.globalAlpha = b.alpha * extraOpacity;
    if (cfg.fill && !strokeOnly) { ctx.fillStyle = b.color; ctx.fill(b.path as Path2D, 'nonzero'); }
    if (strokeOnly) { ctx.strokeStyle = b.color; ctx.lineWidth = strokeWidthOf(cfg); ctx.lineJoin = 'round'; ctx.stroke(b.path as Path2D); }
    else if (cfg.stroke) { ctx.strokeStyle = cfg.strokeColor; ctx.lineWidth = strokeWidthOf(cfg); ctx.lineJoin = 'round'; ctx.stroke(b.path as Path2D); }
  }
  ctx.globalAlpha = 1;
}

export interface CanvasRenderOptions extends GenerateOptions {
  /** device-pixel scale of the canvas relative to W × H */
  scale?: number;
  /** leave the paper colour out so the picture is transparent */
  transparent?: boolean;
}

/** Draw pre-generated layer geometry onto a 2D context. The canvas must be W·scale × H·scale pixels. */
export function drawGeometry(ctx: Ctx2D, geoms: LayerGeometry[], doc: Pick<HalftoneDoc, 'paper'>, o: { W: number; H: number; scale: number; transparent?: boolean }): void {
  const { W, H, scale } = o, pw = Math.max(1, Math.round(W * scale)), ph = Math.max(1, Math.round(H * scale));
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  ctx.clearRect(0, 0, pw, ph);
  if (doc.paper.enabled && !o.transparent) { ctx.fillStyle = doc.paper.color; ctx.fillRect(0, 0, pw, ph); }
  for (const g of geoms) {
    const shaper = new ElementShaper(g.layer.shape, g.layer.advanced.detail);
    const direct = g.blend === 'normal' && g.opacity >= 0.999;
    const layerSurface = direct ? null : getScratch('layer', pw, ph);
    const target: Ctx2D = layerSurface ? layerSurface.ctx : ctx;
    for (const ink of g.inks) {
      if (!ink.elements.n) continue;
      const blend = effectiveBlend(g, ink), bleed = g.bleed;
      if (bleed > 0.05) {
        const s = getScratch('ink', pw, ph);
        s.ctx.setTransform(scale, 0, 0, scale, ink.dx * scale, ink.dy * scale);
        paintBuckets(s.ctx, g, ink, shaper);
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0); target.globalCompositeOperation = CANVAS_BLEND[blend];
        if ('filter' in target) (target as CanvasRenderingContext2D).filter = `blur(${r2(bleed * 0.6 * scale)}px)`;
        target.drawImage(s.canvas as CanvasImageSource, 0, 0);
        target.restore();
      } else {
        target.save();
        target.setTransform(scale, 0, 0, scale, ink.dx * scale, ink.dy * scale); target.globalCompositeOperation = CANVAS_BLEND[blend];
        paintBuckets(target, g, ink, shaper);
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

/** Generate + draw a document onto a canvas that is already sized to W·scale × H·scale. Returns the geometry (for stats / handles). */
export function renderHalftoneCanvas(canvas: AnyCanvas, doc: HalftoneDoc, o: CanvasRenderOptions): LayerGeometry[] {
  const scale = o.scale ?? 1;
  const geoms = generateDoc(doc, { W: o.W, H: o.H, time: o.time, pointer: o.pointer, draft: o.draft });
  const ctx = canvas.getContext('2d') as Ctx2D;
  drawGeometry(ctx, geoms, doc, { W: o.W, H: o.H, scale, transparent: o.transparent });
  return geoms;
}

/* ───────────── SVG renderer ───────────── */

export interface SvgOptions extends GenerateOptions {
  transparent?: boolean;
  /** prefix for ids so several halftone SVGs can live in one page */
  idPrefix?: string;
  /** cap on elements written, protecting the DOM / file size (the canvas has no such limit) */
  maxElements?: number;
}
export interface SvgFragment { defs: string; body: string; count: number; truncated: boolean }

const path = (pts: Float32Array, hole: number, x: number, y: number, sx: number, sy: number, c: number, s: number) => {
  const n = pts.length / 2, tx = (u: number, v: number) => `${r2(x + c * sx * u - s * sy * v)} ${r2(y + s * sx * u + c * sy * v)}`;
  let d = `M${tx(pts[0], pts[1])}`;
  for (let k = 1; k < n; k++) d += `L${tx(pts[k * 2], pts[k * 2 + 1])}`;
  d += 'Z';
  if (hole > 0.01) { d += `M${tx(pts[0] * hole, pts[1] * hole)}`; for (let k = n - 1; k >= 1; k--) d += `L${tx(pts[k * 2] * hole, pts[k * 2 + 1] * hole)}`; d += 'Z'; }
  return d;
};

/** SVG markup (defs + body) for pre-generated geometry. The body is a list of <g> layers; wrap it in your own <svg>. */
export function geometryToSvg(geoms: LayerGeometry[], o: { W: number; H: number; idPrefix?: string; maxElements?: number }): SvgFragment {
  const pre = o.idPrefix ?? 'ht', limit = o.maxElements ?? 250000;
  let defs = '', body = '', count = 0, truncated = false;
  geoms.forEach((g, li) => {
    const shaper = new ElementShaper(g.layer.shape, g.layer.advanced.detail), cfg = shaper.cfg;
    const used = new Map<string, string>();
    let layerBody = '';
    g.inks.forEach((ink, ii) => {
      const el = ink.elements;
      if (!el.n) return;
      const blend = effectiveBlend(g, ink), strokeOnly = shaper.outline(ink.shapes[0], 0).strokeOnly;
      let inner = '';
      for (let i = 0; i < el.n; i++) {
        if (count >= limit) { truncated = true; break; }
        count++;
        const x = el.x[i], y = el.y[i], size = el.size[i], sx = size * cfg.width, sy = size * cfg.height, rot = el.rot[i], c = Math.cos(rot), s = Math.sin(rot);
        const attrs = (el.rgb ? ` fill="${rgbHex(el.rgb[i * 3], el.rgb[i * 3 + 1], el.rgb[i * 3 + 2])}"` : '') + (el.opacity[i] < 0.995 ? ` opacity="${r2(el.opacity[i])}"` : '') + (strokeOnly && el.rgb ? ` stroke="${rgbHex(el.rgb[i * 3], el.rgb[i * 3 + 1], el.rgb[i * 3 + 2])}"` : '');
        const type = ink.shapes[el.shape[i]] ?? ink.shapes[0], prim = shaper.primitive(type), custom = shaper.custom(el.morph[i], el.def[i]);
        if (prim && !custom) {
          const rx = prim.rx * sx, ry = prim.ry * sy, deg = r2(rot / DEG);
          if (prim.kind === 'ellipse') {
            inner += Math.abs(rx - ry) < 1e-3 ? `<circle cx="${r2(x)}" cy="${r2(y)}" r="${r2(rx)}"${attrs}/>` : `<ellipse cx="${r2(x)}" cy="${r2(y)}" rx="${r2(rx)}" ry="${r2(ry)}"${deg ? ` transform="rotate(${deg} ${r2(x)} ${r2(y)})"` : ''}${attrs}/>`;
          } else inner += `<rect x="${r2(x - rx)}" y="${r2(y - ry)}" width="${r2(rx * 2)}" height="${r2(ry * 2)}"${deg ? ` transform="rotate(${deg} ${r2(x)} ${r2(y)})"` : ''}${attrs}/>`;
          continue;
        }
        if (!custom) {
          const o2 = shaper.outline(type, el.rand[i]), key = `${type}:${isOrganicShape(type) ? Math.floor(el.rand[i] * 12) % 12 : 0}`;
          let id = used.get(key);
          if (!id) {
            id = `${pre}${li}s${used.size}`; used.set(key, id);
            defs += `<path id="${id}" d="${path(o2.pts, o2.hole, 0, 0, 1, 1, 1, 0)}"/>`;
          }
          inner += `<use href="#${id}" transform="matrix(${r2(c * sx * 1000) / 1000} ${r2(s * sx * 1000) / 1000} ${r2(-s * sy * 1000) / 1000} ${r2(c * sy * 1000) / 1000} ${r2(x)} ${r2(y)})"${attrs}/>`;
          continue;
        }
        const sh = shaper.shape(ink, el.shape[i], el.morph[i], el.def[i], el.rand[i], x / g.W, y / g.H, el.flow[i]);
        inner += `<path d="${path(sh.pts, sh.hole, x, y, sx, sy, c, s)}"${attrs}/>`;
      }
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
    body += `<g data-layer="${li}"${g.opacity < 0.995 ? ` opacity="${r2(g.opacity)}"` : ''}${lstyle}>${layerBody}</g>`;
  });
  return { defs, body, count, truncated };
}

/** A complete standalone SVG document for a halftone doc. */
export function renderHalftoneSvg(doc: HalftoneDoc, o: SvgOptions): string {
  const geoms = generateDoc(doc, { W: o.W, H: o.H, time: o.time, pointer: o.pointer, draft: o.draft });
  const frag = geometryToSvg(geoms, { W: o.W, H: o.H, idPrefix: o.idPrefix, maxElements: o.maxElements });
  const bg = doc.paper.enabled && !o.transparent ? `<rect width="${o.W}" height="${o.H}" fill="${doc.paper.color}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${o.W} ${o.H}" width="${o.W}" height="${o.H}"${doc.layers.length ? '' : ''}>${frag.defs ? `<defs>${frag.defs}</defs>` : ''}${bg}${frag.body}</svg>`;
}

export { clearHalftoneCache };
