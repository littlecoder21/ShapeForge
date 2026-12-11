import type { ReactNode } from 'react';
import { Section, Seg, Switch } from '../../../shared/controls';
import { indexOfKey } from '../../net/grid';
import { NET_LIMITS } from '../../net/normalize';
import { snapNodes } from '../../net/edit';
import type { NetMesh } from '../../net/types';
import { ColorInput, Empty } from '../ui';
import { outerNodesFixed, setOuterNodesFixed } from '../../net/edit';
import EffectsPanel from '../EffectsPanel';
import TexturePanel from '../TexturePanel';
import AnimationPanel from '../AnimationPanel';
import InteractivePanel from '../InteractivePanel';
import { Btn, Num, Row, useNetPanel, type NetPanelCtx } from './netHooks';
import { NET_TABS, type NetTab } from './netUi';
import NetColorPanel from './NetColorPanel';
import NetConvertPanel from './NetConvertPanel';
import NetDeformPanel from './NetDeformPanel';
import NetFxPanel from './NetFxPanel';
import NetNodePanel from './NetNodePanel';
import NetPresetPanel from './NetPresetPanel';
import NetDepthPanel from './NetDepthPanel';
import NetSurfacePanel from './NetSurfacePanel';
import NetRegionPanel from './NetRegionPanel';

/* The right-hand tools while the grid editor is on. The tab bar and the body are exported separately because the studio places them
 * differently on wide screens (side panel) and phones (bottom dock). */

export function NetTabBar({ cls, onPick, extra, dim = false }: { cls: string; onPick?: () => void; extra?: ReactNode; dim?: boolean }) {
  const { st, ui } = useNetPanel();
  return <div className={cls} role="tablist" aria-label="Grid mesh tools" data-testid="ns-tabs">
    {NET_TABS.map(t => <button key={t.id} type="button" role="tab" aria-selected={!dim && st.tab === t.id} className={`ptab ${!dim && st.tab === t.id ? 'active' : ''}`} onClick={() => { ui.set({ tab: t.id }); onPick?.(); }} data-testid={`ns-tab-${t.id}`}>{t.label}</button>)}
    {extra}
  </div>;
}

const NEEDS_MESH: NetTab[] = ['mesh', 'node', 'color', 'surface', 'depth', 'regions', 'deform', 'animation', 'fx', 'shader'];

export function NetBody() {
  const p = useNetPanel();
  const { net, st, actions } = p;
  if (!net && NEEDS_MESH.includes(st.tab)) return <div className="ns-panel" data-testid="net-panel">
    <Empty>There is no grid mesh yet. Start from a preset, a blank net, or convert your artwork — nothing you already have is changed.</Empty>
    <div className="ns-stack">
      <Btn wide onClick={() => actions.ensureLayer()} testId="ns-create-preset">Start with “Smooth Aurora”</Btn>
      <Btn wide onClick={() => actions.newBlank()} testId="ns-create-blank">Blank 4 × 4 net</Btn>
    </div>
  </div>;
  return <div className="ns-panel" data-testid="net-panel" data-tab={st.tab}>
    {st.tab === 'presets' && <NetPresetPanel />}
    {st.tab === 'convert' && <NetConvertPanel />}
    {net && st.tab === 'mesh' && <MeshTab net={net} p={p} />}
    {net && st.tab === 'node' && <NetNodePanel />}
    {net && st.tab === 'color' && <NetColorPanel />}
    {net && st.tab === 'surface' && <NetSurfacePanel />}
    {net && st.tab === 'depth' && <NetDepthPanel />}
    {net && st.tab === 'regions' && <NetRegionPanel />}
    {net && st.tab === 'deform' && <NetDeformPanel />}
    {net && st.tab === 'animation' && <AnimationTab layerId={p.layerId!} net={net} />}
    {net && st.tab === 'fx' && <FxTab layerId={p.layerId!} />}
    {net && st.tab === 'shader' && <ShaderTab layerId={p.layerId} />}
  </div>;
}

/** The studio's whole Shader panel, working on the grid-mesh layer being edited: the shader reads the generated mesh as its colour source, so
 *  every style, motion, pointer reaction, procedural effect, finish and export setting acts on the mesh. */
function ShaderTab({ layerId }: { layerId: string | null }) {
  return <>
    <p className="hint" data-testid="ns-shader-hint">The shader works on your grid mesh: outer nodes stay still by default, while interior nodes animate. Change node participation in the Node tab. Pick a style and motion below, and use <b>CSS / shader mix</b> to blend between the plain mesh (0) and the full shader (1).</p>
    <InteractivePanel layerId={layerId} />
  </>;
}

function FxTab({ layerId }: { layerId: string }) {
  return <>
    <NetFxPanel />
    <Section title="Effects" hint="whole layer — local effects live under Regions" open={false}><EffectsPanel layerId={layerId} /></Section>
    <Section title="Texture" open={false}><TexturePanel layerId={layerId} /></Section>
  </>;
}

function AnimationTab({ layerId, net }: { layerId: string; net: NetMesh }) {
  const { edit } = useNetPanel();
  return <>
    <Section title="Boundary" hint={outerNodesFixed(net) ? 'fixed' : 'unlocked'}>
      <Switch
        label="Fix edge / outer nodes"
        checked={outerNodesFixed(net)}
        onChange={v => edit(n => setOuterNodesFixed(n, v))}
        testId="ns-animation-fixed-outer"
      />
      <p className="hint">Keeps the outside edge stationary during animation and deformation. Turn this off to unlock border nodes.</p>
    </Section>
    <AnimationPanel layerId={layerId} />
  </>;
}

function MeshTab({ net, p }: { net: NetMesh; p: NetPanelCtx }) {
  const { actions, edit, st, ui } = p;
  const a = st.primary ? indexOfKey(net, st.primary) : null;
  const rows = net.rows.length, cols = net.cols.length, cells = (rows - 1) * (cols - 1);
  const atMax = rows >= NET_LIMITS.maxLines || cols >= NET_LIMITS.maxLines;
  return <>
    <Section title="Structure" hint={`${rows} × ${cols} nodes · ${cells} cells`}>
      <p className="hint">{a ? `Selected node: row ${a.r + 1}, column ${a.c + 1}. Lines are inserted after it.` : 'Select a node to choose where lines are inserted or deleted.'}</p>
      <Row>
        <Btn onClick={() => actions.insertLine('row', Math.min(a?.r ?? Math.floor((rows - 2) / 2), rows - 2))} disabled={rows >= NET_LIMITS.maxLines} testId="ns-mesh-add-row">Add row</Btn>
        <Btn onClick={() => actions.insertLine('col', Math.min(a?.c ?? Math.floor((cols - 2) / 2), cols - 2))} disabled={cols >= NET_LIMITS.maxLines} testId="ns-mesh-add-col">Add column</Btn>
      </Row>
      <Row>
        <Btn onClick={() => a && actions.deleteLine('row', a.r)} disabled={!a || rows <= NET_LIMITS.minLines} testId="ns-mesh-del-row">Delete row</Btn>
        <Btn onClick={() => a && actions.deleteLine('col', a.c)} disabled={!a || cols <= NET_LIMITS.minLines} testId="ns-mesh-del-col">Delete column</Btn>
      </Row>
      <Row>
        <Btn onClick={() => actions.subdivide()} disabled={atMax || (rows * 2 - 1 > NET_LIMITS.maxLines) || (cols * 2 - 1 > NET_LIMITS.maxLines)} title="Inserts a line in the middle of every band — the surface looks identical, with more nodes to edit" testId="ns-mesh-subdivide">Subdivide all</Btn>
        <Btn onClick={() => actions.adaptive()} disabled={atMax} title="Adds lines only where neighbouring colours differ most" testId="ns-mesh-adaptive">Adaptive subdivide</Btn>
      </Row>
      <p className="hint">Rows and columns are inserted along the exact curve, so colours, handles and shape are preserved. Deleting re-fits the neighbouring curves and reports any shape change.</p>
      <Row>
        <Btn onClick={() => actions.evenSpacing('both')} title="Spaces every node evenly inside the current bounds and returns handles to smooth" testId="ns-mesh-even">Even spacing</Btn>
        <Btn onClick={() => actions.evenSpacing('rows')}>Even rows</Btn>
        <Btn onClick={() => actions.evenSpacing('cols')}>Even columns</Btn>
      </Row>
    </Section>

    <Section title="Surface" hint="how the net curves">
      <Seg label="Surface mode" value={net.surface.mode} options={[{ id: 'curved', label: 'Curved (handles)' }, { id: 'straight', label: 'Straight lines' }]} onChange={mode => edit(n => ({ ...n, surface: { ...n.surface, mode } }))} testId="ns-surface-mode" />
      <Num label="Handle tension" value={net.surface.tension} min={0} max={2} step={0.05} def={1} set={v => edit(n => ({ ...n, surface: { ...n.surface, tension: v } }), 'net-tension')} testId="ns-surface-tension" />
      <Num label="Mesh detail" value={net.surface.detail} min={0.5} max={3} step={0.1} def={1} set={v => edit(n => ({ ...n, surface: { ...n.surface, detail: v } }), 'net-detail')} testId="ns-surface-detail" />
      <p className="hint">Tension scales every handle (0 = straight, 1 = as drawn, 2 = exaggerated). Detail raises the tessellation density — only needed for very tight folds.</p>
    </Section>

    <Section title="Under the mesh" open={false}>
      <Switch label="Solid colour behind the mesh" checked={!!net.base} onChange={v => edit(n => ({ ...n, base: v ? '#101418' : '' }))} testId="ns-base-on" />
      {net.base && <ColorInput color={net.base} alpha={1} showAlpha={false} onChange={c => edit(n => ({ ...n, base: c }), 'net-base')} label="Base colour" testId="ns-base" />}
      <p className="hint">Visible wherever nodes have transparency, or past the net when it does not reach the canvas edge.</p>
    </Section>

    <Section title="Editing aids" open={false}>
      <Switch label="Smooth dragging" checked={st.smoothDrag} onChange={v => ui.set({ smoothDrag: v })} testId="ns-smooth-drag" />
      <p className="hint">Nodes, handles and bent edges glide after the pointer and settle exactly where you let go. Turn it off for a 1:1 drag.</p>
      <Switch label="Snap to other nodes and canvas guides" checked={st.snapNodes} onChange={v => ui.set({ snapNodes: v })} testId="ns-snap-nodes" />
      <Switch label="Snap to a grid" checked={st.snapGrid} onChange={v => ui.set({ snapGrid: v })} testId="ns-snap-grid" />
      <Seg label="Grid step" value={st.snapStep} options={[1, 2.5, 5, 10].map(v => ({ id: v, label: `${v}%` }))} onChange={v => ui.set({ snapStep: v })} />
      <Btn wide onClick={() => { const keys = [...st.nodes]; if (keys.length) edit(n => snapNodes(n, keys, st.snapStep)); else p.announce('Select nodes to snap'); }} title="Round the selected nodes to the grid step">Snap selected nodes to grid</Btn>
      <Switch label="Highlight cells" checked={st.showCells} onChange={v => ui.set({ showCells: v })} />
      <Switch label="Show region colours" checked={st.showRegions} onChange={v => ui.set({ showRegions: v })} />
      <Seg label="Handles" value={st.showHandles} options={[{ id: 'selected', label: 'Selected' }, { id: 'all', label: 'All' }, { id: 'none', label: 'Off' }]} onChange={v => ui.set({ showHandles: v })} />
      <p className="hint">Shortcuts: V select · H pan · arrows nudge (Shift ×10, Alt fine) · 1–4 handle mode · L lock · X hide · Delete removes the row/column of a selected line · O toggle net · 0 fit · Ctrl+C/V copy/paste node settings.</p>
    </Section>
  </>;
}
