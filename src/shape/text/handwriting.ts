import type { CustomGlyph, HandwritingOptions, TextGlyphShape, TextStrokePath } from '../../lib/shape/geometry';
import { cleanPath, mul, serializePath, transformPath, tryParsePath, type Matrix } from './pathMath';

/*
 * Mode B — Handwriting Draw.
 *
 * Real pen strokes in the order a person would write them, one hand-built construction per character.
 * Glyph space: y grows downward, cap top = 0, baseline = 100, x-height line = 30, descenders reach ~135.
 * Lowercase letters have their own constructions (single-storey a, looped e, bowl + stem b d p q, ...);
 * they are NOT scaled-down capitals. Dots (i, j, ., !, ?) are short real strokes, never zero-length paths.
 * Other scripts plug in through `customGlyphs` (see below) instead of one universal dataset.
 */

export interface GlyphDef { w: number; s: string[] }

const D = (w: number, ...s: string[]): GlyphDef => ({ w, s });

export const HANDWRITING_GLYPHS: Record<string, GlyphDef> = {
  /* capitals */
  A: D(86, 'M6 100L43 0L80 100', 'M20 66L66 66'),
  B: D(72, 'M10 0L10 100', 'M10 0C70 0 70 48 10 48', 'M10 48C80 48 80 100 10 100'),
  C: D(76, 'M70 18C50 -6 8 0 6 50C6 100 48 108 72 80'),
  D: D(76, 'M10 0L10 100', 'M10 0C86 0 86 100 10 100'),
  E: D(66, 'M62 0L10 0L10 100L64 100', 'M10 50L52 50'),
  F: D(62, 'M58 0L10 0L10 100', 'M10 48L48 48'),
  G: D(80, 'M72 18C50 -6 6 0 6 50C6 104 56 108 74 76L74 54L46 54'),
  H: D(76, 'M10 0L10 100', 'M66 0L66 100', 'M10 50L66 50'),
  I: D(40, 'M20 0L20 100'),
  J: D(56, 'M42 0L42 72C42 108 6 108 6 76'),
  K: D(72, 'M10 0L10 100', 'M64 0L12 54L66 100'),
  L: D(60, 'M10 0L10 100L56 100'),
  M: D(96, 'M10 100L10 0L48 70L86 0L86 100'),
  N: D(80, 'M10 100L10 0L70 100L70 0'),
  O: D(84, 'M42 0C-16 0 -16 100 42 100C100 100 100 0 42 0Z'),
  P: D(70, 'M10 0L10 100', 'M10 0L36 0C74 0 74 52 36 52L10 52'),
  Q: D(84, 'M42 0C-16 0 -16 100 42 100C100 100 100 0 42 0Z', 'M52 72L82 104'),
  R: D(72, 'M10 0L10 100', 'M10 0L36 0C74 0 74 52 36 52L10 52', 'M40 52L66 100'),
  S: D(66, 'M58 14C46 -6 8 -2 8 24C8 52 58 46 58 76C58 106 14 106 4 82'),
  T: D(70, 'M4 0L66 0', 'M35 0L35 100'),
  U: D(74, 'M10 0L10 66C10 112 64 112 64 66L64 0'),
  V: D(80, 'M4 0L40 100L76 0'),
  W: D(108, 'M4 0L26 100L54 24L82 100L104 0'),
  X: D(76, 'M6 0L70 100', 'M70 0L6 100'),
  Y: D(76, 'M4 0L38 50L72 0', 'M38 50L38 100'),
  Z: D(72, 'M6 0L66 0L6 100L66 100'),
  /* lowercase: bowls, stems, x-height body */
  a: D(58, 'M48 46C40 30 6 30 6 66C6 102 42 104 48 80', 'M48 30L48 100'),
  b: D(58, 'M10 0L10 100', 'M10 56C20 32 54 34 54 66C54 100 20 104 10 80'),
  c: D(52, 'M48 44C36 28 6 32 6 66C6 100 38 106 48 86'),
  d: D(58, 'M48 56C38 32 4 34 4 66C4 100 38 104 48 80', 'M48 0L48 100'),
  e: D(56, 'M8 66L50 66C52 40 30 28 14 40C-2 52 2 92 24 100C36 104 46 98 52 88'),
  f: D(44, 'M44 10C30 -6 16 0 16 22L16 100', 'M2 36L38 36'),
  g: D(58, 'M48 46C38 28 6 30 6 62C6 94 40 98 48 76', 'M48 30L48 118C48 140 16 140 6 124'),
  h: D(58, 'M10 0L10 100', 'M10 58C16 30 50 30 50 58L50 100'),
  i: D(24, 'M12 30L12 100', 'M12 10L12 13'),
  j: D(28, 'M16 30L16 120C16 140 2 140 -4 126', 'M16 10L16 13'),
  k: D(54, 'M10 0L10 100', 'M48 30L12 68L50 100'),
  l: D(24, 'M12 0L12 100'),
  m: D(84, 'M10 30L10 100', 'M10 58C14 28 42 28 42 58L42 100', 'M42 58C46 28 74 28 74 58L74 100'),
  n: D(58, 'M10 30L10 100', 'M10 58C16 28 50 28 50 58L50 100'),
  o: D(58, 'M29 30C-6 30 -6 100 29 100C64 100 64 30 29 30Z'),
  p: D(58, 'M10 30L10 130', 'M10 56C20 30 54 32 54 66C54 100 20 104 10 80'),
  q: D(58, 'M48 56C38 32 4 34 4 66C4 100 38 104 48 80', 'M48 30L48 130'),
  r: D(40, 'M10 30L10 100', 'M10 56C14 34 28 28 40 34'),
  s: D(46, 'M40 40C30 26 6 28 6 46C6 64 40 62 40 82C40 104 10 104 4 90'),
  t: D(40, 'M16 10L16 88C16 100 28 102 36 96', 'M2 36L34 36'),
  u: D(58, 'M10 30L10 70C10 108 48 108 48 70', 'M48 30L48 100'),
  v: D(56, 'M4 30L28 100L52 30'),
  w: D(80, 'M4 30L20 100L40 44L60 100L76 30'),
  x: D(56, 'M6 30L50 100', 'M50 30L6 100'),
  y: D(56, 'M6 30L28 96', 'M50 30L22 112C16 126 6 130 0 126'),
  z: D(54, 'M6 30L48 30L6 100L50 100'),
  /* numbers */
  0: D(64, 'M32 0C-10 0 -10 100 32 100C74 100 74 0 32 0Z'),
  1: D(40, 'M8 20L24 0L24 100'),
  2: D(62, 'M8 24C10 -6 54 -6 54 26C54 54 8 80 6 100L58 100'),
  3: D(60, 'M8 14C26 -8 54 6 46 30C42 44 28 46 22 46C34 46 54 52 52 76C48 108 14 106 4 84'),
  4: D(64, 'M44 0L4 70L60 70', 'M44 0L44 100'),
  5: D(60, 'M52 0L14 0L10 46C40 32 58 52 54 76C50 106 14 108 4 88'),
  6: D(60, 'M48 6C20 -4 4 30 6 70C8 110 52 110 52 72C52 40 14 40 8 72'),
  7: D(58, 'M4 0L54 0L24 100'),
  8: D(62, 'M31 46C-2 38 6 0 31 0C56 0 64 38 31 46C-6 56 2 100 31 100C60 100 68 56 31 46'),
  9: D(60, 'M52 28C52 -6 8 -6 8 28C8 60 52 60 52 28C52 80 40 104 12 98'),
  /* punctuation and symbols */
  '.': D(20, 'M10 97L10 100'),
  ',': D(20, 'M10 96L10 100L6 112'),
  '!': D(20, 'M10 0L10 70', 'M10 97L10 100'),
  '?': D(56, 'M6 20C8 -8 52 -8 50 24C48 46 28 50 28 68', 'M28 96L28 99'),
  ':': D(20, 'M10 44L10 47', 'M10 96L10 99'),
  ';': D(20, 'M10 44L10 47', 'M10 94L10 99L6 110'),
  '-': D(44, 'M6 55L38 55'),
  '_': D(50, 'M0 108L50 108'),
  "'": D(16, 'M8 0L8 24'),
  '"': D(28, 'M6 0L6 22', 'M22 0L22 22'),
  '(': D(32, 'M26 -6C-2 24 -2 76 26 108'),
  ')': D(32, 'M6 -6C34 24 34 76 6 108'),
  '[': D(30, 'M24 -6L10 -6L10 106L24 106'),
  ']': D(30, 'M6 -6L20 -6L20 106L6 106'),
  '/': D(50, 'M4 104L46 -4'),
  '\\': D(50, 'M4 -4L46 104'),
  '|': D(16, 'M8 -6L8 108'),
  '+': D(60, 'M6 50L54 50', 'M30 26L30 74'),
  '=': D(60, 'M6 40L54 40', 'M6 62L54 62'),
  '*': D(60, 'M30 24L30 60', 'M14 32L46 52', 'M46 32L14 52'),
  '<': D(50, 'M44 24L6 50L44 76'),
  '>': D(50, 'M6 24L44 50L6 76'),
  '#': D(60, 'M20 4L12 96', 'M44 4L36 96', 'M4 34L56 34', 'M2 66L54 66'),
  '%': D(60, 'M52 0L8 100', 'M14 4C26 4 26 26 14 26C2 26 2 4 14 4Z', 'M46 74C58 74 58 96 46 96C34 96 34 74 46 74Z'),
  '&': D(68, 'M66 100C50 82 20 56 18 34C16 6 50 4 48 28C46 52 6 62 6 82C6 112 50 112 66 70'),
  '$': D(56, 'M52 20C44 0 6 2 6 26C6 52 52 50 52 76C52 102 8 104 2 82', 'M28 -8L28 108'),
  '@': D(80, 'M52 70C52 42 30 36 24 54C20 70 40 80 52 60L52 30C52 4 6 0 4 50C2 98 40 108 66 88'),
  '~': D(72, 'M4 56C14 40 26 40 36 52C46 64 58 64 68 48'),
  '^': D(52, 'M6 30L26 0L46 30'),
};

export const HANDWRITING_STYLES: { id: HandwritingOptions['style']; label: string }[] = [
  { id: 'print', label: 'Print' },
  { id: 'slanted', label: 'Slanted' },
  { id: 'casual', label: 'Casual' },
];

export function normalizeHandwriting(input?: Partial<HandwritingOptions> | null): HandwritingOptions {
  const style = input?.style;
  return { style: style === 'slanted' || style === 'casual' ? style : 'print' };
}

/** Glyph definition for a character: the user's own definition wins, then the built-in set. */
export function glyphFor(char: string, custom?: Record<string, CustomGlyph> | null): GlyphDef | null {
  const own = custom?.[char];
  if (own && own.w > 0 && own.strokes.length && own.strokes.every(d => !!tryParsePath(d))) return { w: own.w, s: own.strokes };
  return HANDWRITING_GLYPHS[char] ?? null;
}

export interface CharCell { char: string; index: number; x: number; baseline: number; advance: number }

/** Character cells laid out exactly like the typography preview (same origin, advances and line height). */
export function layoutCells(text: string, fontSize: number, lineSpacing: number, advances: readonly number[]): CharCell[] {
  const cells: CharCell[] = [];
  const lines = text.split(/\r?\n/);
  let index = 0, advanceIndex = 0;
  lines.forEach((line, lineIndex) => {
    let x = 32;
    const baseline = 24 + fontSize + lineIndex * fontSize * lineSpacing / 100;
    for (const char of line) {
      const advance = advances[advanceIndex++] ?? fontSize * 0.6;
      cells.push({ char, index, x, baseline, advance });
      x += advance;
      index++;
    }
    if (lineIndex < lines.length - 1) index++;
  });
  return cells;
}

const DEFAULT_SHAPE: TextGlyphShape = { x: 0, y: 0, rotation: 0, scaleX: 100, scaleY: 100 };

/** The same per-character move/rotate/scale the typography uses, as a matrix. */
export function glyphMatrix(shape: TextGlyphShape | undefined, pivotX: number, pivotY: number): Matrix {
  const s = shape ?? DEFAULT_SHAPE;
  const a = s.rotation * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  const rot: Matrix = [cos, sin, -sin, cos, 0, 0];
  const scale: Matrix = [s.scaleX / 100, 0, 0, s.scaleY / 100, 0, 0];
  const around = (m: Matrix): Matrix => mul(mul([1, 0, 0, 1, pivotX, pivotY], m), [1, 0, 0, 1, -pivotX, -pivotY]);
  return mul([1, 0, 0, 1, s.x, s.y], around(mul(rot, scale)));
}

function noise(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

export interface HandwritingResult { strokes: TextStrokePath[]; missing: string[] }

export function handwritingStrokes(
  text: string, fontSize: number, lineSpacing: number, advances: readonly number[], glyphShapes: readonly TextGlyphShape[],
  optionsInput?: Partial<HandwritingOptions> | null, custom?: Record<string, CustomGlyph> | null, totalSeconds = 3,
): HandwritingResult {
  const options = normalizeHandwriting(optionsInput);
  const strokes: TextStrokePath[] = [];
  const missing: string[] = [];
  const capHeight = fontSize * 0.72;
  const scale = capHeight / 100;
  for (const cell of layoutCells(text, fontSize, lineSpacing, advances)) {
    if (/\s/.test(cell.char)) continue;
    const glyph = glyphFor(cell.char, custom);
    if (!glyph) { if (!missing.includes(cell.char)) missing.push(cell.char); continue; }
    const widthPx = glyph.w * scale;
    const squeeze = widthPx > cell.advance * 1.12 ? cell.advance * 1.12 / widthPx : 1;
    const sx = scale * squeeze;
    const left = cell.x + (cell.advance - glyph.w * sx) / 2;
    let local: Matrix = [sx, 0, 0, scale, left, cell.baseline - capHeight];
    if (options.style !== 'print') {
      const slant = options.style === 'slanted' ? -0.2 : -0.1;
      const jitter = options.style === 'casual' ? (noise(cell.index + 1) - 0.5) * 0.06 : 0;
      const lift = options.style === 'casual' ? (noise(cell.index + 17) - 0.5) * fontSize * 0.04 : 0;
      const about: Matrix = [1, 0, slant, 1, -slant * capHeight, 0];
      const rot: Matrix = [Math.cos(jitter), Math.sin(jitter), -Math.sin(jitter), Math.cos(jitter), 0, 0];
      const base: Matrix = [1, 0, 0, 1, 0, cell.baseline + lift];
      const unbase: Matrix = [1, 0, 0, 1, 0, -cell.baseline];
      local = mul(mul(mul(base, mul(about, rot)), unbase), local);
    }
    const matrix = mul(glyphMatrix(glyphShapes[cell.index], cell.x + cell.advance / 2, cell.baseline), local);
    glyph.s.forEach((d, i) => {
      const parsed = tryParsePath(d);
      if (!parsed) return;
      const subs = cleanPath(transformPath(parsed, matrix));
      if (!subs.length) return;
      strokes.push({
        id: `hw-${cell.index}-${i}`, name: `${cell.char} · stroke ${i + 1}`,
        d: serializePath(subs, 2), glyphIndex: cell.index,
        reverse: false, startPercent: 0, duration: 0.25, pauseAfter: 0.04, overlapNext: 0, closed: false, kind: 'handwriting',
      });
    });
  }
  const total = strokes.length || 1;
  for (const stroke of strokes) stroke.duration = Math.max(0.05, Number((totalSeconds / total).toFixed(3)));
  return { strokes, missing };
}

/** Validate a user-authored glyph definition (used when the user records their own handwriting). */
export function makeCustomGlyph(width: number, strokes: string[]): CustomGlyph | null {
  const valid = strokes.filter(d => !!tryParsePath(d));
  if (!valid.length || !(width > 0)) return null;
  return { w: Math.min(400, Math.max(8, width)), strokes: valid };
}

/** Normalise freehand strokes drawn over a cell into glyph units (0..w wide, cap top 0 / baseline 100). */
export function recordGlyph(strokes: readonly string[], cell: { x: number; baseline: number; advance: number }, fontSize: number): CustomGlyph | null {
  const capHeight = fontSize * 0.72, scale = 100 / capHeight;
  const m: Matrix = [scale, 0, 0, scale, -cell.x * scale, -(cell.baseline - capHeight) * scale];
  const out: string[] = [];
  for (const d of strokes) {
    const parsed = tryParsePath(d);
    if (parsed) out.push(serializePath(transformPath(parsed, m), 2));
  }
  return makeCustomGlyph(cell.advance * scale, out);
}

