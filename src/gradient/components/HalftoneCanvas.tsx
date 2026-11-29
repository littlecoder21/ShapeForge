import { memo, useEffect, useRef, type MutableRefObject } from 'react';
import { halftoneIsAnimated, halftoneUsesPointer } from '../halftone/bridge';
import { ensureRasters, needsRasters } from '../halftone/rasterLoader';
import { renderHalftoneCanvas } from '../halftone/render';
import type { SourceRaster } from '../halftone/sources';
import type { HalftoneDoc } from '../halftone/types';
import type { TrailFxRuntime, TrailFxTrail } from '../interactive/trailfx/runtime';

interface Props {
  doc: HalftoneDoc;
  canvas: { w: number; h: number };
  /** fraction the layer box extends past the canvas on every side (blurred layers) — the halftone stays canvas-sized */
  bleed?: number;
  playing?: boolean;
  testId?: string;
  sourceRaster?: SourceRaster;
  sourceKey?: string;
  trailFxRuntimeRef?: MutableRefObject<TrailFxRuntime | null>;
}

const MAX_PIXELS = 2600;   // longest edge of the backing store
const ANIM_FPS = 30;
const IDLE_MS = 160;       // after the last edit, repaint once at full quality

/** The live halftone. Pure canvas: every edit repaints the same geometry the SVG / PNG exports are built from.
 *  Quality: while editing or animating the engine may use its draft budget (it only differs from full quality when a
 *  pattern would exceed the element cap); a full-quality pass always follows once things settle. */
function HalftoneCanvas({ doc, canvas, bleed = 0, playing = false, testId, sourceRaster, sourceKey, trailFxRuntimeRef }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointer = useRef(doc.pointer);
  const animated = halftoneIsAnimated(doc), usesPointer = halftoneUsesPointer(doc);
  const usesTrailFx = doc.layers.some(layer => layer.visible && layer.pointerEffect.style === 'trailfx');
  const W = canvas.w, H = canvas.h;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true, raf = 0, idle = 0, loop = 0, last = -Infinity;
    const started = performance.now(), base = doc.time;
    const px = Math.min(Math.max(1, Math.min(2, window.devicePixelRatio || 1)), MAX_PIXELS / Math.max(W, H, 1));
    const draftOk = doc.quality !== 'full';

    const paint = (time: number, draft: boolean, trail?: TrailFxTrail) => {
      const w = Math.max(1, Math.round(W * px)), h = Math.max(1, Math.round(H * px));
      if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
      const snapshot = trail ?? (usesTrailFx ? trailFxRuntimeRef?.current?.getTrail() : undefined);
      const rect = snapshot?.points.length ? el.getBoundingClientRect() : null;
      const trailPath = rect?.width && rect.height
        ? snapshot!.points.map(point => ({ x: ((point.clientX - rect.left) / rect.width) * W, y: ((point.clientY - rect.top) / rect.height) * H, age: point.age }))
        : undefined;
      try { renderHalftoneCanvas(el, { ...doc, pointer: pointer.current }, { W, H, time, pointer: pointer.current, scale: px, draft, sourceRaster, sourceKey, trailPath, trailKey: snapshot?.revision ?? 0 }); } catch (error) { console.error('Halftone render failed', error); }
    };
    const still = () => base;
    const schedule = () => {
      cancelAnimationFrame(raf); clearTimeout(idle);
      raf = requestAnimationFrame(() => { paint(still(), draftOk); if (draftOk) idle = window.setTimeout(() => paint(still(), false), IDLE_MS); });
    };

    if (usesTrailFx) {
      paint(still(), draftOk);
      let hasTrail = false;
      const step = (now: number) => {
        if (!alive) return;
        if (now - last >= 1000 / ANIM_FPS) {
          last = now;
          const trail = trailFxRuntimeRef?.current?.getTrail();
          const active = !!trail?.points.length;
          if (active || hasTrail) {
            paint(still(), draftOk, trail);
            if (hasTrail && !active && draftOk) idle = window.setTimeout(() => paint(still(), false, trail), IDLE_MS);
            hasTrail = active;
          }
        }
        loop = requestAnimationFrame(step);
      };
      loop = requestAnimationFrame(step);
    } else if (playing && animated) {
      const step = (now: number) => {
        if (!alive) return;
        if (now - last >= 1000 / ANIM_FPS) { last = now; paint(base + (now - started) / 1000, draftOk); }
        loop = requestAnimationFrame(step);
      };
      loop = requestAnimationFrame(step);
    } else schedule();

    // image / text / SVG sources decode asynchronously; repaint once their pixels are registered
    if (needsRasters(doc, W, H)) void ensureRasters(doc, W, H).then(added => { if (alive && added) { if (playing && animated) return; schedule(); } });

    let onMove: ((e: PointerEvent) => void) | null = null;
    let onUp: ((e: PointerEvent) => void) | null = null;
    if (usesPointer) {
      onMove = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const x = ((e.clientX - r.left) / r.width) * 100, y = ((e.clientY - r.top) / r.height) * 100;
        pointer.current = x < 0 || x > 100 || y < 0 || y > 100
          ? { x: -10000, y: -10000 }
          : { x, y };
        if (!(playing && animated) && !usesTrailFx) schedule();
      };
      onUp = (e: PointerEvent) => {
        if (e.pointerType === 'touch') {
          pointer.current = { x: -10000, y: -10000 };
          if (!(playing && animated) && !usesTrailFx) schedule();
        }
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    }
    return () => {
      alive = false; cancelAnimationFrame(raf); cancelAnimationFrame(loop); clearTimeout(idle);
      if (onMove) window.removeEventListener('pointermove', onMove);
      if (onUp) { window.removeEventListener('pointerup', onUp); window.removeEventListener('pointercancel', onUp); }
    };
  }, [doc, W, H, playing, animated, usesPointer, usesTrailFx, sourceRaster, sourceKey, trailFxRuntimeRef]);

  const share = 1 / (1 + 2 * bleed);
  return <canvas
    ref={ref}
    className="gs-halftone-canvas"
    role="img"
    aria-label="Halftone artwork"
    data-testid={testId}
    style={{ position: 'absolute', left: `${bleed * share * 100}%`, top: `${bleed * share * 100}%`, width: `${share * 100}%`, height: `${share * 100}%`, pointerEvents: 'none' }}
  />;
}

export default memo(HalftoneCanvas);
