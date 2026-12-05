import { cloneNet, nextId, normalizeDeform } from './normalize';
import { DEFORM_KINDS, type DeformKind, type NetDeform, type NetMesh } from './types';

/* ═══════════ Deformation stack — editing helpers ═══════════
 * Deformations are non-destructive (they never touch nodes or handles) and apply in list order, top to bottom. These helpers are pure:
 * every one returns a new mesh and leaves the input alone, so the studio's undo / redo covers them like any other edit.
 */

export const DEFORM_LIMIT = 16;

export const DEFORM_INFO: Readonly<Record<DeformKind, { label: string; hint: string }>> = {
  wave: { label: 'Wave', hint: 'Slides the surface sideways in a travelling sine wave.' },
  ripple: { label: 'Ripple', hint: 'Concentric rings pushing the surface in and out from a centre.' },
  twist: { label: 'Twist', hint: 'Rotates the surface more the further it lies along an axis — a wrung cloth.' },
  swirl: { label: 'Swirl', hint: 'A whirlpool: rotates the surface around a centre, strongest in the middle.' },
  bulge: { label: 'Bulge', hint: 'Pushes the surface outward from a centre, like a lens.' },
  pinch: { label: 'Pinch', hint: 'Pulls the surface in toward a centre.' },
  spherize: { label: 'Spherize', hint: 'Wraps the area onto a dome.' },
  displace: { label: 'Displace', hint: 'Soft, low-detail noise pushes the surface around — gentle organic drift.' },
  turbulence: { label: 'Turbulence', hint: 'Fine, layered noise — marbled, rippled, turbulent edges.' },
  flow: { label: 'Flow', hint: 'Follows a curl-noise field, so colours stream like liquid without tearing.' },
  radial: { label: 'Radial', hint: 'Lobes around a centre — petals and starbursts.' },
  directional: { label: 'Directional', hint: 'Stretches the surface along an angle.' },
};

/** Starting values per kind (everything not listed keeps the validated default). Static unless a speed is set. */
export const DEFORM_DEFAULTS: Readonly<Record<DeformKind, Partial<NetDeform>>> = {
  wave: { strength: 0.18, frequency: 2.5, direction: 0 },
  ripple: { strength: 0.15, frequency: 6 },
  twist: { strength: 0.35, direction: 0 },
  swirl: { strength: 0.6, radius: 45 },
  bulge: { strength: 0.5, radius: 45 },
  pinch: { strength: 0.5, radius: 45 },
  spherize: { strength: 0.7, radius: 45 },
  displace: { strength: 0.25, scale: 1.5 },
  turbulence: { strength: 0.3, scale: 1.2 },
  flow: { strength: 0.25, scale: 1.2 },
  radial: { strength: 0.35, frequency: 5 },
  directional: { strength: 0.3, direction: 0 },
};

export type DeformParam = 'strength' | 'scale' | 'frequency' | 'direction' | 'center' | 'radius' | 'falloff' | 'speed' | 'phase' | 'seed' | 'influence';

/** Which controls a kind actually reads (so the panel never shows a slider that does nothing). */
export const DEFORM_USES: Readonly<Record<DeformKind, readonly DeformParam[]>> = {
  wave: ['strength', 'frequency', 'direction', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  ripple: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  twist: ['strength', 'direction', 'center', 'speed', 'radius', 'falloff', 'influence'],
  swirl: ['strength', 'center', 'radius', 'speed', 'influence'],
  bulge: ['strength', 'center', 'radius', 'influence'],
  pinch: ['strength', 'center', 'radius', 'influence'],
  spherize: ['strength', 'center', 'radius', 'influence'],
  displace: ['strength', 'scale', 'seed', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  turbulence: ['strength', 'scale', 'seed', 'phase', 'speed', 'radius', 'falloff', 'influence'],
  flow: ['strength', 'scale', 'seed', 'speed', 'radius', 'influence'],
  radial: ['strength', 'frequency', 'center', 'phase', 'speed', 'radius', 'influence'],
  directional: ['strength', 'direction', 'center', 'radius', 'falloff', 'influence'],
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
  const n = cloneNet(net), copy: NetDeform = { ...src, id: nextId(n, 'd') };
  n.deform.splice(n.deform.findIndex(d => d.id === id) + 1, 0, copy);
  return { net: n, id: copy.id };
}

export function setAllDeforms(net: NetMesh, enabled: boolean): NetMesh {
  if (!net.deform.length || net.deform.every(d => d.enabled === enabled)) return net;
  const n = cloneNet(net);
  for (const d of n.deform) d.enabled = enabled;
  return n;
}
