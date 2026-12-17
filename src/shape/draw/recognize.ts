import type { Point } from '../../lib/shape/geometry';
import { fitCurve, simplifyRdp } from '../text/freehand';

/* ═══════════ Stroke recognition: turn a wobbly hand-drawn stroke into a perfect shape ═══════════
 * Pure functions (no DOM, no React). `analyzeStroke` decides what the user probably meant and builds every sensible
 * "perfect" version; `perfect` forces one specific kind. Results are ordinary ShapeForge nodes (corner nodes for straight
 * edges, smooth nodes with explicit Bézier handles for round ones) so they stay fully editable.
 */

export type V = { x: number; y: number };
export type PerfectKind = 'smooth' | 'curve' | 'line' | 'polyline' | 'arc' | 'half' | 'circle' | 'ellipse' | 'rectangle' | 'square' | 'triangle' | 'polygon';

export interface Perfected {
  kind: PerfectKind;
  label: string;
  points: Point[];
  closed: boolean;
  /** how far the drawn stroke was from this shape, as a fraction of the stroke's size (0 = identical) */
  error: number;
}
export interface Analysis {
  closed: boolean;
  /** drawn length and bounding-box diagonal, in the units of the input */
  length: number;
  size: number;
  /** what the stroke most likely is, or null when it is a free-form curve */
  guess: PerfectKind | null;
  /** every applicable version, the guess first, "smooth" always present */
  options: Perfected[];
}

export const KIND_LABEL: Record<PerfectKind, string> = {
  smooth: 'Smooth', curve: 'Clean curve', line: 'Straight line', polyline: 'Straight edges', arc: 'Perfect arc', half: 'Half circle', circle: 'Perfect circle',
  ellipse: 'Perfect ellipse', rectangle: 'Rectangle', square: 'Square', triangle: 'Triangle', polygon: 'Polygon',
};

const KAPPA = 0.5522847498307936;
const TAU = Math.PI * 2;
const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y);
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a: V, k: number): V => ({ x: a.x * k, y: a.y * k });
const norm = (a: V): V => { const l = Math.hypot(a.x, a.y) || 1; return { x: a.x / l, y: a.y / l }; };
const corner = (p: V): Point => ({ x: p.x, y: p.y, mode: 'corner' });
const round2 = (n: number) => Math.round(n * 100) / 100;

/* ───────────────────────────── geometry helpers ───────────────────────────── */

export function polylineLength(points: readonly V[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += dist(points[i - 1], points[i]);
  return total;
}

/** Even arc-length resampling (endpoints kept). */
export function resample(points: readonly V[], count: number): V[] {
  const pts = points.filter((p, i) => i === 0 || dist(p, points[i - 1]) > 1e-9);
  if (pts.length < 2 || count < 2) return pts.map(p => ({ ...p }));
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + dist(pts[i - 1], pts[i]));
  const total = lens[lens.length - 1];
  const out: V[] = [];
  let j = 0;
  for (let k = 0; k < count; k++) {
    const target = total * k / (count - 1);
    while (j < lens.length - 2 && lens[j + 1] < target) j++;
    const seg = lens[j + 1] - lens[j] || 1;
    const t = Math.min(1, Math.max(0, (target - lens[j]) / seg));
    out.push({ x: pts[j].x + (pts[j + 1].x - pts[j].x) * t, y: pts[j].y + (pts[j + 1].y - pts[j].y) * t });
  }
  return out;
}

/** Light moving-average denoise that keeps both endpoints fixed. */
function denoise(points: readonly V[], passes = 2): V[] {
  let cur = points.map(p => ({ ...p }));
  for (let pass = 0; pass < passes; pass++) {
    const next = cur.map(p => ({ ...p }));
    for (let i = 1; i < cur.length - 1; i++) {
      next[i] = { x: (cur[i - 1].x + 2 * cur[i].x + cur[i + 1].x) / 4, y: (cur[i - 1].y + 2 * cur[i].y + cur[i + 1].y) / 4 };
    }
    cur = next;
  }
  return cur;
}

function bounds(points: readonly V[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY, diag: Math.hypot(maxX - minX, maxY - minY) };
}

/** Sum of the signed turning angles along the polyline (radians). */
function totalTurning(points: readonly V[]): number {
  let total = 0;
  for (let i = 2; i < points.length; i++) {
    const a = sub(points[i - 1], points[i - 2]), b = sub(points[i], points[i - 1]);
    if (Math.hypot(a.x, a.y) < 1e-9 || Math.hypot(b.x, b.y) < 1e-9) continue;
    total += Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
  }
  return total;
}

function distToSegment(p: V, a: V, b: V): number {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** RMS distance from the samples to a polyline / polygon. */
function rmsToPolyline(points: readonly V[], poly: readonly V[], closed: boolean): number {
  if (poly.length < 2) return Infinity;
  let sum = 0;
  const edges = closed ? poly.length : poly.length - 1;
  for (const p of points) {
    let best = Infinity;
    for (let i = 0; i < edges; i++) best = Math.min(best, distToSegment(p, poly[i], poly[(i + 1) % poly.length]));
    sum += best * best;
  }
  return Math.sqrt(sum / points.length);
}

/** How much the samples bow away from straight edges: mean signed offset / edge length, worst edge. Straight-but-shaky strokes
 *  scatter on both sides (≈0); a curve approximated by a few chords leans consistently to one side. */
function polylineBow(points: readonly V[], poly: readonly V[], closed: boolean): number {
  const edges = closed ? poly.length : poly.length - 1;
  const sums = new Array<number>(edges).fill(0), counts = new Array<number>(edges).fill(0);
  for (const p of points) {
    let best = Infinity, bi = -1, signed = 0, tAt = 0;
    for (let i = 0; i < edges; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1e-12;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
      const d = Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
      if (d < best) { best = d; bi = i; tAt = t; signed = ((p.x - a.x) * -dy + (p.y - a.y) * dx) / Math.sqrt(len2); }
    }
    if (bi >= 0 && tAt > 0.12 && tAt < 0.88) { sums[bi] += signed; counts[bi]++; }
  }
  let worst = 0;
  for (let i = 0; i < edges; i++) {
    if (counts[i] < 3) continue;
    worst = Math.max(worst, Math.abs(sums[i] / counts[i]) / Math.max(dist(poly[i], poly[(i + 1) % poly.length]), 1e-9));
  }
  return worst;
}

/* ───────────────────────────── fits ───────────────────────────── */

interface LineFit { a: V; b: V; error: number }
/** Total least squares line through the samples; the segment spans the first to the last sample. */
function fitLine(points: readonly V[], size: number): LineFit {
  const n = points.length;
  let mx = 0, my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const p of points) { const u = p.x - mx, v = p.y - my; sxx += u * u; sxy += u * v; syy += v * v; }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const dir = { x: Math.cos(theta), y: Math.sin(theta) }, normal = { x: -dir.y, y: dir.x };
  let sq = 0;
  for (const p of points) { const d = (p.x - mx) * normal.x + (p.y - my) * normal.y; sq += d * d; }
  const project = (p: V): V => { const t = (p.x - mx) * dir.x + (p.y - my) * dir.y; return { x: mx + dir.x * t, y: my + dir.y * t }; };
  return { a: project(points[0]), b: project(points[n - 1]), error: Math.sqrt(sq / n) / Math.max(size, 1e-9) };
}

interface CircleFit { c: V; r: number; error: number }
function solve3(m: number[][], v: number[]): number[] | null {
  const a = m.map((row, i) => [...row, v[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-12) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let k = col; k < 4; k++) a[r][k] -= f * a[col][k];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

/** Algebraic (Kåsa) start, then a few Gauss–Newton rounds on the true geometric distance. */
function fitCircle(points: readonly V[]): CircleFit | null {
  const n = points.length;
  if (n < 5) return null;
  let mx = 0, my = 0;
  for (const p of points) { mx += p.x; my += p.y; }
  mx /= n; my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const p of points) {
    const u = p.x - mx, v = p.y - my;
    suu += u * u; suv += u * v; svv += v * v; suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const rhs1 = 0.5 * (suuu + suvv), rhs2 = 0.5 * (svvv + svuu);
  const uc = (rhs1 * svv - rhs2 * suv) / det, vc = (suu * rhs2 - suv * rhs1) / det;
  let cx = uc + mx, cy = vc + my, r = Math.sqrt(Math.max(1e-12, uc * uc + vc * vc + (suu + svv) / n));
  for (let iter = 0; iter < 10; iter++) {
    const jtj = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], jtr = [0, 0, 0];
    for (const p of points) {
      const dx = p.x - cx, dy = p.y - cy, rho = Math.hypot(dx, dy) || 1e-9;
      const res = rho - r, row = [-dx / rho, -dy / rho, -1];
      for (let i = 0; i < 3; i++) { jtr[i] += row[i] * res; for (let j = 0; j < 3; j++) jtj[i][j] += row[i] * row[j]; }
    }
    const step = solve3(jtj, jtr.map(value => -value));
    if (!step || step.some(value => !Number.isFinite(value))) break;
    cx += step[0]; cy += step[1]; r += step[2];
    if (Math.hypot(step[0], step[1], step[2]) < 1e-4) break;
  }
  if (!(r > 1e-6) || !Number.isFinite(r)) return null;
  let sq = 0;
  for (const p of points) { const d = Math.hypot(p.x - cx, p.y - cy) - r; sq += d * d; }
  return { c: { x: cx, y: cy }, r, error: Math.sqrt(sq / n) / r };
}

interface EllipseFit { c: V; a: number; b: number; theta: number; error: number }
/** Axis-aligned least squares in a rotated frame, searched over the rotation. Closed strokes only (centre = centroid). */
function fitEllipse(points: readonly V[]): EllipseFit | null {
  const n = points.length;
  if (n < 8) return null;
  let cx = 0, cy = 0;
  for (const p of points) { cx += p.x; cy += p.y; }
  cx /= n; cy /= n;
  const evaluate = (theta: number): EllipseFit | null => {
    const cos = Math.cos(theta), sin = Math.sin(theta);
    let s40 = 0, s22 = 0, s04 = 0, s20 = 0, s02 = 0;
    for (const p of points) {
      const dx = p.x - cx, dy = p.y - cy, u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      const uu = u * u, vv = v * v;
      s40 += uu * uu; s22 += uu * vv; s04 += vv * vv; s20 += uu; s02 += vv;
    }
    const det = s40 * s04 - s22 * s22;
    if (Math.abs(det) < 1e-12) return null;
    const p1 = (s20 * s04 - s02 * s22) / det, q1 = (s40 * s02 - s22 * s20) / det;
    if (!(p1 > 1e-12) || !(q1 > 1e-12)) return null;
    const a = 1 / Math.sqrt(p1), b = 1 / Math.sqrt(q1);
    let sq = 0;
    for (const p of points) {
      const dx = p.x - cx, dy = p.y - cy, u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
      const d = Math.sqrt(u * u / (a * a) + v * v / (b * b)) - 1;
      sq += d * d;
    }
    return { c: { x: cx, y: cy }, a, b, theta, error: Math.sqrt(sq / n) };
  };
  let best: EllipseFit | null = null;
  for (let deg = 0; deg < 180; deg += 4) {
    const fit = evaluate(deg * Math.PI / 180);
    if (fit && (!best || fit.error < best.error)) best = fit;
  }
  if (!best) return null;
  const around = best.theta;
  for (let deg = -4; deg <= 4; deg += 0.5) {
    const fit = evaluate(around + deg * Math.PI / 180);
    if (fit && fit.error < best.error) best = fit;
  }
  // keep a ≥ b
  if (best.b > best.a) best = { ...best, a: best.b, b: best.a, theta: best.theta + Math.PI / 2 };
  return best;
}

/** Corners of the stroke: Douglas–Peucker, then drop vertices that barely turn. */
function corners(points: readonly V[], closed: boolean, eps: number, minTurnDeg = 22): V[] {
  const seq = closed ? [...points, points[0]] : [...points];
  let pts = simplifyRdp(seq, eps);
  if (closed && pts.length > 1 && dist(pts[0], pts[pts.length - 1]) < 1e-9) pts = pts.slice(0, -1);
  const turn = (prev: V, cur: V, next: V) => {
    const a = sub(cur, prev), b = sub(next, cur);
    const la = Math.hypot(a.x, a.y), lb = Math.hypot(b.x, b.y);
    if (la < 1e-9 || lb < 1e-9) return 0;
    return Math.abs(Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y)) * 180 / Math.PI;
  };
  let changed = true;
  while (changed && pts.length > (closed ? 3 : 2)) {
    changed = false;
    let weakest = -1, weakestTurn = minTurnDeg;
    for (let i = closed ? 0 : 1; i < (closed ? pts.length : pts.length - 1); i++) {
      const t = turn(pts[(i - 1 + pts.length) % pts.length], pts[i], pts[(i + 1) % pts.length]);
      if (t < weakestTurn) { weakestTurn = t; weakest = i; }
    }
    if (weakest >= 0) { pts = pts.filter((_, i) => i !== weakest); changed = true; }
  }
  return pts;
}

/* ───────────────────────────── node builders ───────────────────────────── */

type Bez = ReturnType<typeof fitCurve>[number];

function nodesFromBeziers(curves: readonly Bez[], closed: boolean): Point[] {
  if (!curves.length) return [];
  const nodes: Point[] = [{ x: curves[0][0].x, y: curves[0][0].y, mode: 'smooth', out: { x: curves[0][1].x, y: curves[0][1].y } }];
  curves.forEach((curve, i) => {
    const node: Point = { x: curve[3].x, y: curve[3].y, mode: 'smooth', in: { x: curve[2].x, y: curve[2].y } };
    if (curves[i + 1]) node.out = { x: curves[i + 1][1].x, y: curves[i + 1][1].y };
    nodes.push(node);
  });
  if (closed && nodes.length > 2) {
    const last = nodes.pop()!;
    const first = nodes[0];
    first.in = last.in;
    // one shared tangent through the seam
    if (first.in && first.out) {
      const tOut = norm(sub(first.out, first)), tIn = norm(sub(first, first.in));
      const t = norm(add(tOut, tIn));
      const lo = dist(first.out, first), li = dist(first.in, first);
      first.out = add(first, mul(t, lo));
      first.in = sub(first, mul(t, li));
    }
  }
  return nodes;
}

function arcNodes(c: V, r: number, startAngle: number, sweep: number, closed: boolean): Point[] {
  const segments = closed ? 4 : Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const delta = closed ? Math.sign(sweep || 1) * Math.PI / 2 : sweep / segments;
  const h = 4 / 3 * Math.tan(delta / 4) * r;
  const count = closed ? 4 : segments + 1;
  const nodes: Point[] = [];
  for (let k = 0; k < count; k++) {
    const a = startAngle + k * delta;
    const p = { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r };
    const tangent = { x: -Math.sin(a), y: Math.cos(a) };
    const node: Point = { ...p, mode: 'smooth' };
    if (closed || k < count - 1) node.out = add(p, mul(tangent, h));
    if (closed || k > 0) node.in = sub(p, mul(tangent, h));
    nodes.push(node);
  }
  return nodes;
}

function ellipseNodes(fit: EllipseFit, startParam: number, direction: 1 | -1): Point[] {
  const cos = Math.cos(fit.theta), sin = Math.sin(fit.theta);
  const at = (t: number): V => {
    const u = fit.a * Math.cos(t), v = fit.b * Math.sin(t);
    return { x: fit.c.x + u * cos - v * sin, y: fit.c.y + u * sin + v * cos };
  };
  const derivative = (t: number): V => {
    const u = -fit.a * Math.sin(t), v = fit.b * Math.cos(t);
    return { x: u * cos - v * sin, y: u * sin + v * cos };
  };
  return Array.from({ length: 4 }, (_, k) => {
    const t = startParam + direction * k * Math.PI / 2;
    const p = at(t), d = mul(derivative(t), KAPPA * direction);
    return { ...p, mode: 'smooth' as const, in: sub(p, d), out: add(p, d) };
  });
}

/* ───────────────────────────── analysis ───────────────────────────── */

interface Prepared {
  raw: V[];
  pts: V[];
  closed: boolean;
  length: number;
  size: number;
  turning: number;
}

function prepare(raw: readonly V[]): Prepared | null {
  const clean = raw.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (clean.length < 2) return null;
  const length = polylineLength(clean);
  const box = bounds(clean);
  if (length < 4 || box.diag < 3) return null;
  const count = Math.max(32, Math.min(160, Math.round(length / 3)));
  const pts = denoise(resample(clean, count), 2);
  const gap = dist(pts[0], pts[pts.length - 1]);
  const turning = totalTurning(pts);
  // a loop also turns once more where its end meets its start; counting that seam makes a triangle read as ±2π
  const k = Math.min(4, Math.floor(pts.length / 4));
  const ea = sub(pts[pts.length - 1], pts[pts.length - 1 - k]), eb = sub(pts[k], pts[0]);
  const seam = Math.hypot(ea.x, ea.y) < 1e-9 || Math.hypot(eb.x, eb.y) < 1e-9 ? 0 : Math.atan2(ea.x * eb.y - ea.y * eb.x, ea.x * eb.x + ea.y * eb.y);
  const closed = gap / length < 0.17 && Math.abs(turning + seam) > 5.2;
  return { raw: clean, pts, closed, length, size: box.diag, turning };
}

interface Built { option: Perfected; fitError: number }

function buildLine(p: Prepared): Built {
  const fit = fitLine(p.pts, p.size);
  return { option: { kind: 'line', label: KIND_LABEL.line, points: [corner(fit.a), corner(fit.b)], closed: false, error: fit.error }, fitError: fit.error };
}

function buildArc(p: Prepared, forceHalf = false): (Built & { rawSweep: number }) | null {
  const fit = fitCircle(p.pts);
  if (!fit) return null;
  const angles = p.pts.map(q => Math.atan2(q.y - fit.c.y, q.x - fit.c.x));
  let cumulative = 0, previous = angles[0];
  for (let i = 1; i < angles.length; i++) {
    let d = angles[i] - previous;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    cumulative += d;
    previous = angles[i];
  }
  let sweep = cumulative;
  if (Math.abs(sweep) < 0.2) return null;
  const quarter = Math.PI / 2, tolerance = 12 * Math.PI / 180;
  const snapped = Math.round(Math.abs(sweep) / quarter) * quarter;
  if (forceHalf) sweep = Math.sign(sweep) * Math.PI;
  else if (snapped > 0 && Math.abs(Math.abs(sweep) - snapped) < tolerance && snapped <= TAU - quarter) sweep = Math.sign(sweep) * snapped;
  const half = Math.abs(Math.abs(sweep) - Math.PI) < 1e-9;
  const nodes = arcNodes(fit.c, fit.r, angles[0], sweep, false);
  const kind: PerfectKind = half ? 'half' : 'arc';
  return { option: { kind, label: KIND_LABEL[kind], points: nodes, closed: false, error: fit.error }, fitError: fit.error, rawSweep: Math.abs(cumulative) };
}

function buildCircle(p: Prepared): Built | null {
  const fit = fitCircle(p.pts);
  if (!fit) return null;
  const direction = p.turning >= 0 ? 1 : -1;
  const start = Math.atan2(p.pts[0].y - fit.c.y, p.pts[0].x - fit.c.x);
  return { option: { kind: 'circle', label: KIND_LABEL.circle, points: arcNodes(fit.c, fit.r, start, direction * TAU, true), closed: true, error: fit.error }, fitError: fit.error };
}

function buildEllipse(p: Prepared): (Built & { aspect: number }) | null {
  const fit = fitEllipse(p.pts);
  if (!fit) return null;
  const direction: 1 | -1 = p.turning >= 0 ? 1 : -1;
  const cos = Math.cos(fit.theta), sin = Math.sin(fit.theta);
  const dx = p.pts[0].x - fit.c.x, dy = p.pts[0].y - fit.c.y;
  const u = dx * cos + dy * sin, v = -dx * sin + dy * cos;
  const startParam = Math.atan2(v / fit.b, u / fit.a);
  return { option: { kind: 'ellipse', label: KIND_LABEL.ellipse, points: ellipseNodes(fit, startParam, direction), closed: true, error: fit.error }, fitError: fit.error, aspect: fit.a / fit.b };
}

function polygonOption(p: Prepared, verts: V[], closed: boolean): Built {
  const error = rmsToPolyline(p.pts, verts, closed) / p.size;
  const kind: PerfectKind = !closed ? (verts.length === 2 ? 'line' : 'polyline') : verts.length === 3 ? 'triangle' : verts.length === 4 ? 'polygon' : 'polygon';
  return { option: { kind, label: KIND_LABEL[kind], points: verts.map(corner), closed, error }, fitError: error };
}

/** Right-angled quadrilateral → a clean (possibly rotated) rectangle. */
function buildRectangle(p: Prepared, verts: V[]): Built | null {
  if (verts.length !== 4) return null;
  const edges = verts.map((v, i) => sub(verts[(i + 1) % 4], v));
  const lens = edges.map(e => Math.hypot(e.x, e.y));
  if (Math.min(...lens) < 1e-6) return null;
  for (let i = 0; i < 4; i++) {
    const a = edges[i], b = edges[(i + 1) % 4];
    const cosAngle = (a.x * b.x + a.y * b.y) / (lens[i] * lens[(i + 1) % 4]);
    if (Math.abs(cosAngle) > 0.36) return null; // corners must be within ~21° of a right angle
  }
  if (Math.abs(lens[0] - lens[2]) / Math.max(lens[0], lens[2]) > 0.3 || Math.abs(lens[1] - lens[3]) / Math.max(lens[1], lens[3]) > 0.3) return null;
  // orientation: average direction of the two pairs of opposite edges (edge 2 runs against edge 0)
  const eu = norm({ x: edges[0].x - edges[2].x, y: edges[0].y - edges[2].y });
  const ev = norm({ x: edges[1].x - edges[3].x, y: edges[1].y - edges[3].y });
  const handed = eu.x * ev.y - eu.y * ev.x >= 0 ? 1 : -1;
  const dir = norm({ x: eu.x + handed * ev.y, y: eu.y - handed * ev.x });
  let theta = Math.atan2(dir.y, dir.x);
  const toRight = ((theta * 180 / Math.PI) % 90 + 90) % 90;
  if (toRight < 8 || toRight > 82) theta = Math.round(theta / (Math.PI / 2)) * (Math.PI / 2);
  const center = { x: verts.reduce((s, v) => s + v.x, 0) / 4, y: verts.reduce((s, v) => s + v.y, 0) / 4 };
  const ux = { x: Math.cos(theta), y: Math.sin(theta) }, uy = { x: -ux.y, y: ux.x };
  let hw = 0, hh = 0;
  for (const v of verts) { const d = sub(v, center); hw += Math.abs(d.x * ux.x + d.y * ux.y); hh += Math.abs(d.x * uy.x + d.y * uy.y); }
  hw /= 4; hh /= 4;
  const square = Math.abs(hw - hh) / Math.max(hw, hh) < 0.12;
  if (square) { hw = hh = (hw + hh) / 2; }
  const corners4 = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => add(center, add(mul(ux, sx * hw), mul(uy, sy * hh))));
  // start at the corner nearest to where the stroke began, travelling the way it was drawn
  let startIndex = 0, best = Infinity;
  corners4.forEach((v, i) => { const d = dist(v, p.pts[0]); if (d < best) { best = d; startIndex = i; } });
  const ordered = Array.from({ length: 4 }, (_, k) => corners4[(startIndex + k) % 4]);
  // corners4 runs clockwise on screen (y down); flip when the user drew counter-clockwise
  const clockwise = p.turning >= 0;
  const finalCorners = clockwise ? ordered : [ordered[0], ordered[3], ordered[2], ordered[1]];
  const error = rmsToPolyline(p.pts, finalCorners, true) / p.size;
  const kind: PerfectKind = square ? 'square' : 'rectangle';
  return { option: { kind, label: KIND_LABEL[kind], points: finalCorners.map(corner), closed: true, error }, fitError: error };
}

function sampleCurves(curves: readonly Bez[], per = 12): V[] {
  const out: V[] = [];
  curves.forEach((c, i) => {
    for (let k = i === 0 ? 0 : 1; k <= per; k++) {
      const t = k / per, u = 1 - t;
      out.push({
        x: u * u * u * c[0].x + 3 * u * u * t * c[1].x + 3 * u * t * t * c[2].x + t * t * t * c[3].x,
        y: u * u * u * c[0].y + 3 * u * u * t * c[1].y + 3 * u * t * t * c[2].y + t * t * t * c[3].y,
      });
    }
  });
  return out;
}

function buildSmooth(p: Prepared, error: number, kind: 'smooth' | 'curve'): Built | null {
  const reduced = simplifyRdp(denoise(resample(p.raw, Math.max(40, Math.min(220, Math.round(p.length / 2)))), 1), error * 0.45);
  const input = p.closed && reduced.length > 2 ? [...reduced.slice(0, -1), reduced[0]] : reduced;
  const curves = fitCurve(input.length >= 2 ? input : p.pts, error);
  if (!curves.length) return null;
  const nodes = nodesFromBeziers(curves, p.closed);
  const fitError = rmsToPolyline(p.pts, sampleCurves(curves), p.closed) / p.size;
  return { option: { kind, label: KIND_LABEL[kind], points: nodes, closed: p.closed, error: fitError }, fitError };
}

/** Everything the stroke could sensibly become, with the most likely reading first. */
export function analyzeStroke(raw: readonly V[]): Analysis | null {
  const p = prepare(raw);
  if (!p) return null;
  const smooth = buildSmooth(p, Math.max(0.6, p.size * 0.006), 'smooth');
  if (!smooth) return null;
  const options: Perfected[] = [];
  const extras: Perfected[] = [];
  let guess: PerfectKind | null = null;
  const take = (built: Built | null, accept: boolean) => {
    if (!built) return;
    if (accept && !guess) { guess = built.option.kind; options.unshift(built.option); } else extras.push(built.option);
  };

  if (!p.closed) {
    const line = buildLine(p);
    const arc = buildArc(p);
    const verts = corners(p.pts, false, Math.max(1.5, p.size * 0.03));
    const poly = verts.length >= 3 && verts.length <= 6 ? polygonOption(p, verts, false) : null;
    const straight = line.fitError < 0.028;
    take(line, straight);
    if (arc) {
      const sweepOk = arc.option.points.length >= 2 && arc.fitError < 0.05 && !straight;
      take(arc, sweepOk && (!poly || arc.fitError <= poly.fitError + 0.004));
      // a half circle is always offered next to an almost-semicircular arc
    }
    if (poly) take(poly, poly.fitError < 0.025 && polylineBow(p.pts, poly.option.points, false) < 0.012 && !straight);
    // an almost-semicircular arc always gets "Half circle" offered next to it
    if (arc && arc.option.kind !== 'half' && arc.fitError < 0.06) {
      const half = buildArc(p, true);
      if (half && Math.abs(arc.rawSweep - Math.PI) < 25 * Math.PI / 180) extras.push(half.option);
    }
  } else {
    const verts = corners(p.pts, true, Math.max(1.5, p.size * 0.05), 28);
    const rect = buildRectangle(p, verts);
    const poly = verts.length >= 3 && verts.length <= 7 ? polygonOption(p, verts, true) : null;
    const circle = buildCircle(p);
    const ellipse = buildEllipse(p);
    const roundish = circle && circle.fitError < 0.085;
    const ellipseOk = ellipse && ellipse.fitError < 0.075;
    if (rect && rect.fitError < 0.045 && !(roundish && circle!.fitError < rect.fitError * 0.7)) take(rect, true);
    if (poly && poly.option.kind === 'triangle' && poly.fitError < 0.04 && !roundish) take(poly, true);
    if (roundish && (!ellipseOk || ellipse!.aspect < 1.16 || circle!.fitError <= ellipse!.fitError * 1.25)) take(circle, true);
    else if (ellipseOk) take(ellipse, true);
    else if (roundish) take(circle, true);
    if (poly && poly.fitError < 0.04 && poly.option.points.length <= 6) take(poly, true);
    take(circle, false); take(ellipse, false); take(rect, false); take(poly, false);
  }

  const curve = buildSmooth(p, Math.max(1.4, p.size * 0.03), 'curve');
  if (curve && curve.option.points.length < smooth.option.points.length) extras.push(curve.option);
  const seen = new Set(options.map(o => o.kind));
  for (const extra of extras) if (!seen.has(extra.kind)) { seen.add(extra.kind); options.push(extra); }
  if (!seen.has('smooth')) options.push(smooth.option);
  return { closed: p.closed, length: p.length, size: p.size, guess, options };
}

/** Force one particular version of the stroke (used by the "Perfect" menu and for existing shapes). */
export function perfect(raw: readonly V[], kind: PerfectKind): Perfected | null {
  const analysis = analyzeStroke(raw);
  if (!analysis) return null;
  const found = analysis.options.find(o => o.kind === kind);
  if (found) return found;
  const p = prepare(raw);
  if (!p) return null;
  let built: Built | null = null;
  if (kind === 'line') built = buildLine(p);
  else if (kind === 'arc') built = buildArc(p);
  else if (kind === 'half') built = buildArc(p, true);
  else if (kind === 'circle') built = buildCircle(p);
  else if (kind === 'ellipse') built = buildEllipse(p);
  else if (kind === 'rectangle' || kind === 'square') {
    const verts = corners(p.pts, true, Math.max(1.5, p.size * 0.05), 28);
    built = buildRectangle(p, verts.length === 4 ? verts : boxCorners(p.pts));
  } else if (kind === 'triangle' || kind === 'polygon' || kind === 'polyline') {
    const verts = corners(p.pts, p.closed, Math.max(1.5, p.size * 0.05), 28);
    built = verts.length >= 2 ? polygonOption(p, verts, kind === 'polyline' ? false : true) : null;
  } else if (kind === 'curve') built = buildSmooth(p, Math.max(1.4, p.size * 0.03), 'curve');
  else if (kind === 'smooth') built = buildSmooth(p, Math.max(0.6, p.size * 0.006), 'smooth');
  return built?.option ?? null;
}

function boxCorners(points: readonly V[]): V[] {
  const b = bounds(points);
  return [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }];
}

export const roundPoints = (points: Point[]): Point[] => points.map(point => ({
  ...point, x: round2(point.x), y: round2(point.y),
  ...(point.in ? { in: { x: round2(point.in.x), y: round2(point.in.y) } } : {}),
  ...(point.out ? { out: { x: round2(point.out.x), y: round2(point.out.y) } } : {}),
}));
