import { fbm, hash2, smoothstep } from './math';
import { createZone } from './masks';
import { generatePoints, type PatternContext, type PointSet } from './patterns';
import type { ComposeConfig, HybridBlend, PatternConfig, PatternRegion, PatternType, ZoneConfig } from './types';

/* ═══════════ Hybrid pattern engine ═══════════
 * Several pattern sources are generated independently and folded together, one after the other, into a single dot set.
 * Each blend is one of two ideas, so nothing is a special case:
 *   · set operations (union / additive / intersect / subtract) compare dots by position through a spatial hash;
 *   · "ownership" blends (weighted / masked / density / spatial) decide dot by dot which source owns the position —
 *     `own(x, y)` is the probability that the NEW source owns it, and a stable per-position hash makes the choice, so
 *     the result is deterministic and never leaves a hole or doubles a dot.
 * Pattern regions use the same machinery: a region with its own pattern is just a masked source.
 */

export interface ComposeSource {
  type: PatternType; blend: HybridBlend;
  weight: number; density: number;
  offsetX: number; offsetY: number; scale: number; rotation: number; seed: number; spacing: number;
  zone: ZoneConfig | null;
  fieldScale: number; fieldSeed: number;
}

/** the sources a layer composes: its hybrid sources plus every region that brings its own pattern */
export function composeSources(compose: ComposeConfig, regions: PatternRegion[]): ComposeSource[] {
  const out: ComposeSource[] = [];
  if (compose.enabled) {
    for (const s of compose.sources) {
      if (!s.enabled) continue;
      out.push({ type: s.type, blend: s.blend, weight: s.weight, density: s.density, offsetX: s.offsetX, offsetY: s.offsetY, scale: s.scale, rotation: s.rotation, seed: s.seed, spacing: s.spacing, zone: s.mask.enabled ? s.mask.zone : null, fieldScale: s.fieldScale, fieldSeed: s.fieldSeed });
    }
  }
  for (const r of regions) {
    if (!r.enabled || !r.patternType) continue;
    out.push({
      type: r.patternType, blend: r.mode === 'replace' ? 'masked' : r.mode === 'crossfade' ? 'spatial' : 'additive', weight: r.opacity, density: 1, offsetX: 0, offsetY: 0, scale: 1,
      rotation: r.rotation, seed: r.seed, spacing: r.spacing, zone: r.zone, fieldScale: 200, fieldSeed: r.seed,
    });
  }
  return out;
}

interface Acc { x: number[]; y: number[]; p: number[]; a: number[]; u: number[]; r: number[] }
const accOf = (s: PointSet): Acc => ({ x: Array.from(s.x), y: Array.from(s.y), p: Array.from(s.pitch), a: Array.from(s.ang), u: Array.from(s.u), r: Array.from(s.rank) });

/** Spatial hash for "is there a dot within tol of this position?" */
class Hash {
  private cells = new Map<number, number[]>();
  constructor(private readonly xs: ArrayLike<number>, private readonly ys: ArrayLike<number>, private readonly cell: number, count: number) {
    for (let i = 0; i < count; i++) this.add(i);
  }
  private key(i: number, j: number) { return j * 100003 + i; }
  add(i: number) { const k = this.key(Math.floor(this.xs[i] / this.cell), Math.floor(this.ys[i] / this.cell)); const l = this.cells.get(k); if (l) l.push(i); else this.cells.set(k, [i]); }
  near(x: number, y: number, tol: number): boolean {
    const gx = Math.floor(x / this.cell), gy = Math.floor(y / this.cell), reach = Math.ceil(tol / this.cell), t2 = tol * tol;
    for (let j = gy - reach; j <= gy + reach; j++) for (let i = gx - reach; i <= gx + reach; i++) {
      const l = this.cells.get(this.key(i, j));
      if (l) for (const o of l) if ((this.xs[o] - x) ** 2 + (this.ys[o] - y) ** 2 <= t2) return true;
    }
    return false;
  }
}

const pos = (x: number, y: number, seed: number) => hash2(Math.round(x * 3), Math.round(y * 3), seed);

/** Fold one new point set `S` into the accumulated set `A`. */
function blendInto(A: Acc, S: PointSet, src: ComposeSource, tolerance: number, W: number, H: number, baseSeed: number): Acc {
  const own = ownership(src, W, H);
  const mean = (a: ArrayLike<number>, n: number) => { let t = 0; for (let i = 0; i < n; i++) t += a[i]; return n ? t / n : 1; };
  const cellA = Math.max(2, mean(A.p, A.p.length) * tolerance), cellS = Math.max(2, mean(S.pitch, S.n) * tolerance);
  const cover = src.zone ? createZone(src.zone, W, H) : null;
  const m = (x: number, y: number) => (cover ? cover(x, y) : 1);
  const seedA = baseSeed + 91;
  switch (src.blend) {
    case 'additive': {
      for (let i = 0; i < S.n; i++) if (S.rank[i] < src.weight * m(S.x[i], S.y[i])) push(A, S, i);
      return A;
    }
    case 'union': {
      const hash = new Hash(A.x, A.y, cellA, A.x.length);
      for (let i = 0; i < S.n; i++) {
        if (cover && S.rank[i] >= m(S.x[i], S.y[i])) continue;
        if (src.weight < 1 && pos(S.x[i], S.y[i], seedA + 5) >= src.weight) continue;
        if (!hash.near(S.x[i], S.y[i], tolerance * Math.min(S.pitch[i], 1e9))) { push(A, S, i); hash.add(A.x.length - 1); }
      }
      return A;
    }
    case 'intersect': case 'subtract': {
      const hash = new Hash(S.x, S.y, cellS, S.n), out: Acc = { x: [], y: [], p: [], a: [], u: [], r: [] }, inter = src.blend === 'intersect';
      for (let i = 0; i < A.x.length; i++) {
        const gate = m(A.x[i], A.y[i]);                       // the operation only applies where the mask covers
        const applies = gate >= 1 || pos(A.x[i], A.y[i], seedA + 7) < gate;
        const hit = hash.near(A.x[i], A.y[i], tolerance * A.p[i]);
        if (!applies || (inter ? hit : !hit)) copy(out, A, i);
      }
      return out;
    }
    default: {
      // ownership blends: weighted / masked / density / spatial
      const out: Acc = { x: [], y: [], p: [], a: [], u: [], r: [] };
      for (let i = 0; i < A.x.length; i++) if (pos(A.x[i], A.y[i], seedA) >= own(A.x[i], A.y[i], m(A.x[i], A.y[i]))) copy(out, A, i);
      for (let i = 0; i < S.n; i++) if (pos(S.x[i], S.y[i], seedA) < own(S.x[i], S.y[i], m(S.x[i], S.y[i]))) push(out, S, i);
      return out;
    }
  }
}
function push(A: Acc, S: PointSet, i: number) { A.x.push(S.x[i]); A.y.push(S.y[i]); A.p.push(S.pitch[i]); A.a.push(S.ang[i]); A.u.push(S.u[i]); A.r.push(S.rank[i]); }
function copy(O: Acc, A: Acc, i: number) { O.x.push(A.x[i]); O.y.push(A.y[i]); O.p.push(A.p[i]); O.a.push(A.a[i]); O.u.push(A.u[i]); O.r.push(A.r[i]); }

/** probability that the new source owns a position, given the mask coverage there */
function ownership(src: ComposeSource, W: number, H: number): (x: number, y: number, cov: number) => number {
  switch (src.blend) {
    case 'weighted': return (_x, _y, cov) => src.weight * cov;
    case 'masked': return (_x, _y, cov) => (cov > 0.5 ? 1 : 0);
    case 'spatial': return (_x, _y, cov) => src.weight * cov;
    case 'density': {
      const f = Math.max(8, src.fieldScale);
      return (x, y, cov) => smoothstep(0.3, 0.7, fbm(x / f + 5.5, y / f + 2.5, src.fieldSeed, 3)) * src.weight * cov;
    }
    default: return () => 1;
  }
}

/** Generate every source and fold them together. Returns the plain pattern when there is nothing to compose. */
export function composePoints(cfg: PatternConfig, sources: ComposeSource[], includeBase: boolean, tolerance: number, ctx: PatternContext): PointSet {
  if (!sources.length) return generatePoints(cfg, ctx);
  const share = Math.max(300, Math.floor(ctx.maxElements / (sources.length + (includeBase ? 1 : 0))));
  const sub: PatternContext = { ...ctx, maxElements: share };
  let acc: Acc | null = null, capped = false, inflate = 1;
  const note = (s: PointSet) => { capped = capped || s.capped; inflate = Math.max(inflate, s.inflate); };
  if (includeBase) { const base = generatePoints(cfg, sub); note(base); acc = accOf(base); }
  sources.forEach((src, k) => {
    const sc: PatternConfig = {
      ...cfg, type: src.type, spacingX: cfg.spacingX * src.spacing, spacingY: cfg.spacingY * src.spacing, scale: cfg.scale * src.scale, rotation: cfg.rotation + src.rotation,
      offsetX: cfg.offsetX + src.offsetX, offsetY: cfg.offsetY + src.offsetY, seed: cfg.seed + src.seed * 131 + k * 17 + 17, minDistance: 0,
    };
    let S = generatePoints(sc, sub);
    note(S);
    if (src.density < 1) { const keep: number[] = []; for (let i = 0; i < S.n; i++) if (S.rank[i] < src.density) keep.push(i); S = subset(S, keep); }
    acc = acc ? blendInto(acc, S, src, tolerance, ctx.W, ctx.H, cfg.seed + k * 7) : accOf(S);
  });
  const A = acc as Acc, n = A.x.length;
  const out: PointSet = { n, x: Float32Array.from(A.x), y: Float32Array.from(A.y), pitch: Float32Array.from(A.p), ang: Float32Array.from(A.a), u: Float32Array.from(A.u), rank: Float32Array.from(A.r), capped, inflate };
  return out;
}

function subset(S: PointSet, keep: number[]): PointSet {
  const n = keep.length, o: PointSet = { n, x: new Float32Array(n), y: new Float32Array(n), pitch: new Float32Array(n), ang: new Float32Array(n), u: new Float32Array(n), rank: new Float32Array(n), capped: S.capped, inflate: S.inflate };
  keep.forEach((i, k) => { o.x[k] = S.x[i]; o.y[k] = S.y[i]; o.pitch[k] = S.pitch[i]; o.ang[k] = S.ang[i]; o.u[k] = S.u[i]; o.rank[k] = S.rank[i]; });
  return o;
}

/** Merge a finer "infill" set behind a base set, dropping infill dots that land on a base dot. `infill` marks the split. */
export function withInfill(base: PointSet, fine: PointSet, tolerance = 0.45): PointSet {
  let sum = 0;
  for (let i = 0; i < fine.n; i++) sum += fine.pitch[i];
  const cell = Math.max(2, (fine.n ? sum / fine.n : 8) * tolerance), hash = new Hash(base.x, base.y, cell, base.n), keep: number[] = [];
  for (let i = 0; i < fine.n; i++) if (!hash.near(fine.x[i], fine.y[i], tolerance * fine.pitch[i])) keep.push(i);
  const n = base.n + keep.length;
  const out: PointSet = { n, x: new Float32Array(n), y: new Float32Array(n), pitch: new Float32Array(n), ang: new Float32Array(n), u: new Float32Array(n), rank: new Float32Array(n), capped: base.capped || fine.capped, inflate: Math.max(base.inflate, fine.inflate), infill: base.n };
  out.x.set(base.x); out.y.set(base.y); out.pitch.set(base.pitch); out.ang.set(base.ang); out.u.set(base.u); out.rank.set(base.rank);
  keep.forEach((i, k) => { const o = base.n + k; out.x[o] = fine.x[i]; out.y[o] = fine.y[i]; out.pitch[o] = fine.pitch[i]; out.ang[o] = fine.ang[i]; out.u[o] = fine.u[i]; out.rank[o] = fine.rank[i]; });
  return out;
}

