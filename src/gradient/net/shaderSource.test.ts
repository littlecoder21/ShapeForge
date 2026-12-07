/* The grid mesh as a shader source: its palette, the picture hand-over and the exported page.
 * The export pipeline imports Vite-only modules (`?raw`), so run this file with the loader:
 *   npx tsx --import ./src/gradient/halftone/rawLoader.mjs --test src/gradient/net/shaderSource.test.ts */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gradientLayerToShader, gradientProjectToShaderPalette } from '../interactive/adapter';
import { layerRepresentativeColor } from '../interactive/singleLayer';
import { interactiveHtmlExport } from '../../interactive/export';
import { UNIFORM_NAMES } from '../../interactive/uniforms';
import { newLayer, newProject } from '../engine/model';
import { NET_PRESETS, buildNetPreset } from './presets';
import { clearNetSource, netSourceKey, publishNetSource, subscribeNetSource, type NetSourceFrame } from './netSource';
import { netPaletteStops, netSourceRect } from './shaderBridge';

const net = buildNetPreset(NET_PRESETS[0], 3);
const netLayer = () => newLayer('linear', { name: 'Grid', net, shader: { enabled: true } });

test('a grid mesh hands the shader its own colours, dark to light, instead of the placeholder stops', () => {
  const stops = netPaletteStops(net);
  assert.ok(stops.length >= 2 && stops.length <= 8);
  const nodeColors = new Set(Object.values(net.nodes).map(node => node.color.toLowerCase()));
  for (const stop of stops) assert.ok(nodeColors.has(stop.color), `${stop.color} is a node colour`);
  assert.equal(stops[0].position, 0);
  assert.equal(stops[stops.length - 1].position, 1);
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i].position > stops[i - 1].position);
  const adapted = gradientLayerToShader(netLayer(), newProject({ layers: [netLayer()] }));
  assert.deepEqual(adapted.palette, stops, 'the adapter uses the mesh palette');
  assert.ok(adapted.notes.some(note => /Grid mesh/.test(note)));
  assert.ok(gradientProjectToShaderPalette(newProject({ layers: [netLayer()] })).palette.every(stop => nodeColors.has(stop.color.toLowerCase())));
  assert.match(layerRepresentativeColor(netLayer()) ?? '', /^#[0-9a-f]{6}$/);
});

test('a single colour mesh still gives a two-stop ramp', () => {
  const flat = JSON.parse(JSON.stringify(net));
  for (const node of Object.values(flat.nodes) as { color: string }[]) node.color = '#336699';
  const stops = netPaletteStops(flat);
  assert.equal(stops.length, 2);
  assert.deepEqual(stops.map(stop => stop.position), [0, 1]);
});

test('the net canvas lies inside a blurred layer exactly as it does in the preview CSS', () => {
  assert.deepEqual(netSourceRect(0), [0, 0, 1, 1]);
  const [x, y, w, h] = netSourceRect(0.25);
  assert.ok(Math.abs(w - 1 / 1.5) < 1e-9 && Math.abs(h - w) < 1e-9);
  assert.ok(Math.abs(x - 0.25 / 1.5) < 1e-9 && x === y);
  assert.ok(Math.abs(2 * x + w - 1) < 1e-9, 'centred');
});

test('the net canvas publishes frames, a subscriber gets the newest at once and learns when the canvas goes away', () => {
  const key = netSourceKey('gs-art', 'layer-1');
  const canvas = { width: 10, height: 10 } as unknown as HTMLCanvasElement;
  const seen: (NetSourceFrame | null)[] = [];
  publishNetSource(key, canvas);
  const stop = subscribeNetSource(key, frame => seen.push(frame));
  assert.equal(seen.length, 1, 'the frame that was already there is delivered');
  publishNetSource(key, canvas);
  assert.equal(seen.length, 2);
  assert.ok(seen[1]!.version > seen[0]!.version, 'versions count up so a subscriber can tell a repaint');
  publishNetSource(netSourceKey('gs-thumb', 'layer-1'), canvas);
  assert.equal(seen.length, 2, 'another preview of the same layer is a different source');
  clearNetSource(key);
  assert.equal(seen[2], null);
  stop();
  publishNetSource(key, canvas);
  assert.equal(seen.length, 3, 'unsubscribed');
  clearNetSource(key);
});

test('every uniform of the source texture is listed, so the renderer and the exported page can upload them', () => {
  for (const name of ['uSourceTex', 'uSourceEnabled', 'uSourceRect', 'uAnimationMaskTex', 'uAnimationMaskEnabled']) assert.ok((UNIFORM_NAMES as readonly string[]).includes(name), name);
});

test('an exported page carries the mesh picture and its rectangle for the shader of a grid-mesh layer', () => {
  const project = newProject({ canvas: { w: 1200, h: 800 }, layers: [netLayer()], shader: { enabled: true } });
  const html = interactiveHtmlExport(project);
  assert.match(html, /data-shader-source="data:image\/png;base64,/);
  assert.match(html, /data-shader-motion-mask="data:image\/png;base64,/);
  assert.match(html, /data-shader-source-rect="\[0,0,1,1\]"/);
  assert.match(html, /uSourceTex/, 'the shader reads it');
  assert.match(html, /gl\.activeTexture\(gl\.TEXTURE4\)/, 'and the page uploads it to texture unit 4');
  const plain = interactiveHtmlExport(newProject({ canvas: { w: 1200, h: 800 }, layers: [newLayer('linear', { shader: { enabled: true } })], shader: { enabled: true } }));
  assert.doesNotMatch(plain, /data-shader-source=/, 'other layers carry nothing');
  assert.doesNotMatch(plain, /data-shader-motion-mask=/, 'other layers need no node mask');
});
