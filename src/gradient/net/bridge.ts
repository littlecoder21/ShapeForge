import type { GradientLayer } from '../engine/model';
import { isAnimated } from './deform';
import { hasReliefMotion } from './types';

/* How a net mesh joins the rest of the studio. A net layer is an ordinary GradientLayer (type 'linear' placeholder) that also carries
 * a `net` payload — the same pattern the halftone and solid-colour layers use — so opacity, blend, transform, mask, effects, texture,
 * animation, grouping, undo, duplication and export all keep working. */

/** True when the layer is painted by the net mesh engine. */
export const usesNet = (layer: GradientLayer): boolean => !!layer.net && layer.solidColor === undefined && !layer.text && !(layer.halftone && layer.halftone.layers.length > 0);

export const netIsAnimated = (layer: GradientLayer): boolean => usesNet(layer) && (isAnimated(layer.net!.deform) || hasReliefMotion(layer.net!));
