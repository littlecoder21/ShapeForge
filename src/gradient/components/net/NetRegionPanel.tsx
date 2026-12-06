import { Eye, EyeOff, Trash2 } from 'lucide-react';
import { Section, Switch } from '../../../shared/controls';
import { EFFECTS, EFFECT_LIST, newEffect } from '../../engine/effects';
import {
  REGION_COLORS, addCellsToRegion, allCellKeys, deleteRegion, duplicateRegion, removeCellsFromRegion, resetCells, setCellEffects, setCellGrade, setRegionAdjust, updateRegion,
} from '../../net/regions';
import type { NetEffect, NetGrade } from '../../net/types';
import { Empty } from '../ui';
import { Btn, Chips, Num, Row, useNetPanel } from './netHooks';

const GRADE: readonly { key: keyof NetGrade; label: string; min: number; max: number; step: number; def: number; unit?: string }[] = [
  { key: 'brightness', label: 'Brightness', min: -1, max: 1, step: 0.01, def: 0 },
  { key: 'contrast', label: 'Contrast', min: 0, max: 3, step: 0.01, def: 1 },
  { key: 'saturation', label: 'Saturation', min: 0, max: 3, step: 0.01, def: 1 },
  { key: 'hue', label: 'Hue shift', min: -360, max: 360, step: 1, def: 0, unit: '°' },
  { key: 'gamma', label: 'Gamma', min: 0.2, max: 4, step: 0.01, def: 1 },
  { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01, def: 0 },
];

/** Grade sliders. A value equal to its default removes that override, so untouched fields stay inherited. */
function GradeSliders({ grade, set, prefix }: { grade: NetGrade; set: (patch: NetGrade, coalesce: string) => void; prefix: string }) {
  return <>{GRADE.map(g => <Num key={g.key} label={g.label} value={grade[g.key] ?? g.def} min={g.min} max={g.max} step={g.step} def={g.def} unit={g.unit}
    set={v => set({ [g.key]: Math.abs(v - g.def) < 1e-9 ? undefined : v } as NetGrade, `${prefix}-${g.key}`)} testId={`${prefix}-${g.key}`} />)}</>;
}

/** The studio's own effect registry, limited to the effects a canvas can draw (blur, colour filters, bloom …). */
function LocalEffects({ effects, onChange, prefix }: { effects: readonly NetEffect[]; onChange: (next: NetEffect[]) => void; prefix: string }) {
  const patch = (id: string, fn: (e: NetEffect) => NetEffect) => onChange(effects.map(e => (e.id === id ? fn(e) : e)));
  return <div className="ns-fx" data-testid={`${prefix}-fx`}>
    <Chips label="Add a local effect">
      {EFFECT_LIST.filter(d => !d.rasterUnsupported).map(d => <button key={d.id} type="button" className="chip" title={d.hint} onClick={() => onChange([...effects, newEffect(d.id)])} data-testid={`${prefix}-add-${d.id}`}>+ {d.label}</button>)}
    </Chips>
    {!effects.length && <p className="hint">No local effects. They are drawn only inside the curved outline of the cells, so a glow or blur never leaks past them.</p>}
    {effects.map(e => {
      const def = EFFECTS[e.type];
      if (!def) return null;
      return <div key={e.id} className={`gs-fxcard ${e.enabled ? '' : 'off'}`} data-testid={`${prefix}-fxcard`}>
        <div className="gs-fxhead"><b>{def.label}</b>
          <Switch label="" checked={e.enabled} onChange={v => patch(e.id, x => ({ ...x, enabled: v }))} testId={`${prefix}-fx-on-${e.type}`} />
          <button type="button" className="icon-btn" aria-label={`Remove ${def.label}`} onClick={() => onChange(effects.filter(x => x.id !== e.id))} data-testid={`${prefix}-fx-del-${e.type}`}><Trash2 /></button>
        </div>
        {def.params.map(q => <Num key={q.key} label={q.label} value={e.params[q.key] ?? q.def} min={q.min} max={q.max} step={q.step} unit={q.unit} def={q.def}
          set={v => patch(e.id, x => ({ ...x, params: { ...x.params, [q.key]: v } }))} />)}
        {def.rasterUnsupported ? <p className="hint">This effect only exists as an SVG filter, so it is not drawn on the mesh. Use it on the whole layer (Effects tab).</p> : <p className="hint">{def.hint}</p>}
      </div>;
    })}
  </div>;
}

/** Regions tab: per-cell grading, named regions with their own mask, grade and local effects. */
export default function NetRegionPanel() {
  const { net, st, edit, ui, actions } = useNetPanel();
  if (!net) return null;

  const valid = new Set(allCellKeys(net));
  const picked = [...st.cells].filter(k => valid.has(k));
  const first = picked[0] ? net.cells?.[picked[0]] : undefined;
  const overridden = picked.some(k => net.cells?.[k]);
  const region = net.regions.find(g => g.id === st.region) ?? null;
  const selectedForRegion = actions.cellsOfSelection();

  return <>
    <Section title="Cells" hint={picked.length ? `${picked.length} selected` : 'none selected'}>
      {!picked.length
        ? <Empty>Click inside a cell on the canvas to select it. Shift-click adds more. A cell’s grade is blended across its own area only.</Empty>
        : <>
          <GradeSliders grade={first ?? {}} prefix="ns-cell" set={(patch, key) => edit(n => setCellGrade(n, picked, patch), key)} />
          <p className="hint">Cell grade is applied on top of the mesh grade. Edge colours still match the neighbouring cells, so no seam appears. Grain set here now fades softly into the neighbouring cells; to put grain, soften or glow on a colour itself (and wherever it blends), use the Effects tab → Colour effects.</p>
          <Row>
            <Btn onClick={() => edit(n => resetCells(n, picked))} disabled={!overridden} testId="ns-cell-reset">Reset cell grade</Btn>
            <Btn onClick={() => actions.createRegionFromSelection()} testId="ns-cell-to-region">Make a region</Btn>
          </Row>
        </>}
      <Row>
        <Btn onClick={() => ui.set({ cells: new Set(valid), nodes: new Set(), primary: null, edge: null })} testId="ns-cells-all">Select all cells</Btn>
        <Btn onClick={() => ui.set({ cells: new Set() })} disabled={!picked.length}>Clear</Btn>
      </Row>
    </Section>

    {picked.length > 0 && <Section title="Cell effects" hint="local, masked" open={false}>
      <LocalEffects prefix="ns-cell" effects={first?.effects ?? []} onChange={next => edit(n => setCellEffects(n, picked, next))} />
    </Section>}

    <Section title="Regions" hint={`${net.regions.length} in this mesh`}>
      {!net.regions.length && <Empty>Regions group cells so a grade, an effect or a deformation can target just that part of the mesh. Select cells (or a block of nodes) and press New region.</Empty>}
      <div className="ns-regions" role="list">
        {net.regions.map(g => <div key={g.id} role="listitem" className={`ns-region-row${g.id === st.region ? ' on' : ''}${g.visible ? '' : ' off'}`} data-testid="ns-region-row">
          <button type="button" className="ns-swatch" style={{ background: g.color }} aria-label={`Select ${g.name}`} onClick={() => ui.set({ region: g.id })} />
          <button type="button" className="ns-region-name" onClick={() => ui.set({ region: g.id })}>{g.name}<small>{g.cells.length} cell{g.cells.length === 1 ? '' : 's'}</small></button>
          <button type="button" className="icon-btn" aria-label={g.visible ? `Turn ${g.name} off` : `Turn ${g.name} on`} aria-pressed={g.visible} title={g.visible ? 'On — grade and effects apply' : 'Off'} onClick={() => edit(n => updateRegion(n, g.id, { visible: !g.visible }))}>{g.visible ? <Eye /> : <EyeOff />}</button>
        </div>)}
      </div>
      <Row>
        <Btn onClick={() => actions.createRegionFromSelection()} disabled={!selectedForRegion.length} title="Uses the selected cells, or every cell whose four corner nodes are selected" testId="ns-region-new">New region</Btn>
        <Btn onClick={() => { let id = ''; edit(n => { const r = duplicateRegion(n, region!.id); id = r.id; return r.net; }); if (id) ui.set({ region: id }); }} disabled={!region} testId="ns-region-dup">Duplicate</Btn>
        <Btn onClick={() => { const id = region!.id; edit(n => deleteRegion(n, id)); ui.set({ region: null }); }} disabled={!region} testId="ns-region-del">Delete</Btn>
      </Row>
    </Section>

    {region && <>
      <Section title={region.name} hint={`${region.cells.length} cells`}>
        <label className="ns-text"><span>Name</span><input type="text" value={region.name} maxLength={40} onChange={e => edit(n => updateRegion(n, region.id, { name: e.target.value || 'Region' }), 'net-region-name')} data-testid="ns-region-name" /></label>
        <div className="ns-swatches" role="group" aria-label="Region colour">
          {REGION_COLORS.map(c => <button key={c} type="button" className={`ns-swatch${region.color === c ? ' on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`} aria-pressed={region.color === c} onClick={() => edit(n => updateRegion(n, region.id, { color: c }))} />)}
        </div>
        <Switch label="On (grade and effects apply)" checked={region.visible} onChange={v => edit(n => updateRegion(n, region.id, { visible: v }))} testId="ns-region-on" />
        <Row>
          <Btn onClick={() => ui.set({ cells: new Set(region.cells), nodes: new Set(), primary: null, edge: null })} testId="ns-region-select">Select its cells</Btn>
          <Btn onClick={() => edit(n => addCellsToRegion(n, region.id, picked))} disabled={!picked.length} testId="ns-region-add">Add selected</Btn>
          <Btn onClick={() => edit(n => removeCellsFromRegion(n, region.id, picked))} disabled={!picked.length} testId="ns-region-remove">Remove selected</Btn>
        </Row>
      </Section>

      <Section title="Mask" hint="how the region blends" open={false}>
        <Num label="Strength" value={region.opacity} min={0} max={1} step={0.01} def={1} set={v => edit(n => updateRegion(n, region.id, { opacity: v }), 'net-region-opacity')} testId="ns-region-opacity" />
        <Num label="Feather" value={region.feather} min={0} max={1} step={0.01} def={0} set={v => edit(n => updateRegion(n, region.id, { feather: v }), 'net-region-feather')} testId="ns-region-feather" />
        <Num label="Expand effects" value={region.expand} min={-200} max={200} step={1} unit="px" def={0} set={v => edit(n => updateRegion(n, region.id, { expand: v }), 'net-region-expand')} testId="ns-region-expand" />
        <p className="hint">Feather 0 follows the exact curved edges of the cells; 1 fades the grade out across one cell. Expand grows or shrinks the area local effects cover.</p>
      </Section>

      <Section title="Region grade" open={false}>
        <GradeSliders grade={region.adjust} prefix="ns-region" set={(patch, key) => edit(n => setRegionAdjust(n, region.id, patch), key)} />
        <Btn wide onClick={() => edit(n => updateRegion(n, region.id, { adjust: {} }))} disabled={!Object.keys(region.adjust).length} testId="ns-region-grade-reset">Reset region grade</Btn>
      </Section>

      <Section title="Region effects" hint="local, masked" open={false}>
        <LocalEffects prefix="ns-region" effects={region.effects} onChange={next => edit(n => updateRegion(n, region.id, { effects: next }))} />
      </Section>
    </>}
  </>;
}
