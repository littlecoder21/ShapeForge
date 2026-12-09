import { cloneNet, normalizeRelief } from './normalize';
import { DEFAULT_RELIEF, type NetMesh, type NetRelief } from './types';

/* ═══════════ Surface styles ═══════════
 * A style is a ready-made look of the surface layer: the pattern, how steep and how glossy the glass is, how much it frosts, bends and
 * splits the colour behind it, and where the light comes from. Choosing one only sets the surface settings; the colours stay the mesh's. */

export const RELIEF_GROUPS = ['Tiles', 'Ribs', 'Sharp', 'Cells', 'Liquid'] as const;
export type ReliefGroup = (typeof RELIEF_GROUPS)[number];

export interface ReliefStyle {
  id: string; name: string; group: ReliefGroup; note: string;
  relief: Partial<Omit<NetRelief, 'on' | 'image'>>;
}

export const RELIEF_STYLES: readonly ReliefStyle[] = [
  { id: 'frosted-tiles', name: 'Frosted Tiles', group: 'Tiles', note: 'Soft squircle tiles of sandblasted glass with a glowing rim and a pale frosted gap.',
    relief: { pattern: 'tiles', size: 16, corner: 0.5, gap: 0.07, bevel: 0.42, dome: 0.3, depth: 0.5, refraction: 0.5, dispersion: 0.35, frost: 0.85, grain: 0.6, light: 170, shine: 0.4, gloss: 0.3, shade: 0.4, edge: 1.2, occlusion: -0.45 } },
  { id: 'glass-blocks', name: 'Glass Blocks', group: 'Tiles', note: 'Thick bevelled blocks that bend the colour behind them.',
    relief: { pattern: 'tiles', size: 12, corner: 0.4, gap: 0.1, bevel: 0.55, dome: 0.4, depth: 1.1, refraction: 1.1, dispersion: 0.4, frost: 0.35, grain: 0.4, light: 150, shine: 1, gloss: 0.6, shade: 0.9, edge: 0.9, occlusion: 0.15 } },
  { id: 'glass-bricks', name: 'Glass Bricks', group: 'Tiles', note: 'Long tiles laid in a running bond.',
    relief: { pattern: 'tiles', size: 15, aspect: 0.5, stagger: 1, corner: 0.45, gap: 0.09, bevel: 0.5, dome: 0.3, depth: 1, refraction: 0.9, dispersion: 0.35, frost: 0.45, grain: 0.5, light: 160, shine: 0.9, gloss: 0.55, shade: 0.8, edge: 0.9, occlusion: 0.1 } },
  { id: 'pillow-glass', name: 'Pillow Glass', group: 'Tiles', note: 'Plump, softly domed tiles with almost no gap.',
    relief: { pattern: 'tiles', size: 13, corner: 0.78, gap: 0.04, bevel: 1, dome: 0.6, depth: 0.9, refraction: 0.9, dispersion: 0.3, frost: 0.4, grain: 0.35, light: 200, shine: 0.8, gloss: 0.4, shade: 0.8, edge: 0.7, occlusion: 0.1 } },
  { id: 'honeycomb', name: 'Honeycomb', group: 'Tiles', note: 'Bevelled hexagonal blocks.',
    relief: { pattern: 'hex', size: 10, corner: 0.55, gap: 0.08, bevel: 0.5, dome: 0.45, depth: 1, refraction: 1, dispersion: 0.35, frost: 0.4, grain: 0.4, light: 155, shine: 0.9, gloss: 0.55, shade: 0.85, edge: 0.9, occlusion: 0.15 } },

  { id: 'reeded-glass', name: 'Reeded Glass', group: 'Ribs', note: 'Half-round reeds with deep grooves, as on a shower door.',
    relief: { pattern: 'ridges', profile: 'round', size: 4.2, corner: 0.5, depth: 1, refraction: 1, dispersion: 0.3, frost: 0.3, grain: 0.3, light: 235, shine: 0.9, gloss: 0.55, shade: 0.8, edge: 0.7, occlusion: 0.3 } },
  { id: 'diagonal-ribs', name: 'Diagonal Glass Ribs', group: 'Ribs', note: 'Reeded glass turned on the diagonal.',
    relief: { pattern: 'ridges', profile: 'round', angle: -35, size: 6, corner: 0.5, depth: 1.1, refraction: 1.2, dispersion: 0.5, frost: 0.15, grain: 0.2, light: 215, shine: 1, gloss: 0.65, shade: 0.9, edge: 0.8, occlusion: 0.2 } },
  { id: 'corrugated', name: 'Corrugated', group: 'Ribs', note: 'A smooth rolling wave, like corrugated roofing.',
    relief: { pattern: 'ridges', profile: 'sine', size: 8, angle: 12, depth: 1.1, refraction: 0.8, dispersion: 0.2, frost: 0.1, grain: 0.1, light: 215, shine: 0.8, gloss: 0.5, shade: 1, edge: 0.4, occlusion: 0.35 } },
  { id: 'flat-top-ribs', name: 'Flat-top Ribs', group: 'Ribs', note: 'Broad flat crests with straight sloped sides.',
    relief: { pattern: 'ridges', profile: 'trapezoid', size: 8, corner: 0.35, depth: 0.9, refraction: 0.9, dispersion: 0.25, frost: 0.2, grain: 0.2, light: 225, shine: 0.9, gloss: 0.6, shade: 0.7, edge: 0.7, occlusion: 0.15 } },
  { id: 'wavy-reeds', name: 'Wavy Reeds', group: 'Ribs', note: 'Reeded glass that wanders.',
    relief: { pattern: 'ridges', profile: 'round', size: 4.5, warp: 0.8, corner: 0.5, depth: 1, refraction: 1.1, dispersion: 0.35, frost: 0.25, grain: 0.25, light: 235, shine: 0.9, gloss: 0.55, shade: 0.85, edge: 0.7, occlusion: 0.3 } },

  { id: 'prism-slabs', name: 'Prism Slabs', group: 'Sharp', note: 'Wide slabs of prism glass with razor creases and rainbow fringes.',
    relief: { pattern: 'ridges', profile: 'sawtooth', size: 34, angle: 48, corner: 0.08, depth: 1, refraction: 1.1, dispersion: 0.5, frost: 0, grain: 0, light: 238, shine: 0.1, gloss: 0.8, shade: 0.3, edge: 0.55, occlusion: 0 } },
  { id: 'razor-pleats', name: 'Razor Pleats', group: 'Sharp', note: 'Folded facets with a crisp crease at every crest and valley.',
    relief: { pattern: 'ridges', profile: 'fold', size: 7, angle: 35, corner: 0, depth: 1.2, refraction: 0.9, dispersion: 0.55, frost: 0.05, grain: 0.1, light: 305, shine: 1.1, gloss: 0.85, shade: 0.7, edge: 0.5, occlusion: 0.1 } },
  { id: 'blade-ribs', name: 'Blade Ribs', group: 'Sharp', note: 'Knife-sharp crests on hollow flanks.',
    relief: { pattern: 'ridges', profile: 'blade', size: 4.6, corner: 0.05, depth: 1.2, refraction: 1, dispersion: 0.45, frost: 0.1, grain: 0.1, light: 225, shine: 1.2, gloss: 0.8, shade: 1, edge: 0.9, occlusion: 0.25 } },
  { id: 'crystal-facets', name: 'Crystal Facets', group: 'Sharp', note: 'Flat facets cut at random, each one bending the colour its own way.',
    relief: { pattern: 'crumple', size: 17, corner: 0.03, depth: 1.1, refraction: 1.1, dispersion: 0.6, frost: 0, grain: 0.1, light: 200, shine: 1, gloss: 0.7, shade: 0.8, edge: 0.4, occlusion: 0 } },

  { id: 'hammered-glass', name: 'Hammered Glass', group: 'Cells', note: 'Irregular dimpled cells, like hammered or crackled glass.',
    relief: { pattern: 'hammered', size: 9, gap: 0.3, bevel: 0.55, dome: 0.55, depth: 1, refraction: 1, dispersion: 0.35, frost: 0.3, grain: 0.35, light: 200, shine: 0.9, gloss: 0.55, shade: 0.8, edge: 0.9, occlusion: 0.15 } },

  { id: 'liquid-waves', name: 'Liquid Waves', group: 'Liquid', note: 'Slow interfering swells, like liquid glass.',
    relief: { pattern: 'waves', size: 26, dome: 0.2, depth: 1, refraction: 0.9, dispersion: 0.4, frost: 0, grain: 0, light: 215, shine: 0.7, gloss: 0.6, shade: 0.8, edge: 0.35, occlusion: 0 } },
  { id: 'ripple-pool', name: 'Ripple Pool', group: 'Liquid', note: 'Tighter, wobbling ripples.',
    relief: { pattern: 'waves', size: 12, dome: 0.5, warp: 0.5, depth: 0.7, refraction: 0.6, dispersion: 0.3, frost: 0.05, grain: 0.05, light: 215, shine: 0.9, gloss: 0.7, shade: 0.5, edge: 0.5, occlusion: 0 } },
];

export const reliefStyleById = (id: string): ReliefStyle => RELIEF_STYLES.find(s => s.id === id) ?? RELIEF_STYLES[0];

/** The surface settings of a style, ready to store on a mesh (switched on, in the mesh's own limit / motion choices when `keep` is given). */
export function reliefOfStyle(style: ReliefStyle, keep: Partial<NetRelief> = {}): Partial<NetRelief> {
  const patch: Partial<NetRelief> = { ...style.relief, on: true };
  for (const k of ['limit', 'snap', 'strength', 'drift', 'spin', 'invert'] as const) if (keep[k] !== undefined) (patch as Record<string, unknown>)[k] = keep[k];
  return normalizeRelief({ ...patch, ...(keep.image ? { image: keep.image } : {}) }) ?? { on: true };
}

/** A copy of the mesh wearing a style. The look of the style replaces the shape and material settings; the choices about where the surface
 *  shows, how strong it is and how it moves are kept. */
export function applyReliefStyle(net: NetMesh, style: ReliefStyle): NetMesh {
  const n = cloneNet(net);
  n.relief = reliefOfStyle(style, n.relief ?? {});
  return n;
}

/** True when the surface settings of the mesh still equal the style (apart from the where / how strong / motion choices). */
export function reliefMatchesStyle(net: Pick<NetMesh, 'relief'>, style: ReliefStyle): boolean {
  const have = { ...DEFAULT_RELIEF, ...net.relief } as Record<string, unknown>, want = { ...DEFAULT_RELIEF, ...style.relief } as Record<string, unknown>;
  return Object.keys(style.relief).every(k => have[k] === want[k]) && net.relief?.on === true;
}
