import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStroke, perfect, type V } from './recognize';

/* deterministic wobble so the tests are reproducible */
function rng(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 - 0.5; }; }
const jitter = (pts: V[], amount: number, seed = 7): V[] => { const r = rng(seed); return pts.map(p => ({ x: p.x + r() * amount, y: p.y + r() * amount })); };

const circleStroke = (cx: number, cy: number, r: number, from = 0, sweep = Math.PI * 2, n = 90): V[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = from + sweep * i / n; return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r }; });
const ellipseStroke = (cx: number, cy: number, a: number, b: number, rot: number, n = 100): V[] =>
  Array.from({ length: n + 1 }, (_, i) => { const t = Math.PI * 2 * i / n; const u = Math.cos(t) * a, v = Math.sin(t) * b; return { x: cx + u * Math.cos(rot) - v * Math.sin(rot), y: cy + u * Math.sin(rot) + v * Math.cos(rot) }; });
const along = (corners: V[], closed: boolean, per = 30): V[] => {
  const out: V[] = [];
  const n = closed ? corners.length : corners.length - 1;
  for (let i = 0; i < n; i++) {
    const a = corners[i], b = corners[(i + 1) % corners.length];
    for (let k = 0; k < per; k++) out.push({ x: a.x + (b.x - a.x) * k / per, y: a.y + (b.y - a.y) * k / per });
  }
  out.push(closed ? { ...corners[0] } : { ...corners[corners.length - 1] });
  return out;
};

test('a wobbly closed loop becomes four-node perfect circle', () => {
  const stroke = jitter(circleStroke(300, 200, 80, 0.7, Math.PI * 2 - 0.05), 5);
  const a = analyzeStroke(stroke)!;
  assert.equal(a.closed, true);
  assert.equal(a.guess, 'circle');
  const o = a.options[0];
  assert.equal(o.points.length, 4);
  assert.ok(o.closed);
  // every node sits on one circle around the centre
  const cx = o.points.reduce((s, p) => s + p.x, 0) / 4, cy = o.points.reduce((s, p) => s + p.y, 0) / 4;
  const radii = o.points.map(p => Math.hypot(p.x - cx, p.y - cy));
  assert.ok(Math.abs(cx - 300) < 4 && Math.abs(cy - 200) < 4, `centre ${cx},${cy}`);
  for (const r of radii) assert.ok(Math.abs(r - 80) < 4, `radius ${r}`);
  assert.ok(Math.max(...radii) - Math.min(...radii) < 1e-6);
  // the handles of a perfect circle are KAPPA * r long
  for (const p of o.points) assert.ok(Math.abs(Math.hypot(p.out!.x - p.x, p.out!.y - p.y) - 80 * 0.5522847) < 3);
});

test('a loose stroke that is almost a line is straightened to two nodes', () => {
  const stroke = jitter(along([{ x: 40, y: 60 }, { x: 420, y: 150 }], false, 80), 4);
  const a = analyzeStroke(stroke)!;
  assert.equal(a.guess, 'line');
  const o = a.options[0];
  assert.equal(o.points.length, 2);
  assert.equal(o.closed, false);
  assert.ok(Math.hypot(o.points[0].x - 40, o.points[0].y - 60) < 6);
  assert.ok(Math.hypot(o.points[1].x - 420, o.points[1].y - 150) < 6);
});

test('a half circle is snapped to exactly 180 degrees', () => {
  const stroke = jitter(circleStroke(250, 250, 100, Math.PI, Math.PI * 1.04, 60), 3);
  const a = analyzeStroke(stroke)!;
  assert.ok(a.guess === 'half' || a.guess === 'arc', String(a.guess));
  const half = a.options.find(o => o.kind === 'half');
  assert.ok(half, 'half circle option offered');
  const first = half!.points[0], last = half!.points[half!.points.length - 1];
  const chord = Math.hypot(last.x - first.x, last.y - first.y);
  assert.ok(Math.abs(chord - 200) < 8, `chord ${chord} should equal the diameter`);
});

test('a rotated closed oval becomes an ellipse, not a circle', () => {
  const stroke = jitter(ellipseStroke(300, 220, 140, 60, 0.5), 3);
  const a = analyzeStroke(stroke)!;
  assert.equal(a.guess, 'ellipse');
  const o = a.options[0];
  assert.equal(o.points.length, 4);
  const lengths = [0, 1, 2, 3].map(i => Math.hypot(o.points[i].x - 300, o.points[i].y - 220));
  assert.ok(Math.max(...lengths) > 125 && Math.max(...lengths) < 155, `major ${Math.max(...lengths)}`);
  assert.ok(Math.min(...lengths) > 50 && Math.min(...lengths) < 70, `minor ${Math.min(...lengths)}`);
});

test('a sketchy rectangle becomes four right-angled corners; a square is detected', () => {
  const rect = jitter(along([{ x: 100, y: 100 }, { x: 360, y: 108 }, { x: 352, y: 240 }, { x: 96, y: 232 }], true, 25), 3);
  const a = analyzeStroke(rect)!;
  assert.equal(a.guess, 'rectangle');
  const pts = a.options[0].points;
  assert.equal(pts.length, 4);
  for (let i = 0; i < 4; i++) {
    const p = pts[i], q = pts[(i + 1) % 4], r = pts[(i + 2) % 4];
    const dot = (q.x - p.x) * (r.x - q.x) + (q.y - p.y) * (r.y - q.y);
    assert.ok(Math.abs(dot) < 1e-6 * 1e5, `corner ${i} dot ${dot}`);
  }
  const sq = jitter(along([{ x: 100, y: 100 }, { x: 250, y: 102 }, { x: 248, y: 252 }, { x: 98, y: 250 }], true, 25), 3);
  assert.equal(analyzeStroke(sq)!.guess, 'square');
});

test('a three-corner loop is a triangle', () => {
  const tri = jitter(along([{ x: 200, y: 60 }, { x: 330, y: 280 }, { x: 70, y: 270 }], true, 35), 3);
  const a = analyzeStroke(tri)!;
  assert.equal(a.guess, 'triangle');
  assert.equal(a.options[0].points.length, 3);
});

test('a free-form S curve is not forced into a primitive and gets a clean curve', () => {
  const s: V[] = Array.from({ length: 120 }, (_, i) => { const t = i / 119; return { x: 40 + t * 360, y: 150 + Math.sin(t * Math.PI * 2) * 70 }; });
  const a = analyzeStroke(jitter(s, 3))!;
  assert.equal(a.guess, null);
  assert.ok(a.options.some(o => o.kind === 'smooth'));
  const smooth = a.options.find(o => o.kind === 'smooth')!;
  assert.ok(smooth.points.length >= 3 && smooth.points.length < 20, `${smooth.points.length} nodes`);
  assert.ok(smooth.points.every(p => p.mode === 'smooth'));
});

test('forcing a kind works and a dot is ignored', () => {
  const stroke = jitter(ellipseStroke(300, 200, 90, 88, 0.2), 4);
  assert.equal(perfect(stroke, 'circle')!.kind, 'circle');
  assert.equal(analyzeStroke([{ x: 5, y: 5 }, { x: 5.5, y: 5 }]), null);
});

test('a zig-zag of straight strokes is recognised as straight edges, not a curve', () => {
  const zig = jitter(along([{ x: 40, y: 200 }, { x: 140, y: 60 }, { x: 240, y: 200 }, { x: 340, y: 60 }], false, 30), 3);
  const a = analyzeStroke(zig)!;
  assert.equal(a.guess, 'polyline');
  assert.equal(a.options[0].points.length, 4);
});

test('a quarter arc keeps its sweep and is never closed', () => {
  const stroke = jitter(circleStroke(200, 200, 120, -Math.PI / 2, Math.PI / 2 + 0.08, 50), 3);
  const a = analyzeStroke(stroke)!;
  assert.equal(a.guess, 'arc');
  assert.equal(a.closed, false);
  assert.equal(a.options[0].points.length, 2);
});

test('a shakier hand still gives a circle, and the loop direction is kept', () => {
  const cw = analyzeStroke(jitter(circleStroke(300, 220, 90, 1.2, Math.PI * 2 - 0.2), 9, 3))!;
  assert.equal(cw.guess, 'circle');
  const ccw = analyzeStroke(jitter(circleStroke(300, 220, 90, 1.2, -(Math.PI * 2 - 0.2)), 9, 3))!;
  assert.equal(ccw.guess, 'circle');
  const first = (o: typeof cw) => { const p = o.options[0].points; return Math.atan2(p[1].y - 220, p[1].x - 300) - Math.atan2(p[0].y - 220, p[0].x - 300); };
  const dCw = first(cw), dCcw = first(ccw);
  assert.ok(Math.sin(dCw) > 0.9, 'clockwise on screen goes to +90°');
  assert.ok(Math.sin(dCcw) < -0.9, 'counter-clockwise goes to -90°');
});
