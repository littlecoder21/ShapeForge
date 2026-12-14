/* ═══════════════════════════ Halftone Studio — configuration model ═══════════════════════════
 * Everything the halftone engine does is described by plain, JSON-serialisable data (no functions, no classes), so a
 * configuration can be saved in a project, exported as a preset, validated and diffed. The generator turns this data
 * into geometry; the renderers (canvas / SVG) only draw that geometry.
 *
 * One GradientLayer carries one `HalftoneDoc`; the doc holds any number of independent halftone layers, each with its
 * own pattern, shape, tonal mapping, fields, inks, modulation and animation.
 */

/** 3: file sources (image / SVG) gained the optional `proc` / `svg` / `meta` blocks. Version-2 documents load unchanged. */
export const HALFTONE_VERSION = 3;

/* ───────────── curves ───────────── */

export type CurveKind = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 's-curve' | 'threshold' | 'step' | 'bezier';
export interface CurveSpec { kind: CurveKind; x1: number; y1: number; x2: number; y2: number; steps: number; threshold: number; invert: boolean }
export const CURVE_KINDS: { id: CurveKind; label: string }[] = [
  { id: 'linear', label: 'Linear' }, { id: 'ease-in', label: 'Ease in' }, { id: 'ease-out', label: 'Ease out' }, { id: 'ease-in-out', label: 'Ease in-out' },
  { id: 's-curve', label: 'S-curve' }, { id: 'threshold', label: 'Threshold' }, { id: 'step', label: 'Step' }, { id: 'bezier', label: 'Custom Bézier' },
];

/* ───────────── sources ───────────── */

export type SourceKind = 'constant' | 'linear' | 'radial' | 'angular' | 'diamond' | 'square' | 'shape' | 'noise' | 'ridged' | 'cellular' | 'checker' | 'stripes' | 'waves' | 'plaid' | 'image' | 'text' | 'svg';
export const SOURCE_KINDS: { id: SourceKind; label: string; group: string }[] = [
  { id: 'linear', label: 'Linear gradient', group: 'Gradients' }, { id: 'radial', label: 'Radial gradient', group: 'Gradients' }, { id: 'angular', label: 'Angular gradient', group: 'Gradients' },
  { id: 'diamond', label: 'Diamond gradient', group: 'Gradients' }, { id: 'square', label: 'Square gradient', group: 'Gradients' }, { id: 'shape', label: 'Lobed shape / distance map', group: 'Gradients' },
  { id: 'noise', label: 'Noise', group: 'Procedural' }, { id: 'ridged', label: 'Ridged noise', group: 'Procedural' }, { id: 'cellular', label: 'Cellular noise', group: 'Procedural' },
  { id: 'checker', label: 'Checker', group: 'Procedural' }, { id: 'stripes', label: 'Stripes', group: 'Procedural' }, { id: 'waves', label: 'Waves', group: 'Procedural' }, { id: 'plaid', label: 'Plaid blocks', group: 'Procedural' },
  { id: 'image', label: 'Image / depth map', group: 'Files' }, { id: 'text', label: 'Text mask', group: 'Files' }, { id: 'svg', label: 'SVG mask', group: 'Files' },
  { id: 'constant', label: 'Constant', group: 'Manual' },
];
export interface RampStop { pos: number; color: string }
export type SourceFit = 'cover' | 'contain' | 'stretch';
export interface SourceSpec {
  kind: SourceKind;
  /** constant value 0…1 */
  value: number;
  /** linear gradient end points, % of the canvas */
  ax: number; ay: number; bx: number; by: number;
  /** centre (%) and radius (% of the shorter canvas side) of radial / angular / shape sources */
  cx: number; cy: number; radius: number;
  /** degrees: stripe / wave / plaid direction, angular start */
  angle: number;
  /** pattern period in px (noise, stripes, waves, checker, plaid) */
  scale: number;
  repeats: number; lobes: number; lobeDepth: number;
  octaves: number; warp: number; seed: number;
  softness: number; steps: number;
  contrast: number; gamma: number; invert: boolean;
  ramp: RampStop[];
  text: string; fontFamily: string; fontWeight: number;
  /** data URL of an uploaded image / SVG. For an SVG this is the sanitised ORIGINAL markup — it is never flattened into a bitmap. */
  imageData: string;
  fit: SourceFit; zoom: number; offsetX: number; offsetY: number;
  /** File sources only. All optional: a document saved before they existed loads and renders exactly as it did. */
  proc?: SourceProcessing; svg?: SvgOptions; meta?: SourceMeta;
}

/* ───────────── file sources: one processing model for raster images and SVG ───────────── */

export type AlphaMode = 'keep' | 'flatten' | 'as-tone';
export type OutsideMode = 'auto' | 'extend' | 'transparent' | 'white' | 'black';
export type EdgeMode = 'off' | 'overlay' | 'only';
export type ScalarFrom = 'luma' | 'alpha' | 'both';
export type ChannelMix = 'off' | 'luma' | 'red' | 'green' | 'blue' | 'saturation' | 'value' | 'custom';
export type ExtractMode = 'isolate' | 'remove';
export type SvgParts = 'all' | 'fill' | 'stroke';
/** What a source can report at a point, besides its colour: the shared mapping vocabulary of both source families. */
export type SourceChannel = 'luminance' | 'alpha' | 'red' | 'green' | 'blue' | 'hue' | 'saturation' | 'edge' | 'local' | 'shape';

/** Non-destructive processing of an image or SVG source. The original file is never touched: every value here is applied
 *  to a derived raster that is cached by (file, settings). Defaults are neutral. */
export interface SourceProcessing {
  /** longest edge of the derived raster in px (an SVG is re-rendered at this size, never upscaled from a bitmap) */
  resolution: number;
  /** 0…1: average the source over each dot's cell instead of reading one point (0 = point sampling) */
  cellAverage: number;
  /** sample-time transform (no re-processing): rotation in degrees about the centre, mirror */
  rotation: number; flipX: boolean; flipY: boolean;
  /** crop, % of the source removed on each side. SVG: applied as a new viewBox, so the crop stays vector-sharp */
  crop: { l: number; t: number; r: number; b: number };
  /** what lies outside the source (fit = contain, offsets, rotation) */
  outside: OutsideMode;
  /** transparency: keep it (cut-outs), flatten onto `background`, or turn coverage into tone (opaque = dark) */
  alpha: AlphaMode; background: string;
  /** which value `scalar()` reports (masks, mask routes, size mode "mask") */
  scalarFrom: ScalarFrom;
  /** tone */
  exposure: number; brightness: number; contrast: number; gamma: number;
  autoLevels: number; autoClip: number;
  thresholdOn: boolean; threshold: number; thresholdSoft: number; invert: boolean;
  /** colour */
  grayscale: number; saturation: number; hue: number;
  extractOn: boolean; extractHue: number; extractRange: number; extractSoft: number; extractMode: ExtractMode;
  channel: ChannelMix; weights: [number, number, number];
  /** detail */
  blur: number; sharpen: number; sharpenRadius: number; detail: number; detailRadius: number;
  edgeMode: EdgeMode; edgeAmount: number; edgeRadius: number;
  /** the shape plane (distance inside / outside the artwork) */
  shapeFrom: 'auto' | 'alpha' | 'luma'; shapeThreshold: number; shapeRange: number;
}
export interface SvgOptions { parts: SvgParts }
export interface SourceMeta {
  name: string; type: 'image' | 'svg';
  /** natural size of the file (SVG: the viewBox) */
  width: number; height: number;
  hasAlpha: boolean; bytes: number;
  /** SVG import report */
  svg?: SvgReport;
}
export interface SvgReport {
  viewBox: [number, number, number, number]; elements: number; shapes: number; groups: number;
  hasText: boolean; hasStroke: boolean; hasGradient: boolean; hasFilter: boolean; hasMaskOrClip: boolean; hasImage: boolean;
  colors: string[];
  removed: { scripts: number; handlers: number; external: number; foreign: number; animation: number; other: number };
  warnings: string[];
}

/* ───────────── tonal mapping ───────────── */

export interface ToneConfig {
  brightness: number; contrast: number; gamma: number; midpoint: number;
  levelsLo: number; levelsHi: number;
  thresholdOn: boolean; threshold: number; thresholdSoft: number;
  quantize: number; smoothness: number; invert: boolean;
  clampMin: number; clampMax: number;
  curve: CurveSpec;
}

export type SizeMode = 'tone' | 'uniform' | 'random' | 'gradient' | 'linear' | 'reverse-linear' | 'radial' | 'angular' | 'spiral' | 'wave' | 'noise' | 'contrast' | 'mask' | 'distance' | 'vector' | 'manual';
export const SIZE_MODES: { id: SizeMode; label: string }[] = [
  { id: 'tone', label: 'Image / source luminance' }, { id: 'uniform', label: 'Uniform' }, { id: 'random', label: 'Random' }, { id: 'gradient', label: 'Gradient size' },
  { id: 'linear', label: 'Linear' }, { id: 'reverse-linear', label: 'Reverse linear' }, { id: 'radial', label: 'Radial' }, { id: 'angular', label: 'Angular' },
  { id: 'spiral', label: 'Spiral' }, { id: 'wave', label: 'Wave' }, { id: 'noise', label: 'Noise' }, { id: 'contrast', label: 'Image contrast (edges)' },
  { id: 'mask', label: 'Custom mask' }, { id: 'distance', label: 'Distance field' }, { id: 'vector', label: 'Vector field' }, { id: 'manual', label: 'Manual' },
];
export interface SizeConfig {
  mode: SizeMode;
  /** diameters in px (or in cells when unit = 'cell') */
  min: number; max: number; unit: 'px' | 'cell';
  multiplier: number; rangeLo: number; rangeHi: number;
  areaPreserving: boolean; allowOverlap: boolean;
  curve: CurveSpec;
  growth: number; falloff: number; highlightSuppress: number; shadowExpand: number; dotGain: number;
  variation: number; edgeSensitivity: number;
  toneInfluence: number; manual: number;
  angle: number; frequency: number; phase: number;
}

export type RouteSource = 'tone' | 'luminance' | 'alpha' | 'red' | 'green' | 'blue' | 'hue' | 'saturation' | 'edge' | 'local' | 'shape'
  | 'linear' | 'radial' | 'angular' | 'distance' | 'noise' | 'random' | 'index' | 'mask' | 'pointer' | 'time';
export type RouteTarget = 'size' | 'shape' | 'rotation' | 'opacity' | 'color' | 'density' | 'position' | 'deformation' | 'visibility' | 'spacing' | 'fieldStrength';
export const ROUTE_SOURCES: { id: RouteSource; label: string }[] = [
  { id: 'tone', label: 'Mapped tone' }, { id: 'luminance', label: 'Source luminance' }, { id: 'alpha', label: 'Source alpha' }, { id: 'red', label: 'Source red' }, { id: 'green', label: 'Source green' }, { id: 'blue', label: 'Source blue' },
  { id: 'hue', label: 'Source hue' }, { id: 'saturation', label: 'Source saturation' }, { id: 'edge', label: 'Source edge strength' }, { id: 'local', label: 'Source local contrast' }, { id: 'shape', label: 'Shape depth (inside the artwork)' },
  { id: 'linear', label: 'Linear gradient' }, { id: 'radial', label: 'Radial gradient' }, { id: 'angular', label: 'Angular gradient' }, { id: 'distance', label: 'Distance from centre' },
  { id: 'noise', label: 'Noise' }, { id: 'random', label: 'Random per dot' }, { id: 'index', label: 'Pattern index' }, { id: 'mask', label: 'Mask' }, { id: 'pointer', label: 'Pointer position' }, { id: 'time', label: 'Time' },
];
export const ROUTE_TARGETS: { id: RouteTarget; label: string }[] = [
  { id: 'size', label: 'Dot size' }, { id: 'shape', label: 'Shape morph' }, { id: 'rotation', label: 'Rotation' }, { id: 'opacity', label: 'Opacity' }, { id: 'color', label: 'Colour mix' },
  { id: 'density', label: 'Density' }, { id: 'position', label: 'Position' }, { id: 'spacing', label: 'Spacing (push from origin)' }, { id: 'deformation', label: 'Deformation' }, { id: 'visibility', label: 'Visibility' },
  { id: 'fieldStrength', label: 'Field strength' },
];
export interface Route { id: string; enabled: boolean; source: RouteSource; target: RouteTarget; amount: number; offset: number; invert: boolean; scale: number; angle: number; curve: CurveSpec }

export interface MaskConfig { enabled: boolean; source: SourceSpec; threshold: number; softness: number; invert: boolean }

export interface MappingConfig { source: SourceSpec; tone: ToneConfig; size: SizeConfig; routes: Route[]; mask: MaskConfig }

/* ───────────── pattern ───────────── */

export type PatternType =
  | 'square' | 'rect' | 'rotated' | 'staggered' | 'hex' | 'diamond' | 'isometric'
  | 'radial' | 'concentric' | 'spiral' | 'double-spiral' | 'angular-radial' | 'expanding-radial' | 'rotating-radial'
  | 'random' | 'weighted-random' | 'stochastic' | 'clustered' | 'organic-cluster' | 'noise-dist' | 'cellular' | 'voronoi'
  | 'directional' | 'wave' | 'circular-flow' | 'vortex' | 'flow-field' | 'curved-flow' | 'vector-field' | 'noise-flow'
  | 'nested' | 'dual-grid' | 'interference' | 'symmetry' | 'kaleidoscope' | 'fractal' | 'multi-axis' | 'hybrid'
  /* distribution-quality patterns (the original algorithms above are untouched) */
  | 'poisson' | 'lloyd-weighted' | 'progressive' | 'quadtree';

export type PatternParam =
  | 'spacingX' | 'spacingY' | 'rotation' | 'skew' | 'stagger' | 'subdivision' | 'arms' | 'twist' | 'frequency' | 'amplitude' | 'phase'
  | 'symmetry' | 'clusters' | 'iterations' | 'dualAngle' | 'dualScale' | 'axes' | 'hybrid' | 'curvature' | 'relax' | 'mirror' | 'bias' | 'minDistance';

export interface PatternConfig {
  type: PatternType;
  spacingX: number; spacingY: number; uniform: boolean;
  scale: number; rotation: number; skew: number;
  offsetX: number; offsetY: number;
  /** pattern origin / centre, % of the canvas */
  originX: number; originY: number;
  density: number; stagger: number;
  randomness: number; jitter: number; sizeJitter: number; rotationJitter: number; bias: number;
  symmetry: number; subdivision: number;
  frequency: number; amplitude: number; phase: number;
  arms: number; twist: number; clusters: number; iterations: number;
  dualAngle: number; dualScale: number; axes: number;
  hybridA: PatternType; hybridB: PatternType; hybridMix: number;
  curvature: number; relax: number; mirror: boolean;
  seed: number; repeat: number; invert: boolean;
  /** minimum distance between any two points as a fraction of the local spacing (0 = off). Enforced on every pattern type. */
  minDistance: number;
}

export interface PatternInfo {
  label: string; group: string; blurb: string;
  /** the pattern controls that change this pattern (drives the context-aware panel) */
  params: PatternParam[];
  /** pattern-specific names for shared controls */
  labels?: Partial<Record<PatternParam, string>>;
  /** true when this pattern uses the tonal source to place dots (density follows the image) */
  usesTone?: boolean;
}

/* ───────────── shape ───────────── */

export type ShapeType =
  | 'circle' | 'ellipse' | 'square' | 'rectangle' | 'rounded-square' | 'rounded-rectangle' | 'diamond' | 'triangle' | 'hexagon' | 'pentagon' | 'octagon'
  | 'star' | 'cross' | 'plus' | 'polygon' | 'ring' | 'hollow-circle' | 'hollow-square' | 'chevron' | 'burst' | 'radiating'
  | 'blob' | 'pebble' | 'soft-irregular' | 'organic-polygon' | 'liquid' | 'distorted-circle' | 'random-contour'
  | 'custom-svg' | 'custom-polygon';

export type DeformType = 'squeeze' | 'stretch' | 'twist' | 'taper' | 'bulge' | 'pinch' | 'ripple' | 'wave' | 'organic' | 'noise' | 'roughness' | 'asymmetry' | 'irregular' | 'morph' | 'directional';
export const DEFORM_TYPES: { id: DeformType; label: string }[] = [
  { id: 'squeeze', label: 'Squeeze' }, { id: 'stretch', label: 'Stretch' }, { id: 'twist', label: 'Twist' }, { id: 'taper', label: 'Taper' }, { id: 'bulge', label: 'Bulge' },
  { id: 'pinch', label: 'Pinch' }, { id: 'ripple', label: 'Ripple' }, { id: 'wave', label: 'Wave' }, { id: 'organic', label: 'Organic distortion' }, { id: 'noise', label: 'Noise' },
  { id: 'roughness', label: 'Edge roughness' }, { id: 'asymmetry', label: 'Asymmetry' }, { id: 'irregular', label: 'Smooth irregularity' }, { id: 'morph', label: 'Shape morph' }, { id: 'directional', label: 'Directional (follows flow)' },
];
export interface DeformItem {
  id: string; enabled: boolean; type: DeformType;
  amount: number; xStrength: number; yStrength: number; frequency: number; phase: number; scale: number; smoothness: number;
  direction: number; edge: number; center: number; randomness: number; seed: number;
  /** how the amount varies across the composition */
  spatial: 'none' | 'x' | 'y' | 'radial' | 'noise';
}

export type MorphDrive = 'constant' | 'tone' | 'random' | 'radial' | 'index' | 'field' | 'noise' | 'linear' | 'distance';
export const MORPH_DRIVES: { id: MorphDrive; label: string }[] = [
  { id: 'constant', label: 'Constant' }, { id: 'tone', label: 'Tone' }, { id: 'random', label: 'Random' }, { id: 'radial', label: 'Distance from origin' }, { id: 'index', label: 'Pattern index' },
  { id: 'field', label: 'Field strength' }, { id: 'noise', label: 'Smooth noise' }, { id: 'linear', label: 'Linear gradient' }, { id: 'distance', label: 'Distance from edge' },
];
export interface MorphConfig { enabled: boolean; target: ShapeType; amount: number; curve: CurveSpec; variation: number; drive: MorphDrive }

export type ShapeOrientation = 'fixed' | 'pattern' | 'tone' | 'radial' | 'tangent' | 'random' | 'flow' | 'gradient' | 'noise' | 'alternate';
export const SHAPE_ORIENTATIONS: { id: ShapeOrientation; label: string }[] = [
  { id: 'fixed', label: 'Fixed' }, { id: 'pattern', label: 'Follow pattern' }, { id: 'tone', label: 'By tone' }, { id: 'radial', label: 'Radial (away from origin)' }, { id: 'tangent', label: 'Tangent (around origin)' },
  { id: 'random', label: 'Random' }, { id: 'flow', label: 'Follow field flow' }, { id: 'gradient', label: 'Follow tone gradient' }, { id: 'noise', label: 'Smooth noise' }, { id: 'alternate', label: 'Alternate by row' },
];
export type StretchAxis = 'orientation' | 'flow' | 'gradient' | 'radial' | 'tangent' | 'fixed';
export type ShapeDistribution = 'random' | 'sequence' | 'noise' | 'radial' | 'tone' | 'checker';
/** Advanced per-element behaviour. Everything is off by default, so an old shape renders exactly as before. */
export interface ShapeBehavior {
  /** turn the elements toward flow / the tone gradient / noise by `alignAmount` (blended on top of `orientation`) */
  align: 'none' | 'flow' | 'gradient' | 'noise'; alignAmount: number; alignOffset: number; alignScale: number;
  /** directional scaling: elongate (>0) or squash (<0) each element along an axis */
  stretchEnabled: boolean; stretchAxis: StretchAxis; stretchAmount: number; stretchAngle: number; stretchTone: number; stretchMax: number;
  /** how the alternate (variation) shapes are chosen */
  distribution: ShapeDistribution; distributionScale: number;
  /** spatially coherent size / rotation variation (noise) */
  spatialAmount: number; spatialScale: number; spatialSize: number; spatialRotation: number;
  /** smooth irregularity added to the deformation amount, coherent over `irregularityScale` px */
  irregularity: number; irregularityScale: number;
  /** restrict the whole behaviour to a zone */
  influence: ZoneInfluence;
}

export interface ShapeConfig {
  type: ShapeType;
  width: number; height: number; rotation: number;
  orientation: ShapeOrientation;
  cornerRadius: number; roundness: number; smoothness: number;
  sides: number; points: number; innerRatio: number; arms: number;
  irregularity: number; edgeIrregularity: number;
  hollow: number; innerScale: number;
  fill: boolean; stroke: boolean; strokeWidth: number; strokeColor: string;
  variationShapes: ShapeType[]; variation: number;
  morph: MorphConfig;
  deform: DeformItem[];
  customPath: string; customPoints: [number, number][];
  seed: number;
  behavior: ShapeBehavior;
}

/* ───────────── fields ───────────── */

export type FieldType = 'radial' | 'directional' | 'wave' | 'spiral' | 'vortex' | 'noise' | 'ripple' | 'circular' | 'linear' | 'vector' | 'flow' | 'attraction' | 'repulsion';
export const FIELD_TYPES: { id: FieldType; label: string }[] = [
  { id: 'radial', label: 'Radial' }, { id: 'directional', label: 'Directional' }, { id: 'wave', label: 'Wave' }, { id: 'spiral', label: 'Spiral' }, { id: 'vortex', label: 'Vortex' },
  { id: 'noise', label: 'Noise' }, { id: 'ripple', label: 'Ripple' }, { id: 'circular', label: 'Circular ring' }, { id: 'linear', label: 'Linear gradient' }, { id: 'vector', label: 'Vector' },
  { id: 'flow', label: 'Flow' }, { id: 'attraction', label: 'Attraction' }, { id: 'repulsion', label: 'Repulsion' },
];
export type FieldTarget = 'position' | 'size' | 'spacing' | 'rotation' | 'shape' | 'opacity' | 'color' | 'density' | 'distortion' | 'deformation';
export const FIELD_TARGETS: { id: FieldTarget; label: string }[] = [
  { id: 'position', label: 'Position' }, { id: 'size', label: 'Size' }, { id: 'spacing', label: 'Spacing' }, { id: 'rotation', label: 'Rotation' }, { id: 'shape', label: 'Shape' },
  { id: 'opacity', label: 'Opacity' }, { id: 'color', label: 'Colour' }, { id: 'density', label: 'Density' }, { id: 'distortion', label: 'Distortion' }, { id: 'deformation', label: 'Deformation' },
];
export type FieldFalloff = 'linear' | 'smooth' | 'gaussian' | 'inverse' | 'none';
export type FieldBlend = 'add' | 'multiply' | 'max' | 'min' | 'average' | 'replace';
export interface FieldConfig {
  id: string; name: string; enabled: boolean; type: FieldType;
  x: number; y: number; radius: number;
  strength: number; direction: number; frequency: number; phase: number; speed: number; scale: number;
  falloff: FieldFalloff; smoothness: number; influence: number; attenuation: number;
  blend: FieldBlend; seed: number;
  /** colour the field mixes toward when it targets "color" */
  color: string;
  targets: Record<FieldTarget, number>;
}

/* ───────────── inks / colour ───────────── */

export type ColorMode = 'mono' | 'single' | 'duotone' | 'tritone' | 'multi' | 'gradient-ink' | 'palette' | 'rgb' | 'cmyk' | 'custom';
export const COLOR_MODES: { id: ColorMode; label: string }[] = [
  { id: 'mono', label: 'Monochrome' }, { id: 'single', label: 'Single ink' }, { id: 'duotone', label: 'Duotone' }, { id: 'tritone', label: 'Tritone' }, { id: 'multi', label: 'Multicolor (from source)' },
  { id: 'gradient-ink', label: 'Gradient ink' }, { id: 'palette', label: 'Custom palette' }, { id: 'rgb', label: 'RGB separation' }, { id: 'cmyk', label: 'CMYK separation' }, { id: 'custom', label: 'Custom channels' },
];
export type InkChannel = 'darkness' | 'luma' | 'alpha' | 'cyan' | 'magenta' | 'yellow' | 'black' | 'red' | 'green' | 'blue' | 'saturation' | 'custom';
export const INK_CHANNELS: { id: InkChannel; label: string }[] = [
  { id: 'darkness', label: 'Darkness (1 − luminance)' }, { id: 'luma', label: 'Luminance' }, { id: 'alpha', label: 'Alpha' }, { id: 'cyan', label: 'Cyan' }, { id: 'magenta', label: 'Magenta' },
  { id: 'yellow', label: 'Yellow' }, { id: 'black', label: 'Black (K)' }, { id: 'red', label: 'Red' }, { id: 'green', label: 'Green' }, { id: 'blue', label: 'Blue' }, { id: 'saturation', label: 'Saturation' }, { id: 'custom', label: 'Custom weights' },
];
export type ColorFrom = 'ink' | 'source' | 'gradient' | 'palette';
export type HTBlend = 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light' | 'difference' | 'exclusion' | 'plus-lighter';
export const HT_BLENDS: HTBlend[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'plus-lighter'];

export interface InkConfig {
  id: string; name: string; enabled: boolean;
  channel: InkChannel; weights: [number, number, number];
  color: string; colorFrom: ColorFrom;
  opacity: number; blend: HTBlend;
  /** pattern overrides ('' = use the layer's) */
  patternType: PatternType | '';
  angle: number; spacing: number; scale: number; offsetX: number; offsetY: number;
  shapeType: ShapeType | '';
  sizeMul: number;
  threshold: number; contrast: number; gamma: number; density: number; rotation: number;
  curve: CurveSpec;
  /** registration offset in px */
  regX: number; regY: number;
  /** own source (null = the layer's source) */
  source: SourceSpec | null;
}
export interface ColorConfig {
  mode: ColorMode;
  inks: InkConfig[];
  gradientInk: RampStop[];
  palette: string[];
  printMode: 'print' | 'artistic';
  misalign: number; bleed: number; spread: number; gain: number; overprint: boolean;
  seed: number;
}

/* ───────────── modulation / animation ───────────── */

export type ModSource = 'sine' | 'triangle' | 'saw' | 'noise' | 'gradient' | 'radial' | 'angular' | 'envelope' | 'curve' | 'field' | 'orbit';
export type ModTarget = 'size' | 'spacing' | 'rotation' | 'position' | 'orbit' | 'opacity' | 'shape' | 'color' | 'density' | 'deformation' | 'frequency';
export type ModBlend = 'add' | 'multiply' | 'replace' | 'max' | 'min';
export const MOD_SOURCES: { id: ModSource; label: string }[] = [
  { id: 'sine', label: 'Sine' }, { id: 'triangle', label: 'Triangle' }, { id: 'saw', label: 'Sawtooth' }, { id: 'noise', label: 'Noise' }, { id: 'gradient', label: 'Gradient' },
  { id: 'radial', label: 'Radial' }, { id: 'angular', label: 'Angular' }, { id: 'envelope', label: 'Envelope' }, { id: 'curve', label: 'Custom curve' }, { id: 'field', label: 'Field input' },
  { id: 'orbit', label: 'Cosmic orbit' },
];
export const MOD_TARGETS: { id: ModTarget; label: string }[] = [
  { id: 'size', label: 'Size' }, { id: 'spacing', label: 'Spacing' }, { id: 'rotation', label: 'Rotation' }, { id: 'position', label: 'Position' }, { id: 'orbit', label: 'Orbit around origin' }, { id: 'opacity', label: 'Opacity' },
  { id: 'shape', label: 'Shape morph' }, { id: 'color', label: 'Colour mix' }, { id: 'density', label: 'Density' }, { id: 'deformation', label: 'Deformation' }, { id: 'frequency', label: 'Pattern frequency (wave / flow / interference)' },
];
export interface ModConfig {
  id: string; enabled: boolean; source: ModSource; target: ModTarget;
  amount: number; frequency: number; speed: number; phase: number; direction: number; offset: number;
  rangeLo: number; rangeHi: number; curve: CurveSpec; blend: ModBlend; seed: number; fieldId: string;
}

export type AnimMode = 'continuous' | 'oscillate' | 'ping-pong' | 'loop' | 'drift' | 'random' | 'directional' | 'wave' | 'keyframes';
export type AnimTarget = 'rotation' | 'size' | 'spacing' | 'wave' | 'fieldPosition' | 'fieldStrength' | 'noise' | 'spiral' | 'morph' | 'hue' | 'inkOffset' | 'registration' | 'distortion' | 'density' | 'warpPhase' | 'warpStrength';
export const ANIM_MODES: { id: AnimMode; label: string }[] = [
  { id: 'continuous', label: 'Continuous' }, { id: 'oscillate', label: 'Oscillation' }, { id: 'ping-pong', label: 'Ping-pong' }, { id: 'loop', label: 'Loop' },
  { id: 'drift', label: 'Drift' }, { id: 'random', label: 'Random motion' }, { id: 'directional', label: 'Directional' }, { id: 'wave', label: 'Wave motion' }, { id: 'keyframes', label: 'Keyframes' },
];
export const ANIM_TARGETS: { id: AnimTarget; label: string }[] = [
  { id: 'rotation', label: 'Pattern rotation' }, { id: 'size', label: 'Dot size' }, { id: 'spacing', label: 'Spacing' }, { id: 'wave', label: 'Wave position' }, { id: 'fieldPosition', label: 'Field position' },
  { id: 'fieldStrength', label: 'Field strength' }, { id: 'noise', label: 'Noise' }, { id: 'spiral', label: 'Spiral twist' }, { id: 'morph', label: 'Shape morph' }, { id: 'hue', label: 'Colour (hue)' },
  { id: 'inkOffset', label: 'Ink offset' }, { id: 'registration', label: 'Channel registration' }, { id: 'distortion', label: 'Distortion' }, { id: 'density', label: 'Density' },
  { id: 'warpPhase', label: 'Warp phase' }, { id: 'warpStrength', label: 'Warp strength' },
];
export interface AnimKey { t: number; v: number }
export interface AnimTrack { id: string; enabled: boolean; target: AnimTarget; amplitude: number; frequency: number; phase: number; direction: number; sync: boolean; keys: AnimKey[] }
export interface AnimConfig {
  enabled: boolean; mode: AnimMode; duration: number; speed: number; start: number; end: number;
  loop: boolean; easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
  tracks: AnimTrack[];
}

/* ───────────── zones: the one region shape shared by density zones, regions, hybrid masks, warp influence ───────────── */

export type ZoneShape = 'circle' | 'ellipse' | 'rect' | 'curve' | 'linear' | 'radial' | 'mask';
export const ZONE_SHAPES: { id: ZoneShape; label: string }[] = [
  { id: 'circle', label: 'Circle' }, { id: 'ellipse', label: 'Ellipse' }, { id: 'rect', label: 'Rectangle' }, { id: 'curve', label: 'Curve' },
  { id: 'linear', label: 'Linear gradient' }, { id: 'radial', label: 'Radial gradient' }, { id: 'mask', label: 'Mask (procedural source)' },
];
export type ZoneFalloff = 'none' | 'linear' | 'smooth' | 'gaussian';
export type ZoneCurvePoint = [number, number];
export interface ZoneConfig {
  shape: ZoneShape;
  /** centre, % of the canvas */
  x: number; y: number;
  /** size, % of the shorter canvas side: radius for circle / radial, half-width and half-height for ellipse / rect / curve, ramp length for linear */
  width: number; height: number;
  /** degrees; for a linear zone this is the direction of the ramp */
  rotation: number;
  /** how much of the zone's size is a soft edge (0 = hard) */
  feather: number;
  falloff: ZoneFalloff;
  invert: boolean;
  /** shape = 'mask': a procedural source, thresholded at `threshold` with `feather` softness */
  source: SourceSpec | null;
  threshold: number;
  /** Closed, smoothed outline in normalized coordinates (-1…1), used when shape = 'curve'. */
  curvePoints: ZoneCurvePoint[];
}
/** A zone used to restrict (gate) another effect to part of the canvas. */
export interface ZoneInfluence { enabled: boolean; zone: ZoneConfig; /** 0…1: how strongly the zone gates the effect (1 = fully inside only) */ amount: number }

/* ───────────── warp stack ───────────── */

export type WarpType = 'wave' | 'radial' | 'twist' | 'turbulence' | 'curl' | 'pinch' | 'bulge' | 'perspective' | 'stretch' | 'swirl' | 'field';
export const WARP_TYPES: { id: WarpType; label: string; blurb: string }[] = [
  { id: 'wave', label: 'Wave', blurb: 'Rows ripple sideways along a direction.' },
  { id: 'radial', label: 'Radial ripple', blurb: 'Concentric ripples that push points in and out.' },
  { id: 'twist', label: 'Twist', blurb: 'Rotates points around a centre; the angle grows with distance.' },
  { id: 'turbulence', label: 'Turbulence', blurb: 'Smooth noise displacement.' },
  { id: 'curl', label: 'Curl / flow', blurb: 'Divergence-free flow displacement — swirling, never bunching.' },
  { id: 'pinch', label: 'Pinch', blurb: 'Pulls points toward a centre.' },
  { id: 'bulge', label: 'Bulge', blurb: 'Pushes points away from a centre like a lens.' },
  { id: 'perspective', label: 'Perspective', blurb: 'Foreshortens the pattern toward a vanishing line.' },
  { id: 'stretch', label: 'Directional stretch', blurb: 'Stretches or squeezes along a direction.' },
  { id: 'swirl', label: 'Swirl', blurb: 'Rotates points around a centre; strongest in the middle.' },
  { id: 'field', label: 'Field warp', blurb: 'Displaces points along the vectors of the layer’s fields.' },
];
export type WarpBlend = 'add' | 'replace' | 'max' | 'average';
export interface WarpItem {
  id: string; name: string; enabled: boolean; type: WarpType;
  /** unit-less strength, −3…3 (the sign reverses the effect) */
  strength: number;
  /** displacement size in px for the displacement types (wave, radial, turbulence, curl, field) */
  amplitude: number;
  /** period / noise scale in px */
  scale: number; frequency: number;
  /** degrees */
  direction: number; phase: number;
  octaves: number;
  /** centre (% of canvas) and radius (% of the shorter side) for the centred types */
  x: number; y: number; radius: number;
  falloff: FieldFalloff;
  /** how this item combines with what the earlier items already did */
  blend: WarpBlend;
  seed: number;
  /** field warp: which field (empty = all enabled fields) */
  fieldId: string;
  influence: ZoneInfluence;
}
export interface WarpConfig {
  enabled: boolean;
  items: WarpItem[];
  /** let the warp also change the local spacing and direction (so dots stay evenly packed and aligned) */
  follow: boolean;
}

/* ───────────── spatial density engine ───────────── */

export type DensityOpType = 'increase' | 'reduce' | 'multiply' | 'offset' | 'threshold' | 'invert' | 'remap' | 'smooth' | 'quantize' | 'falloff' | 'clamp';
export const DENSITY_OPS: { id: DensityOpType; label: string; blurb: string }[] = [
  { id: 'increase', label: 'Increase', blurb: 'Adds the source value to the density.' },
  { id: 'reduce', label: 'Reduce', blurb: 'Subtracts the source value from the density.' },
  { id: 'multiply', label: 'Multiply', blurb: 'Scales the density by the source value.' },
  { id: 'offset', label: 'Offset', blurb: 'Shifts the density up or down.' },
  { id: 'threshold', label: 'Threshold', blurb: 'Snaps the density to on / off around a level.' },
  { id: 'invert', label: 'Invert', blurb: 'Turns dense into sparse and back.' },
  { id: 'remap', label: 'Remap', blurb: 'Maps an input range of the density onto an output range.' },
  { id: 'smooth', label: 'Smooth', blurb: 'Eases the density with a smooth S-curve.' },
  { id: 'quantize', label: 'Quantize', blurb: 'Snaps the density to a few steps.' },
  { id: 'falloff', label: 'Radial falloff', blurb: 'Fades the density out from a centre.' },
  { id: 'clamp', label: 'Clamp', blurb: 'Keeps the density inside a range.' },
];
export type DensitySourceKind = 'none' | 'tone' | 'noise' | 'ridged' | 'cellular' | 'linear' | 'radial' | 'angular' | 'stripes' | 'waves' | 'checker' | 'edge' | 'random' | 'paint' | 'field';
export const DENSITY_SOURCES: { id: DensitySourceKind; label: string }[] = [
  { id: 'none', label: 'None (constant)' }, { id: 'tone', label: 'Mapped tone (image)' }, { id: 'noise', label: 'Noise' }, { id: 'ridged', label: 'Ridged noise' }, { id: 'cellular', label: 'Cellular noise' },
  { id: 'linear', label: 'Linear gradient' }, { id: 'radial', label: 'Radial gradient' }, { id: 'angular', label: 'Angular gradient' }, { id: 'stripes', label: 'Stripes' }, { id: 'waves', label: 'Waves' },
  { id: 'checker', label: 'Checker' }, { id: 'edge', label: 'Distance from edge' }, { id: 'random', label: 'Random per dot' }, { id: 'paint', label: 'Painted map' }, { id: 'field', label: 'Field strength' },
];
export interface DensityOp {
  id: string; name: string; enabled: boolean; type: DensityOpType;
  /** 0…2 (the strength of the operation); `offset` allows −1…1 */
  amount: number;
  source: DensitySourceKind;
  scale: number; angle: number; cx: number; cy: number; radius: number; seed: number;
  invert: boolean; curve: CurveSpec;
  /** clamp range / remap input range */
  lo: number; hi: number;
  /** remap output range */
  outLo: number; outHi: number;
  threshold: number; softness: number; steps: number;
  influence: ZoneInfluence;
}
export type DensityBlend = 'multiply' | 'add' | 'replace' | 'max' | 'min';
export interface DensityZone {
  id: string; name: string; enabled: boolean;
  zone: ZoneConfig;
  strength: number;
  /** multiply: target = density × multiplier + offset · add: density + offset · replace: density → offset (absolute) · max / min: like multiply, then keep the larger / smaller */
  multiplier: number; offset: number;
  blend: DensityBlend;
}
/** Low-resolution influence map. Channels are signed bytes (−127…127 ↔ −1…1) stored as base64; empty string = all zero. */
export interface PaintMap { w: number; h: number; density: string; size: string; spacing: string }
export interface DensityConfig {
  enabled: boolean;
  ops: DensityOp[];
  zones: DensityZone[];
  paint: PaintMap;
  paintEnabled: boolean;
  /** 0…2: how strongly the painted density / size / spacing channels act */
  paintStrength: number;
  /** let density above 1 add finer infill dots (otherwise density can only thin the base pattern) */
  infill: boolean;
}

/* ───────────── hybrid pattern engine ───────────── */

export type HybridBlend = 'union' | 'additive' | 'intersect' | 'subtract' | 'weighted' | 'masked' | 'density' | 'spatial';
export const HYBRID_BLENDS: { id: HybridBlend; label: string; blurb: string }[] = [
  { id: 'union', label: 'Union', blurb: 'Adds this pattern and removes dots that would touch an existing dot.' },
  { id: 'additive', label: 'Additive', blurb: 'Adds every dot of this pattern, overlaps included.' },
  { id: 'intersect', label: 'Intersect', blurb: 'Keeps only the dots both patterns share.' },
  { id: 'subtract', label: 'Subtract', blurb: 'Removes existing dots that sit on this pattern.' },
  { id: 'weighted', label: 'Weighted', blurb: 'Mixes the two patterns by weight, dot by dot.' },
  { id: 'masked', label: 'Masked', blurb: 'This pattern replaces the existing one inside the mask.' },
  { id: 'density', label: 'Density', blurb: 'Cross-fades the patterns with a noise density field.' },
  { id: 'spatial', label: 'Spatial', blurb: 'Cross-fades the patterns softly across the mask.' },
];
export interface HybridSource {
  id: string; name: string; enabled: boolean;
  type: PatternType;
  /** 0…1: share of this source's dots that is used (weighted blend: how much of the mix it owns) */
  weight: number;
  blend: HybridBlend;
  offsetX: number; offsetY: number; scale: number; rotation: number; seed: number;
  /** spacing multiplier of this source relative to the base spacing */
  spacing: number;
  /** thins this source's dots (0…1 of the dots survive) */
  density: number;
  mask: { enabled: boolean; zone: ZoneConfig };
  /** the noise field used by the 'density' blend */
  fieldScale: number; fieldSeed: number;
}
export interface ComposeConfig {
  enabled: boolean;
  /** keep the layer's own pattern as the first source */
  includeBase: boolean;
  /** dots closer than this (fraction of the local spacing) count as the same dot */
  tolerance: number;
  sources: HybridSource[];
}

/* ───────────── pattern regions ───────────── */

export type RegionMode = 'replace' | 'add' | 'crossfade';
export type RegionBlend = 'normal' | 'multiply' | 'add';
export interface PatternRegion {
  id: string; name: string; enabled: boolean;
  zone: ZoneConfig;
  /** '' = keep the layer's pattern; otherwise this pattern fills the region */
  patternType: PatternType | '';
  mode: RegionMode;
  spacing: number; rotation: number; seed: number;
  /** multipliers / offsets applied inside the region (scaled by the zone coverage) */
  density: number; dotSize: number; variation: number; tone: number; warpInfluence: number; opacity: number;
  /** how overlapping regions combine their numeric overrides */
  blend: RegionBlend;
}

/* ───────────── layer + document ───────────── */

export type ExportProfile = 'compact' | 'balanced' | 'maximum' | 'hybrid';
export const EXPORT_PROFILES: { id: ExportProfile; label: string; blurb: string }[] = [
  { id: 'compact', label: 'Compact', blurb: 'Smallest file: shared shape definitions, merged paths and 1-decimal coordinates.' },
  { id: 'balanced', label: 'Balanced', blurb: 'The default: native circles / rects where possible, shared shapes elsewhere.' },
  { id: 'maximum', label: 'Maximum detail', blurb: 'Every element written out on its own with 3-decimal precision.' },
  { id: 'hybrid', label: 'Hybrid', blurb: 'Vector for the larger dots; the finest dots are merged into one raster-free speck path.' },
];
export interface AdvancedConfig {
  maxElements: number; detail: number; maxDisplace: number; antialias: boolean; cull: boolean;
  /** SVG export profile */
  exportProfile: ExportProfile;
  /** lower the element budget and shape detail automatically while the canvas is being edited */
  adaptiveQuality: boolean;
}

export interface HalftoneLayer {
  id: string; name: string; visible: boolean; locked: boolean; solo: boolean; group: string;
  opacity: number; blend: HTBlend; seed: number;
  pointerEffect: { style: 'none' | 'repel' | 'attract' | 'swirl' | 'ripple' | 'grow' | 'shrink' | 'spotlight' | 'scatter' | 'trailfx'; radius: number; strength: number };
  pattern: PatternConfig; shape: ShapeConfig; mapping: MappingConfig;
  fields: FieldConfig[]; color: ColorConfig; modulation: ModConfig[]; animation: AnimConfig; advanced: AdvancedConfig;
  /** the pattern warp stack */
  warp: WarpConfig;
  /** spatial density engine: operations, zones and the painted influence map */
  density: DensityConfig;
  /** hybrid pattern composition (several pattern sources blended into one dot set) */
  compose: ComposeConfig;
  /** pattern regions (a zone with its own pattern and numeric overrides) */
  regions: PatternRegion[];
}
export interface HalftoneDoc {
  version: number;
  layers: HalftoneLayer[];
  selected: string;
  paper: { enabled: boolean; color: string; imageData?: string; imageFit?: SourceFit };
  /** Optional mesh layer in the enclosing gradient project, sampled for dot colours. */
  sourceLayerId?: string;
  seed: number;
  /** seconds, used by animation / time-based modulation when evaluating a still frame */
  time: number;
  quality: 'auto' | 'draft' | 'full';
  /** pointer position (% of canvas) used by "pointer" routes; runtime-only, never animated by the engine */
  pointer: { x: number; y: number };
}

export interface HalftonePreset { id: string; name: string; group: string; blurb: string; layers: Partial<HalftoneLayer>[]; paper?: { enabled: boolean; color: string } }
