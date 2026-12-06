import { NumField, Section, Seg, Switch } from '../../../shared/controls';
import { ALIGN_MODES, moveNodes, patchNodes, selectionBounds, transformNodes } from '../../net/edit';
import { fxAmount, setNodeFx, similarNodes } from '../../net/fx';
import { handleHasEdge, indexOfKey, resolveGrid } from '../../net/grid';
import { dragHandle, setHandleEnabled } from '../../net/handles';
import { HANDLE_DIRS, HANDLE_LABEL, HANDLE_MODES, HANDLE_MODE_INFO, NODE_FX_INFO, NODE_FX_KEYS } from '../../net/types';
import { ColorInput, Empty } from '../ui';
import { Btn, Num, Row, useNetPanel } from './netHooks';

const ALIGN_LABEL = { left: 'Left', centerX: 'Centre', right: 'Right', top: 'Top', centerY: 'Middle', bottom: 'Bottom' } as const;

/** Node inspector: position, colour, the four handles, colour flow, lock / hide, align, copy / paste. Edits apply to the whole selection. */
export default function NetNodePanel() {
  const { net, st, edit, actions, frame, announce, ui } = useNetPanel();
  if (!net) return null;
  const keys = [...st.nodes].filter(k => net.nodes[k]);
  const key = st.primary && net.nodes[st.primary] ? st.primary : keys[keys.length - 1];

  if (!keys.length || !key) return <>
    <Empty>Select a node on the canvas to edit its position, colour and handles. Drag a box to select several; Shift-click adds to the selection.</Empty>
    <Section title="Select">
      <Row><Btn onClick={() => actions.selectAll()} testId="ns-sel-all">All nodes</Btn><Btn onClick={() => actions.selectBorder()}>Border</Btn></Row>
      <p className="hint">Tab / Shift+Tab steps through the nodes one by one.</p>
    </Section>
  </>;

  const node = net.nodes[key], a = indexOfKey(net, key)!, multi = keys.length > 1;
  const g = resolveGrid(net, frame), nc = g.nc;
  const b = selectionBounds(net, keys)!, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const setHandle = (d: (typeof HANDLE_DIRS)[number], vx: number, vy: number) => edit((n, f) => {
    const P = resolveGrid(n, f).P[a.r * nc + a.c];
    return dragHandle(n, f, key, d, { x: P.x + (vx / 100) * f.w, y: P.y + (vy / 100) * f.h });
  });
  const flow = (patch: Parameters<typeof patchNodes>[2], coalesce: string) => edit(n => patchNodes(n, keys, patch), coalesce);

  return <>
    <Section title={multi ? `${keys.length} nodes selected` : `Node ${a.r + 1} · ${a.c + 1}`} hint={node.locked ? 'locked' : undefined}>
      <Row>
        <NumField label="X" unit="%" value={cx} dp={2} step={0.1} min={-300} max={400} onCommit={v => edit(n => moveNodes(n, keys, v - cx, 0))} testId="ns-node-x" />
        <NumField label="Y" unit="%" value={cy} dp={2} step={0.1} min={-300} max={400} onCommit={v => edit(n => moveNodes(n, keys, 0, v - cy))} testId="ns-node-y" />
      </Row>
      <ColorInput color={node.color} alpha={node.alpha} label={multi ? `Colour (all ${keys.length})` : 'Colour'} onChange={(c, al) => flow({ color: c, alpha: al }, 'net-node-color')} testId="ns-node-color" />
      <Row>
        <Btn onClick={() => actions.selectRow(a.r)}>Select row</Btn><Btn onClick={() => actions.selectCol(a.c)}>Select column</Btn>
      </Row>
    </Section>

    <Section title="Handles" hint={HANDLE_MODE_INFO[node.mode].label}>
      <Seg label="Handle mode" value={node.mode} options={HANDLE_MODES.map(m => ({ id: m, label: HANDLE_MODE_INFO[m].label }))} onChange={m => actions.setMode(m)} testId="ns-node-mode" />
      <p className="hint">{HANDLE_MODE_INFO[node.mode].hint}</p>
      {HANDLE_DIRS.map(d => {
        if (!handleHasEdge(g, a.r, a.c, d)) return null;
        const hv = g.HV[d][a.r * nc + a.c], off = !!node.off?.includes(d);
        return <div className="ns-hrow" key={d} data-testid={`ns-hrow-${d}`}>
          <button type="button" className={`ns-mini${off ? '' : ' on'}`} aria-pressed={!off} title={`${off ? 'Enable' : 'Disable'} the ${HANDLE_LABEL[d].toLowerCase()} handle`} onClick={() => edit(n => setHandleEnabled(n, key, d, off))}>{HANDLE_LABEL[d]}</button>
          <NumField label="X" value={(hv.x / frame.w) * 100} dp={2} step={0.1} min={-400} max={400} disabled={off} onCommit={v => setHandle(d, v, (hv.y / frame.h) * 100)} testId={`ns-h-${d}-x`} />
          <NumField label="Y" value={(hv.y / frame.h) * 100} dp={2} step={0.1} min={-400} max={400} disabled={off} onCommit={v => setHandle(d, (hv.x / frame.w) * 100, v)} testId={`ns-h-${d}-y`} />
        </div>;
      })}
      <Row>
        <Btn onClick={() => actions.resetHandlesOfSelection()} title="Return to smooth, automatic handles" testId="ns-h-reset">Reset to smooth</Btn>
        <Btn onClick={() => actions.retractSelection()} title="Pull the handles into the node (straight edges)" testId="ns-h-retract">Retract</Btn>
      </Row>
    </Section>

    <Section title="Colour flow" hint="how this node’s colour spreads" open={false}>
      <Num label="Influence" value={node.influence ?? 1} min={0} max={2} step={0.05} def={1} set={v => flow({ influence: v }, 'net-node-influence')} testId="ns-node-influence" />
      <Num label="Dominance" value={node.dominance ?? 1} min={0.25} max={4} step={0.05} def={1} set={v => flow({ dominance: v }, 'net-node-dominance')} testId="ns-node-dominance" />
      <Num label="Handle tension" value={node.tension ?? 1} min={0} max={2} step={0.05} def={1} set={v => flow({ tension: v }, 'net-node-tension')} testId="ns-node-tension" />
      <p className="hint">Influence widens or narrows how far the colour flows into neighbouring cells. Dominance makes it win more of the blend. Tension lengthens or shortens this node’s handles.</p>
    </Section>

    <Section title="Colour effects" hint="grain · soften · glow" open={false}>
      {NODE_FX_KEYS.map(k => {
        const { value, mixed } = fxAmount(net, keys, k);
        return <div key={k} title={NODE_FX_INFO[k].hint}>
          <Num label={mixed ? `${NODE_FX_INFO[k].label} (mixed)` : NODE_FX_INFO[k].label} value={Math.round(value * 100)} min={0} max={100} step={1} unit="%" def={0}
            set={v => edit(n => setNodeFx(n, keys, { [k]: v / 100 }), `net-fx-${k}`)} testId={`ns-node-fx-${k}`} />
        </div>;
      })}
      <Btn wide onClick={() => ui.selectNodes(similarNodes(net, key))} title="Select every node whose colour is close to this one, to give them the same effects">Select similar colours</Btn>
      <p className="hint">The effect travels with the colour and fades softly through the blends. Palette picking and the look of the effects are in the Effects tab.</p>
    </Section>

    <Section title="State" open={false}>
      <Switch label="Locked (cannot be dragged)" checked={!!node.locked} onChange={v => actions.setLocked(v, keys)} testId="ns-node-lock" />
      <Switch label="Hide controls on canvas" checked={!!node.hidden} onChange={v => actions.setHidden(v, keys)} testId="ns-node-hide" />
      <label className="ns-text"><span>Label</span><input type="text" value={node.label ?? ''} maxLength={40} placeholder="Optional name" onChange={e => flow({ label: e.target.value || undefined }, 'net-node-label')} /></label>
      <Btn wide onClick={() => actions.showAllNodes()}>Show all hidden nodes</Btn>
    </Section>

    <Section title="Copy & paste settings" open={false}>
      <Row><Btn onClick={() => actions.copySettings()} testId="ns-copy">Copy</Btn><Btn onClick={() => actions.pasteSettings()} disabled={!st.clip} testId="ns-paste">Paste all</Btn></Row>
      <Row><Btn onClick={() => actions.pasteSettings(['color'])} disabled={!st.clip}>Colour only</Btn><Btn onClick={() => actions.pasteSettings(['handles'])} disabled={!st.clip}>Handles only</Btn><Btn onClick={() => actions.pasteSettings(['colorFlow'])} disabled={!st.clip}>Flow only</Btn><Btn onClick={() => actions.pasteSettings(['effects'])} disabled={!st.clip}>Effects only</Btn></Row>
    </Section>

    <Section title="Arrange" hint={multi ? undefined : 'select 2+ nodes'} open={multi}>
      <div className="ns-grid3">{ALIGN_MODES.map(m => <Btn key={m} onClick={() => actions.align(m)} disabled={!multi} testId={`ns-align-${m}`}>{ALIGN_LABEL[m]}</Btn>)}</div>
      <Row>
        <Btn onClick={() => actions.distribute('x')} disabled={keys.length < 3} testId="ns-dist-x">Distribute ↔</Btn>
        <Btn onClick={() => actions.distribute('y')} disabled={keys.length < 3} testId="ns-dist-y">Distribute ↕</Btn>
      </Row>
      <Row>
        <Btn onClick={() => edit((n, f) => transformNodes(n, keys, { rotate: -15, frame: f }))} disabled={!multi} title="Rotate the selection 15° anticlockwise">⟲ 15°</Btn>
        <Btn onClick={() => edit((n, f) => transformNodes(n, keys, { rotate: 15, frame: f }))} disabled={!multi} title="Rotate the selection 15° clockwise">⟳ 15°</Btn>
        <Btn onClick={() => edit((n, f) => transformNodes(n, keys, { sx: 0.9, sy: 0.9, frame: f }))} disabled={!multi} title="Shrink the selection 10%">− 10%</Btn>
        <Btn onClick={() => edit((n, f) => transformNodes(n, keys, { sx: 1.1, sy: 1.1, frame: f }))} disabled={!multi} title="Grow the selection 10%">+ 10%</Btn>
      </Row>
      <Btn wide onClick={() => { if (!keys.length) announce('Select nodes first'); else actions.nudge(0, 0); }} title="Arrow keys nudge the selection by 0.1% (Shift 1%, Alt 0.01%)">Arrow keys nudge · Shift ×10</Btn>
    </Section>
  </>;
}
