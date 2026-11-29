import type { Handle, Overlay } from '../engine/handles';
import type { GradientLayer } from '../engine/model';
import type { Pt } from '../engine/geom';
import { clamp } from './math';
import type { HalftoneDoc, HalftoneLayer } from './types';

/* ═══════════ Canvas handles for the halftone ═══════════
 * The handles edit real settings of the selected halftone layer — nothing here is decoration:
 *   Origin      → pattern.originX / originY     Source A / B  → linear source endpoints
 *   Source ●/○  → centre + radius of radial-type sources     Field ●/○ → a field's centre + radius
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
  return { local, handles };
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
  return next === sub ? doc : { ...doc, layers: doc.layers.map(l => (l.id === sub.id ? next : l)) };
}
