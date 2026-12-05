import { useMemo, useState } from 'react';
import { Dices, Trash2 } from 'lucide-react';
import { NumField, Section, Seg } from '../../../shared/controls';
import { cloneLayer } from '../../engine/model';
import { cloneNet, normalizeNet } from '../../net/normalize';
import { MOODS, type Mood } from '../../net/palette';
import { NET_PRESETS, PRESET_CATEGORIES, buildNetPreset, randomizeNet, type NetPresetSpec } from '../../net/presets';
import type { NetMesh } from '../../net/types';
import { useStudio } from '../studioContext';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';
import { NetThumb } from './NetThumb';
import { CUSTOM_KEY, FAV_KEY, readStored, writeStored } from './netUi';

/* Presets tab: 18 named, fully editable starting points (a preset is just a mesh — nothing about it is locked), favourites, the user's own
 * saved presets, seeded variations and randomisation. Thumbnails are small draft renders, painted one after another so opening the tab
 * never blocks. */

interface Custom { id: string; name: string; net: NetMesh }
type Cat = 'all' | 'fav' | 'mine' | (typeof PRESET_CATEGORIES)[number];
const loadCustom = (): Custom[] => {
  const raw = readStored<unknown>(CUSTOM_KEY, []);
  if (!Array.isArray(raw)) return [];
  const out: Custom[] = [];
  for (const c of raw as { id?: unknown; name?: unknown; net?: unknown }[]) {
    const net = c && typeof c.id === 'string' && c.net ? normalizeNet(c.net as NetMesh) : null;
    if (net && c) out.push({ id: String(c.id), name: typeof c.name === 'string' ? c.name.slice(0, 40) : 'My preset', net });
  }
  return out.slice(0, 40);
};

function Card({ name, note, net, aspect, delay, fav, onFav, onPick, onDelete, current }: {
  name: string; note?: string; net: NetMesh; aspect: number; delay: number; fav: boolean; onFav: () => void; onPick: () => void; onDelete?: () => void; current?: boolean;
}) {
  return <div className={`ns-preset${current ? ' on' : ''}`} data-testid="ns-preset">
    <button type="button" className="ns-preset-main" onClick={onPick} title={note ?? name} aria-label={`Use ${name}`}>
      <NetThumb net={net} aspect={aspect} delay={delay} />
      <span className="ns-preset-name">{name}</span>
    </button>
    <button type="button" className={`ns-fav${fav ? ' on' : ''}`} aria-pressed={fav} aria-label={fav ? `Remove ${name} from favourites` : `Add ${name} to favourites`} title="Favourite" onClick={onFav}>{fav ? '★' : '☆'}</button>
    {onDelete && <button type="button" className="ns-del" aria-label={`Delete ${name}`} title="Delete this preset" onClick={onDelete}><Trash2 size={13} /></button>}
  </div>;
}

export default function NetPresetPanel() {
  const { store, announce } = useStudio();
  const { net, layerId, st, ui, actions, edit, frame } = useNetPanel();
  const [cat, setCat] = useState<Cat>('all');
  const [seed, setSeed] = useState(1);
  const [apply, setApply] = useState<'replace' | 'new'>('replace');
  const [custom, setCustom] = useState<Custom[]>(loadCustom);
  const [saveName, setSaveName] = useState('');
  const [pos, setPos] = useState(0.3), [hnd, setHnd] = useState(0.5), [cols, setCols] = useState<'keep' | 'shuffle' | Mood>('keep'), [rseed, setRseed] = useState(1);
  const [blank, setBlank] = useState({ rows: 4, cols: 4 });
  const aspect = frame.w / Math.max(1, frame.h);
  const mode = net ? apply : 'new';

  const specs = useMemo<NetPresetSpec[]>(() => NET_PRESETS.filter(p => cat === 'all' || (cat === 'fav' && st.favorites.includes(p.id)) || p.category === cat), [cat, st.favorites]);
  const built = useMemo(() => new Map(specs.map(s => [s.id, buildNetPreset(s, seed)])), [specs, seed]);
  const mine = cat === 'all' || cat === 'mine' || cat === 'fav' ? custom.filter(c => cat !== 'fav' || st.favorites.includes(`c:${c.id}`)) : [];
  const original = net ? NET_PRESETS.find(p => p.name === net.name) : undefined;

  const toggleFav = (id: string) => { const next = st.favorites.includes(id) ? st.favorites.filter(x => x !== id) : [...st.favorites, id]; ui.set({ favorites: next }); writeStored(FAV_KEY, next); };
  const use = (mesh: NetMesh, name: string) => {
    if (mode === 'replace' && net) { edit(() => cloneNet(mesh)); ui.clearSelection(); announce(`Applied “${name}” — Undo brings your previous mesh back`); }
    else { actions.addNetLayer(cloneNet(mesh), name); announce(`Added “${name}” as a new layer`); }
  };
  const persist = (list: Custom[]) => { setCustom(list); if (!writeStored(CUSTOM_KEY, list)) announce('Saved for this session only — the browser blocked storage'); };
  const save = () => {
    if (!net) return;
    const name = saveName.trim() || `My preset ${custom.length + 1}`;
    persist([{ id: `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`, name: name.slice(0, 40), net: cloneNet(net) }, ...custom].slice(0, 40));
    setSaveName(''); setCat('mine'); announce(`Saved “${name}” to My presets`);
  };
  const duplicateLayer = () => {
    const l = layerId ? store.getState().project.layers.find(x => x.id === layerId) : null;
    if (!l) return;
    const copy = { ...cloneLayer(l), name: `${l.name} copy` };
    store.update(p => { const i = Math.max(0, p.layers.findIndex(x => x.id === l.id)); const layers = p.layers.slice(); layers.splice(i, 0, copy); return { ...p, layers }; });
    store.select(copy.id); ui.clearSelection(); announce('Duplicated the mesh layer');
  };

  const cats: { id: Cat; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'fav', label: '★ Favourites' }, ...PRESET_CATEGORIES.map(c => ({ id: c as Cat, label: c })), { id: 'mine', label: 'My presets' }];

  return <>
    <Section title="Presets" hint={`${NET_PRESETS.length} built in`}>
      <div className="gs-chips" role="tablist" aria-label="Preset categories">
        {cats.map(c => <button key={c.id} type="button" role="tab" aria-selected={cat === c.id} className={`chip${cat === c.id ? ' active' : ''}`} onClick={() => setCat(c.id)} data-testid={`ns-cat-${c.id}`}>{c.label}</button>)}
      </div>
      {net && <Seg label="Choosing a preset" value={apply} options={[{ id: 'replace', label: 'Replaces this mesh' }, { id: 'new', label: 'New layer' }]} onChange={setApply} testId="ns-preset-mode" />}
      <Row>
        <NumField label="Variation seed" value={seed} dp={0} step={1} min={1} max={99999} onCommit={v => setSeed(Math.max(1, Math.round(v)))} testId="ns-preset-seed" />
        <button type="button" className="btn" title="Show another variation of every preset" aria-label="Shuffle the variation seed" onClick={() => setSeed(Math.floor(Math.random() * 99999) + 1)} data-testid="ns-preset-shuffle"><Dices size={15} /></button>
      </Row>
      <div className="ns-presets" data-testid="ns-presets">
        {specs.map((s, i) => <Card key={s.id} name={s.name} note={s.note} net={built.get(s.id)!} aspect={aspect} delay={i * 18} fav={st.favorites.includes(s.id)} onFav={() => toggleFav(s.id)} onPick={() => use(built.get(s.id)!, s.name)} current={net?.name === s.name} />)}
        {mine.map((c, i) => <Card key={c.id} name={c.name} note="Your saved preset" net={c.net} aspect={aspect} delay={(specs.length + i) * 18} fav={st.favorites.includes(`c:${c.id}`)} onFav={() => toggleFav(`c:${c.id}`)} onPick={() => use(c.net, c.name)} onDelete={() => persist(custom.filter(x => x.id !== c.id))} />)}
      </div>
      {!specs.length && !mine.length && <p className="hint">{cat === 'fav' ? 'Tap the ☆ on a preset to keep it here.' : cat === 'mine' ? 'Nothing saved yet — build a mesh you like, then “Save this mesh” below.' : 'No presets in this category.'}</p>}
      {cat === 'mine' && !custom.length && <p className="hint">Your presets are stored in this browser.</p>}
      <p className="hint">Every preset is an ordinary grid mesh: move nodes, bend handles, change colours or add rows afterwards. The variation seed changes the wobble and folds without changing the palette.</p>
    </Section>

    <Section title="Make it yours" hint={net ? net.name || 'this mesh' : 'no mesh yet'}>
      <div className="ns-stack">
        <Row>
          <input className="ns-input" type="text" value={saveName} maxLength={40} placeholder="Name this mesh" aria-label="Preset name" onChange={e => setSaveName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} data-testid="ns-save-name" />
          <Btn onClick={save} disabled={!net} testId="ns-save">Save this mesh</Btn>
        </Row>
        <Row>
          <Btn onClick={() => original && edit(() => buildNetPreset(original, net?.seed ?? 1))} disabled={!original} title={original ? `Rebuild “${original.name}” exactly as it started` : 'Only meshes made from a built-in preset can be reset'} testId="ns-preset-reset">Reset to preset</Btn>
          <Btn onClick={duplicateLayer} disabled={!net} testId="ns-duplicate-layer">Duplicate layer</Btn>
        </Row>
      </div>
    </Section>

    <Section title="Randomize" hint="keeps the grid size" open={false}>
      <Num label="Move nodes" value={pos} min={0} max={1} step={0.01} def={0.3} set={setPos} testId="ns-rand-pos" />
      <Num label="Bend handles" value={hnd} min={0} max={1} step={0.01} def={0.5} set={setHnd} testId="ns-rand-handles" />
      <Pick label="Colours" value={cols} options={[{ id: 'keep', label: 'Keep colours' }, { id: 'shuffle', label: 'Shuffle my colours' }, ...MOODS.map(m => ({ id: m as Mood, label: `New ${m} palette` }))]} onChange={v => setCols(v)} testId="ns-rand-colors" />
      <Btn wide disabled={!net} onClick={() => { const s = rseed + 1; setRseed(s); edit(n => randomizeNet(n, { seed: s, positions: pos, handles: hnd, colors: cols })); }} testId="ns-randomize">Randomize this mesh</Btn>
      <p className="hint">Each press is one undo step; locked nodes and the outer border stay put.</p>
    </Section>

    <Section title="Start from scratch" open={false}>
      <Seg label="Rows" value={blank.rows} options={[3, 4, 5, 6, 8].map(v => ({ id: v, label: String(v) }))} onChange={v => setBlank(b => ({ ...b, rows: v }))} />
      <Seg label="Columns" value={blank.cols} options={[3, 4, 5, 6, 8].map(v => ({ id: v, label: String(v) }))} onChange={v => setBlank(b => ({ ...b, cols: v }))} />
      <Btn wide onClick={() => actions.newBlank(blank.rows, blank.cols)} testId="ns-blank-create">Create a blank {blank.rows} × {blank.cols} net</Btn>
      <p className="hint">A new layer — your current artwork is not touched.</p>
    </Section>
  </>;
}
