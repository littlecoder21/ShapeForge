import { outputOf, type GradientLayer, type GradientProject } from '../engine/model';
import { usesNet } from './bridge';
import { canvasFilterTemplate } from './effects';
import netRuntimeSource from './netRuntime.js?raw';
import type { NetExportConfig } from './netRuntimeEntry';
import { normalizeNet } from './normalize';
import type { NetEffect, NetMesh } from './types';
import type { LayerAnimation } from '../engine/model';

/* ═══════════ Grid mesh in exported code ═══════════
 * Two ways to carry a grid mesh into layered / website / section code (Output settings → "Grid mesh in code"):
 *   • baked  the mesh as a PNG data URI used as the layer background: works without script, but it is an image, not code
 *   • code   the layer holds a <canvas data-sf-net="{mesh}"> and the page script (netRuntime.js, the studio's own renderer) paints it
 *            at the canvas's real pixel size: no image data anywhere in the export, always sharp, and animated deformations play
 * Flat CSS (one `background:` declaration) and SVG cannot run a script, so they always use the baked image.
 */

/** True when grid-mesh layers are exported as code (the default) and not as a baked image. */
export const netExportsAsCode = (project: { output?: GradientProject['output'] }): boolean => outputOf(project).gridMeshExport !== 'baked';

/** A layer the exported page paints with the runtime script. */
export const usesNetCode = (layer: GradientLayer, project: { output?: GradientProject['output'] }): boolean => usesNet(layer) && netExportsAsCode(project);

/** The same project with grid meshes forced to the baked image, for exports that cannot carry a script. */
export const withBakedGridMesh = <T extends { output?: GradientProject['output'] }>(project: T): T =>
  netExportsAsCode(project) ? ({ ...project, output: { ...project.output, gridMeshExport: 'baked' } } as T) : project;

/** What the page script needs to paint one mesh: the mesh itself (normalised, so it is identical to what the studio renders) plus the
 *  canvas filters of its region / cell effects, resolved here because an exported page has no effect registry. */
export function netExportConfig(net: NetMesh, canvas: { w: number; h: number }, animation?: LayerAnimation): NetExportConfig {
  const clean = normalizeNet(JSON.parse(JSON.stringify(net))) ?? (JSON.parse(JSON.stringify(net)) as NetMesh);
  const resolve = (list?: NetEffect[]) => list?.forEach(effect => { const filter = canvasFilterTemplate(effect); if (filter) effect.filter = filter; });
  clean.regions.forEach(region => resolve(region.effects));
  Object.values(clean.cells ?? {}).forEach(cell => resolve(cell.effects));
  return { net: clean, w: canvas.w, h: canvas.h, animation };
}

export const netConfigJson = (layer: GradientLayer, canvas: { w: number; h: number }): string => JSON.stringify(netExportConfig(layer.net!, canvas, layer.anim));

const attributeEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The canvas element a grid-mesh layer carries in exported markup. Inert without the runtime script. */
export const netCanvasHtml = (layer: GradientLayer, canvas: { w: number; h: number }): string =>
  `<canvas class="net-mesh" data-sf-net="${attributeEscape(netConfigJson(layer, canvas))}"></canvas>`;

const r3 = (v: number) => String(Math.round(v * 1000) / 1000);

/** CSS that places that canvas over the layer. A layer with a blur is larger than the artwork (`bleed` on every side); the canvas
 *  stays exactly artwork-sized and centred, like the baked image does. */
export function netCanvasCss(selector: string, bleed = 0): string {
  const share = 1 / (1 + 2 * bleed);
  return `${selector} > canvas.net-mesh {\n  position: absolute;\n  left: ${r3(bleed * share * 100)}%;\n  top: ${r3(bleed * share * 100)}%;\n  width: ${r3(share * 100)}%;\n  height: ${r3(share * 100)}%;\n  display: block;\n  pointer-events: none;\n}`;
}

/** True when the project has a visible grid-mesh layer that is exported as code. */
export const hasNetCode = (project: GradientProject): boolean => netExportsAsCode(project) && project.layers.some(layer => layer.visible && usesNet(layer));

/** The runtime without its generated-file banner. */
const runtimeBody = () => netRuntimeSource.replace(/^\/\*[\s\S]*?\*\/\s*/, '').trim();

/** The page script, as a self-running snippet. Empty when no layer is exported as a mesh canvas. The runtime sits in a function so the
 *  very same text can be handed to a worker (animated meshes are drawn off the main thread). */
export function netScript(project: GradientProject): string {
  if (!hasNetCode(project)) return '';
  return `/* Grid mesh: paints the exported <canvas data-sf-net> elements with the studio's own renderer (no image data) */
(function () {
function sfNetRuntime() {
${runtimeBody()}
return SFNet;
}
var SFNet = sfNetRuntime();
function start() {
  SFNet.mountNetMeshes(document, { workerSource: function () { return '(' + sfNetRuntime.toString() + ')().serve(self);'; } });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();`;
}
