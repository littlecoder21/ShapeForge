import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultAdvanced, defaultColor, defaultDoc, defaultInk, defaultLayer, defaultMapping, defaultPattern, defaultRoute, defaultSize, defaultSource, normalizeDoc, normalizeLayer, normalizeSource,
} from './defaults';
import { generateDoc, generateLayer, type LayerGeometry } from './generate';
import { HALFTONE_PRESETS, applyPresetToLayer, carrySubject, docFromPreset, hasFileData, layerForPreset } from './presets';
import { REFERENCE_PRESETS } from './presets.reference';
import { describeExport } from './exportReport';
import { geometryToSvg } from './render';
import { createSampler, rasterKey, registerRaster } from './sources';
import { bakedSignature, defaultProc, fileSourceSpec, getProc, legacyProc, normalizeProc, svgEdge } from './sourceProc';
import { buildMips, ensureAux, processRaster, suggestProcessing, analyzeRaster, type Plane } from './rasterProc';
import {
  describeRemovals, hasRemovals, isSvgDataUrl, prepareSvgForRaster, sanitizeSvg, sanitizeSvgDataUrl, svgFromDataUrl, svgToDataUrl, MAX_SVG_CHARS,
} from './svgSafe';
import type { HalftoneLayer, SourceProcessing, SourceSpec } from './types';

/* Tests for the unified Image + SVG halftone source: safe SVG import, the processing stack, the sampler, presets that keep the subject,
 * the new mapping channels, the export report and mixed-source compositions.
 * Run with:  npx tsx --import ./src/gradient/halftone/rawLoader.mjs --test src/gradient/halftone/source.test.ts */

const W = 400, H = 300;
const O = { W, H, time: 0, pointer: { x: 50, y: 50 } };

/* ───────────── helpers ───────────── */

type RGBA = [number, number, number, number?];
const plane = (w: number, h: number, f: (x: number, y: number) => RGBA): Plane => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y); data.set([c[0], c[1], c[2], c[3] ?? 255], (y * w + x) * 4); }
  return { w, h, data };
};
const px = (p: Plane, x: number, y: number) => Array.from(p.data.slice((y * p.w + x) * 4, (y * p.w + x) * 4 + 4));
const near = (a: number, b: number, eps = 1.5) => Math.abs(a - b) <= eps;

let uid = 0;
/** a file source whose processed raster is registered under the key the sampler will look up (no browser involved) */
const fileSpec = (base: Plane, proc: Partial<SourceProcessing> = {}, over: Partial<SourceSpec> = {}, kind: 'image' | 'svg' = 'image'): SourceSpec => {
  const spec: SourceSpec = { ...fileSourceSpec(defaultSource(), { imageData: `data:image/${kind === 'svg' ? 'svg+xml;utf8,' : 'png;base64,'}TEST${++uid}`, kind, fit: 'stretch' }), ...over };
  spec.proc = normalizeProc({ ...defaultProc(), ...proc }, defaultProc());
  registerRaster(rasterKey(spec, W, H), processRaster(base, spec.proc));
  return spec;
};
const colorAt = (spec: SourceSpec, x: number, y: number, fp = 0) => { const out = new Float32Array(4); createSampler(spec, W, H).color(x, y, out, fp); return Array.from(out); };

const layerOn = (spec: SourceSpec, over: Partial<HalftoneLayer> = {}, size = { max: 8, min: 1 }): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: 'square', spacingX: 10, spacingY: 10, rotation: 0 }),
  mapping: defaultMapping({ source: spec, size: defaultSize(size) }),
  color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
  ...over,
});
const gen = (l: HalftoneLayer): LayerGeometry => generateLayer(l, { seed: 7 }, O);
const el = (g: LayerGeometry) => g.inks[0].elements;
const allFinite = (g: LayerGeometry) => g.inks.every(i => { const e = i.elements; for (let k = 0; k < e.n; k++) if (!Number.isFinite(e.x[k]) || !Number.isFinite(e.y[k]) || !Number.isFinite(e.size[k]) || !Number.isFinite(e.rot[k])) return false; return true; });
const meanSize = (g: LayerGeometry, pred: (x: number, y: number) => boolean) => { const e = el(g); let s = 0, n = 0; for (let i = 0; i < e.n; i++) if (pred(e.x[i], e.y[i])) { s += e.size[i]; n++; } return n ? s / n : NaN; };

const hostile = `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100" onload="alert(1)">
<script>alert(2)</script><style>@import url(http://evil.test/x.css); .a{fill:url(http://evil.test/p)} .b{fill:#0f0}</style>
<defs><linearGradient id="g"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient><clipPath id="c"><rect width="50" height="50"/></clipPath></defs>
<rect x="0" y="0" width="100" height="50" fill="url(#g)" onclick="x()" clip-path="url(#c)"/>
<a xlink:href="javascript:alert(3)"><circle cx="150" cy="50" r="30" fill="#ff0000" stroke="#000"/></a>
<image href="http://evil.test/t.png" width="10" height="10"/><image href="data:image/png;base64,iVBORw0KGgo=" width="10" height="10"/>
<use href="#c"/><use href="http://evil.test/s.svg#x"/>
<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject><iframe src="x"></iframe>
<set attributeName="fill" to="red"/><animate attributeName="x" from="0" to="9"/>
<text>&xxe; hello</text></svg>`;

/* ───────────── SVG: safe import ───────────── */

test('SVG import removes scripts, handlers, external references, embedded pages and animation — and keeps the artwork', () => {
  const s = sanitizeSvg(hostile), low = s.svg.toLowerCase();
  for (const bad of ['<script', 'onload', 'onclick', 'javascript:', 'foreignobject', '<iframe', 'evil.test', '<set', '<animate', 'doctype', '<!entity', '@import', 'file:///']) assert.ok(!low.includes(bad), `${bad} must be gone`);
  assert.ok(s.svg.includes('<rect') && s.svg.includes('<circle') && s.svg.includes('linearGradient') && s.svg.includes('clip-path="url(#c)"'), 'geometry, gradients and clips stay');
  assert.ok(s.svg.includes('data:image/png;base64'), 'embedded pictures are allowed');
  assert.match(s.svg, /xlink:href="#c"/, 'same-document references are allowed');
  assert.ok(/\.b\{fill:#0f0\}/.test(s.svg), 'harmless CSS survives');
  assert.equal(s.report.removed.scripts, 1);
  assert.equal(s.report.removed.handlers, 2);
  assert.ok(s.report.removed.external >= 4 && s.report.removed.foreign >= 1 && s.report.removed.animation >= 2);
  assert.deepEqual(s.viewBox, [0, 0, 200, 100]);
  assert.ok(hasRemovals(s.report.removed) && /script/.test(describeRemovals(s.report.removed)));
  assert.ok(s.report.colors.includes('#ff0000') && s.report.hasGradient && s.report.hasMaskOrClip && s.report.hasStroke);
  assert.equal(sanitizeSvg(s.svg).svg, s.svg, 'cleaned output is a fixed point of the sanitiser');
});

test('SVG import refuses what is not an SVG, and what is too large', () => {
  assert.throws(() => sanitizeSvg('hello'), /not a valid SVG/);
  assert.throws(() => sanitizeSvg('<html><body>x</body></html>'), /not a valid SVG/);
  assert.throws(() => sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(MAX_SVG_CHARS)}</svg>`), /too large/);
});

test('stored SVG data is re-cleaned on load, even when pasted JSON carries a forged "cleaned" report', () => {
  const evil = svgToDataUrl('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>alert(1)</script><rect width="5" height="5" onclick="a()"/></svg>');
  const meta = { name: 'x', type: 'svg', width: 10, height: 10, hasAlpha: true, bytes: 1, svg: { viewBox: [0, 0, 10, 10], elements: 1, shapes: 1, groups: 0, hasText: false, hasStroke: false, hasGradient: false, hasFilter: false, hasMaskOrClip: false, hasImage: false, colors: [], removed: { scripts: 0, handlers: 0, external: 0, foreign: 0, animation: 0, other: 0 }, warnings: [] } };
  const s = normalizeSource({ kind: 'svg', imageData: evil, meta });
  assert.ok(isSvgDataUrl(s.imageData) && !/script|onclick/i.test(svgFromDataUrl(s.imageData)), 'the forged report did not skip the sanitiser');
  assert.equal(s.kind, 'svg');
  // the same through a whole document and a backdrop picture
  const doc = normalizeDoc({ ...defaultDoc(), paper: { enabled: true, color: '#ffffff', imageData: evil, imageFit: 'cover' } });
  assert.ok(!/script|onclick/i.test(svgFromDataUrl(doc.paper.imageData ?? '')));
  assert.equal(normalizeSource({ kind: 'svg', imageData: svgToDataUrl('<html>nope</html>') }).imageData, '', 'text that is not an SVG is dropped');
  assert.ok(sanitizeSvgDataUrl(evil) !== null);
});

test('SVG raster preparation: a crop is a new viewBox (the geometry stays sharp) and fills / strokes can be isolated', () => {
  const s = sanitizeSvg(hostile);
  const crop = prepareSvgForRaster(s.svg, { viewBox: [10, 5, 100, 50], width: 800, height: 400, parts: 'all' });
  assert.match(crop, /viewBox="10 5 100 50"/);
  assert.match(crop, /width="800" height="400"/);
  assert.ok(!/<style>path:not/.test(crop), 'no override when all parts are shown');
  assert.match(prepareSvgForRaster(s.svg, { viewBox: s.viewBox, width: 400, height: 200, parts: 'fill' }), /stroke:none!important/);
  assert.match(prepareSvgForRaster(s.svg, { viewBox: s.viewBox, width: 400, height: 200, parts: 'stroke' }), /fill:none!important/);
});

/* ───────────── the processing model ───────────── */

test('documents saved before the upgrade keep the legacy behaviour; new imports get the high-quality defaults', () => {
  assert.equal(getProc({}).resolution, 768);
  assert.equal(getProc({}).alpha, 'flatten');
  assert.equal(getProc({}).cellAverage, 0);
  assert.deepEqual(getProc({}), legacyProc());
  const old = normalizeSource({ kind: 'image', imageData: 'data:image/png;base64,AAAA', fit: 'cover' });
  assert.equal(old.proc, undefined, 'a saved document is not silently upgraded');
  assert.equal(bakedSignature(old), '', 'and still shares the old raster key');
  const fresh = fileSourceSpec(defaultSource(), { imageData: 'data:image/png;base64,AAAA', kind: 'image', fit: 'cover' });
  assert.equal(fresh.proc?.resolution, 2048);
  assert.equal(fresh.proc?.cellAverage, 1);
  assert.equal(fresh.proc?.alpha, 'keep');
  assert.equal(fresh.svg?.parts, 'all');
});

test('processing settings are validated and clamped; stray values never reach the engine', () => {
  const p = normalizeProc({ resolution: 99999, cellAverage: -3, rotation: 'x', exposure: 99, crop: { l: 80, r: 80, t: 0, b: 0 }, outside: 'bogus', channel: 'nope', weights: [9, 'a'], edgeMode: 'overlay' });
  assert.equal(p.resolution, 4096);
  assert.equal(p.cellAverage, 0);
  assert.equal(p.rotation, 0);
  assert.equal(p.exposure, 4);
  assert.ok(p.crop.l + p.crop.r <= 95, 'opposite crops can never meet');
  assert.equal(p.outside, 'transparent');
  assert.equal(p.channel, 'off');
  assert.deepEqual(p.weights, [2, 0.59, 0.11]);
  assert.equal(p.edgeMode, 'overlay');
  assert.equal(svgEdge({ proc: p, zoom: 1 }), 4096);
  assert.equal(svgEdge({ proc: { ...defaultProc(), resolution: 1024 }, zoom: 3 }), 4096, 'zooming into a vector re-renders it larger');
  assert.equal(svgEdge({ proc: undefined, zoom: 3 }), 768);
});

test('pixels that change the raster change its signature; sample-time settings do not', () => {
  const a = fileSpec(plane(4, 4, () => [10, 10, 10]));
  const sig = bakedSignature(a);
  assert.equal(bakedSignature({ ...a, proc: { ...a.proc!, rotation: 33, flipX: true, cellAverage: 0.4, outside: 'white', scalarFrom: 'alpha' } }), sig);
  assert.notEqual(bakedSignature({ ...a, proc: { ...a.proc!, contrast: 0.2 } }), sig);
  assert.notEqual(bakedSignature({ ...a, proc: { ...a.proc!, crop: { ...a.proc!.crop, l: 10 } } }), sig);
  assert.notEqual(bakedSignature({ ...a, svg: { parts: 'fill' } }), sig);
});

test('processing stack: invert, threshold, grayscale, channels, colour extraction', () => {
  const base = plane(4, 1, x => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [200, 200, 200]][x] as RGBA);
  const run = (p: Partial<SourceProcessing>) => processRaster(base, normalizeProc({ ...defaultProc(), ...p }), false);
  assert.deepEqual(px(run({ invert: true }), 3, 0).slice(0, 3), [55, 55, 55]);
  const th = run({ thresholdOn: true, threshold: 0.5, thresholdSoft: 0 });
  assert.deepEqual([px(th, 0, 0)[0], px(th, 1, 0)[0], px(th, 3, 0)[0]], [0, 255, 255], 'red is dark, green and light grey are bright');
  const gr = px(run({ grayscale: 1 }), 0, 0);
  assert.ok(gr[0] === gr[1] && gr[1] === gr[2]);
  const red = run({ channel: 'red' });
  assert.deepEqual([px(red, 0, 0)[0], px(red, 1, 0)[0]], [255, 0], 'red channel');
  const sat = run({ channel: 'saturation' });
  assert.ok(px(sat, 0, 0)[0] > 250 && px(sat, 3, 0)[0] < 5, 'saturated colours are bright, greys dark');
  const only = run({ extractOn: true, extractHue: 120, extractRange: 30, extractMode: 'isolate', channel: 'luma' });
  assert.ok(px(only, 1, 0)[0] > 170 && px(only, 1, 0)[0] < 195, 'the green pixel keeps its own luminance');
  assert.ok(px(only, 0, 0)[0] > 250 && px(only, 2, 0)[0] > 250, 'red and blue turn into white paper (no dots)');
  const gone = run({ extractOn: true, extractHue: 120, extractRange: 30, extractMode: 'remove', channel: 'luma' });
  assert.ok(px(gone, 1, 0)[0] > 250, 'green is removed');
  assert.ok(px(gone, 0, 0)[0] < 70, 'red keeps its luminance');
});

test('processing stack: transparency is kept, flattened onto a colour, or turned into tone', () => {
  const base = plane(2, 1, x => (x === 0 ? [255, 0, 0, 255] : [255, 0, 0, 0]));
  const keep = processRaster(base, defaultProc(), false);
  assert.equal(px(keep, 1, 0)[3], 0);
  assert.equal(keep.hasAlpha, true);
  const flat = processRaster(base, { ...defaultProc(), alpha: 'flatten', background: '#0000ff' }, false);
  assert.deepEqual(px(flat, 1, 0), [0, 0, 255, 255]);
  const tone = processRaster(base, { ...defaultProc(), alpha: 'as-tone' }, false);
  assert.deepEqual([px(tone, 0, 0)[0], px(tone, 1, 0)[0]], [0, 255], 'opaque is dark, empty is white paper');
});

test('processing stack: auto-levels stretches a flat picture, and the analyser suggests it', () => {
  const flat = plane(32, 32, x => { const v = 100 + x * 2; return [v, v, v]; });
  const stretched = processRaster(flat, { ...defaultProc(), autoLevels: 1, autoClip: 0 }, false);
  assert.ok(px(stretched, 0, 0)[0] < 15 && px(stretched, 31, 0)[0] > 240, 'the picture now spans black to white');
  const stats = analyzeRaster(processRaster(flat, defaultProc(), true));
  assert.ok(stats.p99 - stats.p1 < 0.3);
  assert.equal(suggestProcessing(stats).autoLevels, 1);
  const dark = analyzeRaster(processRaster(plane(16, 16, () => [20, 20, 20]), defaultProc(), true));
  assert.ok((suggestProcessing(dark).gamma ?? 1) > 1, 'a very dark picture is lifted');
});

test('mip pyramid averages the source under a cell, weighting by transparency', () => {
  const checker = plane(8, 8, (x, y) => ((x + y) % 2 ? [255, 255, 255] : [0, 0, 0]));
  const mips = buildMips(checker);
  assert.equal(mips[0].w, 4);
  assert.ok(near(px(mips[0], 1, 1)[0], 127.5, 1), 'a black/white checker averages to mid grey');
  // a transparent half must not darken or lighten the opaque half
  const cut = plane(4, 4, x => (x < 2 ? [200, 100, 50, 255] : [0, 0, 0, 0]));
  const m = buildMips(cut)[0];
  assert.deepEqual(px(m, 0, 0), [200, 100, 50, 255]);
  assert.equal(px(m, 1, 0)[3], 0);
  const half = buildMips(plane(4, 4, x => (x % 2 === 0 ? [200, 100, 50, 255] : [0, 0, 0, 0])))[0];
  assert.deepEqual(px(half, 0, 0).slice(0, 3), [200, 100, 50], 'colour of a half-covered cell is the colour of the covered half');
  assert.ok(near(px(half, 0, 0)[3], 127.5, 1), 'and its coverage is one half');
});

test('derived planes: edge strength peaks on an edge, shape depth grows inside the artwork', () => {
  const step = processRaster(plane(64, 32, x => (x < 32 ? [20, 20, 20] : [235, 235, 235])), defaultProc());
  const aux = ensureAux(step);
  const at = (x: number, y: number, c: number) => aux.data[(y * aux.w + x) * 4 + c] / 255;
  assert.ok(at(32, 16, 0) > 0.5 && at(8, 16, 0) < 0.05 && at(56, 16, 0) < 0.05, 'edge strength is high only at the step');
  // a transparent PNG: an opaque disc on nothing → depth is 0.5 on the outline, larger inside, smaller outside
  const disc = processRaster(plane(400, 400, (x, y) => (Math.hypot(x - 200, y - 200) < 120 ? [30, 30, 30, 255] : [0, 0, 0, 0])), defaultProc());
  const d = ensureAux(disc), depth = (x: number, y: number) => d.data[(y * d.w + x) * 4 + 2] / 255;
  assert.ok(depth(200, 200) > depth(200, 86) && depth(200, 86) > depth(200, 72), 'centre > just inside the rim > just outside');
  assert.ok(depth(200, 200) > 0.95 && depth(5, 5) < 0.05, 'deep inside is 1, far outside is 0');
  assert.ok(near(depth(200, 80) * 100, 50, 8), 'about 0.5 on the outline');
});

/* ───────────── the sampler ───────────── */

const quad = plane(2, 2, (x, y) => [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0]][y * 2 + x] as RGBA);
const big = plane(40, 40, (x, y) => [x * 6, y * 6, 128]);

test('sampler: the picture is flipped and rotated around the centre of the canvas', () => {
  const plain = fileSpec(big, {}), fx = fileSpec(big, { flipX: true }), fy = fileSpec(big, { flipY: true }), r180 = fileSpec(big, { rotation: 180 });
  for (const [x, y] of [[60, 50], [320, 90], [130, 250]]) {
    const a = colorAt(plain, W - x, y), b = colorAt(fx, x, y);
    assert.ok(near(a[0], b[0], 2) && near(a[1], b[1], 2), `flipX mirrors (${x},${y})`);
    const c = colorAt(plain, x, H - y), d = colorAt(fy, x, y);
    assert.ok(near(c[0], d[0], 2) && near(c[1], d[1], 2), `flipY mirrors (${x},${y})`);
    const e = colorAt(plain, W - x, H - y), f = colorAt(r180, x, y);
    assert.ok(near(e[0], f[0], 2) && near(e[1], f[1], 2), `180° rotation (${x},${y})`);
  }
  const r90 = fileSpec(plane(40, 40, x => [x * 6, 0, 0]), { rotation: 90 }), r0 = fileSpec(plane(40, 40, x => [x * 6, 0, 0]), {});
  assert.ok(Math.abs(colorAt(r0, 40, 150)[0] - colorAt(r0, 360, 150)[0]) > 100, 'plain: red grows left → right');
  assert.ok(Math.abs(colorAt(r90, 200, 30)[0] - colorAt(r90, 200, 270)[0]) > 80, 'rotated by 90°: it now grows top → bottom');
  assert.ok(Math.abs(colorAt(r90, 40, 150)[0] - colorAt(r90, 360, 150)[0]) < 25, 'and no longer left → right');
});

test('sampler: outside the picture follows the chosen mode', () => {
  const mk = (outside: SourceProcessing['outside']) => fileSpec(quad, { outside }, { fit: 'contain', zoom: 0.5 });
  assert.equal(colorAt(mk('transparent'), 5, 5)[3], 0, 'transparent: no dots outside');
  assert.deepEqual(colorAt(mk('white'), 5, 5), [255, 255, 255, 1]);
  assert.deepEqual(colorAt(mk('black'), 5, 5), [0, 0, 0, 1]);
  assert.deepEqual(colorAt(mk('extend'), 5, 5).slice(0, 3).map(Math.round), [255, 0, 0], 'extend: the edge pixel is repeated');
  assert.deepEqual(colorAt(mk('auto'), 5, 5), [255, 255, 255, 1], 'auto + contain: white paper');
  assert.equal(colorAt(mk('transparent'), 200, 150)[3], 1);
});

test('sampler: cell averaging reads the average under the dot; point sampling reads one point', () => {
  const checker = plane(256, 256, (x, y) => (((x >> 3) + (y >> 3)) % 2 ? [255, 255, 255] : [0, 0, 0]));
  const avg = fileSpec(checker, { cellAverage: 1 }), point = fileSpec(checker, { cellAverage: 0 });
  const wide = colorAt(avg, 210, 135, 80);
  assert.ok(near(wide[0], 127.5, 12), `a wide cell averages the checker to grey (got ${wide[0].toFixed(1)})`);
  const sharp = colorAt(point, 210, 135, 80);
  assert.ok(sharp[0] < 40 || sharp[0] > 215, `with averaging off the same footprint reads a single point (got ${sharp[0].toFixed(1)})`);
  const zero = colorAt(avg, 210, 135, 0);
  assert.ok(zero[0] < 40 || zero[0] > 215, 'a zero footprint is a point sample');
});

test('sampler: channel values for a known colour', () => {
  const s = createSampler(fileSpec(plane(8, 8, () => [255, 128, 0, 255])), W, H);
  const v = (c: Parameters<typeof s.value>[2]) => s.value(200, 150, c);
  assert.ok(near(v('red') * 255, 255, 1) && near(v('green') * 255, 128, 1) && near(v('blue') * 255, 0, 1));
  assert.ok(near(v('hue'), 128 / 255 / 6 * 0.5 * 2, 0.03) || v('hue') > 0.05 && v('hue') < 0.1, 'orange hue ≈ 30°');
  assert.ok(near(v('saturation'), 1, 0.01) && near(v('alpha'), 1, 0.001));
  assert.ok(near(v('luminance'), (0.2126 * 255 + 0.7152 * 128) / 255, 0.01));
});

test('sampler: masks and routes can read luminance, transparency, or both', () => {
  // a cut-out: the left half is a dark opaque shape, the right half is empty
  const cut = plane(64, 64, x => (x < 32 ? [40, 40, 40, 255] : [0, 0, 0, 0]));
  const scalar = (from: SourceProcessing['scalarFrom'], x: number) => createSampler(fileSpec(cut, { scalarFrom: from }), W, H).scalar(x, 150);
  assert.ok(scalar('luma', 100) < 0.2 && scalar('luma', 300) > 0.95, 'luma: the shape is dark, empty is white paper');
  assert.ok(scalar('alpha', 100) > 0.95 && scalar('alpha', 300) < 0.05, 'alpha: the shape is 1, empty is 0');
  assert.ok(scalar('both', 100) < 0.2 && scalar('both', 300) < 0.05, 'both: bright AND opaque');
});

test('a source without processing settings samples exactly like the old importer', () => {
  // the legacy path: raster registered under the family key, bilinear, transparency read as the stored pixels
  const legacy: SourceSpec = normalizeSource({ kind: 'image', imageData: `data:image/png;base64,LEGACY${++uid}`, fit: 'stretch' });
  registerRaster(rasterKey(legacy, W, H), { ...quad, hasAlpha: false });
  const out = new Float32Array(4), s = createSampler(legacy, W, H);
  s.color(0, 0, out); assert.deepEqual(Array.from(out), [255, 0, 0, 1]);
  s.color(W, 0, out); assert.deepEqual(Array.from(out).map(Math.round), [0, 255, 0, 1]);
  s.color(0, H, out); assert.deepEqual(Array.from(out).map(Math.round), [0, 0, 255, 1]);
  s.color(W / 2, H / 2, out); assert.deepEqual(Array.from(out).slice(0, 3).map(v => Math.round(v)), [Math.round(255 / 4 * 2), Math.round(255 / 4 * 2), Math.round(255 / 4)], 'bilinear centre');
  assert.equal(s.hasColor, true);
});

/* ───────────── mapping: new route sources and targets ───────────── */

const stepImage = plane(200, 150, x => (x < 100 ? [40, 40, 40] : [215, 215, 215]));

test('new route sources and targets produce finite geometry', () => {
  const spec = fileSpec(stepImage);
  const sources = ['luminance', 'alpha', 'red', 'green', 'blue', 'hue', 'saturation', 'edge', 'local', 'shape'] as const;
  const targets = ['size', 'shape', 'rotation', 'opacity', 'color', 'density', 'position', 'deformation', 'visibility', 'spacing', 'fieldStrength'] as const;
  for (const source of sources) for (const target of targets) {
    const g = gen(layerOn(spec, { mapping: defaultMapping({ source: spec, size: defaultSize({ max: 8, min: 1 }), routes: [defaultRoute({ source, target, amount: 0.7 })] }) }));
    assert.ok(allFinite(g), `${source} → ${target} stays finite`);
  }
});

test('edge route: dots grow on the edge of a picture and stay as they are elsewhere', () => {
  const spec = fileSpec(stepImage);
  const base = gen(layerOn(spec));
  const withEdge = gen(layerOn(spec, { mapping: defaultMapping({ source: spec, size: defaultSize({ max: 8, min: 1 }), routes: [defaultRoute({ source: 'edge', target: 'size', amount: 1, offset: 0.5 })] }) }));
  const onEdge = (x: number) => Math.abs(x - W / 2) < 14;
  const gain = meanSize(withEdge, x => onEdge(x)) / meanSize(base, x => onEdge(x));
  const away = meanSize(withEdge, x => !onEdge(x)) / meanSize(base, x => !onEdge(x));
  assert.ok(gain > 1.15, `dots swell on the edge (×${gain.toFixed(2)})`);
  assert.ok(near(away * 100, 100, 6), `flat areas are untouched (×${away.toFixed(2)})`);
});

test('a dense 45° screen near the element cap still covers the whole canvas (no diagonal cut-off)', () => {
  // 400 × 300 at 5 px = about 4,800 visible cells, but a rotated lattice is walked over a box twice that size
  const layer = defaultLayer({
    pattern: defaultPattern({ type: 'square', spacingX: 5, spacingY: 5, rotation: 45 }),
    mapping: defaultMapping({ size: defaultSize({ max: 4, min: 4 }) }),
    advanced: defaultAdvanced({ maxElements: 6200 }),
  });
  const g = gen(layer), e = el(g);
  assert.ok(e.n > 4500, `the whole screen is drawn (${e.n} dots)`);
  const inBox = (x0: number, y0: number) => { for (let i = 0; i < e.n; i++) if (e.x[i] >= x0 && e.x[i] < x0 + 30 && e.y[i] >= y0 && e.y[i] < y0 + 30) return true; return false; };
  for (const [x0, y0] of [[0, 0], [W - 30, 0], [0, H - 30], [W - 30, H - 30]]) assert.ok(inBox(x0, y0), `dots reach the corner at ${x0},${y0}`);
});

test('spacing route moves dots; field-strength route scales the fields', () => {
  const spec = fileSpec(stepImage);
  const baseGeom = gen(layerOn(spec)), moved = gen(layerOn(spec, { mapping: defaultMapping({ source: spec, size: defaultSize({ max: 8, min: 1 }), routes: [defaultRoute({ source: 'luminance', target: 'spacing', amount: 1 })] }) }));
  const sum = (g: LayerGeometry) => { const e = el(g); let s = 0; for (let i = 0; i < e.n; i++) s += e.x[i] * 1.3 + e.y[i]; return s / e.n; };
  assert.notEqual(sum(baseGeom).toFixed(3), sum(moved).toFixed(3), 'the lattice is spread by the source');
  assert.ok(allFinite(moved));
});

test('a file source drives pattern, shape, warp and ink features exactly like a generated source', () => {
  const spec = fileSpec(stepImage);
  const layer = layerOn(spec);
  for (const type of ['square', 'hex', 'radial', 'spiral', 'wave', 'stochastic'] as const) {
    const g = gen({ ...layer, pattern: { ...layer.pattern, type } });
    assert.ok(el(g).n > 50 && allFinite(g), `${type} pattern on a picture`);
  }
  // the dark half of the picture gets the larger dots (darkness ink)
  const dark = layerOn(spec, { color: defaultColor({ inks: [defaultInk({ channel: 'darkness' })] }) });
  const g = gen(dark);
  assert.ok(meanSize(g, x => x < W / 2 - 20) > meanSize(g, x => x > W / 2 + 20) * 1.5);
});

/* ───────────── presets keep the subject ───────────── */

test('applying a preset keeps the layer\'s picture and the way it is processed', () => {
  const spec = fileSpec(stepImage, { contrast: 0.3, rotation: 15 }, { zoom: 1.2 });
  const layer = layerOn(spec);
  for (const p of HALFTONE_PRESETS) {
    const out = applyPresetToLayer(layer, p);
    assert.equal(out.mapping.source.imageData, spec.imageData, `${p.name} keeps the picture`);
    assert.equal(out.mapping.source.kind, 'image');
    assert.equal(out.mapping.source.proc?.contrast, 0.3);
    assert.equal(out.mapping.source.zoom, 1.2);
    assert.equal(out.id, layer.id);
  }
});

test('a look saved from an SVG layer works on a picture layer (and vice versa) — the file itself is never part of a preset', () => {
  const svgData = svgToDataUrl(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>').svg);
  const svgLayer = defaultLayer({ mapping: defaultMapping({ source: { ...fileSourceSpec(defaultSource(), { imageData: svgData, kind: 'svg', fit: 'contain' }) } }) });
  const saved = layerForPreset(svgLayer);
  assert.equal(saved.mapping.source.imageData, '', 'the SVG text is dropped');
  assert.equal(saved.mapping.source.kind, 'svg');
  assert.equal(saved.mapping.source.proc?.resolution, 2048, 'the processing recipe is kept');
  assert.equal(hasFileData(saved.mapping.source), false);
  const pic = layerOn(fileSpec(stepImage));
  const applied = applyPresetToLayer(pic, { id: 'mine', name: 'mine', group: 'My presets', blurb: '', layers: [saved] } as never);
  assert.equal(applied.mapping.source.kind, 'image', 'applied to a picture, it stays a picture');
  assert.equal(applied.mapping.source.imageData, pic.mapping.source.imageData);
  // and the original layer is untouched by saving
  assert.equal(svgLayer.mapping.source.imageData, svgData);
  assert.ok(JSON.stringify(saved).length < JSON.stringify(svgLayer).length);
});

test('carrySubject: per-ink pictures move only into empty file slots, masks stay unless the look brings its own', () => {
  const spec = fileSpec(stepImage), maskSpec = fileSpec(plane(8, 8, () => [10, 10, 10]));
  const current = defaultLayer({ mapping: defaultMapping({ source: spec, mask: { enabled: true, source: maskSpec, threshold: 0.5, softness: 0.2, invert: false } }), color: defaultColor({ inks: [defaultInk({ source: fileSpec(stepImage) })] }) });
  const look = defaultLayer({ color: defaultColor({ inks: [defaultInk({ source: { ...defaultSource({ kind: 'image' }), imageData: '' } })] }) });
  const out = carrySubject(look, current);
  assert.equal(out.mapping.source.imageData, spec.imageData, 'main source');
  assert.equal(out.mapping.mask.source.imageData, maskSpec.imageData, 'a look with its mask switched off keeps the user\'s mask picture');
  assert.equal(out.color.inks[0].source?.imageData, current.color.inks[0].source?.imageData, 'empty ink slot is filled');
  const plain = carrySubject(defaultLayer(), current);
  assert.equal(plain.color.inks[0].source, null, 'an ink without a source slot gets none');
  const generated = carrySubject(look, defaultLayer());
  assert.equal(generated.mapping.source.kind, 'linear', 'a generated layer is not given a picture it never had');
});

test('reference looks are source-independent: they generate finite, non-empty geometry on generated and picture sources', () => {
  assert.ok(REFERENCE_PRESETS.length >= 7);
  assert.equal(new Set(HALFTONE_PRESETS.map(p => p.id)).size, HALFTONE_PRESETS.length, 'preset ids stay unique');
  const spec = fileSpec(plane(160, 120, (x, y) => { const v = 30 + 200 * Math.hypot(x - 80, y - 60) / 100; return [v, v * 0.9, v * 0.8]; }));
  for (const p of REFERENCE_PRESETS) {
    assert.equal(p.group, 'Image & SVG Looks');
    const own = docFromPreset(p);
    assert.ok(generateDoc(own, O).some(g => el(g).n > 20), `${p.name}: own source`);
    const onPic = applyPresetToLayer(layerOn(spec), p);
    const geoms = generateDoc({ ...own, layers: [{ ...onPic, visible: true }] }, O);
    assert.ok(geoms.every(allFinite) && geoms.some(g => g.inks.some(i => i.elements.n > 20)), `${p.name}: on a picture`);
  }
});

test('reference looks keep the spacing they describe and fit the element budget on a normal-sized canvas', () => {
  const spec = fileSpec(plane(160, 120, (x, y) => { const v = 30 + 200 * Math.hypot(x - 80, y - 60) / 100; return [v, v * 0.9, v * 0.8]; }));
  for (const p of REFERENCE_PRESETS) {
    const pat = (p.layers[0] as { pattern?: { spacingX?: number; spacingY?: number; uniform?: boolean } }).pattern;
    if (pat && pat.spacingX !== pat.spacingY) assert.equal(pat.uniform, false, `${p.name}: different X / Y spacing only works with uniform spacing switched off`);
    const onPic = applyPresetToLayer(layerOn(spec), p);
    const g = generateLayer(onPic, { seed: 7 }, { W: 1000, H: 700, time: 0, pointer: { x: 50, y: 50 } });
    assert.ok(g.inflate < 1.05, `${p.name}: spacing is not widened to fit the cap (×${g.inflate.toFixed(2)})`);
    assert.ok(!g.capped, `${p.name}: stays under its own element cap at 1000 × 700`);
  }
});

/* ───────────── export: named layers and an honest report ───────────── */

test('SVG export names every layer, escapes odd characters, and falls back for non-Latin names', () => {
  const doc = defaultDoc();
  const base = doc.layers[0];
  const layers = [{ ...base, id: 'a', name: 'Portrait "Maria" <1> & co' }, { ...base, id: 'b', name: 'صورة' }];
  const geoms = generateDoc({ ...doc, layers, selected: 'a' }, O);
  const { body } = geometryToSvg(geoms, { W, H, idPrefix: 'zz' });
  assert.match(body, /<g id="zz_Portrait_Maria_1_co_0" data-name="Portrait &quot;Maria&quot; &lt;1&gt; &amp; co" data-layer="0"/);
  assert.match(body, /<g id="zz_layer_1" data-name="صورة" data-layer="1"/);
  const ids = [...body.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
});

test('the export report says what is vector and what is not', () => {
  const pic = layerOn(fileSpec(stepImage, {}, { meta: { name: 'maria.jpg', type: 'image', width: 200, height: 150, hasAlpha: false, bytes: 10 } }));
  const svgSpec = fileSpec(stepImage, {}, { meta: { name: 'logo.svg', type: 'svg', width: 100, height: 100, hasAlpha: true, bytes: 10 } }, 'svg');
  const doc = { ...defaultDoc(), layers: [{ ...pic, name: 'Photo' }, { ...layerOn(svgSpec), name: 'Logo' }], paper: { ...defaultDoc().paper, imageData: 'data:image/png;base64,AAAA' } };
  const lines = describeExport(doc, { dots: 12345, capped: false, svgLimit: 250000 }).map(l => l.text);
  assert.ok(lines[0].includes('12,345') && /vector/.test(lines[0]) && /PNG export is a raster/.test(lines[0]));
  assert.ok(lines.some(t => t.startsWith('Photo:') && /not embedded/.test(t)), 'a picture is not embedded');
  assert.ok(lines.some(t => t.startsWith('Logo:') && /raster of/.test(t) && /not exported or editable/.test(t)), 'an SVG source is NOT claimed to stay editable');
  assert.ok(lines.some(t => /backdrop image is embedded/.test(t) && /not vector/.test(t)));
  assert.ok(!describeExport(doc, { dots: 10, capped: false, svgLimit: 250000 }).some(l => l.tone === 'warn'));
  const warn = describeExport(doc, { dots: 300000, capped: true, svgLimit: 250000 }).filter(l => l.tone === 'warn');
  assert.equal(warn.length, 2);
});

/* ───────────── mixed-source compositions ───────────── */

test('mixed compositions: a picture, an SVG and a generated halftone live in one document, each with its own source', () => {
  const picture = { ...layerOn(fileSpec(stepImage)), id: 'p', name: 'Picture' };
  const vector = { ...layerOn(fileSpec(stepImage, {}, {}, 'svg')), id: 'v', name: 'Vector', blend: 'multiply' as const, opacity: 0.8 };
  const generated = { ...defaultLayer(), id: 'g', name: 'Generated' };
  const hidden = { ...layerOn(fileSpec(stepImage)), id: 'h', name: 'Hidden', visible: false };
  const doc = normalizeDoc({ ...defaultDoc(), layers: [picture, vector, generated, hidden], selected: 'p' });
  assert.deepEqual(doc.layers.map(l => l.mapping.source.kind), ['image', 'svg', 'linear', 'image']);
  const geoms = generateDoc(doc, O);
  assert.equal(geoms.length, 3, 'a hidden object is not generated');
  assert.ok(geoms.every(allFinite) && geoms.every(g => g.inks.some(i => i.elements.n > 10)));
  // each object keeps its own blend / opacity in the export
  const { body } = geometryToSvg(geoms, { W, H });
  assert.ok(/mix-blend-mode:multiply/.test(body) && /opacity="0.8"/.test(body));
  // layers round-trip through normalisation without losing their sources
  const again = normalizeDoc(JSON.parse(JSON.stringify(doc)));
  assert.deepEqual(again.layers.map(l => l.mapping.source.imageData), doc.layers.map(l => l.mapping.source.imageData));
  assert.deepEqual(again.layers.map(l => l.mapping.source.proc?.resolution), [2048, 2048, undefined, 2048].map((v, i) => (i === 2 ? undefined : v)));
});

test('migrations: old layers load unchanged, new fields round-trip', () => {
  const old = normalizeLayer({ mapping: { source: { kind: 'image', imageData: 'data:image/png;base64,OLD', fit: 'cover' } } });
  assert.equal(old.mapping.source.proc, undefined);
  assert.equal(old.mapping.source.kind, 'image');
  const withProc = normalizeLayer(JSON.parse(JSON.stringify(layerOn(fileSpec(stepImage, { blur: 3, edgeMode: 'only', rotation: 45 })))));
  assert.equal(withProc.mapping.source.proc?.blur, 3);
  assert.equal(withProc.mapping.source.proc?.edgeMode, 'only');
  assert.equal(withProc.mapping.source.proc?.rotation, 45);
  assert.ok(JSON.stringify(withProc).includes('"routes"'));
});
