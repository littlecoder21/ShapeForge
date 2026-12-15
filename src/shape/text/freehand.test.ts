import test from 'node:test';
import assert from 'node:assert/strict';
import { BRUSHES, DrawSession, StrokeSampler, brushPreset, dedupe, finalizeStroke, fitCurve, needsOutline, normalizeBrush, readPressure, simplifyRdp, smoothPoints, variableWidthOutline, widthProfile, type InkPoint } from './freehand';
import { bboxOf, parsePath, pathLength, tryParsePath } from './pathMath';

const pt = (x: number, y: number, p = 0.5): InkPoint => ({ x, y, p });
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const wavy = (n = 120) => Array.from({ length: n }, (_, i) => pt(i * 3, 40 + Math.sin(i / 8) * 25));

test('pressure: mouse and information-free touch are neutral; a pen reports its real pressure', () => {
  assert.equal(readPressure({ pointerType: 'mouse', pressure: 0.5 }), 0.5);
  assert.equal(readPressure({ pointerType: 'mouse', pressure: 0 }), 0.5);
  assert.equal(readPressure({ pointerType: 'touch', pressure: 0 }), 0.5);
  assert.equal(readPressure({ pointerType: 'touch', pressure: 1 }), 0.5);
  assert.equal(readPressure({ pointerType: 'pen', pressure: 0.8 }), 0.8);
  assert.equal(readPressure({ pointerType: 'pen', pressure: 4 }), 1);
  assert.equal(readPressure({ pointerType: 'pen', pressure: 0 }), 0.5);
  assert.equal(readPressure({}), 0.5);
});

test('brush presets are complete and normalisation clamps unsafe values', () => {
  assert.ok(BRUSHES.length >= 9);
  for (const b of BRUSHES) { const full = brushPreset(b.id); assert.equal(full.id, b.id); assert.ok(full.width > 0 && full.opacity > 0); }
  const n = normalizeBrush({ id: 'nope', width: 9999, opacity: -3, smoothing: 7, cap: 'weird' as never, join: 'weird' as never, nibAngle: Number.NaN });
  assert.equal(n.id, 'pen'); assert.equal(n.width, 80); assert.equal(n.opacity, 0.05); assert.equal(n.smoothing, 1);
  assert.equal(n.cap, 'round'); assert.equal(n.join, 'round'); assert.equal(n.nibAngle, 40);
  assert.equal(needsOutline(brushPreset('pen')), false);
  for (const id of ['calligraphy', 'ink', 'variable', 'pencil']) assert.equal(needsOutline(brushPreset(id)), true, id);
});

test('stabilisation damps hand jitter and duplicate samples are dropped', () => {
  const jitter = (stab: number) => {
    seed = 11;
    const s = new StrokeSampler({ stabilization: stab, smoothing: 0, minDistance: 0.01 });
    for (let i = 0; i < 200; i++) s.add(i * 2, 50 + (rand() - 0.5) * 14);
    const ys = s.points.map(p => p.y); const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
    return Math.sqrt(ys.reduce((a, y) => a + (y - mean) ** 2, 0) / ys.length);
  };
  assert.ok(jitter(0.9) < jitter(0) * 0.6, 'stabilised stroke wobbles less');
  const s = new StrokeSampler({ stabilization: 0, smoothing: 0, minDistance: 1 });
  assert.equal(s.add(0, 0), true); assert.equal(s.add(0.2, 0.2), false); assert.equal(s.add(5, 5), true);
  assert.equal(s.add(Number.NaN, 1), false);
  assert.equal(s.length, 2);
});

test('live preview is always valid path data and grows incrementally', () => {
  const s = new StrokeSampler({ stabilization: 0.2, smoothing: 0.3 });
  assert.equal(s.previewPath(), '');
  let last = 0;
  for (const p of wavy(60)) {
    s.add(p.x, p.y);
    const d = s.previewPath();
    if (s.length >= 2) { assert.ok(tryParsePath(d), d); assert.ok(d.length >= last); last = d.length; }
  }
  assert.ok(pathLength(parsePath(s.previewPath())) > 100);
});

test('point reduction keeps shape: collinear points vanish, corners stay', () => {
  const line = Array.from({ length: 50 }, (_, i) => pt(i, i * 0.5));
  assert.equal(simplifyRdp(line, 0.2).length, 2);
  const corner = [...Array.from({ length: 20 }, (_, i) => pt(i, 0)), ...Array.from({ length: 20 }, (_, i) => pt(19, i + 1))];
  const reduced = simplifyRdp(corner, 0.2);
  assert.equal(reduced.length, 3);
  assert.deepEqual([reduced[1].x, reduced[1].y], [19, 0]);
  assert.equal(dedupe([pt(0, 0), pt(0, 0), pt(1, 1)]).length, 2);
  assert.equal(smoothPoints([pt(0, 0), pt(1, 9), pt(2, 0)], 1)[0].y, 0, 'end points stay fixed');
});

test('curve fitting reproduces a circle with a handful of cubics inside tolerance', () => {
  const pts = Array.from({ length: 200 }, (_, i) => { const a = i / 199 * Math.PI * 1.8; return { x: 100 + Math.cos(a) * 50, y: 100 + Math.sin(a) * 50 }; });
  const curves = fitCurve(pts, 0.5);
  assert.ok(curves.length >= 2 && curves.length <= 8, `${curves.length} curves`);
  const d = `M${curves[0][0].x} ${curves[0][0].y}` + curves.map(([, b, c, e]) => `C${b.x} ${b.y} ${c.x} ${c.y} ${e.x} ${e.y}`).join('');
  const box = bboxOf(parsePath(d))!;
  assert.ok(Math.abs(box.w - 100) < 2 && box.h > 95);
  assert.deepEqual(fitCurve([pt(1, 1)], 1), []);
});

test('finishing a stroke gives exact Béziers instead of a polyline, and rejects taps', () => {
  const result = finalizeStroke(wavy(), brushPreset('pen'))!;
  assert.ok(result.curves < 20 && result.points < 60, `reduced ${result.points} points to ${result.curves} curves`);
  assert.match(result.d, /^M[\d. -]+C/);
  assert.equal(result.fillD, undefined);
  assert.equal(finalizeStroke([pt(5, 5)]), null);
  assert.equal(finalizeStroke([pt(5, 5), pt(5, 5)]), null);
  assert.equal(finalizeStroke([]), null);
});

test('smoothing setting trades fidelity for fewer nodes', () => {
  seed = 3;
  const noisy = Array.from({ length: 150 }, (_, i) => pt(i * 2, 50 + Math.sin(i / 10) * 20 + (rand() - 0.5) * 3));
  const loose = finalizeStroke(noisy, { ...brushPreset('pen'), smoothing: 1 })!;
  const tight = finalizeStroke(noisy, { ...brushPreset('pen'), smoothing: 0 })!;
  assert.ok(loose.curves <= tight.curves);
});

test('variable-width brushes produce a closed, editable outline that tapers and follows pressure', () => {
  const ink = brushPreset('ink');
  const result = finalizeStroke(wavy().map((p, i, a) => pt(p.x, p.y, 0.2 + 0.8 * Math.sin(i / a.length * Math.PI))), ink)!;
  assert.ok(result.fillD && /Z$/.test(result.fillD));
  const outline = parsePath(result.fillD!)[0];
  assert.equal(outline.closed, true);
  const box = bboxOf([outline])!, centre = bboxOf(parsePath(result.d))!;
  assert.ok(box.h > centre.h, 'outline is thicker than the centre line');
  assert.ok(widthProfile(0, 0.5, ink) < widthProfile(0.5, 0.5, ink) * 0.4, 'tapered start');
  assert.ok(widthProfile(1, 0.5, ink) < widthProfile(0.5, 0.5, ink) * 0.4, 'tapered end');
  assert.ok(widthProfile(0.5, 1, ink) > widthProfile(0.5, 0.1, ink), 'more pressure = wider');
  assert.ok(widthProfile(0.5, 0.5, brushPreset('pen')) === 1, 'plain pen is constant');
});

test('calligraphy nib: strokes along the nib angle are thin, across it are thick', () => {
  const nib = { ...brushPreset('calligraphy'), taper: 0, nib: 1, nibAngle: 0, width: 10 };
  const horizontal = variableWidthOutline([pt(0, 0), pt(30, 0), pt(60, 0)], nib);
  const vertical = variableWidthOutline([pt(0, 0), pt(0, 30), pt(0, 60)], nib);
  assert.ok(bboxOf(parsePath(horizontal))!.h < 2, 'horizontal stroke with a horizontal nib is thin');
  assert.ok(bboxOf(parsePath(vertical))!.w > 8, 'vertical stroke is full width');
});

test('draw session: pointer up commits, pointercancel discards, other pointers are ignored', () => {
  const s = new DrawSession(brushPreset('pen'));
  assert.equal(s.start(1, 0, 0), true);
  assert.equal(s.start(2, 5, 5), false, 'a second finger cannot start another stroke');
  assert.equal(s.move(2, 50, 50), false, 'events from another pointer are ignored');
  for (let i = 1; i <= 30; i++) s.move(1, i * 4, Math.sin(i / 4) * 20);
  assert.ok(tryParsePath(s.preview()));
  assert.equal(s.end(2), null, 'a foreign pointerup does not end the stroke');
  assert.equal(s.active, true);
  const done = s.end(1, 130, 5);
  assert.ok(done && done.d.length > 10);
  assert.equal(s.active, false);

  assert.equal(s.start(3, 0, 0), true);
  for (let i = 1; i <= 30; i++) s.move(3, i * 4, 0);
  assert.equal(s.cancel(9), false, 'cancel for another pointer changes nothing');
  assert.equal(s.cancel(3), true);
  assert.equal(s.active, false);
  assert.equal(s.end(3), null, 'nothing is committed after a cancel');
  assert.equal(s.preview(), '');
  assert.equal(s.start(4, 0, 0), true, 'a new stroke can start right after a cancel');
  assert.equal(s.end(4), null, 'a tap commits nothing');
});
