import { useState } from 'react';
import { Section, Seg, ValueControl } from '../../shared/controls';
import { applyBuilderLayers } from '../engine/builderLayers';
import { useStore } from '../engine/store';
import { MESH_PATTERNS, generateMesh, type MeshPattern } from '../engine/mesh';
import { newLayer } from '../engine/model';
import { FLUID_MESH_PRESETS, meshBoundaryKey, normalizeMeshField } from '../engine/meshFieldSettings';
import { ColorInput, useStudio } from './ui';

const PALETTES: [string, string[]][] = [
  ['Candy', ['#ff7ad9', '#7c5cff', '#22d3ee', '#fbbf24']], ['Aurora', ['#34f5a1', '#22d3ee', '#a78bfa', '#0ea5e9']], ['Sunset', ['#ff6b6b', '#ffb36b', '#c084fc', '#f472b6']],
  ['Ocean', ['#0ea5e9', '#22d3ee', '#6366f1', '#14b8a6']], ['Peach', ['#ffd1ba', '#ffb4a2', '#e5989b', '#b5838d']], ['Neon', ['#ff2fd1', '#2fe9ff', '#7c3aed', '#a3e635']],
];

/** Quick-start: palette + point count + layout → a new mesh layer with movable points. */
export default function MeshBuilder() {
  const { store, announce } = useStudio();
  const [pal, setPal] = useState(0), [count, setCount] = useState(5), [pattern, setPattern] = useState<MeshPattern>('scatter'), [seed, setSeed] = useState(11), [base, setBase] = useState('#0b1020'), [presetId, setPresetId] = useState('');
  const create = (mode: 'add' | 'update') => {
    const preset = FLUID_MESH_PRESETS.find(item => item.id === presetId);
    const presetPattern = MESH_PATTERNS.find(item => item.id === preset?.layout)?.id;
    const mesh = generateMesh(preset?.colors ?? PALETTES[pal][1], preset?.count ?? count, presetPattern ?? pattern, seed, preset?.base ?? base, preset?.pointSize ?? 54);
    if (preset) {
      mesh.points = mesh.points.map(point => ({ ...point, ...preset.point }));
      const softStyle = preset.id === 'soft-sculpted' || preset.id === 'atmospheric-fluid';
      const crispStyle = preset.id === 'molten-flow';
      const boundaryOverrides = Object.fromEntries(mesh.points.slice(0, -1).map((point, index) => {
        const other = mesh.points[index + 1];
        const wide = softStyle || (!crispStyle && index % 2 === 0);
        return [meshBoundaryKey(point.id, other.id), {
          width: wide ? (softStyle ? 2.4 : 1.8) : 0.48,
          softness: wide ? 0.82 : 0.62,
          contrast: wide ? 0.82 : 1.55,
          falloff: wide ? 'smootherstep' : 'power',
          deformation: preset.field.warp ?? 0,
        }];
      }));
      mesh.field = normalizeMeshField({ ...mesh.field, ...preset.field, enabled: true, boundaryOverrides });
    }
    const layer = newLayer('mesh', { name: preset?.label ?? 'Mesh', mesh, space: 'oklab' });
    if (applyBuilderLayers(store, 'mesh', [layer], mode)) announce(mode === 'update' ? 'Mesh layer updated — drag its points on the canvas' : 'Mesh layer added — drag its points on the canvas');
  };
  const selectedLayer = useStore(store, state => state.project.layers.find(layer => layer.id === state.layerId));
  const canUpdate = selectedLayer?.builderSource === 'mesh' && !!selectedLayer.builderGroup;
  return <div data-testid="mesh-builder">
    <Section title="Palette">
      <label className="nf"><span className="nf-label">Fluid style</span><select className="generate-select" value={presetId} onChange={event => {
        const preset = FLUID_MESH_PRESETS.find(item => item.id === event.target.value);
        setPresetId(event.target.value);
        if (preset) {
          setCount(preset.count);
          setPattern((MESH_PATTERNS.find(item => item.id === preset.layout)?.id ?? 'scatter') as MeshPattern);
          setBase(preset.base);
        }
      }} data-testid="meshgen-fluid-preset">
        <option value="">Custom</option>{FLUID_MESH_PRESETS.map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
      </select></label>
      <div className="gs-palettes">{PALETTES.map(([n, c], i) => <button key={n} type="button" className={`gs-pal ${pal === i ? 'on' : ''}`} onClick={() => { setPal(i); setPresetId(''); }} data-testid={`meshgen-pal-${n.toLowerCase()}`}><span>{c.map(x => <i key={x} style={{ background: x }} />)}</span>{n}</button>)}</div>
      <div className="field-label">Base colour</div><ColorInput color={base} alpha={1} showAlpha={false} onChange={color => { setBase(color); setPresetId(''); }} label="Mesh base" />
    </Section>
    <Section title="Points">
      <ValueControl label="Points" value={count} min={2} max={12} def={5} onChange={value => { setCount(value); setPresetId(''); }} testId="meshgen-count" />
      <Seg value={pattern} label="Layout" options={MESH_PATTERNS.map(p => ({ id: p.id, label: p.label }))} onChange={value => { setPattern(value); setPresetId(''); }} />
      <ValueControl label="Seed" value={seed} min={1} max={999} def={11} onChange={setSeed} />
    </Section>
    <div className="gs-btnrow">
      <button type="button" className="btn primary" onClick={() => create('add')} data-testid="meshgen-create">Create mesh layer</button>
      <button type="button" className="btn" disabled={!canUpdate} onClick={() => create('update')} data-testid="meshgen-update">Update selected</button>
    </div>
    <p className="hint">Fluid styles create editable point layouts with the Smooth Mesh Field renderer enabled. Every point remains draggable and customizable.</p>
  </div>;
}
