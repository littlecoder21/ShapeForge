import { encodeColor, hexToUnit, smoothstep } from '../engine/colorScience';
import { hash2 } from '../engine/fieldNoise';
import { clamp } from './geometry';
import { cloneNet } from './normalize';
import { NODE_FX_KEYS, netFxOf, type NetMesh, type NodeFx, type NodeFxKey } from './types';

/* ═══════════ Colour-following effects ═══════════
 * Grain, soften and glow are not painted on a cell or a region. A node carries an amount for each of them and the amount is interpolated
 * through the colour surface exactly like the node's colour (see color.ts), so an effect sits on a colour and fades softly through the
 * blends where that colour mixes into its neighbours. Pointing it at "the green and the black" means selecting the green and the black
 * nodes; nothing ends at a cell outline.
 *
 * This file holds the pure helpers: how far an amount reaches, the film-grain model, the blur used by soften / glow and the node edits.
 */

/* ───────── reach ───────── */

/** Exponent applied to an interpolated amount (relative to the strongest node): reach 0 → 2 (hugs the colour), 0.5 → 1 (follows the colour blend exactly), 1 → 0.6 (a weak effect far into the blends). */
export function reachExponent(reach: number): number {
  const r = clamp(reach, 0, 1);
  return r <= 0.5 ? 1 + (0.5 - r) * 2 : 1 - (r - 0.5) * 0.8;
}

/** An interpolated amount after the reach shaping. `max` is the strongest node amount of that effect, so the peak never changes, only how fast it falls away. */
export function shapeAmount(v: number, max: number, p: number): number {
  if (!(v > 0) || !(max > 0)) return 0;
  const k = v >= max ? 1 : v / max;
  return p === 1 ? max * k : max * Math.pow(k, p);
}

/** What the renderer needs from the effect look, resolved for an output `w` px wide. */
export interface EffectLook {
  /** exponent of the reach shaping */
  reachP: number;
  /** grain size in output px (1 = per pixel) */
  grainPx: number;
  /** Gaussian sigma of Soften / Glow in output px */
  softenSigma: number;
  glowSigma: number;
}
export function effectLook(net: Pick<NetMesh, 'fx'>, w: number): EffectLook {
  const f = netFxOf(net);
  return {
    reachP: reachExponent(f.reach),
    // sizes are relative to a 1200 px wide canvas, so a preview and an export show the same grain structure
    grainPx: f.grainSize <= 1 ? 1 : f.grainSize * Math.max(1, w / 1200),
    softenSigma: (f.softenSize / 100) * w, glowSigma: (f.glowSize / 100) * w,
  };
}

/* ───────── film grain ───────── */

export const GRAIN_TONE_FLOOR = 0.35;
/** Film response for a luminance of 0…1: strongest in the mid-tones, calmer in deep shadows and bright highlights. Plain additive noise
 *  clips on near-black and shows up as bright specks, which is what made grain look like dust on dark colours. */
export function grainTone(lum: number): number {
  const l = lum < 0 ? 0 : lum > 1 ? 1 : lum;
  return GRAIN_TONE_FLOOR + (1 - GRAIN_TONE_FLOOR) * 4 * l * (1 - l);
}

/** Grain noise in −1…1 for output pixel (px, py). Size ≤ 1 is per-pixel triangular noise; larger sizes use smooth value noise, so the
 *  grains are soft round clumps instead of bigger squares. Both have about the same strength. */
export function grainNoise(px: number, py: number, seed: number, size: number): number {
  if (size <= 1.0001) return hash2(px, py, seed) + hash2(px, py, seed + 1) - 1;
  const fx = px / size, fy = py / size, ix = Math.floor(fx), iy = Math.floor(fy);
  let tx = fx - ix, ty = fy - iy;
  tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
  const s = seed + 11, a = hash2(ix, iy, s), b = hash2(ix + 1, iy, s), c = hash2(ix, iy + 1, s), d = hash2(ix + 1, iy + 1, s);
  const top = a + (b - a) * tx, bottom = c + (d - c) * tx;
  return (top + (bottom - top) * ty) * 2 - 1;
}

/* ───────── blur (soften / glow) ───────── */

/** One running-sum box pass along an axis; the edge pixel is repeated so the border never darkens. `stride` steps along the axis, `lineStride` between lines. */
function boxAxis(src: Float32Array, dst: Float32Array, n: number, lines: number, ch: number, stride: number, lineStride: number, r: number) {
  const inv = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    for (let c = 0; c < ch; c++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += src[base + (k < 0 ? 0 : k >= n ? n - 1 : k) * stride + c];
      for (let i = 0; i < n; i++) {
        dst[base + i * stride + c] = sum * inv;
        const add = i + r + 1, rem = i - r;
        sum += src[base + (add >= n ? n - 1 : add) * stride + c] - src[base + (rem < 0 ? 0 : rem) * stride + c];
      }
    }
  }
}

/** Gaussian-like blur (three box passes) of an interleaved float image. The input is left untouched. */
export function blurImage(src: Float32Array, w: number, h: number, ch: number, sigma: number): Float32Array {
  const r = Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2);
  if (r < 1 || w < 1 || h < 1) return Float32Array.from(src);
  const a = new Float32Array(src.length), b = new Float32Array(src.length);
  let from = src;
  for (let pass = 0; pass < 3; pass++) {
    boxAxis(from, a, w, h, ch, ch, w * ch, r);
    boxAxis(a, b, h, w, ch, w * ch, ch, r);
    from = b;
  }
  return b;
}

/** A small copy of the picture. A blur is smooth by nature, so it is computed on a picture shrunk by `k` and sampled bilinearly. That
 *  keeps the cost and the memory of Soften / Glow independent of the export size. Premultiplied RGBA. */
export interface LowRes { k: number; w: number; h: number; data: Float32Array }
/** Shrink factor that keeps the blur radius at about 2.5 low-res pixels or more. */
export const lowFactor = (sigma: number) => Math.max(1, Math.floor(sigma / 2.5));
export function makeLow(w: number, h: number, k: number): LowRes {
  const lw = Math.ceil(w / k), lh = Math.ceil(h / k);
  return { k, w: lw, h: lh, data: new Float32Array(lw * lh * 4) };
}
/** Turns the accumulated block sums into block averages. `fw` × `fh` is the size of the full picture. */
export function averageLow(low: LowRes, fw: number, fh: number): void {
  const { k, w, h, data } = low;
  for (let y = 0; y < h; y++) {
    const ph = Math.min(k, fh - y * k);
    for (let x = 0; x < w; x++) {
      const inv = 1 / (Math.min(k, fw - x * k) * ph), o = (y * w + x) * 4;
      data[o] *= inv; data[o + 1] *= inv; data[o + 2] *= inv; data[o + 3] *= inv;
    }
  }
}
/** Bilinear sample at the centre of full-resolution pixel (x, y); writes r, g, b, a (premultiplied) to out[o…o+3]. */
export function sampleLow(low: LowRes, x: number, y: number, out: Float64Array, o = 0): void {
  const { k, w, h, data } = low;
  const gx = (x + 0.5) / k - 0.5, gy = (y + 0.5) / k - 0.5, x0 = Math.floor(gx), y0 = Math.floor(gy), tx = gx - x0, ty = gy - y0;
  const xa = x0 < 0 ? 0 : x0 >= w ? w - 1 : x0, xb = x0 + 1 < 0 ? 0 : x0 + 1 >= w ? w - 1 : x0 + 1;
  const ya = y0 < 0 ? 0 : y0 >= h ? h - 1 : y0, yb = y0 + 1 < 0 ? 0 : y0 + 1 >= h ? h - 1 : y0 + 1;
  const p00 = (ya * w + xa) * 4, p10 = (ya * w + xb) * 4, p01 = (yb * w + xa) * 4, p11 = (yb * w + xb) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  for (let c = 0; c < 4; c++) out[o + c] = data[p00 + c] * w00 + data[p10 + c] * w10 + data[p01 + c] * w01 + data[p11 + c] * w11;
}
/** Keeps the bright part of a premultiplied low-res picture (soft knee on luminance); that is what Glow spreads. */
export function brightPass(low: LowRes): void {
  const d = low.data;
  for (let o = 0; o < d.length; o += 4) {
    const a = d[o + 3];
    if (a < 1e-4) { d[o] = d[o + 1] = d[o + 2] = 0; continue; }
    const lum = (0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2]) / a, k = smoothstep(0.35, 0.85, lum);
    d[o] *= k; d[o + 1] *= k; d[o + 2] *= k;
  }
}
export const GLOW_GAIN = 1.1;

/* ───────── editing node effects ───────── */

/** True when the node carries a colour effect (grain, soften or glow). Its surface amount ("relief") is not one: it only says where the
 *  Surface tab's layer shows, so it never counts here. */
export const hasColourFx = (node: { fx?: NodeFx } | undefined): boolean => !!node?.fx && Object.keys(node.fx).some(k => k !== 'relief');
/** True when any node carries a colour effect. */
export const hasNodeFx = (net: NetMesh): boolean => Object.values(net.nodes).some(hasColourFx);
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Sets effect amounts on nodes; an amount of 0 removes it. Locked nodes are skipped, like every other group edit, except for the surface
 *  amount: it is a mask over the picture rather than an edit of the node, and the outer nodes are locked by default, so skipping them
 *  would leave a plain frame around the surface. */
export function setNodeFx(net: NetMesh, keys: Iterable<string>, patch: NodeFx): NetMesh {
  const n = cloneNet(net);
  for (const k of keys) {
    const node = n.nodes[k];
    if (!node) continue;
    const next: NodeFx = { ...node.fx };
    for (const f of NODE_FX_KEYS) {
      const v = patch[f];
      if (v === undefined || (node.locked && f !== 'relief')) continue;
      if (v > 0) next[f] = r3(clamp(v, 0, 1)); else delete next[f];
    }
    if (Object.keys(next).length) node.fx = next; else delete node.fx;
  }
  return n;
}

/** Removes the colour effects (grain, soften, glow) from the given nodes (all nodes when `keys` is omitted). The surface amount stays: it is
 *  set in the Surface tab and is not a colour effect. */
export function clearNodeFx(net: NetMesh, keys?: Iterable<string>): NetMesh {
  const n = cloneNet(net), list = keys ? [...keys] : Object.keys(n.nodes);
  for (const k of list) {
    const node = n.nodes[k];
    if (!node || node.locked) continue;
    const relief = node.fx?.relief;
    if (relief) node.fx = { relief }; else delete node.fx;
  }
  return n;
}

/** The amount of one effect over a set of nodes: the shared value, or the average (with `mixed` set) when the nodes differ. */
export function fxAmount(net: NetMesh, keys: readonly string[], fx: NodeFxKey): { value: number; mixed: boolean } {
  let sum = 0, lo = Infinity, hi = -Infinity, n = 0;
  for (const k of keys) { const node = net.nodes[k]; if (!node) continue; const v = node.fx?.[fx] ?? 0; sum += v; lo = Math.min(lo, v); hi = Math.max(hi, v); n++; }
  return n ? { value: sum / n, mixed: hi - lo > 1e-6 } : { value: 0, mixed: false };
}

/** OKLab distance between two hex colours. */
function labDistance(a: readonly number[], b: readonly number[]): number { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }

/** Keys of the nodes whose colour is within `tol` (OKLab distance) of any of `colors`: pick "the green and the black" and get every node showing them. */
export function nodesOfColors(net: NetMesh, colors: readonly string[], tol = 0.03): string[] {
  const targets = colors.map(c => encodeColor(hexToUnit(c), 'oklab')), out: string[] = [];
  for (const rid of net.rows) for (const cid of net.cols) {
    const key = `${rid}:${cid}`, node = net.nodes[key];
    if (!node) continue;
    const lab = encodeColor(hexToUnit(node.color), 'oklab');
    if (targets.some(t => labDistance(lab, t) <= tol)) out.push(key);
  }
  return out;
}

/** The distinct colours of the mesh, each with the nodes that show it (nodes within `tol` OKLab distance share a group), most used first. */
export function colorGroups(net: NetMesh, tol = 0.03): { color: string; keys: string[] }[] {
  const groups: { color: string; lab: number[]; keys: string[] }[] = [];
  for (const rid of net.rows) for (const cid of net.cols) {
    const key = `${rid}:${cid}`, node = net.nodes[key];
    if (!node) continue;
    const lab = encodeColor(hexToUnit(node.color), 'oklab'), hit = groups.find(g => labDistance(g.lab, lab) <= tol);
    if (hit) hit.keys.push(key); else groups.push({ color: node.color, lab, keys: [key] });
  }
  return groups.sort((a, b) => b.keys.length - a.keys.length).map(({ color, keys }) => ({ color, keys }));
}

/** Nodes whose colour is close to the colour of `key` (the node itself included). */
export function similarNodes(net: NetMesh, key: string, tol = 0.1): string[] {
  const node = net.nodes[key];
  return node ? nodesOfColors(net, [node.color], tol) : [];
}
