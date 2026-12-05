import { memo, useEffect, useRef } from 'react';
import { renderNetToCanvas } from '../../net/canvas';
import type { NetMesh } from '../../net/types';

/** A small draft render of a mesh (preset cards, conversion preview, layer rows). The paint is delayed and re-scheduled on every change, so a
 *  burst of edits (a node drag) costs one thumbnail repaint after it settles — and a screen full of thumbnails never blocks the UI. */
export const NetThumb = memo(function NetThumb({ net, aspect = 1.5, delay = 0, w = 176, className = 'ns-thumb' }: { net: NetMesh; aspect?: number; delay?: number; w?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const h = Math.max(24, Math.round(w / Math.max(0.2, aspect)));
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const t = window.setTimeout(() => { try { renderNetToCanvas(el, net, w, h, { quality: 'draft', effects: false, refW: 1200 }); } catch { /* a thumbnail is optional */ } }, delay);
    return () => window.clearTimeout(t);
  }, [net, w, h, delay]);
  return <canvas ref={ref} className={className} width={w} height={h} aria-hidden="true" />;
});
