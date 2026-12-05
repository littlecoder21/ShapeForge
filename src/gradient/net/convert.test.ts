import test from 'node:test';
import assert from 'node:assert/strict';
import { matchLabel, netError, netFromRaster, refineColors, sampleRaster, suggestGrid, type Raster } from './convert';
import { NET_PRESETS, buildNetPreset } from './presets';
import { renderNetPixels } from './raster';
import { resolveGrid } from './grid';
import { normalizeNet } from './normalize';

/** A busy source picture: a preset rendered to pixels (so a perfect answer exists inside the model). */
const source = (id = 'fluid-waves', w = 160, h = 100): Raster => {
  const spec = NET_PRESETS.find(p => p.id === id)!;
  return { w, h, data: renderNetPixels(buildNetPreset(spec, 7), w, h, { quality: 'draft', ss: 1 }).data };
};

test('convert: a raster becomes a valid, serialisable grid of the requested size', () => {
  const src = source();
  const net = netFromRaster(src, { rows: 5, cols: 6, refine: 0 });
  assert.equal(net.rows.length, 5); assert.equal(net.cols.length, 6);
  assert.ok(normalizeNet(JSON.parse(JSON.stringify(net))));
  const g = resolveGrid(net, { w: 160, h: 100 });
  for (const p of g.P) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test('convert: grid lines stay ordered and inside the frame (no collapsed cells), adaptive or not', () => {
  for (const adaptive of [0, 0.5, 1]) {
    const net = netFromRaster(source('geometric-flow'), { rows: 6, cols: 6, adaptive, refine: 0 });
    for (let c = 1; c < net.cols.length; c++) for (let r = 0; r < net.rows.length; r++) {
      const a = net.nodes[`${net.rows[r]}:${net.cols[c - 1]}`], b = net.nodes[`${net.rows[r]}:${net.cols[c]}`];
      assert.ok(b.x - a.x > 0.5, `columns ${c - 1}/${c} too close at adaptive ${adaptive}: ${b.x - a.x}`);
    }
    for (let r = 1; r < net.rows.length; r++) {
      const a = net.nodes[`${net.rows[r - 1]}:${net.cols[0]}`], b = net.nodes[`${net.rows[r]}:${net.cols[0]}`];
      assert.ok(b.y - a.y > 0.5, `rows ${r - 1}/${r} too close at adaptive ${adaptive}`);
    }
  }
});

test('convert: refinement reproduces the source better than plain sampling', () => {
  const src = source('fluid-waves');
  const plain = netFromRaster(src, { rows: 5, cols: 5, refine: 0, adaptive: 0 });
  const refined = netFromRaster(src, { rows: 5, cols: 5, refine: 4, adaptive: 0 });
  const a = netError(plain, src), b = netError(refined, src);
  assert.ok(b.mae <= a.mae + 1e-9, `refined ${b.mae} should not be worse than sampled ${a.mae}`);
  assert.ok(b.mae < 14, `refined mesh should be a fair match, got MAE ${b.mae}`);
});

test('convert: a denser grid matches at least as well as a coarse one', () => {
  const src = source('multicolor-waves');
  const coarse = netError(netFromRaster(src, { rows: 3, cols: 3 }), src).mae;
  const dense = netError(netFromRaster(src, { rows: 7, cols: 7 }), src).mae;
  assert.ok(dense <= coarse + 0.5, `dense ${dense} vs coarse ${coarse}`);
});

test('convert: a flat colour converts to a flat mesh', () => {
  const data = new Uint8ClampedArray(40 * 30 * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 200; data[i + 1] = 80; data[i + 2] = 30; data[i + 3] = 255; }
  const net = netFromRaster({ w: 40, h: 30, data }, { rows: 3, cols: 3 });
  for (const node of Object.values(net.nodes)) assert.equal(node.color, '#c8501e');
  assert.ok(netError(net, { w: 40, h: 30, data }).mae < 1.5);
});

test('convert: transparency in the source is carried into node alpha', () => {
  const w = 40, h = 30, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; data[i] = 255; data[i + 1] = 0; data[i + 2] = 0; data[i + 3] = x < w / 2 ? 255 : 0; }
  const net = netFromRaster({ w, h, data }, { rows: 3, cols: 4, refine: 2 });
  const alphas = Object.values(net.nodes).map(n => n.alpha);
  assert.ok(Math.max(...alphas) > 0.9 && Math.min(...alphas) < 0.2, `alpha range ${Math.min(...alphas)}…${Math.max(...alphas)}`);
});

test('convert: locked nodes keep their colour through refinement', () => {
  const src = source('sunset-bloom');
  const net = netFromRaster(src, { rows: 4, cols: 4, refine: 0 });
  const key = Object.keys(net.nodes)[5];
  net.nodes[key].locked = true; net.nodes[key].color = '#123456';
  assert.equal(refineColors(net, src, 3).nodes[key].color, '#123456');
});

test('convert: sampling, labels and suggested grids behave', () => {
  const src = source();
  const s = sampleRaster(src, 80, 50, 3);
  assert.ok(s.a > 0.99 && s.r >= 0 && s.r <= 255);
  assert.equal(matchLabel(1), 'Excellent'); assert.equal(matchLabel(20), 'Rough');
  const g = suggestGrid(src);
  assert.ok(g.rows >= 3 && g.rows <= 10 && g.cols >= 3 && g.cols <= 10);
  assert.ok(g.cols >= g.rows, 'a wide picture suggests at least as many columns as rows');
});
