import { Section } from '../../../shared/controls';
import { useStore } from '../../engine/store';
import { useStudio } from '../studioContext';
import { Empty } from '../ui';
import { useMaybeNetUi } from './netUi';

/** What the Gradient tab shows for a grid mesh layer: the mesh is edited in the grid editor, so this just explains and links there. */
export default function NetLayerPanel({ layerId }: { layerId: string }) {
  const { store } = useStudio();
  const layer = useStore(store, s => s.project.layers.find(l => l.id === layerId) ?? null);
  const ui = useMaybeNetUi();
  if (!layer?.net) return <Empty>This layer has no grid mesh.</Empty>;
  const n = layer.net;
  return <div className="gs-gradient" data-testid="gradient-panel">
    <Section title="Grid mesh" hint={`${n.rows.length} × ${n.cols.length} nodes`}>
      <p className="hint">This layer is a structured grid mesh — a connected net of nodes with curved Bézier handles. Move nodes, bend edges, change colours, add regions and deformations in the grid editor. Blend, opacity, transform, effects and texture work on it like on any other layer.</p>
      <button type="button" className="btn primary ns-wide" onClick={() => ui?.set({ grid: true })} disabled={!ui} data-testid="open-grid-editor">Open the grid editor</button>
      <p className="hint">{n.regions.length} region{n.regions.length === 1 ? '' : 's'} · {n.deform.length} deformation{n.deform.length === 1 ? '' : 's'} · colours blend in {n.color.space === 'srgb' ? 'sRGB' : n.color.space === 'linear' ? 'linear light' : n.color.space === 'oklab' ? 'OKLab' : 'OKLCH'}</p>
    </Section>
  </div>;
}
