import test from 'node:test';
import assert from 'node:assert/strict';
import { clearNodeFx, hasNodeFx, setNodeFx } from './fx';
import { RELIEF_IMAGE_MAX_EDGE, RELIEF_RANGES, normalizeNet, normalizeNodeFx, normalizeRelief } from './normalize';
import { NET_PRESETS, PRESET_CATEGORIES, buildNetPreset } from './presets';
import { renderNetPixels } from './raster';
import { limitRelief, nodesWithRelief, patchRelief, reliefShare, removeRelief, setNodeRelief } from './reliefEdit';
import { base64ToBytes, bytesToBase64, decodeReliefImage, makeHeightField, newSample, type FieldSpec } from './reliefHeight';
import { RELIEF_GROUPS, RELIEF_STYLES, applyReliefStyle, reliefMatchesStyle, reliefOfStyle, reliefStyleById } from './reliefPresets';
import { createReliefPass, resolveRelief } from './reliefRender';
import { buildScene } from './scene';
import { createNet } from './topology';
import {
  DEFAULT_RELIEF, NODE_FX_KEYS, RELIEF_PATTERNS, RELIEF_PROFILES, hasRelief, hasReliefMotion, panelFxKeys, reliefOf, type NetMesh, type NetReliefImage, type NetRelief,
} from './types';

/* The surface layer: how it is stored and edited, what the height fields promise, and what the glass pass does to a picture. The renderer
 * is the one the code export and the shader tab use as well (netRuntime.test.ts compares them pixel for pixel), so a drawing check here is a
 * check of every output. */

const W = 96, H = 64;
const PALETTE = ['#3156d6', '#8f5cf1', '#ff6fc0', '#ffb25a', '#ffe9a8'];
/** a net whose colours change from node to node, so a surface bending them has something to show */
const colourful = (rows = 4, cols = 5): NetMesh => createNet({ rows, cols, colors: (r, c) => PALETTE[(r + 2 * c) % PALETTE.length] });
const withRelief = (net: NetMesh, relief: Partial<NetRelief>): NetMesh => ({ ...net, relief: normalizeRelief({ on: true, ...relief }) });
const render = (net: NetMesh, w = W, h = H, o: Parameters<typeof renderNetPixels>[3] = {}) => renderNetPixels(net, w, h, { quality: 'full', ...o }).data;
const same = (a: Uint8ClampedArray, b: Uint8ClampedArray) => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
const presetNamed = (id: string) => NET_PRESETS.find(p => p.id === id)!;

/** mean |Δ| of the colour channels between two renders inside the box [x0, x1) × [y0, y1) given in fractions of the picture */
function meanDiff(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number, [fx0, fy0, fx1, fy1]: [number, number, number, number]): number {
  let sum = 0, n = 0;
  for (let y = Math.floor(fy0 * h); y < Math.floor(fy1 * h); y++) for (let x = Math.floor(fx0 * w); x < Math.floor(fx1 * w); x++) {
    const i = (y * w + x) * 4;
    sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); n += 3;
  }
  return n ? sum / n : 0;
}

/** a small height-map picture: a diagonal ramp with a bright ring */
function sampleImage(w = 24, h = 16): NetReliefImage {
  const bytes = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ring = Math.exp(-Math.pow(Math.hypot(x - w / 2, y - h / 2) - 5, 2) / 6);
    bytes[y * w + x] = Math.round(255 * Math.min(1, 0.25 * ((x + y) / (w + h - 2)) + 0.75 * ring));
  }
  return { w, h, data: bytesToBase64(bytes) };
}

/* ───────── storing the settings ───────── */

test('normalizeRelief keeps only what differs from the defaults and clamps every number into its range', () => {
  assert.equal(normalizeRelief(undefined), undefined);
  assert.equal(normalizeRelief({}), undefined);
  assert.equal(normalizeRelief({ on: false, pattern: 'ridges', size: DEFAULT_RELIEF.size, limit: 'all' }), undefined, 'defaults are never stored');
  assert.deepEqual(normalizeRelief({ on: true }), { on: true });
  assert.deepEqual(normalizeRelief({ on: false, pattern: 'hex' }), { pattern: 'hex' }, 'switched off keeps the look, so switching on again restores it');

  const wild = normalizeRelief({
    on: true, size: 999, depth: -4, dispersion: 1.4, occlusion: -7, angle: 1e9, light: 'sideways', frost: '0.5', pattern: 'nope', profile: 'blade',
    limit: 'nodes', imageFit: 'tile', invert: true, snap: false, spin: 12.34567,
  })!;
  assert.equal(wild.size, RELIEF_RANGES.size[1]);
  assert.equal(wild.depth, RELIEF_RANGES.depth[0]);
  assert.equal(wild.dispersion, RELIEF_RANGES.dispersion[1]);
  assert.equal(wild.occlusion, RELIEF_RANGES.occlusion[0]);
  assert.equal(wild.angle, RELIEF_RANGES.angle[1]);
  assert.equal(wild.light, undefined, 'not a number: back to the default, so nothing is stored');
  assert.equal(wild.frost, 0.5, 'a numeric string is accepted');
  assert.equal(wild.pattern, undefined, 'an unknown pattern falls back to the default');
  assert.equal(wild.profile, 'blade');
  assert.equal(wild.limit, 'nodes'); assert.equal(wild.imageFit, 'tile'); assert.equal(wild.invert, true); assert.equal(wild.snap, false);
  assert.equal(wild.spin, 12.346, 'rounded to three decimals');
  for (const k of Object.keys(wild)) assert.ok(k === 'on' || k in DEFAULT_RELIEF, `${k} is a known setting`);
});

test('a height-map picture is only accepted when its size and data agree', () => {
  const img = sampleImage();
  assert.deepEqual(normalizeRelief({ pattern: 'image', image: img })?.image, img);
  const bad: unknown[] = [
    { ...img, w: img.w + 1 }, { ...img, data: img.data.slice(0, -4) }, { ...img, data: '!!notbase64!!' }, { w: 1, h: 1, data: 'AA==' },
    { w: RELIEF_IMAGE_MAX_EDGE + 1, h: 2, data: bytesToBase64(new Uint8Array((RELIEF_IMAGE_MAX_EDGE + 1) * 2)) }, { w: 4, h: 4 }, 'x',
  ];
  for (const image of bad) assert.equal(normalizeRelief({ on: true, image })?.image, undefined, JSON.stringify(image).slice(0, 60));
  const bytes = Uint8Array.from({ length: 77 }, (_, i) => (i * 37) & 255);
  assert.deepEqual([...base64ToBytes(bytesToBase64(bytes))], [...bytes], 'base64 round trip (lengths that need padding)');
});

test('the surface layer and the per-node surface amounts survive serialisation', () => {
  const net = buildNetPreset(presetNamed('pastel-frost'), 3);
  assert.equal(net.relief?.limit, 'nodes');
  const back = normalizeNet(JSON.parse(JSON.stringify(net)))!;
  assert.deepEqual(back.relief, net.relief);
  assert.deepEqual(nodesWithRelief(back).sort(), nodesWithRelief(net).sort());
  assert.ok(nodesWithRelief(net).length > 0 && nodesWithRelief(net).length < Object.keys(net.nodes).length, 'only some nodes carry it');

  assert.ok((NODE_FX_KEYS as readonly string[]).includes('relief'));
  assert.deepEqual(normalizeNodeFx({ relief: 3, grain: 0.5, nonsense: 1 }), { relief: 1, grain: 0.5 }, 'clamped to 0…1, unknown keys dropped');
  assert.equal(normalizeNodeFx({ relief: 0 }), undefined);
  assert.equal(normalizeNet(JSON.parse(JSON.stringify(colourful())))!.relief, undefined, 'a mesh without a surface stores none');
});

test('hasRelief, hasReliefMotion and the panel effect list follow the settings', () => {
  assert.equal(hasRelief({}), false);
  assert.equal(hasRelief({ relief: { pattern: 'hex' } }), false, 'settings alone do nothing while the layer is off');
  assert.equal(hasRelief({ relief: { on: true } }), true);
  assert.equal(hasRelief({ relief: { on: true, strength: 0 } }), false);
  assert.equal(hasReliefMotion({ relief: { on: true } }), false);
  assert.equal(hasReliefMotion({ relief: { on: true, drift: 0.5 } }), true);
  assert.equal(hasReliefMotion({ relief: { on: true, spin: -20 } }), true);
  assert.equal(hasReliefMotion({ relief: { on: false, drift: 0.5 } }), false);

  assert.deepEqual(panelFxKeys({}), ['grain', 'soften', 'glow']);
  assert.deepEqual(panelFxKeys({ relief: { on: true } }), ['grain', 'soften', 'glow'], 'the surface joins the sliders only when it is limited to nodes');
  assert.deepEqual(panelFxKeys({ relief: { on: true, limit: 'nodes' } }), ['grain', 'soften', 'glow', 'relief']);
  assert.equal(resolveRelief(colourful(), W, H), null);
});

/* ───────── editing ───────── */

test('patchRelief records no change when nothing changes, and switching off keeps the look', () => {
  const net = colourful();
  assert.equal(patchRelief(net, {}), net);
  assert.equal(patchRelief(net, { on: false }), net, 'already off: the very same mesh, so no undo step');
  const on = patchRelief(net, { on: true, pattern: 'hex', size: 9 });
  assert.notEqual(on, net);
  assert.equal(net.relief, undefined, 'the input is never changed');
  assert.deepEqual(on.relief, { on: true, pattern: 'hex', size: 9 });
  assert.equal(patchRelief(on, { size: 9 }), on);
  assert.equal(patchRelief(on, { size: 999 }).relief?.size, RELIEF_RANGES.size[1], 'clamped like every stored value');
  const off = patchRelief(on, { on: false });
  assert.deepEqual(off.relief, { pattern: 'hex', size: 9 });
  assert.deepEqual(patchRelief(off, { on: true }).relief, on.relief);
  assert.equal(patchRelief(patchRelief(net, { on: true }), { on: false }).relief, undefined, 'all defaults: nothing is stored');
});

test('the surface amounts of nodes: fixed outer nodes take part, "clear colour effects" leaves them alone', () => {
  const net = colourful(4, 5), keys = Object.keys(net.nodes);
  const fixed = keys.filter(k => net.nodes[k].locked), free = keys.filter(k => !net.nodes[k].locked);
  assert.ok(fixed.length > 0 && free.length > 0, 'a new mesh has fixed outer nodes and free inner ones');

  // limiting the surface to nodes starts from "everywhere", fixed nodes included, so the picture does not change
  const limited = limitRelief(withRelief(net, {}), 'nodes');
  assert.equal(limited.relief?.limit, 'nodes');
  assert.equal(nodesWithRelief(limited).length, keys.length);
  assert.equal(reliefShare(limited, keys), 1);
  // an amount that is already there is not overwritten, and going back to "everywhere" keeps the amounts for later
  const some = setNodeRelief(withRelief(net, { limit: 'nodes' }), free.slice(0, 2), 0.5);
  assert.equal(limitRelief(some, 'nodes'), some);
  assert.deepEqual(nodesWithRelief(limitRelief(some, 'all')), nodesWithRelief(some));
  assert.equal(limitRelief(some, 'all').relief?.limit, undefined);

  // setNodeRelief reaches fixed nodes, setNodeFx skips them for the colour effects only
  const n1 = setNodeRelief(net, fixed, 0.7);
  for (const k of fixed) assert.equal(n1.nodes[k].fx?.relief, 0.7);
  const n2 = setNodeFx(n1, [...fixed, ...free], { relief: 1, grain: 0.4 });
  for (const k of fixed) assert.deepEqual(n2.nodes[k].fx, { relief: 1 }, 'grain skipped on a fixed node, the surface amount not');
  for (const k of free) assert.deepEqual(n2.nodes[k].fx, { relief: 1, grain: 0.4 });
  assert.equal(net.nodes[fixed[0]].fx, undefined, 'the input is never changed');
  assert.equal(setNodeRelief(n2, fixed, 0).nodes[fixed[0]].fx, undefined, '0 removes the amount');

  // the surface amount is not a colour effect
  assert.equal(hasNodeFx(n1), false);
  assert.equal(hasNodeFx(n2), true);
  const cleared = clearNodeFx(n2);
  assert.equal(hasNodeFx(cleared), false);
  for (const k of keys) assert.equal(cleared.nodes[k].fx?.relief, 1, 'the surface amounts stay');
  for (const k of free) assert.deepEqual(cleared.nodes[k].fx, { relief: 1 });

  // reliefShare: none / some / all
  assert.equal(reliefShare(net, keys), 0);
  assert.equal(reliefShare(net, []), 0);
  assert.equal(reliefShare(setNodeRelief(net, keys.slice(0, keys.length / 2), 1), keys), 0.5);

  // removing the layer takes the settings and every amount away
  const gone = removeRelief(withRelief(n2, { pattern: 'tiles', limit: 'nodes' }));
  assert.equal(gone.relief, undefined);
  assert.equal(nodesWithRelief(gone).length, 0);
  for (const k of free) assert.deepEqual(gone.nodes[k].fx, { grain: 0.4 }, 'other effects are untouched');
});

/* ───────── height fields ───────── */

const spec = (over: Partial<FieldSpec> = {}): FieldSpec => ({
  pattern: 'ridges', profile: 'round', pitch: 12, angle: 0, aspect: 1, gap: 0.12, corner: 0.5, bevel: 0.5, dome: 0.3, stagger: 0, warp: 0, invert: false,
  ou: 0, ov: 0, seed: 5, w: 200, h: 120, imageFit: 'cover', image: null, ...over,
});
const at = (f: ReturnType<typeof makeHeightField>, x: number, y: number) => { const o = newSample(); f.at(x, y, o); return o; };

test('every pattern gives finite heights in 0…1 and finite slopes, and is deterministic', () => {
  const image = decodeReliefImage(sampleImage());
  for (const pattern of RELIEF_PATTERNS) for (const profile of pattern === 'ridges' ? RELIEF_PROFILES : (['round'] as const)) {
    for (const warp of [0, 0.7]) {
      const a = makeHeightField(spec({ pattern, profile, warp, image: pattern === 'image' ? image : null })), b = makeHeightField(spec({ pattern, profile, warp, image: pattern === 'image' ? image : null }));
      const label = `${pattern}/${profile}/warp ${warp}`;
      let lo = Infinity, hi = -Infinity;
      for (let y = 0; y < 120; y += 7) for (let x = 0; x < 200; x += 5) {
        const s = at(a, x + 0.37, y + 0.11), t = at(b, x + 0.37, y + 0.11);
        assert.ok([s.h, s.gx, s.gy, s.cx, s.cy].every(Number.isFinite), `${label} finite at ${x},${y}`);
        assert.ok(s.h >= -1e-6 && s.h <= 1 + 1e-6, `${label} height ${s.h} at ${x},${y}`);
        assert.deepEqual(s, t, `${label} deterministic`);
        lo = Math.min(lo, s.h); hi = Math.max(hi, s.h);
      }
      assert.ok(hi - lo > 0.3, `${label} has relief (${lo.toFixed(2)}…${hi.toFixed(2)})`);
    }
  }
});

test('ribs repeat every pitch along their direction and are constant across it, at any angle', () => {
  for (const profile of RELIEF_PROFILES) {
    const f = makeHeightField(spec({ profile }));
    for (const [x, y] of [[40.3, 20.2], [91.7, 77.5], [130.1, 3.9]]) {
      const s = at(f, x, y);
      assert.ok(Math.abs(at(f, x + 12, y).h - s.h) < 1e-6, `${profile}: one pitch along x`);
      assert.ok(Math.abs(at(f, x, y + 31).h - s.h) < 1e-9, `${profile}: constant along y`);
      assert.ok(Math.abs(s.gy) < 1e-9, `${profile}: no slope along y`);
    }
    const turned = makeHeightField(spec({ profile, angle: Math.PI / 2 })), t = at(turned, 70.2, 30.6);
    assert.ok(Math.abs(at(turned, 70.2 + 17, 30.6).h - t.h) < 1e-9, `${profile}: turned by 90°, constant along x`);
    assert.ok(Math.abs(at(turned, 70.2, 30.6 + 12).h - t.h) < 1e-6, `${profile}: turned by 90°, one pitch along y`);
  }
  // a sharp rib stays steep right up to its crest, a soft one rounds off there: the softness `corner` rounds the creases
  const crisp = makeHeightField(spec({ profile: 'fold', corner: 0 })), soft = makeHeightField(spec({ profile: 'fold', corner: 1 }));
  const nearCrest = 99.5 + 12 * 0.47;   // the canvas centre is the start of a rib; 0.47 of the way along it is just before the crest
  assert.ok(Math.abs(at(crisp, nearCrest, 10).gx) > 1.9, 'a razor crest is steep to the top');
  assert.ok(Math.abs(at(soft, nearCrest, 10).gx) < 0.5 * Math.abs(at(crisp, nearCrest, 10).gx), 'a soft one has flattened out by then');
});

test('the analytic slopes agree with the heights (waves, sine ribs and an image)', () => {
  const image = decodeReliefImage(sampleImage(40, 30));
  // [name, field, step of the finite difference in px, allowed relative error]: a picture's slopes are smoothed between its pixels on purpose,
  // so they are compared over the width of a picture pixel (10 px here)
  const cases: [string, FieldSpec, number, number][] = [
    ['waves', spec({ pattern: 'waves', pitch: 40, dome: 0.5 }), 0.02, 0.02],
    ['sine ribs', spec({ profile: 'sine', pitch: 30, angle: 0.4 }), 0.02, 0.02],
    ['image', spec({ pattern: 'image', pitch: 40, image, w: 400, h: 300 }), 10, 0.25],
  ];
  for (const [name, s, e, tol] of cases) {
    const f = makeHeightField(s);
    let checked = 0, strong = 0;
    for (const [x, y] of [[60.3, 50.2], [120.8, 90.4], [150.2, 140.9], [200.5, 140.1], [250.4, 110.6], [180.9, 160.2]]) {
      const c = at(f, x, y), dx = (at(f, x + e, y).h - at(f, x - e, y).h) / (2 * e) * s.pitch, dy = (at(f, x, y + e).h - at(f, x, y - e).h) / (2 * e) * s.pitch;
      assert.ok(Math.abs(dx - c.gx) < tol * Math.max(1, Math.abs(dx)) + 0.02, `${name}: gx ${c.gx.toFixed(3)} vs ${dx.toFixed(3)}`);
      assert.ok(Math.abs(dy - c.gy) < tol * Math.max(1, Math.abs(dy)) + 0.02, `${name}: gy ${c.gy.toFixed(3)} vs ${dy.toFixed(3)}`);
      checked++; if (Math.abs(dx) + Math.abs(dy) > 0.3) strong++;
    }
    assert.equal(checked, 6);
    assert.ok(strong >= 2, `${name}: the sample points are not all on flat ground (${strong})`);
  }
});

test('tiles stand on a grid with a flat gap, report their centres, and brick rows shift by half a tile', () => {
  const P = 20, f = makeHeightField(spec({ pattern: 'tiles', pitch: P, gap: 0.2, w: 201, h: 121 })), x0 = 100, y0 = 60;
  assert.equal(f.cells, true);
  const mid = at(f, x0 + 0.5 * P, y0 + 0.5 * P);
  assert.ok(mid.h > 0.9, `the middle of a tile stands high (${mid.h.toFixed(2)})`);
  assert.ok(Math.abs(mid.cx - (x0 + 0.5 * P)) < 1e-9 && Math.abs(mid.cy - (y0 + 0.5 * P)) < 1e-9, 'the centre of the tile it belongs to');
  const corner = at(f, x0 + 0.01 * P, y0 + 0.01 * P);
  assert.equal(corner.h, 0, 'the gap between four tiles is flat and low');
  assert.equal(corner.gx, 0); assert.equal(corner.gy, 0);
  // the whole rim of the gap shares one tile centre per tile: nearby points report the same centre
  const near = at(f, x0 + 0.5 * P + 2, y0 + 0.5 * P - 3);
  assert.equal(near.cx, mid.cx); assert.equal(near.cy, mid.cy);

  const brick = makeHeightField(spec({ pattern: 'tiles', pitch: P, gap: 0.2, stagger: 1, w: 201, h: 121 }));
  const row0 = at(brick, x0 + 0.5 * P, y0 + 0.5 * P), row1 = at(brick, x0 + 0.5 * P, y0 + 1.5 * P);
  assert.ok(row0.h > 0.9, 'row 0 sits where it did');
  assert.ok(row1.h < 0.2, 'row 1 is shifted by half a tile, so its tile is not centred here');
  assert.ok(Math.abs(row1.cx - (x0 + 0.5 * P) - 0.5 * P) < 1e-9 || Math.abs(row1.cx - (x0 + 0.5 * P) + 0.5 * P) < 1e-9, 'its centre is half a tile away');
});

test('drift moves the pattern, invert flips the heights, an image is read as a height map', () => {
  const rib = makeHeightField(spec()), moved = makeHeightField(spec({ ou: 0.25 }));
  assert.ok(Math.abs(at(moved, 50, 10).h - at(rib, 50 + 3, 10).h) < 1e-9, 'a drift of a quarter pitch is a shift of 3 px');
  const flip = makeHeightField(spec({ invert: true }));
  for (const x of [3.3, 17.9, 44.1]) { const a = at(rib, x, 9), b = at(flip, x, 9); assert.ok(Math.abs(a.h + b.h - 1) < 1e-9 && Math.abs(a.gx + b.gx) < 1e-9); }

  const image = decodeReliefImage(sampleImage(32, 20));
  assert.equal(image.w, 32); assert.equal(image.hgt.length, 32 * 20);
  assert.ok(Math.min(...image.hgt) >= 0 && Math.max(...image.hgt) <= 1 + 1e-6 && Math.max(...image.hgt) > 0.8, 'auto-levelled to the full range (a little of it is smoothed away)');
  assert.equal(decodeReliefImage(sampleImage(32, 20)), image, 'decoded once and cached');
  const f = makeHeightField(spec({ pattern: 'image', pitch: 30, w: 320, h: 200, image }));
  // the bright ring of the picture is higher than its corners
  const ringTop = at(f, 160, 100 - 5 * (200 / 20)), corner = at(f, 4, 4);
  assert.ok(ringTop.h > corner.h + 0.3, `ring ${ringTop.h.toFixed(2)} vs corner ${corner.h.toFixed(2)}`);
  const noImage = makeHeightField(spec({ pattern: 'image', image: null }));
  assert.equal(at(noImage, 10, 10).h, 0.5, 'without a picture the surface is flat');
});

/* ───────── the glass pass ───────── */

/** shades every pixel of a smooth colour field with the given surface settings; counts pixels that came out wrong and pixels that moved */
function shadeAll(relief: Partial<NetRelief>, o: { w?: number; h?: number; quality?: 'draft' | 'full'; ss?: 1 | 2 | 3; time?: number } = {}) {
  const w = o.w ?? 56, h = o.h ?? 36, net = withRelief(colourful(3, 3), relief), R = resolveRelief(net, w, h, { quality: o.quality ?? 'full', ss: o.ss, time: o.time })!;
  const src = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; src[i] = x / w; src[i + 1] = y / h; src[i + 2] = 0.4 + 0.3 * Math.sin(x / 7); src[i + 3] = 1; }
  const pass = createReliefPass(src, null, R), out = new Float64Array(4);
  let bad = 0, moved = 0, spread = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    pass.shade(x, y, out);
    if (!(out.every(v => Number.isFinite(v) && v >= 0 && v <= 1))) bad++;
    const i = (y * w + x) * 4;
    if (Math.abs(out[0] - src[i]) + Math.abs(out[1] - src[i + 1]) + Math.abs(out[2] - src[i + 2]) > 0.04) moved++;
    spread += Math.abs(out[0] - out[1]);
  }
  return { bad, moved, spread, pixels: w * h };
}

test('every pattern, rib profile and quality shades without a single invalid pixel, and visibly changes the picture', () => {
  const image = sampleImage();
  for (const pattern of RELIEF_PATTERNS) for (const profile of pattern === 'ridges' ? RELIEF_PROFILES : (['round'] as const)) {
    for (const quality of ['draft', 'full'] as const) {
      const r = shadeAll({ pattern, profile, size: 8, ...(pattern === 'image' ? { image } : {}) }, { quality });
      const label = `${pattern}/${profile}/${quality}`;
      assert.equal(r.bad, 0, `${label}: invalid pixels`);
      assert.ok(r.moved > r.pixels * 0.3, `${label}: the surface changes the picture (${r.moved}/${r.pixels})`);
    }
  }
  // extreme settings stay finite as well
  const extreme = shadeAll({ pattern: 'ridges', profile: 'sawtooth', size: 0.5, depth: 2, refraction: 2, dispersion: 1, frost: 1, grain: 1, shine: 2, gloss: 1, shade: 2, edge: 2, occlusion: 1, corner: 0, warp: 1 }, { ss: 3 });
  assert.equal(extreme.bad, 0);
  assert.equal(shadeAll({ pattern: 'tiles', size: 40, gap: 0.6, bevel: 0.04, occlusion: -1, aspect: 0.25, stagger: 1 }).bad, 0);
  assert.equal(shadeAll({ pattern: 'hex', size: 3, aspect: 4 }).bad, 0);
  assert.equal(shadeAll({ pattern: 'tiles', size: 12 }, { w: 7, h: 5 }).bad, 0, 'tiny canvas');
});

test('strength scales the layer from "nothing" to "full", depth 0 flattens the light, dispersion splits the colours', () => {
  const off = shadeAll({ pattern: 'ridges', size: 8, strength: 0.001 });
  const flat = shadeAll({ pattern: 'ridges', size: 8, depth: 0, refraction: 0, shine: 0, edge: 0, occlusion: 0, frost: 0, grain: 0, shade: 0 });
  const full = shadeAll({ pattern: 'ridges', size: 8 });
  assert.ok(off.moved < full.moved * 0.1, 'a layer at almost no strength hardly changes the picture');
  assert.ok(flat.moved < full.moved * 0.1, 'a layer with no height, light or bending hardly changes it either');
  const mono = shadeAll({ pattern: 'ridges', size: 8, dispersion: 0, frost: 0, grain: 0 }), split = shadeAll({ pattern: 'ridges', size: 8, dispersion: 1, frost: 0, grain: 0, refraction: 2 });
  assert.ok(split.spread !== mono.spread, 'the three colour channels are bent differently');
});

test('the surface is deterministic, and switched off it changes nothing', () => {
  const net = withRelief(colourful(), { pattern: 'tiles', size: 12, frost: 0.6, grain: 0.7 });
  assert.ok(same(render(net), render(net)), 'same mesh, same pixels');
  const settingsOnly = patchRelief(net, { on: false });
  assert.equal(settingsOnly.relief?.pattern, 'tiles');
  const plainNet = { ...net, relief: undefined } as NetMesh; delete plainNet.relief;
  assert.ok(same(render(settingsOnly), render(plainNet)), 'a switched-off layer renders exactly like no layer');
  assert.equal(buildScene(settingsOnly, W, H).relief, null);
  assert.equal(buildScene(settingsOnly, W, H).stride, 5);
  assert.ok(!same(render(net), render(plainNet)), 'switched on it changes the picture');
  assert.ok(meanDiff(render(net), render(plainNet), W, H, [0.1, 0.1, 0.9, 0.9]) > 3, 'clearly');
  // a mesh that covers the canvas stays fully opaque under the glass
  const covered = render(withRelief(createNet({ rows: 3, cols: 3, margin: 4, colors: () => '#4466ff' }), { pattern: 'ridges', shine: 2, edge: 2 }));
  for (let i = 3; i < covered.length; i += 4) assert.equal(covered[i], 255, `pixel ${(i - 3) / 4} is opaque`);
});

test('the surface follows the canvas width, not the pixel count: a preview and an export show the same ribs', () => {
  const net = withRelief(colourful(), { pattern: 'ridges', profile: 'round', size: 10, frost: 0.2, grain: 0 });
  const wide = withRelief(colourful(), { pattern: 'ridges', profile: 'round', size: 20, frost: 0.2, grain: 0 });
  /** the picture rendered `k` times larger and shrunk back (box filter) */
  const shrunk = (n: NetMesh, w: number, h: number, k: number) => {
    const big = render(n, w * k, h * k), out = new Float64Array(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      let s = 0; for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) s += big[((y * k + j) * w * k + x * k + i) * 4 + c];
      out[(y * w + x) * 3 + c] = s / (k * k);
    }
    return out;
  };
  const meanAbs = (a: Float64Array, b: Uint8ClampedArray) => { let s = 0; for (let i = 0, j = 0; i < b.length; i += 4) for (let c = 0; c < 3; c++) s += Math.abs(a[j++] - b[i + c]); return s / (b.length / 4 * 3); };
  const w = 120, h = 60, small = render(net, w, h), export4 = shrunk(net, w, h, 4);
  assert.ok(meanAbs(export4, small) < 4, `the same ribs at 4× the size (${meanAbs(export4, small).toFixed(2)})`);
  assert.ok(meanAbs(shrunk(wide, w, h, 4), small) > 12, 'ribs twice as long look different, so the check can fail');
});

test('drift and spin animate the surface; without them the time changes nothing', () => {
  const still = withRelief(colourful(), { pattern: 'tiles', size: 12 }), drifting = withRelief(colourful(), { pattern: 'tiles', size: 12, drift: 0.5 }), spinning = withRelief(colourful(), { pattern: 'ridges', spin: 30 });
  assert.equal(hasReliefMotion(still), false);
  assert.ok(same(render(still, W, H, { time: 0 }), render(still, W, H, { time: 3.7 })));
  assert.equal(hasReliefMotion(drifting), true);
  assert.ok(!same(render(drifting, W, H, { time: 0 }), render(drifting, W, H, { time: 0.5 })), 'a drifting pattern moves');
  assert.equal(buildScene(drifting, W, H, { time: 2 }).relief?.time, 2);
  assert.ok(!same(render(spinning, W, H, { time: 0 }), render(spinning, W, H, { time: 1 })), 'a spinning light changes the shading');
});

test('limited to nodes, the surface shows only where nodes carry it and fades through the blend', () => {
  const net = colourful(4, 5), keys = Object.keys(net.nodes);
  // the first three columns carry the surface, the last two do not
  const carrying = keys.filter(k => k.split(':')[1] === net.cols[0] || k.split(':')[1] === net.cols[1] || k.split(':')[1] === net.cols[2]);
  const limited = setNodeRelief(withRelief(net, { pattern: 'ridges', size: 7, limit: 'nodes' }), carrying, 1);
  const everywhere = patchRelief(limited, { limit: 'all' });
  const plainNet = patchRelief(limited, { on: false });
  assert.equal(buildScene(limited, W, H).stride, 8, 'one more channel per vertex carries the node amounts');
  assert.equal(buildScene(everywhere, W, H).stride, 5);
  const a = render(limited, 120, 80), b = render(plainNet, 120, 80), c = render(everywhere, 120, 80);
  const left: [number, number, number, number] = [0.05, 0.1, 0.4, 0.9], right: [number, number, number, number] = [0.82, 0.1, 0.97, 0.9];
  assert.ok(meanDiff(a, b, 120, 80, left) > 4, 'the surface is there where nodes carry it');
  assert.ok(meanDiff(a, b, 120, 80, right) < 0.6, `and gone where they do not (${meanDiff(a, b, 120, 80, right).toFixed(2)})`);
  assert.ok(meanDiff(c, b, 120, 80, right) > 4, 'while "everywhere" covers the whole picture');
  assert.ok(meanDiff(a, c, 120, 80, left) < 1, 'the covered part looks the same as "everywhere"');
  // all nodes carrying it is the same picture as "everywhere"
  const all = setNodeRelief(limited, keys, 1);
  assert.ok(meanDiff(render(all, 120, 80), c, 120, 80, [0, 0, 1, 1]) < 0.8, 'every node carrying it: like "everywhere"');
  // and no node carrying it shows nothing
  assert.ok(meanDiff(render(setNodeRelief(limited, keys, 0), 120, 80), b, 120, 80, [0, 0, 1, 1]) < 0.6, 'no node carrying it: no surface');
});

test('limited to nodes, a tile takes one surface amount instead of fading through the tile', () => {
  const net = colourful(4, 5), keys = Object.keys(net.nodes), carrying = keys.filter(k => [net.cols[0], net.cols[1]].includes(k.split(':')[1]));
  const base = setNodeRelief(withRelief(net, { pattern: 'tiles', size: 12, gap: 0.12, limit: 'nodes', snap: true }), carrying, 1);
  const w = 160, h = 100, P = 0.12 * w, x0 = (w - 1) / 2, y0 = (h - 1) / 2;
  const snapped = render(base, w, h), smooth = render(patchRelief(base, { snap: false }), w, h);
  const everywhere = render(patchRelief(base, { limit: 'all' }), w, h), plainPic = render(patchRelief(base, { on: false }), w, h);
  assert.ok(!same(snapped, smooth), 'snapping changes how the edge of the surface is cut');
  /** the part of the full surface that shows in a strip of pixels */
  const shown = (d: Uint8ClampedArray, xa: number, xb: number, ya: number, yb: number) => {
    let s = 0, e = 0;
    for (let y = Math.ceil(ya); y < yb; y++) for (let x = Math.ceil(xa); x < xb; x++) {
      const i = (y * w + x) * 4;
      s += Math.abs(d[i] - plainPic[i]) + Math.abs(d[i + 1] - plainPic[i + 1]) + Math.abs(d[i + 2] - plainPic[i + 2]);
      e += Math.abs(everywhere[i] - plainPic[i]) + Math.abs(everywhere[i + 1] - plainPic[i + 1]) + Math.abs(everywhere[i + 2] - plainPic[i + 2]);
    }
    return s / Math.max(1e-6, e);
  };
  /** over the tiles in the blend between carrying and plain nodes: how differently the left and the right half of a tile show the surface */
  const lopsided = (d: Uint8ClampedArray) => {
    let worst = 0, tiles = 0;
    for (let row = Math.floor(-y0 / P); row * P + y0 < h; row++) for (let col = Math.floor(-x0 / P); col * P + x0 < w; col++) {
      const xa = x0 + col * P, xb = xa + P, ya = y0 + row * P, yb = ya + P, xm = (xa + xb) / 2;
      if (xa < 0 || xb > w || ya < 0 || yb > h || xm < 0.2 * w || xm > 0.65 * w) continue;
      const left = shown(d, xa, xm, ya, yb), right = shown(d, xm, xb, ya, yb);
      if (left < 0.05 && right < 0.05) continue;   // a plain tile
      worst = Math.max(worst, Math.abs(left - right)); tiles++;
    }
    return { worst, tiles };
  };
  const a = lopsided(snapped), b = lopsided(smooth);
  assert.ok(a.tiles >= 3 && b.tiles >= 3, `tiles in the blend: ${a.tiles}, ${b.tiles}`);
  assert.ok(a.worst < 0.15, `with snapping both halves of a tile show the same amount (${a.worst.toFixed(2)})`);
  assert.ok(b.worst > 0.3, `without it the amount fades across the tile (${b.worst.toFixed(2)})`);
});

/* ───────── styles and presets ───────── */

test('every surface style states values the renderer really uses, and applying one keeps where / how strong / how it moves', () => {
  assert.ok(RELIEF_STYLES.length >= 15);
  assert.equal(new Set(RELIEF_STYLES.map(s => s.id)).size, RELIEF_STYLES.length, 'unique ids');
  for (const s of RELIEF_STYLES) {
    assert.ok((RELIEF_GROUPS as readonly string[]).includes(s.group), `${s.id}: known group`);
    assert.ok(s.name && s.note, `${s.id}: named and described`);
    const stored = { ...DEFAULT_RELIEF, ...reliefOfStyle(s) } as Record<string, unknown>, asked = { ...DEFAULT_RELIEF, ...s.relief, on: true } as Record<string, unknown>;
    for (const k of Object.keys(s.relief)) assert.equal(stored[k], asked[k], `${s.id}.${k} is inside its range (nothing is clamped away)`);
    assert.equal(reliefStyleById(s.id), s);
  }
  for (const g of RELIEF_GROUPS) assert.ok(RELIEF_STYLES.some(s => s.group === g), `${g} has styles`);

  const style = reliefStyleById('prism-slabs'), net = withRelief(colourful(), { pattern: 'hex', limit: 'nodes', strength: 0.6, drift: 0.4, spin: 10, invert: true, depth: 0.2 });
  const worn = applyReliefStyle(net, style), r = reliefOf(worn);
  assert.equal(r.pattern, 'ridges'); assert.equal(r.profile, 'sawtooth'); assert.equal(r.on, true);
  assert.equal(r.depth, style.relief.depth, 'the look is replaced');
  assert.equal(r.limit, 'nodes'); assert.equal(r.strength, 0.6); assert.equal(r.drift, 0.4); assert.equal(r.spin, 10); assert.equal(r.invert, true);
  assert.equal(reliefMatchesStyle(worn, style), true);
  assert.equal(reliefMatchesStyle(patchRelief(worn, { depth: 1.7 }), style), false);
  assert.equal(reliefMatchesStyle(patchRelief(worn, { on: false }), style), false);
  assert.equal(reliefMatchesStyle(patchRelief(worn, { strength: 0.3, limit: 'all' }), style), true, 'where / how strong do not count');
  assert.equal(reliefStyleById('no-such-style'), RELIEF_STYLES[0]);
});

test('the grid mesh presets: the original ones stay where they were, the Surface scenes carry their colours and their surface', () => {
  assert.ok((PRESET_CATEGORIES as readonly string[]).includes('Surface'));
  assert.deepEqual(NET_PRESETS.slice(0, 18).map(p => p.id), [
    'smooth-aurora', 'fluid-waves', 'soft-abstract', 'liquid-glass', 'sunset-bloom', 'deep-ocean', 'neon-flow', 'pastel-cloud', 'organic-color-field', 'abstract-silk',
    'dream-gradient', 'light-bloom', 'color-smoke', 'geometric-flow', 'distorted-grid', 'soft-chromatic', 'mesh-fabric', 'multicolor-waves',
  ], 'presets keep their positions (other code and saved projects refer to them)');
  for (const p of NET_PRESETS.slice(0, 18)) {
    assert.notEqual(p.category, 'Surface', p.id);
    assert.ok(!p.relief && !p.grid && !p.reliefNodes && p.boundary === undefined, `${p.id} is untouched`);
    assert.equal(buildNetPreset(p, 2).relief, undefined, `${p.id} has no surface`);
  }
  const scenes = NET_PRESETS.filter(p => p.category === 'Surface');
  assert.ok(scenes.length >= 16);
  assert.equal(scenes.length, NET_PRESETS.length - 18, 'every preset after the original ones is a Surface scene');
  assert.equal(new Set(NET_PRESETS.map(p => p.id)).size, NET_PRESETS.length, 'unique ids');
  for (const spec of scenes) {
    assert.ok(spec.grid && spec.relief, `${spec.id} gives exact colours and a surface style`);
    assert.ok(RELIEF_STYLES.some(s => s.id === spec.relief!.style), `${spec.id}: the style "${spec.relief!.style}" exists`);
    assert.equal(spec.grid!.length, spec.rows); assert.ok(spec.grid!.every(row => row.length === spec.cols), `${spec.id}: the colour grid is rows × columns`);
    if (spec.reliefNodes) { assert.equal(spec.reliefNodes.length, spec.rows); assert.ok(spec.reliefNodes.every(row => row.length === spec.cols), `${spec.id}: the surface grid is rows × columns`); }

    const net = buildNetPreset(spec, 1), again = buildNetPreset(spec, 1);
    assert.deepEqual(net, again, `${spec.id}: same seed, same mesh`);
    assert.ok(hasRelief(net), `${spec.id}: the surface is on`);
    // the colours are exactly the ones asked for, node by node
    for (let ri = 0; ri < spec.rows; ri++) for (let ci = 0; ci < spec.cols; ci++) assert.equal(net.nodes[`${net.rows[ri]}:${net.cols[ci]}`].color.toLowerCase(), spec.grid![ri][ci].toLowerCase(), `${spec.id} node ${ri},${ci}`);
    // the numbers asked for are the numbers stored (nothing was clamped away)
    const { style, ...over } = spec.relief!, want = { ...DEFAULT_RELIEF, ...reliefStyleById(style).relief, ...over, on: true } as Record<string, unknown>, have = reliefOf(net) as unknown as Record<string, unknown>;
    for (const k of Object.keys({ ...reliefStyleById(style).relief, ...over })) assert.equal(have[k], want[k], `${spec.id}.${k}`);
    assert.equal(nodesWithRelief(net).length > 0, !!spec.reliefNodes, `${spec.id}: node amounts only where the scene asks for them`);
    assert.equal(net.relief?.limit === 'nodes', !!spec.reliefNodes);
    assert.equal(hasNodeFx(net), false, `${spec.id}: the surface amounts are not colour effects`);
  }
});

test('every Surface scene renders a full, valid, different-from-plain picture, in draft and in full quality', () => {
  for (const spec of NET_PRESETS.filter(p => p.category === 'Surface')) {
    const net = buildNetPreset(spec, 1), plainNet = patchRelief(net, { on: false });
    for (const quality of ['draft', 'full'] as const) {
      const { data, scene } = renderNetPixels(net, W, H, { quality });
      assert.equal(data.length, W * H * 4);
      assert.equal(scene.stats.bad, 0, `${spec.id}: no broken quads`);
      for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) assert.fail(`${spec.id}/${quality}: pixel ${(i - 3) / 4} is not opaque (alpha ${data[i]})`);
      const flat = renderNetPixels(plainNet, W, H, { quality }).data;
      assert.ok(!same(data, flat), `${spec.id}/${quality}: the surface changes the picture`);
      assert.ok(meanDiff(data, flat, W, H, [0, 0, 1, 1]) > 1.5, `${spec.id}/${quality}: clearly`);
      // the picture is not flat colour: the glass has structure
      let lo = 255, hi = 0; for (let i = 0; i < data.length; i += 4) { const l = data[i] + data[i + 1] + data[i + 2]; lo = Math.min(lo, l); hi = Math.max(hi, l); }
      assert.ok(hi - lo > 60, `${spec.id}/${quality}: has contrast`);
    }
    assert.ok(same(render(net), render(buildNetPreset(spec, 1))), `${spec.id}: deterministic`);
  }
});
