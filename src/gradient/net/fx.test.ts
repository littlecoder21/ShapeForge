import test from 'node:test';
import assert from 'node:assert/strict';
import { CH, buildColorField } from './color';
import { copyNodeSettings, pasteNodeSettings } from './edit';
import {
  GRAIN_TONE_FLOOR, clearNodeFx, colorGroups, fxAmount, grainNoise, grainTone, hasNodeFx, nodesOfColors, reachExponent, setNodeFx, shapeAmount, similarNodes,
} from './fx';
import { keyAt, resolveGrid } from './grid';
import { cloneNet, normalizeNet, normalizeNetFx, normalizeNodeFx } from './normalize';
import { NET_PRESETS, buildNetPreset } from './presets';
import { renderNetPixels } from './raster';
import { setCellGrade } from './regions';
import { buildScene } from './scene';
import { createNet, insertRow } from './topology';
import { cellKey, type NetMesh } from './types';

/* Colour-following effects: grain, soften and glow ride on the node colours (not on cells), fade through the blends and keep every
 * render deterministic. The renderer itself is covered by the byte-for-byte checks in netRuntime.test.ts. */

const F = { w: 600, h: 400 };
/** a regular net in which every node has the colour `color(r, c)` */
/** every node free: the outer nodes of a new mesh are fixed by default, and group edits skip fixed nodes */
const free = (net: NetMesh): NetMesh => { for (const node of Object.values(net.nodes)) delete node.locked; return net; };
const plain = (rows: number, cols: number, color: (r: number, c: number) => string = () => '#7a8fa6'): NetMesh => free(createNet({ rows, cols, colors: (r, c) => color(r, c) }));
const allKeys = (net: NetMesh) => Object.keys(net.nodes);
const pixels = (net: NetMesh, w = 120, h = 80) => renderNetPixels(net, w, h, { quality: 'full' }).data;
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/** mean |Δ| of the colour channels between two renders inside a box of pixels */
function meanDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, [x0, y0, x1, y1]: [number, number, number, number]): number {
  let sum = 0, n = 0;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.floor(y1); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.floor(x1); x++) {
    const i = (y * w + x) * 4;
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); n += 3;
  }
  return n ? sum / n : 0;
}
/** the pixel box of cell (i, j), shrunk to its middle so curved borders cannot matter */
function cellBox(net: NetMesh, w: number, h: number, i: number, j: number, inset = 0.2): [number, number, number, number] {
  const g = resolveGrid(net, { w, h }), P = (r: number, c: number) => g.P[r * g.nc + c];
  const xs = [P(i, j).x, P(i, j + 1).x, P(i + 1, j).x, P(i + 1, j + 1).x], ys = [P(i, j).y, P(i, j + 1).y, P(i + 1, j).y, P(i + 1, j + 1).y];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), dx = (x1 - x0) * inset, dy = (y1 - y0) * inset;
  return [x0 + dx, y0 + dy, x1 - dx, y1 - dy];
}

/* ───────── model ───────── */

test('node effects and the effect look survive serialisation; bad values are cleaned up', () => {
  const base = buildNetPreset(NET_PRESETS[0], 3);
  let net = setNodeFx(base, allKeys(base).slice(0, 3), { grain: 0.6, soften: 0.25 });
  net = { ...net, fx: { reach: 0.8, grainSize: 3 } };
  assert.deepEqual(normalizeNet(JSON.parse(JSON.stringify(net))), net);

  assert.deepEqual(normalizeNodeFx({ grain: 4, soften: -1, glow: 'x', other: 1 }), { grain: 1 }, 'clamped to 0…1, zero / invalid dropped');
  assert.equal(normalizeNodeFx({ grain: 0 }), undefined);
  assert.equal(normalizeNodeFx(undefined), undefined);
  assert.equal(normalizeNetFx({ reach: 0.5, grainSize: 1, softenSize: 1.5, glowSize: 7 }), undefined, 'the defaults are not stored');
  assert.deepEqual(normalizeNetFx({ reach: 5, grainSize: 99 }), { reach: 1, grainSize: 8 });
});

test('a mesh without node effects renders exactly as before: the look settings only matter to the effects they shape', () => {
  for (const spec of NET_PRESETS) {
    const net = buildNetPreset(spec, 4);
    assert.equal(hasNodeFx(net), false, spec.id);
    // the surface amounts of a node-limited scene are not colour effects: they add one channel per vertex and nothing else
    assert.equal(buildScene(net, 60, 40).stride, spec.reliefNodes ? 8 : 5, `${spec.id}: no soften / glow means the lean vertex layout`);
    const reach: NetMesh = { ...net, fx: { reach: 0.9, softenSize: 3, glowSize: 12 } };
    assert.ok(same(pixels(net, 60, 40), pixels(reach, 60, 40)), `${spec.id}: reach and the soften / glow sizes have nothing to act on`);
    const coarse: NetMesh = { ...net, fx: { grainSize: 4 } };
    // the grain size is the look of every grain in the mesh: with no grain at all it changes nothing, with the layer's own grain it does
    assert.equal(same(pixels(net, 60, 40), pixels(coarse, 60, 40)), net.color.grain === 0, `${spec.id}: grain size follows the grain`);
  }
});

test('setNodeFx clamps, zero removes, locked nodes are skipped; clearNodeFx and fxAmount agree', () => {
  const net = plain(3, 3), [a, b, c] = allKeys(net);
  const locked = cloneNet(net); locked.nodes[c].locked = true;
  let n = setNodeFx(locked, [a, b, c], { grain: 2, glow: 0.3333333 });
  assert.deepEqual(n.nodes[a].fx, { grain: 1, glow: 0.333 });
  assert.equal(n.nodes[c].fx, undefined, 'locked');
  assert.equal(net.nodes[a].fx, undefined, 'the input is never changed');

  n = setNodeFx(n, [a], { grain: 0 });
  assert.deepEqual(n.nodes[a].fx, { glow: 0.333 });
  n = setNodeFx(n, [a], { glow: 0 });
  assert.equal(n.nodes[a].fx, undefined, 'no amounts left: the object is gone');
  assert.equal(hasNodeFx(n), true, 'node b still has some');

  n = setNodeFx(net, [a], { soften: 0.2 }); n = setNodeFx(n, [b], { soften: 0.6 });
  const amount = fxAmount(n, [a, b], 'soften');
  assert.ok(Math.abs(amount.value - 0.4) < 1e-9 && amount.mixed);
  assert.deepEqual(fxAmount(n, [a], 'soften'), { value: 0.2, mixed: false });
  assert.deepEqual(fxAmount(n, [], 'grain'), { value: 0, mixed: false });
  assert.equal(hasNodeFx(clearNodeFx(n, [a])), true);
  assert.equal(hasNodeFx(clearNodeFx(n)), false);
  assert.equal(clearNodeFx(n, [a]).nodes[a].fx, undefined);
  assert.deepEqual(clearNodeFx(n, [a]).nodes[b].fx, { soften: 0.6 });
});

test('colours can be picked as groups: every node is in exactly one, selection by colour finds them all', () => {
  const net = plain(4, 4, (r, c) => ((r + c) % 3 === 0 ? '#101010' : (r + c) % 3 === 1 ? '#2fa84f' : '#e8e4d8'));
  const groups = colorGroups(net), keys = groups.flatMap(g => g.keys);
  assert.equal(groups.length, 3);
  assert.equal(new Set(keys).size, 16);
  assert.equal(keys.length, 16);
  for (let i = 1; i < groups.length; i++) assert.ok(groups[i - 1].keys.length >= groups[i].keys.length, 'most used first');
  const green = nodesOfColors(net, ['#2fa84f']);
  assert.deepEqual([...green].sort(), [...groups.find(g => g.color === '#2fa84f')!.keys].sort());
  assert.equal(nodesOfColors(net, ['#2fa84f', '#101010']).length, green.length + groups.find(g => g.color === '#101010')!.keys.length);
  assert.ok(similarNodes(net, green[0]).includes(green[0]));
  assert.deepEqual(similarNodes(net, 'missing'), []);
  assert.equal(nodesOfColors(net, ['#ff00ff']).length, 0);
});

/* ───────── how far an effect reaches ───────── */

test('reach only changes how fast an amount falls away, never the peak', () => {
  assert.equal(reachExponent(0.5), 1);
  assert.ok(reachExponent(0) > 1 && reachExponent(1) < 1);
  assert.ok(reachExponent(0.2) > reachExponent(0.4) && reachExponent(0.6) > reachExponent(0.9));
  for (const p of [reachExponent(0), 1, reachExponent(1)]) {
    assert.equal(shapeAmount(0.8, 0.8, p), 0.8, 'the strongest node keeps its amount');
    assert.equal(shapeAmount(0, 0.8, p), 0);
    assert.equal(shapeAmount(0.5, 0, p), 0);
  }
  assert.ok(shapeAmount(0.4, 0.8, reachExponent(0)) < 0.4, 'low reach hugs the colour');
  assert.ok(shapeAmount(0.4, 0.8, reachExponent(1)) > 0.4, 'high reach carries a weak effect further');
  assert.equal(shapeAmount(0.4, 0.8, 1), 0.4);
});

test('an effect amount fades through the blends: continuous across cell borders, nothing stops at an outline', () => {
  const base = plain(5, 5, (r, c) => ((r + c) % 2 ? '#2fa84f' : '#101010')), net = setNodeFx(base, [keyAt(base, 2, 2)], { grain: 1 });
  const field = buildColorField(net, resolveGrid(net, F));
  const ch = CH + field.fx.indexOf('grain');
  assert.ok(ch >= CH, 'grain is an active effect channel');
  const out = new Float64Array(field.channels), steps = 100;
  /* walk along the net line through the node (the bottom edge of cell row 1, v = 1) cell by cell */
  const line: number[] = [], cellStart: number[] = [];
  for (let j = 0; j < 4; j++) {
    cellStart.push(line.length);
    for (let s = 0; s <= steps; s++) { field.cell(1, j).at(s / steps, 1, out); line.push(out[ch]); }
  }
  assert.ok(Math.abs(Math.max(...line) - 1) < 1e-9, 'the node itself carries the full amount');
  for (let j = 0; j < 3; j++) assert.ok(Math.abs(line[cellStart[j] + steps] - line[cellStart[j + 1]]) < 1e-9, `no jump at the border of cell ${j} and ${j + 1}`);
  let widest = 0;
  for (let k = 1; k < line.length; k++) if (k % (steps + 1) !== 0) widest = Math.max(widest, Math.abs(line[k] - line[k - 1]));
  assert.ok(widest < 0.05, `the amount changes gradually (biggest step ${widest.toFixed(3)} of 1)`);
  assert.ok(line.slice(0, steps + 1).every(v => Math.abs(v) < 1e-9), 'two cells away from the node: nothing');
  assert.ok(line[cellStart[1] + steps / 2] > 0.05 && line[cellStart[1] + steps / 2] < 0.95, 'half way into the blend: a weaker amount');
});

test('grain placed on a colour appears where that colour is, softly, and nowhere else', () => {
  const w = 160, h = 160;
  const net = plain(5, 5, (r, c) => ((r + c) % 2 ? '#2fa84f' : '#101010'));
  const green = nodesOfColors(net, ['#2fa84f']), grainy = setNodeFx(net, green, { grain: 0.9 });
  const a = pixels(net, w, h), b = pixels(grainy, w, h);
  assert.ok(!same(a, b));
  assert.ok(same(pixels(grainy, w, h), b), 'deterministic');
  // every cell touches two green and two black nodes here, so grain is everywhere but strongest on the green side of each cell
  const g = resolveGrid(net, { w, h });
  const at = (r: number, c: number) => g.P[r * g.nc + c];
  const probe = (p: { x: number; y: number }): number => meanDiff(a, b, w, [p.x - 6, p.y - 6, p.x + 6, p.y + 6]);
  const onGreen = probe(at(1, 2)) /* (1+2) odd: green */, onBlack = probe(at(2, 2)) /* even: black */, between = probe({ x: (at(1, 2).x + at(2, 2).x) / 2, y: (at(1, 2).y + at(2, 2).y) / 2 });
  assert.ok(onGreen > 0, 'grain on the green node');
  assert.ok(onBlack < onGreen, `the black node, ${onBlack.toFixed(2)}, is calmer than the green one, ${onGreen.toFixed(2)}`);
  assert.ok(between > 0, 'and the blend between them carries some grain, not none');
});

/* ───────── the film model ───────── */

test('grain is calmer in deep shadows and bright highlights than in the mid-tones', () => {
  assert.equal(grainTone(0.5), 1);
  assert.ok(Math.abs(grainTone(0) - GRAIN_TONE_FLOOR) < 1e-12 && Math.abs(grainTone(1) - GRAIN_TONE_FLOOR) < 1e-12);
  assert.ok(grainTone(-3) === grainTone(0) && grainTone(7) === grainTone(1), 'clamped');
  for (let k = 0; k < 10; k++) assert.ok(grainTone((k + 1) / 20) >= grainTone(k / 20) - 1e-12, 'rising towards the mid-tones');
  assert.ok(Math.abs(grainTone(0.2) - grainTone(0.8)) < 1e-12, 'symmetric');

  const strength = (color: string) => {
    const net = plain(3, 3, () => color), noisy = setNodeFx(net, allKeys(net), { grain: 1 });
    return meanDiff(pixels(net, 90, 60), pixels(noisy, 90, 60), 90, [10, 10, 80, 50]);
  };
  const dark = strength('#0b0b0b'), mid = strength('#808080'), bright = strength('#f6f6f6');
  assert.ok(mid > 0.5, `mid-tones show grain (${mid.toFixed(2)})`);
  assert.ok(dark < mid * 0.75, `deep shadows stay calm: ${dark.toFixed(2)} vs ${mid.toFixed(2)}`);
  assert.ok(bright < mid * 0.75, `bright highlights stay calm: ${bright.toFixed(2)} vs ${mid.toFixed(2)}`);
});

test('grain noise is zero-centred, bounded, and soft when the grains are large', () => {
  let sum = 0, n = 0, fine = 0, coarse = 0;
  for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) {
    const a = grainNoise(x, y, 7, 1), b = grainNoise(x + 1, y, 7, 1), c = grainNoise(x, y, 7, 4), d = grainNoise(x + 1, y, 7, 4);
    assert.ok(Math.abs(a) <= 1 && Math.abs(c) <= 1);
    sum += a; n++; fine += Math.abs(a - b); coarse += Math.abs(c - d);
  }
  assert.ok(Math.abs(sum / n) < 0.05, `mean ${(sum / n).toFixed(3)}`);
  assert.ok(coarse < fine * 0.5, 'big grains are soft clumps: neighbouring pixels agree');
  assert.equal(grainNoise(12, 5, 3, 1), grainNoise(12, 5, 3, 1));
  assert.notEqual(grainNoise(12, 5, 3, 1), grainNoise(12, 5, 4, 1), 'the seed changes the pattern');
});

test('soften melts a hard edge where the colour is, and only there', () => {
  /* black on the left, white on the right, the two meeting in a 0.4 % wide cell: a razor edge */
  const hard = plain(4, 4, (r, c) => (c < 2 ? '#0c0c0c' : '#f4f4f4'));
  for (let r = 0; r < 4; r++) { hard.nodes[keyAt(hard, r, 1)].x = 49.8; hard.nodes[keyAt(hard, r, 2)].x = 50.2; }
  const w = 160, h = 80;
  const sharpest = (data: Uint8ClampedArray, y: number) => { let m = 0; for (let x = 1; x < w; x++) m = Math.max(m, Math.abs(data[(y * w + x) * 4] - data[(y * w + x - 1) * 4])); return m; };
  const before = pixels(hard, w, h);
  assert.ok(sharpest(before, 40) > 200, 'the edge is a single step');

  const all = allKeys(hard), soft = setNodeFx(hard, all, { soften: 1 });
  assert.equal(buildScene(soft, w, h).stride, 7, 'soften and glow ride along as two more amounts per vertex');
  const after = pixels(soft, w, h);
  assert.ok(sharpest(after, 40) < sharpest(before, 40) * 0.5, `the edge is melted: ${sharpest(after, 40)} vs ${sharpest(before, 40)}`);

  /* only the top row of nodes softens: the bottom of the picture keeps its razor edge, exactly */
  const top = pixels(setNodeFx(hard, [0, 1, 2, 3].map(c => keyAt(hard, 0, c)), { soften: 1 }), w, h);
  assert.ok(sharpest(top, 2) < sharpest(before, 2) * 0.6, 'softened near the nodes that carry it');
  assert.equal(sharpest(top, h - 2), sharpest(before, h - 2), 'untouched far from them');
});

test('glow adds light around bright colours and leaves dark ones alone', () => {
  const lit = plain(5, 5, (r, c) => (r === 2 && c === 2 ? '#ffffff' : '#1a1a2a')), w = 120, h = 120;
  const plainPx = pixels(lit, w, h), glowing = pixels(setNodeFx(lit, allKeys(lit), { glow: 1 }), w, h);
  const around = (data: Uint8ClampedArray, x: number, y: number) => data[(y * w + x) * 4] + data[(y * w + x) * 4 + 1] + data[(y * w + x) * 4 + 2];
  const g = resolveGrid(lit, { w, h }), centre = g.P[2 * g.nc + 2];
  const nearX = Math.round(centre.x + w * 0.1), nearY = Math.round(centre.y);
  assert.ok(around(glowing, nearX, nearY) > around(plainPx, nearX, nearY) + 6, 'a halo next to the bright node');
  assert.ok(around(glowing, Math.round(centre.x), Math.round(centre.y)) >= around(plainPx, Math.round(centre.x), Math.round(centre.y)) - 1, 'light is only ever added');
  assert.ok(around(glowing, 3, 3) - around(plainPx, 3, 3) < 3, 'the far dark corner stays dark');
  let louder = 0;
  for (let i = 0; i < glowing.length; i++) if (glowing[i] < plainPx[i] - 1) louder++;
  assert.equal(louder, 0, 'no pixel gets darker');
});

/* ───────── editing ───────── */

test('a row inserted between nodes with effects inherits the effect amounts of the colour', () => {
  const base = free(buildNetPreset(NET_PRESETS[0], 2)), top = keyAt(base, 0, 1), under = keyAt(base, 1, 1);
  const net = setNodeFx(base, [top, under], { grain: 0.8, glow: 0.2 });
  const added = insertRow(net, F, 0);
  assert.equal(added.rows.length, base.rows.length + 1);
  const mid = added.nodes[keyAt(added, 1, 1)], beside = added.nodes[keyAt(added, 1, 0)];
  assert.ok(mid.fx && Math.abs(mid.fx.grain! - 0.8) < 0.02 && Math.abs(mid.fx.glow! - 0.2) < 0.02, JSON.stringify(mid.fx));
  assert.equal(beside.fx, undefined, 'no amounts on either side, none in between');
  assert.ok(hasNodeFx(added));
});

test('copy and paste move effect amounts only when the Effects group is chosen', () => {
  const base = plain(3, 3, (r, c) => ['#ff0000', '#00ff00', '#0000ff'][c]), [a, b, c] = [keyAt(base, 0, 0), keyAt(base, 1, 1), keyAt(base, 2, 2)];
  const net = setNodeFx(base, [a], { grain: 0.5, glow: 0.2 }), clip = copyNodeSettings(net, a)!;
  assert.deepEqual(clip.fx, { grain: 0.5, glow: 0.2 });

  const onlyFx = pasteNodeSettings(net, [b], clip, ['effects']);
  assert.deepEqual(onlyFx.nodes[b].fx, { grain: 0.5, glow: 0.2 });
  assert.equal(onlyFx.nodes[b].color, net.nodes[b].color, 'colour untouched');
  assert.notStrictEqual(onlyFx.nodes[b].fx, clip.fx, 'a copy, not a shared object');

  const noFx = pasteNodeSettings(net, [b], clip, ['color']);
  assert.equal(noFx.nodes[b].fx, undefined, 'without the Effects group the amounts stay behind');
  assert.equal(noFx.nodes[b].color, net.nodes[a].color);

  const empty = copyNodeSettings(net, c)!;
  assert.equal(empty.fx, undefined);
  assert.equal(pasteNodeSettings(onlyFx, [b], empty, ['effects']).nodes[b].fx, undefined, 'a node without effects clears them');
  assert.deepEqual(pasteNodeSettings(onlyFx, [b], empty, ['color']).nodes[b].fx, { grain: 0.5, glow: 0.2 }, 'unless Effects is left out');
});

test('copy and paste includes per-node distribution settings in the Flow group', () => {
  const base = plain(3, 3, (r, c) => ['#ff0000', '#00ff00', '#0000ff'][c]), [a, b] = [keyAt(base, 0, 0), keyAt(base, 1, 1)];
  base.nodes[a].softness = 0.8;
  base.nodes[a].spread = 1.6;
  base.nodes[a].falloff = 'gaussian';
  base.nodes[a].customFalloff = 2;
  base.nodes[a].boundarySharpness = 0.2;
  base.nodes[a].stretch = 1.7;
  const clip = copyNodeSettings(base, a)!;
  const out = pasteNodeSettings(base, [b], clip, ['colorFlow']);
  assert.equal(out.nodes[b].softness, 0.8);
  assert.equal(out.nodes[b].spread, 1.6);
  assert.equal(out.nodes[b].falloff, 'gaussian');
  assert.equal(out.nodes[b].customFalloff, 2);
  assert.equal(out.nodes[b].boundarySharpness, 0.2);
  assert.equal(out.nodes[b].stretch, 1.7);
});

/* ───────── cell grain ───────── */

test('grain set on a cell bleeds softly into its neighbours instead of stopping at the cell outline', () => {
  const w = 200, h = 200, net = plain(6, 6, (r, c) => ((r * 3 + c) % 4 ? '#9a8f7c' : '#6f7f95'));
  const graded = setCellGrade(net, [cellKey(net.rows[2], net.cols[2])], { grain: 0.9 });
  const a = pixels(net, w, h), b = pixels(graded, w, h);
  const own = meanDiff(a, b, w, cellBox(net, w, h, 2, 2, 0.1));
  const next = meanDiff(a, b, w, cellBox(net, w, h, 2, 3, 0.1));
  const diagonal = meanDiff(a, b, w, cellBox(net, w, h, 3, 3, 0.1));
  const far = meanDiff(a, b, w, cellBox(net, w, h, 4, 4, 0));
  assert.ok(own > 0.5, `the graded cell has grain (${own.toFixed(2)})`);
  assert.ok(next > 0.1 && next < own, `the next cell carries a weaker grain: ${next.toFixed(2)} vs ${own.toFixed(2)}`);
  assert.ok(diagonal > 0 && diagonal < next, `and the one beyond a corner a weaker one still: ${diagonal.toFixed(2)}`);
  assert.equal(far, 0, 'two cells away nothing changed');
});
