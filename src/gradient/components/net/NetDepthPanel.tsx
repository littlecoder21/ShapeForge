import { Copy, Mountain, Trash2, Waves } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { Section, Seg, Switch } from '../../../shared/controls';
import { addDetectedFolds, addFold, duplicateFold, foldsOf, nodesWithDepth, patchDepth, patchFold, removeDepth, removeFold, setNodeDepth } from '../../net/depthEdit';
import { DEPTH_RANGES, FOLD_RANGES, NODE_DEPTH_RANGE, type DepthNumberKey, type FoldNumberKey } from '../../net/normalize';
import { buildScene } from '../../net/scene';
import { BACK_MODES, DEFAULT_DEPTH, DEFAULT_FOLD, DEPTH_DEBUG, DEPTH_DEBUG_INFO, FOLD_KIND_INFO, depthOf, type NetDepth, type NetFold } from '../../net/types';
import { ColorInput } from '../ui';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';

/* Fold & Depth tab: turns the flat mesh into a sheet with height. The nodes and handles still draw the colours; here the sheet gets
 * folds (mountains and valleys that follow the mesh), the parts the handles have turned over are layered automatically, and light, shadow,
 * occlusion and the back of the sheet are set. Rendering is depth-aware: the frontmost surface always covers the rear one. Folds are
 * animated from the Animation tab (strength, position, direction, width, depth, curve; light direction; shadow strength). */

const BACK_LABEL: Record<(typeof BACK_MODES)[number], string> = { same: 'Same as front', darken: 'Darker', custom: 'Custom colour' };

export default function NetDepthPanel() {
  const { net, edit, announce, frame, st } = useNetPanel();
  const [sel, setSel] = useState<string | null>(null);
  // what the depth engine finds in the mesh right now (a small draft render; it only reads statistics)
  const stats = useMemo(() => {
    if (!net) return null;
    const w = 200, h = Math.max(40, Math.round((200 * frame.h) / Math.max(1, frame.w)));
    return buildScene(net, w, h, { quality: 'draft', target: 6 }).depth?.stats ?? null;
  }, [net, frame.w, frame.h]);
  if (!net) return null;
  const D = depthOf(net), folds = foldsOf(net), fold = folds.find(f => f.id === sel) ?? folds[0] ?? null, on = D.on;
  const keys = [...st.nodes].filter(k => net.nodes[k]);
  const patch = (p: Partial<NetDepth>, coalesce?: string) => edit(n => patchDepth(n, p), coalesce);
  const patchF = (p: Partial<NetFold>, coalesce?: string) => { if (fold) edit(n => patchFold(n, fold.id, p), coalesce ? `${coalesce}-${fold.id}` : undefined); };

  const slider = (key: DepthNumberKey, label: string, o: { step?: number; unit?: string; scale?: number; hint?: string; min?: number; max?: number } = {}): ReactNode => {
    const [lo, hi] = DEPTH_RANGES[key], scale = o.scale ?? 1;
    return <div key={key} title={o.hint}>
      <Num label={label} value={Math.round(D[key] * scale * 100) / 100} min={(o.min ?? lo) * scale} max={(o.max ?? hi) * scale} step={o.step ?? 0.01 * scale} unit={o.unit}
        def={DEFAULT_DEPTH[key] * scale} set={v => patch({ [key]: v / scale } as Partial<NetDepth>, `net-depth-${key}`)} testId={`ns-depth-${key}`} />
    </div>;
  };
  const fslider = (key: FoldNumberKey, label: string, o: { step?: number; unit?: string; scale?: number; hint?: string; min?: number; max?: number } = {}): ReactNode => {
    if (!fold) return null;
    const [lo, hi] = FOLD_RANGES[key], scale = o.scale ?? 1;
    return <div key={key} title={o.hint}>
      <Num label={label} value={Math.round(fold[key] * scale * 100) / 100} min={(o.min ?? lo) * scale} max={(o.max ?? hi) * scale} step={o.step ?? 0.01 * scale} unit={o.unit}
        def={DEFAULT_FOLD[key] * scale} set={v => patchF({ [key]: v / scale } as Partial<NetFold>, `net-fold-${key}`)} testId={`ns-fold-${key}`} />
    </div>;
  };
  const colour = (key: 'lightColor' | 'shadowColor' | 'backColor', label: string) =>
    <ColorInput color={D[key]} alpha={1} showAlpha={false} label={label} onChange={c => patch({ [key]: c } as Partial<NetDepth>, `net-depth-${key}`)} testId={`ns-depth-${key}`} />;

  const add = (kind: 'mountain' | 'valley') => {
    let id: string | null = null;
    edit(n => { const r = addFold(n, kind); id = r.id; return r.net; });
    if (id) { setSel(id); announce(`${kind === 'valley' ? 'Valley' : 'Mountain'} fold added`); } else announce('The mesh already has the most folds it can carry');
  };
  const detect = () => {
    let count = 0;
    edit((n, f) => { const r = addDetectedFolds(n, f); count = r.count; return r.net; });
    announce(count ? `${count} fold${count > 1 ? 's' : ''} created from the creases` : 'No creases found: the sheet does not turn over anywhere');
  };
  const nodeDepth = keys.length ? (net.nodes[keys[keys.length - 1]].depth ?? 0) : 0;

  return <>
    <Section title="Fold & depth" hint={!on ? 'off' : stats ? (stats.layers > 0 ? `${stats.layers + 1} layers` : stats.folds ? `${stats.folds} fold${stats.folds > 1 ? 's' : ''}` : 'flat') : 'flat'}>
      <Switch label="Depth-aware rendering" checked={on} onChange={v => patch({ on: v })} testId="ns-depth-on" />
      <p className="hint">The frontmost surface covers the one behind it, wherever the handles fold the mesh over itself, whatever order the cells are in. Off paints the cells in grid order. Meshes that never fold or turn over look exactly as before.</p>
      {on && stats && <p className="hint" data-testid="ns-depth-stats">
        {stats.flipped > 0 ? `${stats.flipped} turned-over quads, ${stats.layers + 1} layer${stats.layers ? 's' : ''} deep.` : 'The sheet does not turn over anywhere.'} {stats.folds ? `${stats.folds} explicit fold${stats.folds > 1 ? 's' : ''}.` : ''}
      </p>}
      <Pick label="Debug view" value={D.debug} options={DEPTH_DEBUG.map(id => ({ id, label: DEPTH_DEBUG_INFO[id].label }))} onChange={v => patch({ debug: v })} testId="ns-depth-debug" disabled={!on} />
      {D.debug !== 'off' && <p className="hint">{DEPTH_DEBUG_INFO[D.debug].hint} Switch the view back to Off before exporting.</p>}
    </Section>

    <Section title="Turned-over parts" hint={D.auto ? 'automatic' : 'off'} open={on}>
      <Switch label="Detect turned-over parts" checked={D.auto} onChange={v => patch({ auto: v })} testId="ns-depth-auto" />
      <p className="hint">Where the handles push the patch back over itself, that part is a flap lying over (or under) the rest. Every further turn is one more layer. The bend between layers is soft and shaded.</p>
      {D.auto && <>
        <Seg label="Flaps lie" value={D.autoSide} options={[{ id: 'front', label: 'On top' }, { id: 'back', label: 'Behind' }]} onChange={v => patch({ autoSide: v })} testId="ns-depth-side" />
        {slider('autoDepth', 'Layer height', { step: 0.1, unit: '%', hint: 'How far one turned-over layer stands from the next, as a share of the canvas width. It sets how long the shadows are.' })}
        {slider('autoSoft', 'Bend softness', { step: 0.1, unit: '%', hint: 'Width of the bend where the sheet turns over. Small gives a sharp paper crease, large a soft fabric roll.' })}
      </>}
      <Row>
        <Btn onClick={detect} testId="ns-depth-detect" title="Adds a fold along every crease where the sheet turns over, so it can be edited and animated">Create folds from creases</Btn>
      </Row>
    </Section>

    <Section title="Folds" hint={folds.length ? `${folds.length}` : 'none'} open={on}>
      <Row>
        <Btn onClick={() => add('mountain')} testId="ns-fold-add-mountain" title={FOLD_KIND_INFO.mountain.hint}><Mountain size={14} aria-hidden /> Mountain</Btn>
        <Btn onClick={() => add('valley')} testId="ns-fold-add-valley" title={FOLD_KIND_INFO.valley.hint}><Waves size={14} aria-hidden /> Valley</Btn>
      </Row>
      {!folds.length && <p className="hint">A fold is a ridge or a crease that runs along a path across the mesh and moves with it. Add several and they overlap. Each one can be animated.</p>}
      {folds.length > 0 && <div className="gs-chips" role="tablist" aria-label="Folds">
        {folds.map((f, i) => <button key={f.id} type="button" role="tab" aria-selected={fold?.id === f.id} className={`chip${fold?.id === f.id ? ' active' : ''}`} onClick={() => setSel(f.id)} data-testid="ns-fold-chip"
          style={{ opacity: f.enabled ? 1 : 0.5 }}>{f.name ?? `Fold ${i + 1}`}</button>)}
      </div>}
      {fold && <>
        <Row>
          <Seg label="Kind" value={fold.kind} options={[{ id: 'mountain', label: 'Mountain' }, { id: 'valley', label: 'Valley' }]} onChange={kind => patchF({ kind })} testId="ns-fold-kind" />
        </Row>
        <Switch label="Fold enabled" checked={fold.enabled} onChange={v => patchF({ enabled: v })} testId="ns-fold-enabled" />
        {fslider('strength', 'Strength', { scale: 100, unit: '%', step: 1, hint: 'Overall strength. 0 is flat.' })}
        {fslider('depth', 'Depth amplitude', { step: 0.1, unit: '%', hint: 'Height of the crest, or depth of the valley, as a share of the canvas width.' })}
        {fslider('width', 'Width', { step: 0.1, unit: '%', hint: 'Half-width of the fold on each side of its path.' })}
        {fslider('softness', 'Softness', { scale: 100, unit: '%', step: 1, hint: '0 gives a razor-sharp paper crease, 100 a soft fabric bend.' })}
        {fslider('falloff', 'Falloff', { step: 0.01, hint: 'Below 1 a broad shoulder, above 1 a narrow ridge.' })}
        {fslider('asymmetry', 'Asymmetry', { scale: 100, unit: '%', step: 1, hint: 'Makes one side of the fold wider and gentler than the other.' })}
        {fslider('taper', 'Taper', { scale: 100, unit: '%', step: 1, hint: 'Fades the fold out toward both ends of its path.' })}
        {fslider('wobble', 'Organic wobble', { scale: 100, unit: '%', step: 1, hint: 'Lets the crest wander along its path.' })}
        {fslider('curve', 'Curvature', { scale: 100, unit: '%', step: 1, hint: 'Bows the path sideways.' })}
        {fslider('direction', 'Direction', { step: 1, unit: '°', hint: 'Turns the path around its centre.' })}
        {fslider('position', 'Position', { step: 0.1, unit: '%', hint: 'Slides the fold across itself, as a share of the canvas width.' })}
        <div className="ns-hint-title">Path (mesh %)</div>
        {fold.path.map((p, i) => <div key={i}>
          <Num label={`Point ${i + 1} X`} value={p.x} min={-50} max={150} step={0.5} unit="%" set={v => patchF({ path: fold.path.map((q, j) => (j === i ? { ...q, x: v } : q)) }, `net-fold-p${i}x`)} testId={`ns-fold-p${i}x`} />
          <Num label={`Point ${i + 1} Y`} value={p.y} min={-50} max={150} step={0.5} unit="%" set={v => patchF({ path: fold.path.map((q, j) => (j === i ? { ...q, y: v } : q)) }, `net-fold-p${i}y`)} testId={`ns-fold-p${i}y`} />
        </div>)}
        <Row>
          <Btn onClick={() => patchF({ path: fold.path.length < 4 ? [...fold.path.slice(0, -1), { x: (fold.path[fold.path.length - 2].x + fold.path[fold.path.length - 1].x) / 2, y: (fold.path[fold.path.length - 2].y + fold.path[fold.path.length - 1].y) / 2 }, fold.path[fold.path.length - 1]] : fold.path })} disabled={fold.path.length >= 4} testId="ns-fold-bend" title="Adds a control point so the path can curve">Add control point</Btn>
          <Btn onClick={() => patchF({ path: fold.path.length > 2 ? [...fold.path.slice(0, -2), fold.path[fold.path.length - 1]] : fold.path })} disabled={fold.path.length <= 2} testId="ns-fold-unbend">Remove control point</Btn>
        </Row>
        <Row>
          <Btn onClick={() => { let id: string | null = null; edit(n => { const r = duplicateFold(n, fold.id); id = r.id; return r.net; }); if (id) setSel(id); }} testId="ns-fold-dup"><Copy size={14} aria-hidden /> Duplicate</Btn>
          <Btn onClick={() => { edit(n => removeFold(n, fold.id)); setSel(null); announce('Fold removed'); }} testId="ns-fold-remove"><Trash2 size={14} aria-hidden /> Remove</Btn>
        </Row>
      </>}
    </Section>

    <Section title="Node depth" hint={nodesWithDepth(net).length ? `${nodesWithDepth(net).length} nodes` : 'none'} open={false}>
      {keys.length
        ? <>
          <Num label={keys.length > 1 ? `Depth (all ${keys.length})` : 'Depth'} value={nodeDepth} min={NODE_DEPTH_RANGE[0]} max={NODE_DEPTH_RANGE[1]} step={0.1} unit="%" def={0}
            set={v => edit(n => setNodeDepth(n, keys, v), 'net-node-depth')} testId="ns-node-depth" />
          {slider('manualGain', 'Manual depth strength', { step: 0.05, unit: '×', hint: 'Scales every node depth together.' })}
        </>
        : <p className="hint">Select one or more nodes to lift them toward you (positive) or push them away (negative). The sheet bends smoothly between nodes.</p>}
      <Row><Btn onClick={() => edit(n => removeDepth(n))} testId="ns-depth-reset" title="Removes every fold, every node depth and all depth settings">Remove all depth</Btn></Row>
    </Section>

    <Section title="Light" hint={D.lit ? `${Math.round(D.lightAngle)}°` : 'off'} open={false}>
      <Switch label="Surface lighting" checked={D.lit} onChange={v => patch({ lit: v })} testId="ns-depth-lit" />
      <p className="hint">Subtle: a flat sheet keeps its colours exactly; only the tilt that folds add is shaded.</p>
      {slider('lightAngle', 'Light direction', { min: 0, max: 360, step: 1, unit: '°', hint: '0 lights from above, 90 from the right, 180 from below, 270 from the left.' })}
      {slider('lightElev', 'Light height', { step: 1, unit: '°', hint: 'How high the light stands above the sheet.' })}
      {slider('lightStrength', 'Intensity', { scale: 100, unit: '%', step: 1 })}
      {slider('lightSoft', 'Softness', { scale: 100, unit: '%', step: 1, hint: 'Wraps the light around the folds for a soft terminator.' })}
      {slider('lightAmbient', 'Ambient', { scale: 100, unit: '%', step: 1, hint: 'Light that comes from everywhere; higher flattens the shading.' })}
      {slider('shine', 'Specular shine', { scale: 100, unit: '%', step: 1, hint: 'Gloss on the folds. Low by default: the sheet is not metallic.' })}
      {slider('gloss', 'Highlight tightness', { scale: 100, unit: '%', step: 1 })}
      {colour('lightColor', 'Light colour')}
    </Section>

    <Section title="Shadows & occlusion" hint={D.shadow ? 'on' : 'off'} open={false}>
      <Switch label="Fold shadows" checked={D.shadow} onChange={v => patch({ shadow: v })} testId="ns-depth-shadow" />
      <p className="hint">Shadows are cast from the real heights: a flap shades the sheet beneath it, hard where it touches and softer with distance.</p>
      {slider('shadowOpacity', 'Opacity', { scale: 100, unit: '%', step: 1 })}
      {slider('shadowBlur', 'Blur', { step: 0.1, unit: '%', hint: 'Softness of the shadow edge, as a share of the canvas width.' })}
      {slider('shadowSpread', 'Spread', { step: 0.1, unit: '%', hint: 'How far a shadow can reach.' })}
      <Switch label="Follow the light" checked={D.shadowFollow} onChange={v => patch({ shadowFollow: v })} testId="ns-depth-follow" />
      {!D.shadowFollow && slider('shadowAngle', 'Shadow direction', { min: 0, max: 360, step: 1, unit: '°' })}
      {slider('shadowElev', 'Shadow height', { step: 1, unit: '°', hint: 'Low gives long shadows, high short ones.' })}
      {colour('shadowColor', 'Shadow colour')}
      <Switch label="Ambient occlusion" checked={D.ao} onChange={v => patch({ ao: v })} testId="ns-depth-ao" />
      {D.ao && <>
        {slider('aoStrength', 'Occlusion strength', { scale: 100, unit: '%', step: 1, hint: 'Darkens creases and the places where one layer meets another.' })}
        {slider('aoRadius', 'Occlusion reach', { step: 0.1, unit: '%' })}
      </>}
    </Section>

    <Section title="Back of the sheet" hint={BACK_LABEL[D.backMode]} open={false}>
      <Seg label="Back material" value={D.backMode} options={BACK_MODES.map(id => ({ id, label: BACK_LABEL[id] }))} onChange={v => patch({ backMode: v })} testId="ns-depth-back" />
      <p className="hint">What shows where a flap turns the sheet over and you see its other side.</p>
      {D.backMode === 'darken' && slider('backDarken', 'Darkening', { scale: 100, unit: '%', step: 1 })}
      {D.backMode === 'custom' && <>
        {colour('backColor', 'Back colour')}
        {slider('backKeep', 'Keep front colour', { scale: 100, unit: '%', step: 1, hint: 'How much of the front colour still shows through the custom colour.' })}
      </>}
      {slider('backOpacity', 'Back opacity', { scale: 100, unit: '%', step: 1, hint: 'Below 100 the back is see-through.' })}
      {slider('backShine', 'Back shine', { step: 0.05, unit: '×', hint: 'Scales the specular shine on the back.' })}
    </Section>
  </>;
}
