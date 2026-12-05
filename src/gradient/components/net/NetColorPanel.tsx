import { useMemo, useState } from 'react';
import { Section, Seg, Switch } from '../../../shared/controls';
import { type FieldSpace } from '../../engine/colorScience';
import {
  FILL_LABEL, FILL_PATTERNS, HARMONIES, HARMONY_LABEL, MOODS, fillNetWithPalette, harmony, invertNetColors, netPalette, randomPalette, reverseNetColors,
  shiftNetColors, type FillPattern, type Harmony, type Mood,
} from '../../net/palette';
import { DEFAULT_NET_COLOR, HUE_PATHS, HUE_PATH_LABEL, type NetColor } from '../../net/types';
import { ColorInput } from '../ui';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';

const SPACES: { id: FieldSpace; label: string }[] = [{ id: 'srgb', label: 'sRGB' }, { id: 'linear', label: 'Linear' }, { id: 'oklab', label: 'OKLab' }, { id: 'oklch', label: 'OKLCH' }];
const SPACE_HINT: Record<FieldSpace, string> = {
  srgb: 'Blends the numbers you see — the way CSS gradients do. Mid-points between strong hues can look muddy.',
  linear: 'Blends physical light. Bright, glowing transitions; dark colours fall off quickly.',
  oklab: 'Perceptually even. Clean mid-points and no grey dip between complementary colours.',
  oklch: 'OKLab in polar form: hue-aware blending that keeps colourfulness — rainbow-like transitions.',
};

const GRADE_KEYS = [
  { key: 'brightness', label: 'Brightness', min: -1, max: 1, step: 0.01, def: 0 },
  { key: 'contrast', label: 'Contrast', min: 0, max: 3, step: 0.01, def: 1 },
  { key: 'saturation', label: 'Saturation', min: 0, max: 3, step: 0.01, def: 1 },
  { key: 'gamma', label: 'Gamma', min: 0.2, max: 4, step: 0.01, def: 1 },
  { key: 'hue', label: 'Hue shift', min: -360, max: 360, step: 1, def: 0, unit: '°' },
  { key: 'grain', label: 'Grain', min: 0, max: 1, step: 0.01, def: 0 },
] as const;

/** Colour tab: how colour flows between nodes, global grading, and palette tools. Palette tools act on the selected nodes, or on every node when none is selected. */
export default function NetColorPanel() {
  const { net, st, edit, ui } = useNetPanel();
  const [base, setBase] = useState('#3a86ff');
  const [source, setSource] = useState<'harmony' | 'random'>('harmony');
  const [kind, setKind] = useState<Harmony>('analogous');
  const [mood, setMood] = useState<Mood>('vivid');
  const [count, setCount] = useState(5);
  const [pattern, setPattern] = useState<FillPattern>('diagonal');
  const [seed, setSeed] = useState(3);
  const preview = useMemo(() => (source === 'random' ? randomPalette(seed, count, mood) : harmony(base, kind, count)), [source, seed, count, mood, base, kind]);
  const current = useMemo(() => (net ? netPalette(net) : []), [net]);
  if (!net) return null;

  const c = net.color;
  const set = <K extends keyof NetColor>(key: K, value: NetColor[K], coalesce?: string) => edit(n => ({ ...n, color: { ...n.color, [key]: value } }), coalesce);
  const keys = [...st.nodes].filter(k => net.nodes[k]);
  const scope = keys.length ? new Set(keys) : undefined;
  const scopeLabel = keys.length ? `${keys.length} selected node${keys.length > 1 ? 's' : ''}` : 'every node';
  const gradeChanged = GRADE_KEYS.some(g => c[g.key] !== DEFAULT_NET_COLOR[g.key]);

  return <>
    <Section title="Colour flow" hint="how colours travel between nodes">
      <Seg label="Blend in" value={c.space} options={SPACES} onChange={v => set('space', v)} testId="ns-color-space" />
      <p className="hint">{SPACE_HINT[c.space]}</p>
      {c.space === 'oklch' && <Pick label="Hue path" value={c.huePath} options={HUE_PATHS.map(h => ({ id: h, label: HUE_PATH_LABEL[h] }))} onChange={v => set('huePath', v)} testId="ns-color-huepath" />}
      <Num label="Smoothness" value={c.smooth} min={0} max={1} step={0.01} def={1} set={v => set('smooth', v, 'net-smooth')} testId="ns-color-smooth" />
      <Num label="Plateau at nodes" value={c.tension} min={0} max={1} step={0.01} def={0} set={v => set('tension', v, 'net-ctension')} testId="ns-color-tension" />
      <Num label="Spread" value={c.spread} min={0.25} max={2} step={0.01} def={1} set={v => set('spread', v, 'net-spread')} testId="ns-color-spread" />
      <Num label="Overshoot" value={c.overshoot} min={0} max={1} step={0.01} def={0} set={v => set('overshoot', v, 'net-overshoot')} testId="ns-color-overshoot" />
      <p className="hint">Smoothness 0 is a flat bilinear blend; 1 is bicubic and continuous across every edge. Plateau holds each node’s colour longer before it transitions. Spread widens or narrows how far each colour reaches. Overshoot lets transitions swing past the node colours (0 never leaves their range).</p>
    </Section>

    <Section title="Grade" hint="whole mesh">
      {GRADE_KEYS.map(g => <Num key={g.key} label={g.label} value={c[g.key]} min={g.min} max={g.max} step={g.step} def={g.def} unit={'unit' in g ? g.unit : undefined} set={v => set(g.key, v, `net-grade-${g.key}`)} testId={`ns-grade-${g.key}`} />)}
      <Switch label="Dither (smooth banding)" checked={c.dither} onChange={v => set('dither', v)} testId="ns-color-dither" />
      <Btn wide disabled={!gradeChanged} onClick={() => edit(n => ({ ...n, color: { ...n.color, brightness: 0, contrast: 1, saturation: 1, gamma: 1, hue: 0, grain: 0 } }))} testId="ns-grade-reset">Reset grade</Btn>
      <p className="hint">Grading is applied after the colour field is calculated, so node colours stay exactly as you set them. Regions and cells can add their own grade on top (Regions tab).</p>
    </Section>

    <Section title="Palette" hint={`acts on ${scopeLabel}`}>
      <div className="ns-swatches" role="group" aria-label="Colours in this mesh" data-testid="ns-current-palette">
        {current.map(col => <button key={col} type="button" className="ns-swatch" style={{ background: col }} title={`${col} — use as the base colour`} aria-label={`Use ${col} as the base colour`} onClick={() => setBase(col)} />)}
      </div>
      <Seg label="Create from" value={source} options={[{ id: 'harmony', label: 'Harmony' }, { id: 'random', label: 'Random' }]} onChange={setSource} testId="ns-pal-source" />
      {source === 'harmony'
        ? <>
          <ColorInput color={base} alpha={1} showAlpha={false} onChange={cc => setBase(cc)} label="Base colour" testId="ns-pal-base" />
          <Pick label="Harmony" value={kind} options={HARMONIES.map(h => ({ id: h, label: HARMONY_LABEL[h] }))} onChange={v => setKind(v)} testId="ns-pal-harmony" />
        </>
        : <Row>
          <Pick label="Mood" value={mood} options={MOODS.map(m => ({ id: m, label: m[0].toUpperCase() + m.slice(1) }))} onChange={v => setMood(v)} testId="ns-pal-mood" />
          <Btn onClick={() => setSeed(s => s + 1)} title="Another random palette" testId="ns-pal-shuffle">Shuffle</Btn>
        </Row>}
      <Seg label="Colours" value={count} options={[3, 4, 5, 6, 8].map(v => ({ id: v, label: String(v) }))} onChange={setCount} testId="ns-pal-count" />
      <div className="ns-swatches big" role="group" aria-label="New palette" data-testid="ns-new-palette">
        {preview.map((col, i) => <span key={`${col}${i}`} className="ns-swatch" style={{ background: col }} title={col} />)}
      </div>
      <Pick label="Pour over the grid" value={pattern} options={FILL_PATTERNS.map(p => ({ id: p, label: FILL_LABEL[p] }))} onChange={v => setPattern(v)} testId="ns-pal-pattern" />
      <Btn wide onClick={() => edit(n => fillNetWithPalette(n, preview, pattern, seed, scope))} testId="ns-pal-apply">Apply to {scopeLabel}</Btn>
      <p className="hint">Only colours change — node positions, handles and every other setting stay as they are. Locked nodes are skipped.</p>
    </Section>

    <Section title="Adjust colours" hint={`acts on ${scopeLabel}`} open={false}>
      <Row>
        <Btn onClick={() => edit(n => shiftNetColors(n, { hue: -30 }, scope))}>Hue −30°</Btn>
        <Btn onClick={() => edit(n => shiftNetColors(n, { hue: 30 }, scope))} testId="ns-shift-hue">Hue +30°</Btn>
      </Row>
      <Row>
        <Btn onClick={() => edit(n => shiftNetColors(n, { chroma: 0.8 }, scope))}>Less colourful</Btn>
        <Btn onClick={() => edit(n => shiftNetColors(n, { chroma: 1.25 }, scope))}>More colourful</Btn>
      </Row>
      <Row>
        <Btn onClick={() => edit(n => shiftNetColors(n, { lightness: -0.06 }, scope))}>Darker</Btn>
        <Btn onClick={() => edit(n => shiftNetColors(n, { lightness: 0.06 }, scope))}>Lighter</Btn>
      </Row>
      <Row>
        <Btn onClick={() => edit(n => reverseNetColors(n))} title="Reverses the colour order across the whole mesh" testId="ns-reverse">Reverse order</Btn>
        <Btn onClick={() => edit(n => invertNetColors(n))} title="Inverts every node colour" testId="ns-invert">Invert</Btn>
      </Row>
      {keys.length > 0 && <Btn wide onClick={() => ui.clearSelection()}>Clear selection (act on all nodes)</Btn>}
      <p className="hint">Hue, colourfulness and lightness are shifted in OKLCH, so a +30° turn looks like the same turn on every colour. Reverse and Invert always act on the whole mesh.</p>
    </Section>
  </>;
}
