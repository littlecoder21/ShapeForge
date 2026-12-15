import type { OutlineOptions, TextStrokePath, TextVectorGlyph } from '../../lib/shape/geometry';
import {
  IDENTITY, cleanPath, extremeLength, flatten, parseTransform, pathLength, reverseSubpath, rotateClosed, serializePath,
  signedArea, tryParsePath, transformPath, pointInPolygon, type Subpath, type Vec,
} from './pathMath';

/* Mode A — Outline Draw: the real vector contours of the selected font, drawn as strokes. */

export const DEFAULT_OUTLINE: OutlineOptions = { contours: 'all', direction: 'font', order: 'glyph', start: 'font' };

export function normalizeOutline(input?: Partial<OutlineOptions> | null): OutlineOptions {
  const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;
  return {
    contours: pick(input?.contours, ['all', 'outer', 'inner'], DEFAULT_OUTLINE.contours),
    direction: pick(input?.direction, ['font', 'clockwise', 'counterclockwise'], DEFAULT_OUTLINE.direction),
    order: pick(input?.order, ['glyph', 'outer-first', 'inner-first', 'reverse'], DEFAULT_OUTLINE.order),
    start: pick(input?.start, ['font', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'], DEFAULT_OUTLINE.start),
  };
}

const S = Math.SQRT1_2;
const START_DIRECTION: Record<string, Vec> = {
  top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 },
  'top-left': { x: -S, y: -S }, 'top-right': { x: S, y: -S }, 'bottom-left': { x: -S, y: S }, 'bottom-right': { x: S, y: S },
};

interface Contour { sp: Subpath; points: Vec[]; area: number; outer: boolean; sourceIndex: number }

/** Parse a glyph's contours, bake the glyph transform in, and mark each as outer shape or inner counter. */
export function classifyContours(contourPaths: readonly string[], transform = ''): Contour[] {
  const matrix = parseTransform(transform) ?? IDENTITY;
  const contours: Contour[] = [];
  contourPaths.forEach((d, sourceIndex) => {
    const parsed = tryParsePath(d);
    if (!parsed) return;
    for (const raw of cleanPath(transformPath(parsed, matrix))) {
      const sp: Subpath = { ...raw, closed: true };
      const points = flatten(sp, 1.5);
      if (points.length < 3) continue;
      contours.push({ sp, points, area: signedArea(points), outer: true, sourceIndex });
    }
  });
  contours.forEach((contour, i) => {
    const probe = contour.points[Math.floor(contour.points.length / 2)];
    let depth = 0;
    contours.forEach((other, j) => { if (i !== j && Math.abs(other.area) > Math.abs(contour.area) && pointInPolygon(probe, other.points)) depth++; });
    contour.outer = depth % 2 === 0;
  });
  return contours;
}

export interface OutlineResult { strokes: TextStrokePath[]; skippedGlyphs: number }

export function outlineStrokes(glyphs: readonly TextVectorGlyph[], optionsInput?: Partial<OutlineOptions> | null, totalSeconds = 3): OutlineResult {
  const options = normalizeOutline(optionsInput);
  type Item = { stroke: TextStrokePath; outer: boolean; length: number };
  const perGlyph: Item[][] = [];
  let skippedGlyphs = 0;
  for (const glyph of glyphs) {
    const contours = classifyContours(glyph.contourPaths, glyph.transform);
    if (!contours.length) { if (glyph.contourPaths.length) skippedGlyphs++; continue; }
    const items: Item[] = [];
    let outerNumber = 0, innerNumber = 0;
    for (const [contourIndex, contour] of contours.entries()) {
      if (options.contours === 'outer' && !contour.outer) continue;
      if (options.contours === 'inner' && contour.outer) continue;
      let sp = contour.sp;
      if (options.direction !== 'font') {
        const clockwise = contour.area > 0; // y axis points down in SVG space
        if ((options.direction === 'clockwise') !== clockwise) sp = reverseSubpath(sp);
      }
      if (options.start !== 'font') sp = rotateClosed(sp, extremeLength(sp, START_DIRECTION[options.start]));
      const length = pathLength([sp]);
      const label = contour.outer ? `outer contour ${++outerNumber}` : `inner contour ${++innerNumber}`;
      items.push({
        outer: contour.outer, length,
        stroke: {
          id: `glyph-${glyph.index}-${contourIndex}`,
          name: `${glyph.char} · ${label}`, d: serializePath([sp], 2), glyphIndex: glyph.index,
          reverse: false, startPercent: 0, duration: 0.2, pauseAfter: 0, overlapNext: 0, closed: true, kind: 'outline',
        },
      });
    }
    // silhouette first, then the counters inside it
    items.sort((a, b) => Number(!a.outer) - Number(!b.outer));
    perGlyph.push(items);
  }
  let ordered: Item[];
  if (options.order === 'reverse') ordered = [...perGlyph].reverse().flat();
  else if (options.order === 'outer-first') { const all = perGlyph.flat(); ordered = [...all.filter(i => i.outer), ...all.filter(i => !i.outer)]; }
  else if (options.order === 'inner-first') { const all = perGlyph.flat(); ordered = [...all.filter(i => !i.outer), ...all.filter(i => i.outer)]; }
  else ordered = perGlyph.flat();
  const sum = ordered.reduce((acc, item) => acc + item.length, 0) || 1;
  // constant pen speed: longer contours take proportionally longer
  for (const item of ordered) item.stroke.duration = Math.max(0.05, Number((totalSeconds * item.length / sum).toFixed(3)));
  return { strokes: ordered.map(item => item.stroke), skippedGlyphs };
}
