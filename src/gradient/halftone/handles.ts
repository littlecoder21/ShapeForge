import type { Handle, Overlay } from '../engine/handles';
import type { GradientLayer } from '../engine/model';
import type { Pt } from '../engine/geom';
import { clamp } from './math';
import type { HalftoneDoc, HalftoneLayer, WarpType, ZoneConfig } from './types';

/* ═══════════ Canvas handles for the halftone ═══════════
 * The handles edit real settings of the selected halftone layer — nothing here is decoration:
 *   Origin      → pattern.originX / originY     Source A / B  → linear source endpoints
 *   Source ●/○  → centre + radius of radial-type sources     Field ●/○ → a field's centre + radius
 *   Warp ●/○    → centre + radius of centred warps (twist, swirl, pinch, bulge, stretch, radial ripple, perspective)
 *   Zone ●/○    → density zones, pattern regions and hybrid mask zones (centre + size); density falloff ops (centre + radius)
 * Handle ids encode what they edit in `stopId`, so the generic handle plumbing (hit-testing, drag, undo) is unchanged.
 */

type Canvas = { w: number; h: number };
const r1 = (v: number) => Math.round(v * 10) / 10;
const RADIAL_SOURCES = new Set(['radial', 'diamond', 'square', 'shape']);
const CENTRE_SOURCES = new Set(['radial', 'diamond', 'square', 'shape', 'angular']);

export const selectedHalftoneLayer = (doc: HalftoneDoc): HalftoneLayer | undefined => doc.layers.find(l => l.id === doc.selected) ?? doc.layers[0];

export function halftoneHandles(layer: GradientLayer, canvas: Canvas, map: (p: Pt) => Pt): Pick<Overlay, 'local' | 'handles'> {
  const doc = layer.halftone, local: Overlay['local'] = [], handles: Handle[] = [];
  const sub = doc && selectedHalftoneLayer(doc);
  if (!doc || !sub || !sub.visible) return { local, handles };
  const { w, h } = canvas, minSide = Math.min(w, h), lock = sub.locked;
  const px = (x: number) => (x / 100) * w, py = (y: number) => (y / 100) * h;
  const add = (id: string, key: string, at: Pt, color: string, label: string | undefined, pri: number, r = 12) => handles.push({ id: `ht-${id}`, kind: 'ht', stopId: key, ...map(at), r, pri, color, label, locked: lock });
  const circle = (c: Pt, R: number, dash = true) => local.push({ kind: 'shape', dash, d: `M${c.x - R} ${c.y}a${R} ${R} 0 1 0 ${R * 2} 0a${R} ${R} 0 1 0 ${-R * 2} 0` });

  // pattern origin
  const o = { x: px(sub.pattern.originX), y: py(sub.pattern.originY) };
  add('origin', 'origin', o, '#69dfb5', 'Origin', 1, 13);

  // source geometry
  const src = sub.mapping.source;
  if (src.kind === 'linear') {
    const a = { x: px(src.ax), y: py(src.ay) }, b = { x: px(src.bx), y: py(src.by) };
    local.push({ kind: 'axis', d: `M${a.x} ${a.y}L${b.x} ${b.y}` });
    add('src-a', 'src-a', a, '#ffd166', 'A', 3);
    add('src-b', 'src-b', b, '#ffd166', 'B', 3);
  } else if (CENTRE_SOURCES.has(src.kind)) {
    const c = { x: px(src.cx), y: py(src.cy) };
    add('src-c', 'src-c', c, '#ffd166', 'Source', 2);
    if (RADIAL_SOURCES.has(src.kind)) {
      const R = (src.radius / 100) * minSide;
      circle(c, R);
      add('src-r', 'src-r', { x: c.x + R, y: c.y }, '#ffd166', undefined, 3, 11);
    }
  }

  // fields: centre + influence radius
  sub.fields.forEach((f, i) => {
    if (!f.enabled) return;
    const c = { x: px(f.x), y: py(f.y) }, R = (f.radius / 100) * minSide;
    circle(c, R);
    add(`field-${f.id}`, `field:${f.id}`, c, '#c792ff', `F${i + 1}`, 4, 12);
    add(`field-r-${f.id}`, `field-r:${f.id}`, { x: c.x + R, y: c.y }, '#c792ff', undefined, 3, 10);
  });

  // warp items that have a centre
  sub.warp.items.forEach((w, i) => {
    if (!sub.warp.enabled || !w.enabled || !WARP_CENTRED.has(w.type)) return;
    const c = { x: px(w.x), y: py(w.y) };
    add(`warp-${w.id}`, `warp:${w.id}`, c, '#4dd9e8', `W${i + 1}`, 4, 12);
    if (WARP_RADIUS.has(w.type)) {
      const R = (w.radius / 100) * minSide;
      circle(c, R);
      add(`warp-r-${w.id}`, `warp-r:${w.id}`, { x: c.x + R, y: c.y }, '#4dd9e8', undefined, 3, 10);
    }
  });

  // density operations with a centre (radial falloff)
  if (sub.density.enabled) sub.density.ops.forEach((o, i) => {
    if (!o.enabled || o.type !== 'falloff') return;
    const c = { x: px(o.cx), y: py(o.cy) }, R = (o.radius / 100) * minSide;
    circle(c, R);
    add(`op-${o.id}`, `op:${o.id}`, c, '#ffa94d', `D${i + 1}`, 4, 12);
    add(`op-r-${o.id}`, `op-r:${o.id}`, { x: c.x + R, y: c.y }, '#ffa94d', undefined, 3, 10);
  });

  // zones: density zones, regions, hybrid mask zones
  const zoneHandles = (owner: 'dz' | 'rg' | 'hs', id: string, z: ZoneConfig, color: string, label: string) => {
    if (z.shape === 'mask') return;
    const c = { x: px(z.x), y: py(z.y) }, a = Math.max(2, (z.width / 100) * minSide), b = Math.max(2, (z.height / 100) * minSide);
    const rot = (z.rotation * Math.PI) / 180, co = Math.cos(rot), si = Math.sin(rot);
    if (z.shape === 'circle' || z.shape === 'radial') circle(c, a);
    else if (z.shape === 'ellipse') local.push({ kind: 'shape', dash: true, d: `M${c.x + a * co} ${c.y + a * si}` + Array.from({ length: 48 }, (_, k) => { const t = ((k + 1) / 48) * Math.PI * 2, u = Math.cos(t) * a, v = Math.sin(t) * b; return `L${c.x + u * co - v * si} ${c.y + u * si + v * co}`; }).join('') + 'Z' });
    else if (z.shape === 'rect') { const p = (u: number, v: number) => `${c.x + u * co - v * si} ${c.y + u * si + v * co}`; local.push({ kind: 'shape', dash: true, d: `M${p(-a, -b)}L${p(a, -b)}L${p(a, b)}L${p(-a, b)}Z` }); }
    else { const k = Math.max(a, 8), p = (t: number, v: number) => `${c.x + t * co - v * si} ${c.y + t * si + v * co}`; local.push({ kind: 'axis', d: `M${p(-k, 0)}L${p(k, 0)}` }); }
    add(`zc-${owner}-${id}`, `zc:${owner}:${id}`, c, color, label, 4, 12);
    add(`zr-${owner}-${id}`, `zr:${owner}:${id}`, z.shape === 'circle' || z.shape === 'radial' ? { x: c.x + a, y: c.y } : { x: c.x + a * co, y: c.y + a * si }, color, undefined, 3, 10);
  };
  if (sub.density.enabled) sub.density.zones.forEach((z, i) => { if (z.enabled) zoneHandles('dz', z.id, z.zone, '#ff9f43', `Z${i + 1}`); });
  sub.regions.forEach((r, i) => { if (r.enabled) zoneHandles('rg', r.id, r.zone, '#ff6fb5', `R${i + 1}`); });
  if (sub.compose.enabled) sub.compose.sources.forEach((s, i) => { if (s.enabled && s.mask.enabled) zoneHandles('hs', s.id, s.mask.zone, '#b6e04d', `M${i + 1}`); });
  return { local, handles };
}

const WARP_CENTRED = new Set<WarpType>(['radial', 'twist', 'pinch', 'bulge', 'stretch', 'swirl', 'perspective']);
const WARP_RADIUS = new Set<WarpType>(['radial', 'twist', 'pinch', 'bulge', 'stretch', 'swirl']);

/** the zone behind a `zc:` / `zr:` handle key, and a way to write it back */
function zoneOf(sub: HalftoneLayer, owner: string, id: string): { zone: ZoneConfig; write: (z: ZoneConfig) => HalftoneLayer } | null {
  if (owner === 'dz') { const o = sub.density.zones.find(z => z.id === id); return o ? { zone: o.zone, write: zone => ({ ...sub, density: { ...sub.density, zones: sub.density.zones.map(z => (z.id === id ? { ...z, zone } : z)) } }) } : null; }
  if (owner === 'rg') { const o = sub.regions.find(z => z.id === id); return o ? { zone: o.zone, write: zone => ({ ...sub, regions: sub.regions.map(z => (z.id === id ? { ...z, zone } : z)) }) } : null; }
  if (owner === 'hs') { const o = sub.compose.sources.find(z => z.id === id); return o ? { zone: o.mask.zone, write: zone => ({ ...sub, compose: { ...sub.compose, sources: sub.compose.sources.map(z => (z.id === id ? { ...z, mask: { ...z.mask, zone } } : z)) } }) } : null; }
  return null;
}

/** Live read-out text while a halftone handle is dragged. */
export function htReadout(doc: HalftoneDoc | undefined, key: string | undefined): string {
  const sub = doc && selectedHalftoneLayer(doc);
  if (!sub || !key) return '';
  const s = sub.mapping.source, pair = (x: number, y: number) => `${x.toFixed(1)}% · ${y.toFixed(1)}%`;
  if (key === 'origin') return `Origin ${pair(sub.pattern.originX, sub.pattern.originY)}`;
  if (key === 'src-a') return `Source A ${pair(s.ax, s.ay)}`;
  if (key === 'src-b') return `Source B ${pair(s.bx, s.by)}`;
  if (key === 'src-c') return `Source centre ${pair(s.cx, s.cy)}`;
  if (key === 'src-r') return `Source radius ${s.radius.toFixed(1)}%`;
  if (key.startsWith('warp:') || key.startsWith('warp-r:')) {
    const w = sub.warp.items.find(x => key.endsWith(`:${x.id}`));
    if (w) return key.startsWith('warp-r:') ? `Warp radius ${w.radius.toFixed(1)}%` : `Warp centre ${pair(w.x, w.y)}`;
  }
  if (key.startsWith('op:') || key.startsWith('op-r:')) {
    const o = sub.density.ops.find(x => key.endsWith(`:${x.id}`));
    if (o) return key.startsWith('op-r:') ? `Falloff radius ${o.radius.toFixed(1)}%` : `Falloff centre ${pair(o.cx, o.cy)}`;
  }
  if (key.startsWith('zc:') || key.startsWith('zr:')) {
    const [, owner, id] = key.split(':'), z = zoneOf(sub, owner, id);
    if (z) return key.startsWith('zr:') ? `Zone size ${z.zone.width.toFixed(1)}%` : `Zone centre ${pair(z.zone.x, z.zone.y)}`;
  }
  const f = sub.fields.find(x => key === `field:${x.id}` || key === `field-r:${x.id}`);
  if (f) return key.startsWith('field-r:') ? `Field radius ${f.radius.toFixed(1)}%` : `Field ${pair(f.x, f.y)}`;
  return '';
}

/** The document after dragging one halftone handle (computed from the document as it was when the drag began). */
export function dragHalftone(startLayer: GradientLayer, handle: Handle, p: Pt, p0: Pt, canvas: Canvas, shift: boolean): HalftoneDoc | undefined {
  const doc = startLayer.halftone, sub = doc && selectedHalftoneLayer(doc), key = handle.stopId;
  if (!doc || !sub || !key || sub.locked) return doc;
  const { w, h } = canvas, minSide = Math.min(w, h);
  const dx = ((p.x - p0.x) / w) * 100, dy = ((p.y - p0.y) / h) * 100;
  const snap = (v: number) => (shift ? v : Math.abs(v - Math.round(v / 25) * 25) < 1.2 ? Math.round(v / 25) * 25 : v);
  const lim = (v: number) => r1(clamp(v, -50, 150));
  let next: HalftoneLayer = sub;

  if (key === 'origin') next = { ...sub, pattern: { ...sub.pattern, originX: lim(snap(sub.pattern.originX + dx)), originY: lim(snap(sub.pattern.originY + dy)) } };
  else if (key === 'src-a') next = { ...sub, mapping: { ...sub.mapping, source: { ...sub.mapping.source, ax: lim(snap(sub.mapping.source.ax + dx)), ay: lim(snap(sub.mapping.source.ay + dy)) } } };
  else if (key === 'src-b') next = { ...sub, mapping: { ...sub.mapping, source: { ...sub.mapping.source, bx: lim(snap(sub.mapping.source.bx + dx)), by: lim(snap(sub.mapping.source.by + dy)) } } };
  else if (key === 'src-c') next = { ...sub, mapping: { ...sub.mapping, source: { ...sub.mapping.source, cx: lim(snap(sub.mapping.source.cx + dx)), cy: lim(snap(sub.mapping.source.cy + dy)) } } };
  else if (key === 'src-r') {
    const s = sub.mapping.source, c = { x: (s.cx / 100) * w, y: (s.cy / 100) * h };
    next = { ...sub, mapping: { ...sub.mapping, source: { ...s, radius: r1(clamp((Math.hypot(p.x - c.x, p.y - c.y) / minSide) * 100, 2, 200)) } } };
  } else if (key.startsWith('field:')) {
    const id = key.slice(6);
    next = { ...sub, fields: sub.fields.map(f => (f.id === id ? { ...f, x: lim(snap(f.x + dx)), y: lim(snap(f.y + dy)) } : f)) };
  } else if (key.startsWith('field-r:')) {
    const id = key.slice(8);
    next = { ...sub, fields: sub.fields.map(f => (f.id === id ? { ...f, radius: r1(clamp((Math.hypot(p.x - (f.x / 100) * w, p.y - (f.y / 100) * h) / minSide) * 100, 2, 200)) } : f)) };
  }
  else if (key.startsWith('warp:') || key.startsWith('warp-r:')) {
    const id = key.slice(key.indexOf(':') + 1), radial = key.startsWith('warp-r:');
    next = { ...sub, warp: { ...sub.warp, items: sub.warp.items.map(it => (it.id !== id ? it : radial
      ? { ...it, radius: r1(clamp((Math.hypot(p.x - (it.x / 100) * w, p.y - (it.y / 100) * h) / minSide) * 100, 1, 300)) }
      : { ...it, x: lim(snap(it.x + dx)), y: lim(snap(it.y + dy)) })) } };
  } else if (key.startsWith('op:') || key.startsWith('op-r:')) {
    const id = key.slice(key.indexOf(':') + 1), radial = key.startsWith('op-r:');
    next = { ...sub, density: { ...sub.density, ops: sub.density.ops.map(o => (o.id !== id ? o : radial
      ? { ...o, radius: r1(clamp((Math.hypot(p.x - (o.cx / 100) * w, p.y - (o.cy / 100) * h) / minSide) * 100, 1, 300)) }
      : { ...o, cx: lim(snap(o.cx + dx)), cy: lim(snap(o.cy + dy)) })) } };
  } else if (key.startsWith('zc:') || key.startsWith('zr:')) {
    const [, owner, id] = key.split(':'), z = zoneOf(sub, owner, id);
    if (z) {
      if (key.startsWith('zc:')) next = z.write({ ...z.zone, x: lim(snap(z.zone.x + dx)), y: lim(snap(z.zone.y + dy)) });
      else {
        const c = { x: (z.zone.x / 100) * w, y: (z.zone.y / 100) * h }, size = r1(clamp((Math.hypot(p.x - c.x, p.y - c.y) / minSide) * 100, 1, 300));
        // rectangles and ellipses keep their aspect ratio when the size handle is dragged
        const ratio = z.zone.width > 0 ? z.zone.height / z.zone.width : 1;
        next = z.write({ ...z.zone, width: size, height: z.zone.shape === 'ellipse' || z.zone.shape === 'rect' || z.zone.shape === 'curve' ? r1(clamp(size * ratio, 1, 300)) : z.zone.height });
      }
    }
  }
  return next === sub ? doc : { ...doc, layers: doc.layers.map(l => (l.id === sub.id ? next : l)) };
}
