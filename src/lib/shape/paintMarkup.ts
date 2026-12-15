import { frameOf, pathFromPoints, translatePoints, ringsOf, type ShapeModel } from './geometry';
import { paintShowsFill, paintSvgParts, paintTextSvgParts } from './paint';

export type Painted = { defs: string; body: string; x: number; y: number };
export type PaintedText = NonNullable<ReturnType<typeof paintTextSvgParts>>;

/** SVG markup that paints a shape's gradient (null when it has none). Ids are unique per shape so many painted shapes can share a page. */
export function paintedMarkup(shape: ShapeModel): Painted | null {
  const pa = shape.paint && (shape.fill === 'none' ? { ...shape.paint, fill: false, css: false } : shape.paint);
  if (!pa || !(paintShowsFill(pa) || pa.stroke)) return null;
  const frame = frameOf(shape), rings = ringsOf(shape).map(r => translatePoints(r, -frame.x, -frame.y));
  const d = rings.map(r => pathFromPoints(r, shape.closed, shape.kind === 'path')).join(' ');
  return { ...paintSvgParts(pa, d, frame, shape.strokeWidth, `sfp-${shape.id ?? 'a'}`, shape.fillRule === 'evenodd'), x: frame.x, y: frame.y };
}

/** Paints editable text with the shape's gradient while keeping the text markup and geometry intact. */
export function paintedTextMarkup(shape: ShapeModel, offsetX = 0, offsetY = 0): PaintedText | null {
  return paintTextSvgParts(shape, offsetX, offsetY);
}
