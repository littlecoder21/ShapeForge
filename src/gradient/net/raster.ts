import { ditherAt } from '../engine/colorScience';
import { DEP, NO_Z, shadeDepth } from './depth';
import { hash2 } from '../engine/fieldNoise';
import { GLOW_GAIN, averageLow, blurImage, brightPass, grainNoise, grainTone, lowFactor, makeLow, sampleLow, type LowRes } from './fx';
import { createReliefPass } from './reliefRender';
import type { CellMesh, RenderOpts, Scene } from './scene';
import { buildScene } from './scene';
import type { NetMesh } from './types';

/* ═══════════ Rasteriser ═══════════
 * Gouraud triangles in fixed point (1/256 px) with the top-left fill rule: two triangles sharing an edge cover every sample exactly
 * once, so there are no cracks and no double-blended seams between neighbouring patches. A mesh with no folds and nothing turned over
 * paints its cells in grid order (the later cell sits on top where a patch overlaps its neighbour). A mesh with folds, or whose handles
 * turn part of the sheet over, carries a height per vertex (depth.ts) and is painted with a per-sample depth buffer instead: opaque samples
 * first, then translucent ones tested against them, so the frontmost surface covers the rear one wherever they overlap, whatever the
 * order of the cells. The lit, shadowed and occluded finish of those meshes is a pass over the finished picture and its depth image.
 * Colours accumulate in float (premultiplied) so large soft gradients never band; a final pass adds the node effects (soften, glow),
 * film grain and dither.
 *
 * Every vertex carries 5 floats (r, g, b, alpha, grain·alpha) and, when a node uses Soften or Glow, 2 more (soften·alpha, glow·alpha). A
 * surface layer that is limited to the nodes carrying it adds an 8th (surface·alpha).
 * Those amounts are interpolated across each triangle like the colour is, so an effect fades smoothly with the colour it belongs to.
 * The 3D surface layer (reliefRender.ts) is a pass over the finished picture: when a scene has one, the strips are collected into a float
 * picture first and the glass pass shades it before grain and dither are added.
 */

const FX = 256;

/** Draws one triangle into rows [rowA, rowB) of the accumulation buffer (sample space, strip-relative rows). `S` is the vertex stride (5, 7 or 8). */
function fillTriangle(acc: Float32Array, W: number, S: number, rowA: number, rowB: number,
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
  const wide = S >= 7, rel = S === 8;
  const sfa = wide ? col[c0 + 5] : 0, gla = wide ? col[c0 + 6] : 0, sfb = wide ? col[c1 + 5] : 0, glb = wide ? col[c1 + 6] : 0, sfc = wide ? col[c2 + 5] : 0, glc = wide ? col[c2 + 6] : 0;
  const rla = rel ? col[c0 + 7] : 0, rlb = rel ? col[c1 + 7] : 0, rlc = rel ? col[c2 + 7] : 0;
  let drew = false;
  for (let y = minY; y <= maxY; y++) {
    let e0 = r0, e1 = r1, e2 = r2;
    for (let x = minX; x <= maxX; x++) {
      if (e0 + bias0 >= 0 && e1 + bias1 >= 0 && e2 + bias2 >= 0) {
        const l0 = e0 * inv, l1 = e1 * inv, l2 = e2 * inv;
        const a = l0 * aa + l1 * ab + l2 * ac, o = ((y - rowA) * W + x) * S;
        const r = l0 * ra + l1 * rb + l2 * rc, g = l0 * ga + l1 * gb + l2 * gc, b = l0 * ba + l1 * bb + l2 * bc, n = l0 * na + l1 * nb + l2 * nc;
        if (a >= 0.9999) {
          acc[o] = r; acc[o + 1] = g; acc[o + 2] = b; acc[o + 3] = a; acc[o + 4] = n;
          if (wide) { acc[o + 5] = l0 * sfa + l1 * sfb + l2 * sfc; acc[o + 6] = l0 * gla + l1 * glb + l2 * glc; }
          if (rel) acc[o + 7] = l0 * rla + l1 * rlb + l2 * rlc;
        } else {
          const k = 1 - a;
          acc[o] = r + acc[o] * k; acc[o + 1] = g + acc[o + 1] * k; acc[o + 2] = b + acc[o + 2] * k; acc[o + 3] = a + acc[o + 3] * k; acc[o + 4] = n + acc[o + 4] * k;
          if (wide) { acc[o + 5] = l0 * sfa + l1 * sfb + l2 * sfc + acc[o + 5] * k; acc[o + 6] = l0 * gla + l1 * glb + l2 * glc + acc[o + 6] * k; }
          if (rel) acc[o + 7] = l0 * rla + l1 * rlb + l2 * rlc + acc[o + 7] * k;
        }
        drew = true;
      }
      e0 += A0 * FX; e1 += A1 * FX; e2 += A2 * FX;
    }
    r0 += B0 * FX; r1 += B1 * FX; r2 += B2 * FX;
  }
  return drew;
}

/** fillTriangle with a depth test: `za…zc` are the vertex heights (larger = nearer). pass 1 draws only opaque samples (alpha ≥ 0.9999) and
 *  writes their height; pass 2 draws the translucent ones where they are not behind an opaque surface (they write a height only when they
 *  are mostly solid). Equal heights let the later cell win, so a sheet without any height behaves exactly like the grid-order painter. */
function fillTriangleZ(acc: Float32Array, zbuf: Float32Array, W: number, S: number, rowA: number, rowB: number, pass: 1 | 2,
  x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, col: Float32Array, c0: number, c1: number, c2: number, za: number, zb: number, zc: number): boolean {
  let X0 = Math.round(x0 * FX), Y0 = Math.round(y0 * FX), X1 = Math.round(x1 * FX), Y1 = Math.round(y1 * FX), X2 = Math.round(x2 * FX), Y2 = Math.round(y2 * FX);
  let area = (X1 - X0) * (Y2 - Y0) - (X2 - X0) * (Y1 - Y0);
  if (area === 0) return false;
  if (area < 0) { let t = X1; X1 = X2; X2 = t; t = Y1; Y1 = Y2; Y2 = t; const tc = c1; c1 = c2; c2 = tc; const tz = zb; zb = zc; zc = tz; area = -area; }
  const minX = Math.max(0, Math.floor(Math.min(X0, X1, X2) / FX)), maxX = Math.min(W - 1, Math.ceil(Math.max(X0, X1, X2) / FX));
  const minY = Math.max(rowA, Math.floor(Math.min(Y0, Y1, Y2) / FX)), maxY = Math.min(rowB - 1, Math.ceil(Math.max(Y0, Y1, Y2) / FX));
  if (minX > maxX || minY > maxY) return false;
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
  const wide = S >= 7, rel = S === 8;
  const sfa = wide ? col[c0 + 5] : 0, gla = wide ? col[c0 + 6] : 0, sfb = wide ? col[c1 + 5] : 0, glb = wide ? col[c1 + 6] : 0, sfc = wide ? col[c2 + 5] : 0, glc = wide ? col[c2 + 6] : 0;
  const rla = rel ? col[c0 + 7] : 0, rlb = rel ? col[c1 + 7] : 0, rlc = rel ? col[c2 + 7] : 0;
  let drew = false;
  for (let y = minY; y <= maxY; y++) {
    let e0 = r0, e1 = r1, e2 = r2;
    for (let x = minX; x <= maxX; x++) {
      if (e0 + bias0 >= 0 && e1 + bias1 >= 0 && e2 + bias2 >= 0) {
        const l0 = e0 * inv, l1 = e1 * inv, l2 = e2 * inv, zo = (y - rowA) * W + x, z = l0 * za + l1 * zb + l2 * zc;
        if (z >= zbuf[zo]) {
          const a = l0 * aa + l1 * ab + l2 * ac, o = zo * S;
          const r = l0 * ra + l1 * rb + l2 * rc, g = l0 * ga + l1 * gb + l2 * gc, b = l0 * ba + l1 * bb + l2 * bc, n = l0 * na + l1 * nb + l2 * nc;
          if (a >= 0.9999) {
            if (pass === 1) {
              acc[o] = r; acc[o + 1] = g; acc[o + 2] = b; acc[o + 3] = a; acc[o + 4] = n;
              if (wide) { acc[o + 5] = l0 * sfa + l1 * sfb + l2 * sfc; acc[o + 6] = l0 * gla + l1 * glb + l2 * glc; }
              if (rel) acc[o + 7] = l0 * rla + l1 * rlb + l2 * rlc;
              zbuf[zo] = z; drew = true;
            }
          } else if (pass === 2) {
            const k = 1 - a;
            acc[o] = r + acc[o] * k; acc[o + 1] = g + acc[o + 1] * k; acc[o + 2] = b + acc[o + 2] * k; acc[o + 3] = a + acc[o + 3] * k; acc[o + 4] = n + acc[o + 4] * k;
            if (wide) { acc[o + 5] = l0 * sfa + l1 * sfb + l2 * sfc + acc[o + 5] * k; acc[o + 6] = l0 * gla + l1 * glb + l2 * glc + acc[o + 6] * k; }
            if (rel) acc[o + 7] = l0 * rla + l1 * rlb + l2 * rlc + acc[o + 7] * k;
            if (a >= 0.5) zbuf[zo] = z;
            drew = true;
          }
        }
      }
      e0 += A0 * FX; e1 += A1 * FX; e2 += A2 * FX;
    }
    r0 += B0 * FX; r1 += B1 * FX; r2 += B2 * FX;
  }
  return drew;
}

function drawCell(acc: Float32Array, W: number, S: number, rowA: number, rowB: number, ss: number, cell: CellMesh) {
  if (cell.maxY * ss < rowA - 1 || cell.minY * ss > rowB + 1 || cell.maxX * ss < -1 || cell.minX * ss > W + 1) return;
  const { nu, nv, xy, col } = cell, stride = nu + 1;
  for (let k = 0; k < nv; k++) {
    for (let q = 0; q < nu; q++) {
      const i00 = k * stride + q, i10 = i00 + 1, i01 = i00 + stride, i11 = i01 + 1;
      const ax = xy[i00 * 2] * ss, ay = xy[i00 * 2 + 1] * ss, bx = xy[i10 * 2] * ss, by = xy[i10 * 2 + 1] * ss;
      const cx = xy[i01 * 2] * ss, cy = xy[i01 * 2 + 1] * ss, dx = xy[i11 * 2] * ss, dy = xy[i11 * 2 + 1] * ss;
      fillTriangle(acc, W, S, rowA, rowB, ax, ay, bx, by, dx, dy, col, i00 * S, i10 * S, i11 * S);
      fillTriangle(acc, W, S, rowA, rowB, ax, ay, dx, dy, cx, cy, col, i00 * S, i11 * S, i01 * S);
    }
  }
}

/** drawCell for a scene with depth: every triangle is depth-tested against `zbuf` (one float per sample, same layout as the accumulation rows). */
function drawCellZ(acc: Float32Array, zbuf: Float32Array, W: number, S: number, rowA: number, rowB: number, ss: number, cell: CellMesh, pass: 1 | 2) {
  if (cell.maxY * ss < rowA - 1 || cell.minY * ss > rowB + 1 || cell.maxX * ss < -1 || cell.minX * ss > W + 1) return;
  const { nu, nv, xy, col, dep } = cell, stride = nu + 1;
  if (!dep) return;
  for (let k = 0; k < nv; k++) {
    for (let q = 0; q < nu; q++) {
      const i00 = k * stride + q, i10 = i00 + 1, i01 = i00 + stride, i11 = i01 + 1;
      const ax = xy[i00 * 2] * ss, ay = xy[i00 * 2 + 1] * ss, bx = xy[i10 * 2] * ss, by = xy[i10 * 2 + 1] * ss;
      const cx = xy[i01 * 2] * ss, cy = xy[i01 * 2 + 1] * ss, dx = xy[i11 * 2] * ss, dy = xy[i11 * 2 + 1] * ss;
      const z00 = dep[i00 * DEP], z10 = dep[i10 * DEP], z01 = dep[i01 * DEP], z11 = dep[i11 * DEP];
      fillTriangleZ(acc, zbuf, W, S, rowA, rowB, pass, ax, ay, bx, by, dx, dy, col, i00 * S, i10 * S, i11 * S, z00, z10, z11);
      fillTriangleZ(acc, zbuf, W, S, rowA, rowB, pass, ax, ay, dx, dy, cx, cy, col, i00 * S, i11 * S, i01 * S, z00, z11, z01);
    }
  }
}

export interface RenderStats { quads: number; vertices: number; bad: number; ss: number; ms: number }

/** Output of the pixel resolve: straight r, g, b, alpha, then grain, soften, glow and surface amounts. */
const PX = new Float64Array(8), LOW = new Float64Array(8);

/** Averages the supersamples of output pixel (x, yRow) of the current strip and resolves alpha / base into PX. */
function resolvePixel(acc: Float32Array, W: number, S: number, ss: number, x: number, yRow: number, base: ArrayLike<number> | null, sceneGrain: number) {
  let r = 0, g = 0, b = 0, a = 0, n = 0, sf = 0, gl = 0, rl = 0;
  for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
    const o = ((yRow * ss + sy) * W + x * ss + sx) * S;
    r += acc[o]; g += acc[o + 1]; b += acc[o + 2]; a += acc[o + 3]; n += acc[o + 4];
    if (S >= 7) { sf += acc[o + 5]; gl += acc[o + 6]; }
    if (S === 8) rl += acc[o + 7];
  }
  const inv = 1 / (ss * ss);
  r *= inv; g *= inv; b *= inv; a *= inv; n *= inv; sf *= inv; gl *= inv; rl *= inv;
  let grain = a > 1e-6 ? n / a : sceneGrain, alpha = a;
  const covered = a > 1e-6;
  if (base) { const k = 1 - a; r += base[0] * k; g += base[1] * k; b += base[2] * k; alpha = 1; if (!covered) grain = sceneGrain; }
  else if (covered) { r /= a; g /= a; b /= a; }
  PX[0] = r; PX[1] = g; PX[2] = b; PX[3] = alpha; PX[4] = grain; PX[5] = covered ? sf / a : 0; PX[6] = covered ? gl / a : 0; PX[7] = covered ? rl / a : 0;
}

/** Film grain and dither, then the byte write. r, g, b are straight (not premultiplied). */
function putPixel(out: Uint8ClampedArray, scene: Scene, w: number, px: number, py: number, r: number, g: number, b: number, alpha: number, grain: number) {
  if (grain > 0 && alpha > 0) {
    const seed = scene.seed, amp = grain * grainTone(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const nz = grainNoise(px, py, seed, scene.look.grainPx) * amp * 0.2;
    r += nz + (hash2(px + 97, py + 13, seed + 3) - 0.5) * amp * 0.05;
    g += nz + (hash2(px + 31, py + 71, seed + 5) - 0.5) * amp * 0.05;
    b += nz + (hash2(px + 53, py + 29, seed + 7) - 0.5) * amp * 0.05;
  }
  const d = scene.dither ? ditherAt(px, py) / 255 : 0, o = (py * w + px) * 4;
  out[o] = (r + d) * 255 + 0.5; out[o + 1] = (g + d) * 255 + 0.5; out[o + 2] = (b + d) * 255 + 0.5; out[o + 3] = alpha * 255 + 0.5;
}

/** Rasterises a built scene to straight (non-premultiplied) RGBA bytes, w × h. */
export function rasterizeScene(scene: Scene, ss: 1 | 2): Uint8ClampedArray {
  const { w, h, stride: S, look } = scene, out = new Uint8ClampedArray(w * h * 4);
  const W = w * ss, rowsPerStrip = Math.max(1, Math.min(h, Math.floor(1_500_000 / (W * ss * S / 5 + 1) / ss)));
  const acc = new Float32Array(W * rowsPerStrip * ss * S);
  const base = scene.base, depth = scene.depth, zbuf = depth ? new Float32Array(W * rowsPerStrip * ss) : null;
  /** paints the scene strip by strip (bounded memory) and hands every finished strip to `each` */
  const strips = (each: (y0: number, rows: number) => void) => {
    for (let y0 = 0; y0 < h; y0 += rowsPerStrip) {
      const rows = Math.min(rowsPerStrip, h - y0), rowA = y0 * ss, rowB = (y0 + rows) * ss;
      acc.fill(0, 0, W * rows * ss * S);
      if (depth && zbuf) {
        zbuf.fill(-Infinity, 0, W * rows * ss);
        for (const cell of scene.cells) drawCellZ(acc, zbuf, W, S, rowA, rowB, ss, cell, 1);
        if (depth.translucent) for (const cell of scene.cells) drawCellZ(acc, zbuf, W, S, rowA, rowB, ss, cell, 2);
      } else for (const cell of scene.cells) drawCell(acc, W, S, rowA, rowB, ss, cell);
      each(y0, rows);
    }
  };

  // Soften and Glow need a blurred copy of the finished picture. It is blurred on a shrunken copy (cheap and memory-bounded) that a first
  // pass over the strips collects; the second pass below then blends it back in. Only scenes that use those two effects pay for the first pass.
  let softLow: LowRes | null = null, glowLow: LowRes | null = null;
  if (S >= 7 && (look.softenSigma > 0 || look.glowSigma > 0)) {
    const kS = lowFactor(look.softenSigma), kG = lowFactor(look.glowSigma);
    if (look.softenSigma > 0) softLow = makeLow(w, h, kS);
    if (look.glowSigma > 0) glowLow = makeLow(w, h, kG);
    strips((y0, rows) => {
      for (let y = 0; y < rows; y++) for (let x = 0; x < w; x++) {
        resolvePixel(acc, W, S, ss, x, y, base, scene.grain);
        // premultiplied colour (a base colour makes the picture opaque)
        const al = PX[3], r = base ? PX[0] : PX[0] * al, g = base ? PX[1] : PX[1] * al, b = base ? PX[2] : PX[2] * al, py = y0 + y;
        if (softLow) { const o = (((py / kS) | 0) * softLow.w + ((x / kS) | 0)) * 4, d = softLow.data; d[o] += r; d[o + 1] += g; d[o + 2] += b; d[o + 3] += al; }
        if (glowLow) { const o = (((py / kG) | 0) * glowLow.w + ((x / kG) | 0)) * 4, d = glowLow.data; d[o] += r; d[o + 1] += g; d[o + 2] += b; d[o + 3] += al; }
      }
    });
    if (softLow) { averageLow(softLow, w, h); softLow.data = blurImage(softLow.data, softLow.w, softLow.h, 4, look.softenSigma / kS); }
    if (glowLow) { averageLow(glowLow, w, h); brightPass(glowLow); glowLow.data = blurImage(glowLow.data, glowLow.w, glowLow.h, 4, look.glowSigma / kG); }
  }

  /** height of the visible surface at output pixel (x, yRow of the current strip): the mean over its samples, NO_Z where nothing is drawn */
  const zAt = (x: number, yRow: number): number => {
    if (!zbuf) return NO_Z;
    let sum = 0, n = 0;
    for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) { const z = zbuf[(yRow * ss + sy) * W + x * ss + sx]; if (z !== -Infinity) { sum += z; n++; } }
    return n ? sum / n : NO_Z;
  };

  // a surface layer shades the finished picture, which it needs as a whole (the glass bends what lies beside a pixel), so the strips are kept.
  // The fold & depth finish (shadows, occlusion) needs the whole picture and its depth image too.
  const relief = scene.relief, collect = !!relief || !!depth;
  const reliefSrc = collect ? new Float32Array(w * h * 4) : null, reliefAux = collect ? new Uint8Array(w * h * 2) : null, zImg = depth ? new Float32Array(w * h) : null;
  strips((y0, rows) => {
    for (let y = 0; y < rows; y++) {
      const py = y0 + y;
      for (let x = 0; x < w; x++) {
        resolvePixel(acc, W, S, ss, x, y, base, scene.grain);
        let r = PX[0], g = PX[1], b = PX[2];
        const alpha = PX[3], sf = PX[5], gl = PX[6];
        if (softLow && sf > 0.001 && alpha > 1e-4) {
          sampleLow(softLow, x, py, LOW);
          const a = LOW[3];
          if (a > 1e-4) { const k = 1 / a; r += (LOW[0] * k - r) * sf; g += (LOW[1] * k - g) * sf; b += (LOW[2] * k - b) * sf; }
        }
        if (glowLow && gl > 0.001 && alpha > 1e-4) {
          sampleLow(glowLow, x, py, LOW);
          const k = gl * GLOW_GAIN, br = LOW[0] * k, bg = LOW[1] * k, bb = LOW[2] * k;
          // screen blend: light is added without ever pushing a channel past white
          r = 1 - (1 - r) * (1 - (br > 1 ? 1 : br)); g = 1 - (1 - g) * (1 - (bg > 1 ? 1 : bg)); b = 1 - (1 - b) * (1 - (bb > 1 ? 1 : bb));
        }
        if (reliefSrc && reliefAux) {
          const i = (py * w + x) * 4, j = (py * w + x) * 2;
          reliefSrc[i] = r * alpha; reliefSrc[i + 1] = g * alpha; reliefSrc[i + 2] = b * alpha; reliefSrc[i + 3] = alpha;
          reliefAux[j] = Math.round((PX[4] < 0 ? 0 : PX[4] > 1 ? 1 : PX[4]) * 255); reliefAux[j + 1] = Math.round((PX[7] < 0 ? 0 : PX[7] > 1 ? 1 : PX[7]) * 255);
          if (zImg) zImg[py * w + x] = zAt(x, y);
        } else putPixel(out, scene, w, x, py, r, g, b, alpha, PX[4]);
      }
    }
  });
  if (depth && reliefSrc && zImg) {
    if (depth.cfg.debug === 'zbuffer') {
      // the depth buffer itself: near = light, far = dark
      const { zMin, zMax } = depth.stats, range = zMax - zMin;
      for (let i = 0; i < w * h; i++) {
        const a = reliefSrc[i * 4 + 3], z = zImg[i], t = z <= NO_Z / 2 ? 0 : range > 1e-9 ? 0.1 + 0.85 * ((z - zMin) / range) : 0.5;
        reliefSrc[i * 4] = t * a; reliefSrc[i * 4 + 1] = t * a; reliefSrc[i * 4 + 2] = t * a;
      }
    } else shadeDepth(reliefSrc, zImg, w, h, depth.cfg);
  }
  if (relief && reliefSrc && reliefAux) {
    const pass = createReliefPass(reliefSrc, reliefAux, relief), px = new Float64Array(4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      pass.shade(x, y, px);
      putPixel(out, scene, w, x, y, px[0], px[1], px[2], px[3], reliefAux[(y * w + x) * 2] / 255);
    }
  } else if (reliefSrc && reliefAux) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, a = reliefSrc[i + 3], k = a > 1e-6 ? 1 / a : 0;
      putPixel(out, scene, w, x, y, reliefSrc[i] * k, reliefSrc[i + 1] * k, reliefSrc[i + 2] * k, a, reliefAux[(y * w + x) * 2] / 255);
    }
  }
  return out;
}

/** Rasterises the node shader-motion influence into an RGBA mask at a bounded resolution. */
export function rasterizeAnimationMask(scene: Scene, maxEdge = 512): { data: Uint8ClampedArray; w: number; h: number } {
  const scale = Math.min(1, maxEdge / Math.max(scene.w, scene.h));
  const w = Math.max(1, Math.round(scene.w * scale)), h = Math.max(1, Math.round(scene.h * scale));
  const acc = new Float32Array(w * h * 5);
  for (const cell of scene.cells) {
    if (!cell.motion) throw new Error('Shader motion mask data was not included in the net scene');
    const vertices = cell.motion.length, colors = new Float32Array(vertices * 5);
    for (let i = 0; i < vertices; i++) {
      const offset = i * 5, value = cell.motion[i];
      colors[offset] = value; colors[offset + 1] = value; colors[offset + 2] = value;
      colors[offset + 3] = 1;
    }
    const stride = cell.nu + 1;
    for (let row = 0; row < cell.nv; row++) for (let col = 0; col < cell.nu; col++) {
      const i00 = row * stride + col, i10 = i00 + 1, i01 = i00 + stride, i11 = i01 + 1;
      const x0 = cell.xy[i00 * 2] * scale, y0 = cell.xy[i00 * 2 + 1] * scale;
      const x1 = cell.xy[i10 * 2] * scale, y1 = cell.xy[i10 * 2 + 1] * scale;
      const x2 = cell.xy[i01 * 2] * scale, y2 = cell.xy[i01 * 2 + 1] * scale;
      const x3 = cell.xy[i11 * 2] * scale, y3 = cell.xy[i11 * 2 + 1] * scale;
      fillTriangle(acc, w, 5, 0, h, x0, y0, x1, y1, x3, y3, colors, i00 * 5, i10 * 5, i11 * 5);
      fillTriangle(acc, w, 5, 0, h, x0, y0, x3, y3, x2, y2, colors, i00 * 5, i11 * 5, i01 * 5);
    }
  }
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const channel = Math.round(Math.max(0, Math.min(1, acc[i * 5])) * 255), offset = i * 4;
    data[offset] = channel; data[offset + 1] = channel; data[offset + 2] = channel; data[offset + 3] = 255;
  }
  return { data, w, h };
}

/** Rasterises the node-following layer-effect or texture amount into an alpha mask. */
export function rasterizeNodeFxMask(scene: Scene, key: 'effects' | 'texture', maxEdge = 512): { data: Uint8ClampedArray; w: number; h: number } {
  const scale = Math.min(1, maxEdge / Math.max(scene.w, scene.h));
  const w = Math.max(1, Math.round(scene.w * scale)), h = Math.max(1, Math.round(scene.h * scale)), S = 5;
  const acc = new Float32Array(w * h * S), zbuf = scene.depth ? new Float32Array(w * h).fill(-Infinity) : null, channel = key === 'effects' ? 0 : 1;
  for (const cell of scene.cells) {
    if (!cell.nodeFx) continue;
    const vertices = (cell.nu + 1) * (cell.nv + 1), colors = new Float32Array(vertices * S);
    for (let i = 0; i < vertices; i++) {
      const value = Math.max(0, Math.min(1, cell.nodeFx[i * 2 + channel]));
      colors[i * S] = value; colors[i * S + 1] = value; colors[i * S + 2] = value; colors[i * S + 3] = 1;
    }
    const stride = cell.nu + 1;
    for (let row = 0; row < cell.nv; row++) for (let col = 0; col < cell.nu; col++) {
      const i00 = row * stride + col, i10 = i00 + 1, i01 = i00 + stride, i11 = i01 + 1;
      const x0 = cell.xy[i00 * 2] * scale, y0 = cell.xy[i00 * 2 + 1] * scale;
      const x1 = cell.xy[i10 * 2] * scale, y1 = cell.xy[i10 * 2 + 1] * scale;
      const x2 = cell.xy[i01 * 2] * scale, y2 = cell.xy[i01 * 2 + 1] * scale;
      const x3 = cell.xy[i11 * 2] * scale, y3 = cell.xy[i11 * 2 + 1] * scale;
      if (zbuf && cell.dep) {
        const z00 = cell.dep[i00 * DEP], z10 = cell.dep[i10 * DEP], z01 = cell.dep[i01 * DEP], z11 = cell.dep[i11 * DEP];
        fillTriangleZ(acc, zbuf, w, S, 0, h, 1, x0, y0, x1, y1, x3, y3, colors, i00 * S, i10 * S, i11 * S, z00, z10, z11);
        fillTriangleZ(acc, zbuf, w, S, 0, h, 1, x0, y0, x3, y3, x2, y2, colors, i00 * S, i11 * S, i01 * S, z00, z11, z01);
      } else {
        fillTriangle(acc, w, S, 0, h, x0, y0, x1, y1, x3, y3, colors, i00 * S, i10 * S, i11 * S);
        fillTriangle(acc, w, S, 0, h, x0, y0, x3, y3, x2, y2, colors, i00 * S, i11 * S, i01 * S);
      }
    }
  }
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const o = i * S, p = i * 4, alpha = Math.max(0, Math.min(1, acc[o] * acc[o + 3]));
    data[p] = data[p + 1] = data[p + 2] = 255;
    data[p + 3] = Math.round(alpha * 255);
  }
  return { data, w, h };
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
