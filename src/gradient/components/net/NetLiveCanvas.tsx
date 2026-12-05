import { memo, useEffect, useRef } from 'react';
import { applyLocalEffects, hasLocalEffects } from '../../net/effects';
import { renderNetToCanvas } from '../../net/canvas';
import { isAnimated } from '../../net/deform';
import type { NetMesh } from '../../net/types';
import type { Scene } from '../../net/scene';

/* Preview rasterization runs off the UI thread; only the newest queued mesh is rendered, so input and SVG handles stay responsive. */

const FULL_PX = 700_000, DRAFT_PX = 130_000, MAX_EDGE = 2400, IDLE_MS = 140;
const dims = (w: number, h: number, budget: number): [number, number] => {
  const k = Math.min(1, Math.sqrt(budget / Math.max(1, w * h)), MAX_EDGE / Math.max(w, h, 1));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
};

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

interface RenderResponse {
  id: number;
  w: number;
  h: number;
  pixels?: ArrayBuffer;
  scene?: Scene;
  error?: string;
}

function NetLiveCanvas({ net, canvas, bleed = 0, playing = false, testId }: { net: NetMesh; canvas: { w: number; h: number }; bleed?: number; playing?: boolean; testId?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const inFlightRef = useRef<RenderJob | null>(null);
  const pendingRef = useRef<RenderJob | null>(null);
  const pendingFullRef = useRef<RenderJob | null>(null);
  const submitRef = useRef<((job: RenderJob) => void) | null>(null);
  const busyRef = useRef(false);
  const idRef = useRef(0);
  const versionRef = useRef(0);
  const animated = isAnimated(net.deform);
  const W = canvas.w, H = canvas.h;

  const paintSync = (job: RenderJob) => {
    const el = ref.current;
    if (!el) return;
    try {
      renderNetToCanvas(el, job.net, job.w, job.h, { quality: job.quality, time: job.time, refW: job.refW, effects: job.quality === 'full' });
    } catch (error) {
      console.error('Grid mesh render failed', error);
    }
  };

  useEffect(() => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('../../net/netRender.worker.ts', import.meta.url), { type: 'module' });
    } catch (error) {
      console.error('Grid mesh preview worker could not be started', error);
      submitRef.current = paintSync;
      return;
    }

    const send = (job: RenderJob) => {
      busyRef.current = true;
      inFlightRef.current = job;
      try {
        worker.postMessage(job);
      } catch (error) {
        busyRef.current = false;
        inFlightRef.current = null;
        console.error('Grid mesh preview could not be sent to its worker', error);
        worker.terminate();
        submitRef.current = paintSync;
        paintSync(job);
      }
    };
    submitRef.current = job => {
      if (!busyRef.current) { send(job); return; }
      if (job.quality === 'draft') {
        pendingRef.current = job;
        if (pendingFullRef.current?.version !== job.version) pendingFullRef.current = null;
      } else {
        const draftIsQueued = pendingRef.current?.quality === 'draft' && pendingRef.current.version === job.version;
        const draftIsRendering = inFlightRef.current?.quality === 'draft' && inFlightRef.current.version === job.version;
        if (draftIsQueued || draftIsRendering) pendingFullRef.current = job;
        else pendingRef.current = job;
      }
    };
    worker.onmessage = (event: MessageEvent<RenderResponse>) => {
      const response = event.data, job = inFlightRef.current;
      busyRef.current = false;
      inFlightRef.current = null;

      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) {
        send(pending);
        if (response.error) console.error('Grid mesh preview render failed', response.error);
        return;
      }

      if (response.error) {
        console.error('Grid mesh preview render failed', response.error);
        return;
      }
      if (!response.pixels || !job || response.id !== job.id || job.version !== versionRef.current) return;

      const el = ref.current;
      if (!el) return;
      if (el.width !== response.w) el.width = response.w;
      if (el.height !== response.h) el.height = response.h;
      const ctx = el.getContext('2d');
      if (!ctx) {
        console.error('Could not create a canvas context for the grid mesh preview');
        return;
      }
      try {
        const image = new ImageData(new Uint8ClampedArray(response.pixels), response.w, response.h);
        ctx.putImageData(image, 0, 0);
        if (response.scene && hasLocalEffects(job.net)) {
          applyLocalEffects(ctx, job.net, response.scene, response.w, response.h, response.w / Math.max(1, job.refW));
        }
      } catch (error) {
        console.error('Grid mesh preview paint failed', error);
      }

      const full = pendingFullRef.current;
      pendingFullRef.current = null;
      if (full?.version === versionRef.current) send(full);
    };
    worker.onerror = event => {
      console.error('Grid mesh preview worker failed', event.message);
      const latest = pendingRef.current ?? inFlightRef.current;
      busyRef.current = false;
      inFlightRef.current = null;
      pendingRef.current = null;
      pendingFullRef.current = null;
      worker.terminate();
      submitRef.current = paintSync;
      if (latest && latest.version === versionRef.current) paintSync(latest);
    };

    return () => {
      submitRef.current = null;
      busyRef.current = false;
      inFlightRef.current = null;
      pendingRef.current = null;
      worker.terminate();
    };
  }, []);

  useEffect(() => {
    const version = ++versionRef.current;
    let alive = true, raf = 0, idle = 0, loop = 0;
    const render = (quality: 'draft' | 'full', time: number) => {
      const [w, h] = dims(W, H, quality === 'full' ? FULL_PX : DRAFT_PX);
      submitRef.current?.({ id: ++idRef.current, version, net, w, h, refW: W, quality, time });
    };
    if (animated && playing) {
      const t0 = performance.now() - clock.current;
      const step = (now: number) => { if (!alive) return; clock.current = now - t0; render('draft', clock.current / 1000); loop = requestAnimationFrame(step); };
      loop = requestAnimationFrame(step);
    } else {
      raf = requestAnimationFrame(() => { render('draft', clock.current / 1000); idle = window.setTimeout(() => { if (alive) render('full', clock.current / 1000); }, IDLE_MS); });
    }
    return () => { alive = false; cancelAnimationFrame(raf); cancelAnimationFrame(loop); window.clearTimeout(idle); };
  }, [net, W, H, animated, playing]);

  const share = 1 / (1 + 2 * bleed);
  return <canvas ref={ref} className="gs-net-canvas" role="img" aria-label="Grid mesh artwork" data-testid={testId ?? 'gs-net-canvas'}
    style={{ position: 'absolute', left: `${bleed * share * 100}%`, top: `${bleed * share * 100}%`, width: `${share * 100}%`, height: `${share * 100}%`, pointerEvents: 'none' }} />;
}
export default memo(NetLiveCanvas);
