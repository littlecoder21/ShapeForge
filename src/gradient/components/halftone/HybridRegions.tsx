import { Plus } from 'lucide-react';
import { defaultHybridSource, defaultRegion, defaultZone, hid, PATTERN_TYPES } from '../../halftone/defaults';
import { PATTERN_INFO } from '../../halftone/patterns';
import { HYBRID_BLENDS, MORPH_DRIVES, SHAPE_ORIENTATIONS, type ComposeConfig, type HybridSource, type PatternRegion, type PatternType, type ShapeBehavior } from '../../halftone/types';
import { Group, Note, Num, Pick, Tog, type HT } from './kit';
import { InfluenceControls, ItemHead, ZoneControls, duplicateItem, moveItem, patchItem } from './Zones';

const MAX_SOURCES = 8, MAX_REGIONS = 12;
const patternOptions = PATTERN_TYPES.filter(t => t !== 'hybrid').map(id => ({ id, label: PATTERN_INFO[id].label, group: PATTERN_INFO[id].group }));

/* ═══════════ Hybrid pattern composition (Pattern tab) ═══════════
 * Several pattern sources become ONE deterministic dot set. Set blends (union / additive / intersect / subtract) combine
 * points through a spatial hash; ownership blends (weighted / masked / density / spatial) decide per position which source owns it.
 */

function SourceRow({ src, index, count, onChange, onMove, onDuplicate, onRemove }: {
  src: HybridSource; index: number; count: number;
  onChange: (p: Partial<HybridSource>) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void;
}) {
  const info = HYBRID_BLENDS.find(b => b.id === src.blend);
  const weighted = src.blend === 'weighted' || src.blend === 'density' || src.blend === 'spatial' || src.blend === 'masked';
  return <div className="ht-card" data-testid={`ht-source-${index}`}>
    <ItemHead title={`${index + 1}. ${PATTERN_INFO[src.type].label}`} enabled={src.enabled} onEnabled={enabled => onChange({ enabled })}
      onUp={index > 0 ? () => onMove(-1) : undefined} onDown={index < count - 1 ? () => onMove(1) : undefined} onDuplicate={onDuplicate} onRemove={onRemove} />
    <Pick label="Pattern" value={src.type} options={patternOptions} groups onChange={type => onChange({ type })} />
    <Pick label="Blend" value={src.blend} options={HYBRID_BLENDS.map(b => ({ id: b.id, label: b.label }))} onChange={blend => onChange({ blend, mask: blend === 'masked' || blend === 'spatial' ? { ...src.mask, enabled: true } : src.mask })} />
    <Note>{info?.blurb}</Note>
    {weighted && <Num label="Weight" value={src.weight} min={0} max={1} step={0.01} def={1} onChange={weight => onChange({ weight })} hint="How much of the result this pattern owns." />}
    <Num label="Dots kept" value={src.density} min={0} max={1} step={0.01} def={1} onChange={density => onChange({ density })} />
    <Num label="Spacing × " value={src.spacing} min={0.2} max={5} step={0.01} def={1} onChange={spacing => onChange({ spacing })} hint="Relative to the layer spacing." />
    <Num label="Scale" value={src.scale} min={0.1} max={8} step={0.05} def={1} onChange={scale => onChange({ scale })} />
    <Num label="Rotation" value={src.rotation} min={-360} max={360} step={1} unit="°" def={0} onChange={rotation => onChange({ rotation })} />
    <Num label="Offset X" value={src.offsetX} min={-400} max={400} step={1} unit="px" def={0} onChange={offsetX => onChange({ offsetX })} />
    <Num label="Offset Y" value={src.offsetY} min={-400} max={400} step={1} unit="px" def={0} onChange={offsetY => onChange({ offsetY })} />
    <Num label="Seed" value={src.seed} min={0} max={99999} step={1} def={5} onChange={seed => onChange({ seed })} />
    {src.blend === 'density' && <>
      <Num label="Field scale" value={src.fieldScale} min={16} max={3000} step={1} unit="px" def={220} onChange={fieldScale => onChange({ fieldScale })} />
      <Num label="Field seed" value={src.fieldSeed} min={0} max={99999} step={1} def={8} onChange={fieldSeed => onChange({ fieldSeed })} />
    </>}
    <Tog label="Limit to a mask zone" checked={src.mask.enabled} onChange={enabled => onChange({ mask: { ...src.mask, enabled } })} />
    {src.mask.enabled && <ZoneControls zone={src.mask.zone} onChange={p => onChange({ mask: { ...src.mask, zone: { ...src.mask.zone, ...p } } })} />}
  </div>;
}

export function ComposeGroup({ ht }: { ht: HT }) {
  const { sub, editSub } = ht, c = sub.compose;
  const setC = (p: Partial<ComposeConfig>, key?: string) => editSub(s => ({ ...s, compose: { ...s.compose, ...p } }), key ?? `ht:compose:${Object.keys(p).join(',')}`);
  const setSrc = (id: string, p: Partial<HybridSource>) => setC({ sources: patchItem(c.sources, id, p) }, `ht:source:${id}:${Object.keys(p).join(',')}`);
  return <Group title="Hybrid patterns" hint={c.enabled ? `${c.sources.filter(s => s.enabled).length + (c.includeBase ? 1 : 0)} sources` : 'off'}>
    <Tog label="Blend several patterns into one" checked={c.enabled} onChange={enabled => setC({ enabled })} />
    {c.enabled && <>
      <Tog label={`Include this layer’s ${PATTERN_INFO[sub.pattern.type].label} pattern`} checked={c.includeBase} onChange={includeBase => setC({ includeBase })} />
      <Num label="Merge tolerance" value={c.tolerance} min={0.05} max={1} step={0.01} def={0.35} onChange={tolerance => setC({ tolerance })} hint="Dots closer than this fraction of the spacing count as the same dot." />
      {c.sources.map((s, i) => <SourceRow key={s.id} src={s} index={i} count={c.sources.length} onChange={p => setSrc(s.id, p)} onMove={dir => setC({ sources: moveItem(c.sources, s.id, dir) })}
        onDuplicate={() => setC({ sources: duplicateItem(c.sources, s.id, x => ({ ...x, id: hid('hs') }), MAX_SOURCES) })} onRemove={() => setC({ sources: c.sources.filter(x => x.id !== s.id) })} />)}
      <button type="button" className="btn small" disabled={c.sources.length >= MAX_SOURCES} onClick={() => setC({ sources: [...c.sources, defaultHybridSource('hex', { rotation: 15, seed: 5 + c.sources.length })].slice(0, MAX_SOURCES) })}><Plus />Add pattern source</button>
      {c.sources.length === 0 && <Note>Add a second pattern, then choose how it combines: Union, Intersect and Subtract make moiré and cut-outs; Masked and Spatial swap patterns across the canvas.</Note>}
    </>}
  </Group>;
}

/* ═══════════ Regions tab ═══════════
 * A region is a zone with its own overrides. It uses the same pattern, density, size and tone machinery as the rest of the
 * layer — an overlap of regions just combines their numbers by the chosen blend.
 */

function RegionRow({ rg, index, count, onChange, onMove, onDuplicate, onRemove }: {
  rg: PatternRegion; index: number; count: number;
  onChange: (p: Partial<PatternRegion>) => void; onMove: (dir: -1 | 1) => void; onDuplicate: () => void; onRemove: () => void;
}) {
  return <div className="ht-card" data-testid={`ht-region-${index}`}>
    <ItemHead title={`${index + 1}. Region · ${rg.zone.shape}`} enabled={rg.enabled} onEnabled={enabled => onChange({ enabled })}
      onUp={index > 0 ? () => onMove(-1) : undefined} onDown={index < count - 1 ? () => onMove(1) : undefined} onDuplicate={onDuplicate} onRemove={onRemove} />
    <ZoneControls zone={rg.zone} onChange={p => onChange({ zone: { ...rg.zone, ...p } })} />
    <Pick label="Pattern inside" value={rg.patternType as PatternType | ''} groups options={[{ id: '' as PatternType | '', label: 'Keep the layer pattern', group: '' }, ...patternOptions.map(o => ({ ...o, id: o.id as PatternType | '' }))]} onChange={patternType => onChange({ patternType })} />
    {rg.patternType !== '' && <>
      <Pick label="How it combines" value={rg.mode} options={[{ id: 'replace', label: 'Replace the layer pattern' }, { id: 'add', label: 'Add on top' }, { id: 'crossfade', label: 'Cross-fade softly' }]} onChange={mode => onChange({ mode })} />
      <Num label="Spacing ×" value={rg.spacing} min={0.2} max={5} step={0.01} def={1} onChange={spacing => onChange({ spacing })} />
      <Num label="Rotation" value={rg.rotation} min={-360} max={360} step={1} unit="°" def={0} onChange={rotation => onChange({ rotation })} />
      <Num label="Seed" value={rg.seed} min={0} max={99999} step={1} def={9} onChange={seed => onChange({ seed })} />
    </>}
    <Num label="Density ×" value={rg.density} min={0} max={3} step={0.01} def={1} onChange={density => onChange({ density })} hint="0 empties the region; above 1 adds infill." />
    <Num label="Dot size ×" value={rg.dotSize} min={0} max={4} step={0.01} def={1} onChange={dotSize => onChange({ dotSize })} />
    <Num label="Variation" value={rg.variation} min={0} max={1} step={0.01} def={0} onChange={variation => onChange({ variation })} hint="Random size variation added inside the region." />
    <Num label="Tone shift" value={rg.tone} min={-1} max={1} step={0.01} def={0} onChange={tone => onChange({ tone })} hint="Makes the region lighter (−) or darker (+) before dots are sized." />
    <Num label="Warp influence" value={rg.warpInfluence} min={0} max={3} step={0.01} def={1} onChange={warpInfluence => onChange({ warpInfluence })} hint="0 shields the region from the warp stack." />
    <Num label="Opacity" value={rg.opacity} min={0} max={1} step={0.01} def={1} onChange={opacity => onChange({ opacity })} />
    <Pick label="Where regions overlap" value={rg.blend} options={[{ id: 'normal', label: 'Later region wins' }, { id: 'multiply', label: 'Multiply' }, { id: 'add', label: 'Add' }]} onChange={blend => onChange({ blend })} />
  </div>;
}

export function RegionsSection({ ht }: { ht: HT }) {
  const { sub, editSub } = ht, regions = sub.regions;
  const setR = (list: PatternRegion[], key?: string) => editSub(s => ({ ...s, regions: list }), key ?? 'ht:regions');
  const setOne = (id: string, p: Partial<PatternRegion>) => setR(patchItem(regions, id, p), `ht:region:${id}:${Object.keys(p).join(',')}`);
  return <div className="ht-sec" data-testid="ht-regions">
    <Note>Regions let different parts of the canvas behave differently — a different pattern, denser or sparser dots, bigger dots, lighter tone or lower opacity — with soft edges. They are part of the same engine, so tone, warp, fields and exports treat them like everything else.</Note>
    <Group title="Regions" hint={`${regions.length} region${regions.length === 1 ? '' : 's'}`}>
      {regions.map((rg, i) => <RegionRow key={rg.id} rg={rg} index={i} count={regions.length} onChange={p => setOne(rg.id, p)} onMove={dir => setR(moveItem(regions, rg.id, dir))}
        onDuplicate={() => setR(duplicateItem(regions, rg.id, x => ({ ...x, id: hid('rg') }), MAX_REGIONS))} onRemove={() => setR(regions.filter(x => x.id !== rg.id))} />)}
      <div className="btn-row">
        <button type="button" className="btn small" disabled={regions.length >= MAX_REGIONS} onClick={() => setR([...regions, defaultRegion({ zone: defaultZone({ shape: 'ellipse', x: 50, y: 50, width: 28, height: 22, feather: 0.35 }) })].slice(0, MAX_REGIONS))}><Plus />Add region</button>
        <button type="button" className="btn small" disabled={regions.length >= MAX_REGIONS} onClick={() => setR([...regions, defaultRegion({ patternType: 'hex', mode: 'replace', dotSize: 1.2 })].slice(0, MAX_REGIONS))}><Plus />Region with its own pattern</button>
      </div>
      {regions.length === 0 && <Note>No regions yet. Add one, then drag its centre and radius handles (pink) on the canvas.</Note>}
    </Group>
  </div>;
}

/* ═══════════ Shape behaviour (Shape tab) ═══════════ */

export function BehaviorGroup({ ht, adv }: { ht: HT; adv: boolean }) {
  const { sub, editSub } = ht, s = sub.shape, b = s.behavior;
  const setB = (p: Partial<ShapeBehavior>, key?: string) => editSub(l => ({ ...l, shape: { ...l.shape, behavior: { ...l.shape.behavior, ...p } } }), key ?? `ht:behavior:${Object.keys(p).join(',')}`);
  return <>
    <Group title="Alignment" hint="turn dots toward flow, tone or noise">
      <Pick label="Align to" value={b.align} options={[{ id: 'none', label: 'Off' }, { id: 'flow', label: 'Field flow' }, { id: 'gradient', label: 'Tone gradient' }, { id: 'noise', label: 'Smooth noise' }]} onChange={align => setB({ align })} />
      {b.align !== 'none' && <>
        <Num label="Amount" value={b.alignAmount} min={0} max={1} step={0.01} def={1} onChange={alignAmount => setB({ alignAmount })} />
        <Num label="Offset" value={b.alignOffset} min={-360} max={360} step={1} unit="°" def={0} onChange={alignOffset => setB({ alignOffset })} hint="90° makes dots run along contours instead of across them." />
        {b.align === 'noise' && <Num label="Noise scale" value={b.alignScale} min={16} max={2000} step={1} unit="px" def={240} onChange={alignScale => setB({ alignScale })} />}
        {b.align === 'flow' && sub.fields.length === 0 && <Note tone="warn">Flow comes from the layer’s fields — add one in the Fields tab.</Note>}
      </>}
    </Group>
    <Group title="Directional scaling" hint="stretch or squash along an axis">
      <Tog label="Stretch dots" checked={b.stretchEnabled} onChange={stretchEnabled => setB({ stretchEnabled })} />
      {b.stretchEnabled && <>
        <Pick label="Stretch along" value={b.stretchAxis} options={[{ id: 'orientation', label: 'The dot’s own direction' }, { id: 'flow', label: 'Field flow' }, { id: 'gradient', label: 'Tone gradient' }, { id: 'radial', label: 'Away from the origin' }, { id: 'tangent', label: 'Around the origin' }, { id: 'fixed', label: 'A fixed angle' }]} onChange={stretchAxis => setB({ stretchAxis })} />
        {b.stretchAxis === 'fixed' && <Num label="Angle" value={b.stretchAngle} min={-720} max={720} step={1} unit="°" def={0} onChange={stretchAngle => setB({ stretchAngle })} />}
        <Num label="Amount" value={b.stretchAmount} min={-0.9} max={4} step={0.01} def={0.6} onChange={stretchAmount => setB({ stretchAmount })} hint="Positive elongates, negative squashes." />
        <Num label="Driven by tone" value={b.stretchTone} min={-1} max={1} step={0.01} def={0} onChange={stretchTone => setB({ stretchTone })} hint="Brighter areas stretch more (positive) or less (negative)." />
        <Num label="Limit" value={b.stretchMax} min={1} max={8} step={0.1} def={3} onChange={stretchMax => setB({ stretchMax })} hint="Largest stretch (and 1 ÷ limit is the strongest squash)." />
        {b.stretchAxis !== 'orientation' && <Note>Stretching along an axis also turns each dot to that axis, so a non-symmetric shape rotates with it.</Note>}
      </>}
    </Group>
    {adv && <>
      <Group title="Spatial variation" hint="smooth, coherent changes">
        <Num label="Amount" value={b.spatialAmount} min={0} max={1} step={0.01} def={0} onChange={spatialAmount => setB({ spatialAmount })} />
        {b.spatialAmount > 0 && <>
          <Num label="Scale" value={b.spatialScale} min={16} max={2000} step={1} unit="px" def={260} onChange={spatialScale => setB({ spatialScale })} />
          <Num label="Size share" value={b.spatialSize} min={0} max={1} step={0.01} def={0.5} onChange={spatialSize => setB({ spatialSize })} />
          <Num label="Rotation share" value={b.spatialRotation} min={0} max={1} step={0.01} def={0.5} onChange={spatialRotation => setB({ spatialRotation })} />
        </>}
        <Num label="Irregularity" value={b.irregularity} min={0} max={1} step={0.01} def={0} onChange={irregularity => setB({ irregularity })} hint="Smooth, coherent irregularity added to the deformation." />
        {b.irregularity > 0 && <Num label="Irregularity scale" value={b.irregularityScale} min={16} max={2000} step={1} unit="px" def={160} onChange={irregularityScale => setB({ irregularityScale })} />}
      </Group>
      <Group title="Shape distribution" hint="which variation shape goes where">
        <Pick label="Distribute variation shapes" value={b.distribution} options={[{ id: 'random', label: 'Random' }, { id: 'sequence', label: 'In sequence' }, { id: 'noise', label: 'Smooth noise patches' }, { id: 'radial', label: 'Rings from the origin' }, { id: 'tone', label: 'By tone' }, { id: 'checker', label: 'Checker' }]} onChange={distribution => setB({ distribution })} />
        {(b.distribution === 'noise' || b.distribution === 'radial' || b.distribution === 'checker') && <Num label="Scale" value={b.distributionScale} min={16} max={2000} step={1} unit="px" def={200} onChange={distributionScale => setB({ distributionScale })} />}
        {s.variation <= 0 && <Note>Raise “Shape variation” below and pick variation shapes for this to take effect.</Note>}
      </Group>
      <Group title="Limit behaviour to a zone">
        <InfluenceControls value={b.influence} onChange={influence => setB({ influence })} label="Behaviour only inside a zone" />
      </Group>
    </>}
  </>;
}

export const ORIENTATION_OPTIONS = SHAPE_ORIENTATIONS.map(o => ({ id: o.id, label: o.label }));
export const MORPH_DRIVE_OPTIONS = MORPH_DRIVES.map(o => ({ id: o.id, label: o.label }));
