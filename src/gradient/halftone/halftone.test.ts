import test from 'node:test';
import assert from 'node:assert/strict';
import { PATTERN_TYPES, SHAPE_TYPES, cloneDoc, defaultColor, defaultDeform, defaultDoc, defaultField, defaultInk, defaultLayer, defaultMapping, defaultPattern, defaultRoute, defaultShape, defaultSize, defaultSource, defaultTone, defaultTrack, defaultAnim, defaultMorph, inksForMode, normalizeDoc, normalizeLayer } from './defaults';
import { clearHalftoneCache, generateDoc, generateLayer, mapTone, type LayerGeometry } from './generate';
import { curve, evalCurve } from './math';
import { halftoneUsesPointer, halftoneSvgFile, newHalftoneLayer, usesHalftone } from './bridge';
import { HALFTONE_PRESETS, docFromPreset, exportDocJson, fromLegacyConfig, importHalftoneJson, randomizeLayer } from './presets';
import { renderHalftoneSvg } from './render';
import { htReadout, selectedHalftoneLayer } from './handles';
import { COLOR_MODES, FIELD_TYPES, type HalftoneLayer, type PatternType } from './types';
import { cloneLayer, newProject, normalizeProject } from '../engine/model';
import { layerCss, ordinalNames } from '../engine/css';
import { projectSvg } from '../engine/svg';
import { dragHandle, layerOverlay } from '../engine/handles';

/* Tests for the Halftone Studio engine and its integration with the gradient pipeline.
 * Run with:  npx tsx --test src/gradient/halftone/halftone.test.ts
 * Pure TypeScript — nothing here needs a DOM (the canvas renderer is covered by the geometry it consumes). */

const W = 400, H = 300;
const O = { W, H, time: 0, pointer: { x: 50, y: 50 } };
const ramp = [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }];

/** One ink, a constant source (so every cell has the same tone) on a square grid. */
const flat = (value: number, o: { max?: number; spacing?: number; overlap?: boolean; type?: PatternType } = {}): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: o.type ?? 'square', spacingX: o.spacing ?? 24, spacingY: o.spacing ?? 24, rotation: 0 }),
  mapping: defaultMapping({ source: defaultSource({ kind: 'constant', value, ramp }), size: defaultSize({ max: o.max ?? 20, allowOverlap: !!o.overlap }) }),
  color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
});
const gen = (l: HalftoneLayer, t = 0): LayerGeometry => generateLayer(l, { seed: 7 }, { ...O, time: t });
const ink0 = (g: LayerGeometry) => g.inks[0].elements;
const gradient = (over: Partial<HalftoneLayer> = {}): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: 'square', spacingX: 20, spacingY: 20, rotation: 0 }),
  mapping: defaultMapping({ source: defaultSource({ kind: 'linear', ax: 0, ay: 0, bx: 100, by: 0, ramp }), size: defaultSize({ max: 20 }) }),
  color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
  ...over,
});
const sum = (a: ArrayLike<number>, n: number) => { let t = 0; for (let i = 0; i < n; i++) t += a[i] * (1 + (i % 7) * 0.13); return t.toFixed(3); };
/** A fingerprint of everything an ink drew: count, first positions/sizes, and a checksum over the whole arrays. */
const sig = (g: LayerGeometry) => g.inks.map(i => { const e = i.elements; return `${e.n}:${Array.from(e.x.subarray(0, 24)).map(v => v.toFixed(2)).join(',')}:${Array.from(e.size.subarray(0, 24)).map(v => v.toFixed(2)).join(',')}:${sum(e.x, e.n)}:${sum(e.y, e.n)}:${sum(e.size, e.n)}:${sum(e.rot, e.n)}:${i.dx.toFixed(2)},${i.dy.toFixed(2)}`; }).join('|');
/** Same object with every generated `id` removed (ids are deliberately unique per call). */
const noIds = <T,>(v: T): T => JSON.parse(JSON.stringify(v, (k, x) => (k === 'id' ? undefined : x)));
const finite = (a: ArrayLike<number>, n: number) => { for (let i = 0; i < n; i++) if (!Number.isFinite(a[i])) return false; return true; };

/* ───────────── dot size is geometry, never opacity ───────────── */

test('dot size follows the tone as real geometry; opacity stays 1', () => {
  const sizes = [0.25, 0.5, 0.75, 1].map(v => ink0(gen(flat(v)))).map(e => { assert.ok(e.n > 0); for (let i = 0; i < e.n; i++) assert.equal(e.opacity[i], 1); return e.size[0]; });
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] > sizes[i - 1], `size must grow with tone: ${sizes}`);
  assert.equal(ink0(gen(flat(0))).n, 0, 'a zero-tone cell makes no dot (it is not a transparent dot)');
});

test('area-preserving mapping: diameter ∝ √tone', () => {
  const max = 20;
  for (const v of [0.25, 0.5, 0.75, 1]) {
    const d = ink0(gen(flat(v, { max }))).size[0];
    assert.ok(Math.abs(d - max * Math.sqrt(v)) < 0.6, `tone ${v}: expected ≈${(max * Math.sqrt(v)).toFixed(2)}, got ${d.toFixed(2)}`);
  }
  const lin = flat(0.25, { max }); lin.mapping.size.areaPreserving = false;
  assert.ok(Math.abs(ink0(gen(lin)).size[0] - max * 0.25) < 0.6, 'linear mapping when area-preserving is off');
});

test('size is clamped to the pitch so dots never overlap — unless overlap is allowed', () => {
  const tight = gen(flat(1, { max: 60, spacing: 24 })), loose = gen(flat(1, { max: 60, spacing: 24, overlap: true }));
  assert.ok(Math.max(...Array.from(ink0(tight).size.subarray(0, ink0(tight).n))) <= 24.001, 'clamped to spacing');
  assert.ok(ink0(loose).size[0] > 24, 'overlap allowed ⇒ size may exceed the spacing');
});

test('max size and spacing are independent controls', () => {
  const a = gen(flat(0.5, { max: 20 })), b = gen(flat(0.5, { max: 10 }));
  assert.equal(ink0(a).n, ink0(b).n, 'changing size does not change the dot count');
  assert.deepEqual(Array.from(ink0(a).x.subarray(0, 20)), Array.from(ink0(b).x.subarray(0, 20)), 'nor the positions');
  assert.ok(ink0(a).size[0] > ink0(b).size[0]);
  const c = gen(flat(0.5, { max: 20, spacing: 12 }));
  assert.ok(ink0(c).n > ink0(a).n * 2, 'halving the spacing roughly quadruples the dots');
});

test('interactive generation stays within its preview element budget', () => {
  const layer = flat(0.6, { spacing: 2 });
  layer.advanced.maxElements = 12000;
  const doc = defaultDoc({ layers: [layer], selected: layer.id });
  clearHalftoneCache();
  const full = generateDoc(doc, { ...O, time: 0 })[0];
  const interactive = generateDoc(doc, { ...O, time: 0, interactive: true })[0];
  assert.ok(full.count > 4000, 'full render uses more than the interaction budget');
  assert.ok(interactive.count <= 4000, `interactive render produced ${interactive.count} elements`);
});

/* ───────────── patterns ───────────── */

test('all 42 pattern types produce finite, mostly in-bounds geometry', () => {
  assert.equal(PATTERN_TYPES.length, 42);
  for (const type of PATTERN_TYPES) {
    const g = gen(flat(0.6, { type, spacing: 16, max: 14 }));
    const e = ink0(g);
    assert.ok(e.n > 20, `${type}: expected dots, got ${e.n}`);
    assert.ok(finite(e.x, e.n) && finite(e.y, e.n) && finite(e.size, e.n) && finite(e.rot, e.n), `${type}: non-finite values`);
    let inside = 0;
    for (let i = 0; i < e.n; i++) if (e.x[i] >= -40 && e.x[i] <= W + 40 && e.y[i] >= -40 && e.y[i] <= H + 40) inside++;
    assert.ok(inside / e.n > 0.9, `${type}: ${(100 - (inside / e.n) * 100).toFixed(0)}% of dots are off-canvas`);
    assert.ok(e.n <= 60000, `${type}: stays within the element budget`);
  }
});

test('different patterns really lay dots out differently', () => {
  const seen = new Set<string>();
  for (const type of PATTERN_TYPES) seen.add(sig(gen(flat(0.6, { type, spacing: 16, max: 14 }))));
  assert.ok(seen.size >= 34, `only ${seen.size} distinct layouts out of 42 types`);
});

test('seeded randomness is reproducible and the seed changes the result', () => {
  const l = flat(0.6, { type: 'stochastic', spacing: 14 });
  assert.equal(sig(gen(l)), sig(gen(l)));
  const m = { ...l, seed: l.seed + 1, pattern: { ...l.pattern, seed: l.pattern.seed + 1 } };
  assert.notEqual(sig(gen(l)), sig(gen(m)));
});

test('density removes a stable subset (lower density ⊂ higher density)', () => {
  const full = flat(0.6), half = flat(0.6); half.pattern.density = 0.5;
  const a = ink0(gen(full)), b = ink0(gen(half));
  assert.ok(b.n < a.n && b.n > a.n * 0.3);
  const key = (x: number, y: number) => `${x.toFixed(1)},${y.toFixed(1)}`;
  const all = new Set<string>(); for (let i = 0; i < a.n; i++) all.add(key(a.x[i], a.y[i]));
  for (let i = 0; i < b.n; i++) assert.ok(all.has(key(b.x[i], b.y[i])), 'thinned dot must sit on the full grid');
});

test('rotation / skew / stagger move the lattice', () => {
  const base = sig(gen(flat(0.6)));
  const rot = flat(0.6); rot.pattern.rotation = 30;
  assert.notEqual(sig(gen(rot)), base);
  const stag = flat(0.6, { type: 'staggered' }); stag.pattern.stagger = 0.2;
  assert.notEqual(sig(gen(stag)), sig(gen(flat(0.6, { type: 'staggered' }))));
});

/* ───────────── tonal mapping ───────────── */

test('mapTone: identity, monotonic, invert, threshold, quantize, clamp', () => {
  const T = defaultTone();
  for (const v of [0, 0.3, 0.7, 1]) assert.ok(Math.abs(mapTone(v, T) - v) < 1e-6);
  let prev = -1; for (let i = 0; i <= 20; i++) { const v = mapTone(i / 20, defaultTone({ contrast: 0.4, gamma: 1.4 })); assert.ok(v >= prev - 1e-9); prev = v; }
  assert.ok(Math.abs(mapTone(0.2, defaultTone({ invert: true })) - 0.8) < 1e-6);
  assert.equal(mapTone(0.2, defaultTone({ thresholdOn: true, threshold: 0.5, thresholdSoft: 0.01 })), 0);
  assert.equal(mapTone(0.8, defaultTone({ thresholdOn: true, threshold: 0.5, thresholdSoft: 0.01 })), 1);
  const q = new Set<number>(); for (let i = 0; i <= 50; i++) q.add(+mapTone(i / 50, defaultTone({ quantize: 4 })).toFixed(4));
  assert.equal(q.size, 4, 'four levels');
  assert.equal(mapTone(1, defaultTone({ clampMax: 0.6 })), 0.6);
  assert.ok(mapTone(0.5, defaultTone({ brightness: 0.2 })) > 0.5);
});

test('Bézier tone curve is honoured by the pipeline and by the generator', () => {
  const c = curve({ kind: 'bezier', x1: 0.9, y1: 0, x2: 1, y2: 0.1 });
  assert.ok(evalCurve(c, 0.5) < 0.3, 'a slow-start curve darkens the mid-tones');
  assert.ok(mapTone(0.5, defaultTone({ curve: c })) < 0.3);
  const plain = flat(0.5), curved = flat(0.5); curved.mapping.tone.curve = c;
  assert.ok(ink0(gen(curved)).size[0] < ink0(gen(plain)).size[0]);
  const hard = flat(0.9); hard.mapping.tone.thresholdOn = true; hard.mapping.tone.threshold = 0.95; hard.mapping.tone.thresholdSoft = 0.01;
  assert.equal(ink0(gen(hard)).n, 0, 'threshold above the tone removes the dots');
});

test('all 16 size modes generate finite sizes', () => {
  const modes = ['tone', 'uniform', 'random', 'gradient', 'linear', 'reverse-linear', 'radial', 'angular', 'spiral', 'wave', 'noise', 'contrast', 'mask', 'distance', 'vector', 'manual'] as const;
  for (const mode of modes) {
    const l = gradient(); l.mapping.size.mode = mode;
    const e = ink0(gen(l));
    assert.ok(finite(e.size, e.n), `${mode}: non-finite size`);
    assert.ok(e.n >= 0);
  }
});

/* ───────────── shapes, morphing, deformation ───────────── */

test('shape library: every shape draws, and shapes differ', () => {
  assert.ok(SHAPE_TYPES.length >= 30, `expected a large shape library, got ${SHAPE_TYPES.length}`);
  for (const type of SHAPE_TYPES) {
    const l = flat(0.7); l.shape = defaultShape({ type });
    const g = gen(l);
    assert.ok(ink0(g).n > 0, `${type}: produced no elements`);
    assert.ok(g.inks[0].shapes.includes(type), `${type}: the ink should use this shape`);
  }
});

test('morph changes geometry data without touching the layout', () => {
  const a = flat(0.7), b = flat(0.7); b.shape.morph = defaultMorph({ enabled: true, target: 'square', amount: 0.8 });
  const ga = gen(a), gb = gen(b);
  assert.equal(ink0(ga).n, ink0(gb).n);
  assert.equal(ink0(ga).morph[0], 0);
  assert.ok(ink0(gb).morph[0] > 0.3, 'morph amount is carried per element');
});

test('deformation items alter per-element deformation', () => {
  const a = flat(0.7), b = flat(0.7); b.shape.deform = [defaultDeform('squeeze', { amount: 0.6 }), defaultDeform('wave', { amount: 0.5 })];
  assert.notEqual(Array.from(ink0(gen(a)).def.subarray(0, 10)).join(), Array.from(ink0(gen(b)).def.subarray(0, 10)).join());
});

/* ───────────── fields & modulation ───────────── */

test('fields change dot sizes where they apply, and disabled fields do nothing', () => {
  const base = flat(0.6), withField = flat(0.6);
  withField.fields = [defaultField('radial', { x: 50, y: 50, radius: 30, strength: 0.9, targets: { position: 0, size: 1, spacing: 0, rotation: 0, shape: 0, opacity: 0, color: 0, density: 0, distortion: 0, deformation: 0 } })];
  assert.notEqual(sig(gen(base)), sig(gen(withField)));
  const off = flat(0.6); off.fields = [{ ...withField.fields[0], enabled: false }];
  assert.equal(sig(gen(base)), sig(gen(off)));
});

test('all field types evaluate to finite geometry', () => {
  assert.equal(FIELD_TYPES.length, 13);
  for (const { id: type } of FIELD_TYPES) {
    const l = flat(0.6); l.fields = [defaultField(type)];
    const e = ink0(gen(l));
    assert.ok(e.n > 0 && finite(e.size, e.n) && finite(e.x, e.n), `field ${type}`);
  }
});

test('modulation and routes steer geometry', () => {
  const base = flat(0.6), m = flat(0.6);
  m.mapping.routes = [defaultRoute({ source: 'noise', target: 'size', amount: 0.8 })];
  assert.notEqual(sig(gen(base)), sig(gen(m)));
  assert.ok(halftoneUsesPointer(defaultDoc({ layers: [{ ...m, mapping: { ...m.mapping, routes: [defaultRoute({ source: 'pointer', target: 'size' })] } }] })));
  assert.ok(!halftoneUsesPointer(defaultDoc({ layers: [m] })));
});

test('pointer interaction styles alter geometry and activate live pointer tracking', () => {
  const plain = flat(0.7), interactive = flat(0.7);
  interactive.pointerEffect = { style: 'repel', radius: 400, strength: 1 };
  interactive.advanced.maxDisplace = 10;
  assert.notEqual(sig(gen(plain)), sig(gen(interactive)));
  assert.ok(halftoneUsesPointer(defaultDoc({ layers: [interactive] })));
});

test('an external mesh raster supplies halftone dot colours', () => {
  const layer = flat(0.7);
  const raster = { w: 1, h: 1, data: new Uint8ClampedArray([220, 40, 80, 255]) };
  const geometry = generateLayer(layer, { seed: 7 }, { ...O, sourceRaster: raster, sourceKey: 'mesh:test' });
  assert.ok(geometry.inks[0].elements.rgb);
  assert.deepEqual(Array.from(geometry.inks[0].elements.rgb!.subarray(0, 3)), [220, 40, 80]);
});

/* ───────────── multi-ink colour & print effects ───────────── */

test('CMYK has four independent inks at the classic screen angles', () => {
  const l = flat(0.6); l.color = defaultColor({ mode: 'cmyk', printMode: 'print', inks: inksForMode('cmyk', [], 'print') });
  l.mapping.source = defaultSource({ kind: 'noise', scale: 200, ramp: [{ pos: 0, color: '#00aeef' }, { pos: 0.5, color: '#ec008c' }, { pos: 1, color: '#fff200' }] });
  const g = gen(l);
  assert.equal(g.inks.length, 4);
  assert.deepEqual(l.color.inks.map(i => i.angle), [15, 75, 0, 45]);
  const off = cloneDoc(defaultDoc({ layers: [l] })); off.layers[0].color.inks[0].enabled = false;
  assert.equal(gen(off.layers[0]).inks.length, 3, 'disabling an ink removes it and leaves the others');
});

test('registration, misalignment and print-mode effects shift inks', () => {
  const l = flat(0.6); l.color = defaultColor({ mode: 'cmyk', printMode: 'print', inks: inksForMode('cmyk', [], 'print'), misalign: 2 });
  const g = gen(l);
  const offsets = new Set(g.inks.map(i => `${i.dx.toFixed(2)},${i.dy.toFixed(2)}`));
  assert.ok(offsets.size > 1, 'inks are offset from each other');
  const reg = flat(0.6); reg.color.inks[0].regX = 5; reg.color.inks[0].regY = -3;
  const gr = gen(reg);
  assert.ok(Math.abs(gr.inks[0].dx - 5) < 1e-6 && Math.abs(gr.inks[0].dy + 3) < 1e-6, 'registration is applied per ink');
  assert.equal(gen(flat(0.6)).printMode, 'artistic');
  assert.equal(gen({ ...flat(0.6), color: defaultColor({ printMode: 'print', inks: [defaultInk({ channel: 'luma' })] }) }).printMode, 'print');
});

test('every colour mode yields at least one ink', () => {
  assert.equal(COLOR_MODES.length, 10);
  for (const { id: mode } of COLOR_MODES) {
    const inks = inksForMode(mode, ['#111111', '#e11d48', '#f59e0b', '#14b8a6'], 'artistic');
    assert.ok(inks.length >= 1, mode);
    const l = flat(0.6); l.color = defaultColor({ mode, inks });
    assert.ok(gen(l).inks.length >= 1, `${mode} renders`);
  }
});

/* ───────────── animation determinism ───────────── */

test('time is deterministic: same time ⇒ same geometry, different time ⇒ different geometry', () => {
  const l = flat(0.6);
  l.animation = defaultAnim({ enabled: true, mode: 'continuous', duration: 4, tracks: [defaultTrack({ target: 'rotation', amplitude: 30 }), defaultTrack({ target: 'size', amplitude: 0.4 })] });
  assert.equal(sig(gen(l, 1.25)), sig(gen(l, 1.25)));
  assert.notEqual(sig(gen(l, 0)), sig(gen(l, 1.25)));
  const still = flat(0.6);
  assert.equal(sig(gen(still, 0)), sig(gen(still, 3.7)), 'static layers ignore time');
});

test('every animation mode runs and stays finite', () => {
  for (const mode of ['continuous', 'oscillate', 'ping-pong', 'loop', 'drift', 'random', 'directional', 'wave', 'keyframes'] as const) {
    const l = flat(0.6); l.animation = defaultAnim({ enabled: true, mode, tracks: [defaultTrack({ target: 'size', amplitude: 0.3 }), defaultTrack({ target: 'rotation', amplitude: 20 })] });
    for (const t of [0, 0.7, 3.1]) { const e = ink0(gen(l, t)); assert.ok(finite(e.size, e.n) && finite(e.x, e.n), `${mode} @${t}`); }
  }
});

/* ───────────── documents: validation, presets, JSON ───────────── */

test('normalizeDoc repairs garbage and old documents', () => {
  for (const raw of [undefined, null, 42, 'x', [], {}, { layers: 'no' }, { layers: [null, 3, {}] }, { layers: [{ pattern: { type: 'nope', spacingX: -5 }, mapping: { size: { max: 'big' } }, shape: { type: 'zzz' } }] }]) {
    const d = normalizeDoc(raw);
    assert.ok(d.layers.length >= 1, 'always at least one layer');
    assert.ok(d.layers.some(l => l.id === d.selected), 'selected layer exists');
    for (const l of d.layers) {
      assert.ok(PATTERN_TYPES.includes(l.pattern.type));
      assert.ok(l.pattern.spacingX >= 1, 'spacing is clamped to a sane minimum');
      assert.ok(Number.isFinite(l.mapping.size.max));
      assert.ok(SHAPE_TYPES.includes(l.shape.type));
      assert.ok(l.color.inks.length >= 1);
      assert.ok(gen(l).count >= 0, 'and it renders');
    }
  }
  const linked = normalizeDoc({ sourceLayerId: 'mesh-id', layers: [{ pointerEffect: { style: 'swirl', radius: -10, strength: 3 } }] });
  assert.equal(linked.sourceLayerId, 'mesh-id');
  assert.deepEqual(linked.layers[0].pointerEffect, { style: 'swirl', radius: 16, strength: 1 });
  const trail = normalizeDoc({ layers: [{ pointerEffect: { style: 'trailfx' } }] });
  assert.equal(trail.layers[0].pointerEffect.style, 'trailfx');
});

test('TrailFX halftone interaction follows the supplied path instead of a circular pointer field', () => {
  const layer = flat(0.7);
  layer.pointerEffect = { style: 'trailfx', radius: 90, strength: 0.8 };
  const still = generateLayer(layer, { seed: 7 }, O);
  const followed = generateLayer(layer, { seed: 7 }, {
    ...O,
    trailPath: [{ x: 80, y: 150, age: 0.1 }, { x: 320, y: 150, age: 0.1 }],
    trailKey: 1,
  });
  assert.notEqual(sig(followed), sig(still));
  assert.ok(finite(ink0(followed).x, ink0(followed).n) && finite(ink0(followed).size, ink0(followed).n));
});

test('normalizeDoc is idempotent and survives a JSON round-trip', () => {
  const d = defaultDoc();
  assert.deepEqual(normalizeDoc(normalizeDoc(d)), normalizeDoc(d));
  const again = normalizeDoc(JSON.parse(JSON.stringify(d)));
  assert.deepEqual(again, normalizeDoc(d));
  assert.equal(sig(gen(again.layers[0])), sig(gen(d.layers[0])));
  assert.equal(normalizeLayer({}).pattern.type, 'square');
});

test('about 50 presets; every one normalises, renders non-empty, and is unique', () => {
  assert.ok(HALFTONE_PRESETS.length >= 40, `expected ~40+ presets, got ${HALFTONE_PRESETS.length}`);
  const ids = new Set(HALFTONE_PRESETS.map(p => p.id));
  assert.equal(ids.size, HALFTONE_PRESETS.length, 'preset ids are unique');
  const looks = new Set<string>();
  for (const p of HALFTONE_PRESETS) {
    const doc = docFromPreset(p);
    assert.deepEqual(normalizeDoc(doc).layers.map(l => l.id), doc.layers.map(l => l.id), `${p.id}: already normalised`);
    const geoms = generateDoc(doc, O);
    assert.ok(geoms.reduce((n, g) => n + g.count, 0) > 30, `${p.id}: renders dots`);
    for (const g of geoms) for (const i of g.inks) assert.ok(finite(i.elements.size, i.elements.n) && finite(i.elements.x, i.elements.n), `${p.id}: finite`);
    looks.add(geoms.map(sig).join('||'));
  }
  assert.ok(looks.size >= HALFTONE_PRESETS.length * 0.9, `presets should look different (${looks.size} distinct of ${HALFTONE_PRESETS.length})`);
});

test('preset JSON export → import round trip; garbage is rejected', () => {
  const doc = docFromPreset(HALFTONE_PRESETS[0]);
  const back = importHalftoneJson(exportDocJson(doc, 'Mine'));
  assert.ok(back?.doc);
  assert.equal(back!.name, 'Mine');
  assert.equal(sig(gen(back!.doc!.layers[0])), sig(gen(doc.layers[0])));
  assert.equal(importHalftoneJson('not json'), null);
  assert.equal(importHalftoneJson('{"kind":"other"}'), null);
});

test('randomize is seeded and always valid', () => {
  for (let s = 1; s <= 12; s++) {
    const l = randomizeLayer(s);
    assert.deepEqual(noIds(randomizeLayer(s)), noIds(randomizeLayer(s)), 'same seed ⇒ same layer');
    const n = normalizeLayer(l);
    assert.ok(finite(ink0(gen(n)).size, ink0(gen(n)).n));
  }
  assert.notDeepEqual(noIds(randomizeLayer(1)), noIds(randomizeLayer(2)));
});

test('the old Halftone builder settings map onto the new engine', () => {
  const part = fromLegacyConfig({ spacing: 20, dotSize: 10, angle: 30, density: 80, channelSeparation: 40, palette: ['#172554', '#e11d48', '#f8fafc'], contrast: 90 });
  const d = normalizeDoc({ layers: [part] });
  assert.equal(d.layers[0].pattern.spacingX, 20);
  assert.equal(d.layers[0].pattern.rotation, 30);
  assert.ok(d.layers[0].color.inks.length >= 2, 'channel separation becomes extra screens');
  assert.ok(gen(d.layers[0]).count > 0);
});

/* ───────────── layers ───────────── */

test('hidden layers are skipped, solo isolates a layer, caches do not leak between edits', () => {
  clearHalftoneCache();
  const a = flat(0.6), b = flat(0.4); b.id = 'second';
  const doc = defaultDoc({ layers: [a, b], selected: a.id });
  assert.equal(generateDoc(doc, O).length, 2);
  b.visible = false; assert.equal(generateDoc(doc, O).length, 1);
  b.visible = true; a.solo = true; assert.equal(generateDoc(doc, O).length, 1);
  assert.equal(generateDoc(doc, O)[0].id, a.id);
  a.solo = false;
  const before = generateDoc(doc, O)[1].count;
  b.pattern.spacingX = b.pattern.spacingY = 12;
  assert.ok(generateDoc(doc, O)[1].count > before, 'editing a layer regenerates it');
  const op = generateDoc(doc, O)[0].opacity; a.opacity = 0.4;
  assert.equal(generateDoc(doc, O)[0].opacity, 0.4); assert.equal(op, 1);
});

/* ───────────── SVG output ───────────── */

test('SVG export is well-formed, geometry-driven, and honours paper / transparency', () => {
  const doc = docFromPreset(HALFTONE_PRESETS.find(p => p.id === 'cmyk-poster') ?? HALFTONE_PRESETS[0]);
  const svg = renderHalftoneSvg(doc, { ...O, maxElements: 200000 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.endsWith('</svg>'));
  assert.ok(!/NaN|undefined|Infinity/.test(svg), 'no NaN / undefined / Infinity');
  for (const tag of ['g', 'defs']) assert.equal((svg.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length, (svg.match(new RegExp(`</${tag}>`, 'g')) ?? []).length, `<${tag}> balanced`);
  assert.ok(svg.length > 2000);
  const plain = flat(0.6);
  const withPaper = renderHalftoneSvg(defaultDoc({ layers: [plain], paper: { enabled: true, color: '#abcdef' } }), { ...O, maxElements: 1e5 });
  const transparent = renderHalftoneSvg(defaultDoc({ layers: [plain], paper: { enabled: true, color: '#abcdef' } }), { ...O, maxElements: 1e5, transparent: true });
  assert.ok(withPaper.includes('#abcdef') && !transparent.includes('#abcdef'));
  assert.equal(halftoneSvgFile(defaultDoc({ layers: [plain] }), { w: W, h: H }, true).includes('#f7f4ec'), false);
});

test('SVG element cap truncates cleanly instead of producing a huge file', () => {
  const l = flat(0.8, { spacing: 4, max: 4 });
  const doc = defaultDoc({ layers: [l] });
  const small = renderHalftoneSvg(doc, { ...O, maxElements: 500 }), big = renderHalftoneSvg(doc, { ...O, maxElements: 200000 });
  assert.ok(small.length < big.length / 4);
  assert.ok(small.endsWith('</svg>'));
});

/* ───────────── integration with GradientLayer / GradientProject ───────────── */

test('a halftone layer lives on a normal GradientLayer and survives project normalisation', () => {
  const layer = newHalftoneLayer(docFromPreset(HALFTONE_PRESETS[3]), 'Dots');
  assert.ok(usesHalftone(layer));
  assert.ok(!usesHalftone({ ...layer, halftone: undefined }));
  const project = newProject(); project.layers.unshift(layer);
  const round = normalizeProject(JSON.parse(JSON.stringify(project)));
  const back = round.layers.find(l => l.id === layer.id)!;
  assert.ok(back && usesHalftone(back));
  assert.equal(back.halftone!.layers.length, layer.halftone!.layers.length);
  assert.equal(back.name, 'Dots');
  assert.ok(round.layers.length === project.layers.length, 'existing layers untouched');
  assert.ok(round.layers.filter(l => !l.halftone).every(l => !usesHalftone(l)), 'ordinary gradients are not halftones');
});

test('normalizeProject tolerates a corrupted halftone block', () => {
  const project = newProject(); const layer = newHalftoneLayer(); project.layers.unshift(layer);
  const raw = JSON.parse(JSON.stringify(project)); raw.layers[0].halftone = { layers: 'bad', paper: 5 };
  const round = normalizeProject(raw);
  assert.ok(round.layers.length >= 1);
  const l = round.layers[0];
  assert.ok(!l.halftone || l.halftone.layers.length >= 1);
});

test('duplicating a layer gives the halftone sub-layers fresh ids', () => {
  const doc = defaultDoc({ layers: [flat(0.5), { ...flat(0.4), id: 'b' }] });
  const layer = newHalftoneLayer(doc);
  const copy = cloneLayer(layer);
  assert.notEqual(copy.id, layer.id);
  const ids = new Set([...layer.halftone!.layers, ...copy.halftone!.layers].map(l => l.id));
  assert.equal(ids.size, 4, 'no shared ids');
  assert.ok(copy.halftone!.layers.some(l => l.id === copy.halftone!.selected));
  assert.equal(cloneLayer(layer, true).halftone!.layers[0].id, layer.halftone!.layers[0].id, 'keepId keeps them');
});

test('CSS export: live preview skips the baked image, export bakes a still-frame SVG', () => {
  const layer = newHalftoneLayer(docFromPreset(HALFTONE_PRESETS[0]));
  const project = newProject({ layers: [layer] });
  const names = ordinalNames(project);
  const live = layerCss(layer, project, { rootSel: '.g', names, live: true });
  const baked = layerCss(layer, project, { rootSel: '.g', names });
  assert.ok(!live.includes('data:image/svg+xml'), 'live: no heavy data URI');
  assert.match(baked, /data:image\/svg\+xml/);
  assert.ok(!/NaN|undefined/.test(baked));
});

test('project SVG export carries real halftone geometry', () => {
  const layer = newHalftoneLayer(docFromPreset(HALFTONE_PRESETS[0]));
  const project = newProject({ layers: [layer] });
  const svg = projectSvg(project);
  assert.ok(svg.includes('data-ink'), 'inline halftone geometry');
  assert.ok(!/NaN|undefined|Infinity/.test(svg));
  assert.ok(svg.length > 3000);
});

/* ───────────── interactive canvas handles edit real settings ───────────── */

test('halftone handles appear on the overlay, read out, and drag real settings', () => {
  const doc = defaultDoc({ layers: [flat(0.5)] });
  const sub = doc.layers[0]; sub.fields = [defaultField('radial', { x: 30, y: 40, radius: 20 })]; sub.mapping.source = defaultSource({ kind: 'linear', ax: 10, ay: 10, bx: 90, by: 90, ramp });
  const layer = newHalftoneLayer(doc); const canvas = { w: 1200, h: 800 };
  const ov = layerOverlay(layer, canvas, 'gradient', null);
  const hts = ov.handles.filter(h => h.kind === 'ht');
  const keys = hts.map(h => h.stopId);
  for (const k of ['origin', 'src-a', 'src-b']) assert.ok(keys.includes(k), `handle ${k}`);
  assert.ok(keys.some(k => k?.startsWith('field:')) && keys.some(k => k?.startsWith('field-r:')), 'field handles');

  const origin = hts.find(h => h.stopId === 'origin')!;
  const moved = dragHandle({ start: layer, handle: origin, pointer: { x: origin.x + 120, y: origin.y + 80 }, startPointer: { x: origin.x, y: origin.y }, canvas, shift: true });
  const m = selectedHalftoneLayer(moved.halftone!)!;
  assert.ok(Math.abs(m.pattern.originX - 60) < 0.2 && Math.abs(m.pattern.originY - 60) < 0.2, `origin dragged to ${m.pattern.originX},${m.pattern.originY}`);
  assert.equal(layer.halftone!.layers[0].pattern.originX, 50, 'the start layer is never mutated');
  assert.match(htReadout(moved.halftone, 'origin'), /^Origin 60\.0%/);

  const a = hts.find(h => h.stopId === 'src-a')!;
  const movedA = dragHandle({ start: layer, handle: a, pointer: { x: a.x + 60, y: a.y }, startPointer: { x: a.x, y: a.y }, canvas, shift: true });
  assert.ok(selectedHalftoneLayer(movedA.halftone!)!.mapping.source.ax > 10);

  const rad = hts.find(h => h.stopId?.startsWith('field-r:'))!;
  const grown = dragHandle({ start: layer, handle: rad, pointer: { x: rad.x + 100, y: rad.y }, startPointer: { x: rad.x, y: rad.y }, canvas, shift: true });
  assert.ok(selectedHalftoneLayer(grown.halftone!)!.fields[0].radius > 20);
});

test('locked halftone layers expose handles but refuse to be dragged', () => {
  const doc = defaultDoc({ layers: [{ ...flat(0.5), locked: true }] });
  const layer = newHalftoneLayer(doc); const canvas = { w: 1200, h: 800 };
  const origin = layerOverlay(layer, canvas, 'gradient', null).handles.find(h => h.stopId === 'origin')!;
  const next = dragHandle({ start: layer, handle: origin, pointer: { x: origin.x + 200, y: origin.y }, startPointer: { x: origin.x, y: origin.y }, canvas, shift: true });
  assert.equal(selectedHalftoneLayer(next.halftone!)!.pattern.originX, 50);
});

/* ───────────── limits ───────────── */

test('the element budget caps runaway density and flags it', () => {
  const l = flat(0.9, { spacing: 1, max: 1 }); l.advanced.maxElements = 5000;
  const g = gen(l);
  assert.ok(g.count <= 5000 + 50, `count ${g.count} within budget`);
  assert.ok(g.capped || g.warnings.length > 0, 'the cap is reported rather than silent');
});

test('draft quality renders fewer elements than full quality', () => {
  const l = flat(0.9, { spacing: 3, max: 3 }); l.advanced.maxElements = 20000;
  const full = generateLayer(l, { seed: 7 }, { ...O, draft: false }), draft = generateLayer(l, { seed: 7 }, { ...O, draft: true });
  assert.ok(draft.count <= full.count);
});
