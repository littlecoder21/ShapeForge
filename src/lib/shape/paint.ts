import { flatOutput, layeredOutput, needsLayered, selectorFor } from '../../gradient/engine/css';
import type { GradientProject } from '../../gradient/engine/model';
import { projectSvgParts } from '../../gradient/engine/svg';
import { withBakedGridMesh } from '../../gradient/net/netExport';
import { fmt, type Box, type ShapeModel } from './geometry';
import { textContentOf } from '../../shape/text/textContent';

/** A Gradient Studio project applied to a ShapeForge shape. The project stays fully editable. */
export interface ShapePaint { project: GradientProject; fill: boolean; stroke: boolean; css: boolean }

export const paintShowsFill = (p?: ShapePaint) => !!p && (p.fill || p.css);

/** SVG markup that paints the gradient inside the shape path `d` (frame-local coordinates). */
export function paintSvgParts(paint: ShapePaint, d: string, frame: Box, strokeWidth: number, uid = 'sfp', evenodd = false): { defs: string; body: string } {
  const parts = projectSvgParts(paint.project, uid);
  const sx = frame.w / paint.project.canvas.w, sy = frame.h / paint.project.canvas.h;
  const group = `<g transform="scale(${fmt(sx, 5)} ${fmt(sy, 5)})">${parts.body}</g>`;
  let defs = parts.defs, body = '';
  if (paintShowsFill(paint)) { defs += `<clipPath id="${uid}-clip"><path d="${d}"${evenodd ? ' clip-rule="evenodd"' : ''}/></clipPath>`; body += `<g clip-path="url(#${uid}-clip)">${group}</g>`; }
  if (paint.stroke) {
    const pad = strokeWidth * 2;
    defs += `<mask id="${uid}-mask" maskUnits="userSpaceOnUse" x="${fmt(-pad)}" y="${fmt(-pad)}" width="${fmt(frame.w + pad * 2)}" height="${fmt(frame.h + pad * 2)}"><path d="${d}" fill="none" stroke="#fff" stroke-width="${strokeWidth}"/></mask>`;
    body += `<g mask="url(#${uid}-mask)">${group}</g>`;
  }
  return { defs, body };
}

/** Paints editable text with the shape's gradient while keeping the text markup and geometry intact. */
export function paintTextSvgParts(shape: ShapeModel, offsetX = 0, offsetY = 0): { defs: string; body: string } | null {
  const { text, paint } = shape;
  if (!text || !paint || !paint.fill || shape.points.length < 4 || !text.width || !text.height) return null;

  const origin = shape.points[0], topRight = shape.points[1], bottomLeft = shape.points[3];
  const a = (topRight.x - origin.x) / text.width, b = (topRight.y - origin.y) / text.width;
  const c = (bottomLeft.x - origin.x) / text.height, d = (bottomLeft.y - origin.y) / text.height;
  const uid = `sfp-text-${shape.id ?? 'shape'}`;
  const parts = projectSvgParts(paint.project, uid);
  const mask = `<mask id="${uid}-mask" maskUnits="userSpaceOnUse" x="${fmt(-text.width)}" y="${fmt(-text.height)}" width="${fmt(text.width * 3)}" height="${fmt(text.height * 3)}" style="mask-type:alpha"><svg x="0" y="0" width="${fmt(text.width)}" height="${fmt(text.height)}" viewBox="0 0 ${fmt(text.width)} ${fmt(text.height)}" preserveAspectRatio="none" overflow="visible">${textContentOf(text)}</svg></mask>`;
  const transform = `matrix(${fmt(a, 5)} ${fmt(b, 5)} ${fmt(c, 5)} ${fmt(d, 5)} ${fmt(origin.x - offsetX)} ${fmt(origin.y - offsetY)})`;
  const scale = `scale(${fmt(text.width / paint.project.canvas.w, 5)} ${fmt(text.height / paint.project.canvas.h, 5)})`;
  return {
    defs: parts.defs + mask,
    body: `<g transform="${transform}"><g transform="${scale}" mask="url(#${uid}-mask)">${parts.body}</g></g>`,
  };
}

/** CSS for the HTML + CSS / React exports when the gradient is used as the element background. */
export function paintCss(paint: ShapePaint, ratio: string, clip: string) {
  const project = paint.project;
  if (!needsLayered(project)) {
    const flat = flatOutput(project);
    const body = flat.properties.split('\n').map(l => `  ${l}`).join('\n');
    return { html: '<div class="shape"></div>', css: `.shape {\n  width: 100%;\n  aspect-ratio: ${ratio};\n  ${clip}\n${body}\n}` };
  }
  // shape paints carry no page script, so a grid mesh stays a baked image here
  const layered = layeredOutput(withBakedGridMesh(project)), root = selectorFor(project);
  const inner = layered.html.split('\n').map(l => `  ${l}`).join('\n');
  return {
    html: `<div class="shape">\n${inner}\n</div>`,
    css: `.shape {\n  position: relative;\n  width: 100%;\n  aspect-ratio: ${ratio};\n  overflow: hidden;\n  ${clip}\n}\n\n.shape ${root.sel} {\n  width: 100%;\n  height: 100%;\n  min-height: 0;\n}\n\n${layered.css}`,
  };
}
