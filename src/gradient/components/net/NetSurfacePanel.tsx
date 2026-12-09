import { useMemo, useRef, useState, type ReactNode } from 'react';
import { Section, Seg, Switch } from '../../../shared/controls';
import { colorGroups } from '../../net/fx';
import { RELIEF_RANGES, type ReliefNumberKey } from '../../net/normalize';
import { limitRelief, patchRelief, removeRelief, reliefShare, setNodeRelief } from '../../net/reliefEdit';
import { RELIEF_GROUPS, RELIEF_STYLES, applyReliefStyle, reliefMatchesStyle, reliefStyleById, type ReliefGroup } from '../../net/reliefPresets';
import { DEFAULT_RELIEF, RELIEF_PATTERN_INFO, RELIEF_PATTERNS, RELIEF_PROFILE_INFO, RELIEF_PROFILES, reliefOf, type NetRelief, type ReliefPattern } from '../../net/types';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';
import { NetThumb } from './NetThumb';
import { fileToReliefImage } from './reliefImage';

/* Surface tab: a glass-like 3D relief laid over the colour of the mesh. The colours still come from the nodes and handles; the surface only
 * bends, frosts, splits and lights them. Its shape (ribs, tiles, hexagons, hammering, waves, facets or a picture) is independent of the
 * grid, and it can be limited to the colours (nodes) that should wear it. */

const SIZE_LABEL: Record<ReliefPattern, string> = { ridges: 'Rib width', tiles: 'Tile size', hex: 'Tile size', hammered: 'Cell size', waves: 'Wave length', crumple: 'Facet size', image: 'Height scale' };
const SIZE_HINT = 'Length of one rib, tile or wave, as a share of the canvas width. The surface looks the same at every export size. For a picture it scales how tall the relief stands.';
const isCellular = (p: ReliefPattern) => p === 'tiles' || p === 'hex' || p === 'hammered';

export default function NetSurfacePanel() {
  const { net, edit, announce, frame } = useNetPanel();
  const [group, setGroup] = useState<ReliefGroup | 'all'>('all');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const swatches = useMemo(() => (net ? colorGroups(net) : []), [net]);
  const styles = useMemo(() => (net ? RELIEF_STYLES.filter(s => group === 'all' || s.group === group).map(s => ({ s, n: applyReliefStyle(net, s) })) : []), [net, group]);
  if (!net) return null;
  const R = reliefOf(net), on = net.relief?.on === true, p = R.pattern, aspect = frame.w / Math.max(1, frame.h);
  const active = on ? RELIEF_STYLES.find(s => reliefMatchesStyle(net, s))?.id : undefined;
  const patch = (patchValues: Partial<NetRelief>, coalesce?: string) => edit(n => patchRelief(n, patchValues), coalesce);

  const slider = (key: ReliefNumberKey, label: string, o: { step?: number; unit?: string; scale?: number; min?: number; max?: number; hint?: string } = {}): ReactNode => {
    const [lo, hi] = RELIEF_RANGES[key], scale = o.scale ?? 1, min = o.min ?? lo, max = o.max ?? hi;
    return <div key={key} title={o.hint}>
      <Num label={label} value={Math.round(R[key] * scale * 100) / 100} min={min * scale} max={max * scale} step={o.step ?? 0.01 * scale} unit={o.unit} def={DEFAULT_RELIEF[key] * scale}
        set={v => patch({ [key]: v / scale } as Partial<NetRelief>, `net-relief-${key}`)} testId={`ns-relief-${key}`} />
    </div>;
  };

  const turnOn = (v: boolean) => edit(n => (v ? (n.relief ? patchRelief(n, { on: true }) : applyReliefStyle(n, reliefStyleById('frosted-tiles'))) : patchRelief(n, { on: false })));
  const pickPicture = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try { const image = await fileToReliefImage(file); edit(n => patchRelief(n, { on: true, pattern: 'image', image })); announce('The picture is now the surface'); }
    catch (err) { announce(err instanceof Error ? err.message : 'That picture could not be used'); }
    finally { setBusy(false); }
  };
  const share = (keys: string[]) => reliefShare(net, keys);
  const allKeys = Object.keys(net.nodes);
  const carrying = allKeys.filter(k => (net.nodes[k].fx?.relief ?? 0) > 0).length;

  return <>
    <Section title="3D surface" hint={on ? (active ? reliefStyleById(active).name : 'custom') : 'off'}>
      <Switch label="Surface layer" checked={on} onChange={turnOn} testId="ns-relief-on" />
      <p className="hint">A pane of ribbed, tiled or hammered glass laid over the colour. The nodes still paint the colour; the glass bends, frosts, splits and lights it. Its shape does not depend on the nodes.</p>
      {on && slider('strength', 'Strength', { scale: 100, unit: '%', step: 1, hint: 'How strongly the glass shows. 0 is plain colour.' })}
      <div className="gs-chips" role="tablist" aria-label="Surface style groups">
        {(['all', ...RELIEF_GROUPS] as const).map(g => <button key={g} type="button" role="tab" aria-selected={group === g} className={`chip${group === g ? ' active' : ''}`} onClick={() => setGroup(g)} data-testid={`ns-relief-group-${g}`}>{g === 'all' ? 'All' : g}</button>)}
      </div>
      <div className="ns-presets" data-testid="ns-relief-styles">
        {styles.map(({ s, n }, i) => <div key={s.id} className={`ns-preset${active === s.id ? ' on' : ''}`} data-testid="ns-relief-style">
          <button type="button" className="ns-preset-main" onClick={() => { edit(m => applyReliefStyle(m, s)); announce(`Surface style: ${s.name}`); }} title={s.note} aria-label={`Use ${s.name}`}>
            <NetThumb net={n} aspect={aspect} delay={150 + i * 30} />
            <span className="ns-preset-name">{s.name}</span>
          </button>
        </div>)}
      </div>
      <p className="hint">Choosing a style sets the shape and the glass. Your colours, strength, where-it-shows and motion choices stay. Whole scenes (colours and surface together) are in the Presets tab under Surface.</p>
    </Section>

    <Section title="Shape" hint={RELIEF_PATTERN_INFO[p].label} open={on}>
      <Pick label="Pattern" value={p} options={RELIEF_PATTERNS.map(id => ({ id, label: RELIEF_PATTERN_INFO[id].label }))} onChange={v => patch({ pattern: v })} testId="ns-relief-pattern" />
      <p className="hint">{RELIEF_PATTERN_INFO[p].hint}</p>
      {p === 'ridges' && <>
        <Pick label="Rib profile" value={R.profile} options={RELIEF_PROFILES.map(id => ({ id, label: RELIEF_PROFILE_INFO[id].label }))} onChange={v => patch({ profile: v })} testId="ns-relief-profile" />
        <p className="hint">{RELIEF_PROFILE_INFO[R.profile].hint}</p>
      </>}
      {slider('size', SIZE_LABEL[p], { min: 1, step: 0.1, unit: '%', hint: SIZE_HINT })}
      {slider('angle', 'Angle', { min: -180, max: 180, step: 1, unit: '°', hint: 'Turns the whole pattern.' })}
      {(p === 'tiles' || p === 'hex') && slider('aspect', 'Tile height ÷ width', { step: 0.01, hint: 'Below 1 gives wide tiles, above 1 tall ones.' })}
      {p === 'waves' && slider('aspect', 'Stretch', { step: 0.01, hint: 'Stretches the second set of swells.' })}
      {p === 'tiles' && slider('stagger', 'Brick offset', { scale: 100, unit: '%', step: 1, hint: 'Shifts every second row, like bricks in a running bond.' })}
      {isCellular(p) && slider('gap', p === 'hammered' ? 'Cell grooves' : 'Gap between tiles', { scale: 100, unit: '%', step: 1, max: 0.5, hint: 'The flat strip between neighbours.' })}
      {(p === 'tiles' || p === 'hex') && slider('corner', 'Corner roundness', { scale: 100, unit: '%', step: 1, hint: '0 gives square corners, 100 round ones.' })}
      {p === 'ridges' && slider('corner', 'Edge softness', { scale: 100, unit: '%', step: 1, hint: '0 gives razor-sharp creases; 100 rounds them off.' })}
      {p === 'crumple' && slider('corner', 'Crease softness', { scale: 100, unit: '%', step: 1, hint: '0 gives razor-sharp creases between the facets.' })}
      {isCellular(p) && slider('bevel', 'Bevel width', { scale: 100, unit: '%', step: 1, hint: 'The width of the sloped rim around every tile.' })}
      {isCellular(p) && slider('dome', 'Pillow', { scale: 100, unit: '%', step: 1, hint: 'How much the top of every tile bulges.' })}
      {p === 'waves' && slider('dome', 'Extra swells', { scale: 100, unit: '%', step: 1, hint: 'Mixes in more, smaller swells.' })}
      {slider('warp', 'Wobble', { scale: 100, unit: '%', step: 1, hint: 'Bends the whole pattern like liquid.' })}
      <Switch label="Sunken instead of raised" checked={R.invert} onChange={v => patch({ invert: v })} testId="ns-relief-invert" />
    </Section>

    <Section title="Glass" hint="depth · bend · frost" open={on}>
      {slider('depth', 'Depth', { step: 0.01, hint: 'How steep the slopes are: stronger light, shadow and bending.' })}
      {slider('refraction', 'Refraction', { step: 0.01, hint: 'How far the colour underneath is bent. Ribs and tiles then show stretched, shifted copies of the colour.' })}
      {slider('dispersion', 'Colour split', { scale: 100, unit: '%', step: 1, hint: 'Splits the colour into rainbow fringes along steep edges, like a prism.' })}
      {slider('frost', 'Frost', { scale: 100, unit: '%', step: 1, hint: 'Blurs and milks the colour seen through the glass.' })}
      {slider('grain', 'Frost speckle', { scale: 100, unit: '%', step: 1, hint: 'Sandblasted speckle of frosted glass.' })}
    </Section>

    <Section title="Light" hint="direction · shine · rim" open={false}>
      {slider('light', 'Light direction', { min: 0, max: 360, step: 1, unit: '°', hint: '0 lights from above, 90 from the right, 180 from below, 270 from the left.' })}
      {slider('shade', 'Light & shadow', { step: 0.01, hint: 'Brightness of the facets facing the light and darkness of the ones facing away.' })}
      {slider('shine', 'Shine', { step: 0.01, hint: 'Strength of the glossy highlights.' })}
      {slider('gloss', 'Highlight tightness', { scale: 100, unit: '%', step: 1, hint: 'Low gives a broad sheen, high a pin-point glint.' })}
      {slider('edge', 'Rim glow', { step: 0.01, hint: 'A bright rim where the glass turns steeply. It takes a little of the colour it falls on.' })}
      {slider('occlusion', 'Gaps: dark ⇄ pale glow', { step: 0.01, hint: 'Above 0 darkness collects in grooves and gaps; below 0 a pale frosted glow fills them.' })}
    </Section>

    <Section title="Where it shows" hint={R.limit === 'nodes' ? `${carrying} of ${allKeys.length} nodes` : 'whole mesh'} open={R.limit === 'nodes'}>
      <Seg label="Show the surface" value={R.limit} options={[{ id: 'all', label: 'Everywhere' }, { id: 'nodes', label: 'Only on chosen colours' }]} onChange={v => edit(n => limitRelief(n, v))} testId="ns-relief-limit" />
      {R.limit === 'nodes'
        ? <>
          <div className="ns-fx-palette" role="group" aria-label="Colours that wear the surface" data-testid="ns-relief-palette" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '4px 0 8px' }}>
            {swatches.map(g => {
              const s = share(g.keys), all = s > 0.999, some = s > 0.001;
              return <button key={g.color + g.keys[0]} type="button" aria-pressed={all ? true : some ? 'mixed' : false} data-testid="ns-relief-swatch"
                title={`${g.color.toUpperCase()} · ${g.keys.length} node${g.keys.length > 1 ? 's' : ''} · ${all ? 'has the surface' : some ? 'partly has the surface' : 'plain'} (click to ${s > 0.5 ? 'remove' : 'add'})`}
                onClick={() => edit(n => setNodeRelief(n, g.keys, s > 0.5 ? 0 : 1))}
                style={{ position: 'relative', width: 44, height: 44, padding: 0, borderRadius: 12, border: 0, cursor: 'pointer', background: g.color, opacity: some ? 1 : 0.42,
                  boxShadow: all ? '0 0 0 2px hsl(var(--background)), 0 0 0 4px hsl(var(--accent))' : some ? '0 0 0 3px hsl(var(--accent))' : 'inset 0 0 0 1px rgba(255,255,255,.28)' }}>
                {some && <span aria-hidden style={{ position: 'absolute', right: -2, top: -2, width: 9, height: 9, borderRadius: '50%', background: '#fff', boxShadow: '0 0 0 1.5px rgba(0,0,0,.55)' }} />}
              </button>;
            })}
          </div>
          <Row>
            <Btn onClick={() => edit(n => setNodeRelief(n, Object.keys(n.nodes), 1))} testId="ns-relief-all">All colours</Btn>
            <Btn onClick={() => edit(n => setNodeRelief(n, Object.keys(n.nodes), 0))} testId="ns-relief-none">No colours</Btn>
          </Row>
          <Switch label="Switch on whole tiles" checked={R.snap} onChange={v => patch({ snap: v })} testId="ns-relief-snap" />
          <p className="hint">Tiles, hexagons and cells appear only where the colour carries the surface, whole tile by whole tile; with this off they fade through the blends instead. For single nodes, use the Surface slider in the Node tab.</p>
        </>
        : <p className="hint">The surface covers the whole mesh. Choose “Only on chosen colours” to let some colours stay plain, like a tile-free white corner.</p>}
    </Section>

    <Section title="Motion" hint={R.drift || R.spin ? 'moving' : 'still'} open={false}>
      {slider('drift', 'Drift', { step: 0.01, hint: 'Slides the pattern along its direction, in ribs or tiles per second.' })}
      {slider('spin', 'Light spin', { step: 1, unit: '°/s', hint: 'Turns the light around, so the highlights sweep across the glass.' })}
      <p className="hint">Plays in the editor, in exports and in the shader. Both are 0 for a still surface.</p>
    </Section>

    <Section title="Picture as surface" hint={R.image ? `${R.image.w} × ${R.image.h}` : 'optional'} open={p === 'image'}>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; void pickPicture(f); }} data-testid="ns-relief-file" />
      <Btn wide onClick={() => fileRef.current?.click()} disabled={busy} testId="ns-relief-pick">{busy ? 'Reading the picture…' : R.image ? 'Replace the picture' : 'Choose a picture'}</Btn>
      {p === 'image' && <Seg label="Fit" value={R.imageFit} options={[{ id: 'cover', label: 'Once over the mesh' }, { id: 'tile', label: 'Repeated' }]} onChange={v => patch({ imageFit: v })} testId="ns-relief-fit" />}
      {R.image && <Btn wide onClick={() => patch({ image: undefined, pattern: p === 'image' ? 'ridges' : p })} testId="ns-relief-clear-image">Remove the picture</Btn>}
      <p className="hint">Light parts of the picture rise and dark parts sink, so a logo, a pattern or a photo becomes glass. Only a small greyscale copy is kept, never the original. Use Depth and Height scale to set how tall it stands.</p>
    </Section>

    <Section title="Remove" open={false}>
      <Btn wide disabled={!net.relief && !carrying} onClick={() => { edit(n => removeRelief(n)); announce('The surface layer was removed'); }} testId="ns-relief-remove">Remove the surface layer</Btn>
      <p className="hint">Deletes the surface settings and the surface amounts on the nodes. Your colours are not touched, and Undo brings everything back.</p>
    </Section>
  </>;
}
