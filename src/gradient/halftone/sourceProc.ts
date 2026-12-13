import { clamp, hashString } from './math';
import type { AlphaMode, ChannelMix, EdgeMode, ExtractMode, OutsideMode, ScalarFrom, SourceFit, SourceMeta, SourceProcessing, SourceSpec, SvgOptions } from './types';

/* ═══════════ Processing model of file sources (raster image + SVG) ═══════════
 * One set of controls serves both source families. The file itself (a data URL in `SourceSpec.imageData`) is never modified:
 * everything below describes how a derived raster is produced from it, and how that raster is read.
 *
 * A source WITHOUT `proc` is a document saved before this existed. It reads as `legacyProc()` — the exact behaviour of the old
 * importer (768 px, transparency flattened to white, point sampling) — so old projects render as they always did. A source
 * imported now gets `defaultProc()`: a larger raster, transparency kept, and every dot averaging the source over its own cell.
 */

export const LEGACY_EDGE = 768;
export const MIN_EDGE = 128;
export const MAX_EDGE = 4096;

export const defaultProc = (): SourceProcessing => ({
  resolution: 2048, cellAverage: 1, rotation: 0, flipX: false, flipY: false,
  crop: { l: 0, t: 0, r: 0, b: 0 }, outside: 'transparent', alpha: 'keep', background: '#ffffff', scalarFrom: 'luma',
  exposure: 0, brightness: 0, contrast: 0, gamma: 1, autoLevels: 0, autoClip: 0.5,
  thresholdOn: false, threshold: 0.5, thresholdSoft: 0.02, invert: false,
  grayscale: 0, saturation: 0, hue: 0,
  extractOn: false, extractHue: 0, extractRange: 40, extractSoft: 0.5, extractMode: 'isolate',
  channel: 'off', weights: [0.3, 0.59, 0.11],
  blur: 0, sharpen: 0, sharpenRadius: 1.2, detail: 0, detailRadius: 12,
  edgeMode: 'off', edgeAmount: 1, edgeRadius: 1,
  shapeFrom: 'auto', shapeThreshold: 0.5, shapeRange: 24,
});
/** what a document without `proc` implies */
export const legacyProc = (): SourceProcessing => ({ ...defaultProc(), resolution: LEGACY_EDGE, cellAverage: 0, outside: 'auto', alpha: 'flatten' });
export const defaultSvgOptions = (): SvgOptions => ({ parts: 'all' });

const ENUM = <T extends string>(v: unknown, ids: readonly T[], d: T): T => (typeof v === 'string' && (ids as readonly string[]).includes(v) ? (v as T) : d);
const NUM = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const BOOL = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const HEX = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : d);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function normalizeProc(raw: unknown, base: SourceProcessing = defaultProc()): SourceProcessing {
  const r = isRec(raw) ? raw : {};
  const crop = isRec(r.crop) ? r.crop : {};
  const w = Array.isArray(r.weights) ? r.weights : [];
  const l = NUM(crop.l, base.crop.l, 0, 90), t = NUM(crop.t, base.crop.t, 0, 90);
  // opposite sides can never meet: at least 5 % of the source always remains
  const cr = Math.min(NUM(crop.r, base.crop.r, 0, 90), 95 - l), cb = Math.min(NUM(crop.b, base.crop.b, 0, 90), 95 - t);
  return {
    resolution: Math.round(NUM(r.resolution, base.resolution, MIN_EDGE, MAX_EDGE)), cellAverage: NUM(r.cellAverage, base.cellAverage, 0, 2),
    rotation: NUM(r.rotation, base.rotation, -720, 720), flipX: BOOL(r.flipX, base.flipX), flipY: BOOL(r.flipY, base.flipY),
    crop: { l, t, r: cr, b: cb },
    outside: ENUM<OutsideMode>(r.outside, ['auto', 'extend', 'transparent', 'white', 'black'], base.outside),
    alpha: ENUM<AlphaMode>(r.alpha, ['keep', 'flatten', 'as-tone'], base.alpha), background: HEX(r.background, base.background),
    scalarFrom: ENUM<ScalarFrom>(r.scalarFrom, ['luma', 'alpha', 'both'], base.scalarFrom),
    exposure: NUM(r.exposure, base.exposure, -4, 4), brightness: NUM(r.brightness, base.brightness, -1, 1), contrast: NUM(r.contrast, base.contrast, -0.95, 0.95), gamma: NUM(r.gamma, base.gamma, 0.2, 5),
    autoLevels: NUM(r.autoLevels, base.autoLevels, 0, 1), autoClip: NUM(r.autoClip, base.autoClip, 0, 10),
    thresholdOn: BOOL(r.thresholdOn, base.thresholdOn), threshold: NUM(r.threshold, base.threshold, 0, 1), thresholdSoft: NUM(r.thresholdSoft, base.thresholdSoft, 0, 0.5), invert: BOOL(r.invert, base.invert),
    grayscale: NUM(r.grayscale, base.grayscale, 0, 1), saturation: NUM(r.saturation, base.saturation, -1, 2), hue: NUM(r.hue, base.hue, -180, 180),
    extractOn: BOOL(r.extractOn, base.extractOn), extractHue: NUM(r.extractHue, base.extractHue, 0, 360), extractRange: NUM(r.extractRange, base.extractRange, 2, 180), extractSoft: NUM(r.extractSoft, base.extractSoft, 0, 1),
    extractMode: ENUM<ExtractMode>(r.extractMode, ['isolate', 'remove'], base.extractMode),
    channel: ENUM<ChannelMix>(r.channel, ['off', 'luma', 'red', 'green', 'blue', 'saturation', 'value', 'custom'], base.channel),
    weights: [NUM(w[0], base.weights[0], -2, 2), NUM(w[1], base.weights[1], -2, 2), NUM(w[2], base.weights[2], -2, 2)],
    blur: NUM(r.blur, base.blur, 0, 40), sharpen: NUM(r.sharpen, base.sharpen, 0, 4), sharpenRadius: NUM(r.sharpenRadius, base.sharpenRadius, 0.3, 20),
    detail: NUM(r.detail, base.detail, -1, 3), detailRadius: NUM(r.detailRadius, base.detailRadius, 2, 80),
    edgeMode: ENUM<EdgeMode>(r.edgeMode, ['off', 'overlay', 'only'], base.edgeMode), edgeAmount: NUM(r.edgeAmount, base.edgeAmount, 0, 4), edgeRadius: NUM(r.edgeRadius, base.edgeRadius, 0, 12),
    shapeFrom: ENUM<SourceProcessing['shapeFrom']>(r.shapeFrom, ['auto', 'alpha', 'luma'], base.shapeFrom), shapeThreshold: NUM(r.shapeThreshold, base.shapeThreshold, 0, 1), shapeRange: NUM(r.shapeRange, base.shapeRange, 2, 200),
  };
}
export function normalizeSvgOptions(raw: unknown, base: SvgOptions = defaultSvgOptions()): SvgOptions {
  const r = isRec(raw) ? raw : {};
  return { parts: ENUM<SvgOptions['parts']>(r.parts, ['all', 'fill', 'stroke'], base.parts) };
}

/** What a freshly imported file turns a source into. The file (`imageData`) is stored untouched; `proc` only describes how it is read,
 *  so every later change — crop, rotation, tone, colour, detail — can be undone by resetting it. Anything not about the file (ramp, softness…) stays. */
export function fileSourceSpec(base: SourceSpec, file: { imageData: string; kind: 'image' | 'svg'; fit: SourceFit; meta?: SourceMeta }): SourceSpec {
  return { ...base, kind: file.kind, imageData: file.imageData, fit: file.fit, zoom: 1, offsetX: 0, offsetY: 0, proc: defaultProc(), svg: defaultSvgOptions(), meta: file.meta };
}

export const isFileSource = (spec: Pick<SourceSpec, 'kind'>) => spec.kind === 'image' || spec.kind === 'svg';
/** The processing in force for a source: its own, or the legacy behaviour for documents that predate it. */
export const getProc = (spec: Pick<SourceSpec, 'proc'>): SourceProcessing => spec.proc ?? legacyProc();

/** Raster edge (px) an SVG is rendered at. It grows with the source zoom, so zooming into a vector keeps it sharp instead of magnifying pixels. */
export function svgEdge(spec: Pick<SourceSpec, 'proc' | 'zoom'>): number {
  const p = getProc(spec);
  if (!spec.proc) return LEGACY_EDGE;
  const z = spec.zoom;
  const bucket = z <= 1.3 ? 1 : z <= 2.6 ? 2 : z <= 5.2 ? 4 : 8;
  return Math.min(MAX_EDGE, Math.round(p.resolution * bucket));
}

/** Everything that changes the PIXELS of the derived raster (sample-time settings — rotation, flip, outside, cell averaging, scalar choice — are not part of it). */
export function bakedSignature(spec: Pick<SourceSpec, 'proc' | 'svg' | 'kind' | 'zoom'>): string {
  if (!spec.proc) return '';
  const p = spec.proc, f = (n: number) => +n.toFixed(4);
  return [
    spec.kind === 'svg' ? svgEdge(spec) : p.resolution, f(p.crop.l), f(p.crop.t), f(p.crop.r), f(p.crop.b), p.alpha, p.background,
    f(p.exposure), f(p.brightness), f(p.contrast), f(p.gamma), f(p.autoLevels), f(p.autoClip),
    +p.thresholdOn, f(p.threshold), f(p.thresholdSoft), +p.invert, f(p.grayscale), f(p.saturation), f(p.hue),
    +p.extractOn, f(p.extractHue), f(p.extractRange), f(p.extractSoft), p.extractMode, p.channel, p.weights.map(f).join(':'),
    f(p.blur), f(p.sharpen), f(p.sharpenRadius), f(p.detail), f(p.detailRadius), p.edgeMode, f(p.edgeAmount), f(p.edgeRadius),
    p.shapeFrom, f(p.shapeThreshold), f(p.shapeRange), spec.svg?.parts ?? 'all',
  ].join(',');
}
/** What changes the DECODED base pixels (before any colour processing): the file, the crop and the size. Colour edits reuse the decode. */
export function baseSignature(spec: Pick<SourceSpec, 'proc' | 'svg' | 'kind' | 'zoom'>): string {
  const p = getProc(spec), c = p.crop;
  return [spec.kind === 'svg' ? svgEdge(spec) : p.resolution, c.l, c.t, c.r, c.b, spec.svg?.parts ?? 'all'].join(',');
}

let lastData = '', lastHash = '';
/** a hash of the (large) data URL, remembered for the string that was hashed last so repeated lookups are free */
export function fileHash(data: string): string {
  if (data === lastData) return lastHash;
  lastData = data; lastHash = String(hashString(data));
  return lastHash;
}
/** a cheap, content-sensitive stand-in for a data URL inside cache keys (length plus a few sampled characters) */
export function dataFingerprint(s: string): string {
  const n = s.length;
  if (n < 64) return `${n}:${s}`;
  let h = 0;
  for (let i = 0; i < 24; i++) h = (h * 31 + s.charCodeAt(Math.floor((i * (n - 1)) / 23))) | 0;
  return `${n}:${h}`;
}
export const procForPercent = (v: number) => clamp(v, 0, 100);
