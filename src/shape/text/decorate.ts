import type { Point, TextShapeData, TextStrokePath } from '../../lib/shape/geometry';
import { buildTextData, type TextBuildInput } from './textContent';
import { bboxOf, tryParsePath } from './pathMath';

/* Decorations: strokes drawn on the artboard next to a text object. They are stored as custom strokes of the text itself,
 * so they take the next serial numbers (… 16, 17, 18) in the text's stroke order, share its animation timeline and
 * are exported with it. */

export interface Frame { a: number; b: number; c: number; d: number; e: number; f: number }

/** The matrix that maps the text's own coordinates onto the artboard (its four frame corners are the shape's points). */
export function textFrame(points: readonly Point[], text: Pick<TextShapeData, 'width' | 'height'>): Frame | null {
  if (points.length < 4 || !text.width || !text.height) return null;
  const origin = points[0], topRight = points[1], bottomLeft = points[3];
  return {
    a: (topRight.x - origin.x) / text.width, b: (topRight.y - origin.y) / text.width,
    c: (bottomLeft.x - origin.x) / text.height, d: (bottomLeft.y - origin.y) / text.height,
    e: origin.x, f: origin.y,
  };
}

/** Artboard → text coordinates (null when the frame is collapsed). */
export function toLocal(frame: Frame, p: { x: number; y: number }): { x: number; y: number } | null {
  const det = frame.a * frame.d - frame.b * frame.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) return null;
  const x = p.x - frame.e, y = p.y - frame.f;
  return { x: (frame.d * x - frame.c * y) / det, y: (-frame.b * x + frame.a * y) / det };
}
export const frameScale = (frame: Frame) => Math.sqrt(Math.abs(frame.a * frame.d - frame.b * frame.c)) || 1;

/** Move a path's points (and absolute handles) from the artboard into the text's coordinates. */
export function localizePoints(points: readonly Point[], frame: Frame): Point[] | null {
  const out: Point[] = [];
  for (const point of points) {
    const at = toLocal(frame, point);
    if (!at) return null;
    const next: Point = { ...point, x: round(at.x), y: round(at.y) };
    if (point.in) { const h = toLocal(frame, point.in); next.in = h ? { x: round(h.x), y: round(h.y) } : undefined; }
    if (point.out) { const h = toLocal(frame, point.out); next.out = h ? { x: round(h.x), y: round(h.y) } : undefined; }
    out.push(next);
  }
  return out;
}
const round = (n: number) => Math.round(n * 100) / 100;

/** Character advances measured the same way the Text SVG panel does for fonts that are not loaded as outlines. */
export function measureAdvances(text: Pick<TextShapeData, 'value' | 'font' | 'fontSize' | 'weight' | 'italic' | 'letterSpacing'>): number[] {
  const context = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (context) context.font = `${text.italic ? 'italic ' : ''}${text.weight} ${text.fontSize}px ${text.font}`;
  return [...text.value].map(char => char === '\n' || char === '\r' ? 0 : (context?.measureText(char).width ?? text.fontSize * (/\s/.test(char) ? 0.33 : 0.6)) + text.letterSpacing);
}

let seq = 0;
export const newDecorationId = () => `decoration-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export interface DecorationStroke { d: string; closed: boolean; color: string; width: number; name?: string }

export function decorationStroke(input: DecorationStroke, existing: readonly TextStrokePath[]): TextStrokePath {
  const count = existing.filter(item => item.id.startsWith('decoration')).length + 1;
  return {
    id: newDecorationId(), name: input.name ?? `Decoration ${count}`, d: input.d, reverse: false, startPercent: 0,
    duration: 0.6, pauseAfter: 0, overlapNext: 0, closed: input.closed, kind: 'custom',
    color: input.color, width: Math.max(0.5, Math.round(input.width * 100) / 100), cap: 'round', join: 'round',
  };
}

/**
 * Add decoration strokes to a text object (or, with `replaceId`, swap the geometry of one it already has) and rebuild its markup.
 * Text that is not drawn as strokes yet keeps its filled letters under the decorations (custom mode with an underlay).
 */
export function withDecorations(text: TextShapeData, add: TextStrokePath[], options: { replaceId?: string; advances?: readonly number[] } = {}): TextShapeData {
  const resolved = text.strokePaths ?? [];
  const hadStrokes = resolved.some(item => item.visible !== false);
  const replacing = options.replaceId ? resolved.find(item => item.id === options.replaceId) ?? (text.customStrokes ?? []).find(item => item.id === options.replaceId) : undefined;
  const swap = (list: readonly TextStrokePath[]) => list.map(item => item.id === options.replaceId ? { ...item, d: add[0].d, closed: add[0].closed, kind: item.kind ?? 'custom' as const } : item);
  const customStrokes = replacing ? swap(text.customStrokes ?? []) : [...(text.customStrokes ?? []), ...add];
  const strokes = replacing ? swap(resolved) : [...resolved, ...add];
  const strokeOrder = !replacing && text.strokeOrder?.length ? [...text.strokeOrder, ...add.map(item => item.id)] : text.strokeOrder;
  const underStrokes = !hadStrokes;
  const input: TextBuildInput = {
    value: text.value, font: text.font, fontSize: text.fontSize, weight: text.weight, italic: text.italic, fill: text.fill,
    stroke: text.stroke, strokeWidth: text.strokeWidth, draw: true, animationPlaying: text.animationPlaying ?? true, duration: text.duration,
    letterSpacing: text.letterSpacing, lineSpacing: text.lineSpacing, glyphShapes: text.glyphShapes ?? [],
    advances: options.advances ?? measureAdvances(text), vectorGlyphs: text.vectorGlyphs ?? [], strokes,
    drawMode: underStrokes ? 'custom' : text.drawMode ?? 'outline', outline: text.outline, handwriting: text.handwriting, timeline: text.timeline,
    strokeEdits: text.strokeEdits, strokeOrder, removedStrokes: text.removedStrokes, customStrokes, customGlyphs: text.customGlyphs,
    brush: text.brush, underlay: underStrokes ? true : text.underlay,
  };
  return buildTextData(input);
}

/** The text frame grown to also hold decorations that were drawn outside it (for standalone SVG files). */
export function textExtent(text: { width: number; height: number; strokePaths?: readonly TextStrokePath[] }): { x: number; y: number; w: number; h: number } {
  let x0 = 0, y0 = 0, x1 = text.width, y1 = text.height;
  for (const stroke of text.strokePaths ?? []) {
    if (!stroke.id.startsWith('decoration-') || stroke.visible === false) continue;
    const subs = tryParsePath(stroke.d);
    const box = subs && bboxOf(subs);
    if (!box) continue;
    const pad = (stroke.width ?? 0) / 2;
    x0 = Math.min(x0, box.x - pad); y0 = Math.min(y0, box.y - pad);
    x1 = Math.max(x1, box.x + box.w + pad); y1 = Math.max(y1, box.y + box.h + pad);
  }
  const r = (n: number) => Number(n.toFixed(2));
  return { x: r(x0), y: r(y0), w: r(x1 - x0), h: r(y1 - y0) };
}
