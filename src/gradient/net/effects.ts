import { EFFECTS } from '../engine/effects';
import type { NetEffect, NetMesh } from './types';
import type { Scene } from './scene';

/* ═══════════ Local effects (region / cell) ═══════════
 * Region and cell effects reuse the studio's own effect registry (src/gradient/engine/effects.ts): no second effect engine. The
 * registry's canvas filter strings (blur, brightness, contrast, saturation, hue, grayscale, bloom, colour bleed, colour drift) are
 * applied to a copy of the rendered mesh, masked by the exact curved outline of the region's cells, and composited back. Effects
 * that only exist as SVG filters (grain, turbulence, iridescence …) cannot run on a canvas and are skipped here; they remain
 * available on the whole layer, where the layer's own effect stack drives them.
 */

export interface LocalEffectsReport { applied: number; skipped: string[] }

/** Canvas filter for an effect, with every px length scaled to the render size. '' when the effect has no canvas form. */
export function canvasFilterOf(e: NetEffect, scale: number): string {
  const def = EFFECTS[e.type];
  if (!def || !e.enabled) return '';
  const params: Record<string, number> = {};
  for (const p of def.params) params[p.key] = e.params[p.key] ?? p.def;
  return def.canvas(params).replace(/(-?\d*\.?\d+)px/g, (_m, n: string) => `${Math.round(parseFloat(n) * scale * 100) / 100}px`);
}

interface Job { cells: ReadonlySet<string>; effects: readonly NetEffect[]; opacity: number; feather: number; expand: number; name: string }

function jobsOf(net: NetMesh): Job[] {
  const jobs: Job[] = [];
  for (const g of net.regions) if (g.visible && g.effects.some(e => e.enabled)) jobs.push({ cells: new Set(g.cells), effects: g.effects, opacity: g.opacity, feather: g.feather, expand: g.expand, name: g.name });
  for (const [key, c] of Object.entries(net.cells ?? {})) if (c.effects?.some(e => e.enabled)) jobs.push({ cells: new Set([key]), effects: c.effects, opacity: 1, feather: 0, expand: 0, name: 'cell' });
  return jobs;
}
export const hasLocalEffects = (net: NetMesh) => jobsOf(net).length > 0;

function maskPath(ctx: CanvasRenderingContext2D, scene: Scene, cells: ReadonlySet<string>) {
  ctx.beginPath();
  for (const cell of scene.cells) {
    if (!cells.has(cell.key)) continue;
    const { nu, nv, xy } = cell, stride = nu + 1, pts: number[] = [];
    for (let q = 0; q <= nu; q++) pts.push(xy[q * 2], xy[q * 2 + 1]);
    for (let k = 1; k <= nv; k++) pts.push(xy[(k * stride + nu) * 2], xy[(k * stride + nu) * 2 + 1]);
    for (let q = nu - 1; q >= 0; q--) pts.push(xy[(nv * stride + q) * 2], xy[(nv * stride + q) * 2 + 1]);
    for (let k = nv - 1; k >= 1; k--) pts.push(xy[(k * stride) * 2], xy[(k * stride) * 2 + 1]);
    let area = 0;
    for (let i = 0, n = pts.length / 2; i < n; i++) { const j = (i + 1) % n; area += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1]; }
    const n = pts.length / 2;
    // every outline is wound the same way, so a folded (reversed) patch cannot cancel its neighbours out of the union
    for (let i = 0; i < n; i++) { const p = area < 0 ? n - 1 - i : i; if (i === 0) ctx.moveTo(pts[p * 2], pts[p * 2 + 1]); else ctx.lineTo(pts[p * 2], pts[p * 2 + 1]); }
    ctx.closePath();
  }
}

const make = (w: number, h: number): HTMLCanvasElement => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

/** Applies every region / cell effect of the mesh on top of what is already drawn in `ctx` (a w × h canvas). `scale` = render px per project px. */
export function applyLocalEffects(ctx: CanvasRenderingContext2D, net: NetMesh, scene: Scene, w: number, h: number, scale: number): LocalEffectsReport {
  const report: LocalEffectsReport = { applied: 0, skipped: [] };
  for (const job of jobsOf(net)) {
    const filters: string[] = [];
    for (const e of job.effects) { const f = canvasFilterOf(e, scale); if (f) filters.push(f); else if (e.enabled) report.skipped.push(e.type); }
    if (!filters.length) continue;
    // mask: the union of the cells' outlines, optionally grown / shrunk and feathered
    const mask = make(w, h), m = mask.getContext('2d');
    if (!m) continue;
    m.fillStyle = '#fff'; m.strokeStyle = '#fff'; m.lineJoin = 'round';
    maskPath(m, scene, job.cells); m.fill('nonzero');
    const grow = job.expand * scale;
    if (grow > 0) { m.lineWidth = grow * 2; m.stroke(); }
    else if (grow < 0) { m.globalCompositeOperation = 'destination-out'; m.lineWidth = -grow * 2; maskPath(m, scene, job.cells); m.stroke(); m.globalCompositeOperation = 'source-over'; }
    let softMask: HTMLCanvasElement = mask;
    if (job.feather > 0) {
      // one grid cell is roughly the feather's full width
      const approx = Math.max(w, h) / Math.max(net.rows.length, net.cols.length), blur = Math.max(0.5, job.feather * approx * 0.35);
      softMask = make(w, h); const sm = softMask.getContext('2d')!; sm.filter = `blur(${Math.round(blur * 10) / 10}px)`; sm.drawImage(mask, 0, 0);
    }
    const work = make(w, h), wc = work.getContext('2d');
    if (!wc) continue;
    wc.filter = filters.join(' '); wc.drawImage(ctx.canvas, 0, 0); wc.filter = 'none';
    wc.globalCompositeOperation = 'destination-in'; wc.drawImage(softMask, 0, 0);
    ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, job.opacity)); ctx.drawImage(work, 0, 0); ctx.restore();
    report.applied++;
  }
  return report;
}
