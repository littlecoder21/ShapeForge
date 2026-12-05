import { useState } from 'react';
import { ChevronDown, ChevronUp, Dices, Trash2 } from 'lucide-react';
import { NumField, Section, Switch } from '../../../shared/controls';
import { isAnimated } from '../../net/deform';
import { DEFORM_INFO, DEFORM_LIMIT, DEFORM_USES, addDeform, duplicateDeform, moveDeform, removeDeform, setAllDeforms, updateDeform, type DeformParam } from '../../net/deformStack';
import { selectionBounds } from '../../net/edit';
import { DEFORM_KINDS, type DeformKind, type NetDeform } from '../../net/types';
import { Empty } from '../ui';
import { Btn, Chips, Num, Pick, Row, useNetPanel } from './netHooks';

type Ranged = Exclude<DeformParam, 'center' | 'seed'>;
const RANGE: Record<Ranged, { label: string; min: number; max: number; step: number; def: number; unit?: string }> = {
  strength: { label: 'Strength', min: 0, max: 1, step: 0.01, def: 0.2 },
  scale: { label: 'Pattern size', min: 0.1, max: 8, step: 0.05, def: 1 },
  frequency: { label: 'Frequency', min: 0.1, max: 40, step: 0.1, def: 3 },
  direction: { label: 'Direction', min: -360, max: 360, step: 1, def: 0, unit: '°' },
  radius: { label: 'Reach (0 = whole mesh)', min: 0, max: 300, step: 1, def: 0, unit: '%' },
  falloff: { label: 'Soft edge', min: 0, max: 1, step: 0.01, def: 0.6 },
  speed: { label: 'Animation speed', min: -4, max: 4, step: 0.05, def: 0 },
  phase: { label: 'Phase', min: -20, max: 20, step: 0.05, def: 0 },
  influence: { label: 'Influence', min: 0, max: 1, step: 0.01, def: 1 },
};
const KIND_LABEL: Partial<Record<DeformKind, Partial<Record<DeformParam, string>>>> = {
  wave: { strength: 'Amplitude', frequency: 'Waves across', direction: 'Wave direction' },
  ripple: { strength: 'Amplitude', frequency: 'Rings across' },
  twist: { strength: 'Twist', direction: 'Axis angle' },
  swirl: { strength: 'Swirl' }, bulge: { strength: 'Bulge' }, pinch: { strength: 'Pinch' }, spherize: { strength: 'Spherize' },
  displace: { strength: 'Displacement' }, turbulence: { strength: 'Turbulence' }, flow: { strength: 'Flow' },
  radial: { strength: 'Amount', frequency: 'Lobes' }, directional: { strength: 'Stretch', direction: 'Angle' },
};

/** Deform tab: a non-destructive stack. The control net is never changed; every entry can be toggled, reordered, masked to a region or removed. */
export default function NetDeformPanel() {
  const { net, st, edit, ui } = useNetPanel();
  const [open, setOpen] = useState<string | null>(null);
  if (!net) return null;

  const stack = net.deform, full = stack.length >= DEFORM_LIMIT, animated = isAnimated(stack);
  const expanded = open && stack.some(d => d.id === open) ? open : stack[stack.length - 1]?.id ?? null;
  const add = (kind: DeformKind) => { let id: string | null = null; edit(n => { const r = addDeform(n, kind); id = r.id; return r.net; }); if (id) setOpen(id); };
  const regionOptions = [{ id: '', label: 'Whole mesh' }, ...net.regions.map(g => ({ id: g.id, label: g.name }))];
  const selNodes = [...st.nodes].filter(k => net.nodes[k]);

  return <>
    <Section title="Add a deformation" hint={`${stack.length} / ${DEFORM_LIMIT}`}>
      <Chips label="Add a deformation">
        {DEFORM_KINDS.map(k => <button key={k} type="button" className="chip" title={DEFORM_INFO[k].hint} disabled={full} onClick={() => add(k)} data-testid={`ns-add-deform-${k}`}>+ {DEFORM_INFO[k].label}</button>)}
      </Chips>
      <p className="hint">Deformations bend the finished surface, not your nodes — your net, handles and colours stay exactly as drawn, and every effect below can be switched off or removed at any time. They run top to bottom.</p>
    </Section>

    <Section title="Stack" hint={stack.length ? (animated ? 'animated' : 'static') : 'empty'}>
      {!stack.length && <Empty>No deformations yet. Add a Wave, Swirl or Flow above to bend the whole surface.</Empty>}
      {stack.map((d, i) => {
        const isOpen = d.id === expanded, uses = DEFORM_USES[d.kind];
        const set = (patch: Partial<NetDeform>, coalesce?: string) => edit(n => updateDeform(n, d.id, patch), coalesce);
        const label = (p: DeformParam) => KIND_LABEL[d.kind]?.[p] ?? (p === 'center' ? 'Centre' : RANGE[p as Ranged]?.label ?? p);
        const showCenter = uses.includes('center') || (uses.includes('radius') && d.radius > 0);
        return <div key={d.id} className={`gs-fxcard ns-deform${d.enabled ? '' : ' off'}`} data-testid="ns-deform-card" data-kind={d.kind}>
          <div className="gs-fxhead">
            <button type="button" className="ns-deform-title" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? '' : d.id)} data-testid={`ns-deform-title-${i}`}><b>{DEFORM_INFO[d.kind].label}</b><small>{d.speed !== 0 ? 'animated' : `${Math.round(d.strength * 100)}%`}</small></button>
            <Switch label="" checked={d.enabled} onChange={v => set({ enabled: v })} testId={`ns-deform-on-${i}`} />
            <button type="button" className="icon-btn" aria-label="Move up" disabled={i === 0} onClick={() => edit(n => moveDeform(n, d.id, -1))}><ChevronUp /></button>
            <button type="button" className="icon-btn" aria-label="Move down" disabled={i === stack.length - 1} onClick={() => edit(n => moveDeform(n, d.id, 1))}><ChevronDown /></button>
            <button type="button" className="icon-btn" aria-label={`Remove ${DEFORM_INFO[d.kind].label}`} onClick={() => edit(n => removeDeform(n, d.id))} data-testid={`ns-deform-del-${i}`}><Trash2 /></button>
          </div>
          {isOpen && <div className="ns-deform-body">
            <Pick label="Type" value={d.kind} options={DEFORM_KINDS.map(k => ({ id: k, label: DEFORM_INFO[k].label }))} onChange={kind => set({ kind })} testId={`ns-deform-kind-${i}`} />
            <p className="hint">{DEFORM_INFO[d.kind].hint}</p>
            {(Object.keys(RANGE) as Ranged[]).filter(p => uses.includes(p)).map(p => {
              const r = RANGE[p];
              return <Num key={p} label={label(p)} value={d[p]} min={r.min} max={r.max} step={p === 'frequency' && d.kind === 'radial' ? 1 : r.step} unit={r.unit} def={r.def}
                set={v => set({ [p]: v } as Partial<NetDeform>, `net-deform-${d.id}-${p}`)} testId={`ns-deform-${p}-${i}`} />;
            })}
            {showCenter && <>
              <Row>
                <NumField label="Centre X" unit="%" value={d.cx} dp={1} step={0.5} min={-100} max={200} onCommit={v => set({ cx: v })} testId={`ns-deform-cx-${i}`} />
                <NumField label="Centre Y" unit="%" value={d.cy} dp={1} step={0.5} min={-100} max={200} onCommit={v => set({ cy: v })} testId={`ns-deform-cy-${i}`} />
              </Row>
              <Btn wide disabled={!selNodes.length} title="Move the centre to the selected node(s)" onClick={() => { const b = selectionBounds(net, selNodes); if (b) set({ cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 }); }}>Centre on selected node</Btn>
            </>}
            {uses.includes('seed') && <Row>
              <NumField label="Seed" value={d.seed} dp={0} step={1} min={0} max={99999} onCommit={v => set({ seed: Math.round(v) })} testId={`ns-deform-seed-${i}`} />
              <button type="button" className="btn" aria-label="New random seed" title="New random seed" onClick={() => set({ seed: Math.floor(Math.random() * 99999) })}><Dices size={15} /></button>
            </Row>}
            <Pick label="Applies to" value={d.mask ?? ''} options={regionOptions} onChange={v => set({ mask: v || null })} testId={`ns-deform-mask-${i}`} />
            <Row>
              <Btn onClick={() => { let id: string | null = null; edit(n => { const r = duplicateDeform(n, d.id); id = r.id; return r.net; }); if (id) setOpen(id); }} disabled={full}>Duplicate</Btn>
              <Btn onClick={() => ui.set({ tab: 'regions' })} title="Create or edit the regions a deformation can be limited to">Regions…</Btn>
            </Row>
          </div>}
        </div>;
      })}
      {stack.length > 1 && <Row>
        <Btn onClick={() => edit(n => setAllDeforms(n, false))} disabled={stack.every(d => !d.enabled)} testId="ns-deform-all-off">All off</Btn>
        <Btn onClick={() => edit(n => setAllDeforms(n, true))} disabled={stack.every(d => d.enabled)} testId="ns-deform-all-on">All on</Btn>
      </Row>}
      {animated && <p className="hint">Animated deformations play in the live preview (▶ in the corner of the canvas). Exports use the still pose at time 0.</p>}
      {stack.some(d => d.mask) && <p className="hint">A masked deformation fades out across one cell at the region’s border, so it can never tear the surface.</p>}
    </Section>
  </>;
}
