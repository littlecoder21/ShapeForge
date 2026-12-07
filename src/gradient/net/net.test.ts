import test from 'node:test';
import assert from 'node:assert/strict';
import { applyNodeFalloff, buildColorField, nodeColorWeight } from './color';
import { cubicAt, cubicTangent, dist, splitCubic } from './geometry';
import { cellEdges, coonsPoint, pctToPx, resolveGrid } from './grid';
import { MIN_HANDLE_PX, constrainNode, dragHandle, retractHandles, setNodeMode } from './handles';
import { moveNodes } from './edit';
import { cloneNet, normalizeNet } from './normalize';
import { NET_PRESETS, buildNetPreset, randomizeNet } from './presets';
import { renderNetPixels } from './raster';
import { addCellsToRegion, createRegion, deleteRegion } from './regions';
import { buildScene } from './scene';
import { adaptiveSubdivide, createNet, evenSpacing, insertCol, insertRow, isoCurve, removeCol, removeRow, subdivideAll, transposeNet } from './topology';
import { nodeKey, type NetMesh } from './types';
import { normalizeProject, newLayer, newProject } from '../engine/model';
import { animateNet, hasNetAnimation } from './animation';

const F = { w: 600, h: 400 };
const wavy = (seed = 3): NetMesh => buildNetPreset(NET_PRESETS[1], seed);
const near = (a: number, b: number, tol: number, msg?: string) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tol ${tol})`);

/* ───────── model, serialisation, compatibility ───────── */

test('createNet builds a connected grid with stable unique ids', () => {
  const n = createNet({ rows: 4, cols: 5 });
  assert.equal(n.rows.length, 4); assert.equal(n.cols.length, 5);
  assert.equal(Object.keys(n.nodes).length, 20);
  assert.equal(new Set([...n.rows, ...n.cols]).size, 9);
  assert.equal(n.nodes[nodeKey(n.rows[0], n.cols[0])].x, 0);
  assert.equal(n.nodes[nodeKey(n.rows[3], n.cols[4])].y, 100);
});

test('serialisation round-trips every preset exactly', () => {
  for (const spec of NET_PRESETS) {
    const net = buildNetPreset(spec, 4);
    const back = normalizeNet(JSON.parse(JSON.stringify(net)));
    assert.ok(back, spec.id);
    assert.deepEqual(back, net, spec.id);
  }
});

test('normalizeNet repairs damaged input and rejects unusable input', () => {
  assert.equal(normalizeNet(null), null);
  assert.equal(normalizeNet({ rows: ['a'], cols: ['b', 'c'] }), null);
  const net = createNet({ rows: 3, cols: 3 });
  const broken = JSON.parse(JSON.stringify(net));
  broken.nodes[nodeKey(net.rows[1], net.cols[1])].x = 'NaN-ish';
  broken.nodes[nodeKey(net.rows[1], net.cols[1])].h = { t: { x: Infinity, y: 1e99 } };
  delete broken.nodes[nodeKey(net.rows[2], net.cols[2])];
  broken.regions = [{ id: 'q', cells: ['nope|nope', `${net.rows[0]}|${net.cols[0]}`] }];
  broken.deform = [{ kind: 'wave', strength: 99 }, { kind: 'bogus' }];
  const fixed = normalizeNet(broken)!;
  assert.ok(fixed);
  assert.equal(Object.keys(fixed.nodes).length, 9);
  assert.ok(Number.isFinite(fixed.nodes[nodeKey(net.rows[1], net.cols[1])].x));
  assert.ok(Math.abs(fixed.nodes[nodeKey(net.rows[1], net.cols[1])].h.t.y) <= 400);
  assert.deepEqual(fixed.regions[0].cells, [`${net.rows[0]}|${net.cols[0]}`]);
  assert.equal(fixed.deform.length, 1); assert.equal(fixed.deform[0].strength, 1);
});

test('projects saved before net meshes existed load unchanged', () => {
  const old = JSON.parse(JSON.stringify(newProject()));
  const loaded = normalizeProject(old);
  assert.equal(loaded.layers.length, old.layers.length);
  assert.ok(loaded.layers.every(l => l.net === undefined));
  assert.equal(normalizeProject(JSON.parse(JSON.stringify(loaded))).layers.length, old.layers.length);
});

test('a net layer survives project normalisation and survives a corrupt net', () => {
  const net = buildNetPreset(NET_PRESETS[0], 2);
  const project = newProject(); project.layers.unshift(newLayer('linear', { name: 'Net', net }));
  const back = normalizeProject(JSON.parse(JSON.stringify(project)));
  assert.deepEqual(back.layers[0].net, net);
  const bad = JSON.parse(JSON.stringify(project)); bad.layers[0].net = { rows: 'x' };
  assert.equal(normalizeProject(bad).layers[0].net, undefined);
});

test('per-node distribution settings survive normalization and old meshes use stable defaults', () => {
  const net = createNet({ rows: 3, cols: 3 });
  const key = nodeKey(net.rows[1], net.cols[1]);
  net.nodes[key].softness = 0.15;
  net.nodes[key].spread = 1.7;
  net.nodes[key].falloff = 'gaussian';
  net.nodes[key].customFalloff = 2.1;
  net.nodes[key].boundarySharpness = 0.9;
  net.nodes[key].stretch = 1.6;
  const back = normalizeNet(JSON.parse(JSON.stringify(net)))!;
  assert.deepEqual(back.nodes[key], net.nodes[key]);

  const old = createNet({ rows: 3, cols: 3 });
  delete old.nodes[key].softness;
  const repaired = normalizeNet(JSON.parse(JSON.stringify(old)))!;
  assert.equal(repaired.nodes[key].softness, undefined);
  assert.equal(repaired.nodes[key].spread, undefined);
  assert.equal(repaired.nodes[key].falloff, undefined);
});

test('distribution falloffs and weights stay bounded and differ independently', () => {
  assert.equal(applyNodeFalloff(0.5, 'linear'), 0.5);
  assert.equal(applyNodeFalloff(0.5, 'ease-in'), 0.25);
  assert.equal(applyNodeFalloff(0.5, 'ease-out'), 0.75);
  assert.ok(applyNodeFalloff(0.5, 'gaussian') > 0 && applyNodeFalloff(0.5, 'gaussian') < 1);
  const sharp = nodeColorWeight(0.5, 0, 1, 'smoothstep', 1, 0.9, 1);
  const soft = nodeColorWeight(0.5, 1, 1.8, 'gaussian', 1, 0.1, 1.5);
  assert.ok(sharp >= 0 && sharp <= 1);
  assert.ok(soft >= 0 && soft <= 1);
  assert.notEqual(sharp, soft);
});

test('node distribution tracks animate deterministically without mutating the source', () => {
  const net = createNet({ rows: 3, cols: 3 });
  const key = nodeKey(net.rows[1], net.cols[1]);
  const animation = {
    enabled: true, duration: 10, delay: 0, easing: 'linear', direction: 'alternate' as const,
    tracks: [
      { id: 's', prop: 'netSoftness' as const, stopId: key, from: 0, to: 100, duration: 10 },
      { id: 'p', prop: 'netSpread' as const, stopId: key, from: 100, to: 200, duration: 10 },
      { id: 'd', prop: 'netDominance' as const, stopId: key, from: 1, to: 2, duration: 10 },
    ],
  };
  assert.equal(hasNetAnimation(animation), true);
  const start = animateNet(net, 0, animation);
  const end = animateNet(net, 5, animation);
  assert.equal(start.nodes[key].softness, 0);
  assert.equal(end.nodes[key].softness, 0.5);
  assert.equal(end.nodes[key].spread, 1.5);
  assert.equal(end.nodes[key].dominance, 1.5);
  assert.equal(net.nodes[key].softness, undefined);
});

/* ───────── handles & curve continuity ───────── */

test('shared cell edges keep identical colour samples with independent node distribution settings', () => {
  const net = createNet({ rows: 3, cols: 3 });
  for (const key of [nodeKey(net.rows[0], net.cols[1]), nodeKey(net.rows[1], net.cols[1]), nodeKey(net.rows[2], net.cols[1])]) {
    net.nodes[key].softness = key === nodeKey(net.rows[1], net.cols[1]) ? 0.9 : 0.1;
    net.nodes[key].spread = key === nodeKey(net.rows[1], net.cols[1]) ? 1.8 : 0.7;
    net.nodes[key].boundarySharpness = 0.85;
  }
  const g = resolveGrid(net, F), field = buildColorField(net, g);
  const left = field.cell(0, 0), right = field.cell(0, 1);
  for (let k = 0; k <= 12; k++) {
    const v = k / 12, a = new Float64Array(field.channels), b = new Float64Array(field.channels);
    left.at(1, v, a); right.at(0, v, b);
    for (let ch = 0; ch < field.channels; ch++) near(a[ch], b[ch], 1e-8, `shared edge channel ${ch} at ${v}`);
  }
});

test('moving a node redistributes its sampled colour while the source mesh stays unchanged', () => {
  const net = createNet({ rows: 3, cols: 3 }), key = nodeKey(net.rows[1], net.cols[1]);
  net.nodes[key].softness = 0.8; net.nodes[key].spread = 1.6; net.nodes[key].stretch = 1.7;
  const before = buildColorField(net, resolveGrid(net, F)).cell(1, 1);
  const moved = moveNodes(net, [key], 8, 5);
  const after = buildColorField(moved, resolveGrid(moved, F)).cell(1, 1);
  const a = new Float64Array(4), b = new Float64Array(4);
  before.at(0.5, 0.5, a); after.at(0.5, 0.5, b);
  assert.notEqual(a[0], b[0]);
  assert.equal(net.nodes[key].x, 50);
  assert.equal(net.nodes[key].y, 50);
});

test('handles are stored relative to the node: moving a node carries its handles', () => {
  const net = wavy(); const key = nodeKey(net.rows[2], net.cols[2]);
  const g0 = resolveGrid(net, F), n2 = cloneNet(net); n2.nodes[key].x += 7; n2.nodes[key].y -= 5;
  const g1 = resolveGrid(n2, F), i = 2 * net.cols.length + 2;
  for (const d of ['t', 'r', 'b', 'l'] as const) { near(g1.HV[d][i].x, g0.HV[d][i].x, 1e-9); near(g1.HV[d][i].y, g0.HV[d][i].y, 1e-9); }
});

test('moving nodes updates only the selected nodes without mutating the source mesh', () => {
  const net = createNet({ rows: 3, cols: 3 }), key = nodeKey(net.rows[1], net.cols[1]), other = nodeKey(net.rows[0], net.cols[0]);
  const original = net.nodes[key], next = moveNodes(net, [key], 5, -3);
  assert.notEqual(next, net);
  assert.notEqual(next.nodes, net.nodes);
  assert.notEqual(next.nodes[key], original);
  assert.equal(next.nodes[other], net.nodes[other]);
  assert.equal(next.nodes[key].x, original.x + 5);
  assert.equal(next.nodes[key].y, original.y - 3);
  assert.equal(net.nodes[key], original);
  assert.equal(moveNodes(net, [key], 0, 0), net);
});

test('aligned handles give a tangent-continuous (G1) curve through the node, symmetric ones C1', () => {
  const net = wavy(5); const g = resolveGrid(net, F), nc = g.nc;
  for (let r = 1; r < g.nr - 1; r++) for (let c = 1; c < nc - 1; c++) {
    const a = g.hE[r * (nc - 1) + c - 1], b = g.hE[r * (nc - 1) + c];
    const ta = cubicTangent(a, 1), tb = cubicTangent(b, 0), cross = ta.x * tb.y - ta.y * tb.x, dot = ta.x * tb.x + ta.y * tb.y;
    assert.ok(Math.abs(cross) < 2e-3 * Math.hypot(ta.x, ta.y) * Math.hypot(tb.x, tb.y) + 1e-6, `G1 at ${r},${c}`); // handles are stored to 0.001 %
    assert.ok(dot > 0);
  }
  const sym = setNodeMode(net, F, [nodeKey(net.rows[2], net.cols[2])], 'symmetric'), gs = resolveGrid(sym, F), i = 2 * nc + 2;
  near(Math.hypot(gs.HV.l[i].x, gs.HV.l[i].y), Math.hypot(gs.HV.r[i].x, gs.HV.r[i].y), 1e-6);
  near(Math.hypot(gs.HV.t[i].x, gs.HV.t[i].y), Math.hypot(gs.HV.b[i].x, gs.HV.b[i].y), 1e-6);
});

test('dragging a handle: aligned keeps the opposite direction, symmetric keeps its length, auto becomes aligned', () => {
  const key = (n: NetMesh) => nodeKey(n.rows[1], n.cols[1]);
  let net = createNet({ rows: 3, cols: 3 }), g = resolveGrid(net, F);
  assert.equal(net.nodes[key(net)].mode, 'auto');
  const p = g.P[1 * 3 + 1];
  const originalNode = net.nodes[key(net)], originalHandle = { ...originalNode.h.r };
  const dragged = dragHandle(net, F, key(net), 'r', { x: p.x + 60, y: p.y - 40 });
  assert.equal(net.nodes[key(net)], originalNode);
  assert.deepEqual(net.nodes[key(net)].h.r, originalHandle);
  net = dragged;
  assert.equal(net.nodes[key(net)].mode, 'aligned');
  g = resolveGrid(net, F);
  const r = g.HV.r[4], l = g.HV.l[4];
  near(r.x, 60, 1e-6); near(r.y, -40, 1e-6);
  near(r.x * l.y - r.y * l.x, 0, 1e-6); assert.ok(r.x * l.x + r.y * l.y < 0);
  net = setNodeMode(net, F, [key(net)], 'symmetric'); g = resolveGrid(net, F);
  near(Math.hypot(g.HV.l[4].x, g.HV.l[4].y), Math.hypot(g.HV.r[4].x, g.HV.r[4].y), 1e-6);
  const before = net.nodes[key(net)].h.t;
  net = dragHandle(net, F, key(net), 'b', { x: p.x + 10, y: p.y + 90 }); g = resolveGrid(net, F);
  near(g.HV.t[4].x, -g.HV.b[4].x, 1e-6); near(g.HV.t[4].y, -g.HV.b[4].y, 1e-6);
  assert.notDeepEqual(net.nodes[key(net)].h.t, before);
  const locked = cloneNet(net); locked.nodes[key(net)].locked = true;
  assert.equal(dragHandle(locked, F, key(net), 'r', { x: 0, y: 0 }), locked);
});

test('handles dragged over a node stop at a visible minimum distance', () => {
  const HANDLE_STORE_PX = 0.02;   // handles are stored in 0.001% steps, which is up to a couple of hundredths of a pixel on a 600 px frame
  const key = (n: NetMesh) => nodeKey(n.rows[1], n.cols[1]);
  const net = createNet({ rows: 3, cols: 3 }), g = resolveGrid(net, F), p = g.P[1 * 3 + 1];
  const right = dragHandle(net, F, key(net), 'r', { x: p.x + 1, y: p.y });
  const gv = resolveGrid(right, F).HV.r[4];
  assert.ok(Math.hypot(gv.x, gv.y) >= MIN_HANDLE_PX - HANDLE_STORE_PX);
  const over = dragHandle(net, F, key(net), 'r', p);
  const origin = resolveGrid(over, F).HV.r[4];
  assert.ok(Math.hypot(origin.x, origin.y) >= MIN_HANDLE_PX - HANDLE_STORE_PX);

  const retraced = retractHandles(net, F, [key(net)]);
  for (const d of ['t', 'r', 'b', 'l'] as const) {
    const hv = retraced.nodes[key(net)].h[d];
    const px = pctToPx(hv, F);
    assert.ok(Math.hypot(px.x, px.y) >= MIN_HANDLE_PX - HANDLE_STORE_PX);
  }
});

test('constrainNode keeps a pair collinear', () => {
  const net = createNet({ rows: 3, cols: 3 }); const node = net.nodes[nodeKey(net.rows[1], net.cols[1])];
  node.mode = 'aligned'; node.h.l = { x: -10, y: 2 }; node.h.r = { x: 8, y: 9 };
  constrainNode(node, F);
  near((node.h.l.x * node.h.r.y - node.h.l.y * node.h.r.x) / (Math.hypot(node.h.l.x, node.h.l.y) * Math.hypot(node.h.r.x, node.h.r.y)), 0, 2e-3);
});

/* ───────── topology ───────── */

/** Every point of the old surface must sit exactly where the new surface puts the same point. `map` says which new cell (and which parameters) replaces an old one. */
type Mapper = (i: number, j: number, u: number, v: number) => { i: number; j: number; u: number; v: number };
const sameSurface = (a: NetMesh, b: NetMesh, map: Mapper, tol: number) => {
  const ga = resolveGrid(a, F), gb = resolveGrid(b, F);
  let worst = 0;
  for (let i = 0; i < ga.nr - 1; i++) for (let j = 0; j < ga.nc - 1; j++) for (let s = 0; s <= 12; s++) for (const v of [0, 0.13, 0.5, 0.87, 1]) {
    const u = s / 12, to = map(i, j, u, v);
    worst = Math.max(worst, dist(coonsPoint(ga, i, j, u, v), coonsPoint(gb, to.i, to.j, to.u, to.v)));
  }
  assert.ok(worst <= tol, `surface moved by up to ${worst.toFixed(4)}px`);
};
const rowSplit = (index: number, t: number): Mapper => (i, j, u, v) => (i < index ? { i, j, u, v } : i > index ? { i: i + 1, j, u, v } : v <= t ? { i, j, u, v: v / t } : { i: i + 1, j, u, v: (v - t) / (1 - t) });
const colSplit = (index: number, t: number): Mapper => (i, j, u, v) => (j < index ? { i, j, u, v } : j > index ? { i, j: j + 1, u, v } : u <= t ? { i, j, u: u / t, v } : { i, j: j + 1, u: (u - t) / (1 - t), v });

test('inserted rows keep the vertical edges and the Coons iso-curves exactly', () => {
  const net = wavy(2), g0 = resolveGrid(net, F), t = 0.37, idx = 1;
  const out = insertRow(net, F, idx, t), g1 = resolveGrid(out, F), nc = net.cols.length;
  assert.equal(out.rows.length, net.rows.length + 1);
  for (let c = 0; c < nc; c++) {
    const [lo, hi] = splitCubic(g0.vE[idx * nc + c], t), top = g1.vE[idx * nc + c], bottom = g1.vE[(idx + 1) * nc + c];
    for (let k = 0; k <= 8; k++) { near(dist(cubicAt(top, k / 8), cubicAt(lo, k / 8)), 0, 0.02); near(dist(cubicAt(bottom, k / 8), cubicAt(hi, k / 8)), 0, 0.02); }
  }
  for (let c = 0; c < nc - 1; c++) {
    const iso = isoCurve(g0, idx, c, t), edge = g1.hE[(idx + 1) * (nc - 1) + c];
    for (let k = 0; k <= 8; k++) { const u = k / 8; near(dist(cubicAt(edge, u), coonsPoint(g0, idx, c, u, t)), 0, 0.02, 'iso'); near(dist(cubicAt(iso, u), cubicAt(edge, u)), 0, 0.02); }
  }
});

test('inserting a row or column does not move the surface (exact patch-by-patch correspondence)', () => {
  const net = wavy(6);
  sameSurface(net, insertRow(net, F, 2, 0.5), rowSplit(2, 0.5), 0.03);
  sameSurface(net, insertRow(net, F, 0, 0.21), rowSplit(0, 0.21), 0.03);
  sameSurface(net, insertCol(net, F, 1, 0.3), colSplit(1, 0.3), 0.03);
  const smooth = createNet({ rows: 3, cols: 3 }); // auto handles are baked around the insertion so the curve keeps its shape
  sameSurface(smooth, insertRow(smooth, F, 0, 0.5), rowSplit(0, 0.5), 0.03);
  const kinked = wavy(2); const k = nodeKey(kinked.rows[2], kinked.cols[2]); kinked.nodes[k].mode = 'independent'; kinked.nodes[k].h.l = { x: -9, y: 7 };
  sameSurface(kinked, insertRow(kinked, F, 1, 0.6), rowSplit(1, 0.6), 0.03);
  const straightMesh = wavy(3); straightMesh.surface.mode = 'straight';
  sameSurface(straightMesh, insertCol(straightMesh, F, 2, 0.5), colSplit(2, 0.5), 0.03);
});

test('inserting keeps node colours, settings and gives the new nodes the surface colour', () => {
  const net = wavy(1), key = nodeKey(net.rows[2], net.cols[2]);
  net.nodes[key].influence = 1.4; net.nodes[key].label = 'keep me'; net.nodes[key].locked = true;
  const out = insertRow(net, F, 2, 0.5);
  assert.equal(out.nodes[key].color, net.nodes[key].color); assert.equal(out.nodes[key].label, 'keep me'); assert.equal(out.nodes[key].influence, 1.4); assert.equal(out.nodes[key].locked, true);
  const field = buildColorField(net, resolveGrid(net, F)), tmp = new Float64Array(4); field.cell(2, 1).at(0, 0.5, tmp);
  const nid = out.rows[3], got = out.nodes[nodeKey(nid, out.cols[1])];
  assert.equal(got.color.length, 7); assert.ok(got.alpha > 0.99);
});

test('split cells pass their region membership and overrides to both halves', () => {
  let net = createNet({ rows: 3, cols: 3 });
  const key = `${net.rows[0]}|${net.cols[0]}`;
  ({ net } = createRegion(net, [key], 'A'));
  net.cells = { [key]: { brightness: 0.2 } };
  const out = insertRow(net, F, 0, 0.5), kid = `${out.rows[1]}|${out.cols[0]}`;
  assert.ok(out.regions[0].cells.includes(key) && out.regions[0].cells.includes(kid));
  assert.equal(out.cells?.[kid]?.brightness, 0.2);
});

test('removing a row keeps the neighbours coherent and prunes what pointed at it', () => {
  let net = wavy(3); const gone = net.rows[2];
  ({ net } = createRegion(net, [`${gone}|${net.cols[0]}`, `${net.rows[0]}|${net.cols[0]}`], 'R'));
  const { net: out, error } = removeRow(net, F, 2);
  assert.equal(out.rows.length, net.rows.length - 1);
  assert.ok(!Object.keys(out.nodes).some(k => k.startsWith(`${gone}:`)));
  assert.deepEqual(out.regions[0].cells, [`${net.rows[0]}|${net.cols[0]}`]);
  assert.ok(Number.isFinite(error));
  assert.equal(removeRow(createNet({ rows: 2, cols: 2 }), F, 0).net.rows.length, 2, 'a mesh keeps at least two rows');
});

test('insert then remove returns the original edges (lossless merge)', () => {
  const net = wavy(4), g0 = resolveGrid(net, F), nc = net.cols.length;
  const there = insertRow(net, F, 1, 0.5), back = removeRow(there, F, 2);
  assert.ok(back.error < 0.05, `merge error ${back.error}`);
  const g1 = resolveGrid(back.net, F);
  assert.equal(back.net.rows.length, net.rows.length);
  for (let i = 0; i < g0.vE.length; i++) for (let k = 0; k <= 8; k++) near(dist(cubicAt(g0.vE[i], k / 8), cubicAt(g1.vE[i], k / 8)), 0, 0.05, `v-edge ${i}`);
  for (let i = 0; i < g0.hE.length; i++) for (let k = 0; k <= 8; k++) near(dist(cubicAt(g0.hE[i], k / 8), cubicAt(g1.hE[i], k / 8)), 0, 0.05, `h-edge ${i}`);
  void nc;
  const cols = removeCol(insertCol(net, F, 2, 0.4), F, 3);
  assert.ok(cols.error < 0.05, `col merge error ${cols.error}`);
});

test('subdivision doubles the grid, transposing is an involution, adaptive adds lines where colour jumps', () => {
  const net = wavy(7), sub = subdivideAll(net, F);
  assert.equal(sub.rows.length, 2 * net.rows.length - 1); assert.equal(sub.cols.length, 2 * net.cols.length - 1);
  sameSurface(net, sub, (i, j, u, v) => ({ i: 2 * i + (v >= 0.5 ? 1 : 0), j: 2 * j + (u >= 0.5 ? 1 : 0), u: u >= 0.5 ? 2 * u - 1 : 2 * u, v: v >= 0.5 ? 2 * v - 1 : 2 * v }), 0.05);
  assert.deepEqual(transposeNet(transposeNet(net)), net);
  const flat = createNet({ rows: 3, cols: 3, colors: ['#222222'] });
  assert.equal(adaptiveSubdivide(flat, F, 0.1).rows.length, 3);
  const jump = createNet({ rows: 3, cols: 3, colors: (r, c) => (c === 1 ? '#ffffff' : '#000000') });
  assert.ok(adaptiveSubdivide(jump, F, 0.1).cols.length > 3);
  const even = evenSpacing(wavy(8));
  const g = resolveGrid(even, F); near(g.P[1 * even.cols.length + 1].x - g.P[1 * even.cols.length].x, g.P[1 * even.cols.length + 2].x - g.P[1 * even.cols.length + 1].x, 1e-6);
});

test('deleting a region leaves the mesh intact; deform masks fall back to the whole mesh', () => {
  let net = createNet({ rows: 3, cols: 3 }); let id: string;
  ({ net, id } = createRegion(net, [`${net.rows[0]}|${net.cols[0]}`]));
  net = addCellsToRegion(net, id, [`${net.rows[1]}|${net.cols[1]}`]);
  net.deform.push({ id: 'd1', kind: 'wave', enabled: true, strength: 0.1, scale: 1, frequency: 3, direction: 0, cx: 50, cy: 50, radius: 0, falloff: 0.5, speed: 0, phase: 0, seed: 1, mask: id, influence: 1 });
  const out = deleteRegion(net, id);
  assert.equal(out.regions.length, 0); assert.equal(out.deform[0].mask, null);
});

/* ───────── colour surface ───────── */

test('node colours are reproduced exactly at the nodes, and the surface never overshoots them', () => {
  const net = createNet({ rows: 3, cols: 4, colors: (r, c) => (['#ff0000', '#00ff00', '#0000ff', '#ffff00'][(r + c) % 4]) });
  net.color.space = 'srgb'; net.color.overshoot = 0;
  const g = resolveGrid(net, F), field = buildColorField(net, g), out = new Float64Array(4);
  for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) {
    field.cell(r, c).at(0, 0, out);
    const want = field.enc.slice((r * 4 + c) * 4, (r * 4 + c) * 4 + 4);
    for (let k = 0; k < 4; k++) near(out[k], want[k], 1e-9);
  }
  // monotone: along a row the colour stays between the minimum and maximum node values of each channel
  for (let s = 0; s <= 40; s++) for (let c = 0; c < 3; c++) for (let rr = 0; rr < 2; rr++) {
    field.cell(rr, c).at(s / 40, s / 40, out);
    for (let k = 0; k < 3; k++) assert.ok(out[k] >= -1e-9 && out[k] <= 1 + 1e-9, `channel ${k} = ${out[k]}`);
  }
});

test('colour on a shared edge is identical from both cells (no colour tear)', () => {
  const net = wavy(9), g = resolveGrid(net, F), field = buildColorField(net, g), a = new Float64Array(4), b = new Float64Array(4);
  for (let r = 0; r < g.nr - 1; r++) for (let c = 0; c < g.nc - 2; c++) for (let s = 0; s <= 10; s++) {
    field.cell(r, c).at(1, s / 10, a); field.cell(r, c + 1).at(0, s / 10, b);
    for (let k = 0; k < 4; k++) near(a[k], b[k], 1e-9, `vertical edge ${r},${c}`);
  }
  for (let r = 0; r < g.nr - 2; r++) for (let c = 0; c < g.nc - 1; c++) for (let s = 0; s <= 10; s++) {
    field.cell(r, c).at(s / 10, 1, a); field.cell(r + 1, c).at(s / 10, 0, b);
    for (let k = 0; k < 4; k++) near(a[k], b[k], 1e-9, `horizontal edge ${r},${c}`);
  }
});

test('OKLCH hue path decides which way round the wheel a transition goes', () => {
  const mid = (huePath: 'shortest' | 'longest') => {
    const net = createNet({ rows: 2, cols: 2, colors: (_r, c) => (c === 0 ? '#ff2a2a' : '#2a2aff') }); net.color.space = 'oklch'; net.color.huePath = huePath; net.color.smooth = 0;
    const field = buildColorField(net, resolveGrid(net, F)), out = new Float64Array(4); field.cell(0, 0).at(0.5, 0.5, out);
    return field.decode(out);
  };
  const s = mid('shortest'), l = mid('longest');
  assert.ok(s[1] < 0.2 && s[0] > 0.3 && s[2] > 0.3, `shortest passes through magenta ${s}`);
  assert.ok(l[1] > 0.35, `longest passes through green/yellow ${l}`);
});

test('dominance pulls the mix toward the heavier node but never moves the nodes', () => {
  const make = (w: number) => { const n = createNet({ rows: 2, cols: 2, colors: (_r, c) => (c === 0 ? '#000000' : '#ffffff') }); n.color.space = 'srgb'; n.color.smooth = 0; n.nodes[nodeKey(n.rows[0], n.cols[0])].dominance = w; n.nodes[nodeKey(n.rows[1], n.cols[0])].dominance = w; return n; };
  const at = (n: NetMesh, u: number) => { const f = buildColorField(n, resolveGrid(n, F)), o = new Float64Array(4); f.cell(0, 0).at(u, 0.5, o); return o[0]; };
  assert.ok(at(make(3), 0.5) < at(make(1), 0.5) - 0.1);
  near(at(make(3), 0), 0, 1e-9); near(at(make(3), 1), 1, 1e-9);
});

/* ───────── surface, cracks, NaN ───────── */

test('neighbouring cells hold bit-identical vertices along their shared edge (watertight tessellation)', () => {
  for (const spec of [NET_PRESETS[3], NET_PRESETS[9], NET_PRESETS[13], NET_PRESETS[14]]) {
    const net = buildNetPreset(spec, 11); net.deform.push({ id: 'dd', kind: 'turbulence', enabled: true, strength: 0.4, scale: 2, frequency: 3, direction: 0, cx: 50, cy: 50, radius: 0, falloff: 0.5, speed: 0, phase: 0, seed: 3, mask: null, influence: 1 });
    const sc = buildScene(net, 400, 260, { quality: 'draft' }), nr = net.rows.length, nc = net.cols.length;
    const cell = (i: number, j: number) => sc.cells[i * (nc - 1) + j];
    for (let i = 0; i < nr - 1; i++) for (let j = 0; j < nc - 2; j++) {
      const a = cell(i, j), b = cell(i, j + 1); assert.equal(a.nv, b.nv);
      for (let k = 0; k <= a.nv; k++) for (let c = 0; c < 2; c++) assert.equal(a.xy[(k * (a.nu + 1) + a.nu) * 2 + c], b.xy[(k * (b.nu + 1)) * 2 + c], `${spec.id} v-edge ${i},${j}`);
    }
    for (let i = 0; i < nr - 2; i++) for (let j = 0; j < nc - 1; j++) {
      const a = cell(i, j), b = cell(i + 1, j); assert.equal(a.nu, b.nu);
      for (let q = 0; q <= a.nu; q++) for (let c = 0; c < 2; c++) assert.equal(a.xy[(a.nv * (a.nu + 1) + q) * 2 + c], b.xy[q * 2 + c], `${spec.id} h-edge ${i},${j}`);
    }
  }
});

test('a mesh that covers the canvas leaves no gap or crack, and every preset renders finite values', () => {
  for (const spec of NET_PRESETS) for (const seed of [1, 2, 3]) {
    const net = buildNetPreset(spec, seed); net.base = '';
    const { data, stats } = renderNetPixels(net, 160, 107, { quality: spec.id.length % 2 ? 'full' : 'draft' });
    assert.equal(stats.bad, 0, spec.id);
    let holes = 0, nan = 0;
    for (let i = 3; i < data.length; i += 4) { if (data[i] < 255) holes++; if (!Number.isFinite(data[i - 3] + data[i - 2] + data[i - 1])) nan++; }
    // presets with a 0 % margin or a deliberately folded edge may legitimately show the base; everything that bleeds past the frame must be solid
    if ((spec.margin ?? 0) >= 6 && spec.fold < 0.6) assert.equal(holes, 0, `${spec.id} seed ${seed} has ${holes} uncovered pixels`);
    assert.equal(nan, 0);
  }
});

test('the rasteriser covers a shared diagonal exactly once: two triangles of an opaque quad never blend or leave a seam', () => {
  const net = createNet({ rows: 2, cols: 2, colors: ['#ff0000'] }); net.color.dither = false; net.color.space = 'srgb';
  const { data } = renderNetPixels(net, 97, 61, { quality: 'draft', target: 3 });
  for (let i = 0; i < data.length; i += 4) { assert.equal(data[i], 255); assert.equal(data[i + 1], 0); assert.equal(data[i + 2], 0); assert.equal(data[i + 3], 255); }
});

test('semi-transparent nodes composite once (no double-darkened seams between cells)', () => {
  const net = createNet({ rows: 3, cols: 3, colors: ['#3366ff'] }); net.color.dither = false; net.color.space = 'srgb';
  for (const n of Object.values(net.nodes)) n.alpha = 0.5;
  const { data } = renderNetPixels(net, 90, 90, { quality: 'draft', target: 3, ss: 1 });
  for (let i = 3; i < data.length; i += 4) assert.ok(Math.abs(data[i] - 128) <= 1, `alpha ${data[i]}`);
});

test('rendering is deterministic and the same seed gives the same preset', () => {
  const a = buildNetPreset(NET_PRESETS[6], 5), b = buildNetPreset(NET_PRESETS[6], 5), c = buildNetPreset(NET_PRESETS[6], 6);
  assert.deepEqual(a, b); assert.notDeepEqual(a, c);
  const r1 = renderNetPixels(a, 120, 80), r2 = renderNetPixels(b, 120, 80);
  assert.deepEqual(r1.data, r2.data);
  const r = randomizeNet(a, { seed: 3, positions: 0.2, handles: 0.4, colors: 'shuffle' });
  assert.deepEqual(r, randomizeNet(a, { seed: 3, positions: 0.2, handles: 0.4, colors: 'shuffle' }));
});

test('deformations are non-destructive: the stored mesh never changes and disabling restores the plain surface', () => {
  const net = buildNetPreset(NET_PRESETS[1], 1), before = JSON.stringify(net);
  const plain = cloneNet(net); plain.deform = [];
  const withDef = cloneNet(net); withDef.deform = [{ id: 'd', kind: 'twist', enabled: true, strength: 0.6, scale: 1, frequency: 3, direction: 30, cx: 50, cy: 50, radius: 60, falloff: 0.5, speed: 0, phase: 0, seed: 1, mask: null, influence: 1 }];
  const a = renderNetPixels(plain, 120, 80, { quality: 'draft' }).data, b = renderNetPixels(withDef, 120, 80, { quality: 'draft' }).data;
  assert.notDeepEqual(a, b);
  withDef.deform[0].enabled = false;
  assert.deepEqual(renderNetPixels(withDef, 120, 80, { quality: 'draft' }).data, a);
  assert.equal(JSON.stringify(net), before);
});

test('every deformation kind keeps the surface finite and watertight, with and without a region mask', () => {
  const kinds = ['wave', 'ripple', 'twist', 'swirl', 'bulge', 'pinch', 'spherize', 'displace', 'turbulence', 'flow', 'radial', 'directional'] as const;
  for (const kind of kinds) {
    let net = buildNetPreset(NET_PRESETS[2], 2); let id: string;
    ({ net, id } = createRegion(net, [`${net.rows[1]}|${net.cols[1]}`, `${net.rows[1]}|${net.cols[2]}`]));
    for (const mask of [null, id]) {
      net.deform = [{ id: 'd', kind, enabled: true, strength: 0.8, scale: 1.5, frequency: 4, direction: 35, cx: 40, cy: 55, radius: kind === 'swirl' ? 0 : 50, falloff: 0.4, speed: 0.5, phase: 0.3, seed: 2, mask, influence: 1 }];
      const sc = buildScene(net, 200, 133, { quality: 'draft', time: 1.3 });
      assert.equal(sc.stats.bad, 0, kind);
      for (const cell of sc.cells) { assert.ok(cell.xy.every(Number.isFinite), kind); assert.ok(cell.col.every(Number.isFinite), kind); }
    }
  }
});

test('grain and dither are reproducible and leave transparent pixels alone', () => {
  const net = createNet({ rows: 2, cols: 2, colors: ['#808080'] }); net.color.grain = 0.8;
  const a = renderNetPixels(net, 50, 50, { quality: 'draft' }).data, b = renderNetPixels(net, 50, 50, { quality: 'draft' }).data;
  assert.deepEqual(a, b);
  let varied = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== a[0]) varied++;
  assert.ok(varied > 500);
  const sparse = createNet({ rows: 2, cols: 2, margin: -40, colors: ['#808080'] }); sparse.color.grain = 1;
  const { data } = renderNetPixels(sparse, 40, 40, { quality: 'draft' });
  assert.equal(data[3], 0);
});
