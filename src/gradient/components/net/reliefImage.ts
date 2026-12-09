import { RELIEF_IMAGE_MAX_EDGE } from '../../net/normalize';
import { bytesToBase64 } from '../../net/reliefHeight';
import type { NetReliefImage } from '../../net/types';

/** Largest picture file read as a height map. */
export const RELIEF_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/** Reads a picture file into the small greyscale height map the surface layer stores (light parts rise, dark parts sink; transparent
 *  parts count as dark). The copy is at most RELIEF_IMAGE_MAX_EDGE px on its long side, so a project never carries the original. */
export async function fileToReliefImage(file: File): Promise<NetReliefImage> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file (PNG, JPG, WebP, SVG or GIF).');
  if (file.size > RELIEF_IMAGE_MAX_BYTES) throw new Error('That picture is larger than 25 MB.');
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    try { await img.decode(); } catch { throw new Error('That picture could not be read.'); }
    const sw = img.naturalWidth || img.width, sh = img.naturalHeight || img.height;
    if (sw < 2 || sh < 2) throw new Error('That picture is too small to use.');
    const k = Math.min(1, RELIEF_IMAGE_MAX_EDGE / Math.max(sw, sh)), w = Math.max(2, Math.round(sw * k)), h = Math.max(2, Math.round(sh * k));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('This browser cannot read pictures.');
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data, grey = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) grey[i] = Math.round(0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]);
    return { w, h, data: bytesToBase64(grey) };
  } finally { URL.revokeObjectURL(url); }
}
