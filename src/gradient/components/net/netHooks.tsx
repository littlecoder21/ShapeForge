import type { ReactNode } from 'react';
import { ValueControl } from '../../../shared/controls';
import { useStore } from '../../engine/store';
import type { Frame, NetMesh } from '../../net/types';
import { useStudio } from '../studioContext';
import { useNetActions, type NetActions } from './netActions';
import { activeNetLayer, useNetUi, useNetUiState, type NetUi, type NetUiState } from './netUi';

/** Everything a grid-editor panel needs: the active mesh, the shared actions and the editor state. */
export interface NetPanelCtx {
  layerId: string | null; net: NetMesh | null; frame: Frame;
  actions: NetActions; ui: NetUi; st: NetUiState;
  announce: (m: string) => void;
  /** one undo step per call (or per slider gesture when `coalesce` is set) */
  edit: (fn: (net: NetMesh, frame: Frame) => NetMesh, coalesce?: string) => void;
}

export function useNetPanel(): NetPanelCtx {
  const { store, announce } = useStudio();
  const actions = useNetActions();
  const ui = useNetUi();
  const st = useNetUiState(ui, s => s);
  const layer = useStore(store, s => activeNetLayer(s.project, s.layerId));
  const frame = useStore(store, s => s.project.canvas);
  return { layerId: layer?.id ?? null, net: layer?.net ?? null, frame, actions, ui, st, announce, edit: (fn, coalesce) => actions.editor.edit(fn, coalesce ? { coalesce } : undefined) };
}

/** Slider + number box whose drag is one undo step. */
export function Num({ label, value, min, max, step = 1, unit, def, set, testId }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; def?: number; set: (v: number) => void; testId?: string }) {
  const { store } = useStudio();
  return <ValueControl label={label} value={value} min={min} max={max} step={step} unit={unit} def={def} onBegin={() => store.begin()} onCommit={() => store.end()} onChange={set} testId={testId} />;
}

export function Row({ children }: { children: ReactNode }) { return <div className="ns-row">{children}</div>; }

export function Btn({ children, onClick, on, disabled, title, testId, wide }: { children: ReactNode; onClick: () => void; on?: boolean; disabled?: boolean; title?: string; testId?: string; wide?: boolean }) {
  return <button type="button" className={`btn${on ? ' on' : ''}${wide ? ' ns-wide' : ''}`} onClick={onClick} disabled={disabled} title={title} data-testid={testId}>{children}</button>;
}

/** Labelled native select (the studio has no shared one); used wherever a list is too long for a segmented control. */
export function Pick<T extends string>({ label, value, options, onChange, testId, disabled }: { label: string; value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void; testId?: string; disabled?: boolean }) {
  return <label className="ns-select"><span>{label}</span>
    <select value={value} onChange={e => onChange(e.target.value as T)} disabled={disabled} data-testid={testId}>{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
  </label>;
}

/** A row of toggle chips (existing `chip` styling). */
export function Chips({ children, label }: { children: ReactNode; label?: string }) { return <div className="gs-chips" role="group" aria-label={label}>{children}</div>; }
