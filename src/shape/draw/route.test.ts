import test from 'node:test';
import assert from 'node:assert/strict';
import { ROUTE_DASH_JS, addRoutePoint, createRoute, createRouteSampler, defaultRouteCount, moveRoutePointToIndex, normalizeRoute, removeRoutePoint, routeActive, routeDash, routeHead, routeLegs, routeReveal, shiftRoutePoint, spreadRoute, type DrawRoute } from './route';

const pts = (...ts: number[]): DrawRoute => ({ points: ts.map((t, i) => ({ id: `p${i}`, t })) });

test('equal legs reveal in order: 1 → 2 → 3 → 4', () => {
  const route = pts(0, 1 / 3, 2 / 3, 1);
  assert.deepEqual(routeReveal(route, 0), []);
  const half = routeReveal(route, 0.5);
  assert.equal(half.length, 1);
  assert.ok(Math.abs(half[0][0] - 0) < 1e-9 && Math.abs(half[0][1] - 0.5) < 1e-9);
  assert.deepEqual(routeReveal(route, 1), [[0, 1]]);
});

test('time share follows leg length and weight', () => {
  const route: DrawRoute = { points: [{ id: 'a', t: 0 }, { id: 'b', t: 0.25, weight: 2 }, { id: 'c', t: 1 }] };
  const legs = routeLegs(route);
  assert.ok(Math.abs(legs[0].end - 0.25 / (0.25 + 0.75 * 2)) < 1e-9);
  assert.ok(Math.abs(legs[1].end - 1) < 1e-9);
});

test('a lifted point jumps over the gap without drawing it and without spending time', () => {
  const route: DrawRoute = { points: [{ id: 'a', t: 0.1 }, { id: 'b', t: 0.3, lift: true }, { id: 'c', t: 0.6 }, { id: 'd', t: 0.9 }] };
  const legs = routeLegs(route);
  assert.equal(legs[1].drawn, false);
  assert.equal(legs[1].end - legs[1].start, 0);
  const done = routeReveal(route, 1);
  assert.equal(done.length, 2);
  assert.ok(Math.abs(done[0][0] - 0.1) < 1e-9 && Math.abs(done[0][1] - 0.3) < 1e-9);
  assert.ok(Math.abs(done[1][0] - 0.6) < 1e-9 && Math.abs(done[1][1] - 0.9) < 1e-9);
  const dash = routeDash(route, 1);
  assert.equal(dash.array, '0.2 0.3 0.3 2');
  assert.equal(dash.offset, -0.1);
});

test('going backwards along the path still reveals the stretch', () => {
  const route = pts(0.8, 0.2);
  const mid = routeReveal(route, 0.5);
  assert.ok(Math.abs(mid[0][0] - 0.5) < 1e-9 && Math.abs(mid[0][1] - 0.8) < 1e-9);
  assert.ok(Math.abs(routeHead(route, 0.5)! - 0.5) < 1e-9);
});

test('overlapping stretches merge and nothing zero-length leaks (no round-cap dots)', () => {
  const route = pts(0, 0.6, 0.2, 0.9);
  assert.equal(routeReveal(route, 1).length, 1);
  assert.equal(routeDash(route, 0).visible, false);
  assert.equal(routeDash(pts(0.5, 0.5), 0.5).visible, false);
  assert.equal(routeActive(pts(0.5, 0.5)), false);
  assert.equal(routeActive(pts(0, 1)), true);
  assert.equal(routeActive({ ...pts(0, 1), enabled: false }), false);
});

test('the exported JavaScript gives exactly the same dash as the app', () => {
  const sfRouteDash = new Function(`${ROUTE_DASH_JS}; return sfRouteDash;`)() as (points: unknown, p: number) => { array: string; offset: number; visible: boolean };
  let seed = 11;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let run = 0; run < 300; run++) {
    const count = 2 + Math.floor(rnd() * 5);
    const route: DrawRoute = { points: Array.from({ length: count }, (_, i) => ({ id: `p${i}`, t: rnd(), ...(rnd() < 0.25 ? { lift: true } : {}), ...(rnd() < 0.3 ? { weight: 0.5 + rnd() * 3 } : {}) })) };
    for (const p of [0, 0.13, 0.5, 0.77, 1, rnd(), rnd()]) {
      const ts = routeDash(route, p), js = sfRouteDash(route.points, p);
      assert.deepEqual(js, ts, `run ${run} p=${p}`);
    }
  }
});

test('route editing helpers keep ids and order', () => {
  let route = createRoute(4);
  assert.deepEqual(route.points.map(p => p.t), [0, 0.333333, 0.666667, 1]);
  route = addRoutePoint(route, 0.5, 2);
  assert.equal(route.points.length, 5);
  assert.equal(route.points[2].t, 0.5);
  const id = route.points[2].id;
  route = shiftRoutePoint(route, id, 1);
  assert.equal(route.points[3].id, id);
  route = removeRoutePoint(route, id);
  assert.equal(route.points.length, 4);
  assert.equal(spreadRoute(addRoutePoint(route, 0.1, 1)).points.length, 5);
  assert.equal(normalizeRoute({ points: [{ t: 2 }, { t: 'x' }, { t: 0.5, lift: true, weight: -1 }] })!.points.length, 2);
  assert.equal(normalizeRoute({ points: [] }), undefined);
});

test('the sampler measures paths like pathLength=1 and snaps to the nearest point', () => {
  const sampler = createRouteSampler('M0 0 L100 0 L100 100')!;
  assert.ok(Math.abs(sampler.length - 200) < 1e-6);
  const mid = sampler.pointAt(0.5);
  assert.ok(Math.abs(mid.x - 100) < 1e-6 && Math.abs(mid.y) < 1e-6);
  const hit = sampler.nearest(104, 50);
  assert.ok(Math.abs(hit.t - 0.75) < 1e-6 && Math.abs(hit.distance - 4) < 1e-6);
  const closed = createRouteSampler('M0 0 L10 0 L10 10 L0 10 Z')!;
  assert.ok(Math.abs(closed.length - 40) < 1e-6);
  assert.equal(createRouteSampler('not a path'), null);
});

test('renumbering moves a point to its new place in the order and keeps its position on the outline', () => {
  const route = pts(0, 0.25, 0.5, 1);
  const moved = moveRoutePointToIndex(route, 'p3', 1);
  assert.deepEqual(moved.points.map(point => point.id), ['p0', 'p3', 'p1', 'p2']);
  assert.equal(moved.points[1].t, 1);
  assert.equal(moveRoutePointToIndex(route, 'p0', 99).points[3].id, 'p0');
  assert.equal(moveRoutePointToIndex(route, 'p1', 1), route);
  assert.equal(moveRoutePointToIndex(route, 'missing', 0), route);
});

test('open strokes start with just their start and end point, closed ones with four', () => {
  assert.equal(defaultRouteCount(false), 2);
  assert.equal(defaultRouteCount(true), 4);
  assert.deepEqual(createRoute(defaultRouteCount(false)).points.map(point => point.t), [0, 1]);
});
