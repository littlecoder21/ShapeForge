/* The grid mesh as a shader source.
 *
 * A grid-mesh layer is painted by <NetLiveCanvas> (the studio's own net renderer, in a worker). When the layer's shader is on, the shader
 * does not invent a gradient of its own: it samples that very picture as a texture, so every shader style, motion, pointer reaction and
 * finish acts on the generated mesh. This module is the small hand-over between the two components: the net canvas publishes itself
 * each time it has painted a frame, the shader canvas of the same layer subscribes and re-uploads the texture.
 *
 * Keys are "<render root>:<layer id>", never the bare layer id, because the same layer is drawn by several previews at once (stage,
 * thumbnails, before / after) and each preview owns its own net canvas. */

export interface NetSourceFrame {
  canvas: HTMLCanvasElement;
  /** Per-node shader motion influence in the same mesh coordinate space as `canvas`. */
  animationMask?: HTMLCanvasElement;
  /** counts up with every painted frame so a subscriber can tell a fresh picture from the one it already uploaded */
  version: number;
}

type Listener = (frame: NetSourceFrame | null) => void;

const frames = new Map<string, NetSourceFrame>();
const listeners = new Map<string, Set<Listener>>();

export const netSourceKey = (root: string, layerId: string): string => `${root}:${layerId}`;

/** Called by the net canvas after every paint. */
export function publishNetSource(key: string, canvas: HTMLCanvasElement, animationMask?: HTMLCanvasElement): void {
  const frame: NetSourceFrame = { canvas, ...(animationMask ? { animationMask } : {}), version: (frames.get(key)?.version ?? 0) + 1 };
  frames.set(key, frame);
  listeners.get(key)?.forEach(listener => listener(frame));
}

/** Called when the net canvas goes away, so the shader falls back to its own palette instead of a dead texture. */
export function clearNetSource(key: string): void {
  if (!frames.delete(key)) return;
  listeners.get(key)?.forEach(listener => listener(null));
}

/** Subscribes to a source. The newest frame, when one exists, is delivered at once. Returns the unsubscribe function. */
export function subscribeNetSource(key: string, listener: Listener): () => void {
  let set = listeners.get(key);
  if (!set) { set = new Set(); listeners.set(key, set); }
  set.add(listener);
  const current = frames.get(key);
  if (current) listener(current);
  return () => {
    const current = listeners.get(key);
    if (!current) return;
    current.delete(listener);
    if (!current.size) listeners.delete(key);
  };
}
