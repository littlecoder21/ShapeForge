import { buildRampLut, cellular, clamp, DEG, fbm, hash1, hash2, hashString, hexToRgb, ridged, TAU } from './math';
import { ensureAux, rasterBytes, type Plane, type SourceRaster } from './rasterProc';
import { baseSignature, bakedSignature, fileHash, getProc, isFileSource, svgEdge } from './sourceProc';
import type { SourceChannel, SourceSpec } from './types';

/* ═══════════ Source sampler ═══════════
 * A source answers one question: "what colour is the input at (x, y)?" Procedural sources (gradients, noise, patterns)
 * compute a scalar and colour it with their ramp; raster sources (image, text, SVG) read pixels from the raster registry.
 * Image and SVG are ONE family: both arrive here as a processed raster (see rasterProc / rasterLoader) and are read through
 * the same code — rotation, flip, fit, outside handling, area-averaged (mip) sampling and the extra channels (hue, saturation,
 * edge, local contrast, shape depth) that the mapping routes can use.
 */

export type { SourceRaster } from './rasterProc';
const rasters = new Map<string, SourceRaster>();
/** family (the file, whatever its processing) → key of the newest raster registered for it: shown while a changed one is still being built */
const latestByFamily = new Map<string, string>();
let rasterVer = 0, rasterTotal = 0;
const RASTER_BUDGET = 224 * 1024 * 1024;
/** bumps whenever a raster is registered, so cached geometry that depended on a missing raster is rebuilt */
export const rasterVersion = () => rasterVer;
export function registerRaster(key: string, raster: SourceRaster, family?: string) {
  const old = rasters.get(key);
  if (old) { rasterTotal -= rasterBytes(old); rasters.delete(key); }
  rasters.set(key, raster); rasterTotal += rasterBytes(raster);
  if (family) latestByFamily.set(family, key);
  // least-recently-used rasters go first; the one just added always stays
  for (const k of rasters.keys()) {
    if ((rasterTotal <= RASTER_BUDGET && rasters.size <= 64) || rasters.size <= 1) break;
    if (k === key) continue;
    const r = rasters.get(k)!; rasterTotal -= rasterBytes(r); rasters.delete(k);
  }
  rasterVer++;
}
export function getRaster(key: string): SourceRaster | undefined {
  const r = rasters.get(key);
  if (r) { rasters.delete(key); rasters.set(key, r); }
  return r;
}
export const hasRaster = (key: string) => rasters.has(key);
export const paperRasterKey = (imageData: string) => imageData ? `paper:${fileHash(imageData)}` : '';
/** auxiliary planes are built lazily, so they count towards the budget only after the fact — account for them here */
export const rasterMemory = () => rasterTotal;

export const isRasterKind = (spec: SourceSpec) => spec.kind === 'image' || spec.kind === 'text' || spec.kind === 'svg';
/** Registry key of a raster source ('' for procedural kinds). Text depends on the canvas shape, files on their data AND on the processing that changes their pixels. */
export function rasterKey(spec: SourceSpec, w: number, h: number): string {
  if (spec.kind === 'text') return `t:${hashString(`${spec.text}|${spec.fontFamily}|${spec.fontWeight}|${w}x${h}`)}`;
  if (isFileSource(spec)) return spec.imageData ? `${rasterFamily(spec)}${spec.proc ? `|${bakedSignature(spec)}` : ''}` : '';
  return '';
}
/** the file behind a raster source, independent of how it is processed */
export const rasterFamily = (spec: SourceSpec): string => (isFileSource(spec) && spec.imageData ? `${spec.kind[0]}:${fileHash(spec.imageData)}` : '');
/** the decoded-base key: the file plus whatever changes its undecorated pixels (size, crop, SVG parts) */
export const baseKey = (spec: SourceSpec): string => `${rasterFamily(spec)}|${baseSignature(spec)}`;
export { svgEdge };

export interface Sampler {
  /** writes r, g, b (0…255) and a (0…1) into out[0..3]. `footprint` (canvas px) is the width of the area the value should represent:
   *  an image / SVG source averages itself over that area (× its "cell averaging" setting) instead of reading one point. */
  color(x: number, y: number, out: Float32Array | number[], footprint?: number): void;
  /** scalar in 0…1 before colouring (luminance for raster sources; masks honour the source's "scalar from" setting) */
  scalar(x: number, y: number): number;
  /** one named quantity of the source in 0…1 — the vocabulary the mapping routes share across image, SVG and procedural sources */
  value(x: number, y: number, channel: SourceChannel, footprint?: number): number;
  /** true when the source has its own colours (image or coloured ramp) */
  hasColor: boolean;
}

export interface SamplerOptions { scrollX?: number; scrollY?: number; raster?: SourceRaster }

const tri = (t: number) => { const f = t - Math.floor(t); return f < 0.5 ? f * 2 : 2 - f * 2; };

export function createSampler(spec: SourceSpec, W: number, H: number, opts: SamplerOptions = {}): Sampler {
  const lut = buildRampLut(spec.ramp);
  const minSide = Math.min(W, H);
  const ax = (spec.ax / 100) * W, ay = (spec.ay / 100) * H, bx = (spec.bx / 100) * W, by = (spec.by / 100) * H;
  const abx = bx - ax, aby = by - ay, abLen2 = Math.max(1e-6, abx * abx + aby * aby);
  const cx = (spec.cx / 100) * W, cy = (spec.cy / 100) * H, R = Math.max(1, (spec.radius / 100) * minSide);
  const angle = spec.angle * DEG, ca = Math.cos(angle), sa = Math.sin(angle);
  const scale = Math.max(2, spec.scale), sx = opts.scrollX ?? 0, sy = opts.scrollY ?? 0;
  const seed = spec.seed, soft = spec.softness, k = 1 / (0.04 + soft * 1.2);
  const key = rasterKey(spec, W, H);
  const family = rasterFamily(spec);
  // while a changed raster is still being built, keep showing the previous one of the same file instead of a blank placeholder
  const raster = opts.raster ?? (key ? getRaster(key) ?? (family && latestByFamily.has(family) ? getRaster(latestByFamily.get(family)!) : undefined) : undefined);
  const rasterMode = !!opts.raster || isRasterKind(spec);

  const post = (s: number) => {
    let v = s;
    if (spec.contrast !== 1) v = (v - 0.5) * spec.contrast + 0.5;
    v = clamp(v);
    if (spec.gamma !== 1) v = Math.pow(v, spec.gamma);
    if (spec.steps >= 2) { const n = spec.steps; v = Math.min(n - 1, Math.floor(v * n)) / (n - 1); }
    return spec.invert ? 1 - v : v;
  };

  const warped = (x: number, y: number): [number, number] => {
    if (spec.warp <= 0) return [x, y];
    const f = 1 / (scale * 1.7);
    return [x + (fbm(x * f + 31.7, y * f + 7.3, seed + 3, 3) - 0.5) * spec.warp * scale * 2.4, y + (fbm(x * f - 12.1, y * f + 53.9, seed + 4, 3) - 0.5) * spec.warp * scale * 2.4];
  };

  const procedural = (px: number, py: number): number => {
    const [x, y] = warped(px, py);
    switch (spec.kind) {
      case 'constant': return spec.value;
      case 'linear': {
        const t = ((x - ax) * abx + (y - ay) * aby) / abLen2;
        return spec.repeats > 1 ? tri(t * spec.repeats * 0.5) : clamp(t);
      }
      case 'radial': return clamp(Math.hypot(x - cx, y - cy) / R);
      case 'diamond': return clamp((Math.abs(x - cx) + Math.abs(y - cy)) / R);
      case 'square': return clamp(Math.max(Math.abs(x - cx), Math.abs(y - cy)) / R);
      case 'angular': {
        const t = (Math.atan2(y - cy, x - cx) - angle) / TAU;
        return spec.repeats > 1 ? tri(t * spec.repeats) : t - Math.floor(t);
      }
      case 'shape': {
        const th = Math.atan2(y - cy, x - cx) - angle;
        const lobe = 1 + spec.lobeDepth * Math.cos(spec.lobes * th);
        return clamp(Math.hypot(x - cx, y - cy) / (R * lobe));
      }
      case 'noise': return fbm((x + sx) / scale, (y + sy) / scale, seed, spec.octaves);
      case 'ridged': return ridged((x + sx) / scale, (y + sy) / scale, seed, spec.octaves);
      case 'cellular': return cellular((x + sx) / scale, (y + sy) / scale, seed).d;
      case 'checker': {
        const u = (x + sx) * ca + (y + sy) * sa, v = -(x + sx) * sa + (y + sy) * ca;
        return clamp(0.5 + 0.5 * clamp(Math.sin((Math.PI * u) / scale) * Math.sin((Math.PI * v) / scale) * k, -1, 1));
      }
      case 'stripes': {
        const u = (x + sx) * ca + (y + sy) * sa;
        return clamp(0.5 + 0.5 * clamp(Math.sin((TAU * u) / scale) * k, -1, 1));
      }
      case 'waves': {
        const u = (x + sx) * ca + (y + sy) * sa, v = -(x + sx) * sa + (y + sy) * ca;
        const amp = spec.warp > 0 ? spec.warp : 0.4;
        return 0.5 + 0.5 * Math.sin(TAU * (u + amp * scale * 0.5 * Math.sin((TAU * v) / (scale * 2.5))) / scale);
      }
      case 'plaid': {
        const u = (x + sx) * ca + (y + sy) * sa, v = -(x + sx) * sa + (y + sy) * ca;
        const bu = Math.floor(u / scale), bv = Math.floor(v / scale);
        const a = hash1(bu, seed), b = hash1(bv, seed + 9), c = hash2(bu, bv, seed + 3);
        return clamp(0.42 * a + 0.42 * b + 0.16 * c);
      }
      default: return 0.5;
    }
  };

  const bilinear = (u: number, v: number, out: Float32Array | number[]) => {
    const r = raster!;
    const fx = clamp(u, 0, 1) * (r.w - 1), fy = clamp(v, 0, 1) * (r.h - 1);
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(r.w - 1, x0 + 1), y1 = Math.min(r.h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    for (let c = 0; c < 4; c++) {
      const a = r.data[(y0 * r.w + x0) * 4 + c], b = r.data[(y0 * r.w + x1) * 4 + c], d = r.data[(y1 * r.w + x0) * 4 + c], e = r.data[(y1 * r.w + x1) * 4 + c];
      out[c] = (a + (b - a) * tx) * (1 - ty) + (d + (e - d) * tx) * ty;
    }
    out[3] /= 255;
  };

  // canvas → raster uv with fit / zoom / offset (text rasters are already canvas-shaped, so they are stretched)
  let fitW = 1, fitH = 1;
  if (raster) {
    if (spec.kind === 'text') { fitW = 1; fitH = 1; } else {
      const ra = raster.w / raster.h, ca2 = W / H;
      if (spec.fit === 'stretch') { fitW = 1; fitH = 1; }
      else if ((spec.fit === 'cover') === (ra > ca2)) { fitW = ca2 / ra; fitH = 1; } else { fitW = 1; fitH = ra / ca2; }
    }
  }
  const rasterUv = (x: number, y: number): [number, number] => {
    const z = Math.max(0.05, spec.zoom);
    const nx = (x / W - 0.5 - spec.offsetX / 100) / z, ny = (y / H - 0.5 - spec.offsetY / 100) / z;
    return [nx * fitW + 0.5, ny * fitH + 0.5];
  };
  const rasterColor = (x: number, y: number, out: Float32Array | number[]) => {
    const [u, v] = rasterUv(x, y);
    bilinear(u, v, out);
    if (spec.kind !== 'text' && spec.fit === 'contain' && (u < 0 || u > 1 || v < 0 || v > 1)) { out[0] = out[1] = out[2] = 255; out[3] = 1; }
    if (spec.contrast !== 1 || spec.gamma !== 1 || spec.invert || spec.steps >= 2) {
      for (let c = 0; c < 3; c++) out[c] = post(out[c] / 255) * 255;
    }
  };

  const isGrey = (c: string) => { const [r, g, b] = hexToRgb(c); return Math.abs(r - g) < 6 && Math.abs(g - b) < 6; };
  const hasColor = rasterMode || spec.ramp.some(s => !isGrey(s.color));

  // ── image / SVG sources that carry processing settings: rotation, flip, outside handling, area averaging, extra channels ──
  const modern = !!raster && !!spec.proc && isFileSource(spec) && !opts.raster ? createFileReader(spec, raster, W, H, post, fitW, fitH) : null;

  const rgbHue = (r: number, g: number, b: number) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    if (d < 1e-6) return 0;
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h < 0 ? h + 6 : h) / 6;
  };
  const tmp4 = [0, 0, 0, 0];
  const generic = (x: number, y: number, ch: SourceChannel, fp: number): number => {
    switch (ch) {
      case 'luminance': { api.color(x, y, tmp4, fp); return (0.2126 * tmp4[0] + 0.7152 * tmp4[1] + 0.0722 * tmp4[2]) / 255; }
      case 'alpha': { api.color(x, y, tmp4, fp); return tmp4[3]; }
      case 'red': case 'green': case 'blue': { api.color(x, y, tmp4, fp); return tmp4[ch === 'red' ? 0 : ch === 'green' ? 1 : 2] / 255; }
      case 'hue': { api.color(x, y, tmp4, fp); return rgbHue(tmp4[0] / 255, tmp4[1] / 255, tmp4[2] / 255); }
      case 'saturation': { api.color(x, y, tmp4, fp); const mx = Math.max(tmp4[0], tmp4[1], tmp4[2]), mn = Math.min(tmp4[0], tmp4[1], tmp4[2]); return mx > 0 ? (mx - mn) / mx : 0; }
      case 'edge': { const e = Math.max(1.5, fp * 0.5), s = (a: number, b: number) => api.scalar(a, b); return clamp(Math.hypot(s(x + e, y) - s(x - e, y), s(x, y + e) - s(x, y - e)) * 1.4); }
      case 'local': { const e = Math.max(3, fp), s = (a: number, b: number) => api.scalar(a, b); return clamp(Math.abs(s(x, y) - 0.25 * (s(x + e, y) + s(x - e, y) + s(x, y + e) + s(x, y - e))) * 4); }
      case 'shape': return api.scalar(x, y);
    }
  };

  const api: Sampler = {
    hasColor,
    scalar(x, y) {
      if (rasterMode) {
        if (!raster) return 0.5;
        if (modern) return modern.scalar(x, y);
        const tmp = [0, 0, 0, 0]; rasterColor(x, y, tmp);
        return (0.2126 * tmp[0] + 0.7152 * tmp[1] + 0.0722 * tmp[2]) / 255;
      }
      return post(procedural(x, y));
    },
    color(x, y, out, footprint = 0) {
      if (rasterMode) {
        if (!raster) { out[0] = out[1] = out[2] = 128; out[3] = 1; return; }
        if (modern) { modern.color(x, y, out, footprint); return; }
        rasterColor(x, y, out);
        return;
      }
      const s = post(procedural(x, y)), i = Math.min(255, Math.max(0, Math.round(s * 255))) * 3;
      out[0] = lut[i]; out[1] = lut[i + 1]; out[2] = lut[i + 2]; out[3] = 1;
    },
    value(x, y, ch, footprint = 0) {
      if (modern && (ch === 'edge' || ch === 'local' || ch === 'shape')) return modern.aux(x, y, ch);
      return generic(x, y, ch, footprint);
    },
  };
  return api;
}

/* ───────────── file reader: one code path for raster images and SVG ───────────── */

interface FileReader {
  color(x: number, y: number, out: Float32Array | number[], footprint: number): void;
  scalar(x: number, y: number): number;
  aux(x: number, y: number, ch: 'edge' | 'local' | 'shape'): number;
}

function createFileReader(spec: SourceSpec, raster: SourceRaster, W: number, H: number, post: (v: number) => number, fitW: number, fitH: number): FileReader {
  const p = getProc(spec);
  const z = Math.max(0.05, spec.zoom);
  const levels: Plane[] = [raster, ...(raster.mips ?? [])];
  const rotated = p.rotation !== 0, rr = p.rotation * DEG, cr = Math.cos(rr), sr = Math.sin(rr);
  const ox = spec.offsetX / 100, oy = spec.offsetY / 100;
  const postOn = spec.contrast !== 1 || spec.gamma !== 1 || spec.invert || spec.steps >= 2;
  const contain = spec.fit === 'contain';
  /** raster px per canvas px: converts a footprint in canvas px into the pyramid level to read */
  const kpx = 0.5 * ((raster.w * fitW) / (z * W) + (raster.h * fitH) / (z * H));
  const avg = p.cellAverage;

  const uvOf = (x: number, y: number, o: number[]) => {
    let nx: number, ny: number;
    if (!rotated) { nx = (x / W - 0.5 - ox) / z; ny = (y / H - 0.5 - oy) / z; }
    else {
      const dx = x - (0.5 + ox) * W, dy = y - (0.5 + oy) * H;
      nx = (dx * cr + dy * sr) / (W * z); ny = (-dx * sr + dy * cr) / (H * z);
    }
    if (p.flipX) nx = -nx;
    if (p.flipY) ny = -ny;
    o[0] = nx * fitW + 0.5; o[1] = ny * fitH + 0.5;
  };
  const bil = (pl: Plane, u: number, v: number, out: Float32Array | number[], mix: number) => {
    const fx = clamp(u, 0, 1) * (pl.w - 1), fy = clamp(v, 0, 1) * (pl.h - 1);
    const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(pl.w - 1, x0 + 1), y1 = Math.min(pl.h - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const d = pl.data, i00 = (y0 * pl.w + x0) * 4, i10 = (y0 * pl.w + x1) * 4, i01 = (y1 * pl.w + x0) * 4, i11 = (y1 * pl.w + x1) * 4;
    for (let c = 0; c < 4; c++) {
      const val = (d[i00 + c] + (d[i10 + c] - d[i00 + c]) * tx) * (1 - ty) + (d[i01 + c] + (d[i11 + c] - d[i01 + c]) * tx) * ty;
      out[c] = mix === 0 ? val : out[c] + (val - out[c]) * mix;
    }
  };
  const uv = [0, 0], tmp = [0, 0, 0, 0];
  const read = (x: number, y: number, out: Float32Array | number[], fp: number) => {
    uvOf(x, y, uv);
    const u = uv[0], v = uv[1];
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      switch (p.outside) {
        case 'transparent': out[0] = out[1] = out[2] = 0; out[3] = 0; return false;
        case 'white': out[0] = out[1] = out[2] = 255; out[3] = 1; return false;
        case 'black': out[0] = out[1] = out[2] = 0; out[3] = 1; return false;
        case 'auto': if (contain) { out[0] = out[1] = out[2] = 255; out[3] = 1; return false; } break;
        default: break;
      }
    }
    const lvl = avg > 0 && fp > 0 ? Math.min(levels.length - 1, Math.max(0, Math.log2(Math.max(1, fp * avg * kpx)))) : 0;
    const l0 = lvl | 0, t = lvl - l0;
    bil(levels[l0], u, v, out, 0);
    if (t > 0.001 && l0 + 1 < levels.length) bil(levels[l0 + 1], u, v, out, t);
    out[3] /= 255;
    return true;
  };
  return {
    color(x, y, out, fp) {
      const inside = read(x, y, out, fp);
      if (inside && postOn) for (let c = 0; c < 3; c++) out[c] = post(out[c] / 255) * 255;
    },
    scalar(x, y) {
      read(x, y, tmp, 0);
      if (postOn) for (let c = 0; c < 3; c++) tmp[c] = post(tmp[c] / 255) * 255;
      const lum = (0.2126 * tmp[0] + 0.7152 * tmp[1] + 0.0722 * tmp[2]) / 255;
      // 'luma' reads transparency as white paper, 'alpha' reads coverage, 'both' is bright AND opaque
      return p.scalarFrom === 'alpha' ? tmp[3] : p.scalarFrom === 'both' ? lum * tmp[3] : lum * tmp[3] + (1 - tmp[3]);
    },
    aux(x, y, ch) {
      const pl = ensureAux(raster);
      uvOf(x, y, uv);
      const u = uv[0], v = uv[1];
      const off = u < 0 || u > 1 || v < 0 || v > 1;
      if (off && p.outside !== 'extend' && !(p.outside === 'auto' && !contain)) return ch === 'shape' ? 0 : 0;
      bil(pl, u, v, tmp, 0);
      return tmp[ch === 'edge' ? 0 : ch === 'local' ? 1 : 2] / 255;
    },
  };
}
