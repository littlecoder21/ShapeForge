import type { HalftoneLayer, HalftonePreset, RampStop, SourceSpec } from './types';

/* ═══════════ More presets ═══════════
 * A second helping of looks, in the same spirit as the first: every preset is a different technique or print process, written as plain
 * partial data that runs through the normal validator, so the existing presets are untouched.
 *
 *  · "Image & SVG Looks" are SOURCE-INDEPENDENT (they say nothing about the source): they print whichever picture, logo or SVG the layer
 *    already has. They are sized in cells and kept under the element cap at 1000 × 700, so they draw in full on a phone as well.
 *  · Typography presets carry their own word (text sources); the other groups carry their own procedural source.
 */

const ramp = (...cols: string[]): RampStop[] => cols.map((color, i) => ({ pos: cols.length === 1 ? 0 : i / (cols.length - 1), color }));
const size = (max: number, over: Record<string, unknown> = {}) => ({ max, ...over });
const lin = (a: string, b: string, angle = 90, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => {
  const r = (angle * Math.PI) / 180, dx = Math.cos(r) * 50, dy = Math.sin(r) * 50;
  return { kind: 'linear', ax: 50 - dx, ay: 50 - dy, bx: 50 + dx, by: 50 + dy, ramp: ramp(a, b), ...extra };
};
const radial = (a: string, b: string, cx = 50, cy = 50, radius = 62, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => ({ kind: 'radial', cx, cy, radius, ramp: ramp(a, b), softness: 0.3, ...extra });
const noise = (a: string, b: string, scale = 240, seed = 3, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => ({ kind: 'noise', scale, ramp: ramp(a, b), seed, ...extra });
const word = (text: string, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => ({ kind: 'text', text, fontWeight: 900, fontFamily: 'Arial Black, Arial, sans-serif', softness: 0.2, ...extra });
const CELL = { unit: 'cell', allowOverlap: true, areaPreserving: true };

const P = (id: string, name: string, group: string, blurb: string, layer: Record<string, unknown>, paper?: string): HalftonePreset =>
  ({ id, name, group, blurb, layers: [layer as Partial<HalftoneLayer>], paper: paper ? { enabled: true, color: paper } : undefined });
const IMG = (id: string, name: string, blurb: string, layer: Record<string, unknown>, paper?: string) => P(id, name, 'Image & SVG Looks', blurb, layer, paper);

export const MORE_PRESETS: HalftonePreset[] = [
  /* ═════ Image & SVG looks — work on whatever picture or SVG the layer has ═════ */
  IMG('img-banknote', 'Banknote Engraving', 'Fine horizontal engraver lines that thicken in the shadows and thin to a hairline in the lights — a portrait on currency paper.',
    { pattern: { type: 'directional', spacingX: 3.4, spacingY: 6.6, uniform: false, rotation: -14, stagger: 0 }, shape: { type: 'rectangle', width: 4, height: 0.5, orientation: 'fixed', rotation: -14 },
      mapping: { tone: { contrast: 0.25 }, size: { unit: 'px', min: 0.4, max: 6, allowOverlap: true, areaPreserving: false } },
      color: { inks: [{ name: 'Engraving', color: '#14301f', channel: 'darkness' }] } }, '#eee8d2'),

  IMG('img-crosshatch', 'Crosshatch Sketch', 'Pen-and-ink shading: one set of diagonal strokes everywhere, and a second set crossing it only in the deep shadows.',
    { pattern: { type: 'directional', spacingX: 5, spacingY: 9, uniform: false, rotation: 45, stagger: 0 }, shape: { type: 'rectangle', width: 4.4, height: 0.42, orientation: 'pattern' },
      mapping: { tone: { contrast: 0.3 }, size: { unit: 'px', min: 0.3, max: 5, allowOverlap: true, areaPreserving: false } },
      advanced: { maxElements: 100000 },
      color: { inks: [
        { name: 'Hatch', color: '#1c1b22', channel: 'darkness', angle: 0 },
        { name: 'Cross-hatch', color: '#1c1b22', channel: 'darkness', angle: 90, threshold: 0.5, sizeMul: 0.85 },
      ] } }, '#f6f1e4'),

  IMG('img-riso-duo', 'Riso Blue & Pink', 'A two-drum risograph print: a blue screen and an offset pink screen that overprint into purple where the image is dark.',
    { pattern: { type: 'square', spacingX: 8, spacingY: 8, rotation: 15 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.2 }, size: { ...CELL, max: 1.3 } },
      color: { inks: [
        { name: 'Blue', color: '#2d4bd6', channel: 'darkness', angle: 0, blend: 'multiply', opacity: 0.94 },
        { name: 'Pink', color: '#ff5aa5', channel: 'darkness', angle: 60, threshold: 0.2, blend: 'multiply', opacity: 0.92, regX: 2.5, regY: -1.5 },
      ] } }, '#f6efdf'),

  IMG('img-neon-screen', 'Neon Screen', 'Cyan dots for the lights and magenta dots for the darks, glowing on black with the screen blend — any picture or logo lights up in neon.',
    { pattern: { type: 'square', spacingX: 9, spacingY: 9, rotation: 45 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.3 }, size: { unit: 'cell', allowOverlap: false, areaPreserving: true, max: 0.98 } },
      color: { inks: [
        { name: 'Cyan', color: '#19e6ff', channel: 'luma', angle: 0, blend: 'screen' },
        { name: 'Magenta', color: '#ff2bd1', channel: 'darkness', angle: 60, blend: 'screen', regX: 1.6, regY: 0.8 },
      ] } }, '#05060c'),

  IMG('img-sepia-fine', 'Fine Sepia Print', 'A very fine 45° screen in brown ink with a little dot gain on warm stock — an old photogravure.',
    { pattern: { type: 'square', spacingX: 4.6, spacingY: 4.6, rotation: 45 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.18, gamma: 1.05 }, size: { ...CELL, max: 1.22, dotGain: 0.15 } },
      color: { inks: [{ name: 'Sepia', color: '#4b2f1c', channel: 'darkness', opacity: 0.95 }], printMode: 'print' } }, '#ebdcc0'),

  IMG('img-comic-panel', 'Comic Panel', 'Coarse red Ben-Day dots for the midtones with a finer black screen riding on top in the shadows — a four-colour comic page.',
    { pattern: { type: 'square', spacingX: 12, spacingY: 12, rotation: 45 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.2 }, size: { ...CELL, max: 1.2 } },
      color: { inks: [
        { name: 'Red', color: '#e5312a', channel: 'darkness', angle: 0 },
        { name: 'Black', color: '#121212', channel: 'darkness', angle: 30, spacing: 0.6, sizeMul: 0.6, threshold: 0.55 },
      ] } }, '#fff5d8'),

  IMG('img-spiral-print', 'Spiral Print', 'The picture drawn as one tightening spiral whose line swells in the dark — the classic spiral-halftone poster.',
    { pattern: { type: 'spiral', spacingX: 11, spacingY: 5, arms: 1, rotation: 0 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.2 }, size: { unit: 'px', min: 0.6, max: 6.5, allowOverlap: true, areaPreserving: false } },
      color: { inks: [{ name: 'Ink', color: '#101114', channel: 'darkness' }] } }, '#f5f3ec'),

  IMG('img-target-rings', 'Target Rings', 'Concentric rings of dots around the centre of the canvas; the picture decides how fat each dot is, so the subject emerges from the bullseye.',
    { pattern: { type: 'concentric', spacingX: 9, spacingY: 9, stagger: 0.5 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.25 }, size: { ...CELL, max: 1.15 } },
      color: { inks: [{ name: 'Ink', color: '#0d2438', channel: 'darkness' }] } }, '#eaf1f6'),

  IMG('img-hex-bold', 'Bold Hex Screen', 'A honeycomb screen of hexagons that grow until they touch, printed in one deep navy on pale blue.',
    { pattern: { type: 'hex', spacingX: 12, spacingY: 12, rotation: 0 }, shape: { type: 'hexagon' },
      mapping: { tone: { contrast: 0.2 }, size: { unit: 'cell', min: 0, max: 1.08, allowOverlap: false, areaPreserving: true } },
      color: { inks: [{ name: 'Navy', color: '#14264d', channel: 'darkness' }] } }, '#e7eef8'),

  IMG('img-soft-pixels', 'Soft Pixels', 'A square grid of softly rounded tiles that swell toward each other — a pixelated picture with a hand-made feel.',
    { pattern: { type: 'square', spacingX: 9, spacingY: 9, rotation: 0 }, shape: { type: 'rounded-square', cornerRadius: 0.45 },
      mapping: { tone: { contrast: 0.12 }, size: { unit: 'cell', min: 0, max: 0.96, allowOverlap: false, areaPreserving: false } },
      color: { inks: [{ name: 'Ink', color: '#1b1a1f', channel: 'darkness' }] } }, '#f1efe8'),

  IMG('img-stipple-portrait', 'Stipple Portrait', 'Evenly spaced ink dots that crowd together in the dark parts of the picture and leave the lights open — engraver\'s stipple.',
    { pattern: { type: 'progressive', spacingX: 4.6, density: 1 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.25 }, size: { unit: 'px', min: 1.2, max: 3.2, mode: 'uniform' } },
      density: { enabled: true, infill: false, ops: [{ type: 'multiply', source: 'tone', amount: 1 }] },
      color: { inks: [{ name: 'Ink', color: '#16130f', channel: 'darkness' }] } }, '#f7f3ea'),

  IMG('img-gold-foil', 'Gold Foil on Black', 'A fine hexagonal screen in two golds on black stock — bright gold where the picture is light, deep gold where it is dark, as if hot-stamped in foil.',
    { pattern: { type: 'hex', spacingX: 7, spacingY: 7, rotation: 0 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.3 }, size: { ...CELL, max: 1.1 } },
      color: { inks: [
        { name: 'Bright gold', color: '#f3d27a', channel: 'luma', angle: 0 },
        { name: 'Deep gold', color: '#a8741a', channel: 'darkness', angle: 0, threshold: 0.35 },
      ] } }, '#0a0806'),

  IMG('img-torn-stencil', 'Torn Stencil', 'Chunky, ragged blobs of black on grey card with heavy ink spread — a spray-paint stencil of the picture.',
    { pattern: { type: 'square', spacingX: 14, spacingY: 14, rotation: 45, jitter: 0.08 }, shape: { type: 'circle', edgeIrregularity: 0.7, irregularity: 0.5 },
      mapping: { tone: { contrast: 0.4 }, size: { ...CELL, max: 1.5, dotGain: 0.3, variation: 0.2 } },
      color: { inks: [{ name: 'Spray', color: '#0b0b0c', channel: 'darkness', opacity: 0.96 }], spread: 0.35, gain: 0.2, bleed: 0.3, printMode: 'print' } }, '#bfbdb6'),

  /* ═════ Typography ═════ */
  P('type-pop-bubbles', 'Bubble Pop', 'Typography', 'Big overlapping hot-pink dots spelling POP on a yellow sheet — a pop-art bubble headline.',
    { pattern: { type: 'square', spacingX: 12, spacingY: 12, rotation: 45 }, shape: { type: 'circle' }, mapping: { source: word('POP', { softness: 0.25 }), size: size(12, { allowOverlap: true }) },
      color: { inks: [{ name: 'Pink', color: '#ff2f78', channel: 'darkness' }] } }, '#ffe24d'),
  P('type-newsprint', 'Newsprint Headline', 'Typography', 'A heavy serif headline in a coarse, uneven newspaper screen with ink spread on grey stock.',
    { pattern: { type: 'square', spacingX: 6, spacingY: 6, rotation: 45, jitter: 0.04 }, shape: { type: 'circle', edgeIrregularity: 0.4, irregularity: 0.3 },
      mapping: { source: word('EXTRA', { fontFamily: 'Georgia, Times New Roman, serif', softness: 0.3 }), size: size(6.6, { allowOverlap: true }) },
      color: { inks: [{ name: 'Ink', color: '#1b1a18', channel: 'darkness', opacity: 0.95 }], spread: 0.25, bleed: 0.2, printMode: 'print' } }, '#d4cfc2'),
  P('type-neon-sign', 'Neon Sign', 'Typography', 'The word OPEN in cyan dots on a night-blue wall, with a second magenta screen slipped slightly out of register.',
    { pattern: { type: 'hex', spacingX: 9, spacingY: 9, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: word('OPEN', { softness: 0.3 }), size: size(8.6, { allowOverlap: false }) },
      color: { inks: [
        { name: 'Magenta', color: '#ff3ad8', channel: 'darkness', regX: 3.2, regY: 1.8, blend: 'screen', opacity: 0.9 },
        { name: 'Cyan', color: '#22e6ff', channel: 'darkness', blend: 'screen' },
      ] } }, '#070a1c'),
  P('type-engraved-caps', 'Engraved Capitals', 'Typography', 'Roman capitals cut as fine vertical lines whose thickness follows the strokes of the letters, like a letterhead engraving.',
    { pattern: { type: 'directional', spacingX: 2.6, spacingY: 5.4, uniform: false, rotation: 90, stagger: 0 }, shape: { type: 'ellipse', width: 3.2, height: 0.5, orientation: 'pattern' },
      mapping: { source: word('ROMAN', { fontFamily: 'Georgia, Times New Roman, serif', softness: 0.2 }), size: size(5.4, { allowOverlap: true }) },
      color: { inks: [{ name: 'Engraving', color: '#23201b', channel: 'darkness' }] } }, '#f4eedc'),
  P('type-hex-grid', 'Hex Grid Type', 'Typography', 'The word GRID built from honeycomb hexagons that merge into solid letters.',
    { pattern: { type: 'hex', spacingX: 9, spacingY: 9, rotation: 0 }, shape: { type: 'hexagon' }, mapping: { source: word('GRID', { softness: 0.15 }), size: size(9.6, { allowOverlap: false }) },
      color: { inks: [{ name: 'Teal', color: '#0e6b66', channel: 'darkness' }] } }, '#eaf4f1'),
  P('type-rings', 'Ringed Type', 'Typography', 'Concentric rings of small dots around the canvas, with the word RINGS read out of them by the dot size.',
    { pattern: { type: 'concentric', spacingX: 9, spacingY: 9, stagger: 0.5 }, shape: { type: 'circle' }, mapping: { source: word('RINGS', { softness: 0.25 }), size: size(9, { allowOverlap: true }) },
      color: { inks: [{ name: 'Ink', color: '#3a1456', channel: 'darkness' }] } }, '#f4eefb'),

  /* ═════ Print & Editorial ═════ */
  P('blueprint-dots', 'Blueprint', 'Print', 'Pale cyan dots on blueprint blue that grow toward a bright centre, with a faint second grid at an angle.',
    { pattern: { type: 'square', spacingX: 11, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: radial('#0b3a8c', '#e6f4ff', 50, 50, 70, { softness: 0.5 }), size: size(10, { min: 0.5 }) },
      color: { inks: [
        { name: 'Grid', color: '#6ea8ff', channel: 'luma', angle: 45, spacing: 0.7, sizeMul: 0.3, opacity: 0.6 },
        { name: 'Chalk', color: '#e6f4ff', channel: 'luma' },
      ] } }, '#0b3a8c'),
  P('kraft-stamp', 'Kraft Stamp', 'Print', 'Rough brown ink stamped on kraft paper: uneven blobs with heavy spread that drift with a slow noise.',
    { pattern: { type: 'square', spacingX: 13, spacingY: 13, rotation: 20, jitter: 0.06 }, shape: { type: 'circle', edgeIrregularity: 0.55, irregularity: 0.4 },
      mapping: { source: noise('#f1e3c7', '#2b1a0e', 220, 8), tone: { contrast: 0.2 }, size: size(13, { allowOverlap: true, variation: 0.15 }) },
      color: { inks: [{ name: 'Stamp', color: '#3b2312', channel: 'darkness', opacity: 0.92 }], spread: 0.3, gain: 0.2, printMode: 'print' } }, '#c9a46c'),
  P('two-tone-poster', 'Two-tone Poster', 'Print & Editorial', 'A bold orange screen over a navy one, rotated 30° apart, so the overlaps turn almost black — a screen-printed concert poster.',
    { pattern: { type: 'square', spacingX: 11, rotation: 15 }, shape: { type: 'circle' }, mapping: { source: noise('#ffffff', '#46466e', 300, 12, { octaves: 3, contrast: 1 }), size: size(11) },
      color: { inks: [
        { name: 'Orange', color: '#ff6a1a', channel: 'darkness', angle: 0, blend: 'multiply' },
        { name: 'Navy', color: '#16265a', channel: 'darkness', angle: 30, threshold: 0.45, blend: 'multiply' },
      ] } }, '#f7ecd4'),
  P('line-and-dot', 'Line & Dot', 'Print & Editorial', 'Horizontal engraver lines that thicken toward the dark, with a panel of coarse square dots set into the right-hand side — two print techniques on one sheet.',
    { pattern: { type: 'directional', spacingX: 3.4, spacingY: 9, uniform: false, rotation: 0, stagger: 0 }, shape: { type: 'circle' },
      mapping: { source: lin('#ffffff', '#121212', 20), size: size(8, { allowOverlap: true }) },
      compose: { enabled: true, includeBase: true, tolerance: 0.4, sources: [{ type: 'square', blend: 'masked', spacing: 2.6, rotation: 45, mask: { enabled: true, zone: { shape: 'rect', x: 78, y: 50, width: 26, height: 60, feather: 0.2 } } }] } }, '#f5f1e6'),

  /* ═════ Geometric ═════ */
  P('cross-stitch', 'Cross Stitch', 'Geometric', 'Little crosses on a square grid, growing with tone like embroidery on cloth.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, shape: { type: 'cross' }, mapping: { source: lin('#fffaf0', '#b3202e', 120), size: size(14) },
      color: { inks: [{ name: 'Thread', color: '#b3202e', channel: 'darkness' }] } }, '#f5ecd8'),
  P('triangle-fade', 'Triangle Fade', 'Geometric', 'Triangles on an isometric lattice that tip over and shrink away across a teal-to-coral gradient.',
    { pattern: { type: 'isometric', spacingX: 20, rotation: 0 }, shape: { type: 'triangle', orientation: 'alternate' }, mapping: { source: lin('#ffffff', '#0f4c5c', 30), size: size(22) },
      color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'darkness' }], gradientInk: ramp('#0f4c5c', '#e36414', '#fb8b24') } }, '#fff4e4'),
  P('octagon-tiles', 'Octagon Tiles', 'Geometric', 'Octagons on a square grid, almost touching — the little squares between them appear as the tiles shrink.',
    { pattern: { type: 'square', spacingX: 16, rotation: 0 }, shape: { type: 'octagon' }, mapping: { source: radial('#ffffff', '#27374d', 50, 50, 70), size: size(16.5, { allowOverlap: false }) },
      color: { inks: [{ name: 'Tile', color: '#27374d', channel: 'darkness' }] } }, '#e9eef2'),

  /* ═════ Organic ═════ */
  P('soap-bubbles', 'Soap Bubbles', 'Organic', 'Thin open rings scattered by blue noise, each a different size — bubbles caught on paper.',
    { pattern: { type: 'poisson', spacingX: 22, minDistance: 1 }, shape: { type: 'hollow-circle', strokeWidth: 1.2 }, mapping: { source: noise('#ffffff', '#101c3d', 260, 21), size: size(22, { min: 3 }) },
      color: { inks: [{ name: 'Film', color: '#2b6cff', channel: 'darkness' }] } }, '#f1f7ff'),
  P('river-stones', 'River Stones', 'Organic', 'Smooth stones in warm greys packed on a relaxed lattice, each tilted its own way.',
    { pattern: { type: 'voronoi', spacingX: 22, relax: 4 }, shape: { type: 'pebble', irregularity: 0.45, orientation: 'random' }, mapping: { source: noise('#f0e9dc', '#4a4137', 230, 17), size: size(22) },
      color: { inks: [{ name: 'Stone', color: '#4a4137', channel: 'darkness' }] } }, '#efe9dd'),

  /* ═════ Radial & Flow / Fields ═════ */
  P('sunrise-rays', 'Sunrise Rays', 'Radial & Flow', 'Spokes of dots fanning out of a low sun, thinning and fading toward the corners.',
    { pattern: { type: 'radial', spacingX: 14, arms: 48, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: radial('#f5f1dd', '#c2410c', 50, 88, 90, { softness: 0.6 }), size: size(12, { mode: 'radial' }) },
      color: { inks: [{ name: 'Sun', color: '#c2410c', channel: 'darkness' }] } }, '#fbf3dc'),
  P('current-lines', 'Ocean Currents', 'Radial & Flow', 'Long swaying strokes along a flow field, drawn in two blues that overlap where the current is strongest.',
    { pattern: { type: 'flow-field', spacingX: 11, spacingY: 11, frequency: 2, twist: 0.45 }, shape: { type: 'ellipse', width: 1.9, height: 0.8, orientation: 'pattern' }, mapping: { source: noise('#ffffff', '#0a2a4a', 280, 31), size: size(10) },
      color: { inks: [
        { name: 'Deep', color: '#0a2a4a', channel: 'darkness', blend: 'multiply' },
        { name: 'Surf', color: '#2fb4d8', channel: 'darkness', angle: 90, threshold: 0.2, blend: 'multiply', opacity: 0.8 },
      ] } }, '#eaf6fb'),
  P('heat-haze', 'Heat Haze', 'Fields & Gradients', 'A hex screen shimmering through a turbulence warp, hot orange at the base and cooling to violet above.',
    { pattern: { type: 'hex', spacingX: 11, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: lin('#2a0a4a', '#ff7a1a', 90), size: size(11, { min: 0.5 }) },
      color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'luma' }], gradientInk: ramp('#3b0a6b', '#c026d3', '#ff7a1a', '#ffd166') },
      warp: { enabled: true, follow: true, items: [{ type: 'turbulence', amplitude: 10, scale: 120, octaves: 3, seed: 2 }, { type: 'wave', amplitude: 7, scale: 60, direction: 90 }] } }, '#120520'),

  /* ═════ Animated ═════ */
  P('pulse-grid', 'Pulse Grid', 'Animated', 'A square lattice where a ring of swelling dots travels outward from the centre like a sonar ping.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: radial('#ffffff', '#0b1d33', 50, 50, 70), size: size(13) },
      color: { inks: [{ name: 'Ink', color: '#0b1d33', channel: 'darkness' }] },
      modulation: [{ source: 'radial', target: 'size', amount: 0.6, frequency: 6, speed: 0.5 }] }, '#eef4fa'),
  P('orbit-dots', 'Orbit', 'Animated', 'Concentric rings of dots that slowly turn against each other, each ring a little faster than the last.',
    { pattern: { type: 'concentric', spacingX: 14, spacingY: 14, stagger: 0.5 }, shape: { type: 'circle' }, mapping: { source: radial('#f6f0ff', '#2a0f55', 50, 50, 66), size: size(12) },
      color: { inks: [{ name: 'Ink', color: '#2a0f55', channel: 'darkness' }] },
      animation: { enabled: true, mode: 'continuous', duration: 20, tracks: [{ target: 'rotation', amplitude: 360, frequency: 1 }] } }, '#f6f0ff'),

  /* ═════ Minimal / Experimental ═════ */
  P('pinstripe-dots', 'Pinstripe Dots', 'Minimal', 'Tiny dots in tight vertical pinstripes that fade out toward one side — a tailor\'s cloth.',
    { pattern: { type: 'rect', spacingX: 6, spacingY: 20, uniform: false, rotation: 0 }, shape: { type: 'circle' }, mapping: { source: lin('#14213d', '#14213d'), size: size(3.2, { mode: 'uniform' }) },
      density: { enabled: true, infill: false, zones: [{ zone: { shape: 'linear', x: 50, y: 50, width: 60, height: 60, rotation: 0, feather: 1, falloff: 'smooth' }, blend: 'multiply', multiplier: 0 }] } }, '#f7f7f2'),
  P('scatter-gradient', 'Scatter Gradient', 'Minimal', 'A random scatter of dots whose size follows a soft diagonal — the most relaxed way to show a gradient.',
    { pattern: { type: 'stochastic', spacingX: 10 }, shape: { type: 'circle' }, mapping: { source: lin('#111111', '#ffffff', 35), size: size(9, { min: 0.8 }) } }, '#faf9f5'),
  P('scanline-drift', 'Scanline Drift', 'Experimental', 'A dot screen sheared by a tight wave warp into horizontal scanlines, with cyan and red plates slipped apart like a bad CRT signal.',
    { pattern: { type: 'square', spacingX: 10, rotation: 0 }, shape: { type: 'square' }, mapping: { source: noise('#ffffff', '#111827', 260, 5, { octaves: 3 }), size: size(9) },
      color: { inks: [
        { name: 'Cyan', color: '#00c2ff', channel: 'darkness', regX: -4, blend: 'multiply' },
        { name: 'Red', color: '#ff2d55', channel: 'darkness', regX: 4, blend: 'multiply' },
        { name: 'Black', color: '#0f1115', channel: 'darkness', threshold: 0.35, sizeMul: 0.8 },
      ] },
      warp: { enabled: true, follow: false, items: [{ type: 'wave', amplitude: 26, scale: 18, direction: 90, phase: 40 }] } }, '#f2f2ee'),
];

