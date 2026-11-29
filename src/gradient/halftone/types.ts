/* ═══════════════════════════ Halftone Studio — configuration model ═══════════════════════════
 * Everything the halftone engine does is described by plain, JSON-serialisable data (no functions, no classes), so a
 * configuration can be saved in a project, exported as a preset, validated and diffed. The generator turns this data
 * into geometry; the renderers (canvas / SVG) only draw that geometry.
 *
 * One GradientLayer carries one `HalftoneDoc`; the doc holds any number of independent halftone layers, each with its
 * own pattern, shape, tonal mapping, fields, inks, modulation and animation.
 */

export const HALFTONE_VERSION = 2;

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
  /** data URL of an uploaded image / SVG (downscaled by the UI before it is stored) */
  imageData: string;
  fit: SourceFit; zoom: number; offsetX: number; offsetY: number;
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

export type RouteSource = 'tone' | 'luminance' | 'alpha' | 'red' | 'green' | 'blue' | 'linear' | 'radial' | 'angular' | 'distance' | 'noise' | 'random' | 'index' | 'mask' | 'pointer' | 'time';
export type RouteTarget = 'size' | 'shape' | 'rotation' | 'opacity' | 'color' | 'density' | 'position' | 'deformation' | 'visibility';
export const ROUTE_SOURCES: { id: RouteSource; label: string }[] = [
  { id: 'tone', label: 'Mapped tone' }, { id: 'luminance', label: 'Source luminance' }, { id: 'alpha', label: 'Source alpha' }, { id: 'red', label: 'Source red' }, { id: 'green', label: 'Source green' }, { id: 'blue', label: 'Source blue' },
  { id: 'linear', label: 'Linear gradient' }, { id: 'radial', label: 'Radial gradient' }, { id: 'angular', label: 'Angular gradient' }, { id: 'distance', label: 'Distance from centre' },
  { id: 'noise', label: 'Noise' }, { id: 'random', label: 'Random per dot' }, { id: 'index', label: 'Pattern index' }, { id: 'mask', label: 'Mask' }, { id: 'pointer', label: 'Pointer position' }, { id: 'time', label: 'Time' },
];
export const ROUTE_TARGETS: { id: RouteTarget; label: string }[] = [
  { id: 'size', label: 'Dot size' }, { id: 'shape', label: 'Shape morph' }, { id: 'rotation', label: 'Rotation' }, { id: 'opacity', label: 'Opacity' }, { id: 'color', label: 'Colour mix' },
  { id: 'density', label: 'Density' }, { id: 'position', label: 'Position' }, { id: 'deformation', label: 'Deformation' }, { id: 'visibility', label: 'Visibility' },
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
  | 'nested' | 'dual-grid' | 'interference' | 'symmetry' | 'kaleidoscope' | 'fractal' | 'multi-axis' | 'hybrid';

export type PatternParam =
  | 'spacingX' | 'spacingY' | 'rotation' | 'skew' | 'stagger' | 'subdivision' | 'arms' | 'twist' | 'frequency' | 'amplitude' | 'phase'
  | 'symmetry' | 'clusters' | 'iterations' | 'dualAngle' | 'dualScale' | 'axes' | 'hybrid' | 'curvature' | 'relax' | 'mirror' | 'bias';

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

export interface MorphConfig { enabled: boolean; target: ShapeType; amount: number; curve: CurveSpec; variation: number; drive: 'constant' | 'tone' | 'random' | 'radial' | 'index' }

export interface ShapeConfig {
  type: ShapeType;
  width: number; height: number; rotation: number;
  orientation: 'fixed' | 'pattern' | 'tone' | 'radial' | 'tangent' | 'random';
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

export type ModSource = 'sine' | 'triangle' | 'saw' | 'noise' | 'gradient' | 'radial' | 'angular' | 'envelope' | 'curve' | 'field';
export type ModTarget = 'size' | 'spacing' | 'rotation' | 'position' | 'opacity' | 'shape' | 'color' | 'density' | 'deformation' | 'frequency';
export type ModBlend = 'add' | 'multiply' | 'replace' | 'max' | 'min';
export const MOD_SOURCES: { id: ModSource; label: string }[] = [
  { id: 'sine', label: 'Sine' }, { id: 'triangle', label: 'Triangle' }, { id: 'saw', label: 'Sawtooth' }, { id: 'noise', label: 'Noise' }, { id: 'gradient', label: 'Gradient' },
  { id: 'radial', label: 'Radial' }, { id: 'angular', label: 'Angular' }, { id: 'envelope', label: 'Envelope' }, { id: 'curve', label: 'Custom curve' }, { id: 'field', label: 'Field input' },
];
export const MOD_TARGETS: { id: ModTarget; label: string }[] = [
  { id: 'size', label: 'Size' }, { id: 'spacing', label: 'Spacing' }, { id: 'rotation', label: 'Rotation' }, { id: 'position', label: 'Position' }, { id: 'opacity', label: 'Opacity' },
  { id: 'shape', label: 'Shape morph' }, { id: 'color', label: 'Colour mix' }, { id: 'density', label: 'Density' }, { id: 'deformation', label: 'Deformation' }, { id: 'frequency', label: 'Pattern frequency (wave / flow / interference)' },
];
export interface ModConfig {
  id: string; enabled: boolean; source: ModSource; target: ModTarget;
  amount: number; frequency: number; speed: number; phase: number; direction: number; offset: number;
  rangeLo: number; rangeHi: number; curve: CurveSpec; blend: ModBlend; seed: number; fieldId: string;
}

export type AnimMode = 'continuous' | 'oscillate' | 'ping-pong' | 'loop' | 'drift' | 'random' | 'directional' | 'wave' | 'keyframes';
export type AnimTarget = 'rotation' | 'size' | 'spacing' | 'wave' | 'fieldPosition' | 'fieldStrength' | 'noise' | 'spiral' | 'morph' | 'hue' | 'inkOffset' | 'registration' | 'distortion' | 'density';
export const ANIM_MODES: { id: AnimMode; label: string }[] = [
  { id: 'continuous', label: 'Continuous' }, { id: 'oscillate', label: 'Oscillation' }, { id: 'ping-pong', label: 'Ping-pong' }, { id: 'loop', label: 'Loop' },
  { id: 'drift', label: 'Drift' }, { id: 'random', label: 'Random motion' }, { id: 'directional', label: 'Directional' }, { id: 'wave', label: 'Wave motion' }, { id: 'keyframes', label: 'Keyframes' },
];
export const ANIM_TARGETS: { id: AnimTarget; label: string }[] = [
  { id: 'rotation', label: 'Pattern rotation' }, { id: 'size', label: 'Dot size' }, { id: 'spacing', label: 'Spacing' }, { id: 'wave', label: 'Wave position' }, { id: 'fieldPosition', label: 'Field position' },
  { id: 'fieldStrength', label: 'Field strength' }, { id: 'noise', label: 'Noise' }, { id: 'spiral', label: 'Spiral twist' }, { id: 'morph', label: 'Shape morph' }, { id: 'hue', label: 'Colour (hue)' },
  { id: 'inkOffset', label: 'Ink offset' }, { id: 'registration', label: 'Channel registration' }, { id: 'distortion', label: 'Distortion' }, { id: 'density', label: 'Density' },
];
export interface AnimKey { t: number; v: number }
export interface AnimTrack { id: string; enabled: boolean; target: AnimTarget; amplitude: number; frequency: number; phase: number; direction: number; sync: boolean; keys: AnimKey[] }
export interface AnimConfig {
  enabled: boolean; mode: AnimMode; duration: number; speed: number; start: number; end: number;
  loop: boolean; easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
  tracks: AnimTrack[];
}

/* ───────────── layer + document ───────────── */

export interface AdvancedConfig { maxElements: number; detail: number; maxDisplace: number; antialias: boolean; cull: boolean }

export interface HalftoneLayer {
  id: string; name: string; visible: boolean; locked: boolean; solo: boolean; group: string;
  opacity: number; blend: HTBlend; seed: number;
  pointerEffect: { style: 'none' | 'repel' | 'attract' | 'swirl' | 'ripple' | 'grow' | 'shrink' | 'spotlight' | 'scatter' | 'trailfx'; radius: number; strength: number };
  pattern: PatternConfig; shape: ShapeConfig; mapping: MappingConfig;
  fields: FieldConfig[]; color: ColorConfig; modulation: ModConfig[]; animation: AnimConfig; advanced: AdvancedConfig;
}
export interface HalftoneDoc {
  version: number;
  layers: HalftoneLayer[];
  selected: string;
  paper: { enabled: boolean; color: string };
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
