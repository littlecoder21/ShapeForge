import type { BrushSettings, StrokeCap, StrokeJoin } from '../../lib/shape/geometry';
import { fmt, type Vec } from './pathMath';

/*
 * Freehand engine: live sampling with stabilisation, final curve fitting, and variable-width outlines.
 * Everything here is pure (no DOM, no React) so the panel only has to feed it pointer samples.
 */

export interface InkPoint extends Vec { p: number }

/* ───────────────────────────── brushes ───────────────────────────── */

export const BRUSHES: { id: string; label: string; settings: Omit<BrushSettings, 'id'> }[] = [
  { id: 'pen', label: 'Basic pen', settings: { width: 3, opacity: 1, smoothing: 0.5, stabilization: 0.25, taper: 0, pressure: 0, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
  { id: 'technical', label: 'Technical pen', settings: { width: 1.5, opacity: 1, smoothing: 0.15, stabilization: 0, taper: 0, pressure: 0, nib: 0, nibAngle: 40, cap: 'butt', join: 'miter' } },
  { id: 'pencil', label: 'Pencil', settings: { width: 2, opacity: 0.8, smoothing: 0.3, stabilization: 0.1, taper: 0.15, pressure: 0.5, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
  { id: 'marker', label: 'Marker', settings: { width: 9, opacity: 0.85, smoothing: 0.5, stabilization: 0.3, taper: 0, pressure: 0, nib: 0, nibAngle: 40, cap: 'square', join: 'bevel' } },
  { id: 'calligraphy', label: 'Calligraphy', settings: { width: 8, opacity: 1, smoothing: 0.65, stabilization: 0.45, taper: 0.1, pressure: 0, nib: 0.8, nibAngle: 40, cap: 'butt', join: 'round' } },
  { id: 'ink', label: 'Ink', settings: { width: 6, opacity: 1, smoothing: 0.55, stabilization: 0.35, taper: 0.45, pressure: 0.8, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
  { id: 'monoline', label: 'Smooth monoline', settings: { width: 4, opacity: 1, smoothing: 0.9, stabilization: 0.6, taper: 0, pressure: 0, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
  { id: 'variable', label: 'Variable width', settings: { width: 7, opacity: 1, smoothing: 0.5, stabilization: 0.3, taper: 0.3, pressure: 1, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
  { id: 'custom', label: 'Custom', settings: { width: 4, opacity: 1, smoothing: 0.5, stabilization: 0.3, taper: 0, pressure: 0, nib: 0, nibAngle: 40, cap: 'round', join: 'round' } },
];

export function brushPreset(id: string): BrushSettings {
  const found = BRUSHES.find(b => b.id === id) ?? BRUSHES[0];
  return { id: found.id, ...found.settings };
}

const num = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => allowed.includes(value as T) ? value as T : fallback;

export function normalizeBrush(input?: Partial<BrushSettings> | null): BrushSettings {
  const base = brushPreset(typeof input?.id === 'string' ? input.id : 'pen');
  return {
    id: BRUSHES.some(b => b.id === input?.id) ? input!.id! : base.id,
    width: num(input?.width, 0.5, 80, base.width),
    opacity: num(input?.opacity, 0.05, 1, base.opacity),
    smoothing: num(input?.smoothing, 0, 1, base.smoothing),
    stabilization: num(input?.stabilization, 0, 0.95, base.stabilization),
    taper: num(input?.taper, 0, 1, base.taper),
    pressure: num(input?.pressure, 0, 1, base.pressure),
    nib: num(input?.nib, 0, 1, base.nib),
    nibAngle: num(input?.nibAngle, -180, 180, base.nibAngle),
    cap: oneOf<StrokeCap>(input?.cap, ['round', 'butt', 'square'], base.cap),
    join: oneOf<StrokeJoin>(input?.join, ['round', 'bevel', 'miter'], base.join),
  };
}

/** Brushes that need real outline geometry (variable width) rather than a plain SVG stroke. */
export const needsOutline = (b: BrushSettings) => b.taper > 0 || b.pressure > 0 || b.nib > 0;

/* ───────────────────────────── pressure ───────────────────────────── */

/**
 * Pointer pressure normalised to (0,1]. Mouse input and touch screens that report 0 (or a constant 0.5)
 * carry no information, so they return the neutral 0.5 and never change the stroke width.
 */
export function readPressure(event: { pointerType?: string; pressure?: number }): number {
  const p = event.pressure;
  if (event.pointerType === 'pen' && typeof p === 'number' && p > 0) return Math.min(1, p);
  if (event.pointerType === 'touch' && typeof p === 'number' && p > 0 && p !== 0.5 && p !== 1) return Math.min(1, p);
  return 0.5;
}

/* ───────────────────────────── live sampling ───────────────────────────── */

export interface SamplerOptions { stabilization: number; smoothing: number; minDistance?: number }

/**
 * Collects raw pointer samples into a stabilised polyline and a live preview path.
 * - stabilisation pulls the pen toward the pointer (lazy-brush), removing hand jitter,
 * - points closer than `minDistance` are dropped,
 * - the preview is extended incrementally: only the new tail segment is formatted per sample.
 */
export class StrokeSampler {
  readonly points: InkPoint[] = [];
  private head: string[] = [];
  private lastRaw: InkPoint | null = null;
  private readonly alpha: number;
  private readonly minDistance: number;

  constructor(options: SamplerOptions) {
    this.alpha = 1 - Math.min(0.95, Math.max(0, options.stabilization)) * 0.85;
    this.minDistance = options.minDistance ?? (0.6 + options.smoothing * 1.6);
  }

  get length() { return this.points.length; }

  add(x: number, y: number, p = 0.5): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const raw: InkPoint = { x, y, p: Math.min(1, Math.max(0.01, p)) };
    this.lastRaw = raw;
    const prev = this.points[this.points.length - 1];
    if (!prev) { this.points.push(raw); this.head.push(`M${fmt(raw.x, 2)} ${fmt(raw.y, 2)}`); return true; }
    const next: InkPoint = {
      x: prev.x + (raw.x - prev.x) * this.alpha,
      y: prev.y + (raw.y - prev.y) * this.alpha,
      p: prev.p + (raw.p - prev.p) * Math.max(this.alpha, 0.35),
    };
    if (Math.hypot(next.x - prev.x, next.y - prev.y) < this.minDistance) return false;
    this.points.push(next);
    const n = this.points.length;
    if (n >= 3) {
      const a = this.points[n - 3], b = this.points[n - 2], c = this.points[n - 1];
      // quadratic through the midpoint of each pair keeps the preview smooth without refitting
      const mid = (p: Vec, q: Vec) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
      const m1 = mid(a, b), m2 = mid(b, c);
      if (n === 3) this.head.push(`L${fmt(m1.x, 2)} ${fmt(m1.y, 2)}`);
      this.head.push(`Q${fmt(b.x, 2)} ${fmt(b.y, 2)} ${fmt(m2.x, 2)} ${fmt(m2.y, 2)}`);
    }
    return true;
  }

  /** Close the stroke at the last raw pointer position so the line reaches the pointer on release. */
  finish(): InkPoint[] {
    const prev = this.points[this.points.length - 1];
    if (prev && this.lastRaw && Math.hypot(this.lastRaw.x - prev.x, this.lastRaw.y - prev.y) > 0.4) this.points.push({ ...this.lastRaw });
    return this.points;
  }

  /** Path for the live overlay (always a valid path once there are two points). */
  previewPath(): string {
    const n = this.points.length;
    if (n < 2) return '';
    const last = this.points[n - 1];
    return `${this.head.join('')}L${fmt(last.x, 2)} ${fmt(last.y, 2)}`;
  }
}

/* ─────────────────────── simplification & curve fitting ─────────────────────── */

export function dedupe(points: readonly InkPoint[], minDistance = 0.01): InkPoint[] {
  const out: InkPoint[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > minDistance) out.push(p);
  }
  return out;
}

/** Ramer–Douglas–Peucker point reduction. */
export function simplifyRdp<T extends Vec>(points: readonly T[], epsilon: number): T[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [lo, hi] = stack.pop()!;
    let worst = -1, index = -1;
    const a = points[lo], b = points[hi];
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    for (let i = lo + 1; i < hi; i++) {
      const p = points[i];
      let d: number;
      if (len2 < 1e-12) d = Math.hypot(p.x - a.x, p.y - a.y);
      else {
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
        d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      }
      if (d > worst) { worst = d; index = i; }
    }
    if (worst > epsilon && index > 0) { keep[index] = 1; stack.push([lo, index], [index, hi]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** Light 3-tap smoothing that keeps the end points fixed. */
export function smoothPoints(points: readonly InkPoint[], passes: number): InkPoint[] {
  let cur = points.map(p => ({ ...p }));
  for (let k = 0; k < passes; k++) {
    if (cur.length < 3) break;
    const next = cur.map(p => ({ ...p }));
    for (let i = 1; i < cur.length - 1; i++) {
      next[i].x = (cur[i - 1].x + 2 * cur[i].x + cur[i + 1].x) / 4;
      next[i].y = (cur[i - 1].y + 2 * cur[i].y + cur[i + 1].y) / 4;
      next[i].p = (cur[i - 1].p + 2 * cur[i].p + cur[i + 1].p) / 4;
    }
    cur = next;
  }
  return cur;
}

type V = Vec;
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
const mulV = (a: V, k: number): V => ({ x: a.x * k, y: a.y * k });
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y;
const len = (a: V) => Math.hypot(a.x, a.y);
const unit = (a: V): V => { const l = len(a); return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 }; };

type Bez = [V, V, V, V];
const bezAt = (b: Bez, t: number): V => {
  const u = 1 - t;
  return {
    x: u * u * u * b[0].x + 3 * u * u * t * b[1].x + 3 * u * t * t * b[2].x + t * t * t * b[3].x,
    y: u * u * u * b[0].y + 3 * u * u * t * b[1].y + 3 * u * t * t * b[2].y + t * t * t * b[3].y,
  };
};
const bezD1 = (b: Bez, t: number): V => {
  const u = 1 - t;
  return {
    x: 3 * u * u * (b[1].x - b[0].x) + 6 * u * t * (b[2].x - b[1].x) + 3 * t * t * (b[3].x - b[2].x),
    y: 3 * u * u * (b[1].y - b[0].y) + 6 * u * t * (b[2].y - b[1].y) + 3 * t * t * (b[3].y - b[2].y),
  };
};
const bezD2 = (b: Bez, t: number): V => {
  const u = 1 - t;
  return {
    x: 6 * u * (b[2].x - 2 * b[1].x + b[0].x) + 6 * t * (b[3].x - 2 * b[2].x + b[1].x),
    y: 6 * u * (b[2].y - 2 * b[1].y + b[0].y) + 6 * t * (b[3].y - 2 * b[2].y + b[1].y),
  };
};

function chordLengths(pts: readonly V[]): number[] {
  const u = [0];
  for (let i = 1; i < pts.length; i++) u.push(u[i - 1] + len(sub(pts[i], pts[i - 1])));
  const total = u[u.length - 1] || 1;
  return u.map(v => v / total);
}

function generateBezier(pts: readonly V[], u: readonly number[], t1: V, t2: V): Bez {
  const first = pts[0], last = pts[pts.length - 1];
  const A: [V, V][] = u.map(t => { const b1 = 3 * (1 - t) * (1 - t) * t, b2 = 3 * (1 - t) * t * t; return [mulV(t1, b1), mulV(t2, b2)]; });
  let c00 = 0, c01 = 0, c11 = 0, x0 = 0, x1 = 0;
  for (let i = 0; i < pts.length; i++) {
    const t = u[i];
    c00 += dot(A[i][0], A[i][0]); c01 += dot(A[i][0], A[i][1]); c11 += dot(A[i][1], A[i][1]);
    const b0 = (1 - t) ** 3, b1 = 3 * (1 - t) ** 2 * t, b2 = 3 * (1 - t) * t * t, b3 = t ** 3;
    const tmp = sub(pts[i], add(add(mulV(first, b0 + b1), mulV(last, b2 + b3)), { x: 0, y: 0 }));
    x0 += dot(A[i][0], tmp); x1 += dot(A[i][1], tmp);
  }
  const det = c00 * c11 - c01 * c01;
  const seg = len(sub(last, first));
  let a1 = 0, a2 = 0;
  if (Math.abs(det) > 1e-12) { a1 = (x0 * c11 - x1 * c01) / det; a2 = (c00 * x1 - c01 * x0) / det; }
  const eps = 1e-6 * seg;
  if (a1 < eps || a2 < eps) { a1 = a2 = seg / 3; }
  return [first, add(first, mulV(t1, a1)), add(last, mulV(t2, a2)), last];
}

function reparameterize(b: Bez, pts: readonly V[], u: readonly number[]): number[] {
  return u.map((t, i) => {
    const d = sub(bezAt(b, t), pts[i]), d1 = bezD1(b, t), d2 = bezD2(b, t);
    const num = dot(d, d1), den = dot(d1, d1) + dot(d, d2);
    return Math.abs(den) < 1e-12 ? t : Math.min(1, Math.max(0, t - num / den));
  });
}

function maxError(pts: readonly V[], b: Bez, u: readonly number[]) {
  let worst = 0, index = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i++) {
    const d = len(sub(bezAt(b, u[i]), pts[i]));
    if (d >= worst) { worst = d; index = i; }
  }
  return { worst, index };
}

function fitCubic(pts: readonly V[], t1: V, t2: V, error: number, out: Bez[]) {
  if (pts.length === 2) {
    const d = len(sub(pts[1], pts[0])) / 3;
    out.push([pts[0], add(pts[0], mulV(t1, d)), add(pts[1], mulV(t2, d)), pts[1]]);
    return;
  }
  let u = chordLengths(pts);
  let bez = generateBezier(pts, u, t1, t2);
  let { worst, index } = maxError(pts, bez, u);
  if (worst < error) { out.push(bez); return; }
  if (worst < error * error * 4 + error) {
    for (let i = 0; i < 6; i++) {
      u = reparameterize(bez, pts, u);
      bez = generateBezier(pts, u, t1, t2);
      ({ worst, index } = maxError(pts, bez, u));
      if (worst < error) { out.push(bez); return; }
    }
  }
  const split = Math.min(pts.length - 2, Math.max(1, index));
  let center = unit(sub(pts[split - 1], pts[split + 1]));
  if (center.x === 0 && center.y === 0) center = unit(sub(pts[split], pts[split + 1]));
  fitCubic(pts.slice(0, split + 1), t1, center, error, out);
  fitCubic(pts.slice(split), mulV(center, -1), t2, error, out);
}

/** Schneider curve fitting: the fewest cubic Béziers that stay within `error` of the digitised points. */
export function fitCurve(points: readonly Vec[], error: number): Bez[] {
  const pts: V[] = [];
  for (const p of points) { const q = pts[pts.length - 1]; if (!q || len(sub(p, q)) > 1e-6) pts.push({ x: p.x, y: p.y }); }
  if (pts.length < 2) return [];
  const t1 = unit(sub(pts[1], pts[0])), t2 = unit(sub(pts[pts.length - 2], pts[pts.length - 1]));
  const out: Bez[] = [];
  fitCubic(pts, t1, t2, Math.max(1e-3, error), out);
  return out;
}

export function bezierPath(curves: readonly Bez[], precision = 2): string {
  if (!curves.length) return '';
  let d = `M${fmt(curves[0][0].x, precision)} ${fmt(curves[0][0].y, precision)}`;
  for (const [, b, c, e] of curves) d += `C${fmt(b.x, precision)} ${fmt(b.y, precision)} ${fmt(c.x, precision)} ${fmt(c.y, precision)} ${fmt(e.x, precision)} ${fmt(e.y, precision)}`;
  return d;
}

/* ───────────────────────────── final stroke ───────────────────────────── */

export interface FreehandResult {
  /** centre line as exact cubic Béziers (what the animation draws and the node editor sees) */
  d: string;
  /** closed outline for variable-width brushes; undefined for plain SVG strokes */
  fillD?: string;
  points: number;
  curves: number;
}

/** Spacing-independent width multiplier along the stroke: tapers both ends, scaled by pressure. */
export function widthProfile(t: number, pressure: number, brush: Pick<BrushSettings, 'taper' | 'pressure'>): number {
  const pressureFactor = 1 + (Math.min(1, Math.max(0.05, pressure)) * 2 - 1) * brush.pressure * 0.85;
  const span = Math.max(0.02, brush.taper * 0.45);
  const ramp = Math.min(1, t / span, (1 - t) / span);
  const taper = brush.taper > 0 ? 0.12 + 0.88 * Math.sqrt(Math.max(0, Math.min(1, ramp))) : 1;
  return Math.max(0.05, pressureFactor * taper);
}

export function finalizeStroke(raw: readonly InkPoint[], brushInput?: Partial<BrushSettings> | null): FreehandResult | null {
  const brush = normalizeBrush(brushInput);
  const cleaned = dedupe(raw, 0.05);
  if (cleaned.length < 2) return null;
  const passes = Math.round(brush.smoothing * 3);
  const smooth = smoothPoints(cleaned, passes);
  const reduced = simplifyRdp(smooth, 0.25 + brush.smoothing * 0.9);
  const error = 0.5 + brush.smoothing * 3.5;
  const curves = fitCurve(reduced, error);
  if (!curves.length) return null;
  const d = bezierPath(curves);
  const result: FreehandResult = { d, points: reduced.length, curves: curves.length };
  if (needsOutline(brush)) result.fillD = variableWidthOutline(smooth, brush);
  return result;
}

/**
 * Closed filled outline of a variable-width stroke. Width follows pressure, taper and (for calligraphy)
 * the angle between the pen direction and the nib. Both sides are emitted as smooth cubics, with round
 * end caps, so the result is editable vector geometry rather than a raster.
 */
export function variableWidthOutline(points: readonly InkPoint[], brush: BrushSettings, samples = 48): string {
  const pts = dedupe(points, 0.05);
  if (pts.length < 2) return '';
  const lengths = chordLengths(pts);
  const n = Math.max(8, Math.min(samples * 4, Math.ceil(lengths.length)));
  const nibRad = brush.nibAngle * Math.PI / 180;
  const sample = (t: number) => {
    let i = 1;
    while (i < lengths.length - 1 && lengths[i] < t) i++;
    const a = pts[i - 1], b = pts[i];
    const span = lengths[i] - lengths[i - 1] || 1;
    const k = Math.min(1, Math.max(0, (t - lengths[i - 1]) / span));
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, p: a.p + (b.p - a.p) * k, dir: unit(sub(b, a)) };
  };
  const left: V[] = [], right: V[] = [];
  let prevDir: V = { x: 1, y: 0 };
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const s = sample(t);
    // average with a neighbour so the normal does not flip on sharp corners of the digitised path
    const ahead = sample(Math.min(1, t + 0.03)), behind = sample(Math.max(0, t - 0.03));
    let dir = unit(add(add(s.dir, ahead.dir), behind.dir));
    if (dir.x === 0 && dir.y === 0) dir = prevDir;
    prevDir = dir;
    let w = brush.width * widthProfile(t, s.p, brush);
    if (brush.nib > 0) {
      const angle = Math.atan2(dir.y, dir.x);
      w *= 1 - brush.nib + brush.nib * Math.abs(Math.sin(angle - nibRad)) * 1.0;
      w = Math.max(brush.width * 0.08, w);
    }
    const normal = { x: -dir.y, y: dir.x };
    left.push({ x: s.x + normal.x * w / 2, y: s.y + normal.y * w / 2 });
    right.push({ x: s.x - normal.x * w / 2, y: s.y - normal.y * w / 2 });
  }
  const sideA = fitCurve(left, 0.35), sideB = fitCurve([...right].reverse(), 0.35);
  if (!sideA.length || !sideB.length) return '';
  const first = sideA[0][0], lastA = sideA[sideA.length - 1][3], firstB = sideB[0][0], lastB = sideB[sideB.length - 1][3];
  const capRadius = (a: V, b: V) => len(sub(a, b)) / 2;
  const arc = (from: V, to: V) => {
    const r = Math.max(0.01, capRadius(from, to));
    return `A${fmt(r, 2)} ${fmt(r, 2)} 0 0 0 ${fmt(to.x, 2)} ${fmt(to.y, 2)}`;
  };
  const edge = (from: V, to: V) => brush.cap === 'round' ? arc(from, to) : `L${fmt(to.x, 2)} ${fmt(to.y, 2)}`;
  let d = `M${fmt(first.x, 2)} ${fmt(first.y, 2)}`;
  for (const [, b, c, e] of sideA) d += `C${fmt(b.x, 2)} ${fmt(b.y, 2)} ${fmt(c.x, 2)} ${fmt(c.y, 2)} ${fmt(e.x, 2)} ${fmt(e.y, 2)}`;
  d += edge(lastA, firstB);
  for (const [, b, c, e] of sideB) d += `C${fmt(b.x, 2)} ${fmt(b.y, 2)} ${fmt(c.x, 2)} ${fmt(c.y, 2)} ${fmt(e.x, 2)} ${fmt(e.y, 2)}`;
  d += edge(lastB, first);
  return `${d}Z`;
}

/* ───────────────────────────── pointer session ───────────────────────────── */

/**
 * One freehand stroke from pointer down to pointer up. It owns the pointer id so a second finger or a
 * stray event cannot corrupt the stroke, and pointercancel (palm rejection, scrolling, system gesture,
 * lost capture) discards the stroke instead of committing a half-drawn one.
 */
export class DrawSession {
  private sampler: StrokeSampler | null = null;
  private pointerId: number | null = null;
  readonly brush: BrushSettings;

  constructor(brush?: Partial<BrushSettings> | null) { this.brush = normalizeBrush(brush); }

  get active() { return this.pointerId !== null; }
  owns(pointerId: number) { return this.pointerId === pointerId; }

  start(pointerId: number, x: number, y: number, pressure = 0.5): boolean {
    if (this.pointerId !== null) return false;
    this.pointerId = pointerId;
    this.sampler = new StrokeSampler({ stabilization: this.brush.stabilization, smoothing: this.brush.smoothing });
    this.sampler.add(x, y, pressure);
    return true;
  }

  move(pointerId: number, x: number, y: number, pressure = 0.5): boolean {
    if (this.pointerId !== pointerId || !this.sampler) return false;
    return this.sampler.add(x, y, pressure);
  }

  preview(): string { return this.sampler?.previewPath() ?? ''; }

  /** Pointer released normally: returns the finished stroke, or null for a tap / too-short mark. */
  end(pointerId: number, x?: number, y?: number, pressure = 0.5): FreehandResult | null {
    if (this.pointerId !== pointerId || !this.sampler) return null;
    if (x !== undefined && y !== undefined) this.sampler.add(x, y, pressure);
    const points = this.sampler.finish();
    this.reset();
    return finalizeStroke(points, this.brush);
  }

  /** pointercancel / lost capture / Escape: nothing is committed. */
  cancel(pointerId?: number): boolean {
    if (pointerId !== undefined && this.pointerId !== pointerId) return false;
    const was = this.pointerId !== null;
    this.reset();
    return was;
  }

  private reset() { this.sampler = null; this.pointerId = null; }
}
