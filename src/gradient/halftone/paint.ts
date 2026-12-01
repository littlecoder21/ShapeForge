import type { PaintMap } from './types';

/* ═══════════ Density paint map ═══════════
 * A low-resolution, non-destructive influence map. It never touches the source image or the pattern; the generator reads
 * it as three signed channels: density (±1 adds / removes dots), size (±1 grows / shrinks dots) and spacing (±1 pushes dots
 * apart / together). A channel is stored as signed bytes (−127…127 ↔ −1…1) in base64, and an all-zero channel is the empty
 * string, so an unpainted layer adds nothing to a saved project.
 */

export interface PaintField { w: number; h: number; density: Int8Array; size: Int8Array; spacing: Int8Array }
export type PaintChannel = 'density' | 'size' | 'spacing';
export type PaintTool = 'increase' | 'reduce' | 'eraser' | 'smooth' | 'restore' | 'size' | 'spacing';
export const PAINT_TOOLS: { id: PaintTool; label: string; blurb: string }[] = [
  { id: 'increase', label: 'Increase density', blurb: 'Paint where more dots should appear.' },
  { id: 'reduce', label: 'Reduce density', blurb: 'Paint where dots should thin out.' },
  { id: 'eraser', label: 'Eraser', blurb: 'Removes paint (all channels) under the brush.' },
  { id: 'smooth', label: 'Smooth', blurb: 'Softens the painted map under the brush.' },
  { id: 'restore', label: 'Restore', blurb: 'Brings the map back toward how it was when you started painting.' },
  { id: 'size', label: 'Dot size', blurb: 'Grows dots (or shrinks them with Subtract).' },
  { id: 'spacing', label: 'Spacing', blurb: 'Pushes dots apart (or pulls them together with Subtract).' },
];
export interface PaintBrush {
  tool: PaintTool;
  /** brush radius, % of the shorter canvas side */
  radius: number;
  /** 0…1 */
  strength: number;
  /** 0…1: 0 = soft edge, 1 = hard edge */
  hardness: number;
  /** size / spacing tools: +1 add, −1 subtract */
  sign: 1 | -1;
}
export const defaultBrush = (over: Partial<PaintBrush> = {}): PaintBrush => ({ tool: 'increase', radius: 9, strength: 0.5, hardness: 0.25, sign: 1, ...over });

/* ───────────── encode / decode ───────────── */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_REV = (() => { const t = new Int16Array(128).fill(-1); for (let i = 0; i < 64; i++) t[B64.charCodeAt(i)] = i; return t; })();

export function encodeChannel(a: Int8Array): string {
  let any = false;
  for (let i = 0; i < a.length; i++) if (a[i] !== 0) { any = true; break; }
  if (!any) return '';
  let out = '';
  for (let i = 0; i < a.length; i += 3) {
    const b0 = a[i] & 255, b1 = i + 1 < a.length ? a[i + 1] & 255 : 0, b2 = i + 2 < a.length ? a[i + 2] & 255 : 0, n = (b0 << 16) | (b1 << 8) | b2;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < a.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < a.length ? B64[n & 63] : '=');
  }
  return out;
}
export function decodeChannel(s: string, n: number): Int8Array {
  const out = new Int8Array(n);
  if (!s) return out;
  let o = 0;
  for (let i = 0; i + 3 < s.length + 0 && o < n; i += 4) {
    const c0 = B64_REV[s.charCodeAt(i)], c1 = B64_REV[s.charCodeAt(i + 1)], c2 = s[i + 2] === '=' ? 0 : B64_REV[s.charCodeAt(i + 2)], c3 = s[i + 3] === '=' ? 0 : B64_REV[s.charCodeAt(i + 3)];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) break;
    const v = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[o++] = (v >> 16) << 24 >> 24;
    if (o < n && s[i + 2] !== '=') out[o++] = (v >> 8) << 24 >> 24;
    if (o < n && s[i + 3] !== '=') out[o++] = v << 24 >> 24;
  }
  return out;
}
export const decodePaint = (m: PaintMap): PaintField => ({ w: m.w, h: m.h, density: decodeChannel(m.density, m.w * m.h), size: decodeChannel(m.size, m.w * m.h), spacing: decodeChannel(m.spacing, m.w * m.h) });
export const encodePaint = (f: PaintField): PaintMap => ({ w: f.w, h: f.h, density: encodeChannel(f.density), size: encodeChannel(f.size), spacing: encodeChannel(f.spacing) });
export const emptyField = (w: number, h: number): PaintField => ({ w, h, density: new Int8Array(w * h), size: new Int8Array(w * h), spacing: new Int8Array(w * h) });
export const cloneField = (f: PaintField): PaintField => ({ w: f.w, h: f.h, density: f.density.slice(), size: f.size.slice(), spacing: f.spacing.slice() });
export function isPaintEmpty(m: PaintMap): boolean { return !m.density && !m.size && !m.spacing; }

/** The map's grid for a canvas: the long side is PAINT cells, the short side keeps the canvas aspect. */
export function paintGrid(W: number, H: number, long = 96): { w: number; h: number } {
  const a = W / Math.max(1, H);
  return a >= 1 ? { w: long, h: Math.max(8, Math.round(long / a)) } : { w: Math.max(8, Math.round(long * a)), h: long };
}

/* ───────────── sampling ───────────── */

/** bilinear sample of one channel at normalised canvas coordinates (u, v ∈ 0…1) → −1…1 */
export function samplePaint(a: Int8Array, w: number, h: number, u: number, v: number): number {
  const x = u * w - 0.5, y = v * h - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (i: number, j: number) => a[Math.min(h - 1, Math.max(0, j)) * w + Math.min(w - 1, Math.max(0, i))];
  const v00 = at(x0, y0), v10 = at(x0 + 1, y0), v01 = at(x0, y0 + 1), v11 = at(x0 + 1, y0 + 1);
  return ((v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy) / 127;
}

/* ───────────── editing ───────────── */

const q = (v: number) => Math.max(-127, Math.min(127, Math.round(v)));

/** Stamp the brush once at canvas position (x, y) in px of a W × H canvas. `baseline` is the map "restore" returns to. */
export function stamp(f: PaintField, brush: PaintBrush, x: number, y: number, W: number, H: number, baseline?: PaintField | null): void {
  const minSide = Math.min(W, H), R = Math.max(1, (brush.radius / 100) * minSide);
  const cw = W / f.w, ch = H / f.h;
  const i0 = Math.max(0, Math.floor((x - R) / cw)), i1 = Math.min(f.w - 1, Math.ceil((x + R) / cw));
  const j0 = Math.max(0, Math.floor((y - R) / ch)), j1 = Math.min(f.h - 1, Math.ceil((y + R) / ch));
  const inner = brush.hardness;
  const snapshot = brush.tool === 'smooth' ? { density: f.density.slice(), size: f.size.slice(), spacing: f.spacing.slice() } : null;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const d = Math.hypot((i + 0.5) * cw - x, (j + 0.5) * ch - y) / R;
    if (d >= 1) continue;
    const t = d <= inner ? 1 : 1 - (d - inner) / Math.max(1e-3, 1 - inner), k = t * t * (3 - 2 * t) * brush.strength, idx = j * f.w + i;
    switch (brush.tool) {
      case 'increase': f.density[idx] = q(f.density[idx] + k * 40); break;
      case 'reduce': f.density[idx] = q(f.density[idx] - k * 40); break;
      case 'size': f.size[idx] = q(f.size[idx] + brush.sign * k * 40); break;
      case 'spacing': f.spacing[idx] = q(f.spacing[idx] + brush.sign * k * 40); break;
      case 'eraser': {
        const keep = 1 - Math.min(1, k * 1.6);
        f.density[idx] = q(f.density[idx] * keep); f.size[idx] = q(f.size[idx] * keep); f.spacing[idx] = q(f.spacing[idx] * keep);
        break;
      }
      case 'restore': {
        const r = Math.min(1, k * 1.2);
        f.density[idx] = q(f.density[idx] + ((baseline?.density[idx] ?? 0) - f.density[idx]) * r);
        f.size[idx] = q(f.size[idx] + ((baseline?.size[idx] ?? 0) - f.size[idx]) * r);
        f.spacing[idx] = q(f.spacing[idx] + ((baseline?.spacing[idx] ?? 0) - f.spacing[idx]) * r);
        break;
      }
      case 'smooth': {
        const s = snapshot!, r = Math.min(1, k * 1.2);
        for (const ch2 of ['density', 'size', 'spacing'] as const) {
          let sum = 0, n = 0;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const ii = i + di, jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < f.w && jj < f.h) { sum += s[ch2][jj * f.w + ii]; n++; }
          }
          f[ch2][idx] = q(s[ch2][idx] + (sum / n - s[ch2][idx]) * r);
        }
        break;
      }
    }
  }
}

/** Stamp along a segment so fast strokes stay continuous (a stamp every quarter radius). */
export function strokeSegment(f: PaintField, brush: PaintBrush, x0: number, y0: number, x1: number, y1: number, W: number, H: number, baseline?: PaintField | null): void {
  const R = Math.max(1, (brush.radius / 100) * Math.min(W, H)), step = Math.max(1, R * 0.25), dist = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(dist / step));
  for (let k = 1; k <= n; k++) stamp(f, brush, x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, W, H, baseline);
}

export function invertField(f: PaintField, channels: PaintChannel[] = ['density']): void {
  for (const c of channels) for (let i = 0; i < f[c].length; i++) f[c][i] = q(-f[c][i]);
}
export function clearField(f: PaintField, channels: PaintChannel[] = ['density', 'size', 'spacing']): void {
  for (const c of channels) f[c].fill(0);
}
/** box blur of every channel, `passes` times */
export function blurField(f: PaintField, passes = 1): void {
  for (let p = 0; p < passes; p++) for (const c of ['density', 'size', 'spacing'] as const) {
    const src = f[c].slice();
    for (let j = 0; j < f.h; j++) for (let i = 0; i < f.w; i++) {
      let sum = 0, n = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const ii = i + di, jj = j + dj; if (ii >= 0 && jj >= 0 && ii < f.w && jj < f.h) { sum += src[jj * f.w + ii]; n++; } }
      f[c][j * f.w + i] = q(sum / n);
    }
  }
}

/** Snapshot-based undo / redo of the encoded map (so history survives as plain strings). */
export class PaintHistory {
  private stack: PaintMap[] = [];
  private index = -1;
  constructor(initial: PaintMap, private readonly limit = 40) { this.stack = [{ ...initial }]; this.index = 0; }
  get canUndo() { return this.index > 0; }
  get canRedo() { return this.index < this.stack.length - 1; }
  /** record a new state (drops any redo branch) */
  push(m: PaintMap): void {
    const cur = this.stack[this.index];
    if (cur.density === m.density && cur.size === m.size && cur.spacing === m.spacing && cur.w === m.w && cur.h === m.h) return;
    this.stack = this.stack.slice(0, this.index + 1); this.stack.push({ ...m });
    if (this.stack.length > this.limit) this.stack.shift();
    this.index = this.stack.length - 1;
  }
  undo(): PaintMap | null { if (!this.canUndo) return null; this.index--; return { ...this.stack[this.index] }; }
  redo(): PaintMap | null { if (!this.canRedo) return null; this.index++; return { ...this.stack[this.index] }; }
  reset(m: PaintMap): void { this.stack = [{ ...m }]; this.index = 0; }
}
