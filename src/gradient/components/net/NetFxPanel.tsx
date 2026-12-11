import { useMemo, useState, type MouseEvent } from 'react';
import { Section, Seg } from '../../../shared/controls';
import { clearNodeFx, colorGroups, fxAmount, hasColourFx, hasNodeFx, setNodeFx, similarNodes } from '../../net/fx';
import { normalizeNetFx } from '../../net/normalize';
import { DEFAULT_NET_FX, NODE_FX_INFO, netFxOf, panelFxKeys, type NetFx, type NetMesh } from '../../net/types';
import { Btn, Num, Row, useNetPanel } from './netHooks';

/* Colour effects: grain, soften and glow that sit on colours. Pick the colours (or the nodes) the effect belongs to and set how much;
 * the amount travels through the colour surface exactly like the colour does, so it fades softly through the blends and never ends at the
 * outline of a cell. The look sliders at the bottom are layer-wide. */

const LOOK: { key: 'reach' | 'grainSize' | 'softenSize' | 'glowSize'; label: string; min: number; max: number; step: number; unit?: string; scale?: number; hint: string }[] = [
  { key: 'reach', label: 'Reach', min: 0, max: 100, step: 1, unit: '%', scale: 100, hint: 'How far an effect spreads into the blends. Low hugs the colour; high carries a weak effect far into the neighbouring colours.' },
  { key: 'grainSize', label: 'Grain size', min: 1, max: 8, step: 0.1, hint: '1 is fine, per-pixel grain; larger gives soft, bigger grains.' },
  { key: 'softenSize', label: 'Soften size', min: 0.2, max: 6, step: 0.1, unit: '%', hint: 'How wide the Soften blur is, as a share of the canvas width.' },
  { key: 'glowSize', label: 'Glow size', min: 1, max: 20, step: 0.5, unit: '%', hint: 'How far the Glow bloom spreads, as a share of the canvas width.' },
];

function withLook(net: NetMesh, patch: Partial<NetFx>): NetMesh {
  const next: NetMesh = { ...net }, look = normalizeNetFx({ ...netFxOf(net), ...patch });
  if (look) next.fx = look; else delete next.fx;
  return next;
}

export default function NetFxPanel() {
  const { net, st, edit, ui, announce } = useNetPanel();
  const [multiSelect, setMultiSelect] = useState(false);
  const groups = useMemo(() => (net ? colorGroups(net) : []), [net]);
  if (!net) return null;
  const keys = [...st.nodes].filter(k => net.nodes[k] && !net.nodes[k].locked);
  // the surface amount is a mask, not an edit of the node: fixed (locked) nodes carry it too
  const surfaceKeys = [...st.nodes].filter(k => net.nodes[k]);
  const picked = new Set(st.nodes);
  const look = netFxOf(net);
  const anyFx = hasNodeFx(net);
  const hasFx = (k: string) => hasColourFx(net.nodes[k]);
  const scopes: { id: NetFx['scope']; label: string }[] = [{ id: 'mesh', label: 'Whole mesh' }, { id: 'nodes', label: 'By node / colour' }];

  const selectKeys = (targetKeys: string[], mode: 'replace' | 'add' | 'toggle') => {
    const targets = [...new Set(targetKeys)].filter(k => !!net.nodes[k]);
    if (mode === 'replace') { ui.selectNodes(targets); return; }
    if (!targets.length) return;
    const next = new Set(picked);
    if (mode === 'toggle' && targets.every(k => next.has(k))) targets.forEach(k => next.delete(k));
    else targets.forEach(k => next.add(k));
    ui.selectNodes(next);
  };
  const pickGroup = (groupKeys: string[], event: MouseEvent<HTMLButtonElement>) => {
    const mode = event.shiftKey ? 'add' : event.ctrlKey || event.metaKey || multiSelect ? 'toggle' : 'replace';
    selectKeys(groupKeys, mode);
  };
  const selectMatches = (targetKeys: string[]) => selectKeys(targetKeys, multiSelect ? 'add' : 'replace');

  return <>
    <Section title="Colour effects" hint="grain · soften · glow follow the colours">
      <p className="hint">Effects sit on colours, not on cells. Pick the colours (or nodes) an effect belongs to and set how much; it fades softly through the blends, so it matches the colour regions instead of stopping at a cell outline.</p>

      <div className="ns-fx-palette" role="group" aria-label="Colours in this mesh" data-testid="ns-fx-palette" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '4px 0 8px' }}>
        {groups.map(g => {
          const selectedCount = g.keys.filter(k => picked.has(k)).length;
          const all = selectedCount === g.keys.length, someSelected = selectedCount > 0;
          const some = g.keys.some(k => hasFx(k));
          return <button key={g.color + g.keys[0]} type="button" aria-pressed={all ? true : someSelected ? 'mixed' : false} data-testid="ns-fx-swatch"
            title={`${g.color.toUpperCase()} · ${g.keys.length} node${g.keys.length > 1 ? 's' : ''}${some ? ' · has effects' : ''}${selectedCount ? ` · ${selectedCount} selected` : ''} (Shift adds; Ctrl/Cmd toggles; Multi-select works on touch)`}
            onClick={e => pickGroup(g.keys, e)}
            style={{ position: 'relative', width: 44, height: 44, padding: 0, borderRadius: 12, border: 0, cursor: 'pointer', background: g.color,
              boxShadow: all ? '0 0 0 2px hsl(var(--background)), 0 0 0 4px hsl(var(--accent))' : someSelected ? '0 0 0 3px hsl(var(--accent))' : 'inset 0 0 0 1px rgba(255,255,255,.28)' }}>
            {some && <span aria-hidden style={{ position: 'absolute', right: -2, top: -2, width: 9, height: 9, borderRadius: '50%', background: '#fff', boxShadow: '0 0 0 1.5px rgba(0,0,0,.55)' }} />}
          </button>;
        })}
      </div>

      <Row>
        <button type="button" className={`btn${multiSelect ? ' on' : ''}`} aria-pressed={multiSelect} onClick={() => setMultiSelect(v => !v)} title="When on, colour swatches toggle into or out of the selection; selection shortcuts add their matches" data-testid="ns-fx-multi-select">
          {multiSelect ? 'Multi-select on' : 'Multi-select'}
        </button>
        <Btn onClick={() => { const k = st.primary ?? keys[0]; if (k) selectMatches(similarNodes(net, k)); else announce('Select a node first'); }} title="Select every node whose colour is close to the selected one; adds matches in Multi-select mode" testId="ns-fx-similar">Select similar colours</Btn>
        <Btn onClick={() => selectMatches(Object.keys(net.nodes).filter(k => hasFx(k)))} disabled={!anyFx} title="Select every node that has an effect; adds matches in Multi-select mode">Nodes with effects</Btn>
      </Row>
      <p className="hint">On PC, Shift-click adds a colour and Ctrl/Cmd-click toggles it. On touch, turn on Multi-select, then tap colours to add or remove them. Selection shortcuts add their matches while Multi-select is on.</p>

      {keys.length === 0
        ? <p className="hint">Pick a colour above, or select nodes on the canvas, to set effects for them.</p>
        : <>
          <p className="hint" data-testid="ns-fx-count">{keys.length} node{keys.length > 1 ? 's' : ''} selected</p>
          {panelFxKeys(net).map(k => {
            const targets = k === 'relief' ? surfaceKeys : keys;
            const { value, mixed } = fxAmount(net, targets, k);
            return <div key={k} title={NODE_FX_INFO[k].hint}>
              <Num label={mixed ? `${NODE_FX_INFO[k].label} (mixed)` : NODE_FX_INFO[k].label} value={Math.round(value * 100)} min={0} max={100} step={1} unit="%" def={0}
                set={v => edit(n => setNodeFx(n, targets, { [k]: v / 100 }), `net-fx-${k}`)} testId={`ns-fx-${k}`} />
            </div>;
          })}
          <Row>
            <Btn onClick={() => edit(n => clearNodeFx(n, keys))} title="Remove the effects from the selected nodes" testId="ns-fx-clear-sel">Clear selected</Btn>
          </Row>
        </>}

      <Row>
        <Btn onClick={() => edit(n => clearNodeFx(n))} disabled={!anyFx} title="Remove every colour effect from this mesh" testId="ns-fx-clear-all">Clear all colour effects</Btn>
      </Row>
    </Section>

    <Section title="Layer effect scope" hint="applies to Effects and Texture">
      <Seg label="Apply to" value={look.scope} options={scopes}
        onChange={scope => edit(n => withLook(n, { scope }), 'net-fx-scope')} testId="ns-fx-scope" />
      <p className="hint">By node / colour follows the selected nodes' colours and blends. Set its amount on the Node or Colour effects panel; Whole mesh keeps the layer-wide behavior.</p>
    </Section>

    <Section title="Effect look" hint="whole mesh" open={false}>
      {LOOK.map(l => <div key={l.key} title={l.hint}>
        <Num label={l.label} value={Math.round(look[l.key] * (l.scale ?? 1) * 100) / 100} min={l.min} max={l.max} step={l.step} unit={l.unit} def={DEFAULT_NET_FX[l.key] * (l.scale ?? 1)}
          set={v => edit(n => withLook(n, { [l.key]: v / (l.scale ?? 1) }), `net-fxlook-${l.key}`)} testId={`ns-fxlook-${l.key}`} />
      </div>)}
      <p className="hint">Reach and the sizes apply to every colour effect of this mesh. Region and cell grain (under Regions) now fades into neighbouring cells the same way.</p>
    </Section>
  </>;
}
