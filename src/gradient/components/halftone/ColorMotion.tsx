import { ChevronDown, ChevronUp, Copy, Plus, Trash2 } from 'lucide-react';
import { Seg } from '../../../shared/controls';
import { ColorInput } from '../ui';
import { defaultInk, defaultMod, defaultSource, defaultTrack, inksForMode, PATTERN_TYPES, SHAPE_TYPES } from '../../halftone/defaults';
import { PATTERN_INFO } from '../../halftone/patterns';
import {
  ANIM_MODES, ANIM_TARGETS, COLOR_MODES, HT_BLENDS, INK_CHANNELS, MOD_SOURCES, MOD_TARGETS,
  type AnimConfig, type AnimTrack, type ColorConfig, type InkConfig, type ModConfig,
} from '../../halftone/types';
import CurveEditor from './CurveEditor';
import { RampEditor, SourceEditor } from './MappingFields';
import { Group, Note, Num, Pick, TextField, Tog, opts, titleCase, type HT } from './kit';

/* ═══════════ Color section ═══════════ */

const PALETTE_DRIVEN = new Set(['mono', 'single', 'duotone', 'tritone', 'custom']);
const patternChoices: { id: InkConfig['patternType']; label: string; group: string }[] = [{ id: '', label: 'Same as layer', group: '' }, ...PATTERN_TYPES.map(id => ({ id, label: PATTERN_INFO[id].label, group: PATTERN_INFO[id].group }))];
const shapeChoices: { id: InkConfig['shapeType']; label: string }[] = [{ id: '', label: 'Same as layer' }, ...SHAPE_TYPES.map(id => ({ id, label: titleCase(id) }))];

function InkCard({ ink, index, count, adv, onChange, onMove, onDuplicate, onRemove, disabled }: { ink: InkConfig; index: number; count: number; adv: boolean; onChange: (p: Partial<InkConfig>, key?: string) => void; onMove: (d: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void; disabled?: boolean }) {
  const k = (n: string) => `ht:ink:${ink.id}:${n}`;
  return <details className="ht-card ht-ink" open={count <= 2 || index === 0}>
    <summary><i className="ht-swatch" style={{ background: ink.color }} aria-hidden /><b>{ink.name}</b><span className="ht-spacer" />{!ink.enabled && <small>off</small>}<small>{ink.angle}°</small></summary>
    <div className="ht-card-head">
      <Tog label="On" checked={ink.enabled} onChange={enabled => onChange({ enabled })} />
      <span className="ht-spacer" />
      <button type="button" className="btn small" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move ink up"><ChevronUp /></button>
      <button type="button" className="btn small" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move ink down"><ChevronDown /></button>
      <button type="button" className="btn small" disabled={count >= 8} onClick={onDuplicate} aria-label="Duplicate ink"><Copy /></button>
      <button type="button" className="btn small" disabled={count <= 1} onClick={onRemove} aria-label="Delete ink"><Trash2 /></button>
    </div>
    <TextField label="Name" value={ink.name} onCommit={name => onChange({ name })} />
    {ink.colorFrom === 'ink' && <ColorInput color={ink.color} alpha={1} showAlpha={false} label={`${ink.name} colour`} onChange={color => onChange({ color }, k('color'))} />}
    <Num label="Screen angle" value={ink.angle} min={-180} max={180} step={1} unit="°" def={0} onChange={angle => onChange({ angle }, k('angle'))} />
    <Num label="Opacity" value={ink.opacity} min={0} max={1} step={0.01} def={1} onChange={opacity => onChange({ opacity }, k('op'))} />
    {adv && <>
      <Pick label="Reads channel" value={ink.channel} options={INK_CHANNELS} onChange={channel => onChange({ channel })} />
      {ink.channel === 'custom' && <div className="ht-stack">
        {(['R', 'G', 'B'] as const).map((n, i) => <Num key={n} label={`Weight ${n}`} value={ink.weights[i]} min={-2} max={2} step={0.01} def={[0.3, 0.59, 0.11][i]} onChange={v => onChange({ weights: ink.weights.map((w, j) => (j === i ? v : w)) as InkConfig['weights'] }, k(`w${i}`))} />)}
      </div>}
      <Pick label="Colour comes from" value={ink.colorFrom} options={[{ id: 'ink', label: 'Ink colour' }, { id: 'source', label: 'Source image colour' }, { id: 'gradient', label: 'Gradient ink ramp' }, { id: 'palette', label: 'Palette (by index)' }]} onChange={colorFrom => onChange({ colorFrom })} />
      <Pick label="Blend" value={ink.blend} options={opts(HT_BLENDS)} onChange={blend => onChange({ blend })} />
      <Pick label="Pattern" value={ink.patternType} options={patternChoices} groups onChange={patternType => onChange({ patternType })} />
      <Pick label="Shape" value={ink.shapeType} options={shapeChoices} onChange={shapeType => onChange({ shapeType })} />
      <Num label="Spacing ×" value={ink.spacing} min={0.2} max={5} step={0.01} def={1} onChange={spacing => onChange({ spacing }, k('sp'))} />
      <Num label="Scale ×" value={ink.scale} min={0.2} max={5} step={0.01} def={1} onChange={scale => onChange({ scale }, k('sc'))} />
      <Num label="Size ×" value={ink.sizeMul} min={0} max={4} step={0.01} def={1} onChange={sizeMul => onChange({ sizeMul }, k('sz'))} />
      <Num label="Shape rotation" value={ink.rotation} min={-360} max={360} step={1} unit="°" def={0} onChange={rotation => onChange({ rotation }, k('rot'))} />
      <Num label="Offset X" value={ink.offsetX} min={-200} max={200} step={0.5} unit="px" def={0} onChange={offsetX => onChange({ offsetX }, k('ox'))} />
      <Num label="Offset Y" value={ink.offsetY} min={-200} max={200} step={0.5} unit="px" def={0} onChange={offsetY => onChange({ offsetY }, k('oy'))} />
      <Num label="Registration X" value={ink.regX} min={-100} max={100} step={0.1} unit="px" def={0} onChange={regX => onChange({ regX }, k('rx'))} hint="Where this plate sits on the press — a fixed misalignment of the whole plate." />
      <Num label="Registration Y" value={ink.regY} min={-100} max={100} step={0.1} unit="px" def={0} onChange={regY => onChange({ regY }, k('ry'))} />
      <Num label="Density" value={ink.density} min={0} max={1} step={0.01} def={1} onChange={density => onChange({ density }, k('de'))} />
      <Num label="Threshold" value={ink.threshold} min={0} max={1} step={0.01} def={0} onChange={threshold => onChange({ threshold }, k('th'))} hint="Dots lighter than this are dropped from this ink." />
      <Num label="Contrast" value={ink.contrast} min={-1} max={1} step={0.01} def={0} onChange={contrast => onChange({ contrast }, k('co'))} />
      <Num label="Gamma" value={ink.gamma} min={0.1} max={5} step={0.01} def={1} onChange={gamma => onChange({ gamma }, k('ga'))} />
      <CurveEditor title="Ink tone curve" curve={ink.curve} onChange={curve => onChange({ curve })} disabled={disabled} />
      <Tog label="Use a separate source for this ink" checked={!!ink.source} onChange={on => onChange({ source: on ? defaultSource({ kind: 'noise' }) : null })} />
      {ink.source && <SourceEditor src={ink.source} adv={adv} disabled={disabled} onChange={p => onChange({ source: { ...ink.source!, ...p } }, k('src'))} />}
    </>}
  </details>;
}


export function ColorSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, doc, patch, editSub, editDoc } = ht, c = sub.color;
  const set = (p: Partial<ColorConfig>, key?: string) => patch('color', p, key);
  const setMode = (mode: ColorConfig['mode']) => set({ mode, inks: inksForMode(mode, c.palette, c.printMode) });
  const setPrintMode = (printMode: ColorConfig['printMode']) => set({ printMode, inks: c.inks.map(i => (i.blend === 'normal' || i.blend === 'multiply') && ['cmyk', 'duotone', 'tritone', 'custom'].includes(c.mode) ? { ...i, blend: printMode === 'print' ? 'multiply' : 'normal' } : i) });
  const setPalette = (palette: string[]) => set({
    palette,
    inks: PALETTE_DRIVEN.has(c.mode) && c.mode !== 'mono' ? c.inks.map((i, idx) => (i.colorFrom === 'ink' ? { ...i, color: palette[idx % palette.length] ?? i.color } : i)) : c.inks,
  }, 'ht:color:palette');
  const setInk = (id: string, p: Partial<InkConfig>, key?: string) => editSub(s => ({ ...s, color: { ...s.color, inks: s.color.inks.map(i => (i.id === id ? { ...i, ...p } : i)) } }), key);
  const showPalette = ['single', 'duotone', 'tritone', 'palette', 'custom'].includes(c.mode);

  return <div className="ht-sec" data-testid="ht-color">
    <Group title="Colour mode">
      <Pick label="Mode" value={c.mode} options={COLOR_MODES} onChange={setMode} />
      <Note>{({
        mono: 'One ink on the paper.', single: 'One coloured ink on the paper.', duotone: 'Two inks at different screen angles.', tritone: 'Three inks at different screen angles.', multi: 'Dots take the colour of the source underneath.',
        'gradient-ink': 'The ink colour follows the tone through a gradient.', palette: 'Each dot picks a colour from the palette.', rgb: 'Red, green and blue plates, added together (light-on-dark).', cmyk: 'Cyan, magenta, yellow and black plates at the classic screen angles.', custom: 'Channels mixed from R, G and B with your own weights.',
      } as Record<string, string>)[c.mode]}</Note>
      {c.mode === 'mono' && c.inks[0] && <ColorInput color={c.inks[0].color} alpha={1} showAlpha={false} label="Ink colour" onChange={color => setInk(c.inks[0].id, { color }, 'ht:ink:mono')} />}
    </Group>

    {showPalette && <Group title="Palette" hint={`${c.palette.length} colours`}>
      {c.palette.map((col, i) => <div className="ht-row" key={i}>
        <ColorInput color={col} alpha={1} showAlpha={false} label={`Palette colour ${i + 1}`} onChange={v => setPalette(c.palette.map((x, k) => (k === i ? v : x)))} />
        <button type="button" className="btn small" disabled={c.palette.length <= 1} onClick={() => setPalette(c.palette.filter((_, k) => k !== i))} aria-label={`Remove palette colour ${i + 1}`}><Trash2 /></button>
      </div>)}
      <button type="button" className="btn small" disabled={c.palette.length >= 12} onClick={() => setPalette([...c.palette, c.palette[c.palette.length - 1] ?? '#888888'])}><Plus />Add colour</button>
    </Group>}
    {c.mode === 'gradient-ink' && <RampEditor ramp={c.gradientInk} onChange={gradientInk => set({ gradientInk }, 'ht:color:ramp')} title="Gradient ink" />}

    <Group title="Paper">
      <Tog label="Paper colour behind the dots" checked={doc.paper.enabled} onChange={enabled => editDoc(d => ({ ...d, paper: { ...d.paper, enabled } }))} />
      {doc.paper.enabled && <ColorInput color={doc.paper.color} alpha={1} showAlpha={false} label="Paper colour" onChange={color => editDoc(d => ({ ...d, paper: { ...d.paper, color } }), 'ht:paper')} />}
      {!doc.paper.enabled && <Note>Transparent paper: only the dots are drawn, so the layers beneath show through.</Note>}
    </Group>

    <Group title="Print">
      <Seg value={c.printMode} onChange={setPrintMode} label="Print mode" options={[{ id: 'artistic', label: 'Artistic' }, { id: 'print', label: 'Realistic print' }]} />
      <Note>{c.printMode === 'print' ? 'Realistic print: plates overprint with multiply, and a little misregistration, ink bleed and dot gain are always applied.' : 'Artistic: clean, exact geometry. Use the sliders below to add print effects yourself.'}</Note>
      <Num label="Misregistration" value={c.misalign} min={0} max={60} step={0.1} unit="px" def={0} onChange={misalign => set({ misalign }, 'ht:color:misalign')} hint="Each plate is nudged a different way, like an off-register press." />
      {adv && <>
        <Num label="Ink bleed" value={c.bleed} min={0} max={12} step={0.1} unit="px" def={0} onChange={bleed => set({ bleed }, 'ht:color:bleed')} />
        <Num label="Ink spread" value={c.spread} min={0} max={1} step={0.01} def={0} onChange={spread => set({ spread }, 'ht:color:spread')} hint="Dots swell slightly, as wet ink does." />
        <Num label="Dot gain" value={c.gain} min={0} max={1} step={0.01} def={0} onChange={gain => set({ gain }, 'ht:color:gain')} />
        <Tog label="Overprint (plates blend into each other)" checked={c.overprint} onChange={overprint => set({ overprint })} />
        <Num label="Print seed" value={c.seed} min={0} max={99999} step={1} def={5} onChange={seed => set({ seed })} />
      </>}
    </Group>

    <Group title="Inks" hint={`${c.inks.length} plate${c.inks.length === 1 ? '' : 's'}`}>
      {c.inks.map((ink, i) => <InkCard key={ink.id} ink={ink} index={i} count={c.inks.length} adv={adv} disabled={ht.locked}
        onChange={(p, key) => setInk(ink.id, p, key)}
        onMove={d => editSub(s => { const a = [...s.color.inks], j = i + d; if (j < 0 || j >= a.length) return s; [a[i], a[j]] = [a[j], a[i]]; return { ...s, color: { ...s.color, inks: a } }; })}
        onDuplicate={() => editSub(s => ({ ...s, color: { ...s.color, inks: [...s.color.inks.slice(0, i + 1), { ...JSON.parse(JSON.stringify(ink)), id: defaultInk().id, name: `${ink.name} copy`, angle: ink.angle + 15 }, ...s.color.inks.slice(i + 1)].slice(0, 8) } }))}
        onRemove={() => editSub(s => ({ ...s, color: { ...s.color, inks: s.color.inks.filter(x => x.id !== ink.id) } }))} />)}
      <button type="button" className="btn small" disabled={c.inks.length >= 8 || ht.locked} onClick={() => editSub(s => ({ ...s, color: { ...s.color, inks: [...s.color.inks, defaultInk({ name: `Ink ${s.color.inks.length + 1}`, angle: (s.color.inks.length * 30) % 90, color: s.color.palette[s.color.inks.length % s.color.palette.length] ?? '#222222', blend: s.color.printMode === 'print' ? 'multiply' : 'normal' })] } }))}><Plus />Add ink</button>
    </Group>
  </div>;
}

export function InteractionSection({ ht }: { ht: HT }) {
  const { sub, editSub } = ht, effect = sub.pointerEffect;
  const set = (p: Partial<typeof effect>) => editSub(s => ({ ...s, pointerEffect: { ...s.pointerEffect, ...p } }), 'ht:pointer-effect');
  return <div className="ht-sec" data-testid="ht-interaction">
    <Group title="Pointer interaction" hint={effect.style === 'none' ? 'off' : effect.style}>
      <Pick label="Effect style" value={effect.style} options={[
        { id: 'none', label: 'Off' }, { id: 'repel', label: 'Repel dots' }, { id: 'attract', label: 'Attract dots' },
        { id: 'swirl', label: 'Swirl' }, { id: 'ripple', label: 'Ripple' }, { id: 'trailfx', label: 'TrailFX flow' }, { id: 'grow', label: 'Grow dots' },
        { id: 'shrink', label: 'Shrink dots' }, { id: 'spotlight', label: 'Spotlight' }, { id: 'scatter', label: 'Scatter' },
      ]} onChange={style => set({ style })} />
      {effect.style !== 'none' && <>
        <Num label="Interaction radius" value={effect.radius} min={16} max={1200} step={1} unit="px" def={140} onChange={radius => set({ radius })} />
        <Num label="Strength" value={effect.strength} min={0} max={1} step={0.01} def={0.7} onChange={strength => set({ strength })} />
        {effect.style === 'trailfx' && <Note>{ht.project.shader?.trailFx?.enabled ? 'Dots flow and grow along the active TrailFX pointer path.' : 'Enable TrailFX in the project Interactive panel to drive this effect.'}</Note>}
        <Note>Move a mouse, pen, or touch pointer over the artwork. The live preview responds; saved exports use the pointer position shown in Motion.</Note>
      </>}
    </Group>
  </div>;
}

/* ═══════════ Motion section ═══════════ */

function TrackCard({ t, mode, onChange, onRemove }: { t: AnimTrack; mode: AnimConfig['mode']; onChange: (p: Partial<AnimTrack>) => void; onRemove: () => void }) {
  const amountHint = t.target === 'size' ? 'Scales dot size by a percentage after overlap limiting, so size motion stays visible.' : 'Degrees for rotation / phase, % for size and density, px for offsets.';
  const trackHint: Partial<Record<AnimTrack['target'], string>> = {
    size: 'Scales final dot size after overlap limiting.',
    wave: 'Moves pattern and size phase; the effect is strongest on wave-based patterns or sources.',
    fieldPosition: 'Requires at least one enabled field.',
    fieldStrength: 'Requires at least one enabled field.',
    spiral: 'Most visible with Spiral or Double spiral patterns.',
    morph: 'Choose a different target shape in the Shape panel to see morphing.',
    hue: 'Most visible with coloured inks.',
    inkOffset: 'Moves each ink plate; most visible with multiple inks.',
    registration: 'Shifts ink registration; most visible with multiple inks.',
    warpPhase: 'Requires at least one enabled warp item.',
    warpStrength: 'Requires at least one enabled warp item.',
  };
  return <div className="ht-card">
    <div className="ht-card-head"><b>{ANIM_TARGETS.find(a => a.id === t.target)?.label}</b><span className="ht-spacer" /><Tog label="On" checked={t.enabled} onChange={enabled => onChange({ enabled })} /><button type="button" className="btn small" onClick={onRemove} aria-label="Remove track"><Trash2 /></button></div>
    <Pick label="Animates" value={t.target} options={ANIM_TARGETS} onChange={target => onChange({ target })} />
    <Num label="Amount" value={t.amplitude} min={-720} max={720} step={0.5} def={15} onChange={amplitude => onChange({ amplitude })} hint={amountHint} />
    <Num label="Frequency" value={t.frequency} min={0.05} max={20} step={0.05} def={1} onChange={frequency => onChange({ frequency })} />
    <Num label="Phase" value={t.phase} min={-360} max={360} step={1} unit="°" def={0} onChange={phase => onChange({ phase })} />
    <Num label="Direction" value={t.direction} min={-360} max={360} step={1} unit="°" def={0} onChange={direction => onChange({ direction })} />
    <Tog label="Sync to the loop" checked={t.sync} onChange={sync => onChange({ sync })} />
    {trackHint[t.target] && <Note>{trackHint[t.target]}</Note>}
    {mode === 'keyframes' && <div className="ht-keys">
      <div className="ht-subtitle">Keyframes (time 0–1 → value)</div>
      {t.keys.map((k, i) => <div className="ht-row" key={i}>
        <Num label="Time" value={k.t} min={0} max={1} step={0.01} onChange={v => onChange({ keys: t.keys.map((x, j) => (j === i ? { ...x, t: v } : x)).sort((a, b) => a.t - b.t) })} />
        <Num label="Value" value={k.v} min={-4} max={4} step={0.01} onChange={v => onChange({ keys: t.keys.map((x, j) => (j === i ? { ...x, v } : x)) })} />
        <button type="button" className="btn small" disabled={t.keys.length <= 2} onClick={() => onChange({ keys: t.keys.filter((_, j) => j !== i) })} aria-label="Remove keyframe"><Trash2 /></button>
      </div>)}
      <button type="button" className="btn small" disabled={t.keys.length >= 16} onClick={() => { const a = t.keys[t.keys.length - 2] ?? t.keys[0], b = t.keys[t.keys.length - 1]; onChange({ keys: [...t.keys, { t: (a.t + b.t) / 2, v: (a.v + b.v) / 2 }].sort((x, y) => x.t - y.t) }); }}><Plus />Add keyframe</button>
    </div>}
  </div>;
}

function ModCard({ m, fields, adv, onChange, onRemove, disabled }: { m: ModConfig; fields: { id: string; label: string }[]; adv: boolean; onChange: (p: Partial<ModConfig>) => void; onRemove: () => void; disabled?: boolean }) {
  const fieldSelected = fields.some(f => f.id === m.fieldId);
  const targetHint: Record<ModConfig['target'], string> = {
    size: 'Changes each dot size.',
    spacing: 'Expands or contracts dot positions from the pattern origin.',
    rotation: 'Rotates dot shapes.',
    position: 'Moves dots along the selected direction; combine multiple modulators to build a two-axis flow.',
    orbit: 'Moves dots tangentially around the pattern origin for orbital motion.',
    opacity: 'Changes dot opacity.',
    shape: 'Drives shape variation.',
    color: 'Shifts ink hue.',
    density: 'Changes dot visibility.',
    deformation: 'Changes shape deformation.',
    frequency: 'Changes pattern frequency.',
  };
  return <div className="ht-card">
    <div className="ht-card-head"><b>{MOD_SOURCES.find(s => s.id === m.source)?.label} → {MOD_TARGETS.find(t => t.id === m.target)?.label}</b><span className="ht-spacer" /><Tog label="On" checked={m.enabled} onChange={enabled => onChange({ enabled })} /><button type="button" className="btn small" onClick={onRemove} aria-label="Remove modulation"><Trash2 /></button></div>
    <Pick label="Source" value={m.source} options={MOD_SOURCES} onChange={source => onChange({ source, ...(source === 'field' && !fieldSelected ? { fieldId: fields[0]?.id ?? '' } : {}) })} />
    <Pick label="Target" value={m.target} options={MOD_TARGETS} onChange={target => onChange({ target })} />
    {m.source === 'field' && <>
      {fields.length > 0 && <Pick label="Field input" value={fieldSelected ? m.fieldId : ''} options={[{ id: '', label: 'Choose an enabled field…' }, ...fields]} onChange={fieldId => onChange({ fieldId })} />}
      <Note>{fields.length ? 'Reads the selected field and moves the sample through it over time using Speed.' : 'Add and enable a field in the Fields panel to use it as a moving modulation source.'}</Note>
    </>}
    {m.source === 'curve' && <>
      <Note>Moves through the custom curve over time. Frequency controls how many curve cycles span the artwork.</Note>
      <CurveEditor title="Custom source curve" curve={m.curve} onChange={curve => onChange({ curve })} disabled={disabled} />
    </>}
    {m.source === 'orbit' && <Note>Creates rotating concentric waves with spiral arms. Use it with Position, Orbit around origin, or Size for space-like motion.</Note>}
    <Num label={m.target === 'position' || m.target === 'orbit' ? 'Travel' : 'Amount'} value={m.amount} min={-3} max={3} step={0.01} def={0.3} onChange={amount => onChange({ amount })} hint={targetHint[m.target]} />
    <Num label="Spatial frequency" value={m.frequency} min={0.05} max={40} step={0.05} def={2} onChange={frequency => onChange({ frequency })} />
    <Num label="Speed (cycles/s)" value={m.speed} min={-10} max={10} step={0.05} def={0.25} onChange={speed => onChange({ speed })} />
    <Pick label="Combine with the base value" value={m.blend} options={opts(['add', 'multiply', 'replace', 'max', 'min'] as const)} onChange={blend => onChange({ blend })} />
    <Num label="Direction" value={m.direction} min={-360} max={360} step={1} unit="°" def={0} onChange={direction => onChange({ direction })} hint="Sets the travel axis, or rotates the orbital field." />
    {adv && <>
      <Num label="Phase" value={m.phase} min={-360} max={360} step={1} unit="°" def={0} onChange={phase => onChange({ phase })} />
      <Num label="Offset" value={m.offset} min={-1} max={1} step={0.01} def={0} onChange={offset => onChange({ offset })} />
      <Num label="Range low" value={m.rangeLo} min={0} max={1} step={0.01} def={0} onChange={rangeLo => onChange({ rangeLo, rangeHi: Math.max(rangeLo, m.rangeHi) })} />
      <Num label="Range high" value={m.rangeHi} min={0} max={1} step={0.01} def={1} onChange={rangeHi => onChange({ rangeHi: Math.max(m.rangeLo, rangeHi) })} />
      <Num label="Seed" value={m.seed} min={0} max={99999} step={1} def={9} onChange={seed => onChange({ seed })} />
      {m.source !== 'curve' && <CurveEditor title="Modulation response curve" curve={m.curve} onChange={curve => onChange({ curve })} disabled={disabled} />}
    </>}
    <Note>{targetHint[m.target]}</Note>
  </div>;
}

export function MotionSection({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, doc, patch, editSub, editDoc } = ht, a = sub.animation;
  const set = (p: Partial<AnimConfig>, key?: string) => patch('animation', p, key);
  const setTrack = (id: string, p: Partial<AnimTrack>) => set({ tracks: a.tracks.map(t => (t.id === id ? { ...t, ...p } : t)) }, `ht:track:${id}:${Object.keys(p).join(',')}`);
  const setMod = (id: string, p: Partial<ModConfig>) => editSub(s => ({ ...s, modulation: s.modulation.map(m => (m.id === id ? { ...m, ...p } : m)) }), `ht:mod:${id}:${Object.keys(p).join(',')}`);
  const fieldChoices = sub.fields.filter(f => f.enabled).map((f, i) => ({ id: f.id, label: f.name || `Field ${i + 1}` }));
  const pointerUsed = sub.mapping.routes.some(r => r.enabled && r.source === 'pointer');

  return <div className="ht-sec" data-testid="ht-motion">
    <Group title="Animation" hint={a.enabled ? a.mode : 'off'}>
      <Tog label="Animate this layer" checked={a.enabled} onChange={enabled => set({ enabled, ...(enabled && !a.tracks.length ? { tracks: [defaultTrack({ target: 'rotation', amplitude: 20 })] } : {}) })} />
      {a.enabled && <>
        <Pick label="Mode" value={a.mode} options={ANIM_MODES} onChange={mode => set({ mode })} />
        <Num label="Speed" value={a.speed} min={0.05} max={20} step={0.05} def={1} onChange={speed => set({ speed }, 'ht:anim:speed')} />
        <Num label="Loop length" value={a.duration} min={0.5} max={600} step={0.5} unit="s" def={8} onChange={duration => set({ duration }, 'ht:anim:duration')} />
        <Tog label="Loop" checked={a.loop} onChange={loop => set({ loop })} />
        {adv && <>
          <Pick label="Easing" value={a.easing} options={opts(['linear', 'ease-in', 'ease-out', 'ease-in-out'] as const)} onChange={easing => set({ easing })} />
          <Num label="Start" value={a.start} min={0} max={0.99} step={0.01} def={0} onChange={start => set({ start, end: Math.max(a.end, start + 0.01) })} />
          <Num label="End" value={a.end} min={0.01} max={1} step={0.01} def={1} onChange={end => set({ end: Math.max(a.start + 0.01, end) })} />
        </>}
        <div className="ht-subtitle">Tracks — what moves</div>
        {a.tracks.map(t => <TrackCard key={t.id} t={t} mode={a.mode} onChange={p => setTrack(t.id, p)} onRemove={() => set({ tracks: a.tracks.filter(x => x.id !== t.id) })} />)}
        <button type="button" className="btn small" disabled={a.tracks.length >= 10} onClick={() => set({ tracks: [...a.tracks, defaultTrack({ target: ANIM_TARGETS[a.tracks.length % ANIM_TARGETS.length].id })] })}><Plus />Add track</button>
        <Note>Press Play in the preview to watch it. Animation is deterministic: the same time always gives the same frame, so exports (PNG / SVG / CSS) capture the frame at the preview time below.</Note>
      </>}
    </Group>

    <Group title="Preview frame">
      <Num label="Frame time" value={doc.time} min={0} max={60} step={0.05} unit="s" def={0} onChange={time => editDoc(d => ({ ...d, time }), 'ht:time')} hint="The still frame used when paused and for exports." />
      {pointerUsed && <>
        <Num label="Pointer X" value={doc.pointer.x} min={0} max={100} step={0.5} unit="%" def={50} onChange={x => editDoc(d => ({ ...d, pointer: { ...d.pointer, x } }), 'ht:pointer')} />
        <Num label="Pointer Y" value={doc.pointer.y} min={0} max={100} step={0.5} unit="%" def={50} onChange={y => editDoc(d => ({ ...d, pointer: { ...d.pointer, y } }), 'ht:pointer')} />
        <Note>A route uses the pointer: while the preview is open the real pointer drives it; these values are the position used for exports.</Note>
      </>}
    </Group>

    <Group title="Modulation" hint={`${sub.modulation.length} active`}>
      {sub.modulation.map(m => <ModCard key={m.id} m={m} adv={adv} fields={fieldChoices} disabled={ht.locked} onChange={p => setMod(m.id, p)} onRemove={() => editSub(s => ({ ...s, modulation: s.modulation.filter(x => x.id !== m.id) }))} />)}
      <button type="button" className="btn small" disabled={sub.modulation.length >= 12 || ht.locked} onClick={() => editSub(s => ({ ...s, modulation: [...s.modulation, defaultMod()] }))}><Plus />Add modulator</button>
      <button type="button" className="btn small" disabled={sub.modulation.length > 10 || ht.locked} onClick={() => editSub(s => ({ ...s, modulation: [...s.modulation,
        defaultMod({ source: 'orbit', target: 'orbit', amount: 0.75, frequency: 5, speed: 0.2, blend: 'add' }),
        defaultMod({ source: 'orbit', target: 'size', amount: 0.4, frequency: 3, speed: -0.3, blend: 'add' }),
      ] }))}><Plus />Add space motion</button>
      {!sub.modulation.length && <Note>Modulators layer waves, noise, curves, fields or orbital waves onto a target such as dot size, rotation or position.</Note>}
    </Group>
  </div>;
}

