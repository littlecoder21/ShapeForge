import { fbm, rng } from '../engine/fieldNoise';
import { clamp, r3 } from './geometry';
import { autoVector, pxToPct, resolveGrid } from './grid';
import { cloneNet, nextId, normalizeDeform, normalizeRelief } from './normalize';
import { oklchHex, hexOklch, rampAt, randomPalette, type Mood } from './palette';
import { reliefOfStyle, reliefStyleById } from './reliefPresets';
import { createNet } from './topology';
import { nodeKey, type DeformKind, type Frame, type HandleDir, type NetColor, type NetDeform, type NetMesh, type NetRelief, type NetSurface } from './types';

/* ═══════════ Presets ═══════════
 * A preset is a recipe, not a picture: grid size, palette, how the palette is poured over the grid, how far nodes wobble and how
 * hard handles swirl or fold. `buildNetPreset(spec, seed)` turns it into an ordinary editable mesh, so every preset is a starting
 * point (every node, handle, colour and setting can be changed afterwards) and the same seed always gives the same mesh.
 */

export const PRESET_CATEGORIES = ['Smooth', 'Fluid', 'Soft', 'Vivid', 'Dark', 'Abstract', 'Geometric', 'Surface'] as const;
export type PresetCategory = (typeof PRESET_CATEGORIES)[number];
export type PresetLayout = 'bands' | 'diagonal' | 'rows' | 'cols' | 'noise' | 'radial' | 'checker' | 'scatter';

export interface NetPresetSpec {
  id: string; name: string; category: PresetCategory; note: string;
  rows: number; cols: number; palette: readonly string[]; layout: PresetLayout;
  /** node jitter, fraction of a cell */
  wobble: number;
  /** handle rotation 0…1.5 */
  swirl: number;
  /** handle length variation 0…1 (folds appear above ~0.45) */
  fold: number;
  /** % the outer lines extend beyond the canvas */
  margin?: number;
  color?: Partial<NetColor>; surface?: Partial<NetSurface>; base?: string;
  deform?: readonly (Partial<NetDeform> & { kind: DeformKind })[];
  /** crispness of every colour boundary, 0…1 (0.5 = natural); high values give the hard-edged streaks of prism glass */
  boundary?: number;
  /** exact node colours, one row per mesh row (replaces `palette` / `layout`, which then only describe the colours) */
  grid?: readonly (readonly string[])[];
  /** the 3D surface layer: a style from reliefPresets.ts plus any settings that differ from it */
  relief?: { style: string } & Partial<Omit<NetRelief, 'on'>>;
  /** with `relief`: how much of the surface each node carries, 0…1, one number per node (rows × columns). The surface then shows only
   *  where nodes carry it, and tile patterns switch on tile by tile. */
  reliefNodes?: readonly (readonly number[])[];
}

/** A colour + surface scene: the node colours are given exactly (`grid`), so the preset looks the same wherever it is built. */
type SceneSpec = Omit<NetPresetSpec, 'category' | 'rows' | 'cols' | 'palette' | 'layout' | 'grid' | 'relief'> & { grid: readonly (readonly string[])[]; relief: NonNullable<NetPresetSpec['relief']> };
const scene = (s: SceneSpec): NetPresetSpec => ({ ...s, category: 'Surface', layout: 'noise', rows: s.grid.length, cols: s.grid[0].length, palette: [...new Set(s.grid.flat())] });


/** Colours laid in diagonal bands: node (row, column) takes band `row + column`, so every anti-diagonal of the grid carries one colour. */
function diagonal(bands: readonly string[], rows: number, cols: number): string[][] {
  return Array.from({ length: rows }, (_, ri) => Array.from({ length: cols }, (_, ci) => bands[(ri + ci) % bands.length]));
}

export const NET_PRESETS: readonly NetPresetSpec[] = [
  { id: 'smooth-aurora', name: 'Smooth Aurora', category: 'Smooth', note: 'Cool greens into violet, drifting ribbons of light.', rows: 4, cols: 5, margin: 6,
    palette: ['#06142e', '#0f766e', '#34d399', '#a7f3d0', '#7c6cff', '#d56bff'], layout: 'bands', wobble: 0.28, swirl: 0.55, fold: 0.18, base: '#06142e', color: { tension: 0.25, grain: 0.04 } },
  { id: 'fluid-waves', name: 'Fluid Waves', category: 'Fluid', note: 'Warm to cool colour poured in long waves.', rows: 5, cols: 5, margin: 8,
    palette: ['#ff7a59', '#ffd166', '#06d6a0', '#118ab2', '#7b2ff7'], layout: 'bands', wobble: 0.32, swirl: 0.95, fold: 0.38, color: { tension: 0.2, grain: 0.03 },
    deform: [{ kind: 'wave', strength: 0.07, frequency: 2, direction: 25, speed: 0.15 }] },
  { id: 'soft-abstract', name: 'Soft Abstract', category: 'Soft', note: 'Quiet pastel shapes with no hard edges.', rows: 4, cols: 4, margin: 8,
    palette: ['#ffd6e0', '#ffe9c7', '#d4f0f0', '#cdb4db', '#a2d2ff'], layout: 'noise', wobble: 0.3, swirl: 0.6, fold: 0.2, color: { grain: 0.06, tension: 0.2 } },
  { id: 'liquid-glass', name: 'Liquid Glass', category: 'Fluid', note: 'Translucent blues and lilac with glassy folds.', rows: 4, cols: 4, margin: 10,
    palette: ['#e8f9ff', '#9ad7ff', '#6c8cff', '#c9b6ff', '#ffffff'], layout: 'diagonal', wobble: 0.34, swirl: 1.15, fold: 0.55, color: { saturation: 1.1, contrast: 1.04, grain: 0.03 },
    deform: [{ kind: 'swirl', strength: 0.12, radius: 45, cx: 55, cy: 48 }] },
  { id: 'sunset-bloom', name: 'Sunset Bloom', category: 'Vivid', note: 'Dusk violet rising into a glowing horizon.', rows: 4, cols: 5, margin: 6,
    palette: ['#2b1055', '#7a5fc8', '#ff6b6b', '#ffa94d', '#ffe066'], layout: 'radial', wobble: 0.22, swirl: 0.5, fold: 0.2, color: { tension: 0.3, grain: 0.04 } },
  { id: 'deep-ocean', name: 'Deep Ocean', category: 'Dark', note: 'Midnight navy with slow teal currents.', rows: 4, cols: 5, margin: 8,
    palette: ['#020617', '#0b2a4a', '#0e6ba8', '#1ec8e6', '#0a3d62'], layout: 'rows', wobble: 0.3, swirl: 0.75, fold: 0.3, base: '#020617', color: { grain: 0.05 },
    deform: [{ kind: 'ripple', strength: 0.03, frequency: 3, cx: 70, cy: 70, radius: 0 }] },
  { id: 'neon-flow', name: 'Neon Flow', category: 'Vivid', note: 'Electric magenta, violet and cyan on black.', rows: 5, cols: 5, margin: 10,
    palette: ['#0d0221', '#ff2e97', '#7a04eb', '#00f0ff', '#ffe600'], layout: 'noise', wobble: 0.36, swirl: 1.1, fold: 0.5, color: { saturation: 1.15, tension: 0.15, grain: 0.03 } },
  { id: 'pastel-cloud', name: 'Pastel Cloud', category: 'Soft', note: 'Barely-there blush, sky and mint.', rows: 4, cols: 5, margin: 8,
    palette: ['#fdf0f5', '#ffd9e8', '#d6e6ff', '#e3f9e5', '#fff5cc'], layout: 'noise', wobble: 0.3, swirl: 0.45, fold: 0.12, color: { grain: 0.05 } },
  { id: 'organic-color-field', name: 'Organic Color Field', category: 'Abstract', note: 'Earth tones that wander like a field from above.', rows: 5, cols: 6, margin: 8,
    palette: ['#264653', '#2a9d8f', '#e9c46a', '#f4a261', '#e76f51'], layout: 'noise', wobble: 0.45, swirl: 0.85, fold: 0.3, color: { grain: 0.06, tension: 0.2 },
    deform: [{ kind: 'displace', strength: 0.05, scale: 1.4, seed: 4 }] },
  { id: 'abstract-silk', name: 'Abstract Silk', category: 'Abstract', note: 'Folded satin in dusty rose and plum.', rows: 4, cols: 5, margin: 12,
    palette: ['#f1e3d3', '#d9a5b3', '#8e6c88', '#5b4b8a', '#2d1e4f'], layout: 'diagonal', wobble: 0.32, swirl: 1.25, fold: 0.7, color: { grain: 0.05, tension: 0.1 } },
  { id: 'dream-gradient', name: 'Dream Gradient', category: 'Soft', note: 'Lavender, peach and baby blue melting together.', rows: 4, cols: 4, margin: 8,
    palette: ['#a18cd1', '#fbc2eb', '#fad0c4', '#ffd1ff', '#8fd3f4'], layout: 'noise', wobble: 0.3, swirl: 0.8, fold: 0.25, color: { grain: 0.04 } },
  { id: 'light-bloom', name: 'Light Bloom', category: 'Soft', note: 'A warm glow spreading from one corner.', rows: 4, cols: 4, margin: 6,
    palette: ['#fff7d6', '#ffe08a', '#ffb36b', '#ff8fa3', '#fff1f2'], layout: 'radial', wobble: 0.2, swirl: 0.35, fold: 0.1, color: { tension: 0.3, grain: 0.03 } },
  { id: 'color-smoke', name: 'Color Smoke', category: 'Dark', note: 'Ink-dark indigo with curls of pink and amber.', rows: 5, cols: 5, margin: 10,
    palette: ['#0f0c29', '#302b63', '#24243e', '#ff6a88', '#ffd3a5'], layout: 'noise', wobble: 0.38, swirl: 1.05, fold: 0.5, base: '#0f0c29', color: { grain: 0.06 },
    deform: [{ kind: 'flow', strength: 0.09, scale: 1.2, seed: 9 }] },
  { id: 'geometric-flow', name: 'Geometric Flow', category: 'Geometric', note: 'Bold flat colours with crisp, gentle curves.', rows: 5, cols: 5, margin: 3,
    palette: ['#ff5e5b', '#ffffff', '#00cecb', '#ffed66', '#2a2a72'], layout: 'checker', wobble: 0.1, swirl: 0.2, fold: 0, base: '#2a2a72', color: { tension: 0.65, smooth: 1 } },
  { id: 'distorted-grid', name: 'Distorted Grid', category: 'Geometric', note: 'A wobbly net of mixed colour, like heat haze.', rows: 6, cols: 6, margin: 6,
    palette: ['#14213d', '#ff4d6d', '#4cc9f0', '#f9c74f', '#90be6d'], layout: 'scatter', wobble: 0.36, swirl: 0.35, fold: 0.1, color: { tension: 0.35 },
    deform: [{ kind: 'turbulence', strength: 0.05, scale: 1.1, seed: 5 }] },
  { id: 'soft-chromatic', name: 'Soft Chromatic', category: 'Smooth', note: 'A gentle walk around the colour wheel.', rows: 4, cols: 5, margin: 6,
    palette: ['#ff9a9e', '#fad0c4', '#a1c4fd', '#c2e9fb', '#d4fc79', '#96e6a1'], layout: 'diagonal', wobble: 0.25, swirl: 0.5, fold: 0.15, color: { space: 'oklch', huePath: 'shortest', grain: 0.03 } },
  { id: 'mesh-fabric', name: 'Mesh Fabric', category: 'Abstract', note: 'A fine woven net in raspberry and ink.', rows: 8, cols: 8, margin: 4,
    palette: ['#1b1b3a', '#693668', '#a74482', '#f84aa7', '#ff3562'], layout: 'bands', wobble: 0.15, swirl: 0.3, fold: 0.1, color: { tension: 0.4, grain: 0.05 },
    deform: [{ kind: 'wave', strength: 0.025, frequency: 9, direction: 80 }] },
  { id: 'multicolor-waves', name: 'Multi-color Waves', category: 'Fluid', note: 'Rainbow ribbons in rolling waves.', rows: 5, cols: 6, margin: 10,
    palette: ['#f72585', '#b5179e', '#7209b7', '#3a0ca3', '#4361ee', '#4cc9f0'], layout: 'bands', wobble: 0.3, swirl: 0.9, fold: 0.35, color: { grain: 0.03 },
    deform: [{ kind: 'wave', strength: 0.09, frequency: 2.5, direction: 10, speed: 0.2 }] },

  /* ── Colour + surface scenes: the node colours and the 3D surface layer together ── */
  scene({ id: 'pastel-frost', name: 'Pastel Frost', note: 'Lavender, cyan and peach seen through frosted squircle tiles. The white corner has no tiles: the nodes carry the surface.', margin: 7,
    wobble: 0.1, swirl: 0.25, fold: 0.05, color: { grain: 0.02, tension: 0.2 },
    grid: [
      ['#f4f1fb', '#9fe6f6', '#a9d6f8', '#f3f4fb', '#ffffff', '#fff1e6'],
      ['#d9ccfa', '#a587f4', '#8f8ef5', '#f1eefb', '#fff4ec', '#ffffff'],
      ['#c4a3f7', '#8f5cf1', '#7d44f0', '#ffd7b8', '#ffc08f', '#ffe9d6'],
      ['#e9a9f2', '#d58bf2', '#ff6fc0', '#ffe3d0', '#fff6c8', '#ffffff'],
      ['#f2f58a', '#fbf8d6', '#f7f39c', '#ffe65c', '#ffb25a', '#ffd9a8'],
      ['#e6ef52', '#fff3b2', '#ffe034', '#ffa52e', '#ff6a3a', '#ff3f8f'],
    ],
    relief: { style: 'frosted-tiles', size: 19 },
    reliefNodes: [
      [1, 1, 1, 0, 0, 0],
      [1, 1, 1, 0, 0, 0],
      [1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1],
      [1, 1, 1, 1, 1, 1],
    ] }),
  scene({ id: 'citrus-frost', name: 'Citrus Frost', note: 'Lime, cream and tangerine melting into red-pink under frosted glass tiles.', margin: 7,
    wobble: 0.12, swirl: 0.3, fold: 0.05, color: { grain: 0.02, tension: 0.2 },
    grid: [
      ['#ffffff', '#fffbe8', '#fff9d2', '#fff4c8', '#ffd7a8', '#ffb877'],
      ['#f2f9a8', '#fbfbd4', '#f4f48c', '#ffee70', '#ffc65c', '#ff9a52'],
      ['#e6f060', '#fff9b8', '#ffee48', '#ffd22e', '#ff9f2e', '#ff7a34'],
      ['#e8e84a', '#fff1a0', '#ffe03a', '#ff9d2a', '#ff6a2e', '#ff4a3a'],
      ['#ff3f8f', '#ff7a40', '#ff6430', '#ff5230', '#ff4838', '#ff3f60'],
    ],
    relief: { style: 'frosted-tiles', size: 19, edge: 1.3 } }),
  scene({ id: 'sunset-frost', name: 'Sunset Frost', note: 'Cream through gold to a red-orange glow, in glassy tiles with pink-white rims.', margin: 7,
    wobble: 0.08, swirl: 0.2, fold: 0.04, color: { grain: 0.02, tension: 0.25 },
    grid: [
      ['#fffaf0', '#fff0b8', '#ffe27a', '#ffa64d', '#ff6a1a', '#ff4a10'],
      ['#fff7e6', '#ffeea8', '#ffd96a', '#ff9a3c', '#ff6a14', '#ff4d12'],
      ['#fff2dc', '#ffe99a', '#ffcf55', '#ff9230', '#ff6a18', '#ff5016'],
      ['#fff7ea', '#fff0b0', '#ffd860', '#ffb23a', '#ff8a24', '#ff6a1c'],
      ['#ffffff', '#fff6cc', '#ffe48a', '#ffc24a', '#ff9a2e', '#ff7a22'],
    ],
    relief: { style: 'frosted-tiles', size: 15, corner: 0.5, gap: 0.05, frost: 0.7, edge: 1.5, occlusion: -0.25, light: 160 } }),
  scene({ id: 'red-teal-frost', name: 'Red & Teal Frost', note: 'Hot red meets cool teal; the tiles split the colour at the seam.', margin: 7,
    wobble: 0.08, swirl: 0.2, fold: 0.04, color: { grain: 0.02, tension: 0.2 },
    grid: [
      ['#ff6bb0', '#ff2f55', '#ff2030', '#dfe6f8', '#f2f4fc', '#f6f7fd'],
      ['#ff3a1e', '#ff2a1c', '#ff3020', '#cfe6f6', '#eef2fb', '#f3f5fc'],
      ['#ff3a14', '#ff2a14', '#d83a2a', '#6fb8dc', '#8cc8e8', '#9bd0ec'],
      ['#ff3a14', '#ff2c18', '#8a4a3a', '#2a86b4', '#2a8ab8', '#3a92bc'],
      ['#ff3818', '#ff3a22', '#2c5a78', '#14587c', '#16607e', '#1a6684'],
    ],
    relief: { style: 'frosted-tiles', size: 15, corner: 0.5, gap: 0.06, dispersion: 0.7, edge: 1.4, depth: 0.7, refraction: 0.7, occlusion: 0 } }),
  scene({ id: 'prism-silk', name: 'Prism Silk', note: 'Black and graphite silk streaked with blue, violet, magenta and red, cut by razor prism slabs.', margin: 14,
    wobble: 0.3, swirl: 1.0, fold: 0.5, base: '#17171b', color: { tension: 0.1 }, boundary: 0.85,
    grid: diagonal(['#141418', '#2630ff', '#8a1ee6', '#ff1f9a', '#ff2a3a', '#2a2a30', '#6a6a72', '#2630ff'], 6, 7),
    relief: { style: 'prism-slabs' } }),
  scene({ id: 'prism-spectrum', name: 'Prism Spectrum', note: 'Pearl and indigo bands with rainbow fringes along every crease, like light through a prism.', margin: 14,
    wobble: 0.3, swirl: 1.0, fold: 0.5, base: '#1a1a22', color: { tension: 0.1 }, boundary: 0.85,
    grid: diagonal(['#12121a', '#2a1a8a', '#5a1fe0', '#d8d0cc', '#fffaf5', '#a0909a', '#3a28c8', '#16161e'], 6, 7),
    relief: { style: 'prism-slabs', size: 38, dispersion: 1, refraction: 1.3, edge: 0.8 } }),

  scene({ id: 'aurora-reeds', name: 'Aurora Reeds', note: 'Northern-light greens and violets behind reeded shower glass.', margin: 8,
    wobble: 0.25, swirl: 0.7, fold: 0.25, base: '#06142e', color: { tension: 0.2, grain: 0.02 },
    grid: [
      ['#06142e', '#0b3a5c', '#0f766e', '#2fd0a0', '#a7f3d0', '#e8fff4'],
      ['#0a1c44', '#0f5a72', '#1fae8e', '#6ae8b8', '#8f8cff', '#c8b8ff'],
      ['#0d1a52', '#243a9a', '#5a62ee', '#9a6cff', '#d56bff', '#ff9ae0'],
      ['#08122e', '#1a2470', '#4a38c8', '#a04ae8', '#e660d8', '#ffc0f0'],
    ],
    relief: { style: 'reeded-glass' } }),
  scene({ id: 'neon-blades', name: 'Neon Blades', note: 'Electric magenta, violet and cyan under knife-sharp ribs.', margin: 10,
    wobble: 0.3, swirl: 0.9, fold: 0.4, base: '#0d0221', color: { saturation: 1.1, tension: 0.15 },
    grid: [
      ['#0d0221', '#7a04eb', '#ff2e97', '#ff2e97', '#00f0ff', '#0d0221'],
      ['#2b0a5c', '#ff2e97', '#ff6fb8', '#7a04eb', '#00f0ff', '#00a8ff'],
      ['#7a04eb', '#00f0ff', '#0d0221', '#ff2e97', '#ffe600', '#ff2e97'],
      ['#0d0221', '#4a08c0', '#00f0ff', '#7a04eb', '#ff2e97', '#0d0221'],
    ],
    relief: { style: 'blade-ribs', size: 5, angle: -20 } }),
  scene({ id: 'honey-pastel', name: 'Honey Pastel', note: 'Mint, blush and butter hexagons of bevelled glass.', margin: 8,
    wobble: 0.15, swirl: 0.3, fold: 0.1, color: { grain: 0.02, tension: 0.2 },
    grid: [
      ['#e3f9e5', '#c5f0e0', '#a8e6ee', '#cfd8ff', '#e6d4ff'],
      ['#fff5cc', '#e9f7c8', '#bff0d8', '#b6dcff', '#d8c8ff'],
      ['#ffe3d0', '#ffd0d8', '#ffc4e6', '#e8c4ff', '#c8c8ff'],
      ['#fff0c4', '#ffd9b8', '#ffc0c8', '#f8b8e8', '#d0b8ff'],
    ],
    relief: { style: 'honeycomb', size: 11, frost: 0.55, dispersion: 0.3, shade: 0.5, occlusion: -0.3, depth: 0.8 } }),
  scene({ id: 'rose-bricks', name: 'Rose Bricks', note: 'Dusty rose and plum seen through a running bond of glass bricks.', margin: 10,
    wobble: 0.2, swirl: 0.6, fold: 0.2, color: { tension: 0.15, grain: 0.02 },
    grid: [
      ['#f1e3d3', '#e9c4c4', '#d9a5b3', '#b886a6', '#8e6c88'],
      ['#f6e8dc', '#e6b6bc', '#cc8fa8', '#9a6a98', '#6a528c'],
      ['#efd8cc', '#d9a0ae', '#a8709a', '#6a4f90', '#3a2c6a'],
      ['#e9d0c4', '#c88aa0', '#8a5c8e', '#4a3a7a', '#2d1e4f'],
    ],
    relief: { style: 'glass-bricks', size: 17, shade: 0.55, occlusion: -0.2 } }),
  scene({ id: 'ocean-pleats', name: 'Ocean Pleats', note: 'Deep navy and teal folded into crisp glass pleats.', margin: 12,
    wobble: 0.28, swirl: 0.8, fold: 0.3, base: '#020617', color: { grain: 0.03 },
    grid: diagonal(['#020617', '#0b2a4a', '#0e6ba8', '#1ec8e6', '#8ff0ff', '#1ec8e6', '#0e6ba8', '#0b2a4a'], 5, 6),
    relief: { style: 'razor-pleats', size: 8, shade: 0.45, refraction: 0.7 } }),
  scene({ id: 'candy-pillows', name: 'Candy Pillows', note: 'Plump pillows of pink, lilac and sky glass.', margin: 8,
    wobble: 0.14, swirl: 0.3, fold: 0.05, color: { grain: 0.02, tension: 0.2 },
    grid: [
      ['#ffd1ff', '#fbc2eb', '#e0b4f5', '#b8b0f5', '#8fd3f4'],
      ['#ffe0ec', '#ffc4dc', '#e6a8f0', '#a8b8f8', '#90d0fa'],
      ['#fff0d8', '#ffd0c0', '#ffa8c8', '#c490f0', '#80b8fa'],
      ['#fff7cc', '#ffe0a8', '#ffb8b8', '#f090d8', '#a890f0'],
    ],
    relief: { style: 'pillow-glass', size: 14 } }),
  scene({ id: 'chrome-ripples', name: 'Chrome Ripples', note: 'Liquid silver and cobalt rolling in slow waves.', margin: 10,
    wobble: 0.3, swirl: 0.8, fold: 0.3, base: '#0b0b12', color: { tension: 0.2 },
    grid: diagonal(['#0b0b12', '#2a3550', '#8fa3c8', '#e8eefc', '#5b6fff', '#c8d4f0', '#2a3550', '#141420'], 5, 6),
    relief: { style: 'liquid-waves', size: 22, depth: 1.1, refraction: 1, shine: 0.55 } }),
  scene({ id: 'amber-hammered', name: 'Amber Hammered', note: 'Hammered amber glass, from burnt umber to pale gold.', margin: 8,
    wobble: 0.25, swirl: 0.6, fold: 0.15, color: { grain: 0.03, tension: 0.2 },
    grid: [
      ['#3b1d08', '#7a3a0c', '#b45309', '#e08a0a', '#f5b53a'],
      ['#4a2410', '#8a4410', '#c8680a', '#f09a14', '#fcd25a'],
      ['#5a2c12', '#9a5014', '#d8800e', '#f8b830', '#fde68a'],
      ['#6a3416', '#a85c18', '#e09018', '#fbd04a', '#fff7e0'],
    ],
    relief: { style: 'hammered-glass', size: 10 } }),
  scene({ id: 'crystal-dusk', name: 'Crystal Dusk', note: 'Indigo night, cyan ice and a hot pink horizon cut into crystal facets.', margin: 10,
    wobble: 0.3, swirl: 0.8, fold: 0.3, base: '#0f0c29', color: { tension: 0.2, grain: 0.02 },
    grid: [
      ['#0f0c29', '#302b63', '#4361ee', '#4cc9f0', '#a8f0ff'],
      ['#1a1445', '#3a2f8a', '#7a4aee', '#f72585', '#4cc9f0'],
      ['#241a5a', '#5a3aa8', '#d84aa8', '#ff6a8a', '#ffb070'],
      ['#0f0c29', '#2a1f6a', '#8a3ac8', '#ff4a8a', '#ffd070'],
    ],
    relief: { style: 'crystal-facets', size: 16 } }),
  scene({ id: 'blade-sunset', name: 'Blade Sunset', note: 'A violet dusk rising into a glowing horizon, sliced by blade-sharp ribs.', margin: 10,
    wobble: 0.22, swirl: 0.5, fold: 0.2, base: '#2b1055', color: { tension: 0.3, grain: 0.02 },
    grid: [
      ['#2b1055', '#4a2a90', '#7a5fc8', '#b46ad0', '#ff6b9a'],
      ['#3a1a70', '#7a4ab8', '#c8508a', '#ff6b6b', '#ff9a5a'],
      ['#5a2a80', '#c8509a', '#ff6b6b', '#ffa94d', '#ffd070'],
      ['#7a3a90', '#ff6b8a', '#ffa94d', '#ffe066', '#fff2b0'],
    ],
    relief: { style: 'blade-ribs', size: 5.5, angle: 62, light: 40 } }),
];
export const presetById = (id: string) => NET_PRESETS.find(p => p.id === id) ?? NET_PRESETS[0];

const hashStr = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const NOMINAL: Frame = { w: 1200, h: 800 };

/** Turns a recipe into an editable mesh. Deterministic for a given seed. */
export function buildNetPreset(spec: NetPresetSpec, seed = 1): NetMesh {
  const r = rng(hashStr(spec.id) + seed * 7919), margin = spec.margin ?? 0, nr = spec.rows, nc = spec.cols;
  const phase = r() * Math.PI * 2, ox = r() * 20, oy = r() * 20;
  const colour = (ri: number, ci: number) => {
    if (spec.grid) return spec.grid[ri][ci];
    const u = ci / (nc - 1), v = ri / (nr - 1);
    let t: number;
    switch (spec.layout) {
      case 'bands': t = (Math.sin((u * 1.0 + v * 0.65) * Math.PI * 1.45 + phase) + 1) / 2; break;
      case 'diagonal': t = clamp((u + v) / 2 + (r() - 0.5) * 0.12, 0, 1); break;
      case 'rows': t = clamp(v + (r() - 0.5) * 0.15, 0, 1); break;
      case 'cols': t = clamp(u + (r() - 0.5) * 0.15, 0, 1); break;
      case 'radial': t = clamp(Math.hypot(u - 0.2, v - 0.8) * 1.15 + (r() - 0.5) * 0.1, 0, 1); break;
      case 'checker': return spec.palette[(ri + ci * 2 + Math.floor(r() * 2)) % spec.palette.length];
      case 'scatter': return spec.palette[Math.floor(r() * spec.palette.length)];
      default: t = clamp(0.5 + 0.55 * fbm(u * 1.7 + ox, v * 1.7 + oy, seed + hashStr(spec.id), 3), 0, 1);
    }
    const base = rampAt(spec.palette, t, 'oklab'), c = hexOklch(base);
    return oklchHex(c.L + (r() - 0.5) * 0.05, c.C, c.h);
  };
  const net = createNet({ rows: nr, cols: nc, margin, mode: 'auto', seed: Math.round(seed), name: spec.name, colors: colour });
  const cw = (100 + 2 * margin) / (nc - 1), ch = (100 + 2 * margin) / (nr - 1);
  for (let ri = 0; ri < nr; ri++) for (let ci = 0; ci < nc; ci++) {
    const node = net.nodes[nodeKey(net.rows[ri], net.cols[ci])];
    const edgeX = ci === 0 || ci === nc - 1, edgeY = ri === 0 || ri === nr - 1;
    if (!edgeX) node.x = r3(node.x + (r() - 0.5) * 2 * spec.wobble * cw);
    if (!edgeY) node.y = r3(node.y + (r() - 0.5) * 2 * spec.wobble * ch);
  }
  // bake smooth handles from the wobbled positions, then rotate / stretch them to get swirls and folds
  const g = resolveGrid(net, NOMINAL);
  for (let ri = 0; ri < nr; ri++) for (let ci = 0; ci < nc; ci++) {
    const node = net.nodes[nodeKey(net.rows[ri], net.cols[ci])];
    const pair = (a: HandleDir, b: HandleDir, border: boolean) => {
      const va = autoVector(g.P, nr, nc, ri, ci, a), vb = autoVector(g.P, nr, nc, ri, ci, b);
      let th = 0, sA = 1, sB = 1;
      if (!border) {
        th = (r() - 0.5) * spec.swirl * 1.3;
        sA = 1 + (r() - 0.5) * spec.fold * 1.2; sB = 1 + (r() - 0.5) * spec.fold * 1.2;
        // a fold: one long, strongly turned handle makes the patch lean over its neighbour, like cloth folding over itself
        if (r() < spec.fold * 0.7) { const k = 1.8 + r() * 1.6; if (r() < 0.5) sA *= k; else sB *= k; th += (r() < 0.5 ? -1 : 1) * (0.35 + r() * 0.7); }
      }
      const ca = Math.cos(th), sa = Math.sin(th);
      const rot = (v: { x: number; y: number }, s: number) => pxToPct({ x: (v.x * ca - v.y * sa) * s, y: (v.x * sa + v.y * ca) * s }, NOMINAL);
      node.h[a] = rot(va, sA); node.h[b] = rot(vb, sB);
    };
    pair('l', 'r', ri === 0 || ri === nr - 1); pair('t', 'b', ci === 0 || ci === nc - 1);
    for (const d of ['t', 'r', 'b', 'l'] as const) node.h[d] = { x: r3(node.h[d].x), y: r3(node.h[d].y) };
    node.mode = 'aligned';
  }
  net.color = { ...net.color, ...spec.color };
  net.surface = { ...net.surface, ...spec.surface };
  if (spec.base) net.base = spec.base;
  if (spec.boundary !== undefined && spec.boundary !== 0.5) for (const node of Object.values(net.nodes)) node.boundarySharpness = r3(clamp(spec.boundary, 0, 1));
  if (spec.relief) {
    const { style, ...over } = spec.relief;
    net.relief = normalizeRelief({ ...reliefOfStyle(reliefStyleById(style)), ...over, on: true }) ?? { on: true };
    if (spec.reliefNodes) {
      for (let ri = 0; ri < nr; ri++) for (let ci = 0; ci < nc; ci++) {
        const a = clamp(spec.reliefNodes[ri]?.[ci] ?? 0, 0, 1);
        if (a > 0) { const node = net.nodes[nodeKey(net.rows[ri], net.cols[ci])]; node.fx = { ...node.fx, relief: r3(a) }; }
      }
      net.relief = { ...net.relief, limit: 'nodes' };
    }
  }
  for (const d of spec.deform ?? []) {
    const deform = normalizeDeform({
      id: nextId(net, 'd'), enabled: true, strength: 0.1, scale: 1, frequency: 3, direction: 0, cx: 50, cy: 50, radius: 0, falloff: 0.6,
      speed: 0, phase: 0, seed: 1, mask: null, influence: 1, ...d,
    }, net, new Set());
    if (deform) net.deform.push(deform);
  }
  return net;
}

/** Same net, new randomness: jitters positions, handles and (optionally) colours around what is there. */
export function randomizeNet(net: NetMesh, o: { seed: number; positions?: number; handles?: number; colors?: 'keep' | 'shuffle' | Mood }): NetMesh {
  const n = cloneNet(net), r = rng(o.seed * 104729 + 7), nr = n.rows.length, nc = n.cols.length;
  const cw = 100 / (nc - 1), ch = 100 / (nr - 1), pos = o.positions ?? 0.3, hnd = o.handles ?? 0.5;
  for (let ri = 0; ri < nr; ri++) for (let ci = 0; ci < nc; ci++) {
    const node = n.nodes[nodeKey(n.rows[ri], n.cols[ci])];
    if (node.locked) continue;
    if (ci > 0 && ci < nc - 1) node.x = r3(node.x + (r() - 0.5) * 2 * pos * cw);
    if (ri > 0 && ri < nr - 1) node.y = r3(node.y + (r() - 0.5) * 2 * pos * ch);
    if (node.mode !== 'auto') for (const d of ['t', 'r', 'b', 'l'] as const) {
      const s = 1 + (r() - 0.5) * hnd, th = (r() - 0.5) * hnd * 0.9, ca = Math.cos(th), sa = Math.sin(th), v = node.h[d];
      node.h[d] = { x: r3((v.x * ca - v.y * sa) * s), y: r3((v.x * sa + v.y * ca) * s) };
    }
  }
  if (o.colors === 'shuffle') {
    const keys = n.rows.flatMap(rid => n.cols.map(cid => nodeKey(rid, cid))).filter(k => !n.nodes[k].locked), cols = keys.map(k => n.nodes[k].color);
    for (let i = cols.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [cols[i], cols[j]] = [cols[j], cols[i]]; }
    keys.forEach((k, i) => { n.nodes[k].color = cols[i]; });
  } else if (o.colors && o.colors !== 'keep') {
    const pal = randomPalette(o.seed, 5, o.colors);
    for (const node of Object.values(n.nodes)) if (!node.locked) node.color = rampAt(pal, r());
  }
  return n;
}
