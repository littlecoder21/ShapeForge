import type { HalftoneLayer, HalftonePreset } from './types';

/* ═══════════ Image & SVG looks ═══════════
 * Presets for the print looks people actually make from a picture or a logo. They are SOURCE-INDEPENDENT: every one of them works on
 * whichever source the layer has — a photo, a transparent PNG, an SVG or a procedural gradient — because they only describe how tone
 * becomes dots (pattern, shape, size, inks, warp, density). Applying one keeps the layer's picture / SVG with its crop and processing.
 * Sizes are in "cell" units wherever the look depends on dots touching or merging, so changing the spacing keeps the look.
 */

const P = (id: string, name: string, blurb: string, layer: Record<string, unknown>, paper?: string): HalftonePreset =>
  ({ id, name, group: 'Image & SVG Looks', blurb, layers: [layer as Partial<HalftoneLayer>], paper: paper ? { enabled: true, color: paper } : undefined });

export const REFERENCE_PRESETS: HalftonePreset[] = [
  P('img-poster-dots', 'Poster Dots on Black', 'Big white dots on black that merge in the highlights and leave small black squares between them — a screen-printed poster.',
    { pattern: { type: 'square', spacingX: 16, spacingY: 16, rotation: 45 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.12 }, size: { unit: 'cell', min: 0, max: 1.46, areaPreserving: true, allowOverlap: true } },
      color: { inks: [{ name: 'White', color: '#f5f2ea', channel: 'luma' }] } }, '#09090a'),

  P('img-coarse-newsprint', 'Coarse Newsprint Photo', 'A big, uneven newspaper screen on grey stock: blobby dots, ink spread and heavy dot gain, like a photograph of a printed page.',
    { pattern: { type: 'square', spacingX: 10, spacingY: 10, rotation: 45, jitter: 0.05 },
      shape: { type: 'circle', edgeIrregularity: 0.5, irregularity: 0.4 },
      mapping: { tone: { contrast: 0.22, gamma: 1.08 }, size: { unit: 'cell', max: 1.3, allowOverlap: true, areaPreserving: true, dotGain: 0.3, variation: 0.14 } },
      color: { inks: [{ name: 'Ink', color: '#1b1917', channel: 'darkness', opacity: 0.93 }], spread: 0.3, gain: 0.25, bleed: 0.3, printMode: 'print' } }, '#cdc9c1'),

  P('img-wave-lines', 'Wave Line Portrait', 'The picture drawn as flowing parallel lines: the lines ripple, bend where the image changes, and swell where it is dark.',
    { pattern: { type: 'directional', spacingX: 1.7, spacingY: 12, uniform: false, rotation: 0, stagger: 0 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.08 }, size: { unit: 'px', min: 1.8, max: 11.2, allowOverlap: true, areaPreserving: false },
        routes: [{ id: 'r-bend', enabled: true, source: 'tone', target: 'position', amount: 1.7, offset: 0, invert: false, scale: 200, angle: 90, curve: { kind: 'linear', x1: 0.25, y1: 0.1, x2: 0.75, y2: 0.9, steps: 5, threshold: 0.5, invert: false } }] },
      warp: { enabled: true, follow: true, items: [{ type: 'wave', amplitude: 20, scale: 250, direction: 6 }, { type: 'wave', amplitude: 11, scale: 150, direction: 34, phase: 0.3 }, { type: 'turbulence', amplitude: 7, scale: 150, octaves: 2, seed: 4 }] },
      advanced: { maxElements: 140000 },
      color: { inks: [{ name: 'Ink', color: '#0b0b0c', channel: 'darkness' }] } }, '#f7f7f4'),

  P('img-pop-knockout', 'Pop Knock-out', 'A flat red-to-orange silhouette where the lights are knocked out as pale diamonds — a risograph pop poster.',
    { pattern: { type: 'square', spacingX: 10, spacingY: 10, rotation: 45 }, shape: { type: 'diamond' },
      mapping: { tone: { contrast: 0.2 }, size: { unit: 'cell', max: 1.5, allowOverlap: true, areaPreserving: true }, routes: [{ id: 'r-hue', enabled: true, source: 'linear', target: 'color', amount: 0.16, offset: 0, invert: false, scale: 200, angle: 0, curve: { kind: 'linear', x1: 0.25, y1: 0.1, x2: 0.75, y2: 0.9, steps: 5, threshold: 0.5, invert: false } }] },
      color: { inks: [
        { name: 'Red', color: '#e8142b', channel: 'darkness', angle: 0, blend: 'normal' },
        { name: 'Knock-out', color: '#fdeccf', channel: 'luma', angle: 0, spacing: 1, sizeMul: 0.62, threshold: 0.55, blend: 'normal' },
      ] } }, '#f9c3ec'),

  P('img-ghost-screen', 'Ghost Screen', 'A fine checker screen with two offset ghost copies, like a misregistered print of a silhouette.',
    { pattern: { type: 'square', spacingX: 6, spacingY: 6, rotation: 45 }, shape: { type: 'square', orientation: 'fixed', rotation: 45 },
      mapping: { tone: { contrast: 0.15 }, size: { unit: 'cell', max: 1.0, allowOverlap: false, areaPreserving: true } },
      advanced: { maxElements: 90000 },
      color: { inks: [
        { name: 'Ghost 1', color: '#7a1442', channel: 'darkness', opacity: 0.5, regX: -16, regY: -3, blend: 'multiply' },
        { name: 'Ghost 2', color: '#3d1a6e', channel: 'darkness', opacity: 0.4, regX: -30, regY: -6, blend: 'multiply' },
        { name: 'Main', color: '#140a14', channel: 'darkness', opacity: 0.95, blend: 'multiply' },
      ] } }, '#f0527f'),

  P('img-duotone-orange', 'Orange Duotone Dots', 'Dark dots on a solid orange sheet, with a red-brown second screen deepening the shadows.',
    { pattern: { type: 'square', spacingX: 6, spacingY: 6, rotation: 45 }, shape: { type: 'circle' },
      mapping: { tone: { contrast: 0.2 }, size: { unit: 'cell', max: 1.3, allowOverlap: true, areaPreserving: true } },
      color: { inks: [
        { name: 'Shadow', color: '#7b1d0e', channel: 'darkness', angle: 15, spacing: 1.15, sizeMul: 1.0, threshold: 0.35, blend: 'multiply' },
        { name: 'Ink', color: '#1a0f0a', channel: 'darkness', angle: 0, blend: 'multiply' },
      ], printMode: 'print' } }, '#ff9a1c'),

  P('img-dissolve', 'Dissolving Silhouette', 'Solid black that breaks up into a loosening screen of shrinking dots toward the light — a silhouette dissolving into grain.',
    { pattern: { type: 'square', spacingX: 7, spacingY: 7, rotation: 45, randomness: 0.18, jitter: 0.04 }, shape: { type: 'circle', edgeIrregularity: 0.06 },
      mapping: { tone: { contrast: 0.45 }, size: { unit: 'cell', min: 0, max: 1.46, allowOverlap: true, areaPreserving: true, variation: 0.15, curve: { kind: 'ease-out', x1: 0.25, y1: 0.1, x2: 0.75, y2: 0.9, steps: 5, threshold: 0.5, invert: false } },
        routes: [{ id: 'r-dissolve', enabled: true, source: 'noise', target: 'density', amount: 0.3, offset: 0, invert: false, scale: 110, angle: 0, curve: { kind: 'linear', x1: 0.25, y1: 0.1, x2: 0.75, y2: 0.9, steps: 5, threshold: 0.5, invert: false } }] },
      color: { inks: [{ name: 'Black', color: '#050505', channel: 'darkness' }] } }, '#ffffff'),
];
