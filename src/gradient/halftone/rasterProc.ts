import { hexToRgb } from './math';
import type { SourceProcessing } from './types';

/* ═══════════ Raster processing (pure, DOM-free) ═══════════
 * Turns a decoded base raster (an image, or an SVG rendered at the chosen resolution) into the raster the halftone engine reads:
 *   alpha → blur → exposure / brightness / contrast / gamma → saturation / hue / grey / colour extraction → channel mix →
 *   auto-levels → detail / sharpen → edges → threshold / invert → mip pyramid.
 * Radii are in "px at 1000 px": the same setting looks the same at 1024 or 4096 px.
 * The pyramid is what makes the output high quality: each dot reads the average of the source over its own cell, not one point.
 */

export interface Plane { w: number; h: number; data: Uint8ClampedArray }
export interface SourceRaster extends Plane {
  /** levels 1…n of an alpha-weighted 2×2 box pyramid (level 0 is the raster itself) */
  mips?: Plane[];
  hasAlpha?: boolean;
  /** built on first use: R = edge strength, G = local contrast, B = shape depth (0.5 on the outline, 1 deep inside), A = 255 */
  aux?: Plane | null;
  auxParams?: Pick<SourceProcessing, 'edgeRadius' | 'shapeFrom' | 'shapeThreshold' | 'shapeRange'>;
}
export const rasterBytes = (r: SourceRaster) => r.data.byteLength + (r.mips?.reduce((n, m) => n + m.data.byteLength, 0) ?? 0) + (r.aux?.data.byteLength ?? 0);

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (e0: number, e1: number, x: number) => { if (e1 <= e0) return x < e0 ? 0 : 1; const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); };

/* ───────────── blur: three box passes ≈ a gaussian, O(n) for any radius ───────────── */

function boxSizes(sigma: number, n = 3): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}
function boxH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const inv = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let acc = src[o] * (r + 1);
    for (let i = 1; i <= r; i++) acc += src[o + Math.min(i, w - 1)];
    for (let x = 0; x < w; x++) {
      dst[o + x] = acc * inv;
      acc += src[o + Math.min(w - 1, x + r + 1)] - src[o + Math.max(0, x - r)];
    }
  }
}
function boxV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number) {
  const inv = 1 / (r + r + 1);
  for (let x = 0; x < w; x++) {
    let acc = src[x] * (r + 1);
    for (let i = 1; i <= r; i++) acc += src[Math.min(i, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * inv;
      acc += src[Math.min(h - 1, y + r + 1) * w + x] - src[Math.max(0, y - r) * w + x];
    }
  }
}
/** gaussian-like blur of one plane; returns a new plane */
export function blurPlane(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma < 0.35) return src.slice();
  let a = src.slice();
  const b = new Float32Array(src.length);
  for (const size of boxSizes(sigma)) {
    const r = Math.max(0, (size - 1) >> 1);
    if (r < 1) continue;
    boxH(a, b, w, h, r); boxV(b, a, w, h, r);
  }
  return a;
}

/* ───────────── analysis ───────────── */

export interface RasterStats { hasAlpha: boolean; coverage: number; p1: number; p50: number; p99: number; mean: number; colorful: number }

const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** luminance percentiles, transparency and colourfulness of a raster (read from a small mip level, so it is cheap) */
export function analyzeRaster(r: SourceRaster): RasterStats {
  const planes = [r as Plane, ...(r.mips ?? [])];
  const p = planes.find(q => Math.max(q.w, q.h) <= 320) ?? planes[planes.length - 1];
  const hist = new Float64Array(256);
  let total = 0, sum = 0, alphaSum = 0, minA = 1, sat = 0;
  const n = p.w * p.h;
  for (let i = 0; i < n; i++) {
    const a = p.data[i * 4 + 3] / 255;
    alphaSum += a; if (a < minA) minA = a;
    if (a < 0.05) continue;
    const R = p.data[i * 4] / 255, G = p.data[i * 4 + 1] / 255, B = p.data[i * 4 + 2] / 255, l = lumaOf(R, G, B);
    hist[Math.min(255, Math.round(l * 255))] += a; total += a; sum += l * a;
    sat += (Math.max(R, G, B) - Math.min(R, G, B)) * a;
  }
  const pct = (q: number) => { let acc = 0; const target = total * q; for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc >= target) return i / 255; } return 1; };
  return { hasAlpha: minA < 0.98 || !!r.hasAlpha && alphaSum < n * 0.995, coverage: alphaSum / Math.max(1, n), p1: pct(0.01), p50: pct(0.5), p99: pct(0.99), mean: total ? sum / total : 0.5, colorful: total ? sat / total : 0 };
}

/** A good starting point for halftoning this particular source: stretch flat tones, add a little local contrast, keep detail. */
export function suggestProcessing(s: RasterStats): Partial<SourceProcessing> {
  const range = s.p99 - s.p1;
  const out: Partial<SourceProcessing> = { cellAverage: 1, resolution: 2048, autoLevels: range < 0.92 ? 1 : 0.5, autoClip: 0.8, sharpen: 0.35, sharpenRadius: 1.2 };
  out.detail = range < 0.6 ? 0.6 : 0.3; out.detailRadius = 14;
  out.gamma = s.mean < 0.3 ? 1.25 : s.mean > 0.75 ? 0.85 : 1;
  if (s.hasAlpha) out.alpha = 'keep';
  return out;
}

/* ───────────── the processing stack ───────────── */

export function processRaster(base: Plane, p: SourceProcessing, withMips = true): SourceRaster {
  const { w, h } = base;
  const n = w * h;
  const f = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) f[i] = base.data[i] / 255;
  const unit = Math.max(w, h) / 1000;

  // ── alpha ──
  let hasAlpha = false;
  for (let i = 3; i < n * 4; i += 4) if (f[i] < 0.996) { hasAlpha = true; break; }
  if (p.alpha === 'flatten') {
    const [br, bg, bb] = hexToRgb(p.background).map(v => v / 255);
    for (let i = 0; i < n * 4; i += 4) { const a = f[i + 3]; f[i] = f[i] * a + br * (1 - a); f[i + 1] = f[i + 1] * a + bg * (1 - a); f[i + 2] = f[i + 2] * a + bb * (1 - a); f[i + 3] = 1; }
    hasAlpha = false;
  } else if (p.alpha === 'as-tone') {
    for (let i = 0; i < n * 4; i += 4) { const v = 1 - f[i + 3]; f[i] = f[i + 1] = f[i + 2] = v; f[i + 3] = 1; }
    hasAlpha = false;
  }

  // ── blur (premultiplied, so transparent pixels never bleed black into the colour) ──
  if (p.blur > 0) {
    const sigma = Math.max(0.35, p.blur * unit * 0.5);
    const planes: Float32Array[] = [0, 1, 2, 3].map(c => { const q = new Float32Array(n); for (let i = 0; i < n; i++) q[i] = c < 3 ? f[i * 4 + c] * f[i * 4 + 3] : f[i * 4 + 3]; return blurPlane(q, w, h, sigma); });
    for (let i = 0; i < n; i++) { const a = planes[3][i]; for (let c = 0; c < 3; c++) f[i * 4 + c] = a > 1e-5 ? planes[c][i] / a : 0; f[i * 4 + 3] = a; }
  }

  // ── tone ──
  if (p.exposure !== 0 || p.brightness !== 0 || p.contrast !== 0 || p.gamma !== 1) {
    const gain = Math.pow(2, p.exposure), k = Math.tan(((p.contrast + 1) * Math.PI) / 4), ig = 1 / p.gamma;
    const lut = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { let v = (i / 1023) * gain + p.brightness; v = (v - 0.5) * k + 0.5; lut[i] = Math.pow(clamp01(v), ig); }
    const lutAt = (v: number) => { const x = clamp01(v) * 1023; const i = x | 0; return lut[i] + (lut[Math.min(1023, i + 1)] - lut[i]) * (x - i); };
    for (let i = 0; i < n * 4; i += 4) { f[i] = lutAt(f[i]); f[i + 1] = lutAt(f[i + 1]); f[i + 2] = lutAt(f[i + 2]); }
  }

  // ── colour ──
  if (p.saturation !== 0 || p.hue !== 0 || p.grayscale > 0) {
    const s = 1 + p.saturation, hr = (p.hue * Math.PI) / 180, c = Math.cos(hr), sn = Math.sin(hr), gs = p.grayscale;
    const m = [0.213 + c * 0.787 - sn * 0.213, 0.715 - c * 0.715 - sn * 0.715, 0.072 - c * 0.072 + sn * 0.928,
      0.213 - c * 0.213 + sn * 0.143, 0.715 + c * 0.285 + sn * 0.14, 0.072 - c * 0.072 - sn * 0.283,
      0.213 - c * 0.213 - sn * 0.787, 0.715 - c * 0.715 + sn * 0.715, 0.072 + c * 0.928 + sn * 0.072];
    for (let i = 0; i < n * 4; i += 4) {
      let r = f[i], g = f[i + 1], b = f[i + 2];
      if (p.hue !== 0) { const nr = m[0] * r + m[1] * g + m[2] * b, ng = m[3] * r + m[4] * g + m[5] * b, nb = m[6] * r + m[7] * g + m[8] * b; r = nr; g = ng; b = nb; }
      const l = lumaOf(r, g, b);
      if (s !== 1) { r = l + (r - l) * s; g = l + (g - l) * s; b = l + (b - l) * s; }
      if (gs > 0) { r += (l - r) * gs; g += (l - g) * gs; b += (l - b) * gs; }
      f[i] = clamp01(r); f[i + 1] = clamp01(g); f[i + 2] = clamp01(b);
    }
  }
  if (p.extractOn) {
    const inner = p.extractRange * (1 - p.extractSoft), outer = p.extractRange;
    for (let i = 0; i < n * 4; i += 4) {
      const r = f[i], g = f[i + 1], b = f[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
      let hue = 0;
      if (d > 1e-5) { hue = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; hue *= 60; if (hue < 0) hue += 360; }
      let dh = Math.abs(hue - p.extractHue); if (dh > 180) dh = 360 - dh;
      const sat = mx > 0 ? d / mx : 0;
      let wgt = (1 - smooth(inner, outer, dh)) * smooth(0.06, 0.22, sat) * smooth(0.04, 0.12, mx);
      if (p.extractMode === 'remove') wgt = 1 - wgt;
      f[i] = 1 + (r - 1) * wgt; f[i + 1] = 1 + (g - 1) * wgt; f[i + 2] = 1 + (b - 1) * wgt;
    }
  }
  if (p.channel !== 'off') {
    for (let i = 0; i < n * 4; i += 4) {
      const r = f[i], g = f[i + 1], b = f[i + 2], mx = Math.max(r, g, b);
      const v = p.channel === 'luma' ? lumaOf(r, g, b) : p.channel === 'red' ? r : p.channel === 'green' ? g : p.channel === 'blue' ? b
        : p.channel === 'value' ? mx : p.channel === 'saturation' ? (mx > 0 ? (mx - Math.min(r, g, b)) / mx : 0) : clamp01(p.weights[0] * r + p.weights[1] * g + p.weights[2] * b);
      f[i] = f[i + 1] = f[i + 2] = v;
    }
  }

  // ── auto-levels: a uniform stretch between the clipped percentiles, so hue is kept ──
  if (p.autoLevels > 0) {
    const hist = new Float64Array(512);
    let total = 0;
    for (let i = 0; i < n * 4; i += 4) { const a = f[i + 3]; if (a < 0.05) continue; hist[Math.min(511, Math.round(clamp01(lumaOf(f[i], f[i + 1], f[i + 2])) * 511))] += a; total += a; }
    if (total > 0) {
      const clip = (p.autoClip / 100) * total;
      let acc = 0, lo = 0, hi = 511;
      for (let i = 0; i < 512; i++) { acc += hist[i]; if (acc > clip) { lo = i; break; } }
      acc = 0;
      for (let i = 511; i >= 0; i--) { acc += hist[i]; if (acc > clip) { hi = i; break; } }
      const l0 = (lo / 511) * p.autoLevels, h1 = 1 - (1 - hi / 511) * p.autoLevels;
      if (h1 - l0 > 0.03) for (let i = 0; i < n * 4; i += 4) for (let c = 0; c < 3; c++) f[i + c] = clamp01((f[i + c] - l0) / (h1 - l0));
    }
  }

  // ── local contrast and sharpening: add back the difference between each pixel's luminance and a blurred copy ──
  const lumaPlane = () => { const L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = lumaOf(f[i * 4], f[i * 4 + 1], f[i * 4 + 2]); return L; };
  const addDelta = (L: Float32Array, B: Float32Array, k: number) => {
    for (let i = 0; i < n; i++) { const d = (L[i] - B[i]) * k; if (d === 0) continue; f[i * 4] = clamp01(f[i * 4] + d); f[i * 4 + 1] = clamp01(f[i * 4 + 1] + d); f[i * 4 + 2] = clamp01(f[i * 4 + 2] + d); }
  };
  if (p.detail !== 0) { const L = lumaPlane(); addDelta(L, blurPlane(L, w, h, Math.max(1, p.detailRadius * unit * 0.5)), p.detail); }
  if (p.sharpen > 0) { const L = lumaPlane(); addDelta(L, blurPlane(L, w, h, Math.max(0.4, p.sharpenRadius * unit * 0.5)), p.sharpen); }

  // ── edges ──
  if (p.edgeMode !== 'off' && p.edgeAmount > 0) {
    const e = edgePlane(over(f, n), w, h, p.edgeRadius * unit * 0.5, f);
    const k = p.edgeAmount * 2.2;
    for (let i = 0; i < n; i++) {
      const ev = clamp01(e[i] * k);
      if (p.edgeMode === 'overlay') { f[i * 4] *= 1 - ev; f[i * 4 + 1] *= 1 - ev; f[i * 4 + 2] *= 1 - ev; }
      else { const v = 1 - ev; f[i * 4] = f[i * 4 + 1] = f[i * 4 + 2] = v; f[i * 4 + 3] = Math.max(f[i * 4 + 3], ev); }
    }
  }

  // ── threshold / invert ──
  if (p.thresholdOn) {
    const t = p.threshold, sft = Math.max(0.002, p.thresholdSoft);
    for (let i = 0; i < n * 4; i += 4) { const v = smooth(t - sft, t + sft, lumaOf(f[i], f[i + 1], f[i + 2])); f[i] = f[i + 1] = f[i + 2] = v; }
  }
  if (p.invert) for (let i = 0; i < n * 4; i += 4) { f[i] = 1 - f[i]; f[i + 1] = 1 - f[i + 1]; f[i + 2] = 1 - f[i + 2]; }

  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n * 4; i++) data[i] = Math.round(clamp01(f[i]) * 255);
  const out: SourceRaster = { w, h, data, hasAlpha, auxParams: { edgeRadius: p.edgeRadius, shapeFrom: p.shapeFrom, shapeThreshold: p.shapeThreshold, shapeRange: p.shapeRange } };
  if (withMips) out.mips = buildMips(out);
  return out;
}

/** luminance composited over white, so a dark outline against transparency registers as an edge */
function over(f: Float32Array, n: number): Float32Array {
  const L = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = f[i * 4 + 3]; L[i] = lumaOf(f[i * 4], f[i * 4 + 1], f[i * 4 + 2]) * a + (1 - a); }
  return L;
}
/** Sobel gradient magnitude of a luminance plane, 0…1 for a full black↔white step; transparency edges count too */
function edgePlane(L: Float32Array, w: number, h: number, sigma: number, f?: Float32Array): Float32Array {
  const S = sigma > 0.35 ? blurPlane(L, w, h, sigma) : L;
  const A = f ? (() => { const a = new Float32Array(w * h); for (let i = 0; i < a.length; i++) a[i] = f[i * 4 + 3]; return sigma > 0.35 ? blurPlane(a, w, h, sigma) : a; })() : null;
  const out = new Float32Array(w * h);
  const sob = (P: Float32Array, x: number, y: number) => {
    const x0 = Math.max(0, x - 1), x1 = Math.min(w - 1, x + 1), y0 = Math.max(0, y - 1), y1 = Math.min(h - 1, y + 1);
    const a = P[y0 * w + x0], b = P[y0 * w + x], c = P[y0 * w + x1], d = P[y * w + x0], e = P[y * w + x1], g = P[y1 * w + x0], hh = P[y1 * w + x], i2 = P[y1 * w + x1];
    return Math.hypot(c + 2 * e + i2 - a - 2 * d - g, g + 2 * hh + i2 - a - 2 * b - c) / 4;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = sob(S, x, y); if (A) v = Math.max(v, sob(A, x, y)); out[y * w + x] = v; }
  return out;
}

/* ───────────── mip pyramid (alpha-weighted, so averaging a cut-out never darkens or lightens it) ───────────── */

export function buildMips(r: Plane): Plane[] {
  const out: Plane[] = [];
  let cur = r;
  while (Math.max(cur.w, cur.h) > 2 && out.length < 9) {
    const nw = Math.max(1, cur.w >> 1), nh = Math.max(1, cur.h >> 1), data = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const ya = Math.min(cur.h - 1, y * 2), yb = Math.min(cur.h - 1, y * 2 + 1);
      for (let x = 0; x < nw; x++) {
        const xa = Math.min(cur.w - 1, x * 2), xb = Math.min(cur.w - 1, x * 2 + 1);
        let sa = 0, sr = 0, sg = 0, sb = 0;
        for (const idx of [ya * cur.w + xa, ya * cur.w + xb, yb * cur.w + xa, yb * cur.w + xb]) {
          const a = cur.data[idx * 4 + 3]; sa += a; sr += cur.data[idx * 4] * a; sg += cur.data[idx * 4 + 1] * a; sb += cur.data[idx * 4 + 2] * a;
        }
        const o = (y * nw + x) * 4;
        if (sa > 0) { data[o] = sr / sa; data[o + 1] = sg / sa; data[o + 2] = sb / sa; }
        data[o + 3] = sa / 4;
      }
    }
    cur = { w: nw, h: nh, data };
    out.push(cur);
  }
  return out;
}

/* ───────────── auxiliary planes: edge strength, local contrast, shape depth ───────────── */

/** squared Euclidean distance transform of a binary grid (Felzenszwalb & Huttenlocher): distance from every cell to the nearest cell where `seed` is 1 */
function edt(seed: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12;
  const g = new Float32Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = seed[i] ? 0 : INF;
  const len = Math.max(w, h), f = new Float32Array(len), d = new Float32Array(len), v = new Int32Array(len), z = new Float32Array(len + 1);
  const run = (n: number) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = g[y * w + x]; run(h); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; run(w); for (let x = 0; x < w; x++) g[y * w + x] = d[x]; }
  for (let i = 0; i < g.length; i++) g[i] = Math.sqrt(g[i]);
  return g;
}

/** Builds (once) the auxiliary plane of a raster from a ≤1024 px level of its pyramid. */
export function ensureAux(r: SourceRaster): Plane {
  if (r.aux) return r.aux;
  const planes = [r as Plane, ...(r.mips ?? [])];
  const src = planes.find(q => Math.max(q.w, q.h) <= 1024) ?? planes[planes.length - 1];
  const { w, h } = src, n = w * h;
  const prm = r.auxParams ?? { edgeRadius: 1, shapeFrom: 'auto' as const, shapeThreshold: 0.5, shapeRange: 24 };
  const unit = Math.max(w, h) / 1000;
  const f = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i++) f[i] = src.data[i] / 255;
  const L = over(f, n);
  const edge = edgePlane(L, w, h, prm.edgeRadius * unit * 0.5, f);
  const loc = blurPlane(L, w, h, Math.max(1, 12 * unit * 0.5));
  // shape: the artwork is the opaque part when the raster has transparency, otherwise its dark part
  const useAlpha = prm.shapeFrom === 'alpha' || (prm.shapeFrom === 'auto' && !!r.hasAlpha);
  const inside = new Uint8Array(n), outside = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const isIn = useAlpha ? f[i * 4 + 3] > prm.shapeThreshold : L[i] < 1 - prm.shapeThreshold; inside[i] = isIn ? 1 : 0; outside[i] = isIn ? 0 : 1; }
  const dOut = edt(inside, w, h), dIn = edt(outside, w, h);       // dOut: distance to the artwork (0 inside); dIn: distance to the background
  const range = Math.max(1, prm.shapeRange * unit);
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const sd = inside[i] ? dIn[i] - 0.5 : -(dOut[i] - 0.5);
    data[i * 4] = clamp01(edge[i] * 2.2) * 255;
    data[i * 4 + 1] = clamp01(Math.abs(L[i] - loc[i]) * 4) * 255;
    data[i * 4 + 2] = clamp01(0.5 + sd / (2 * range)) * 255;
    data[i * 4 + 3] = 255;
  }
  r.aux = { w, h, data };
  return r.aux;
}
