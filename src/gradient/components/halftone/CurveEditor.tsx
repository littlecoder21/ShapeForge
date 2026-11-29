import { useRef, type KeyboardEvent as RKeyEvent, type PointerEvent as RPointerEvent } from 'react';
import { Seg } from '../../../shared/controls';
import { clamp, curveSamples } from '../../halftone/math';
import { CURVE_KINDS, type CurveKind, type CurveSpec } from '../../halftone/types';
import { Num, Tog } from './kit';

const SIZE = 168, PAD = 12, INNER = SIZE - PAD * 2;
const BEZIER_OF: Partial<Record<CurveKind, [number, number, number, number]>> = {
  linear: [0.25, 0.25, 0.75, 0.75], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1], 's-curve': [0.72, 0, 0.28, 1],
};
const px = (x: number) => PAD + x * INNER, py = (y: number) => PAD + (1 - y) * INNER;

/** Visual response-curve editor: input value (x) → output value (y). Presets, or drag the two Bézier handles. */
export default function CurveEditor({ curve, onChange, title = 'Response curve', disabled }: { curve: CurveSpec; onChange: (c: CurveSpec) => void; title?: string; disabled?: boolean }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<1 | 2 | null>(null);
  const bezier = curve.kind === 'bezier';
  const pts = curveSamples(curve, 64).map(([x, y]) => `${px(x).toFixed(1)},${py(y).toFixed(1)}`).join(' ');

  const asBezier = (): CurveSpec => {
    if (bezier) return curve;
    const [x1, y1, x2, y2] = BEZIER_OF[curve.kind] ?? BEZIER_OF.linear!;
    return { ...curve, kind: 'bezier', x1, y1, x2, y2 };
  };
  const at = (e: RPointerEvent) => {
    const r = svg.current!.getBoundingClientRect(), k = SIZE / r.width;
    return { x: clamp(((e.clientX - r.left) * k - PAD) / INNER), y: clamp(1 - ((e.clientY - r.top) * k - PAD) / INNER) };
  };
  const move = (e: RPointerEvent) => {
    if (!drag.current || disabled) return;
    const p = at(e), base = asBezier(), r = (v: number) => Math.round(v * 100) / 100;
    onChange(drag.current === 1 ? { ...base, x1: r(p.x), y1: r(p.y) } : { ...base, x2: r(p.x), y2: r(p.y) });
  };
  const grab = (which: 1 | 2) => (e: RPointerEvent) => {
    if (disabled) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = which;
    if (!bezier) onChange(asBezier());
    e.stopPropagation();
  };
  const key = (which: 1 | 2) => (e: RKeyEvent) => {
    const d = e.shiftKey ? 0.1 : 0.02, base = asBezier();
    const dx = e.key === 'ArrowRight' ? d : e.key === 'ArrowLeft' ? -d : 0, dy = e.key === 'ArrowUp' ? d : e.key === 'ArrowDown' ? -d : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    const c = (v: number) => Math.round(clamp(v) * 100) / 100;
    onChange(which === 1 ? { ...base, x1: c(base.x1 + dx), y1: c(base.y1 + dy) } : { ...base, x2: c(base.x2 + dx), y2: c(base.y2 + dy) });
  };

  return <div className="ht-curve">
    <div className="field-label"><span>{title}</span><span>{curve.kind === 'bezier' ? `${curve.x1}, ${curve.y1}, ${curve.x2}, ${curve.y2}` : curve.kind}</span></div>
    <svg ref={svg} viewBox={`0 0 ${SIZE} ${SIZE}`} className="ht-curve-svg" onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} role="group" aria-label={`${title} editor`}>
      <rect x={PAD} y={PAD} width={INNER} height={INNER} className="ht-curve-box" />
      {[0.25, 0.5, 0.75].map(g => <g key={g}><line x1={px(g)} x2={px(g)} y1={PAD} y2={PAD + INNER} className="ht-curve-grid" /><line y1={py(g)} y2={py(g)} x1={PAD} x2={PAD + INNER} className="ht-curve-grid" /></g>)}
      <line x1={px(0)} y1={py(0)} x2={px(1)} y2={py(1)} className="ht-curve-diag" />
      {bezier && <>
        <line x1={px(0)} y1={py(0)} x2={px(curve.x1)} y2={py(curve.y1)} className="ht-curve-arm" />
        <line x1={px(1)} y1={py(1)} x2={px(curve.x2)} y2={py(curve.y2)} className="ht-curve-arm" />
      </>}
      <polyline points={pts} className="ht-curve-line" />
      {curve.kind === 'threshold' && <line x1={px(curve.threshold)} x2={px(curve.threshold)} y1={PAD} y2={PAD + INNER} className="ht-curve-arm" />}
      {bezier && <>
        <circle cx={px(curve.x1)} cy={py(curve.y1)} r={9} className="ht-curve-handle" tabIndex={0} role="slider" aria-label="Control point 1 (arrow keys move it)" aria-valuetext={`${curve.x1}, ${curve.y1}`} onPointerDown={grab(1)} onKeyDown={key(1)} />
        <circle cx={px(curve.x2)} cy={py(curve.y2)} r={9} className="ht-curve-handle" tabIndex={0} role="slider" aria-label="Control point 2 (arrow keys move it)" aria-valuetext={`${curve.x2}, ${curve.y2}`} onPointerDown={grab(2)} onKeyDown={key(2)} />
      </>}
      <text x={PAD} y={SIZE - 1} className="ht-curve-axis">in</text>
      <text x={1} y={PAD + 6} className="ht-curve-axis">out</text>
    </svg>
    <Seg<CurveKind> value={curve.kind} onChange={kind => onChange({ ...curve, kind })} options={CURVE_KINDS.map(k => ({ id: k.id, label: k.label.replace('Custom ', '').replace('Ease ', 'Ease ') }))} label={`${title} type`} />
    {!bezier && !['threshold', 'step'].includes(curve.kind) && <button type="button" className="btn small" disabled={disabled} onClick={() => onChange(asBezier())}>Edit as Bézier</button>}
    {curve.kind === 'threshold' && <Num label="Threshold" value={curve.threshold} min={0} max={1} step={0.01} def={0.5} onChange={threshold => onChange({ ...curve, threshold })} />}
    {curve.kind === 'step' && <Num label="Steps" value={curve.steps} min={2} max={32} step={1} def={5} onChange={steps => onChange({ ...curve, steps })} />}
    <Tog label="Invert curve" checked={curve.invert} onChange={invert => onChange({ ...curve, invert })} />
  </div>;
}
