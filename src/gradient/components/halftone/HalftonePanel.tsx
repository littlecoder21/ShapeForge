import { useEffect, useRef, useState } from 'react';
import { FileUp, ImageUp, Trash2, Upload } from 'lucide-react';
import { Seg } from '../../../shared/controls';
import { useStore } from '../../engine/store';
import { newHalftoneLayer, usesHalftone } from '../../halftone/bridge';
import { defaultDoc, normalizeDoc, PATTERN_TYPES } from '../../halftone/defaults';
import { docFromPreset, fromLegacyConfig, LEGACY_PAPER, presetById } from '../../halftone/presets';
import { visualConfig } from '../../engine/visualBuilders';
import { Empty, useStudio } from '../ui';
import { ColorSection, InteractionSection, MotionSection } from './ColorMotion';
import { AdvancedSection, LayersSection } from './LayersAdvanced';
import { FieldsSection, MappingSection } from './MappingFields';
import { RegionsSection } from './HybridRegions';
import { PatternSection, ShapeSection } from './PatternShape';
import { presetThumb, PresetsSection } from './Presets';
import { Group, Note, Pick, Tog, useHalftone, usePersisted, type HT } from './kit';
import { DensitySection, WarpSection } from './WarpDensity';
import { importSourceFile, readBackgroundFile } from '../../halftone/rasterLoader';
import { fileSourceSpec, isFileSource } from '../../halftone/sourceProc';
import { SourceSection } from './SourcePanel';
import './halftone.css';

/* ═══════════ Halftone Studio ═══════════
 * One panel for the whole halftone engine. It edits `layer.halftone` on the selected GradientLayer, so everything the app
 * already does with layers (undo, opacity, blend, effects, transform, masks, export) applies to a halftone too.
 */

type Tab = 'source' | 'presets' | 'pattern' | 'warp' | 'density' | 'regions' | 'shape' | 'mapping' | 'fields' | 'color' | 'layers' | 'motion' | 'interact' | 'advanced';
const TABS: { id: Tab; label: string }[] = [
  { id: 'source', label: 'Source' }, { id: 'presets', label: 'Presets' }, { id: 'pattern', label: 'Pattern' }, { id: 'warp', label: 'Warp' }, { id: 'density', label: 'Density' }, { id: 'regions', label: 'Regions' }, { id: 'shape', label: 'Shape' }, { id: 'mapping', label: 'Mapping' }, { id: 'fields', label: 'Fields' },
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
  /** a new halftone object built from the user's own picture or SVG: the classic screen is the starting look, every preset can replace it later */
  const imageInput = useRef<HTMLInputElement>(null), svgInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fromFile = async (f?: File) => {
    if (!f) return;
    setBusy(true); setError('');
    try {
      const r = await importSourceFile(f);
      const name = f.name.replace(/\.[^.]+$/, '').slice(0, 40) || (r.kind === 'svg' ? 'SVG' : 'Image');
      const start = presetById('classic-black');
      const doc = start ? docFromPreset(start) : defaultDoc();
      const first = doc.layers[0];
      first.name = `${name} halftone`;
      first.mapping = { ...first.mapping, source: fileSourceSpec(first.mapping.source, r) };
      const layer = newHalftoneLayer(doc, `${name} halftone`);
      store.update(project => ({ ...project, layers: [layer, ...project.layers] }));
      store.select(layer.id);
      announce(`Added ${layer.name}`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read that file'); }
    finally { setBusy(false); }
  };
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = setTimeout(() => setReady(true), 0); return () => clearTimeout(t); }, []);
  return <div className="ht-launch" data-testid="ht-launcher">
    <h3>Halftone Studio</h3>
    <p>Build print-style halftones: {PATTERN_TYPES.length} dot patterns, a warp stack, density zones you can paint, hybrid pattern blends, regions, morphing shapes, multi-ink CMYK with misregistration, fields, modulation and animation. Start from your own picture or SVG, or from a generated source. A halftone is an ordinary layer, so opacity, blend modes, effects and exports all work with it.</p>
    <div className="ht-quick">
      {ready && QUICK.map(id => { const p = presetById(id); return p ? <button type="button" key={id} className="ht-quick-tile" onClick={() => create(id)}><img src={presetThumb(p)} alt="" width={168} height={112} /><span>{p.name}</span></button> : null; })}
    </div>
    <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/*" hidden data-testid="ht-launch-image-input" onChange={e => { void fromFile(e.target.files?.[0]); e.target.value = ''; }} />
    <input ref={svgInput} type="file" accept="image/svg+xml,.svg" hidden data-testid="ht-launch-svg-input" onChange={e => { void fromFile(e.target.files?.[0]); e.target.value = ''; }} />
    <div className="btn-row">
      <button type="button" className="btn primary" disabled={busy} onClick={() => imageInput.current?.click()} data-testid="ht-create-image"><ImageUp />{busy ? 'Reading file…' : 'Halftone an image'}</button>
      <button type="button" className="btn primary" disabled={busy} onClick={() => svgInput.current?.click()} data-testid="ht-create-svg"><FileUp />Halftone an SVG</button>
    </div>
    {error && <Note tone="warn">{error}</Note>}
    <div className="btn-row">
      <button type="button" className="btn" onClick={() => create()} data-testid="ht-create">New generated halftone</button>
      <button type="button" className="btn" onClick={fromOld}>From the old Halftone builder</button>
    </div>
    <Note>Pictures and SVG files are processed without ever changing the original, and every preset, pattern, shape, warp, field, ink and animation works with both. Select a halftone layer in the Layers tab to edit it here at any time.</Note>
  </div>;
}

function ImageBackground({ ht }: { ht: HT }) {
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const update = (imageData: string) => ht.editDoc(d => ({ ...d, paper: { ...d.paper, imageData } }), 'ht:paper:image');
  const upload = async (file?: File) => {
    if (!file) return;
    try { setError(''); update(await readBackgroundFile(file)); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not read that image'); }
  };
  const imageData = ht.doc.paper.imageData ?? '';
  return <Group title="Image background" hint="behind the dots">
    <input ref={file} type="file" accept="image/*,.svg" hidden data-testid="ht-background-image-input" onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
    <button type="button" className="btn small" onClick={() => file.current?.click()}>
      <Upload />{imageData ? 'Replace background image' : 'Choose background image'}
    </button>
    {imageData && <>
      <img className="ht-preview-img" src={imageData} alt="Halftone image background preview" />
      <Pick label="Image fit" value={ht.doc.paper.imageFit ?? 'cover'} options={[
        { id: 'cover', label: 'Cover' }, { id: 'contain', label: 'Contain' }, { id: 'stretch', label: 'Stretch' },
      ]} onChange={imageFit => ht.editDoc(d => ({ ...d, paper: { ...d.paper, imageFit } }), 'ht:paper:image-fit')} />
      <button type="button" className="btn small" onClick={() => update('')}><Trash2 />Remove background image</button>
    </>}
    {error && <Note tone="warn">{error}</Note>}
    <Note>The image sits behind the halftone dots. Transparent image areas reveal the paper colour; transparent-paper mode keeps those areas transparent.</Note>
  </Group>;
}

function Studio({ ht }: { ht: HT }) {
  const [mode, setMode] = usePersisted<'basic' | 'advanced'>('shapeforge.halftone.mode', 'basic');
  const [tab, setTab] = useState<Tab>(() => (isFileSource(ht.sub.mapping.source) ? 'source' : 'pattern'));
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
      case 'source': return <SourceSection ht={ht} advanced={adv} />;
      case 'presets': return <PresetsSection ht={ht} />;
      case 'pattern': return <PatternSection ht={ht} adv={adv} />;
      case 'warp': return <WarpSection ht={ht} />;
      case 'density': return <DensitySection ht={ht} />;
      case 'regions': return <RegionsSection ht={ht} />;
      case 'shape': return <ShapeSection ht={ht} adv={adv} />;
      case 'mapping': return <MappingSection ht={ht} adv={adv} openSource={() => setTab('source')} />;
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
    <ImageBackground ht={ht} />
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
