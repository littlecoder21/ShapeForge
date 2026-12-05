import type { FieldSpace } from './colorScience';
import { FIELD_SPACES } from './colorScience';

/* Settings for the smooth mesh colour field. Stored on `MeshData.field` (optional, so older projects load unchanged).
 *
 * The field is a normalised radial-basis blend: every pixel mixes the colours of all points by a kernel weight, so the colour at
 * (x, y) depends on BOTH coordinates of every point. Moving a point horizontally or vertically reshapes the whole field; there are
 * no stacked circles, stripes or hard blob boundaries. */

export const MESH_FIELD_METHODS = ['gaussian', 'idw', 'imq', 'wendland', 'cells'] as const;
export type MeshFieldMethod = (typeof MESH_FIELD_METHODS)[number];
export const MESH_FIELD_METHOD_INFO: Record<MeshFieldMethod, { label: string; hint: string }> = {
  gaussian: { label: 'Smooth blend', hint: 'Silky Gaussian blend. The best all-round look.' },
  idw: { label: 'Inverse distance', hint: 'Each colour pulls hardest near its point. Crisper colour centres.' },
  imq: { label: 'Long tail', hint: 'Very wide, airy blending (inverse multiquadric).' },
  wendland: { label: 'Local', hint: 'Each point only affects its neighbourhood (compact kernel).' },
  cells: { label: 'Soft cells', hint: 'Voronoi-like regions with soft borders. Abstract, graphic.' },
};
export const MESH_EDGES = ['extend', 'fade', 'wrap'] as const;
export type MeshEdge = (typeof MESH_EDGES)[number];
export const MESH_EDGE_INFO: Record<MeshEdge, { label: string; hint: string }> = {
  extend: { label: 'Fill', hint: 'Colours extend to every edge.' },
  fade: { label: 'Fade to base', hint: 'Colours fade out into the base colour away from the points.' },
  wrap: { label: 'Seamless', hint: 'The field tiles with no visible seam, for repeating backgrounds.' },
};

export const MESH_FALLOFFS = ['gaussian', 'smoothstep', 'smootherstep', 'exponential', 'power', 'custom'] as const;
export type MeshFalloff = (typeof MESH_FALLOFFS)[number];
export const MESH_FALLOFF_INFO: Record<MeshFalloff, string> = {
  gaussian: 'Gaussian',
  smoothstep: 'Smoothstep',
  smootherstep: 'Smootherstep',
  exponential: 'Exponential',
  power: 'Power',
  custom: 'Custom power',
};

export interface MeshBoundarySettings {
  /** 0.35 = narrow transition, 3 = broad transition. */
  width?: number;
  /** Blends the selected curve from linear (0) to fully shaped (1). */
  softness?: number;
  contrast?: number;
  falloff?: MeshFalloff;
  /** Organic displacement of the boundary, 0…1. */
  deformation?: number;
  /** Signed shift in the pair's relative influence, -1…1. */
  bias?: number;
}

export const meshBoundaryKey = (firstId: string, secondId: string) =>
  [firstId, secondId].sort().map(encodeURIComponent).join('::');

export interface MeshFieldSettings {
  enabled: boolean;
  method: MeshFieldMethod;
  space: FieldSpace;
  /** global reach multiplier of every point, 0.3…3 */
  spread: number;
  /** 0 = very soft … 1 = crisp, kernel dependent */
  sharpness: number;
  edge: MeshEdge;
  /** organic domain warp strength 0…1 and its scale */
  warp: number;
  warpScale: number;
  /** warp animation speed, 0…1 (0 = still) */
  flow: number;
  /** fine grain / dither 0…1 */
  grain: number;
  saturation: number;
  contrast: number;
  blendStrength: number;
  defaultFalloff: MeshFalloff;
  automaticBoundaries: boolean;
  boundaryOverrides: Record<string, MeshBoundarySettings>;
}

export const DEFAULT_MESH_FIELD: Readonly<MeshFieldSettings> = Object.freeze({
  enabled: false, method: 'gaussian', space: 'oklab', spread: 1, sharpness: 0.42, edge: 'extend',
  warp: 0, warpScale: 2, flow: 0.25, grain: 0, saturation: 1, contrast: 1,
  blendStrength: 1, defaultFalloff: 'gaussian', automaticBoundaries: true, boundaryOverrides: {},
});

const num = (v: unknown, lo: number, hi: number, fb: number) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fb; };
const pick = <T extends string>(v: unknown, list: readonly T[], fb: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? v as T : fb);

function normalizeBoundaryOverrides(value: unknown): Record<string, MeshBoundarySettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, MeshBoundarySettings> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 256)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const boundary = raw as Record<string, unknown>;
    const normalized: MeshBoundarySettings = {};
    if (boundary.width !== undefined) normalized.width = num(boundary.width, 0.35, 3, 1);
    if (boundary.softness !== undefined) normalized.softness = num(boundary.softness, 0, 1, 0.5);
    if (boundary.contrast !== undefined) normalized.contrast = num(boundary.contrast, 0.25, 3, 1);
    if (boundary.falloff !== undefined) normalized.falloff = pick(boundary.falloff, MESH_FALLOFFS, 'smoothstep');
    if (boundary.deformation !== undefined) normalized.deformation = num(boundary.deformation, 0, 1, 0);
    if (boundary.bias !== undefined) normalized.bias = num(boundary.bias, -1, 1, 0);
    if (Object.keys(normalized).length) out[key.slice(0, 256)] = normalized;
  }
  return out;
}

export function normalizeMeshField(raw: unknown, base: Readonly<MeshFieldSettings> = DEFAULT_MESH_FIELD): MeshFieldSettings {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    enabled: r.enabled === undefined ? base.enabled : r.enabled === true,
    method: pick(r.method, MESH_FIELD_METHODS, base.method),
    space: pick(r.space, FIELD_SPACES, base.space),
    spread: num(r.spread, 0.3, 3, base.spread),
    sharpness: num(r.sharpness, 0, 1, base.sharpness),
    edge: pick(r.edge, MESH_EDGES, base.edge),
    warp: num(r.warp, 0, 1, base.warp),
    warpScale: num(r.warpScale, 0.5, 8, base.warpScale),
    flow: num(r.flow, 0, 1, base.flow),
    grain: num(r.grain, 0, 1, base.grain),
    saturation: num(r.saturation, 0, 2, base.saturation),
    contrast: num(r.contrast, 0.5, 1.8, base.contrast),
    blendStrength: num(r.blendStrength, 0.25, 2, base.blendStrength),
    defaultFalloff: pick(r.defaultFalloff, MESH_FALLOFFS, base.defaultFalloff),
    automaticBoundaries: r.automaticBoundaries === undefined ? base.automaticBoundaries : r.automaticBoundaries === true,
    boundaryOverrides: normalizeBoundaryOverrides(r.boundaryOverrides ?? base.boundaryOverrides),
  };
}

/** Optional per-point field properties, stored on `MeshPoint`. */
export interface MeshPointField {
  /** influence multiplier 0…2 (1 = default) */
  strength?: number;
  /** stretch of the influence ellipse 0.25…4 (1 = round) */
  aspect?: number;
  /** orientation of the ellipse, degrees */
  angle?: number;
  /** Optional radial profile override. */
  falloff?: MeshFalloff;
  /** Local influence sharpness, 0…1. */
  localSharpness?: number;
  /** Local transition softness, 0…1. */
  localSoftness?: number;
  /** Inner colour hold, 0…100. */
  innerRetention?: number;
  /** Power exponent used by the custom falloff profile. */
  falloffPower?: number;
}
export function normalizePointField(p: MeshPointField | undefined): MeshPointField {
  const out: MeshPointField = {};
  if (p?.strength !== undefined) out.strength = num(p.strength, 0, 2, 1);
  if (p?.aspect !== undefined) out.aspect = num(p.aspect, 0.25, 4, 1);
  if (p?.angle !== undefined) out.angle = num(p.angle, -180, 180, 0);
  if (p?.falloff !== undefined) out.falloff = pick(p.falloff, MESH_FALLOFFS, 'gaussian');
  if (p?.localSharpness !== undefined) out.localSharpness = num(p.localSharpness, 0, 1, 0.42);
  if (p?.localSoftness !== undefined) out.localSoftness = num(p.localSoftness, 0, 1, 0);
  if (p?.innerRetention !== undefined) out.innerRetention = num(p.innerRetention, 0, 100, 40);
  if (p?.falloffPower !== undefined) out.falloffPower = num(p.falloffPower, 0.25, 6, 2);
  return out;
}

export interface FluidMeshPreset {
  id: string;
  label: string;
  colors: string[];
  base: string;
  count: number;
  layout: string;
  pointSize: number;
  field: Partial<MeshFieldSettings>;
  point: Pick<MeshPointField, 'falloff' | 'localSharpness' | 'localSoftness' | 'innerRetention' | 'falloffPower'>;
}

export const FLUID_MESH_PRESETS: readonly FluidMeshPreset[] = [
  { id: 'neon-liquid', label: 'Neon Liquid', colors: ['#ff2f92', '#852cff', '#ff7a28', '#25e6ff', '#13245c'], base: '#091126', count: 7, layout: 'organic', pointSize: 56, field: { sharpness: 0.58, warp: 0.48, warpScale: 2.4, flow: 0.28, saturation: 1.3, contrast: 1.08 }, point: { falloff: 'smootherstep', localSharpness: 0.62, localSoftness: 0.42, innerRetention: 28 } },
  { id: 'soft-sculpted', label: 'Soft Sculpted', colors: ['#ffd0ad', '#ff957d', '#e65456', '#f7b789', '#a94356'], base: '#351d2b', count: 6, layout: 'wave', pointSize: 68, field: { sharpness: 0.23, warp: 0.12, warpScale: 1.5, flow: 0.12, saturation: 1.05, contrast: 0.98 }, point: { falloff: 'gaussian', localSharpness: 0.24, localSoftness: 0.52, innerRetention: 18 } },
  { id: 'aurora-flow', label: 'Aurora Flow', colors: ['#1ce4cb', '#138de0', '#6c5cff', '#64e58c', '#092f62'], base: '#08162e', count: 7, layout: 'wave', pointSize: 62, field: { sharpness: 0.38, warp: 0.65, warpScale: 2.8, flow: 0.36, space: 'oklch', saturation: 1.12 }, point: { falloff: 'exponential', localSharpness: 0.4, localSoftness: 0.42, innerRetention: 24 } },
  { id: 'molten-flow', label: 'Molten Flow', colors: ['#ff3b18', '#ff7b12', '#ffd12c', '#a91e24', '#ffae31'], base: '#32101b', count: 6, layout: 'diagonal', pointSize: 52, field: { sharpness: 0.68, warp: 0.56, warpScale: 2.1, flow: 0.3, saturation: 1.32, contrast: 1.12 }, point: { falloff: 'power', localSharpness: 0.7, localSoftness: 0.38, innerRetention: 35, falloffPower: 2.8 } },
  { id: 'deep-ocean', label: 'Deep Ocean', colors: ['#102b63', '#147cb5', '#16c4bb', '#46e2e8', '#06152f'], base: '#06101f', count: 7, layout: 'organic', pointSize: 66, field: { sharpness: 0.4, warp: 0.32, warpScale: 2.4, flow: 0.18, space: 'oklab', saturation: 1.12 }, point: { falloff: 'gaussian', localSharpness: 0.38, localSoftness: 0.35, innerRetention: 30 } },
  { id: 'chromatic-liquid', label: 'Chromatic Liquid', colors: ['#ff1744', '#d500f9', '#2979ff', '#00e5ff', '#c6ff00', '#ff9100'], base: '#111126', count: 8, layout: 'organic', pointSize: 54, field: { sharpness: 0.64, warp: 0.72, warpScale: 3.2, flow: 0.3, space: 'oklch', saturation: 1.32, contrast: 1.1 }, point: { falloff: 'smootherstep', localSharpness: 0.72, localSoftness: 0.48, innerRetention: 26 } },
  { id: 'atmospheric-fluid', label: 'Atmospheric', colors: ['#f3c7d7', '#b6dafa', '#c5e8d8', '#e9d9ff', '#f5e4ce'], base: '#edf1f8', count: 6, layout: 'wave', pointSize: 76, field: { sharpness: 0.12, warp: 0.18, warpScale: 1.4, flow: 0.1, saturation: 0.86, contrast: 0.96 }, point: { falloff: 'gaussian', localSharpness: 0.14, localSoftness: 0.62, innerRetention: 12 } },
  { id: 'fluid-contrast', label: 'Fluid Contrast', colors: ['#ff3158', '#ffa51f', '#803cff', '#15d5db', '#182550', '#f04ec8'], base: '#0f1226', count: 8, layout: 'scatter', pointSize: 50, field: { sharpness: 0.62, warp: 0.5, warpScale: 2.5, flow: 0.26, saturation: 1.24, contrast: 1.14 }, point: { falloff: 'power', localSharpness: 0.66, localSoftness: 0.45, innerRetention: 32, falloffPower: 2.4 } },
];

/** Composition styles: deliberate combinations of kernel, reach, edge, warp and grading (deterministic, no randomness). */
export interface MeshStyle { id: string; label: string; note: string; field: Partial<MeshFieldSettings>; pointSize: number; layout: string; count: number }
export const MESH_STYLES: readonly MeshStyle[] = [
  { id: 'minimal', label: 'Minimal', note: 'Two or three large, calm colour fields.', pointSize: 70, layout: 'diagonal', count: 3, field: { method: 'gaussian', spread: 1.5, sharpness: 0.2, warp: 0, grain: 0, saturation: 0.9, contrast: 0.95 } },
  { id: 'soft', label: 'Soft', note: 'Pastel, weightless blending.', pointSize: 60, layout: 'organic', count: 5, field: { method: 'imq', spread: 1.3, sharpness: 0.3, warp: 0.1, grain: 0.05, saturation: 0.85, contrast: 0.9 } },
  { id: 'vibrant', label: 'Vibrant', note: 'Saturated, punchy colour centres.', pointSize: 46, layout: 'scatter', count: 6, field: { method: 'gaussian', spread: 1, sharpness: 0.55, warp: 0.15, saturation: 1.25, contrast: 1.1 } },
  { id: 'cinematic', label: 'Cinematic', note: 'Dark ground, light pooling in a few places.', pointSize: 42, layout: 'clustered', count: 5, field: { method: 'gaussian', edge: 'fade', spread: 1.15, sharpness: 0.5, warp: 0.2, grain: 0.18, saturation: 1.1, contrast: 1.25 } },
  { id: 'atmospheric', label: 'Atmospheric', note: 'Hazy sky gradients with a slow drift.', pointSize: 62, layout: 'wave', count: 5, field: { method: 'idw', spread: 1.4, sharpness: 0.25, warp: 0.35, warpScale: 1.4, flow: 0.2, grain: 0.1, saturation: 0.95 } },
  { id: 'organic', label: 'Organic', note: 'Warped, liquid colour movement.', pointSize: 52, layout: 'organic', count: 7, field: { method: 'gaussian', spread: 1.1, sharpness: 0.4, warp: 0.6, warpScale: 2.2, flow: 0.3, saturation: 1.1 } },
  { id: 'abstract', label: 'Abstract', note: 'Soft-edged cells, graphic and modern.', pointSize: 40, layout: 'grid', count: 8, field: { method: 'cells', spread: 1, sharpness: 0.65, warp: 0.25, saturation: 1.15, contrast: 1.1 } },
  { id: 'contrast', label: 'High contrast', note: 'Strong separation between colours.', pointSize: 38, layout: 'corners', count: 5, field: { method: 'idw', spread: 0.9, sharpness: 0.75, warp: 0, saturation: 1.3, contrast: 1.4 } },
  { id: 'ambient', label: 'Ambient', note: 'Dim, wide glows for UI backgrounds.', pointSize: 64, layout: 'edge', count: 4, field: { method: 'gaussian', edge: 'fade', spread: 1.3, sharpness: 0.3, warp: 0.15, grain: 0.12, saturation: 0.9, contrast: 1.05 } },
  { id: 'luxury', label: 'Luxury', note: 'Deep tones with fine grain and slow warp.', pointSize: 48, layout: 'diagonal', count: 5, field: { method: 'wendland', spread: 1.2, sharpness: 0.35, warp: 0.3, flow: 0.12, grain: 0.22, saturation: 0.95, contrast: 1.2 } },
  { id: 'experimental', label: 'Experimental', note: 'Hue-rotating OKLCH blend with heavy warp.', pointSize: 44, layout: 'spiral', count: 9, field: { method: 'cells', space: 'oklch', spread: 1, sharpness: 0.5, warp: 0.8, warpScale: 3.2, flow: 0.5, saturation: 1.2, contrast: 1.15 } },
];
export const meshStyle = (id: string) => MESH_STYLES.find(style => style.id === id) ?? MESH_STYLES[0];
