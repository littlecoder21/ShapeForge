import { ensureRasters } from './rasterLoader';
import { renderHalftoneCanvas } from './render';
import type { SourceRaster } from './sources';
import type { HalftoneDoc } from './types';

interface ExportConfig {
  doc: HalftoneDoc;
  W: number;
  H: number;
  sourceRaster?: { w: number; h: number; key: string; data: string };
}

const FPS = 30;
const MAX_PIXELS = 2600;

function decodeRaster(source: ExportConfig['sourceRaster']): SourceRaster | undefined {
  if (!source) return undefined;
  const binary = atob(source.data);
  const data = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
  return { w: source.w, h: source.h, data };
}

function mount(canvas: HTMLCanvasElement): void {
  let config: ExportConfig;
  try {
    config = JSON.parse(canvas.dataset.sfHalftone ?? '') as ExportConfig;
  } catch (error) {
    console.error('Could not read exported halftone settings', error);
    return;
  }
  const { doc, W, H } = config;
  const sourceRaster = decodeRaster(config.sourceRaster);
  const started = performance.now();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let last = -Infinity;
  let frame = 0;
  let scale = 0;

  const paint = (time: number) => {
    try {
      renderHalftoneCanvas(canvas, doc, {
        W,
        H,
        time,
        pointer: doc.pointer,
        scale,
        draft: doc.quality !== 'full',
        sourceRaster,
        sourceKey: config.sourceRaster?.key,
      });
      if (canvas.parentElement) canvas.parentElement.style.backgroundImage = 'none';
    } catch (error) {
      console.error('Exported halftone render failed', error);
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    scale = Math.max(0.01, Math.min(dpr, MAX_PIXELS / Math.max(W, H, 1)));
    const width = Math.max(1, Math.round(W * scale));
    const height = Math.max(1, Math.round(H * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      paint(doc.time);
    } else if (rect.width && rect.height && !frame) {
      paint(doc.time);
    }
  };

  const step = (now: number) => {
    frame = 0;
    if (reducedMotion.matches) return;
    if (now - last >= 1000 / FPS) {
      last = now;
      paint(doc.time + (now - started) / 1000);
    }
    frame = requestAnimationFrame(step);
  };

  const start = () => {
    resize();
    if (!reducedMotion.matches) frame = requestAnimationFrame(step);
  };
  const onMotionChange = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (reducedMotion.matches) paint(doc.time);
    else {
      last = -Infinity;
      frame = requestAnimationFrame(step);
    }
  };

  if (typeof ResizeObserver === 'function') new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize, { passive: true });
  reducedMotion.addEventListener('change', onMotionChange);
  void ensureRasters(doc, W, H).then(start).catch(error => {
    console.error('Could not prepare exported halftone sources', error);
    start();
  });
}

function start(): void {
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-sf-halftone]').forEach(mount);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
