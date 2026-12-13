import { useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Copy, Download, Eye, EyeOff, Lock, Plus, RotateCcw, Shuffle, Trash2, Unlock, Upload } from 'lucide-react';
import { Seg } from '../../../shared/controls';
import { clone, cloneLayerWithFreshIds, defaultLayer } from '../../halftone/defaults';
import { generateDoc } from '../../halftone/generate';
import { carrySubject, exportDocJson, exportLayerJson, importHalftoneJson, randomizeLayer } from '../../halftone/presets';
import { describeExport } from '../../halftone/exportReport';
import { PATTERN_INFO } from '../../halftone/patterns';
import { HALFTONE_CSS_ELEMENT_LIMIT, HALFTONE_SVG_ELEMENT_LIMIT, halftonePng, halftoneSvgFile } from '../../halftone/bridge';
import { rasterizeMeshLayer } from '../../engine/meshField';
import { EXPORT_PROFILES, HT_BLENDS, type HalftoneLayer } from '../../halftone/types';
import { AddSourceObject } from './SourcePanel';
import { Group, Note, Num, Pick, TextField, Tog, download, opts, type HT } from './kit';

/* ═══════════ Layers section ═══════════ */

let clipboard: HalftoneLayer | null = null;   // "copy settings" survives switching layers and projects within the session
/** pasting settings or resetting changes the LOOK of a layer; the picture or SVG it is built from stays (see carrySubject) */
const KEEP = (from: HalftoneLayer, to: HalftoneLayer): HalftoneLayer => carrySubject({ ...clone(from), id: to.id, name: to.name, visible: to.visible, locked: to.locked, solo: to.solo, group: to.group }, to);
const sourceTag = (l: HalftoneLayer) => (l.mapping.source.kind === 'image' ? 'Image' : l.mapping.source.kind === 'svg' ? 'SVG' : 'Generated');
let seedCounter = Date.now() % 100000;

export function LayersSection({ ht }: { ht: HT }) {
  const { doc, sub, editDoc, editSub, announce } = ht, layers = doc.layers;
  const [hasClip, setHasClip] = useState(!!clipboard);
  const idx = layers.findIndex(l => l.id === sub.id);
  const at = (id: string, p: Partial<HalftoneLayer>) => editDoc(d => ({ ...d, layers: d.layers.map(l => (l.id === id ? { ...l, ...p } : l)) }));
  const select = (id: string) => editDoc(d => ({ ...d, selected: id }));
  const groups = [...new Set(layers.map(l => l.group).filter(Boolean))];
  const move = (d: -1 | 1) => editDoc(doc0 => { const a = [...doc0.layers], i = a.findIndex(l => l.id === doc0.selected), j = i + d; if (i < 0 || j < 0 || j >= a.length) return doc0; [a[i], a[j]] = [a[j], a[i]]; return { ...doc0, layers: a }; });
  const duplicate = () => editDoc(d => { const i = d.layers.findIndex(l => l.id === d.selected), copy = cloneLayerWithFreshIds(d.layers[i]); copy.name = `${d.layers[i].name} copy`; copy.locked = false; return d.layers.length >= 24 ? d : { ...d, layers: [...d.layers.slice(0, i + 1), copy, ...d.layers.slice(i + 1)], selected: copy.id }; });
  const remove = () => editDoc(d => { if (d.layers.length <= 1) return d; const i = d.layers.findIndex(l => l.id === d.selected), a = d.layers.filter(l => l.id !== d.selected); return { ...d, layers: a, selected: a[Math.min(i, a.length - 1)].id }; });
  const add = () => editDoc(d => { if (d.layers.length >= 24) return d; const l = defaultLayer({ name: `Halftone ${d.layers.length + 1}`, seed: (seedCounter += 17) % 99999 }); return { ...d, layers: [...d.layers, l], selected: l.id }; });
  const soloActive = layers.some(l => l.solo);

  return <div className="ht-sec" data-testid="ht-layers">
    <div className="ht-list" role="list" aria-label="Halftone layers">
      {[...layers].reverse().map(l => <div key={l.id} role="listitem" className={`ht-lrow ${l.id === sub.id ? 'sel' : ''} ${!l.visible || (soloActive && !l.solo) ? 'dim' : ''}`}>
        <button type="button" className="ht-lname" onClick={() => select(l.id)} aria-pressed={l.id === sub.id}>
          <b>{l.name}</b><small><span className={`ht-badge ${l.mapping.source.kind === 'image' || l.mapping.source.kind === 'svg' ? 'file' : ''}`}>{sourceTag(l)}</span> · {l.group ? `${l.group} · ` : ''}{PATTERN_INFO[l.pattern.type].label}</small>
        </button>
        <button type="button" className={`ht-ic ${l.solo ? 'on' : ''}`} onClick={() => at(l.id, { solo: !l.solo })} aria-pressed={l.solo} aria-label={`Solo ${l.name}`} title="Solo">S</button>
        <button type="button" className="ht-ic" onClick={() => at(l.id, { visible: !l.visible })} aria-pressed={l.visible} aria-label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`}>{l.visible ? <Eye /> : <EyeOff />}</button>
        <button type="button" className="ht-ic" onClick={() => at(l.id, { locked: !l.locked })} aria-pressed={l.locked} aria-label={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`}>{l.locked ? <Lock /> : <Unlock />}</button>
      </div>)}
    </div>

    <div className="btn-row">
      <button type="button" className="btn small" onClick={add} disabled={layers.length >= 24}><Plus />Add</button>
      <button type="button" className="btn small" onClick={duplicate} disabled={layers.length >= 24}><Copy />Duplicate</button>
      <button type="button" className="btn small" onClick={() => move(1)} disabled={idx >= layers.length - 1} aria-label="Move layer up"><ChevronUp />Up</button>
      <button type="button" className="btn small" onClick={() => move(-1)} disabled={idx <= 0} aria-label="Move layer down"><ChevronDown />Down</button>
      <button type="button" className="btn small danger" onClick={remove} disabled={layers.length <= 1}><Trash2 />Delete</button>
    </div>
    <div className="btn-row"><AddSourceObject ht={ht} label="Add image / SVG object" /></div>

    <Group title="Selected layer">
      <TextField label="Name" value={sub.name} onCommit={name => editSub(s => ({ ...s, name: name.trim() || s.name }))} />
      <TextField label="Group" value={sub.group} placeholder="e.g. Background dots" onCommit={group => editSub(s => ({ ...s, group: group.trim() }))} />
      <Num label="Opacity" value={sub.opacity} min={0} max={1} step={0.01} def={1} onChange={opacity => editSub(s => ({ ...s, opacity }), 'ht:layer:opacity')} />
      <Pick label="Blend mode" value={sub.blend} options={opts(HT_BLENDS)} onChange={blend => editSub(s => ({ ...s, blend }))} />
      <Num label="Layer seed" value={sub.seed} min={0} max={99999} step={1} def={7} onChange={seed => editSub(s => ({ ...s, seed }), 'ht:layer:seed')} />
    </Group>

    {groups.length > 0 && <Group title="Groups">
      <div className="ht-chips">
        {groups.map(g => {
          const members = layers.filter(l => l.group === g), on = members.some(l => l.visible);
          return <button type="button" key={g} className={`chip ${on ? 'active' : ''}`} aria-pressed={on} onClick={() => editDoc(d => ({ ...d, layers: d.layers.map(l => (l.group === g ? { ...l, visible: !on } : l)) }))}>{on ? <Eye /> : <EyeOff />} {g} ({members.length})</button>;
        })}
      </div>
    </Group>}

    <Group title="Settings">
      <div className="btn-row">
        <button type="button" className="btn small" onClick={() => { clipboard = clone(sub); setHasClip(true); announce('Layer settings copied'); }}><Copy />Copy settings</button>
        <button type="button" className="btn small" disabled={!hasClip || sub.locked} onClick={() => { if (clipboard) { const src = clipboard; editSub(s => KEEP(src, s)); announce('Layer settings pasted'); } }}>Paste settings</button>
        <button type="button" className="btn small" disabled={sub.locked} onClick={() => { editSub(s => KEEP(defaultLayer(), s)); announce('Layer reset'); }}><RotateCcw />Reset</button>
        <button type="button" className="btn small" disabled={sub.locked} onClick={() => { const seed = (seedCounter += 7919); editSub(s => carrySubject({ ...randomizeLayer(seed, { id: s.id, name: s.name }), visible: s.visible, locked: s.locked, solo: s.solo, group: s.group }, s)); }}><Shuffle />Randomize</button>
      </div>
      <Note>Locked layers ignore every edit, including the canvas handles. Solo shows only the soloed layers.</Note>
    </Group>
  </div>;
}

/* ═══════════ Advanced section (performance, seeds, export, JSON) ═══════════ */

export function AdvancedSection({ ht }: { ht: HT }) {
  const { doc, sub, canvas, project, patch, editDoc, announce } = ht;
  const sourceLayer = doc.sourceLayerId && project.layers.find(layer => layer.id === doc.sourceLayerId && layer.type === 'mesh' && !layer.text);
  const sourceRaster = useMemo(() => sourceLayer ? rasterizeMeshLayer(sourceLayer, canvas.w, canvas.h) : undefined, [sourceLayer, canvas.w, canvas.h]);
  const a = sub.advanced;
  const [scale, setScale] = useState<1 | 2 | 3 | 4>(2);
  const [transparent, setTransparent] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const importFile = useRef<HTMLInputElement>(null);
  const [paste, setPaste] = useState('');

  const stats = useMemo(() => {
    try {
      const g = generateDoc(doc, { W: canvas.w, H: canvas.h, time: doc.time, pointer: doc.pointer, sourceRaster, sourceKey: sourceRaster?.key });
      return { count: g.reduce((n, l) => n + l.count, 0), capped: g.some(l => l.capped), warnings: [...new Set(g.flatMap(l => l.warnings))] };
    } catch { return { count: 0, capped: false, warnings: [] as string[] }; }
  }, [doc, canvas.w, canvas.h, sourceRaster]);

  const run = async (label: string, job: () => Promise<void> | void) => {
    setBusy(label); setMessage('');
    try { await job(); } catch (e) { setMessage(e instanceof Error ? e.message : `${label} failed`); } finally { setBusy(''); }
  };
  const importText = (text: string) => {
    const r = importHalftoneJson(text);
    if (!r) { setMessage('That is not a Halftone Studio file.'); return; }
    if (r.doc) editDoc(() => r.doc!);
    else if (r.layer) editDoc(d => (d.layers.length >= 24 ? d : { ...d, layers: [...d.layers, r.layer!], selected: r.layer!.id }));
    setMessage(r.doc ? `Loaded “${r.name}”.` : `Added layer “${r.name}”.`); announce('Halftone imported');
  };

  return <div className="ht-sec" data-testid="ht-advanced">
    <Group title="Performance" hint={`${stats.count.toLocaleString()} dots`}>
      <Num label="Maximum dots (this layer)" value={a.maxElements} min={500} max={250000} step={500} def={60000} onChange={maxElements => patch('advanced', { maxElements })} hint="Hard cap. Beyond it the engine coarsens the pattern instead of freezing." />
      <Num label="Curve detail" value={a.detail} min={12} max={128} step={1} def={48} onChange={detail => patch('advanced', { detail })} hint="Points per organic outline." />
      <Num label="Max displacement" value={a.maxDisplace} min={0} max={10} step={0.05} def={1.5} onChange={maxDisplace => patch('advanced', { maxDisplace })} hint="How far fields and modulation may push a dot, in grid cells." />
      <Tog label="Cull dots outside the canvas" checked={a.cull} onChange={cull => patch('advanced', { cull })} />
      <Tog label="Anti-aliasing" checked={a.antialias} onChange={antialias => patch('advanced', { antialias })} />
      <Tog label="Adaptive quality while editing" checked={a.adaptiveQuality} onChange={adaptiveQuality => patch('advanced', { adaptiveQuality })} />
      <Note>Adaptive quality previews this layer with a reduced dot budget and simpler outlines while you drag or animate, then refines when you stop. Turn it off to always preview at full quality. Exports are never reduced.</Note>
      <Seg value={doc.quality} onChange={quality => editDoc(d => ({ ...d, quality }))} label="Preview quality" options={[{ id: 'auto', label: 'Auto' }, { id: 'draft', label: 'Draft' }, { id: 'full', label: 'Full' }]} />
      <Note>Auto previews at a reduced dot budget while you edit or animate, then refines when you stop. Exports always use full quality.</Note>
      {stats.capped && <Note tone="warn">The dot cap was reached — the pattern was coarsened. Raise “Maximum dots” or increase the spacing.</Note>}
      {stats.count > HALFTONE_CSS_ELEMENT_LIMIT && <Note tone="warn">Over {HALFTONE_CSS_ELEMENT_LIMIT.toLocaleString()} dots: CSS / HTML exports will truncate. PNG and SVG exports keep up to {HALFTONE_SVG_ELEMENT_LIMIT.toLocaleString()}.</Note>}
      {stats.warnings.map(w => <Note key={w} tone="warn">{w}</Note>)}
    </Group>

    <Group title="Seeds">
      <Num label="Project seed" value={doc.seed} min={0} max={99999} step={1} def={7} onChange={seed => editDoc(d => ({ ...d, seed }), 'ht:seed')} />
      <button type="button" className="btn small" onClick={() => editDoc(d => ({ ...d, seed: Math.floor(Math.random() * 99999) }))}><Shuffle />New random seed</button>
      <Note>The same seed always gives the same dots, in the preview and in every export.</Note>
    </Group>

    <Group title="SVG export profile" hint={sub.name}>
      <Pick label="Profile" value={a.exportProfile} options={EXPORT_PROFILES.map(e => ({ id: e.id, label: e.label }))} onChange={exportProfile => patch('advanced', { exportProfile })} />
      <Note>{EXPORT_PROFILES.find(e => e.id === a.exportProfile)?.blurb}</Note>
      <Note>Compact quantises dot sizes in ~20 % steps and writes 1-decimal coordinates; Maximum detail keeps every dot exactly. Pick per layer — each layer exports with its own profile.</Note>
    </Group>

    <Group title="Export image">
      <Seg value={scale} onChange={setScale} label="PNG scale" options={[{ id: 1, label: '1×' }, { id: 2, label: '2×' }, { id: 3, label: '3×' }, { id: 4, label: '4×' }]} />
      <Tog label="Transparent background (no paper)" checked={transparent} onChange={setTransparent} />
      <Note>{canvas.w * scale} × {canvas.h * scale} px{canvas.w * scale > 8192 || canvas.h * scale > 8192 ? ' — will be limited to 8192 px' : ''}. Only the halftone layer is exported here; use Export for the whole composition.</Note>
      <div className="btn-row">
        <button type="button" className="btn small" disabled={!!busy} onClick={() => void run('PNG export', async () => { download(`halftone@${scale}x.png`, await halftonePng(doc, canvas, scale, transparent, sourceRaster, sourceRaster?.key), 'image/png'); announce('PNG exported'); })}><Download />{busy === 'PNG export' ? 'Rendering…' : 'PNG'}</button>
        <button type="button" className="btn small" disabled={!!busy} onClick={() => void run('SVG export', () => { download('halftone.svg', halftoneSvgFile(doc, canvas, transparent, sourceRaster, sourceRaster?.key), 'image/svg+xml'); announce('SVG exported'); })}><Download />SVG</button>
      </div>
      {message && <Note tone="warn">{message}</Note>}
    </Group>

    <Group title="What the export contains" hint="vector vs raster">
      {describeExport(doc, { dots: stats.count, capped: stats.capped, svgLimit: HALFTONE_SVG_ELEMENT_LIMIT }).map(line => <Note key={line.text} tone={line.tone === 'warn' ? 'warn' : undefined}>{line.text}</Note>)}
    </Group>

    <Group title="JSON">
      <div className="btn-row">
        <button type="button" className="btn small" onClick={() => download('halftone-studio.json', exportDocJson(doc, sub.name))}><Download />Export all layers</button>
        <button type="button" className="btn small" onClick={() => download(`${sub.name.replace(/\W+/g, '-').toLowerCase() || 'layer'}.json`, exportLayerJson(sub))}><Download />Export this layer</button>
        <button type="button" className="btn small" onClick={() => importFile.current?.click()}><Upload />Import file</button>
      </div>
      <input ref={importFile} type="file" accept="application/json,.json" hidden onChange={async e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importText(await f.text()); }} />
      <TextField label="…or paste JSON" value={paste} multiline placeholder='{"kind":"shapeforge.halftone", …}' onCommit={v => { setPaste(''); if (v.trim()) importText(v); }} />
      <Note>An imported file replaces the whole halftone (all layers) or, for a single-layer file, is added on top. Invalid values are corrected automatically.</Note>
    </Group>

    <Group title="Danger zone">
      <button type="button" className="btn small danger" onClick={() => { editDoc(d => ({ ...d, layers: d.layers.map(l => (l.id === d.selected ? carrySubject({ ...defaultLayer(), id: l.id, name: l.name }, l) : l)) })); announce('Layer look reset to defaults (its picture or SVG is kept)'); }}><RotateCcw />Reset selected layer</button>
      <button type="button" className="btn small danger" onClick={() => editDoc(d => { const l = defaultLayer(); return { ...d, layers: [l], selected: l.id, paper: { enabled: true, color: '#f7f4ec' }, time: 0 }; })}><RotateCcw />Reset everything</button>
    </Group>
  </div>;
}

