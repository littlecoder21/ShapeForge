import { clamp, curve, DEFAULT_CURVE } from './math';
import {
  EXPORT_PROFILES, HALFTONE_VERSION, HT_BLENDS, MORPH_DRIVES, SHAPE_ORIENTATIONS, WARP_TYPES, ZONE_SHAPES, type AdvancedConfig, type ComposeConfig, type DensityBlend, type DensityConfig, type DensityOp, type DensityOpType, type DensitySourceKind, type DensityZone,
  type ExportProfile, type HybridBlend, type HybridSource, type PaintMap, type PatternRegion, type RegionBlend, type RegionMode, type ShapeBehavior, type WarpBlend, type WarpConfig, type WarpItem,
  type WarpType, type ZoneConfig, type ZoneCurvePoint, type ZoneInfluence, type ZoneShape, type AnimConfig, type AnimTrack, type ColorConfig, type CurveKind, type CurveSpec, type DeformItem, type DeformType,
  type FieldConfig, type FieldTarget, type HalftoneDoc, type HalftoneLayer, type HTBlend, type InkConfig, type MappingConfig, type MaskConfig, type ModConfig,
  type MorphConfig, type PatternConfig, type PatternType, type RampStop, type Route, type ShapeConfig, type ShapeType, type SizeConfig, type SourceMeta, type SourceSpec, type ToneConfig,
} from './types';
import { defaultProc, normalizeProc, normalizeSvgOptions } from './sourceProc';
import { isSvgDataUrl, isVerifiedSvgUrl, sanitizeSvgDataUrl } from './svgSafe';

/* Defaults and validation. `normalizeDoc` accepts anything (an old project, a hand-edited preset, garbage) and returns a
 * complete, in-range document, so the engine never has to defend against missing or out-of-range values. */

let counter = 0;
export const hid = (prefix = 'h') => `${prefix}${Date.now().toString(36).slice(-4)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

export const FIELD_TARGET_IDS: FieldTarget[] = ['position', 'size', 'spacing', 'rotation', 'shape', 'opacity', 'color', 'density', 'distortion', 'deformation'];
export const emptyTargets = (): Record<FieldTarget, number> => ({ position: 0, size: 0, spacing: 0, rotation: 0, shape: 0, opacity: 0, color: 0, density: 0, distortion: 0, deformation: 0 });

export const defaultSource = (over: Partial<SourceSpec> = {}): SourceSpec => ({
  kind: 'linear', value: 0.5, ax: 50, ay: 0, bx: 50, by: 100, cx: 50, cy: 50, radius: 60, angle: 0, scale: 120, repeats: 1, lobes: 8, lobeDepth: 0.25,
  octaves: 4, warp: 0, seed: 7, softness: 0.1, steps: 0, contrast: 1, gamma: 1, invert: false,
  ramp: [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }],
  text: 'HALFTONE', fontFamily: 'Arial, sans-serif', fontWeight: 800, imageData: '', fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0, ...over,
});
export const defaultTone = (over: Partial<ToneConfig> = {}): ToneConfig => ({
  brightness: 0, contrast: 0, gamma: 1, midpoint: 0.5, levelsLo: 0, levelsHi: 1, thresholdOn: false, threshold: 0.5, thresholdSoft: 0.05, quantize: 0, smoothness: 0,
  invert: false, clampMin: 0, clampMax: 1, curve: curve(), ...over,
});
export const defaultSize = (over: Partial<SizeConfig> = {}): SizeConfig => ({
  mode: 'tone', min: 0, max: 18, unit: 'px', multiplier: 1, rangeLo: 0, rangeHi: 1, areaPreserving: true, allowOverlap: false, curve: curve(),
  growth: 0, falloff: 0, highlightSuppress: 0, shadowExpand: 0, dotGain: 0, variation: 0, edgeSensitivity: 0, toneInfluence: 0, manual: 0.6, angle: 90, frequency: 4, phase: 0, ...over,
});
export const defaultMask = (over: Partial<MaskConfig> = {}): MaskConfig => ({ enabled: false, source: defaultSource({ kind: 'radial', radius: 50 }), threshold: 0.5, softness: 0.2, invert: false, ...over });
export const defaultMapping = (over: Partial<MappingConfig> = {}): MappingConfig => ({ source: defaultSource(), tone: defaultTone(), size: defaultSize(), routes: [], mask: defaultMask(), ...over });
export const defaultRoute = (over: Partial<Route> = {}): Route => ({ id: hid('r'), enabled: true, source: 'noise', target: 'position', amount: 0.5, offset: 0, invert: false, scale: 200, angle: 0, curve: curve(), ...over });

export const defaultPattern = (over: Partial<PatternConfig> = {}): PatternConfig => ({
  type: 'square', spacingX: 18, spacingY: 18, uniform: true, scale: 1, rotation: 45, skew: 0, offsetX: 0, offsetY: 0, originX: 50, originY: 50,
  density: 1, stagger: 0.5, randomness: 0, jitter: 0, sizeJitter: 0, rotationJitter: 0, bias: 0, symmetry: 6, subdivision: 1,
  frequency: 3, amplitude: 24, phase: 0, arms: 12, twist: 0.35, clusters: 40, iterations: 3, dualAngle: 30, dualScale: 1.4, axes: 3,
  hybridA: 'hex', hybridB: 'concentric', hybridMix: 0.5, curvature: 0.4, relax: 2, mirror: true, seed: 7, repeat: 1, invert: false, minDistance: 0, ...over,
});

export const defaultMorph = (over: Partial<MorphConfig> = {}): MorphConfig => ({ enabled: false, target: 'square', amount: 0.5, curve: curve(), variation: 0, drive: 'constant', ...over });
export const defaultDeform = (type: DeformType = 'squeeze', over: Partial<DeformItem> = {}): DeformItem => ({
  id: hid('d'), enabled: true, type, amount: 0.3, xStrength: 1, yStrength: 1, frequency: 3, phase: 0, scale: 1, smoothness: 0.5, direction: 0, edge: 0, center: 0, randomness: 0.3, seed: 3, spatial: 'none', ...over,
});
export const defaultShape = (over: Partial<ShapeConfig> = {}): ShapeConfig => ({
  type: 'circle', width: 1, height: 1, rotation: 0, orientation: 'fixed', cornerRadius: 0, roundness: 0, smoothness: 0.5, sides: 6, points: 5, innerRatio: 0.45, arms: 8,
  irregularity: 0.25, edgeIrregularity: 0.1, hollow: 0, innerScale: 0.55, fill: true, stroke: false, strokeWidth: 1, strokeColor: '#000000',
  variationShapes: [], variation: 0, morph: defaultMorph(), deform: [], customPath: 'M0 -50L50 40L-50 40Z', customPoints: [[0, -0.5], [0.5, 0.4], [-0.5, 0.4]], seed: 11, behavior: defaultBehavior(), ...over,
});

export const defaultField = (type: FieldConfig['type'] = 'radial', over: Partial<FieldConfig> = {}): FieldConfig => ({
  id: hid('f'), name: '', enabled: true, type, x: 50, y: 50, radius: 40, strength: 0.6, direction: 0, frequency: 3, phase: 0, speed: 0.2, scale: 160,
  falloff: 'smooth', smoothness: 0.5, influence: 1, attenuation: 0, blend: 'add', seed: 5, color: '#ff2d6f',
  targets: { ...emptyTargets(), size: 0.6 }, ...over,
});

export const defaultInk = (over: Partial<InkConfig> = {}): InkConfig => ({
  id: hid('i'), name: 'Ink', enabled: true, channel: 'darkness', weights: [0.3, 0.59, 0.11], color: '#111111', colorFrom: 'ink', opacity: 1, blend: 'normal',
  patternType: '', angle: 0, spacing: 1, scale: 1, offsetX: 0, offsetY: 0, shapeType: '', sizeMul: 1, threshold: 0, contrast: 0, gamma: 1, density: 1, rotation: 0,
  curve: curve(), regX: 0, regY: 0, source: null, ...over,
});
export const defaultColor = (over: Partial<ColorConfig> = {}): ColorConfig => ({
  mode: 'mono', inks: [defaultInk({ name: 'Black' })], gradientInk: [{ pos: 0, color: '#1d4ed8' }, { pos: 1, color: '#f43f5e' }],
  palette: ['#0f172a', '#e11d48', '#f59e0b', '#14b8a6'], printMode: 'artistic', misalign: 0, bleed: 0, spread: 0, gain: 0, overprint: true, seed: 5, ...over,
});
export const defaultMod = (over: Partial<ModConfig> = {}): ModConfig => ({
  id: hid('m'), enabled: true, source: 'sine', target: 'size', amount: 0.3, frequency: 2, speed: 0.25, phase: 0, direction: 0, offset: 0, rangeLo: 0, rangeHi: 1,
  curve: curve(), blend: 'add', seed: 9, fieldId: '', ...over,
});
export const defaultTrack = (over: Partial<AnimTrack> = {}): AnimTrack => ({
  id: hid('t'), enabled: true, target: 'rotation', amplitude: 15, frequency: 1, phase: 0, direction: 0, sync: true, keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }], ...over,
});
export const defaultAnim = (over: Partial<AnimConfig> = {}): AnimConfig => ({ enabled: false, mode: 'oscillate', duration: 8, speed: 1, start: 0, end: 1, loop: true, easing: 'ease-in-out', tracks: [], ...over });
export const defaultAdvanced = (over: Partial<AdvancedConfig> = {}): AdvancedConfig => ({ maxElements: 60000, detail: 48, maxDisplace: 1.5, antialias: true, cull: true, exportProfile: 'balanced', adaptiveQuality: true, ...over });

/* ───────────── zones / warp / density / compose / regions: defaults ───────────── */

export const DEFAULT_ZONE_CURVE_POINTS: ZoneCurvePoint[] = [
  [0, -1], [0.72, -0.72], [1, 0], [0.72, 0.72], [0, 1], [-0.72, 0.72], [-1, 0], [-0.72, -0.72],
];
export const defaultZone = (over: Partial<ZoneConfig> = {}): ZoneConfig => ({
  shape: 'circle', x: 50, y: 50, width: 30, height: 20, rotation: 0, feather: 0.4, falloff: 'smooth', invert: false, source: null, threshold: 0.5,
  curvePoints: DEFAULT_ZONE_CURVE_POINTS.map(p => [...p] as ZoneCurvePoint), ...over,
});
export const defaultInfluence = (over: Partial<ZoneInfluence> = {}): ZoneInfluence => ({ enabled: false, zone: defaultZone(), amount: 1, ...over });
export const defaultBehavior = (over: Partial<ShapeBehavior> = {}): ShapeBehavior => ({
  align: 'none', alignAmount: 1, alignOffset: 0, alignScale: 240,
  stretchEnabled: false, stretchAxis: 'orientation', stretchAmount: 0.6, stretchAngle: 0, stretchTone: 0, stretchMax: 3,
  distribution: 'random', distributionScale: 200,
  spatialAmount: 0, spatialScale: 260, spatialSize: 0.5, spatialRotation: 0.5,
  irregularity: 0, irregularityScale: 160,
  influence: defaultInfluence(), ...over,
});

export const defaultWarpItem = (type: WarpType = 'wave', over: Partial<WarpItem> = {}): WarpItem => ({
  id: hid('w'), name: '', enabled: true, type, strength: 1, amplitude: 28, scale: 220, frequency: 1, direction: 0, phase: 0, octaves: 3,
  x: 50, y: 50, radius: 45, falloff: 'smooth', blend: 'add', seed: 3, fieldId: '', influence: defaultInfluence(), ...WARP_TYPE_DEFAULTS[type], ...over,
});
/** values that make a freshly added warp of this type visible and sensible */
export const WARP_TYPE_DEFAULTS: Partial<Record<WarpType, Partial<WarpItem>>> = {
  wave: { amplitude: 26, scale: 200, direction: 0 }, radial: { amplitude: 18, scale: 90 }, twist: { strength: 0.8, radius: 55 }, turbulence: { amplitude: 34, scale: 180, octaves: 3 },
  curl: { amplitude: 40, scale: 260, octaves: 3 }, pinch: { strength: 0.7, radius: 40 }, bulge: { strength: 0.7, radius: 40 }, perspective: { strength: 0.8, direction: 90 },
  stretch: { strength: 0.8, radius: 70, direction: 0 }, swirl: { strength: 1, radius: 40 }, field: { amplitude: 30, strength: 1 },
};
export const defaultWarp = (over: Partial<WarpConfig> = {}): WarpConfig => ({ enabled: false, items: [], follow: true, ...over });

const OP_AMOUNT: Partial<Record<DensityOpType, number>> = { invert: 1, threshold: 1, remap: 1, smooth: 1, quantize: 1, falloff: 0.8, multiply: 0.6, offset: 0.2 };
export const defaultDensityOp = (type: DensityOpType = 'increase', over: Partial<DensityOp> = {}): DensityOp => ({
  id: hid('o'), name: '', enabled: true, type, amount: OP_AMOUNT[type] ?? 0.5, source: type === 'falloff' || type === 'invert' || type === 'threshold' || type === 'remap' || type === 'smooth' || type === 'quantize' || type === 'clamp' ? 'none' : 'noise', scale: 220, angle: 0, cx: 50, cy: 50, radius: 50, seed: 4, invert: false, curve: curve(),
  lo: 0, hi: 1, outLo: 0, outHi: 1, threshold: 0.5, softness: 0.1, steps: 4, influence: defaultInfluence(), ...over,
});
export const defaultDensityZone = (over: Partial<DensityZone> = {}): DensityZone => ({
  id: hid('z'), name: '', enabled: true, zone: defaultZone(), strength: 1, multiplier: 0.4, offset: 0, blend: 'multiply', ...over,
});
export const PAINT_LONG_SIDE = 96;
export const emptyPaint = (w = PAINT_LONG_SIDE, h = 72): PaintMap => ({ w, h, density: '', size: '', spacing: '' });
export const defaultDensity = (over: Partial<DensityConfig> = {}): DensityConfig => ({ enabled: false, ops: [], zones: [], paint: emptyPaint(), paintEnabled: true, paintStrength: 1, infill: true, ...over });

export const defaultHybridSource = (type: PatternType = 'hex', over: Partial<HybridSource> = {}): HybridSource => ({
  id: hid('hs'), name: '', enabled: true, type, weight: 1, blend: 'union', offsetX: 0, offsetY: 0, scale: 1, rotation: 0, seed: 5, spacing: 1, density: 1,
  mask: { enabled: false, zone: defaultZone() }, fieldScale: 220, fieldSeed: 8, ...over,
});
export const defaultCompose = (over: Partial<ComposeConfig> = {}): ComposeConfig => ({ enabled: false, includeBase: true, tolerance: 0.35, sources: [], ...over });

export const defaultRegion = (over: Partial<PatternRegion> = {}): PatternRegion => ({
  id: hid('rg'), name: '', enabled: true, zone: defaultZone({ shape: 'ellipse', width: 28, height: 22, feather: 0.35 }), patternType: '', mode: 'replace', spacing: 1, rotation: 0, seed: 9,
  density: 1, dotSize: 1, variation: 0, tone: 0, warpInfluence: 1, opacity: 1, blend: 'normal', ...over,
});

export function defaultLayer(over: Partial<HalftoneLayer> = {}): HalftoneLayer {
  return {
    id: hid('hl'), name: 'Halftone', visible: true, locked: false, solo: false, group: '', opacity: 1, blend: 'normal', seed: 7,
    pointerEffect: { style: 'none', radius: 140, strength: 0.7 },
    pattern: defaultPattern(), shape: defaultShape(), mapping: defaultMapping(), fields: [], color: defaultColor(), modulation: [], animation: defaultAnim(), advanced: defaultAdvanced(),
    warp: defaultWarp(), density: defaultDensity(), compose: defaultCompose(), regions: [],
    ...over,
  };
}
export function defaultDoc(over: Partial<HalftoneDoc> = {}): HalftoneDoc {
  const layer = defaultLayer();
  return { version: HALFTONE_VERSION, layers: [layer], selected: layer.id, paper: { enabled: true, color: '#f7f4ec', imageData: '', imageFit: 'cover' }, seed: 7, time: 0, quality: 'auto', pointer: { x: 50, y: 50 }, ...over };
}

/* ───────────── colour-mode → ink list ───────────── */

export const SCREEN_ANGLES = { cyan: 15, magenta: 75, yellow: 0, black: 45 } as const;

/** The standard ink set for a colour mode. The result is an ordinary editable list. */
export function inksForMode(mode: ColorConfig['mode'], palette: string[], printMode: 'print' | 'artistic'): InkConfig[] {
  const p = (i: number) => palette[i % Math.max(1, palette.length)] ?? '#111111';
  const blend: HTBlend = printMode === 'print' ? 'multiply' : 'normal';
  switch (mode) {
    case 'mono': return [defaultInk({ name: 'Black', color: '#111111' })];
    case 'single': return [defaultInk({ name: 'Ink', color: p(0) })];
    case 'duotone': return [
      defaultInk({ name: 'Shadow ink', color: p(0), angle: 15, blend, curve: curve({ kind: 'ease-in' }) }),
      defaultInk({ name: 'Mid ink', color: p(1), angle: 75, blend, curve: curve({ kind: 'ease-out' }), sizeMul: 0.85 }),
    ];
    case 'tritone': return [
      defaultInk({ name: 'Shadow ink', color: p(0), angle: 45, blend, curve: curve({ kind: 'ease-in' }) }),
      defaultInk({ name: 'Mid ink', color: p(1), angle: 15, blend, curve: curve({ kind: 'bezier', x1: 0.3, y1: 0.0, x2: 0.6, y2: 1 }), sizeMul: 0.9 }),
      defaultInk({ name: 'Light ink', color: p(2), angle: 75, blend, curve: curve({ kind: 'ease-out' }), sizeMul: 0.8 }),
    ];
    case 'multi': return [defaultInk({ name: 'Source colour', colorFrom: 'source', color: p(0), channel: 'darkness' })];
    case 'gradient-ink': return [defaultInk({ name: 'Gradient ink', colorFrom: 'gradient', channel: 'darkness' })];
    case 'palette': return [defaultInk({ name: 'Palette ink', colorFrom: 'palette', channel: 'darkness' })];
    case 'rgb': return [
      defaultInk({ name: 'Red', channel: 'red', color: '#ff0000', angle: 15, blend: 'screen' }),
      defaultInk({ name: 'Green', channel: 'green', color: '#00ff00', angle: 75, blend: 'screen' }),
      defaultInk({ name: 'Blue', channel: 'blue', color: '#0000ff', angle: 0, blend: 'screen' }),
    ];
    case 'cmyk': return [
      defaultInk({ name: 'Cyan', channel: 'cyan', color: '#00aeef', angle: SCREEN_ANGLES.cyan, blend: 'multiply' }),
      defaultInk({ name: 'Magenta', channel: 'magenta', color: '#ec008c', angle: SCREEN_ANGLES.magenta, blend: 'multiply' }),
      defaultInk({ name: 'Yellow', channel: 'yellow', color: '#fff200', angle: SCREEN_ANGLES.yellow, blend: 'multiply' }),
      defaultInk({ name: 'Black', channel: 'black', color: '#161616', angle: SCREEN_ANGLES.black, blend: 'multiply' }),
    ];
    case 'custom': return [
      defaultInk({ name: 'Channel A', channel: 'custom', weights: [1, 0, 0], color: p(0), angle: 15, blend }),
      defaultInk({ name: 'Channel B', channel: 'custom', weights: [0, 1, 0], color: p(1), angle: 75, blend }),
    ];
  }
}

/* ───────────── validation ───────────── */

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const num = (v: unknown, d: number, lo: number, hi: number) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(n) ? clamp(n, lo, hi) : d; };
export const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
export const str = (v: unknown, d: string, max = 400) => (typeof v === 'string' ? v.slice(0, max) : d);
export function oneOf<T extends string>(v: unknown, list: readonly T[], d: T): T { return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : d; }
export const hex = (v: unknown, d: string) => (typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim()) ? v.trim() : d);

export const PATTERN_TYPES: PatternType[] = [
  'square', 'rect', 'rotated', 'staggered', 'hex', 'diamond', 'isometric', 'radial', 'concentric', 'spiral', 'double-spiral', 'angular-radial', 'expanding-radial', 'rotating-radial',
  'random', 'weighted-random', 'stochastic', 'clustered', 'organic-cluster', 'noise-dist', 'cellular', 'voronoi', 'directional', 'wave', 'circular-flow', 'vortex', 'flow-field',
  'curved-flow', 'vector-field', 'noise-flow', 'nested', 'dual-grid', 'interference', 'symmetry', 'kaleidoscope', 'fractal', 'multi-axis', 'hybrid',
  'poisson', 'lloyd-weighted', 'progressive', 'quadtree',
];
export const SHAPE_TYPES: ShapeType[] = [
  'circle', 'ellipse', 'square', 'rectangle', 'rounded-square', 'rounded-rectangle', 'diamond', 'triangle', 'hexagon', 'pentagon', 'octagon', 'star', 'cross', 'plus', 'polygon', 'ring',
  'hollow-circle', 'hollow-square', 'chevron', 'burst', 'radiating', 'blob', 'pebble', 'soft-irregular', 'organic-polygon', 'liquid', 'distorted-circle', 'random-contour', 'custom-svg', 'custom-polygon',
];
const SOURCE_KIND_IDS = ['constant', 'linear', 'radial', 'angular', 'diamond', 'square', 'shape', 'noise', 'ridged', 'cellular', 'checker', 'stripes', 'waves', 'plaid', 'image', 'text', 'svg'] as const;
const CURVE_KIND_IDS: CurveKind[] = ['linear', 'ease-in', 'ease-out', 'ease-in-out', 's-curve', 'threshold', 'step', 'bezier'];
const SIZE_MODE_IDS = ['tone', 'uniform', 'random', 'gradient', 'linear', 'reverse-linear', 'radial', 'angular', 'spiral', 'wave', 'noise', 'contrast', 'mask', 'distance', 'vector', 'manual'] as const;

export function normalizeCurve(raw: unknown, fallback: CurveSpec = DEFAULT_CURVE): CurveSpec {
  const r = isRecord(raw) ? raw : {};
  return {
    kind: oneOf(r.kind, CURVE_KIND_IDS, fallback.kind), x1: num(r.x1, fallback.x1, 0, 1), y1: num(r.y1, fallback.y1, 0, 1), x2: num(r.x2, fallback.x2, 0, 1), y2: num(r.y2, fallback.y2, 0, 1),
    steps: Math.round(num(r.steps, fallback.steps, 2, 32)), threshold: num(r.threshold, fallback.threshold, 0, 1), invert: bool(r.invert, fallback.invert),
  };
}
function normalizeRamp(raw: unknown, fallback: RampStop[]): RampStop[] {
  if (!Array.isArray(raw)) return fallback.map(s => ({ ...s }));
  const out = raw.filter(isRecord).slice(0, 12).map(s => ({ pos: num(s.pos, 0, 0, 1), color: hex(s.color, '#808080') }));
  return out.length >= 2 ? out : fallback.map(s => ({ ...s }));
}
/** upper bound of a stored image / SVG data URL; longer data would be cut mid-stream and no longer decode, so it is refused instead */
export const MAX_SOURCE_DATA = 4_000_000;
export function normalizeSource(raw: unknown, fallback: SourceSpec = defaultSource()): SourceSpec {
  const r = isRecord(raw) ? raw : {};
  const out = normalizeSourceCore(r, fallback);
  // processing / SVG options / import details exist only on file sources that have them: documents stay byte-identical until a file is imported
  if (out.kind === 'image' || out.kind === 'svg') {
    if (isRecord(r.proc)) out.proc = normalizeProc(r.proc, fallback.proc ?? defaultProc());
    else if (fallback.proc && fallback.kind === out.kind && r.imageData === undefined) out.proc = normalizeProc(fallback.proc, fallback.proc);
    if (isRecord(r.svg)) out.svg = normalizeSvgOptions(r.svg);
    else if (fallback.svg && r.imageData === undefined) out.svg = { ...fallback.svg };
    const meta = normalizeMeta(r.meta ?? (r.imageData === undefined ? fallback.meta : undefined));
    if (meta) out.meta = meta;
    // stored SVG text is never trusted — not even with a "cleaned" report attached, which pasted JSON could fake: it is sanitised here unless this very
    // string was already cleaned in this session (the importer and this function both record what they produced)
    if (out.imageData && isSvgDataUrl(out.imageData) && !isVerifiedSvgUrl(out.imageData)) {
      const clean = sanitizeSvgDataUrl(out.imageData);
      if (!clean) out.imageData = '';
      else {
        const vb = clean.report.viewBox;
        out.imageData = clean.url; out.kind = 'svg';
        out.meta = { name: out.meta?.name ?? '', type: 'svg', width: vb[2], height: vb[3], hasAlpha: true, bytes: clean.url.length, svg: clean.report };
      }
    }
  }
  return out;
}
function normalizeMeta(raw: unknown): SourceMeta | undefined {
  if (!isRecord(raw)) return undefined;
  const rep = isRecord(raw.svg) ? raw.svg : null;
  const meta: SourceMeta = {
    name: str(raw.name, '', 120), type: raw.type === 'svg' ? 'svg' : 'image', width: num(raw.width, 0, 0, 100000), height: num(raw.height, 0, 0, 100000),
    hasAlpha: bool(raw.hasAlpha, false), bytes: num(raw.bytes, 0, 0, 1e10),
  };
  if (rep) {
    const vb = Array.isArray(rep.viewBox) ? rep.viewBox.map(v => num(v, 0, -1e9, 1e9)) : [0, 0, 100, 100];
    const rem = isRecord(rep.removed) ? rep.removed : {};
    const c = (k: string) => Math.round(num(rem[k], 0, 0, 1e6));
    meta.svg = {
      viewBox: [vb[0] ?? 0, vb[1] ?? 0, vb[2] ?? 100, vb[3] ?? 100], elements: Math.round(num(rep.elements, 0, 0, 1e7)), shapes: Math.round(num(rep.shapes, 0, 0, 1e7)), groups: Math.round(num(rep.groups, 0, 0, 1e7)),
      hasText: bool(rep.hasText, false), hasStroke: bool(rep.hasStroke, false), hasGradient: bool(rep.hasGradient, false), hasFilter: bool(rep.hasFilter, false), hasMaskOrClip: bool(rep.hasMaskOrClip, false), hasImage: bool(rep.hasImage, false),
      colors: Array.isArray(rep.colors) ? rep.colors.filter((x): x is string => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x)).slice(0, 24) : [],
      removed: { scripts: c('scripts'), handlers: c('handlers'), external: c('external'), foreign: c('foreign'), animation: c('animation'), other: c('other') },
      warnings: Array.isArray(rep.warnings) ? rep.warnings.filter((x): x is string => typeof x === 'string').slice(0, 8).map(x => x.slice(0, 240)) : [],
    };
  }
  return meta;
}
function normalizeSourceCore(r: Record<string, unknown>, fallback: SourceSpec): SourceSpec {
  return {
    kind: oneOf(r.kind, SOURCE_KIND_IDS, fallback.kind), value: num(r.value, fallback.value, 0, 1),
    ax: num(r.ax, fallback.ax, -50, 150), ay: num(r.ay, fallback.ay, -50, 150), bx: num(r.bx, fallback.bx, -50, 150), by: num(r.by, fallback.by, -50, 150),
    cx: num(r.cx, fallback.cx, -50, 150), cy: num(r.cy, fallback.cy, -50, 150), radius: num(r.radius, fallback.radius, 1, 300),
    angle: num(r.angle, fallback.angle, -720, 720), scale: num(r.scale, fallback.scale, 4, 2000), repeats: Math.round(num(r.repeats, fallback.repeats, 1, 32)),
    lobes: Math.round(num(r.lobes, fallback.lobes, 2, 32)), lobeDepth: num(r.lobeDepth, fallback.lobeDepth, 0, 0.9), octaves: Math.round(num(r.octaves, fallback.octaves, 1, 8)),
    warp: num(r.warp, fallback.warp, 0, 3), seed: Math.round(num(r.seed, fallback.seed, 0, 99999)), softness: num(r.softness, fallback.softness, 0, 1), steps: Math.round(num(r.steps, fallback.steps, 0, 32)),
    contrast: num(r.contrast, fallback.contrast, 0, 6), gamma: num(r.gamma, fallback.gamma, 0.1, 5), invert: bool(r.invert, fallback.invert),
    ramp: normalizeRamp(r.ramp, fallback.ramp), text: str(r.text, fallback.text, 200), fontFamily: str(r.fontFamily, fallback.fontFamily, 120), fontWeight: Math.round(num(r.fontWeight, fallback.fontWeight, 100, 900) / 100) * 100,
    imageData: typeof r.imageData === 'string' && (r.imageData === '' || (r.imageData.startsWith('data:image/') && r.imageData.length <= MAX_SOURCE_DATA)) ? r.imageData : fallback.imageData,
    fit: oneOf(r.fit, ['cover', 'contain', 'stretch'] as const, fallback.fit), zoom: num(r.zoom, fallback.zoom, 0.1, 10), offsetX: num(r.offsetX, fallback.offsetX, -100, 100), offsetY: num(r.offsetY, fallback.offsetY, -100, 100),
  };
}
function normalizeTone(raw: unknown): ToneConfig {
  const d = defaultTone(), r = isRecord(raw) ? raw : {};
  const lo = num(r.levelsLo, d.levelsLo, 0, 0.98), hi = num(r.levelsHi, d.levelsHi, lo + 0.01, 1);
  return {
    brightness: num(r.brightness, d.brightness, -1, 1), contrast: num(r.contrast, d.contrast, -1, 1), gamma: num(r.gamma, d.gamma, 0.1, 5), midpoint: num(r.midpoint, d.midpoint, 0.02, 0.98),
    levelsLo: lo, levelsHi: hi, thresholdOn: bool(r.thresholdOn, d.thresholdOn), threshold: num(r.threshold, d.threshold, 0, 1), thresholdSoft: num(r.thresholdSoft, d.thresholdSoft, 0, 0.5),
    quantize: Math.round(num(r.quantize, d.quantize, 0, 32)), smoothness: num(r.smoothness, d.smoothness, 0, 1), invert: bool(r.invert, d.invert),
    clampMin: num(r.clampMin, d.clampMin, 0, 1), clampMax: num(r.clampMax, d.clampMax, 0, 1), curve: normalizeCurve(r.curve),
  };
}
function normalizeSize(raw: unknown): SizeConfig {
  const d = defaultSize(), r = isRecord(raw) ? raw : {};
  const unit = oneOf(r.unit, ['px', 'cell'] as const, d.unit), maxCap = unit === 'cell' ? 4 : 600;
  const lo = num(r.rangeLo, d.rangeLo, 0, 0.98);
  return {
    mode: oneOf(r.mode, SIZE_MODE_IDS, d.mode), min: num(r.min, d.min, 0, maxCap), max: num(r.max, d.max, 0, maxCap), unit, multiplier: num(r.multiplier, d.multiplier, 0, 5),
    rangeLo: lo, rangeHi: num(r.rangeHi, d.rangeHi, lo + 0.01, 1), areaPreserving: bool(r.areaPreserving, d.areaPreserving), allowOverlap: bool(r.allowOverlap, d.allowOverlap), curve: normalizeCurve(r.curve),
    growth: num(r.growth, d.growth, -1, 3), falloff: num(r.falloff, d.falloff, 0, 1), highlightSuppress: num(r.highlightSuppress, d.highlightSuppress, 0, 1), shadowExpand: num(r.shadowExpand, d.shadowExpand, 0, 1),
    dotGain: num(r.dotGain, d.dotGain, 0, 1), variation: num(r.variation, d.variation, 0, 1), edgeSensitivity: num(r.edgeSensitivity, d.edgeSensitivity, 0, 2), toneInfluence: num(r.toneInfluence, d.toneInfluence, 0, 1),
    manual: num(r.manual, d.manual, 0, 1), angle: num(r.angle, d.angle, -720, 720), frequency: num(r.frequency, d.frequency, 0.1, 60), phase: num(r.phase, d.phase, -360, 360),
  };
}
const ROUTE_SOURCE_IDS = ['tone', 'luminance', 'alpha', 'red', 'green', 'blue', 'hue', 'saturation', 'edge', 'local', 'shape', 'linear', 'radial', 'angular', 'distance', 'noise', 'random', 'index', 'mask', 'pointer', 'time'] as const;
const ROUTE_TARGET_IDS = ['size', 'shape', 'rotation', 'opacity', 'color', 'density', 'position', 'deformation', 'visibility', 'spacing', 'fieldStrength'] as const;
function normalizeRoutes(raw: unknown): Route[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 16).map(r => ({
    id: str(r.id, hid('r'), 40) || hid('r'), enabled: bool(r.enabled, true), source: oneOf(r.source, ROUTE_SOURCE_IDS, 'noise'), target: oneOf(r.target, ROUTE_TARGET_IDS, 'position'),
    amount: num(r.amount, 0.5, -2, 2), offset: num(r.offset, 0, -1, 1), invert: bool(r.invert, false), scale: num(r.scale, 200, 8, 2000), angle: num(r.angle, 0, -720, 720), curve: normalizeCurve(r.curve),
  }));
}
function normalizeMask(raw: unknown): MaskConfig {
  const d = defaultMask(), r = isRecord(raw) ? raw : {};
  return { enabled: bool(r.enabled, false), source: normalizeSource(r.source, d.source), threshold: num(r.threshold, d.threshold, 0, 1), softness: num(r.softness, d.softness, 0, 1), invert: bool(r.invert, false) };
}

/* ───────────── zones / warp / density / compose / regions: validation ───────────── */

const ORIENTATION_IDS = SHAPE_ORIENTATIONS.map(o => o.id);
const MORPH_DRIVE_IDS = MORPH_DRIVES.map(o => o.id);
const EXPORT_PROFILE_IDS = EXPORT_PROFILES.map(o => o.id) as ExportProfile[];
const ZONE_SHAPE_IDS = ZONE_SHAPES.map(z => z.id) as ZoneShape[];
const WARP_TYPE_IDS = WARP_TYPES.map(w => w.id) as WarpType[];
const FALLOFF_IDS = ['linear', 'smooth', 'gaussian', 'inverse', 'none'] as const;
const DENSITY_OP_IDS: DensityOpType[] = ['increase', 'reduce', 'multiply', 'offset', 'threshold', 'invert', 'remap', 'smooth', 'quantize', 'falloff', 'clamp'];
const DENSITY_SOURCE_IDS: DensitySourceKind[] = ['none', 'tone', 'noise', 'ridged', 'cellular', 'linear', 'radial', 'angular', 'stripes', 'waves', 'checker', 'edge', 'random', 'paint', 'field'];
const HYBRID_BLEND_IDS: HybridBlend[] = ['union', 'additive', 'intersect', 'subtract', 'weighted', 'masked', 'density', 'spatial'];

export function normalizeZone(raw: unknown, fallback: ZoneConfig = defaultZone()): ZoneConfig {
  const r = isRecord(raw) ? raw : {};
  const shape = oneOf(r.shape, ZONE_SHAPE_IDS, fallback.shape);
  const fallbackPoints = fallback.curvePoints.length >= 3 ? fallback.curvePoints : DEFAULT_ZONE_CURVE_POINTS;
  const rawPoints = Array.isArray(r.curvePoints) ? r.curvePoints : fallbackPoints;
  const curvePoints = rawPoints.filter(Array.isArray).slice(0, 64).map((point, i) => {
    const base = fallbackPoints[i % fallbackPoints.length];
    return [num(point[0], base[0], -1.5, 1.5), num(point[1], base[1], -1.5, 1.5)] as ZoneCurvePoint;
  });
  return {
    shape, x: num(r.x, fallback.x, -50, 150), y: num(r.y, fallback.y, -50, 150), width: num(r.width, fallback.width, 0.5, 300), height: num(r.height, fallback.height, 0.5, 300),
    rotation: num(r.rotation, fallback.rotation, -720, 720), feather: num(r.feather, fallback.feather, 0, 1), falloff: oneOf(r.falloff, ['none', 'linear', 'smooth', 'gaussian'] as const, fallback.falloff),
    invert: bool(r.invert, fallback.invert), threshold: num(r.threshold, fallback.threshold, 0, 1),
    source: shape === 'mask' ? normalizeSource(r.source, fallback.source ?? defaultSource({ kind: 'noise', scale: 220 })) : r.source && isRecord(r.source) ? normalizeSource(r.source) : null,
    curvePoints: curvePoints.length >= 3 ? curvePoints : fallbackPoints.map(p => [...p] as ZoneCurvePoint),
  };
}
export function normalizeInfluence(raw: unknown): ZoneInfluence {
  const r = isRecord(raw) ? raw : {};
  return { enabled: bool(r.enabled, false), zone: normalizeZone(r.zone), amount: num(r.amount, 1, 0, 1) };
}
export function normalizeBehavior(raw: unknown): ShapeBehavior {
  const d = defaultBehavior(), r = isRecord(raw) ? raw : {};
  return {
    align: oneOf(r.align, ['none', 'flow', 'gradient', 'noise'] as const, d.align), alignAmount: num(r.alignAmount, d.alignAmount, 0, 1), alignOffset: num(r.alignOffset, d.alignOffset, -360, 360), alignScale: num(r.alignScale, d.alignScale, 16, 2000),
    stretchEnabled: bool(r.stretchEnabled, d.stretchEnabled), stretchAxis: oneOf(r.stretchAxis, ['orientation', 'flow', 'gradient', 'radial', 'tangent', 'fixed'] as const, d.stretchAxis),
    stretchAmount: num(r.stretchAmount, d.stretchAmount, -0.9, 4), stretchAngle: num(r.stretchAngle, d.stretchAngle, -720, 720), stretchTone: num(r.stretchTone, d.stretchTone, -1, 1), stretchMax: num(r.stretchMax, d.stretchMax, 1, 8),
    distribution: oneOf(r.distribution, ['random', 'sequence', 'noise', 'radial', 'tone', 'checker'] as const, d.distribution), distributionScale: num(r.distributionScale, d.distributionScale, 16, 2000),
    spatialAmount: num(r.spatialAmount, d.spatialAmount, 0, 1), spatialScale: num(r.spatialScale, d.spatialScale, 16, 2000), spatialSize: num(r.spatialSize, d.spatialSize, 0, 1), spatialRotation: num(r.spatialRotation, d.spatialRotation, 0, 1),
    irregularity: num(r.irregularity, d.irregularity, 0, 1), irregularityScale: num(r.irregularityScale, d.irregularityScale, 16, 2000), influence: normalizeInfluence(r.influence),
  };
}
export function normalizeWarp(raw: unknown): WarpConfig {
  const r = isRecord(raw) ? raw : {};
  const items: WarpItem[] = Array.isArray(r.items) ? r.items.filter(isRecord).slice(0, 12).map((w, i) => {
    const type = oneOf(w.type, WARP_TYPE_IDS, 'wave'), d = defaultWarpItem(type);
    return {
      id: str(w.id, d.id, 40) || d.id, name: str(w.name, '', 60), enabled: bool(w.enabled, true), type, strength: num(w.strength, d.strength, -3, 3), amplitude: num(w.amplitude, d.amplitude, 0, 600),
      scale: num(w.scale, d.scale, 8, 3000), frequency: num(w.frequency, d.frequency, 0.1, 40), direction: num(w.direction, d.direction, -720, 720), phase: num(w.phase, d.phase, -720, 720),
      octaves: Math.round(num(w.octaves, d.octaves, 1, 6)), x: num(w.x, d.x, -50, 150), y: num(w.y, d.y, -50, 150), radius: num(w.radius, d.radius, 1, 300),
      falloff: oneOf(w.falloff, FALLOFF_IDS, d.falloff), blend: oneOf(w.blend, ['add', 'replace', 'max', 'average'] as const as readonly WarpBlend[], 'add'),
      seed: Math.round(num(w.seed, d.seed, 0, 99999)), fieldId: str(w.fieldId, '', 40), influence: normalizeInfluence(w.influence),
    };
  }) : [];
  return { enabled: bool(r.enabled, false), items, follow: bool(r.follow, true) };
}

const b64len = (n: number) => 4 * Math.ceil(n / 3);
function normalizeChannel(v: unknown, n: number): string {
  return typeof v === 'string' && v.length === b64len(n) && /^[A-Za-z0-9+/]*={0,2}$/.test(v) ? v : '';
}
export function normalizePaint(raw: unknown): PaintMap {
  const r = isRecord(raw) ? raw : {};
  const w = Math.round(num(r.w, PAINT_LONG_SIDE, 8, 160)), h = Math.round(num(r.h, 72, 8, 160)), n = w * h;
  return { w, h, density: normalizeChannel(r.density, n), size: normalizeChannel(r.size, n), spacing: normalizeChannel(r.spacing, n) };
}
export function normalizeDensity(raw: unknown): DensityConfig {
  const d = defaultDensity(), r = isRecord(raw) ? raw : {};
  const ops: DensityOp[] = Array.isArray(r.ops) ? r.ops.filter(isRecord).slice(0, 16).map(o => {
    const type = oneOf(o.type, DENSITY_OP_IDS, 'increase'), od = defaultDensityOp(type), lo = num(o.lo, od.lo, 0, 2);
    return {
      id: str(o.id, od.id, 40) || od.id, name: str(o.name, '', 60), enabled: bool(o.enabled, true), type, amount: num(o.amount, od.amount, -2, 2), source: oneOf(o.source, DENSITY_SOURCE_IDS, od.source),
      scale: num(o.scale, od.scale, 8, 3000), angle: num(o.angle, od.angle, -720, 720), cx: num(o.cx, od.cx, -50, 150), cy: num(o.cy, od.cy, -50, 150), radius: num(o.radius, od.radius, 1, 300),
      seed: Math.round(num(o.seed, od.seed, 0, 99999)), invert: bool(o.invert, false), curve: normalizeCurve(o.curve), lo, hi: num(o.hi, od.hi, lo, 2),
      outLo: num(o.outLo, od.outLo, 0, 2), outHi: num(o.outHi, od.outHi, 0, 2), threshold: num(o.threshold, od.threshold, 0, 2), softness: num(o.softness, od.softness, 0, 1),
      steps: Math.round(num(o.steps, od.steps, 2, 32)), influence: normalizeInfluence(o.influence),
    };
  }) : [];
  const zones: DensityZone[] = Array.isArray(r.zones) ? r.zones.filter(isRecord).slice(0, 16).map(z => {
    const zd = defaultDensityZone();
    return {
      id: str(z.id, zd.id, 40) || zd.id, name: str(z.name, '', 60), enabled: bool(z.enabled, true), zone: normalizeZone(z.zone), strength: num(z.strength, zd.strength, 0, 1),
      multiplier: num(z.multiplier, zd.multiplier, 0, 4), offset: num(z.offset, zd.offset, -1, 1), blend: oneOf(z.blend, ['multiply', 'add', 'replace', 'max', 'min'] as const as readonly DensityBlend[], 'multiply'),
    };
  }) : [];
  return { enabled: bool(r.enabled, d.enabled), ops, zones, paint: normalizePaint(r.paint), paintEnabled: bool(r.paintEnabled, true), paintStrength: num(r.paintStrength, 1, 0, 2), infill: bool(r.infill, true) };
}
export function normalizeCompose(raw: unknown): ComposeConfig {
  const r = isRecord(raw) ? raw : {};
  const sources: HybridSource[] = Array.isArray(r.sources) ? r.sources.filter(isRecord).slice(0, 8).map(s => {
    const type = oneOf(s.type, PATTERN_TYPES, 'hex'), d = defaultHybridSource(type === 'hybrid' ? 'hex' : type), mask = isRecord(s.mask) ? s.mask : {};
    return {
      id: str(s.id, d.id, 40) || d.id, name: str(s.name, '', 60), enabled: bool(s.enabled, true), type: type === 'hybrid' ? 'hex' : type, weight: num(s.weight, d.weight, 0, 1),
      blend: oneOf(s.blend, HYBRID_BLEND_IDS, 'union'), offsetX: num(s.offsetX, 0, -2000, 2000), offsetY: num(s.offsetY, 0, -2000, 2000), scale: num(s.scale, 1, 0.1, 8), rotation: num(s.rotation, 0, -720, 720),
      seed: Math.round(num(s.seed, d.seed, 0, 99999)), spacing: num(s.spacing, 1, 0.2, 5), density: num(s.density, 1, 0, 1),
      mask: { enabled: bool(mask.enabled, false), zone: normalizeZone(mask.zone) }, fieldScale: num(s.fieldScale, d.fieldScale, 16, 3000), fieldSeed: Math.round(num(s.fieldSeed, d.fieldSeed, 0, 99999)),
    };
  }) : [];
  return { enabled: bool(r.enabled, false), includeBase: bool(r.includeBase, true), tolerance: num(r.tolerance, 0.35, 0.05, 1), sources };
}
export function normalizeRegions(raw: unknown): PatternRegion[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 12).map(g => {
    const d = defaultRegion(), pt = g.patternType === '' || g.patternType === undefined ? '' as const : oneOf(g.patternType, PATTERN_TYPES, 'hex');
    return {
      id: str(g.id, d.id, 40) || d.id, name: str(g.name, '', 60), enabled: bool(g.enabled, true), zone: normalizeZone(g.zone, d.zone), patternType: pt === 'hybrid' ? 'hex' as const : pt,
      mode: oneOf(g.mode, ['replace', 'add', 'crossfade'] as const as readonly RegionMode[], 'replace'), spacing: num(g.spacing, 1, 0.2, 5), rotation: num(g.rotation, 0, -720, 720),
      seed: Math.round(num(g.seed, d.seed, 0, 99999)), density: num(g.density, 1, 0, 3), dotSize: num(g.dotSize, 1, 0, 4), variation: num(g.variation, 0, 0, 1), tone: num(g.tone, 0, -1, 1),
      warpInfluence: num(g.warpInfluence, 1, 0, 3), opacity: num(g.opacity, 1, 0, 1), blend: oneOf(g.blend, ['normal', 'multiply', 'add'] as const as readonly RegionBlend[], 'normal'),
    };
  });
}

export function normalizePattern(raw: unknown): PatternConfig {
  const d = defaultPattern(), r = isRecord(raw) ? raw : {};
  const type = oneOf(r.type, PATTERN_TYPES, d.type);
  const hybrid = (v: unknown, fb: PatternType) => { const t = oneOf(v, PATTERN_TYPES, fb); return t === 'hybrid' ? fb : t; };
  return {
    type, spacingX: num(r.spacingX, d.spacingX, 2, 600), spacingY: num(r.spacingY, d.spacingY, 2, 600), uniform: bool(r.uniform, d.uniform), scale: num(r.scale, d.scale, 0.1, 8),
    rotation: num(r.rotation, d.rotation, -720, 720), skew: num(r.skew, d.skew, -80, 80), offsetX: num(r.offsetX, d.offsetX, -2000, 2000), offsetY: num(r.offsetY, d.offsetY, -2000, 2000),
    originX: num(r.originX, d.originX, -50, 150), originY: num(r.originY, d.originY, -50, 150), density: num(r.density, d.density, 0, 1), stagger: num(r.stagger, d.stagger, 0, 1),
    randomness: num(r.randomness, d.randomness, 0, 1), jitter: num(r.jitter, d.jitter, 0, 2), sizeJitter: num(r.sizeJitter, d.sizeJitter, 0, 1), rotationJitter: num(r.rotationJitter, d.rotationJitter, 0, 180),
    bias: num(r.bias, d.bias, -1, 1), symmetry: Math.round(num(r.symmetry, d.symmetry, 1, 24)), subdivision: Math.round(num(r.subdivision, d.subdivision, 1, 4)),
    frequency: num(r.frequency, d.frequency, 0.05, 40), amplitude: num(r.amplitude, d.amplitude, 0, 600), phase: num(r.phase, d.phase, -720, 720), arms: Math.round(num(r.arms, d.arms, 1, 96)),
    twist: num(r.twist, d.twist, -4, 4), clusters: Math.round(num(r.clusters, d.clusters, 1, 600)), iterations: Math.round(num(r.iterations, d.iterations, 1, 5)), dualAngle: num(r.dualAngle, d.dualAngle, -90, 90),
    dualScale: num(r.dualScale, d.dualScale, 0.25, 4), axes: Math.round(num(r.axes, d.axes, 2, 8)), hybridA: hybrid(r.hybridA, d.hybridA), hybridB: hybrid(r.hybridB, d.hybridB), hybridMix: num(r.hybridMix, d.hybridMix, 0, 1),
    curvature: num(r.curvature, d.curvature, -2, 2), relax: Math.round(num(r.relax, d.relax, 0, 6)), mirror: bool(r.mirror, d.mirror), seed: Math.round(num(r.seed, d.seed, 0, 99999)),
    repeat: Math.round(num(r.repeat, d.repeat, 1, 8)), invert: bool(r.invert, d.invert), minDistance: num(r.minDistance, d.minDistance, 0, 1),
  };
}
const DEFORM_IDS: DeformType[] = ['squeeze', 'stretch', 'twist', 'taper', 'bulge', 'pinch', 'ripple', 'wave', 'organic', 'noise', 'roughness', 'asymmetry', 'irregular', 'morph', 'directional'];
function normalizeDeform(raw: unknown): DeformItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 8).map(r => {
    const d = defaultDeform(oneOf(r.type, DEFORM_IDS, 'squeeze'));
    return {
      id: str(r.id, d.id, 40) || d.id, enabled: bool(r.enabled, true), type: d.type, amount: num(r.amount, d.amount, -2, 2), xStrength: num(r.xStrength, d.xStrength, -2, 2), yStrength: num(r.yStrength, d.yStrength, -2, 2),
      frequency: num(r.frequency, d.frequency, 0.2, 24), phase: num(r.phase, d.phase, -720, 720), scale: num(r.scale, d.scale, 0.1, 8), smoothness: num(r.smoothness, d.smoothness, 0, 1), direction: num(r.direction, d.direction, -720, 720),
      edge: num(r.edge, d.edge, 0, 1), center: num(r.center, d.center, 0, 1), randomness: num(r.randomness, d.randomness, 0, 1), seed: Math.round(num(r.seed, d.seed, 0, 99999)),
      spatial: oneOf(r.spatial, ['none', 'x', 'y', 'radial', 'noise'] as const, 'none'),
    };
  });
}
export function normalizeShape(raw: unknown): ShapeConfig {
  const d = defaultShape(), r = isRecord(raw) ? raw : {}, m = isRecord(r.morph) ? r.morph : {};
  const customPoints = Array.isArray(r.customPoints)
    ? r.customPoints.filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))).slice(0, 64).map(p => [clamp(Number(p[0]), -1.5, 1.5), clamp(Number(p[1]), -1.5, 1.5)] as [number, number])
    : d.customPoints;
  return {
    type: oneOf(r.type, SHAPE_TYPES, d.type), width: num(r.width, d.width, 0.05, 6), height: num(r.height, d.height, 0.05, 6), rotation: num(r.rotation, d.rotation, -720, 720),
    orientation: oneOf(r.orientation, ORIENTATION_IDS, d.orientation), cornerRadius: num(r.cornerRadius, d.cornerRadius, 0, 1), roundness: num(r.roundness, d.roundness, 0, 1),
    smoothness: num(r.smoothness, d.smoothness, 0, 1), sides: Math.round(num(r.sides, d.sides, 3, 24)), points: Math.round(num(r.points, d.points, 3, 24)), innerRatio: num(r.innerRatio, d.innerRatio, 0.05, 0.95),
    arms: Math.round(num(r.arms, d.arms, 3, 32)), irregularity: num(r.irregularity, d.irregularity, 0, 1), edgeIrregularity: num(r.edgeIrregularity, d.edgeIrregularity, 0, 1), hollow: num(r.hollow, d.hollow, 0, 1),
    innerScale: num(r.innerScale, d.innerScale, 0.05, 0.95), fill: bool(r.fill, d.fill), stroke: bool(r.stroke, d.stroke), strokeWidth: num(r.strokeWidth, d.strokeWidth, 0.1, 40), strokeColor: hex(r.strokeColor, d.strokeColor),
    variationShapes: Array.isArray(r.variationShapes) ? r.variationShapes.filter((s): s is ShapeType => typeof s === 'string' && (SHAPE_TYPES as string[]).includes(s)).slice(0, 6) : [], variation: num(r.variation, d.variation, 0, 1),
    morph: { enabled: bool(m.enabled, false), target: oneOf(m.target, SHAPE_TYPES, 'square'), amount: num(m.amount, 0.5, 0, 1), curve: normalizeCurve(m.curve), variation: num(m.variation, 0, 0, 1), drive: oneOf(m.drive, MORPH_DRIVE_IDS, 'constant') },
    deform: normalizeDeform(r.deform), customPath: str(r.customPath, d.customPath, 6000), customPoints: customPoints.length >= 3 ? customPoints : d.customPoints, seed: Math.round(num(r.seed, d.seed, 0, 99999)), behavior: normalizeBehavior(r.behavior),
  };
}
const FIELD_TYPE_IDS = ['radial', 'directional', 'wave', 'spiral', 'vortex', 'noise', 'ripple', 'circular', 'linear', 'vector', 'flow', 'attraction', 'repulsion'] as const;
function normalizeFields(raw: unknown): FieldConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 12).map((r, i) => {
    const type = oneOf(r.type, FIELD_TYPE_IDS, 'radial'), d = defaultField(type), t = isRecord(r.targets) ? r.targets : {};
    const targets = emptyTargets();
    FIELD_TARGET_IDS.forEach(k => { targets[k] = num(t[k], 0, -2, 2); });
    return {
      id: str(r.id, d.id, 40) || d.id, name: str(r.name, `Field ${i + 1}`, 60), enabled: bool(r.enabled, true), type, x: num(r.x, d.x, -50, 150), y: num(r.y, d.y, -50, 150), radius: num(r.radius, d.radius, 1, 300),
      strength: num(r.strength, d.strength, -3, 3), direction: num(r.direction, d.direction, -720, 720), frequency: num(r.frequency, d.frequency, 0.1, 40), phase: num(r.phase, d.phase, -720, 720), speed: num(r.speed, d.speed, -10, 10),
      scale: num(r.scale, d.scale, 8, 2000), falloff: oneOf(r.falloff, ['linear', 'smooth', 'gaussian', 'inverse', 'none'] as const, d.falloff), smoothness: num(r.smoothness, d.smoothness, 0, 1), influence: num(r.influence, d.influence, 0, 2),
      attenuation: num(r.attenuation, d.attenuation, 0, 1), blend: oneOf(r.blend, ['add', 'multiply', 'max', 'min', 'average', 'replace'] as const, d.blend), seed: Math.round(num(r.seed, d.seed, 0, 99999)), color: hex(r.color, d.color), targets,
    };
  });
}
const CHANNEL_IDS = ['darkness', 'luma', 'alpha', 'cyan', 'magenta', 'yellow', 'black', 'red', 'green', 'blue', 'saturation', 'custom'] as const;
function normalizeInks(raw: unknown, fallback: InkConfig[]): InkConfig[] {
  if (!Array.isArray(raw)) return fallback;
  const list = raw.filter(isRecord).slice(0, 8).map((r, i) => {
    const d = defaultInk(), w = Array.isArray(r.weights) ? r.weights : [];
    return {
      id: str(r.id, d.id, 40) || d.id, name: str(r.name, `Ink ${i + 1}`, 60), enabled: bool(r.enabled, true), channel: oneOf(r.channel, CHANNEL_IDS, 'darkness'),
      weights: [num(w[0], d.weights[0], -2, 2), num(w[1], d.weights[1], -2, 2), num(w[2], d.weights[2], -2, 2)] as [number, number, number], color: hex(r.color, d.color),
      colorFrom: oneOf(r.colorFrom, ['ink', 'source', 'gradient', 'palette'] as const, 'ink'), opacity: num(r.opacity, 1, 0, 1), blend: oneOf(r.blend, HT_BLENDS, 'normal'),
      patternType: r.patternType === '' || r.patternType === undefined ? '' as const : oneOf(r.patternType, PATTERN_TYPES, 'square'), angle: num(r.angle, 0, -720, 720), spacing: num(r.spacing, 1, 0.2, 5), scale: num(r.scale, 1, 0.2, 5),
      offsetX: num(r.offsetX, 0, -2000, 2000), offsetY: num(r.offsetY, 0, -2000, 2000), shapeType: r.shapeType === '' || r.shapeType === undefined ? '' as const : oneOf(r.shapeType, SHAPE_TYPES, 'circle'),
      sizeMul: num(r.sizeMul, 1, 0, 4), threshold: num(r.threshold, 0, 0, 1), contrast: num(r.contrast, 0, -1, 1), gamma: num(r.gamma, 1, 0.1, 5), density: num(r.density, 1, 0, 1), rotation: num(r.rotation, 0, -720, 720),
      curve: normalizeCurve(r.curve), regX: num(r.regX, 0, -200, 200), regY: num(r.regY, 0, -200, 200), source: r.source ? normalizeSource(r.source) : null,
    };
  });
  return list.length ? list : fallback;
}
function normalizeColor(raw: unknown): ColorConfig {
  const d = defaultColor(), r = isRecord(raw) ? raw : {};
  const mode = oneOf(r.mode, ['mono', 'single', 'duotone', 'tritone', 'multi', 'gradient-ink', 'palette', 'rgb', 'cmyk', 'custom'] as const, d.mode);
  const palette = Array.isArray(r.palette) ? r.palette.map(c => hex(c, '#808080')).slice(0, 12) : d.palette;
  return {
    mode, inks: normalizeInks(r.inks, d.inks), gradientInk: normalizeRamp(r.gradientInk, d.gradientInk), palette: palette.length ? palette : d.palette,
    printMode: oneOf(r.printMode, ['print', 'artistic'] as const, d.printMode), misalign: num(r.misalign, 0, 0, 60), bleed: num(r.bleed, 0, 0, 12), spread: num(r.spread, 0, 0, 1), gain: num(r.gain, 0, 0, 1),
    overprint: bool(r.overprint, true), seed: Math.round(num(r.seed, d.seed, 0, 99999)),
  };
}
const MOD_SOURCE_IDS = ['sine', 'triangle', 'saw', 'noise', 'gradient', 'radial', 'angular', 'envelope', 'curve', 'field', 'orbit'] as const;
const MOD_TARGET_IDS = ['size', 'spacing', 'rotation', 'position', 'orbit', 'opacity', 'shape', 'color', 'density', 'deformation', 'frequency'] as const;
function normalizeMods(raw: unknown): ModConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).slice(0, 12).map(r => {
    const d = defaultMod(), lo = num(r.rangeLo, 0, 0, 1);
    return {
      id: str(r.id, d.id, 40) || d.id, enabled: bool(r.enabled, true), source: oneOf(r.source, MOD_SOURCE_IDS, 'sine'), target: oneOf(r.target, MOD_TARGET_IDS, 'size'), amount: num(r.amount, d.amount, -3, 3),
      frequency: num(r.frequency, d.frequency, 0.05, 40), speed: num(r.speed, d.speed, -10, 10), phase: num(r.phase, 0, -720, 720), direction: num(r.direction, 0, -720, 720), offset: num(r.offset, 0, -1, 1),
      rangeLo: lo, rangeHi: num(r.rangeHi, 1, lo, 1), curve: normalizeCurve(r.curve), blend: oneOf(r.blend, ['add', 'multiply', 'replace', 'max', 'min'] as const, 'add'), seed: Math.round(num(r.seed, d.seed, 0, 99999)), fieldId: str(r.fieldId, '', 40),
    };
  });
}
const ANIM_TARGET_IDS = ['rotation', 'size', 'spacing', 'wave', 'fieldPosition', 'fieldStrength', 'noise', 'spiral', 'morph', 'hue', 'inkOffset', 'registration', 'distortion', 'density', 'warpPhase', 'warpStrength'] as const;
function normalizeAnim(raw: unknown): AnimConfig {
  const d = defaultAnim(), r = isRecord(raw) ? raw : {};
  const start = num(r.start, 0, 0, 0.99);
  const tracks: AnimTrack[] = Array.isArray(r.tracks) ? r.tracks.filter(isRecord).slice(0, 10).map(t => {
    const keys = Array.isArray(t.keys) ? t.keys.filter(isRecord).slice(0, 16).map(k => ({ t: num(k.t, 0, 0, 1), v: num(k.v, 0, -4, 4) })).sort((a, b) => a.t - b.t) : [];
    return {
      id: str(t.id, hid('t'), 40) || hid('t'), enabled: bool(t.enabled, true), target: oneOf(t.target, ANIM_TARGET_IDS, 'rotation'), amplitude: num(t.amplitude, 15, -720, 720), frequency: num(t.frequency, 1, 0.05, 20),
      phase: num(t.phase, 0, -720, 720), direction: num(t.direction, 0, -720, 720), sync: bool(t.sync, true), keys: keys.length >= 2 ? keys : [{ t: 0, v: 0 }, { t: 1, v: 1 }],
    };
  }) : [];
  return {
    enabled: bool(r.enabled, false), mode: oneOf(r.mode, ['continuous', 'oscillate', 'ping-pong', 'loop', 'drift', 'random', 'directional', 'wave', 'keyframes'] as const, d.mode), duration: num(r.duration, d.duration, 0.5, 600),
    speed: num(r.speed, d.speed, 0.05, 20), start, end: num(r.end, 1, start + 0.01, 1), loop: bool(r.loop, true), easing: oneOf(r.easing, ['linear', 'ease-in', 'ease-out', 'ease-in-out'] as const, d.easing), tracks,
  };
}
export function normalizeAdvanced(raw: unknown): AdvancedConfig {
  const d = defaultAdvanced(), r = isRecord(raw) ? raw : {};
  return { maxElements: Math.round(num(r.maxElements, d.maxElements, 500, 250000)), detail: Math.round(num(r.detail, d.detail, 12, 128)), maxDisplace: num(r.maxDisplace, d.maxDisplace, 0, 10), antialias: bool(r.antialias, true), cull: bool(r.cull, true), exportProfile: oneOf(r.exportProfile, EXPORT_PROFILE_IDS, d.exportProfile), adaptiveQuality: bool(r.adaptiveQuality, d.adaptiveQuality) };
}

export function normalizeLayer(raw: unknown, index = 0): HalftoneLayer {
  const d = defaultLayer(), r = isRecord(raw) ? raw : {}, m = isRecord(r.mapping) ? r.mapping : {};
  const pointerEffect = isRecord(r.pointerEffect) ? r.pointerEffect : {};
  return {
    id: str(r.id, d.id, 40) || d.id, name: str(r.name, `Halftone ${index + 1}`, 80), visible: bool(r.visible, true), locked: bool(r.locked, false), solo: bool(r.solo, false), group: str(r.group, '', 60),
    opacity: num(r.opacity, 1, 0, 1), blend: oneOf(r.blend, HT_BLENDS, 'normal'), seed: Math.round(num(r.seed, d.seed, 0, 99999)), pattern: normalizePattern(r.pattern), shape: normalizeShape(r.shape),
    pointerEffect: { style: oneOf(pointerEffect.style, ['none', 'repel', 'attract', 'swirl', 'ripple', 'grow', 'shrink', 'spotlight', 'scatter', 'trailfx'] as const, 'none'), radius: num(pointerEffect.radius, 140, 16, 1200), strength: num(pointerEffect.strength, 0.7, 0, 1) },
    mapping: { source: normalizeSource(m.source), tone: normalizeTone(m.tone), size: normalizeSize(m.size), routes: normalizeRoutes(m.routes), mask: normalizeMask(m.mask) },
    fields: normalizeFields(r.fields), color: normalizeColor(r.color), modulation: normalizeMods(r.modulation), animation: normalizeAnim(r.animation), advanced: normalizeAdvanced(r.advanced),
    warp: normalizeWarp(r.warp), density: normalizeDensity(r.density), compose: normalizeCompose(r.compose), regions: normalizeRegions(r.regions),
  };
}
/** the backdrop picture of a document: an SVG backdrop goes through the same sanitiser as an SVG source */
function paperImage(v: unknown): string {
  if (typeof v !== 'string' || !(v === '' || v.startsWith('data:image/'))) return '';
  let url = v;
  if (isSvgDataUrl(url) && !isVerifiedSvgUrl(url)) { const clean = sanitizeSvgDataUrl(url); url = clean ? clean.url : ''; }
  return url.slice(0, 1_500_000);
}
export function normalizeDoc(raw: unknown): HalftoneDoc {
  const r = isRecord(raw) ? raw : {};
  const layers = Array.isArray(r.layers) ? r.layers.slice(0, 24).map((l, i) => normalizeLayer(l, i)) : [];
  if (!layers.length) layers.push(normalizeLayer(undefined));
  const ids = new Set<string>();
  layers.forEach(l => { while (ids.has(l.id)) l.id = hid('hl'); ids.add(l.id); });
  const paper = isRecord(r.paper) ? r.paper : {}, pointer = isRecord(r.pointer) ? r.pointer : {};
  return {
    version: HALFTONE_VERSION, layers, selected: typeof r.selected === 'string' && ids.has(r.selected) ? r.selected : layers[0].id,
    paper: {
      enabled: bool(paper.enabled, true), color: hex(paper.color, '#f7f4ec'),
      imageData: paperImage(paper.imageData),
      imageFit: oneOf(paper.imageFit, ['cover', 'contain', 'stretch'] as const, 'cover'),
    }, seed: Math.round(num(r.seed, 7, 0, 99999)), time: num(r.time, 0, 0, 3600),
    sourceLayerId: typeof r.sourceLayerId === 'string' ? r.sourceLayerId.slice(0, 40) : undefined,
    quality: oneOf(r.quality, ['auto', 'draft', 'full'] as const, 'auto'), pointer: { x: num(pointer.x, 50, -50, 150), y: num(pointer.y, 50, -50, 150) },
  };
}

export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
export const cloneDoc = (doc: HalftoneDoc): HalftoneDoc => clone(doc);
export function cloneLayerWithFreshIds(layer: HalftoneLayer): HalftoneLayer {
  const copy: HalftoneLayer = JSON.parse(JSON.stringify(layer));
  copy.id = hid('hl');
  const fieldIds = new Map<string, string>();
  copy.fields.forEach(f => { const old = f.id; f.id = hid('f'); fieldIds.set(old, f.id); });
  copy.color.inks.forEach(i => { i.id = hid('i'); });
  copy.modulation.forEach(m => { m.id = hid('m'); if (m.fieldId && fieldIds.has(m.fieldId)) m.fieldId = fieldIds.get(m.fieldId)!; });
  copy.mapping.routes.forEach(x => { x.id = hid('r'); });
  copy.shape.deform.forEach(x => { x.id = hid('d'); });
  copy.animation.tracks.forEach(x => { x.id = hid('t'); });
  const wid = new Map<string, string>();
  copy.warp.items.forEach(x => { x.id = hid('w'); if (x.fieldId && fieldIds.has(x.fieldId)) x.fieldId = fieldIds.get(x.fieldId)!; wid.set(x.id, x.id); });
  copy.density.ops.forEach(x => { x.id = hid('o'); });
  copy.density.zones.forEach(x => { x.id = hid('z'); });
  copy.compose.sources.forEach(x => { x.id = hid('hs'); });
  copy.regions.forEach(x => { x.id = hid('rg'); });
  return copy;
}
