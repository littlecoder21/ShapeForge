import { decodeColor, encodeColor, hexToUnit, type FieldSpace, type Vec3 } from '../engine/colorScience';
import { clamp, len, sub } from './geometry';
import { nodeAt, type Grid } from './grid';
import { NODE_FX_KEYS, type HuePath, type NetFalloff, type NetGrade, type NetMesh, type NodeFxKey } from './types';

/* ═══════════ Colour surface ═══════════
 * Every node carries a colour. Inside a cell the colour is a bicubic Hermite surface through the four node colours, with tangents
 * from the neighbouring nodes (non-uniform Catmull-Rom on chord length) so colour flows through nodes instead of kinking at them, and
 * a monotone limiter so the surface never leaves the range of the node colours (no halos, no overshoot) unless the user asks for it.
 *
 * The colour on a cell edge depends only on the two nodes of that edge and their tangents along the edge, so two cells that share an
 * edge always agree on it: colour can never tear along a shared curve. The mix happens in a real colour space (sRGB / linear /
 * OKLab / OKLCH); OKLCH hues are unwrapped over the whole grid so a hue never takes the long way round by accident.
 *
 * Node effects (grain, soften, glow) ride along as extra channels after the four colour channels. They go through the very same
 * Hermite surface, tangents and weights, so an effect amount fades exactly where, and as softly as, the node's colour blends away.
 */

const TAU = Math.PI * 2;
export const CH = 4; // three colour channels + alpha

export interface CellColor {
  /** encoded colour (3 channels in the mesh's space + alpha, then one amount per active node effect) at cell parameters u, v ∈ [0,1] */
  at(u: number, v: number, out: Float64Array | number[]): void;
}
export interface ColorField {
  space: FieldSpace; nr: number; nc: number;
  /** channels per sample: the four colour channels followed by one per active node effect */
  channels: number;
  /** the node effects that at least one node uses, in channel order (channel CH + k carries fx[k]) */
  fx: readonly NodeFxKey[];
  /** strongest node amount of every active effect (the reach shaping is normalised to it) */
  fxMax: Float64Array;
  /** encoded node colours, [(r*nc + c) * channels + channel] */
  enc: Float64Array;
  cell(i: number, j: number): CellColor;
  /** encoded → displayable sRGB unit colour (gamut-mapped); alpha is passed through untouched by the caller */
  decode(e: ArrayLike<number>): Vec3;
}

const h00 = (t: number) => (2 * t - 3) * t * t + 1;
const h01 = (t: number) => (3 - 2 * t) * t * t;
const h10 = (t: number) => ((t - 2) * t + 1) * t;
const h11 = (t: number) => (t - 1) * t * t;

function unwrapHue(ref: number, h: number, path: HuePath): number {
  let d = h - ref;
  d -= TAU * Math.round(d / TAU); // (-π, π]
  if (Math.abs(d) < 1e-9) return ref;
  if (path === 'longest') d = d > 0 ? d - TAU : d + TAU;
  else if (path === 'cw') { if (d < 0) d += TAU; }
  else if (path === 'ccw') { if (d > 0) d -= TAU; }
  return ref + d;
}

/** Fritsch-Carlson / Hyman limited tangents of one channel along an axis (per unit of s). */
function axisTangents(v: ArrayLike<number>, s: ArrayLike<number>, n: number, overshoot: number, out: Float64Array) {
  if (n < 2) { out[0] = 0; return; }
  const d: number[] = [];
  for (let k = 0; k < n - 1; k++) d.push((v[k + 1] - v[k]) / (s[k + 1] - s[k]));
  for (let k = 0; k < n; k++) {
    let raw: number, lim: number;
    if (k === 0) raw = lim = d[0];
    else if (k === n - 1) raw = lim = d[n - 2];
    else {
      raw = (v[k + 1] - v[k - 1]) / (s[k + 1] - s[k - 1]);
      const a = d[k - 1], b = d[k];
      if (a * b <= 0) lim = 0;
      else { const cap = 3 * Math.min(Math.abs(a), Math.abs(b)); lim = Math.sign(a) * Math.min(Math.abs(raw), cap); }
    }
    out[k] = lim + (raw - lim) * overshoot;
  }
}

export function applyNodeFalloff(t: number, profile: NetFalloff = 'smoothstep', custom = 1): number {
  t = clamp(t, 0, 1);
  if (profile === 'linear') return t;
  if (profile === 'smootherstep') return t * t * t * (t * (t * 6 - 15) + 10);
  if (profile === 'ease-in') return t * t;
  if (profile === 'ease-out') return 1 - (1 - t) * (1 - t);
  if (profile === 'gaussian') return (1 - Math.exp(-1.5 * t * t)) / (1 - Math.exp(-1.5));
  if (profile === 'custom') return Math.pow(t, clamp(custom, 0.25, 4));
  return t * t * (3 - 2 * t);
}

/** Node-aware corner weighting inside the existing Hermite patch. Defaults return the original Hermite weight exactly. */
export function nodeColorWeight(base: number, softness = 0.5, spread = 1, falloff: NetFalloff = 'smoothstep', custom = 1, boundarySharpness = 0.5, stretch = 1): number {
  if (Math.abs(softness - 0.5) < 1e-9 && Math.abs(spread - 1) < 1e-9 && falloff === 'smoothstep' && Math.abs(boundarySharpness - 0.5) < 1e-9 && Math.abs(stretch - 1) < 1e-9) return base;
  let t = clamp(0.5 + (base - 0.5) * (1 + (clamp(spread, 0, 2) - 1) * 0.35 + (clamp(stretch, 0, 2) - 1) * 0.15), 0, 1);
  if (falloff !== 'smoothstep') {
    const shaped = applyNodeFalloff(t, falloff, custom);
    t = t + (shaped - t) * 0.8;
  }
  const softnessExponent = 1 + (0.5 - clamp(softness, 0, 1)) * 1.8;
  t = Math.pow(t, softnessExponent);
  const boundaryExponent = 1 + (clamp(boundarySharpness, 0, 1) - 0.5) * 1.8;
  return Math.pow(t, boundaryExponent);
}

export function buildColorField(net: NetMesh, g: Grid): ColorField {
  const { nr, nc } = g, { space, huePath, smooth, tension, spread, overshoot } = net.color;
  // an effect only becomes a channel when a node uses it, so a mesh without node effects costs exactly what it always did
  const fx = NODE_FX_KEYS.filter(k => { for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) if ((nodeAt(net, r, c).fx?.[k] ?? 0) > 0) return true; return false; });
  const CHT = CH + fx.length, fxMax = new Float64Array(fx.length);
  const enc = new Float64Array(nr * nc * CHT), wgt = new Float64Array(nr * nc), infl = new Float64Array(nr * nc);
  const softness = new Float64Array(nr * nc), nodeSpread = new Float64Array(nr * nc), boundary = new Float64Array(nr * nc), stretch = new Float64Array(nr * nc);
  const stretchU = new Float64Array(nr * nc), stretchV = new Float64Array(nr * nc);
  const falloff = new Uint8Array(nr * nc), customFalloff = new Float64Array(nr * nc);
  const profiles: readonly NetFalloff[] = ['linear', 'smoothstep', 'smootherstep', 'ease-in', 'ease-out', 'gaussian', 'custom'];
  let hasWeights = false;
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc; c++) {
    const n = nodeAt(net, r, c), i = (r * nc + c) * CHT, e = encodeColor(hexToUnit(n.color), space);
    enc[i] = e[0]; enc[i + 1] = e[1]; enc[i + 2] = e[2]; enc[i + 3] = n.alpha;
    for (let q = 0; q < fx.length; q++) { const v = n.fx?.[fx[q]] ?? 0; enc[i + CH + q] = v; if (v > fxMax[q]) fxMax[q] = v; }
    wgt[r * nc + c] = n.dominance ?? 1; infl[r * nc + c] = n.influence ?? 1;
    softness[r * nc + c] = n.softness ?? 0.5;
    nodeSpread[r * nc + c] = n.spread ?? 1;
    boundary[r * nc + c] = n.boundarySharpness ?? 0.5;
    stretch[r * nc + c] = n.stretch ?? 1;
    customFalloff[r * nc + c] = n.customFalloff ?? 1;
    const fi = profiles.indexOf(n.falloff ?? 'smoothstep');
    falloff[r * nc + c] = fi >= 0 ? fi : 1;
    const pu = g.P[r * nc + c];
    const pl = c > 0 ? g.P[r * nc + c - 1] : pu;
    const pr = c + 1 < nc ? g.P[r * nc + c + 1] : pu;
    const pt = r > 0 ? g.P[(r - 1) * nc + c] : pu;
    const pb = r + 1 < nr ? g.P[(r + 1) * nc + c] : pu;
    const hx = len(sub(pr, pu)) + len(sub(pu, pl));
    const vy = len(sub(pb, pu)) + len(sub(pu, pt));
    const handleX = len(g.HV.r[r * nc + c]) + len(g.HV.l[r * nc + c]);
    const handleY = len(g.HV.b[r * nc + c]) + len(g.HV.t[r * nc + c]);
    const curvedX = clamp(handleX / Math.max(1, hx), 0.25, 2.5);
    const curvedY = clamp(handleY / Math.max(1, vy), 0.25, 2.5);
    const s = stretch[r * nc + c];
    stretchU[r * nc + c] = 1 + (s - 1) * clamp((curvedX - 1) * 0.45 + 0.25, -0.6, 0.6);
    stretchV[r * nc + c] = 1 + (s - 1) * clamp((curvedY - 1) * 0.45 + 0.25, -0.6, 0.6);
    if ((n.dominance !== undefined && n.dominance !== 1) ||
        (n.softness !== undefined && n.softness !== 0.5) ||
        (n.spread !== undefined && n.spread !== 1) ||
        (n.falloff !== undefined && n.falloff !== 'smoothstep') ||
        (n.customFalloff !== undefined && n.customFalloff !== 1) ||
        (n.boundarySharpness !== undefined && n.boundarySharpness !== 0.5) ||
        (n.stretch !== undefined && n.stretch !== 1)) hasWeights = true;
  }
  if (space === 'oklch') {
    const hue = (r: number, c: number) => (r * nc + c) * CHT + 2, chroma = (r: number, c: number) => enc[(r * nc + c) * CHT + 1];
    // greys have no hue: they borrow the nearest chromatic neighbour's so they never swing a mix
    for (let r = 0; r < nr; r++) {
      let last = NaN;
      for (let c = nc - 1; c >= 0; c--) { if (chroma(r, c) >= 1e-3) last = enc[hue(r, c)]; else if (!Number.isNaN(last)) enc[hue(r, c)] = last; }
      last = NaN;
      for (let c = 0; c < nc; c++) { if (chroma(r, c) >= 1e-3) last = enc[hue(r, c)]; else if (!Number.isNaN(last)) enc[hue(r, c)] = last; }
    }
    for (let r = 0; r < nr; r++) {
      if (r > 0) enc[hue(r, 0)] = unwrapHue(enc[hue(r - 1, 0)], enc[hue(r, 0)], huePath);
      for (let c = 1; c < nc; c++) enc[hue(r, c)] = unwrapHue(enc[hue(r, c - 1)], enc[hue(r, c)], huePath);
    }
  }
  // chord-length parameter of every column / row boundary (average over the rows / columns)
  const sU = new Float64Array(nc), sV = new Float64Array(nr);
  for (let c = 1; c < nc; c++) { let t = 0; for (let r = 0; r < nr; r++) t += len(sub(g.P[r * nc + c], g.P[r * nc + c - 1])); sU[c] = sU[c - 1] + Math.max(1, t / nr); }
  for (let r = 1; r < nr; r++) { let t = 0; for (let c = 0; c < nc; c++) t += len(sub(g.P[r * nc + c], g.P[(r - 1) * nc + c])); sV[r] = sV[r - 1] + Math.max(1, t / nc); }
  const mU = new Float64Array(nr * nc * CHT), mV = new Float64Array(nr * nc * CHT);
  const gain = (1 - tension) * spread;
  const line = new Float64Array(Math.max(nr, nc)), tan = new Float64Array(Math.max(nr, nc));
  for (let ch = 0; ch < CHT; ch++) {
    for (let r = 0; r < nr; r++) {
      for (let c = 0; c < nc; c++) line[c] = enc[(r * nc + c) * CHT + ch];
      axisTangents(line, sU, nc, overshoot, tan);
      for (let c = 0; c < nc; c++) {
        const k = r * nc + c;
        const geometryReach = 0.65 + softness[k] * 0.7;
        const reach = clamp(nodeSpread[k] * geometryReach * (0.5 + stretch[k] * 0.5) * stretchU[k], 0.15, 4);
        mU[k * CHT + ch] = tan[c] * gain * infl[k] * reach;
      }
    }
    for (let c = 0; c < nc; c++) {
      for (let r = 0; r < nr; r++) line[r] = enc[(r * nc + c) * CHT + ch];
      axisTangents(line, sV, nr, overshoot, tan);
      for (let r = 0; r < nr; r++) {
        const k = r * nc + c;
        const geometryReach = 0.65 + softness[k] * 0.7;
        const reach = clamp(nodeSpread[k] * geometryReach * (0.5 + stretch[k] * 0.5) * stretchV[k], 0.15, 4);
        mV[k * CHT + ch] = tan[r] * gain * infl[k] * reach;
      }
    }
  }
  const cell = (i: number, j: number): CellColor => {
    const idx = [i * nc + j, i * nc + j + 1, (i + 1) * nc + j, (i + 1) * nc + j + 1]; // 00 10 01 11
    const du = sU[j + 1] - sU[j], dv = sV[i + 1] - sV[i];
    const C = new Float64Array(4 * CHT), U = new Float64Array(4 * CHT), V = new Float64Array(4 * CHT), W = [wgt[idx[0]], wgt[idx[1]], wgt[idx[2]], wgt[idx[3]]];
    for (let k = 0; k < 4; k++) for (let ch = 0; ch < CHT; ch++) { C[k * CHT + ch] = enc[idx[k] * CHT + ch]; U[k * CHT + ch] = mU[idx[k] * CHT + ch] * du; V[k * CHT + ch] = mV[idx[k] * CHT + ch] * dv; }
    const o1 = CHT, o2 = 2 * CHT, o3 = 3 * CHT;
    return {
      at(u, v, out) {
        const fu0 = (1 - u) + (h00(u) - (1 - u)) * smooth, fu1 = u + (h01(u) - u) * smooth, gu0 = smooth * h10(u), gu1 = smooth * h11(u);
        const fv0 = (1 - v) + (h00(v) - (1 - v)) * smooth, fv1 = v + (h01(v) - v) * smooth, gv0 = smooth * h10(v), gv1 = smooth * h11(v);
        const b0 = fu0 * fv0, b1 = fu1 * fv0, b2 = fu0 * fv1, b3 = fu1 * fv1;
        const tu0 = gu0 * fv0, tu1 = gu1 * fv0, tu2 = gu0 * fv1, tu3 = gu1 * fv1;
        const tv0 = fu0 * gv0, tv1 = fu1 * gv0, tv2 = fu0 * gv1, tv3 = fu1 * gv1;
        const s0 = hasWeights ? W[0] * nodeColorWeight(b0, softness[idx[0]], nodeSpread[idx[0]], profiles[falloff[idx[0]]], customFalloff[idx[0]], boundary[idx[0]], stretch[idx[0]]) : b0;
        const s1 = hasWeights ? W[1] * nodeColorWeight(b1, softness[idx[1]], nodeSpread[idx[1]], profiles[falloff[idx[1]]], customFalloff[idx[1]], boundary[idx[1]], stretch[idx[1]]) : b1;
        const s2 = hasWeights ? W[2] * nodeColorWeight(b2, softness[idx[2]], nodeSpread[idx[2]], profiles[falloff[idx[2]]], customFalloff[idx[2]], boundary[idx[2]], stretch[idx[2]]) : b2;
        const s3 = hasWeights ? W[3] * nodeColorWeight(b3, softness[idx[3]], nodeSpread[idx[3]], profiles[falloff[idx[3]]], customFalloff[idx[3]], boundary[idx[3]], stretch[idx[3]]) : b3;
        const D = s0 + s1 + s2 + s3;
        for (let ch = 0; ch < CHT; ch++) {
          const val = s0 * C[ch] + s1 * C[o1 + ch] + s2 * C[o2 + ch] + s3 * C[o3 + ch];
          const t = tu0 * U[ch] + tu1 * U[o1 + ch] + tu2 * U[o2 + ch] + tu3 * U[o3 + ch] + tv0 * V[ch] + tv1 * V[o1 + ch] + tv2 * V[o2 + ch] + tv3 * V[o3 + ch];
          out[ch] = (val + t) / D;
        }
      },
    };
  };
  const tmp: Vec3 = [0, 0, 0];
  return {
    space, nr, nc, channels: CHT, fx, fxMax, enc, cell,
    decode: e => { tmp[0] = e[0]; tmp[1] = space === 'oklch' ? Math.max(0, e[1]) : e[1]; tmp[2] = e[2]; return decodeColor(tmp, space); },
  };
}

/* ───────── grading ───────── */

export interface Grade { brightness: number; contrast: number; saturation: number; hue: number; gamma: number }
export const IDENTITY_GRADE: Readonly<Grade> = Object.freeze({ brightness: 0, contrast: 1, saturation: 1, hue: 0, gamma: 1 });
export const isIdentityGrade = (g: Partial<Grade> | undefined) => !g || ((g.brightness ?? 0) === 0 && (g.contrast ?? 1) === 1 && (g.saturation ?? 1) === 1 && (g.hue ?? 0) === 0 && (g.gamma ?? 1) === 1);
export const gradeOf = (g: NetGrade | Partial<Grade> | undefined): Grade => ({ ...IDENTITY_GRADE, ...(g ? Object.fromEntries(Object.entries(g).filter(([k, v]) => k !== 'grain' && v !== undefined)) : {}) });

/** Grades a displayable sRGB unit colour in OKLab (perceptual lightness / chroma / hue), returning a displayable colour. */
export function gradeRgb(rgb: Vec3, g: Partial<Grade>): Vec3 {
  const lab = encodeColor(rgb, 'oklab');
  let L = lab[0], a = lab[1], b = lab[2];
  L = (L - 0.5) * (g.contrast ?? 1) + 0.5 + (g.brightness ?? 0);
  const gm = g.gamma ?? 1;
  if (gm !== 1) L = Math.pow(clamp(L, 0, 1), 1 / gm);
  const s = g.saturation ?? 1;
  a *= s; b *= s;
  const hr = ((g.hue ?? 0) * Math.PI) / 180;
  if (hr !== 0) { const ca = Math.cos(hr), sa = Math.sin(hr), na = a * ca - b * sa; b = a * sa + b * ca; a = na; }
  return decodeColor([L, a, b], 'oklab');
}
