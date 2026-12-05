import test from 'node:test';
import assert from 'node:assert/strict';
import { cubicAt, dist } from './geometry';
import { handlePoint, keyAt, resolveGrid } from './grid';
import { setNodeMode } from './handles';
import { bendEdge, cellPath, cellPolygon, netPaths, pickAt, snapPoint } from './pick';
import { createNet } from './topology';

const F = { w: 600, h: 400 };
const NONE = new Set<string>();
const base = () => createNet({ rows: 4, cols: 5, margin: 0 });

test('pick: a node is found under the pointer, with a larger target for touch', () => {
  const net = base(), g = resolveGrid(net, F), p = g.P[1 * 5 + 2];
  const hit = pickAt(net, g, { x: p.x + 4, y: p.y - 3 }, 1, { touch: false, selected: NONE, handles: 'selected' });
  assert.equal(hit?.kind, 'node'); assert.equal(hit?.kind === 'node' && hit.key, keyAt(net, 1, 2));
  const far = { x: p.x + 20, y: p.y };
  assert.notEqual(pickAt(net, g, far, 1, { touch: false, selected: NONE, handles: 'selected' })?.kind, 'node');
  assert.equal(pickAt(net, g, far, 1, { touch: true, selected: NONE, handles: 'selected' })?.kind, 'node');
});

test('pick: handles of selected nodes win over the net behind them, hidden nodes are skipped', () => {
  const net = base(), key = keyAt(net, 1, 2);
  const curved = setNodeMode(net, F, [key], 'independent');
  curved.nodes[key].h.r = { x: 6, y: 0 };
  const g = resolveGrid(curved, F), hp = handlePoint(g, 1, 2, 'r');
  const hit = pickAt(curved, g, hp, 1, { touch: false, selected: new Set([key]), handles: 'selected' });
  assert.deepEqual(hit, { kind: 'handle', key, dir: 'r' });
  assert.notEqual(pickAt(curved, g, hp, 1, { touch: false, selected: NONE, handles: 'selected' })?.kind, 'handle');
  const hidden = JSON.parse(JSON.stringify(curved)); hidden.nodes[key].hidden = true;
  const p = g.P[1 * 5 + 2];
  assert.notEqual(pickAt(hidden, g, p, 1, { touch: false, selected: NONE, handles: 'none' })?.kind, 'node');
});

test('pick: edges report their parameter, cells are found inside, empty space is null', () => {
  const net = base(), g = resolveGrid(net, F);
  const mid = cubicAt(g.hE[1 * 4 + 1], 0.5);
  const e = pickAt(net, g, { x: mid.x, y: mid.y + 3 }, 1, { touch: false, selected: NONE, handles: 'none' });
  assert.equal(e?.kind, 'edge');
  if (e?.kind === 'edge') { assert.equal(e.axis, 'h'); assert.equal(e.r, 1); assert.equal(e.c, 1); assert.ok(Math.abs(e.t - 0.5) < 0.05); }
  const c = pickAt(net, g, { x: 150 + 60, y: 133 + 66 }, 1, { touch: false, selected: NONE, handles: 'none' });
  assert.equal(c?.kind, 'cell');
  assert.equal(pickAt(net, g, { x: -200, y: -200 }, 1, { touch: false, selected: NONE, handles: 'none' }), null);
});

test('pick: zoom scales the targets (zoomed out → bigger canvas-space capture radius)', () => {
  const net = base(), g = resolveGrid(net, F), p = g.P[0];
  const probe = { x: p.x + 20, y: p.y + 2 };
  assert.notEqual(pickAt(net, g, probe, 1, { touch: false, selected: NONE, handles: 'none' })?.kind, 'node');
  assert.equal(pickAt(net, g, probe, 0.5, { touch: false, selected: NONE, handles: 'none' })?.kind, 'node');
});

test('cell outlines: polygon and path follow the four curved sides', () => {
  const net = base(), g = resolveGrid(net, F), poly = cellPolygon(g, 1, 1, 8);
  assert.equal(poly.length, 8 * 4);
  assert.match(cellPath(g, 1, 1), /^M.*Z$/);
  const paths = netPaths(g);
  assert.equal((paths.h.match(/M/g) ?? []).length, 4 * 4); assert.equal((paths.v.match(/M/g) ?? []).length, 3 * 5);
});

test('snap: guides from other nodes and canvas lines win, then the grid', () => {
  const net = base(), exclude = new Set([keyAt(net, 1, 1)]);
  const near = snapPoint(net, exclude, { x: 50.4, y: 33.7 }, { grid: false, step: 5, nodes: true, canvas: true, tol: 1 });
  assert.equal(near.guideX, 50); assert.equal(near.x, 50);
  const grid = snapPoint(net, exclude, { x: 37.2, y: 61.9 }, { grid: true, step: 5, nodes: false, canvas: false, tol: 1 });
  assert.equal(grid.x, 35); assert.equal(grid.y, 60);
  const off = snapPoint(net, exclude, { x: 37.2, y: 61.9 }, { grid: false, step: 5, nodes: false, canvas: false, tol: 1 });
  assert.equal(off.x, 37.2); assert.equal(off.guideX, null);
});

test('bendEdge: dragging an edge makes the curve pass through the pointer; nodes never move', () => {
  const start = setNodeMode(base(), F, Object.keys(base().nodes), 'independent');
  const net = JSON.parse(JSON.stringify(start));
  const g = resolveGrid(net, F), cubic = g.hE[1 * 4 + 1], grab = cubicAt(cubic, 0.5), target = { x: grab.x, y: grab.y + 40 };
  const bent = bendEdge(net, F, g, { axis: 'h', r: 1, c: 1 }, 0.5, grab, target);
  const g2 = resolveGrid(bent, F), c2 = g2.hE[1 * 4 + 1], at = cubicAt(c2, 0.5);
  assert.ok(dist(at, target) < 1.5, `edge midpoint ${JSON.stringify(at)} should reach ${JSON.stringify(target)}`);
  g2.P.forEach((q, i) => assert.ok(dist(q, g.P[i]) < 1e-6, 'nodes unchanged'));
  // a vertical edge bends sideways
  const vb = bendEdge(net, F, g, { axis: 'v', r: 1, c: 2 }, 0.5, cubicAt(g.vE[1 * 5 + 2], 0.5), { x: cubicAt(g.vE[1 * 5 + 2], 0.5).x + 30, y: cubicAt(g.vE[1 * 5 + 2], 0.5).y });
  const at2 = cubicAt(resolveGrid(vb, F).vE[1 * 5 + 2], 0.5);
  assert.ok(at2.x > cubicAt(g.vE[1 * 5 + 2], 0.5).x + 25);
});

test('bendEdge: locked nodes keep their handles and bending an aligned net keeps joins smooth', () => {
  const net = JSON.parse(JSON.stringify(base()));
  const a = keyAt(net, 1, 1), g = resolveGrid(net, F);
  net.nodes[a].locked = true;
  const grab = cubicAt(g.hE[1 * 4 + 1], 0.5);
  const bent = bendEdge(net, F, g, { axis: 'h', r: 1, c: 1 }, 0.5, grab, { x: grab.x, y: grab.y - 30 });
  assert.deepEqual(bent.nodes[a].h, net.nodes[a].h);
  assert.equal(bent.nodes[a].mode, 'auto');
});
