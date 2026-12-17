import { memo, useMemo, type CSSProperties } from 'react';
import { pathOfShape, type ShapeModel } from '../../lib/shape/geometry';
import { paintedMarkup, paintedTextMarkup } from '../../lib/shape/paintMarkup';
import TextArtboardObject from './TextArtboardObject';

/** Freehand drawings show their real stroke (colour, width, round caps) instead of the editor's outline style. */
export const inkStyleOf = (shape: ShapeModel): CSSProperties | undefined => shape.ink
  ? { stroke: shape.stroke, strokeWidth: shape.strokeWidth, vectorEffect: 'none', strokeLinecap: 'round', strokeLinejoin: 'round', fillOpacity: 1 }
  : undefined;

/** A non-active shape on the page: drawn flat (fill + gradient), no handles. Tap it to make it the active shape. */
const StaticShape = memo(function StaticShape({ shape }: { shape: ShapeModel }) {
  const d = useMemo(() => pathOfShape(shape), [shape.points, shape.extra, shape.closed, shape.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const painted = useMemo(() => paintedMarkup(shape), [shape.paint, shape.points, shape.extra, shape.closed, shape.kind, shape.box, shape.frame, shape.strokeWidth, shape.fillRule, shape.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const paintedText = useMemo(() => paintedTextMarkup(shape), [shape.text, shape.paint, shape.points, shape.id]);
  return <g className="shape-other" data-shape-id={shape.id} data-testid="other-shape">
    {shape.text ? <>
      <TextArtboardObject text={shape.text} points={shape.points} />
      {paintedText && <g pointerEvents="none"><defs dangerouslySetInnerHTML={{ __html: paintedText.defs }} /><g dangerouslySetInnerHTML={{ __html: paintedText.body }} /></g>}
    </> : <>
      {painted && <g transform={`translate(${painted.x} ${painted.y})`} pointerEvents="none"><defs dangerouslySetInnerHTML={{ __html: painted.defs }} /><g dangerouslySetInnerHTML={{ __html: painted.body }} /></g>}
      <path className={`shape-fill other${painted ? ' painted' : ''}`} d={d} style={painted ? undefined : { fill: shape.fill, ...inkStyleOf(shape) }} fillRule={shape.fillRule} />
    </>}
  </g>;
});
export default StaticShape;
