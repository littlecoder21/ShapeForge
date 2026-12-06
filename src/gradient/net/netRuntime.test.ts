import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addDeform } from './deformStack';
import { setNodeFx } from './fx';
import { NET_PRESETS, buildNetPreset } from './presets';
import { renderNetPixels } from './raster';
import type { NetMesh } from './types';

/* The exported "Code" runtime (netRuntime.js) is the studio's renderer bundled for the page. These tests load that file the way a page
 * would and check it against the TypeScript renderer, byte for byte. */

interface Runtime {
  renderNetPixels(net: NetMesh, w: number, h: number, opts?: { quality?: 'draft' | 'full'; time?: number }): { data: Uint8ClampedArray };
  fitSize(cssW: number, cssH: number, dpr: number, budget: number): [number, number];
  serve(scope: { onmessage: ((event: { data: unknown }) => void) | null; postMessage(message: unknown, transfer?: unknown[]): void }): void;
}
const source = readFileSync(new URL('./netRuntime.js', import.meta.url), 'utf8');
const runtime = new Function(`${source}\nreturn SFNet;`)() as Runtime;

const same = (a: Uint8ClampedArray, b: Uint8ClampedArray, label: string) => {
  assert.equal(a.length, b.length, `${label}: length`);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) assert.fail(`${label}: byte ${i} differs (${a[i]} vs ${b[i]})`);
};

test('the runtime paints the same pixels as the studio renderer for every preset', () => {
  for (const spec of NET_PRESETS) {
    const net = buildNetPreset(spec, 5);
    same(runtime.renderNetPixels(net, 90, 60, { quality: 'full' }).data, renderNetPixels(net, 90, 60, { quality: 'full' }).data, `${spec.id} full`);
    same(runtime.renderNetPixels(net, 90, 60, { quality: 'draft' }).data, renderNetPixels(net, 90, 60, { quality: 'draft' }).data, `${spec.id} draft`);
  }
});

test('the runtime carries the colour-following effects (grain, soften, glow) and animated deformations', () => {
  const base = buildNetPreset(NET_PRESETS[2], 7);
  const keys = Object.keys(base.nodes);
  let net = setNodeFx(base, keys.slice(0, Math.ceil(keys.length / 2)), { grain: 0.7, soften: 0.6, glow: 0.5 });
  net = { ...net, fx: { reach: 0.8, grainSize: 2, softenSize: 2, glowSize: 5 } };
  same(runtime.renderNetPixels(net, 120, 80, { quality: 'full' }).data, renderNetPixels(net, 120, 80, { quality: 'full' }).data, 'node effects');
  const moving = addDeform(net, 'wave', { speed: 0.5, strength: 0.3 }).net;
  for (const time of [0, 0.7, 2.4]) {
    same(runtime.renderNetPixels(moving, 100, 70, { quality: 'draft', time }).data, renderNetPixels(moving, 100, 70, { quality: 'draft', time }).data, `deform t=${time}`);
  }
});

test('the checked-in runtime is what the sources build to', async () => {
  const { bundleNetRuntime } = await import('../../../scripts/buildNetRuntime.mjs') as { bundleNetRuntime(): Promise<string | null> };
  const built = await bundleNetRuntime();
  if (built === null) return;   // esbuild is not installed here; the build script keeps the checked-in file in that case
  assert.equal(readFileSync(new URL('./netRuntime.js', import.meta.url), 'utf8'), built, 'run `node scripts/buildNetRuntime.mjs` to refresh src/gradient/net/netRuntime.js');
});

test('the worker side answers frame requests with transferable RGBA bytes', () => {
  const net = buildNetPreset(NET_PRESETS[0], 2);
  const sent: { message: { id: number; w: number; h: number; pixels: ArrayBuffer }; transfer?: unknown[] }[] = [];
  const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: (message: unknown, transfer?: unknown[]) => { sent.push({ message: message as never, transfer }); } };
  runtime.serve(scope);
  assert.ok(scope.onmessage);
  scope.onmessage!({ data: { type: 'frame', id: 1, w: 40, h: 30, time: 0 } });
  assert.equal(sent.length, 0, 'frames before the mesh arrives are ignored');
  scope.onmessage!({ data: { type: 'init', net } });
  scope.onmessage!({ data: { type: 'frame', id: 2, w: 40, h: 30, time: 0.5 } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.id, 2);
  assert.deepEqual([sent[0].message.w, sent[0].message.h], [40, 30]);
  assert.equal(sent[0].transfer?.[0], sent[0].message.pixels);
  same(new Uint8ClampedArray(sent[0].message.pixels), renderNetPixels(net, 40, 30, { quality: 'draft', time: 0.5 }).data, 'worker frame');
});

test('fitSize follows the device pixels and stays inside the pixel budget', () => {
  assert.deepEqual(runtime.fitSize(400, 300, 1, 900_000), [400, 300]);
  assert.deepEqual(runtime.fitSize(400, 300, 2, 900_000), [800, 600]);
  const [w, h] = runtime.fitSize(1920, 1080, 2, 900_000);
  assert.ok(w * h <= 900_000 * 1.01, `${w}×${h}`);
  assert.ok(Math.abs(w / h - 1920 / 1080) < 0.01, 'aspect ratio is kept');
  assert.ok(runtime.fitSize(10, 10, 1, 900_000).every(v => v >= 1));
});
