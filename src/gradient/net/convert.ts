import { clamp, r3 } from './geometry';
import { renderNetPixels } from './raster';
import { cloneNet } from './normalize';
import { createNet } from './topology';
import { nodeKey, type NetMesh } from './types';

/* ═══════════ Conversion: a picture → an editable grid mesh ═══════════
 * Used to turn a Freeform mesh layer, the current artwork or an image into a structured net *without touching the source*: the caller
 * adds the result as a new layer. The conversion is content-aware in two ways:
 *   1. Spacing   – grid lines are placed by the horizontal / vertical colour-change energy of the picture (blended with an even
 *                  spacing), so detail gets more lines and flat areas get fewer.
 *   2. Colours   – node colours are first sampled (area-averaged), then refined: the mesh is rendered, compared with the source and
 *                  every node is nudged by the local residual. Smooth interpolation does not pass through point samples exactly, so
 *                  this closes most of the remaining gap.
 * Everything here is pure (RGBA arrays in, mesh out) and runs in Node, which is how it is tested.
 */

/** RGBA, straight alpha, row-major. Canvas ImageData fits. */
export interface Raster { w: number; h: number; data: ArrayLike<number> }

export interface ConvertOpts {
  rows: number; cols: number;
  /** 0 = even lines … 1 = lines follow the colour changes (capped at 0.85 so no cell collapses) */
  adaptive?: number;
  /** colour refinement passes (0 = plain sampling) */
  refine?: number;
  /** % the outer lines extend past the frame */
  margin?: number;
  seed?: number; name?: string;
}

const chan = (r: Raster, x: number, y: number, ch: number) => r.data[(y * r.w + x) * 4 + ch];
const hex2 = (n: number) => Math.round(clamp(n, 0, 255)).toString(16).padStart(2, '0');
const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const parseHex = (hex: string): [number, number, number] => { const m = /^#([0-9a-f]{6})$/i.exec(hex); const v = m ? parseInt(m[1], 16) : 0; return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };

/** Area-averaged colour (alpha-weighted) in a box of `radius` px around (x, y). */
export function sampleRaster(r: Raster, x: number, y: number, radius: number): { r: number; g: number; b: number; a: number } {
  const x0 = clamp(Math.floor(x - radius), 0, r.w - 1), x1 = clamp(Math.ceil(x + radius), 0, r.w - 1);
  const y0 = clamp(Math.floor(y - radius), 0, r.h - 1), y1 = clamp(Math.ceil(y + radius), 0, r.h - 1);
  let R = 0, G = 0, B = 0, A = 0, n = 0;
  for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
    const i = (yy * r.w + xx) * 4, a = r.data[i + 3] / 255;
    R += r.data[i] * a; G += r.data[i + 1] * a; B += r.data[i + 2] * a; A += a; n++;
  }
  if (!n || A < 1e-6) return { r: 0, g: 0, b: 0, a: 0 };
  return { r: R / A, g: G / A, b: B / A, a: A / n };
}

/** Colour-change energy per column and per row. */
function energy(r: Raster): { cols: Float64Array; rows: Float64Array } {
  const cols = new Float64Array(r.w), rows = new Float64Array(r.h);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    const xa = Math.max(0, x - 1), xb = Math.min(r.w - 1, x + 1), ya = Math.max(0, y - 1), yb = Math.min(r.h - 1, y + 1);
    let gx = 0, gy = 0;
    for (let ch = 0; ch < 4; ch++) { gx += Math.abs(chan(r, xb, y, ch) - chan(r, xa, y, ch)); gy += Math.abs(chan(r, x, yb, ch) - chan(r, x, ya, ch)); }
    cols[x] += gx; rows[y] += gy;
  }
  return { cols, rows };
}

function blur1d(a: Float64Array, radius: number): Float64Array {
  const out = new Float64Array(a.length);
  for (let i = 0; i < a.length; i++) { let s = 0, n = 0; for (let k = -radius; k <= radius; k++) { const j = i + k; if (j >= 0 && j < a.length) { s += a[j]; n++; } } out[i] = s / n; }
  return out;
}

/** n line positions (fractions 0…1 of the extent): equal-area slices of a density that mixes an even spacing with the energy. */
function quantiles(e: Float64Array, n: number, adaptive: number): number[] {
  const len = e.length, a = clamp(adaptive, 0, 0.85);
  let sum = 0; for (let i = 0; i < len; i++) sum += e[i];
  const cdf = new Float64Array(len + 1);
  for (let i = 0; i < len; i++) cdf[i + 1] = cdf[i] + (1 - a) / len + (sum > 1e-9 ? (a * e[i]) / sum : a / len);
  const total = cdf[len], out = [0];
  let i = 0;
  for (let k = 1; k < n - 1; k++) {
    const target = (k / (n - 1)) * total;
    while (i < len - 1 && cdf[i + 1] < target) i++;
    const span = cdf[i + 1] - cdf[i];
    out.push(clamp((i + (span > 0 ? (target - cdf[i]) / span : 0)) / len, 0, 1));
  }
  out.push(1);
  return out;
}

/** Builds a grid mesh from a raster. */
export function netFromRaster(raster: Raster, o: ConvertOpts): NetMesh {
  const nr = clamp(Math.round(o.rows), 2, 24), nc = clamp(Math.round(o.cols), 2, 24), m = o.margin ?? 0, a = o.adaptive ?? 0.55;
  const e = energy(raster);
  const qx = quantiles(blur1d(e.cols, 2), nc, a), qy = quantiles(blur1d(e.rows, 2), nr, a);
  const net = createNet({ rows: nr, cols: nc, margin: m, name: o.name, seed: o.seed });
  const pctX = (q: number) => r3(-m + (100 + 2 * m) * q), pctY = pctX;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const node = net.nodes[nodeKey(net.rows[r], net.cols[c])];
    node.x = pctX(qx[c]); node.y = pctY(qy[r]);
    const gapX = Math.min(qx[c] - (qx[c - 1] ?? qx[c]), (qx[c + 1] ?? qx[c]) - qx[c]) || 1 / nc, gapY = Math.min(qy[r] - (qy[r - 1] ?? qy[r]), (qy[r + 1] ?? qy[r]) - qy[r]) || 1 / nr;
    const radius = clamp(0.35 * Math.min(gapX * raster.w, gapY * raster.h), 0.5, 12);
    const s = sampleRaster(raster, clamp(node.x / 100, 0, 1) * (raster.w - 1), clamp(node.y / 100, 0, 1) * (raster.h - 1), radius);
    node.color = rgbHex(s.r, s.g, s.b); node.alpha = r3(s.a);
  }
  return o.refine === 0 ? net : refineColors(net, raster, o.refine ?? 3);
}

/** Nudges every node colour by the local residual between the source and the rendered mesh. */
export function refineColors(net: NetMesh, raster: Raster, iterations = 3, gain = 0.9): NetMesh {
  let cur = net;
  const nr = net.rows.length, nc = net.cols.length;
  for (let it = 0; it < iterations; it++) {
    const { data } = renderNetPixels(cur, raster.w, raster.h, { quality: 'draft', ss: 1 });
    const next = cloneNet(cur);
    for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
      const node = next.nodes[nodeKey(next.rows[r], next.cols[c])];
      if (node.locked) continue;
      const left = c > 0 ? node.x - next.nodes[nodeKey(next.rows[r], next.cols[c - 1])].x : 100 / nc, right = c < nc - 1 ? next.nodes[nodeKey(next.rows[r], next.cols[c + 1])].x - node.x : 100 / nc;
      const up = r > 0 ? node.y - next.nodes[nodeKey(next.rows[r - 1], next.cols[c])].y : 100 / nr, down = r < nr - 1 ? next.nodes[nodeKey(next.rows[r + 1], next.cols[c])].y - node.y : 100 / nr;
      const rad = clamp(0.3 * Math.min(left, right) * raster.w / 100 * 1, 0.75, 14), rady = clamp(0.3 * Math.min(up, down) * raster.h / 100, 0.75, 14);
      const cx = clamp(node.x / 100, 0, 1) * (raster.w - 1), cy = clamp(node.y / 100, 0, 1) * (raster.h - 1);
      const x0 = clamp(Math.floor(cx - rad), 0, raster.w - 1), x1 = clamp(Math.ceil(cx + rad), 0, raster.w - 1), y0 = clamp(Math.floor(cy - rady), 0, raster.h - 1), y1 = clamp(Math.ceil(cy + rady), 0, raster.h - 1);
      let sr = 0, sg = 0, sb = 0, sa = 0, or = 0, og = 0, ob = 0, oa = 0, n = 0;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = (y * raster.w + x) * 4, A = raster.data[i + 3] / 255, B = data[i + 3] / 255;
        sr += raster.data[i] * A; sg += raster.data[i + 1] * A; sb += raster.data[i + 2] * A; sa += A;
        or += data[i] * B; og += data[i + 1] * B; ob += data[i + 2] * B; oa += B; n++;
      }
      if (!n) continue;
      const [cr, cg, cb] = parseHex(node.color), a0 = node.alpha;
      const a1 = clamp(a0 + gain * (sa - oa) / n, 0, 1);
      const pr = cr * a0 + gain * (sr - or) / n, pg = cg * a0 + gain * (sg - og) / n, pb = cb * a0 + gain * (sb - ob) / n;
      if (a1 > 0.004) node.color = rgbHex(pr / a1, pg / a1, pb / a1);
      node.alpha = r3(a1);
    }
    cur = next;
  }
  return cur;
}

/** How closely the mesh reproduces a raster: mean absolute error (0…255, over mid-grey) and PSNR in dB. */
export function netError(net: NetMesh, raster: Raster): { mae: number; psnr: number } {
  const { data } = renderNetPixels(net, raster.w, raster.h, { quality: 'draft', ss: 1 });
  let abs = 0, sq = 0;
  const n = raster.w * raster.h;
  for (let p = 0; p < n; p++) {
    const i = p * 4, a = raster.data[i + 3] / 255, b = data[i + 3] / 255;
    for (let ch = 0; ch < 3; ch++) { const d = (raster.data[i + ch] * a + 128 * (1 - a)) - (data[i + ch] * b + 128 * (1 - b)); abs += Math.abs(d); sq += d * d; }
  }
  const mae = abs / (n * 3), mse = sq / (n * 3);
  return { mae, psnr: mse < 1e-9 ? 99 : 10 * Math.log10((255 * 255) / mse) };
}

export const matchLabel = (mae: number) => (mae < 3 ? 'Excellent' : mae < 7 ? 'Good' : mae < 14 ? 'Fair' : 'Rough');

/** Suggested grid size for a raster: more lines for busier pictures (3…10 per side, following the aspect ratio). */
export function suggestGrid(raster: Raster): { rows: number; cols: number } {
  const e = energy(raster);
  let sum = 0; for (let i = 0; i < e.cols.length; i++) sum += e.cols[i];
  const busy = clamp(sum / (raster.w * raster.h * 255 * 4 * 0.08), 0, 1);
  const base = 3 + busy * 5, aspect = raster.w / Math.max(1, raster.h);
  return { cols: clamp(Math.round(base * Math.sqrt(aspect)), 3, 10), rows: clamp(Math.round(base / Math.sqrt(aspect)), 3, 10) };
}
