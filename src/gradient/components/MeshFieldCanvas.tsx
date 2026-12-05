import { useEffect, useMemo, useRef } from 'react';
import { prepareMeshField, renderPreparedMeshField } from '../engine/meshField';
import type { GradientLayer } from '../engine/model';

interface Props {
  layer: GradientLayer;
  canvas: { w: number; h: number };
  animationKey?: string;
  animationScale?: number;
}

const PREVIEW_EDGE = 192;

export default function MeshFieldCanvas({ layer, canvas, animationKey, animationScale = 1 }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const aspect = canvas.w / Math.max(1, canvas.h);
  const scale = Math.min(1, PREVIEW_EDGE / Math.max(canvas.w, canvas.h));
  const width = Math.max(1, Math.round(canvas.w * scale));
  const height = Math.max(1, Math.round(canvas.h * scale));
  const input = useMemo(() => ({
    seed: layer.mesh.seed,
    base: layer.mesh.base || undefined,
    points: layer.mesh.points.map(point => ({
      id: point.id,
      x: point.x,
      y: point.y,
      color: point.color,
      alpha: point.alpha,
      size: point.size,
      core: point.core,
      strength: point.strength,
      aspect: point.aspect,
      angle: point.angle,
      falloff: point.falloff,
      localSharpness: point.localSharpness,
      localSoftness: point.localSoftness,
      innerRetention: point.innerRetention,
      falloffPower: point.falloffPower,
      transform: point.transform,
    })),
  }), [layer.mesh]);
  const field = useMemo(
    () => prepareMeshField(input, layer.mesh.field, aspect),
    [input, layer.mesh.field, aspect],
  );
  const animationPoints = useMemo(() => {
    const points: Record<string, { x?: string; y?: string }> = {};
    if (animationKey && layer.anim.enabled) for (const track of layer.anim.tracks) {
      if (!track.stopId || (track.prop !== 'meshX' && track.prop !== 'meshY')) continue;
      const vars = points[track.stopId] ?? {};
      vars[track.prop === 'meshX' ? 'x' : 'y'] = `--${animationKey}-m${track.prop === 'meshX' ? 'x' : 'y'}-${track.stopId}`;
      points[track.stopId] = vars;
    }
    return points;
  }, [animationKey, layer.anim.enabled, layer.anim.tracks]);
  const hasAnimatedPoints = Object.keys(animationPoints).length > 0;
  const animate = (layer.mesh.field.warp > 0 && layer.mesh.field.flow > 0) || hasAnimatedPoints;

  useEffect(() => {
    const canvasElement = ref.current;
    const context = canvasElement?.getContext('2d', { alpha: true });
    if (!canvasElement || !context) return;

    let frame = 0, running = false, documentVisible = !document.hidden, inViewport = true;
    let lastDraw = -Infinity;
    let started = 0, elapsed = 0;
    const motionQuery = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    const paint = () => {
      if (!motionQuery?.matches && hasAnimatedPoints) {
        const style = window.getComputedStyle(canvasElement.parentElement ?? canvasElement);
        for (let i = 0; i < field.n; i++) {
          const vars = animationPoints[field.ids[i]];
          if (!vars) continue;
          if (vars.x) {
            const value = Number.parseFloat(style.getPropertyValue(vars.x));
            if (Number.isFinite(value)) field.cx[i] = (value * animationScale - 50 * (animationScale - 1) + field.offsetX[i]) / 100;
          }
          if (vars.y) {
            const value = Number.parseFloat(style.getPropertyValue(vars.y));
            if (Number.isFinite(value)) field.cy[i] = ((value * animationScale - 50 * (animationScale - 1) + field.offsetY[i]) / 100) * field.H;
          }
        }
      }
      const pixels = renderPreparedMeshField(field, width, height);
      const image = context.createImageData(width, height);
      image.data.set(pixels);
      context.putImageData(image, 0, 0);
    };
    const draw = (now: number) => {
      frame = 0;
      if (!running) return;
      if (now - lastDraw >= 1000 / 12) {
        lastDraw = now;
        field.time = elapsed + (now - started) / 1000;
        paint();
      }
      frame = requestAnimationFrame(draw);
    };
    const syncAnimation = () => {
      const shouldRun = animate && !motionQuery?.matches && documentVisible && inViewport;
      if (shouldRun && !running) {
        started = performance.now();
        lastDraw = -Infinity;
        running = true;
        frame = requestAnimationFrame(draw);
      } else if (!shouldRun && running) {
        elapsed += (performance.now() - started) / 1000;
        running = false;
        if (frame) cancelAnimationFrame(frame);
        frame = 0;
      }
    };
    const onVisibilityChange = () => {
      documentVisible = !document.hidden;
      syncAnimation();
    };
    const observer = typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(entries => {
        inViewport = entries.some(entry => entry.isIntersecting);
        syncAnimation();
      })
      : null;

    field.time = 0;
    paint();
    if (!animate) return;
    observer?.observe(canvasElement);
    document.addEventListener('visibilitychange', onVisibilityChange);
    motionQuery?.addEventListener('change', syncAnimation);
    syncAnimation();
    return () => {
      running = false;
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      motionQuery?.removeEventListener('change', syncAnimation);
    };
  }, [animate, animationPoints, animationScale, field, hasAnimatedPoints, height, width]);

  if (!layer.mesh.field.enabled || layer.text) return null;
  return (
    <canvas
      ref={ref}
      className="gs-mesh-field-canvas"
      width={width}
      height={height}
      aria-label="Smooth mesh field preview"
      data-testid={`gs-mesh-field-${layer.id}`}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    />
  );
}
