import { NumField, Section, Seg, Switch } from '../../../shared/controls';
import { ALIGN_MODES, moveNodes, outerNodesFixed, patchNodes, selectionBounds, setOuterNodesFixed, transformNodes } from '../../net/edit';
import { fxAmount, setNodeFx, similarNodes } from '../../net/fx';
import { shaderMotionEnabled } from '../../net/animation';
import { handleHasEdge, indexOfKey, resolveGrid } from '../../net/grid';
import { dragHandle, setHandleEnabled } from '../../net/handles';
import { NET_LIMITS } from '../../net/normalize';
import { HANDLE_DIRS, HANDLE_LABEL, HANDLE_MODES, HANDLE_MODE_INFO, NET_FALLOFF_INFO, NET_FALLOFFS, NODE_FX_INFO, panelFxKeys } from '../../net/types';
import { ColorInput, Empty } from '../ui';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';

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
  const shaderMotionOn = keys.every(k => {
    const at = indexOfKey(net, k);
    return !!at && shaderMotionEnabled(net, at.r, at.c);
  });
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

    <Section title="Boundary" hint={outerNodesFixed(net) ? 'fixed' : 'unlocked'}>
      <Switch
        label="Fix edge / outer nodes"
        checked={outerNodesFixed(net)}
        onChange={v => edit(n => setOuterNodesFixed(n, v))}
        testId="ns-node-fixed-outer"
      />
      <p className="hint">Keeps the outside edge stationary during animation and deformation. Turn this off to unlock border nodes.</p>
    </Section>

    <Section title="Mesh lines" hint={`row ${a.r + 1} · column ${a.c + 1}`} open={false}>
      <Row>
        <Btn onClick={() => actions.deleteLine('row', a.r)} testId="ns-node-del-row">Delete row</Btn>
        <Btn onClick={() => actions.deleteLine('col', a.c)} testId="ns-node-del-col">Delete column</Btn>
      </Row>
      <p className="hint">Deletes the selected node’s row or column. The mesh needs at least {NET_LIMITS.minLines} rows and columns.</p>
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
      <div title="How far this node’s colour flows into its neighbours (colour tangent length). 0 keeps the colour tight to the node; 2 pushes it far along the surface."><Num label="Influence" value={node.influence ?? 1} min={0} max={2} step={0.05} def={1} set={v => flow({ influence: v }, 'net-node-influence')} testId="ns-node-influence" /></div>
      <div title="How strongly this colour wins against neighbouring nodes inside the cells it touches. It changes who wins a blend, not how far the colour reaches."><Num label="Dominance" value={node.dominance ?? 1} min={0.25} max={4} step={0.05} def={1} set={v => flow({ dominance: v }, 'net-node-dominance')} testId="ns-node-dominance" /></div>
      <div title="How concentrated or diffused this node’s colour is. Low = a defined, concentrated region; high = broad, smooth diffusion. Shapes the colour field itself, not a blur."><Num label="Colour softness" value={Math.round((node.softness ?? 0.5) * 100)} min={0} max={100} step={1} unit="%" def={50} set={v => flow({ softness: v / 100 }, 'net-node-softness')} testId="ns-node-softness" /></div>
      <div title="How far this node’s colour reaches. Below 100% keeps it local; above 100% extends it into surrounding areas. Works together with Colour softness."><Num label="Colour spread" value={Math.round((node.spread ?? 1) * 100)} min={0} max={200} step={1} unit="%" def={100} set={v => flow({ spread: v / 100 }, 'net-node-spread')} testId="ns-node-spread" /></div>
      <div title="How defined the transition to neighbouring colour regions is. Low = smooth blend; high = a clearer colour separation, without drawing outlines or cell borders."><Num label="Boundary sharpness" value={Math.round((node.boundarySharpness ?? 0.5) * 100)} min={0} max={100} step={1} unit="%" def={50} set={v => flow({ boundarySharpness: v / 100 }, 'net-node-boundary')} testId="ns-node-boundary" /></div>
      <div title="How much the colour follows the curved mesh: it stretches when the node moves away from its neighbours or its handles bend, and concentrates when they come close."><Num label="Colour stretch" value={Math.round((node.stretch ?? 1) * 100)} min={0} max={200} step={1} unit="%" def={100} set={v => flow({ stretch: v / 100 }, 'net-node-stretch')} testId="ns-node-stretch" /></div>
      <div title="The curve that shapes how this node’s colour fades with distance: smoothstep/smootherstep are balanced, gaussian is the softest, ease-in concentrates, linear is the most even."><Pick label="Falloff" value={node.falloff ?? 'smoothstep'} options={NET_FALLOFFS.map(id => ({ id, label: NET_FALLOFF_INFO[id].label }))} onChange={falloff => flow({ falloff }, 'net-node-falloff')} testId="ns-node-falloff" /></div>
      {node.falloff === 'custom' && <div title="The falloff exponent of the Custom profile: below 1 carries influence outward, above 1 holds it near the node."><Num label="Custom falloff" value={node.customFalloff ?? 1} min={0.25} max={4} step={0.05} def={1} set={v => flow({ customFalloff: v }, 'net-node-custom-falloff')} testId="ns-node-custom-falloff" /></div>}
      <div title="Scales this node’s four handles (0 = straight, 1 = as drawn, 2 = exaggerated). It reshapes the surface, and the colour follows it."><Num label="Handle tension" value={node.tension ?? 1} min={0} max={2} step={0.05} def={1} set={v => flow({ tension: v }, 'net-node-tension')} testId="ns-node-tension" /></div>
      <p className="hint">Colour softness controls distribution, spread controls reach, and stretch responds to geometry. Dominance controls blend strength independently. The existing Soften effect is controlled separately below.</p>
      <Row>
        <Btn onClick={() => flow({ softness: 0, spread: 1, falloff: 'smoothstep', boundarySharpness: 0.85, stretch: 1 }, 'net-node-preset')} title="Concentrated, clearly defined colour (softness 0, boundary 85%).">Sharp</Btn>
        <Btn onClick={() => flow({ softness: 0.75, spread: 1.35, falloff: 'gaussian', boundarySharpness: 0.15, stretch: 1.2 }, 'net-node-preset')} title="Broad, gaussian diffusion with gentle transitions.">Soft</Btn>
        <Btn onClick={() => flow({ softness: 0.65, spread: 1.8, falloff: 'smootherstep', boundarySharpness: 0.25, stretch: 1.5 }, 'net-node-preset')} title="Large reach and low definition: the colour spreads far.">Wide diffusion</Btn>
      </Row>
      <Row>
        <Btn onClick={() => flow({ softness: 0.15, spread: 0.65, falloff: 'ease-in', boundarySharpness: 0.75, stretch: 0.8 }, 'net-node-preset')} title="Colour stays close to the node with a defined edge.">Concentrated</Btn>
        <Btn onClick={() => flow({ softness: 0.55, spread: 1.25, falloff: 'smootherstep', boundarySharpness: 0.35, stretch: 1.8 }, 'net-node-preset')} title="Moderate softness with a stretched, geometry-following flow.">Organic flow</Btn>
        <Btn onClick={() => flow({ softness: 0.25, spread: 1, falloff: 'linear', boundarySharpness: 0.95, stretch: 1 }, 'net-node-preset')} title="Linear falloff with a strongly defined boundary.">Defined boundary</Btn>
      </Row>
      <Btn wide onClick={() => flow({ softness: 0.5, spread: 1.5, falloff: 'smoothstep', boundarySharpness: 0.1, stretch: 1.15 }, 'net-node-preset')} title="Wide, very smooth blending between neighbouring colours.">Fluid blend</Btn>
      <Btn wide onClick={() => flow({ softness: 0.5, spread: 1, falloff: 'smoothstep', customFalloff: 1, boundarySharpness: 0.5, stretch: 1 }, 'net-node-reset')}>Reset distribution</Btn>
    </Section>

    <Section title="Colour effects" hint={panelFxKeys(net).includes('relief') ? 'grain · soften · glow · surface' : 'grain · soften · glow'} open={false}>
      {panelFxKeys(net).map(k => {
        const { value, mixed } = fxAmount(net, keys, k);
        return <div key={k} title={NODE_FX_INFO[k].hint}>
          <Num label={mixed ? `${NODE_FX_INFO[k].label} (mixed)` : NODE_FX_INFO[k].label} value={Math.round(value * 100)} min={0} max={100} step={1} unit="%" def={0}
            set={v => edit(n => setNodeFx(n, keys, { [k]: v / 100 }), `net-fx-${k}`)} testId={`ns-node-fx-${k}`} />
        </div>;
      })}
      <Btn wide onClick={() => ui.selectNodes(similarNodes(net, key))} title="Select every node whose colour is close to this one, to give them the same effects">Select similar colours</Btn>
      <p className="hint">The effect travels with the colour and fades softly through the blends. Palette picking and the look of the effects are in the Effects tab.</p>
    </Section>

    <Section title="Shader animation" hint="outer nodes are off by default" open={false}>
      <Switch
        label={multi ? `Include ${keys.length} nodes in shader motion` : 'Include this node in shader motion'}
        checked={shaderMotionOn}
        onChange={v => flow({ shaderMotion: v }, 'net-node-shader-motion')}
        testId="ns-node-shader-motion"
      />
      <p className="hint">Outer border nodes stay still by default; interior nodes animate. Change this per node to shape where shader motion affects the mesh.</p>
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
