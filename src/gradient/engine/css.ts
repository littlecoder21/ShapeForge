import { rgbaCss, rgbaString } from './color';
import { EFFECTS, activeEffects } from './effects';
import { bleedOf, isIdentityTransform, linearLine, radii, rad, type Canvas } from './geom';
import { meshCoord, meshParts } from './mesh';
import { meshFieldBakeUri, meshFieldBackgroundDecls, meshFieldCanvasCss, meshFieldCanvasHtml, meshFieldScript, usesMeshField } from './meshFieldExport';
import { IDENTITY, outputOf, sortedStops, type AnimTrack, type ColorStop, type GradientLayer, type GradientProject } from './model';
import { noiseDataUri } from './noise';
import { curveSvgDataUri } from './curve';
import { BG_ATTRIBUTE, OVERLAY_ATTRIBUTE, backgroundRootCss, overlayRootCss } from './backgroundOutput';
import { layerMaskPolygon, layerMaskSvgDataUri } from './layerMask';
import { curveProgress, isShapedTransition, smoothedRamp, stopRgba } from './ramp';
import { textureDataUri, textureLayerDataUri, textureOverlay } from './textures';
import { textMaskDataUri } from './text';
import { halftoneBake, usesHalftone } from '../halftone/bridge';
import { halftoneCanvasCss, halftoneCanvasHtml, halftoneScript, usesAnimatedHalftone } from '../halftone/exportStandalone';
import { usesNet } from '../net/bridge';
import { netBakeUri, netNodeFxMaskUri } from '../net/canvas';
import { netCanvasCss, netCanvasHtml, netScript, usesNetCode } from '../net/netExport';
import { netFxOf } from '../net/types';
import { rasterizeMeshLayer } from './meshField';

/* ═══════════════════════════ CSS generation ═══════════════════════════
 * Three outputs, all produced from the structured project:
 *   flat    → one `background:` declaration (+ background-blend-mode). Portable, but cannot blur or transform layers.
 *   layered → HTML + CSS with one element per layer. Exact: opacity, blend, blur, transform, animation.
 *   vars    → CSS custom properties.
 */

const r2 = (v: number, d = 2) => { const k = 10 ** d; return String(Math.round(v * k) / k).replace(/^-0$/, '0'); };
export const pretty = (css: string) => css;

/** Naming strategy: `cls` = the per-layer class, `scope` = prefix for keyframes / custom properties / filter ids. */
export interface Names { cls(l: GradientLayer): string; scope: string }
export const ordinalNames = (project: GradientProject, prefix = 'layer', scope = 'gradient'): Names => {
  const visible = project.layers.filter(l => l.visible);
  return { cls: l => `${prefix}-${visible.length - visible.indexOf(l)}`, scope };   // bottom layer = 1
};
export const stableNames: Names = { cls: l => `g-${l.id}`, scope: 'gs' };
const cssIdentifier = (value: string, fallback: string) => {
  const clean = value.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-') || fallback;
  return /^-?\d/.test(clean) ? `g-${clean}` : clean;
};
const htmlEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

type Unit = '%' | 'px' | 'deg';
interface Ctx {
  canvas: Canvas; s: number; unit: Unit; alphaMul: number;
  posVar: Map<string, string>; colorVar: Map<string, string>; angleVar?: string;
  ptVar: Map<string, { x?: string; y?: string }>;
}

/** Stop position (0…100) → a CSS value for this layer, including repeat mapping and bleed compensation. */
function posCss(layer: GradientLayer, pos: number, ctx: Ctx): string {
  const { s } = ctx;
  if (layer.type === 'conic') {
    const deg = layer.repeating ? layer.repeat.offset + (pos / 100) * layer.repeat.size : (pos / 100) * 360;
    return `${r2(deg)}deg`;
  }
  if (!layer.repeating) {
    const v = layer.type === 'linear' && s !== 1 ? 50 + (pos - 50) / s : pos;
    return `${r2(v)}%`;
  }
  const { size, offset, unit } = layer.repeat;
  let v = offset + (pos / 100) * size;
  if (layer.type === 'linear' && s !== 1) {
    if (unit === '%') v = 50 + (v - 50) / s;
    else if (unit === 'px') v += (linearLine(layer.angle, ctx.canvas.w, ctx.canvas.h).L * (s - 1)) / 2;
  }
  return `${r2(v)}${unit === 'deg' ? 'deg' : unit}`;
}

export function stopTokens(layer: GradientLayer, ctx: Ctx): string[] {
  // Stop effects Blur / Colour bleed / Glow: the smoothed ramp is baked into plain colour stops (stops whose position or colour
  // is animated through CSS variables keep their live variables, so smoothing is skipped for those layers).
  const smoothed = !ctx.posVar.size && !ctx.colorVar.size ? smoothedRamp(layer) : null;
  if (smoothed) return smoothed.map(sample => `${rgbaCss({ ...sample.color, a: sample.color.a * ctx.alphaMul })} ${posCss(layer, sample.pos, ctx)}`);
  const st = sortedStops(layer.stops), out: string[] = [];
  const colorOf = (x: ColorStop) => ctx.colorVar.get(x.id) ?? ((x.effects?.length ?? 0) ? rgbaCss(stopRgba({ ...x, alpha: x.alpha * ctx.alphaMul })) : rgbaString(x.color, x.alpha * ctx.alphaMul));
  const posOf = (x: ColorStop) => ctx.posVar.get(x.id) ?? posCss(layer, x.pos, ctx);
  st.forEach((x, i) => {
    const nx = st[i + 1];
    out.push(`${colorOf(x)} ${posOf(x)}`);
    if (!nx) return;
    if (x.hard) out.push(`${colorOf(x)} ${posOf(nx)}`);
    else if (isShapedTransition(x) && nx.pos - x.pos > 0.01) {
      const steps = 32;
      for (let k = 1; k < steps; k++) {
        const progress = k / steps, eased = curveProgress(x, progress);
        const p = x.pos + (nx.pos - x.pos) * progress;
        const first = r2((1 - eased) * 100, 3), second = r2(eased * 100, 3);
        const color = `color-mix(in ${layer.space}, ${colorOf(x)} ${first}%, ${colorOf(nx)} ${second}%)`;
        out.push(`${color} ${posCss(layer, p, ctx)}`);
      }
    } else if (x.mid !== undefined && Math.abs(x.mid - 50) > 0.5 && nx.pos - x.pos > 0.01 && !ctx.posVar.has(x.id) && !ctx.posVar.has(nx.id)) {
      out.push(posCss(layer, x.pos + ((nx.pos - x.pos) * x.mid) / 100, ctx));
    }
  });
  return out;
}

function makeCtx(layer: GradientLayer, project: GradientProject, o: { alphaMul?: number; flat?: boolean; cls?: string } = {}): Ctx {
  const bleed = o.flat ? 0 : bleedOf(layer, project.canvas);
  const posVar = new Map<string, string>(), colorVar = new Map<string, string>();
  let angleVar: string | undefined;
  const ptVar = new Map<string, { x?: string; y?: string }>();
  if (!o.flat && o.cls && layer.anim.enabled) {
    layer.anim.tracks.forEach(t => {
      if ((t.prop === 'meshX' || t.prop === 'meshY') && t.stopId) { const cur = ptVar.get(t.stopId) ?? {}; cur[t.prop === 'meshX' ? 'x' : 'y'] = `var(--${o.cls}-m${t.prop === 'meshX' ? 'x' : 'y'}-${t.stopId})`; ptVar.set(t.stopId, cur); }
      if (t.prop === 'angle') angleVar = `--${o.cls}-a`;
      if (t.prop === 'stopPos' && t.stopId) posVar.set(t.stopId, `var(--${o.cls}-p-${t.stopId})`);
      if (t.prop === 'stopColor' && t.stopId) colorVar.set(t.stopId, `var(--${o.cls}-c-${t.stopId})`);
    });
  }
  return { canvas: project.canvas, s: 1 + 2 * bleed, unit: layer.type === 'conic' ? 'deg' : layer.repeat.unit === 'px' && layer.repeating ? 'px' : '%', alphaMul: o.alphaMul ?? 1, posVar, colorVar, angleVar, ptVar };
}

export interface GradientParts { fn: string; head: string; stops: string[] }

/** The gradient split into its function name, head (angle / shape / position) and stops — so it can be printed neatly. */
export function gradientParts(layer: GradientLayer, project: GradientProject, o: { alphaMul?: number; flat?: boolean; cls?: string } = {}): GradientParts {
  const ctx = makeCtx(layer, project, o);
  const s = ctx.s, rep = layer.repeating ? 'repeating-' : '', space = layer.space !== 'srgb' ? `in ${layer.space} ` : '';
  const stops = stopTokens(layer, ctx);
  const cx = r2((layer.cx + 100 * (s - 1) / 2) / s), cy = r2((layer.cy + 100 * (s - 1) / 2) / s);
  const angle = ctx.angleVar ? `var(${ctx.angleVar})` : `${r2(layer.angle)}deg`;
  if (layer.type === 'linear') return { fn: `${rep}linear-gradient`, head: `${space}${angle}`, stops };
  if (layer.type === 'radial') {
    const rr = radii(layer, project.canvas);
    const size = layer.shape === 'circle' ? `circle ${r2(rr.rx)}px` : `ellipse ${r2(layer.rx / s)}% ${r2(layer.ry / s)}%`;
    return { fn: `${rep}radial-gradient`, head: `${space}${size} at ${cx}% ${cy}%`, stops };
  }
  return { fn: `${rep}conic-gradient`, head: `${space}from ${angle} at ${cx}% ${cy}%`, stops };
}

/** One-line form: `linear-gradient(135deg, #fff 0%, #000 100%)` (mesh → comma list of its points). */
export function gradientFn(layer: GradientLayer, project: GradientProject, o: { alphaMul?: number; flat?: boolean; cls?: string } = {}): string {
  return layerImages(layer, project, o).map(i => i.text).join(', ');
}

/** One CSS <image> of a layer. A mesh layer has one per point; grain is a single tiled data-URI. */
export interface ImageItem { text: string; parts?: GradientParts; label: string; size?: string; position?: string }

export function layerImages(layer: GradientLayer, project: GradientProject, o: { alphaMul?: number; flat?: boolean; cls?: string; live?: boolean; netCode?: boolean } = {}): ImageItem[] {
  // halftone: the live preview paints it on a canvas; every other output carries a still-frame SVG of the same geometry
  if (usesHalftone(layer)) {
    if (o.live) return [{ text: 'none', label: 'Halftone (live canvas)' }];
    const source = layer.halftone!.sourceLayerId && project.layers.find(candidate => candidate.id === layer.halftone!.sourceLayerId && candidate.type === 'mesh' && !candidate.text);
    const raster = source ? rasterizeMeshLayer(source, project.canvas.w, project.canvas.h) : undefined;
    return [{ text: `url("${halftoneBake(layer.halftone!, project.canvas, raster, raster?.key).uri}")`, size: '100% 100%', label: 'Halftone (baked SVG)' }];
  }
  // grid mesh (structured net): the live preview paints it on a canvas, a code export paints it with the page script (a <canvas>
  // inside the layer, see netExport.ts); every other output carries the same surface as a baked image
  if (usesNet(layer)) {
    if (o.live) return [{ text: 'none', label: 'Grid mesh (live canvas)' }];
    if (o.netCode) return [{ text: 'none', label: 'Grid mesh (code, painted by the page script)' }];
    return [{ text: `url("${netBakeUri(layer.net!, project.canvas)}")`, size: '100% 100%', label: 'Grid mesh (baked image)' }];
  }
  if (o.flat && usesMeshField(layer)) return [{ text: `url("${meshFieldBakeUri(layer, project.canvas)}")`, size: '100% 100%', label: 'Smooth mesh field (baked image)' }];
  const line = (g: GradientParts) => `${g.fn}(${[g.head, ...g.stops].join(', ')})`;
  if (layer.type === 'noise') return [{ text: noiseDataUri(layer.noise), label: 'Grain', size: `${Math.round(layer.noise.tile)}px ${Math.round(layer.noise.tile)}px` }];
  if (layer.type === 'curve') return [{ text: curveSvgDataUri(layer, project.canvas), label: `${layer.name} (curve)` }];
  if (layer.type === 'mesh' && !layer.text) {
    const ctx = makeCtx(layer, project, o);
    const items = meshParts(layer, project, { alphaMul: ctx.alphaMul, flat: !!o.flat, s: ctx.s, vars: ctx.ptVar }).map((g, i) => ({ text: line(g), parts: g, label: `Point ${i + 1}` }));
    if (o.flat && layer.mesh.base) items.push({ text: `linear-gradient(${layer.mesh.base}, ${layer.mesh.base})`, parts: { fn: 'linear-gradient', head: layer.mesh.base, stops: [layer.mesh.base] }, label: 'Base' });
    return items;
  }
  const g = gradientParts(layer, project, o);
  return [{ text: line(g), parts: g, label: layer.name }];
}

/** Readable multi-line form. Short gradients stay on one line; long ones put every stop on its own line. */
export function formatGradient(g: GradientParts, indent: string): string {
  const single = `${g.fn}(${[g.head, ...g.stops].join(', ')})`;
  if (single.length <= 76 && g.stops.length <= 3) return single;
  return `${g.fn}(${g.head},\n${g.stops.map(x => `${indent}  ${x}`).join(',\n')})`;
}

/* ───────────────────────── transform / filter strings ───────────────────────── */

function transformCss(layer: GradientLayer, s: number, over: Partial<Record<'x' | 'y' | 'scale' | 'rotate', number>> = {}) {
  const t = { ...layer.transform, ...over }, parts: string[] = [];
  if (t.x || t.y) parts.push(`translate(${r2(t.x / s)}%, ${r2(t.y / s)}%)`);
  if (t.rotate) parts.push(`rotate(${r2(t.rotate)}deg)`);
  if (t.skewX || t.skewY) parts.push(`skew(${r2(t.skewX)}deg, ${r2(t.skewY)}deg)`);
  if (t.scale !== 1) parts.push(`scale(${r2(t.scale, 3)})`);
  return parts.join(' ');
}
const originCss = (layer: GradientLayer, s: number) => {
  if (layer.type !== 'radial' && layer.type !== 'conic') return '';
  return `${r2((layer.cx + 100 * (s - 1) / 2) / s)}% ${r2((layer.cy + 100 * (s - 1) / 2) / s)}%`;
};
export function filterCss(layer: GradientLayer, key: string, extra = ''): string {
  const parts = activeEffects(layer.effects).map(e => EFFECTS[e.type].css(e.params, `fx-${key}-${e.id}`)).filter(Boolean);
  if (extra) parts.push(extra);
  return parts.join(' ');
}
/** SVG <filter> definitions required by url() effects (distortion). */
export function effectDefs(project: GradientProject, names: Names): string {
  const out: string[] = [];
  project.layers.filter(l => l.visible).forEach(l => activeEffects(l.effects).forEach(e => {
    const id = `fx-${names.scope}-${names.cls(l)}-${e.id}`;
    const filter = EFFECTS[e.type].css(e.params, id);
    const def = EFFECTS[e.type].defs?.(e.params, id, project.canvas)
      ?? (filter.startsWith('url(#') ? `<filter id="${id}" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">${EFFECTS[e.type].svg(e.params)}</filter>` : '');
    if (def) out.push(def);
  }));
  project.layers.filter(l => l.visible && l.type === 'mesh').forEach(layer => {
    const key = `${names.scope}-${names.cls(layer)}`;
    layer.mesh.points.forEach((point, index) => activeEffects(point.effects ?? []).forEach(effect => {
      const id = `fx-${key}-point-${index}-${effect.id}`;
      const filter = EFFECTS[effect.type].css(effect.params, id);
      const def = EFFECTS[effect.type].defs?.(effect.params, id, project.canvas)
        ?? (filter.startsWith('url(#') ? `<filter id="${id}" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">${EFFECTS[effect.type].svg(effect.params)}</filter>` : '');
      if (def) out.push(def);
    }));
  });
  return out.join('');
}

/* ───────────────────────── animation ───────────────────────── */

const propSyntax = (layer: GradientLayer, t: AnimTrack) => t.prop === 'angle' ? '<angle>' : t.prop === 'stopColor' ? '<color>' : layer.type === 'conic' ? '<angle>' : layer.repeating && layer.repeat.unit === 'px' ? '<length>' : '<percentage>';

export function animationCss(layer: GradientLayer, project: GradientProject, cls: string): { props: string; keyframes: string; shorthand: string } | null {
  const a = layer.anim;
  if (!a.enabled || !a.tracks.length) return null;
  const T = a.tracks;
  const pointTracks = T.filter(t => (t.prop === 'meshX' || t.prop === 'meshY') && t.stopId);
  const sharedTracks = T.filter(t => t.prop !== 'meshX' && t.prop !== 'meshY');
  const val = (t: AnimTrack, which: 'from' | 'to') => t[which];
  const tf = (which: 'from' | 'to', tracks: AnimTrack[]) => {
    const over: Partial<Record<'x' | 'y' | 'scale' | 'rotate', number>> = {};
    tracks.forEach(t => { if (t.prop === 'x' || t.prop === 'y' || t.prop === 'scale' || t.prop === 'rotate') over[t.prop] = Number(val(t, which)); });
    return transformCss(layer, 1 + 2 * bleedOf(layer, project.canvas), over);
  };
  const decl = (which: 'from' | 'to', tracks: AnimTrack[]) => {
    const lines: string[] = [];
    if (tracks.some(t => ['x', 'y', 'scale', 'rotate'].includes(t.prop))) lines.push(`transform: ${tf(which, tracks) || 'none'}`);
    const op = tracks.find(t => t.prop === 'opacity'); if (op) lines.push(`opacity: ${r2(Number(val(op, which)), 3)}`);
    const hue = tracks.find(t => t.prop === 'hue'); if (hue) lines.push(`filter: ${filterCss(layer, cls, `hue-rotate(${r2(Number(val(hue, which)))}deg)`)}`);
    const an = tracks.find(t => t.prop === 'angle'); if (an) lines.push(`--${cls}-a: ${r2(Number(val(an, which)))}deg`);
    const ctx = makeCtx(layer, project, { cls });
    tracks.filter(t => t.prop === 'stopPos' && t.stopId).forEach(t => lines.push(`--${cls}-p-${t.stopId}: ${posCss(layer, Number(val(t, which)), ctx)}`));
    tracks.filter(t => t.prop === 'stopColor' && t.stopId).forEach(t => lines.push(`--${cls}-c-${t.stopId}: ${String(val(t, which))}`));
    return lines;
  };
  const props: string[] = [];
  const ctx = makeCtx(layer, project, { cls });
  T.forEach(t => {
    if (t.prop === 'angle') props.push(`@property --${cls}-a {\n  syntax: '<angle>';\n  inherits: false;\n  initial-value: ${r2(layer.angle)}deg;\n}`);
    if ((t.prop === 'meshX' || t.prop === 'meshY') && t.stopId) { const p = layer.mesh.points.find(x => x.id === t.stopId); if (p) props.push(`@property --${cls}-m${t.prop === 'meshX' ? 'x' : 'y'}-${t.stopId} {\n  syntax: '<percentage>';\n  inherits: false;\n  initial-value: ${r2(meshCoord(t.prop === 'meshX' ? p.x : p.y, ctx.s))}%;\n}`); }
    if (t.prop === 'stopPos' && t.stopId) { const s = layer.stops.find(x => x.id === t.stopId); if (s) props.push(`@property --${cls}-p-${t.stopId} {\n  syntax: '${propSyntax(layer, t)}';\n  inherits: false;\n  initial-value: ${posCss(layer, s.pos, ctx)};\n}`); }
    if (t.prop === 'stopColor' && t.stopId) { const s = layer.stops.find(x => x.id === t.stopId); if (s) props.push(`@property --${cls}-c-${t.stopId} {\n  syntax: '<color>';\n  inherits: false;\n  initial-value: ${rgbaString(s.color, s.alpha)};\n}`); }
  });
  const block = (w: 'from' | 'to', tracks: AnimTrack[]) => `  ${w} {\n${decl(w, tracks).map(d => `    ${d};`).join('\n')}\n  }`;
  const sharedKeyframes = sharedTracks.length ? `@keyframes ${cls}-kf {\n${block('from', sharedTracks)}\n${block('to', sharedTracks)}\n}` : '';
  const pointGroups = new Map<string, AnimTrack[]>();
  pointTracks.forEach(t => { const group = pointGroups.get(t.stopId!) ?? []; group.push(t); pointGroups.set(t.stopId!, group); });
  const pointKeyframes: string[] = [], pointShorthands: string[] = [];
  pointGroups.forEach((tracks, stopId) => {
    const name = `${cls}-point-${stopId.replace(/[^a-zA-Z0-9_-]/g, '-')}-kf`;
    const pointBlock = (which: 'from' | 'to') => `  ${which} {\n${tracks.map(t => `    --${cls}-m${t.prop === 'meshX' ? 'x' : 'y'}-${stopId}: ${r2(meshCoord(Number(val(t, which)), ctx.s))}%;`).join('\n')}\n  }`;
    pointKeyframes.push(`@keyframes ${name} {\n${pointBlock('from')}\n${pointBlock('to')}\n}`);
    pointShorthands.push(`${name} ${r2(tracks[0].duration ?? a.duration)}s ${a.easing} ${r2(a.delay)}s ${a.iterations ?? 'infinite'} ${tracks[0].direction ?? a.direction}`);
  });
  return {
    props: props.join('\n'),
    keyframes: [sharedKeyframes, ...pointKeyframes].filter(Boolean).join('\n'),
    shorthand: [
      ...(sharedTracks.length ? [`${cls}-kf ${r2(a.duration)}s ${a.easing} ${r2(a.delay)}s ${a.iterations ?? 'infinite'} ${a.direction}`] : []),
      ...pointShorthands,
    ].join(', '),
  };
}

/* ───────────────────────── layered output ───────────────────────── */

export interface LayeredOptions {
  /** CSS selector of the root element, e.g. `.gradient-canvas`, `#hero`, `[data-gradient="hero"]` */
  rootSel: string;
  names: Names;
  /** live preview: skip heavy baked images that a canvas paints instead (halftone) */
  live?: boolean;
  /** Code export: animated halftones are painted by the standalone renderer runtime. */
  halftoneCode?: boolean;
  /** print neatly (multi-line stops, comments). The live preview uses compact output. */
  pretty?: boolean; comments?: boolean;
}
const keyOf = (o: LayeredOptions, l: GradientLayer) => `${o.names.scope}-${o.names.cls(l)}`;

/** CSS rules for one layer (without the shared root rules). */
export function layerCss(layer: GradientLayer, project: GradientProject, o: LayeredOptions): string {
  const cls = o.names.cls(layer), key = keyOf(o, layer), bleed = bleedOf(layer, project.canvas), s = 1 + 2 * bleed;
  const anim = animationCss(layer, project, key);
  const decls: string[] = [];
  if (bleed > 0) decls.push(`inset: -${r2(bleed * 100, 1)}%`);
  // grid mesh exported as code: the layer holds a <canvas> that the page script paints, so it has no background image of its own
  const netCode = !o.live && usesNetCode(layer, project);
  const halftoneCode = !o.live && o.halftoneCode && usesAnimatedHalftone(layer);
  const netFx = usesNet(layer) ? netFxOf(layer.net!) : null;
  const nodeEffects = netFx?.scope === 'nodes';
  const nodeTexture = netFx?.scope === 'nodes';
  const items = halftoneCode ? [{ text: 'none', label: 'Halftone (animated canvas)' }] : layerImages(layer, project, { cls: key, live: o.live, netCode });
  const meshCtx = layer.type === 'mesh' ? makeCtx(layer, project, { cls: key }) : null;
  if (layer.type === 'mesh' && layer.mesh.base && !layer.text) decls.push(`background-color: ${layer.mesh.base}`);
  decls.push('contain: layout');
  if (layer.type === 'mesh' && !layer.text) decls.push('isolation: isolate');
  if (layer.mask.enabled) {
    if (layer.mask.curved) {
      const image = layerMaskSvgDataUri(layer.mask);
      decls.push(`mask-image: ${image}`, 'mask-size: 100% 100%', 'mask-repeat: no-repeat');
      decls.push(`-webkit-mask-image: ${image}`, '-webkit-mask-size: 100% 100%', '-webkit-mask-repeat: no-repeat');
    } else {
      const polygon = layerMaskPolygon(layer.mask);
      decls.push(`clip-path: ${polygon}`, `-webkit-clip-path: ${polygon}`);
    }
  }
  // a rotated texture overlay is larger than the layer, so the layer clips it (the preview root may not)
  const texture = layer.texture.enabled ? textureOverlay(layer.texture) : undefined;
  if (texture?.rotation) decls.push('overflow: hidden');
  if (layer.solidColor !== undefined && !layer.text) decls.push(`background-color: ${layer.solidColor}`);
  else if (layer.text || netCode || halftoneCode) decls.push('background-image: none');
  else if (layer.type !== 'mesh' && o.pretty) decls.push(`background-image:\n${items.map((it, i) => `${o.comments && items.length > 1 ? `    /* ${i + 1} · ${it.label} */\n` : ''}    ${it.parts ? formatGradient(it.parts, '    ') : it.text}`).join(',\n')}`);
  else if (layer.type !== 'mesh') decls.push(`background-image: ${items.map(i => i.text).join(', ')}`);
  if (usesHalftone(layer) || (usesNet(layer) && !netCode)) {
    // the baked SVG / grid mesh image is canvas-sized: when a blur makes the layer box larger than the canvas, keep it centred at canvas size
    const share = r2(100 / s, 3);
    decls.push(`background-size: ${bleed > 0 ? `${share}% ${share}%` : '100% 100%'}`, 'background-repeat: no-repeat', 'background-position: center');
  } else if (items[0]?.size) decls.push(`background-size: ${items[0].size}`);
  // smooth mesh field: the layer shows the baked field (what the live canvas will repaint), not the stacked radial points
  if (usesMeshField(layer) && layer.solidColor === undefined) decls.push(...meshFieldBackgroundDecls(layer, project.canvas));
  if (layer.opacity < 1) decls.push(`opacity: ${r2(layer.opacity, 3)}`);
  if (layer.blend !== 'normal') decls.push(`mix-blend-mode: ${layer.blend}`);
  const f = nodeEffects ? '' : filterCss(layer, key); if (f) decls.push(`filter: ${f}`);
  const tf = transformCss(layer, s); if (tf) { const org = originCss(layer, s); if (org) decls.push(`transform-origin: ${org}`); decls.push(`transform: ${tf}`); }
  else if (anim && originCss(layer, s)) decls.push(`transform-origin: ${originCss(layer, s)}`);
  if (anim) {
    decls.push(`animation: ${anim.shorthand}`);
    if (layer.anim.tracks.some(t => t.prop === 'x' || t.prop === 'y' || t.prop === 'scale' || t.prop === 'rotate' || t.prop === 'opacity')) decls.push('will-change: transform, opacity');
  }
  const head = o.pretty && o.comments ? `/* ${cls.replace(/^.*-(\d+)$/, '$1')} · ${layer.name}${bleed > 0 ? ' (blurred layers extend past the edge so the blur stays full)' : ''} */\n` : '';
  let css = `${head}${o.rootSel} .${cls} {\n${decls.map(d => `  ${d};`).join('\n')}\n}`;
  if (netCode) css += `\n\n${netCanvasCss(`${o.rootSel} .${cls}`, bleed)}`;
  if (halftoneCode) css += `\n\n${halftoneCanvasCss(`${o.rootSel} .${cls}`, bleed)}`;
  if (usesMeshField(layer)) css += `\n\n${meshFieldCanvasCss(`${o.rootSel} .${cls}`)}`;
  else if (layer.type === 'mesh' && meshCtx && !layer.text) {
    const points = layer.mesh.points.map((point, index) => {
      const { x: animatedX, y: animatedY } = meshCtx.ptVar.get(point.id) ?? {};
      const transform = { ...IDENTITY, ...(point.transform ?? {}) };
      const left = `calc(${animatedX ?? `${r2(meshCoord(point.x, s))}%`}${transform.x ? ` + ${r2(transform.x / s)}%` : ''})`;
      const top = `calc(${animatedY ?? `${r2(meshCoord(point.y, s))}%`}${transform.y ? ` + ${r2(transform.y / s)}%` : ''})`;
      const mid = 25 + (point.core ?? layer.mesh.core) * 0.5;
      const color = rgbaString(point.color, point.alpha);
      const fade = rgbaString(point.color, point.alpha * (1 - mid / 100));
      const background = `radial-gradient(ellipse at center, ${color} 0%, ${fade} ${r2(mid, 1)}%, ${rgbaString(point.color, 0)} 100%)`;
      const pointClass = `mesh-point-${index}`;
      const fxKey = `fx-${key}-point-${index}`;
      const filters = activeEffects(point.effects ?? []).map(effect => EFFECTS[effect.type].css(effect.params, `${fxKey}-${effect.id}`)).filter(Boolean);
      const pointTransform = [
        'translate(-50%, -50%)',
        transform.rotate ? `rotate(${r2(transform.rotate)}deg)` : '',
        transform.skewX || transform.skewY ? `skew(${r2(transform.skewX)}deg, ${r2(transform.skewY)}deg)` : '',
        transform.scale !== 1 ? `scale(${r2(transform.scale, 3)})` : '',
      ].filter(Boolean).join(' ');
      const rule = [
        'position: absolute', `left: ${left}`, `top: ${top}`,
        `width: ${r2((2 * point.size) / s)}%`,
        `height: ${r2((2 * point.size * project.canvas.w / project.canvas.h) / s)}%`,
        `background-image: ${background}`, `transform: ${pointTransform}`, 'transform-origin: center', 'mix-blend-mode: screen',
        ...(filters.length ? [`filter: ${filters.join(' ')}`] : []),
      ];
      return `${o.rootSel} .${cls} > .${pointClass} {\n${rule.map(value => `  ${value};`).join('\n')}\n}`;
    });
    if (points.length) css += `\n\n${points.join('\n\n')}`;
  }
  if (nodeEffects && activeEffects(layer.effects).length && !texture && !o.live) {
    const maskScale = 100 / s, edge = o.live ? 512 : 1280;
    const mask = netNodeFxMaskUri(layer.net!, project.canvas, 'effects', edge);
    css += `\n\n${o.rootSel} .${cls}::before {\n  content: "";\n  position: absolute;\n  inset: 0;\n  z-index: 1;\n  pointer-events: none;\n  background-image: url("${netBakeUri(layer.net!, project.canvas, edge)}");\n  background-size: ${r2(maskScale)}% ${r2(maskScale)}%;\n  background-position: center;\n  background-repeat: no-repeat;\n  filter: ${filterCss(layer, key)};\n  mask-image: url("${mask}");\n  mask-size: ${r2(maskScale)}% ${r2(maskScale)}%;\n  mask-position: center;\n  mask-repeat: no-repeat;\n  -webkit-mask-image: url("${mask}");\n  -webkit-mask-size: ${r2(maskScale)}% ${r2(maskScale)}%;\n  -webkit-mask-position: center;\n  -webkit-mask-repeat: no-repeat;\n}`;
  }
  if (layer.text) {
    const text = layer.text;
    const mergeMode = text.mergeStyle === 'color' ? 'multiply'
      : text.mergeStyle === 'depth' ? 'soft-light'
        : text.mergeStyle === 'both' ? 'multiply' : '';
    const depthFilter = text.depth > 0 && (text.mergeStyle === 'depth' || text.mergeStyle === 'both')
      ? `drop-shadow(0 ${r2(text.depth)}px ${r2(text.depth * 1.5)}px rgba(0, 0, 0, 0.6)) drop-shadow(0 -${r2(text.depth * 0.4)}px ${r2(text.depth * 0.8)}px rgba(255, 255, 255, 0.35))`
      : '';
    const textDecls = [
      'position: absolute', 'inset: 0', 'z-index: 2', 'display: flex',
      `align-items: ${text.verticalAlign === 'middle' ? 'center' : text.verticalAlign === 'bottom' ? 'flex-end' : 'flex-start'}`,
      `justify-content: ${text.align === 'left' ? 'flex-start' : text.align === 'right' ? 'flex-end' : 'center'}`,
      'width: 100%', 'height: 100%', 'box-sizing: border-box', 'white-space: pre-wrap', 'overflow-wrap: anywhere',
      `font-family: ${text.fontFamily}`, `font-size: ${r2(text.fontSize)}px`, `font-weight: ${text.fontWeight}`,
      `letter-spacing: ${r2(text.letterSpacing)}px`, `line-height: ${r2(text.lineHeight, 3)}`, `text-align: ${text.align}`,
      'color: transparent', '-webkit-text-fill-color: transparent', 'background-clip: text', '-webkit-background-clip: text',
      `background-image: ${items.map(item => item.text).join(', ')}`,
      `background-size: ${items.map(item => item.size ?? '100% 100%').join(', ')}`,
      `background-position: ${items.map(item => item.position ?? '0 0').join(', ')}`,
      ...(mergeMode ? [`mix-blend-mode: ${mergeMode}`] : []),
      ...(depthFilter ? [`filter: ${depthFilter}`] : []),
      ...(layer.solidColor !== undefined ? [`background-color: ${layer.solidColor}`] : layer.type === 'mesh' && layer.mesh.base ? [`background-color: ${layer.mesh.base}`] : []),
    ];
    css += `\n\n${o.rootSel} .${cls} > .g-text {\n${textDecls.map(value => `  ${value};`).join('\n')}\n}`;
  }
  if (texture && !(o.live && nodeTexture)) {
    // Shared helper: the tile is axis-aligned at full strength, this rule applies the opacity once, and a rotated texture rotates
    // the whole repeating overlay (oversized so it still covers the layer) — the repeat stays seamless at any angle.
    const maskScale = 100 / (1 + 2 * bleed);
    const maskSize = texture.rotation ? `${r2(maskScale / 3)}% ${r2(maskScale / 3)}%` : `${r2(maskScale)}% ${r2(maskScale)}%`;
    const nodeMaskSize = `${r2(maskScale)}% ${r2(maskScale)}%`;
    const nodeMask = nodeTexture && usesNet(layer) ? netNodeFxMaskUri(layer.net!, project.canvas, 'texture', o.live ? 512 : 1280) : '';
    const mask = nodeMask
      ? `\n  mask-image: url("${nodeMask}");\n  mask-size: ${nodeMaskSize};\n  mask-position: center;\n  mask-repeat: no-repeat;\n  -webkit-mask-image: url("${nodeMask}");\n  -webkit-mask-size: ${nodeMaskSize};\n  -webkit-mask-position: center;\n  -webkit-mask-repeat: no-repeat;`
      : layer.text ? `\n  mask-image: ${textMaskDataUri(layer.text, project.canvas.w, project.canvas.h)};\n  mask-size: ${maskSize};\n  mask-position: center;\n  mask-repeat: no-repeat;\n  -webkit-mask-image: ${textMaskDataUri(layer.text, project.canvas.w, project.canvas.h)};\n  -webkit-mask-size: ${maskSize};\n  -webkit-mask-position: center;\n  -webkit-mask-repeat: no-repeat;` : '';
    const textureImage = nodeMask ? `url("${textureLayerDataUri(layer.texture, project.canvas)}")` : texture.dataUri;
    const textureLayout = nodeMask
      ? `inset: 0;\n  background-size: ${nodeMaskSize};\n  background-position: center;\n  background-repeat: no-repeat;`
      : `inset: ${texture.rotation ? '-100%' : '0'};\n  background-size: ${r2(texture.size)}px ${r2(texture.size)}px;\n  background-position: ${texture.offsetX}px ${texture.offsetY}px;`;
    const textureTransform = !nodeMask && texture.rotation ? `\n  transform: rotate(${r2(texture.rotation)}deg);` : '';
    if (nodeEffects && activeEffects(layer.effects).length && !o.live) css += `\n\n${o.rootSel} .${cls}::before {\n  content: "";\n  position: absolute;\n  inset: 0;\n  z-index: 1;\n  pointer-events: none;\n  background-image: url("${netBakeUri(layer.net!, project.canvas, o.live ? 512 : 1280)}");\n  background-size: ${maskScale}% ${maskScale}%;\n  background-position: center;\n  background-repeat: no-repeat;\n  filter: ${filterCss(layer, key)};\n  mask-image: url("${netNodeFxMaskUri(layer.net!, project.canvas, 'effects', o.live ? 512 : 1280)}");\n  mask-size: ${maskScale}% ${maskScale}%;\n  mask-position: center;\n  mask-repeat: no-repeat;\n  -webkit-mask-image: url("${netNodeFxMaskUri(layer.net!, project.canvas, 'effects', o.live ? 512 : 1280)}");\n  -webkit-mask-size: ${maskScale}% ${maskScale}%;\n  -webkit-mask-position: center;\n  -webkit-mask-repeat: no-repeat;\n}`;
    css += `\n\n${o.rootSel} .${cls}::after {\n  content: "";\n  position: absolute;\n  ${textureLayout}\n  pointer-events: none;\n  background-image: ${textureImage};\n  opacity: ${r2(texture.opacity, 3)};\n  mix-blend-mode: ${texture.blend};${textureTransform}${mask}\n}`;
  }
  if (anim) css = `${anim.props ? `${anim.props}\n\n` : ''}${css}\n\n${anim.keyframes}`;
  return css;
}

/** Declarations that size the root element, from the user's output settings. */
export function sizeDecls(project: GradientProject): string[] {
  const out = outputOf(project), d: string[] = [];
  if (!out.includeSize) return d;
  const val = (v: number, u: string) => (u === 'auto' ? 'auto' : `${r2(v)}${u}`);
  d.push(`width: ${val(out.width.value, out.width.unit)}`);
  if (!out.responsive && out.height.unit !== 'auto') d.push(`${out.height.prop}: ${val(out.height.value, out.height.unit)}`);
  return d;
}

const responsiveDecls = (project: GradientProject) => outputOf(project).responsive
  ? [`aspect-ratio: ${project.canvas.w} / ${project.canvas.h}`]
  : [];

export const rootCss = (project: GradientProject, o: LayeredOptions) => {
  const decls = ['position: relative', 'isolation: isolate', 'overflow: hidden', ...sizeDecls(project), ...responsiveDecls(project), ...(project.background ? [`background-color: ${project.background}`] : [])];
  const prefix = cssIdentifier(outputOf(project).layerPrefix, 'layer');
  return `${o.pretty && o.comments ? '/* Container */\n' : ''}${o.rootSel} {\n${decls.map(x => `  ${x};`).join('\n')}\n}\n\n${o.rootSel} > .${prefix} {\n  position: absolute;\n  inset: 0;\n  pointer-events: none;\n}`;
};

/** Root selector + opening tag attributes for the user's naming choice. */
export function selectorFor(project: GradientProject) {
  const o = outputOf(project), name = o.selector.trim() || 'gradient-canvas', val = o.attrValue.trim();
  const clean = cssIdentifier(name, 'gradient-canvas');
  if (o.selectorType === 'id') return { sel: `#${clean}`, attr: `id="${clean}"`, scope: clean };
  if (o.selectorType === 'attribute') {
    const attribute = name.replace(/[^a-zA-Z0-9_.:-]/g, '-').replace(/-+/g, '-') || 'data-gradient';
    const attrName = /^[a-zA-Z_]/.test(attribute) ? attribute : `data-${attribute}`;
    const cssValue = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r\f]/g, ' ');
    const htmlValue = val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return { sel: `[${attrName}="${cssValue}"]`, attr: `${attrName}="${htmlValue}"`, scope: cssIdentifier(`${attrName}-${val}`, 'gradient') };
  }
  return { sel: `.${clean}`, attr: `class="${clean}"`, scope: clean };
}

/** What goes inside a layer's element in exported markup: text, the mesh-field canvas, or the stacked mesh points. */
export function layerInnerHtml(l: GradientLayer, project: GradientProject, animationKey?: string, animationScale = 1, halftoneCode = false): string {
  if (l.text) return `<span class="g-text">${htmlEscape(l.text.content)}</span>`;
  if (halftoneCode) {
    const canvas = halftoneCanvasHtml(l, project);
    if (canvas) return canvas;
  }
  if (usesMeshField(l)) return meshFieldCanvasHtml(l, project.canvas, animationKey ? { key: animationKey, scale: animationScale } : undefined);
  if (usesNetCode(l, project)) return netCanvasHtml(l, project.canvas);
  if (l.type === 'mesh') return [...l.mesh.points].map((point, index) => ({ point, index })).reverse().map(({ index }) => `<i class="mesh-point-${index}"></i>`).join('');
  return '';
}

export interface LayeredBuildOptions {
  /** Section-background flavour: an out-of-flow box that fills the section it is pasted into (see backgroundOutput.ts). */
  background?: boolean;
  /** Section-overlay flavour: an out-of-flow box above the section's content. */
  overlay?: boolean;
  halftoneCode?: boolean;
}

export function layeredOutput(project: GradientProject, build: LayeredBuildOptions = {}) {
  const out = outputOf(project), root = selectorFor(project), prefix = cssIdentifier(out.layerPrefix.trim(), 'layer');
  const names = ordinalNames(project, prefix, root.scope), o: LayeredOptions = { rootSel: root.sel, names, pretty: true, comments: out.comments, halftoneCode: build.halftoneCode };
  const visible = project.layers.filter(l => l.visible);
  const defs = effectDefs(project, names);
  const anyAnim = visible.some(l => l.anim.enabled && l.anim.tracks.length);
  const rows = [...visible].reverse().map(l => {
    const animationKey = `${names.scope}-${names.cls(l)}`;
    const animationScale = 1 + 2 * bleedOf(l, project.canvas);
    return `  <i class="${prefix} ${names.cls(l)}">${layerInnerHtml(l, project, animationKey, animationScale, build.halftoneCode)}</i>`;
  });
  const placement = build.background ? ` ${BG_ATTRIBUTE}` : build.overlay ? ` ${OVERLAY_ATTRIBUTE}` : '';
  const html = `<div ${root.attr}${placement} aria-hidden="true">\n${rows.join('\n')}${defs ? `\n  <svg width="0" height="0" style="position:absolute"><defs>${defs}</defs></svg>` : ''}\n</div>`;
  const sectionLayer = !!build.background || !!build.overlay;
  const percentHeightHost = !sectionLayer && out.includeSize && !out.responsive && out.height.unit === '%'
    ? 'html, body { height: 100%; margin: 0; }'
    : '';
  const rootRules = build.background
    ? backgroundRootCss(project, root.sel, { comments: out.comments, staged: false, prefix })
    : build.overlay ? overlayRootCss(project, root.sel, { comments: out.comments, staged: false, prefix }) : rootCss(project, o);
  const css = [percentHeightHost, rootRules, ...[...visible].reverse().map(l => layerCss(l, project, o)), ...(anyAnim ? [`${out.comments ? '/* Respect reduced-motion preferences */\n' : ''}@media (prefers-reduced-motion: reduce) {\n  ${root.sel} .${prefix} { animation: none; }\n}`] : [])].filter(Boolean).join('\n\n');
  const script = [meshFieldScript(project), netScript(project), build.halftoneCode ? halftoneScript(project) : ''].filter(Boolean).join('\n\n');
  return { html, css, script, all: `${html}\n\n<style>\n${css.split('\n').map(x => (x ? `  ${x}` : x)).join('\n')}\n</style>${script ? `\n\n<script>\n${script}\n</script>` : ''}` };
}

/* ───────────────────────── flat output ───────────────────────── */

/** Fold transforms into the gradient where CSS can express them; report what cannot be expressed. */
function flatten(layer: GradientLayer, warnings: string[], flatTexture: boolean): GradientLayer {
  const l: GradientLayer = JSON.parse(JSON.stringify(layer)), t = l.transform;
  const name = `“${l.name}”`;
  if (l.mask.enabled) warnings.push(`${name}: custom layer shape needs layered output`);
  if (activeEffects(l.effects).length) warnings.push(`${name}: effects (blur/filters) need layered output`);
  if (l.text) warnings.push(`${name}: text needs layered output`);
  if (usesMeshField(l)) warnings.push(`${name}: the smooth mesh field is a baked image here; layered output also repaints it live and keeps the warp animation`);
  if (l.texture.enabled && !flatTexture) warnings.push(`${name}: texture overlay needs layered output`);
  if (l.anim.enabled && l.anim.tracks.length) warnings.push(`${name}: animation needs layered output`);
  if (t.skewX || t.skewY) warnings.push(`${name}: skew needs layered output`);
  if (usesHalftone(l)) {
    warnings.push(`${name}: the halftone is exported as a still-frame SVG image (live animation and pointer routes are not part of CSS output)`);
    if (t.rotate || t.x || t.y || t.scale !== 1 || t.skewX || t.skewY) warnings.push(`${name}: transforming a halftone needs layered output`);
    l.transform = { x: 0, y: 0, scale: 1, rotate: 0, skewX: 0, skewY: 0 };
    return l;
  }
  if (usesNet(l)) {
    warnings.push(`${name}: the grid mesh is a baked image in flat CSS; layered output can paint it as code instead (no image, always sharp, animated deformations keep playing)`);
    if (t.rotate || t.x || t.y || t.scale !== 1 || t.skewX || t.skewY) warnings.push(`${name}: transforming a grid mesh needs layered output`);
    l.transform = { x: 0, y: 0, scale: 1, rotate: 0, skewX: 0, skewY: 0 };
    return l;
  }
  if (l.type === 'noise') { if (t.rotate || t.x || t.y || t.scale !== 1) warnings.push(`${name}: transforming grain needs layered output`); l.transform = { x: 0, y: 0, scale: 1, rotate: 0, skewX: 0, skewY: 0 }; return l; }
  if (l.type === 'mesh') {
    if (t.rotate) warnings.push(`${name}: rotating a mesh needs layered output`);
    l.mesh.points.forEach(p => {
      if (activeEffects(p.effects ?? []).length) warnings.push(`${name}: point effects need layered output`);
      const pointTransform = { ...IDENTITY, ...(p.transform ?? {}) };
      if (pointTransform.rotate || pointTransform.skewX || pointTransform.skewY) warnings.push(`${name}: rotated or skewed points need layered output`);
      p.x += pointTransform.x;
      p.y += pointTransform.y;
      p.size *= pointTransform.scale;
      p.transform = { ...IDENTITY };
    });
    l.transform = { x: 0, y: 0, scale: 1, rotate: 0, skewX: 0, skewY: 0 };
    return l;
  }
  if (t.rotate) {
    if (l.type === 'linear' || l.type === 'conic') l.angle += t.rotate;
    else if (l.shape === 'ellipse') warnings.push(`${name}: rotating an ellipse needs layered output`);
  }
  if (t.x || t.y) {
    if (l.type === 'linear') warnings.push(`${name}: moving a linear gradient needs layered output`);
    else { l.cx += t.x; l.cy += t.y; }
  }
  if (t.scale !== 1) {
    if (l.type === 'radial') { l.rx *= t.scale; l.ry *= t.scale; }
    else if (l.type === 'linear') l.stops.forEach(s => { s.pos = 50 + (s.pos - 50) * t.scale; });
    if (l.repeating && l.type !== 'radial') l.repeat.size *= t.scale;
  }
  l.transform = { x: 0, y: 0, scale: 1, rotate: 0, skewX: 0, skewY: 0 };
  return l;
}

export function flatOutput(project: GradientProject) {
  const warnings: string[] = [];
  const visible = project.layers.filter(l => l.visible);
  const flatTexture = visible.length === 1
    && visible[0].opacity === 1
    && visible[0].blend === 'normal'
    && isIdentityTransform(visible[0]);
  const vis = visible.map(l => ({ src: l, flat: flatten(l, warnings, flatTexture) }));
  const solidBase = vis.length === 1 && vis[0].src.solidColor !== undefined
    && vis[0].src.opacity === 1 && vis[0].src.blend === 'normal'
    && !activeEffects(vis[0].src.effects).length
    && !(vis[0].src.anim.enabled && vis[0].src.anim.tracks.length) && isIdentityTransform(vis[0].src)
    ? vis[0].src.solidColor
    : undefined;
  type Row = { item: ImageItem; blend: string; layer: string };
  const rows: Row[] = [];
  vis.forEach(({ src, flat }) => {
    if (src.texture.enabled) {
      const texture = src.texture, tile = Math.max(1, texture.scale);
      const offsetX = Math.round(texture.seed * 13 + texture.offsetX) % Math.round(tile);
      const offsetY = Math.round(texture.seed * 7 + texture.offsetY) % Math.round(tile);
      rows.push({
        item: {
          text: textureDataUri(texture, texture.opacity * src.opacity),
          label: `${src.name} texture`,
          size: `${r2(tile)}px ${r2(tile)}px`,
          position: `${offsetX}px ${offsetY}px`,
        },
        blend: texture.blend,
        layer: src.name,
      });
    }
    if (solidBase === undefined) {
      layerImages(flat, project, { alphaMul: src.opacity, flat: true }).forEach(item => rows.push({ item, blend: src.blend, layer: src.name }));
    }
  });
  const out = outputOf(project), anyBlend = rows.some(r => r.blend !== 'normal'), anySize = rows.some(r => r.item.size);
  const anyPosition = rows.some(r => r.item.position);
  const fns = rows.map(r => r.item.text);
  const sizes = rows.map(r => r.item.size ?? 'auto');
  const positions = rows.map(r => r.item.position ?? '0% 0%');
  const backgroundColor = solidBase ?? project.background;
  const imageBlock = () => `background-image:\n${rows.map((r, i) => `${out.comments && rows.length > 1 ? `  /* ${i + 1} · ${r.layer}${r.item.label !== r.layer && !r.item.label.startsWith(r.layer) ? ` — ${r.item.label.toLowerCase()}` : ''} */\n` : ''}  ${r.item.parts ? formatGradient(r.item.parts, '  ') : r.item.text}`).join(',\n')};`;
  /** The important properties only: background-color / background-image (+ blend / size when used). */
  const properties = (indent = '') => [
    ...responsiveDecls(project).map(d => `${d};`),
    ...(backgroundColor ? [`background-color: ${backgroundColor};`] : []),
    ...(rows.length ? [imageBlock()] : []),
    ...(anySize ? [`background-size: ${sizes.join(', ')};`] : []),
    ...(anyPosition ? [`background-position: ${positions.join(', ')};`] : []),
    ...(anyBlend ? [`background-blend-mode: ${[...rows.map(r => r.blend)].join(', ')};`] : []),
  ].join('\n').split('\n').map(l => (l ? `${indent}${l}` : l)).join('\n') || `${indent}background: transparent;`;
  const sel = selectorFor(project).sel;
  const full = `${sel} {\n${[...sizeDecls(project).map(d => `  ${d};`), properties('  ')].join('\n')}\n}`;
  return {
    css: properties(), full, properties: properties(), value: fns.join(', '), fns,
    blends: rows.map(r => r.blend), sizes, positions, backgroundSize: anySize ? sizes.join(', ') : undefined,
    backgroundPosition: anyPosition ? positions.join(', ') : undefined,
    backgroundColor, warnings, needsLayers: warnings.length > 0,
  };
}

/** Plain-language notes shown above the code. */
export function analyseOutput(project: GradientProject) {
  const f = flatOutput(project);
  return { warnings: f.warnings, needsLayers: f.needsLayers };
}

/** Inline-style version of the flat output (used for lightweight thumbnails). */
export function flatStyle(project: GradientProject) {
  const f = flatOutput(project);
  return {
    backgroundImage: f.fns.join(', ') || undefined,
    backgroundColor: f.backgroundColor || undefined,
    backgroundBlendMode: f.blends.some(b => b !== 'normal') ? f.blends.join(', ') : undefined,
    backgroundSize: f.backgroundSize,
    backgroundPosition: f.backgroundPosition,
  };
}

/** Which output reproduces the preview exactly? */
export const needsLayered = (project: GradientProject) => flatOutput(project).needsLayers;

/* ───────────────────────── variables ───────────────────────── */

export function variablesOutput(project: GradientProject, prefix = 'gradient') {
  const flat = flatOutput(project);
  const sel = selectorFor(project).sel;
  const lines = flat.fns.map((f, i) => `  --${prefix}-layer-${flat.fns.length - i}: ${f};`).reverse();
  const refs = flat.fns.map((_, i) => `var(--${prefix}-layer-${flat.fns.length - i})`);
  const base = flat.backgroundColor ? `  --${prefix}-base: ${flat.backgroundColor};\n` : '';
  const all = [...refs, ...(flat.backgroundColor ? [`var(--${prefix}-base)`] : [])];
  const blendLine = flat.blends.some(b => b !== 'normal') ? `  background-blend-mode: ${flat.blends.join(', ')};\n` : '';
  const sizeLine = flat.backgroundSize ? `  background-size: ${flat.backgroundSize};\n` : '';
  const positionLine = flat.backgroundPosition ? `  background-position: ${flat.backgroundPosition};\n` : '';
  const responsiveLine = responsiveDecls(project).map(d => `  ${d};\n`).join('');
  const sizesForRoot = [...sizeDecls(project).map(d => `  ${d};\n`), responsiveLine].join('');
  return `:root {\n  /* One variable per layer */\n${lines.join('\n')}\n${base}\n  /* All layers together */\n  --${prefix}-primary: ${all.join(',\n    ')};\n}\n\n/* Usage */\n${sel} {\n  background: var(--${prefix}-primary);\n${blendLine}${sizeLine}${positionLine}${sizesForRoot}}`;
}

export function animationOnly(project: GradientProject) {
  const o = outputOf(project), root = selectorFor(project), names = ordinalNames(project, cssIdentifier(o.layerPrefix, 'layer'), root.scope), out: string[] = [];
  project.layers.filter(l => l.visible).reverse().forEach(l => { const key = `${names.scope}-${names.cls(l)}`, a = animationCss(l, project, key); if (a) out.push([o.comments ? `/* ${l.name} */` : '', a.props, a.keyframes, `${root.sel} .${names.cls(l)} {\n  animation: ${a.shorthand};\n}`].filter(Boolean).join('\n\n')); });
  return out.join('\n\n') || '/* No animation tracks yet — enable Animation on a layer and add a track. */';
}

export const degToRad = rad;
