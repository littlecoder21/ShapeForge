import { useRef, type KeyboardEvent as RKeyEvent, type PointerEvent as RPointerEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { curveLoopPoints } from '../../halftone/masks';
import { clamp } from '../../halftone/math';
import type { ZoneCurvePoint } from '../../halftone/types';

const SIZE = 168, RANGE = 1.25;
const px = (x: number) => ((x + RANGE) / (RANGE * 2)) * SIZE;
const py = (y: number) => ((RANGE - y) / (RANGE * 2)) * SIZE;

/** Drag the outline anchors to make a closed, smoothly curved zone shape. */
export default function CurveShapeEditor({ points, onChange }: { points: ZoneCurvePoint[]; onChange: (points: ZoneCurvePoint[]) => void }) {
  const svg = useRef<SVGSVGElement>(null), drag = useRef<number | null>(null);
  const at = (e: RPointerEvent): ZoneCurvePoint => {
    const bounds = svg.current!.getBoundingClientRect(), scale = SIZE / bounds.width;
    const x = ((e.clientX - bounds.left) * scale / SIZE) * RANGE * 2 - RANGE;
    const y = RANGE - ((e.clientY - bounds.top) * scale / SIZE) * RANGE * 2;
    return [Math.round(clamp(x, -1.5, 1.5) * 100) / 100, Math.round(clamp(y, -1.5, 1.5) * 100) / 100];
  };
  const outline = curveLoopPoints(points, 10).map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ');
  const move = (e: RPointerEvent) => {
    if (drag.current === null) return;
    const index = drag.current, next = at(e);
    onChange(points.map((point, i) => i === index ? next : point));
  };
  const nudge = (index: number) => (e: RKeyEvent<SVGCircleElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    onChange(points.map((point, i) => i === index ? [
      Math.round(clamp(point[0] + dx, -1.5, 1.5) * 100) / 100,
      Math.round(clamp(point[1] + dy, -1.5, 1.5) * 100) / 100,
    ] : point));
  };

  return <div className="ht-curve">
    <div className="field-label"><span>Curve outline</span><span>Drag points · arrow keys to fine-tune</span></div>
    <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} className="ht-curve-svg" role="group" aria-label="Custom curve shape editor"
      onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
      <rect width={SIZE} height={SIZE} className="ht-curve-box" />
      <line x1={SIZE / 2} x2={SIZE / 2} y1={0} y2={SIZE} className="ht-curve-grid" />
      <line y1={SIZE / 2} y2={SIZE / 2} x1={0} x2={SIZE} className="ht-curve-grid" />
      <polygon points={outline} className="ht-poly" />
      {points.map(([x, y], i) => <circle key={i} cx={px(x)} cy={py(y)} r={7} className="ht-curve-handle" tabIndex={0} role="slider"
        aria-label={`Curve point ${i + 1}`} aria-valuetext={`${x}, ${y}`}
        onPointerDown={e => { (e.currentTarget as Element).setPointerCapture(e.pointerId); drag.current = i; }}
        onKeyDown={nudge(i)} />)}
    </svg>
    <div className="btn-row">
      <button type="button" className="btn small" disabled={points.length >= 64} onClick={() => {
        const a = points[points.length - 1], b = points[0];
        onChange([...points, [Math.round(((a[0] + b[0]) / 2) * 100) / 100, Math.round(((a[1] + b[1]) / 2) * 100) / 100]]);
      }}><Plus />Add point</button>
      <button type="button" className="btn small" disabled={points.length <= 3} onClick={() => onChange(points.slice(0, -1))}><Trash2 />Remove last</button>
    </div>
  </div>;
}
