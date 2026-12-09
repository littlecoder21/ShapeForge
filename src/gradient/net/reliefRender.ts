import { grainNoise, lowFactor, makeLow, averageLow, blurImage, sampleLow, type LowRes } from './fx';
import { decodeReliefImage, makeHeightField, newSample, type HeightField } from './reliefHeight';
import { hasRelief, reliefOf, type NetMesh, type NetRelief } from './types';

/* ═══════════ Surface layer: the glass pass ═══════════
 * Runs on the finished colour picture of the mesh (after the node effects, before film grain and dither). For every pixel it asks the
 * height field how the glass stands and slopes there and then does what a pane of glass does:
 *   • refraction: the colour is looked up where the light actually comes from, displaced by the slope (so ribs and tiles show a bent,
 *     stretched copy of the colour behind them), and the three colour channels are displaced by different amounts (dispersion);
 *   • frost: the picture seen through the glass is blurred and gets a milky glow on the lit slopes, plus a sandblasted speckle;
 *   • light: facets facing the light turn bright and the ones facing away turn dark, with a glossy Blinn highlight, a rim that glows where
 *     the glass turns steeply (Fresnel) and shadow collecting in gaps and grooves.
 * Edges are anti-aliased by shading several sub-samples per pixel. All lengths follow the pitch (a % of the canvas width) and the speckle
 * follows a 1200 px canvas, so a preview and an export look the same. */

/** The surface settings resolved for one render. */
export interface ResolvedRelief {
  s: NetRelief;
  /** output size, px */
  w: number; h: number;
  /** sub-samples per pixel along each axis */
  ss: 1 | 2 | 3;
  seed: number;
  time: number;
  /** the surface is limited to the nodes that carry it */
  maskNodes: boolean;
  /** most colour lookups per sample for the rainbow fringes (a draft uses fewer) */
  taps: 3 | 5 | 7 | 9;
}

export interface ReliefOpts { time?: number; quality?: 'draft' | 'full'; ss?: 1 | 2 | 3 }

export function resolveRelief(net: NetMesh, w: number, h: number, o: ReliefOpts = {}): ResolvedRelief | null {
  if (!hasRelief(net)) return null;
  const s = reliefOf(net);
  const ss = o.ss ?? (o.quality === 'draft' ? 1 : w * h <= 1_800_000 ? 2 : 1);
  return { s, w, h, ss, seed: net.seed, time: o.time ?? 0, maskNodes: s.limit === 'nodes', taps: o.quality === 'draft' ? 5 : 9 };
}

export interface ReliefPass {
  /** Writes the straight (not premultiplied) r, g, b, alpha of output pixel (px, py) to out[0…3]. */
  shade(px: number, py: number, out: Float64Array): void;
}

/** Steepest slope (per pitch) the shading ever sees: a razor edge would otherwise throw the colour lookup across the whole canvas. */
const GMAX = 7;
const ELEV_COS = 0.74, ELEV_SIN = 0.67;
const rad = (d: number) => (d * Math.PI) / 180;

/** Premultiplied bilinear lookup in index space (the centre of pixel i is at i); the edge pixels repeat. */
function look(buf: Float32Array, w: number, h: number, x: number, y: number, out: Float64Array, o: number): void {
  x = x < 0 ? 0 : x > w - 1 ? w - 1 : x; y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
  const x0 = x | 0, y0 = y | 0, x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0, tx = x - x0, ty = y - y0;
  const p00 = (y0 * w + x0) * 4, p10 = (y0 * w + x1) * 4, p01 = (y1 * w + x0) * 4, p11 = (y1 * w + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  out[o] = buf[p00] * w00 + buf[p10] * w10 + buf[p01] * w01 + buf[p11] * w11;
  out[o + 1] = buf[p00 + 1] * w00 + buf[p10 + 1] * w10 + buf[p01 + 1] * w01 + buf[p11 + 1] * w11;
  out[o + 2] = buf[p00 + 2] * w00 + buf[p10 + 2] * w10 + buf[p01 + 2] * w01 + buf[p11 + 2] * w11;
  out[o + 3] = buf[p00 + 3] * w00 + buf[p10 + 3] * w10 + buf[p01 + 3] * w01 + buf[p11 + 3] * w11;
}

const LK = new Float64Array(16), FR = new Float64Array(4);

/** Rainbow weights for n colour lookups spread from the red end (tap 0) to the violet end (tap n-1): 3 weights (r, g, b) per tap, each
 *  channel adding up to 1 so a colourless picture is never tinted. Three taps are plain channel splits (red, green, blue). */
const SPECTRA = new Map<number, Float64Array>();
function spectrum(n: number): Float64Array {
  let w = SPECTRA.get(n);
  if (w) return w;
  w = new Float64Array(n * 3);
  if (n <= 3) { w[0] = 1; w[4] = 1; w[8] = 1; } else {
    const sum = [0, 0, 0];
    for (let i = 0; i < n; i++) {
      const l = i / (n - 1), a = (l - 0.12) / 0.3, b = (l - 0.5) / 0.24, c = (l - 0.88) / 0.3;
      w[i * 3] = Math.exp(-a * a); w[i * 3 + 1] = Math.exp(-b * b); w[i * 3 + 2] = Math.exp(-c * c);
      sum[0] += w[i * 3]; sum[1] += w[i * 3 + 1]; sum[2] += w[i * 3 + 2];
    }
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) w[i * 3 + c] /= sum[c];
  }
  SPECTRA.set(n, w);
  return w;
}

/** The most height-field samples (pixels × sub-samples) whose slopes are kept between renders. */
const CACHE_SAMPLES = 1_600_000;
interface FieldCache { key: string; h: Float32Array; gx: Float32Array; gy: Float32Array; cx: Float32Array | null; cy: Float32Array | null }
let lastField: FieldCache | null = null;

function fieldCache(R: ResolvedRelief, field: HeightField, cells: boolean): FieldCache {
  const { s, w, h, ss } = R, n = ss * ss;
  const key = [s.pattern, s.profile, s.size, s.angle, s.aspect, s.gap, s.corner, s.bevel, s.dome, s.stagger, s.warp, s.invert, (s.drift * R.time).toFixed(4), R.seed, s.imageFit,
    s.image ? `${s.image.w}x${s.image.h}:${s.image.data.length}:${s.image.data.slice(0, 40)}:${s.image.data.slice(-40)}` : '', w, h, ss].join('|');
  if (lastField && lastField.key === key) return lastField;
  const total = w * h * n, out: FieldCache = { key, h: new Float32Array(total), gx: new Float32Array(total), gy: new Float32Array(total), cx: cells ? new Float32Array(total) : null, cy: cells ? new Float32Array(total) : null };
  const S = newSample();
  for (let py = 0; py < h; py++) for (let px = 0; px < w; px++) for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
    const i = (py * w + px) * n + sy * ss + sx;
    field.at(px - 0.5 + (sx + 0.5) / ss, py - 0.5 + (sy + 0.5) / ss, S);
    out.h[i] = S.h; out.gx[i] = S.gx; out.gy[i] = S.gy;
    if (out.cx && out.cy) { out.cx[i] = S.cx; out.cy[i] = S.cy; }
  }
  lastField = out;
  return out;
}

/** Builds the pass for a finished picture. `src` is premultiplied RGBA floats, w × h; `aux` holds two bytes per pixel (film grain amount,
 *  surface amount of the nodes) and is only read when the surface is limited to nodes. */
export function createReliefPass(src: Float32Array, aux: Uint8Array | null, R: ResolvedRelief): ReliefPass {
  const { s, w, h, ss, taps } = R, P = Math.max(1, (s.size / 100) * w), n = ss * ss, inv = 1 / n;
  const field = makeHeightField({
    pattern: s.pattern, profile: s.profile, pitch: P, angle: rad(s.angle), aspect: s.aspect, gap: s.gap, corner: s.corner, bevel: s.bevel, dome: s.dome, stagger: s.stagger,
    warp: s.warp, invert: s.invert, ou: s.drift * R.time, ov: 0, seed: R.seed, w, h, imageFit: s.imageFit, image: s.pattern === 'image' && s.image ? decodeReliefImage(s.image) : null,
  });
  const depthK = 0.5 * s.depth, refrK = 0.2 * s.refraction * P, disp = 0.5 * s.dispersion, spread = disp > 0.004;
  const th = rad(s.light + s.spin * R.time), Lx = Math.sin(th) * ELEV_COS, Ly = -Math.cos(th) * ELEV_COS, Lz = ELEV_SIN;
  const hl = Math.hypot(Lx, Ly, Lz + 1), hx = Lx / hl, hy = Ly / hl, hz = (Lz + 1) / hl;
  const shin = 4 + 460 * s.gloss * s.gloss, flatSpec = Math.pow(hz, shin);
  const strength = s.strength, shade = s.shade, shine = s.shine, edge = s.edge, occ = s.occlusion, frost = s.frost, grain = s.grain;
  const limited = R.maskNodes, snap = limited && s.snap && field.cells, gscale = Math.max(1, w / 1200);

  // the blurred copy of the picture that frosted glass shows (a blur is smooth, so it is made on a shrunken copy)
  let low: LowRes | null = null;
  if (frost > 0.02) {
    const sigma = Math.max(1.2, (0.04 + 0.22 * frost) * P), k = lowFactor(sigma);
    low = makeLow(w, h, k);
    const d = low.data;
    for (let y = 0; y < h; y++) {
      const row = ((y / k) | 0) * low.w;
      for (let x = 0; x < w; x++) { const o = (row + ((x / k) | 0)) * 4, i = (y * w + x) * 4; d[o] += src[i]; d[o + 1] += src[i + 1]; d[o + 2] += src[i + 2]; d[o + 3] += src[i + 3]; }
    }
    averageLow(low, w, h);
    low.data = blurImage(low.data, low.w, low.h, 4, sigma / k);
  }

  // The height field does not depend on the colours, so while only colours, light or material change (a node drag, a light slider) the
  // slopes of the last render are reused. Only renders small enough to keep them in memory are cached.
  const cells = field.cells, samples = w * h * n, cache = samples <= CACHE_SAMPLES ? fieldCache(R, field, cells) : null;
  const S = newSample();
  return {
    shade(px, py, out) {
      const pix = py * w + px, i0 = pix * 4;
      const own = limited && aux ? aux[pix * 2 + 1] / 255 : 1;
      if (limited && !snap && own <= 0.002) { writeStraight(out, src[i0], src[i0 + 1], src[i0 + 2], src[i0 + 3]); return; }
      const nz = grain > 0 ? grainNoise(px, py, R.seed + 17, 1) * 0.45 + grainNoise(px, py, R.seed + 29, Math.max(2, 3.6 * gscale)) * 0.55 : 0;
      let ar = 0, ag = 0, ab = 0, aa = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const xs = px - 0.5 + (sx + 0.5) / ss, ys = py - 0.5 + (sy + 0.5) / ss;
        if (cache) {
          const ci = pix * n + sy * ss + sx;
          S.h = cache.h[ci]; S.gx = cache.gx[ci]; S.gy = cache.gy[ci];
          if (cells) { S.cx = cache.cx![ci]; S.cy = cache.cy![ci]; }
        } else field.at(xs, ys, S);
        let amt = strength;
        if (limited) {
          let m = own;
          if (snap && aux) { const cx = Math.min(w - 1, Math.max(0, Math.round(S.cx))), cy = Math.min(h - 1, Math.max(0, Math.round(S.cy))); m = aux[(cy * w + cx) * 2 + 1] / 255; }
          amt *= m;
        }
        if (amt <= 1e-4) { ar += src[i0]; ag += src[i0 + 1]; ab += src[i0 + 2]; aa += src[i0 + 3]; continue; }
        let gx = S.gx, gy = S.gy;
        const gm = Math.hypot(gx, gy);
        if (gm > GMAX) { const k = GMAX / gm; gx *= k; gy *= k; }
        // refraction: where the light behind the glass comes from
        const rk = refrK * amt, ox = -gx * rk, oy = -gy * rk;
        let r: number, g: number, b: number, a: number;
        if (spread) {
          // the more the colours are pulled apart, the more lookups it takes to make a smooth rainbow of them
          const span = Math.hypot(ox, oy) * disp * 2, want = span < 3.5 ? 3 : span < 10 ? 5 : span < 22 ? 7 : 9, nt = want > taps ? taps : want, wt = spectrum(nt), mid = (nt - 1) >> 1;
          r = 0; g = 0; b = 0; a = 0;
          for (let t = 0; t < nt; t++) {
            const kk = 1 + disp * ((2 * t) / (nt - 1) - 1);
            look(src, w, h, xs + ox * kk, ys + oy * kk, LK, 0);
            r += LK[0] * wt[t * 3]; g += LK[1] * wt[t * 3 + 1]; b += LK[2] * wt[t * 3 + 2];
            if (t === mid) a = LK[3];
          }
        } else { look(src, w, h, xs + ox, ys + oy, LK, 0); r = LK[0]; g = LK[1]; b = LK[2]; a = LK[3]; }
        if (low) {
          sampleLow(low, xs + ox, ys + oy, FR);
          const fb = Math.min(1, frost * 0.85 * amt);
          r += (FR[0] - r) * fb; g += (FR[1] - g) * fb; b += (FR[2] - b) * fb; a += (FR[3] - a) * fb;
        }
        // light on the facets
        const sxn = gx * depthK * amt, syn = gy * depthK * amt, il = 1 / Math.sqrt(sxn * sxn + syn * syn + 1);
        const nx = -sxn * il, ny = -syn * il, nzv = il;
        const ndl = nx * Lx + ny * Ly + nzv * Lz, dif = ndl - Lz;
        let lit = 1 + shade * (dif < 0 ? 0.85 : 1.5) * dif; lit = lit < 0.3 ? 0.3 : lit > 2 ? 2 : lit;
        const gapW = Math.pow(1 - S.h, 2.2) * (amt > 1 ? 1 : amt), ao = occ > 0 ? 1 - 0.62 * occ * gapW : 1, veil = occ < 0 ? -occ * 0.6 * gapW : 0;
        const nh = nx * hx + ny * hy + nzv * hz, spec = nh > 0 ? Math.max(0, Math.pow(nh, shin) - flatSpec) * shine * 1.7 : 0;
        const facing = Math.max(0, (nx * Lx + ny * Ly) / ELEV_COS), rim = Math.pow(1 - nzv, 1.5) * edge * 2.4 * (0.4 + 0.6 * facing);
        const milk = frost * 0.5 * Math.max(0, dif);
        const sparkle = grain * amt * nz;
        const tone = 1 + sparkle * (0.1 + 0.2 * Math.max(0, dif + 0.2));
        r *= lit * ao * tone; g *= lit * ao * tone; b *= lit * ao * tone;
        const add = spec + rim + milk * 0.6 + veil + (grain > 0 && nz > 0.55 ? sparkle * 0.3 * Math.max(0, dif + 0.15) : 0);
        if (add > 0) {
          // the added light carries a little of the colour it falls on, so a rim on red glass is a pale pink and not a grey-white line
          const t = add > 1 ? 1 : add, e = a + (1 - a) * t, mx = Math.max(r, g, b, 0.2 * a), k = 0.38 / mx;
          r += t * (e * (0.62 + r * k) - r); g += t * (e * (0.62 + g * k) - g); b += t * (e * (0.62 + b * k) - b); a = e;
        }
        ar += r; ag += g; ab += b; aa += a;
      }
      writeStraight(out, ar * inv, ag * inv, ab * inv, aa * inv);
    },
  };
}

function writeStraight(out: Float64Array, r: number, g: number, b: number, a: number): void {
  if (a > 1e-5) { const k = 1 / a; out[0] = Math.min(1, r * k); out[1] = Math.min(1, g * k); out[2] = Math.min(1, b * k); } else { out[0] = 0; out[1] = 0; out[2] = 0; }
  out[3] = a > 1 ? 1 : a;
}
