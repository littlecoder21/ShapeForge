/*
 * Exact SVG path maths used by the Text-to-SVG stroke engine.
 *
 * Every operation works on cubic Béziers (lines keep a `line` flag so they stay lines), so reversing,
 * re-starting, trimming, joining and transforming a stroke never turns curves into sampled polylines.
 * No DOM is involved, which keeps everything testable and usable inside exports.
 */

export interface Vec { x: number; y: number }
/** One cubic segment: start `a`, controls `b`/`c`, end `d`. `line` segments keep straight geometry. */
export interface Cubic { a: Vec; b: Vec; c: Vec; d: Vec; line?: boolean }
export interface Subpath { segs: Cubic[]; closed: boolean }
/** SVG matrix [a b c d e f]. */
export type Matrix = [number, number, number, number, number, number];

export const EPS = 1e-6;
const NUM = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

export const dist = (p: Vec, q: Vec) => Math.hypot(p.x - q.x, p.y - q.y);
const lerp = (p: Vec, q: Vec, t: number): Vec => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
const same = (p: Vec, q: Vec, eps = EPS) => Math.abs(p.x - q.x) <= eps && Math.abs(p.y - q.y) <= eps;
const lineSeg = (a: Vec, d: Vec): Cubic => ({ a, b: lerp(a, d, 1 / 3), c: lerp(a, d, 2 / 3), d, line: true });

export class PathSyntaxError extends Error {}

/* ───────────────────────────── parsing ───────────────────────────── */

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function arcToCubics(p0: Vec, rxIn: number, ryIn: number, rotDeg: number, large: boolean, sweep: boolean, p1: Vec): Cubic[] {
  if (same(p0, p1)) return [];
  let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
  if (rx < EPS || ry < EPS) return [lineSeg(p0, p1)];
  const phi = rotDeg * Math.PI / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2, dy = (p0.y - p1.y) / 2;
  const x1p = cos * dx + sin * dy, y1p = -sin * dx + cos * dy;
  const lambda = x1p * x1p / (rx * rx) + y1p * y1p / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const coef = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cxp = coef * rx * y1p / ry, cyp = -coef * ry * x1p / rx;
  const cx = cos * cxp - sin * cyp + (p0.x + p1.x) / 2, cy = sin * cxp + cos * cyp + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const out: Cubic[] = [];
  const point = (t: number): Vec => ({ x: cx + cos * rx * Math.cos(t) - sin * ry * Math.sin(t), y: cy + sin * rx * Math.cos(t) + cos * ry * Math.sin(t) });
  const deriv = (t: number): Vec => ({ x: -cos * rx * Math.sin(t) - sin * ry * Math.cos(t), y: -sin * rx * Math.sin(t) + cos * ry * Math.cos(t) });
  let prev = p0;
  for (let i = 0; i < n; i++) {
    const t1 = theta1 + delta * i / n, t2 = theta1 + delta * (i + 1) / n;
    const k = 4 / 3 * Math.tan((t2 - t1) / 4);
    const s = point(t1), e = i === n - 1 ? p1 : point(t2), ds = deriv(t1), de = deriv(t2);
    out.push({ a: prev, b: { x: s.x + k * ds.x, y: s.y + k * ds.y }, c: { x: e.x - k * de.x, y: e.y - k * de.y }, d: e });
    prev = e;
  }
  return out;
}

/** Parse SVG path data into cubic subpaths. Throws PathSyntaxError for malformed data. */
export function parsePath(d: string): Subpath[] {
  const s = d.trim();
  if (!s) throw new PathSyntaxError('Path data is empty');
  let i = 0;
  const ws = () => { while (i < s.length && /[\s,]/.test(s[i])) i++; };
  const readNumber = () => {
    ws();
    NUM.lastIndex = i;
    const m = NUM.exec(s);
    if (!m) throw new PathSyntaxError(`Expected a number at position ${i}`);
    i = NUM.lastIndex;
    return parseFloat(m[0]);
  };
  const readFlag = () => {
    ws();
    const ch = s[i];
    if (ch !== '0' && ch !== '1') throw new PathSyntaxError(`Expected an arc flag at position ${i}`);
    i++;
    return ch === '1';
  };
  const subs: Subpath[] = [];
  let cur: Vec = { x: 0, y: 0 }, start: Vec = { x: 0, y: 0 };
  let sub = null as Subpath | null; // assigned inside closures, so TS must not narrow it to null
  let lastCubic: Vec | null = null, lastQuad: Vec | null = null;
  let cmd = '';
  let first = true;
  const begin = () => { if (!sub) { sub = { segs: [], closed: false }; subs.push(sub); } return sub; };
  const push = (seg: Cubic) => { begin().segs.push(seg); cur = seg.d; };

  while (true) {
    ws();
    if (i >= s.length) break;
    const ch = s[i];
    if (/[a-zA-Z]/.test(ch)) {
      if (!/[MmLlHhVvCcSsQqTtAaZz]/.test(ch)) throw new PathSyntaxError(`Unknown path command "${ch}"`);
      cmd = ch; i++;
    } else if (!cmd) {
      throw new PathSyntaxError('Path data must start with a command');
    } else if (cmd === 'Z' || cmd === 'z') {
      throw new PathSyntaxError(`Unexpected value after close at position ${i}`);
    } else if (cmd === 'M') cmd = 'L';
    else if (cmd === 'm') cmd = 'l';
    if (first && cmd !== 'M' && cmd !== 'm') throw new PathSyntaxError('Path data must start with a moveto (M)');
    first = false;
    const up = cmd.toUpperCase(), rel = cmd !== up;
    const ox = rel ? cur.x : 0, oy = rel ? cur.y : 0;
    const n = ARGS[up];
    if (up === 'Z') {
      if (sub && sub.segs.length) {
        if (!same(cur, start)) sub.segs.push(lineSeg(cur, start));
        sub.closed = true;
      }
      cur = { ...start }; sub = null; lastCubic = lastQuad = null;
      continue;
    }
    if (up === 'A') {
      const rx = readNumber(), ry = readNumber(), rot = readNumber(), large = readFlag(), sweep = readFlag();
      const end = { x: readNumber() + ox, y: readNumber() + oy };
      const segs = arcToCubics(cur, rx, ry, rot, large, sweep, end);
      if (!segs.length) { cur = end; } else segs.forEach(push);
      lastCubic = lastQuad = null;
      continue;
    }
    const v: number[] = [];
    for (let k = 0; k < n; k++) v.push(readNumber());
    switch (up) {
      case 'M': {
        const p = { x: v[0] + ox, y: v[1] + oy };
        cur = p; start = { ...p }; sub = null; lastCubic = lastQuad = null;
        break;
      }
      case 'L': { const p = { x: v[0] + ox, y: v[1] + oy }; push(lineSeg(cur, p)); lastCubic = lastQuad = null; break; }
      case 'H': { const p = { x: v[0] + ox, y: cur.y }; push(lineSeg(cur, p)); lastCubic = lastQuad = null; break; }
      case 'V': { const p = { x: cur.x, y: v[0] + oy }; push(lineSeg(cur, p)); lastCubic = lastQuad = null; break; }
      case 'C': {
        const b = { x: v[0] + ox, y: v[1] + oy }, c = { x: v[2] + ox, y: v[3] + oy }, e = { x: v[4] + ox, y: v[5] + oy };
        push({ a: cur, b, c, d: e }); lastCubic = c; lastQuad = null;
        break;
      }
      case 'S': {
        const b: Vec = lastCubic ? { x: 2 * cur.x - lastCubic.x, y: 2 * cur.y - lastCubic.y } : { ...cur };
        const c = { x: v[0] + ox, y: v[1] + oy }, e = { x: v[2] + ox, y: v[3] + oy };
        push({ a: cur, b, c, d: e }); lastCubic = c; lastQuad = null;
        break;
      }
      case 'Q': {
        const q = { x: v[0] + ox, y: v[1] + oy }, e = { x: v[2] + ox, y: v[3] + oy };
        push({ a: cur, b: lerp(cur, q, 2 / 3), c: lerp(e, q, 2 / 3), d: e }); lastQuad = q; lastCubic = null;
        break;
      }
      case 'T': {
        const q: Vec = lastQuad ? { x: 2 * cur.x - lastQuad.x, y: 2 * cur.y - lastQuad.y } : { ...cur };
        const e = { x: v[0] + ox, y: v[1] + oy };
        push({ a: cur, b: lerp(cur, q, 2 / 3), c: lerp(e, q, 2 / 3), d: e }); lastQuad = q; lastCubic = null;
        break;
      }
    }
  }
  const result = subs.filter(p => p.segs.length);
  return result;
}

export function tryParsePath(d: string): Subpath[] | null {
  try { const p = parsePath(d); return p.length ? p : null; } catch { return null; }
}

/* ─────────────────────────── serialisation ─────────────────────────── */

export function fmt(n: number, precision = 3): string {
  const v = Math.abs(n) < 0.5 * Math.pow(10, -precision) ? 0 : n;
  return String(Number(v.toFixed(precision)));
}

export function serializePath(subs: Subpath[], precision = 3): string {
  const out: string[] = [];
  for (const sp of subs) {
    if (!sp.segs.length) continue;
    const p0 = sp.segs[0].a;
    let s = `M${fmt(p0.x, precision)} ${fmt(p0.y, precision)}`;
    for (const g of sp.segs) {
      s += g.line
        ? `L${fmt(g.d.x, precision)} ${fmt(g.d.y, precision)}`
        : `C${fmt(g.b.x, precision)} ${fmt(g.b.y, precision)} ${fmt(g.c.x, precision)} ${fmt(g.c.y, precision)} ${fmt(g.d.x, precision)} ${fmt(g.d.y, precision)}`;
    }
    out.push(sp.closed ? `${s}Z` : s);
  }
  return out.join('');
}

/* ───────────────────────────── geometry ───────────────────────────── */

export function cubicPoint(g: Cubic, t: number): Vec {
  const u = 1 - t;
  return {
    x: u * u * u * g.a.x + 3 * u * u * t * g.b.x + 3 * u * t * t * g.c.x + t * t * t * g.d.x,
    y: u * u * u * g.a.y + 3 * u * u * t * g.b.y + 3 * u * t * t * g.c.y + t * t * t * g.d.y,
  };
}

export function cubicTangent(g: Cubic, t: number): Vec {
  const u = 1 - t;
  const x = 3 * u * u * (g.b.x - g.a.x) + 6 * u * t * (g.c.x - g.b.x) + 3 * t * t * (g.d.x - g.c.x);
  const y = 3 * u * u * (g.b.y - g.a.y) + 6 * u * t * (g.c.y - g.b.y) + 3 * t * t * (g.d.y - g.c.y);
  const l = Math.hypot(x, y);
  if (l > EPS) return { x: x / l, y: y / l };
  const f = Math.hypot(g.d.x - g.a.x, g.d.y - g.a.y);
  return f > EPS ? { x: (g.d.x - g.a.x) / f, y: (g.d.y - g.a.y) / f } : { x: 1, y: 0 };
}

export function splitCubic(g: Cubic, t: number): [Cubic, Cubic] {
  if (g.line) {
    const m = lerp(g.a, g.d, t);
    return [lineSeg(g.a, m), lineSeg(m, g.d)];
  }
  const ab = lerp(g.a, g.b, t), bc = lerp(g.b, g.c, t), cd = lerp(g.c, g.d, t);
  const abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t), m = lerp(abc, bcd, t);
  return [{ a: g.a, b: ab, c: abc, d: m }, { a: m, b: bcd, c: cd, d: g.d }];
}

export function cubicLength(g: Cubic, depth = 0): number {
  const chord = dist(g.a, g.d);
  if (g.line) return chord;
  const poly = dist(g.a, g.b) + dist(g.b, g.c) + dist(g.c, g.d);
  if (poly - chord <= 1e-4 * Math.max(1, poly) || depth >= 14) return (2 * chord + poly) / 3;
  const [l, r] = splitCubic(g, 0.5);
  return cubicLength(l, depth + 1) + cubicLength(r, depth + 1);
}

export const subpathLength = (sp: Subpath) => sp.segs.reduce((sum, g) => sum + cubicLength(g), 0);
export const pathLength = (subs: Subpath[]) => subs.reduce((sum, sp) => sum + subpathLength(sp), 0);

/** Parameter t on a segment at arc length `s` from its start. */
function tAtLength(g: Cubic, s: number, total: number): number {
  if (g.line || total < EPS) return total < EPS ? 0 : Math.min(1, Math.max(0, s / total));
  let lo = 0, hi = 1;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    const len = cubicLength(splitCubic(g, mid)[0]);
    if (len < s) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface Location { index: number; t: number }

/** Find the segment and parameter at arc length `s` (clamped to the subpath). */
export function locate(sp: Subpath, s: number, lengths = sp.segs.map(cubicLength)): Location {
  const total = lengths.reduce((a, b) => a + b, 0);
  if (s <= 0) return { index: 0, t: 0 };
  if (s >= total) return { index: sp.segs.length - 1, t: 1 };
  let acc = 0;
  for (let i = 0; i < sp.segs.length; i++) {
    if (s <= acc + lengths[i] || i === sp.segs.length - 1) return { index: i, t: tAtLength(sp.segs[i], s - acc, lengths[i]) };
    acc += lengths[i];
  }
  return { index: sp.segs.length - 1, t: 1 };
}

export function pointAtLength(sp: Subpath, s: number): { point: Vec; tangent: Vec } {
  const loc = locate(sp, s);
  const g = sp.segs[loc.index];
  return { point: cubicPoint(g, loc.t), tangent: cubicTangent(g, loc.t) };
}

/** Exact sub-range [s0, s1] of an (open or closed) subpath as an open subpath. */
export function trimSubpath(sp: Subpath, s0: number, s1: number): Subpath {
  const lengths = sp.segs.map(cubicLength);
  const total = lengths.reduce((a, b) => a + b, 0);
  const from = Math.max(0, Math.min(total, s0)), to = Math.max(from, Math.min(total, s1));
  const a = locate(sp, from, lengths), b = locate(sp, to, lengths);
  const segs: Cubic[] = [];
  for (let i = a.index; i <= b.index; i++) {
    let g = sp.segs[i];
    const t0 = i === a.index ? a.t : 0, t1 = i === b.index ? b.t : 1;
    if (t1 - t0 < 1e-9) continue;
    if (t0 > 0) g = splitCubic(g, t0)[1];
    if (t1 < 1) g = splitCubic(g, i === a.index ? (t1 - t0) / (1 - t0) : t1)[0];
    segs.push(g);
  }
  return { segs, closed: false };
}

export function reverseSubpath(sp: Subpath): Subpath {
  return {
    closed: sp.closed,
    segs: [...sp.segs].reverse().map(g => ({ a: g.d, b: g.c, c: g.b, d: g.a, ...(g.line ? { line: true } : {}) })),
  };
}
export const reversePath = (subs: Subpath[]): Subpath[] => subs.map(reverseSubpath);

/** Re-start a closed subpath at arc length `s`, keeping its direction. */
export function rotateClosed(sp: Subpath, s: number): Subpath {
  if (!sp.closed || sp.segs.length === 0) return sp;
  const lengths = sp.segs.map(cubicLength);
  const total = lengths.reduce((a, b) => a + b, 0);
  const pos = ((s % total) + total) % total;
  if (pos < 1e-9) return sp;
  const loc = locate(sp, pos, lengths);
  const g = sp.segs[loc.index];
  const pieces: Cubic[] = [];
  if (loc.t >= 1 - 1e-9) {
    pieces.push(...sp.segs.slice(loc.index + 1), ...sp.segs.slice(0, loc.index + 1));
  } else if (loc.t <= 1e-9) {
    pieces.push(...sp.segs.slice(loc.index), ...sp.segs.slice(0, loc.index));
  } else {
    const [left, right] = splitCubic(g, loc.t);
    pieces.push(right, ...sp.segs.slice(loc.index + 1), ...sp.segs.slice(0, loc.index), left);
  }
  return { segs: pieces, closed: true };
}

/** Flatten a subpath into points at roughly `step` spacing (used for area / containment / extremes). */
export function flatten(sp: Subpath, step = 2): Vec[] {
  const pts: Vec[] = [];
  sp.segs.forEach((g, i) => {
    if (i === 0) pts.push(g.a);
    if (g.line) { pts.push(g.d); return; }
    const n = Math.max(4, Math.min(64, Math.ceil(cubicLength(g) / step)));
    for (let k = 1; k <= n; k++) pts.push(cubicPoint(g, k / n));
  });
  return pts;
}

export function signedArea(points: Vec[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(p: Vec, poly: Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Arc length of the sampled point that sits furthest along `dir` (e.g. top = {0,-1}). */
export function extremeLength(sp: Subpath, dir: Vec): number {
  const lengths = sp.segs.map(cubicLength);
  let best = -Infinity, bestS = 0, acc = 0;
  sp.segs.forEach((g, i) => {
    const n = g.line ? 1 : 24;
    for (let k = 0; k <= n; k++) {
      const p = cubicPoint(g, k / n);
      const score = p.x * dir.x + p.y * dir.y;
      if (score > best + 1e-9) { best = score; bestS = acc + lengths[i] * k / n; }
    }
    acc += lengths[i];
  });
  return bestS;
}

export interface Box { x: number; y: number; w: number; h: number }
export function bboxOf(subs: Subpath[]): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: Vec) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  for (const sp of subs) for (const g of sp.segs) {
    add(g.a); add(g.d);
    if (g.line) continue;
    for (const axis of ['x', 'y'] as const) {
      const a = g.a[axis], b = g.b[axis], c = g.c[axis], d = g.d[axis];
      const A = -a + 3 * b - 3 * c + d, B = 2 * (a - 2 * b + c), C = b - a;
      const roots: number[] = [];
      if (Math.abs(A) < 1e-12) { if (Math.abs(B) > 1e-12) roots.push(-C / B); }
      else {
        const disc = B * B - 4 * A * C;
        if (disc >= 0) { const q = Math.sqrt(disc); roots.push((-B + q) / (2 * A), (-B - q) / (2 * A)); }
      }
      for (const t of roots) if (t > 0 && t < 1) add(cubicPoint(g, t));
    }
  }
  return Number.isFinite(x0) ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/* ───────────────────────────── transforms ───────────────────────────── */

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
/** m1 · m2 (m2 is applied first). */
export function mul(m1: Matrix, m2: Matrix): Matrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}
export function invert(m: Matrix): Matrix | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [
    m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}
export const applyMatrix = (m: Matrix, p: Vec): Vec => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });

/** Parse an SVG transform list (translate, scale, rotate, skewX, skewY, matrix). Unknown input → null. */
export function parseTransform(value: string | undefined): Matrix | null {
  if (!value || !value.trim()) return [...IDENTITY] as Matrix;
  let m: Matrix = [...IDENTITY] as Matrix;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let rest = value.replace(re, '').replace(/[\s,]/g, '');
  if (rest) return null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value))) {
    const args = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (args.some(a => !Number.isFinite(a))) return null;
    let t: Matrix;
    switch (match[1]) {
      case 'translate': t = [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0]; break;
      case 'scale': t = [args[0] ?? 1, 0, 0, args[1] ?? args[0] ?? 1, 0, 0]; break;
      case 'rotate': {
        const a = (args[0] ?? 0) * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
        t = [cos, sin, -sin, cos, 0, 0];
        if (args.length >= 3) t = mul(mul([1, 0, 0, 1, args[1], args[2]], t), [1, 0, 0, 1, -args[1], -args[2]]);
        break;
      }
      case 'skewX': t = [1, 0, Math.tan((args[0] ?? 0) * Math.PI / 180), 1, 0, 0]; break;
      case 'skewY': t = [1, Math.tan((args[0] ?? 0) * Math.PI / 180), 0, 1, 0, 0]; break;
      case 'matrix': if (args.length !== 6) return null; t = args as unknown as Matrix; break;
      default: return null;
    }
    m = mul(m, t);
  }
  return m;
}

export const matrixToString = (m: Matrix) => `matrix(${m.map(v => fmt(v, 5)).join(' ')})`;

export function transformPath(subs: Subpath[], m: Matrix): Subpath[] {
  return subs.map(sp => ({
    closed: sp.closed,
    segs: sp.segs.map(g => ({ a: applyMatrix(m, g.a), b: applyMatrix(m, g.b), c: applyMatrix(m, g.c), d: applyMatrix(m, g.d), ...(g.line ? { line: true } : {}) })),
  }));
}

/* ─────────────────────── clean-up, joining and variants ─────────────────────── */

/**
 * Remove zero-length segments and sub-paths that would draw as a dot. A path made only of such pieces
 * (a bare `M x y`, `M x y Z`, or a line to the same point) renders as a round-cap dot in many browsers
 * even when it is meant to be hidden, so these never reach the stroke list.
 */
export function cleanPath(subs: Subpath[], minLength = 0.01): Subpath[] {
  const out: Subpath[] = [];
  for (const sp of subs) {
    const segs = sp.segs.filter(g => cubicLength(g) > EPS);
    if (!segs.length) continue;
    const cleaned: Subpath = { segs, closed: sp.closed };
    if (subpathLength(cleaned) >= minLength) out.push(cleaned);
  }
  return out;
}

/**
 * Join two strokes without touching their curves. When the first ends where the second begins they become
 * one continuous sub-path; otherwise they stay two sub-paths so no extra connecting line is drawn.
 */
export function joinPaths(first: Subpath[], second: Subpath[], tolerance = 0.05): Subpath[] {
  if (!first.length) return second;
  if (!second.length) return first;
  const last = first[first.length - 1], head = second[0];
  const end = last.segs[last.segs.length - 1].d, begin = head.segs[0].a;
  if (!last.closed && !head.closed && dist(end, begin) <= tolerance) {
    const merged: Subpath = { closed: false, segs: [...last.segs, ...head.segs.map((g, i) => i === 0 ? { ...g, a: end } : g)] };
    return [...first.slice(0, -1), merged, ...second.slice(1)];
  }
  return [...first, ...second];
}

/**
 * Exact replacement for the old sampled `variantStrokePath`.
 * Open paths: forward + start>0 trims [start, end]; reverse runs end→start (or start→0 when start>0).
 * Closed paths: the loop is re-started at `startPercent` and optionally reversed.
 */
export function strokeVariant(d: string, reverse: boolean, startPercent: number, closed: boolean, precision = 3): string {
  if (!reverse && startPercent <= 0) return d;
  const subs = tryParsePath(d);
  if (!subs) return d;
  const startFraction = Math.min(0.99, Math.max(0, startPercent / 100));
  const result = subs.map(sp => {
    const total = subpathLength(sp);
    if (total < EPS) return sp;
    const asClosed = closed || sp.closed;
    if (asClosed) {
      const loop: Subpath = { segs: sp.segs, closed: true };
      const bridged = same(loop.segs[0].a, loop.segs[loop.segs.length - 1].d, 1e-3) ? loop : { ...loop, segs: [...loop.segs, lineSeg(loop.segs[loop.segs.length - 1].d, loop.segs[0].a)] };
      const rotated = rotateClosed(bridged, startFraction * total);
      return reverse ? reverseSubpath(rotated) : rotated;
    }
    const start = startFraction * total;
    if (reverse) return reverseSubpath(startPercent <= 0 ? sp : trimSubpath(sp, 0, start));
    return trimSubpath(sp, start, total);
  });
  return serializePath(cleanPath(result), precision);
}

export const isValidPathData = (d: string) => !!tryParsePath(d);

/** Translate a path (kept as exact curves). */
export function translateD(d: string, dx: number, dy: number, precision = 3): string {
  const subs = tryParsePath(d);
  return subs ? serializePath(transformPath(subs, [1, 0, 0, 1, dx, dy]), precision) : d;
}
