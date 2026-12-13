import { hasFileData } from './presets';
import { svgEdge } from './sourceProc';
import type { HalftoneDoc } from './types';

/* ═══════════ What an export really contains ═══════════
 * Halftone output is vector DOTS. The picture or SVG a halftone is built from is only ever read to decide where dots go and how big
 * they are, so it is never part of the SVG. This report says so in plain words (and names the few parts that ARE raster) instead of
 * letting an export look more editable than it is.
 */

export interface ReportLine { tone: 'info' | 'warn'; text: string }

export function describeExport(doc: HalftoneDoc, o: { dots: number; capped: boolean; svgLimit: number }): ReportLine[] {
  const out: ReportLine[] = [];
  const visible = doc.layers.filter(l => l.visible);
  out.push({ tone: 'info', text: `SVG export: ${o.dots.toLocaleString()} vector shapes (the dots), grouped per halftone layer and ink and named after the layer. PNG export is a raster picture.` });
  for (const l of visible) {
    const s = l.mapping.source;
    if (!hasFileData(s)) continue;
    const what = s.meta?.name ? `“${s.meta.name}”` : s.kind === 'svg' ? 'the SVG' : 'the picture';
    out.push({ tone: 'info', text: s.kind === 'svg'
      ? `${l.name}: dots are sampled from a ${svgEdge(s)} px raster of ${what}. Its own paths are not exported or editable — the result is a halftone of the artwork, not a copy of it.`
      : `${l.name}: dots are sampled from ${what}. The picture itself is not embedded; only the dots it produced are exported.` });
  }
  if (doc.paper.imageData) out.push({ tone: 'info', text: 'The backdrop image is embedded in the SVG as a raster picture — it is not vector.' });
  if (visible.some(l => l.advanced.exportProfile === 'hybrid')) out.push({ tone: 'info', text: 'Layers on the Hybrid profile may embed one small raster picture for dots under about 1.4 px.' });
  if (o.dots > o.svgLimit) out.push({ tone: 'warn', text: `The SVG export keeps up to ${o.svgLimit.toLocaleString()} shapes and this halftone has more. Increase the spacing, or split the artwork across layers.` });
  if (o.capped) out.push({ tone: 'warn', text: 'The dot cap was reached, so the pattern was coarsened before export. Raise “Maximum dots” or increase the spacing.' });
  return out;
}
