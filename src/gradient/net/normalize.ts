import { FIELD_SPACES } from '../engine/colorScience';
import { parseColor } from '../engine/color';
import { clamp, r3 } from './geometry';
import {
  BACK_MODES, DEFAULT_FOLD, DEFAULT_NET_COLOR, DEFAULT_NET_FX, DEFAULT_DEPTH, DEFAULT_RELIEF, DEPTH_DEBUG, FOLD_KINDS, DEFAULT_SURFACE, DEFORM_COMPOSITIONS, DEFORM_KINDS, HANDLE_DIRS, HANDLE_MODES, HUE_PATHS, NET_FALLOFFS, NODE_FX_KEYS, RELIEF_PATTERNS, RELIEF_PROFILES, cellKey, nodeKey,
  type DeformComposition, type HandleDir, type NetCell, type NetColor, type NetDeform, type NetDepth, type NetFold, type NetEdgeSettings, type NetEffect, type NetFx, type NetGrade, type NetMesh, type NetNode, type NetRegion, type NetRelief, type NetReliefImage, type NetSurface, type NodeFx, type Vec2,
} from './types';

/* Validation / repair for net meshes loaded from a project file, a preset or the clipboard.
 * A mesh that cannot be repaired returns null (the caller keeps the layer as an ordinary gradient layer); everything else is
 * clamped into a safe range so a hand-edited or damaged file can never produce NaN geometry or an unbounded tessellation. */

export const NET_LIMITS = { minLines: 2, maxLines: 24, pos: [-300, 400] as const, handle: [-400, 400] as const } as const;

const num = (v: unknown, lo: number, hi: number, fb: number) => { const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? clamp(n, lo, hi) : fb; };
const pick = <T extends string>(v: unknown, list: readonly T[], fb: T): T => (typeof v === 'string' && (list as readonly string[]).includes(v) ? v as T : fb);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
export const hexOf = (v: unknown, fb: string) => { if (typeof v !== 'string') return fb; const p = parseColor(v); return p ? p.hex : fb; };
const str = (v: unknown, fb: string, max = 60) => (typeof v === 'string' ? v.slice(0, max) : fb);

export const cloneNet = (net: NetMesh): NetMesh => JSON.parse(JSON.stringify(net));

/** Ids are one letter + a base-36 counter ("r0", "c1f"); the counter must stay above every id already in use. */
export function bumpSeq(net: NetMesh, ids: readonly string[]): void {
  for (const id of ids) { const n = parseInt(id.slice(1), 36); if (Number.isFinite(n) && n >= net.seq) net.seq = n + 1; }
}

/** Next stable id for a row / column / region / deformation / effect. Mutates the counter on the mesh it is given, so call it on a clone. */
export const nextId = (net: NetMesh, prefix: string) => `${prefix}${(net.seq++).toString(36)}`;

export function defaultNode(x: number, y: number, color = '#808080'): NetNode {
  return { x, y, color, alpha: 1, h: { t: { x: 0, y: 0 }, r: { x: 0, y: 0 }, b: { x: 0, y: 0 }, l: { x: 0, y: 0 } }, mode: 'auto' };
}

export function normalizeGrade(raw: unknown): NetGrade {
  const r = obj(raw), out: NetGrade = {};
  if (r.brightness !== undefined) out.brightness = num(r.brightness, -1, 1, 0);
  if (r.contrast !== undefined) out.contrast = num(r.contrast, 0, 3, 1);
  if (r.saturation !== undefined) out.saturation = num(r.saturation, 0, 3, 1);
  if (r.hue !== undefined) out.hue = num(r.hue, -360, 360, 0);
  if (r.gamma !== undefined) out.gamma = num(r.gamma, 0.2, 4, 1);
  if (r.grain !== undefined) out.grain = num(r.grain, 0, 1, 0);
  return out;
}
export const gradeIsEmpty = (g: NetGrade | undefined) => !g || Object.keys(g).length === 0;

export function normalizeEffects(raw: unknown, net: NetMesh): NetEffect[] {
  if (!Array.isArray(raw)) return [];
  const out: NetEffect[] = [];
  for (const e of raw.slice(0, 12)) {
    const r = obj(e);
    if (typeof r.type !== 'string' || !r.type) continue;
    const params: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj(r.params))) if (typeof v === 'number' && Number.isFinite(v)) params[k] = v;
    out.push({ id: typeof r.id === 'string' && r.id ? r.id : nextId(net, 'e'), type: r.type, enabled: r.enabled !== false, params, ...(r.opacity !== undefined ? { opacity: num(r.opacity, 0, 1, 1) } : {}) });
  }
  return out;
}

/** Effect amounts of a node: 0…1 each, zero amounts are dropped, no amounts at all returns undefined. */
export function normalizeNodeFx(raw: unknown): NodeFx | undefined {
  const r = obj(raw), out: NodeFx = {};
  for (const k of NODE_FX_KEYS) {
    if (r[k] === undefined) continue;
    const v = Math.round(num(r[k], 0, 1, 0) * 1000) / 1000;
    if (v > 0) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The look of the node effects. Only values that differ from the defaults are kept; all defaults returns undefined. */
export function normalizeNetFx(raw: unknown): Partial<NetFx> | undefined {
  const r = obj(raw), d = DEFAULT_NET_FX, out: Partial<NetFx> = {};
  const take = (k: 'reach' | 'grainSize' | 'softenSize' | 'glowSize', lo: number, hi: number) => {
    if (r[k] === undefined) return;
    const v = Math.round(num(r[k], lo, hi, d[k]) * 1000) / 1000;
    if (Math.abs(v - d[k]) > 1e-9) out[k] = v;
  };
  take('reach', 0, 1); take('grainSize', 1, 8); take('softenSize', 0.2, 6); take('glowSize', 1, 20);
  if (r.scope === 'nodes' || r.effectsScope === 'nodes' || r.textureScope === 'nodes') out.scope = 'nodes';
  return Object.keys(out).length ? out : undefined;
}

/** Ranges of the numeric surface settings (the Surface tab and the renderer share them). */
export const RELIEF_RANGES = {
  size: [0.5, 40], angle: [-360, 360], aspect: [0.25, 4], gap: [0, 0.6], corner: [0, 1], bevel: [0.04, 1], dome: [0, 1], stagger: [0, 1], warp: [0, 1],
  depth: [0, 2], refraction: [0, 2], dispersion: [0, 1], frost: [0, 1], grain: [0, 1], light: [-360, 720], shine: [0, 2], gloss: [0, 1], shade: [0, 2], edge: [0, 2],
  occlusion: [-1, 1], strength: [0, 1], drift: [-3, 3], spin: [-120, 120],
} as const satisfies Record<string, readonly [number, number]>;
export type ReliefNumberKey = keyof typeof RELIEF_RANGES;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
export const RELIEF_IMAGE_MAX_EDGE = 320;

/** A height-map picture: small integer size and exactly w × h bytes of base64 data, or nothing. */
export function normalizeReliefImage(raw: unknown): NetReliefImage | undefined {
  const r = obj(raw), w = Math.round(num(r.w, 0, 4096, 0)), h = Math.round(num(r.h, 0, 4096, 0));
  if (w < 2 || h < 2 || w > RELIEF_IMAGE_MAX_EDGE || h > RELIEF_IMAGE_MAX_EDGE || typeof r.data !== 'string' || !BASE64.test(r.data)) return undefined;
  const pad = r.data.endsWith('==') ? 2 : r.data.endsWith('=') ? 1 : 0;
  if (r.data.length % 4 !== 0 || (r.data.length / 4) * 3 - pad !== w * h) return undefined;
  return { w, h, data: r.data };
}

/** The surface layer. Only values that differ from the defaults are kept; nothing but defaults returns undefined. */
export function normalizeRelief(raw: unknown): Partial<NetRelief> | undefined {
  const r = obj(raw), d = DEFAULT_RELIEF, out: Partial<NetRelief> = {};
  if (r.on === true) out.on = true;
  const pattern = pick(r.pattern, RELIEF_PATTERNS, d.pattern); if (pattern !== d.pattern) out.pattern = pattern;
  const profile = pick(r.profile, RELIEF_PROFILES, d.profile); if (profile !== d.profile) out.profile = profile;
  const limit = r.limit === 'nodes' ? 'nodes' : 'all'; if (limit !== d.limit) out.limit = limit;
  const fit = r.imageFit === 'tile' ? 'tile' : 'cover'; if (fit !== d.imageFit) out.imageFit = fit;
  for (const k of ['snap', 'invert'] as const) if (typeof r[k] === 'boolean' && r[k] !== d[k]) out[k] = r[k] as boolean;
  for (const k of Object.keys(RELIEF_RANGES) as ReliefNumberKey[]) {
    if (r[k] === undefined) continue;
    const [lo, hi] = RELIEF_RANGES[k], v = Math.round(num(r[k], lo, hi, d[k]) * 1000) / 1000;
    if (Math.abs(v - d[k]) > 1e-9) out[k] = v;
  }
  const image = normalizeReliefImage(r.image);
  if (image) out.image = image;
  return Object.keys(out).length ? out : undefined;
}

/* ═══════════ Fold & depth ═══════════ */
export const DEPTH_RANGES = {
  autoDepth: [0, 25], autoSoft: [0, 25], manualGain: [0, 3],
  lightAngle: [-360, 720], lightElev: [5, 89], lightStrength: [0, 2], lightSoft: [0, 1], lightAmbient: [0, 1], shine: [0, 1.5], gloss: [0, 1],
  shadowOpacity: [0, 1], shadowBlur: [0, 12], shadowSpread: [0, 40], shadowAngle: [-360, 720], shadowElev: [5, 85],
  aoStrength: [0, 1], aoRadius: [0.2, 20], backDarken: [0, 0.9], backKeep: [0, 1], backOpacity: [0, 1], backShine: [0, 2],
} as const satisfies Record<string, readonly [number, number]>;
export type DepthNumberKey = keyof typeof DEPTH_RANGES;
export const FOLD_RANGES = {
  curve: [-1, 1], direction: [-360, 360], position: [-100, 100], strength: [0, 1], width: [0.5, 60], depth: [0, 30],
  softness: [0, 1], falloff: [0.4, 3], asymmetry: [-0.9, 0.9], taper: [0, 1], wobble: [0, 1],
} as const satisfies Record<string, readonly [number, number]>;
export type FoldNumberKey = keyof typeof FOLD_RANGES;
export const MAX_FOLDS = 12;
export const NODE_DEPTH_RANGE = [-30, 30] as const;

/** One fold: every field present and in range. `net` supplies ids for folds that arrive without one. */
export function normalizeFold(raw: unknown, net: NetMesh): NetFold | null {
  const r = obj(raw), path: Vec2[] = [];
  if (Array.isArray(r.path)) for (const p of r.path.slice(0, 4)) { const o = obj(p); path.push({ x: r3(num(o.x, -100, 200, 50)), y: r3(num(o.y, -100, 200, 50)) }); }
  if (path.length < 2) return null;
  const fold: NetFold = {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 16) : nextId(net, 'f'), enabled: r.enabled !== false, kind: pick(r.kind, FOLD_KINDS, DEFAULT_FOLD.kind), path,
    curve: 0, direction: 0, position: 0, strength: 0, width: 0, depth: 0, softness: 0, falloff: 1, asymmetry: 0, taper: 0, wobble: 0,
  };
  for (const k of Object.keys(FOLD_RANGES) as FoldNumberKey[]) { const [lo, hi] = FOLD_RANGES[k]; fold[k] = Math.round(num(r[k], lo, hi, DEFAULT_FOLD[k]) * 1000) / 1000; }
  if (typeof r.name === 'string' && r.name.trim()) fold.name = r.name.trim().slice(0, 40);
  return fold;
}

/** The fold & depth settings. Only values that differ from the defaults are kept; nothing but defaults returns undefined. */
export function normalizeDepth(raw: unknown, net: NetMesh): Partial<NetDepth> | undefined {
  const r = obj(raw), d = DEFAULT_DEPTH, out: Partial<NetDepth> = {};
  for (const k of ['on', 'auto', 'lit', 'shadow', 'shadowFollow', 'ao'] as const) if (typeof r[k] === 'boolean' && r[k] !== d[k]) out[k] = r[k] as boolean;
  const side = r.autoSide === 'back' ? 'back' : 'front'; if (side !== d.autoSide) out.autoSide = side;
  const back = pick(r.backMode, BACK_MODES, d.backMode); if (back !== d.backMode) out.backMode = back;
  const debug = pick(r.debug, DEPTH_DEBUG, d.debug); if (debug !== d.debug) out.debug = debug;
  for (const k of ['lightColor', 'shadowColor', 'backColor'] as const) { const v = hexOf(r[k], d[k]); if (v.toLowerCase() !== d[k].toLowerCase()) out[k] = v; }
  for (const k of Object.keys(DEPTH_RANGES) as DepthNumberKey[]) {
    if (r[k] === undefined) continue;
    const [lo, hi] = DEPTH_RANGES[k], v = Math.round(num(r[k], lo, hi, d[k]) * 1000) / 1000;
    if (Math.abs(v - d[k]) > 1e-9) out[k] = v;
  }
  if (Array.isArray(r.folds)) {
    const folds: NetFold[] = [], seen = new Set<string>();
    for (const f of r.folds.slice(0, MAX_FOLDS)) {
      const fold = normalizeFold(f, net);
      if (!fold) continue;
      while (seen.has(fold.id)) fold.id = nextId(net, 'f');
      seen.add(fold.id); folds.push(fold);
    }
    bumpSeq(net, folds.map(f => f.id));
    if (folds.length) out.folds = folds;
  }
  return Object.keys(out).length ? out : undefined;
}

function normalizeNode(raw: unknown, fb: { x: number; y: number; color: string }): NetNode | null {
  const r = obj(raw);
  if (!Object.keys(r).length) return null;
  const h = obj(r.h);
  const vec = (v: unknown): Vec2 => { const o = obj(v); return { x: r3(num(o.x, NET_LIMITS.handle[0], NET_LIMITS.handle[1], 0)), y: r3(num(o.y, NET_LIMITS.handle[0], NET_LIMITS.handle[1], 0)) }; };
  const node: NetNode = {
    x: r3(num(r.x, NET_LIMITS.pos[0], NET_LIMITS.pos[1], fb.x)), y: r3(num(r.y, NET_LIMITS.pos[0], NET_LIMITS.pos[1], fb.y)),
    color: hexOf(r.color, fb.color), alpha: num(r.alpha, 0, 1, 1),
    h: { t: vec(h.t), r: vec(h.r), b: vec(h.b), l: vec(h.l) },
    mode: pick(r.mode, HANDLE_MODES, 'auto'),
  };
  if (typeof r.shaderMotion === 'boolean') node.shaderMotion = r.shaderMotion;
  if (Array.isArray(r.off)) { const off = HANDLE_DIRS.filter(d => (r.off as unknown[]).includes(d)); if (off.length) node.off = off; }
  if (r.influence !== undefined) node.influence = num(r.influence, 0, 2, 1);
  if (r.dominance !== undefined) node.dominance = num(r.dominance, 0.25, 4, 1);
  if (r.tension !== undefined) node.tension = num(r.tension, 0, 2, 1);
  if (r.softness !== undefined) node.softness = num(r.softness, 0, 1, 0.5);
  if (r.spread !== undefined) node.spread = num(r.spread, 0, 2, 1);
  if (typeof r.falloff === 'string' && (NET_FALLOFFS as readonly string[]).includes(r.falloff)) node.falloff = r.falloff as typeof NET_FALLOFFS[number];
  if (r.customFalloff !== undefined) node.customFalloff = num(r.customFalloff, 0.25, 4, 1);
  if (r.boundarySharpness !== undefined) node.boundarySharpness = num(r.boundarySharpness, 0, 1, 0.5);
  if (r.stretch !== undefined) node.stretch = num(r.stretch, 0, 2, 1);
  if (r.depth !== undefined) { const z = Math.round(num(r.depth, NODE_DEPTH_RANGE[0], NODE_DEPTH_RANGE[1], 0) * 1000) / 1000; if (z !== 0) node.depth = z; }
  const fx = normalizeNodeFx(r.fx);
  if (fx) node.fx = fx;
  if (typeof r.locked === 'boolean') node.locked = r.locked;
  if (r.hidden === true) node.hidden = true;
  if (typeof r.label === 'string' && r.label.trim()) node.label = r.label.trim().slice(0, 40);
  return node;
}

function uniqueIds(raw: unknown, prefix: string): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>(), out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string' || !v || v.includes(':') || v.includes('|') || seen.has(v)) continue;
    seen.add(v); out.push(v);
  }
  void prefix;
  return out.length >= NET_LIMITS.minLines && out.length <= NET_LIMITS.maxLines ? out : null;
}

export function normalizeSurface(raw: unknown): NetSurface {
  const r = obj(raw);
  return { mode: r.mode === 'straight' ? 'straight' : 'curved', tension: num(r.tension, 0, 2, DEFAULT_SURFACE.tension), detail: num(r.detail, 0.5, 3, DEFAULT_SURFACE.detail) };
}

export function normalizeNetColor(raw: unknown): NetColor {
  const r = obj(raw), d = DEFAULT_NET_COLOR;
  return {
    space: pick(r.space, FIELD_SPACES, d.space), huePath: pick(r.huePath, HUE_PATHS, d.huePath),
    smooth: num(r.smooth, 0, 1, d.smooth), tension: num(r.tension, 0, 1, d.tension), spread: num(r.spread, 0.25, 2, d.spread), overshoot: num(r.overshoot, 0, 1, d.overshoot),
    brightness: num(r.brightness, -1, 1, d.brightness), contrast: num(r.contrast, 0, 3, d.contrast), saturation: num(r.saturation, 0, 3, d.saturation), gamma: num(r.gamma, 0.2, 4, d.gamma), hue: num(r.hue, -360, 360, d.hue),
    grain: num(r.grain, 0, 1, d.grain), dither: r.dither === undefined ? d.dither : r.dither === true,
  };
}

export function normalizeDeform(raw: unknown, net: NetMesh, regionIds: ReadonlySet<string>): NetDeform | null {
  const r = obj(raw);
  const kind = pick(r.kind, DEFORM_KINDS, 'wave');
  if (typeof r.kind !== 'string' || !(DEFORM_KINDS as readonly string[]).includes(r.kind)) return null;
  return {
    id: typeof r.id === 'string' && r.id ? r.id : nextId(net, 'd'), kind, enabled: r.enabled !== false,
    ...(typeof r.name === 'string' && r.name.trim() ? { name: r.name.trim().slice(0, 40) } : {}),
    composition: typeof r.composition === 'string' && DEFORM_COMPOSITIONS.includes(r.composition as DeformComposition) ? r.composition as DeformComposition : 'sequential',
    strength: num(r.strength, 0, 1, 0.2), scale: num(r.scale, 0.1, 8, 1), frequency: num(r.frequency, 0.1, 40, 3), direction: num(r.direction, -360, 360, 0),
    cx: num(r.cx, -100, 200, 50), cy: num(r.cy, -100, 200, 50), radius: num(r.radius, 0, 300, 0), falloff: num(r.falloff, 0, 1, 0.6),
    speed: num(r.speed, -4, 4, 0), phase: num(r.phase, -1000, 1000, 0), seed: Math.round(num(r.seed, 0, 99999, 1)),
    octaves: Math.round(num(r.octaves, 1, 8, 4)), roughness: num(r.roughness, 0.1, 0.9, 0.55),
    mask: typeof r.mask === 'string' && regionIds.has(r.mask) ? r.mask : null, influence: num(r.influence, 0, 1, 1),
  };
}

/** Validates a mesh of unknown origin. Returns null when no usable grid can be recovered. */
export function normalizeNet(raw: unknown): NetMesh | null {
  const r = obj(raw);
  const rows = uniqueIds(r.rows, 'r'), cols = uniqueIds(r.cols, 'c');
  if (!rows || !cols) return null;
  const rawNodes = obj(r.nodes);
  const net: NetMesh = {
    v: 1, seq: Math.max(0, Math.floor(num(r.seq, 0, 1e9, 0))), name: typeof r.name === 'string' ? r.name.slice(0, 80) : undefined,
    rows, cols, nodes: {}, regions: [], deform: [], surface: normalizeSurface(r.surface), color: normalizeNetColor(r.color),
    base: r.base === '' ? '' : hexOf(r.base, ''), seed: Math.round(num(r.seed, 0, 1e6, 1)),
  };
  if (net.name === undefined) delete net.name;
  const look = normalizeNetFx(r.fx);
  if (look) net.fx = look;
  const relief = normalizeRelief(r.relief);
  if (relief) net.relief = relief;
  const depth = normalizeDepth(r.depth, net);
  if (depth) net.depth = depth;
  const nr = rows.length, nc = cols.length;
  let present = 0;
  rows.forEach((rid, ri) => cols.forEach((cid, ci) => {
    const key = nodeKey(rid, cid);
    const n = normalizeNode(rawNodes[key], { x: (ci / (nc - 1)) * 100, y: (ri / (nr - 1)) * 100, color: '#808080' });
    if (n) { net.nodes[key] = n; present++; }
  }));
  if (present < Math.ceil(nr * nc * 0.5)) return null;
  // repair holes with the uniform-grid position and the colour of the nearest existing node in the same row
  rows.forEach((rid, ri) => cols.forEach((cid, ci) => {
    const key = nodeKey(rid, cid);
    if (net.nodes[key]) return;
    let color = '#808080';
    for (let d = 1; d < nc; d++) {
      const a = net.nodes[nodeKey(rid, cols[ci - d] ?? '')] ?? net.nodes[nodeKey(rid, cols[ci + d] ?? '')];
      if (a) { color = a.color; break; }
    }
    net.nodes[key] = defaultNode(r3((ci / (nc - 1)) * 100), r3((ri / (nr - 1)) * 100), color);
  }));
  bumpSeq(net, [...rows, ...cols]);

  const edges = obj(r.edges), validEdge = new Set<string>();
  rows.forEach(rid => cols.forEach(cid => { validEdge.add(`h:${rid}:${cid}`); validEdge.add(`v:${rid}:${cid}`); }));
  for (const [k, v] of Object.entries(edges)) {
    if (!validEdge.has(k)) continue;
    const e = obj(v), out: NetEdgeSettings = {};
    if (e.mode === 'linear') out.mode = 'linear';
    if (Object.keys(out).length) (net.edges ??= {})[k] = out;
  }
  const validCell = new Set<string>();
  rows.slice(0, -1).forEach(rid => cols.slice(0, -1).forEach(cid => validCell.add(cellKey(rid, cid))));
  const cells = obj(r.cells);
  for (const [k, v] of Object.entries(cells)) {
    if (!validCell.has(k)) continue;
    const c = obj(v), grade = normalizeGrade(c), out: NetCell = { ...grade };
    const fx = normalizeEffects(c.effects, net);
    if (fx.length) out.effects = fx;
    if (Object.keys(out).length) (net.cells ??= {})[k] = out;
  }
  if (Array.isArray(r.regions)) {
    for (const raw of r.regions.slice(0, 32)) {
      const g = obj(raw);
      const cellsIn = Array.isArray(g.cells) ? Array.from(new Set((g.cells as unknown[]).filter((c): c is string => typeof c === 'string' && validCell.has(c)))) : [];
      const region: NetRegion = {
        id: typeof g.id === 'string' && g.id && !net.regions.some(x => x.id === g.id) ? g.id : nextId(net, 'g'), name: str(g.name, `Region ${net.regions.length + 1}`), color: hexOf(g.color, '#ff6b6b'),
        cells: cellsIn, visible: g.visible !== false, opacity: num(g.opacity, 0, 1, 1), feather: num(g.feather, 0, 1, 0), expand: num(g.expand, -200, 200, 0),
        adjust: normalizeGrade(g.adjust), effects: normalizeEffects(g.effects, net),
      };
      if (g.locked === true) region.locked = true;
      bumpSeq(net, [region.id]);
      net.regions.push(region);
    }
  }
  const regionIds = new Set(net.regions.map(g => g.id));
  if (Array.isArray(r.deform)) {
    for (const raw of r.deform.slice(0, 32)) {
      const d = normalizeDeform(raw, net, regionIds);
      if (!d) continue;
      if (net.deform.some(x => x.id === d.id)) d.id = nextId(net, 'd');
      bumpSeq(net, [d.id]);
      net.deform.push(d);
    }
  }
  return net;
}

/** Drops cell data / region cells that point at cells which no longer exist (after a topology edit). */
export function pruneNet(net: NetMesh): NetMesh {
  const valid = new Set<string>();
  net.rows.slice(0, -1).forEach(rid => net.cols.slice(0, -1).forEach(cid => valid.add(cellKey(rid, cid))));
  if (net.cells) {
    for (const k of Object.keys(net.cells)) if (!valid.has(k)) delete net.cells[k];
    if (!Object.keys(net.cells).length) delete net.cells;
  }
  for (const g of net.regions) g.cells = g.cells.filter(c => valid.has(c));
  const validEdge = new Set<string>();
  net.rows.forEach(rid => net.cols.forEach(cid => { validEdge.add(`h:${rid}:${cid}`); validEdge.add(`v:${rid}:${cid}`); }));
  if (net.edges) {
    for (const k of Object.keys(net.edges)) if (!validEdge.has(k)) delete net.edges[k];
    if (!Object.keys(net.edges).length) delete net.edges;
  }
  const ids = new Set(net.regions.map(g => g.id));
  for (const d of net.deform) if (d.mask && !ids.has(d.mask)) d.mask = null;
  return net;
}

export const HANDLE_KEYS = HANDLE_DIRS as readonly HandleDir[];
