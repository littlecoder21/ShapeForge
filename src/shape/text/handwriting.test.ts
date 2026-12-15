import test from 'node:test';
import assert from 'node:assert/strict';
import { glyphFor, handwritingStrokes, HANDWRITING_GLYPHS, layoutCells, makeCustomGlyph, recordGlyph } from './handwriting';
import { bboxOf, parsePath, pathLength, subpathLength } from './pathMath';

const ADV = new Array(40).fill(60);
const glyphBox = (char: string) => bboxOf(HANDWRITING_GLYPHS[char].s.flatMap(d => parsePath(d)))!;

test('every letter, digit and common punctuation mark has a hand-built construction', () => {
  const wanted = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,!?:;-_\'"()[]/\\|+=*<>#%&$@~^';
  for (const char of wanted) assert.ok(HANDWRITING_GLYPHS[char], `missing glyph for ${char}`);
});

test('every stroke parses, has real length, and none can render as a dot', () => {
  for (const [char, def] of Object.entries(HANDWRITING_GLYPHS)) {
    assert.ok(def.w > 0, char);
    for (const d of def.s) {
      const subs = parsePath(d);
      assert.ok(subs.length >= 1, `${char}: ${d}`);
      const length = subs.reduce((a, sp) => a + subpathLength(sp), 0);
      assert.ok(length >= 2.9, `${char} stroke too short (${length}) and would draw as a dot: ${d}`);
    }
  }
});

test('lowercase letters are their own constructions, not scaled-down capitals', () => {
  const isLowercaseBody = (c: string) => 'acemnorsuvwxz'.includes(c);
  for (const c of 'acemnorsuvwxz') {
    const box = glyphBox(c);
    assert.ok(box.y >= 26, `${c} body starts at the x-height line (top ${box.y})`);
    assert.ok(box.y + box.h <= 104, `${c} sits on the baseline`);
  }
  for (const c of 'bdfhklt') assert.ok(glyphBox(c).y < 20, `${c} has an ascender`);
  for (const c of 'gjpqy') assert.ok(glyphBox(c).y + glyphBox(c).h > 112, `${c} has a descender`);
  // every lowercase letter has its own data (never derived from the capital's strokes) ...
  for (const c of 'abcdefghijklmnopqrstuvwxyz') assert.notDeepEqual(HANDWRITING_GLYPHS[c].s, HANDWRITING_GLYPHS[c.toUpperCase()].s, c);
  // ... and the letters whose lowercase form is a different construction really are different shapes
  for (const c of 'abdegqrt') {
    const lower = HANDWRITING_GLYPHS[c], upper = HANDWRITING_GLYPHS[c.toUpperCase()];
    const sameStructure = lower.s.length === upper.s.length && lower.s.every((d, i) => d.replace(/[\d.\-]+/g, '#') === upper.s[i].replace(/[\d.\-]+/g, '#'));
    assert.equal(sameStructure, false, `${c} is not just a smaller ${c.toUpperCase()}`);
  }
  assert.ok(isLowercaseBody('a'));
  assert.equal(HANDWRITING_GLYPHS.a.s.length, 2, 'a = bowl then stem');
  assert.equal(HANDWRITING_GLYPHS.A.s.length, 2, 'A = diagonals then crossbar');
  assert.notDeepEqual(HANDWRITING_GLYPHS.a.s, HANDWRITING_GLYPHS.A.s);
});

test('natural stroke order: stems before bowls, bodies before crossbars, dots last', () => {
  assert.match(HANDWRITING_GLYPHS.H.s[2], /^M10 50L66 50$/, 'H crossbar is last');
  assert.match(HANDWRITING_GLYPHS.b.s[0], /^M10 0L10 100$/, 'b stem first');
  assert.match(HANDWRITING_GLYPHS.i.s[1], /^M12 10/, 'i dot is the last stroke');
  assert.match(HANDWRITING_GLYPHS.t.s[1], /^M2 36/, 't crossbar after the stem');
});

test('handwritingStrokes places real strokes in reading order with stable ids', () => {
  const { strokes, missing } = handwritingStrokes('Hi\nok', 100, 130, ADV, [], undefined, undefined, 4);
  assert.deepEqual(missing, []);
  assert.deepEqual(strokes.map(s => s.id).slice(0, 4), ['hw-0-0', 'hw-0-1', 'hw-0-2', 'hw-1-0']);
  assert.ok(strokes.every(s => s.kind === 'handwriting' && !s.closed && !s.transform));
  const total = strokes.reduce((a, s) => a + s.duration, 0);
  assert.ok(Math.abs(total - 4) < 0.05);
  const second = strokes.filter(s => s.glyphIndex! >= 3);
  const firstLine = bboxOf(strokes.filter(s => s.glyphIndex! < 2).flatMap(s => parsePath(s.d)))!;
  const secondLine = bboxOf(second.flatMap(s => parsePath(s.d)))!;
  assert.ok(secondLine.y > firstLine.y + 80, 'second line sits below the first');
});

test('glyphs are centred in their advance cell and wide glyphs are squeezed instead of overlapping', () => {
  const { strokes } = handwritingStrokes('W', 100, 130, [40], [], undefined, undefined, 1);
  const box = bboxOf(strokes.flatMap(s => parsePath(s.d)))!;
  assert.ok(box.w <= 40 * 1.13, `W squeezed to ${box.w}`);
  const mid = handwritingStrokes('I', 100, 130, [100], [], undefined, undefined, 1).strokes;
  const ib = bboxOf(mid.flatMap(s => parsePath(s.d)))!;
  assert.ok(Math.abs(ib.x + ib.w / 2 - (32 + 50)) < 1, 'I centred in its cell');
});

test('per-character move / rotate / scale from the character editor carries over to the strokes', () => {
  const plain = handwritingStrokes('T', 100, 130, [80], [], undefined, undefined, 1).strokes;
  const moved = handwritingStrokes('T', 100, 130, [80], [{ x: 30, y: -10, rotation: 0, scaleX: 100, scaleY: 100 }], undefined, undefined, 1).strokes;
  const a = bboxOf(plain.flatMap(s => parsePath(s.d)))!, b = bboxOf(moved.flatMap(s => parsePath(s.d)))!;
  assert.ok(Math.abs(b.x - a.x - 30) < 0.1 && Math.abs(b.y - a.y + 10) < 0.1);
  const big = handwritingStrokes('T', 100, 130, [80], [{ x: 0, y: 0, rotation: 0, scaleX: 200, scaleY: 200 }], undefined, undefined, 1).strokes;
  assert.ok(bboxOf(big.flatMap(s => parsePath(s.d)))!.h > a.h * 1.9);
});

test('styles change the writing, and "casual" is deterministic', () => {
  const geo = (style: 'print' | 'slanted' | 'casual') => handwritingStrokes('ab', 100, 130, ADV, [], { style }, undefined, 1).strokes.map(s => s.d).join('|');
  assert.notEqual(geo('print'), geo('slanted'));
  assert.notEqual(geo('print'), geo('casual'));
  assert.equal(geo('casual'), geo('casual'));
});

test('characters with no handwriting set are reported, not silently dropped or faked', () => {
  const { strokes, missing } = handwritingStrokes('aع字', 100, 130, ADV, [], undefined, undefined, 1);
  assert.deepEqual(missing, ['ع', '字']);
  assert.equal(strokes.every(s => s.glyphIndex === 0), true);
});

test('custom glyphs: users can define or override characters; invalid definitions are ignored', () => {
  const custom = { a: { w: 50, strokes: ['M0 0L50 100'] }, 'ع': { w: 60, strokes: ['M0 50C20 0 40 0 60 50'] } };
  assert.equal(glyphFor('a', custom)!.s[0], 'M0 0L50 100');
  assert.ok(glyphFor('ع', custom));
  assert.equal(glyphFor('a', { a: { w: 50, strokes: ['nonsense'] } })!.s.length, 2, 'falls back to the built-in glyph');
  const { strokes, missing } = handwritingStrokes('aع', 100, 130, ADV, [], undefined, custom, 1);
  assert.deepEqual(missing, []);
  assert.equal(strokes.length, 2);
  assert.equal(makeCustomGlyph(10, ['bad']), null);
  assert.equal(makeCustomGlyph(0, ['M0 0L5 5']), null);
});

test('recording a glyph from freehand strokes normalises it to glyph units', () => {
  const cell = { x: 32, baseline: 24 + 100, advance: 60 };
  const capHeight = 72;
  const top = cell.baseline - capHeight;
  const g = recordGlyph([`M${cell.x} ${top}L${cell.x + 30} ${cell.baseline}`], cell, 100)!;
  assert.ok(Math.abs(g.w - 60 / 0.72) < 0.1);
  const box = bboxOf(g.strokes.flatMap(d => parsePath(d)))!;
  assert.ok(Math.abs(box.y) < 0.1 && Math.abs(box.y + box.h - 100) < 0.1);
  assert.ok(pathLength(parsePath(g.strokes[0])) > 90);
  assert.equal(recordGlyph(['junk'], cell, 100), null);
});

test('layout matches the typography preview: x starts at 32, baseline at 24 + fontSize', () => {
  const cells = layoutCells('ab\nc', 50, 120, [10, 20, 30]);
  assert.deepEqual(cells.map(c => [c.char, c.index, c.x, c.baseline]), [['a', 0, 32, 74], ['b', 1, 42, 74], ['c', 3, 32, 134]]);
});
