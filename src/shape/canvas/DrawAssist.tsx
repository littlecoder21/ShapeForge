import { Sparkles, X } from 'lucide-react';
import type { PerfectKind, Perfected } from '../draw/recognize';

type Props = {
  options: Perfected[];
  chosen: PerfectKind;
  guess: PerfectKind | null;
  onPick: (option: Perfected) => void;
  onDismiss: () => void;
};

/** Floating one-tap clean-up bar shown right after a stroke: tap "Perfect circle" / "Straight line" … or go back to freehand. */
export default function DrawAssist({ options, chosen, guess, onPick, onDismiss }: Props) {
  const freehand = options.find(option => option.kind === 'smooth');
  const shapes = options.filter(option => option.kind !== 'smooth');
  const ordered = [...shapes, ...(freehand ? [freehand] : [])];
  return <div className="draw-assist" role="toolbar" aria-label="Clean up the stroke" onPointerDown={e => e.stopPropagation()} data-testid="draw-assist">
    <span className="da-title"><Sparkles aria-hidden="true" />{guess ? 'Looks like' : 'Clean up'}</span>
    <div className="da-chips">
      {ordered.map(option => {
        const label = option.kind === 'smooth' ? 'Freehand' : option.label;
        return <button key={option.kind} type="button" className={`da-chip${option.kind === chosen ? ' on' : ''}${option.kind === guess && option.kind !== chosen ? ' guess' : ''}`} aria-pressed={option.kind === chosen}
          onClick={() => onPick(option)} data-testid={`perfect-${option.kind}`}>{label}</button>;
      })}
    </div>
    <button type="button" className="da-x" onClick={onDismiss} aria-label="Dismiss" data-testid="draw-assist-close"><X /></button>
  </div>;
}
