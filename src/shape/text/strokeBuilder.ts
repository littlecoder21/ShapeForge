import type { CustomGlyph, DrawMode, HandwritingOptions, OutlineOptions, TextGlyphShape, TextStrokePath, TextVectorGlyph } from '../../lib/shape/geometry';
import { resolveStrokeD } from './drawingMarkup';
import { handwritingStrokes } from './handwriting';
import { outlineStrokes } from './outlineStrokes';
import {
  cleanPath, cubicLength, locate, parsePath, parseTransform, reversePath, serializePath, splitCubic, tryParsePath, joinPaths, transformPath, translateD,
  type Subpath, type Matrix,
} from './pathMath';

/*
 * One pipeline turns the editable inputs into the ordered stroke list that is drawn and exported:
 *   generated strokes (outline or handwriting)  +  custom strokes
 *   → remove deleted ones → apply per-stroke edits → apply the saved order.
 * Edits are keyed by stroke id, so regenerating from changed typography keeps the edits that still match.
 */

export interface StrokeSource {
  mode: DrawMode;
  text: string;
  fontSize: number;
  lineSpacing: number;
  advances: readonly number[];
  glyphShapes: readonly TextGlyphShape[];
  vectorGlyphs: readonly TextVectorGlyph[];
  outline?: Partial<OutlineOptions> | null;
  handwriting?: Partial<HandwritingOptions> | null;
  customGlyphs?: Record<string, CustomGlyph> | null;
  totalSeconds: number;
  strokeEdits?: Record<string, Partial<TextStrokePath>> | null;
  strokeOrder?: readonly string[] | null;
  removedStrokes?: readonly string[] | null;
  customStrokes?: readonly TextStrokePath[] | null;
}

export interface StrokeBuild { strokes: TextStrokePath[]; generated: TextStrokePath[]; missing: string[]; skippedGlyphs: number }

export function generateStrokes(source: StrokeSource): { strokes: TextStrokePath[]; missing: string[]; skippedGlyphs: number } {
  if (source.mode === 'handwriting') {
    const result = handwritingStrokes(source.text, source.fontSize, source.lineSpacing, source.advances, source.glyphShapes, source.handwriting, source.customGlyphs, source.totalSeconds);
    return { strokes: result.strokes, missing: result.missing, skippedGlyphs: 0 };
  }
  if (source.mode === 'outline') {
    const result = outlineStrokes(source.vectorGlyphs, source.outline, source.totalSeconds);
    return { strokes: result.strokes, missing: [], skippedGlyphs: result.skippedGlyphs };
  }
  return { strokes: [], missing: [], skippedGlyphs: 0 };
}

/** Edits never overwrite identity or geometry-defining fields by accident. */
const PROTECTED = new Set(['id', 'kind', 'glyphIndex']);

export function applyEdits(strokes: readonly TextStrokePath[], edits?: Record<string, Partial<TextStrokePath>> | null): TextStrokePath[] {
  if (!edits) return [...strokes];
  return strokes.map(stroke => {
    const patch = edits[stroke.id];
    if (!patch) return stroke;
    const safe: Partial<TextStrokePath> = {};
    for (const [key, value] of Object.entries(patch)) if (!PROTECTED.has(key) && value !== undefined) (safe as Record<string, unknown>)[key] = value;
    return { ...stroke, ...safe };
  });
}

export function applyOrder(strokes: readonly TextStrokePath[], order?: readonly string[] | null): TextStrokePath[] {
  if (!order?.length) return [...strokes];
  const rank = new Map(order.map((id, i) => [id, i]));
  const known = strokes.filter(s => rank.has(s.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const fresh = strokes.filter(s => !rank.has(s.id));
  // strokes added after the order was saved follow their generated neighbours instead of jumping to the end
  const result = [...known];
  for (const stroke of fresh) {
    const generatedIndex = strokes.indexOf(stroke);
    let insertAt = result.length;
    for (let i = generatedIndex - 1; i >= 0; i--) {
      const at = result.findIndex(s => s.id === strokes[i].id);
      if (at >= 0) { insertAt = at + 1; break; }
      if (i === 0) insertAt = 0;
    }
    result.splice(insertAt, 0, stroke);
  }
  return result;
}

export function buildStrokes(source: StrokeSource): StrokeBuild {
  const generated = generateStrokes(source);
  const removed = new Set(source.removedStrokes ?? []);
  const pool = [...generated.strokes.filter(s => !removed.has(s.id)), ...(source.customStrokes ?? []).map(s => ({ ...s, kind: s.kind ?? 'custom' as const }))];
  const edited = applyEdits(pool, source.strokeEdits);
  return { strokes: applyOrder(edited, source.strokeOrder), generated: generated.strokes, missing: generated.missing, skippedGlyphs: generated.skippedGlyphs };
}

/* ───────────────────────── stroke-level operations ───────────────────────── */

const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

export function duplicateStroke(stroke: TextStrokePath, dx = 8, dy = 8): TextStrokePath {
  return { ...stroke, id: uid('copy'), name: `${stroke.name} copy`, kind: 'custom', locked: false, d: translateD(stroke.d, dx, dy), fillD: stroke.fillD ? translateD(stroke.fillD, dx, dy) : undefined, transform: undefined };
}

/** Bake a stroke's own transform into its geometry so edits operate on final coordinates. */
export function bakeTransform(stroke: TextStrokePath, matrix: Matrix): TextStrokePath {
  const subs = tryParsePath(stroke.d);
  if (!subs) return stroke;
  return { ...stroke, d: serializePath(transformPath(subs, matrix), 3), fillD: stroke.fillD ? serializePath(transformPath(tryParsePath(stroke.fillD) ?? [], matrix), 3) : undefined };
}

/**
 * Final geometry of a stroke as it is drawn: reverse direction, start point and any transform applied to the
 * path data itself. Split / join / duplicate work on this so they always match what the animation shows.
 */
export function bakeStroke(stroke: TextStrokePath): TextStrokePath {
  const d = resolveStrokeD(stroke);
  if (!d) return stroke;
  const baked: TextStrokePath = { ...stroke, d, reverse: false, startPercent: 0, closed: false, fillD: undefined, transform: undefined };
  const matrix = stroke.transform ? parseTransform(stroke.transform) : null;
  return matrix ? bakeTransform(baked, matrix) : baked;
}

export function reverseStrokeGeometry(stroke: TextStrokePath): TextStrokePath {
  const subs = tryParsePath(stroke.d);
  if (!subs) return stroke;
  return { ...stroke, d: serializePath(reversePath(subs).reverse(), 3) };
}

/** Split one stroke into two at a fraction (0..1) of its length, keeping the exact curves on both sides. */
export function splitStroke(stroke: TextStrokePath, fraction: number): [TextStrokePath, TextStrokePath] | null {
  const subs = tryParsePath(stroke.d);
  if (!subs || subs.length !== 1) return null;
  const sp = subs[0];
  const lengths = sp.segs.map(cubicLength);
  const total = lengths.reduce((a, b) => a + b, 0);
  const f = Math.min(0.98, Math.max(0.02, fraction));
  if (total < 0.5) return null;
  const at = locate(sp, total * f, lengths);
  const [left, right] = splitCubic(sp.segs[at.index], Math.min(1, Math.max(0, at.t)));
  const a: Subpath = { closed: false, segs: [...sp.segs.slice(0, at.index), left] };
  const b: Subpath = { closed: false, segs: [right, ...sp.segs.slice(at.index + 1)] };
  const duration = Math.max(0.02, stroke.duration);
  const make = (suffix: string, sp2: Subpath, share: number): TextStrokePath => ({
    ...stroke, id: uid('split'), name: `${stroke.name} ${suffix}`, d: serializePath(cleanPath([sp2]), 3), closed: false, reverse: false, startPercent: 0,
    duration: Math.max(0.02, Number((duration * share).toFixed(3))), kind: stroke.kind === 'outline' ? 'custom' : stroke.kind, fillD: undefined,
  });
  return [make('(1)', a, f), { ...make('(2)', b, 1 - f), pauseAfter: stroke.pauseAfter }];
}

/** Join two strokes into one without resampling: touching ends merge, otherwise they become two sub-paths. */
export function joinStrokes(first: TextStrokePath, second: TextStrokePath): TextStrokePath | null {
  const a = tryParsePath(first.d), b = tryParsePath(second.d);
  if (!a || !b) return null;
  const left = tryParsePath(bakeStroke(first).d) ?? a, right = tryParsePath(bakeStroke(second).d) ?? b;
  return {
    ...first, id: uid('join'), name: `${first.name} + ${second.name}`, d: serializePath(joinPaths(left, right), 3), transform: undefined,
    closed: false, reverse: false, startPercent: 0, kind: 'custom', fillD: undefined, duration: first.duration + second.duration, pauseAfter: second.pauseAfter, overlapNext: second.overlapNext,
  };
}

/** Convert the whole list into custom strokes (so later text edits no longer regenerate or overwrite them). */
export function freezeStrokes(strokes: readonly TextStrokePath[]): TextStrokePath[] {
  return strokes.map(s => ({ ...s, kind: 'custom' as const }));
}

export function validatePath(d: string): string | null {
  try { return parsePath(d).length ? null : 'Path has no drawable segments'; }
  catch (error) { return error instanceof Error ? error.message : 'Invalid SVG path data'; }
}
