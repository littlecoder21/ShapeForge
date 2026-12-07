import type { FieldSpace } from '../engine/colorScience';

/* ═══════════ Structured Net Mesh — data model ═══════════
 * A net mesh is a connected grid of nodes (rows × columns of control points). Every node owns four directional Bézier handles
 * (top / right / bottom / left). Each handle is the control point of the edge that leaves the node in that direction, so every edge
 * is one cubic Bézier shared by the two cells that touch it: boundaries can never open a gap between neighbouring cells.
 *
 * Everything is stored in the same units as the existing Freeform Mesh: x / y are percentages of the canvas width / height, and a
 * handle is a vector *relative to its node* in the same percentage units, so moving a node never detaches its handles.
 * Rows, columns, nodes, regions and deformations have stable ids; nodes are stored in a record keyed by "<rowId>:<colId>" and cells
 * are addressed as "<rowId>|<colId>" (the cell below-right of that node), so regions and per-cell data survive any topology edit.
 */

export type Vec2 = { x: number; y: number };
export type HandleDir = 't' | 'r' | 'b' | 'l';
export const HANDLE_DIRS: readonly HandleDir[] = ['t', 'r', 'b', 'l'];
export const OPPOSITE: Readonly<Record<HandleDir, HandleDir>> = { t: 'b', b: 't', l: 'r', r: 'l' };
export const HANDLE_LABEL: Readonly<Record<HandleDir, string>> = { t: 'Top', r: 'Right', b: 'Bottom', l: 'Left' };

export const HANDLE_MODES = ['independent', 'aligned', 'symmetric', 'auto'] as const;
export type HandleMode = (typeof HANDLE_MODES)[number];
export const HANDLE_MODE_INFO: Readonly<Record<HandleMode, { label: string; hint: string }>> = {
  independent: { label: 'Independent', hint: 'Every handle moves on its own; the curve may have a corner at the node.' },
  aligned: { label: 'Aligned', hint: 'Opposite handles share a direction but keep their own length.' },
  symmetric: { label: 'Symmetric', hint: 'Opposite handles share direction and length.' },
  auto: { label: 'Auto', hint: 'Smooth handles are calculated from the neighbouring nodes.' },
};

export const HUE_PATHS = ['shortest', 'longest', 'cw', 'ccw'] as const;
export type HuePath = (typeof HUE_PATHS)[number];
export const HUE_PATH_LABEL: Readonly<Record<HuePath, string>> = { shortest: 'Shortest', longest: 'Longest', cw: 'Clockwise', ccw: 'Counter-clockwise' };

export type EdgeMode = 'curve' | 'linear';

/** Effects a node can carry, as an amount of 0…1 each. Every amount is interpolated across the mesh exactly like the node's colour, so an
 *  effect follows the colour regions and fades softly through the blends instead of stopping at the outline of a cell or region. */
export const NODE_FX_KEYS = ['grain', 'soften', 'glow'] as const;
export type NodeFxKey = (typeof NODE_FX_KEYS)[number];
export type NodeFx = Partial<Record<NodeFxKey, number>>;
export const NODE_FX_INFO: Readonly<Record<NodeFxKey, { label: string; hint: string }>> = {
  grain: { label: 'Grain', hint: 'Film grain. It stays calmer in deep shadows and bright highlights, so dark colours do not turn speckled.' },
  soften: { label: 'Soften', hint: 'Melts the finest detail (folds, texture, grain) where this colour is.' },
  glow: { label: 'Glow', hint: 'A soft bloom of the bright parts of this colour into its surroundings.' },
};

export const NET_FALLOFFS = ['linear', 'smoothstep', 'smootherstep', 'ease-in', 'ease-out', 'gaussian', 'custom'] as const;
export type NetFalloff = (typeof NET_FALLOFFS)[number];
export const NET_FALLOFF_INFO: Readonly<Record<NetFalloff, { label: string; hint: string }>> = {
  linear: { label: 'Linear', hint: 'A constant, evenly decreasing influence from the node.' },
  smoothstep: { label: 'Smoothstep', hint: 'A natural blend with gentle acceleration and deceleration.' },
  smootherstep: { label: 'Smootherstep', hint: 'An especially soft transition with minimal edge contrast.' },
  'ease-in': { label: 'Ease In', hint: 'Keeps influence near the node, then reduces it farther away.' },
  'ease-out': { label: 'Ease Out', hint: 'Carries influence farther, then settles smoothly near the edge.' },
  gaussian: { label: 'Gaussian-like', hint: 'Broad, organic diffusion with a focused node centre.' },
  custom: { label: 'Custom', hint: 'Uses the custom falloff exponent to shape the transition.' },
};

export interface NetNode {
  x: number; y: number;
  color: string; alpha: number;
  /** Whether shader motion affects this node; absent means interior nodes on and outer nodes off. */
  shaderMotion?: boolean;
  /** effect amounts that travel with this node's colour (see NODE_FX_KEYS) */
  fx?: NodeFx;
  /** handle vectors relative to the node (canvas %); ignored while `mode` is 'auto' */
  h: Record<HandleDir, Vec2>;
  mode: HandleMode;
  /** handles switched off: they behave as zero-length (that edge leaves the node straight) */
  off?: HandleDir[];
  /** colour tangent multiplier 0…2 (1): how far the node's colour flows into its neighbours */
  influence?: number;
  /** colour weight 0.25…4 (1): how much of each neighbouring cell the node's colour dominates */
  dominance?: number;
  /** handle length multiplier 0…2 (1) */
  tension?: number;
  /** node-specific colour distribution, 0…1 (0.5 = balanced) */
  softness?: number;
  /** node-specific colour reach, 0…2 (1 = default) */
  spread?: number;
  /** node-specific influence falloff profile */
  falloff?: NetFalloff;
  /** custom falloff exponent, 0.25…4 (1) */
  customFalloff?: number;
  /** transition boundary crispness, 0…1 (0.5 = natural) */
  boundarySharpness?: number;
  /** geometry-aware colour stretch, 0…2 (1 = default) */
  stretch?: number;
  locked?: boolean; hidden?: boolean; label?: string;
}

/** Per-edge override. An edge is shared by the two cells that touch it, so a change here can never open a seam. */
export interface NetEdgeSettings { mode?: EdgeMode }

/** Colour grading that can be applied locally (cell or region). Absent fields mean "unchanged". */
export interface NetGrade { brightness?: number; contrast?: number; saturation?: number; hue?: number; gamma?: number; grain?: number }
export interface NetEffect {
  id: string; type: string; enabled: boolean; params: Record<string, number>; opacity?: number;
  /** Export only, never stored: the effect's canvas filter with its px lengths at project scale (an exported page has no effect registry). */
  filter?: string;
}
/** Optional per-cell overrides; a cell with no overrides has no entry at all. Everything else is inherited from the mesh.
 *  (Surface shape and colour tangents are deliberately not per-cell: they live on nodes and edges, which neighbouring cells share,
 *  so a cell can never open a seam against its neighbours.) */
export interface NetCell extends NetGrade { effects?: NetEffect[] }

export interface NetRegion {
  id: string; name: string; color: string;
  /** cell keys, "<rowId>|<colId>" */
  cells: string[];
  visible: boolean; opacity: number;
  /** 0 = hard region boundary … 1 = fully feathered across one cell */
  feather: number;
  /** grow (+) or shrink (−) the mask in canvas px for effects */
  expand: number;
  adjust: NetGrade;
  effects: NetEffect[];
  locked?: boolean;
}

export const DEFORM_KINDS = [
  'wave', 'multiWave', 'ripple', 'twist', 'swirl', 'bulge', 'pinch', 'spherize', 'fisheye', 'perspective',
  'shear', 'taper', 'elastic', 'melt', 'fractalWarp', 'displace', 'turbulence', 'flow', 'radial', 'directional',
  'shockwave', 'spiral', 'vortex', 'pulse', 'breathe', 'ribbon', 'sineFold', 'waveGrid', 'interference', 'orbit',
  'pendulum', 'squashStretch', 'sway', 'tunnel', 'magnetic', 'gravityWell', 'liquid', 'advect', 'pinwheel', 'accordion',
] as const;
export type DeformKind = (typeof DEFORM_KINDS)[number];
export const DEFORM_COMPOSITIONS = ['sequential', 'additive', 'replace'] as const;
export type DeformComposition = (typeof DEFORM_COMPOSITIONS)[number];
export interface NetDeform {
  id: string; kind: DeformKind; enabled: boolean; name?: string;
  /** Sequential evaluates at the prior layer output; additive sums a source-space offset; replace restarts from the source mesh. */
  composition?: DeformComposition;
  /** amount, 0…1 (relative to the canvas width) */
  strength: number;
  /** size of the pattern (noise / wave length), 0.1…8 */
  scale: number;
  frequency: number;
  /** degrees */
  direction: number;
  /** centre, canvas % */
  cx: number; cy: number;
  /** reach, canvas % of the width; 0 = unlimited */
  radius: number;
  /** 0 = hard edge … 1 = smooth fall-off to the radius */
  falloff: number;
  /** animation speed (cycles per second); 0 = static */
  speed: number;
  phase: number; seed: number;
  /** Fractal detail controls used by fractal deformation styles. */
  octaves?: number; roughness?: number;
  /** region id: only deform that region (feathered by the region's feather). null = whole mesh */
  mask: string | null;
  /** global influence 0…1 */
  influence: number;
}

export interface NetSurface {
  /** 'curved' uses the handles; 'straight' ignores them (every edge is a straight line) */
  mode: 'curved' | 'straight';
  /** global handle length multiplier 0…2 */
  tension: number;
  /** tessellation density multiplier 0.5…3 */
  detail: number;
}

export interface NetColor {
  space: FieldSpace;
  huePath: HuePath;
  /** 0 = bilinear … 1 = bicubic (C1-continuous across cells) */
  smooth: number;
  /** cardinal tension of the colour transition: 0 = flowing (Catmull-Rom) … 1 = flat plateaus at the nodes */
  tension: number;
  /** colour tangent multiplier 0.25…2 */
  spread: number;
  /** 0 = monotone (never leaves the range of the node colours) … 1 = raw Catmull-Rom (may overshoot) */
  overshoot: number;
  brightness: number; contrast: number; saturation: number; gamma: number; hue: number;
  grain: number; dither: boolean;
}

/** Mesh-wide character of the node effects. Only the values that differ from DEFAULT_NET_FX are stored. */
export interface NetFx {
  /** how far an effect reaches into the colour blends: 0 hugs the node colour, 0.5 follows the colour blend exactly, 1 carries a weak effect far into the blends */
  reach: number;
  /** grain size: 1 = finest (a pixel on a 1200 px wide canvas) … 8 = coarse */
  grainSize: number;
  /** blur radius of Soften, % of the canvas width */
  softenSize: number;
  /** spread of Glow, % of the canvas width */
  glowSize: number;
}

export interface NetMesh {
  v: 1;
  /** id counter (stable, deterministic ids) */
  seq: number;
  name?: string;
  rows: string[]; cols: string[];
  nodes: Record<string, NetNode>;
  edges?: Record<string, NetEdgeSettings>;
  cells?: Record<string, NetCell>;
  regions: NetRegion[];
  deform: NetDeform[];
  surface: NetSurface;
  color: NetColor;
  /** look of the node effects; absent = defaults */
  fx?: Partial<NetFx>;
  /** solid colour under the mesh; '' = transparent */
  base: string;
  seed: number;
}

export const DEFAULT_SURFACE: Readonly<NetSurface> = Object.freeze({ mode: 'curved', tension: 1, detail: 1 });
export const DEFAULT_NET_COLOR: Readonly<NetColor> = Object.freeze({
  space: 'oklab', huePath: 'shortest', smooth: 1, tension: 0, spread: 1, overshoot: 0,
  brightness: 0, contrast: 1, saturation: 1, gamma: 1, hue: 0, grain: 0, dither: true,
});

export const DEFAULT_NET_FX: Readonly<NetFx> = Object.freeze({ reach: 0.5, grainSize: 1, softenSize: 1.5, glowSize: 7 });
/** The effect look of a mesh with every default filled in. */
export const netFxOf = (net: Pick<NetMesh, 'fx'>): NetFx => ({ ...DEFAULT_NET_FX, ...net.fx });

export const nodeKey = (rowId: string, colId: string) => `${rowId}:${colId}`;
export const cellKey = (rowId: string, colId: string) => `${rowId}|${colId}`;
export const hEdgeKey = (rowId: string, colId: string) => `h:${rowId}:${colId}`;
export const vEdgeKey = (rowId: string, colId: string) => `v:${rowId}:${colId}`;

export type Frame = { w: number; h: number };
