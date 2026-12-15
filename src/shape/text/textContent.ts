import type { BrushSettings, DrawMode, OutlineOptions, HandwritingOptions, TextGlyphShape, TextShapeData, TextStrokePath, TextVectorGlyph, TimelineSettings, CustomGlyph } from '../../lib/shape/geometry';
import { buildDrawingMarkup, escapeXml, safeColor, type DrawingStyle } from './drawingMarkup';
import { normalizeBrush } from './freehand';
import { normalizeTimeline } from './strokeTimeline';

/* Builds the SVG body stored in `TextShapeData.content`, and repairs content saved by older versions. */

export const CONTENT_VERSION = 2;

export interface TextBuildInput {
  value: string;
  font: string;
  fontSize: number;
  weight: string;
  italic: boolean;
  fill: string;
  stroke: string;
  strokeWidth: number;
  draw: boolean;
  animationPlaying: boolean;
  duration: number;
  letterSpacing: number;
  lineSpacing: number;
  glyphShapes: TextGlyphShape[];
  advances: readonly number[];
  vectorGlyphs: TextVectorGlyph[];
  /** resolved, ordered strokes (see strokeBuilder.buildStrokes) */
  strokes: TextStrokePath[];
  drawMode: DrawMode;
  outline?: OutlineOptions;
  handwriting?: HandwritingOptions;
  timeline?: Partial<TimelineSettings>;
  strokeEdits?: Record<string, Partial<TextStrokePath>>;
  strokeOrder?: string[];
  removedStrokes?: string[];
  customStrokes?: TextStrokePath[];
  customGlyphs?: Record<string, CustomGlyph>;
  brush?: BrushSettings;
  underlay?: boolean;
  /** freeze the animation at this time for scrubbing (preview only, never stored) */
  time?: number | null;
}

export function layoutSize(value: string, fontSize: number, lineSpacing: number, advances: readonly number[]) {
  const lines = value.split(/\r?\n/);
  const lineHeight = fontSize * lineSpacing / 100;
  let measuringIndex = 0;
  const lineWidths = lines.map((line, index) => {
    const width = [...line].reduce((sum) => sum + (advances[measuringIndex++] ?? fontSize * 0.6), 0);
    if (index < lines.length - 1) measuringIndex++;
    return width;
  });
  return { width: Math.ceil(Math.max(1, ...lineWidths) + 64), height: Math.ceil(lines.length * lineHeight + 48), lineHeight, lines };
}

function liveTextMarkup(input: TextBuildInput, fill: string): string {
  const { lines, lineHeight } = layoutSize(input.value, input.fontSize, input.lineSpacing, input.advances);
  let charIndex = 0;
  const body = lines.map((line, lineIndex) => {
    let cursorX = 32;
    const baseline = 24 + input.fontSize + lineIndex * lineHeight;
    const rendered = [...line].map(char => {
      const advance = input.advances[charIndex] ?? input.fontSize * 0.6;
      const shape = input.glyphShapes[charIndex] ?? { x: 0, y: 0, rotation: 0, scaleX: 100, scaleY: 100 };
      const x = cursorX + advance / 2, y = baseline;
      const transform = `translate(${shape.x} ${shape.y}) translate(${x} ${y}) rotate(${shape.rotation}) scale(${shape.scaleX / 100} ${shape.scaleY / 100}) translate(${-x} ${-y})`;
      const markup = `<text x="${cursorX}" y="${baseline}" transform="${transform}" data-glyph="${charIndex}">${escapeXml(char)}</text>`;
      cursorX += advance;
      charIndex++;
      return markup;
    }).join('');
    if (lineIndex < lines.length - 1) charIndex++;
    return rendered;
  }).join('');
  return `<g font-family="${escapeXml(input.font.trim() || 'sans-serif')}" font-size="${input.fontSize}" font-weight="${escapeXml(input.weight)}" font-style="${input.italic ? 'italic' : 'normal'}" fill="${safeColor(fill, '#69dfb5')}">${body}</g>`;
}

function vectorTextMarkup(input: TextBuildInput, fill: string): string {
  const paths = input.vectorGlyphs.map(glyph => `<path d="${escapeXml(glyph.d)}" transform="${glyph.transform}" data-glyph="${glyph.index}" fill-rule="nonzero"/>`).join('');
  return `<g fill="${safeColor(fill, '#69dfb5')}">${paths}</g>`;
}

export function drawingStyleOf(input: Pick<TextBuildInput, 'stroke' | 'strokeWidth' | 'brush'>): DrawingStyle {
  const brush = normalizeBrush(input.brush);
  return { color: safeColor(input.stroke, '#69dfb5'), width: input.strokeWidth, cap: brush.cap, join: brush.join, opacity: 1 };
}

/** Typed text under (or instead of) the strokes: hidden while strokes draw the letters themselves. */
export function typographyOf(input: TextBuildInput): string {
  const hasStrokes = input.strokes.some(s => s.visible !== false);
  const showType = !input.draw || !hasStrokes || (input.drawMode === 'custom' && input.underlay !== false);
  if (!showType) return '';
  return input.vectorGlyphs.length ? vectorTextMarkup(input, input.fill) : liveTextMarkup(input, input.fill);
}

export function buildTextData(input: TextBuildInput): TextShapeData {
  const { width, height } = layoutSize(input.value, input.fontSize, input.lineSpacing, input.advances);
  const hasStrokes = input.strokes.some(s => s.visible !== false);
  const drawing = input.draw && hasStrokes
    ? buildDrawingMarkup({ strokes: input.strokes, timeline: input.timeline, style: drawingStyleOf(input), playing: input.animationPlaying, time: input.time })
    : null;
  const typography = typographyOf(input);
  const content = `${drawing?.css ?? ''}${drawing?.defs ?? ''}${typography}${drawing?.body ?? ''}`;
  return {
    value: input.value, font: input.font, fontSize: input.fontSize, weight: input.weight, italic: input.italic, fill: input.fill,
    stroke: input.stroke, strokeWidth: input.strokeWidth, draw: input.draw, animationPlaying: input.animationPlaying, duration: input.duration,
    letterSpacing: input.letterSpacing, lineSpacing: input.lineSpacing, glyphShapes: input.glyphShapes, width, height,
    vectorGlyphs: input.vectorGlyphs, strokePaths: input.strokes, content,
    drawMode: input.drawMode, outline: input.outline, handwriting: input.handwriting, timeline: normalizeTimeline(input.timeline),
    strokeEdits: input.strokeEdits, strokeOrder: input.strokeOrder, removedStrokes: input.removedStrokes, customStrokes: input.customStrokes,
    customGlyphs: input.customGlyphs, brush: input.brush, underlay: input.underlay, contentVersion: CONTENT_VERSION,
  };
}

/* ─────────────────────── repair for content saved by older versions ─────────────────────── */

const LEGACY_STYLE = /<style>@keyframes text-stroke[\s\S]*?<\/style>/;
const repaired = new WeakMap<TextShapeData, string>();

/**
 * Projects saved before drawingMarkup stored stroke markup that hides each stroke with a 100-unit dash at
 * offset 100. GPU and WebKit renderers paint the zero-length dash at the end of every unstarted stroke as a
 * round-cap dot. Rebuild only the stroke part from the saved stroke list; typography markup is kept as is.
 */
export function textContentOf(text: TextShapeData): string {
  if (!text.draw || (text.contentVersion ?? 1) >= CONTENT_VERSION) return text.content;
  const hit = repaired.get(text);
  if (hit !== undefined) return hit;
  const content = text.content;
  const cut = content.search(/<path [^>]*data-stroke-id=/);
  const prefix = (cut === -1 ? content : content.slice(0, cut)).replace(LEGACY_STYLE, '');
  let out: string;
  if (cut === -1 || !text.strokePaths?.length) out = prefix;
  else {
    const drawing = buildDrawingMarkup({
      strokes: text.strokePaths,
      style: { color: safeColor(text.stroke, '#69dfb5'), width: text.strokeWidth || 3, cap: 'round', join: 'round', opacity: 1 },
      playing: text.animationPlaying !== false,
    });
    out = `${drawing.css}${drawing.defs}${prefix}${drawing.body}`;
  }
  repaired.set(text, out);
  return out;
}
