import { setNodeFx } from './fx';
import { cloneNet, normalizeRelief } from './normalize';
import type { NetMesh, NetRelief } from './types';

/* Editing the surface layer. Every function returns a new mesh (or the same one when nothing changes, so it records no undo step) and goes
 * through normalizeRelief, so out-of-range values are clamped and settings equal to the defaults are never stored. */

/** Applies a patch to the surface settings. Switching the layer off keeps every other setting, so switching it on again restores the look. */
export function patchRelief(net: NetMesh, patch: Partial<NetRelief>): NetMesh {
  const next = normalizeRelief({ ...net.relief, ...patch });
  if (JSON.stringify(next ?? null) === JSON.stringify(net.relief ?? null)) return net;
  const n = cloneNet(net);
  if (next) n.relief = next; else delete n.relief;
  return n;
}

/** Nodes that carry any surface amount. */
export function nodesWithRelief(net: NetMesh): string[] {
  return Object.keys(net.nodes).filter(k => (net.nodes[k].fx?.relief ?? 0) > 0);
}

/** Limits the surface to the nodes that carry it. When no node carries it yet, every node is given the full amount first, so the picture
 *  does not change until colours are switched off. Going back to "everywhere" keeps the amounts for later. */
export function limitRelief(net: NetMesh, limit: 'all' | 'nodes'): NetMesh {
  let n = patchRelief(net, { limit });
  if (limit === 'nodes' && !nodesWithRelief(n).length) n = setNodeFx(n, Object.keys(n.nodes), { relief: 1 });
  return n;
}

/** Sets how much of the surface the given nodes carry (0 removes it). */
export function setNodeRelief(net: NetMesh, keys: Iterable<string>, amount: number): NetMesh {
  return setNodeFx(net, keys, { relief: amount });
}

/** Share of the given nodes that carry the surface: 0 none, 1 all, in between some. */
export function reliefShare(net: NetMesh, keys: readonly string[]): number {
  if (!keys.length) return 0;
  let sum = 0;
  for (const k of keys) sum += Math.min(1, net.nodes[k]?.fx?.relief ?? 0);
  return sum / keys.length;
}

/** Takes the surface layer away completely: its settings and every node's surface amount. */
export function removeRelief(net: NetMesh): NetMesh {
  const n = cloneNet(net);
  delete n.relief;
  const keys = nodesWithRelief(n);
  return keys.length ? setNodeFx(n, keys, { relief: 0 }) : n;
}
