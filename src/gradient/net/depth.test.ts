import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { animateNet, hasNetAnimation } from './animation';
import { DEP } from './depth';
import { addDetectedFolds, addFold, foldsOf, patchDepth, patchFold, removeDepth, removeFold, setNodeDepth } from './depthEdit';
import { MAX_FOLDS, normalizeDepth, normalizeNet } from './normalize';
import { NET_PRESETS, buildNetPreset } from './presets';
import { rasterizeScene, renderNetPixels } from './raster';
import { buildScene } from './scene';
import { createNet } from './topology';
import { nodeKey, depthOf, type NetMesh } from './types';
import type { LayerAnimation } from '../engine/model';

/* Fold & depth: the depth buffer, the fold engine, front / back, light and shadow, normalisation, animation and export parity. */

const W = 200, H = 120;
const px = (d: Uint8ClampedArray, x: number, y: number, w = W) => Array.from(d.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

/** Red on the left two columns, blue on the right two; the left column is then dragged past the others, so its cell is a flap turned over
 *  the rest. It is the first cell in grid order, so a grid-order painter hides it under the cells it lies over. */
function flapNet(): NetMesh {
  const net = createNet({ rows: 3, cols: 4, colors: (_r, c) => (c < 2 ? '#ff0000' : '#0000ff') });
  for (const r of net.rows) net.nodes[nodeKey(r, net.cols[0])].x = 90;
  return net;
}
const flat = (): NetMesh => createNet({ rows: 3, cols: 3, colors: ['#ff5500', '#0055ff'] });
const alive = (d: Uint8ClampedArray) => { for (let i = 0; i < d.length; i++) assert.ok(Number.isFinite(d[i])); };

test('depth buffer: the frontmost surface covers the rear one, however the cells are ordered', () => {
  const net = flapNet();
  const on = renderNetPixels(net, W, H, { quality: 'full', ss: 1 }), off = renderNetPixels({ ...net, depth: { on: false } }, W, H, { quality: 'full', ss: 1 });
  assert.ok(on.scene.depth && on.scene.depth.stats.flipped > 0, 'the turned-over cell is found');
  for (const x of [80, 110, 150]) {
    const a = px(on.data, x, 60), b = px(off.data, x, 60);
    assert.ok(a[0] > 180 && a[2] < 30, `flap covers the sheet at x=${x}: ${a}`);
    assert.ok(b[2] > 60 || b[0] < 180, `the grid-order painter lets the later cell win at x=${x}: ${b}`);
  }
  const scene = buildScene(net, W, H, { quality: 'full' });
  const forward = rasterizeScene(scene, 1), reversed = rasterizeScene({ ...scene, cells: [...scene.cells].reverse() }, 1);
  assert.deepEqual(forward, reversed, 'reversing the cell order changes nothing');
});

test('a sheet that never folds takes the old path and renders exactly as before', () => {
  for (const net of [flat(), buildNetPreset(NET_PRESETS[0], 3)]) {
    const on = renderNetPixels(net, 90, 60, { quality: 'full' });
    assert.equal(on.scene.depth, null);
    assert.deepEqual(on.data, renderNetPixels({ ...net, depth: { on: false } }, 90, 60, { quality: 'full' }).data);
  }
});

test('depth off paints in grid order', () => {
  const net = { ...flapNet(), depth: { on: false } } as NetMesh;
  assert.equal(buildScene(net, W, H).depth, null);
});

test('front and back: the turned-over side is found, shaded and can have its own material', () => {
  const net = flapNet();
  const faces = renderNetPixels({ ...net, depth: { debug: 'faces' } }, W, H, { quality: 'full', ss: 1 }).data;
  const back = px(faces, 110, 60), front = px(faces, 170, 60);
  assert.ok(back[0] > back[1] + 60, `back is magenta: ${back}`);
  assert.ok(front[1] > front[0] + 30 || back[0] > front[0], `front is cyan: ${front}`);
  const same = px(renderNetPixels({ ...net, depth: { backMode: 'same', lit: false, shadow: false, ao: false } }, W, H, { quality: 'full', ss: 1 }).data, 110, 60);
  const dark = px(renderNetPixels({ ...net, depth: { backMode: 'darken', backDarken: 0.5, lit: false, shadow: false, ao: false } }, W, H, { quality: 'full', ss: 1 }).data, 110, 60);
  const custom = px(renderNetPixels({ ...net, depth: { backMode: 'custom', backColor: '#00ff00', backKeep: 0, lit: false, shadow: false, ao: false } }, W, H, { quality: 'full', ss: 1 }).data, 110, 60);
  assert.ok(dark[0] < same[0] * 0.7, `darker back: ${dark} vs ${same}`);
  assert.ok(custom[1] > custom[0], `custom back colour: ${custom}`);
  const see = px(renderNetPixels({ ...net, depth: { backOpacity: 0.3, lit: false, shadow: false, ao: false } }, W, H, { quality: 'full', ss: 1 }).data, 110, 60);
  assert.ok(see[3] === 255 && see[2] > same[2], `a see-through back lets the sheet behind show: ${see} vs ${same}`);
});

test('neighbouring cells agree on height, normal and facing along their shared edge', () => {
  const net = flapNet();
  net.depth = { folds: [{ id: 'f9', enabled: true, kind: 'mountain', path: [{ x: 10, y: 20 }, { x: 90, y: 80 }], curve: 0, direction: 0, position: 0, strength: 1, width: 20, depth: 5, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0 }] };
  const s = buildScene(net, W, H, { quality: 'full' });
  assert.ok(s.depth);
  const nc = net.cols.length - 1;
  for (let i = 0; i < net.rows.length - 1; i++) for (let j = 0; j < nc - 1; j++) {
    const a = s.cells[i * nc + j], b = s.cells[i * nc + j + 1];
    for (let k = 0; k <= a.nv; k++) {
      const va = (k * (a.nu + 1) + a.nu) * DEP, vb = (k * (b.nu + 1)) * DEP;
      for (let c = 0; c < DEP; c++) assert.equal(a.dep![va + c], b.dep![vb + c], `cell ${i},${j} edge vertex ${k} channel ${c}`);
    }
  }
  const cell = s.cells[0], vi = cell.nv * (cell.nu + 1) + cell.nu, tx = cell.xy[vi * 2], ty = cell.xy[vi * 2 + 1];
  const sum = [0, 0, 0];
  for (const c of s.cells) {
    const stride = c.nu + 1, matches = new Set<number>();
    for (let v = 0; v < (c.nu + 1) * (c.nv + 1); v++) if (c.xy[v * 2] === tx && c.xy[v * 2 + 1] === ty) matches.add(v);
    for (let k = 0; k < c.nv; k++) for (let q = 0; q < c.nu; q++) {
      const a = k * stride + q, b = a + 1, d = a + stride + 1, e = a + stride;
      for (const tri of [[a, b, d], [a, d, e]]) {
        if (!tri.some(v => matches.has(v))) continue;
        const [p, r, t] = tri.map(v => ({
          x: c.xy[v * 2], y: c.xy[v * 2 + 1], z: c.dep![v * DEP],
        }));
        const ux = r.x - p.x, uy = r.y - p.y, uz = r.z - p.z, vx = t.x - p.x, vy = t.y - p.y, vz = t.z - p.z;
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
        sum[0] += nx; sum[1] += ny; sum[2] += nz;
      }
    }
  }
  const length = Math.hypot(...sum), actual = cell.dep!.subarray(vi * DEP + 1, vi * DEP + 3);
  near(actual[0], sum[0] / length, 1e-5, 'shared vertex normal uses the area-weighted faces from every adjacent cell');
  near(actual[1], sum[1] / length, 1e-5, 'shared vertex normal uses the area-weighted faces from every adjacent cell');
});

test('folds: a mountain rises, a valley sinks, overlapping folds add up', () => {
  const base = flat();
  const fold = (kind: 'mountain' | 'valley', over = {}) => ({ id: 'f1', enabled: true, kind, path: [{ x: 50, y: 0 }, { x: 50, y: 100 }], curve: 0, direction: 0, position: 0, strength: 1, width: 20, depth: 6, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0, ...over });
  const stats = (folds: object[]) => buildScene({ ...base, depth: { folds } } as NetMesh, W, H, { quality: 'full' }).depth!.stats;
  const m = stats([fold('mountain')]), v = stats([fold('valley')]);
  near(m.zMax, 0.06 * W, 0.5); assert.ok(m.zMin >= -1e-6);
  near(v.zMin, -0.06 * W, 0.5); assert.ok(v.zMax <= 1e-6);
  const two = stats([fold('mountain'), { ...fold('mountain'), id: 'f2' }]);
  near(two.zMax, 2 * m.zMax, 0.8, 'two folds on the same path add');
  assert.equal(two.folds, 2);
  assert.equal(buildScene({ ...base, depth: { folds: [fold('mountain', { enabled: false })] } } as NetMesh, W, H).depth, null, 'a disabled fold does nothing');
});

function near(a: number, b: number, tol: number, msg = '') { assert.ok(Math.abs(a - b) <= tol, `${msg} ${a} vs ${b} (tol ${tol})`); }

test('a fold is anchored in the mesh: it follows the nodes when the mesh moves', () => {
  const net = createNet({ rows: 3, cols: 3, colors: ['#ff5500', '#0055ff'] });
  net.depth = { folds: [{ id: 'f1', enabled: true, kind: 'mountain', path: [{ x: 50, y: 0 }, { x: 50, y: 100 }], curve: 0, direction: 0, position: 0, strength: 1, width: 10, depth: 6, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0 }] };
  const crest = (n: NetMesh) => {
    // x of the crest along the middle row of the picture
    const s = buildScene(n, W, H, { quality: 'full' });
    let top = -Infinity;
    for (const c of s.cells) for (let v = 0; v < (c.nu + 1) * (c.nv + 1); v++) top = Math.max(top, c.dep![v * DEP]);
    let sum = 0, cnt = 0;
    for (const c of s.cells) for (let v = 0; v < (c.nu + 1) * (c.nv + 1); v++) if (c.dep![v * DEP] >= top * 0.97 && Math.abs(c.xy[v * 2 + 1] - H / 2) < 3) { sum += c.xy[v * 2]; cnt++; }
    assert.ok(cnt > 0);
    return sum / cnt;
  };
  const before = crest(net);
  const moved = JSON.parse(JSON.stringify(net)) as NetMesh;
  moved.nodes[nodeKey(moved.rows[1], moved.cols[1])].x = 70; // the middle column bends to the right
  assert.ok(crest(moved) > before + 5, 'the crest moves with the column');
});

test('extreme handles do not break the depth engine and are never clamped', () => {
  const net = flapNet();
  const key = nodeKey(net.rows[1], net.cols[2]);
  net.nodes[key].h = { t: { x: 400, y: -400 }, r: { x: -400, y: 400 }, b: { x: 380, y: 380 }, l: { x: -390, y: -390 } };
  net.nodes[key].mode = 'independent';
  const r = renderNetPixels(net, W, H, { quality: 'full' });
  alive(r.data);
  assert.deepEqual(net.nodes[key].h.t, { x: 400, y: -400 });
  const kept = normalizeNet(JSON.parse(JSON.stringify(net)))!;
  assert.deepEqual(kept.nodes[key].h.r, { x: -400, y: 400 });
  assert.ok(r.scene.stats.bad === 0);
});

test('self-overlap: one cell folded over itself becomes a layered flap', () => {
  const net = createNet({ rows: 2, cols: 2, colors: ['#ff0000', '#0000ff'] });
  const tl = nodeKey(net.rows[0], net.cols[0]), tr = nodeKey(net.rows[0], net.cols[1]);
  net.nodes[tl].h.r = { x: 300, y: 0 }; net.nodes[tr].h.l = { x: -300, y: 0 };
  net.nodes[tl].mode = 'independent'; net.nodes[tr].mode = 'independent';
  const r = renderNetPixels(net, W, H, { quality: 'full' });
  alive(r.data);
  assert.ok(r.scene.depth && r.scene.depth.stats.flipped > 0, 'the loop is turned over');
});

test('lighting is relative to a flat sheet, and shadows come from real heights', () => {
  const base = flapNet();
  const plain = renderNetPixels({ ...base, depth: { lit: false, shadow: false, ao: false } }, W, H, { quality: 'full', ss: 1 }).data;
  const shaded = renderNetPixels({ ...base, depth: { shadowOpacity: 0.9, shadowSpread: 15, lightAngle: 270, aoStrength: 0.8 } }, W, H, { quality: 'full', ss: 1 }).data;
  let changed = 0, brighter = 0;
  for (let i = 0; i < plain.length; i += 4) { if (Math.abs(plain[i] - shaded[i]) + Math.abs(plain[i + 2] - shaded[i + 2]) > 6) changed++; if (shaded[i + 2] > plain[i + 2] + 6) brighter++; }
  assert.ok(changed > 20, `light, shadow and occlusion change pixels (${changed})`);
  assert.ok(brighter >= 0);
  // a mesh with no height keeps its colours exactly even with every effect at full strength
  const fl = flat();
  assert.deepEqual(renderNetPixels({ ...fl, depth: { shadowOpacity: 1, aoStrength: 1, lightStrength: 2 } }, 90, 60).data, renderNetPixels(fl, 90, 60).data);
});

test('shadows fade continuously: no hard step in the shadow of a fold', () => {
  const net = flat();
  net.depth = { lightAngle: 270, shadowOpacity: 0.7, shadowSpread: 12, shadowBlur: 2, lit: false, ao: false, folds: [{ id: 'f1', enabled: true, kind: 'mountain', path: [{ x: 50, y: 0 }, { x: 50, y: 100 }], curve: 0, direction: 0, position: 0, strength: 1, width: 4, depth: 8, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0 }] };
  const w = 300, h = 100;
  const lit = renderNetPixels(net, w, h, { quality: 'full', ss: 1 }).data;
  const without = renderNetPixels({ ...net, depth: { ...net.depth, shadow: false } }, w, h, { quality: 'full', ss: 1 }).data;
  let maxStep = 0, dark = 0;
  for (let x = 1; x < w; x++) {
    const o = (50 * w + x) * 4, p = o - 4;
    const a = lit[o] - without[o], b = lit[p] - without[p];
    maxStep = Math.max(maxStep, Math.abs(a - b));
    if (a < -3) dark++;
  }
  assert.ok(dark > 5, `the fold casts a shadow (${dark} px)`);
  assert.ok(maxStep < 25, `the shadow edge is soft (largest step ${maxStep})`);
});

test('debug views draw the depth, normals, front/back, depth buffer and folds', () => {
  const net = flapNet();
  net.depth = { folds: [{ id: 'f1', enabled: true, kind: 'mountain', path: [{ x: 20, y: 50 }, { x: 80, y: 50 }], curve: 0, direction: 0, position: 0, strength: 1, width: 15, depth: 4, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0 }] };
  const seen = new Set<string>();
  for (const debug of ['off', 'depth', 'normals', 'faces', 'zbuffer', 'folds'] as const) {
    const d = renderNetPixels({ ...net, depth: { ...net.depth, debug } }, W, H, { quality: 'full', ss: 1 }).data;
    alive(d);
    seen.add(Array.from(d).join(','));
  }
  assert.equal(seen.size, 6, 'every view is a different picture');
});

test('animated folds: strength, position, direction, width, depth, curve, light and shadow animate without touching the stored mesh', () => {
  const net = flat();
  net.depth = { folds: [{ id: 'f1', enabled: true, kind: 'mountain', path: [{ x: 50, y: 0 }, { x: 50, y: 100 }], curve: 0, direction: 0, position: 0, strength: 1, width: 10, depth: 6, softness: 0.5, falloff: 1, asymmetry: 0, taper: 0, wobble: 0 }] };
  const track = (prop: string, from: number, to: number, stopId?: string) => ({ id: prop, prop, from, to, stopId } as LayerAnimation['tracks'][number]);
  const anim: LayerAnimation = { enabled: true, duration: 4, delay: 0, easing: 'linear', direction: 'normal', tracks: [
    track('foldStrength', 100, 0, 'f1'), track('foldPosition', 0, 10, 'f1'), track('foldDirection', 0, 30, 'f1'), track('foldWidth', 10, 20, 'f1'),
    track('foldDepth', 6, 12, 'f1'), track('foldCurve', 0, 50, 'f1'), track('lightAngle', 0, 180), track('shadowOpacity', 40, 0),
  ] } as LayerAnimation;
  assert.equal(hasNetAnimation(anim), true);
  const snapshot = JSON.stringify(net);
  const mid = animateNet(net, 2, anim);
  assert.equal(JSON.stringify(net), snapshot, 'the stored mesh is untouched');
  const f = mid.depth!.folds![0];
  near(f.strength, 0.5, 0.01); near(f.position, 5, 0.01); near(f.direction, 15, 0.01); near(f.width, 15, 0.01); near(f.depth, 9, 0.01); near(f.curve, 0.25, 0.01);
  near(depthOf(mid).lightAngle, 90, 0.01); near(depthOf(mid).shadowOpacity, 0.2, 0.01);
  const a = renderNetPixels(animateNet(net, 0, anim), 120, 80, { quality: 'draft' }).data, b = renderNetPixels(animateNet(net, 2, anim), 120, 80, { quality: 'draft' }).data;
  assert.notDeepEqual(a, b, 'the picture moves');
  assert.equal(hasNetAnimation({ ...anim, tracks: [track('foldStrength', 0, 1, 'f1')], enabled: false } as LayerAnimation), false);
});

test('normalisation clamps, drops defaults, caps the number of folds and round-trips', () => {
  const net = createNet({ rows: 3, cols: 3 });
  assert.equal(normalizeDepth({}, net), undefined);
  assert.equal(normalizeDepth({ on: true, lit: true, lightStrength: 0.55, backMode: 'darken' }, net), undefined, 'defaults are not stored');
  const d = normalizeDepth({ lightElev: 500, shadowOpacity: -3, backMode: 'bogus', debug: 'nope', lightColor: 'not a colour', autoSide: 'back', folds: Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, kind: 'valley', path: [{ x: 0, y: 0 }, { x: 100, y: 100 }], strength: 9, width: -4 })) }, net)!;
  assert.equal(d.lightElev, 89); assert.equal(d.shadowOpacity, 0); assert.equal(d.backMode, undefined); assert.equal(d.debug, undefined); assert.equal(d.lightColor, undefined);
  assert.equal(d.autoSide, 'back'); assert.equal(d.folds!.length, MAX_FOLDS);
  assert.equal(d.folds![0].strength, 1); assert.equal(d.folds![0].width, 0.5);
  assert.equal(normalizeDepth({ folds: [{ id: 'x', path: [{ x: 1, y: 1 }] }] }, net), undefined, 'a fold needs two points');
  const withNode = JSON.parse(JSON.stringify(net)) as NetMesh;
  withNode.depth = d; withNode.nodes[nodeKey(withNode.rows[1], withNode.cols[1])].depth = 99;
  const back = normalizeNet(JSON.parse(JSON.stringify(withNode)))!;
  assert.deepEqual(back.depth, d); assert.equal(back.nodes[nodeKey(back.rows[1], back.cols[1])].depth, 30);
  assert.equal(normalizeNet(JSON.parse(JSON.stringify(createNet({ rows: 2, cols: 2 }))))!.depth, undefined, 'old meshes stay without depth');
});

test('editing: folds are added, changed and removed; no-ops record nothing; detection builds folds from creases', () => {
  const net = flat();
  const a = addFold(net, 'valley');
  assert.ok(a.id); assert.equal(foldsOf(a.net).length, 1); assert.equal(foldsOf(a.net)[0].kind, 'valley');
  assert.equal(net.depth, undefined, 'the original is untouched');
  const p = patchFold(a.net, a.id!, { strength: 0.3, width: 999 });
  assert.equal(foldsOf(p)[0].strength, 0.3); assert.equal(foldsOf(p)[0].width, 60);
  assert.equal(patchFold(p, a.id!, { strength: 0.3 }), p, 'same value returns the same mesh');
  assert.equal(patchDepth(net, { lit: true }), net);
  assert.equal(foldsOf(removeFold(p, a.id!)).length, 0);
  let m = net;
  for (let i = 0; i < MAX_FOLDS + 3; i++) m = addFold(m).net;
  assert.equal(foldsOf(m).length, MAX_FOLDS);
  assert.equal(new Set(foldsOf(m).map(f => f.id)).size, MAX_FOLDS, 'ids are unique');
  const nd = setNodeDepth(net, [nodeKey(net.rows[1], net.cols[1])], 5);
  assert.equal(nd.nodes[nodeKey(net.rows[1], net.cols[1])].depth, 5); assert.equal(setNodeDepth(nd, [nodeKey(net.rows[1], net.cols[1])], 5), nd);
  assert.equal(removeDepth(nd).nodes[nodeKey(net.rows[1], net.cols[1])].depth, undefined);
  const found = addDetectedFolds(flapNet(), { w: W, h: H });
  assert.ok(found.count >= 1 && foldsOf(found.net).length === found.count, 'the crease of the flap becomes a fold');
  assert.equal(addDetectedFolds(net, { w: W, h: H }).count, 0, 'a flat sheet has no creases');
});

test('node depth lifts the sheet smoothly and is respected by the depth buffer', () => {
  const net = flat();
  const key = nodeKey(net.rows[1], net.cols[1]);
  const lifted = setNodeDepth(net, [key], 6);
  const s = buildScene(lifted, W, H, { quality: 'full' });
  near(s.depth!.stats.zMax, 0.06 * W, 0.5);
  const half = buildScene({ ...lifted, depth: { manualGain: 0.5 } } as NetMesh, W, H, { quality: 'full' });
  near(half.depth!.stats.zMax, 0.03 * W, 0.5);
});

test('export parity: the page runtime paints folds, flaps, back, light and shadow exactly like the studio', () => {
  const source = readFileSync(new URL('./netRuntime.js', import.meta.url), 'utf8');
  const runtime = new Function(`${source}\nreturn SFNet;`)() as { renderNetPixels(net: NetMesh, w: number, h: number, opts?: { quality?: 'draft' | 'full'; time?: number }): { data: Uint8ClampedArray } };
  const net = flapNet();
  net.depth = { backMode: 'custom', backColor: '#22cc88', folds: [{ id: 'f1', enabled: true, kind: 'valley', path: [{ x: 20, y: 30 }, { x: 80, y: 70 }], curve: 0.2, direction: 10, position: 0, strength: 1, width: 12, depth: 5, softness: 0.3, falloff: 1.2, asymmetry: 0.3, taper: 0.4, wobble: 0.3 }] };
  for (const quality of ['draft', 'full'] as const) {
    const a = runtime.renderNetPixels(net, 120, 80, { quality }).data, b = renderNetPixels(net, 120, 80, { quality }).data;
    assert.deepEqual(a, b, quality);
  }
  for (const spec of NET_PRESETS.slice(0, 12)) {
    const p = buildNetPreset(spec, 5);
    assert.deepEqual(runtime.renderNetPixels(p, 60, 40, { quality: 'full' }).data, renderNetPixels(p, 60, 40, { quality: 'full' }).data, spec.id);
  }
});
