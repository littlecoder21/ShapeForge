import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react';
import { Plus, Shuffle, Trash2 } from 'lucide-react';
import { ColorInput } from '../ui';
import { defaultDeform, normalizeLayer, PATTERN_TYPES, SHAPE_TYPES } from '../../halftone/defaults';
import { clamp } from '../../halftone/math';
import { PATTERN_INFO, PATTERN_TYPE_DEFAULTS } from '../../halftone/patterns';
import { renderHalftoneCanvas } from '../../halftone/render';
import { DEFORM_TYPES, MORPH_DRIVES, SHAPE_ORIENTATIONS, type DeformItem, type PatternConfig, type PatternParam, type PatternType, type ShapeConfig, type ShapeType } from '../../halftone/types';
import CurveEditor from './CurveEditor';
import { BehaviorGroup, ComposeGroup } from './HybridRegions';
import { Group, Note, Num, Pick, TextField, Tog, opts, titleCase, type HT } from './kit';

/* ═══════════ Pattern section ═══════════ */

const PARAMS: Record<PatternParam, { label: string; min: number; max: number; step: number; unit?: string; def: number }> = {
  spacingX: { label: 'Spacing', min: 3, max: 200, step: 0.5, unit: 'px', def: 18 }, spacingY: { label: 'Row spacing', min: 3, max: 200, step: 0.5, unit: 'px', def: 18 },
  rotation: { label: 'Angle', min: -180, max: 180, step: 1, unit: '°', def: 45 }, skew: { label: 'Skew', min: -80, max: 80, step: 1, unit: '°', def: 0 },
  stagger: { label: 'Stagger', min: 0, max: 1, step: 0.01, def: 0.5 }, subdivision: { label: 'Subdivision', min: 1, max: 4, step: 1, def: 1 },
  arms: { label: 'Arms / spokes', min: 1, max: 96, step: 1, def: 12 }, twist: { label: 'Twist', min: -4, max: 4, step: 0.05, def: 0.35 },
  frequency: { label: 'Frequency', min: 0.05, max: 40, step: 0.05, def: 3 }, amplitude: { label: 'Amplitude', min: 0, max: 300, step: 1, def: 24 },
  phase: { label: 'Phase', min: -360, max: 360, step: 1, unit: '°', def: 0 }, symmetry: { label: 'Symmetry (N-fold)', min: 1, max: 24, step: 1, def: 6 },
  clusters: { label: 'Clusters', min: 2, max: 300, step: 1, def: 40 }, iterations: { label: 'Iterations', min: 1, max: 5, step: 1, def: 3 },
  dualAngle: { label: 'Second grid angle', min: -90, max: 90, step: 1, unit: '°', def: 30 }, dualScale: { label: 'Second grid scale', min: 0.25, max: 4, step: 0.05, def: 1.4 },
  axes: { label: 'Axes', min: 2, max: 8, step: 1, def: 3 }, curvature: { label: 'Curvature', min: -2, max: 2, step: 0.05, def: 0.4 },
  relax: { label: 'Relaxation', min: 0, max: 6, step: 1, def: 2 }, mirror: { label: 'Mirror', min: 0, max: 1, step: 1, def: 1 },
  bias: { label: 'Bias', min: -1, max: 1, step: 0.05, def: 0 }, hybrid: { label: 'Hybrid', min: 0, max: 1, step: 0.01, def: 0.5 },
  minDistance: { label: 'Minimum distance', min: 0, max: 1.5, step: 0.01, unit: '×', def: 0.8 },
};

const patternOptions = PATTERN_TYPES.map(id => ({ id, label: PATTERN_INFO[id].label, group: PATTERN_INFO[id].group }));
const thumbCache = new Map<PatternType, string>();

/** A tiny rendering of a pattern type (drawn by the real engine, cached as a data URL). */
function thumbFor(type: PatternType): string {
  const hit = thumbCache.get(type);
  if (hit) return hit;
  const S = 72, layer = normalizeLayer({
    pattern: { ...(PATTERN_TYPE_DEFAULTS[type] ?? {}), type, spacingX: 7, spacingY: 7, rotation: PATTERN_TYPE_DEFAULTS[type]?.rotation ?? 20 },
    shape: { type: 'circle' },
    mapping: { source: { kind: 'radial', cx: 50, cy: 50, radius: 62, ramp: [{ pos: 0, color: '#0b0b0b' }, { pos: 1, color: '#ffffff' }] }, size: { max: 7, min: 0 } },
    color: { inks: [{ color: '#0b0b0b', channel: 'darkness' }] },
  });
  const c = document.createElement('canvas');
  c.width = S * 2; c.height = S * 2;
  try { renderHalftoneCanvas(c, { version: 2, layers: [layer], selected: layer.id, paper: { enabled: true, color: '#f7f4ec' }, seed: 1, time: 0, quality: 'full', pointer: { x: 50, y: 50 } }, { W: S, H: S, time: 0, pointer: { x: 50, y: 50 }, scale: 2 }); } catch { /* leave blank */ }
  const url = c.toDataURL('image/png');
  thumbCache.set(type, url);
  return url;
}

function PatternGrid({ value, onPick }: { value: PatternType; onPick: (t: PatternType) => void }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    // render the thumbnails a few at a time so opening the gallery never blocks the UI
    const queue = [...PATTERN_TYPES];
    const step = () => {
      if (!alive || !queue.length) return;
      const batch: Record<string, string> = {};
      for (const t of queue.splice(0, 4)) batch[t] = thumbFor(t);
      setUrls(u => ({ ...u, ...batch }));
      setTimeout(step, 0);
    };
    step();
    return () => { alive = false; };
  }, []);
  const groups = [...new Set(PATTERN_TYPES.map(t => PATTERN_INFO[t].group))];
  return <div className="ht-pgrid">
    {groups.map(g => <div key={g}>
      <div className="ht-group-title">{g}</div>
      <div className="ht-tiles">
        {PATTERN_TYPES.filter(t => PATTERN_INFO[t].group === g).map(t => <button type="button" key={t} className={`ht-tile ${t === value ? 'active' : ''}`} onClick={() => onPick(t)} aria-pressed={t === value} title={PATTERN_INFO[t].blurb}>
          {urls[t] ? <img src={urls[t]} alt="" width={72} height={72} /> : <i className="ht-tile-ph" />}
          <span>{PATTERN_INFO[t].label}</span>
        </button>)}
      </div>
    </div>)}
  </div>;
}

export function PatternSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, patch } = ht, p = sub.pattern, info = PATTERN_INFO[p.type];
  const [gallery, setGallery] = useState(false);
  const set = (v: Partial<PatternConfig>, key?: string) => patch('pattern', v, key);
  // types that have their own row spacing start un-linked, so "Row spacing" is shown and honoured
  const setType = (type: PatternType) => set({ type, uniform: !PATTERN_INFO[type].params.includes('spacingY'), ...(PATTERN_TYPE_DEFAULTS[type] ?? {}) }, `ht:pattern:type`);
  const label = (k: PatternParam) => info.labels?.[k] ?? PARAMS[k].label;
  const hybridOptions = patternOptions.filter(o => o.id !== 'hybrid');

  return <div className="ht-sec" data-testid="ht-pattern">
    <Pick label="Pattern type" value={p.type} options={patternOptions} groups onChange={setType} />
    <Note>{info.blurb}</Note>
    <button type="button" className="btn small" onClick={() => setGallery(g => !g)} aria-expanded={gallery}>{gallery ? 'Hide pattern gallery' : `Browse all ${PATTERN_TYPES.length} patterns`}</button>
    {gallery && <PatternGrid value={p.type} onPick={t => { setType(t); setGallery(false); }} />}

    <Group title="Layout" hint={info.usesTone ? 'follows the source' : undefined}>
      {info.params.map(k => {
        if (k === 'mirror') return <Tog key={k} label="Mirror" checked={p.mirror} onChange={mirror => set({ mirror })} />;
        if (k === 'hybrid') return <div key={k} className="ht-stack">
          <Pick label="Pattern A" value={p.hybridA} options={hybridOptions} groups onChange={hybridA => set({ hybridA })} />
          <Pick label="Pattern B" value={p.hybridB} options={hybridOptions} groups onChange={hybridB => set({ hybridB })} />
          <Num label="Blend (A → B)" value={p.hybridMix} min={0} max={1} step={0.01} def={0.5} onChange={hybridMix => set({ hybridMix })} />
        </div>;
        if (k === 'spacingY' && p.uniform) return null;
        const d = PARAMS[k];
        return <Num key={k} label={label(k)} value={p[k as keyof PatternConfig] as number} min={d.min} max={d.max} step={d.step} unit={d.unit} def={d.def} onChange={v => set({ [k]: v, ...(k === 'spacingX' && p.uniform ? { spacingY: v } : {}) } as Partial<PatternConfig>)} />;
      })}
      {info.params.includes('spacingY') && <Tog label="Link row spacing to spacing" checked={p.uniform} onChange={uniform => set({ uniform, ...(uniform ? { spacingY: p.spacingX } : {}) })} />}
    </Group>

    <Group title="Density & scatter">
      <Num label="Density" value={p.density} min={0} max={1} step={0.01} def={1} onChange={density => set({ density })} hint="Fraction of the pattern's dots that are kept. The same dots always stay, so it never flickers." />
      <Num label="Jitter" value={p.jitter} min={0} max={2} step={0.01} def={0} onChange={jitter => set({ jitter })} hint="Random displacement of each dot, in grid cells." />
      {adv && <>
        <Num label="Randomness" value={p.randomness} min={0} max={1} step={0.01} def={0} onChange={randomness => set({ randomness })} />
        {!info.params.includes('minDistance') && <Num label="Minimum dot distance" value={p.minDistance} min={0} max={1.5} step={0.01} unit="×" def={0} onChange={minDistance => set({ minDistance })} hint="Removes dots that sit closer than this fraction of the spacing to a dot already kept (0 = off). Works with every pattern and never adds dots." />}
        <Num label="Size jitter" value={p.sizeJitter} min={0} max={1} step={0.01} def={0} onChange={sizeJitter => set({ sizeJitter })} />
        <Num label="Rotation jitter" value={p.rotationJitter} min={0} max={180} step={1} unit="°" def={0} onChange={rotationJitter => set({ rotationJitter })} />
      </>}
    </Group>

    <ComposeGroup ht={ht} />

    {adv && <Group title="Placement">
      <Num label="Pattern scale" value={p.scale} min={0.1} max={8} step={0.05} def={1} onChange={scale => set({ scale })} />
      <Num label="Offset X" value={p.offsetX} min={-400} max={400} step={1} unit="px" def={0} onChange={offsetX => set({ offsetX })} />
      <Num label="Offset Y" value={p.offsetY} min={-400} max={400} step={1} unit="px" def={0} onChange={offsetY => set({ offsetY })} />
      <Num label="Origin X" value={p.originX} min={-50} max={150} step={0.5} unit="%" def={50} onChange={originX => set({ originX })} />
      <Num label="Origin Y" value={p.originY} min={-50} max={150} step={0.5} unit="%" def={50} onChange={originY => set({ originY })} />
      <Num label="Repeat" value={p.repeat} min={1} max={8} step={1} def={1} onChange={repeat => set({ repeat })} hint="Tiles the pattern across the canvas." />
      <Tog label="Invert (swap kept / removed dots)" checked={p.invert} onChange={invert => set({ invert })} />
      <div className="ht-row">
        <Num label="Pattern seed" value={p.seed} min={0} max={99999} step={1} def={7} onChange={seed => set({ seed })} />
        <button type="button" className="btn small" onClick={() => set({ seed: Math.floor(Math.random() * 99999) }, 'ht:pattern:reseed')} aria-label="New random seed"><Shuffle /></button>
      </div>
      <Note>Drag the green Origin handle on the canvas to move the pattern centre.</Note>
    </Group>}
  </div>;
}

/* ═══════════ Shape section ═══════════ */

const shapeOptions = SHAPE_TYPES.map(id => ({ id, label: titleCase(id), group: (['circle', 'ellipse', 'square', 'rectangle', 'rounded-square', 'rounded-rectangle', 'diamond', 'triangle', 'hexagon', 'pentagon', 'octagon', 'polygon'] as ShapeType[]).includes(id) ? 'Geometric' : (['star', 'cross', 'plus', 'chevron', 'burst', 'radiating', 'ring', 'hollow-circle', 'hollow-square'] as ShapeType[]).includes(id) ? 'Symbols' : (['custom-svg', 'custom-polygon'] as ShapeType[]).includes(id) ? 'Custom' : 'Organic' }));
const has = (types: ShapeType[], t: ShapeType) => types.includes(t);

function PolygonEditor({ points, onChange, disabled }: { points: [number, number][]; onChange: (p: [number, number][]) => void; disabled?: boolean }) {
  const ref = useRef<SVGSVGElement>(null), idx = useRef(-1);
  const S = 168, R = 0.75, toX = (v: number) => ((v + R) / (2 * R)) * S, toV = (px: number) => Math.round(clamp((px / S) * 2 * R - R, -1.5, 1.5) * 100) / 100;
  const at = (e: RPointerEvent) => { const r = ref.current!.getBoundingClientRect(), k = S / r.width; return [toV((e.clientX - r.left) * k), toV((e.clientY - r.top) * k)] as [number, number]; };
  return <div>
    <svg ref={ref} viewBox={`0 0 ${S} ${S}`} className="ht-curve-svg" role="group" aria-label="Custom polygon editor"
      onPointerMove={e => { if (idx.current >= 0 && !disabled) onChange(points.map((p, i) => (i === idx.current ? at(e) : p))); }} onPointerUp={() => { idx.current = -1; }} onPointerCancel={() => { idx.current = -1; }}>
      <rect width={S} height={S} className="ht-curve-box" />
      <line x1={S / 2} x2={S / 2} y1={0} y2={S} className="ht-curve-grid" /><line y1={S / 2} y2={S / 2} x1={0} x2={S} className="ht-curve-grid" />
      <polygon points={points.map(([x, y]) => `${toX(x)},${toX(y)}`).join(' ')} className="ht-poly" />
      {points.map(([x, y], i) => <circle key={i} cx={toX(x)} cy={toX(y)} r={8} className="ht-curve-handle" onPointerDown={e => { (e.currentTarget as Element).setPointerCapture(e.pointerId); idx.current = i; }} />)}
    </svg>
    <div className="btn-row">
      <button type="button" className="btn small" disabled={disabled || points.length >= 64} onClick={() => { const a = points[points.length - 1], b = points[0]; onChange([...points, [Math.round(((a[0] + b[0]) / 2) * 100) / 100, Math.round(((a[1] + b[1]) / 2) * 100) / 100 + 0.1]]); }}><Plus />Add point</button>
      <button type="button" className="btn small" disabled={disabled || points.length <= 3} onClick={() => onChange(points.slice(0, -1))}><Trash2 />Remove last</button>
    </div>
  </div>;
}

function DeformRow({ item, adv, onChange, onRemove }: { item: DeformItem; adv: boolean; onChange: (p: Partial<DeformItem>) => void; onRemove: () => void }) {
  const t = item.type, wavy = ['ripple', 'wave', 'twist', 'noise', 'organic', 'roughness'].includes(t);
  return <div className="ht-card">
    <div className="ht-card-head">
      <b>{DEFORM_TYPES.find(d => d.id === t)?.label ?? t}</b>
      <span className="ht-spacer" />
      <Tog label="On" checked={item.enabled} onChange={enabled => onChange({ enabled })} />
      <button type="button" className="btn small" onClick={onRemove} aria-label={`Remove ${t} deformation`}><Trash2 /></button>
    </div>
    <Num label="Amount" value={item.amount} min={-2} max={2} step={0.01} def={0.3} onChange={amount => onChange({ amount })} />
    <Pick label="Varies across the canvas" value={item.spatial} options={opts(['none', 'x', 'y', 'radial', 'noise'] as const)} onChange={spatial => onChange({ spatial })} />
    {adv && <>
      <Num label="Horizontal strength" value={item.xStrength} min={-2} max={2} step={0.01} def={1} onChange={xStrength => onChange({ xStrength })} />
      <Num label="Vertical strength" value={item.yStrength} min={-2} max={2} step={0.01} def={1} onChange={yStrength => onChange({ yStrength })} />
      {wavy && <Num label="Frequency" value={item.frequency} min={0.2} max={24} step={0.1} def={3} onChange={frequency => onChange({ frequency })} />}
      {wavy && <Num label="Phase" value={item.phase} min={-360} max={360} step={1} unit="°" def={0} onChange={phase => onChange({ phase })} />}
      <Num label="Smoothness" value={item.smoothness} min={0} max={1} step={0.01} def={0.5} onChange={smoothness => onChange({ smoothness })} />
      <Num label="Direction" value={item.direction} min={-360} max={360} step={1} unit="°" def={0} onChange={direction => onChange({ direction })} />
      <Num label="Edge emphasis" value={item.edge} min={0} max={1} step={0.01} def={0} onChange={edge => onChange({ edge })} />
      <Num label="Centre emphasis" value={item.center} min={0} max={1} step={0.01} def={0} onChange={center => onChange({ center })} />
      <Num label="Randomness" value={item.randomness} min={0} max={1} step={0.01} def={0.3} onChange={randomness => onChange({ randomness })} />
    </>}
  </div>;
}

export function ShapeSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, patch } = ht, s = sub.shape;
  const set = (v: Partial<ShapeConfig>, key?: string) => patch('shape', v, key);
  const setMorph = (v: Partial<ShapeConfig['morph']>) => set({ morph: { ...s.morph, ...v } }, `ht:shape:morph:${Object.keys(v).join(',')}`);
  const setDeform = (id: string, v: Partial<DeformItem>) => set({ deform: s.deform.map(d => (d.id === id ? { ...d, ...v } : d)) }, `ht:shape:deform:${id}:${Object.keys(v).join(',')}`);
  const polygonish = has(['polygon'], s.type), starry = has(['star', 'burst', 'radiating'], s.type), rounded = has(['rounded-square', 'rounded-rectangle', 'square', 'rectangle'], s.type);
  const hollow = has(['ring', 'hollow-circle', 'hollow-square'], s.type), organic = has(['blob', 'pebble', 'soft-irregular', 'organic-polygon', 'liquid', 'distorted-circle', 'random-contour'], s.type);

  return <div className="ht-sec" data-testid="ht-shape">
    <Pick label="Shape" value={s.type} options={shapeOptions} groups onChange={type => set({ type }, 'ht:shape:type')} />
    <Group title="Form">
      <Num label="Width" value={s.width} min={0.05} max={6} step={0.01} def={1} onChange={width => set({ width })} hint="Stretches the shape horizontally (× dot size)." />
      <Num label="Height" value={s.height} min={0.05} max={6} step={0.01} def={1} onChange={height => set({ height })} />
      <Num label="Rotation" value={s.rotation} min={-360} max={360} step={1} unit="°" def={0} onChange={rotation => set({ rotation })} />
      <Pick label="Orientation" value={s.orientation} options={SHAPE_ORIENTATIONS.map(o => ({ id: o.id, label: o.label }))} onChange={orientation => set({ orientation })} />
      {polygonish && <Num label="Sides" value={s.sides} min={3} max={24} step={1} def={6} onChange={sides => set({ sides })} />}
      {starry && <><Num label="Points" value={s.points} min={3} max={24} step={1} def={5} onChange={points => set({ points })} /><Num label="Inner radius" value={s.innerRatio} min={0.05} max={0.95} step={0.01} def={0.45} onChange={innerRatio => set({ innerRatio })} /></>}
      {has(['radiating'], s.type) && <Num label="Arms" value={s.arms} min={3} max={32} step={1} def={8} onChange={arms => set({ arms })} />}
      {rounded && <Num label="Corner radius" value={s.cornerRadius} min={0} max={1} step={0.01} def={0} onChange={cornerRadius => set({ cornerRadius })} />}
      {hollow && <Num label="Hole size" value={s.innerScale} min={0.05} max={0.95} step={0.01} def={0.55} onChange={innerScale => set({ innerScale })} />}
      {organic && <><Num label="Irregularity" value={s.irregularity} min={0} max={1} step={0.01} def={0.25} onChange={irregularity => set({ irregularity })} /><Num label="Edge roughness" value={s.edgeIrregularity} min={0} max={1} step={0.01} def={0.1} onChange={edgeIrregularity => set({ edgeIrregularity })} /></>}
      {adv && !hollow && <Num label="Hollow (cut-out)" value={s.hollow} min={0} max={1} step={0.01} def={0} onChange={hollow => set({ hollow })} hint="Punches a hole of the same shape into every dot." />}
      {adv && <><Num label="Roundness" value={s.roundness} min={0} max={1} step={0.01} def={0} onChange={roundness => set({ roundness })} /><Num label="Smoothness" value={s.smoothness} min={0} max={1} step={0.01} def={0.5} onChange={smoothness => set({ smoothness })} /></>}
    </Group>

    <BehaviorGroup ht={ht} adv={adv} />

    {s.type === 'custom-svg' && <Group title="Custom SVG path"><TextField label="Path data (d attribute)" value={s.customPath} multiline onCommit={customPath => set({ customPath })} placeholder="M0 -50L50 40L-50 40Z" /><Note>Any SVG path: lines, curves and arcs are flattened. The outline is fitted into the dot box automatically.</Note></Group>}
    {s.type === 'custom-polygon' && <Group title="Custom polygon"><PolygonEditor points={s.customPoints} disabled={ht.locked} onChange={customPoints => set({ customPoints }, 'ht:shape:poly')} /></Group>}

    <Group title="Morph" hint="e.g. circle → square">
      <Tog label="Morph into another shape" checked={s.morph.enabled} onChange={enabled => setMorph({ enabled })} />
      {s.morph.enabled && <>
        <Pick label="Morph target" value={s.morph.target} options={shapeOptions} groups onChange={target => setMorph({ target })} />
        <Num label="Amount" value={s.morph.amount} min={0} max={1} step={0.01} def={0.5} onChange={amount => setMorph({ amount })} />
        <Pick label="Driven by" value={s.morph.drive} options={MORPH_DRIVES.map(o => ({ id: o.id, label: o.label }))} onChange={drive => setMorph({ drive })} />
        {adv && <Num label="Per-dot variation" value={s.morph.variation} min={0} max={1} step={0.01} def={0} onChange={variation => setMorph({ variation })} />}
        {adv && <CurveEditor title="Morph curve" curve={s.morph.curve} onChange={curve => setMorph({ curve })} disabled={ht.locked} />}
      </>}
    </Group>

    <Group title="Deformation" hint={`${s.deform.length} active`}>
      {s.deform.map(d => <DeformRow key={d.id} item={d} adv={adv} onChange={v => setDeform(d.id, v)} onRemove={() => set({ deform: s.deform.filter(x => x.id !== d.id) })} />)}
      <label className="ht-pick"><span className="field-label">Add deformation</span>
        <select className="generate-select" value="" aria-label="Add deformation" onChange={e => { if (e.target.value) set({ deform: [...s.deform, defaultDeform(e.target.value as DeformItem['type'])].slice(0, 8) }); }}>
          <option value="">Choose…</option>
          {DEFORM_TYPES.map(d => <option key={d.id} value={d.id}>{d.label}</option>)}
        </select>
      </label>
      {s.deform.length === 0 && <Note>Squeeze, stretch, twist, taper, bulge, pinch, ripple, wave, organic, noise, roughness, asymmetry, irregular, morph and directional — stack as many as you like.</Note>}
    </Group>

    {adv && <>
      <Group title="Per-dot variety">
        <Num label="Shape variation" value={s.variation} min={0} max={1} step={0.01} def={0} onChange={variation => set({ variation })} hint="Share of dots that use one of the variation shapes below." />
        <div className="ht-chips" role="group" aria-label="Variation shapes">
          {(['circle', 'square', 'diamond', 'triangle', 'hexagon', 'star', 'blob', 'pebble'] as ShapeType[]).map(t => {
            const on = s.variationShapes.includes(t);
            return <button type="button" key={t} className={`chip ${on ? 'active' : ''}`} aria-pressed={on} onClick={() => set({ variationShapes: on ? s.variationShapes.filter(x => x !== t) : [...s.variationShapes, t].slice(0, 6) })}>{titleCase(t)}</button>;
          })}
        </div>
      </Group>
      <Group title="Outline">
        <Tog label="Fill" checked={s.fill} onChange={fill => set({ fill })} />
        <Tog label="Stroke" checked={s.stroke} onChange={stroke => set({ stroke })} />
        {s.stroke && <><Num label="Stroke width" value={s.strokeWidth} min={0.1} max={40} step={0.1} unit="px" def={1} onChange={strokeWidth => set({ strokeWidth })} /><ColorInput color={s.strokeColor} alpha={1} showAlpha={false} label="Stroke colour" onChange={strokeColor => set({ strokeColor }, 'ht:shape:stroke')} /></>}
        {!s.fill && !s.stroke && <Note tone="warn">Fill and stroke are both off — nothing will be drawn.</Note>}
      </Group>
      <Num label="Shape seed" value={s.seed} min={0} max={99999} step={1} def={11} onChange={seed => set({ seed })} />
    </>}
  </div>;
}
