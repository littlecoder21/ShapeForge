import { ditherAt } from '../engine/colorScience';
import { hash2 } from '../engine/fieldNoise';
import type { CellMesh, RenderOpts, Scene } from './scene';
import { buildScene } from './scene';
import type { NetMesh } from './types';

/* ═══════════ Rasteriser ═══════════
 * Gouraud triangles in fixed point (1/256 px) with the top-left fill rule: two triangles sharing an edge cover every sample exactly
 * once, so there are no cracks and no double-blended seams between neighbouring patches. Cells are painted in grid order, so where
 * a patch folds over its neighbour the later one sits on top and the fold shows as a crisp edge (like folded fabric).
 * Colours accumulate in float (premultiplied) so large soft gradients never band; a final pass adds dither and grain.
 */

const FX = 256;
const CHANNELS = 5;

/** Draws one triangle into rows [rowA, rowB) of the accumulation buffer (sample space, strip-relative rows). */
function fillTriangle(acc: Float32Array, W: number, rowA: number, rowB: number,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, col: Float32Array, c0: number, c1: number, c2: number): boolean {
  let X0 = Math.round(x0 * FX), Y0 = Math.round(y0 * FX), X1 = Math.round(x1 * FX), Y1 = Math.round(y1 * FX), X2 = Math.round(x2 * FX), Y2 = Math.round(y2 * FX);
  let area = (X1 - X0) * (Y2 - Y0) - (X2 - X0) * (Y1 - Y0);
  if (area === 0) return false;
  if (area < 0) { let t = X1; X1 = X2; X2 = t; t = Y1; Y1 = Y2; Y2 = t; const tc = c1; c1 = c2; c2 = tc; area = -area; }
  const minX = Math.max(0, Math.floor(Math.min(X0, X1, X2) / FX)), maxX = Math.min(W - 1, Math.ceil(Math.max(X0, X1, X2) / FX));
  const minY = Math.max(rowA, Math.floor(Math.min(Y0, Y1, Y2) / FX)), maxY = Math.min(rowB - 1, Math.ceil(Math.max(Y0, Y1, Y2) / FX));
  if (minX > maxX || minY > maxY) return false;
  // edge functions: w2 on 0→1, w0 on 1→2, w1 on 2→0; tie-break by edge direction so a shared edge belongs to exactly one triangle
  const A2 = -(Y1 - Y0), B2 = X1 - X0, A0 = -(Y2 - Y1), B0 = X2 - X1, A1 = -(Y0 - Y2), B1 = X0 - X2;
  const bias2 = (Y1 - Y0 > 0 || (Y1 === Y0 && X1 - X0 < 0)) ? 0 : -1;
  const bias0 = (Y2 - Y1 > 0 || (Y2 === Y1 && X2 - X1 < 0)) ? 0 : -1;
  const bias1 = (Y0 - Y2 > 0 || (Y0 === Y2 && X0 - X2 < 0)) ? 0 : -1;
  const px0 = minX * FX + FX / 2, py0 = minY * FX + FX / 2;
  let r2 = B2 * (py0 - Y0) + A2 * (px0 - X0), r0 = B0 * (py0 - Y1) + A0 * (px0 - X1), r1 = B1 * (py0 - Y2) + A1 * (px0 - X2);
  const inv = 1 / area;
  const ra = col[c0], ga = col[c0 + 1], ba = col[c0 + 2], aa = col[c0 + 3], na = col[c0 + 4];
  const rb = col[c1], gb = col[c1 + 1], bb = col[c1 + 2], ab = col[c1 + 3], nb = col[c1 + 4];
  const rc = col[c2], gc = col[c2 + 1], bc = col[c2 + 2], ac = col[c2 + 3], nc = col[c2 + 4];
  let drew = false;
  for (let y = minY; y <= maxY; y++) {
    let e0 = r0, e1 = r1, e2 = r2;
    for (let x = minX; x <= maxX; x++) {
      if (e0 + bias0 >= 0 && e1 + bias1 >= 0 && e2 + bias2 >= 0) {
        const l0 = e0 * inv, l1 = e1 * inv, l2 = e2 * inv;
        const a = l0 * aa + l1 * ab + l2 * ac, o = ((y - rowA) * W + x) * CHANNELS;
        const r = l0 * ra + l1 * rb + l2 * rc, g = l0 * ga + l1 * gb + l2 * gc, b = l0 * ba + l1 * bb + l2 * bc, n = l0 * na + l1 * nb + l2 * nc;
        if (a >= 0.9999) { acc[o] = r; acc[o + 1] = g; acc[o + 2] = b; acc[o + 3] = a; acc[o + 4] = n; }
        else { const k = 1 - a; acc[o] = r + acc[o] * k; acc[o + 1] = g + acc[o + 1] * k; acc[o + 2] = b + acc[o + 2] * k; acc[o + 3] = a + acc[o + 3] * k; acc[o + 4] = n + acc[o + 4] * k; }
        drew = true;
      }
      e0 += A0 * FX; e1 += A1 * FX; e2 += A2 * FX;
    }
    r0 += B0 * FX; r1 += B1 * FX; r2 += B2 * FX;
  }
  return drew;
}

function drawCell(acc: Float32Array, W: number, rowA: number, rowB: number, ss: number, cell: CellMesh) {
  if (cell.maxY * ss < rowA - 1 || cell.minY * ss > rowB + 1 || cell.maxX * ss < -1 || cell.minX * ss > W + 1) return;
  const { nu, nv, xy, col } = cell, stride = nu + 1;
  for (let k = 0; k < nv; k++) {
    for (let q = 0; q < nu; q++) {
      const i00 = k * stride + q, i10 = i00 + 1, i01 = i00 + stride, i11 = i01 + 1;
      const ax = xy[i00 * 2] * ss, ay = xy[i00 * 2 + 1] * ss, bx = xy[i10 * 2] * ss, by = xy[i10 * 2 + 1] * ss;
      const cx = xy[i01 * 2] * ss, cy = xy[i01 * 2 + 1] * ss, dx = xy[i11 * 2] * ss, dy = xy[i11 * 2 + 1] * ss;
      fillTriangle(acc, W, rowA, rowB, ax, ay, bx, by, dx, dy, col, i00 * 5, i10 * 5, i11 * 5);
      fillTriangle(acc, W, rowA, rowB, ax, ay, dx, dy, cx, cy, col, i00 * 5, i11 * 5, i01 * 5);
    }
  }
}

export interface RenderStats { quads: number; vertices: number; bad: number; ss: number; ms: number }

/** Rasterises a built scene to straight (non-premultiplied) RGBA bytes, w × h. */
export function rasterizeScene(scene: Scene, ss: 1 | 2): Uint8ClampedArray {
  const { w, h } = scene, out = new Uint8ClampedArray(w * h * 4);
  const W = w * ss, rowsPerStrip = Math.max(1, Math.min(h, Math.floor(1_500_000 / (W * ss * CHANNELS / 5 + 1) / ss)));
  const acc = new Float32Array(W * rowsPerStrip * ss * CHANNELS);
  const base = scene.base, inv = 1 / (ss * ss), seed = scene.seed;
  for (let y0 = 0; y0 < h; y0 += rowsPerStrip) {
    const rows = Math.min(rowsPerStrip, h - y0), rowA = y0 * ss, rowB = (y0 + rows) * ss;
    acc.fill(0, 0, W * rows * ss * CHANNELS);
    for (const cell of scene.cells) drawCell(acc, W, rowA, rowB, ss, cell);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < w; x++) {
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
          const o = ((y * ss + sy) * W + x * ss + sx) * CHANNELS;
          r += acc[o]; g += acc[o + 1]; b += acc[o + 2]; a += acc[o + 3]; n += acc[o + 4];
        }
        r *= inv; g *= inv; b *= inv; a *= inv; n *= inv;
        let grain = a > 1e-6 ? n / a : scene.grain, alpha = a;
        if (base) { const k = 1 - a; r += base[0] * k; g += base[1] * k; b += base[2] * k; alpha = 1; if (a < 1e-6) grain = scene.grain; }
        else if (a > 1e-6) { r /= a; g /= a; b /= a; }
        const px = x, py = y0 + y;
        if (grain > 0 && alpha > 0) {
          const nz = (hash2(px, py, seed) + hash2(px, py, seed + 1) - 1) * grain * 0.2;
          r += nz + (hash2(px + 97, py + 13, seed + 3) - 0.5) * grain * 0.05;
          g += nz + (hash2(px + 31, py + 71, seed + 5) - 0.5) * grain * 0.05;
          b += nz + (hash2(px + 53, py + 29, seed + 7) - 0.5) * grain * 0.05;
        }
        const d = scene.dither ? ditherAt(px, py) / 255 : 0, o = (py * w + px) * 4;
        out[o] = (r + d) * 255 + 0.5; out[o + 1] = (g + d) * 255 + 0.5; out[o + 2] = (b + d) * 255 + 0.5; out[o + 3] = alpha * 255 + 0.5;
      }
    }
  }
  return out;
}

/** Renders a net mesh to RGBA bytes (pure CPU, runs in Node and in the browser). */
export function renderNetPixels(net: NetMesh, w: number, h: number, opts: RenderOpts = {}): { data: Uint8ClampedArray; stats: RenderStats; scene: Scene } {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  const scene = buildScene(net, w, h, opts);
  const ss = opts.ss ?? (opts.quality === 'draft' ? 1 : w * h <= 2_600_000 ? 2 : 1);
  const data = rasterizeScene(scene, ss);
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return { data, stats: { ...scene.stats, ss, ms: t1 - t0 }, scene };
}
