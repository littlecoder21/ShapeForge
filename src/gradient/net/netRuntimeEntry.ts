import { isAnimated } from './deform';
import { applyLocalEffectsWith, hasLocalEffects, scaleFilterLengths } from './localEffects';
import { renderNetPixels } from './raster';
import { hasReliefMotion, type NetEffect, type NetMesh } from './types';
import type { LayerAnimation } from '../engine/model';
import { animateNet, hasNetAnimation } from './animation';

/* ═══════════ Page runtime of an exported grid mesh ═══════════
 * Entry point of the script that "Code" exports carry (the other choice is a baked image). It is bundled together with the studio's own
 * renderer by scripts/buildNetRuntime.mjs into netRuntime.js, so an exported page draws the mesh with exactly the code the studio
 * draws it with: the same colour field, the same Coons patches, the same colour-following effects, grain and dither.
 *
 *   <canvas data-sf-net="{json}">   one per grid-mesh layer; the JSON is a NetExportConfig
 *   mountNetMeshes(root, options)   paints every such canvas under `root` (a still at the canvas's own pixel size, repainted when it
 *                                   is resized; an animated mesh keeps playing, off the main thread where the browser allows it)
 *   serve(scope)                    the worker side of the animation
 *
 * Nothing here touches the document when the module loads, so the same bundle can run inside a worker.
 */

export interface NetExportConfig {
  net: NetMesh;
  /** project canvas size in px: the mesh is authored on it, region / cell effect lengths scale from it */
  w: number; h: number;
  /** pixel budget of the still picture (default 900 000) */
  maxPx?: number;
  /** false keeps an animated mesh still */
  animate?: boolean;
  /** property-level node motion from the layer animation panel */
  animation?: LayerAnimation;
}

export interface MountOptions {
  /** returns the source of a worker script that runs `serve(self)`; without it an animated mesh is drawn on the main thread */
  workerSource?: () => string;
}

interface FrameJob { type: 'frame'; id: number; w: number; h: number; time: number }
interface InitJob { type: 'init'; net: NetMesh; animation?: LayerAnimation }
type WorkerJob = FrameJob | InitJob;
interface FrameResult { id: number; w: number; h: number; pixels?: ArrayBuffer; error?: string }

export const ATTRIBUTE = 'data-sf-net';
const STILL_PX = 900_000, LIVE_PX = 150_000, MAX_EDGE = 2600, SETTLE_MS = 160;

/** The bitmap size for a canvas shown at `cssW` × `cssH` CSS px: device pixels (at most 2×), kept inside a pixel budget. */
export function fitSize(cssW: number, cssH: number, dpr: number, budget: number): [number, number] {
  const w = Math.max(1, cssW * dpr), h = Math.max(1, cssH * dpr);
  const k = Math.min(1, Math.sqrt(budget / (w * h)), MAX_EDGE / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
}

/** Region / cell effects arrive with their canvas filter already resolved (export side), so no effect registry is needed here. */
const filterOf = (effect: NetEffect, scale: number): string => (effect.filter ? scaleFilterLengths(effect.filter, scale) : '');

function paintPixels(el: HTMLCanvasElement, data: Uint8ClampedArray, w: number, h: number): CanvasRenderingContext2D | null {
  if (el.width !== w) el.width = w;
  if (el.height !== h) el.height = h;
  const ctx = el.getContext('2d');
  if (!ctx) return null;
  const image = ctx.createImageData(w, h);
  image.data.set(data);
  ctx.putImageData(image, 0, 0);
  return ctx;
}

/** The full-quality still, the same picture the studio and the PNG export show. */
export function paintStill(el: HTMLCanvasElement, cfg: NetExportConfig, w: number, h: number): void {
  const stillNet = animateNet(cfg.net, 0, cfg.animation);
  const { data, scene } = renderNetPixels(stillNet, w, h, { quality: 'full' });
  const ctx = paintPixels(el, data, w, h);
  if (ctx && hasLocalEffects(cfg.net)) applyLocalEffectsWith(ctx, cfg.net, scene, w, h, w / Math.max(1, cfg.w), filterOf);
}

function makeWorker(source: (() => string) | undefined): Worker | null {
  if (!source || typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) return null;
  try {
    const url = URL.createObjectURL(new Blob([source()], { type: 'text/javascript' }));
    const worker = new Worker(url);
    window.setTimeout(() => URL.revokeObjectURL(url), 8000);
    return worker;
  } catch { return null; }
}

const mounted = new WeakSet<HTMLCanvasElement>();

function mountOne(el: HTMLCanvasElement, options: MountOptions): void {
  const raw = el.getAttribute(ATTRIBUTE);
  if (!raw || mounted.has(el)) return;
  let cfg: NetExportConfig;
  try { cfg = JSON.parse(raw) as NetExportConfig; } catch { return; }
  if (!cfg || !cfg.net) return;
  mounted.add(el);

  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animated = cfg.animate !== false && !reduced && (isAnimated(cfg.net.deform) || hasNetAnimation(cfg.animation) || hasReliefMotion(cfg.net));
  const dpr = () => Math.min(window.devicePixelRatio || 1, 2);
  // the size on screen (transforms such as the scaled stage included), in 8 px steps so a 1 px wobble never repaints
  const sizeFor = (budget: number): [number, number] | null => {
    const rect = el.getBoundingClientRect();
    const cw = Math.round((rect.width || el.clientWidth) / 8) * 8, ch = Math.round((rect.height || el.clientHeight) / 8) * 8;
    return cw < 1 || ch < 1 ? null : fitSize(cw, ch, dpr(), budget);
  };

  /* still picture */
  let lastW = 0, lastH = 0;
  const still = () => {
    const s = sizeFor(cfg.maxPx ?? STILL_PX);
    if (!s || (s[0] === lastW && s[1] === lastH)) return;
    lastW = s[0]; lastH = s[1];
    try { paintStill(el, cfg, s[0], s[1]); } catch (error) { console.error('Grid mesh could not be painted', error); }
  };

  /* animation */
  let raf = 0, running = false, visible = true, busy = false, jobId = 0, t0 = 0, restUntil = 0;
  let worker: Worker | null = null;
  const frame = (data: Uint8ClampedArray, w: number, h: number) => { paintPixels(el, data, w, h); };
  const step = (now: number) => {
    if (!el.isConnected) { stop(); return; }
    raf = requestAnimationFrame(step);
    if (!running || busy || !visible || document.hidden || now < restUntil) return;
    const s = sizeFor(LIVE_PX);
    if (!s) return;
    if (!t0) t0 = now;
    const time = (now - t0) / 1000;
    if (worker) {
      busy = true;
      worker.postMessage({ type: 'frame', id: ++jobId, w: s[0], h: s[1], time } satisfies FrameJob);
      return;
    }
    const started = performance.now();
    try { frame(renderNetPixels(animateNet(cfg.net, time, cfg.animation), s[0], s[1], { quality: 'draft', time }).data, s[0], s[1]); }
    catch (error) { console.error('Grid mesh could not be painted', error); stop(); return; }
    // a slow frame gets a rest, so the page itself stays responsive on weak devices
    restUntil = now + Math.min(300, (performance.now() - started) * 1.2);
  };
  const stop = () => {
    running = false; cancelAnimationFrame(raf);
    if (worker) { worker.terminate(); worker = null; }
  };
  const play = () => {
    worker = makeWorker(options.workerSource);
    if (worker) {
      worker.onmessage = (event: MessageEvent<FrameResult>) => {
        busy = false;
        const m = event.data;
        if (m && m.pixels) frame(new Uint8ClampedArray(m.pixels), m.w, m.h);
      };
      // a blocked or failing worker (strict CSP, file:// quirks) hands the work back to the main thread
      worker.onerror = () => { if (worker) { worker.terminate(); worker = null; } busy = false; };
      worker.postMessage({ type: 'init', net: cfg.net, animation: cfg.animation } satisfies InitJob);
    }
    running = true;
    raf = requestAnimationFrame(step);
    if (typeof IntersectionObserver === 'function') new IntersectionObserver(entries => { visible = entries[entries.length - 1].isIntersecting; }).observe(el);
  };

  /* first paint as soon as the canvas has a size, later sizes after the resizing settles */
  let first = true, settle = 0;
  const onSize = () => {
    if (first) { first = false; if (animated) play(); else still(); return; }
    window.clearTimeout(settle);
    if (!animated) settle = window.setTimeout(still, SETTLE_MS);
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(onSize).observe(el);
  else { window.addEventListener('resize', onSize); requestAnimationFrame(onSize); }
}

/** Paints every `<canvas data-sf-net>` under `root`. Safe to call again: canvases that are already painted are left alone. */
export function mountNetMeshes(root: ParentNode = document, options: MountOptions = {}): void {
  root.querySelectorAll<HTMLCanvasElement>(`canvas[${ATTRIBUTE}]`).forEach(el => mountOne(el, options));
}

/** Worker side: keeps the mesh it was given and answers each frame request with RGBA bytes (transferred, not copied). */
export function serve(scope: { onmessage: ((event: { data: WorkerJob }) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }): void {
  let net: NetMesh | null = null;
  let animation: LayerAnimation | undefined;
  scope.onmessage = event => {
    const job = event.data;
    if (job.type === 'init') { net = job.net; animation = job.animation; return; }
    if (!net) return;
    try {
      const { data } = renderNetPixels(animateNet(net, job.time, animation), job.w, job.h, { quality: 'draft', time: job.time });
      const pixels = data.buffer as ArrayBuffer;
      scope.postMessage({ id: job.id, w: job.w, h: job.h, pixels } satisfies FrameResult, [pixels]);
    } catch (error) {
      scope.postMessage({ id: job.id, w: job.w, h: job.h, error: error instanceof Error ? error.message : String(error) } satisfies FrameResult);
    }
  };
}

export { renderNetPixels };
