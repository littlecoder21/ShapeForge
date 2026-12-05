import { clamp01, decodeColor, ditherAt, encodeColor, hexToUnit, linearToOklab, oklabToLinear, srgbToLinear, linearToSrgb, type Vec3 } from './colorScience';
import { fbm, hash2, rng } from './fieldNoise';
import { meshBoundaryKey, normalizeMeshField, type MeshBoundarySettings, type MeshFalloff, type MeshFieldSettings } from './meshFieldSettings';
import type { GradientLayer } from './model';

export interface MeshLayerRaster { w: number; h: number; data: Uint8ClampedArray; key: string }

/** A bounded-resolution mesh image for halftone layers that sample another mesh for dot colour. */
export function rasterizeMeshLayer(layer: GradientLayer, width: number, height: number, edge = 192): MeshLayerRaster {
  const scale = Math.min(1, edge / Math.max(width, height, 1));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  const key = `${layer.id}:${JSON.stringify([layer.mesh, layer.opacity, layer.transform, layer.effects, layer.mask])}`;
  if (layer.mesh.field.enabled) {
    const points = layer.mesh.points.map(point => ({
      id: point.id, x: point.x, y: point.y, color: point.color, alpha: point.alpha, size: point.size,
      core: point.core, strength: point.strength, aspect: point.aspect, angle: point.angle,
      falloff: point.falloff, localSharpness: point.localSharpness, localSoftness: point.localSoftness,
      innerRetention: point.innerRetention, falloffPower: point.falloffPower, transform: point.transform,
    }));
    const data = renderMeshField({ points, base: layer.mesh.base || undefined, seed: layer.mesh.seed }, layer.mesh.field, w, h, { aspect: width / Math.max(1, height) });
    if (layer.opacity < 1) for (let i = 3; i < data.length; i += 4) data[i] *= layer.opacity;
    return { w, h, data, key };
  }

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not create a mesh sampling canvas');
  if (layer.mesh.base) { ctx.fillStyle = layer.mesh.base; ctx.fillRect(0, 0, w, h); }
  ctx.globalCompositeOperation = 'screen';
  [...layer.mesh.points].reverse().forEach(point => {
    const radius = Math.max(0.01, (point.size / 100) * w), mid = 25 + (point.core ?? layer.mesh.core) * 0.5;
    const transform = { x: 0, y: 0, scale: 1, rotate: 0, ...(point.transform ?? {}) };
    const rgb = /^#([0-9a-f]{6})$/i.exec(point.color)?.[1] ?? '000000';
    const color = (alpha: number) => `rgba(${parseInt(rgb.slice(0, 2), 16)},${parseInt(rgb.slice(2, 4), 16)},${parseInt(rgb.slice(4, 6), 16)},${alpha})`;
    ctx.save();
    ctx.translate(((point.x + (transform.x ?? 0)) / 100) * w, ((point.y + (transform.y ?? 0)) / 100) * h);
    ctx.rotate(((transform.rotate ?? 0) * Math.PI) / 180);
    ctx.scale(transform.scale ?? 1, transform.scale ?? 1);
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, color(point.alpha));
    gradient.addColorStop(mid / 100, color(point.alpha * (1 - mid / 100)));
    gradient.addColorStop(1, color(0));
    ctx.fillStyle = gradient;
    ctx.fillRect(-radius * 3, -radius * 3, radius * 6, radius * 6);
    ctx.restore();
  });
  const data = ctx.getImageData(0, 0, w, h).data;
  if (layer.opacity < 1) for (let i = 3; i < data.length; i += 4) data[i] *= layer.opacity;
  return { w, h, data, key };
}

/* Smooth mesh colour field renderer (CPU reference). One pure function evaluates the field at any (u, v); the CPU fallback,
 * the unit tests and the GPU shader all implement exactly this maths. Cost is points × pixels, so CPU previews render at a reduced
 * size and are scaled up smoothly (the field is smooth by construction).
 *
 * Each pixel blends all point colours with kernel weights w_i = exp(logit_i − max logit). Working with logits and subtracting the
 * maximum keeps the blend defined everywhere (no underflow gaps far from every point) and keeps it differentiable, so there are no
 * visible cell boundaries or hard circles unless the "Soft cells" method with high sharpness asks for them. */

export interface MeshFieldPointInput {
  id?: string;
  x: number; y: number; color: string; alpha: number;
  /** radius, % of canvas width (same unit as MeshPoint.size) */
  size: number;
  core?: number;
  strength?: number; aspect?: number; angle?: number;
  falloff?: MeshFalloff; localSharpness?: number; localSoftness?: number; innerRetention?: number; falloffPower?: number;
  transform?: { x?: number; y?: number; scale?: number };
}
export interface MeshFieldInput { points: readonly MeshFieldPointInput[]; base?: string; core?: number; seed?: number }

export interface PreparedMeshField {
  n: number;
  settings: MeshFieldSettings;
  ids: string[];
  falloffs: (MeshFalloff | undefined)[];
  aspect: number;
  /** canvas height in width units */
  H: number;
  time: number;
  seed: number;
  base: Vec3 | null;
  cx: Float64Array; cy: Float64Array; cs: Float64Array; sn: Float64Array; ix: Float64Array; iy: Float64Array;
  offsetX: Float64Array; offsetY: Float64Array;
  lnS: Float64Array; plateau: Float64Array; alpha: Float64Array;
  sharpness: Float64Array; softness: Float64Array; falloffPower: Float64Array;
  e0: Float64Array; e1: Float64Array; e2: Float64Array;
  boundaryMatrix: (MeshBoundarySettings | undefined)[];
  conf: Float64Array;
  lw: Float64Array;
  warpAmt: number;
  phase: number[];
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function prepareMeshField(input: MeshFieldInput, raw: Partial<MeshFieldSettings> | undefined, aspect: number, time = 0): PreparedMeshField {
  const settings = normalizeMeshField(raw);
  const pts = input.points.slice(0, 128), n = pts.length, H = 1 / Math.max(0.05, aspect);
  const ids = pts.map((pt, i) => pt.id ?? String(i));
  const f64 = () => new Float64Array(n);
  const p: PreparedMeshField = {
    n, settings, ids, falloffs: pts.map(pt => pt.falloff), aspect, H, time, seed: input.seed ?? 7,
    base: input.base ? hexToUnit(input.base) : null,
    cx: f64(), cy: f64(), cs: f64(), sn: f64(), ix: f64(), iy: f64(), offsetX: f64(), offsetY: f64(), lnS: f64(), plateau: f64(), alpha: f64(), e0: f64(), e1: f64(), e2: f64(), conf: f64(), lw: f64(),
    sharpness: f64(), softness: f64(), falloffPower: f64(),
    boundaryMatrix: new Array(n * n),
    warpAmt: settings.warp * 0.13, phase: [],
  };
  const r = rng((input.seed ?? 7) * 977 + 5);
  p.phase = Array.from({ length: 6 }, () => r());
  const meshCore = input.core ?? 40;
  pts.forEach((pt, i) => {
    const t = pt.transform ?? {};
    p.offsetX[i] = t.x ?? 0; p.offsetY[i] = t.y ?? 0;
    p.cx[i] = (pt.x + (t.x ?? 0)) / 100;
    p.cy[i] = ((pt.y + (t.y ?? 0)) / 100) * H;
    const radius = Math.max(0.01, (pt.size * (t.scale ?? 1)) / 100) * settings.spread;
    const stretch = Math.sqrt(Math.min(4, Math.max(0.25, pt.aspect ?? 1)));
    const angle = ((pt.angle ?? 0) * Math.PI) / 180;
    p.cs[i] = Math.cos(angle); p.sn[i] = Math.sin(angle);
    p.ix[i] = 1 / (radius * stretch); p.iy[i] = stretch / radius;
    p.lnS[i] = Math.log(Math.max(1e-4, pt.strength ?? 1));
    p.plateau[i] = (Math.min(100, Math.max(0, pt.innerRetention ?? pt.core ?? meshCore)) / 100) * 0.3;
    p.sharpness[i] = pt.localSharpness === undefined ? settings.sharpness : Math.min(1, Math.max(0, pt.localSharpness));
    p.softness[i] = Math.min(1, Math.max(0, pt.localSoftness ?? 0));
    p.falloffPower[i] = Math.min(6, Math.max(0.25, pt.falloffPower ?? 2));
    p.alpha[i] = clamp01(pt.alpha);
    const e = encodeColor(hexToUnit(pt.color), settings.space);
    p.e0[i] = e[0]; p.e1[i] = e[1]; p.e2[i] = e[2];
    // OKLCH: greys have no meaningful hue, so they must not drag the blended hue around
    p.conf[i] = settings.space === 'oklch' ? e[1] / (e[1] + 0.03) : 1;
  });
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const boundary = settings.boundaryOverrides[meshBoundaryKey(ids[i], ids[j])];
    p.boundaryMatrix[i * n + j] = boundary;
    p.boundaryMatrix[j * n + i] = boundary;
  }
  return p;
}

function falloffWeight(falloff: MeshFalloff, t: number, power: number): number {
  const x = Math.min(1, Math.max(0, t));
  switch (falloff) {
    case 'smoothstep': return 1 - x * x * (3 - 2 * x);
    case 'smootherstep': return 1 - x * x * x * (x * (x * 6 - 15) + 10);
    case 'exponential': return Math.exp(-5 * x);
    case 'power': return Math.pow(1 - x, 2);
    case 'custom': return Math.pow(1 - x, power);
    default: return Math.exp(-4.5 * x * x);
  }
}

/** Kernel logit (log of the unnormalised weight) for one point at normalised squared distance q2. */
function logit(f: PreparedMeshField, i: number, q2: number): number {
  const sharp = f.sharpness[i];
  if (f.falloffs[i]) {
    const radius = Math.sqrt(q2);
    const t = Math.max(0, (radius - f.plateau[i]) / Math.max(1e-4, 1 - f.plateau[i]));
    return f.lnS[i] + Math.log(falloffWeight(f.falloffs[i]!, t, f.falloffPower[i]) + 2e-8);
  }
  switch (f.settings.method) {
    // The constants below are calibrated so that at the default sharpness every point's own colour stays clearly visible at its
    // centre while neighbouring colours still blend smoothly (too wide a kernel averages everything into a muddy diagonal).
    case 'idw': return f.lnS[i] - 0.5 * mix(1.6, 4.2, sharp) * Math.log(q2 + 0.03);
    case 'imq': { const e = mix(2.5, 9, sharp); return f.lnS[i] - Math.log(1 + e * e * q2); }
    case 'wendland': {
      const q = Math.sqrt(q2) / mix(2, 0.9, sharp);
      const w = q < 1 ? (1 - q) ** 4 * (4 * q + 1) : 0;
      return f.lnS[i] + Math.log(w + 2e-4 / (1 + q2));
    }
    case 'cells': return f.lnS[i] - q2 / (1.0 * 0.03 ** sharp);
    default: { // gaussian with a flat core: the point holds its colour out to `plateau` before it starts to fall away
      const e = Math.max(0, Math.sqrt(q2) - f.plateau[i]);
      return f.lnS[i] - mix(2.5, 16, sharp) * e * e;
    }
  }
}

const TAU = Math.PI * 2;
function shapeBoundary(t: number, falloff: MeshFalloff, softness: number): number {
  const x = clamp01(t);
  if (softness <= 0) return x;
  let shaped = x;
  switch (falloff) {
    case 'gaussian': {
      const z = x - 0.5;
      shaped = 0.5 + Math.sign(z) * (1 - Math.exp(-8 * Math.abs(z))) / (2 * (1 - Math.exp(-4)));
      break;
    }
    case 'smoothstep': shaped = x * x * (3 - 2 * x); break;
    case 'smootherstep': shaped = x * x * x * (x * (x * 6 - 15) + 10); break;
    case 'exponential': shaped = (Math.exp(5 * x) - 1) / (Math.exp(5) - 1); break;
    case 'power': shaped = (x * x) / (x * x + (1 - x) * (1 - x) + 1e-12); break;
    case 'custom': shaped = (x ** 2.4) / (x ** 2.4 + (1 - x) ** 2.4 + 1e-12); break;
  }
  return mix(x, shaped, softness);
}

function deformBoundary(f: PreparedMeshField, u: number, v: number, amount: number): number {
  if (amount <= 0) return 0;
  if (f.settings.edge === 'wrap') {
    const phase = f.time * f.settings.flow * 0.15 * TAU;
    return (Math.sin(TAU * (2 * u + 3 * v) + phase) + Math.sin(TAU * (5 * u - 2 * v) - phase * 0.7)) * amount * 0.7;
  }
  return fbm(u * f.settings.warpScale + f.seed * 0.01, v * f.settings.warpScale - f.time * f.settings.flow * 0.05, f.seed + 41, 3) * amount * 1.4;
}

/** Evaluates the field at canvas coordinates u, v (0…1, v down). Writes straight-alpha sRGB r, g, b, a (0…1) into `out`. */
export function sampleMeshField(f: PreparedMeshField, u: number, v: number, out: ArrayLike<number> & { [i: number]: number }): void {
  const s = f.settings, n = f.n;
  if (!n) { out[0] = out[1] = out[2] = 0; out[3] = 0; return; }
  let X = u, Y = v * f.H;
  if (f.warpAmt > 0) {
    const t = f.time * s.flow * 0.15, A = f.warpAmt;
    if (s.edge === 'wrap') { // periodic sinusoid warp: still tiles seamlessly
      const m = Math.max(1, Math.round(s.warpScale / 1.5)), p = f.phase, ph = t * TAU;
      X += A * (Math.sin(TAU * (m * u + 2 * v + p[0]) + ph) + 0.5 * Math.sin(TAU * (2 * m * u - v + p[1]) - ph * 1.3));
      Y += A * (Math.sin(TAU * (2 * u + m * v + p[2]) - ph) + 0.5 * Math.sin(TAU * (-u + 3 * m * v + p[3]) + ph * 0.8));
    } else {
      const k = s.warpScale, qx = fbm(X * k + t, Y * k, f.seed, 2), qy = fbm(X * k + 5.2, Y * k + 1.3 - t, f.seed + 7, 2);
      X += fbm(X * k + 3 * qx + 1.7, Y * k + 3 * qy + 9.2, f.seed + 13, 2) * A * 2.2;
      Y += fbm(X * k + 3 * qx + 8.3, Y * k + 3 * qy + 2.8, f.seed + 19, 2) * A * 2.2;
    }
  }
  const wrap = s.edge === 'wrap', lw = f.lw;
  let max = -Infinity, first = -1, second = -1;
  for (let i = 0; i < n; i++) {
    let dx = X - f.cx[i], dy = Y - f.cy[i];
    if (wrap) { dx -= Math.round(dx); dy -= Math.round(dy / f.H) * f.H; }
    const rx = (dx * f.cs[i] + dy * f.sn[i]) * f.ix[i], ry = (dy * f.cs[i] - dx * f.sn[i]) * f.iy[i];
    const l = logit(f, i, rx * rx + ry * ry);
    lw[i] = l;
    if (l > max) { second = first; first = i; max = l; }
    else if (second < 0 || l > lw[second]) second = i;
  }
  if (first >= 0 && second >= 0) {
    const boundary = f.boundaryMatrix[first * n + second];
    const softness = boundary?.softness ?? (boundary ? 0.5 : (f.softness[first] + f.softness[second]) * 0.5);
    if (boundary || (s.automaticBoundaries && (softness > 0 || s.blendStrength !== 1))) {
      const width = boundary?.width ?? 1;
      const contrast = (boundary?.contrast ?? 1) * s.blendStrength;
      const deformation = deformBoundary(f, u, v, boundary?.deformation ?? 0);
      const bias = (boundary?.bias ?? 0) * 2;
      const delta = (lw[first] - lw[second] + bias + deformation) * contrast / width;
      const t = 1 / (1 + Math.exp(-Math.max(-40, Math.min(40, delta))));
      const shaped = shapeBoundary(t, boundary?.falloff ?? s.defaultFalloff, softness);
      const pairMax = Math.max(lw[first], lw[second]);
      const pairLogSum = pairMax + Math.log(Math.exp(lw[first] - pairMax) + Math.exp(lw[second] - pairMax));
      lw[first] = pairLogSum + Math.log(Math.max(1e-12, shaped));
      lw[second] = pairLogSum + Math.log(Math.max(1e-12, 1 - shaped));
    }
  }
  let sum = 0, a0 = 0, a1 = 0, a2 = 0, alpha = 0, raw = 0;
  const lch = s.space === 'oklch', fade = s.edge === 'fade';
  for (let i = 0; i < n; i++) {
    const w = Math.exp(lw[i] - max);
    sum += w; alpha += w * f.alpha[i];
    if (fade) raw += Math.exp(lw[i]) * f.alpha[i];
    if (lch) { const c = f.conf[i]; a0 += w * f.e0[i]; a1 += w * f.e1[i]; a2 += w * c * Math.cos(f.e2[i]); /* a2 = Σ w·conf·cos h */ lw[i] = w * c * Math.sin(f.e2[i]); }
    else { a0 += w * f.e0[i]; a1 += w * f.e1[i]; a2 += w * f.e2[i]; }
  }
  const inv = 1 / Math.max(sum, 1e-30);
  let rgb: Vec3;
  if (lch) {
    let hy = 0;
    for (let i = 0; i < n; i++) hy += lw[i];
    rgb = decodeColor([a0 * inv, a1 * inv, Math.atan2(hy * inv, a2 * inv)], 'oklch');
  } else rgb = decodeColor([a0 * inv, a1 * inv, a2 * inv], s.space);
  if (s.saturation !== 1 || s.contrast !== 1) rgb = grade(rgb, s.saturation, s.contrast);
  let a = clamp01(alpha * inv);
  if (fade) a *= 1 - Math.exp(-3 * raw);
  if (f.base) {
    out[0] = rgb[0] * a + f.base[0] * (1 - a); out[1] = rgb[1] * a + f.base[1] * (1 - a); out[2] = rgb[2] * a + f.base[2] * (1 - a); out[3] = 1;
  } else { out[0] = rgb[0]; out[1] = rgb[1]; out[2] = rgb[2]; out[3] = a; }
}

/** Saturation and contrast in OKLab (chroma scale, lightness pivot at 0.5), so grading does not shift hue. */
function grade(rgb: Vec3, saturation: number, contrast: number): Vec3 {
  const lab = linearToOklab(srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2]));
  const L = Math.min(1, Math.max(0, 0.5 + (lab[0] - 0.5) * contrast));
  let lin = oklabToLinear(L, lab[1] * saturation, lab[2] * saturation);
  if (lin.some(c => c < -1e-4 || c > 1.0001)) lin = oklabToLinear(L, lab[1] * saturation * 0.7, lab[2] * saturation * 0.7);
  return [clamp01(linearToSrgb(lin[0])), clamp01(linearToSrgb(lin[1])), clamp01(linearToSrgb(lin[2]))];
}

export interface RenderMeshFieldOptions { time?: number; aspect?: number; seed?: number }

/** Renders an already prepared field to straight-alpha RGBA bytes. Grain and dither are applied per output pixel. */
export function renderPreparedMeshField(f: PreparedMeshField, width: number, height: number): Uint8ClampedArray {
  const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
  const data = new Uint8ClampedArray(w * h * 4), px = new Float32Array(4), grain = f.settings.grain, seed = f.seed | 0;
  for (let y = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      sampleMeshField(f, (x + 0.5) / w, v, px);
      const g = ditherAt(x, y) / 255 + (grain > 0 ? (hash2(x, y, seed) - 0.5) * grain * 0.1 : 0), o = (y * w + x) * 4;
      data[o] = (px[0] + g) * 255 + 0.5; data[o + 1] = (px[1] + g) * 255 + 0.5; data[o + 2] = (px[2] + g) * 255 + 0.5; data[o + 3] = px[3] * 255 + 0.5;
    }
  }
  return data;
}

/** Renders the field to straight-alpha RGBA bytes. */
export function renderMeshField(input: MeshFieldInput, settings: Partial<MeshFieldSettings> | undefined, width: number, height: number, opts: RenderMeshFieldOptions = {}): Uint8ClampedArray {
  const w = Math.max(1, Math.round(width)), h = Math.max(1, Math.round(height));
  const field = prepareMeshField(input, settings, opts.aspect ?? w / h, opts.time ?? 0);
  if (opts.seed !== undefined) field.seed = opts.seed;
  return renderPreparedMeshField(field, w, h);
}
