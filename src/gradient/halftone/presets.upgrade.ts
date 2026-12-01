import type { HalftoneLayer, HalftonePreset, RampStop, SourceSpec } from './types';

/* ═══════════ Presets added by the Halftone Studio upgrade ═══════════
 * Every preset here is a different TECHNIQUE, not a recolour: a warp stack, a density zone, a painted-style falloff, a hybrid
 * pattern blend, regions with their own pattern, shape behaviour (alignment / stretch / alternate orientation), or one of the
 * new distributions (Poisson disk, weighted Lloyd, progressive blue noise, quadtree).
 * Like every preset they are plain partial data run through the normal validator — the originals are untouched.
 */

const ramp = (...cols: string[]): RampStop[] => cols.map((color, i) => ({ pos: cols.length === 1 ? 0 : i / (cols.length - 1), color }));
const size = (max: number, over: Record<string, unknown> = {}) => ({ max, ...over });
const lin = (a: string, b: string, angle = 90, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => {
  const r = (angle * Math.PI) / 180, dx = Math.cos(r) * 50, dy = Math.sin(r) * 50;
  return { kind: 'linear', ax: 50 - dx, ay: 50 - dy, bx: 50 + dx, by: 50 + dy, ramp: ramp(a, b), ...extra };
};
const radial = (a: string, b: string, cx = 50, cy = 50, radius = 62, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => ({ kind: 'radial', cx, cy, radius, ramp: ramp(a, b), softness: 0.3, ...extra });
const posterRamp = ramp('#00aeef', '#2e3192', '#ec008c', '#ed1c24', '#fff200', '#00a651', '#00aeef');
const cmyk = { mode: 'cmyk', printMode: 'print' };
const white = [{ name: 'White', color: '#ffffff', channel: 'luma' }];

const P = (id: string, name: string, group: string, blurb: string, layer: Record<string, unknown>, paper?: string): HalftonePreset =>
  ({ id, name, group, blurb, layers: [layer as Partial<HalftoneLayer>], paper: paper ? { enabled: true, color: paper } : undefined });
const zone = (shape: string, x: number, y: number, width: number, extra: Record<string, unknown> = {}) => ({ shape, x, y, width, height: width, feather: 0.35, ...extra });

export const UPGRADE_PRESETS: HalftonePreset[] = [
  /* ── Print ── */
  P('warped-screen', 'Warped Screen', 'Print', 'A classic 45° black screen bent by a slow wave and a touch of turbulence — like paper that has been rained on.',
    { pattern: { type: 'square', spacingX: 14, rotation: 45 }, mapping: { source: radial('#0b0b0b', '#ffffff', 48, 46, 66), size: size(14) },
      warp: { enabled: true, items: [{ type: 'wave', amplitude: 16, scale: 170, direction: 20 }, { type: 'turbulence', amplitude: 9, scale: 90, octaves: 3, seed: 5 }] } }, '#f6f2e8'),
  P('cmyk-lens', 'CMYK Lens', 'Print', 'Four process inks seen through a glass bulge: the screens stretch around the lens and keep their angles.',
    { pattern: { type: 'square', spacingX: 12 }, mapping: { source: { kind: 'noise', scale: 280, octaves: 3, warp: 1, contrast: 1.35, ramp: posterRamp, seed: 11 }, size: size(12) },
      color: { ...cmyk, misalign: 0.6 }, warp: { enabled: true, items: [{ type: 'bulge', strength: 1.1, x: 52, y: 48, radius: 42, falloff: 'smooth' }] } }, '#fbfaf5'),
  P('focus-vignette', 'Focus Vignette', 'Print', 'A black screen that thins out toward the edges with a radial density falloff — attention goes to the centre.',
    { pattern: { type: 'square', spacingX: 13, rotation: 45 }, mapping: { source: radial('#0b0b0b', '#f4f4f0', 50, 50, 90, { softness: 0.6 }), size: size(13) },
      density: { enabled: true, ops: [{ type: 'falloff', amount: 1, cx: 50, cy: 50, radius: 78 }] } }, '#f7f4ec'),
  P('rosette-print', 'Rosette Print', 'Print', 'Two rotated CMYK-style screens merged into one dot set, so the dots interlock into a rosette rather than overlapping.',
    { pattern: { type: 'square', spacingX: 13, rotation: 15 }, mapping: { source: { kind: 'noise', scale: 320, octaves: 3, warp: 0.8, contrast: 1.3, ramp: ramp('#ffffff', '#1d1d1b'), seed: 6 }, size: size(9) },
      compose: { enabled: true, includeBase: true, tolerance: 0.5, sources: [{ type: 'square', rotation: 45, blend: 'union', spacing: 1.15, density: 0.9 }] } }, '#f9f6ee'),
  P('editorial-regions', 'Editorial Regions', 'Print', 'One page, two screens: a coarse hex halftone inside a soft ellipse, a fine square screen everywhere else.',
    { pattern: { type: 'square', spacingX: 11, rotation: 45 }, mapping: { source: lin('#fbfaf5', '#141414', 70, { softness: 0.25 }), size: size(11) },
      regions: [{ zone: zone('ellipse', 62, 46, 30, { height: 22, feather: 0.4 }), patternType: 'hex', mode: 'replace', spacing: 1.9, dotSize: 1.15, density: 1, rotation: 10 }] }, '#f5f1e6'),

  /* ── Organic ── */
  P('poisson-stipple', 'Poisson Stipple', 'Organic', 'Poisson-disk dots: random, but never closer than a minimum distance — no clumps, no grid. Dot size follows the tone.',
    { pattern: { type: 'poisson', spacingX: 7, minDistance: 0.85 }, mapping: { source: radial('#0a0a0a', '#ffffff', 42, 50, 64, { softness: 0.35 }), size: size(6.2, { min: 0.8 }) } }, '#faf8f2'),
  P('weighted-stipple', 'Weighted Lloyd Stipple', 'Organic', 'Points relax toward the dark parts of the image (weighted Lloyd), so a portrait emerges from evenly spaced equal dots.',
    { pattern: { type: 'lloyd-weighted', spacingX: 5.5, relax: 4, bias: 0.7 }, mapping: { source: radial('#050505', '#ffffff', 40, 50, 58, { softness: 0.45 }), size: size(3.4, { min: 1.5, mode: 'uniform' }) } }, '#fcfbf6'),
  P('progressive-grain', 'Progressive Grain', 'Organic', 'Progressive blue noise thinned by smooth noise: any density keeps an even spread, like fine film grain.',
    { pattern: { type: 'progressive', spacingX: 4.5, density: 1 }, mapping: { source: lin('#ffffff', '#101010', 100, { softness: 0.3 }), size: size(3.6, { min: 1, mode: 'uniform' }) },
      density: { enabled: true, infill: false, ops: [{ type: 'multiply', source: 'noise', amount: 0.8, scale: 190, seed: 9 }] } }, '#f6f3ea'),
  P('liquid-grid', 'Liquid Grid', 'Organic', 'A square lattice poured through turbulence and curl noise, with soft pebble dots that keep their spacing.',
    { pattern: { type: 'square', spacingX: 17, rotation: 0 }, shape: { type: 'pebble', irregularity: 0.35 }, mapping: { source: radial('#0b2742', '#e6f4ff', 55, 46, 70), size: size(17) },
      warp: { enabled: true, follow: true, items: [{ type: 'turbulence', amplitude: 32, scale: 210, octaves: 3 }, { type: 'curl', amplitude: 16, scale: 120, blend: 'add', seed: 8 }] } }, '#eef6fb'),
  P('flow-seeds', 'Flow Seeds', 'Organic', 'Seed-like ellipses turn to follow a swirling field and stretch along it — a dense, hair-like current.',
    { pattern: { type: 'hex', spacingX: 13, rotation: 0 }, shape: { type: 'ellipse', width: 1, height: 0.7, behavior: { align: 'flow', alignAmount: 1, stretchEnabled: true, stretchAxis: 'flow', stretchAmount: 1.1, stretchMax: 3 } },
      mapping: { source: lin('#1a1209', '#efe4c8', 35), size: size(13) },
      fields: [{ type: 'vortex', x: 42, y: 52, radius: 95, strength: 1, falloff: 'smooth', targets: {} }, { type: 'noise', scale: 200, strength: 0.45, radius: 120, falloff: 'none', speed: 0, targets: {} }] }, '#f2ead6'),

  /* ── Geometric ── */
  P('quadtree-mosaic', 'Quadtree Mosaic', 'Geometric', 'An adaptive grid: big cells where the image is light, subdivided cells where it is dark — a clean pixel mosaic.',
    { pattern: { type: 'quadtree', spacingX: 8 }, shape: { type: 'square' }, mapping: { source: radial('#0b0b0b', '#ffffff', 45, 48, 60, { softness: 0.4 }), size: size(8, { allowOverlap: false }) } }, '#f4f2ec'),
  P('additive-moire', 'Additive Moiré', 'Geometric', 'Two square lattices, one rotated a few degrees, added together — the beating between them draws the moiré.',
    { pattern: { type: 'square', spacingX: 11, rotation: 0 }, mapping: { source: radial('#0b0b0b', '#ffffff', 50, 50, 70), size: size(4.4, { mode: 'uniform' }) },
      compose: { enabled: true, includeBase: true, tolerance: 0.2, sources: [{ type: 'square', rotation: 5, blend: 'additive' }] } }, '#f4f2ec'),
  P('perspective-floor', 'Perspective Floor', 'Geometric', 'A square lattice foreshortened toward a horizon, with squares growing as the floor comes toward you.',
    { pattern: { type: 'square', spacingX: 22, rotation: 0 }, shape: { type: 'square' }, mapping: { source: lin('#ffffff', '#0d1b2a', 90), size: size(14) },
      warp: { enabled: true, follow: false, items: [{ type: 'perspective', strength: 0.4, direction: 90, x: 50, y: 0 }] } }, '#e9eef3'),
  P('swirl-lattice', 'Swirl Lattice', 'Geometric', 'A hexagonal lattice twisted into a whirlpool with a swirl warp; hexagons turn with the swirl.',
    { pattern: { type: 'hex', spacingX: 18, rotation: 0 }, shape: { type: 'hexagon' }, mapping: { source: radial('#101a2b', '#e4ebff', 50, 50, 66), size: size(18) },
      warp: { enabled: true, follow: true, items: [{ type: 'swirl', strength: 1.3, x: 50, y: 50, radius: 48, falloff: 'smooth' }] } }, '#eef1f8'),
  P('checker-dashes', 'Checker Dashes', 'Geometric', 'Short bars that alternate between horizontal and vertical in a checkerboard — a woven basket texture.',
    { pattern: { type: 'square', spacingX: 18, rotation: 0 }, shape: { type: 'rectangle', width: 1.7, height: 0.5, orientation: 'alternate' }, mapping: { source: lin('#fff8ec', '#2b1d12', 60), size: size(17, { allowOverlap: true }) } }, '#f4ecdc'),

  P('hex-island', 'Hex Island', 'Geometric', 'A hybrid screen: square dots everywhere, but inside a soft circle the hex pattern takes over — one dot set, two lattices.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, shape: { type: 'square' }, mapping: { source: lin('#fff6e0', '#10243e', 65), size: size(13) },
      compose: { enabled: true, includeBase: true, tolerance: 0.35, sources: [{ type: 'hex', blend: 'masked', spacing: 0.85, rotation: 0, mask: { enabled: true, zone: zone('circle', 60, 48, 27, { feather: 0.25 }) } }] } }, '#f6efe0'),

  /* ── Experimental ── */
  P('focal-burst', 'Focal Burst', 'Experimental', 'Three density zones on one even lattice: a packed focal point with infill dots, a hollow ring, and a sparse corner.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0, density: 0.6 }, mapping: { source: lin('#0b0b0b', '#0b0b0b', 90), size: size(8, { mode: 'uniform' }) },
      density: { enabled: true, infill: true, zones: [{ zone: zone('circle', 38, 50, 20, { feather: 0.5 }), blend: 'add', offset: 0.8 }, { zone: zone('circle', 38, 50, 34, { feather: 0.1 }), blend: 'multiply', multiplier: 0.25, strength: 0.6 }, { zone: zone('ellipse', 92, 90, 26, { feather: 0.7 }), blend: 'multiply', multiplier: 0 }] } }, '#f6f3ea'),
  P('field-ripples', 'Field Ripples', 'Experimental', 'A radial ripple, a curl flow and a vortex field, stacked: concentric waves that drift like oil on water.',
    { pattern: { type: 'hex', spacingX: 11, rotation: 0 }, mapping: { source: radial('#050a1a', '#cfe8ff', 50, 50, 70), size: size(11) },
      fields: [{ type: 'vortex', x: 60, y: 45, radius: 80, strength: 0.6, falloff: 'smooth', targets: {} }],
      warp: { enabled: true, follow: true, items: [{ type: 'radial', amplitude: 14, scale: 80, x: 40, y: 55, radius: 70 }, { type: 'curl', amplitude: 22, scale: 190, seed: 4 }, { type: 'field', amplitude: 24, strength: 1 }] } }, '#f0f5fb'),
  P('noise-morph', 'Noise Morph', 'Experimental', 'Dots morph from circle to star in drifting patches driven by smooth noise, with irregular edges.',
    { pattern: { type: 'staggered', spacingX: 20, spacingY: 20, rotation: 0 }, shape: { type: 'circle', morph: { enabled: true, target: 'star', amount: 1, drive: 'noise' }, behavior: { irregularity: 0.5, irregularityScale: 120, spatialAmount: 0.6, spatialScale: 200, spatialSize: 0.4, spatialRotation: 0.8 } },
      mapping: { source: lin('#ffe6c7', '#2a0f3a', 40), size: size(20) } }, '#fdf3e4'),
  P('banded-density', 'Banded Density', 'Experimental', 'Density operations stacked: a wave pattern, quantised to four steps, so the dots thin out in hard-edged bands.',
    { pattern: { type: 'hex', spacingX: 8, rotation: 0, density: 1 }, mapping: { source: lin('#0b0b0b', '#0b0b0b', 90), size: size(6.5, { mode: 'uniform' }) },
      density: { enabled: true, infill: false, ops: [{ type: 'multiply', source: 'waves', amount: 1, scale: 130, angle: 25 }, { type: 'quantize', steps: 4 }] } }, '#f4f1e8'),
  P('region-collage', 'Region Collage', 'Experimental', 'Three regions, three behaviours: a hex island, a dense concentric blob, and a faint tone-shifted corner.',
    { pattern: { type: 'square', spacingX: 15, rotation: 30 }, mapping: { source: lin('#fffbe9', '#14213d', 80), size: size(14) },
      regions: [
        { zone: zone('ellipse', 30, 38, 22, { height: 16, feather: 0.3 }), patternType: 'hex', mode: 'replace', spacing: 0.9, dotSize: 1.25 },
        { zone: zone('circle', 70, 62, 20, { feather: 0.45 }), patternType: 'concentric', mode: 'replace', spacing: 0.75, dotSize: 0.8, density: 1.2 },
        { zone: zone('rect', 84, 16, 14, { feather: 0.5 }), tone: -0.35, opacity: 0.7 }] }, '#f5f0e2'),
  P('warp-flag', 'Warp Flag', 'Experimental', 'A wave warp whose phase is animated: the whole dot lattice ripples like cloth in wind.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, mapping: { source: lin('#ffffff', '#0d3b66', 0), size: size(13) },
      warp: { enabled: true, follow: true, items: [{ type: 'wave', amplitude: 22, scale: 190, direction: 0, phase: 0 }, { type: 'wave', amplitude: 9, scale: 80, direction: 90, phase: 90, blend: 'add' }] },
      animation: { enabled: true, mode: 'continuous', duration: 6, tracks: [{ target: 'warpPhase', amplitude: 360, frequency: 1 }] } }, '#eef4f9'),

  /* ── Minimal ── */
  P('quiet-dots', 'Quiet Dots', 'Minimal', 'Wide spacing, one small dot size, no tone — just a calm field of dots with room to breathe.',
    { pattern: { type: 'square', spacingX: 30, rotation: 0 }, mapping: { source: lin('#111111', '#111111'), size: size(5, { mode: 'uniform' }) } }, '#fafaf7'),
  P('hex-halo', 'Hex Halo', 'Minimal', 'A hexagonal field of small dots that dissolves toward the edges with one radial density falloff.',
    { pattern: { type: 'hex', spacingX: 20, rotation: 0 }, mapping: { source: lin('#111111', '#111111'), size: size(5.5, { mode: 'uniform' }) },
      density: { enabled: true, infill: false, ops: [{ type: 'falloff', amount: 1, cx: 50, cy: 50, radius: 62 }] } }, '#f7f7f4'),
  P('corner-fade', 'Corner Fade', 'Minimal', 'An even field of dots that dissolves along a diagonal density ramp — the quietest gradient.',
    { pattern: { type: 'square', spacingX: 16, rotation: 0 }, mapping: { source: lin('#111111', '#111111'), size: size(7, { mode: 'uniform' }) },
      density: { enabled: true, infill: false, zones: [{ zone: zone('linear', 50, 50, 55, { rotation: 35, feather: 1, falloff: 'smooth' }), blend: 'multiply', multiplier: 0 }] } }, '#fbfaf7'),
  P('sparse-constellation', 'Sparse Constellation', 'Minimal', 'Poisson-disk points on near-black: evenly scattered, never touching, like stars.',
    { pattern: { type: 'poisson', spacingX: 34, minDistance: 1 }, mapping: { source: lin('#ffffff', '#ffffff'), size: size(3.4, { mode: 'uniform', min: 1 }) }, color: { inks: white } }, '#0b0d12'),
  P('thin-lines', 'Thin Lines', 'Minimal', 'Hair-thin dashes along one direction; their length follows a soft gradient.',
    { pattern: { type: 'directional', spacingX: 4, spacingY: 11, rotation: -12, stagger: 0 }, shape: { type: 'ellipse', width: 3, height: 0.2, orientation: 'pattern' }, mapping: { source: lin('#ffffff', '#111111', 20), size: size(9, { allowOverlap: true }) } }, '#fbfaf6'),

  /* ── Typography ── (text sources are rasterised in the browser; the dots appear as soon as the text is drawn) */
  P('type-halftone', 'Halftone Type', 'Typography', 'The word HALFTONE as a dot screen: letters read through round dots that swell in the heavy strokes.',
    { pattern: { type: 'square', spacingX: 9, rotation: 45 }, mapping: { source: { kind: 'text', text: 'HALFTONE', fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.2 }, size: size(9) } }, '#f6f2e8'),
  P('type-stipple', 'Stippled Letters', 'Typography', 'Weighted-Lloyd stipple inside the letters of a word — evenly spaced dots that crowd into the glyphs.',
    { pattern: { type: 'lloyd-weighted', spacingX: 4.6, relax: 3, bias: 0.8 }, mapping: { source: { kind: 'text', text: 'DOTS', fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.15 }, size: size(3.2, { min: 1.2, mode: 'uniform' }) } }, '#fbfaf5'),
  P('type-warp', 'Warped Type', 'Typography', 'Heavy type bent through a wave warp: the letters ripple while the dot lattice stays even.',
    { pattern: { type: 'hex', spacingX: 8, rotation: 0 }, mapping: { source: { kind: 'text', text: 'WAVE', fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.15 }, size: size(8) },
      warp: { enabled: true, follow: true, items: [{ type: 'wave', amplitude: 16, scale: 150, direction: 0 }, { type: 'turbulence', amplitude: 6, scale: 70 }] } }, '#eef3f7'),
  P('type-lines', 'Line Type', 'Typography', 'Horizontal engraved lines whose thickness follows the glyphs — type as a banknote engraving.',
    { pattern: { type: 'directional', spacingX: 3, spacingY: 6.4, rotation: 0, stagger: 0 }, shape: { type: 'ellipse', width: 3.2, height: 0.5, orientation: 'pattern' }, mapping: { source: { kind: 'text', text: 'PRINT', fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.2 }, size: size(6, { allowOverlap: true }) } }, '#f5f1e4'),
  P('type-regions', 'Type & Texture', 'Typography', 'Type in square dots over a hex background screen inside a soft region.',
    { pattern: { type: 'square', spacingX: 10, rotation: 0 }, mapping: { source: { kind: 'text', text: 'FORM', fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.2 }, size: size(10) },
      regions: [{ zone: zone('ellipse', 50, 50, 46, { height: 30, feather: 0.5 }), patternType: 'hex', mode: 'replace', spacing: 0.85, dotSize: 1.1 }] }, '#f4f0e6'),
];
