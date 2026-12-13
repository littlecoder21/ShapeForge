import { clone, defaultDoc, hid, inksForMode, normalizeDoc, normalizeLayer, PATTERN_TYPES, SHAPE_TYPES } from './defaults';
import { mulberry32 } from './math';
import { UPGRADE_PRESETS } from './presets.upgrade';
import { REFERENCE_PRESETS } from './presets.reference';
import { MORE_PRESETS } from './presets.more';
import { PATTERN_INFO, PATTERN_TYPE_DEFAULTS } from './patterns';
import type { ColorMode, HalftoneDoc, HalftoneLayer, HalftonePreset, InkConfig, PatternType, RampStop, ShapeType, SourceSpec } from './types';

/* ═══════════ Presets ═══════════
 * A preset is plain, partial data: whatever it leaves out comes from the defaults, exactly like an imported JSON file.
 * Applying one goes through the same validator as loading a project, so presets can never produce an invalid document.
 */

const ramp = (...cols: string[]): RampStop[] => cols.map((color, i) => ({ pos: cols.length === 1 ? 0 : i / (cols.length - 1), color }));
const cmykInks = (print = true, over: Partial<InkConfig> = {}): InkConfig[] => inksForMode('cmyk', [], print ? 'print' : 'artistic').map(i => ({ ...i, ...over }));
const noInk = (inks: InkConfig[], name: string): InkConfig[] => inks.map(i => (i.name === name ? { ...i, enabled: false } : i));
const inksOf = (mode: ColorMode, palette: string[], print = false) => inksForMode(mode, palette, print ? 'print' : 'artistic');
const posterRamp = ramp('#00aeef', '#2e3192', '#ec008c', '#ed1c24', '#fff200', '#00a651', '#00aeef');

/** a size block for dots that just touch at full tone */
const size = (max: number, over: Record<string, unknown> = {}) => ({ max, ...over });

export const PRESET_GROUPS = ['Print & Editorial', 'Geometric', 'Organic', 'Radial & Flow', 'Experimental', 'Fields & Gradients', 'Animated', 'Print', 'Minimal', 'Typography', 'Image & SVG Looks'] as const;

type P = HalftonePreset;
const preset = (id: string, name: string, group: (typeof PRESET_GROUPS)[number], blurb: string, layer: Record<string, unknown>, paper?: string): P =>
  ({ id, name, group, blurb, layers: [layer as Partial<HalftoneLayer>], paper: paper ? { enabled: true, color: paper } : undefined });

const lin = (a: string, b: string, angle = 90, extra: Partial<SourceSpec> = {}): Partial<SourceSpec> => {
  const r = (angle * Math.PI) / 180, dx = Math.cos(r) * 50, dy = Math.sin(r) * 50;
  return { kind: 'linear', ax: 50 - dx, ay: 50 - dy, bx: 50 + dx, by: 50 + dy, ramp: ramp(a, b), ...extra };
};

const BASE_PRESETS: P[] = [
  /* ── Print & Editorial ── */
  preset('classic-black', 'Classic Black Halftone', 'Print & Editorial', 'The traditional 45° black screen with area-correct dots.',
    { pattern: { type: 'square', spacingX: 16, rotation: 45 }, mapping: { source: lin('#ffffff', '#0b0b0b', 90, { softness: 0.2 }), size: size(16) } }),
  preset('white-on-black', 'White Dots on Black', 'Print & Editorial', 'A vertical size gradient — dots grow from pin-points to touching.',
    { pattern: { type: 'square', spacingX: 20, rotation: 0 }, mapping: { source: lin('#000000', '#ffffff', 90), size: size(20) }, color: { inks: [{ name: 'White', color: '#ffffff', channel: 'luma' }] } }, '#000000'),
  preset('newsprint', 'Newsprint', 'Print & Editorial', 'Coarse, warm-paper newspaper screen with ink spread and dot gain.',
    { pattern: { type: 'square', spacingX: 11, rotation: 45 }, mapping: { source: { kind: 'radial', cx: 50, cy: 46, radius: 70, ramp: ramp('#1b1814', '#f2ead8'), softness: 0.2 }, size: size(11, { dotGain: 0.25 }) }, shape: { edgeIrregularity: 0.12 }, color: { inks: [{ name: 'Ink', color: '#27221b', channel: 'darkness' }], gain: 0.1, spread: 0.2 } }, '#e9dfc9'),
  preset('cmyk-poster', 'CMYK Poster', 'Print & Editorial', 'Four process inks on screen angles, flowing blobs and a warped lattice.',
    { pattern: { type: 'square', spacingX: 13 }, mapping: { source: { kind: 'noise', scale: 300, octaves: 3, warp: 1.1, contrast: 1.35, ramp: posterRamp, seed: 11 }, size: size(13, { dotGain: 0.1 }) },
      fields: [{ type: 'noise', scale: 260, strength: 0.8, radius: 90, falloff: 'none', speed: 0, targets: { position: 0.9 } }],
      color: { mode: 'cmyk', printMode: 'print', inks: cmykInks(true), misalign: 0.8 } }, '#fbfaf5'),
  preset('cmyk-plaid', 'CMYK Plaid', 'Print & Editorial', 'Diagonal colour blocks separated into four screens — a woven tartan of dots.',
    { pattern: { type: 'square', spacingX: 11 }, mapping: { source: { kind: 'plaid', scale: 90, angle: 45, seed: 4, contrast: 1.2, ramp: ramp('#00aeef', '#ec008c', '#fff200', '#2e3192', '#ed1c24', '#00a651', '#1d1d1b') }, size: size(11) },
      color: { mode: 'cmyk', printMode: 'print', inks: cmykInks(true), misalign: 0.4 } }, '#fffef8'),
  preset('cmy-misregistration', 'CMY Misregistration', 'Print & Editorial', 'Three inks that never quite line up: coloured fringes and ghost dots.',
    { pattern: { type: 'square', spacingX: 22 }, mapping: { source: { kind: 'cellular', scale: 360, contrast: 1.2, ramp: ramp('#00aeef', '#ec008c', '#fff200', '#00aeef') }, size: size(22) },
      color: { mode: 'cmyk', printMode: 'print', inks: noInk(cmykInks(true), 'Black'), misalign: 4, bleed: 0.4 } }, '#fbfaf3'),
  preset('stochastic-stipple', 'Stochastic Stipple', 'Print & Editorial', 'Blue-noise stipple: dense where it is dark, open where it is light — no grid.',
    { pattern: { type: 'stochastic', spacingX: 5, bias: 0.65, rotation: 0 }, mapping: { source: { kind: 'radial', cx: 40, cy: 52, radius: 62, ramp: ramp('#0a0a0a', '#ffffff'), softness: 0.35 }, size: size(4.2, { min: 1.6, mode: 'uniform' }) } }, '#ffffff'),
  preset('cmyk-mandala', 'CMYK Mandala', 'Print & Editorial', 'An eight-lobed star distance map, separated into four ink screens.',
    { pattern: { type: 'square', spacingX: 12 }, mapping: { source: { kind: 'shape', lobes: 8, lobeDepth: 0.5, radius: 44, angle: 22.5, ramp: ramp('#fff200', '#ed1c24', '#ec008c', '#2e3192', '#00aeef', '#ffffff'), softness: 0.2 }, size: size(12) },
      color: { mode: 'cmyk', printMode: 'print', inks: cmykInks(true), misalign: 0.5 } }, '#fbfaf3'),
  preset('cmyk-blobs', 'Radial Ink Blobs', 'Print & Editorial', 'Four soft CMYK blobs bleeding into each other.',
    { pattern: { type: 'square', spacingX: 14 }, mapping: { source: { kind: 'cellular', scale: 330, contrast: 1.5, seed: 21, ramp: ramp('#ec008c', '#ed1c24', '#fff200', '#00aeef', '#2e3192') }, size: size(14) },
      color: { mode: 'cmyk', printMode: 'print', inks: cmykInks(true), bleed: 0.5, misalign: 1 } }, '#fcfbf6'),
  preset('riso-duotone', 'Risograph Duotone', 'Print & Editorial', 'Two spot inks, grainy edges and a slight drift between drums.',
    { pattern: { type: 'square', spacingX: 10 }, mapping: { source: { kind: 'noise', scale: 220, octaves: 4, ramp: ramp('#ffffff', '#202020'), seed: 3 }, tone: { contrast: 0.45 }, size: size(11) }, shape: { edgeIrregularity: 0.2 },
      color: { mode: 'duotone', palette: ['#ff48b0', '#0078bf'], printMode: 'print', inks: [{ name: 'Pink', color: '#ff48b0', channel: 'darkness', angle: 15, blend: 'multiply' }, { name: 'Blue', color: '#0078bf', channel: 'darkness', angle: 75, blend: 'multiply', curve: { kind: 'ease-in' } }], misalign: 1.6 } }, '#f4efe4'),
  preset('ben-day', 'Pop-Art Ben-Day', 'Print & Editorial', 'Big comic-book dots in flat primary colours.',
    { pattern: { type: 'staggered', spacingX: 20, spacingY: 20, rotation: 0 }, mapping: { source: { kind: 'radial', cx: 38, cy: 45, radius: 55, ramp: ramp('#ed1c24', '#ffffff'), softness: 0.3 }, size: size(20) }, color: { inks: [{ name: 'Red', color: '#ed1c24', channel: 'darkness' }] } }, '#ffe14d'),
  preset('rgb-additive', 'RGB Additive', 'Print & Editorial', 'Red, green and blue dots that add up to light on black.',
    { pattern: { type: 'square', spacingX: 16 }, mapping: { source: { kind: 'noise', scale: 260, octaves: 3, ramp: ramp('#0a0a0a', '#ff2a2a', '#2aff6a', '#2a6aff', '#ffffff'), seed: 8 }, size: size(16) }, color: { mode: 'rgb', inks: inksOf('rgb', []), misalign: 1.2 } }, '#000000'),
  preset('engraving', 'Engraved Lines', 'Print & Editorial', 'Banknote-style lines whose thickness follows the tone.',
    { pattern: { type: 'directional', spacingX: 3.2, spacingY: 6, rotation: -20, stagger: 0 }, mapping: { source: { kind: 'radial', cx: 50, cy: 50, radius: 55, ramp: ramp('#101010', '#ffffff') }, size: size(5.6, { allowOverlap: true }) }, shape: { type: 'rectangle', width: 4, height: 0.5, orientation: 'fixed', rotation: -20 } }, '#f1ece0'),

  /* ── Geometric ── */
  preset('diamond-lattice', 'Diamond Lattice', 'Geometric', 'Diamonds on a diamond grid — a woven, harlequin screen.',
    { pattern: { type: 'diamond', spacingX: 20, spacingY: 20, rotation: 0 }, shape: { type: 'diamond' }, mapping: { source: { kind: 'diamond', radius: 60, ramp: ramp('#06223b', '#d6f1ff') }, size: size(20) } }, '#eef6fb'),
  preset('hex-morph', 'Honeycomb Morph', 'Geometric', 'Circles turn into hexagons as the tone deepens.',
    { pattern: { type: 'hex', spacingX: 22, rotation: 0 }, shape: { type: 'circle', morph: { enabled: true, target: 'hexagon', amount: 1, drive: 'tone' } }, mapping: { source: { kind: 'radial', radius: 62, ramp: ramp('#0f172a', '#e0f2fe') }, size: size(22) }, color: { inks: [{ color: '#0f172a' }] } }, '#e0f2fe'),
  preset('star-field', 'Star Field', 'Geometric', 'Five-point stars whose size follows a gradient.',
    { pattern: { type: 'staggered', spacingX: 26, spacingY: 26, rotation: 0 }, shape: { type: 'star', points: 5, innerRatio: 0.42, orientation: 'fixed' }, mapping: { source: lin('#ffffff', '#000000', 60), size: size(26) }, color: { inks: [{ name: 'Starlight', color: '#ffe9a8', channel: 'luma' }] } }, '#0b1026'),
  preset('square-circle', 'Square → Circle Morph', 'Geometric', 'Shape morph driven by tone: solid squares fade into round dots.',
    { pattern: { type: 'square', spacingX: 16, rotation: 0 }, shape: { type: 'circle', morph: { enabled: true, target: 'square', amount: 1, drive: 'tone' } }, mapping: { source: lin('#ffffff', '#000000', 20), size: size(16) } }),
  preset('plus-grid', 'Plus Grid', 'Geometric', 'A technical screen of crosses growing out of nothing.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, shape: { type: 'plus' }, mapping: { source: lin('#ffffff', '#101828', 135), size: size(14) }, color: { inks: [{ color: '#101828' }] } }, '#f3f4f6'),
  preset('triangle-mosaic', 'Triangle Mosaic', 'Geometric', 'Triangles alternating on an isometric lattice.',
    { pattern: { type: 'isometric', spacingX: 24, rotation: 0 }, shape: { type: 'triangle', orientation: 'random', rotation: 0 }, mapping: { source: { kind: 'noise', scale: 200, ramp: ramp('#14213d', '#fca311') }, size: size(24) }, color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'darkness' }], gradientInk: ramp('#14213d', '#e63946', '#fca311') } }, '#fff7e6'),
  preset('rounded-tiles', 'Rounded Tiles', 'Geometric', 'Soft rounded squares that kiss at full tone.',
    { pattern: { type: 'square', spacingX: 18, rotation: 0 }, shape: { type: 'rounded-square', cornerRadius: 0.6 }, mapping: { source: lin('#f8fafc', '#1e3a8a', 90), size: size(18) } }, '#f8fafc'),
  preset('hollow-rings', 'Hollow Rings', 'Geometric', 'Ring-shaped dots on a stagger — open centres keep the paper alive.',
    { pattern: { type: 'staggered', spacingX: 20, spacingY: 20, rotation: 0 }, shape: { type: 'ring', hollow: 1, innerScale: 0.55 }, mapping: { source: { kind: 'radial', radius: 60, ramp: ramp('#0a0a0a', '#ffffff') }, size: size(20) } }, '#f6f3ea'),

  /* ── Organic ── */
  preset('blob-field', 'Blob Field', 'Organic', 'Irregular blobs with seeded variation per dot — no two alike.',
    { pattern: { type: 'staggered', spacingX: 20, spacingY: 20, rotation: 0, jitter: 0.18 }, shape: { type: 'blob', irregularity: 0.55, smoothness: 0.6 }, mapping: { source: { kind: 'noise', scale: 240, ramp: ramp('#0b2e2a', '#f4ffe9'), seed: 5 }, size: size(20, { variation: 0.15 }) }, color: { inks: [{ color: '#0b2e2a' }] } }, '#f4ffe9'),
  preset('pebbles', 'Pebble Beach', 'Organic', 'Smooth pebbles scattered by blue noise, tilted randomly.',
    { pattern: { type: 'voronoi', spacingX: 20, relax: 3 }, shape: { type: 'pebble', irregularity: 0.6, orientation: 'random' }, mapping: { source: { kind: 'radial', radius: 62, ramp: ramp('#3b342d', '#eee7da') }, size: size(20) } }, '#eee7da'),
  preset('liquid-drops', 'Liquid Drops', 'Organic', 'Dripping, stretched droplets — a wave deformation pulls every dot sideways.',
    { pattern: { type: 'staggered', spacingX: 18, spacingY: 18, rotation: 0 }, shape: { type: 'liquid', irregularity: 0.5, deform: [{ type: 'wave', amount: 0.6, frequency: 2, spatial: 'noise' }, { type: 'taper', amount: 0.5, direction: 90 }] }, mapping: { source: lin('#ffffff', '#0c3b66', 100), size: size(18) } }, '#e6f2fb'),
  preset('voronoi-cells', 'Voronoi Cells', 'Organic', 'Relaxed random cells with rounded polygons.',
    { pattern: { type: 'voronoi', spacingX: 18, relax: 4 }, shape: { type: 'organic-polygon', sides: 6, irregularity: 0.4 }, mapping: { source: { kind: 'cellular', scale: 260, ramp: ramp('#5b1a18', '#fbe9d0') }, size: size(18) } }, '#fbe9d0'),
  preset('organic-stipple', 'Organic Stipple', 'Organic', 'Noise decides where the dots crowd; size follows the tone.',
    { pattern: { type: 'organic-cluster', spacingX: 7, frequency: 3, amplitude: 70, rotation: 0 }, mapping: { source: { kind: 'noise', scale: 160, ramp: ramp('#111111', '#ffffff'), seed: 9 }, size: size(6, { min: 1, mode: 'uniform' }) } }, '#f4f1ea'),
  preset('wobbly-dots', 'Wobbly Dots', 'Organic', 'Hand-drawn feel: edge roughness and smooth irregularity on every dot.',
    { pattern: { type: 'staggered', spacingX: 14, spacingY: 14, rotation: 0, jitter: 0.25 }, shape: { type: 'circle', edgeIrregularity: 0.35, deform: [{ type: 'irregular', amount: 0.5 }, { type: 'roughness', amount: 0.35 }] }, mapping: { source: lin('#ffffff', '#222222', 35), size: size(14, { variation: 0.2 }) } }, '#f7f3e8'),

  /* ── Radial & Flow ── */
  preset('radial-burst', 'Radial Burst', 'Radial & Flow', 'Spokes of dots whose size grows outward.',
    { pattern: { type: 'radial', spacingX: 18, arms: 36, rotation: 0 }, mapping: { source: { kind: 'radial', radius: 70, ramp: ramp('#ffffff', '#111111') }, size: size(14, { mode: 'radial' }) } }, '#fff8e6'),
  preset('concentric-rings', 'Concentric Rings', 'Radial & Flow', 'Evenly spaced rings of dots with a tonal pulse.',
    { pattern: { type: 'concentric', spacingX: 16, spacingY: 15, stagger: 0.5 }, mapping: { source: { kind: 'radial', radius: 70, ramp: ramp('#eaf2ff', '#0b1b3a') }, tone: { contrast: 0.2 }, size: size(15) }, modulation: [{ source: 'radial', target: 'size', amount: 0.9, frequency: 16, speed: 0 }], color: { inks: [{ color: '#0b1b3a' }] } }, '#eaf2ff'),
  preset('spiral-galaxy', 'Spiral Galaxy', 'Radial & Flow', 'Twin spiral arms; dots swell toward the core.',
    { pattern: { type: 'spiral', spacingX: 20, spacingY: 9, arms: 3, rotation: 0 }, mapping: { source: { kind: 'radial', radius: 64, ramp: ramp('#ffffff', '#04030f') }, size: size(9, { min: 0.6 }) }, color: { inks: [{ color: '#e8e1ff', channel: 'luma' }] } }, '#04030f'),
  preset('vortex-swirl', 'Vortex', 'Radial & Flow', 'Logarithmic arms tightening toward the eye, with a swirling field.',
    { pattern: { type: 'vortex', spacingX: 15, spacingY: 11, arms: 16, twist: 0.8 }, mapping: { source: { kind: 'radial', radius: 62, ramp: ramp('#ffffff', '#071a35') }, size: size(11) }, color: { inks: [{ color: '#071a35' }] } }, '#e8f3ff'),
  preset('wave-lines', 'Wave Lines', 'Radial & Flow', 'Rippling rows of elongated dots — a topographic print.',
    { pattern: { type: 'wave', spacingX: 6, spacingY: 12, frequency: 3, amplitude: 9, twist: 0.06, rotation: 0 }, shape: { type: 'ellipse', width: 1.8, height: 1, orientation: 'pattern' }, mapping: { source: lin('#ffffff', '#101010', 70), size: size(9) } }, '#f2efe6'),
  preset('flow-streams', 'Flow Streams', 'Radial & Flow', 'Dots strung along curl-noise streamlines, stretched in the flow direction.',
    { pattern: { type: 'flow-field', spacingX: 9, spacingY: 9, frequency: 2.4, twist: 0.5 }, shape: { type: 'ellipse', width: 1.6, height: 1, orientation: 'pattern' }, mapping: { source: { kind: 'noise', scale: 260, ramp: ramp('#0a1f1c', '#e3fff1') }, size: size(9) } }, '#e3fff1'),
  preset('noise-flow-ink', 'Noise Flow', 'Radial & Flow', 'Steered streamlines, two inks at different angles.',
    { pattern: { type: 'noise-flow', spacingX: 10, spacingY: 8, frequency: 3, twist: 0.6 }, mapping: { source: { kind: 'noise', scale: 300, ramp: ramp('#ffffff', '#202020'), seed: 6 }, size: size(8) }, color: { mode: 'duotone', inks: inksOf('duotone', ['#1d4ed8', '#e11d48'], true) } }, '#f6f1e7'),

  /* ── Experimental ── */
  preset('moire-interference', 'Moiré Interference', 'Experimental', 'Dots survive only where two ring systems line up — pure interference.',
    { pattern: { type: 'interference', spacingX: 7, frequency: 3, dualAngle: 40, curvature: 0.1 }, mapping: { source: lin('#ffffff', '#111111', 90, { softness: 0.4 }), size: size(6, { mode: 'uniform' }) } }, '#f4f1ea'),
  preset('kaleidoscope', 'Kaleidoscope', 'Experimental', 'Random scatter mirrored into eight identical sectors.',
    { pattern: { type: 'kaleidoscope', spacingX: 14, symmetry: 8 }, shape: { type: 'diamond', orientation: 'radial' }, mapping: { source: { kind: 'radial', radius: 64, ramp: ramp('#ffffff', '#3a0ca3') }, size: size(14) }, color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'darkness' }], gradientInk: ramp('#7209b7', '#f72585', '#4cc9f0') } }, '#0d0221'),
  preset('fractal-carpet', 'Fractal Carpet', 'Experimental', 'A Sierpiński carpet made of dots.',
    { pattern: { type: 'fractal', spacingX: 12, iterations: 3, rotation: 0 }, shape: { type: 'square' }, mapping: { source: lin('#ffffff', '#101010', 90), size: size(12, { mode: 'uniform', manual: 1 }) } }, '#efeadf'),
  preset('dual-grid-moire', 'Dual-Grid Moiré', 'Experimental', 'Two screens at different angles and scales laid over each other.',
    { pattern: { type: 'dual-grid', spacingX: 9, rotation: 15, dualAngle: 30, dualScale: 1.4 }, mapping: { source: { kind: 'radial', radius: 70, ramp: ramp('#ffffff', '#101010') }, size: size(8) } }, '#f4f1ea'),
  preset('hybrid-noise', 'Hybrid Hex / Rings', 'Experimental', 'Hexagonal lattice and concentric rings blended through a noise mask.',
    { pattern: { type: 'hybrid', spacingX: 14, hybridA: 'hex', hybridB: 'concentric', hybridMix: 0.5 }, mapping: { source: { kind: 'noise', scale: 280, ramp: ramp('#ffffff', '#08305a') }, size: size(13) }, color: { inks: [{ color: '#08305a' }] } }, '#fdf6e3'),
  preset('nested-rosettes', 'Nested Rosettes', 'Experimental', 'A grid of tiny concentric rosettes.',
    { pattern: { type: 'nested', spacingX: 30, iterations: 3, rotation: 0 }, mapping: { source: { kind: 'diamond', radius: 70, ramp: ramp('#ffffff', '#171717') }, size: size(7) } }, '#f1ede2'),
  preset('multi-axis', 'Multi-axis Lattice', 'Experimental', 'Three line lattices at 60° — a hidden triangular weave.',
    { pattern: { type: 'multi-axis', spacingX: 10, spacingY: 10, axes: 3 }, mapping: { source: { kind: 'noise', scale: 240, ramp: ramp('#ffffff', '#0e1a40') }, size: size(8) }, color: { inks: [{ color: '#0e1a40' }] } }, '#f6f4ee'),

  /* ── Fields & Gradients ── */
  preset('gradient-sphere', 'Gradient Sphere', 'Fields & Gradients', 'A radial tone plus a swirl field turn the dots into a lit sphere.',
    { pattern: { type: 'hex', spacingX: 14, rotation: 0 }, mapping: { source: { kind: 'radial', cx: 40, cy: 38, radius: 52, ramp: ramp('#ffffff', '#150a3a'), softness: 0.2 }, size: size(14) },
      fields: [{ type: 'vortex', x: 50, y: 50, radius: 40, strength: 0.4, speed: 0, targets: { position: 0.5 } }], color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'darkness' }], gradientInk: ramp('#3a0ca3', '#f72585', '#ffb703') } }, '#0b0620'),
  preset('lens-warp', 'Lens Warp', 'Fields & Gradients', 'A radial field swells and pushes dots like a magnifying lens.',
    { pattern: { type: 'square', spacingX: 16, rotation: 0 }, mapping: { source: lin('#ffffff', '#111111', 90), size: size(14) },
      fields: [{ type: 'radial', x: 50, y: 50, radius: 38, strength: 0.9, falloff: 'smooth', speed: 0, targets: { size: 1.2, position: 0.08 } }] }, '#f3f0e8'),
  preset('ripple-pond', 'Ripple Pond', 'Fields & Gradients', 'A ripple field pulses size and rotation outward from the centre.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, shape: { type: 'square', orientation: 'fixed' }, mapping: { source: { kind: 'constant', value: 0.55, ramp: ramp('#0a0a0a', '#ffffff') }, size: size(13, { mode: 'uniform' }) },
      fields: [{ type: 'ripple', x: 50, y: 50, radius: 60, frequency: 5, strength: 0.7, falloff: 'smooth', speed: 0, targets: { size: 0.9, rotation: 0.6 } }] }, '#eef1f6'),
  preset('aurora-gradient', 'Aurora Gradient Ink', 'Fields & Gradients', 'Dots take their colour from a gradient ink that follows the tone.',
    { pattern: { type: 'staggered', spacingX: 13, spacingY: 13, rotation: 0 }, mapping: { source: { kind: 'noise', scale: 280, warp: 0.8, ramp: ramp('#000000', '#ffffff'), seed: 12 }, size: size(13) }, color: { mode: 'gradient-ink', inks: [{ name: 'Gradient ink', colorFrom: 'gradient', channel: 'luma' }], gradientInk: ramp('#0b132b', '#1c7c7d', '#5bc0be', '#c8f7dc') } }, '#050a18'),
  preset('depth-pulse', 'Vector Push', 'Fields & Gradients', 'A directional field shoves dots sideways and a noise field bends the grid.',
    { pattern: { type: 'square', spacingX: 14, rotation: 0 }, mapping: { source: lin('#ffffff', '#12161f', 90), size: size(14) },
      fields: [{ type: 'directional', x: 50, y: 50, radius: 80, direction: 20, strength: 0.6, falloff: 'smooth', speed: 0, targets: { position: 0.7 } }, { type: 'noise', scale: 200, strength: 0.5, falloff: 'none', speed: 0, targets: { position: 0.5, deformation: 0.4 } }] }, '#eceff4'),

  /* ── Animated ── */
  preset('breathing-dots', 'Breathing Dots', 'Animated', 'Every dot swells and shrinks with a travelling wave. Deterministic: same time, same picture.',
    { pattern: { type: 'hex', spacingX: 16, rotation: 0 }, mapping: { source: lin('#ffffff', '#101010', 90), size: size(16) },
      modulation: [{ source: 'sine', target: 'size', amount: 0.45, frequency: 2, speed: 0.35, direction: 30 }] }, '#f4f1ea'),
  preset('rotating-moire', 'Rotating Moiré', 'Animated', 'Two screens, one slowly rotating.',
    { pattern: { type: 'dual-grid', spacingX: 9, rotation: 10, dualAngle: 20, dualScale: 1.2 }, mapping: { source: { kind: 'radial', radius: 70, ramp: ramp('#ffffff', '#101010') }, size: size(8) },
      animation: { enabled: true, mode: 'continuous', duration: 24, tracks: [{ target: 'rotation', amplitude: 360, frequency: 1 }] } }, '#f4f1ea'),
  preset('registration-drift', 'Registration Drift', 'Animated', 'CMYK plates slide in and out of register.',
    { pattern: { type: 'square', spacingX: 12 }, mapping: { source: { kind: 'noise', scale: 300, warp: 0.8, contrast: 1.3, ramp: posterRamp, seed: 14 }, size: size(12) }, color: { mode: 'cmyk', printMode: 'print', inks: cmykInks(true) },
      animation: { enabled: true, mode: 'oscillate', duration: 6, tracks: [{ target: 'registration', amplitude: 6, frequency: 1, sync: false }] } }, '#fbfaf5'),
  preset('flowing-wave', 'Flowing Wave', 'Animated', 'A wave pattern whose crests travel across the canvas.',
    { pattern: { type: 'wave', spacingX: 7, spacingY: 12, frequency: 2.5, amplitude: 9, twist: 0.05, rotation: 0 }, shape: { type: 'ellipse', width: 1.6, orientation: 'pattern' }, mapping: { source: lin('#ffffff', '#0a1a33', 80), size: size(9) }, color: { inks: [{ color: '#0a1a33' }] },
      animation: { enabled: true, mode: 'continuous', duration: 8, tracks: [{ target: 'wave', amplitude: 360, frequency: 1 }] } }, '#eaf3ff'),
];

/** the original presets first (their order and content are frozen — a golden test pins them), then the techniques added by the upgrade, then the source-independent image / SVG looks */
export const HALFTONE_PRESETS: P[] = [...BASE_PRESETS, ...UPGRADE_PRESETS, ...REFERENCE_PRESETS, ...MORE_PRESETS];

/* ───────────── applying presets ───────────── */

export const presetById = (id: string) => HALFTONE_PRESETS.find(p => p.id === id);

/** A preset as a validated document with fresh ids. */
export function docFromPreset(p: HalftonePreset, base?: Partial<HalftoneDoc>): HalftoneDoc {
  const doc = normalizeDoc({ ...defaultDoc(), ...base, layers: clone(p.layers), paper: p.paper ?? base?.paper ?? { enabled: true, color: '#f7f4ec' } });
  doc.layers.forEach((l, i) => { l.id = hid('hl'); l.name = p.layers.length > 1 ? `${p.name} ${i + 1}` : p.name; });
  doc.selected = doc.layers[0].id;
  return doc;
}

/** a source that holds the user's own picture or SVG */
export const hasFileData = (s: SourceSpec) => (s.kind === 'image' || s.kind === 'svg') && !!s.imageData;
const isFileKind = (s: SourceSpec) => s.kind === 'image' || s.kind === 'svg';
/** a source that is a picture / SVG slot without a file in it (what a saved look carries) */
const isEmptyFileSlot = (s: SourceSpec) => isFileKind(s) && !s.imageData;

/** A look replaces a look, never the subject it is applied to. The picture or SVG a layer is built from — with its crop, rotation, processing and
 *  SVG options — is put back onto `next` (main source; a file mask unless the look brings its own; per-ink file sources into the empty file slots of the
 *  inks at the same position). A look that carries no file of its own (every look saved by the Source-aware panel) works on whichever source the layer
 *  has, image or SVG. */
export function carrySubject(next: HalftoneLayer, current: HalftoneLayer): HalftoneLayer {
  let mapping = next.mapping;
  if (hasFileData(current.mapping.source) || isEmptyFileSlot(mapping.source)) mapping = { ...mapping, source: clone(current.mapping.source) };
  // a file mask stays unless the look brings a mask of its own with its own content
  if (hasFileData(current.mapping.mask.source) && (!mapping.mask.enabled || isEmptyFileSlot(mapping.mask.source))) mapping = { ...mapping, mask: { ...mapping.mask, source: clone(current.mapping.mask.source) } };
  const inks = next.color.inks.map((ink, i) => { const old = current.color.inks[i]; return old?.source && hasFileData(old.source) && ink.source && isEmptyFileSlot(ink.source) ? { ...ink, source: clone(old.source) } : ink; });
  return { ...next, mapping, color: { ...next.color, inks } };
}

/** Replace one layer's settings with the first layer of a preset, keeping the layer's identity (id, name, visibility, lock) and its subject (see carrySubject). */
export function applyPresetToLayer(layer: HalftoneLayer, p: HalftonePreset): HalftoneLayer {
  const fresh = carrySubject(normalizeLayer(clone(p.layers[0])), layer);
  return { ...fresh, id: layer.id, name: layer.name, visible: layer.visible, locked: layer.locked, solo: layer.solo, group: layer.group, opacity: layer.opacity, blend: layer.blend };
}

/** A copy of a layer that is safe to keep as a reusable preset: pictures and SVG text are dropped (they would bloat browser storage and tie the preset
 *  to one subject), everything that describes the look — including the processing recipe of the source — is kept. */
export function layerForPreset(layer: HalftoneLayer): HalftoneLayer {
  const strip = (s: SourceSpec): SourceSpec => (isFileKind(s) ? { ...clone(s), imageData: '', meta: undefined } : clone(s));
  const copy = clone(layer);
  copy.mapping = { ...copy.mapping, source: strip(layer.mapping.source), mask: { ...copy.mapping.mask, source: strip(layer.mapping.mask.source) } };
  copy.color = { ...copy.color, inks: copy.color.inks.map((ink, i) => (layer.color.inks[i]?.source ? { ...ink, source: strip(layer.color.inks[i].source!) } : ink)) };
  return copy;
}

/* ───────────── legacy migration ───────────── */

/** Map the old single-screen halftone builder's settings onto a Halftone Studio layer. */
export function fromLegacyConfig(c: Record<string, unknown>): Partial<HalftoneLayer> {
  const n = (k: string, d: number) => (typeof c[k] === 'number' ? (c[k] as number) : d);
  const palette = Array.isArray(c.palette) ? (c.palette as string[]) : ['#172554', '#e11d48', '#f8fafc'];
  const spacing = n('spacing', 16), dot = n('dotSize', 9), angle = n('angle', 22), density = n('density', 70), sep = n('channelSeparation', 0), contrast = n('contrast', 82), tone = n('tone', 0);
  const shapeMap: Record<string, ShapeType> = { 'dots-1': 'circle', 'dots-10': 'ellipse', 'dots-6': 'circle', 'geometric-9': 'square' };
  const type = shapeMap[String(c.dotShape)] ?? 'circle';
  const ink = palette[0] ?? '#172554', paper = palette[palette.length - 1] ?? '#f8fafc';
  const inks: Partial<InkConfig>[] = [{ name: 'Screen 1', color: ink, channel: 'darkness', angle: 0 }];
  if (sep > 0) { inks.push({ name: 'Screen 2', color: palette[1] ?? ink, channel: 'darkness', angle: 60, blend: 'multiply', offsetX: sep * 0.2 }, { name: 'Screen 3', color: palette[2] ?? ink, channel: 'darkness', angle: -15, blend: 'multiply', offsetY: sep * 0.2 }); }
  return {
    name: 'Halftone', pattern: { type: 'square', spacingX: spacing, spacingY: spacing, rotation: angle, density: Math.max(0.05, density / 100) } as HalftoneLayer['pattern'],
    shape: { type } as HalftoneLayer['shape'],
    mapping: {
      source: { kind: 'linear', ax: 50, ay: 0, bx: 50, by: 100, ramp: ramp(paper, ink) } as SourceSpec,
      tone: { contrast: Math.max(-1, Math.min(1, (contrast - 82) / 100)) } as HalftoneLayer['mapping']['tone'],
      size: { max: Math.max(2, dot * 1.6), allowOverlap: false, curve: tone > 0 ? { kind: 'ease-out' } : { kind: 'linear' } } as HalftoneLayer['mapping']['size'],
    } as HalftoneLayer['mapping'],
    color: { inks: inks as InkConfig[], printMode: sep > 0 ? 'print' : 'artistic' } as HalftoneLayer['color'],
  };
}
export const LEGACY_PAPER = (c: Record<string, unknown>): string => (Array.isArray(c.palette) && c.palette.length ? String(c.palette[c.palette.length - 1]) : '#f5f2e9');

/* ───────────── randomize ───────────── */

interface Recipe { patterns: PatternType[]; shapes: ShapeType[]; spacing: [number, number]; sources: SourceSpec['kind'][]; modes: ColorMode[]; deform: boolean }
const RECIPES: Recipe[] = [
  { patterns: ['square', 'staggered', 'hex', 'diamond'], shapes: ['circle', 'circle', 'square', 'diamond', 'ellipse'], spacing: [9, 22], sources: ['linear', 'radial', 'noise'], modes: ['mono', 'cmyk', 'duotone', 'single'], deform: false },
  { patterns: ['hex', 'isometric', 'diamond', 'rotated'], shapes: ['hexagon', 'triangle', 'star', 'octagon', 'rounded-square', 'plus'], spacing: [14, 30], sources: ['radial', 'diamond', 'noise'], modes: ['single', 'duotone', 'gradient-ink'], deform: false },
  { patterns: ['voronoi', 'stochastic', 'organic-cluster', 'clustered', 'cellular'], shapes: ['blob', 'pebble', 'soft-irregular', 'circle'], spacing: [6, 20], sources: ['noise', 'cellular', 'radial'], modes: ['mono', 'single', 'tritone'], deform: true },
  { patterns: ['radial', 'concentric', 'spiral', 'vortex', 'wave', 'flow-field', 'noise-flow', 'circular-flow'], shapes: ['circle', 'ellipse', 'diamond', 'rectangle'], spacing: [8, 20], sources: ['radial', 'linear', 'noise'], modes: ['mono', 'duotone', 'gradient-ink'], deform: false },
  { patterns: ['interference', 'dual-grid', 'kaleidoscope', 'symmetry', 'multi-axis', 'hybrid', 'nested', 'fractal'], shapes: ['circle', 'diamond', 'square', 'star'], spacing: [7, 18], sources: ['radial', 'noise', 'linear'], modes: ['mono', 'duotone', 'cmyk'], deform: false },
  { patterns: ['square', 'hex', 'staggered'], shapes: ['circle', 'square'], spacing: [10, 22], sources: ['noise', 'cellular', 'shape'], modes: ['cmyk', 'cmyk', 'rgb'], deform: true },
];
const PALETTES = [['#0f172a', '#e11d48', '#f59e0b'], ['#14213d', '#fca311', '#e5e5e5'], ['#1b4332', '#74c69d', '#d8f3dc'], ['#3a0ca3', '#f72585', '#4cc9f0'], ['#264653', '#2a9d8f', '#e9c46a'], ['#03045e', '#0077b6', '#90e0ef']];

/** A coherent random layer: a style recipe is chosen first, then everything is varied inside the recipe's sane ranges. Same seed → same result. */
export function randomizeLayer(seed: number, keep?: Partial<Pick<HalftoneLayer, 'id' | 'name'>>): HalftoneLayer {
  const rnd = mulberry32(seed * 7919 + 13), pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)], range = (a: number, b: number) => a + (b - a) * rnd();
  const r = pick(RECIPES), type = pick(r.patterns), spacing = Math.round(range(r.spacing[0], r.spacing[1])), pal = pick(PALETTES), mode = pick(r.modes), shape = pick(r.shapes);
  const kind = pick(r.sources), dark = rnd() < 0.2, print = mode === 'cmyk' || mode === 'duotone';
  const defaults = PATTERN_TYPE_DEFAULTS[type] ?? {};
  const info = PATTERN_INFO[type];
  const source: Partial<SourceSpec> = { kind, seed: Math.floor(rnd() * 9999), scale: Math.round(range(140, 340)), radius: Math.round(range(45, 75)), warp: rnd() < 0.4 ? range(0.4, 1.2) : 0, angle: Math.round(range(0, 180)),
    cx: Math.round(range(35, 65)), cy: Math.round(range(35, 65)), lobes: pick([5, 6, 8, 10]), lobeDepth: range(0.25, 0.55), contrast: range(1, 1.5),
    ramp: mode === 'cmyk' || mode === 'rgb' ? posterRamp : ramp(dark ? '#000000' : '#ffffff', dark ? '#ffffff' : '#0b0b0b') };
  const layer = normalizeLayer({
    ...keep, seed: Math.floor(rnd() * 9999),
    pattern: { ...defaults, type, spacingX: spacing, spacingY: Math.round(spacing * (info.params.includes('spacingY') ? range(0.8, 1) : 1)), rotation: defaults.rotation ?? pick([0, 15, 30, 45]), jitter: rnd() < 0.25 ? range(0.05, 0.25) : 0, seed: Math.floor(rnd() * 9999) },
    shape: { type: shape, orientation: pick(['fixed', 'fixed', 'pattern', 'radial', 'random'] as const), irregularity: range(0.2, 0.6),
      morph: rnd() < 0.3 ? { enabled: true, target: pick(SHAPE_TYPES.filter(s => ['square', 'circle', 'diamond', 'hexagon', 'star'].includes(s))), amount: range(0.6, 1), drive: pick(['tone', 'radial', 'random'] as const) } : { enabled: false },
      deform: r.deform ? [{ type: pick(['organic', 'wave', 'irregular', 'stretch'] as const), amount: range(0.25, 0.6), spatial: pick(['none', 'noise', 'radial'] as const) }] : [] },
    mapping: { source, size: { max: spacing * (type === 'stochastic' ? 0.7 : 1), min: type === 'stochastic' ? 1 : 0, mode: 'tone', variation: rnd() < 0.3 ? range(0.05, 0.25) : 0 } },
    fields: rnd() < 0.4 ? [{ type: pick(['radial', 'noise', 'vortex', 'wave', 'ripple'] as const), x: Math.round(range(30, 70)), y: Math.round(range(30, 70)), radius: Math.round(range(30, 60)), strength: range(0.35, 0.8), speed: 0, targets: { size: rnd() < 0.5 ? range(0.3, 0.8) : 0, position: rnd() < 0.5 ? range(0.2, 0.6) : 0, rotation: rnd() < 0.2 ? 0.5 : 0 } }] : [],
    color: { mode, palette: pal, printMode: print ? 'print' : 'artistic', misalign: print && rnd() < 0.5 ? range(0.4, 2) : 0, inks: mode === 'mono' || mode === 'single' ? [{ name: 'Ink', color: pal[0], channel: 'darkness' }] : inksOf(mode, pal, print), gradientInk: ramp(pal[0], pal[1], pal[2]) },
  });
  return layer;
}
export const randomPaper = (seed: number) => { const rnd = mulberry32(seed * 31 + 5); return ['#f7f4ec', '#fbfaf5', '#eef1f6', '#fff7e6', '#0b0b0b', '#101828'][Math.floor(rnd() * 6)]; };

/* ───────────── JSON import / export ───────────── */

export interface HalftoneFile { kind: 'shapeforge.halftone'; version: number; name?: string; doc?: HalftoneDoc; layer?: HalftoneLayer }
export const exportDocJson = (doc: HalftoneDoc, name = 'Halftone'): string => JSON.stringify({ kind: 'shapeforge.halftone', version: doc.version, name, doc } satisfies HalftoneFile, null, 2);
export const exportLayerJson = (layer: HalftoneLayer): string => JSON.stringify({ kind: 'shapeforge.halftone', version: 2, name: layer.name, layer } satisfies HalftoneFile, null, 2);

/** Parse an exported file (or any halftone-shaped JSON). Returns null when the text is not usable. */
export function importHalftoneJson(text: string): { doc?: HalftoneDoc; layer?: HalftoneLayer; name: string } | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  if (f.doc && typeof f.doc === 'object') return { doc: normalizeDoc(f.doc), name: typeof f.name === 'string' ? f.name : 'Imported' };
  if (f.layer && typeof f.layer === 'object') { const l = normalizeLayer(f.layer); l.id = hid('hl'); return { layer: l, name: typeof f.name === 'string' ? f.name : l.name }; }
  if (Array.isArray(f.layers)) return { doc: normalizeDoc(f), name: 'Imported' };
  if (f.pattern || f.mapping || f.color) { const l = normalizeLayer(f); l.id = hid('hl'); return { layer: l, name: l.name }; }
  return null;
}

export { PATTERN_TYPES };
