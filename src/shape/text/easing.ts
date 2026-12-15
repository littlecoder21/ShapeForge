/* Deterministic easing shared by the in-app preview, the CSS animation and the JavaScript export. */

export type EasingId = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'smooth' | 'pen' | 'snap';

export interface EasingDef { id: EasingId; label: string; bezier: [number, number, number, number] }

export const EASINGS: EasingDef[] = [
  { id: 'linear', label: 'Linear', bezier: [0, 0, 1, 1] },
  { id: 'ease-in', label: 'Ease in', bezier: [0.42, 0, 1, 1] },
  { id: 'ease-out', label: 'Ease out', bezier: [0, 0, 0.58, 1] },
  { id: 'ease-in-out', label: 'Ease in-out', bezier: [0.42, 0, 0.58, 1] },
  { id: 'smooth', label: 'Smooth', bezier: [0.65, 0, 0.35, 1] },
  { id: 'pen', label: 'Pen (soft start)', bezier: [0.3, 0.1, 0.25, 1] },
  { id: 'snap', label: 'Snap', bezier: [0.8, 0, 0.2, 1] },
];

export const DEFAULT_EASING: EasingId = 'linear';

export function easingDef(id: string | undefined): EasingDef {
  return EASINGS.find(item => item.id === id) ?? EASINGS[0];
}

export function cssEasing(id: string | undefined): string {
  const e = easingDef(id);
  return e.id === 'linear' ? 'linear' : `cubic-bezier(${e.bezier.join(',')})`;
}

/** Solve a CSS-style cubic-bezier(x1,y1,x2,y2) easing at progress t in [0,1]. */
export function cubicBezierAt(x1: number, y1: number, x2: number, y2: number, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (x1 === y1 && x2 === y2) return t;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (s: number) => ((ax * s + bx) * s + cx) * s;
  const dx = (s: number) => (3 * ax * s + 2 * bx) * s + cx;
  let s = t;
  for (let i = 0; i < 8; i++) {
    const err = sx(s) - t;
    if (Math.abs(err) < 1e-7) return ((ay * s + by) * s + cy) * s;
    const slope = dx(s);
    if (Math.abs(slope) < 1e-6) break;
    s -= err / slope;
  }
  let lo = 0, hi = 1;
  s = t;
  for (let i = 0; i < 40; i++) {
    const v = sx(s);
    if (Math.abs(v - t) < 1e-7) break;
    if (v < t) lo = s; else hi = s;
    s = (lo + hi) / 2;
  }
  return ((ay * s + by) * s + cy) * s;
}

export function ease(id: string | undefined, t: number): number {
  const [x1, y1, x2, y2] = easingDef(id).bezier;
  return cubicBezierAt(x1, y1, x2, y2, t);
}
