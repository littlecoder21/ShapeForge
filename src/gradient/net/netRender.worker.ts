import { hasLocalEffects } from './effects';
import { rasterizeAnimationMask, rasterizeNodeFxMask, renderNetPixels } from './raster';
import { netFxOf, type NetMesh } from './types';

interface RenderJob {
  id: number;
  version: number;
  net: NetMesh;
  w: number;
  h: number;
  refW: number;
  quality: 'draft' | 'full';
  time: number;
  animationMask: boolean;
  nodeFxMasks: boolean;
}

self.onmessage = (event: MessageEvent<RenderJob>) => {
  const job = event.data;
  try {
    const { data, scene } = renderNetPixels(job.net, job.w, job.h, { quality: job.quality, time: job.time, animationMask: job.animationMask });
    const pixels = data.buffer;
    const mask = job.animationMask ? rasterizeAnimationMask(scene) : null;
    const animationMask = mask?.data.buffer;
    const nodeMasks = job.nodeFxMasks && netFxOf(job.net).scope === 'nodes'
      ? { effects: rasterizeNodeFxMask(scene, 'effects', 1280), texture: rasterizeNodeFxMask(scene, 'texture', 1280) }
      : null;
    const sceneForEffects = job.quality === 'full' && hasLocalEffects(job.net) ? scene : undefined;
    if (sceneForEffects) { sceneForEffects.relief = null; for (const cell of sceneForEffects.cells) delete cell.motion; }
    const response = {
      id: job.id,
      w: job.w,
      h: job.h,
      pixels,
      ...(animationMask ? { animationMask } : {}),
      ...(mask ? { animationMaskW: mask.w, animationMaskH: mask.h } : {}),
      ...(nodeMasks ? {
        effectsMask: nodeMasks.effects.data.buffer,
        effectsMaskW: nodeMasks.effects.w,
        effectsMaskH: nodeMasks.effects.h,
        textureMask: nodeMasks.texture.data.buffer,
        textureMaskW: nodeMasks.texture.w,
        textureMaskH: nodeMasks.texture.h,
      } : {}),
      ...(sceneForEffects ? { scene: sceneForEffects } : {}),
    };
    const transfer: Transferable[] = [pixels];
    if (animationMask) transfer.push(animationMask);
    if (nodeMasks) transfer.push(nodeMasks.effects.data.buffer, nodeMasks.texture.data.buffer);
    if (sceneForEffects) for (const cell of sceneForEffects.cells) transfer.push(cell.xy.buffer, cell.col.buffer);
    self.postMessage(response, { transfer });
  } catch (error) {
    self.postMessage({
      id: job.id,
      w: job.w,
      h: job.h,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
