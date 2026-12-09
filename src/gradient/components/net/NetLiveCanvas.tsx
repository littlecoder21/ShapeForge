import { memo, useEffect, useRef } from 'react';
import { applyLocalEffects, hasLocalEffects } from '../../net/effects';
import { renderNetToCanvas } from '../../net/canvas';
import { isAnimated } from '../../net/deform';
import { hasReliefMotion, type NetMesh } from '../../net/types';
import type { Scene } from '../../net/scene';
import { animateNet, hasNetAnimation } from '../../net/animation';
import type { LayerAnimation } from '../../engine/model';
import { clearNetSource, publishNetSource } from '../../net/netSource';

/* Preview rasterization runs off the UI thread; only the newest queued mesh is rendered, so input and SVG handles stay responsive.
 * While a node is dragged every finished frame is painted (they arrive in order, so the picture only ever moves forward) instead of
 * waiting for the pointer to pause, and the draft resolution follows how long frames really take, so the preview keeps up with the hand. */

const FULL_PX = 700_000, DRAFT_PX = 130_000, DRAFT_MIN_PX = 60_000, DRAFT_MAX_PX = 190_000, MAX_EDGE = 2400, IDLE_MS = 140;
/** a draft slower than this shrinks the next ones, one faster than FAST_MS may grow again (round trip in ms, smoothed) */
const SLOW_MS = 26, FAST_MS = 11;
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
  animationMask: boolean;
}

interface RenderResponse {
  id: number;
  w: number;
  h: number;
  pixels?: ArrayBuffer;
  animationMask?: ArrayBuffer;
  animationMaskW?: number;
  animationMaskH?: number;
  scene?: Scene;
  error?: string;
}

/** `sourceKey`: when set, every painted frame is also offered to the layer's shader as its source texture (see net/netSource.ts). */
function NetLiveCanvas({ net, canvas, bleed = 0, playing = false, animation, testId, sourceKey }: { net: NetMesh; canvas: { w: number; h: number }; bleed?: number; playing?: boolean; animation?: LayerAnimation; testId?: string; sourceKey?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const motionMaskRef = useRef<HTMLCanvasElement>(null);
  const clock = useRef(0);
  const inFlightRef = useRef<RenderJob | null>(null);
  const pendingRef = useRef<RenderJob | null>(null);
  const pendingFullRef = useRef<RenderJob | null>(null);
  const submitRef = useRef<((job: RenderJob) => void) | null>(null);
  const busyRef = useRef(false);
  const idRef = useRef(0);
  const versionRef = useRef(0);
  const draftPx = useRef(DRAFT_PX), draftMs = useRef(0), draftSeen = useRef(0), sentAt = useRef(0);
  const animated = isAnimated(net.deform) || hasNetAnimation(animation) || hasReliefMotion(net);
  const W = canvas.w, H = canvas.h;
  const keyRef = useRef(sourceKey);
  keyRef.current = sourceKey;
  /** tells the layer's shader (if any) that the picture changed */
  const painted = useRef(false);
  const offer = () => { painted.current = true; const el = ref.current, mask = motionMaskRef.current, key = keyRef.current; if (el && mask?.width && mask.height && key) publishNetSource(key, el, mask); };
  useEffect(() => {
    if (!sourceKey) {
      if (motionMaskRef.current) { motionMaskRef.current.width = 0; motionMaskRef.current.height = 0; }
      return;
    }
    if (painted.current) offer();   // a fresh key on an already painted canvas (the blank canvas before the first frame is never offered)
    return () => clearNetSource(sourceKey);
  }, [sourceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const paintSync = (job: RenderJob) => {
    const el = ref.current;
    if (!el) return;
    try {
      const result = renderNetToCanvas(el, job.net, job.w, job.h, {
        quality: job.quality, time: job.time, refW: job.refW, effects: job.quality === 'full', animationMask: job.animationMask,
      });
      if (result.animationMask && motionMaskRef.current) {
        const mask = motionMaskRef.current, { data, w, h } = result.animationMask;
        mask.width = w; mask.height = h;
        const maskContext = mask.getContext('2d');
        if (!maskContext) throw new Error('Could not create a canvas context for the grid mesh shader-motion mask');
        maskContext.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
      }
      offer();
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
      sentAt.current = performance.now();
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
    const paint = (response: RenderResponse, job: RenderJob) => {
      const el = ref.current;
      if (!el || !response.pixels) return;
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
        if (response.animationMask && motionMaskRef.current) {
          const mask = motionMaskRef.current, width = response.animationMaskW ?? response.w, height = response.animationMaskH ?? response.h;
          mask.width = width; mask.height = height;
          const maskContext = mask.getContext('2d');
          if (!maskContext) throw new Error('Could not create a canvas context for the grid mesh shader-motion mask');
          maskContext.putImageData(new ImageData(new Uint8ClampedArray(response.animationMask), width, height), 0, 0);
        }
        if (response.scene && hasLocalEffects(job.net)) {
          applyLocalEffects(ctx, job.net, response.scene, response.w, response.h, response.w / Math.max(1, job.refW));
        }
      } catch (error) {
        console.error('Grid mesh preview paint failed', error);
        return;
      }
      offer();
    };
    /** Keeps the draft size where a frame takes about one display frame: smaller when the machine is slow, larger when it has room. */
    const adapt = (job: RenderJob) => {
      if (job.quality !== 'draft' || draftSeen.current++ < 2) return;   // the first frames include the worker's start-up
      const ms = performance.now() - sentAt.current;
      draftMs.current = draftMs.current ? draftMs.current * 0.6 + ms * 0.4 : ms;
      const scale = draftMs.current > SLOW_MS ? 0.85 : draftMs.current < FAST_MS ? 1.1 : 1;
      draftPx.current = Math.round(Math.min(DRAFT_MAX_PX, Math.max(DRAFT_MIN_PX, draftPx.current * scale)));
    };
    worker.onmessage = (event: MessageEvent<RenderResponse>) => {
      const response = event.data, job = inFlightRef.current;
      busyRef.current = false;
      inFlightRef.current = null;
      if (response.error) console.error('Grid mesh preview render failed', response.error);
      else if (job && response.id === job.id) { adapt(job); paint(response, job); }

      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending) { send(pending); return; }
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
      const [w, h] = dims(W, H, quality === 'full' ? FULL_PX : draftPx.current);
      const animatedNet = animateNet(net, time, animation);
      submitRef.current?.({ id: ++idRef.current, version, net: animatedNet, w, h, refW: W, quality, time, animationMask: !!keyRef.current });
    };
    if (animated && playing) {
      const t0 = performance.now() - clock.current;
      const step = (now: number) => { if (!alive) return; clock.current = now - t0; render('draft', clock.current / 1000); loop = requestAnimationFrame(step); };
      loop = requestAnimationFrame(step);
    } else {
      // a changed mesh (a drag, a slider) goes to the worker at once; the sharp frame follows when the changes pause
      render('draft', clock.current / 1000);
      idle = window.setTimeout(() => { if (alive) render('full', clock.current / 1000); }, IDLE_MS);
    }
    return () => { alive = false; cancelAnimationFrame(raf); cancelAnimationFrame(loop); window.clearTimeout(idle); };
  }, [net, W, H, animated, playing, animation, sourceKey]);

  const share = 1 / (1 + 2 * bleed);
  return <>
    <canvas ref={ref} className="gs-net-canvas" role="img" aria-label="Grid mesh artwork" data-testid={testId ?? 'gs-net-canvas'}
      style={{ position: 'absolute', left: `${bleed * share * 100}%`, top: `${bleed * share * 100}%`, width: `${share * 100}%`, height: `${share * 100}%`, pointerEvents: 'none' }} />
    <canvas ref={motionMaskRef} aria-hidden="true" style={{ display: 'none' }} />
  </>;
}
export default memo(NetLiveCanvas);
