import type { ReactNode } from 'react';
import { ChevronDown, ChevronUp, Copy, RotateCcw, Trash2 } from 'lucide-react';
import { defaultSource } from '../../halftone/defaults';
import { ZONE_SHAPES, type SourceKind, type ZoneConfig, type ZoneInfluence } from '../../halftone/types';
import { Num, Pick, Tog, opts } from './kit';
import CurveShapeEditor from './CurveShapeEditor';

/* ═══════════ Shared building blocks for the zone based panels ═══════════
 * A zone is the one region shape the engine uses for density zones, pattern regions, hybrid masks and warp / behaviour
 * influence, so there is exactly one editor for it.
 */

const MASK_KINDS: SourceKind[] = ['noise', 'ridged', 'cellular', 'linear', 'radial', 'stripes', 'waves', 'checker'];
const MASK_LABEL: Partial<Record<SourceKind, string>> = { noise: 'Noise', ridged: 'Ridged noise', cellular: 'Cellular noise', linear: 'Linear gradient', radial: 'Radial gradient', stripes: 'Stripes', waves: 'Waves', checker: 'Checker' };

export function ZoneControls({ zone, onChange }: { zone: ZoneConfig; onChange: (p: Partial<ZoneConfig>) => void }) {
  const s = zone.shape, rect = s === 'ellipse' || s === 'rect', curve = s === 'curve', mask = s === 'mask';
  return <div className="ht-stack">
    <Pick label="Zone shape" value={s} options={ZONE_SHAPES.map(z => ({ id: z.id, label: z.label }))}
      onChange={shape => onChange({ shape, source: shape === 'mask' && !zone.source ? defaultSource({ kind: 'noise', scale: 220 }) : zone.source })} />
    {!mask && <>
      <Num label="Centre X" value={zone.x} min={-50} max={150} step={0.5} unit="%" def={50} onChange={x => onChange({ x })} />
      <Num label="Centre Y" value={zone.y} min={-50} max={150} step={0.5} unit="%" def={50} onChange={y => onChange({ y })} />
      <Num label={s === 'linear' ? 'Ramp length' : rect || curve ? 'Half-width' : 'Radius'} value={zone.width} min={0.5} max={300} step={0.5} unit="%" def={30} onChange={width => onChange({ width })} hint="Percent of the shorter canvas side." />
      {(rect || curve) && <Num label="Half-height" value={zone.height} min={0.5} max={300} step={0.5} unit="%" def={30} onChange={height => onChange({ height })} />}
      {(rect || curve || s === 'linear') && <Num label={s === 'linear' ? 'Direction' : 'Rotation'} value={zone.rotation} min={-360} max={360} step={1} unit="°" def={0} onChange={rotation => onChange({ rotation })} />}
    </>}
    {curve && <CurveShapeEditor points={zone.curvePoints} onChange={curvePoints => onChange({ curvePoints })} />}
    {mask && <>
      <Pick label="Mask source" value={zone.source?.kind ?? 'noise'} options={MASK_KINDS.map(id => ({ id, label: MASK_LABEL[id] ?? id }))}
        onChange={kind => onChange({ source: { ...(zone.source ?? defaultSource({ kind: 'noise', scale: 220 })), kind } })} />
      <Num label="Mask scale" value={zone.source?.scale ?? 220} min={8} max={2000} step={1} unit="px" def={220} onChange={scale => onChange({ source: { ...(zone.source ?? defaultSource({ kind: 'noise' })), scale } })} />
      <Num label="Mask seed" value={zone.source?.seed ?? 7} min={0} max={99999} step={1} def={7} onChange={seed => onChange({ source: { ...(zone.source ?? defaultSource({ kind: 'noise' })), seed } })} />
      <Num label="Threshold" value={zone.threshold} min={0} max={1} step={0.01} def={0.5} onChange={threshold => onChange({ threshold })} />
    </>}
    {s !== 'linear' && <Num label="Feather" value={zone.feather} min={0} max={1} step={0.01} def={0.3} onChange={feather => onChange({ feather })} hint="How much of the zone is a soft edge (0 = hard)." />}
    {s === 'linear' && <Num label="Softness" value={zone.feather} min={0} max={1} step={0.01} def={0.5} onChange={feather => onChange({ feather })} />}
    <Pick label="Falloff" value={zone.falloff} options={opts(['smooth', 'linear', 'gaussian', 'none'] as const)} onChange={falloff => onChange({ falloff })} />
    <Tog label="Invert zone" checked={zone.invert} onChange={invert => onChange({ invert })} />
  </div>;
}

/** "Limit this effect to a zone" — the same gate is used by warp items, density ops and shape behaviour. */
export function InfluenceControls({ value, onChange, label }: { value: ZoneInfluence; onChange: (v: ZoneInfluence) => void; label?: string }) {
  return <div className="ht-stack">
    <Tog label={label ?? 'Limit to a zone'} checked={value.enabled} onChange={enabled => onChange({ ...value, enabled })} />
    {value.enabled && <>
      <Num label="Influence" value={value.amount} min={0} max={1} step={0.01} def={1} onChange={amount => onChange({ ...value, amount })} hint="1 = the effect only acts inside the zone; 0 = everywhere." />
      <ZoneControls zone={value.zone} onChange={p => onChange({ ...value, zone: { ...value.zone, ...p } })} />
    </>}
  </div>;
}

/** Header row of a stack item: title, enable switch and the add / remove / duplicate / reorder / reset buttons. */
export function ItemHead({ title, enabled, onEnabled, onUp, onDown, onDuplicate, onReset, onRemove }: {
  title: ReactNode; enabled: boolean; onEnabled: (v: boolean) => void;
  onUp?: () => void; onDown?: () => void; onDuplicate?: () => void; onReset?: () => void; onRemove: () => void;
}) {
  return <div className="ht-card-head">
    <b>{title}</b>
    <span className="ht-spacer" />
    <Tog label="On" checked={enabled} onChange={onEnabled} />
    <button type="button" className="btn small" onClick={onUp} disabled={!onUp} aria-label="Move up"><ChevronUp /></button>
    <button type="button" className="btn small" onClick={onDown} disabled={!onDown} aria-label="Move down"><ChevronDown /></button>
    {onDuplicate && <button type="button" className="btn small" onClick={onDuplicate} aria-label="Duplicate"><Copy /></button>}
    {onReset && <button type="button" className="btn small" onClick={onReset} aria-label="Reset to defaults"><RotateCcw /></button>}
    <button type="button" className="btn small danger" onClick={onRemove} aria-label="Remove"><Trash2 /></button>
  </div>;
}

/* ───────────── list helpers (pure) ───────────── */

export function moveItem<T extends { id: string }>(list: T[], id: string, dir: -1 | 1): T[] {
  const i = list.findIndex(x => x.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const a = [...list];
  [a[i], a[j]] = [a[j], a[i]];
  return a;
}
export const patchItem = <T extends { id: string }>(list: T[], id: string, p: Partial<T>): T[] => list.map(x => (x.id === id ? { ...x, ...p } : x));
export function duplicateItem<T extends { id: string }>(list: T[], id: string, fresh: (item: T) => T, max: number): T[] {
  const i = list.findIndex(x => x.id === id);
  if (i < 0 || list.length >= max) return list;
  const a = [...list];
  a.splice(i + 1, 0, fresh(list[i]));
  return a;
}
