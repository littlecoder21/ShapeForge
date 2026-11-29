import { useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Plus, Shuffle, Trash2, Upload } from 'lucide-react';
import { ColorInput } from '../ui';
import { defaultField, defaultRoute, FIELD_TARGET_IDS } from '../../halftone/defaults';
import { readSourceFile } from '../../halftone/rasterLoader';
import {
  FIELD_TARGETS, FIELD_TYPES, ROUTE_SOURCES, ROUTE_TARGETS, SIZE_MODES, SOURCE_KINDS,
  type FieldConfig, type FieldType, type RampStop, type Route, type SizeConfig, type SourceKind, type SourceSpec, type ToneConfig,
} from '../../halftone/types';
import CurveEditor from './CurveEditor';
import { Group, Note, Num, Pick, TextField, Tog, opts, type HT } from './kit';

/* ═══════════ Gradient ramp (stops) ═══════════ */

export function RampEditor({ ramp, onChange, title = 'Colour ramp' }: { ramp: RampStop[]; onChange: (r: RampStop[]) => void; title?: string }) {
  const sorted = ramp.map((s, i) => ({ ...s, i })).sort((a, b) => a.pos - b.pos);
  const css = `linear-gradient(90deg, ${sorted.map(s => `${s.color} ${Math.round(s.pos * 100)}%`).join(', ')})`;
  const setStop = (i: number, p: Partial<RampStop>) => onChange(ramp.map((s, k) => (k === i ? { ...s, ...p } : s)));
  return <div className="ht-ramp">
    <div className="field-label"><span>{title}</span><span>{ramp.length} stops</span></div>
    <div className="ht-ramp-bar" style={{ background: css }} aria-hidden />
    {sorted.map(s => <div className="ht-ramp-stop" key={s.i}>
      <ColorInput color={s.color} alpha={1} showAlpha={false} label={`Stop ${s.i + 1} colour`} onChange={color => setStop(s.i, { color })} />
      <Num label="Position" value={Math.round(s.pos * 100)} min={0} max={100} step={1} unit="%" onChange={v => setStop(s.i, { pos: v / 100 })} />
      <button type="button" className="btn small" disabled={ramp.length <= 2} onClick={() => onChange(ramp.filter((_, k) => k !== s.i))} aria-label={`Remove stop ${s.i + 1}`}><Trash2 /></button>
    </div>)}
    <button type="button" className="btn small" disabled={ramp.length >= 12} onClick={() => { const a = sorted[sorted.length - 2] ?? sorted[0], b = sorted[sorted.length - 1]; onChange([...ramp, { pos: (a.pos + b.pos) / 2, color: b.color }]); }}><Plus />Add stop</button>
  </div>;
}

/* ═══════════ Source editor (used for the main source, the mask and per-ink sources) ═══════════ */

const FONTS = [['system-ui, sans-serif', 'System'], ['Georgia, serif', 'Serif'], ['"Courier New", monospace', 'Mono'], ['Impact, "Arial Black", sans-serif', 'Impact'], ['"Brush Script MT", cursive', 'Script']] as const;
const RADIAL_KINDS: SourceKind[] = ['radial', 'diamond', 'square', 'shape'];
const NOISE_KINDS: SourceKind[] = ['noise', 'ridged', 'cellular'];
const PERIODIC: SourceKind[] = ['checker', 'stripes', 'waves', 'plaid'];

export function SourceEditor({ src, onChange, adv, disabled, hideRamp }: { src: SourceSpec; onChange: (p: Partial<SourceSpec>, key?: string) => void; adv: boolean; disabled?: boolean; hideRamp?: boolean }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const k = src.kind, key = (n: string) => `ht:src:${n}`;
  const upload = async (f: File | undefined) => {
    if (!f) return;
    try { setError(''); onChange({ imageData: await readSourceFile(f), kind: f.type === 'image/svg+xml' || /\.svg$/i.test(f.name) ? 'svg' : k === 'svg' ? 'svg' : 'image' }); } catch (e) { setError(e instanceof Error ? e.message : 'Could not read that file'); }
  };
  const fileKind = k === 'image' || k === 'svg';
  return <div className="ht-stack">
    <Pick label="Source" value={k} options={SOURCE_KINDS} groups onChange={kind => onChange({ kind })} />

    {k === 'constant' && <Num label="Value" value={src.value} min={0} max={1} step={0.01} def={0.5} onChange={value => onChange({ value }, key('value'))} />}
    {k === 'linear' && <>
      <Num label="Start X" value={src.ax} min={-50} max={150} step={0.5} unit="%" def={50} onChange={ax => onChange({ ax }, key('ax'))} />
      <Num label="Start Y" value={src.ay} min={-50} max={150} step={0.5} unit="%" def={0} onChange={ay => onChange({ ay }, key('ay'))} />
      <Num label="End X" value={src.bx} min={-50} max={150} step={0.5} unit="%" def={50} onChange={bx => onChange({ bx }, key('bx'))} />
      <Num label="End Y" value={src.by} min={-50} max={150} step={0.5} unit="%" def={100} onChange={by => onChange({ by }, key('by'))} />
      <Note>The yellow A and B handles on the canvas move the gradient.</Note>
    </>}
    {(RADIAL_KINDS.includes(k) || k === 'angular') && <>
      <Num label="Centre X" value={src.cx} min={-50} max={150} step={0.5} unit="%" def={50} onChange={cx => onChange({ cx }, key('cx'))} />
      <Num label="Centre Y" value={src.cy} min={-50} max={150} step={0.5} unit="%" def={50} onChange={cy => onChange({ cy }, key('cy'))} />
    </>}
    {RADIAL_KINDS.includes(k) && <Num label="Radius" value={src.radius} min={2} max={200} step={0.5} unit="%" def={50} onChange={radius => onChange({ radius }, key('radius'))} />}
    {k === 'shape' && <>
      <Num label="Lobes" value={src.lobes} min={2} max={24} step={1} def={8} onChange={lobes => onChange({ lobes })} />
      <Num label="Lobe depth" value={src.lobeDepth} min={0} max={1} step={0.01} def={0.4} onChange={lobeDepth => onChange({ lobeDepth }, key('depth'))} />
    </>}
    {k === 'angular' && <><Num label="Start angle" value={src.angle} min={-360} max={360} step={1} unit="°" def={0} onChange={angle => onChange({ angle }, key('angle'))} /><Num label="Repeats" value={src.repeats} min={1} max={16} step={1} def={1} onChange={repeats => onChange({ repeats })} /></>}
    {NOISE_KINDS.includes(k) && <>
      <Num label="Scale" value={src.scale} min={8} max={1200} step={1} unit="px" def={200} onChange={scale => onChange({ scale }, key('scale'))} />
      {k !== 'cellular' && <Num label="Detail (octaves)" value={src.octaves} min={1} max={7} step={1} def={4} onChange={octaves => onChange({ octaves })} />}
      <Num label="Warp" value={src.warp} min={0} max={2} step={0.01} def={0} onChange={warp => onChange({ warp }, key('warp'))} />
      <div className="ht-row"><Num label="Seed" value={src.seed} min={0} max={99999} step={1} def={1} onChange={seed => onChange({ seed })} /><button type="button" className="btn small" onClick={() => onChange({ seed: Math.floor(Math.random() * 99999) })} aria-label="New random seed"><Shuffle /></button></div>
    </>}
    {PERIODIC.includes(k) && <>
      <Num label="Scale" value={src.scale} min={4} max={1200} step={1} unit="px" def={80} onChange={scale => onChange({ scale }, key('scale'))} />
      <Num label="Angle" value={src.angle} min={-180} max={180} step={1} unit="°" def={0} onChange={angle => onChange({ angle }, key('angle'))} />
      {(k === 'waves' || k === 'plaid') && <Num label="Seed" value={src.seed} min={0} max={99999} step={1} def={1} onChange={seed => onChange({ seed })} />}
    </>}
    {k === 'text' && <>
      <TextField label="Text" value={src.text} multiline onCommit={text => onChange({ text })} placeholder="HALFTONE" />
      <Pick label="Font" value={src.fontFamily || FONTS[0][0]} options={FONTS.map(([id, label]) => ({ id, label }))} onChange={fontFamily => onChange({ fontFamily })} />
      <Num label="Weight" value={src.fontWeight} min={100} max={900} step={100} def={800} onChange={fontWeight => onChange({ fontWeight })} />
    </>}
    {fileKind && <>
      <input ref={file} type="file" accept={k === 'svg' ? 'image/svg+xml,.svg' : 'image/*,.svg'} hidden onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
      <button type="button" className="btn" disabled={disabled} onClick={() => file.current?.click()}><Upload />{src.imageData ? 'Replace file' : k === 'svg' ? 'Choose SVG file' : 'Choose image / depth map'}</button>
      {!src.imageData && <Note tone="warn">No file yet — a flat grey is used until you choose one.</Note>}
      {src.imageData && <img className="ht-preview-img" src={src.imageData} alt="Source preview" />}
      {error && <Note tone="warn">{error}</Note>}
      <Pick label="Fit" value={src.fit} options={[{ id: 'cover', label: 'Cover' }, { id: 'contain', label: 'Contain' }, { id: 'stretch', label: 'Stretch' }]} onChange={fit => onChange({ fit })} />
      {adv && <><Num label="Zoom" value={src.zoom} min={0.2} max={6} step={0.01} def={1} onChange={zoom => onChange({ zoom }, key('zoom'))} />
        <Num label="Offset X" value={src.offsetX} min={-100} max={100} step={0.5} unit="%" def={0} onChange={offsetX => onChange({ offsetX }, key('ox'))} />
        <Num label="Offset Y" value={src.offsetY} min={-100} max={100} step={0.5} unit="%" def={0} onChange={offsetY => onChange({ offsetY }, key('oy'))} /></>}
    </>}

    {k !== 'constant' && !hideRamp && !(fileKind && !adv) && <RampEditor ramp={src.ramp} onChange={ramp => onChange({ ramp }, key('ramp'))} title={fileKind ? 'Tone remap (dark → light)' : 'Colour ramp (what each position looks like)'} />}
    {adv && k !== 'constant' && <>
      <Num label="Source contrast" value={src.contrast} min={0.2} max={4} step={0.01} def={1} onChange={contrast => onChange({ contrast }, key('contrast'))} />
      <Num label="Source gamma" value={src.gamma} min={0.2} max={4} step={0.01} def={1} onChange={gamma => onChange({ gamma }, key('gamma'))} />
      <Num label="Edge softness" value={src.softness} min={0} max={1} step={0.01} def={0.2} onChange={softness => onChange({ softness }, key('soft'))} />
      <Num label="Posterise steps" value={src.steps} min={0} max={16} step={1} def={0} onChange={steps => onChange({ steps })} hint="0 = smooth." />
      <Tog label="Invert source" checked={src.invert} onChange={invert => onChange({ invert })} />
    </>}
  </div>;
}

/* ═══════════ Mapping section ═══════════ */

const TONE_DEF: Partial<ToneConfig> = { brightness: 0, contrast: 0, gamma: 1, midpoint: 0.5, levelsLo: 0, levelsHi: 1, threshold: 0.5, thresholdSoft: 0.05, quantize: 0, smoothness: 0, clampMin: 0, clampMax: 1 };

function RouteCard({ r, onChange, onRemove, adv, disabled }: { r: Route; onChange: (p: Partial<Route>) => void; onRemove: () => void; adv: boolean; disabled?: boolean }) {
  return <div className="ht-card">
    <div className="ht-card-head"><b>{ROUTE_SOURCES.find(s => s.id === r.source)?.label} → {ROUTE_TARGETS.find(t => t.id === r.target)?.label}</b><span className="ht-spacer" /><Tog label="On" checked={r.enabled} onChange={enabled => onChange({ enabled })} /><button type="button" className="btn small" onClick={onRemove} aria-label="Remove route"><Trash2 /></button></div>
    <Pick label="Source" value={r.source} options={ROUTE_SOURCES} onChange={source => onChange({ source })} />
    <Pick label="Target" value={r.target} options={ROUTE_TARGETS} onChange={target => onChange({ target })} />
    <Num label="Amount" value={r.amount} min={-2} max={2} step={0.01} def={0.5} onChange={amount => onChange({ amount })} />
    <Num label="Offset" value={r.offset} min={-1} max={1} step={0.01} def={0} onChange={offset => onChange({ offset })} />
    {['noise', 'linear', 'radial', 'angular'].includes(r.source) && <><Num label="Scale" value={r.scale} min={8} max={2000} step={1} unit="px" def={200} onChange={scale => onChange({ scale })} /><Num label="Angle" value={r.angle} min={-360} max={360} step={1} unit="°" def={0} onChange={angle => onChange({ angle })} /></>}
    <Tog label="Invert" checked={r.invert} onChange={invert => onChange({ invert })} />
    {adv && <CurveEditor title="Route curve" curve={r.curve} onChange={curve => onChange({ curve })} disabled={disabled} />}
  </div>;
}

export function MappingSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, patchMap, editSub } = ht, m = sub.mapping;
  const tone = m.tone, size = m.size;
  const setTone = (p: Partial<ToneConfig>) => patchMap('tone', p);
  const setSize = (p: Partial<SizeConfig>) => patchMap('size', p);
  const setRoute = (id: string, p: Partial<Route>) => editSub(s => ({ ...s, mapping: { ...s.mapping, routes: s.mapping.routes.map(r => (r.id === id ? { ...r, ...p } : r)) } }), `ht:route:${id}:${Object.keys(p).join(',')}`);
  const sizeModeUsesAngle = ['linear', 'reverse-linear', 'angular', 'wave', 'spiral'].includes(size.mode);

  return <div className="ht-sec" data-testid="ht-mapping">
    <Group title="Source — what decides the dot size" hint={m.source.kind}>
      <SourceEditor src={m.source} adv={adv} disabled={ht.locked} onChange={(p, key) => patchMap('source', p, key)} />
    </Group>

    <Group title="Dot size">
      <Pick label="Size driven by" value={size.mode} options={SIZE_MODES} onChange={mode => setSize({ mode })} />
      <Num label="Maximum size" value={size.max} min={0.5} max={300} step={0.5} unit={size.unit} def={18} onChange={max => setSize({ max })} hint="Diameter of the biggest dot (px, or cells)." />
      <Num label="Minimum size" value={size.min} min={0} max={300} step={0.5} unit={size.unit} def={0} onChange={min => setSize({ min })} />
      {sizeModeUsesAngle && <><Num label="Direction" value={size.angle} min={-360} max={360} step={1} unit="°" def={0} onChange={angle => setSize({ angle })} /><Num label="Frequency" value={size.frequency} min={0.1} max={30} step={0.1} def={3} onChange={frequency => setSize({ frequency })} /></>}
      {size.mode === 'manual' && <Num label="Manual size" value={size.manual} min={0} max={1} step={0.01} def={0.5} onChange={manual => setSize({ manual })} />}
      <Tog label="Area-correct dots (tone = covered area)" checked={size.areaPreserving} onChange={areaPreserving => setSize({ areaPreserving })} />
      <Tog label="Allow dots to overlap" checked={size.allowOverlap} onChange={allowOverlap => setSize({ allowOverlap })} />
      {!size.allowOverlap && <Note>Overlap is off: a dot never grows past its neighbours. Turn it on for engraving or poster looks.</Note>}
      {adv && <>
        <Num label="Size multiplier" value={size.multiplier} min={0.05} max={4} step={0.01} def={1} onChange={multiplier => setSize({ multiplier })} />
        <Num label="Range low" value={size.rangeLo} min={0} max={1} step={0.01} def={0} onChange={rangeLo => setSize({ rangeLo })} />
        <Num label="Range high" value={size.rangeHi} min={0} max={1} step={0.01} def={1} onChange={rangeHi => setSize({ rangeHi })} />
        <Num label="Dot gain" value={size.dotGain} min={-1} max={1} step={0.01} def={0} onChange={dotGain => setSize({ dotGain })} />
        <Num label="Highlight suppression" value={size.highlightSuppress} min={0} max={1} step={0.01} def={0} onChange={highlightSuppress => setSize({ highlightSuppress })} hint="Removes the smallest dots in the lightest areas." />
        <Num label="Shadow expansion" value={size.shadowExpand} min={0} max={1} step={0.01} def={0} onChange={shadowExpand => setSize({ shadowExpand })} />
        <Num label="Size variation" value={size.variation} min={0} max={1} step={0.01} def={0} onChange={variation => setSize({ variation })} />
        <Num label="Edge sensitivity" value={size.edgeSensitivity} min={0} max={1} step={0.01} def={0} onChange={edgeSensitivity => setSize({ edgeSensitivity })} />
        <Num label="Tone influence" value={size.toneInfluence} min={0} max={1} step={0.01} def={0} onChange={toneInfluence => setSize({ toneInfluence })} />
        <Pick label="Size unit" value={size.unit} options={[{ id: 'px', label: 'Pixels' }, { id: 'cell', label: 'Grid cells' }]} onChange={unit => setSize({ unit })} />
      </>}
    </Group>

    <Group title="Tonal mapping">
      <Num label="Brightness" value={tone.brightness} min={-1} max={1} step={0.01} def={0} onChange={brightness => setTone({ brightness })} />
      <Num label="Contrast" value={tone.contrast} min={-1} max={1} step={0.01} def={0} onChange={contrast => setTone({ contrast })} />
      <Tog label="Invert tones" checked={tone.invert} onChange={invert => setTone({ invert })} />
      {adv && <>
        <Num label="Gamma" value={tone.gamma} min={0.2} max={4} step={0.01} def={1} onChange={gamma => setTone({ gamma })} />
        <Num label="Midpoint" value={tone.midpoint} min={0.05} max={0.95} step={0.01} def={0.5} onChange={midpoint => setTone({ midpoint })} />
        <Num label="Levels — black point" value={tone.levelsLo} min={0} max={0.95} step={0.01} def={0} onChange={levelsLo => setTone({ levelsLo })} />
        <Num label="Levels — white point" value={tone.levelsHi} min={0.05} max={1} step={0.01} def={1} onChange={levelsHi => setTone({ levelsHi })} />
        <Num label="Smoothing" value={tone.smoothness} min={0} max={1} step={0.01} def={0} onChange={smoothness => setTone({ smoothness })} />
        <Num label="Quantise (levels)" value={tone.quantize} min={0} max={32} step={1} def={0} onChange={quantize => setTone({ quantize })} hint="0 = continuous; 2 = pure black/white; 4 = four dot sizes…" />
        <Tog label="Hard threshold" checked={tone.thresholdOn} onChange={thresholdOn => setTone({ thresholdOn })} />
        {tone.thresholdOn && <><Num label="Threshold" value={tone.threshold} min={0} max={1} step={0.01} def={TONE_DEF.threshold!} onChange={threshold => setTone({ threshold })} /><Num label="Threshold softness" value={tone.thresholdSoft} min={0} max={0.5} step={0.005} def={0.05} onChange={thresholdSoft => setTone({ thresholdSoft })} /></>}
        <Num label="Clamp minimum" value={tone.clampMin} min={0} max={1} step={0.01} def={0} onChange={clampMin => setTone({ clampMin })} />
        <Num label="Clamp maximum" value={tone.clampMax} min={0} max={1} step={0.01} def={1} onChange={clampMax => setTone({ clampMax })} />
      </>}
      <CurveEditor title="Tone curve" curve={tone.curve} disabled={ht.locked} onChange={curve => setTone({ curve })} />
    </Group>

    {adv && <Group title="Size curve" hint="applied after the tone curve">
      <CurveEditor title="Size curve" curve={size.curve} disabled={ht.locked} onChange={curve => setSize({ curve })} />
    </Group>}

    <Group title="Routing" hint={`${m.routes.length} route${m.routes.length === 1 ? '' : 's'}`}>
      {m.routes.map(r => <RouteCard key={r.id} r={r} adv={adv} disabled={ht.locked} onChange={p => setRoute(r.id, p)} onRemove={() => editSub(s => ({ ...s, mapping: { ...s.mapping, routes: s.mapping.routes.filter(x => x.id !== r.id) } }))} />)}
      <button type="button" className="btn small" disabled={m.routes.length >= 16} onClick={() => editSub(s => ({ ...s, mapping: { ...s.mapping, routes: [...s.mapping.routes, defaultRoute()] } }))}><Plus />Add route</button>
      {!m.routes.length && <Note>A route sends any source (noise, distance, pointer, time…) to any property (size, shape morph, rotation, opacity, position…).</Note>}
    </Group>

    <Group title="Mask" hint={m.mask.enabled ? 'on' : 'off'}>
      <Tog label="Mask the dots" checked={m.mask.enabled} onChange={enabled => patchMap('mask', { enabled })} />
      {m.mask.enabled && <>
        <Num label="Threshold" value={m.mask.threshold} min={0} max={1} step={0.01} def={0.5} onChange={threshold => patchMap('mask', { threshold })} />
        <Num label="Softness" value={m.mask.softness} min={0} max={1} step={0.01} def={0.2} onChange={softness => patchMap('mask', { softness })} />
        <Tog label="Invert mask" checked={m.mask.invert} onChange={invert => patchMap('mask', { invert })} />
        <SourceEditor src={m.mask.source} adv={adv} disabled={ht.locked} hideRamp={!adv} onChange={(p, key) => editSub(s => ({ ...s, mapping: { ...s.mapping, mask: { ...s.mapping.mask, source: { ...s.mapping.mask.source, ...p } } } }), key ? `${key}:mask` : undefined)} />
      </>}
    </Group>
  </div>;
}

/* ═══════════ Fields section ═══════════ */

function FieldCard({ f, index, count, adv, onChange, onMove, onDuplicate, onRemove }: { f: FieldConfig; index: number; count: number; adv: boolean; onChange: (p: Partial<FieldConfig>, key?: string) => void; onMove: (d: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void }) {
  const t = f.type, k = (n: string) => `ht:field:${f.id}:${n}`;
  const directional = ['directional', 'linear', 'flow', 'vector', 'wave'].includes(t), wavy = ['wave', 'ripple', 'spiral', 'vortex', 'noise', 'flow', 'circular'].includes(t), noisy = ['noise', 'flow'].includes(t);
  const targetIds = adv ? FIELD_TARGET_IDS : (['size', 'position', 'rotation'] as const);
  return <details className="ht-card ht-field" open={index === 0}>
    <summary><b>F{index + 1} · {FIELD_TYPES.find(x => x.id === t)?.label}</b><span className="ht-spacer" />{!f.enabled && <small>off</small>}</summary>
    <div className="ht-card-head">
      <Tog label="On" checked={f.enabled} onChange={enabled => onChange({ enabled })} />
      <span className="ht-spacer" />
      <button type="button" className="btn small" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move field up"><ChevronUp /></button>
      <button type="button" className="btn small" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move field down"><ChevronDown /></button>
      <button type="button" className="btn small" onClick={onDuplicate} aria-label="Duplicate field"><Copy /></button>
      <button type="button" className="btn small" onClick={onRemove} aria-label="Delete field"><Trash2 /></button>
    </div>
    <Pick label="Field type" value={t} options={FIELD_TYPES} onChange={type => onChange({ type })} />
    <Num label="Centre X" value={f.x} min={-50} max={150} step={0.5} unit="%" def={50} onChange={x => onChange({ x }, k('x'))} />
    <Num label="Centre Y" value={f.y} min={-50} max={150} step={0.5} unit="%" def={50} onChange={y => onChange({ y }, k('y'))} />
    <Num label="Radius" value={f.radius} min={1} max={300} step={0.5} unit="%" def={40} onChange={radius => onChange({ radius }, k('r'))} />
    <Num label="Strength" value={f.strength} min={-3} max={3} step={0.01} def={0.6} onChange={strength => onChange({ strength }, k('s'))} />
    {directional && <Num label="Direction" value={f.direction} min={-360} max={360} step={1} unit="°" def={0} onChange={direction => onChange({ direction }, k('d'))} />}
    {wavy && <Num label="Frequency" value={f.frequency} min={0.1} max={40} step={0.1} def={3} onChange={frequency => onChange({ frequency }, k('f'))} />}
    {noisy && <Num label="Scale" value={f.scale} min={8} max={2000} step={1} unit="px" def={160} onChange={scale => onChange({ scale }, k('sc'))} />}
    <Num label="Speed (animation)" value={f.speed} min={-10} max={10} step={0.05} def={0.2} onChange={speed => onChange({ speed }, k('sp'))} />
    <div className="ht-subtitle">Affects</div>
    {targetIds.map(tid => <Num key={tid} label={FIELD_TARGETS.find(x => x.id === tid)?.label ?? tid} value={f.targets[tid]} min={-2} max={2} step={0.01} def={0} onChange={v => onChange({ targets: { ...f.targets, [tid]: v } }, k(`t-${tid}`))} />)}
    {adv && <>
      <Pick label="Falloff" value={f.falloff} options={opts(['linear', 'smooth', 'gaussian', 'inverse', 'none'] as const)} onChange={falloff => onChange({ falloff })} />
      <Pick label="Blend with other fields" value={f.blend} options={opts(['add', 'multiply', 'max', 'min', 'average', 'replace'] as const)} onChange={blend => onChange({ blend })} />
      <Num label="Phase" value={f.phase} min={-360} max={360} step={1} unit="°" def={0} onChange={phase => onChange({ phase }, k('ph'))} />
      <Num label="Smoothness" value={f.smoothness} min={0} max={1} step={0.01} def={0.5} onChange={smoothness => onChange({ smoothness }, k('sm'))} />
      <Num label="Influence" value={f.influence} min={0} max={2} step={0.01} def={1} onChange={influence => onChange({ influence }, k('in'))} />
      <Num label="Attenuation" value={f.attenuation} min={0} max={1} step={0.01} def={0} onChange={attenuation => onChange({ attenuation }, k('at'))} />
      <Num label="Seed" value={f.seed} min={0} max={99999} step={1} def={5} onChange={seed => onChange({ seed })} />
    </>}
  </details>;
}

export function FieldsSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, editSub } = ht, fields = sub.fields;
  const setField = (id: string, p: Partial<FieldConfig>, key?: string) => editSub(s => ({ ...s, fields: s.fields.map(f => (f.id === id ? { ...f, ...p } : f)) }), key);
  return <div className="ht-sec" data-testid="ht-fields">
    <Note>Fields push the dots around: each one is an influence area (drag its purple handle on the canvas) that changes size, position, rotation, shape, opacity, colour, density or deformation.</Note>
    {fields.map((f, i) => <FieldCard key={f.id} f={f} index={i} count={fields.length} adv={adv}
      onChange={(p, key) => setField(f.id, p, key)}
      onMove={d => editSub(s => { const a = [...s.fields], j = i + d; if (j < 0 || j >= a.length) return s; [a[i], a[j]] = [a[j], a[i]]; return { ...s, fields: a }; })}
      onDuplicate={() => editSub(s => ({ ...s, fields: [...s.fields, { ...JSON.parse(JSON.stringify(f)), id: defaultField().id, x: Math.min(150, f.x + 6), y: Math.min(150, f.y + 6) }].slice(0, 12) }))}
      onRemove={() => editSub(s => ({ ...s, fields: s.fields.filter(x => x.id !== f.id), modulation: s.modulation.map(m => (m.fieldId === f.id ? { ...m, fieldId: '' } : m)) }))} />)}
    <label className="ht-pick"><span className="field-label">Add a field</span>
      <select className="generate-select" value="" aria-label="Add a field" disabled={fields.length >= 12 || ht.locked} onChange={e => { if (e.target.value) editSub(s => ({ ...s, fields: [...s.fields, defaultField(e.target.value as FieldType, { name: `Field ${s.fields.length + 1}` })] })); }}>
        <option value="">Choose a type…</option>
        {FIELD_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
      </select>
    </label>
  </div>;
}

