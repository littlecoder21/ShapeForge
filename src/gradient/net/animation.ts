import type { AnimTrack, LayerAnimation } from '../engine/model';
import { DEPTH_RANGES, FOLD_RANGES, cloneNet } from './normalize';
import { nodeKey, type NetMesh } from './types';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const nodeProps = new Set(['netNodeX', 'netNodeY', 'netSoftness', 'netSpread', 'netDominance', 'netStretch', 'netBoundary']);
/** Fold tracks name a fold by `stopId`. */
export const FOLD_PROPS = new Set(['foldStrength', 'foldPosition', 'foldDirection', 'foldWidth', 'foldDepth', 'foldCurve']);
/** Light and shadow tracks belong to the whole mesh. */
export const DEPTH_GLOBAL_PROPS = new Set(['lightAngle', 'shadowOpacity']);
const netProps = new Set([...nodeProps, ...FOLD_PROPS, ...DEPTH_GLOBAL_PROPS]);

/** Old projects default to interior-only shader motion; an explicit node setting always wins. */
export function shaderMotionEnabled(net: NetMesh, row: number, col: number): boolean {
  const node = net.nodes[nodeKey(net.rows[row], net.cols[col])];
  if (node.locked) return false;
  return node.shaderMotion ?? (row > 0 && row < net.rows.length - 1 && col > 0 && col < net.cols.length - 1);
}

export const hasNetAnimation = (animation: LayerAnimation | undefined): boolean =>
  !!animation?.enabled && animation.tracks.some(track => netProps.has(track.prop));

function phase(time: number, duration: number, track: AnimTrack, animation: LayerAnimation): number {
  const seconds = Math.max(0.001, track.duration ?? duration);
  let p = time / seconds;
  const direction = track.direction ?? animation.direction;
  // same meaning as CSS animation-direction: one trip from → to takes `duration`; "alternate" then runs the next trip back
  if (direction === 'alternate' || direction === 'alternate-reverse') {
    const trip = ((p % 2) + 2) % 2;
    p = trip <= 1 ? trip : 2 - trip;
  } else {
    p = p - Math.floor(p);
  }
  if (direction === 'reverse' || direction === 'alternate-reverse') p = 1 - p;
  if (animation.easing.includes('ease-in-out')) p = p * p * (3 - 2 * p);
  else if (animation.easing.includes('ease-in')) p = p * p;
  else if (animation.easing.includes('ease-out')) p = 1 - (1 - p) * (1 - p);
  return clamp(p, 0, 1);
}

/** Applies one fold / light / shadow track to the (already cloned) mesh: only numbers change, so the geometry is never rebuilt for it. */
function animateDepth(n: NetMesh, track: AnimTrack, k: number): void {
  const from = Number(track.from), to = Number(track.to);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return;
  const v = from + (to - from) * k;
  if (DEPTH_GLOBAL_PROPS.has(track.prop)) {
    const d = (n.depth ??= {});
    if (track.prop === 'lightAngle') d.lightAngle = clamp(v, ...DEPTH_RANGES.lightAngle);
    else d.shadowOpacity = clamp(v / 100, ...DEPTH_RANGES.shadowOpacity);
    return;
  }
  const fold = n.depth?.folds?.find(f => f.id === track.stopId);
  if (!fold) return;
  switch (track.prop) {
    case 'foldStrength': fold.strength = clamp(v / 100, ...FOLD_RANGES.strength); break;
    case 'foldPosition': fold.position = clamp(v, ...FOLD_RANGES.position); break;
    case 'foldDirection': fold.direction = clamp(v, ...FOLD_RANGES.direction); break;
    case 'foldWidth': fold.width = clamp(v, ...FOLD_RANGES.width); break;
    case 'foldDepth': fold.depth = clamp(v, ...FOLD_RANGES.depth); break;
    case 'foldCurve': fold.curve = clamp(v / 100, ...FOLD_RANGES.curve); break;
  }
}

/** Applies property-level net-node tracks to a clone, preserving the original mesh and all untracked values. */
export function animateNet(net: NetMesh, time: number, animation: LayerAnimation | undefined): NetMesh {
  if (!hasNetAnimation(animation)) return net;
  const a = animation!, n = cloneNet(net);
  for (const track of a.tracks) {
    if (DEPTH_GLOBAL_PROPS.has(track.prop) || FOLD_PROPS.has(track.prop)) { animateDepth(n, track, phase(time, a.duration, track, a)); continue; }
    if (!netProps.has(track.prop) || !track.stopId) continue;
    const node = n.nodes[track.stopId];
    if (!node) continue;
    // Locked nodes are fixed for node-position tracks. Other node appearance
    // properties (softness, spread, etc.) remain independently animatable.
    if (node.locked && (track.prop === 'netNodeX' || track.prop === 'netNodeY')) continue;
    const k = phase(time, a.duration, track, a);
    const from = Number(track.from), to = Number(track.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const v = from + (to - from) * k;
    switch (track.prop) {
      case 'netNodeX': node.x = clamp(v, -300, 400); break;
      case 'netNodeY': node.y = clamp(v, -300, 400); break;
      case 'netSoftness': node.softness = clamp(v / 100, 0, 1); break;
      case 'netSpread': node.spread = clamp(v / 100, 0, 2); break;
      case 'netDominance': node.dominance = clamp(v, 0.25, 4); break;
      case 'netStretch': node.stretch = clamp(v / 100, 0, 2); break;
      case 'netBoundary': node.boundarySharpness = clamp(v / 100, 0, 1); break;
    }
  }
  return n;
}
