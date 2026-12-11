/* Grid mesh in exported code: "Code" (a canvas painted by the page script) next to the baked image.
 * The export pipeline imports Vite-only modules (`?raw`), so run this file with the loader:
 *   npx tsx --import ./src/gradient/halftone/rawLoader.mjs --test src/gradient/net/netExport.test.ts */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCodeExportPackage } from '../engine/codeExport';
import { flatOutput, layerCss, layeredOutput, stableNames } from '../engine/css';
import { newLayer, newProject, type GradientProject } from '../engine/model';
import { projectSvgParts } from '../engine/svg';
import { addDeform } from './deformStack';
import { netConfigJson, netExportConfig, netExportsAsCode, netScript, withBakedGridMesh } from './netExport';
import { NET_PRESETS, buildNetPreset } from './presets';
import { buildScene } from './scene';
import { rasterizeNodeFxMask, renderNetPixels } from './raster';
import { setNodeFx } from './fx';
import { DEFAULT_NET_FX, panelFxKeys, type NetMesh } from './types';
import { normalizeNetFx } from './normalize';

const net = buildNetPreset(NET_PRESETS[1], 4);
const projectWith = (mesh: NetMesh = net, output?: GradientProject['output']): GradientProject => {
  const project = newProject({ canvas: { w: 1200, h: 800 }, layers: [newLayer('linear', { name: 'Grid', net: mesh })] });
  return output ? { ...project, output } : project;
};
const unescapeAttribute = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const configOf = (html: string) => JSON.parse(unescapeAttribute(/data-sf-net="([^"]*)"/.exec(html)![1]));

test('code is the default: no image data, a canvas that carries the mesh, and the script that paints it', () => {
  const out = layeredOutput(projectWith());
  assert.equal(netExportsAsCode(projectWith()), true);
  assert.match(out.html, /<canvas class="net-mesh" data-sf-net="/);
  assert.doesNotMatch(out.html + out.css + out.script, /data:image/, 'nothing is baked into the export');
  assert.match(out.css, /background-image: none;/);
  assert.match(out.css, /\.layer-1 > canvas\.net-mesh \{[^}]*position: absolute;[^}]*width: 100%;[^}]*height: 100%;/);
  assert.doesNotMatch(out.css, /background-size: 100% 100%/);
  assert.match(out.script, /mountNetMeshes/);
  assert.doesNotMatch(out.script, /<\/script/i, 'safe to inline in a <script> element');
  assert.ok(out.all.includes('<script>'), 'the all-in-one markup carries the script');
});

test('the canvas carries exactly the mesh the studio renders', () => {
  const layer = projectWith().layers[0];
  const config = configOf(layeredOutput(projectWith()).html);
  assert.deepEqual([config.w, config.h], [1200, 800]);
  const a = renderNetPixels(config.net, 80, 54, { quality: 'full' }).data, b = renderNetPixels(layer.net!, 80, 54, { quality: 'full' }).data;
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
  assert.equal(netConfigJson(layer, { w: 1200, h: 800 }), JSON.stringify(netExportConfig(layer.net!, { w: 1200, h: 800 }, layer.anim)));   // the layer animation (per-node colour tracks) travels with the mesh
});

test('node effects and animated deformations travel in the exported mesh', () => {
  const keys = Object.keys(net.nodes);
  const added = addDeform(setNodeFx(net, keys.slice(0, 4), { grain: 0.8, soften: 0.5 }), 'wave', { speed: 0.4, strength: 0.2 });
  const config = configOf(layeredOutput(projectWith(added.net)).html);
  assert.equal(Object.values(config.net.nodes).filter((n) => (n as { fx?: unknown }).fx).length, 4);
  assert.equal(config.net.deform.length, added.net.deform.length);
  assert.equal(config.net.deform.find((d: { id: string }) => d.id === added.id).speed, 0.4);
});

test('layer effects and texture can follow node colour masks in CSS, SVG, and the raster mask', () => {
  const keys = Object.keys(net.nodes), scoped = setNodeFx(net, [keys[0]], { effects: 1, texture: 0.75 });
  scoped.fx = { ...DEFAULT_NET_FX, scope: 'nodes' };
  assert.deepEqual(normalizeNetFx({ scope: 'nodes' }), { scope: 'nodes' });
  assert.deepEqual(normalizeNetFx({ effectsScope: 'nodes', textureScope: 'mesh' }), { scope: 'nodes' }, 'legacy per-tab scope maps to the shared scope');
  assert.deepEqual(panelFxKeys(scoped).slice(-2), ['effects', 'texture'], 'one node scope exposes both node amounts');
  assert.equal(normalizeNetFx({}), undefined, 'default whole-mesh scope stays implicit');

  const scene = buildScene(scoped, 80, 54, { quality: 'full', ss: 1 });
  assert.ok(scene.cells.some(cell => cell.nodeFx?.some(amount => amount > 0)), 'node amounts reach the tessellated colour field');
  const mask = rasterizeNodeFxMask(scene, 'effects');
  const alphas = mask.data.filter((_, index) => index % 4 === 3);
  assert.ok(alphas.some(alpha => alpha > 0), 'selected colours produce visible mask coverage');
  assert.ok(alphas.some(alpha => alpha === 0), 'unselected colours remain outside the mask');

  const project = projectWith(scoped), layer = project.layers[0];
  layer.effects = [{ id: 'fx1', type: 'brightness', enabled: true, params: { amount: 130 } }];
  layer.texture = { ...layer.texture, enabled: true, angle: 37 };
  const css = layerCss(layer, project, { rootSel: '.art', names: stableNames });
  assert.equal((css.match(/::before/g) ?? []).length, 1, 'the node-filter overlay is emitted once even with a texture');
  assert.match(css, /-webkit-mask-image: url\("data:image\/png;base64,/);
  const liveCss = layerCss(layer, project, { rootSel: '.art', names: stableNames, live: true });
  assert.doesNotMatch(liveCss, /::before|::after/, 'live node-scoped effects are painted by the mesh canvas, not layer pseudo-elements');
  const textureRule = /\.g-[\w-]+::after \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(textureRule, /background-image: url\("data:image\/svg\+xml,/);
  assert.doesNotMatch(textureRule, /transform: rotate/, 'rotated node textures do not rotate their mask');

  const svg = projectSvgParts(project);
  assert.match(svg.defs, /id="g1-node-effects"/);
  assert.match(svg.defs, /id="g1-node-texture"/);
  assert.match(svg.body, /mask="url\(#g1-node-texture\)"/);
  assert.doesNotMatch(svg.body, /<g[^>]*filter="url\(#g1-f\)"/, 'node scope does not filter the whole mesh group');
});

test('the baked image option is still there', () => {
  const project = projectWith(net, { gridMeshExport: 'baked' });
  assert.equal(netExportsAsCode(project), false);
  const out = layeredOutput(project);
  assert.doesNotMatch(out.html, /<canvas/);
  assert.match(out.css, /background-image:\s*url\("data:image\/png;base64,/);
  assert.match(out.css, /background-size: 100% 100%/);
  assert.equal(out.script, '');
  assert.equal(netScript(project), '');
});

test('flat CSS and SVG cannot run a script, so they stay baked and say so', () => {
  const flat = flatOutput(projectWith());
  assert.match(flat.properties, /data:image\/png;base64,/);
  assert.ok(flat.warnings.some(w => /baked image in flat CSS/.test(w) && /layered output/.test(w)), flat.warnings.join('\n'));
  assert.match(projectSvgParts(projectWith()).body, /<image [^>]*href="data:image\/png;base64,/);
});

test('exports that carry no script (shape paints) force the baked image', () => {
  const forced = withBakedGridMesh(projectWith());
  assert.equal(netExportsAsCode(forced), false);
  assert.equal(withBakedGridMesh(forced), forced, 'already baked: untouched');
  assert.match(layeredOutput(forced).css, /data:image\/png/);
});

test('every code export mode ships the runtime', () => {
  for (const mode of ['custom', 'website', 'background', 'overlay'] as const) {
    const pkg = buildCodeExportPackage(projectWith(), { mode, hostSelector: '.hero' });
    assert.match(pkg.html, /<canvas class="net-mesh" data-sf-net="/, `${mode}: canvas`);
    assert.match(pkg.javascript, /mountNetMeshes/, `${mode}: script`);
    assert.doesNotMatch(pkg.html + pkg.css + pkg.javascript, /data:image\/png/, `${mode}: no baked image`);
    const jsFile = Object.entries(pkg.files).find(([name]) => /\.js$/.test(name));
    assert.ok(jsFile && /mountNetMeshes/.test(jsFile[1]), `${mode}: a .js file carries the runtime`);
  }
  for (const mode of ['custom', 'website', 'background', 'overlay'] as const) {
    const readme = buildCodeExportPackage(projectWith(), { mode, hostSelector: '.hero' }).files['README.md'];
    assert.match(readme, /## Grid mesh/, `${mode}: README explains the mesh canvas`);
    assert.match(readme, /Baked image/, `${mode}: README names the baked option`);
  }
  assert.doesNotMatch(buildCodeExportPackage(projectWith(net, { gridMeshExport: 'baked' }), { mode: 'custom' }).files['README.md'], /## Grid mesh/);
  const baked = buildCodeExportPackage(projectWith(net, { gridMeshExport: 'baked' }), { mode: 'custom' });
  assert.match(baked.css, /data:image\/png;base64,/);
  assert.doesNotMatch(baked.javascript, /mountNetMeshes/);
});

test('the runtime is wrapped so the same text can run in a worker', () => {
  const script = netScript(projectWith());
  const from = script.indexOf('function sfNetRuntime() {'), to = script.indexOf('\nvar SFNet = sfNetRuntime();');
  assert.ok(from > 0 && to > from);
  const factory = script.slice(from, to);
  // exactly what the page hands to `new Worker`: '(' + sfNetRuntime.toString() + ')().serve(self);'
  const posted: { id: number; w: number; h: number; pixels: ArrayBuffer }[] = [];
  const scope = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: (message: unknown) => { posted.push(message as never); } };
  new Function('self', `(${factory})().serve(self);`)(scope);
  scope.onmessage!({ data: { type: 'init', net } });
  scope.onmessage!({ data: { type: 'frame', id: 9, w: 32, h: 20, time: 1 } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].id, 9);
  assert.equal(Buffer.compare(Buffer.from(posted[0].pixels), Buffer.from(renderNetPixels(net, 32, 20, { quality: 'draft', time: 1 }).data.buffer)), 0);
});

test('a blurred layer keeps the canvas artwork-sized and centred', () => {
  const layer = newLayer('linear', { name: 'Grid', net });
  layer.effects = [{ id: 'e1', type: 'blur', enabled: true, params: { radius: 60 } } as never];
  const project = newProject({ canvas: { w: 1200, h: 800 }, layers: [layer] });
  const css = layeredOutput(project).css;
  const rule = /canvas\.net-mesh \{([^}]*)\}/.exec(css)?.[1] ?? '';
  const left = Number(/left: ([\d.]+)%/.exec(rule)?.[1]), width = Number(/width: ([\d.]+)%/.exec(rule)?.[1]);
  assert.ok(left > 0 && width < 100, rule);
  assert.ok(Math.abs(left * 2 + width - 100) < 0.01, 'centred: left + width + left = 100%');
});
