import { hexToUnit, type Vec3 } from '../engine/colorScience';
import { CH, buildColorField, gradeOf, gradeRgb, isIdentityGrade, type Grade } from './color';
import { compileDeform, displace, type Compiled } from './deform';
import { applyDepth, type SceneDepth } from './depth';
import { cubicAt, cubicLength, type Cubic } from './geometry';
import { effectLook, shapeAmount } from './fx';
import { resolveGrid } from './grid';
import { shaderMotionEnabled } from './animation';
import { buildRegionRuntime, cellIndex, type RegionRuntime } from './regions';
import { resolveRelief, type ResolvedRelief } from './reliefRender';
import { cellKey, netFxOf, type NetMesh } from './types';

/* ═══════════ Scene: tessellated, coloured patches ═══════════
 * The mesh becomes one grid of vertices per cell. Cells in the same row band share the same number of divisions along v, cells in
 * the same column band the same number along u, and a cell's boundary vertices are copied from the sampled shared edge curves (never
 * re-derived from the patch formula). So two neighbouring cells hold bit-identical vertices along their common edge and the
 * rasteriser cannot open a crack or a T-junction between them, however the nodes and handles are placed.
 */

export interface RenderOpts {
  /** 'draft' tessellates coarsely and never supersamples (interaction); 'full' is export quality */
  quality?: 'draft' | 'full';
  /** target quad size in output px (default 3.2 full / 9 draft) */
  target?: number;
  /** supersampling factor (default: 2 for full when the image is small enough, otherwise 1) */
  ss?: 1 | 2;
  /** seconds, drives animated deformations */
  time?: number;
  /** Include per-node shader motion influence for a grid mesh's shader source. */
  animationMask?: boolean;
  /** upper bound of tessellated quads (safety net for extreme zoom / huge canvases) */
  maxQuads?: number;
  /** sub-samples per pixel along each axis for the surface layer (default: 1 draft, 2 full when the image is small enough) */
  reliefSs?: 1 | 2 | 3;
}

export interface CellMesh {
  key: string; i: number; j: number; nu: number; nv: number;
  /** vertex positions in output px, [(k * (nu+1) + i) * 2] */
  xy: Float64Array;
  /** premultiplied r, g, b, alpha, grain·alpha per vertex (then soften·alpha and glow·alpha when the scene has them, then surface·alpha when the surface layer is limited to nodes), [(k * (nu+1) + i) * scene.stride] */
  col: Float32Array;
  /** Shader-motion influence at each vertex, interpolated from the four nodes of the cell. */
  motion?: Float32Array;
  /** fold & depth data per vertex (DEP floats each, see depth.ts): height in px, visible normal x / y, back-ness, fold influence. Absent when the scene has no depth. */
  dep?: Float32Array;
  /** Per-node layer-effect and texture amounts, when either system is scoped to nodes. */
  nodeFx?: Float32Array;
  minX: number; minY: number; maxX: number; maxY: number;
}

export interface SceneStats { quads: number; vertices: number; bad: number }
/** How the finishing pass treats the per-vertex effect amounts (all sizes in output px). */
export interface SceneLook {
  /** grain size, 1 = per pixel */
  grainPx: number;
  /** Gaussian sigma of Soften / Glow; 0 = that effect is not used by any node */
  softenSigma: number; glowSigma: number;
}
export interface Scene {
  w: number; h: number; cells: CellMesh[]; base: Vec3 | null; seed: number; dither: boolean; stats: SceneStats;
  /** whole-mesh grain amount before per-vertex adjustments (used by the final pass for pixels no patch covers) */
  grain: number;
  /** floats per vertex in CellMesh.col: 5, 7 when Soften / Glow amounts are carried too, 8 when the surface layer is limited to the nodes that carry it */
  stride: 5 | 7 | 8;
  look: SceneLook;
  /** the 3D surface layer to lay over the finished colour picture; null = none */
  relief: ResolvedRelief | null;
  /** the fold & depth engine's result; null = cells are painted in grid order (no folds, nothing turned over, or switched off) */
  depth: SceneDepth | null;
}

const h00 = (t: number) => (2 * t - 3) * t * t + 1;
const h01 = (t: number) => (3 - 2 * t) * t * t;

function sampleCubic(c: Cubic, n: number): Float64Array {
  const a = new Float64Array((n + 1) * 2);
  for (let k = 0; k <= n; k++) { const p = cubicAt(c, k / n); a[2 * k] = p.x; a[2 * k + 1] = p.y; }
  return a;
}

export function buildScene(net: NetMesh, w: number, h: number, opts: RenderOpts = {}): Scene {
  const f = { w, h }, g = resolveGrid(net, f), { nr, nc } = g, draft = opts.quality === 'draft', time = opts.time ?? 0;
  const target = Math.max(0.75, (opts.target ?? (draft ? 9 : 3.2)) / net.surface.detail);
  const nu = new Array<number>(nc - 1).fill(2), nv = new Array<number>(nr - 1).fill(2);
  for (let c = 0; c < nc - 1; c++) { let m = 0; for (let r = 0; r < nr; r++) m = Math.max(m, cubicLength(g.hE[r * (nc - 1) + c], 24)); nu[c] = Math.max(2, Math.ceil(m / target)); }
  for (let r = 0; r < nr - 1; r++) { let m = 0; for (let c = 0; c < nc; c++) m = Math.max(m, cubicLength(g.vE[r * nc + c], 24)); nv[r] = Math.max(2, Math.ceil(m / target)); }
  const maxQuads = opts.maxQuads ?? (draft ? 60000 : 600000);
  const total = nu.reduce((a, b) => a + b, 0) * nv.reduce((a, b) => a + b, 0);
  if (total > maxQuads) {
    const k = Math.sqrt(maxQuads / total);
    for (let c = 0; c < nc - 1; c++) nu[c] = Math.max(2, Math.floor(nu[c] * k));
    for (let r = 0; r < nr - 1; r++) nv[r] = Math.max(2, Math.floor(nv[r] * k));
  }
  const hS: Float64Array[] = new Array(nr * (nc - 1)), vS: Float64Array[] = new Array((nr - 1) * nc);
  for (let r = 0; r < nr; r++) for (let c = 0; c < nc - 1; c++) hS[r * (nc - 1) + c] = sampleCubic(g.hE[r * (nc - 1) + c], nu[c]);
  for (let r = 0; r < nr - 1; r++) for (let c = 0; c < nc; c++) vS[r * nc + c] = sampleCubic(g.vE[r * nc + c], nv[r]);

  const field = buildColorField(net, g), regions = buildRegionRuntime(net);
  // node effects: amounts come out of the colour field as extra channels (they flow exactly like the colour) and are shaped by `reach`
  const look = effectLook(net, w), gI = field.fx.indexOf('grain'), sI = field.fx.indexOf('soften'), lI = field.fx.indexOf('glow');
  const relief = resolveRelief(net, w, h, { time, quality: opts.quality, ss: opts.reliefSs }), rI = relief?.maskNodes ? field.fx.indexOf('relief') : -1;
  const fxLook = netFxOf(net), effectFx = fxLook.scope === 'nodes' ? field.fx.indexOf('effects') : -1, textureFx = fxLook.scope === 'nodes' ? field.fx.indexOf('texture') : -1;
  const stride: 5 | 7 | 8 = relief?.maskNodes ? 8 : sI >= 0 || lI >= 0 ? 7 : 5, fxMax = field.fxMax;
  const amount = (q: number) => (q < 0 ? 0 : shapeAmount(enc[CH + q], fxMax[q], look.reachP));
  // the surface follows the colour blend exactly (no reach shaping): a node either carries it or not
  const reliefAmount = () => (rI < 0 ? 0 : Math.min(1, Math.max(0, enc[CH + rI])));
  const globalGrade: Grade = { brightness: net.color.brightness, contrast: net.color.contrast, saturation: net.color.saturation, hue: net.color.hue, gamma: net.color.gamma };
  const globalActive = !isIdentityGrade(globalGrade);
  const adj = net.regions.filter(r => r.visible && r.opacity > 0 && Object.keys(r.adjust).length).map(r => ({ rt: regions.get(r.id)!, grade: gradeOf(r.adjust), grain: r.adjust.grain ?? 0 }));
  const deforms: { c: Compiled; mask: RegionRuntime | null }[] = net.deform.filter(d => d.enabled && d.influence > 0 && d.strength > 0)
    .map(d => ({ c: compileDeform(d, f), mask: d.mask ? regions.get(d.mask) ?? null : null }));
  // a cell's own grain bleeds softly into the neighbouring cells (every node takes the strongest grain of the cells around it and the
  // surface blends those corners), so it fades out instead of ending sharply at the cell outline
  let cellGrain: Float32Array | null = null;
  if (net.cells) {
    for (const [key, cg] of Object.entries(net.cells)) {
      if (!(cg.grain && cg.grain > 0)) continue;
      const at = cellIndex(net, key);
      if (!at) continue;
      cellGrain ??= new Float32Array(nr * nc);
      for (const k of [at.i * nc + at.j, at.i * nc + at.j + 1, (at.i + 1) * nc + at.j, (at.i + 1) * nc + at.j + 1]) if (cg.grain > cellGrain[k]) cellGrain[k] = cg.grain;
    }
  }
  const cells: CellMesh[] = [];
  const stats: SceneStats = { quads: 0, vertices: 0, bad: 0 };
  const enc = new Float64Array(field.channels), out2 = [0, 0];
  let cornerBuf = new Float64Array(0);

  for (let i = 0; i < nr - 1; i++) for (let j = 0; j < nc - 1; j++) {
    const nuj = nu[j], nvi = nv[i], key = cellKey(net.rows[i], net.cols[j]), cstride = nuj + 1, count = cstride * (nvi + 1);
    const T = hS[i * (nc - 1) + j], B = hS[(i + 1) * (nc - 1) + j], L = vS[i * nc + j], R = vS[i * nc + j + 1];
    const P00 = g.P[i * nc + j], P10 = g.P[i * nc + j + 1], P01 = g.P[(i + 1) * nc + j], P11 = g.P[(i + 1) * nc + j + 1];
    const xy = new Float64Array(count * 2), col = new Float32Array(count * stride);
    const nodeFx = effectFx >= 0 || textureFx >= 0 ? new Float32Array(count * 2) : undefined;
    const motion = opts.animationMask ? new Float32Array(count) : undefined;
    const motionCorners = motion ? [
      Number(shaderMotionEnabled(net, i, j)), Number(shaderMotionEnabled(net, i, j + 1)),
      Number(shaderMotionEnabled(net, i + 1, j)), Number(shaderMotionEnabled(net, i + 1, j + 1)),
    ] : null;
    for (let k = 0; k <= nvi; k++) {
      const v = k / nvi;
      for (let q = 0; q <= nuj; q++) {
        const u = q / nuj, o = (k * cstride + q) * 2;
        if (k === 0) { xy[o] = T[2 * q]; xy[o + 1] = T[2 * q + 1]; }
        else if (k === nvi) { xy[o] = B[2 * q]; xy[o + 1] = B[2 * q + 1]; }
        else if (q === 0) { xy[o] = L[2 * k]; xy[o + 1] = L[2 * k + 1]; }
        else if (q === nuj) { xy[o] = R[2 * k]; xy[o + 1] = R[2 * k + 1]; }
        else {
          const a = (1 - u) * (1 - v), b = u * (1 - v), c = (1 - u) * v, d = u * v;
          xy[o] = (1 - v) * T[2 * q] + v * B[2 * q] + (1 - u) * L[2 * k] + u * R[2 * k] - (a * P00.x + b * P10.x + c * P01.x + d * P11.x);
          xy[o + 1] = (1 - v) * T[2 * q + 1] + v * B[2 * q + 1] + (1 - u) * L[2 * k + 1] + u * R[2 * k + 1] - (a * P00.y + b * P10.y + c * P01.y + d * P11.y);
        }
      }
    }
    // per-cell corner weights of every region we need (adjust + deform masks)
    const cornerW = (rt: RegionRuntime, field: Float32Array) => { void rt; return [field[i * nc + j], field[i * nc + j + 1], field[(i + 1) * nc + j], field[(i + 1) * nc + j + 1]]; };
    const sourceXY = deforms.some(({ c }) => c.d.composition && c.d.composition !== 'sequential') ? new Float64Array(xy) : null;
    if (deforms.length) {
      for (const { c, mask } of deforms) {
        const cw = mask ? cornerW(mask, mask.fraction) : null;
        if (cw && cw[0] + cw[1] + cw[2] + cw[3] === 0) continue;
        for (let k = 0; k <= nvi; k++) {
          const v = k / nvi, fv0 = h00(v), fv1 = h01(v);
          for (let q = 0; q <= nuj; q++) {
            const o = (k * cstride + q) * 2, x = xy[o], y = xy[o + 1];
            // Deformations operate on tessellated interior points, not the mesh boundary.
            if (k === 0 || k === nvi || q === 0 || q === nuj) continue;
            const mode = c.d.composition ?? 'sequential';
            const inputX = mode === 'sequential' ? x : sourceXY?.[o] ?? x;
            const inputY = mode === 'sequential' ? y : sourceXY?.[o + 1] ?? y;
            displace(c, inputX, inputY, time, out2);
            let wgt = 1;
            if (cw) { const u = q / nuj, fu0 = h00(u), fu1 = h01(u); wgt = fu0 * fv0 * cw[0] + fu1 * fv0 * cw[1] + fu0 * fv1 * cw[2] + fu1 * fv1 * cw[3]; }
            const nx = mode === 'additive' ? x + (out2[0] - inputX) * wgt
              : mode === 'replace' ? inputX + (out2[0] - inputX) * wgt
                : x + (out2[0] - x) * wgt;
            const ny = mode === 'additive' ? y + (out2[1] - inputY) * wgt
              : mode === 'replace' ? inputY + (out2[1] - inputY) * wgt
                : y + (out2[1] - y) * wgt;
            if (Number.isFinite(nx) && Number.isFinite(ny)) { xy[o] = nx; xy[o + 1] = ny; } else stats.bad++;
          }
        }
      }
    }
    // region weight setup for this cell
    const cellGrade = net.cells?.[key];
    const activeAdj = adj.map(a => ({ a, inside: a.rt.cells.has(key), cw: cornerW(a.rt, a.rt.grown) })).filter(e => e.inside || e.cw[0] + e.cw[1] + e.cw[2] + e.cw[3] > 0);
    const cellG = cellGrade ? gradeOf(cellGrade) : null, cellActive = cellG && !isIdentityGrade(cellG);
    const cg = cellGrain ? [cellGrain[i * nc + j], cellGrain[i * nc + j + 1], cellGrain[(i + 1) * nc + j], cellGrain[(i + 1) * nc + j + 1]] : null;
    const cgActive = !!cg && cg[0] + cg[1] + cg[2] + cg[3] > 0;
    const cc = field.cell(i, j);
    if (cornerBuf.length < 3) cornerBuf = new Float64Array(3);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k <= nvi; k++) {
      const v = k / nvi, fv0 = h00(v), fv1 = h01(v);
      for (let q = 0; q <= nuj; q++) {
        const u = q / nuj, vi = k * cstride + q, o = vi * 2, c5 = vi * stride;
        if (motion && motionCorners) {
          motion[vi] = (1 - u) * (1 - v) * motionCorners[0] + u * (1 - v) * motionCorners[1]
            + (1 - u) * v * motionCorners[2] + u * v * motionCorners[3];
        }
        const x = xy[o], y = xy[o + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        cc.at(u, v, enc);
        if (nodeFx) {
          nodeFx[vi * 2] = amount(effectFx);
          nodeFx[vi * 2 + 1] = amount(textureFx);
        }
        let rgb = field.decode(enc);
        const alpha = enc[3] < 0 ? 0 : enc[3] > 1 ? 1 : enc[3];
        let grain = net.color.grain + amount(gI);
        if (globalActive) rgb = gradeRgb(rgb, globalGrade);
        const fu0 = h00(u), fu1 = h01(u);
        if (activeAdj.length) {
          for (const e of activeAdj) {
            const crisp = e.inside ? 1 : 0, smooth = fu0 * fv0 * e.cw[0] + fu1 * fv0 * e.cw[1] + fu0 * fv1 * e.cw[2] + fu1 * fv1 * e.cw[3];
            const wt = (crisp + (smooth - crisp) * e.a.rt.region.feather) * e.a.rt.region.opacity;
            if (wt <= 0) continue;
            if (!isIdentityGrade(e.a.grade)) { const gr = gradeRgb(rgb, e.a.grade); rgb = [rgb[0] + (gr[0] - rgb[0]) * wt, rgb[1] + (gr[1] - rgb[1]) * wt, rgb[2] + (gr[2] - rgb[2]) * wt]; }
            grain += e.a.grain * wt;
          }
        }
        if (cellActive) rgb = gradeRgb(rgb, cellG!);
        if (cgActive) grain += fu0 * fv0 * cg![0] + fu1 * fv0 * cg![1] + fu0 * fv1 * cg![2] + fu1 * fv1 * cg![3];
        grain = grain < 0 ? 0 : grain > 1 ? 1 : grain;
        col[c5] = rgb[0] * alpha; col[c5 + 1] = rgb[1] * alpha; col[c5 + 2] = rgb[2] * alpha; col[c5 + 3] = alpha; col[c5 + 4] = grain * alpha;
        if (stride >= 7) { col[c5 + 5] = amount(sI) * alpha; col[c5 + 6] = amount(lI) * alpha; }
        if (stride === 8) col[c5 + 7] = reliefAmount() * alpha;
      }
    }
    stats.quads += nuj * nvi; stats.vertices += count;
    cells.push({ key, i, j, nu: nuj, nv: nvi, xy, col, ...(motion ? { motion } : {}), ...(nodeFx ? { nodeFx } : {}), minX, minY, maxX, maxY });
  }
  // fold & depth: heights, normals and facing for every vertex, and the light that follows from them (null when there is nothing to do)
  const depth = opts.animationMask ? null : applyDepth(net, cells, stride, w, h, nr, nc);
  return {
    w, h, cells, base: net.base ? hexToUnit(net.base) : null, seed: net.seed, dither: net.color.dither, stats, grain: net.color.grain, stride,
    look: { grainPx: look.grainPx, softenSigma: sI >= 0 ? look.softenSigma : 0, glowSigma: lI >= 0 ? look.glowSigma : 0 },
    relief, depth,
  };
}
