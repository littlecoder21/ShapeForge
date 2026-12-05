import { hasLocalEffects } from './effects';
import { renderNetPixels } from './raster';
import type { NetMesh } from './types';

interface RenderJob {
  id: number;
  version: number;
  net: NetMesh;
  w: number;
  h: number;
  refW: number;
  quality: 'draft' | 'full';
  time: number;
}

self.onmessage = (event: MessageEvent<RenderJob>) => {
  const job = event.data;
  try {
    const { data, scene } = renderNetPixels(job.net, job.w, job.h, { quality: job.quality, time: job.time });
    const pixels = data.buffer;
    const sceneForEffects = job.quality === 'full' && hasLocalEffects(job.net) ? scene : undefined;
    const response = {
      id: job.id,
      w: job.w,
      h: job.h,
      pixels,
      ...(sceneForEffects ? { scene: sceneForEffects } : {}),
    };
    const transfer: Transferable[] = [pixels];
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
