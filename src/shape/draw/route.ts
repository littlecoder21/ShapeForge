import { flatten, tryParsePath } from '../text/pathMath';

/* ═══════════ Draw route: numbered points (1, 2, 3, 4 …) that decide the order a stroke is drawn in ═══════════
 * A route is stored on `ShapeAnimation.route`. Every point sits on the shape's outline at `t` (0..1 of the path length) and
 * the pen visits the points in numeric order, drawing the stretch between neighbours:
 *     1 ──▶ 2 ──▶ 3 ──▶ 4
 * A point with `lift` makes the pen jump to the next point without drawing the stretch in between (a pen lift), and
 * `weight` makes the stretch that starts at that point take proportionally more (or less) of the animation time.
 * Because every stretch is expressed on `pathLength=1`, the whole reveal is one `stroke-dasharray` – no extra DOM.
 */

export interface RoutePoint { id: string; t: number; lift?: boolean; weight?: number }
export interface DrawRoute { points: RoutePoint[]; /** false keeps the points but ignores them while animating */ enabled?: boolean }
export interface RouteDash { array: string; offset: number; visible: boolean }
export interface RouteLeg { from: number; to: number; a: number; b: number; drawn: boolean; start: number; end: number }

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
let routeSeq = 0;
export const newRouteId = () => `rp-${Date.now().toString(36)}-${(routeSeq++).toString(36)}`;

export const routeActive = (route: DrawRoute | undefined | null): route is DrawRoute =>
  !!route && route.enabled !== false && route.points.length >= 2 && legsOf(route.points).total > 0;

export function createRoute(count = 4): DrawRoute {
  const n = Math.max(2, Math.min(12, Math.round(count)));
  return { enabled: true, points: Array.from({ length: n }, (_, i) => ({ id: newRouteId(), t: round6(i / (n - 1)) })) };
}

export const addRoutePoint = (route: DrawRoute, t: number, index = route.points.length): DrawRoute => {
  const points = [...route.points];
  points.splice(Math.max(0, Math.min(points.length, index)), 0, { id: newRouteId(), t: round6(clamp01(t)) });
  return { ...route, points };
};
export const moveRoutePoint = (route: DrawRoute, id: string, t: number): DrawRoute =>
  ({ ...route, points: route.points.map(point => point.id === id ? { ...point, t: round6(clamp01(t)) } : point) });
export const patchRoutePoint = (route: DrawRoute, id: string, patch: Partial<Omit<RoutePoint, 'id'>>): DrawRoute =>
  ({ ...route, points: route.points.map(point => point.id === id ? { ...point, ...patch } : point) });
export const removeRoutePoint = (route: DrawRoute, id: string): DrawRoute =>
  ({ ...route, points: route.points.filter(point => point.id !== id) });
export function shiftRoutePoint(route: DrawRoute, id: string, direction: -1 | 1): DrawRoute {
  const from = route.points.findIndex(point => point.id === id), to = from + direction;
  if (from < 0 || to < 0 || to >= route.points.length) return route;
  const points = [...route.points];
  [points[from], points[to]] = [points[to], points[from]];
  return { ...route, points };
}
/** Give a point a new number (1-based position in the order); the points keep their place on the outline. */
export function moveRoutePointToIndex(route: DrawRoute, id: string, index: number): DrawRoute {
  const from = route.points.findIndex(point => point.id === id);
  if (from < 0) return route;
  const to = Math.max(0, Math.min(route.points.length - 1, Math.round(index)));
  if (to === from) return route;
  const points = [...route.points];
  const [moved] = points.splice(from, 1);
  points.splice(to, 0, moved);
  return { ...route, points };
}
/** How many numbered points a fresh route starts with: an open stroke needs only its start and end, a closed one gets four. */
export const defaultRouteCount = (closed: boolean): number => (closed ? 4 : 2);
/** Spread the points evenly over the path in their current order (keeps the order, resets the spacing). */
export const spreadRoute = (route: DrawRoute): DrawRoute => {
  const n = route.points.length;
  return { ...route, points: route.points.map((point, i) => ({ ...point, t: round6(n < 2 ? 0 : i / (n - 1)), weight: undefined })) };
};
/** Sort points along the path so the pen simply travels forward (1 → 2 → 3 stay in path order). */
export const sortRouteAlongPath = (route: DrawRoute): DrawRoute =>
  ({ ...route, points: [...route.points].sort((a, b) => a.t - b.t) });

/** Sanitise stored data (it round-trips through JSON/localStorage). */
export function normalizeRoute(input: unknown): DrawRoute | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = (input as { points?: unknown }).points;
  if (!Array.isArray(raw)) return undefined;
  const points: RoutePoint[] = [];
  for (const item of raw.slice(0, 32)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.t !== 'number' || !Number.isFinite(r.t)) continue;
    points.push({
      id: typeof r.id === 'string' && r.id ? r.id : newRouteId(),
      t: round6(clamp01(r.t)),
      ...(r.lift === true ? { lift: true } : {}),
      ...(typeof r.weight === 'number' && Number.isFinite(r.weight) && r.weight > 0 ? { weight: Math.min(8, r.weight) } : {}),
    });
  }
  return points.length ? { points, enabled: (input as { enabled?: unknown }).enabled !== false } : undefined;
}

/* ───────────────────────── legs, time and the reveal ───────────────────────── */

function legsOf(points: readonly RoutePoint[]) {
  const legs: RouteLeg[] = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1], length = Math.abs(b.t - a.t);
    const drawn = !a.lift && length > 1e-6;
    const w = drawn ? length * (a.weight && a.weight > 0 ? a.weight : 1) : 0;
    legs.push({ from: i, to: i + 1, a: a.t, b: b.t, drawn, start: total, end: total + w });
    total += w;
  }
  return { legs, total };
}

/** Each stretch with the share of the animation (0..1) it occupies. A lifted stretch takes no time. */
export function routeLegs(route: DrawRoute): RouteLeg[] {
  const { legs, total } = legsOf(route.points);
  return legs.map(leg => ({ ...leg, start: total ? leg.start / total : 0, end: total ? leg.end / total : 0 }));
}

/** The part of the path (as merged [from, to] intervals) that has been drawn at progress p (0..1). */
export function routeReveal(route: DrawRoute, p: number): [number, number][] {
  const { legs, total } = legsOf(route.points);
  if (!(total > 0)) return [];
  const target = clamp01(p) * total, spans: [number, number][] = [];
  for (const leg of legs) {
    if (!leg.drawn) continue;
    const w = leg.end - leg.start;
    if (leg.end <= target + 1e-12) { spans.push([Math.min(leg.a, leg.b), Math.max(leg.a, leg.b)]); continue; }
    const f = (target - leg.start) / w;
    if (f > 0) { const e = leg.a + (leg.b - leg.a) * f; spans.push([Math.min(leg.a, e), Math.max(leg.a, e)]); }
    break;
  }
  spans.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    if (span[1] - span[0] < 1e-7) continue;
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1] + 1e-7) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged;
}

/** Where the pen tip is at progress p (path fraction), or null while a lifted stretch is skipped / nothing is drawable. */
export function routeHead(route: DrawRoute, p: number): number | null {
  const { legs, total } = legsOf(route.points);
  if (!(total > 0)) return null;
  const target = clamp01(p) * total;
  let last: number | null = null;
  for (const leg of legs) {
    if (!leg.drawn) continue;
    if (leg.end <= target + 1e-12) { last = leg.b; continue; }
    return leg.a + (leg.b - leg.a) * ((target - leg.start) / (leg.end - leg.start));
  }
  return last;
}

/** stroke-dasharray / stroke-dashoffset for a `pathLength=1` element. `visible:false` means nothing is drawn yet. */
export function routeDash(route: DrawRoute, p: number): RouteDash {
  const merged = routeReveal(route, p);
  if (!merged.length) return { array: '1 2', offset: 0, visible: false };
  const parts: number[] = [];
  merged.forEach((span, i) => {
    parts.push(span[1] - span[0]);
    if (i + 1 < merged.length) parts.push(merged[i + 1][0] - span[1]);
  });
  parts.push(2);
  return { array: parts.map(round6).join(' '), offset: -round6(merged[0][0]) || 0, visible: true };
}

/** The same maths as `routeDash`, as plain JavaScript for the standalone HTML export (a test keeps both in step). */
export const ROUTE_DASH_JS = `function sfRouteDash(points, p) {
  var legs = [], total = 0, i;
  for (i = 0; i + 1 < points.length; i++) {
    var a = points[i], b = points[i + 1], len = Math.abs(b.t - a.t);
    var drawn = !a.lift && len > 1e-6;
    var w = drawn ? len * (a.weight > 0 ? a.weight : 1) : 0;
    legs.push({ a: a.t, b: b.t, drawn: drawn, start: total, end: total + w });
    total += w;
  }
  if (!(total > 0)) return { array: '1 2', offset: 0, visible: false };
  var target = Math.min(1, Math.max(0, p)) * total, spans = [];
  for (i = 0; i < legs.length; i++) {
    var L = legs[i];
    if (!L.drawn) continue;
    if (L.end <= target + 1e-12) { spans.push([Math.min(L.a, L.b), Math.max(L.a, L.b)]); continue; }
    var f = (target - L.start) / (L.end - L.start);
    if (f > 0) { var e = L.a + (L.b - L.a) * f; spans.push([Math.min(L.a, e), Math.max(L.a, e)]); }
    break;
  }
  spans.sort(function (x, y) { return x[0] - y[0]; });
  var merged = [];
  for (i = 0; i < spans.length; i++) {
    var s = spans[i];
    if (s[1] - s[0] < 1e-7) continue;
    var last = merged[merged.length - 1];
    if (last && s[0] <= last[1] + 1e-7) last[1] = Math.max(last[1], s[1]);
    else merged.push([s[0], s[1]]);
  }
  if (!merged.length) return { array: '1 2', offset: 0, visible: false };
  var parts = [];
  for (i = 0; i < merged.length; i++) {
    parts.push(merged[i][1] - merged[i][0]);
    if (i + 1 < merged.length) parts.push(merged[i + 1][0] - merged[i][1]);
  }
  parts.push(2);
  var r6 = function (n) { return Math.round(n * 1e6) / 1e6; };
  return { array: parts.map(r6).join(' '), offset: -r6(merged[0][0]) || 0, visible: true };
}`;

/* ───────────────────────── geometry on the path ───────────────────────── */

export interface RouteSampler {
  length: number;
  /** position of the path at fraction t (0..1) */
  pointAt(t: number): { x: number; y: number };
  /** the fraction of the path closest to (x, y) and how far away it is */
  nearest(x: number, y: number): { t: number; distance: number; x: number; y: number };
}
interface Seg { ax: number; ay: number; bx: number; by: number; start: number; len: number }

/** Measures a path's `d` the way `pathLength=1` does (subpaths one after another) so fractions line up with the dash. */
export function createRouteSampler(d: string, step = 2): RouteSampler | null {
  const subs = tryParsePath(d);
  if (!subs?.length) return null;
  const segs: Seg[] = [];
  let length = 0;
  for (const sub of subs) {
    const pts = flatten(sub, step);
    if (sub.closed && pts.length > 1) pts.push(pts[0]);
    for (let i = 1; i < pts.length; i++) {
      const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      if (len < 1e-9) continue;
      segs.push({ ax: pts[i - 1].x, ay: pts[i - 1].y, bx: pts[i].x, by: pts[i].y, start: length, len });
      length += len;
    }
  }
  if (!segs.length || !(length > 0)) return null;
  const at = (t: number) => {
    const s = clamp01(t) * length;
    let lo = 0, hi = segs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid].start <= s) lo = mid; else hi = mid - 1; }
    const seg = segs[lo], f = Math.min(1, Math.max(0, (s - seg.start) / seg.len));
    return { x: seg.ax + (seg.bx - seg.ax) * f, y: seg.ay + (seg.by - seg.ay) * f };
  };
  return {
    length,
    pointAt: at,
    nearest(x, y) {
      let best = Infinity, bt = 0, bx = segs[0].ax, by = segs[0].ay;
      for (const seg of segs) {
        const dx = seg.bx - seg.ax, dy = seg.by - seg.ay;
        const f = Math.min(1, Math.max(0, ((x - seg.ax) * dx + (y - seg.ay) * dy) / (dx * dx + dy * dy)));
        const px = seg.ax + dx * f, py = seg.ay + dy * f, dd = Math.hypot(x - px, y - py);
        if (dd < best) { best = dd; bt = (seg.start + seg.len * f) / length; bx = px; by = py; }
      }
      return { t: bt, distance: best, x: bx, y: by };
    },
  };
}
