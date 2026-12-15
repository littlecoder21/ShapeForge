import test from 'node:test';
import assert from 'node:assert/strict';
import type { TextShapeData, TextStrokePath, TextVectorGlyph } from '../../lib/shape/geometry';
import { cubicBezierAt, ease, EASINGS } from './easing';
import { buildSchedule, normalizeTimeline, progressAt, strokeProgress, wrapTime } from './strokeTimeline';
import { buildDrawingMarkup, DEFAULT_DRAWING_STYLE, htmlPlayer, resolveStrokeD, svgDocument } from './drawingMarkup';
import { classifyContours, outlineStrokes } from './outlineStrokes';
import { flatten, parsePath, pathLength, signedArea } from './pathMath';
import { CONTENT_VERSION, textContentOf } from './textContent';

const stroke = (i: number, patch: Partial<TextStrokePath> = {}): TextStrokePath => ({
  id: `s${i}`, name: `s${i}`, d: `M${i * 30} 10L${i * 30 + 20} 10`, reverse: false, startPercent: 0, duration: 1, pauseAfter: 0, overlapNext: 0, closed: false, ...patch,
});

test('easing endpoints are exact and every curve is monotonic', () => {
  for (const e of EASINGS) {
    assert.equal(ease(e.id, 0), 0); assert.equal(ease(e.id, 1), 1);
    let prev = 0;
    for (let i = 1; i <= 50; i++) { const v = ease(e.id, i / 50); assert.ok(v >= prev - 1e-9, `${e.id} monotonic`); prev = v; }
  }
  assert.ok(Math.abs(ease('linear', 0.37) - 0.37) < 1e-9);
  assert.ok(ease('ease-in', 0.3) < 0.3 && ease('ease-out', 0.3) > 0.3);
  assert.ok(Math.abs(cubicBezierAt(0.25, 0.1, 0.25, 1, 0.5) - 0.8024) < 0.002, 'matches the CSS "ease" curve');
});

test('sequential schedule honours duration, pause, overlap and delay', () => {
  const s = buildSchedule([stroke(0, { duration: 1, pauseAfter: 0.5 }), stroke(1, { duration: 2, overlapNext: 0.5 }), stroke(2, { duration: 1, delay: 0.25 })]);
  assert.deepEqual(s.items.map(i => [i.start, i.end]), [[0, 1], [1.5, 3.5], [3 + 0.25, 4.25]]);
  assert.equal(s.total, 4.25);
});

test('overlap can never exceed the stroke duration and hidden strokes take no time', () => {
  const s = buildSchedule([stroke(0, { duration: 1, overlapNext: 9 }), stroke(1, { visible: false, duration: 5 }), stroke(2, { duration: 1 })]);
  assert.equal(s.items.length, 2);
  assert.equal(s.items[1].start, 0);
  assert.equal(s.total, 1);
});

test('simultaneous, stagger and global speed', () => {
  const strokes = [stroke(0), stroke(1), stroke(2)];
  const sim = buildSchedule(strokes, { mode: 'simultaneous' });
  assert.deepEqual(sim.items.map(i => i.start), [0, 0, 0]);
  const stag = buildSchedule(strokes, { mode: 'stagger', stagger: 0.5 });
  assert.deepEqual(stag.items.map(i => i.start), [0, 0.5, 1]);
  const fast = buildSchedule(strokes, { speed: 2 });
  assert.equal(fast.total, 1.5);
  assert.equal(normalizeTimeline({ speed: -4, mode: 'nonsense' as never }).speed, 0.1);
});

test('progress is a pure function of time: scrubbing, clamping and looping are deterministic', () => {
  const s = buildSchedule([stroke(0, { easing: 'smooth' }), stroke(1)], { loop: true, loopPause: 1 });
  assert.equal(s.cycle, s.total + 1);
  assert.equal(strokeProgress(s.items[0], -3), 0);
  assert.equal(strokeProgress(s.items[0], 9), 1);
  const p = progressAt(s, 0.5);
  assert.ok(Math.abs(p.get('s0')! - 0.5) < 1e-6, 'smooth easing is symmetric');
  assert.equal(p.get('s1'), 0);
  assert.deepEqual([...progressAt(s, 0.5 + s.cycle, true)], [...progressAt(s, 0.5, true)]);
  assert.equal(wrapTime(s, 99, false), s.total);
  assert.equal(wrapTime(buildSchedule([]), 5, true), 0);
});

/* ───────────────────────── the dot leak ───────────────────────── */

test('regression: unstarted strokes are hidden by visibility, never by a dash that can paint a round-cap dot', () => {
  const m = buildDrawingMarkup({ strokes: [stroke(0), stroke(1), stroke(2)], style: DEFAULT_DRAWING_STYLE, playing: true });
  assert.doesNotMatch(m.body, /stroke-dasharray="100"/);
  assert.doesNotMatch(m.css + m.body, /text-stroke/);
  assert.match(m.css, /stroke-dasharray:100 200/);
  const frames = [...m.css.matchAll(/@keyframes ([\w-]+)\{([^]*?)\}\}?(?=@keyframes|<\/style>)/g)];
  assert.ok(frames.length >= 3, 'one keyframe set per stroke');
  // every stroke that starts later than 0 must begin (0%) hidden and stay hidden until its own start
  for (const [, name, body] of m.css.matchAll(/@keyframes ([\w-]+)\{(.*?)\}(?=@keyframes|<\/style>)/g).map(x => x as unknown as string[])) {
    assert.match(body, /^0%\{stroke-dashoffset:100;visibility:hidden/, `${name} starts hidden`);
  }
  assert.equal(m.skipped.length, 0);
});

test('regression: zero-length paths (the real source of stray dots) are skipped and reported, never drawn', () => {
  const m = buildDrawingMarkup({ strokes: [stroke(0), stroke(1, { d: 'M5 5L5 5', name: 'dot' }), stroke(2, { d: 'M9 9Z', name: 'closed dot' }), stroke(3, { d: 'garbage', name: 'bad' })], style: DEFAULT_DRAWING_STYLE, playing: true });
  assert.deepEqual(m.skipped, ['dot', 'closed dot', 'bad']);
  assert.equal(m.schedule.items.length, 1);
  assert.equal((m.body.match(/data-stroke-id/g) ?? []).length, 1);
  assert.equal(resolveStrokeD(stroke(9, { d: 'M1 1L1 1' })), null);
});

test('a static (not playing) drawing is plain finished strokes with no animation or dash at all', () => {
  const m = buildDrawingMarkup({ strokes: [stroke(0), stroke(1)], style: DEFAULT_DRAWING_STYLE, playing: false });
  assert.equal(m.css, '');
  assert.doesNotMatch(m.body, /animation|dasharray|dashoffset|visibility/);
  assert.match(m.body, /stroke-linecap="round"/);
});

test('frozen frame for scrubbing pauses the animation at the requested time', () => {
  const m = buildDrawingMarkup({ strokes: [stroke(0), stroke(1)], style: DEFAULT_DRAWING_STYLE, playing: true, time: 1.25 });
  assert.match(m.body, /--sf-delay:-1\.25s;--sf-state:paused/);
});

test('loop makes the animation infinite and reduced motion shows the finished drawing', () => {
  const m = buildDrawingMarkup({ strokes: [stroke(0)], timeline: { loop: true, loopPause: 0.5 }, style: DEFAULT_DRAWING_STYLE, playing: true });
  assert.match(m.body, /animation-iteration-count:infinite/);
  assert.match(m.css, /prefers-reduced-motion:reduce/);
});

test('per-stroke style, visibility, reverse/start and transforms are applied; unsafe values are not', () => {
  const m = buildDrawingMarkup({
    strokes: [
      stroke(0, { color: '#ff0000', width: 9, opacity: 0.5, cap: 'butt', join: 'miter' }),
      stroke(1, { visible: false }),
      stroke(2, { reverse: true, color: 'url(javascript:alert(1))', transform: 'translate(5 5)' }),
      stroke(3, { transform: 'javascript:evil()' }),
    ],
    style: DEFAULT_DRAWING_STYLE, playing: false,
  });
  assert.match(m.body, /stroke="#ff0000" stroke-width="9" stroke-linecap="butt" stroke-linejoin="miter" stroke-opacity="0.5"/);
  assert.doesNotMatch(m.body, /data-stroke-id="s1"/);
  assert.match(m.body, /d="M80 10L60 10" transform="translate\(5 5\)"/);
  assert.doesNotMatch(m.body, /javascript/);
});

test('variable-width brushes reveal their filled outline through a mask driven by the centre line', () => {
  const m = buildDrawingMarkup({
    strokes: [stroke(0, { fillD: 'M0 5L20 5L20 15L0 15Z', width: 6 })], style: DEFAULT_DRAWING_STYLE, playing: true,
  });
  assert.match(m.defs, /<mask id="[^"]+"/);
  assert.match(m.body, /mask="url\(#/);
  assert.match(m.defs, /data-sf-reveal="0"/);
});

test('animated, static and html-player exports all come from the same schedule', () => {
  const strokes = [stroke(0), stroke(1, { easing: 'smooth' })];
  const frame = { width: 120, height: 40 };
  const animated = buildDrawingMarkup({ strokes, style: DEFAULT_DRAWING_STYLE, playing: true });
  const still = buildDrawingMarkup({ strokes, style: DEFAULT_DRAWING_STYLE, playing: false });
  const svg = svgDocument(frame, '', animated);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="120" height="40" viewBox="0 0 120 40"><style>/);
  const html = htmlPlayer(frame, '<g/>', still, true, 'Demo <x>');
  assert.match(html, /<title>Demo &lt;x&gt;<\/title>/);
  assert.match(html, /id="sf-data"/);
  const data = JSON.parse(/<script type="application\/json" id="sf-data">(.*?)<\/script>/.exec(html)![1]);
  assert.equal(data.items.length, 2);
  assert.equal(data.total, still.schedule.total);
  assert.equal(data.loop, true);
  assert.deepEqual(data.items[1].b, [0.65, 0, 0.35, 1]);
  assert.match(html, /<noscript>|data-sf-reveal="1"/);
});

/* ───────────────────────── outline draw ───────────────────────── */

const circle = (cx: number, cy: number, r: number, ccw = false) => {
  const k = 0.5523 * r;
  return ccw
    ? `M${cx} ${cy - r}C${cx - k} ${cy - r} ${cx - r} ${cy - k} ${cx - r} ${cy}C${cx - r} ${cy + k} ${cx - k} ${cy + r} ${cx} ${cy + r}C${cx + k} ${cy + r} ${cx + r} ${cy + k} ${cx + r} ${cy}C${cx + r} ${cy - k} ${cx + k} ${cy - r} ${cx} ${cy - r}Z`
    : `M${cx} ${cy - r}C${cx + k} ${cy - r} ${cx + r} ${cy - k} ${cx + r} ${cy}C${cx + r} ${cy + k} ${cx + k} ${cy + r} ${cx} ${cy + r}C${cx - k} ${cy + r} ${cx - r} ${cy + k} ${cx - r} ${cy}C${cx - r} ${cy - k} ${cx - k} ${cy - r} ${cx} ${cy - r}Z`;
};
const glyph = (index: number, char: string, contourPaths: string[], transform = ''): TextVectorGlyph => ({ index, char, d: contourPaths.join(''), contourPaths, transform, contours: [], pivotX: 0, pivotY: 0 });
const O = (index: number, x = 50) => glyph(index, 'O', [circle(x, 50, 40), circle(x, 50, 20, true)]);

test('outline draw: counters are inner contours, drawn after the silhouette, with proportional durations', () => {
  const contours = classifyContours(O(0).contourPaths);
  assert.deepEqual(contours.map(c => c.outer), [true, false]);
  const { strokes } = outlineStrokes([O(0), O(1, 200)], undefined, 4);
  assert.equal(strokes.length, 4);
  assert.deepEqual(strokes.map(s => s.name.split(' · ')[1]), ['outer contour 1', 'inner contour 1', 'outer contour 1', 'inner contour 1']);
  const total = strokes.reduce((a, s) => a + s.duration, 0);
  assert.ok(Math.abs(total - 4) < 0.02);
  assert.ok(strokes[0].duration > strokes[1].duration, 'longer contour takes longer (constant pen speed)');
  assert.ok(strokes.every(s => s.kind === 'outline' && s.closed));
});

test('outline options: contour filter, direction, drawing order and start position', () => {
  const glyphs = [O(0), O(1, 200)];
  assert.equal(outlineStrokes(glyphs, { contours: 'outer' }).strokes.length, 2);
  assert.equal(outlineStrokes(glyphs, { contours: 'inner' }).strokes.length, 2);
  const names = (o: object) => outlineStrokes(glyphs, o).strokes.map(s => s.name.split(' · ')[1][0]);
  assert.deepEqual(names({ order: 'outer-first' }), ['o', 'o', 'i', 'i']);
  assert.deepEqual(names({ order: 'inner-first' }), ['i', 'i', 'o', 'o']);
  const ids = (o: object) => outlineStrokes(glyphs, o).strokes.map(s => s.glyphIndex);
  assert.deepEqual(ids({ order: 'reverse' }), [1, 1, 0, 0]);
  for (const direction of ['clockwise', 'counterclockwise'] as const) {
    const areas = outlineStrokes(glyphs, { direction }).strokes.map(s => signedArea(flatten(parsePath(s.d)[0])));
    assert.ok(areas.every(a => direction === 'clockwise' ? a > 0 : a < 0), direction);
  }
  const topStart = outlineStrokes([O(0)], { contours: 'outer', start: 'top' }).strokes[0];
  const p = parsePath(topStart.d)[0].segs[0].a;
  assert.ok(Math.abs(p.x - 50) < 1.5 && Math.abs(p.y - 10) < 0.5, `top start, got ${p.x},${p.y}`);
  const leftStart = parsePath(outlineStrokes([O(0)], { contours: 'outer', start: 'left' }).strokes[0].d)[0].segs[0].a;
  assert.ok(Math.abs(leftStart.x - 10) < 0.5);
});

test('outline strokes bake the glyph transform and keep the contour length', () => {
  const moved = glyph(0, 'O', [circle(50, 50, 40)], 'translate(100 0) translate(0 0) rotate(0) scale(1 1)');
  const [s] = outlineStrokes([moved], { contours: 'outer' }).strokes;
  assert.equal(s.transform, undefined);
  const base = pathLength(parsePath(circle(50, 50, 40)));
  assert.ok(Math.abs(pathLength(parsePath(s.d)) - base) < 0.5);
  assert.ok(parsePath(s.d)[0].segs[0].a.x > 100);
});

/* ───────────────────── older saved projects ───────────────────── */

const LEGACY_CONTENT = '<style>@keyframes text-stroke{from{stroke-dashoffset:100}to{stroke-dashoffset:0}}@media(prefers-reduced-motion:reduce){[data-stroke-id]{animation-duration:.01ms!important;animation-delay:0s!important}}</style>'
  + '<g fill="none"><path d="M0 0" data-glyph="0"/></g>'
  + '<path d="M10 10L60 10" fill="none" stroke="#69dfb5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" style="animation:text-stroke 1s linear 0s both" data-stroke-id="a" data-stroke-order="1"/>'
  + '<path d="M10 30L60 30" fill="none" stroke="#69dfb5" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" style="animation:text-stroke 1s linear 1s both" data-stroke-id="b" data-stroke-order="2"/>';

test('regression: projects saved with the old markup are repaired on load, so they stop showing dots', () => {
  const text = {
    value: 'x', font: 'x', fontSize: 40, weight: '400', italic: false, fill: '#fff', stroke: '#69dfb5', strokeWidth: 3, draw: true, animationPlaying: true,
    duration: 2, letterSpacing: 0, lineSpacing: 130, glyphShapes: [], width: 100, height: 60, content: LEGACY_CONTENT, vectorGlyphs: [],
    strokePaths: [stroke(0, { id: 'a', d: 'M10 10L60 10' }), stroke(1, { id: 'b', d: 'M10 30L60 30', duration: 1 })],
  } satisfies TextShapeData;
  const fixed = textContentOf(text);
  assert.doesNotMatch(fixed, /stroke-dasharray="100" stroke-dashoffset="100"/);
  assert.doesNotMatch(fixed, /@keyframes text-stroke/);
  assert.match(fixed, /visibility:hidden/);
  assert.match(fixed, /<g fill="none"><path d="M0 0" data-glyph="0"\/><\/g>/, 'typography markup is untouched');
  assert.equal((fixed.match(/data-stroke-id/g) ?? []).length, 2);
  assert.equal(textContentOf(text), fixed, 'repair is cached');
  const current = { ...text, contentVersion: CONTENT_VERSION };
  assert.equal(textContentOf(current), LEGACY_CONTENT, 'current content is never rewritten');
  assert.equal(textContentOf({ ...text, draw: false }), LEGACY_CONTENT);
});
