import type { TextStrokePath } from '../../lib/shape/geometry';
import { bakeStroke } from './strokeBuilder';
import { tryParsePath, type Vec } from './pathMath';

/* Start / end markers with draw-order numbers for the stroke editor (preview only, never exported). */

export interface StrokeMarker { id: string; order: number; start: Vec; end: Vec }

export function strokeMarkers(strokes: readonly TextStrokePath[]): StrokeMarker[] {
  const markers: StrokeMarker[] = [];
  let order = 0;
  for (const stroke of strokes) {
    if (stroke.visible === false) continue;
    const baked = bakeStroke(stroke);
    const subs = tryParsePath(baked.d);
    if (!subs?.length) continue;
    const first = subs[0].segs[0], lastSub = subs[subs.length - 1], last = lastSub.segs[lastSub.segs.length - 1];
    markers.push({ id: stroke.id, order: ++order, start: first.a, end: last.d });
  }
  return markers;
}

const f = (n: number) => Number(n.toFixed(2));

export function markersMarkup(strokes: readonly TextStrokePath[], selectedId: string | null, scale = 1): string {
  const r = 7 * scale, half = 3.2 * scale;
  return `<g class="sf-markers" pointer-events="none" font-family="system-ui,sans-serif" text-anchor="middle">${strokeMarkers(strokes).map(m => {
    const on = m.id === selectedId;
    const color = on ? '#ffd166' : '#35c28f';
    return `<rect x="${f(m.end.x - half)}" y="${f(m.end.y - half)}" width="${f(half * 2)}" height="${f(half * 2)}" fill="${color}" stroke="#0e1114" stroke-width="${f(1 * scale)}"/>`
      + `<circle cx="${f(m.start.x)}" cy="${f(m.start.y)}" r="${f(r)}" fill="${color}" stroke="#0e1114" stroke-width="${f(1 * scale)}"/>`
      + `<text x="${f(m.start.x)}" y="${f(m.start.y + 2.6 * scale)}" font-size="${f(8 * scale)}" font-weight="700" fill="#0e1114">${m.order}</text>`;
  }).join('')}</g>`;
}
