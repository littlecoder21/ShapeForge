import { cloneNet, nextId, normalizeDeform } from './normalize';
import { DEFORM_KINDS, type DeformKind, type NetDeform, type NetMesh } from './types';

/* ═══════════ Deformation stack — editing helpers ═══════════
 * Deformations are non-destructive (they never touch nodes or handles) and apply in list order, top to bottom. These helpers are pure:
 * every one returns a new mesh and leaves the input alone, so the studio's undo / redo covers them like any other edit.
 */

export const DEFORM_LIMIT = 32;

export const DEFORM_INFO: Readonly<Record<DeformKind, { label: string; hint: string }>> = {
  wave: { label: 'Wave', hint: 'Slides the surface sideways in a travelling sine wave.' },
  multiWave: { label: 'Multi-wave', hint: 'Combines two travelling wave scales for a richer, non-uniform surface.' },
  ripple: { label: 'Ripple', hint: 'Concentric rings pushing the surface in and out from a centre.' },
  twist: { label: 'Twist', hint: 'Rotates the surface more the further it lies along an axis — a wrung cloth.' },
  swirl: { label: 'Swirl', hint: 'A whirlpool: rotates the surface around a centre, strongest in the middle.' },
  bulge: { label: 'Bulge', hint: 'Pushes the surface outward from a centre, like a lens.' },
  pinch: { label: 'Pinch', hint: 'Pulls the surface in toward a centre.' },
  spherize: { label: 'Spherize', hint: 'Wraps the area onto a dome.' },
  fisheye: { label: 'Fisheye', hint: 'Bends the area through a bounded lens profile, strongest near its centre.' },
  perspective: { label: 'Perspective', hint: 'Compresses one side of the surface towards a vanishing direction.' },
  shear: { label: 'Shear', hint: 'Slides the surface sideways in proportion to its distance along an axis.' },
  taper: { label: 'Taper', hint: 'Narrows or widens the surface across a chosen axis.' },
  elastic: { label: 'Elastic', hint: 'Creates a damped, spring-like radial wave.' },
  melt: { label: 'Melt', hint: 'Pulls the surface along a direction with seeded, organic edge variation.' },
  fractalWarp: { label: 'Fractal warp', hint: 'Uses configurable multi-octave noise for deterministic, organic domain warping.' },
  displace: { label: 'Displace', hint: 'Soft, low-detail noise pushes the surface around — gentle organic drift.' },
  turbulence: { label: 'Turbulence', hint: 'Fine, layered noise — marbled, rippled, turbulent edges.' },
  flow: { label: 'Flow', hint: 'Follows a curl-noise field, so colours stream like liquid without tearing.' },
  radial: { label: 'Radial', hint: 'Lobes around a centre — petals and starbursts.' },
  directional: { label: 'Directional', hint: 'Stretches the surface along an angle.' },
  shockwave: { label: 'Shockwave', hint: 'A moving ring expands from a centre and fades as it travels.' },
  spiral: { label: 'Spiral wave', hint: 'A rotating wave winds outward from its centre.' },
  vortex: { label: 'Vortex', hint: 'Radial and tangential forces orbit around a pulsing centre.' },
  pulse: { label: 'Pulse', hint: 'A localized radial pulse repeatedly expands the surface.' },
  breathe: { label: 'Breathe', hint: 'The whole surface gently swells and relaxes around a centre.' },
  ribbon: { label: 'Ribbon', hint: 'A travelling wave bends into broad, flowing ribbons.' },
  sineFold: { label: 'Sine fold', hint: 'A travelling folded wave creates repeating soft creases.' },
  waveGrid: { label: 'Wave grid', hint: 'Crossing horizontal and vertical waves make a moving grid.' },
  interference: { label: 'Interference', hint: 'Two seeded wave sources combine into moving interference bands.' },
  orbit: { label: 'Orbit', hint: 'Concentric orbital bands rotate points around a centre.' },
  pendulum: { label: 'Pendulum', hint: 'The mesh swings around its centre with a smooth periodic rotation.' },
  squashStretch: { label: 'Squash & stretch', hint: 'The mesh compresses along one axis while expanding along the other.' },
  sway: { label: 'Sway', hint: 'A travelling bend sweeps along the selected direction.' },
  tunnel: { label: 'Tunnel', hint: 'Concentric logarithmic bands breathe inward and outward.' },
  magnetic: { label: 'Magnetic', hint: 'A pulsing attraction draws nearby surface points toward a centre.' },
  gravityWell: { label: 'Gravity well', hint: 'A distance-faded gravity field pulls in waves from a centre.' },
  liquid: { label: 'Liquid', hint: 'A multi-scale curl field advects like flowing liquid.' },
  advect: { label: 'Advect', hint: 'Seeded noise travels diagonally to create a drifting organic warp.' },
  pinwheel: { label: 'Pinwheel', hint: 'Angular lobes rotate around the centre like a soft pinwheel.' },
  accordion: { label: 'Accordion', hint: 'Travelling folds compress and stretch the surface along an axis.' },
};

/** Starting values per kind (everything not listed keeps the validated default). */
export const DEFORM_DEFAULTS: Readonly<Record<DeformKind, Partial<NetDeform>>> = {
  wave: { strength: 0.18, frequency: 2.5, direction: 0 },
  multiWave: { strength: 0.16, frequency: 2.5, direction: 0 },
  ripple: { strength: 0.15, frequency: 6 },
  twist: { strength: 0.35, direction: 0 },
  swirl: { strength: 0.6, radius: 45 },
  bulge: { strength: 0.5, radius: 45 },
  pinch: { strength: 0.5, radius: 45 },
  spherize: { strength: 0.7, radius: 45 },
  fisheye: { strength: 0.6, radius: 45 },
  perspective: { strength: 0.35, direction: 90 },
  shear: { strength: 0.3, direction: 0 },
  taper: { strength: 0.35, direction: 90 },
  elastic: { strength: 0.16, scale: 1.2, radius: 45 },
  melt: { strength: 0.2, scale: 1.5, direction: 90 },
  fractalWarp: { strength: 0.22, scale: 1.5, octaves: 5, roughness: 0.55 },
  displace: { strength: 0.25, scale: 1.5 },
  turbulence: { strength: 0.3, scale: 1.2 },
  flow: { strength: 0.25, scale: 1.2 },
  radial: { strength: 0.35, frequency: 5 },
  directional: { strength: 0.3, direction: 0 },
  shockwave: { strength: 0.25, frequency: 4, radius: 65 },
  spiral: { strength: 0.22, frequency: 3, radius: 50 },
  vortex: { strength: 0.4, radius: 50 },
  pulse: { strength: 0.3, radius: 45 },
  breathe: { strength: 0.25 },
  ribbon: { strength: 0.22, frequency: 3, direction: 0 },
  sineFold: { strength: 0.2, frequency: 3, direction: 0 },
  waveGrid: { strength: 0.2, frequency: 2 },
  interference: { strength: 0.22, frequency: 4, seed: 17 },
  orbit: { strength: 0.25, scale: 1.6, radius: 50 },
  pendulum: { strength: 0.25 },
  squashStretch: { strength: 0.25, direction: 0 },
  sway: { strength: 0.22, frequency: 2, direction: 0 },
  tunnel: { strength: 0.22, frequency: 3 },
  magnetic: { strength: 0.3, radius: 45 },
  gravityWell: { strength: 0.35, radius: 55 },
  liquid: { strength: 0.25, scale: 1.6, seed: 29 },
  advect: { strength: 0.25, scale: 1.5, seed: 37, direction: 35 },
  pinwheel: { strength: 0.25, frequency: 6, radius: 45 },
  accordion: { strength: 0.2, frequency: 3, direction: 0 },
};

export type DeformParam = 'strength' | 'scale' | 'frequency' | 'direction' | 'center' | 'radius' | 'falloff' | 'speed' | 'phase' | 'seed' | 'influence' | 'octaves' | 'roughness';

/** Which controls a kind actually reads (so the panel never shows a slider that does nothing). */
export const DEFORM_USES: Readonly<Record<DeformKind, readonly DeformParam[]>> = {
  wave: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  multiWave: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  ripple: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  twist: ['strength', 'direction', 'center', 'speed', 'radius', 'falloff', 'influence'],
  swirl: ['strength', 'center', 'speed', 'radius', 'influence'],
  bulge: ['strength', 'center', 'radius', 'influence'],
  pinch: ['strength', 'center', 'radius', 'influence'],
  spherize: ['strength', 'center', 'radius', 'influence'],
  fisheye: ['strength', 'center', 'radius', 'influence'],
  perspective: ['strength', 'direction', 'center', 'influence'],
  shear: ['strength', 'direction', 'center', 'radius', 'falloff', 'influence'],
  taper: ['strength', 'direction', 'center', 'radius', 'falloff', 'influence'],
  elastic: ['strength', 'scale', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  melt: ['strength', 'scale', 'seed', 'direction', 'center', 'radius', 'falloff', 'influence'],
  fractalWarp: ['strength', 'scale', 'octaves', 'roughness', 'seed', 'phase', 'radius', 'falloff', 'influence'],
  displace: ['strength', 'scale', 'seed', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  turbulence: ['strength', 'scale', 'seed', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  flow: ['strength', 'scale', 'seed', 'speed', 'radius', 'influence'],
  radial: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'influence'],
  directional: ['strength', 'direction', 'center', 'radius', 'falloff', 'influence'],
  shockwave: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  spiral: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  vortex: ['strength', 'center', 'phase', 'speed', 'radius', 'influence'],
  pulse: ['strength', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  breathe: ['strength', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  ribbon: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  sineFold: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  waveGrid: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  interference: ['strength', 'frequency', 'center', 'phase', 'seed', 'speed', 'radius', 'falloff', 'influence'],
  orbit: ['strength', 'scale', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  pendulum: ['strength', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  squashStretch: ['strength', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  sway: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  tunnel: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  magnetic: ['strength', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  gravityWell: ['strength', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  liquid: ['strength', 'scale', 'seed', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  advect: ['strength', 'scale', 'seed', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  pinwheel: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  accordion: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
};

const regionIdsOf = (net: NetMesh) => new Set(net.regions.map(g => g.id));

/** Appends a deformation of `kind` (on top of the stack). Returns the new mesh and the id, or `null` id when the stack is full. */
export function addDeform(net: NetMesh, kind: DeformKind, over: Partial<NetDeform> = {}): { net: NetMesh; id: string | null } {
  if (net.deform.length >= DEFORM_LIMIT || !DEFORM_KINDS.includes(kind)) return { net, id: null };
  const n = cloneNet(net);
  const d = normalizeDeform({ ...DEFORM_DEFAULTS[kind], ...over, kind, id: nextId(n, 'd') }, n, regionIdsOf(n));
  if (!d) return { net, id: null };
  n.deform.push(d);
  return { net: n, id: d.id };
}

export function updateDeform(net: NetMesh, id: string, patch: Partial<Omit<NetDeform, 'id'>>): NetMesh {
  const i = net.deform.findIndex(d => d.id === id);
  if (i < 0) return net;
  const n = cloneNet(net);
  const merged = normalizeDeform({ ...n.deform[i], ...patch, id }, n, regionIdsOf(n));
  if (!merged) return net;
  n.deform[i] = merged;
  return n;
}

export function removeDeform(net: NetMesh, id: string): NetMesh {
  if (!net.deform.some(d => d.id === id)) return net;
  const n = cloneNet(net);
  n.deform = n.deform.filter(d => d.id !== id);
  return n;
}

/** Moves a deformation one place up (-1) or down (+1) the stack. */
export function moveDeform(net: NetMesh, id: string, dir: -1 | 1): NetMesh {
  const i = net.deform.findIndex(d => d.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= net.deform.length) return net;
  const n = cloneNet(net);
  [n.deform[i], n.deform[j]] = [n.deform[j], n.deform[i]];
  return n;
}

export function duplicateDeform(net: NetMesh, id: string): { net: NetMesh; id: string | null } {
  const src = net.deform.find(d => d.id === id);
  if (!src || net.deform.length >= DEFORM_LIMIT) return { net, id: null };
  const n = cloneNet(net), copy: NetDeform = { ...src, id: nextId(n, 'd'), ...(src.name ? { name: `${src.name} copy` } : {}) };
  n.deform.splice(n.deform.findIndex(d => d.id === id) + 1, 0, copy);
  return { net: n, id: copy.id };
}

export function setAllDeforms(net: NetMesh, enabled: boolean): NetMesh {
  if (!net.deform.length || net.deform.every(d => d.enabled === enabled)) return net;
  const n = cloneNet(net);
  for (const d of n.deform) d.enabled = enabled;
  return n;
}
