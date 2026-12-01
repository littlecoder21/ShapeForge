import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Eraser, Plus, Redo2, Trash2, Undo2 } from 'lucide-react';
import { Seg } from '../../../shared/controls';
import { defaultDensityOp, defaultDensityZone, defaultWarpItem, hid } from '../../halftone/defaults';
import {
  PAINT_TOOLS, PaintHistory, blurField, clearField, cloneField, decodePaint, defaultBrush, emptyField, encodePaint, invertField, isPaintEmpty, paintGrid, strokeSegment, stamp,
  type PaintBrush, type PaintField,
} from '../../halftone/paint';
import { renderHalftoneCanvas } from '../../halftone/render';
import {
  DENSITY_OPS, DENSITY_SOURCES, WARP_TYPES,
  type DensityConfig, type DensityOp, type DensityZone, type HalftoneLayer, type WarpConfig, type WarpItem, type WarpType,
} from '../../halftone/types';
import { Group, Note, Num, Pick, Tog, opts, type HT } from './kit';
import { InfluenceControls, ItemHead, ZoneControls, duplicateItem, moveItem, patchItem } from './Zones';

/* ═══════════ Warp section ═══════════
 * A composable stack of position transforms. Items run top to bottom; each one sees the points the previous ones produced.
 */

const MAX_WARP = 12, MAX_OPS = 16, MAX_ZONES = 12;

/** which controls make sense for which warp type (everything else is hidden so each item shows only what it uses) */
const WARP_PARAMS: Record<WarpType, (keyof WarpItem)[]> = {
  wave: ['amplitude', 'scale', 'frequency', 'direction', 'phase'],
  radial: ['amplitude', 'scale', 'frequency', 'phase', 'x', 'y', 'radius', 'falloff'],
  twist: ['x', 'y', 'radius'],
  turbulence: ['amplitude', 'scale', 'frequency', 'octaves', 'phase', 'seed'],
  curl: ['amplitude', 'scale', 'frequency', 'octaves', 'phase', 'seed'],
  pinch: ['x', 'y', 'radius', 'falloff'],
  bulge: ['x', 'y', 'radius', 'falloff'],
  perspective: ['direction', 'x', 'y'],
  stretch: ['direction', 'x', 'y', 'radius', 'falloff'],
  swirl: ['x', 'y', 'radius', 'falloff'],
  field: ['amplitude', 'fieldId'],
};

function WarpRow({ item, index, count, fields, onChange, onMove, onDuplicate, onReset, onRemove }: {
  item: WarpItem; index: number; count: number; fields: HalftoneLayer['fields'];
  onChange: (p: Partial<WarpItem>) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onReset: () => void; onRemove: () => void;
}) {
  const used = new Set(WARP_PARAMS[item.type]);
  const info = WARP_TYPES.find(w => w.id === item.type);
  return <div className="ht-card" data-testid={`ht-warp-${index}`}>
    <ItemHead title={`${index + 1}. ${info?.label ?? item.type}`} enabled={item.enabled} onEnabled={enabled => onChange({ enabled })}
      onUp={index > 0 ? () => onMove(-1) : undefined} onDown={index < count - 1 ? () => onMove(1) : undefined} onDuplicate={onDuplicate} onReset={onReset} onRemove={onRemove} />
    <Pick label="Type" value={item.type} options={WARP_TYPES.map(w => ({ id: w.id, label: w.label }))} onChange={type => onChange({ type })} />
    <Note>{info?.blurb}</Note>
    <Num label="Strength" value={item.strength} min={-3} max={3} step={0.01} def={1} onChange={strength => onChange({ strength })} hint="Negative values reverse the effect." />
    {used.has('amplitude') && <Num label="Amplitude" value={item.amplitude} min={0} max={300} step={0.5} unit="px" def={28} onChange={amplitude => onChange({ amplitude })} />}
    {used.has('scale') && <Num label="Scale (period)" value={item.scale} min={8} max={1500} step={1} unit="px" def={200} onChange={scale => onChange({ scale })} />}
    {used.has('frequency') && <Num label="Frequency" value={item.frequency} min={0.1} max={20} step={0.05} def={1} onChange={frequency => onChange({ frequency })} />}
    {used.has('direction') && <Num label="Direction" value={item.direction} min={-360} max={360} step={1} unit="°" def={0} onChange={direction => onChange({ direction })} />}
    {used.has('phase') && <Num label="Phase" value={item.phase} min={-720} max={720} step={1} unit="°" def={0} onChange={phase => onChange({ phase })} hint="Animate this with a “Warp phase” motion track." />}
    {used.has('octaves') && <Num label="Octaves" value={item.octaves} min={1} max={6} step={1} def={3} onChange={octaves => onChange({ octaves })} />}
    {used.has('x') && <Num label="Centre X" value={item.x} min={-50} max={150} step={0.5} unit="%" def={50} onChange={x => onChange({ x })} />}
    {used.has('y') && <Num label="Centre Y" value={item.y} min={-50} max={150} step={0.5} unit="%" def={50} onChange={y => onChange({ y })} />}
    {used.has('radius') && <Num label="Radius" value={item.radius} min={1} max={300} step={0.5} unit="%" def={45} onChange={radius => onChange({ radius })} />}
    {used.has('falloff') && <Pick label="Falloff" value={item.falloff} options={opts(['smooth', 'linear', 'gaussian', 'inverse', 'none'] as const)} onChange={falloff => onChange({ falloff })} />}
    {used.has('seed') && <Num label="Seed" value={item.seed} min={0} max={99999} step={1} def={3} onChange={seed => onChange({ seed })} />}
    {used.has('fieldId') && <>
      <Pick label="Field" value={item.fieldId} options={[{ id: '', label: 'All enabled fields' }, ...fields.map((f, i) => ({ id: f.id, label: `Field ${i + 1} · ${f.type}` }))]} onChange={fieldId => onChange({ fieldId })} />
      {fields.length === 0 && <Note tone="warn">Add a field in the Fields tab — a field warp pushes dots along its vectors.</Note>}
    </>}
    <Pick label="Combine with earlier items" value={item.blend} options={[{ id: 'add', label: 'Add' }, { id: 'replace', label: 'Replace' }, { id: 'max', label: 'Strongest wins' }, { id: 'average', label: 'Average' }]} onChange={blend => onChange({ blend })} />
    <InfluenceControls value={item.influence} onChange={influence => onChange({ influence })} label="Only warp inside a zone" />
  </div>;
}

export function WarpSection({ ht }: { ht: HT }) {
  const { sub, editSub } = ht, w = sub.warp;
  const setWarp = (p: Partial<WarpConfig>, key?: string) => editSub(s => ({ ...s, warp: { ...s.warp, ...p } }), key ?? `ht:warp:${Object.keys(p).join(',')}`);
  const setItem = (id: string, p: Partial<WarpItem>) => setWarp({ items: patchItem(w.items, id, p) }, `ht:warp:${id}:${Object.keys(p).join(',')}`);
  const add = (type: WarpType) => setWarp({ enabled: true, items: [...w.items, defaultWarpItem(type)].slice(0, MAX_WARP) });
  return <div className="ht-sec" data-testid="ht-warp">
    <Tog label="Enable warp stack" checked={w.enabled} onChange={enabled => setWarp({ enabled })} />
    <Note>Bend the whole dot layout with a stack of warps — waves, twists, lenses, turbulence, perspective and more. They run top to bottom and each sees the result of the ones above; tone, fields and flow are sampled where each dot ends up.</Note>
    <Tog label="Dots follow the warp (keep spacing and direction)" checked={w.follow} onChange={follow => setWarp({ follow })} />
    <Group title="Warp stack" hint={`${w.items.length} item${w.items.length === 1 ? '' : 's'}`}>
      {w.items.map((item, i) => <WarpRow key={item.id} item={item} index={i} count={w.items.length} fields={sub.fields}
        onChange={p => setItem(item.id, p)} onMove={dir => setWarp({ items: moveItem(w.items, item.id, dir) })}
        onDuplicate={() => setWarp({ items: duplicateItem(w.items, item.id, x => ({ ...x, id: hid('w') }), MAX_WARP) })}
        onReset={() => setWarp({ items: w.items.map(x => (x.id === item.id ? { ...defaultWarpItem(x.type), id: x.id } : x)) })}
        onRemove={() => setWarp({ items: w.items.filter(x => x.id !== item.id) })} />)}
      <label className="ht-pick"><span className="field-label">Add warp</span>
        <select className="generate-select" value="" aria-label="Add warp" disabled={w.items.length >= MAX_WARP} onChange={e => { if (e.target.value) add(e.target.value as WarpType); }}>
          <option value="">Choose…</option>
          {WARP_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
      </label>
      {w.items.length === 0 && <Note>Nothing here yet — add a Wave, Twist, Turbulence or Bulge to start.</Note>}
      {w.items.length > 0 && <div className="btn-row"><button type="button" className="btn small danger" onClick={() => setWarp({ items: [] })}><Trash2 />Clear stack</button></div>}
    </Group>
    <Note>Drag the warp centre handles (cyan) on the canvas to place twists, lenses and swirls directly.</Note>
  </div>;
}

/* ═══════════ Density section ═══════════ */

const OP_SOURCE_USES = (src: DensityOp['source']) => ({
  scale: ['noise', 'ridged', 'cellular', 'stripes', 'waves', 'checker'].includes(src),
  angle: ['linear', 'stripes', 'waves', 'angular'].includes(src),
  centre: ['radial', 'angular'].includes(src),
  seed: ['noise', 'ridged', 'cellular', 'random'].includes(src),
});

function OpRow({ op, index, count, onChange, onMove, onDuplicate, onReset, onRemove }: {
  op: DensityOp; index: number; count: number;
  onChange: (p: Partial<DensityOp>) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onReset: () => void; onRemove: () => void;
}) {
  const info = DENSITY_OPS.find(o => o.id === op.type), uses = OP_SOURCE_USES(op.source), t = op.type;
  const takesAmount = !['invert', 'threshold', 'smooth', 'quantize', 'clamp', 'remap'].includes(t);
  return <div className="ht-card" data-testid={`ht-op-${index}`}>
    <ItemHead title={`${index + 1}. ${info?.label ?? t}`} enabled={op.enabled} onEnabled={enabled => onChange({ enabled })}
      onUp={index > 0 ? () => onMove(-1) : undefined} onDown={index < count - 1 ? () => onMove(1) : undefined} onDuplicate={onDuplicate} onReset={onReset} onRemove={onRemove} />
    <Pick label="Operation" value={t} options={DENSITY_OPS.map(o => ({ id: o.id, label: o.label }))} onChange={type => onChange({ type })} />
    <Note>{info?.blurb}</Note>
    {takesAmount && <Num label="Amount" value={op.amount} min={t === 'offset' ? -1 : 0} max={t === 'offset' ? 1 : 2} step={0.01} def={0.5} onChange={amount => onChange({ amount })} />}
    {(takesAmount || t === 'invert' || t === 'smooth') && <>
      <Pick label="Driven by" value={op.source} options={DENSITY_SOURCES.map(s => ({ id: s.id, label: s.label }))} onChange={source => onChange({ source })} />
      {uses.scale && <Num label="Scale" value={op.scale} min={8} max={2000} step={1} unit="px" def={220} onChange={scale => onChange({ scale })} />}
      {uses.angle && <Num label="Angle" value={op.angle} min={-360} max={360} step={1} unit="°" def={0} onChange={angle => onChange({ angle })} />}
      {uses.seed && <Num label="Seed" value={op.seed} min={0} max={99999} step={1} def={5} onChange={seed => onChange({ seed })} />}
      {op.source !== 'none' && <Tog label="Invert the source" checked={op.invert} onChange={invert => onChange({ invert })} />}
    </>}
    {(t === 'falloff' || uses.centre) && <>
      <Num label="Centre X" value={op.cx} min={-50} max={150} step={0.5} unit="%" def={50} onChange={cx => onChange({ cx })} />
      <Num label="Centre Y" value={op.cy} min={-50} max={150} step={0.5} unit="%" def={50} onChange={cy => onChange({ cy })} />
      <Num label="Radius" value={op.radius} min={1} max={300} step={0.5} unit="%" def={45} onChange={radius => onChange({ radius })} />
    </>}
    {t === 'threshold' && <><Num label="Threshold" value={op.threshold} min={0} max={1} step={0.01} def={0.5} onChange={threshold => onChange({ threshold })} /><Num label="Softness" value={op.softness} min={0} max={0.5} step={0.01} def={0.1} onChange={softness => onChange({ softness })} /></>}
    {t === 'quantize' && <Num label="Steps" value={op.steps} min={2} max={16} step={1} def={4} onChange={steps => onChange({ steps })} />}
    {(t === 'remap' || t === 'clamp') && <>
      <Num label={t === 'remap' ? 'Input low' : 'Minimum'} value={op.lo} min={0} max={2} step={0.01} def={0} onChange={lo => onChange({ lo })} />
      <Num label={t === 'remap' ? 'Input high' : 'Maximum'} value={op.hi} min={0} max={2} step={0.01} def={1} onChange={hi => onChange({ hi })} />
    </>}
    {t === 'remap' && <>
      <Num label="Output low" value={op.outLo} min={0} max={2} step={0.01} def={0} onChange={outLo => onChange({ outLo })} />
      <Num label="Output high" value={op.outHi} min={0} max={2} step={0.01} def={1} onChange={outHi => onChange({ outHi })} />
    </>}
    <InfluenceControls value={op.influence} onChange={influence => onChange({ influence })} label="Only inside a zone" />
  </div>;
}

function ZoneRow({ z, index, count, onChange, onMove, onDuplicate, onRemove }: {
  z: DensityZone; index: number; count: number;
  onChange: (p: Partial<DensityZone>) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void;
}) {
  return <div className="ht-card" data-testid={`ht-dzone-${index}`}>
    <ItemHead title={`${index + 1}. Zone · ${z.zone.shape}`} enabled={z.enabled} onEnabled={enabled => onChange({ enabled })}
      onUp={index > 0 ? () => onMove(-1) : undefined} onDown={index < count - 1 ? () => onMove(1) : undefined} onDuplicate={onDuplicate} onRemove={onRemove} />
    <ZoneControls zone={z.zone} onChange={p => onChange({ zone: { ...z.zone, ...p } })} />
    <Pick label="Blend" value={z.blend} options={[
      { id: 'multiply', label: 'Multiply (× multiplier + offset)' }, { id: 'add', label: 'Add (+ offset)' }, { id: 'replace', label: 'Replace (absolute density)' },
      { id: 'max', label: 'Maximum' }, { id: 'min', label: 'Minimum' },
    ]} onChange={blend => onChange({ blend })} />
    <Num label="Strength" value={z.strength} min={0} max={1} step={0.01} def={1} onChange={strength => onChange({ strength })} />
    {(z.blend === 'multiply' || z.blend === 'max' || z.blend === 'min') && <Num label="Multiplier" value={z.multiplier} min={0} max={4} step={0.01} def={0.4} onChange={multiplier => onChange({ multiplier })} />}
    <Num label="Offset" value={z.offset} min={-2} max={2} step={0.01} def={0} onChange={offset => onChange({ offset })} hint="Density above 1 adds finer infill dots." />
  </div>;
}

/* ───────────── density painting ───────────── */

const HEAT: Record<string, [number, number, number]> = { dPlus: [61, 220, 151], dMinus: [255, 93, 115], size: [90, 169, 255], spacing: [255, 209, 102] };

function drawHeat(canvas: HTMLCanvasElement, f: PaintField) {
  canvas.width = f.w; canvas.height = f.h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const img = ctx.createImageData(f.w, f.h);
  for (let i = 0; i < f.w * f.h; i++) {
    const dv = f.density[i], sv = f.size[i], pv = f.spacing[i], a = Math.abs(dv), b = Math.abs(sv), c = Math.abs(pv), m = Math.max(a, b, c);
    if (!m) continue;
    const col = m === a ? (dv > 0 ? HEAT.dPlus : HEAT.dMinus) : m === b ? HEAT.size : HEAT.spacing;
    img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = Math.min(205, Math.round((m / 127) * 230));
  }
  ctx.putImageData(img, 0, 0);
}

function PaintPad({ ht }: { ht: HT }) {
  const { sub, canvas, doc, editSub } = ht, d = sub.density;
  const [brush, setBrush] = useState<PaintBrush>(() => defaultBrush());
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [, bump] = useState(0);
  const baseRef = useRef<HTMLCanvasElement>(null), heatRef = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null);
  const history = useRef<PaintHistory | null>(null);
  const work = useRef<PaintField | null>(null), baseline = useRef<PaintField | null>(null), last = useRef<{ x: number; y: number } | null>(null);
  if (!history.current) history.current = new PaintHistory(d.paint);
  const grid = useMemo(() => paintGrid(canvas.w, canvas.h), [canvas.w, canvas.h]);
  const PAD_W = 320, padH = Math.max(60, Math.round((PAD_W * canvas.h) / Math.max(1, canvas.w)));

  const writePaint = useCallback((paint: DensityConfig['paint'], key?: string) => editSub(s => ({ ...s, density: { ...s.density, paint, paintEnabled: true } }), key), [editSub]);
  const fieldNow = useCallback((): PaintField => (isPaintEmpty(d.paint) ? emptyField(grid.w, grid.h) : decodePaint(d.paint)), [d.paint, grid.w, grid.h]);

  // the pad shows the real halftone (draft quality) under the painted map, so every stroke is visible in context
  useEffect(() => {
    const el = baseRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      try {
        el.width = PAD_W * 2; el.height = padH * 2;
        renderHalftoneCanvas(el, { ...doc, layers: doc.layers.map(l => (l.id === sub.id ? l : { ...l, visible: false })) }, { W: canvas.w, H: canvas.h, time: doc.time, pointer: doc.pointer, scale: (PAD_W * 2) / canvas.w, draft: true });
      } catch { /* a transient invalid state never breaks the pad */ }
    });
    return () => cancelAnimationFrame(raf);
  }, [doc, sub.id, canvas.w, canvas.h, padH]);
  useEffect(() => { if (heatRef.current) drawHeat(heatRef.current, work.current ?? fieldNow()); }, [d.paint, fieldNow]);

  const pos = (e: RPointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * canvas.w, y: ((e.clientY - r.top) / r.height) * canvas.h };
  };
  const down = (e: RPointerEvent<HTMLDivElement>) => {
    if (ht.locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pos(e), f = fieldNow();
    work.current = f; baseline.current = cloneField(f); last.current = p;
    stamp(f, brush, p.x, p.y, canvas.w, canvas.h, baseline.current);
    writePaint(encodePaint(f), 'ht:paint:stroke');
    if (heatRef.current) drawHeat(heatRef.current, f);
  };
  const move = (e: RPointerEvent<HTMLDivElement>) => {
    const p = pos(e), r = box.current!.getBoundingClientRect();
    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top });
    const f = work.current;
    if (!f || !last.current) return;
    strokeSegment(f, brush, last.current.x, last.current.y, p.x, p.y, canvas.w, canvas.h, baseline.current);
    last.current = p;
    writePaint(encodePaint(f), 'ht:paint:stroke');
    if (heatRef.current) drawHeat(heatRef.current, f);
  };
  const up = () => {
    const f = work.current;
    if (f) { history.current!.push(encodePaint(f)); bump(n => n + 1); }
    work.current = null; baseline.current = null; last.current = null;
  };
  const apply = (fn: (f: PaintField) => void, label: string) => {
    if (ht.locked) return;
    const f = fieldNow();
    fn(f);
    const m = encodePaint(f);
    history.current!.push(m); writePaint(m, `ht:paint:${label}`); bump(n => n + 1);
  };
  const step = (dir: 'undo' | 'redo') => {
    const m = dir === 'undo' ? history.current!.undo() : history.current!.redo();
    if (m) { writePaint(m); bump(n => n + 1); }
  };
  const R = (brush.radius / 100) * Math.min(canvas.w, canvas.h);
  const radiusPx = box.current ? (R / canvas.w) * box.current.getBoundingClientRect().width : (R / canvas.w) * PAD_W;
  const sized = brush.tool === 'size' || brush.tool === 'spacing';

  return <div className="ht-stack" data-testid="ht-paint">
    <div className="ht-chips" role="group" aria-label="Brush tool">
      {PAINT_TOOLS.map(t => <button type="button" key={t.id} className={`chip ${brush.tool === t.id ? 'active' : ''}`} aria-pressed={brush.tool === t.id} title={t.blurb} onClick={() => setBrush(b => ({ ...b, tool: t.id }))}>{t.label.replace(' density', '')}</button>)}
    </div>
    <Note>{PAINT_TOOLS.find(t => t.id === brush.tool)?.blurb}</Note>
    <div ref={box} className="ht-pad" style={{ aspectRatio: `${canvas.w} / ${canvas.h}` }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => setCursor(null)} role="application" aria-label="Density paint pad: drag to paint">
      <canvas ref={baseRef} className="ht-pad-base" aria-hidden="true" />
      <canvas ref={heatRef} className="ht-pad-heat" aria-hidden="true" />
      {cursor && <i className="ht-pad-brush" style={{ left: cursor.x, top: cursor.y, width: radiusPx * 2, height: radiusPx * 2 }} />}
    </div>
    <Num label="Brush size" value={brush.radius} min={1} max={40} step={0.5} unit="%" def={9} onChange={radius => setBrush(b => ({ ...b, radius }))} />
    <Num label="Strength" value={brush.strength} min={0.02} max={1} step={0.01} def={0.5} onChange={strength => setBrush(b => ({ ...b, strength }))} />
    <Num label="Hardness" value={brush.hardness} min={0} max={1} step={0.01} def={0.25} onChange={hardness => setBrush(b => ({ ...b, hardness }))} />
    {sized && <Seg value={brush.sign} label="Brush direction" onChange={sign => setBrush(b => ({ ...b, sign }))} options={[{ id: 1, label: 'Add' }, { id: -1, label: 'Subtract' }]} />}
    <div className="btn-row">
      <button type="button" className="btn small" onClick={() => step('undo')} disabled={!history.current.canUndo} aria-label="Undo paint"><Undo2 />Undo</button>
      <button type="button" className="btn small" onClick={() => step('redo')} disabled={!history.current.canRedo} aria-label="Redo paint"><Redo2 />Redo</button>
      <button type="button" className="btn small" onClick={() => apply(f => invertField(f, ['density']), 'invert')}>Invert</button>
      <button type="button" className="btn small" onClick={() => apply(f => blurField(f, 2), 'blur')}>Blur map</button>
      <button type="button" className="btn small danger" onClick={() => apply(f => clearField(f), 'clear')} disabled={isPaintEmpty(d.paint)}><Eraser />Clear</button>
    </div>
  </div>;
}

export function DensitySection({ ht }: { ht: HT }) {
  const { sub, editSub } = ht, d = sub.density;
  const setD = (p: Partial<DensityConfig>, key?: string) => editSub(s => ({ ...s, density: { ...s.density, ...p } }), key ?? `ht:density:${Object.keys(p).join(',')}`);
  const setOp = (id: string, p: Partial<DensityOp>) => setD({ ops: patchItem(d.ops, id, p) }, `ht:op:${id}:${Object.keys(p).join(',')}`);
  const setZone = (id: string, p: Partial<DensityZone>) => setD({ zones: patchItem(d.zones, id, p) }, `ht:dz:${id}:${Object.keys(p).join(',')}`);
  return <div className="ht-sec" data-testid="ht-density">
    <Tog label="Enable density operations and zones" checked={d.enabled} onChange={enabled => setD({ enabled })} />
    <Note>Density decides which dots of the pattern survive. Operations and zones stack on the pattern’s own density; painting below always works, even with this switched off. Values above 1 add finer infill dots.</Note>
    <Tog label="Allow density above 1 to add infill dots" checked={d.infill} onChange={infill => setD({ infill })} />

    <Group title="Operations" hint={`${d.ops.length} in the stack`}>
      {d.ops.map((op, i) => <OpRow key={op.id} op={op} index={i} count={d.ops.length} onChange={p => setOp(op.id, p)} onMove={dir => setD({ ops: moveItem(d.ops, op.id, dir) })}
        onDuplicate={() => setD({ ops: duplicateItem(d.ops, op.id, x => ({ ...x, id: hid('o') }), MAX_OPS) })}
        onReset={() => setD({ ops: d.ops.map(x => (x.id === op.id ? { ...defaultDensityOp(x.type), id: x.id } : x)) })}
        onRemove={() => setD({ ops: d.ops.filter(x => x.id !== op.id) })} />)}
      <label className="ht-pick"><span className="field-label">Add operation</span>
        <select className="generate-select" value="" aria-label="Add density operation" disabled={d.ops.length >= MAX_OPS} onChange={e => { if (e.target.value) setD({ enabled: true, ops: [...d.ops, defaultDensityOp(e.target.value as DensityOp['type'])].slice(0, MAX_OPS) }); }}>
          <option value="">Choose…</option>
          {DENSITY_OPS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
      {d.ops.length === 0 && <Note>Try Radial falloff for a vignette, Multiply by Noise for organic gaps, or Quantize for banded density.</Note>}
    </Group>

    <Group title="Density zones" hint={`${d.zones.length} zone${d.zones.length === 1 ? '' : 's'}`}>
      {d.zones.map((z, i) => <ZoneRow key={z.id} z={z} index={i} count={d.zones.length} onChange={p => setZone(z.id, p)} onMove={dir => setD({ zones: moveItem(d.zones, z.id, dir) })}
        onDuplicate={() => setD({ zones: duplicateItem(d.zones, z.id, x => ({ ...x, id: hid('z') }), MAX_ZONES) })}
        onRemove={() => setD({ zones: d.zones.filter(x => x.id !== z.id) })} />)}
      <button type="button" className="btn small" disabled={d.zones.length >= MAX_ZONES} onClick={() => setD({ enabled: true, zones: [...d.zones, defaultDensityZone()].slice(0, MAX_ZONES) })}><Plus />Add zone</button>
      <Note>Drag a zone’s centre and radius handles (orange) on the canvas.</Note>
    </Group>

    <Group title="Paint density" hint={isPaintEmpty(d.paint) ? 'empty' : 'painted'}>
      <Tog label="Use the painted map" checked={d.paintEnabled} onChange={paintEnabled => setD({ paintEnabled })} />
      <Num label="Paint strength" value={d.paintStrength} min={0} max={2} step={0.01} def={1} onChange={paintStrength => setD({ paintStrength })} />
      <PaintPad key={sub.id} ht={ht} />
      <Note>Green adds dots, red removes them, blue changes dot size, yellow changes spacing. Painting is non-destructive — the pattern underneath is untouched, and the map is stored with the project.</Note>
    </Group>
  </div>;
}
