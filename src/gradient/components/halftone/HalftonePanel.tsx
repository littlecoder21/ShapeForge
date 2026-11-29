import { useEffect, useState } from 'react';
import { Seg } from '../../../shared/controls';
import { useStore } from '../../engine/store';
import { newHalftoneLayer, usesHalftone } from '../../halftone/bridge';
import { defaultDoc, normalizeDoc } from '../../halftone/defaults';
import { docFromPreset, fromLegacyConfig, LEGACY_PAPER, presetById } from '../../halftone/presets';
import { visualConfig } from '../../engine/visualBuilders';
import { Empty, useStudio } from '../ui';
import { ColorSection, InteractionSection, MotionSection } from './ColorMotion';
import { AdvancedSection, LayersSection } from './LayersAdvanced';
import { FieldsSection, MappingSection } from './MappingFields';
import { PatternSection, ShapeSection } from './PatternShape';
import { presetThumb, PresetsSection } from './Presets';
import { Group, Note, Pick, Tog, useHalftone, usePersisted, type HT } from './kit';
import './halftone.css';

/* ═══════════ Halftone Studio ═══════════
 * One panel for the whole halftone engine. It edits `layer.halftone` on the selected GradientLayer, so everything the app
 * already does with layers (undo, opacity, blend, effects, transform, masks, export) applies to a halftone too.
 */

type Tab = 'presets' | 'pattern' | 'shape' | 'mapping' | 'fields' | 'color' | 'layers' | 'motion' | 'interact' | 'advanced';
const TABS: { id: Tab; label: string }[] = [
  { id: 'presets', label: 'Presets' }, { id: 'pattern', label: 'Pattern' }, { id: 'shape', label: 'Shape' }, { id: 'mapping', label: 'Mapping' }, { id: 'fields', label: 'Fields' },
  { id: 'color', label: 'Color' }, { id: 'layers', label: 'Layers' }, { id: 'motion', label: 'Motion' }, { id: 'interact', label: 'Interact' }, { id: 'advanced', label: 'Advanced' },
];
const QUICK = ['classic-black', 'cmyk-poster', 'white-on-black', 'stochastic-stipple', 'cmyk-mandala', 'riso-duotone'];

function Launcher() {
  const { store, announce } = useStudio();
  const create = (presetId?: string) => {
    const p = presetId ? presetById(presetId) : undefined;
    const layer = newHalftoneLayer(p ? docFromPreset(p) : defaultDoc(), p?.name ?? 'Halftone');
    store.update(project => ({ ...project, layers: [layer, ...project.layers] }));
    store.select(layer.id);
    announce(`Added ${layer.name}`);
  };
  const fromOld = () => {
    const cfg = visualConfig('halftone') as unknown as Record<string, unknown>;
    const doc = normalizeDoc({ layers: [fromLegacyConfig(cfg)], paper: { enabled: true, color: LEGACY_PAPER(cfg) } });
    const layer = newHalftoneLayer(doc, 'Halftone');
    store.update(project => ({ ...project, layers: [layer, ...project.layers] }));
    store.select(layer.id);
    announce('Added a Halftone Studio layer from the old builder settings');
  };
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = setTimeout(() => setReady(true), 0); return () => clearTimeout(t); }, []);
  return <div className="ht-launch" data-testid="ht-launcher">
    <h3>Halftone Studio</h3>
    <p>Build print-style halftones: 38 dot patterns, morphing shapes, multi-ink CMYK with misregistration, fields, modulation and animation. A halftone is an ordinary layer, so opacity, blend modes, effects and exports all work with it.</p>
    <div className="ht-quick">
      {ready && QUICK.map(id => { const p = presetById(id); return p ? <button type="button" key={id} className="ht-quick-tile" onClick={() => create(id)}><img src={presetThumb(p)} alt="" width={168} height={112} /><span>{p.name}</span></button> : null; })}
    </div>
    <div className="btn-row">
      <button type="button" className="btn primary" onClick={() => create()} data-testid="ht-create">New halftone layer</button>
      <button type="button" className="btn" onClick={fromOld}>From the old Halftone builder</button>
    </div>
    <Note>Select a halftone layer in the Layers tab to edit it here at any time.</Note>
  </div>;
}

function Studio({ ht }: { ht: HT }) {
  const [mode, setMode] = usePersisted<'basic' | 'advanced'>('shapeforge.halftone.mode', 'basic');
  const [tab, setTab] = useState<Tab>('pattern');
  const { store } = useStudio();
  const adv = mode === 'advanced';
  const { doc, sub, editDoc, project } = ht;
  const meshLayers = project.layers.filter(l => l.id !== ht.layerId && l.type === 'mesh' && !l.text && l.mesh.points.length > 0);
  const backdrop = meshLayers.find(l => l.id === doc.sourceLayerId);
  const putBackdropBehind = () => {
    if (!backdrop) return;
    const layerId = ht.layerId, sourceId = backdrop.id;
    store.update(p => {
      const sourceIndex = p.layers.findIndex(l => l.id === sourceId), htIndex = p.layers.findIndex(l => l.id === layerId);
      if (sourceIndex < 0 || htIndex < 0) return p;
      const layers = [...p.layers], [sourceLayer] = layers.splice(sourceIndex, 1);
      const newHalftoneIndex = layers.findIndex(l => l.id === layerId);
      layers.splice(newHalftoneIndex + 1, 0, { ...sourceLayer, visible: true });
      return { ...p, layers: layers.map(l => l.id === layerId && l.halftone ? { ...l, halftone: { ...l.halftone, paper: { ...l.halftone.paper, enabled: false } } } : l) };
    });
  };
  const body = (() => {
    switch (tab) {
      case 'presets': return <PresetsSection ht={ht} />;
      case 'pattern': return <PatternSection ht={ht} adv={adv} />;
      case 'shape': return <ShapeSection ht={ht} adv={adv} />;
      case 'mapping': return <MappingSection ht={ht} adv={adv} />;
      case 'fields': return <FieldsSection ht={ht} adv={adv} />;
      case 'color': return <ColorSection ht={ht} adv={adv} />;
      case 'layers': return <LayersSection ht={ht} />;
      case 'motion': return <MotionSection ht={ht} adv={adv} />;
      case 'interact': return <InteractionSection ht={ht} />;
      default: return <AdvancedSection ht={ht} />;
    }
  })();
  return <div className="ht" data-testid="halftone-panel">
    <div className="ht-top">
      <Seg value={mode} onChange={setMode} label="Complexity" options={[{ id: 'basic', label: 'Basic' }, { id: 'advanced', label: 'Advanced' }]} testId="ht-mode" />
      {doc.layers.length > 1 && <select className="generate-select ht-layer-select" value={sub.id} aria-label="Halftone layer being edited" onChange={e => editDoc(d => ({ ...d, selected: e.target.value }))}>
        {[...doc.layers].reverse().map(l => <option key={l.id} value={l.id}>{l.name}{l.locked ? ' 🔒' : ''}{!l.visible ? ' (hidden)' : ''}</option>)}
      </select>}
    </div>
    <Group title="Layer collaboration">
      <Pick label="Use mesh layer colours on dots" value={doc.sourceLayerId ?? ''} options={[
        { id: '', label: 'Halftone source / ink colours' },
        ...meshLayers.map(l => ({ id: l.id, label: l.name })),
      ]} onChange={sourceLayerId => editDoc(d => ({ ...d, sourceLayerId: sourceLayerId || undefined }))} />
      {meshLayers.length === 0 && <Note>Add a mesh layer with colour points to sample it here.</Note>}
      {doc.sourceLayerId && !backdrop && <Note tone="warn">The linked mesh layer is missing. Choose another source or clear this link.</Note>}
      {backdrop && <button type="button" className="btn small" onClick={putBackdropBehind}>Use “{backdrop.name}” as transparent backdrop</button>}
      <Tog label="Transparent background" checked={!doc.paper.enabled} onChange={transparent => editDoc(d => ({ ...d, paper: { ...d.paper, enabled: !transparent } }))} />
      <Note>Transparent paper reveals layers underneath. The mesh selection also samples that layer’s colours for the halftone dots.</Note>
    </Group>
    <div className="ht-tabs" role="tablist" aria-label="Halftone sections">
      {TABS.map(t => <button key={t.id} type="button" role="tab" id={`ht-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="ht-body" className={`ht-tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)} data-testid={`ht-tab-${t.id}`}>{t.label}</button>)}
    </div>
    {sub.locked && tab !== 'layers' && <Note tone="warn">“{sub.name}” is locked. Unlock it in the Layers section to edit.</Note>}
    <fieldset className="ht-fieldset" disabled={sub.locked && tab !== 'layers'} id="ht-body" role="tabpanel" aria-labelledby={`ht-tab-${tab}`}>{body}</fieldset>
  </div>;
}

export default function HalftonePanel({ layerId }: { layerId: string | null }) {
  const { store } = useStudio();
  const layer = useStore(store, s => s.project.layers.find(l => l.id === layerId) ?? null);
  const ht = useHalftone(layer && usesHalftone(layer) ? layer.id : '');
  if (!layer || !usesHalftone(layer)) return <Launcher />;
  if (!ht) return <Empty>This layer has no halftone.</Empty>;
  return <Studio ht={ht} />;
}
