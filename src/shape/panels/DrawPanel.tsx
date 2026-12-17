import { useMemo } from 'react';
import { Sparkles } from 'lucide-react';
import { outlineRings, type ShapeModel } from '../../lib/shape/geometry';
import { DEFAULT_SETTINGS, type EditorSettings } from '../../lib/shape/settings';
import { Section, Seg, Switch, ValueControl } from '../../shared/controls';
import { analyzeStroke, roundPoints, type Perfected } from '../draw/recognize';

const SWATCHES = ['#9bf0d0', '#ffffff', '#ff6b8a', '#ffb454', '#ffe066', '#7cc4ff', '#b794ff', '#111418'];

type Props = {
  shape: ShapeModel;
  settings: EditorSettings;
  setSettings: (patch: Partial<EditorSettings>) => void;
  onCommit: (shape: ShapeModel) => void;
  onUseDraw: () => void;
  announce: (message: string) => void;
};

/** Offers every clean version of an existing outline (the same engine that cleans up a fresh stroke). */
function perfectOptionsOf(shape: ShapeModel): { options: Perfected[]; guess: string | null } {
  if (shape.text || shape.derived || shape.kind === 'polygon' && shape.closed && shape.points.length > 8) return { options: [], guess: null };
  const ring = outlineRings(shape, 14)[0];
  if (!ring || ring.length < 3) return { options: [], guess: null };
  const path = shape.closed ? [...ring, ring[0]] : ring;
  const analysis = analyzeStroke(path);
  return analysis ? { options: analysis.options, guess: analysis.guess } : { options: [], guess: null };
}

export default function DrawPanel({ shape, settings, setSettings, onCommit, onUseDraw, announce }: Props) {
  const { options, guess } = useMemo(() => perfectOptionsOf(shape), [shape.points, shape.extra, shape.closed, shape.kind, shape.text, shape.derived]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = (option: Perfected) => {
    onCommit({ ...shape, kind: 'path', extra: undefined, points: roundPoints(option.points), closed: option.closed, wave: undefined, name: option.kind === 'smooth' ? shape.name : option.label });
    announce(option.kind === 'smooth' ? 'Smoothed' : `${option.label} applied`);
  };
  return <div className="draw-panel">
    <h2 className="properties-title">Draw</h2>
    <button type="button" className="btn primary" style={{ width: '100%', justifyContent: 'center' }} onClick={onUseDraw} data-testid="draw-use-tool">Draw on the artboard</button>
    <p className="hint">Draw with a finger or pen. Hold still at the end of a line and it snaps to a perfect shape, or tap a suggestion afterwards. Drawings stay on the page next to your text and shapes.</p>

    <Section title="Brush">
      <div className="field-label">Colour</div>
      <div className="swatch-row" role="group" aria-label="Brush colour">
        {SWATCHES.map(color => <button key={color} type="button" className={`swatch ${settings.drawColor.toLowerCase() === color ? 'active' : ''}`} style={{ background: color }} aria-label={`Colour ${color}`} onClick={() => setSettings({ drawColor: color })} />)}
        <input type="color" aria-label="Custom brush colour" value={/^#[\da-f]{6}$/i.test(settings.drawColor) ? settings.drawColor : '#9bf0d0'} onChange={event => setSettings({ drawColor: event.target.value })} data-testid="draw-color" />
      </div>
      <ValueControl label="Width" value={settings.drawWidth} min={1} max={60} step={0.5} def={DEFAULT_SETTINGS.drawWidth} unit="px" onChange={value => setSettings({ drawWidth: value })} testId="draw-width" />
      <ValueControl label="Steadiness" value={Math.round(settings.drawSmooth * 100)} min={0} max={90} def={Math.round(DEFAULT_SETTINGS.drawSmooth * 100)} unit="%" onChange={value => setSettings({ drawSmooth: value / 100 })} testId="draw-smooth" />
      <Switch label="Fill closed drawings" checked={settings.drawFill} onChange={value => setSettings({ drawFill: value })} testId="draw-fill" />
    </Section>

    <Section title="Auto-perfect" hint={settings.drawAuto}>
      <Seg value={settings.drawAuto} label="When you lift the pen" options={[{ id: 'suggest', label: 'Suggest' }, { id: 'auto', label: 'Always perfect' }, { id: 'off', label: 'Off' }]} onChange={value => setSettings({ drawAuto: value })} testId="draw-auto" />
      <Switch label="Hold still to snap" checked={settings.drawHold} onChange={value => setSettings({ drawHold: value })} testId="draw-hold" />
      <p className="hint">Suggest keeps your line as drawn and shows a one-tap bar: perfect circle, straight line, half circle, ellipse, rectangle, triangle, clean curve.</p>
    </Section>

    <Section title="Perfect this shape" hint={options.length ? guess ? `looks like ${guess}` : 'cleanup' : 'n/a'}>
      {!options.length && <p className="hint">Select a hand-drawn line or outline to clean it up with one tap.</p>}
      {!!options.length && <div className="animation-presets">
        {options.map(option => <button key={option.kind} type="button" className={`btn ${option.kind === guess ? 'primary' : ''}`} onClick={() => apply(option)} data-testid={`perfect-shape-${option.kind}`}>{option.kind === guess && <Sparkles />}{option.kind === 'smooth' ? 'Smooth' : option.label}</button>)}
      </div>}
    </Section>
  </div>;
}
