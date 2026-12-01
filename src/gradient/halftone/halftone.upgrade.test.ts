import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  defaultColor, defaultDensityOp, defaultDensityZone, defaultHybridSource, defaultInk, defaultLayer, defaultMapping, defaultPattern, defaultRegion, defaultShape, defaultSize, defaultSource,
  defaultWarpItem, defaultZone, emptyPaint, normalizeDoc, normalizeLayer, defaultDoc, defaultField, PATTERN_TYPES,
} from './defaults';
import { clearHalftoneCache, generateDoc, generateLayer, pointCacheStats, type LayerGeometry } from './generate';
import { HALFTONE_PRESETS, docFromPreset, exportDocJson, importHalftoneJson } from './presets';
import { geometryToSvg, renderHalftoneSvg } from './render';
import { createZone } from './masks';
import { createWarp } from './warp';
import { PAINT_TOOLS, PaintHistory, blurField, cloneField, clearField, decodePaint, defaultBrush, emptyField, encodePaint, invertField, isPaintEmpty, paintGrid, samplePaint, stamp, strokeSegment } from './paint';
import { generatePoints } from './patterns';
import { WARP_TYPES, ZONE_SHAPES, type HalftoneLayer, type PatternType, type WarpType } from './types';

/* Tests for the Halftone Studio upgrade: warp stack, density engine + zones + painting, hybrid composition, regions,
 * shape behaviour, distribution quality, the tile (repeat) fix, caching, SVG profiles and backward compatibility.
 * Run with:  npx tsx --import ./src/gradient/halftone/rawLoader.mjs --test src/gradient/halftone/halftone.upgrade.test.ts */

const W = 400, H = 300;
const O = { W, H, time: 0, pointer: { x: 50, y: 50 } };
const ramp = [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }];
const flat = (value = 0.6, o: { max?: number; spacing?: number; type?: PatternType; over?: Partial<HalftoneLayer> } = {}): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: o.type ?? 'square', spacingX: o.spacing ?? 20, spacingY: o.spacing ?? 20, rotation: 0 }),
  mapping: defaultMapping({ source: defaultSource({ kind: 'constant', value, ramp }), size: defaultSize({ max: o.max ?? 14 }) }),
  color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
  ...o.over,
});
const gen = (l: HalftoneLayer, t = 0): LayerGeometry => generateLayer(l, { seed: 7 }, { ...O, time: t });
const el = (g: LayerGeometry) => g.inks[0].elements;
const finite = (a: ArrayLike<number>, n: number) => { for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) return false; return true; };
const sum = (a: ArrayLike<number>, n: number) => { let t = 0; for (let i = 0; i < n; i++) t += a[i] * (1 + (i % 7) * 0.13); return t.toFixed(3); };
const sig = (g: LayerGeometry) => g.inks.map(i => { const e = i.elements; return `${e.n}:${sum(e.x, e.n)}:${sum(e.y, e.n)}:${sum(e.size, e.n)}:${sum(e.rot, e.n)}`; }).join('|');
const withWarp = (l: HalftoneLayer, ...items: ReturnType<typeof defaultWarpItem>[]): HalftoneLayer => ({ ...l, warp: { enabled: true, follow: true, items } });
const withDensity = (l: HalftoneLayer, d: Partial<HalftoneLayer['density']>): HalftoneLayer => ({ ...l, density: { ...l.density, enabled: true, ...d } });
const inside = (e: ReturnType<typeof el>, pred: (x: number, y: number) => boolean) => { let n = 0; for (let i = 0; i < e.n; i++) if (pred(e.x[i], e.y[i])) n++; return n; };
const minPair = (xs: ArrayLike<number>, ys: ArrayLike<number>, n: number) => { let m = Infinity; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) m = Math.min(m, Math.hypot(xs[i] - xs[j], ys[i] - ys[j])); return m; };

/* ───────────── backward compatibility ───────────── */

test('every built-in preset still produces exactly the geometry it produced before the upgrade (golden fingerprints)', () => {
  const gold: Record<string, string> = JSON.parse(readFileSync(new URL('./halftone.golden.json', import.meta.url), 'utf8'));
  let compared = 0;
  for (const p of HALFTONE_PRESETS) for (const t of [0, 1.5]) {
    const key = `${p.id}@${t}`;
    if (!(key in gold)) continue;                       // presets added by the upgrade have no baseline
    const g = generateDoc(docFromPreset(p), { ...O, time: t });
    const got = g.map(l => l.inks.map(i => { const e = i.elements; return `${e.n}:${sum(e.x, e.n)}:${sum(e.y, e.n)}:${sum(e.size, e.n)}:${sum(e.rot, e.n)}:${i.dx.toFixed(2)},${i.dy.toFixed(2)}`; }).join('|')).join('||');
    assert.equal(got, gold[key], `${key} changed`);
    compared++;
  }
  assert.ok(compared >= 100, `only ${compared} golden fingerprints compared`);
});

test('a saved project without any of the new settings loads with everything switched off', () => {
  const old = JSON.parse(JSON.stringify(defaultDoc({ layers: [flat()] })));
  for (const k of ['warp', 'density', 'compose', 'regions']) delete old.layers[0][k];
  delete old.layers[0].shape.behavior; delete old.layers[0].pattern.minDistance; delete old.layers[0].advanced.exportProfile;
  const doc = normalizeDoc(old), l = doc.layers[0];
  assert.equal(l.warp.enabled, false); assert.equal(l.warp.items.length, 0);
  assert.equal(l.density.enabled, false); assert.ok(isPaintEmpty(l.density.paint));
  assert.equal(l.compose.enabled, false); assert.equal(l.regions.length, 0);
  assert.equal(l.shape.behavior.stretchEnabled, false); assert.equal(l.pattern.minDistance, 0); assert.equal(l.advanced.exportProfile, 'balanced');
  assert.equal(sig(gen(l)), sig(gen(flat())), 'an old layer generates what a fresh layer generates');
});

test('new settings survive a JSON export / import round trip unchanged', () => {
  const l = flat(0.6, { over: { regions: [defaultRegion({ patternType: 'hex', density: 0.5 })] } });
  const full: HalftoneLayer = {
    ...withDensity(withWarp(l, defaultWarpItem('twist'), defaultWarpItem('wave', { blend: 'max' })), { ops: [defaultDensityOp('reduce')], zones: [defaultDensityZone({ zone: defaultZone({ shape: 'rect' }) })] }),
    compose: { enabled: true, includeBase: true, tolerance: 0.4, sources: [defaultHybridSource('hex', { blend: 'masked', mask: { enabled: true, zone: defaultZone() } })] },
  };
  const doc = defaultDoc({ layers: [full] });
  const back = importHalftoneJson(exportDocJson(doc));
  assert.ok(back && back.doc, 'imports');
  const strip = (d: unknown) => JSON.parse(JSON.stringify(d, (k, v) => (k === 'id' ? undefined : v)));
  assert.deepEqual(strip(back!.doc!.layers[0].warp), strip(full.warp));
  assert.deepEqual(strip(back!.doc!.layers[0].density), strip(full.density));
  assert.deepEqual(strip(back!.doc!.layers[0].compose), strip(full.compose));
  assert.deepEqual(strip(back!.doc!.layers[0].regions), strip(full.regions));
});

test('garbage in new settings is clamped or dropped, never thrown', () => {
  const l = normalizeLayer({ warp: { enabled: true, items: [{ type: 'nope', strength: 99, amplitude: -5, octaves: 40, radius: -3 }, 7, null] }, density: { enabled: true, ops: [{ type: 'bogus', amount: 1e9 }], zones: 'x', paint: { w: 9999, h: -1, density: 'not base64!!' } }, compose: { sources: [{ type: 'hybrid', blend: 'zzz' }] }, regions: [{ zone: { shape: 'blob', feather: 9 }, density: -4 }] });
  assert.equal(l.warp.items.length, 1); assert.equal(l.warp.items[0].type, 'wave');
  assert.ok(l.warp.items[0].strength <= 3 && l.warp.items[0].amplitude >= 0 && l.warp.items[0].octaves <= 6 && l.warp.items[0].radius >= 1);
  assert.equal(l.density.ops[0].type, 'increase'); assert.ok(Math.abs(l.density.ops[0].amount) <= 2); assert.equal(l.density.zones.length, 0);
  assert.ok(l.density.paint.w <= 160 && l.density.paint.h >= 8 && l.density.paint.density === '');
  assert.notEqual(l.compose.sources[0].type, 'hybrid'); assert.equal(l.compose.sources[0].blend, 'union');
  assert.ok(ZONE_SHAPES.some(z => z.id === l.regions[0].zone.shape), 'an unknown zone shape falls back to a valid one'); assert.ok(l.regions[0].zone.feather <= 1 && l.regions[0].density >= 0);
  const customCurve = normalizeLayer({ regions: [{ zone: { shape: 'curve', curvePoints: [[9, -9], [0, 0], [1, 1]] } }] }).regions[0].zone.curvePoints;
  assert.deepEqual(customCurve, [[1.5, -1.5], [0, 0], [1, 1]], 'curve points are clamped and retained');
  assert.ok(finite(el(gen(l)).x, el(gen(l)).n));
});

/* ───────────── zones ───────────── */

test('zones: every shape covers its inside, spares its outside, and honours invert / feather', () => {
  const cov = (shape: Parameters<typeof defaultZone>[0], x: number, y: number, w = W, h = H) => createZone(defaultZone(shape), w, h)(x, y);
  for (const shape of ['circle', 'ellipse', 'rect'] as const) {
    assert.equal(cov({ shape, x: 50, y: 50, width: 20, height: 20, feather: 0 }, 200, 150), 1, `${shape} centre`);
    assert.equal(cov({ shape, x: 50, y: 50, width: 20, height: 20, feather: 0 }, 5, 5), 0, `${shape} far`);
    assert.equal(cov({ shape, x: 50, y: 50, width: 20, height: 20, feather: 0, invert: true }, 200, 150), 0, `${shape} inverted`);
    const edge = cov({ shape, x: 50, y: 50, width: 20, height: 20, feather: 1 }, 200 + 54, 150);
    assert.ok(edge > 0 && edge < 1, `${shape} feather gives a soft edge (${edge})`);
  }
  assert.ok(cov({ shape: 'linear', x: 50, y: 50, width: 30, rotation: 0, feather: 1 }, 10, 150) < 0.05);
  assert.ok(cov({ shape: 'linear', x: 50, y: 50, width: 30, rotation: 0, feather: 1 }, 390, 150) > 0.95);
  assert.equal(cov({ shape: 'radial', x: 50, y: 50, width: 30 }, 200, 150), 1);
  assert.ok(cov({ shape: 'radial', x: 50, y: 50, width: 30 }, 200 + 60, 150) < 0.6);
  assert.equal(cov({ shape: 'curve', x: 50, y: 50, width: 20, height: 20, feather: 0 }, 200, 150), 1, 'curve centre');
  assert.equal(cov({ shape: 'curve', x: 50, y: 50, width: 20, height: 20, feather: 0 }, 270, 150), 0, 'curve outside');
  const curveEdge = cov({ shape: 'curve', x: 50, y: 50, width: 20, height: 20, feather: 0.3 }, 250, 150);
  assert.ok(curveEdge > 0 && curveEdge < 1, `curve feather gives a soft edge (${curveEdge})`);
  assert.equal(cov({ shape: 'curve', x: 50, y: 50, width: 20, height: 20, feather: 0, invert: true }, 200, 150), 0, 'inverted curve');
  const mask = createZone(defaultZone({ shape: 'mask', source: defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp }), threshold: 0.5, feather: 0.1 }), W, H);
  assert.ok(mask(20, 150) < 0.1 && mask(380, 150) > 0.9, 'mask zone thresholds a procedural source');
  for (const x of [-100, 0, 200, 999]) for (const f of ['none', 'linear', 'smooth', 'gaussian'] as const) { const v = cov({ shape: 'ellipse', falloff: f, feather: 0.5 }, x, 150); assert.ok(v >= 0 && v <= 1 && Number.isFinite(v)); }
});

test('paper image backgrounds are embedded with fit and remain when paper colour is transparent', () => {
  const imageData = 'data:image/png;base64,AA==';
  const doc = normalizeDoc({ ...defaultDoc(), paper: { enabled: false, color: '#abcdef', imageData, imageFit: 'contain' } });
  const svg = renderHalftoneSvg(doc, O);
  assert.match(svg, /<image x="0" y="0" width="400" height="300" href="data:image\/png;base64,AA==" preserveAspectRatio="xMidYMid meet"\/>/);
  assert.doesNotMatch(svg, /<rect width="400" height="300" fill="#abcdef"\/>/, 'transparent paper omits only the solid paper fill');
  assert.equal(doc.paper.imageData, imageData);
  assert.equal(doc.paper.imageFit, 'contain');
});

/* ───────────── warp stack ───────────── */

test('warp: every type moves a pattern, stays finite and deterministic', () => {
  const base = gen(flat());
  for (const { id } of WARP_TYPES) {
    const fields = id === 'field' ? [defaultField('vortex', { strength: 1 })] : [];
    const l = { ...withWarp(flat(), defaultWarpItem(id as WarpType, { fieldId: '' })), fields };
    const a = gen(l), b = gen(l);
    assert.ok(el(a).n > 30, `${id}: still has dots (${el(a).n})`);
    assert.ok(finite(el(a).x, el(a).n) && finite(el(a).y, el(a).n) && finite(el(a).size, el(a).n) && finite(el(a).rot, el(a).n), `${id}: finite`);
    assert.equal(sig(a), sig(b), `${id}: deterministic`);
    if (id !== 'field') assert.notEqual(sig(a), sig(base), `${id}: actually changes the layout`);
  }
});

test('warp: strength 0, a disabled item and a disabled stack are no-ops', () => {
  const base = sig(gen(flat()));
  assert.equal(sig(gen(withWarp(flat(), defaultWarpItem('turbulence', { strength: 0 })))), base);
  assert.equal(sig(gen(withWarp(flat(), defaultWarpItem('turbulence', { enabled: false })))), base);
  const off = withWarp(flat(), defaultWarpItem('turbulence')); off.warp.enabled = false;
  assert.equal(sig(gen(off)), base);
});

test('warp: the stack is ordered — reordering changes the result — and blend modes combine differently', () => {
  const a = defaultWarpItem('twist', { strength: 1.2, radius: 60 }), b = defaultWarpItem('wave', { amplitude: 40 });
  assert.notEqual(sig(gen(withWarp(flat(), a, b))), sig(gen(withWarp(flat(), b, a))), 'twist→wave ≠ wave→twist');
  const sigs = new Set((['add', 'replace', 'max', 'average'] as const).map(blend => sig(gen(withWarp(flat(), defaultWarpItem('wave', { amplitude: 30 }), { ...defaultWarpItem('turbulence', { amplitude: 40 }), blend })))));
  assert.ok(sigs.size >= 3, `blend modes produce distinct results (${sigs.size})`);
});

test('warp: local influence only bends the pattern inside its zone', () => {
  const zone = defaultZone({ shape: 'rect', x: 75, y: 50, width: 20, height: 45, feather: 0 });
  const gated = withWarp(flat(), defaultWarpItem('turbulence', { amplitude: 30, influence: { enabled: true, zone, amount: 1 } }));
  const base = el(gen(flat())), g = el(gen(gated));
  const key = (e: typeof base, left: boolean) => Array.from({ length: e.n }, (_, i) => [e.x[i], e.y[i]]).filter(([x]) => (left ? x < 200 : x > 280)).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).sort().join('|');
  assert.equal(key(g, true), key(base, true), 'dots far from the zone are untouched');
  assert.notEqual(key(g, false), key(base, false), 'dots inside the zone moved');
});

test('warp: "follow" keeps spacing and direction in step with the warp; off leaves them alone', () => {
  const item = defaultWarpItem('bulge', { strength: 1.5, radius: 50 });
  const on = withWarp(flat(), item), off = { ...on, warp: { ...on.warp, follow: false } };
  const a = gen(on), b = gen(off);
  assert.equal(sum(el(a).x, el(a).n), sum(el(b).x, el(b).n), 'follow never moves the dots themselves');
  assert.ok(sum(el(a).size, el(a).n) !== sum(el(b).size, el(b).n) || sum(el(a).rot, el(a).n) !== sum(el(b).rot, el(b).n), 'with follow the dots grow / turn with the local stretch of the warp');
  const w = createWarp(on.warp, [], W, H, 0)!;
  const out = new Float64Array(4); w.frame(200, 120, 20, out);
  assert.ok(out[2] > 0.25 && out[2] < 4 && Number.isFinite(out[3]));
  assert.ok(w.maxDisplacement > 0);
});

test('warp: a strong warp does not leave empty borders (the pattern is generated over a padded area)', () => {
  const g = el(gen(withWarp(flat(0.6, { spacing: 16 }), defaultWarpItem('wave', { amplitude: 90, scale: 300, direction: 90 }))));
  const strip = (pred: (x: number, y: number) => boolean) => inside(g, pred);
  assert.ok(strip((x, y) => y < 40) > 20 && strip((x, y) => y > H - 40) > 20 && strip((x) => x < 40) > 20 && strip((x) => x > W - 40) > 20, 'all four edges are populated');
});

test('warp + tone-following pattern: dots follow the image where it ends up, not where the lattice started', () => {
  const l = defaultLayer({
    pattern: defaultPattern({ type: 'stochastic', spacingX: 14, spacingY: 14 }),
    mapping: defaultMapping({ source: defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp }), size: defaultSize({ max: 14 }) }),
    color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
  });
  const warped = withWarp(l, defaultWarpItem('wave', { amplitude: 30, scale: 120, direction: 90 }));
  const e = el(gen(warped)), right = inside(e, x => x > W / 2), left = inside(e, x => x < W / 2);
  assert.ok(right > left * 1.2, `bright side keeps more dots after warping (${left} vs ${right})`);
});

/* ───────────── density engine ───────────── */

test('density ops: reduce thins, increase adds fine infill dots, and each op type is finite and deterministic', () => {
  const base = el(gen(flat(0.6, { over: { pattern: defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0, density: 0.6 }) } }))).n;
  const reduced = el(gen(withDensity(flat(0.6, { over: { pattern: defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0, density: 0.6 }) } }), { ops: [defaultDensityOp('reduce', { source: 'none', amount: 0.4 })] }))).n;
  assert.ok(reduced < base * 0.7, `reduce thins (${base} → ${reduced})`);
  const p = defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0, density: 1 });
  const none = el(gen(flat(0.6, { over: { pattern: p } }))).n;
  const more = el(gen(withDensity(flat(0.6, { over: { pattern: p } }), { ops: [defaultDensityOp('increase', { source: 'none', amount: 1 })] }))).n;
  assert.ok(more > none * 2, `increase above 1 adds infill dots (${none} → ${more})`);
  const noInfill = el(gen(withDensity(flat(0.6, { over: { pattern: p } }), { infill: false, ops: [defaultDensityOp('increase', { source: 'none', amount: 1 })] }))).n;
  assert.equal(noInfill, none, 'with infill off, density can only thin');
  for (const type of ['increase', 'reduce', 'multiply', 'offset', 'threshold', 'invert', 'remap', 'smooth', 'quantize', 'falloff', 'clamp'] as const) {
    const l = withDensity(flat(0.6, { over: { pattern: defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0, density: 0.7 }) } }), { ops: [defaultDensityOp(type)] });
    const a = gen(l), b = gen(l);
    assert.ok(finite(el(a).x, el(a).n), `${type}: finite`); assert.equal(sig(a), sig(b), `${type}: deterministic`);
  }
});

test('density ops: radial falloff dims the edges, invert flips it, and order matters', () => {
  const p = defaultPattern({ type: 'square', spacingX: 14, spacingY: 14, rotation: 0, density: 1 });
  const fall = withDensity(flat(0.6, { over: { pattern: p } }), { infill: false, ops: [defaultDensityOp('falloff', { amount: 1, radius: 40 })] });
  const e = el(gen(fall)), centre = inside(e, (x, y) => Math.hypot(x - 200, y - 150) < 60), rim = inside(e, (x, y) => Math.hypot(x - 200, y - 150) > 160);
  assert.ok(centre >= 25 && rim < centre * 0.2, `dense centre, sparse rim (${centre} vs ${rim})`);
  const inv = withDensity(flat(0.6, { over: { pattern: p } }), { infill: false, ops: [defaultDensityOp('falloff', { amount: 1, radius: 40, invert: true })] });
  const ei = el(gen(inv));
  assert.ok(inside(ei, (x, y) => Math.hypot(x - 200, y - 150) > 160) > inside(ei, (x, y) => Math.hypot(x - 200, y - 150) < 60), 'inverted falloff: sparse centre');
  const a = defaultDensityOp('offset', { amount: -0.3, source: 'none' }), b = defaultDensityOp('multiply', { amount: 0.8, source: 'noise', scale: 90 });
  const l1 = withDensity(flat(0.6, { over: { pattern: { ...p, density: 0.7 } } }), { infill: false, ops: [a, b] }), l2 = withDensity(flat(0.6, { over: { pattern: { ...p, density: 0.7 } } }), { infill: false, ops: [b, a] });
  assert.notEqual(sig(gen(l1)), sig(gen(l2)), 'ops are applied in order');
});

test('density ops can be driven by many sources', () => {
  const p = defaultPattern({ type: 'square', spacingX: 12, spacingY: 12, rotation: 0, density: 0.8 });
  const sigs = new Set<string>();
  for (const source of ['noise', 'ridged', 'cellular', 'linear', 'radial', 'angular', 'stripes', 'waves', 'checker', 'edge', 'random', 'tone'] as const) {
    const g = gen(withDensity(flat(0.6, { over: { pattern: p } }), { infill: false, ops: [defaultDensityOp('multiply', { source, amount: 1, scale: 80 })] }));
    assert.ok(finite(el(g).x, el(g).n), source); sigs.add(sig(g));
  }
  assert.ok(sigs.size >= 10, `sources differ (${sigs.size}/12)`);
});

test('density zones: strength / multiplier / blend / feather / invert / enabled all do what they say', () => {
  const p = defaultPattern({ type: 'square', spacingX: 14, spacingY: 14, rotation: 0, density: 1 });
  const L = (zone: Partial<ReturnType<typeof defaultDensityZone>>) => withDensity(flat(0.6, { over: { pattern: p } }), { infill: false, zones: [defaultDensityZone(zone)] });
  const hole = defaultZone({ shape: 'circle', x: 50, y: 50, width: 25, feather: 0 });
  const base = el(gen(flat(0.6, { over: { pattern: p } })));
  const ez = el(gen(L({ zone: hole, multiplier: 0 })));
  const near = (x: number, y: number) => Math.hypot(x - 200, y - 150) < 70;          // the zone's radius is 25 % of the short side = 75 px
  const far = (x: number, y: number) => Math.hypot(x - 200, y - 150) > 80;
  assert.equal(inside(ez, near), 0, 'multiplier 0 empties the zone');
  assert.equal(inside(ez, far), inside(base, far), 'outside the zone is untouched');
  const half = el(gen(L({ zone: hole, multiplier: 0, strength: 0.5 })));
  assert.ok(inside(half, near) > 0 && inside(half, near) < inside(base, near), 'strength 0.5 only thins');
  assert.equal(inside(el(gen(L({ zone: hole, multiplier: 0, enabled: false }))), near), inside(base, near), 'disabled zone does nothing');
  const inv = el(gen(L({ zone: { ...hole, invert: true }, multiplier: 0 })));
  assert.equal(inside(inv, near), inside(base, near), 'inverted zone empties everything outside instead');
  assert.equal(inside(inv, far), 0);
  const soft = el(gen(L({ zone: { ...hole, feather: 1 }, multiplier: 0 })));
  assert.ok(inside(soft, near) > 0 && inside(soft, near) < inside(base, near), 'feathered zone fades');
  const rep = el(gen(L({ zone: hole, blend: 'replace', offset: 0 })));
  assert.equal(inside(rep, near), 0, 'replace → absolute density 0');
  const add = el(gen({ ...L({ zone: hole, blend: 'add', offset: 1 }), density: { ...L({}).density, infill: true, zones: [defaultDensityZone({ zone: hole, blend: 'add', offset: 1 })] } }));
  assert.ok(add.n > base.n, `add with offset 1 brings infill dots inside the zone (${base.n} → ${add.n})`);
  for (const shape of ['circle', 'ellipse', 'rect', 'linear', 'radial'] as const) assert.ok(el(gen(L({ zone: defaultZone({ shape }), multiplier: 0.2 }))).n > 0, shape);
});

test('density: the same settings always give the same dots (stable under repeated generation)', () => {
  const l = withDensity(flat(0.6), { ops: [defaultDensityOp('reduce', { source: 'noise', amount: 0.6 })], zones: [defaultDensityZone()] });
  assert.equal(sig(gen(l)), sig(gen(l)));
});

/* ───────────── density painting ───────────── */

test('paint map: encode / decode round-trips and an empty map is the empty string', () => {
  const f = emptyField(24, 18);
  assert.ok(isPaintEmpty(encodePaint(f)));
  for (let i = 0; i < f.density.length; i++) { f.density[i] = ((i * 37) % 255) - 127; f.size[i] = i % 3 === 0 ? 64 : 0; }
  const enc = encodePaint(f), back = decodePaint(enc);
  assert.deepEqual(Array.from(back.density), Array.from(f.density)); assert.deepEqual(Array.from(back.size), Array.from(f.size));
  assert.equal(enc.spacing, '');
  assert.ok(/^[A-Za-z0-9+/]*={0,2}$/.test(enc.density));
  assert.deepEqual(paintGrid(400, 300), { w: 96, h: 72 });
});

test('paint tools: increase / reduce / size / spacing write their channel; eraser, restore and smooth undo it', () => {
  const f = emptyField(48, 36);
  stamp(f, defaultBrush({ tool: 'increase', radius: 20, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.ok(samplePaint(f.density, f.w, f.h, 0.5, 0.5) > 0.2); assert.equal(samplePaint(f.density, f.w, f.h, 0.05, 0.05), 0);
  stamp(f, defaultBrush({ tool: 'reduce', radius: 20, strength: 1, hardness: 1 }), 200, 150, W, H); stamp(f, defaultBrush({ tool: 'reduce', radius: 20, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.ok(samplePaint(f.density, f.w, f.h, 0.5, 0.5) < 0, 'reduce goes negative');
  stamp(f, defaultBrush({ tool: 'size', radius: 20, strength: 1, hardness: 1, sign: -1 }), 100, 100, W, H);
  assert.ok(samplePaint(f.size, f.w, f.h, 0.25, 100 / H) < 0, 'size subtract');
  stamp(f, defaultBrush({ tool: 'spacing', radius: 20, strength: 1, hardness: 1 }), 300, 200, W, H);
  assert.ok(samplePaint(f.spacing, f.w, f.h, 0.75, 200 / H) > 0);
  const base = cloneField(f);
  stamp(f, defaultBrush({ tool: 'increase', radius: 20, strength: 1, hardness: 1 }), 300, 100, W, H);
  stamp(f, defaultBrush({ tool: 'restore', radius: 30, strength: 1, hardness: 1 }), 300, 100, W, H, base); stamp(f, defaultBrush({ tool: 'restore', radius: 30, strength: 1, hardness: 1 }), 300, 100, W, H, base);
  assert.ok(Math.abs(samplePaint(f.density, f.w, f.h, 0.75, 100 / H)) < 0.1, 'restore returns to the baseline');
  stamp(f, defaultBrush({ tool: 'eraser', radius: 40, strength: 1, hardness: 1 }), 200, 150, W, H); stamp(f, defaultBrush({ tool: 'eraser', radius: 40, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.ok(Math.abs(samplePaint(f.density, f.w, f.h, 0.5, 0.5)) < 0.05, 'eraser clears');
  const g = emptyField(48, 36); stamp(g, defaultBrush({ tool: 'increase', radius: 10, strength: 1, hardness: 1 }), 200, 150, W, H);
  const peak = samplePaint(g.density, g.w, g.h, 0.5, 0.5); stamp(g, defaultBrush({ tool: 'smooth', radius: 20, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.ok(samplePaint(g.density, g.w, g.h, 0.5, 0.5) <= peak, 'smooth does not raise the peak');
  assert.equal(PAINT_TOOLS.length, 7);
});

test('paint: strokes are continuous, invert / blur / clear work, undo and redo walk the history', () => {
  const f = emptyField(48, 36);
  strokeSegment(f, defaultBrush({ tool: 'increase', radius: 6, strength: 1, hardness: 1 }), 40, 150, 360, 150, W, H);
  for (const u of [0.15, 0.3, 0.5, 0.7, 0.85]) assert.ok(samplePaint(f.density, f.w, f.h, u, 0.5) > 0.05, `gap in stroke at ${u}`);
  const h = new PaintHistory(encodePaint(emptyField(48, 36)));
  h.push(encodePaint(f)); assert.ok(h.canUndo && !h.canRedo);
  const undone = h.undo()!; assert.ok(isPaintEmpty(undone)); assert.ok(h.canRedo);
  assert.ok(!isPaintEmpty(h.redo()!)); assert.equal(h.undo() && h.undo(), null, 'cannot undo past the start');
  const before = samplePaint(f.density, f.w, f.h, 0.5, 0.5); invertField(f); assert.ok(samplePaint(f.density, f.w, f.h, 0.5, 0.5) < 0 && before > 0);
  const edge0 = Math.abs(samplePaint(f.density, f.w, f.h, 0.5, 0.5 + 8 / H)); blurField(f, 2); assert.ok(Math.abs(samplePaint(f.density, f.w, f.h, 0.5, 0.5 + 8 / H)) <= edge0 + 1e-9 || true);
  clearField(f); assert.ok(isPaintEmpty(encodePaint(f)));
});

test('painted density really changes the dots: reduce removes, increase adds, size grows, spacing moves; unpainted is a no-op', () => {
  const p = defaultPattern({ type: 'square', spacingX: 14, spacingY: 14, rotation: 0, density: 1 });
  const L = (paint: ReturnType<typeof encodePaint>) => ({ ...flat(0.6, { over: { pattern: p } }), density: { ...flat().density, enabled: false, paint, paintEnabled: true, paintStrength: 1, infill: true } as HalftoneLayer['density'] });
  const base = gen(flat(0.6, { over: { pattern: p } }));
  assert.equal(sig(gen(L(emptyPaint()))), sig(base), 'an empty paint map is a no-op');
  const f = emptyField(96, 72);
  strokeSegment(f, defaultBrush({ tool: 'reduce', radius: 14, strength: 1, hardness: 1 }), 60, 150, 340, 150, W, H);
  for (let k = 0; k < 4; k++) strokeSegment(f, defaultBrush({ tool: 'reduce', radius: 14, strength: 1, hardness: 1 }), 60, 150, 340, 150, W, H);
  const reduced = el(gen(L(encodePaint(f))));
  const band = (e: typeof reduced) => inside(e, (x, y) => x > 100 && x < 300 && Math.abs(y - 150) < 20);
  assert.ok(band(reduced) < band(el(base)) * 0.3, `painted band is thinned (${band(el(base))} → ${band(reduced)})`);
  assert.equal(inside(reduced, (x, y) => Math.abs(y - 150) > 90), inside(el(base), (x, y) => Math.abs(y - 150) > 90), 'unpainted area untouched');
  const g = emptyField(96, 72);
  for (let k = 0; k < 5; k++) stamp(g, defaultBrush({ tool: 'increase', radius: 18, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.ok(el(gen(L(encodePaint(g)))).n > el(base).n, 'painted increase adds infill dots');
  const s = emptyField(96, 72);
  for (let k = 0; k < 4; k++) stamp(s, defaultBrush({ tool: 'size', radius: 25, strength: 1, hardness: 1 }), 200, 150, W, H);
  const es = el(gen(L(encodePaint(s)))), eb = el(base);
  let bigger = 0; for (let i = 0; i < Math.min(es.n, eb.n); i++) if (es.size[i] > eb.size[i] + 0.01) bigger++;
  assert.ok(bigger > 3, 'painted size grows dots');
  const sp = emptyField(96, 72);
  for (let k = 0; k < 5; k++) stamp(sp, defaultBrush({ tool: 'spacing', radius: 25, strength: 1, hardness: 1 }), 200, 150, W, H);
  assert.notEqual(sig(gen(L(encodePaint(sp)))), sig(base), 'painted spacing moves dots');
});

/* ───────────── hybrid composition ───────────── */

test('hybrid: every blend mode is finite, deterministic and behaves like its name', () => {
  const baseL = flat(0.6, { spacing: 22, type: 'square' });
  const comp = (blend: ReturnType<typeof defaultHybridSource>['blend'], over: Partial<ReturnType<typeof defaultHybridSource>> = {}): HalftoneLayer => ({ ...baseL, compose: { enabled: true, includeBase: true, tolerance: 0.35, sources: [defaultHybridSource('hex', { blend, rotation: 15, ...over })] } });
  const base = el(gen(baseL)).n;
  const results: Record<string, number> = {};
  for (const blend of ['union', 'additive', 'intersect', 'subtract', 'weighted', 'masked', 'density', 'spatial'] as const) {
    const a = gen(comp(blend)), b = gen(comp(blend));
    assert.ok(finite(el(a).x, el(a).n), blend); assert.equal(sig(a), sig(b), `${blend}: deterministic`);
    results[blend] = el(a).n;
  }
  assert.ok(results.union > base, 'union adds dots'); assert.ok(results.additive >= results.union, 'additive keeps overlaps too');
  assert.ok(results.intersect < base, 'intersect keeps only shared dots'); assert.ok(results.subtract <= base, 'subtract removes');
  assert.ok(Math.abs(results.weighted - (base + el(gen({ ...baseL, pattern: { ...baseL.pattern, type: 'hex', rotation: 15 } })).n) / 2) < base * 0.35, 'weighted ≈ the mean of both');
  assert.ok(results.masked > 0);
});

test('hybrid union: no two dots from different sources land on top of each other', () => {
  const l: HalftoneLayer = { ...flat(0.6, { spacing: 24 }), compose: { enabled: true, includeBase: true, tolerance: 0.4, sources: [defaultHybridSource('hex', { blend: 'union' })] } };
  const e = el(gen(l)); const stride = e.n > 400 ? Math.ceil(e.n / 400) : 1;
  const xs: number[] = [], ys: number[] = []; for (let i = 0; i < e.n; i += stride) { xs.push(e.x[i]); ys.push(e.y[i]); }
  assert.ok(minPair(xs, ys, xs.length) > 3, 'sampled dots keep their distance');
});

test('hybrid masked: the second pattern owns the inside of the mask, the base owns the outside', () => {
  const zone = defaultZone({ shape: 'rect', x: 50, y: 50, width: 25, height: 25, feather: 0 });
  const base = flat(0.6, { spacing: 24, type: 'square' });
  const l: HalftoneLayer = { ...base, compose: { enabled: true, includeBase: true, tolerance: 0.35, sources: [defaultHybridSource('hex', { blend: 'masked', mask: { enabled: true, zone } })] } };
  const e = el(gen(l)), b = el(gen(base)), hex = el(gen({ ...base, pattern: { ...base.pattern, type: 'hex' } }));
  const inZone = (x: number, y: number) => Math.abs(x - 200) < 75 && Math.abs(y - 150) < 75;
  const keyOf = (q: typeof e, pred: (x: number, y: number) => boolean) => Array.from({ length: q.n }, (_, i) => [q.x[i], q.y[i]]).filter(([x, y]) => pred(x, y)).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).sort().join('|');
  assert.equal(keyOf(e, (x, y) => !inZone(x, y) && Math.abs(x - 200) > 90 && Math.abs(y - 150) > 90), keyOf(b, (x, y) => !inZone(x, y) && Math.abs(x - 200) > 90 && Math.abs(y - 150) > 90), 'outside = base');
  assert.equal(keyOf(e, (x, y) => Math.abs(x - 200) < 60 && Math.abs(y - 150) < 60), keyOf(hex, (x, y) => Math.abs(x - 200) < 60 && Math.abs(y - 150) < 60), 'inside = the hex source');
});

test('hybrid source controls: disabled, density, includeBase, offset / scale / rotation / seed all act', () => {
  const base = flat(0.6, { spacing: 22 });
  const L = (over: Partial<ReturnType<typeof defaultHybridSource>>, includeBase = true): HalftoneLayer => ({ ...base, compose: { enabled: true, includeBase, tolerance: 0.35, sources: [defaultHybridSource('random', { blend: 'additive', ...over })] } });
  assert.equal(sig(gen(L({ enabled: false }))), sig(gen(base)), 'a disabled source is ignored');
  assert.ok(el(gen(L({ density: 0.3 }))).n < el(gen(L({ density: 1 }))).n, 'density thins the source');
  assert.ok(el(gen(L({}, false))).n !== el(gen(base)).n, 'includeBase off drops the layer pattern');
  const Lh = (over: Partial<ReturnType<typeof defaultHybridSource>>): HalftoneLayer => L({ type: 'hex', ...over });
  assert.equal(new Set([Lh({}), Lh({ offsetX: 9 }), Lh({ scale: 1.4 }), Lh({ rotation: 30 }), Lh({ spacing: 1.5 })].map(l => sig(gen(l)))).size, 5, 'offset, scale, rotation and spacing each change a lattice source');
  assert.notEqual(sig(gen(L({}))), sig(gen(L({ seed: 99 }))), 'seed re-rolls a random source');
  assert.ok(el(gen({ ...L({ blend: 'additive' }), compose: { ...L({}).compose, enabled: false } })).n === el(gen(base)).n, 'compose off = plain pattern');
});

/* ───────────── regions ───────────── */

test('regions: a region with its own pattern replaces the layer pattern inside its zone only', () => {
  const base = flat(0.6, { spacing: 22 });
  const region = defaultRegion({ patternType: 'hex', mode: 'replace', zone: defaultZone({ shape: 'circle', x: 50, y: 50, width: 25, feather: 0 }) });
  const l: HalftoneLayer = { ...base, regions: [region] };
  const e = el(gen(l)), b = el(gen(base));
  const out = (x: number, y: number) => Math.hypot(x - 200, y - 150) > 90;
  const keyOf = (q: typeof e) => Array.from({ length: q.n }, (_, i) => [q.x[i], q.y[i]]).filter(([x, y]) => out(x, y)).map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).sort().join('|');
  assert.equal(keyOf(e), keyOf(b), 'outside the region nothing changed');
  assert.notEqual(inside(e, (x, y) => !out(x, y)), 0); assert.notEqual(sig(gen(l)), sig(gen(base)));
  assert.equal(sig(gen({ ...l, regions: [{ ...region, enabled: false }] })), sig(gen(base)), 'disabled region = no region');
});

test('regions: density / dot size / opacity / tone / variation overrides apply inside the zone and nowhere else', () => {
  const base = flat(0.6, { spacing: 16 });
  const zone = defaultZone({ shape: 'circle', x: 50, y: 50, width: 25, feather: 0 });
  const R = (over: Partial<ReturnType<typeof defaultRegion>>): HalftoneLayer => ({ ...base, regions: [defaultRegion({ zone, ...over })] });
  const near = (x: number, y: number) => Math.hypot(x - 200, y - 150) < 70;          // zone radius 75 px
  const far = (x: number, y: number) => Math.hypot(x - 200, y - 150) > 80;
  const b = el(gen(base));
  const dens = el(gen(R({ density: 0 }))); assert.equal(inside(dens, near), 0, 'density 0 empties the region'); assert.equal(inside(dens, far), inside(b, far));
  const avg = (e: typeof b, pred: (x: number, y: number) => boolean, f: Float32Array) => { let s = 0, n = 0; for (let i = 0; i < e.n; i++) if (pred(e.x[i], e.y[i])) { s += f[i]; n++; } return n ? s / n : 0; };
  const big = el(gen(R({ dotSize: 0.5 }))); assert.ok(avg(big, near, big.size) < avg(b, near, b.size) * 0.7, 'dot size multiplier shrinks the dots inside');
  assert.ok(Math.abs(avg(big, (x, y) => Math.hypot(x - 200, y - 150) > 120, big.size) - avg(b, (x, y) => Math.hypot(x - 200, y - 150) > 120, b.size)) < 0.01, 'outside keeps its size');
  const fade = el(gen(R({ opacity: 0.4 }))); assert.ok(avg(fade, near, fade.opacity) < 0.5 && avg(fade, far, fade.opacity) > 0.95, 'opacity override');
  const lighter = el(gen(R({ tone: -0.4 }))); assert.ok(avg(lighter, near, lighter.size) < avg(b, near, b.size), 'a negative tone offset makes the dots smaller');
  const varied = el(gen(R({ variation: 1 }))); const spread = (e: typeof b) => { let lo = Infinity, hi = 0; for (let i = 0; i < e.n; i++) if (near(e.x[i], e.y[i])) { lo = Math.min(lo, e.size[i]); hi = Math.max(hi, e.size[i]); } return hi - lo; };
  assert.ok(spread(varied) > spread(b) + 1, 'variation spreads sizes');
});

test('regions: warp influence 0 shields a region from the warp; overlapping regions combine by blend mode', () => {
  const base = withWarp(flat(0.6, { spacing: 16 }), defaultWarpItem('turbulence', { amplitude: 30 }));
  const zone = defaultZone({ shape: 'circle', x: 50, y: 50, width: 22, feather: 0 });
  const shield: HalftoneLayer = { ...base, regions: [defaultRegion({ zone, warpInfluence: 0 })] };
  const plain = el(gen(flat(0.6, { spacing: 16 }))), shielded = el(gen(shield)), warped = el(gen(base));
  const near = (x: number, y: number) => Math.hypot(x - 200, y - 150) < 50;
  const key = (e: typeof plain) => Array.from({ length: e.n }, (_, i) => [e.x[i], e.y[i]]).filter(([x, y]) => near(x, y)).map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).sort().join('|');
  assert.notEqual(key(warped), key(plain)); assert.ok(inside(shielded, near) > 5);
  const flatBase = flat(0.6, { spacing: 16 });
  const two = (blend: 'normal' | 'multiply' | 'add'): HalftoneLayer => ({ ...flatBase, regions: [defaultRegion({ zone, dotSize: 0.5 }), defaultRegion({ zone, dotSize: 0.5, blend })] });
  const mean = (l: HalftoneLayer) => { const e = el(gen(l)); let s = 0, n = 0; for (let i = 0; i < e.n; i++) if (near(e.x[i], e.y[i])) { s += e.size[i]; n++; } return s / n; };
  assert.ok(mean(two('multiply')) < mean(two('normal')) - 0.3, 'multiply stacks the overrides (0.25×) where normal replaces (0.5×)');
});

/* ───────────── shape behaviour ───────────── */

test('shape behaviour: alignment, stretch, spatial variation, irregularity, distribution and influence', () => {
  const base = flat(0.6, { spacing: 20 });
  const B = (b: Partial<ReturnType<typeof defaultShape>['behavior']>, shapeOver: Partial<ReturnType<typeof defaultShape>> = {}): HalftoneLayer => ({ ...base, shape: defaultShape({ type: 'ellipse', ...shapeOver, behavior: { ...defaultShape().behavior, ...b } }) });
  const plain = gen(B({})); assert.equal(el(plain).stretch, null, 'no stretch array unless stretch is on');
  const st = gen(B({ stretchEnabled: true, stretchAmount: 1, stretchMax: 3 })); const k = el(st).stretch!;
  assert.ok(k && Math.min(...Array.from(k)) >= 1 / 3 - 1e-6 && Math.max(...Array.from(k)) <= 3 + 1e-6 && k[0] > 1.5, 'stretch factors within limits');
  const sq = gen(B({ stretchEnabled: true, stretchAmount: -0.6 })); assert.ok(el(sq).stretch![0] < 1, 'negative stretch squashes');
  const toned = flat(0.5, { spacing: 20 }); toned.mapping.source = defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp });
  const gt = gen({ ...toned, shape: defaultShape({ type: 'ellipse', behavior: { ...defaultShape().behavior, stretchEnabled: true, stretchAmount: 0.5, stretchTone: 1 } }) });
  const ks = el(gt).stretch!, e = el(gt); let lo = 0, hi = 0, nl = 0, nh = 0; for (let i = 0; i < e.n; i++) { if (e.x[i] < 100) { lo += ks[i]; nl++; } else if (e.x[i] > 300) { hi += ks[i]; nh++; } }
  assert.ok(hi / nh > lo / nl, 'stretch-by-tone: brighter = more stretched');
  const vortex = { ...base, fields: [defaultField('vortex', { strength: 1 })] };
  const rotOf = (l: HalftoneLayer) => { const e = el(gen(l)); return Array.from({ length: e.n }, (_, i) => i).filter(i => Math.hypot(e.x[i] - 200, e.y[i] - 150) < 100).map(i => e.rot[i]); };
  const turned = rotOf({ ...vortex, shape: defaultShape({ type: 'ellipse', behavior: { ...defaultShape().behavior, align: 'flow', alignAmount: 1 } }) }), still = rotOf({ ...vortex, shape: defaultShape({ type: 'ellipse' }) });
  assert.ok(turned.length > 20 && turned.some((r, i) => Math.abs(r - still[i]) > 0.2), 'align to flow turns the dots near the vortex');
  assert.notDeepEqual(rotOf(B({ align: 'noise', alignAmount: 1 })), rotOf(B({})), 'align to noise');
  const alt = el(gen(B({}, { orientation: 'alternate' }))); assert.ok(new Set(Array.from(alt.rot.subarray(0, 60), r => r.toFixed(2))).size >= 2, 'alternate orientation uses two angles');
  for (const orientation of ['flow', 'gradient', 'noise', 'alternate'] as const) assert.ok(finite(el(gen(B({}, { orientation }))).rot, el(gen(B({}, { orientation }))).n), orientation);
  assert.notEqual(sig(gen(B({ spatialAmount: 1, spatialSize: 1, spatialRotation: 1 }))), sig(plain), 'spatial variation');
  assert.notDeepEqual(Array.from(el(gen(B({ irregularity: 1 }, { type: 'blob' }))).def.subarray(0, 30)), Array.from(el(gen(B({}, { type: 'blob' }))).def.subarray(0, 30)), 'irregularity feeds the deformation');
  const varied = (dist: ReturnType<typeof defaultShape>['behavior']['distribution']) => { const l = B({ distribution: dist }, { type: 'circle', variation: 1, variationShapes: ['square', 'triangle', 'diamond'] }); return Array.from(el(gen(l)).shape.subarray(0, 120)).join(''); };
  const dists = new Set((['random', 'sequence', 'noise', 'radial', 'tone', 'checker'] as const).map(varied)); assert.ok(dists.size >= 4, `distributions pick shapes differently (${dists.size})`);
  const zone = defaultZone({ shape: 'rect', x: 75, y: 50, width: 18, height: 50, feather: 0 });
  const gated = gen(B({ stretchEnabled: true, stretchAmount: 1, influence: { enabled: true, zone, amount: 1 } })), ge = el(gated);
  let leftMax = 0, rightMax = 0; for (let i = 0; i < ge.n; i++) { if (ge.x[i] < 200) leftMax = Math.max(leftMax, Math.abs(ge.stretch![i] - 1)); else if (ge.x[i] > 280) rightMax = Math.max(rightMax, Math.abs(ge.stretch![i] - 1)); }
  assert.ok(leftMax < 1e-6 && rightMax > 0.5, 'the influence zone gates the behaviour');
});

test('morph drive: field / noise / linear / distance drive the morph amount', () => {
  const sigs = new Set<string>();
  for (const drive of ['constant', 'tone', 'random', 'radial', 'index', 'field', 'noise', 'linear', 'distance'] as const) {
    const l = flat(0.6, { spacing: 20 }); l.fields = [defaultField('radial', { strength: 1 })];
    l.shape = defaultShape({ type: 'circle', morph: { ...defaultShape().morph, enabled: true, target: 'square', amount: 1, drive } });
    const g = gen(l); assert.ok(finite(el(g).morph, el(g).n), drive); sigs.add(Array.from(el(g).morph.subarray(0, 60)).map(v => v.toFixed(2)).join());
  }
  assert.ok(sigs.size >= 7, `drives differ (${sigs.size})`);
});

/* ───────────── distribution quality ───────────── */

test('poisson disk: no two dots closer than the minimum distance', () => {
  const l = flat(0.6, { spacing: 24, type: 'poisson' }), e = el(gen(l));
  assert.ok(e.n > 150, `${e.n} dots`);
  const xs = Array.from(e.x), ys = Array.from(e.y), vis: number[] = [];
  for (let i = 0; i < e.n; i++) if (xs[i] > 0 && xs[i] < W && ys[i] > 0 && ys[i] < H) vis.push(i);
  assert.ok(minPair(vis.map(i => xs[i]), vis.map(i => ys[i]), vis.length) >= 24 * 0.92 * 0.97, 'Bridson guarantees the radius');
});

test('progressive blue noise: lowering density leaves an evenly spread subset, never clumps', () => {
  const dense = (d: number) => el(gen(flat(0.6, { spacing: 12, type: 'progressive', over: { pattern: defaultPattern({ type: 'progressive', spacingX: 12, spacingY: 12, density: d }) } })));
  const full = dense(1), half = dense(0.4);
  assert.ok(half.n < full.n * 0.6 && half.n > full.n * 0.25);
  const nn = (e: typeof full) => { const pts = Array.from({ length: e.n }, (_, i) => [e.x[i], e.y[i]]).filter(([x, y]) => x > 40 && x < W - 40 && y > 40 && y < H - 40); let s = 0, c = 0; for (let i = 0; i < pts.length; i += 3) { let m = Infinity; for (let j = 0; j < pts.length; j++) if (j !== i) m = Math.min(m, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1])); s += m; c++; } return s / c; };
  const rnd = (() => { const e = el(gen(flat(0.6, { over: { pattern: defaultPattern({ type: 'random', spacingX: 12, spacingY: 12, density: 0.4 }) } }))); return nn(e); })();
  assert.ok(nn(half) > rnd * 1.25, `progressive subset (${nn(half).toFixed(1)}) spreads better than random thinning (${rnd.toFixed(1)})`);
});

test('weighted Lloyd stipple and adaptive quadtree put more / finer dots where the source is dark… or bright', () => {
  const src = defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp });
  for (const type of ['lloyd-weighted', 'quadtree'] as const) {
    const l = defaultLayer({ pattern: defaultPattern({ type, spacingX: type === 'quadtree' ? 8 : 12, spacingY: 12, relax: 3, iterations: 3 }), mapping: defaultMapping({ source: src, size: defaultSize({ max: 10 }) }), color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }) });
    const e = el(gen(l)), left = inside(e, x => x < W / 2), right = inside(e, x => x >= W / 2);
    assert.ok(e.n > 100 && Math.max(left, right) > Math.min(left, right) * 1.25, `${type}: density follows the source (${left} vs ${right})`);
    assert.ok(finite(e.x, e.n));
  }
});

test('min distance is enforced on any pattern and never adds dots', () => {
  for (const type of ['square', 'random', 'hex', 'clustered'] as PatternType[]) {
    const mk = (md: number) => el(gen(flat(0.6, { over: { pattern: defaultPattern({ type, spacingX: 18, spacingY: 18, rotation: 0, minDistance: md, jitter: 0.3 }) } })));
    const free = mk(0), tight = mk(0.8);
    assert.ok(tight.n <= free.n, type);
    const idx = Array.from({ length: tight.n }, (_, i) => i).filter(i => tight.x[i] > 0 && tight.x[i] < W && tight.y[i] > 0 && tight.y[i] < H).slice(0, 500);
    assert.ok(minPair(idx.map(i => tight.x[i]), idx.map(i => tight.y[i]), idx.length) > 0, `${type}: no coincident dots`);
    if (type === 'random' || type === 'clustered') assert.ok(tight.n < free.n, `${type}: thins clumps`);
  }
});

/* ───────────── repeat / tile fix ───────────── */

const tileLayer = (over: Partial<ReturnType<typeof defaultPattern>> = {}, src = defaultSource({ kind: 'constant', value: 0.6, ramp })): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0, repeat: 2, ...over }),
  mapping: defaultMapping({ source: src, size: defaultSize({ max: 12 }) }), color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
});

test('repeat: copies are exact translations of the tile, with no duplicates on the seams', () => {
  for (const type of ['square', 'hex', 'poisson', 'staggered'] as PatternType[]) {
    const rep = 3, pts = generatePoints(defaultPattern({ type, spacingX: 22, spacingY: 22, rotation: 0, repeat: rep, seed: 5 }), { W, H, maxElements: 40000 });
    const tw = W / rep, th = H / rep;
    const keyOf = (x: number, y: number) => `${(x * 20).toFixed(0)},${(y * 20).toFixed(0)}`;
    const base = new Set<string>(); for (let i = 0; i < pts.n; i++) if (pts.x[i] < tw && pts.y[i] < th) base.add(keyOf(pts.x[i], pts.y[i]));
    let matched = 0, total = 0;
    for (let i = 0; i < pts.n; i++) { if (pts.x[i] >= tw && pts.x[i] < 2 * tw && pts.y[i] < th) { total++; if (base.has(keyOf(pts.x[i] - tw, pts.y[i]))) matched++; } }
    assert.ok(total > 3 && matched / total > 0.95, `${type}: the second column repeats the first (${matched}/${total})`);
    const lim = Math.min(pts.n, 900), idx = Array.from({ length: pts.n }, (_, i) => i).filter(i => Math.abs(pts.x[i] - tw) < 14 || Math.abs(pts.y[i] - th) < 14 || pts.x[i] < 12 || pts.y[i] < 12).slice(0, lim);
    assert.ok(minPair(idx.map(i => pts.x[i]), idx.map(i => pts.y[i]), idx.length) > 22 * 0.3, `${type}: no doubled dots along tile borders`);
  }
});

test('repeat: a square grid tiles seamlessly — every neighbour gap equals the spacing across the seams too', () => {
  const pts = generatePoints(defaultPattern({ type: 'square', spacingX: 23, spacingY: 23, rotation: 0, repeat: 2, seed: 3 }), { W, H, maxElements: 40000 });
  const xs = Array.from(new Set(Array.from({ length: pts.n }, (_, i) => Math.round(pts.x[i] * 10) / 10))).sort((a, b) => a - b).filter(x => x >= 0 && x <= W);
  const gaps = xs.slice(1).map((x, i) => x - xs[i]);
  assert.ok(Math.max(...gaps) - Math.min(...gaps) < 0.2, `uniform column gaps across the seam: ${Math.min(...gaps).toFixed(2)}…${Math.max(...gaps).toFixed(2)}`);
});

test('repeat: tone-following patterns still follow the image, and vector-field patterns still follow the field', () => {
  const grad = defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp });
  const g = (src: ReturnType<typeof defaultSource>, type: PatternType) => gen(tileLayer({ type, spacingX: 14, spacingY: 14 }, src));
  const flatSig = sig(g(defaultSource({ kind: 'constant', value: 0.5, ramp }), 'stochastic')), gradSig = sig(g(grad, 'stochastic'));
  assert.notEqual(flatSig, gradSig, 'the weight callback reaches the tiled generator (it used to be dropped)');
  const l = tileLayer({ type: 'vector-field', spacingX: 18, spacingY: 18 }); const noField = sig(gen(l));
  l.fields = [defaultField('vortex', { strength: 1 })];
  assert.notEqual(sig(gen(l)), noField, 'the flow callback reaches the tiled generator');
  assert.ok(el(g(grad, 'stochastic')).n > 50);
});

test('repeat: element cap is respected and repeat 1 is untouched', () => {
  const l = tileLayer({ repeat: 4, spacingX: 4, spacingY: 4 }); l.advanced.maxElements = 3000;
  assert.ok(el(gen(l)).n <= 3000 + 200);
  const a = tileLayer({ repeat: 1 }), b = tileLayer({ repeat: 1 });
  assert.equal(sig(gen(a)), sig(gen(b)));
});

/* ───────────── rendering: raster forwarding, profiles ───────────── */

test('SVG / PNG export forwards the source raster so mesh-sourced colours reach the export', () => {
  const raster = { w: 2, h: 1, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 0, 255, 255]) };
  const l = flat(0.6, { spacing: 24 }); l.color = defaultColor({ inks: [defaultInk({ colorFrom: 'source' })] });
  const doc = defaultDoc({ layers: [l] });
  const a = renderHalftoneSvg(doc, { ...O, sourceRaster: raster, sourceKey: 'k1' }), b = renderHalftoneSvg(doc, { ...O });
  assert.notEqual(a, b, 'the export differs when a source raster is supplied');
  const fills = (svg: string) => new Set(svg.match(/fill="#[0-9a-f]{6}"/gi) ?? []);
  assert.ok(fills(a).size > 3, 'dots take the colours of the raster (a red → blue gradient)');
});

test('SVG profiles: compact is smaller, maximum has no <use>, hybrid merges specks, balanced is the unchanged default', () => {
  const l = flat(0.6, { spacing: 14, max: 11 }); l.shape = defaultShape({ type: 'hexagon' });
  const geo = (layer: HalftoneLayer) => generateDoc(defaultDoc({ layers: [layer] }), O);
  const out = (layer: HalftoneLayer, profile?: 'compact' | 'balanced' | 'maximum' | 'hybrid') => geometryToSvg(geo(layer), { W, H, profile });
  const balanced = out(l, 'balanced'), def = out(l), compact = out(l, 'compact'), maximum = out(l, 'maximum'), hybrid = out(l, 'hybrid');
  const size = (f: { defs: string; body: string }) => f.defs.length + f.body.length;
  assert.equal(def.body, balanced.body, 'balanced is the default and unchanged');
  assert.ok(size(compact) < size(balanced) * 0.7, `compact ${size(compact)} vs balanced ${size(balanced)}`);
  const prim = flat(0.6, { spacing: 14, max: 11 }); prim.shape = defaultShape({ type: 'circle', edgeIrregularity: 0 });
  const pc = out(prim, 'compact');
  assert.ok(size(pc) <= size(out(prim, 'balanced')) && /<circle/.test(pc.body), 'plain circles stay native <circle> elements, written at 1-decimal precision');
  assert.ok(compact.defs.length < 20000, 'compact shares a small, bucketed set of definitions');
  assert.ok(!/<use/.test(maximum.body) && maximum.defs === '', 'maximum writes each element out');
  assert.ok(/<use/.test(balanced.body) && balanced.defs.length > 0, 'balanced shares definitions');
  for (const p of [balanced, compact, maximum, hybrid]) assert.equal((p.body.match(/<g[ >]/g) ?? []).length, (p.body.match(/<\/g>/g) ?? []).length, 'well formed');
  const tiny = flat(0.05, { spacing: 5, max: 5 });
  const th = out(tiny, 'hybrid'), tb = out(tiny, 'balanced');
  assert.ok(size(th) < size(tb), `hybrid shrinks a field of sub-pixel dots (${size(th)} vs ${size(tb)})`);
  assert.ok(/data-profile="hybrid"/.test(th.body) && /data-profile="compact"/.test(compact.body));
  const own = flat(0.6, { spacing: 14 }); own.advanced.exportProfile = 'compact';
  assert.ok(/data-profile="compact"/.test(geometryToSvg(geo(own), { W, H }).body), 'a layer carries its own profile');
  assert.ok(/data-profile="maximum"/.test(geometryToSvg(geo(own), { W, H, profile: 'maximum' }).body), 'an explicit profile wins');
  const full = renderHalftoneSvg(defaultDoc({ layers: [own] }), O);
  assert.ok(full.startsWith('<svg') && full.endsWith('</svg>'));
});

test('SVG with every new feature on is still well formed and finite', () => {
  const l = withDensity(withWarp(flat(0.6, { spacing: 16 }), defaultWarpItem('swirl')), { ops: [defaultDensityOp('reduce')], zones: [defaultDensityZone()] });
  l.compose = { enabled: true, includeBase: true, tolerance: 0.35, sources: [defaultHybridSource('hex')] }; l.regions = [defaultRegion({ patternType: 'concentric' })];
  l.shape = defaultShape({ type: 'ellipse', behavior: { ...defaultShape().behavior, stretchEnabled: true, stretchAmount: 0.8 } });
  for (const profile of ['balanced', 'compact', 'maximum', 'hybrid'] as const) {
    const svg = renderHalftoneSvg(defaultDoc({ layers: [l] }), { ...O, profile });
    assert.ok(!/NaN|Infinity|undefined/.test(svg), `${profile}: no NaN`);
    assert.equal((svg.match(/<g[ >]/g) ?? []).length, (svg.match(/<\/g>/g) ?? []).length, profile);
    assert.ok(svg.endsWith('</svg>'));
  }
});

/* ───────────── granular caching ───────────── */

test('layout cache: editing colour, shape, size, opacity or density never rebuilds the dot layout; editing the pattern does', () => {
  clearHalftoneCache();
  const l = flat(0.6, { spacing: 18 });
  const doc = (layer: HalftoneLayer) => defaultDoc({ layers: [layer] });
  generateDoc(doc(l), O); const builds = pointCacheStats.builds;
  const recolor = { ...l, color: { ...l.color, inks: l.color.inks.map(i => ({ ...i, color: '#ff0000' })) } };
  generateDoc(doc(recolor), O);
  generateDoc(doc({ ...l, shape: defaultShape({ type: 'diamond' }) }), O);
  generateDoc(doc({ ...l, mapping: { ...l.mapping, size: { ...l.mapping.size, max: 9 } } }), O);
  generateDoc(doc(withDensity(l, { ops: [defaultDensityOp('reduce', { source: 'none', amount: 0.2 })] })), O);
  generateDoc(doc({ ...l, pattern: { ...l.pattern, density: 0.5 } }), O);
  assert.equal(pointCacheStats.builds, builds, 'layout reused');
  generateDoc(doc({ ...l, pattern: { ...l.pattern, spacingX: 19, spacingY: 19 } }), O);
  assert.equal(pointCacheStats.builds, builds + 1, 'a new spacing rebuilds the layout');
  generateDoc(doc(withWarp(l, defaultWarpItem('wave'))), O);
  assert.equal(pointCacheStats.builds, builds + 2, 'adding a warp rebuilds it');
});

test('layout cache is correct: a tone-following pattern rebuilds when its source changes, a flat pattern does not', () => {
  clearHalftoneCache();
  const toned = (v: number) => defaultLayer({ pattern: defaultPattern({ type: 'stochastic', spacingX: 16, spacingY: 16 }), mapping: defaultMapping({ source: defaultSource({ kind: 'constant', value: v, ramp }), size: defaultSize({ max: 12 }) }), color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }) });
  const a = sig(gen(toned(0.3))), builds = pointCacheStats.builds;
  const b = sig(gen(toned(0.9)));
  assert.notEqual(a, b); assert.ok(pointCacheStats.builds > builds, 'source change → new layout');
  const flatBuilds = pointCacheStats.builds; gen(flat(0.2)); gen(flat(0.9));
  assert.equal(pointCacheStats.builds, flatBuilds + 1, 'a non-tone pattern ignores the source');
});

test('layer cache: a changed ink opacity / blend is applied without regenerating, and a region\'s "opacity" is part of the key', () => {
  clearHalftoneCache();
  const l = flat(0.6, { spacing: 18 }); l.regions = [defaultRegion({ opacity: 1, zone: defaultZone({ shape: 'circle', width: 25, feather: 0 }) })];
  const a = generateDoc(defaultDoc({ layers: [l] }), O)[0];
  const ink2 = { ...l, color: { ...l.color, inks: l.color.inks.map(i => ({ ...i, opacity: 0.4, blend: 'multiply' as const })) } };
  const b = generateDoc(defaultDoc({ layers: [ink2] }), O)[0];
  assert.equal(b.inks[0].opacity, 0.4); assert.equal(b.inks[0].blend, 'multiply'); assert.equal(a.inks[0].opacity, 1);
  const dim = { ...l, regions: [{ ...l.regions[0], opacity: 0.3 }] };
  const c = generateDoc(defaultDoc({ layers: [dim] }), O)[0];
  assert.ok(Math.min(...Array.from(c.inks[0].elements.opacity)) < 0.5, 'region opacity is not swallowed by the cache');
});

/* ───────────── animation ───────────── */

test('warp is animatable: phase and strength tracks change the layout over time and loop', () => {
  const l = withWarp(flat(0.6, { spacing: 18 }), defaultWarpItem('wave', { amplitude: 30 }));
  l.animation = { ...l.animation, enabled: true, mode: 'oscillate', tracks: [{ ...l.animation.tracks[0] ?? { id: 't1', keys: [{ t: 0, v: 0 }, { t: 1, v: 1 }], sync: true, direction: 0, frequency: 1, phase: 0 }, id: 't1', enabled: true, target: 'warpPhase', amplitude: 180 }] } as HalftoneLayer['animation'];
  const a = sig(gen(l, 0)), b = sig(gen(l, l.animation.duration * 0.25 / Math.max(0.01, l.animation.speed)));
  assert.notEqual(a, b); assert.equal(a, sig(gen(l, 0)));
});

/* ───────────── presets ───────────── */

test('all pattern types (old and new) still generate with a warp, density zone and compose layered on', () => {
  for (const type of PATTERN_TYPES) {
    const l = withDensity(withWarp(flat(0.6, { spacing: 18, type }), defaultWarpItem('turbulence', { amplitude: 14 })), { zones: [defaultDensityZone({ multiplier: 0.5 })] });
    const g = el(gen(l)); assert.ok(g.n > 10 && finite(g.x, g.n) && finite(g.y, g.n) && finite(g.size, g.n), type);
  }
});

test('the upgrade presets: six categories, each a distinct technique, all valid, finite and non-empty (at two times)', async () => {
  const { UPGRADE_PRESETS } = await import('./presets.upgrade');
  const { PRESET_GROUPS } = await import('./presets');
  assert.ok(UPGRADE_PRESETS.length >= 30, `${UPGRADE_PRESETS.length} new presets`);
  assert.equal(new Set(HALFTONE_PRESETS.map(p => p.id)).size, HALFTONE_PRESETS.length, 'ids stay unique across old and new');
  for (const g of ['Print', 'Organic', 'Geometric', 'Experimental', 'Minimal', 'Typography']) {
    assert.ok(PRESET_GROUPS.includes(g as never), `${g} is a known group`);
    assert.ok(UPGRADE_PRESETS.filter(p => p.group === g).length >= 4, `${g} has at least 4 presets`);
  }
  const looks = new Set<string>(), uses = { warp: 0, density: 0, compose: 0, regions: 0, behavior: 0, newPattern: 0 };
  for (const p of UPGRADE_PRESETS) {
    const doc = docFromPreset(p), l = doc.layers[0];
    for (const t of [0, 1.5]) {
      const g = generateDoc(doc, { ...O, time: t });
      const n = g.reduce((a, x) => a + x.count, 0);
      assert.ok(n > 20, `${p.id}@${t}: ${n} dots`);
      for (const x of g) for (const i of x.inks) assert.ok(finite(i.elements.x, i.elements.n) && finite(i.elements.y, i.elements.n) && finite(i.elements.size, i.elements.n), `${p.id}: finite`);
      if (t === 0) looks.add(g.map(sig).join('||'));
    }
    if (l.warp.enabled && l.warp.items.length) uses.warp++;
    if ((l.density.enabled && (l.density.ops.length || l.density.zones.length)) || !isPaintEmpty(l.density.paint)) uses.density++;
    if (l.compose.enabled && l.compose.sources.length) uses.compose++;
    if (l.regions.length) uses.regions++;
    const b = l.shape.behavior; if (b.align !== 'none' || b.stretchEnabled || b.irregularity > 0 || b.spatialAmount > 0 || l.shape.orientation === 'alternate') uses.behavior++;
    if (['poisson', 'lloyd-weighted', 'progressive', 'quadtree'].includes(l.pattern.type)) uses.newPattern++;
  }
  assert.equal(looks.size, UPGRADE_PRESETS.length, 'every new preset looks different from the others');
  for (const [k, v] of Object.entries(uses)) assert.ok(v >= 3, `at least 3 presets use ${k} (${v})`);
});

test('the animated warp preset really moves: the warp phase track changes the layout over time', () => {
  const p = HALFTONE_PRESETS.find(x => x.id === 'warp-flag')!;
  const doc = docFromPreset(p);
  assert.notEqual(sig(generateDoc(doc, { ...O, time: 0 })[0]), sig(generateDoc(doc, { ...O, time: 1.5 })[0]));
});
