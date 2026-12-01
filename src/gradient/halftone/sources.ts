import { buildRampLut, cellular, clamp, DEG, fbm, hash1, hash2, hashString, hexToRgb, ridged, TAU } from './math';
import type { SourceSpec } from './types';

/* ═══════════ Source sampler ═══════════
 * A source answers one question: "what colour is the input image at (x, y)?" Procedural sources (gradients, noise,
 * patterns) compute a scalar and colour it with their ramp; raster sources (image, text, SVG) read pixels from the
 * raster registry. Every halftone property that is driven by "the image" reads through this one interface.
 */

export interface SourceRaster { w: number; h: number; data: Uint8ClampedArray }
const rasters = new Map<string, SourceRaster>();
let rasterVer = 0;
/** bumps whenever a raster is registered, so cached geometry that depended on a missing raster is rebuilt */
export const rasterVersion = () => rasterVer;
export const registerRaster = (key: string, raster: SourceRaster) => { if (rasters.size > 24) rasters.delete(rasters.keys().next().value as string); rasters.set(key, raster); rasterVer++; };
export const getRaster = (key: string) => rasters.get(key);
export const hasRaster = (key: string) => rasters.has(key);
export const paperRasterKey = (imageData: string) => imageData ? `paper:${hashString(imageData)}` : '';

export const isRasterKind = (spec: SourceSpec) => spec.kind === 'image' || spec.kind === 'text' || spec.kind === 'svg';
/** Registry key of a raster source ('' for procedural kinds). Text depends on the canvas shape, files on their data. */
export function rasterKey(spec: SourceSpec, w: number, h: number): string {
  if (spec.kind === 'text') return `t:${hashString(`${spec.text}|${spec.fontFamily}|${spec.fontWeight}|${w}x${h}`)}`;
  if (spec.kind === 'image' || spec.kind === 'svg') return spec.imageData ? `${spec.kind[0]}:${hashString(spec.imageData)}` : '';
  return '';
}

export interface Sampler {
  /** writes r, g, b (0…255) and a (0…1) into out[0..3] */
  color(x: number, y: number, out: Float32Array | number[]): void;
  /** scalar in 0…1 before colouring (luminance for raster sources) */
  scalar(x: number, y: number): number;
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
  const raster = opts.raster ?? (key ? getRaster(key) : undefined);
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

  return {
    hasColor,
    scalar(x, y) {
      if (rasterMode) {
        if (!raster) return 0.5;
        const tmp = [0, 0, 0, 0]; rasterColor(x, y, tmp);
        return (0.2126 * tmp[0] + 0.7152 * tmp[1] + 0.0722 * tmp[2]) / 255;
      }
      return post(procedural(x, y));
    },
    color(x, y, out) {
      if (rasterMode) {
        if (!raster) { out[0] = out[1] = out[2] = 128; out[3] = 1; return; }
        rasterColor(x, y, out);
        return;
      }
      const s = post(procedural(x, y)), i = Math.min(255, Math.max(0, Math.round(s * 255))) * 3;
      out[0] = lut[i]; out[1] = lut[i + 1]; out[2] = lut[i + 2]; out[3] = 1;
    },
  };
}
