import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bboxOf, cleanPath, cubicPoint, joinPaths, mul, parsePath, parseTransform, pathLength, pointAtLength, reverseSubpath, rotateClosed,
  serializePath, strokeVariant, subpathLength, transformPath, trimSubpath, tryParsePath, isValidPathData, type Subpath,
} from './pathMath';

const near = (a: number, b: number, eps = 1e-3, msg?: string) => assert.ok(Math.abs(a - b) <= eps, msg ?? `${a} !≈ ${b}`);
const only = (d: string): Subpath => { const s = parsePath(d); assert.equal(s.length, 1); return s[0]; };

test('path data parses to exact cubics and serialises back without resampling', () => {
  const d = 'M10 10L50 10C70 10 70 40 50 40L10 40Z';
  const subs = parsePath(d);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].closed, true);
  const again = parsePath(serializePath(subs));
  assert.equal(again[0].segs.length, subs[0].segs.length);
  subs[0].segs.forEach((seg, i) => {
    for (const t of [0, 0.3, 0.7, 1]) {
      const p = cubicPoint(seg, t), q = cubicPoint(again[0].segs[i], t);
      near(p.x, q.x); near(p.y, q.y);
    }
  });
});

test('relative, smooth and shorthand commands and arcs are converted exactly', () => {
  const rel = only('m10 10 l20 0 v20 h-20 z');
  near(subpathLength(rel), 80);
  const arc = only('M0 0A10 10 0 0 1 20 0');
  assert.ok(arc.segs.length >= 2);
  for (const seg of arc.segs) for (const t of [0.25, 0.5, 0.75]) {
    const p = cubicPoint(seg, t);
    near(Math.hypot(p.x - 10, p.y), 10, 0.02, 'arc points stay on the circle');
  }
  const circle = only('M50 0A50 50 0 1 1 49.99 0Z');
  near(subpathLength(circle) / (2 * Math.PI * 50), 1, 0.002);
  const smooth = only('M0 0C10 0 20 10 20 20S30 40 40 40');
  assert.equal(smooth.segs.length, 2);
  near(smooth.segs[1].b.x, 20 + (20 - 20)); near(smooth.segs[1].b.y, 30);
});

test('malformed path data is rejected instead of silently half-parsed', () => {
  assert.equal(isValidPathData('hello'), false);
  assert.equal(isValidPathData(''), false);
  assert.equal(isValidPathData('L10 10'), false);
  assert.equal(isValidPathData('M10 10 L'), false);
  assert.equal(isValidPathData('M10 10 L20 20'), true);
  assert.equal(tryParsePath('M0 0 X5'), null);
});

test('trimming a curved stroke is exact: ends sit on the original curve at the requested arc lengths', () => {
  const sp = only('M0 0C40 0 40 60 80 60C120 60 120 0 160 0');
  const total = subpathLength(sp);
  const from = total * 0.3, to = total * 0.8;
  const trimmed = trimSubpath(sp, from, to);
  near(subpathLength(trimmed), to - from, 0.05);
  const a = pointAtLength(sp, from).point, b = pointAtLength(sp, to).point;
  near(trimmed.segs[0].a.x, a.x, 0.02); near(trimmed.segs[0].a.y, a.y, 0.02);
  const end = trimmed.segs[trimmed.segs.length - 1].d;
  near(end.x, b.x, 0.02); near(end.y, b.y, 0.02);
  assert.ok(trimmed.segs.some(s => !s.line), 'curves stay curves');
});

test('reversing keeps length and geometry and is its own inverse', () => {
  const sp = only('M0 0L30 0C50 0 50 30 30 30L0 30');
  const rev = reverseSubpath(sp);
  near(subpathLength(rev), subpathLength(sp));
  near(rev.segs[0].a.x, 0); near(rev.segs[0].a.y, 30);
  const back = reverseSubpath(rev);
  back.segs.forEach((seg, i) => { near(seg.a.x, sp.segs[i].a.x); near(seg.d.y, sp.segs[i].d.y); near(seg.b.x, sp.segs[i].b.x); });
});

test('restarting a closed contour keeps its length and moves only the start point', () => {
  const sp = only('M0 0L100 0L100 100L0 100Z');
  const rotated = rotateClosed(sp, 150);
  near(subpathLength(rotated), 400);
  near(rotated.segs[0].a.x, 100); near(rotated.segs[0].a.y, 50);
  assert.equal(rotated.closed, true);
});

test('strokeVariant: open stroke start trims, reverse runs backwards, closed loops restart', () => {
  assert.equal(strokeVariant('M0 0L100 0', false, 0, false), 'M0 0L100 0');
  assert.equal(strokeVariant('M0 0L100 0', false, 30, false), 'M30 0L100 0');
  assert.equal(strokeVariant('M0 0L100 0', true, 0, false), 'M100 0L0 0');
  assert.equal(strokeVariant('M0 0L100 0', true, 30, false), 'M30 0L0 0');
  const loop = strokeVariant('M0 0L100 0L100 100L0 100Z', false, 25, true);
  const subs = parsePath(loop);
  near(subpathLength(subs[0]), 400, 0.05);
  near(subs[0].segs[0].a.x, 100); near(subs[0].segs[0].a.y, 0);
  const rev = parsePath(strokeVariant('M0 0L100 0L100 100L0 100Z', true, 0, true));
  near(rev[0].segs[0].a.x, 0); near(rev[0].segs[0].a.y, 0); near(rev[0].segs[0].d.y, 100);
  assert.equal(strokeVariant('not a path', true, 0, false), 'not a path');
});

test('cleanPath drops sub-paths that would render as a dot and zero-length segments', () => {
  const cleaned = cleanPath(parsePath('M5 5Z M6 6L6 6 M1 1L2 2 L2 2'));
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].segs.length, 1);
});

test('joining keeps curves: touching strokes merge, separate ones stay separate sub-paths', () => {
  const a = parsePath('M0 0C10 0 10 10 20 10');
  const b = parsePath('M20 10C30 10 30 0 40 0');
  const merged = joinPaths(a, b);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].segs.length, 2);
  assert.ok(merged[0].segs.every(s => !s.line));
  const far = joinPaths(a, parsePath('M100 100L120 100'));
  assert.equal(far.length, 2);
});

test('transforms: parsed lists compose in order and apply to every control point', () => {
  const m = parseTransform('translate(10 20) scale(2)')!;
  assert.deepEqual(m.map(v => Math.round(v * 1000) / 1000), [2, 0, 0, 2, 10, 20]);
  assert.equal(parseTransform('wobble(3)'), null);
  assert.equal(parseTransform('rotate(abc)'), null);
  const rot = parseTransform('rotate(90 10 10)')!;
  const moved = transformPath(parsePath('M20 10L20 10.0001'), rot);
  near(moved[0].segs[0].a.x, 10, 1e-6); near(moved[0].segs[0].a.y, 20, 1e-6);
  assert.deepEqual(mul([1, 0, 0, 1, 0, 0], m), m);
});

test('bounding box uses curve extrema, not control points', () => {
  const box = bboxOf(parsePath('M0 0C0 100 100 100 100 0'))!;
  near(box.x, 0); near(box.w, 100); near(box.h, 75, 0.1);
  assert.equal(bboxOf([]), null);
  near(pathLength(parsePath('M0 0L3 4')), 5);
});
