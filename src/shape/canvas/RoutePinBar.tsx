/* Floating controls for the selected numbered point, drawn in the artboard (SVG) so they follow the point while panning and zooming. */

type Action = 'earlier' | 'later' | 'lift' | 'delete';

const ITEMS: { action: Action; label: string; icon: string }[] = [
  { action: 'earlier', label: 'Earlier in the order', icon: 'M3 -5 L-3 0 L3 5' },
  { action: 'later', label: 'Later in the order', icon: 'M-3 -5 L3 0 L-3 5' },
  { action: 'lift', label: 'Lift the pen before this point', icon: 'M0 5 V-4 M-4 0 L0 -4 L4 0' },
  { action: 'delete', label: 'Delete this point', icon: 'M-4 -4 L4 4 M4 -4 L-4 4' },
];

export default function RoutePinBar({ index, count, lift, below, onAction }: { index: number; count: number; lift: boolean; below: boolean; onAction: (action: Action) => void }) {
  const disabled = (action: Action) => (action === 'earlier' && index === 0) || (action === 'later' && index === count - 1) || (action === 'delete' && count <= 2);
  return <g className="rt-bar" transform={`translate(0 ${below ? 34 : -34})`} role="toolbar" aria-label={`Point ${index + 1}`}>
    {ITEMS.map((item, i) => {
      const off = disabled(item.action);
      return <g key={item.action} className={`rt-act${off ? ' off' : ''}${item.action === 'lift' && lift ? ' on' : ''}`} transform={`translate(${(i - 1.5) * 28} 0)`} role="button" aria-label={item.label} aria-disabled={off}
        pointerEvents={off ? 'none' : 'all'} onPointerDown={event => event.stopPropagation()} onClick={() => onAction(item.action)} data-testid={`route-act-${item.action}`}>
        <title>{item.label}</title>
        <circle r={12} />
        <path d={item.icon} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </g>;
    })}
  </g>;
}
