import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, Shuffle, Trash2 } from 'lucide-react';
import { applyPresetToLayer, carrySubject, docFromPreset, HALFTONE_PRESETS, hasFileData, layerForPreset, PRESET_GROUPS, randomizeLayer, randomPaper } from '../../halftone/presets';
import { hid } from '../../halftone/defaults';
import { hasRaster, rasterKey } from '../../halftone/sources';
import { ensureTextRastersSync } from '../../halftone/rasterLoader';
import { renderHalftoneCanvas } from '../../halftone/render';
import type { HalftoneLayer, HalftonePreset } from '../../halftone/types';
import { Note, TextField, Tog, usePersisted, type HT } from './kit';

/* ═══════════ Preset browser: 50 built-in looks, favourites, your own saved presets, randomize ═══════════ */

const TW = 168, TH = 112;
const thumbs = new Map<string, string>();
const thumbKey = (p: HalftonePreset, srcKey: string) => (srcKey ? `${p.id}@${srcKey}` : p.id);

/** A preset on its own demo source — or, when a layer is given, on that layer's picture / SVG, so a look can be judged on the real subject. */
function thumbOf(p: HalftonePreset, srcKey = '', mine?: HalftoneLayer): string {
  const key = thumbKey(p, mine ? srcKey : '');
  const hit = thumbs.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = Math.round(TW * 1.5); c.height = Math.round(TH * 1.5);
  try {
    const doc = docFromPreset(p);
    if (mine) { const l = { ...applyPresetToLayer(mine, p), visible: true, solo: false, locked: false, opacity: 1, blend: 'normal' as const }; doc.layers = [l]; doc.selected = l.id; }
    ensureTextRastersSync(doc, TW, TH);      // Typography looks read their word from a raster of this thumbnail's size — without it the tile shows a grey placeholder grid
    renderHalftoneCanvas(c, doc, { W: TW, H: TH, time: 0, pointer: { x: 50, y: 50 }, scale: 1.5 });
  } catch { /* blank thumbnail */ }
  const url = c.toDataURL('image/jpeg', 0.82);
  if (thumbs.size > 320) for (const k of [...thumbs.keys()].slice(0, 120)) thumbs.delete(k);
  thumbs.set(key, url);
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
  // looks are previewed on the layer's own picture / SVG once its raster is ready (the toggle only appears for file sources)
  const hasFile = hasFileData(sub.mapping.source);
  const [onMine, setOnMine] = usePersisted<boolean>('shapeforge.halftone.previewOnMine', true);
  const srcKey = hasFile && onMine ? rasterKey(sub.mapping.source, 0, 0) : '';
  const ready = !!srcKey && hasRaster(srcKey);
  const preview = ready ? sub : undefined;
  const polls = useRef(0);
  useEffect(() => {
    if (!srcKey || ready) { polls.current = 0; return; }
    if (polls.current++ > 40) return;
    const t = setTimeout(() => bump(n => n + 1), 400);
    return () => clearTimeout(t);
  });

  const all: HalftonePreset[] = useMemo(() => [...mine.map(asPreset), ...HALFTONE_PRESETS], [mine]);
  const shown = all.filter(p => {
    if (group === 'Favourites' ? !favs.includes(p.id) : group !== 'All' && p.group !== group) return false;
    const q = query.trim().toLowerCase();
    return !q || `${p.name} ${p.blurb} ${p.group}`.toLowerCase().includes(q);
  });

  // draw the visible thumbnails a few at a time so the tab opens instantly
  useEffect(() => {
    const todo = shown.filter(p => !thumbs.has(thumbKey(p, preview ? srcKey : '')));
    if (!todo.length) return;
    let alive = true;
    const step = () => { if (!alive) return; todo.splice(0, 3).forEach(p => thumbOf(p, srcKey, preview)); bump(n => n + 1); if (todo.length) setTimeout(step, 0); };
    const t = setTimeout(step, 0);
    return () => { alive = false; clearTimeout(t); };
  }, [shown.map(p => p.id).join('|'), srcKey, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (p: HalftonePreset) => { editDoc(d => ({ ...d, layers: d.layers.map(l => (l.id === d.selected && !l.locked ? applyPresetToLayer(l, p) : l)), paper: p.paper ?? d.paper })); announce(`Applied ${p.name}`); };
  // with the previews on your picture, the + button adds that very look on the same picture (a copy of the source travels with the new layer)
  const addAsLayer = (p: HalftonePreset) => { editDoc(d => { if (d.layers.length >= 24) return d; const added = docFromPreset(p).layers; if (preview) added[0] = carrySubject(added[0], preview); return { ...d, layers: [...d.layers, ...added].slice(0, 24), selected: added[0].id }; }); announce(`Added ${p.name} as a layer`); };
  const toggleFav = (id: string) => setFavs(favs.includes(id) ? favs.filter(f => f !== id) : [...favs, id]);
  const saveMine = () => {
    const n = name.trim() || `${sub.name} preset`;
    setMine([{ id: hid('up'), name: n, layer: layerForPreset(sub), paper: doc.paper }, ...mine].slice(0, 60));
    setName(''); announce(`Saved “${n}”`);
  };
  const surprise = () => {
    const seed = (seedCounter += 7919);
    editDoc(d => ({ ...d, paper: { enabled: true, color: randomPaper(seed) }, layers: d.layers.map(l => (l.id === d.selected && !l.locked ? carrySubject({ ...randomizeLayer(seed, { id: l.id, name: l.name }), visible: l.visible, locked: l.locked, solo: l.solo, group: l.group }, l) : l)) }));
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
    {hasFile && <>
      <Tog label={`Preview looks on my ${sub.mapping.source.kind === 'svg' ? 'SVG' : 'picture'}`} checked={onMine} onChange={setOnMine} />
      <Note>A look changes how your {sub.mapping.source.kind === 'svg' ? 'SVG' : 'picture'} is printed, never the {sub.mapping.source.kind === 'svg' ? 'artwork' : 'picture'} itself — it stays on the layer when you apply a preset, and the processing you set in Source is kept.</Note>
    </>}

    <div className="ht-presets" role="list">
      {shown.map(p => {
        const isMine = p.group === 'My presets', fav = favs.includes(p.id), src = thumbs.get(thumbKey(p, preview ? srcKey : ''));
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
      <Note>Your presets stay in this browser. A preset saves the look and how the source is processed, but not the picture or SVG itself — so it works on any image or SVG. Use Advanced → JSON to move layers between browsers or share them.</Note>
    </div>
  </div>;
}

