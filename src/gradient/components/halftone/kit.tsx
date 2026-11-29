import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Switch, ValueControl } from '../../../shared/controls';
import { useStore } from '../../engine/store';
import type { GradientProject } from '../../engine/model';
import { useStudio } from '../ui';
import type { HalftoneDoc, HalftoneLayer, MappingConfig } from '../../halftone/types';

/* ═══════════ Shared pieces of the Halftone Studio UI ═══════════
 * Every control writes to the real halftone document stored on the selected GradientLayer through `store.updateLayer`,
 * so undo/redo, autosave, project JSON and every export keep working with no extra plumbing.
 */

type Group = 'pattern' | 'shape' | 'color' | 'animation' | 'advanced';

export interface HT {
  layerId: string;
  doc: HalftoneDoc;
  project: GradientProject;
  sub: HalftoneLayer;
  canvas: { w: number; h: number };
  locked: boolean;
  /** replace the whole document */
  editDoc: (fn: (d: HalftoneDoc) => HalftoneDoc, key?: string) => void;
  /** change the selected sub-layer */
  editSub: (fn: (s: HalftoneLayer) => HalftoneLayer, key?: string) => void;
  /** merge into a top-level group of the selected sub-layer */
  patch: <K extends Group>(group: K, p: Partial<HalftoneLayer[K]>, key?: string) => void;
  /** merge into one part of the mapping (source / tone / size / mask) */
  patchMap: <K extends 'source' | 'tone' | 'size' | 'mask'>(part: K, p: Partial<MappingConfig[K]>, key?: string) => void;
  announce: (message: string) => void;
}

export function useHalftone(layerId: string): HT | null {
  const { store, announce } = useStudio();
  const layer = useStore(store, s => s.project.layers.find(l => l.id === layerId) ?? null);
  const canvas = useStore(store, s => s.project.canvas);
  const project = useStore(store, s => s.project);
  const doc = layer?.halftone ?? null;
  const sub = doc ? doc.layers.find(l => l.id === doc.selected) ?? doc.layers[0] : null;

  const editDoc = useCallback((fn: (d: HalftoneDoc) => HalftoneDoc, key?: string) =>
    store.updateLayer(layerId, l => (l.halftone ? { ...l, halftone: fn(l.halftone) } : l), { coalesce: key }), [store, layerId]);
  const editSub = useCallback((fn: (s: HalftoneLayer) => HalftoneLayer, key?: string) =>
    editDoc(d => { const id = d.selected; return { ...d, layers: d.layers.map(x => (x.id === id ? fn(x) : x)) }; }, key), [editDoc]);

  return useMemo(() => {
    if (!doc || !sub) return null;
    const patch: HT['patch'] = (group, p, key) => editSub(s => ({ ...s, [group]: { ...(s[group] as object), ...p } }), key ?? `ht:${group}:${Object.keys(p).join(',')}`);
    const patchMap: HT['patchMap'] = (part, p, key) => editSub(s => ({ ...s, mapping: { ...s.mapping, [part]: { ...s.mapping[part], ...p } } }), key ?? `ht:map:${part}:${Object.keys(p).join(',')}`);
    return { layerId, doc, project, sub, canvas, locked: sub.locked, editDoc, editSub, patch, patchMap, announce };
  }, [doc, project, sub, canvas, layerId, editDoc, editSub, announce]);
}

/* ───────────── controls ───────────── */

export function Num(props: { label: string; value: number; min: number; max: number; step?: number; unit?: string; def?: number; onChange: (v: number) => void; hint?: string }) {
  const { hint, ...rest } = props;
  return <div className="ht-num" title={hint}><ValueControl {...rest} /></div>;
}

export function Pick<T extends string>({ label, value, options, onChange, groups }: { label: string; value: T; options: { id: T; label: string; group?: string }[]; onChange: (v: T) => void; groups?: boolean }) {
  const grouped = groups ? [...new Set(options.map(o => o.group ?? ''))] : null;
  return <label className="ht-pick">
    <span className="field-label">{label}</span>
    <select className="generate-select" value={value} onChange={e => onChange(e.target.value as T)} aria-label={label}>
      {grouped ? grouped.map(g => <optgroup key={g} label={g}>{options.filter(o => (o.group ?? '') === g).map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</optgroup>)
        : options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
    </select>
  </label>;
}

export const Tog = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) => <Switch label={label} checked={checked} onChange={onChange} />;

export const Group = ({ title, children, hint }: { title: string; children: ReactNode; hint?: string }) => <div className="ht-group">
  <div className="ht-group-title">{title}{hint && <small>{hint}</small>}</div>
  {children}
</div>;

export const Note = ({ children, tone }: { children: ReactNode; tone?: 'warn' }) => <p className={`ht-note ${tone ?? ''}`} role={tone === 'warn' ? 'status' : undefined}>{children}</p>;

/** A text field that commits on blur / Enter (names, text sources, JSON). */
export function TextField({ label, value, onCommit, placeholder, multiline }: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string; multiline?: boolean }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const done = () => { if (draft !== value) onCommit(draft); };
  return <label className="ht-text">
    <span className="field-label">{label}</span>
    {multiline
      ? <textarea className="ht-input" rows={3} value={draft} placeholder={placeholder} onChange={e => setDraft(e.target.value)} onBlur={done} />
      : <input className="ht-input" value={draft} placeholder={placeholder} onChange={e => setDraft(e.target.value)} onBlur={done} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />}
  </label>;
}

/* ───────────── small helpers ───────────── */

export const titleCase = (id: string) => id.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());
export const opts = <T extends string>(ids: readonly T[]) => ids.map(id => ({ id, label: titleCase(id) }));

export function download(name: string, data: string | Blob, type = 'application/json') {
  const blob = typeof data === 'string' ? new Blob([data], { type }) : data;
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** localStorage with try/catch (private windows and blocked storage must never break the panel). */
export const storage = {
  get<T>(key: string, fallback: T): T { try { const v = localStorage.getItem(key); return v === null ? fallback : (JSON.parse(v) as T); } catch { return fallback; } },
  set(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } },
};

export function usePersisted<T>(key: string, fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => storage.get(key, fallback));
  const ref = useRef(key);
  ref.current = key;
  return [value, (v: T) => { setValue(v); storage.set(ref.current, v); }];
}
