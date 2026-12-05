import { decodeColor, encodeColor, hexToUnit, mixEncoded, unitToHex, type FieldSpace } from '../engine/colorScience';
import { rng } from '../engine/fieldNoise';
import { clamp } from './geometry';
import { cloneNet } from './normalize';
import { nodeKey, type NetMesh } from './types';

/* Palette tools: harmony generators, seeded random palettes and ways to pour a palette over the grid. Everything works in OKLCH, so
 * generated colours have even lightness and chroma instead of the muddy or neon surprises of HSL. */

export const oklchHex = (L: number, C: number, hDeg: number): string => unitToHex(decodeColor([clamp(L, 0, 1), Math.max(0, C), (hDeg * Math.PI) / 180], 'oklch'));
export function hexOklch(hex: string): { L: number; C: number; h: number } {
  const [L, C, h] = encodeColor(hexToUnit(hex), 'oklch');
  return { L, C, h: ((h * 180) / Math.PI + 360) % 360 };
}

/** Samples a multi-colour ramp at t (0…1), mixing in the given space. */
export function rampAt(colors: readonly string[], t: number, space: FieldSpace = 'oklab'): string {
  if (!colors.length) return '#808080';
  if (colors.length === 1) return colors[0];
  const x = clamp(t, 0, 1) * (colors.length - 1), i = Math.min(colors.length - 2, Math.floor(x)), f = x - i;
  const a = encodeColor(hexToUnit(colors[i]), space), b = encodeColor(hexToUnit(colors[i + 1]), space);
  return unitToHex(decodeColor(mixEncoded(a, b, f, space), space));
}

export const HARMONIES = ['analogous', 'complementary', 'triad', 'tetrad', 'split', 'monochrome'] as const;
export type Harmony = (typeof HARMONIES)[number];
export const HARMONY_LABEL: Readonly<Record<Harmony, string>> = { analogous: 'Analogous', complementary: 'Complementary', triad: 'Triad', tetrad: 'Tetrad', split: 'Split complement', monochrome: 'Monochrome' };
const HUE_OFFSETS: Readonly<Record<Harmony, readonly number[]>> = {
  analogous: [-36, -18, 0, 18, 36], complementary: [0, 180], triad: [0, 120, 240], tetrad: [0, 90, 180, 270], split: [0, 150, 210], monochrome: [0],
};

export function harmony(base: string, kind: Harmony, count = 5): string[] {
  const { L, C, h } = hexOklch(base), offs = HUE_OFFSETS[kind], out: string[] = [];
  for (let i = 0; i < count; i++) {
    const off = offs[i % offs.length], round = Math.floor(i / offs.length);
    const l = kind === 'monochrome' ? 0.28 + (0.62 * i) / Math.max(1, count - 1) : clamp(L + (round % 2 ? 0.12 : -0.04) * (round + 1) * 0.6, 0.2, 0.95);
    out.push(oklchHex(l, kind === 'monochrome' ? C * (0.7 + 0.3 * Math.sin(i)) : C * (1 - 0.08 * round), h + off));
  }
  return out;
}

export const MOODS = ['vivid', 'pastel', 'deep', 'neon', 'earth', 'mono'] as const;
export type Mood = (typeof MOODS)[number];
const MOOD: Readonly<Record<Mood, { L: [number, number]; C: [number, number] }>> = {
  vivid: { L: [0.62, 0.82], C: [0.14, 0.24] }, pastel: { L: [0.84, 0.95], C: [0.04, 0.09] }, deep: { L: [0.22, 0.5], C: [0.06, 0.16] },
  neon: { L: [0.66, 0.9], C: [0.2, 0.32] }, earth: { L: [0.4, 0.78], C: [0.05, 0.12] }, mono: { L: [0.2, 0.92], C: [0.01, 0.03] },
};

/** A seeded palette: hues spread with golden-angle steps and a little jitter, so neighbours are always distinct. */
export function randomPalette(seed: number, count = 5, mood: Mood = 'vivid'): string[] {
  const r = rng(seed * 7919 + 13), m = MOOD[mood], h0 = r() * 360, out: string[] = [];
  for (let i = 0; i < count; i++) {
    const h = mood === 'earth' ? 20 + r() * 70 : h0 + i * 137.508 + (r() - 0.5) * 24;
    out.push(oklchHex(m.L[0] + (m.L[1] - m.L[0]) * r(), m.C[0] + (m.C[1] - m.C[0]) * r(), h));
  }
  return mood === 'mono' ? out.sort((a, b) => hexOklch(a).L - hexOklch(b).L) : out;
}

/** The distinct node colours of a mesh, in grid order. */
export function netPalette(net: NetMesh): string[] {
  const seen = new Set<string>(), out: string[] = [];
  for (const rid of net.rows) for (const cid of net.cols) { const c = net.nodes[nodeKey(rid, cid)].color.toLowerCase(); if (!seen.has(c)) { seen.add(c); out.push(c); } }
  return out;
}

export const FILL_PATTERNS = ['sequential', 'horizontal', 'vertical', 'diagonal', 'radial', 'random', 'lightness'] as const;
export type FillPattern = (typeof FILL_PATTERNS)[number];
export const FILL_LABEL: Readonly<Record<FillPattern, string>> = { sequential: 'In order', horizontal: 'Left → right', vertical: 'Top → bottom', diagonal: 'Diagonal', radial: 'From the centre', random: 'Shuffled', lightness: 'By lightness' };

/** Pours a palette over the grid. Keeps positions, handles and every other node setting; only colours change. */
export function fillNetWithPalette(net: NetMesh, colors: readonly string[], pattern: FillPattern, seed = 1, keys?: ReadonlySet<string>): NetMesh {
  if (!colors.length) return net;
  const n = cloneNet(net), r = rng(seed), nc = n.cols.length;
  const order: { key: string; idx: number }[] = [];
  n.rows.forEach((rid, ri) => n.cols.forEach((cid, ci) => order.push({ key: nodeKey(rid, cid), idx: ri * nc + ci })));
  const rank = pattern === 'lightness' ? [...order].sort((a, b) => hexOklch(n.nodes[a.key].color).L - hexOklch(n.nodes[b.key].color).L).map((o, i) => [o.key, i / Math.max(1, order.length - 1)] as const) : [];
  const rankOf = new Map(rank);
  for (const { key, idx } of order) {
    const node = n.nodes[key];
    if (node.locked || (keys && !keys.has(key))) continue;
    let t: number;
    switch (pattern) {
      case 'sequential': node.color = colors[idx % colors.length]; continue;
      case 'random': node.color = colors[Math.floor(r() * colors.length)]; continue;
      case 'horizontal': t = node.x / 100; break;
      case 'vertical': t = node.y / 100; break;
      case 'diagonal': t = (node.x + node.y) / 200; break;
      case 'radial': t = Math.hypot(node.x - 50, node.y - 50) / 70.7; break;
      default: t = rankOf.get(key) ?? 0;
    }
    node.color = rampAt(colors, clamp(t, 0, 1));
  }
  return n;
}

/** Shifts hue (degrees), scales chroma and lightness of the chosen nodes (all when `keys` is omitted). */
export function shiftNetColors(net: NetMesh, o: { hue?: number; chroma?: number; lightness?: number }, keys?: ReadonlySet<string>): NetMesh {
  const n = cloneNet(net);
  for (const [key, node] of Object.entries(n.nodes)) {
    if (node.locked || (keys && !keys.has(key))) continue;
    const c = hexOklch(node.color);
    node.color = oklchHex(c.L + (o.lightness ?? 0), c.C * (o.chroma ?? 1), c.h + (o.hue ?? 0));
  }
  return n;
}

export function reverseNetColors(net: NetMesh): NetMesh {
  const n = cloneNet(net), list = n.rows.flatMap(rid => n.cols.map(cid => nodeKey(rid, cid)));
  const colours = list.map(k => n.nodes[k].color);
  list.forEach((k, i) => { if (!n.nodes[k].locked) n.nodes[k].color = colours[colours.length - 1 - i]; });
  return n;
}

export function invertNetColors(net: NetMesh): NetMesh {
  const n = cloneNet(net);
  for (const node of Object.values(n.nodes)) { if (node.locked) continue; const c = hexToUnit(node.color); node.color = unitToHex([1 - c[0], 1 - c[1], 1 - c[2]]); }
  return n;
}
