import { rasterizeMeshLayer } from '../engine/meshField';
import type { GradientLayer, GradientProject } from '../engine/model';
import runtimeSource from './halftoneRuntime.js?raw';
import { halftoneIsAnimated, usesHalftone } from './bridge';

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function encodeBytes(data: Uint8ClampedArray): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < data.length; i += chunkSize) {
    binary += String.fromCharCode(...data.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function usesAnimatedHalftone(layer: GradientLayer): boolean {
  return usesHalftone(layer) && halftoneIsAnimated(layer.halftone!);
}

export function halftoneCanvasHtml(layer: GradientLayer, project: GradientProject): string {
  if (!usesAnimatedHalftone(layer)) return '';
  const doc = layer.halftone!;
  const source = doc.sourceLayerId
    ? project.layers.find(candidate => candidate.id === doc.sourceLayerId && candidate.type === 'mesh' && !candidate.text)
    : undefined;
  const raster = source ? rasterizeMeshLayer(source, project.canvas.w, project.canvas.h) : undefined;
  const config = {
    doc,
    W: project.canvas.w,
    H: project.canvas.h,
    ...(raster ? { sourceRaster: { w: raster.w, h: raster.h, key: raster.key, data: encodeBytes(raster.data) } } : {}),
  };
  return `<canvas data-sf-halftone="${escapeAttribute(JSON.stringify(config))}" aria-hidden="true"></canvas>`;
}

export function halftoneCanvasCss(selector: string, bleed: number): string {
  const share = 1 / (1 + 2 * bleed);
  const r3 = (value: number) => String(Math.round(value * 1000) / 1000);
  return `${selector} > canvas[data-sf-halftone] {
  position: absolute;
  left: ${r3(bleed * share * 100)}%;
  top: ${r3(bleed * share * 100)}%;
  width: ${r3(share * 100)}%;
  height: ${r3(share * 100)}%;
  display: block;
  pointer-events: none;
}`;
}

export function halftoneScript(project: GradientProject): string {
  return project.layers.some(usesAnimatedHalftone) ? runtimeSource.trim() : '';
}
