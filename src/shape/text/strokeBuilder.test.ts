import test from 'node:test';
import assert from 'node:assert/strict';
import type { TextStrokePath, TextVectorGlyph } from '../../lib/shape/geometry';
import { applyEdits, applyOrder, bakeStroke, bakeTransform, buildStrokes, duplicateStroke, freezeStrokes, joinStrokes, reverseStrokeGeometry, splitStroke, validatePath, type StrokeSource } from './strokeBuilder';
import { parsePath, pathLength } from './pathMath';
import { buildTextData } from './textContent';

const base = (patch: Partial<StrokeSource> = {}): StrokeSource => ({
  mode: 'handwriting', text: 'Hi', fontSize: 100, lineSpacing: 130, advances: [60, 30], glyphShapes: [], vectorGlyphs: [], totalSeconds: 3, ...patch,
});
const stroke = (id: string, d: string, patch: Partial<TextStrokePath> = {}): TextStrokePath => ({ id, name: id, d, reverse: false, startPercent: 0, duration: 1, pauseAfter: 0, overlapNext: 0, closed: false, ...patch });
const circle: TextVectorGlyph = { index: 0, char: 'O', d: '', contourPaths: ['M50 10C72 10 90 28 90 50C90 72 72 90 50 90C28 90 10 72 10 50C10 28 28 10 50 10Z', 'M50 30C61 30 70 39 70 50C70 61 61 70 50 70C39 70 30 61 30 50C30 39 39 30 50 30Z'], transform: '', contours: [], pivotX: 0, pivotY: 0 };

test('modes: handwriting and outline generate strokes, custom generates none', () => {
  assert.equal(buildStrokes(base()).strokes.length, 3 + 2);
  assert.equal(buildStrokes(base({ mode: 'outline', vectorGlyphs: [circle] })).strokes.length, 2);
  assert.equal(buildStrokes(base({ mode: 'custom' })).strokes.length, 0);
  assert.deepEqual(buildStrokes(base({ text: 'a ع' })).missing, ['ع']);
});

test('removed strokes disappear, custom strokes follow the generated ones, edits are applied by id', () => {
  const custom = [stroke('mine', 'M0 0L50 50')];
  const result = buildStrokes(base({ removedStrokes: ['hw-0-1'], customStrokes: custom, strokeEdits: { 'hw-0-0': { duration: 9, color: '#f00', easing: 'smooth', visible: false } } }));
  const ids = result.strokes.map(s => s.id);
  assert.deepEqual(ids, ['hw-0-0', 'hw-0-2', 'hw-1-0', 'hw-1-1', 'mine']);
  assert.equal(result.strokes[0].duration, 9);
  assert.equal(result.strokes[0].visible, false);
  assert.equal(result.strokes[4].kind, 'custom');
});

test('edits cannot change identity, and unknown ids are ignored', () => {
  const out = applyEdits([stroke('a', 'M0 0L9 9')], { a: { id: 'hacked', kind: 'outline', name: 'renamed' }, zzz: { name: 'ghost' } });
  assert.equal(out[0].id, 'a'); assert.equal(out[0].name, 'renamed'); assert.equal(out[0].kind, undefined);
});

test('saved order is honoured and strokes added later keep their place next to their neighbours', () => {
  const generated = ['a', 'b', 'c', 'd'].map(id => stroke(id, 'M0 0L9 9'));
  assert.deepEqual(applyOrder(generated, ['d', 'c', 'b', 'a']).map(s => s.id), ['d', 'c', 'b', 'a']);
  assert.deepEqual(applyOrder(generated, ['a', 'c', 'd']).map(s => s.id), ['a', 'b', 'c', 'd']);
  // c and d were not in the saved order: each follows the stroke that precedes it in the generated sequence
  assert.deepEqual(applyOrder(generated, ['b', 'a']).map(s => s.id), ['b', 'c', 'd', 'a']);
  assert.deepEqual(applyOrder(generated, []).map(s => s.id), ['a', 'b', 'c', 'd']);
});

test('regenerating after a text change keeps the edits that still match', () => {
  const edits = { 'hw-0-0': { duration: 7 } };
  const before = buildStrokes(base({ strokeEdits: edits })).strokes;
  const after = buildStrokes(base({ text: 'Hix', advances: [60, 30, 50], strokeEdits: edits })).strokes;
  assert.equal(before[0].duration, 7); assert.equal(after[0].duration, 7);
  assert.equal(after.length, before.length + 2);
});

test('split keeps both halves on the original curve and the total length', () => {
  const original = stroke('s', 'M0 0C40 0 40 60 80 60C120 60 120 0 160 0', { duration: 2 });
  const [a, b] = splitStroke(original, 0.4)!;
  const total = pathLength(parsePath(original.d));
  assert.ok(Math.abs(pathLength(parsePath(a.d)) + pathLength(parsePath(b.d)) - total) < 0.05);
  assert.ok(Math.abs(pathLength(parsePath(a.d)) - total * 0.4) < 0.1);
  const aEnd = parsePath(a.d)[0].segs.at(-1)!.d, bStart = parsePath(b.d)[0].segs[0].a;
  assert.ok(Math.hypot(aEnd.x - bStart.x, aEnd.y - bStart.y) < 1e-6);
  assert.ok(parsePath(a.d)[0].segs.some(s => !s.line), 'still curves');
  assert.ok(Math.abs(a.duration + b.duration - 2) < 0.01);
  assert.notEqual(a.id, b.id);
  assert.equal(splitStroke(stroke('multi', 'M0 0L9 9M20 20L40 40'), 0.5), null);
  assert.equal(splitStroke(stroke('tiny', 'M0 0L0.1 0'), 0.5), null);
});

test('join merges touching strokes into one continuous curve and keeps separate ones intact', () => {
  const a = stroke('a', 'M0 0C10 0 10 10 20 10'), b = stroke('b', 'M20 10C30 10 30 0 40 0', { pauseAfter: 0.3 });
  const joined = joinStrokes(a, b)!;
  assert.equal(parsePath(joined.d).length, 1);
  assert.equal(parsePath(joined.d)[0].segs.length, 2);
  assert.equal(joined.duration, 2); assert.equal(joined.pauseAfter, 0.3);
  assert.equal(parsePath(joinStrokes(a, stroke('c', 'M90 90L99 99'))!.d).length, 2);
  assert.equal(joinStrokes(a, stroke('bad', 'nope')), null);
});

test('reverse, duplicate, transform baking and freezing keep geometry exact', () => {
  const s = stroke('s', 'M0 0C10 0 10 10 20 10');
  const r = reverseStrokeGeometry(s);
  assert.equal(parsePath(r.d)[0].segs[0].a.x, 20);
  assert.ok(Math.abs(pathLength(parsePath(r.d)) - pathLength(parsePath(s.d))) < 1e-6);
  const copy = duplicateStroke(s, 5, 7);
  assert.notEqual(copy.id, s.id);
  assert.equal(parsePath(copy.d)[0].segs[0].a.x, 5); assert.equal(parsePath(copy.d)[0].segs[0].a.y, 7);
  const baked = bakeTransform(s, [2, 0, 0, 2, 10, 0]);
  assert.equal(parsePath(baked.d)[0].segs[0].a.x, 10);
  assert.ok(freezeStrokes(buildStrokes(base()).strokes).every(x => x.kind === 'custom'));
  assert.equal(validatePath('M0 0L5 5'), null);
  assert.match(validatePath('M0 0 Q')!, /number/);
});

test('end to end: the saved text data round-trips through JSON and rebuilds identical markup', () => {
  const source = base({ strokeEdits: { 'hw-0-0': { easing: 'smooth', duration: 2 } }, strokeOrder: undefined, removedStrokes: ['hw-1-1'] });
  const { strokes } = buildStrokes(source);
  const input = {
    value: 'Hi', font: 'Inter', fontSize: 100, weight: '400', italic: false, fill: '#fff', stroke: '#69dfb5', strokeWidth: 3, draw: true, animationPlaying: true, duration: 3,
    letterSpacing: 0, lineSpacing: 130, glyphShapes: [], advances: [60, 30], vectorGlyphs: [], strokes, drawMode: 'handwriting' as const,
    timeline: { mode: 'sequential' as const, speed: 1.5, stagger: 0.1, loop: true, loopPause: 0.4 }, strokeEdits: source.strokeEdits ?? undefined, removedStrokes: ['hw-1-1'],
  };
  const data = buildTextData(input);
  const restored = JSON.parse(JSON.stringify(data));
  assert.equal(JSON.stringify(restored), JSON.stringify(data), 'nothing is lost or changed by saving and loading');
  assert.equal(restored.contentVersion, 2);
  assert.equal(restored.timeline.loop, true);
  assert.doesNotMatch(restored.content, /<text/, 'drawn handwriting hides the typed text');
  assert.equal(buildTextData({ ...input, time: null }).content, data.content, 'markup is deterministic');
  const filled = buildTextData({ ...input, drawMode: 'custom', strokes: [stroke('x', 'M0 0L80 0')], underlay: true });
  assert.match(filled.content, /<text/);
  assert.equal(buildTextData({ ...input, drawMode: 'custom', strokes: [stroke('x', 'M0 0L80 0')], underlay: false }).content.includes('<text'), false);
  assert.match(buildTextData({ ...input, draw: false }).content, /<text/);
});

test('baking a stroke applies reverse, start point and transform so split/join match what is drawn', () => {
  const s = stroke('s', 'M0 0L100 0', { reverse: true, startPercent: 20, transform: 'translate(10 5)' });
  const baked = bakeStroke(s);
  assert.equal(baked.reverse, false); assert.equal(baked.startPercent, 0); assert.equal(baked.transform, undefined);
  const seg = parsePath(baked.d)[0].segs[0];
  assert.equal(seg.a.x, 30); assert.equal(seg.a.y, 5); assert.equal(seg.d.x, 10);
  assert.equal(bakeStroke(stroke('z', 'M1 1L1 1')).d, 'M1 1L1 1', 'undrawable strokes are returned unchanged');
  const parts = splitStroke(bakeStroke(s), 0.5)!;
  assert.ok(Math.abs(parsePath(parts[0].d)[0].segs[0].a.x - 30) < 1e-6);
});

test('stroke markers follow the drawn direction and numbering skips hidden strokes', async () => {
  const { strokeMarkers, markersMarkup } = await import('./strokeMarkers');
  const list = [stroke('a', 'M0 0L10 0'), stroke('b', 'M50 50L60 50', { visible: false }), stroke('c', 'M0 20L10 20', { reverse: true })];
  const markers = strokeMarkers(list);
  assert.deepEqual(markers.map(m => [m.id, m.order]), [['a', 1], ['c', 2]]);
  assert.deepEqual([markers[1].start.x, markers[1].end.x], [10, 0]);
  const svg = markersMarkup(list, 'c');
  assert.match(svg, /#ffd166/);
  assert.equal((svg.match(/<circle/g) ?? []).length, 2);
});
