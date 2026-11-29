import { memo, useEffect, useRef } from 'react';
import { halftoneIsAnimated, halftoneUsesPointer } from '../halftone/bridge';
import { ensureRasters, needsRasters } from '../halftone/rasterLoader';
import { renderHalftoneCanvas } from '../halftone/render';
import type { HalftoneDoc } from '../halftone/types';

interface Props {
  doc: HalftoneDoc;
  canvas: { w: number; h: number };
  /** fraction the layer box extends past the canvas on every side (blurred layers) — the halftone stays canvas-sized */
  bleed?: number;
  playing?: boolean;
  testId?: string;
}

const MAX_PIXELS = 2600;   // longest edge of the backing store
const ANIM_FPS = 30;
const IDLE_MS = 160;       // after the last edit, repaint once at full quality

/** The live halftone. Pure canvas: every edit repaints the same geometry the SVG / PNG exports are built from.
 *  Quality: while editing or animating the engine may use its draft budget (it only differs from full quality when a
 *  pattern would exceed the element cap); a full-quality pass always follows once things settle. */
function HalftoneCanvas({ doc, canvas, bleed = 0, playing = false, testId }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pointer = useRef(doc.pointer);
  const animated = halftoneIsAnimated(doc), usesPointer = halftoneUsesPointer(doc);
  const W = canvas.w, H = canvas.h;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true, raf = 0, idle = 0, loop = 0, last = -Infinity;
    const started = performance.now(), base = doc.time;
    const px = Math.min(Math.max(1, Math.min(2, window.devicePixelRatio || 1)), MAX_PIXELS / Math.max(W, H, 1));
    const draftOk = doc.quality !== 'full';

    const paint = (time: number, draft: boolean) => {
      const w = Math.max(1, Math.round(W * px)), h = Math.max(1, Math.round(H * px));
      if (el.width !== w || el.height !== h) { el.width = w; el.height = h; }
      try { renderHalftoneCanvas(el, { ...doc, pointer: pointer.current }, { W, H, time, pointer: pointer.current, scale: px, draft }); } catch (error) { console.error('Halftone render failed', error); }
    };
    const still = () => base;
    const schedule = () => {
      cancelAnimationFrame(raf); clearTimeout(idle);
      raf = requestAnimationFrame(() => { paint(still(), draftOk); if (draftOk) idle = window.setTimeout(() => paint(still(), false), IDLE_MS); });
    };

    if (playing && animated) {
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
    if (usesPointer) {
      onMove = (e: PointerEvent) => {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        pointer.current = { x: Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)), y: Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100)) };
        if (!(playing && animated)) schedule();
      };
      window.addEventListener('pointermove', onMove, { passive: true });
    }
    return () => {
      alive = false; cancelAnimationFrame(raf); cancelAnimationFrame(loop); clearTimeout(idle);
      if (onMove) window.removeEventListener('pointermove', onMove);
    };
  }, [doc, W, H, playing, animated, usesPointer]);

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
