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
const INTERACTION_SCALE = 0.7;

/** The live halftone. Pure canvas: every edit repaints the same geometry the SVG / PNG exports are built from.
 *  Pointer-driven frames use a smaller backing store and element budget; a full-quality pass follows once interaction settles. */
function HalftoneCanvas({ doc, canvas, bleed = 0, playing = false, testId, sourceRaster, sourceKey, trailFxRuntimeRef }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointer = useRef(doc.pointer);
  const animated = halftoneIsAnimated(doc), usesPointer = halftoneUsesPointer(doc);
  const usesTrailFx = doc.layers.some(layer => layer.visible && layer.pointerEffect.style === 'trailfx');
  const W = canvas.w, H = canvas.h;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true, raf = 0, idle = 0, loop = 0, last = -Infinity, lastInteraction = -Infinity;
    const started = performance.now(), base = doc.time;
    const px = Math.min(Math.max(1, Math.min(2, window.devicePixelRatio || 1)), MAX_PIXELS / Math.max(W, H, 1));
    const draftOk = doc.quality !== 'full';

    const paint = (time: number, draft: boolean, trail?: TrailFxTrail, interactive = false) => {
      const scale = interactive ? Math.min(px, INTERACTION_SCALE) : px;
      const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
      if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
      const snapshot = trail ?? (usesTrailFx ? trailFxRuntimeRef?.current?.getTrail() : undefined);
      const rect = snapshot?.points.length ? el.getBoundingClientRect() : null;
      const trailPath = rect?.width && rect.height
        ? snapshot!.points.map(point => ({ x: ((point.clientX - rect.left) / rect.width) * W, y: ((point.clientY - rect.top) / rect.height) * H, age: point.age }))
        : undefined;
      const run = (asDraft: boolean) => renderHalftoneCanvas(el, { ...doc, pointer: pointer.current }, { W, H, time, pointer: pointer.current, scale, draft: asDraft, interactive, sourceRaster, sourceKey, trailPath, trailKey: snapshot?.revision ?? 0 });
      try { run(draft); } catch (error) {
        console.error('Halftone render failed', error);
        // a full-quality pass that throws (out of memory on a phone, say) must not leave the canvas empty: draw the lighter draft instead
        if (!draft) { try { run(true); } catch { /* keep whatever is on the canvas */ } }
      }
    };
    const still = () => base;
    let ready = false;       // false while a picture / SVG / text is still decoding: nothing is painted (or scheduled) until it is registered
    const schedule = (interactive = false) => {
      if (!ready) return;
      cancelAnimationFrame(raf); clearTimeout(idle);
      raf = requestAnimationFrame(now => {
        if (!interactive || now - lastInteraction >= 1000 / ANIM_FPS) {
          if (interactive) lastInteraction = now;
          paint(still(), draftOk, undefined, interactive);
        }
        if (draftOk || interactive) idle = window.setTimeout(() => paint(still(), false), IDLE_MS);
      });
    };

    const begin = () => {
      if (!alive) return;
      ready = true;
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
              clearTimeout(idle);
              paint(still(), draftOk, trail, active || hasTrail);
              if (hasTrail && !active) idle = window.setTimeout(() => paint(still(), false, trail), IDLE_MS);
              hasTrail = active;
            }
          }
          loop = requestAnimationFrame(step);
        };
        loop = requestAnimationFrame(step);
      } else if (playing && animated) {
        const step = (now: number) => {
          if (!alive) return;
          if (now - last >= 1000 / ANIM_FPS) { last = now; paint(base + (now - started) / 1000, draftOk, undefined, usesPointer); }
          loop = requestAnimationFrame(step);
        };
        loop = requestAnimationFrame(step);
      } else schedule();
    };
    // image / text / SVG sources decode asynchronously. Painting before their pixels are registered would draw a flat grey placeholder
    // grid (a flash of the wrong picture), so the first paint waits for them; if decoding fails the document is still painted.
    if (needsRasters(doc, W, H)) void ensureRasters(doc, W, H).catch(() => false).then(() => begin());
    else begin();

    // a phone can drop the canvas' GPU context when memory runs short: keep the canvas restorable and repaint when it comes back
    const onLost = (e: Event) => e.preventDefault();
    const onRestored = () => { if (alive && !(playing && animated) && !usesTrailFx) schedule(); };
    el.addEventListener('contextlost', onLost);
    el.addEventListener('contextrestored', onRestored);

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
        if (!(playing && animated) && !usesTrailFx) schedule(true);
      };
      onUp = (e: PointerEvent) => {
        if (e.pointerType === 'touch') {
          pointer.current = { x: -10000, y: -10000 };
          if (!(playing && animated) && !usesTrailFx) schedule(true);
        }
      };
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    }
    return () => {
      alive = false; cancelAnimationFrame(raf); cancelAnimationFrame(loop); clearTimeout(idle);
      el.removeEventListener('contextlost', onLost); el.removeEventListener('contextrestored', onRestored);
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
