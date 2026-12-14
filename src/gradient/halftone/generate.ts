import { resolveAnimation } from './animation';
import { createFieldEvaluator, evalModulation, newFieldResult, newModResult, type FieldEvaluator } from './fields';
import { composePoints, composeSources, withInfill } from './compose';
import { createDensityEngine } from './density';
import { createGate } from './masks';
import { buildRampLut, clamp, DEG, evalCurve, fbm, fract, hash1, hexToRgb, isIdentityCurve, lerp, luminance, rotateHue, smoothstep, TAU } from './math';
import { PATTERN_INFO, type PointSet } from './patterns';
import { createRegionField, neutralRegion } from './regions';
import { createWarp } from './warp';
import { createSampler, rasterVersion, type Sampler, type SourceRaster } from './sources';
import { dataFingerprint } from './sourceProc';
import type { HalftoneDoc, HalftoneLayer, HTBlend, InkConfig, PatternConfig, Route, ShapeType, ToneConfig } from './types';

/* ═══════════ Generator ═══════════
 * Turns configuration into geometry: for every ink, a typed-array "element set" (position, size, rotation, opacity,
 * morph, shape, colour …). It draws nothing. The canvas and SVG renderers consume exactly this data, so a preview, a PNG
 * and an SVG of the same configuration are the same picture.
 *
 * Dot size is geometry: `size` is the shape's width in px. It is derived from the tone with an area-preserving curve
 * (radius ∝ √tone) and is clamped to the local spacing unless overlap is allowed. Opacity is never used to fake size.
 */

export interface ElementSet {
  n: number;
  x: Float32Array; y: Float32Array;
  /** shape width in px (the shape's width / height multipliers scale it per axis) */
  size: Float32Array;
  rot: Float32Array; opacity: Float32Array; morph: Float32Array;
  /** index into InkGeometry.shapes */
  shape: Uint8Array;
  /** stable random 0…1 per element (organic variants, deformation) */
  rand: Float32Array;
  /** deformation: a multiplier (1 = as configured) when deform items exist, otherwise an organic-distortion amount */
  def: Float32Array;
  /** local flow / pattern direction in radians */
  flow: Float32Array;
  /** per-element colour (r,g,b), or null when the whole ink is one colour */
  rgb: Uint8Array | null;
  /** directional scaling: multiplier of the shape's width along its own x axis (1 = none), or null when no element is stretched */
  stretch: Float32Array | null;
}
export interface InkGeometry {
  ink: InkConfig; color: string; blend: HTBlend; opacity: number;
  /** registration offset in px applied when drawing this ink */
  dx: number; dy: number;
  /** base shapes (index 0) followed by variation shapes */
  shapes: ShapeType[];
  morphTarget: ShapeType;
  elements: ElementSet;
}
export interface LayerGeometry {
  id: string; name: string; W: number; H: number;
  layer: HalftoneLayer;
  opacity: number; blend: HTBlend;
  inks: InkGeometry[];
  count: number; capped: boolean; inflate: number;
  /** print effects, px */
  bleed: number; spread: number; overprint: boolean; printMode: 'print' | 'artistic';
  warnings: string[];
  /** generated at reduced quality (draft budget) */
  draft: boolean;
}

export interface TrailPathPoint { x: number; y: number; age: number }
export interface GenerateOptions { W: number; H: number; time: number; pointer: { x: number; y: number }; draft?: boolean; interactive?: boolean; sourceRaster?: SourceRaster; sourceKey?: string; trailPath?: TrailPathPoint[]; trailKey?: number }

/* ───────────── tone mapping ───────────── */

export interface InkAdjust { contrast: number; gamma: number; threshold: number; curve: InkConfig['curve'] }

/** The tonal mapping pipeline: levels → midpoint → brightness → contrast → gamma → smoothness → quantize → threshold → curve → invert → clamp. */
export function mapTone(input: number, T: ToneConfig, extra?: InkAdjust): number {
  let v = clamp(input);
  if (T.levelsLo > 0 || T.levelsHi < 1) v = clamp((v - T.levelsLo) / Math.max(1e-3, T.levelsHi - T.levelsLo));
  if (T.midpoint !== 0.5) v = Math.pow(v, Math.log(0.5) / Math.log(clamp(T.midpoint, 0.02, 0.98)));
  if (T.brightness) v = clamp(v + T.brightness);
  if (T.contrast) v = clamp((v - 0.5) * Math.tan(((T.contrast + 1) * Math.PI) / 4) + 0.5);
  if (T.gamma !== 1) v = Math.pow(v, 1 / T.gamma);
  if (T.smoothness > 0) v = lerp(v, v * v * (3 - 2 * v), T.smoothness);
  if (T.quantize >= 2) v = Math.min(T.quantize - 1, Math.floor(v * T.quantize)) / (T.quantize - 1);
  if (T.thresholdOn) v = smoothstep(T.threshold - T.thresholdSoft, T.threshold + T.thresholdSoft, v);
  if (!isIdentityCurve(T.curve)) v = evalCurve(T.curve, v);
  if (T.invert) v = 1 - v;
  v = clamp(v, T.clampMin, T.clampMax);
  if (extra) {
    if (extra.contrast) v = clamp((v - 0.5) * Math.tan(((extra.contrast + 1) * Math.PI) / 4) + 0.5);
    if (extra.gamma !== 1) v = Math.pow(v, 1 / extra.gamma);
    if (extra.threshold > 0) v = smoothstep(extra.threshold - 0.03, extra.threshold + 0.03, v);
    if (!isIdentityCurve(extra.curve)) v = evalCurve(extra.curve, v);
  }
  return v;
}

/** An ink's raw coverage (0…1) from a source colour (r, g, b 0…255, a 0…1). CMYK uses black-generation (K = 1 − max). */
export function channelValue(ink: Pick<InkConfig, 'channel' | 'weights'>, r: number, g: number, b: number, a: number): number {
  const R = r / 255, G = g / 255, B = b / 255;
  const k = 1 - Math.max(R, G, B), den = 1 - k;
  switch (ink.channel) {
    case 'darkness': return (1 - luminance(r, g, b)) * a;
    case 'luma': return luminance(r, g, b) * a;
    case 'alpha': return a;
    case 'cyan': return (den > 1e-6 ? (1 - R - k) / den : 0) * a;
    case 'magenta': return (den > 1e-6 ? (1 - G - k) / den : 0) * a;
    case 'yellow': return (den > 1e-6 ? (1 - B - k) / den : 0) * a;
    case 'black': return k * a;
    case 'red': return R * a;
    case 'green': return G * a;
    case 'blue': return B * a;
    case 'saturation': { const mx = Math.max(R, G, B), mn = Math.min(R, G, B); return (mx > 0 ? (mx - mn) / mx : 0) * a; }
    case 'custom': return clamp(ink.weights[0] * R + ink.weights[1] * G + ink.weights[2] * B) * a;
  }
}

const tri = (t: number) => { const f = fract(t); return f < 0.5 ? f * 2 : 2 - f * 2; };
/** turn angle `a` toward `b` by t along the shorter way round */
const lerpAngle = (a: number, b: number, t: number) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU; return a + d * t; };

/* ───────────── point-set cache: the layout stage ─────────────
 * Where the dots go depends on the pattern, the warp, the composition and — only for tone-following patterns — the source.
 * It does NOT depend on colour, shape, size, mapping curves, density control or pointer. Caching this stage means those edits
 * (the vast majority while designing) never rebuild the layout. The key lists everything the layout reads; a dependency
 * that is irrelevant for a given pattern is left out only when the code that reads it is provably not reached. */
const pointCache = new Map<string, PointSet>();
const POINT_CACHE_LIMIT = 12;
/** how often the layout stage was rebuilt vs reused (read by the tests, and handy when tuning performance) */
export const pointCacheStats = { builds: 0, hits: 0 };
function stableJson(v: unknown): string { return JSON.stringify(v, (k, x) => (k === 'imageData' ? (typeof x === 'string' ? dataFingerprint(x) : 0) : x)); }

/* ───────────── per-layer generation ───────────── */

export function generateLayer(source: HalftoneLayer, doc: Pick<HalftoneDoc, 'seed'>, opts: GenerateOptions): LayerGeometry {
  const { W, H, time } = opts;
  const { layer, extras } = resolveAnimation(source, time);
  const warnings: string[] = [];
  const adv = layer.advanced, tone = layer.mapping.tone, sizeCfg = layer.mapping.size, shape = layer.shape, color = layer.color;
  const baseSeed = layer.seed + doc.seed * 31;
  const minSide = Math.min(W, H), diag = Math.hypot(W, H);
  const printing = color.printMode === 'print';
  const misalign = printing ? Math.max(color.misalign, 0.5) : color.misalign;
  const gain = printing ? Math.max(color.gain, 0.06) : color.gain;
  const bleed = printing ? Math.max(color.bleed, 0.3) : color.bleed;
  const draftMode = !!opts.draft && adv.adaptiveQuality;      // adaptive quality: only layers that opted in drop to the draft budget while editing
  const budget = Math.max(500, Math.floor(Math.min(adv.maxElements, opts.interactive ? 4000 : adv.maxElements) * (draftMode ? 0.4 : 1)));

  const fieldEval: FieldEvaluator = createFieldEvaluator(layer.fields, W, H, time);
  const layerSampler = createSampler(layer.mapping.source, W, H, { scrollX: extras.scrollX, scrollY: extras.scrollY, raster: opts.sourceRaster });
  const maskCfg = layer.mapping.mask;
  const routes = layer.mapping.routes.filter(r => r.enabled);
  const maskNeeded = maskCfg.enabled || sizeCfg.mode === 'mask' || routes.some(r => r.source === 'mask');
  const maskSampler = maskNeeded ? createSampler(maskCfg.source, W, H) : null;
  const gradLut = buildRampLut(color.gradientInk);
  const palette = color.palette.map(hexToRgb);
  const mods = layer.modulation.filter(m => m.enabled);
  const modsOn = mods.length > 0;
  const fr = newFieldResult(), mr = newModResult(), col = new Float32Array(4), tmpCol = new Float32Array(4);
  const ox0 = (layer.pattern.originX / 100) * W, oy0 = (layer.pattern.originY / 100) * H;
  const originR = Math.max(1, Math.hypot(Math.max(ox0, W - ox0), Math.max(oy0, H - oy0)));
  const implicitDeform = !shape.deform.some(d => d.enabled);
  const dynDensity = layer.fields.some(f => f.enabled && f.targets.density) || mods.some(m => m.target === 'density') || routes.some(r => r.target === 'density' || r.target === 'visibility');
  const pointerX = (opts.pointer.x / 100) * W, pointerY = (opts.pointer.y / 100) * H;
  const pointerEffect = layer.pointerEffect;
  const sizeAng = sizeCfg.angle * DEG, sca = Math.cos(sizeAng), ssa = Math.sin(sizeAng), sLen = Math.abs(W * sca) + Math.abs(H * ssa) || 1;
  const edgeOn = sizeCfg.edgeSensitivity > 0 || sizeCfg.mode === 'contrast';
  const unitIsCell = sizeCfg.unit === 'cell';
  const maxExtent = Math.max(shape.width, shape.height, 0.05);
  const maxDisp = adv.maxDisplace;
  // routes that act BEFORE the source is read (they move or scale what is about to be sampled) vs. the rest
  const moveRoutes = routes.filter(r => r.target === 'position' || r.target === 'spacing');
  const fieldRoutes = routes.filter(r => r.target === 'fieldStrength');
  const otherRoutes = routes.filter(r => r.target !== 'position' && r.target !== 'spacing' && r.target !== 'fieldStrength');
  const modTargets = new Set(['size', 'spacing', 'rotation', 'position', 'orbit', 'opacity', 'shape', 'color', 'density', 'deformation']);

  // ── upgrade stages: regions (per-position overrides), the warp stack, shape behaviour ──
  const regionField = createRegionField(layer.regions, W, H);
  const rv = neutralRegion(), rvWarp = neutralRegion();
  const warpStrength = regionField?.touches.warp ? (x: number, y: number) => { regionField.at(x, y, rvWarp); return rvWarp.warpInfluence; } : null;
  const warp = createWarp(layer.warp, layer.fields, W, H, time, { strengthAt: warpStrength });
  const composeSrcs = composeSources(layer.compose, layer.regions);
  const includeBase = layer.compose.enabled ? layer.compose.includeBase || composeSrcs.length === 0 : true;
  const beh = shape.behavior;
  const behGate = createGate(beh.influence, W, H);
  const behOn = beh.align !== 'none' || beh.stretchEnabled || beh.spatialAmount > 0 || beh.irregularity > 0 || beh.distribution !== 'random';
  const gradAngle = (x: number, y: number, pitch: number, fallback: number, sampler: (px: number, py: number) => number): number => {
    const e = Math.max(1.5, pitch * 0.5), gx = sampler(x + e, y) - sampler(x - e, y), gy = sampler(x, y + e) - sampler(x, y - e);
    return Math.abs(gx) + Math.abs(gy) > 1e-5 ? Math.atan2(gy, gx) : fallback;
  };
  const flowAngle = (x: number, y: number, fallback: number): number => { const v = fieldEval.vectorAt(x, y); return Math.hypot(v[0], v[1]) > 1e-6 ? Math.atan2(v[1], v[0]) : fallback; };
  const spOut = new Float64Array(2);

  // pattern frequency is modulated once per layer (it changes the lattice, not individual elements)
  let freqMod = 0;
  if (modsOn) { const r = newModResult(); evalModulation(layer.modulation, ox0, oy0, W, H, time, ox0, oy0, fieldEval, r, new Set(['frequency'])); freqMod = r.frequency; }

  const routeCtx = { t: 0, h: 0, u: 0, fp: 0, sampler: layerSampler as Sampler };
  const routeValue = (r: Route, px: number, py: number): number => {
    let s = 0.5;
    switch (r.source) {
      case 'tone': s = routeCtx.t; break;
      case 'luminance': case 'alpha': case 'red': case 'green': case 'blue': {
        routeCtx.sampler.color(px, py, tmpCol, routeCtx.fp);
        s = r.source === 'luminance' ? luminance(tmpCol[0], tmpCol[1], tmpCol[2]) : r.source === 'alpha' ? tmpCol[3] : tmpCol[r.source === 'red' ? 0 : r.source === 'green' ? 1 : 2] / 255;
        break;
      }
      // the rest of the shared source vocabulary: the same names work for an image, an SVG and a procedural source
      case 'hue': case 'saturation': case 'edge': case 'local': case 'shape': s = routeCtx.sampler.value(px, py, r.source, routeCtx.fp); break;
      case 'linear': { const a = r.angle * DEG, c = Math.cos(a), sn = Math.sin(a), len = Math.abs(W * c) + Math.abs(H * sn) || 1; s = clamp(((px - W / 2) * c + (py - H / 2) * sn) / len + 0.5); break; }
      case 'radial': s = clamp(Math.hypot(px - ox0, py - oy0) / originR); break;
      case 'angular': s = (Math.atan2(py - oy0, px - ox0) + Math.PI) / TAU; break;
      case 'distance': s = clamp(Math.min(px, W - px, py, H - py) / (minSide / 2)); break;
      case 'noise': s = fbm(px / Math.max(2, r.scale) + 3.1, py / Math.max(2, r.scale) + 7.7, baseSeed + 21, 3); break;
      case 'random': s = routeCtx.h; break;
      case 'index': s = routeCtx.u; break;
      case 'mask': s = maskSampler ? maskSampler.scalar(px, py) : 0.5; break;
      case 'pointer': s = 1 - clamp(Math.hypot(px - pointerX, py - pointerY) / (diag * 0.35)); break;
      case 'time': s = 0.5 + 0.5 * Math.sin((TAU * time) / Math.max(0.05, r.scale / 50)); break;
    }
    const v = evalCurve(r.curve, clamp(s + r.offset));
    return r.invert ? 1 - v : v;
  };

  const inks: InkGeometry[] = [];
  let total = 0, capped = false, inflate = 1;
  const enabledInks = color.inks.filter(i => i.enabled);

  enabledInks.forEach((ink, inkIndex) => {
    const sampler: Sampler = ink.source ? createSampler(ink.source, W, H) : layerSampler;
    routeCtx.sampler = sampler;
    const pat: PatternConfig = {
      ...layer.pattern, type: ink.patternType || layer.pattern.type, rotation: layer.pattern.rotation + ink.angle,
      spacingX: layer.pattern.spacingX * ink.spacing, spacingY: layer.pattern.spacingY * ink.spacing, scale: layer.pattern.scale * ink.scale,
      offsetX: layer.pattern.offsetX + ink.offsetX, offsetY: layer.pattern.offsetY + ink.offsetY, seed: layer.pattern.seed + baseSeed + inkIndex * 17,
      frequency: layer.pattern.frequency * Math.max(0.05, 1 + freqMod),
    };
    const info = PATTERN_INFO[pat.type];
    const inkAdj: InkAdjust = { contrast: ink.contrast, gamma: ink.gamma, threshold: ink.threshold, curve: ink.curve };
    const toneAt = (x: number, y: number, fp = 0): number => {
      sampler.color(x, y, tmpCol, fp);
      return mapTone(channelValue(ink, tmpCol[0], tmpCol[1], tmpCol[2], tmpCol[3]), tone, inkAdj);
    };
    const layoutFp = Math.max(1, Math.min(layer.pattern.spacingX * ink.spacing, layer.pattern.spacingY * ink.spacing));

    const density = createDensityEngine(layer.density, {
      W, H, tone: toneAt,
      field: fieldEval.enabled ? (x, y) => { const v = fieldEval.vectorAt(x, y); return Math.min(1, Math.hypot(v[0], v[1])); } : undefined,
    });
    const share = Math.max(300, Math.floor(budget / Math.max(1, enabledInks.length)));
    const usesToneAny = !!info.usesTone || composeSrcs.some(c => PATTERN_INFO[c.type].usesTone);
    const needsFlow = pat.type === 'vector-field' || composeSrcs.some(c => c.type === 'vector-field');
    const ctx = {
      W, H, maxElements: share,
      weight: usesToneAny ? (pat.invert ? (x: number, y: number) => 1 - toneAt(x, y, layoutFp) : (x: number, y: number) => toneAt(x, y, layoutFp)) : undefined,
      flow: fieldEval.enabled ? (x: number, y: number) => fieldEval.vectorAt(x, y) : undefined,
      warp,
    };
    const build = (c: PatternConfig, maxEl: number): PointSet => composePoints(c, composeSrcs, includeBase, layer.compose.tolerance, { ...ctx, maxElements: maxEl });
    const boost = !!density?.canBoost;
    const { density: _d, sizeJitter: _s, rotationJitter: _r, ...patKey } = pat;
    const toneKey = usesToneAny ? [layer.mapping.source, tone, ink.channel, ink.weights, ink.source, ink.contrast, ink.gamma, ink.threshold, ink.curve, opts.sourceKey ?? '', extras.scrollX, extras.scrollY, rasterVersion()] : 0;
    const pointsKey = stableJson([
      patKey, composeSrcs, includeBase, layer.compose.tolerance, W, H, share, boost, toneKey,
      warp ? [layer.warp, warpStrength ? layer.regions.map(r => [r.enabled, r.zone, r.warpInfluence, r.blend]) : 0, layer.warp.items.some(i => i.type === 'field') ? [layer.fields, time] : 0] : 0,
      needsFlow ? [layer.fields, time] : 0,
    ]);
    let points = pointCache.get(pointsKey);
    if (points) { pointCacheStats.hits++; pointCache.delete(pointsKey); pointCache.set(pointsKey, points); }
    else {
      pointCacheStats.builds++;
      points = build(pat, share);
      // density above 1 asks for more dots than the lattice has: add a finer infill set (the same pattern at half spacing)
      if (boost) points = withInfill(points, build({ ...pat, spacingX: pat.spacingX / 2, spacingY: pat.spacingY / 2, seed: pat.seed + 5, minDistance: 0 }, Math.max(300, Math.floor(share * 0.7))));
      pointCache.set(pointsKey, points);
      if (pointCache.size > POINT_CACHE_LIMIT) pointCache.delete(pointCache.keys().next().value as string);
    }
    if (points.capped) capped = true;
    inflate = Math.max(inflate, points.inflate);

    const n = points.n;
    const el: ElementSet = {
      n: 0, x: new Float32Array(n), y: new Float32Array(n), size: new Float32Array(n), rot: new Float32Array(n), opacity: new Float32Array(n), morph: new Float32Array(n),
      shape: new Uint8Array(n), rand: new Float32Array(n), def: new Float32Array(n), flow: new Float32Array(n), rgb: null,
      stretch: beh.stretchEnabled ? new Float32Array(n).fill(1) : null,
    };
    const shapes: ShapeType[] = [ink.shapeType || shape.type, ...shape.variationShapes.slice(0, 6)];
    const altCount = shapes.length - 1;
    const inkRgb = hexToRgb(ink.color);
    const needColor = !!opts.sourceRaster || ink.colorFrom !== 'ink' || extras.hue !== 0
      || layer.fields.some(f => f.enabled && f.targets.color) || mods.some(m => m.target === 'color') || routes.some(r => r.target === 'color');
    const rgb = needColor ? new Uint8Array(n * 3) : null;
    const baseKeep = layer.pattern.density * ink.density;
    const biasOn = layer.pattern.bias !== 0 && !info.usesTone;
    const earlyCull = !dynDensity;
    const sizeMulTotal = sizeCfg.multiplier * ink.sizeMul;
    const infillFrom = points.infill ?? n;
    const densityStage = !!density || !!regionField?.touches.density;

    let k = 0;
    for (let i = 0; i < n; i++) {
      const x0 = points.x[i], y0 = points.y[i], pitch = points.pitch[i], rank = points.rank[i];
      const h2 = hash1(i, baseSeed + 3), h3 = hash1(i, baseSeed + 9);

      // density culling: a stable random rank per element decides which survive, so density is smooth and reproducible
      let keep = baseKeep;
      if (biasOn) { const dn = clamp(Math.hypot(x0 - ox0, y0 - oy0) / originR); keep *= layer.pattern.bias > 0 ? 1 - layer.pattern.bias * dn : 1 + layer.pattern.bias * (1 - dn); }
      if (regionField) regionField.at(x0, y0, rv);
      if (densityStage) {
        if (density) keep = density.at(x0, y0, keep, h2);
        if (regionField) keep *= rv.density;
        keep = i >= infillFrom ? clamp(keep - 1) : Math.min(keep, 1);
      } else if (i >= infillFrom) continue;
      if (earlyCull && rank >= keep) continue;

      // fields + modulation + position routes (displacement happens before the source is sampled)
      if (fieldEval.enabled) fieldEval.eval(x0, y0, pitch, fr);
      routeCtx.fp = pitch;
      if (fieldRoutes.length && fieldEval.enabled) {
        routeCtx.h = h2; routeCtx.u = points.u[i];
        if (fieldRoutes.some(r => r.source === 'tone')) routeCtx.t = toneAt(x0, y0, pitch);
        let fm = 1;
        for (const r of fieldRoutes) fm += r.amount * (routeValue(r, x0, y0) - 0.5) * 2;
        fm = clamp(fm, 0, 3);
        fr.px *= fm; fr.py *= fm; fr.size *= fm; fr.rot *= fm; fr.opacity *= fm; fr.shape *= fm; fr.deform *= fm; fr.density *= fm; fr.colorMix = clamp(fr.colorMix * fm); fr.distort *= fm;
      }
      if (modsOn) evalModulation(layer.modulation, x0, y0, W, H, time, ox0, oy0, fieldEval, mr, modTargets);
      let dx = fr.px, dy = fr.py;
      if (density?.spacingAt) { density.spacingAt(x0, y0, pitch, spOut); dx += spOut[0]; dy += spOut[1]; }
      if (fr.distort > 0) { dx += (h2 - 0.5) * 2 * fr.distort * pitch; dy += (h3 - 0.5) * 2 * fr.distort * pitch; }
      if (mr.positionX || mr.positionY) { dx += mr.positionX * pitch * 2; dy += mr.positionY * pitch * 2; }
      if (mr.orbit) {
        const rx = x0 - ox0, ry = y0 - oy0, radius = Math.max(1, Math.hypot(rx, ry)), travel = mr.orbit * pitch * 0.75;
        dx += (-ry / radius) * travel;
        dy += (rx / radius) * travel;
      }
      if (mr.spacing) { dx += (x0 - ox0) * mr.spacing * 0.35; dy += (y0 - oy0) * mr.spacing * 0.35; }
      if (moveRoutes.length) {
        routeCtx.h = h2; routeCtx.u = points.u[i];
        if (moveRoutes.some(r => r.source === 'tone')) routeCtx.t = toneAt(x0, y0, pitch);
        for (const r of moveRoutes) {
          const v = routeValue(r, x0, y0);
          if (r.target === 'spacing') { const m = (v - 0.5) * 2 * r.amount * 0.2; dx += (x0 - ox0) * m; dy += (y0 - oy0) * m; continue; }
          const a = r.angle * DEG, mag = (v - 0.5) * 2 * r.amount * pitch * 2;
          dx += Math.cos(a) * mag; dy += Math.sin(a) * mag;
        }
      }
      const pointerDist = Math.hypot(x0 - pointerX, y0 - pointerY);
      let trailTangentX = 0, trailTangentY = 0;
      let pointerInfluence = pointerEffect.style !== 'none' && pointerEffect.style !== 'trailfx' ? Math.max(0, 1 - pointerDist / pointerEffect.radius) ** 2 : 0;
      if (pointerEffect.style === 'trailfx' && opts.trailPath?.length) {
        const path = opts.trailPath;
        let best = 0;
        for (let j = 0; j < Math.max(1, path.length - 1); j++) {
          const a = path[j], b = path[Math.min(j + 1, path.length - 1)];
          const sx = b.x - a.x, sy = b.y - a.y, lenSq = sx * sx + sy * sy;
          const t = lenSq > 0 ? clamp(((x0 - a.x) * sx + (y0 - a.y) * sy) / lenSq) : 0;
          const nearX = a.x + sx * t, nearY = a.y + sy * t;
          const distance = Math.hypot(x0 - nearX, y0 - nearY);
          const age = a.age + (b.age - a.age) * t;
          const influence = Math.max(0, 1 - distance / pointerEffect.radius) ** 2 * Math.max(0, 1 - age / 1.6);
          if (influence > best) {
            best = influence;
            const len = Math.hypot(sx, sy);
            trailTangentX = len > 0 ? sx / len : 0;
            trailTangentY = len > 0 ? sy / len : 0;
          }
        }
        pointerInfluence = best;
      }
      if (pointerInfluence > 0) {
        const strength = pointerEffect.strength * pointerInfluence;
        if (pointerEffect.style === 'trailfx') {
          dx += trailTangentX * strength * pointerEffect.radius * 0.65;
          dy += trailTangentY * strength * pointerEffect.radius * 0.65;
        } else if (pointerEffect.style === 'repel' || pointerEffect.style === 'attract') {
          const direction = pointerEffect.style === 'repel' ? 1 : -1;
          const distance = Math.max(1, pointerDist);
          dx += ((x0 - pointerX) / distance) * strength * pointerEffect.radius * 0.35 * direction;
          dy += ((y0 - pointerY) / distance) * strength * pointerEffect.radius * 0.35 * direction;
        } else if (pointerEffect.style === 'swirl') {
          const angle = strength * 1.4, c = Math.cos(angle), s = Math.sin(angle), px = x0 - pointerX, py = y0 - pointerY;
          dx += px * c - py * s - px;
          dy += px * s + py * c - py;
        } else if (pointerEffect.style === 'ripple') {
          const wave = Math.sin(pointerDist / Math.max(8, pointerEffect.radius * 0.12)) * strength * 10;
          dx += (x0 - pointerX) / Math.max(1, pointerDist) * wave;
          dy += (y0 - pointerY) / Math.max(1, pointerDist) * wave;
        } else if (pointerEffect.style === 'scatter') {
          dx += (h2 - 0.5) * 2 * strength * pointerEffect.radius * 0.22;
          dy += (h3 - 0.5) * 2 * strength * pointerEffect.radius * 0.22;
        }
      }
      const lim = maxDisp * pitch, dm = Math.hypot(dx, dy);
      if (dm > lim && dm > 0) { dx *= lim / dm; dy *= lim / dm; }
      const x = x0 + dx, y = y0 + dy;

      // tonal mapping at the element's actual position
      sampler.color(x, y, col, pitch);
      const rr = col[0], gg = col[1], bb = col[2];
      let t = mapTone(channelValue(ink, rr, gg, bb, col[3]), tone, inkAdj);
      if (regionField && rv.tone) t = clamp(t + rv.tone);
      routeCtx.t = t; routeCtx.h = h2; routeCtx.u = points.u[i]; routeCtx.fp = pitch;

      // routes (source → target)
      let routeSize = 0, routeRot = 0, routeOpacity = 1, routeDensity = 1, routeMorph = 0, routeDeform = 0, routeHue = 0, routeVis = 1;
      for (const r of otherRoutes) {
        const v = routeValue(r, x, y), c = r.amount, f = c >= 0 ? v : 1 - v, a = Math.min(1, Math.abs(c));
        switch (r.target) {
          case 'size': routeSize += c * (v - 0.5) * 2; break;
          case 'rotation': routeRot += c * v * Math.PI; break;
          case 'opacity': routeOpacity *= 1 - a * (1 - f); break;
          case 'density': routeDensity *= 1 - a * (1 - f); break;
          case 'visibility': routeVis *= 1 - a * (1 - f); break;
          case 'shape': routeMorph += c * v; break;
          case 'deformation': routeDeform += c * v; break;
          case 'color': routeHue += c * v * 180; break;
        }
      }

      // mask
      let vis = routeVis;
      if (maskCfg.enabled && maskSampler) {
        const soft = Math.max(0.001, maskCfg.softness * 0.5);
        let mv = smoothstep(maskCfg.threshold - soft, maskCfg.threshold + soft, maskSampler.scalar(x, y));
        if (maskCfg.invert) mv = 1 - mv;
        vis *= mv;
      }
      if (vis < 0.02) continue;
      if (dynDensity) {
        const kk = keep * clamp(1 + fr.density) * clamp(1 + mr.density, 0, 2) * routeDensity;
        if (rank >= kk) continue;
      }

      // shape behaviour: gate (zone influence) and the smooth noise it shares
      const bg = behOn && behGate ? behGate(x, y) : 1;
      const bn = beh.spatialAmount > 0 ? fbm(x / beh.spatialScale + 11.1, y / beh.spatialScale + 3.3, baseSeed + 47, 3) : 0.5;
      let stretchK = 1;
      if (beh.stretchEnabled) stretchK = clamp(1 + beh.stretchAmount * (1 + beh.stretchTone * (t * 2 - 1)) * bg, 1 / beh.stretchMax, beh.stretchMax);

      // size signal: which quantity drives the dot size
      let s = t;
      switch (sizeCfg.mode) {
        case 'tone': case 'contrast': break;
        case 'uniform': s = 1; break;
        case 'random': s = h3; break;
        case 'gradient': case 'linear': s = clamp(((x - W / 2) * sca + (y - H / 2) * ssa) / sLen + 0.5); break;
        case 'reverse-linear': s = 1 - clamp(((x - W / 2) * sca + (y - H / 2) * ssa) / sLen + 0.5); break;
        case 'radial': s = clamp(Math.hypot(x - ox0, y - oy0) / originR); break;
        case 'angular': s = tri(((Math.atan2(y - oy0, x - ox0) + Math.PI) / TAU) * Math.max(1, Math.round(sizeCfg.frequency)) + sizeCfg.phase / 360); break;
        case 'spiral': s = tri(sizeCfg.frequency * (Math.hypot(x - ox0, y - oy0) / originR) - (Math.atan2(y - oy0, x - ox0) + Math.PI) / TAU + sizeCfg.phase / 360); break;
        case 'wave': s = 0.5 + 0.5 * Math.sin(TAU * (sizeCfg.frequency * (((x - W / 2) * sca + (y - H / 2) * ssa) / sLen + 0.5) + sizeCfg.phase / 360)); break;
        case 'noise': s = fbm((x / W) * sizeCfg.frequency, (y / H) * sizeCfg.frequency, baseSeed + 5, 3); break;
        case 'mask': s = maskSampler ? maskSampler.scalar(x, y) : 0.5; break;
        case 'distance': s = clamp(Math.min(x, W - x, y, H - y) / (minSide / 2)); break;
        case 'vector': { const v = fieldEval.vectorAt(x, y); s = clamp(Math.hypot(v[0], v[1])); break; }
        case 'manual': s = sizeCfg.manual; break;
      }
      if (edgeOn) {
        const e = Math.max(1.5, pitch * 0.5), edge = clamp(Math.hypot(toneAt(x + e, y) - toneAt(x - e, y), toneAt(x, y + e) - toneAt(x, y - e)) * 2.2);
        if (sizeCfg.mode === 'contrast') s = edge; else s += edge * sizeCfg.edgeSensitivity;
      }
      if (sizeCfg.mode !== 'tone' && sizeCfg.mode !== 'uniform' && sizeCfg.mode !== 'contrast' && sizeCfg.toneInfluence > 0) s = lerp(s, s * t, sizeCfg.toneInfluence);

      // size pipeline: range → dot gain → highlight → curve → shadow → falloff, then area mapping
      let st = clamp((s - sizeCfg.rangeLo) / Math.max(1e-3, sizeCfg.rangeHi - sizeCfg.rangeLo));
      const dotGain = Math.min(1, sizeCfg.dotGain + gain);
      if (dotGain > 0) st = clamp(st + dotGain * st * (1 - st));
      if (sizeCfg.highlightSuppress > 0) st *= smoothstep(sizeCfg.highlightSuppress * 0.5, sizeCfg.highlightSuppress, st);
      if (!isIdentityCurve(sizeCfg.curve)) st = evalCurve(sizeCfg.curve, st);
      if (sizeCfg.shadowExpand > 0) st = clamp(st + sizeCfg.shadowExpand * 0.5 * smoothstep(0.7, 1, st));
      if (sizeCfg.falloff > 0) st *= smoothstep(0, sizeCfg.falloff * 0.5, st);
      if (st <= 0.0005 && sizeCfg.min <= 0) continue;

      const unit = unitIsCell ? pitch : 1;
      const maxD = sizeCfg.max * unit * sizeMulTotal, minD = sizeCfg.min * unit * sizeMulTotal;
      let d = minD + (maxD - minD) * (sizeCfg.areaPreserving ? Math.sqrt(st) : st);
      if (pointerEffect.style === 'grow') d *= 1 + pointerInfluence * pointerEffect.strength * 1.8;
      if (pointerEffect.style === 'shrink') d *= 1 - pointerInfluence * pointerEffect.strength * 0.9;
      if (pointerEffect.style === 'trailfx') d *= 1 + pointerInfluence * pointerEffect.strength * 1.8;
      if (sizeCfg.growth) d *= Math.max(0, 1 + sizeCfg.growth * clamp(Math.hypot(x - ox0, y - oy0) / originR));
      if (sizeCfg.variation > 0) d *= 1 + (h3 * 2 - 1) * sizeCfg.variation;
      if (layer.pattern.sizeJitter > 0) d *= 1 + (h2 * 2 - 1) * layer.pattern.sizeJitter;
      d *= Math.max(0, 1 + fr.size) * Math.max(0, 1 + mr.size) * Math.max(0, 1 + routeSize);
      if (regionField) { d *= rv.dotSize; if (rv.variation > 0) d *= 1 + (h3 * 2 - 1) * rv.variation; }
      if (density?.sizeAt) d *= density.sizeAt(x0, y0);
      if (beh.spatialAmount > 0) d *= Math.max(0, 1 + (bn * 2 - 1) * beh.spatialAmount * beh.spatialSize * bg);
      if (color.spread > 0) d *= 1 + color.spread * 0.18;
      if (!sizeCfg.allowOverlap) d = Math.min(d, pitch / (maxExtent * Math.max(1, stretchK)));
      d *= extras.dotScale;
      if (d * maxExtent < 0.25) continue;

      // rotation
      let rot = shape.rotation * DEG;
      switch (shape.orientation) {
        case 'pattern': rot += points.ang[i]; break;
        case 'tone': rot += t * Math.PI; break;
        case 'radial': rot += Math.atan2(y - oy0, x - ox0); break;
        case 'tangent': rot += Math.atan2(y - oy0, x - ox0) + Math.PI / 2; break;
        case 'random': rot += rank * TAU; break;
        case 'flow': rot += flowAngle(x, y, points.ang[i]); break;
        case 'gradient': rot += gradAngle(x, y, pitch, points.ang[i], toneAt); break;
        case 'noise': rot += (fbm(x / beh.alignScale + 5.3, y / beh.alignScale + 1.7, baseSeed + 41, 3) * 2 - 1) * Math.PI; break;
        case 'alternate': rot += (Math.floor(x / pitch) + Math.floor(y / pitch)) & 1 ? Math.PI / 2 : 0; break;
        case 'fixed': break;
      }
      rot += ink.rotation * DEG + layer.pattern.rotationJitter * DEG * (h2 * 2 - 1) + fr.rot + mr.rotation * Math.PI + routeRot;
      if (behOn) {
        if (beh.align !== 'none' && beh.alignAmount > 0 && bg > 0) {
          const target = beh.align === 'flow' ? flowAngle(x, y, rot) : beh.align === 'gradient' ? gradAngle(x, y, pitch, rot, toneAt) : (fbm(x / beh.alignScale + 5.3, y / beh.alignScale + 1.7, baseSeed + 43, 3) * 2 - 1) * Math.PI;
          rot = lerpAngle(rot, target + beh.alignOffset * DEG, beh.alignAmount * bg);
        }
        if (beh.spatialAmount > 0) rot += (fbm(x / beh.spatialScale + 29.4, y / beh.spatialScale + 17.2, baseSeed + 53, 3) * 2 - 1) * Math.PI * beh.spatialAmount * beh.spatialRotation * bg;
        if (beh.stretchEnabled && beh.stretchAxis !== 'orientation' && bg > 0) {
          const axis = beh.stretchAxis === 'flow' ? flowAngle(x, y, rot) : beh.stretchAxis === 'gradient' ? gradAngle(x, y, pitch, rot, toneAt)
            : beh.stretchAxis === 'radial' ? Math.atan2(y - oy0, x - ox0) : beh.stretchAxis === 'tangent' ? Math.atan2(y - oy0, x - ox0) + Math.PI / 2 : beh.stretchAngle * DEG;
          rot = axis + shape.rotation * DEG;
        }
      }

      // shape variation + morph
      let shapeIdx = 0;
      if (shape.variation > 0 && altCount > 0 && hash1(i, baseSeed + 77) < shape.variation) {
        let pick: number;
        switch (beh.distribution) {
          case 'sequence': pick = i; break;
          case 'noise': pick = Math.floor(fbm(x / beh.distributionScale + 7.7, y / beh.distributionScale + 2.2, baseSeed + 59, 3) * altCount); break;
          case 'radial': pick = Math.floor(Math.hypot(x - ox0, y - oy0) / beh.distributionScale); break;
          case 'tone': pick = Math.floor(clamp(t, 0, 0.9999) * altCount); break;
          case 'checker': pick = Math.abs(Math.floor(x / beh.distributionScale) + Math.floor(y / beh.distributionScale)); break;
          default: pick = Math.floor(hash1(i, baseSeed + 78) * altCount);
        }
        shapeIdx = 1 + pick % altCount;
      }
      let morph = 0;
      const mo = shape.morph;
      if (mo.enabled) {
        const drive = mo.drive === 'tone' ? t : mo.drive === 'random' ? h3 : mo.drive === 'radial' ? clamp(Math.hypot(x - ox0, y - oy0) / originR) : mo.drive === 'index' ? points.u[i]
          : mo.drive === 'field' ? fieldEval.scalarOf('', x, y) : mo.drive === 'noise' ? fbm(x / 240 + 9.1, y / 240 + 4.4, baseSeed + 61, 3)
          : mo.drive === 'linear' ? clamp(((x - W / 2) * sca + (y - H / 2) * ssa) / sLen + 0.5) : mo.drive === 'distance' ? clamp(Math.min(x, W - x, y, H - y) / (minSide / 2)) : 1;
        morph = evalCurve(mo.curve, clamp(mo.amount * drive + (h2 * 2 - 1) * mo.variation * 0.5));
      }
      morph = clamp(morph + fr.shape + mr.shape + routeMorph);

      // deformation strength
      let def = implicitDeform
        ? Math.max(0, fr.deform + mr.deformation + routeDeform)
        : Math.max(0, 1 + fr.deform) * Math.max(0, 1 + mr.deformation) * Math.max(0, 1 + routeDeform);
      if (beh.irregularity > 0) {
        const irr = fbm(x / beh.irregularityScale + 13.7, y / beh.irregularityScale + 8.1, baseSeed + 67, 3) * beh.irregularity * bg;
        def = implicitDeform ? def + irr : def * (1 + (irr * 2 - beh.irregularity * bg));
      }

      // colour
      let cr = inkRgb[0], cg = inkRgb[1], cb = inkRgb[2];
      if (rgb) {
        if (opts.sourceRaster || ink.colorFrom === 'source') { cr = rr; cg = gg; cb = bb; }
        else if (ink.colorFrom === 'gradient') { const gi = Math.min(255, Math.round(t * 255)) * 3; cr = gradLut[gi]; cg = gradLut[gi + 1]; cb = gradLut[gi + 2]; }
        else if (ink.colorFrom === 'palette' && palette.length) { const c = palette[Math.min(palette.length - 1, Math.floor(clamp(t, 0, 0.9999) * palette.length))]; cr = c[0]; cg = c[1]; cb = c[2]; }
        if (fr.colorMix > 0) { const m = fr.colorMix; cr = lerp(cr, fr.cr, m); cg = lerp(cg, fr.cg, m); cb = lerp(cb, fr.cb, m); }
        const hue = mr.color * 180 + routeHue + extras.hue;
        if (hue) { const rc = rotateHue([cr, cg, cb], hue); cr = rc[0]; cg = rc[1]; cb = rc[2]; }
      }

      const pointerOpacity = pointerEffect.style === 'spotlight' ? 1 - pointerEffect.strength * (1 - pointerInfluence) : 1;
      let op = vis * clamp(1 + fr.opacity) * clamp(1 + mr.opacity) * routeOpacity * pointerOpacity;
      if (regionField && rv.opacity !== 1) op *= rv.opacity;
      if (op < 0.01) continue;

      el.x[k] = x; el.y[k] = y; el.size[k] = d; el.rot[k] = rot; el.opacity[k] = clamp(op); el.morph[k] = morph;
      el.shape[k] = shapeIdx; el.rand[k] = h3; el.def[k] = def; el.flow[k] = points.ang[i];
      if (el.stretch) el.stretch[k] = stretchK;
      if (rgb) { rgb[k * 3] = cr; rgb[k * 3 + 1] = cg; rgb[k * 3 + 2] = cb; }
      k++;
      if (k >= adv.maxElements) break;
    }
    el.n = k; el.rgb = rgb;
    total += k;
    // registration: manual offset plus a stable seeded misalignment per ink
    const rdx = ink.regX + (misalign > 0 ? (hash1(inkIndex * 5 + 1, color.seed) * 2 - 1) * misalign : 0);
    const rdy = ink.regY + (misalign > 0 ? (hash1(inkIndex * 5 + 2, color.seed) * 2 - 1) * misalign : 0);
    inks.push({ ink, color: ink.color, blend: ink.blend, opacity: ink.opacity, dx: rdx, dy: rdy, shapes, morphTarget: shape.morph.target, elements: el });
  });

  if (capped) warnings.push(inflate > 1.01 ? `Spacing widened ×${inflate.toFixed(2)} to stay under ${adv.maxElements.toLocaleString()} elements` : `Element cap of ${adv.maxElements.toLocaleString()} reached`);
  return { id: layer.id, name: layer.name, W, H, layer, opacity: layer.opacity, blend: layer.blend, inks, count: total, capped, inflate, bleed, spread: color.spread, overprint: color.overprint, printMode: color.printMode, warnings, draft: draftMode};
}

/* ───────────── document-level generation with a small cache ───────────── */

const cache = new Map<string, LayerGeometry>();
/** layer-level properties that never change the geometry, so editing them reuses the cached elements */
const CHEAP_LAYER = new Set(['visible', 'locked', 'solo', 'group', 'name', 'opacity', 'blend']);
/** per-ink properties that are copied from the live layer onto cached geometry (see `liveInks`) */
const CHEAP_INK = new Set(['name', 'opacity', 'blend']);

export function isTimeDependent(layer: HalftoneLayer): boolean {
  return (layer.animation.enabled && layer.animation.tracks.some(t => t.enabled)) || layer.modulation.some(m => m.enabled && m.speed !== 0) || layer.fields.some(f => f.enabled && f.speed !== 0)
    || layer.mapping.routes.some(r => r.enabled && r.source === 'time');
}
const usesPointer = (layer: HalftoneLayer) => layer.pointerEffect.style !== 'none' || layer.mapping.routes.some(r => r.enabled && r.source === 'pointer');

/** The cache key of a layer. The "cheap" properties are skipped ONLY at the level where they are cheap: a layer's own
 *  opacity / blend / name, and an ink's. (Matching by property name alone would also skip region, warp or ink-source
 *  properties that happen to share those names, and hand back stale geometry.) */
function layerKey(layer: HalftoneLayer, doc: HalftoneDoc, o: GenerateOptions): string {
  const inks = new Set<unknown>(layer.color.inks);
  const json = JSON.stringify(layer, function (this: unknown, k, v) {
    if (typeof v !== 'object' && (this === layer ? CHEAP_LAYER.has(k) : inks.has(this) && CHEAP_INK.has(k))) return undefined;
    return k === 'imageData' ? (typeof v === 'string' ? dataFingerprint(v) : 0) : v;
  });
  const trailKey = layer.pointerEffect.style === 'trailfx' ? o.trailKey ?? 0 : '';
  return `${json}|${doc.seed}|${o.W}x${o.H}|${isTimeDependent(layer) ? o.time.toFixed(3) : 0}|${usesPointer(layer) ? `${o.pointer.x.toFixed(1)},${o.pointer.y.toFixed(1)}` : ''}|${trailKey}|${o.sourceKey ?? ''}|${o.draft ? 1 : 0}|${o.interactive ? 1 : 0}|${rasterVersion()}`;
}

/** cached geometry carries the ink opacity / blend it was generated with; those are applied from the live layer instead */
function liveInks(g: LayerGeometry, layer: HalftoneLayer): LayerGeometry {
  let changed = false;
  const inks = g.inks.map(ig => {
    const live = layer.color.inks.find(i => i.id === ig.ink.id);
    if (!live || (live.opacity === ig.opacity && live.blend === ig.blend && live.name === ig.ink.name)) return ig;
    changed = true;
    return { ...ig, ink: { ...ig.ink, name: live.name, opacity: live.opacity, blend: live.blend }, opacity: live.opacity, blend: live.blend };
  });
  return changed ? { ...g, inks } : g;
}

/** Layers that should be drawn, honouring solo. */
export function visibleLayers(doc: HalftoneDoc): HalftoneLayer[] {
  const solo = doc.layers.some(l => l.solo);
  return doc.layers.filter(l => (solo ? l.solo : l.visible));
}

export function generateDoc(doc: HalftoneDoc, opts: GenerateOptions): LayerGeometry[] {
  const out: LayerGeometry[] = [];
  for (const layer of visibleLayers(doc)) {
    const key = layerKey(layer, doc, opts);
    let g = cache.get(key);
    if (g) { cache.delete(key); cache.set(key, g); } // LRU touch
    else {
      g = generateLayer(layer, doc, opts);
      cache.set(key, g);
      if (cache.size > 24) cache.delete(cache.keys().next().value as string);
    }
    // cheap per-layer properties come from the live layer, so changing opacity / blend / name never regenerates geometry
    const cheap = g.opacity === layer.opacity && g.blend === layer.blend && g.name === layer.name && g.id === layer.id ? g : { ...g, opacity: layer.opacity, blend: layer.blend, name: layer.name, id: layer.id };
    out.push(liveInks(cheap, layer));
  }
  return out;
}
export const clearHalftoneCache = () => { cache.clear(); pointCache.clear(); };
