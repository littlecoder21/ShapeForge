import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, Shuffle, Trash2 } from 'lucide-react';
import { applyPresetToLayer, docFromPreset, HALFTONE_PRESETS, PRESET_GROUPS, randomizeLayer, randomPaper } from '../../halftone/presets';
import { clone, hid } from '../../halftone/defaults';
import { renderHalftoneCanvas } from '../../halftone/render';
import type { HalftoneLayer, HalftonePreset } from '../../halftone/types';
import { Note, TextField, usePersisted, type HT } from './kit';

/* ═══════════ Preset browser: 50 built-in looks, favourites, your own saved presets, randomize ═══════════ */

const TW = 168, TH = 112;
const thumbs = new Map<string, string>();

function thumbOf(p: HalftonePreset): string {
  const hit = thumbs.get(p.id);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = Math.round(TW * 1.5); c.height = Math.round(TH * 1.5);
  try { renderHalftoneCanvas(c, docFromPreset(p), { W: TW, H: TH, time: 0, pointer: { x: 50, y: 50 }, scale: 1.5 }); } catch { /* blank thumbnail */ }
  const url = c.toDataURL('image/jpeg', 0.82);
  thumbs.set(p.id, url);
  return url;
}

/** Thumbnail data URL for a preset (rendered once by the real engine, then cached). */
export const presetThumb = (p: HalftonePreset): string => thumbOf(p);

interface UserPreset { id: string; name: string; layer: HalftoneLayer; paper: { enabled: boolean; color: string } }
const asPreset = (u: UserPreset): HalftonePreset => ({ id: u.id, name: u.name, group: 'My presets', blurb: 'Saved by you.', layers: [u.layer], paper: u.paper });
const FAV_KEY = 'shapeforge.halftone.favorites.v1', USER_KEY = 'shapeforge.halftone.userPresets.v1';
let seedCounter = (Date.now() >>> 3) % 99991;

export function PresetsSection({ ht }: { ht: HT }) {
  const { doc, sub, editDoc, announce } = ht;
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<string>('All');
  const [favs, setFavs] = usePersisted<string[]>(FAV_KEY, []);
  const [mine, setMine] = usePersisted<UserPreset[]>(USER_KEY, []);
  const [name, setName] = useState('');
  const [, bump] = useState(0);

  const all: HalftonePreset[] = useMemo(() => [...mine.map(asPreset), ...HALFTONE_PRESETS], [mine]);
  const shown = all.filter(p => {
    if (group === 'Favourites' ? !favs.includes(p.id) : group !== 'All' && p.group !== group) return false;
    const q = query.trim().toLowerCase();
    return !q || `${p.name} ${p.blurb} ${p.group}`.toLowerCase().includes(q);
  });

  // draw the visible thumbnails a few at a time so the tab opens instantly
  useEffect(() => {
    const todo = shown.filter(p => !thumbs.has(p.id));
    if (!todo.length) return;
    let alive = true;
    const step = () => { if (!alive) return; todo.splice(0, 3).forEach(thumbOf); bump(n => n + 1); if (todo.length) setTimeout(step, 0); };
    const t = setTimeout(step, 0);
    return () => { alive = false; clearTimeout(t); };
  }, [shown.map(p => p.id).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (p: HalftonePreset) => { editDoc(d => ({ ...d, layers: d.layers.map(l => (l.id === d.selected && !l.locked ? applyPresetToLayer(l, p) : l)), paper: p.paper ?? d.paper })); announce(`Applied ${p.name}`); };
  const addAsLayer = (p: HalftonePreset) => { editDoc(d => { if (d.layers.length >= 24) return d; const added = docFromPreset(p).layers; return { ...d, layers: [...d.layers, ...added].slice(0, 24), selected: added[0].id }; }); announce(`Added ${p.name} as a layer`); };
  const toggleFav = (id: string) => setFavs(favs.includes(id) ? favs.filter(f => f !== id) : [...favs, id]);
  const saveMine = () => {
    const n = name.trim() || `${sub.name} preset`;
    setMine([{ id: hid('up'), name: n, layer: clone(sub), paper: doc.paper }, ...mine].slice(0, 60));
    setName(''); announce(`Saved “${n}”`);
  };
  const surprise = () => {
    const seed = (seedCounter += 7919);
    editDoc(d => ({ ...d, paper: { enabled: true, color: randomPaper(seed) }, layers: d.layers.map(l => (l.id === d.selected && !l.locked ? { ...randomizeLayer(seed, { id: l.id, name: l.name }), visible: l.visible, locked: l.locked, solo: l.solo, group: l.group } : l)) }));
  };
  const groups = ['All', ...(favs.length ? ['Favourites'] : []), ...(mine.length ? ['My presets'] : []), ...PRESET_GROUPS];

  return <div className="ht-sec" data-testid="ht-presets">
    <div className="ht-search"><Search aria-hidden /><input className="ht-input" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search presets…" aria-label="Search presets" /></div>
    <div className="ht-chips" role="group" aria-label="Preset groups">
      {groups.map(g => <button type="button" key={g} className={`chip ${group === g ? 'active' : ''}`} aria-pressed={group === g} onClick={() => setGroup(g)}>{g}</button>)}
    </div>
    <div className="btn-row">
      <button type="button" className="btn small" onClick={surprise} disabled={sub.locked}><Shuffle />Surprise me</button>
    </div>

    <div className="ht-presets" role="list">
      {shown.map(p => {
        const isMine = p.group === 'My presets', fav = favs.includes(p.id), src = thumbs.get(p.id);
        return <div className="ht-preset" role="listitem" key={p.id}>
          <button type="button" className="ht-preset-main" onClick={() => apply(p)} title={`${p.blurb}\n(Tap to apply to the selected layer)`} disabled={sub.locked}>
            {src ? <img src={src} alt="" width={TW} height={TH} loading="lazy" /> : <i className="ht-tile-ph wide" />}
            <span><b>{p.name}</b><small>{p.group}</small></span>
          </button>
          <div className="ht-preset-tools">
            <button type="button" className={`ht-ic ${fav ? 'on' : ''}`} onClick={() => toggleFav(p.id)} aria-pressed={fav} aria-label={fav ? `Remove ${p.name} from favourites` : `Favourite ${p.name}`}>{fav ? '★' : '☆'}</button>
            <button type="button" className="ht-ic" onClick={() => addAsLayer(p)} aria-label={`Add ${p.name} as a new layer`} title="Add as a new layer"><Plus /></button>
            {isMine && <button type="button" className="ht-ic" onClick={() => setMine(mine.filter(u => u.id !== p.id))} aria-label={`Delete ${p.name}`}><Trash2 /></button>}
          </div>
        </div>;
      })}
      {!shown.length && <Note>No presets match. {group === 'Favourites' ? 'Tap ☆ on a preset to keep it here.' : 'Try another search.'}</Note>}
    </div>

    <div className="ht-group">
      <div className="ht-group-title">Save the selected layer</div>
      <TextField label="Preset name" value={name} onCommit={setName} placeholder={`${sub.name} preset`} />
      <button type="button" className="btn small" onClick={saveMine}><Plus />Save as preset</button>
      <Note>Your presets stay in this browser. Use Advanced → JSON to move them between browsers or share them.</Note>
    </div>
  </div>;
}

