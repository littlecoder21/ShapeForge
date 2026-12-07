import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { InteractiveRenderer } from '../../interactive/core/InteractiveRenderer';
import { getSharedRenderer } from '../../interactive/core/gpu/SharedRenderer';
import { gradientLayerToShader, interactionColorsForLayer, supportsDirectShaderGeometry } from '../interactive/adapter';
import { normalizeInteractiveSettings, type InteractiveLayerState, type InteractiveRendererStatus } from '../interactive/types';
import { resolveStyleParams } from '../interactive/styles';
import type { GradientLayer, GradientProject } from '../engine/model';
import { textMaskDataUri } from '../engine/text';
import { bleedOf } from '../engine/geom';
import { resolveProceduralMesh } from '../../procedural/meshSource';
import { planPointCapacity, proceduralNeed, proceduralVectorsPerPoint } from '../../procedural/types';
import { usesNet } from '../net/bridge';
import { netSourceRect } from '../net/shaderBridge';
import { subscribeNetSource, type NetSourceFrame } from '../net/netSource';

/** `netKey`: the key under which this layer's grid-mesh canvas publishes its picture (see net/netSource.ts). A grid-mesh layer's shader reads
 *  that picture as its colour source; without a key (or for any other layer) the shader draws from the layer's palette as before. */
interface Props { project: GradientProject; layer: GradientLayer; interactive?: boolean; netKey?: string }

const mixLayerOf = (project: GradientProject, layer: GradientLayer) =>
  project.layers.find(candidate => candidate.id === layer.shader?.mixLayerId && candidate.visible && candidate.id !== layer.id);

/** The GPU's fragment-uniform limit (0 when unknown). Decides how many procedural mesh points this device can draw. */
function deviceUniformVectors(): number {
  try {
    return (getSharedRenderer() as unknown as { gpu?: { maxFragmentUniformVectors?: number } }).gpu?.maxFragmentUniformVectors ?? 0;
  } catch {
    return 0;
  }
}

/* Performance note
 * This component is re-rendered by the preview on every project edit (every slider tick in any panel).
 * It used to rebuild the layer palette from the whole `project` each time, which handed the renderer a fresh palette
 * array, which re-baked the 512-entry colour LUT and re-uploaded two textures per shader layer, many times a second.
 * Everything below is keyed on the few inputs that really matter, and the memo comparator skips the render outright
 * when none of them changed.
 *
 * Resolution is no longer divided per layer here: the shared renderer owns one global budget (see
 * interactive/core/gpu/GlobalRenderBudget.ts) and decides every layer's render scale from the whole composition. */
function InteractiveCanvasInner({ project, layer, interactive = false, netKey }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<InteractiveRenderer | null>(null);
  const config = useMemo(() => normalizeInteractiveSettings(project.shader), [project.shader]);
  const adapted = useMemo(() => gradientLayerToShader(layer, project), [layer, project.canvas, project.background]); // eslint-disable-line react-hooks/exhaustive-deps
  const mixLayer = mixLayerOf(project, layer);
  const mixAdapted = useMemo(() => mixLayer ? gradientLayerToShader(mixLayer, project) : null, [mixLayer, project.canvas, project.background]); // eslint-disable-line react-hooks/exhaustive-deps
  const layerMix = useMemo(() => ({
    palette: mixAdapted?.palette ?? [],
    space: mixAdapted?.geometry.space,
    mode: layer.shader?.mixMode ?? 'mix',
    strength: mixAdapted ? layer.shader?.mixStrength ?? 0 : 0,
    speed: layer.shader?.mixSpeed ?? 0,
  }), [mixAdapted, layer.shader?.mixMode, layer.shader?.mixStrength, layer.shader?.mixSpeed]);
  const [status, setStatus] = useState<{ value: InteractiveRendererStatus; message: string }>({ value: 'ready', message: '' });
  const settings = useMemo(() => ({
    ...config,
    ...layer.shader?.controls,
    style: layer.shader?.style ?? config.style,
  }), [config, layer.shader?.controls, layer.shader?.style]);
  /** a grid-mesh layer whose picture the shader reads; its output is the shader's own (there is no CSS gradient under it to overlay) */
  const netLayer = !!netKey && usesNet(layer);
  const singlePassProceduralMesh = !!layer.shader?.procedural?.enabled
    && layer.shader.procedural.mode === 'full'
    && layer.shader.procedural.mesh.render === 'unified-field';
  const rendererSettings = useMemo(() => ({
    ...settings,
    interactionColor: settings.interactionColorSource === 'layer'
      ? interactionColorsForLayer(adapted.palette)[0] ?? settings.interactionColor
      : settings.interactionColor,
    interactionColors: settings.interactionColorSource === 'layer'
      ? interactionColorsForLayer(adapted.palette)
      : settings.interactionColors,
    renderBackend: singlePassProceduralMesh || netLayer
      ? 'webgl' as const
      : settings.renderBackend === 'webgl' && !supportsDirectShaderGeometry(layer) ? 'overlay' as const : settings.renderBackend,
  }), [settings, layer, adapted.palette, singlePassProceduralMesh, netLayer]);
  const styleParamsKey = (layer.shader?.styleParams ?? []).join(',');
  const layerState = useMemo<InteractiveLayerState>(() => ({
    styleParams: resolveStyleParams(settings.style, layer.shader?.styleParams),
    reaction: layer.shader?.interact === false ? 0 : layer.shader?.reaction ?? 1,
  }), [settings.style, styleParamsKey, layer.shader?.interact, layer.shader?.reaction]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The procedural engine config of this layer (null = the manual gradient only). A mesh-linked config is resolved against the
   *  layer's LIVE mesh here, on every draw: the mesh stays the single source of truth and nothing is copied into the project. */
  const storedProcedural = layer.shader?.procedural ?? null;
  const resolvedProcedural = useMemo(() => resolveProceduralMesh(storedProcedural, adapted.mesh), [storedProcedural, adapted.mesh]);
  /** Does this device have room for that many points? If not, the procedural layer is not drawn (nothing is deleted) and a note says so. */
  const capacityPlan = useMemo(
    () => resolvedProcedural && resolvedProcedural.enabled ? planPointCapacity(proceduralNeed(resolvedProcedural), deviceUniformVectors(), proceduralVectorsPerPoint(resolvedProcedural)) : null,
    [resolvedProcedural],
  );
  const procedural = capacityPlan?.overflow ? null : resolvedProcedural;
  const backendRef = useRef(rendererSettings.renderBackend);
  backendRef.current = rendererSettings.renderBackend;
  /* Grid-mesh source. The shader samples the picture the layer's net canvas paints; once the shader really shows it (project output on, shader
   * ready, a picture delivered and drawn) the net canvas underneath is hidden by the `gs-net-sourced` class, otherwise it stays visible. */
  const netRect = useMemo(() => netSourceRect(bleedOf(layer, project.canvas)), [layer, project.canvas]); // eslint-disable-line react-hooks/exhaustive-deps
  const netRectRef = useRef(netRect);
  netRectRef.current = netRect;
  const netFrameRef = useRef<NetSourceFrame | null>(null);
  const netShownRef = useRef(false);
  const syncNetClassRef = useRef<() => void>(() => undefined);
  syncNetClassRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const wanted = netShownRef.current && backendRef.current === 'webgl' && rendererRef.current?.getStatus().status === 'ready';
    canvas.parentElement?.classList.toggle('gs-net-sourced', !!wanted);
  };
  const textMaskSize = `${100 / (1 + 2 * bleedOf(layer, project.canvas))}%`;
  const textMask = useMemo(
    () => layer.text ? textMaskDataUri(layer.text, project.canvas.w, project.canvas.h) : '',
    [layer.text, project.canvas.w, project.canvas.h],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new InteractiveRenderer(canvas, {
      palette: adapted.palette,
      settings: rendererSettings,
      layer: layerState,
      geometry: adapted.geometry,
      meshPoints: adapted.meshPoints,
      meshBase: adapted.meshBase,
      layerMix,
      procedural,
      onStatusChange: (value, message = '') => {
        canvas.parentElement?.classList.toggle('gs-webgl-ready', backendRef.current === 'webgl' && value === 'ready');
        syncNetClassRef.current();
        setStatus(previous => previous.value === value && previous.message === message ? previous : { value, message });
      },
    });
    canvas.parentElement?.classList.toggle('gs-webgl-ready', rendererSettings.renderBackend === 'webgl' && renderer.getStatus().status === 'ready');
    rendererRef.current = renderer;
    return () => {
      canvas.parentElement?.classList.remove('gs-webgl-ready', 'gs-net-sourced');
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    rendererRef.current?.update({ palette: adapted.palette, settings: rendererSettings, layer: layerState, geometry: adapted.geometry, meshPoints: adapted.meshPoints, meshBase: adapted.meshBase, layerMix, procedural });
    const canvas = canvasRef.current;
    canvas?.parentElement?.classList.toggle('gs-webgl-ready', rendererSettings.renderBackend === 'webgl' && rendererRef.current?.getStatus().status === 'ready');
    syncNetClassRef.current();
  }, [adapted, rendererSettings, layerMix, layerState, procedural]);

  // the grid mesh as the shader's source: every frame the net canvas paints is handed to the renderer, which re-uploads the texture
  useEffect(() => {
    if (!netLayer || !netKey) return;
    let frames = 0;
    const unsubscribe = subscribeNetSource(netKey, frame => {
      netFrameRef.current = frame;
      rendererRef.current?.update({ source: frame ? { canvas: frame.canvas, animationMask: frame.animationMask, rect: netRectRef.current, version: frame.version } : null });
      if (!frame) { netShownRef.current = false; syncNetClassRef.current(); return; }
      if (netShownRef.current) return;
      // hide the net canvas only after the shader has drawn the picture once, so there is never a frame with neither
      netShownRef.current = true;
      frames = requestAnimationFrame(() => { frames = requestAnimationFrame(() => syncNetClassRef.current()); });
    });
    return () => {
      cancelAnimationFrame(frames);
      unsubscribe();
      netFrameRef.current = null;
      netShownRef.current = false;
      rendererRef.current?.update({ source: null });
      syncNetClassRef.current();
    };
  }, [netLayer, netKey]);
  useEffect(() => {
    const frame = netFrameRef.current;
    if (netLayer && frame) rendererRef.current?.update({ source: { canvas: frame.canvas, animationMask: frame.animationMask, rect: netRect, version: frame.version } });
  }, [netRect, netLayer]);

  return <>
    <canvas
      ref={canvasRef}
      className="gs-shader-canvas"
      aria-label="Interactive shader gradient preview"
      style={{
        pointerEvents: interactive ? 'auto' : 'none',
        ...(layer.text ? {
          maskImage: textMask,
          WebkitMaskImage: textMask,
          maskSize: `${textMaskSize} ${textMaskSize}`,
          WebkitMaskSize: `${textMaskSize} ${textMaskSize}`,
          maskRepeat: 'no-repeat',
          WebkitMaskRepeat: 'no-repeat',
        } : {}),
      }}
      data-testid={`gs-shader-canvas-${layer.id}`}
    />
    {capacityPlan?.overflow && (
      <div className="gs-shader-status note" role="note" title={capacityPlan.message} data-testid={`gs-shader-capacity-${layer.id}`}>{capacityPlan.message}</div>
    )}
    {status.value !== 'ready' && status.value !== 'compiling' && (
      <div className={`gs-shader-status ${status.value}`} role="status" data-testid={`gs-shader-status-${layer.id}`}>
        {status.message || (status.value === 'fallback' ? 'WebGL unavailable · showing the CSS gradient' : 'Shader preview unavailable · showing the CSS gradient')}
      </div>
    )}
    {status.value === 'ready' && status.message && (
      <div className="gs-shader-status note" role="note" title={status.message} data-testid={`gs-shader-status-${layer.id}`}>{status.message}</div>
    )}
    {status.value === 'ready' && !status.message && !capacityPlan?.overflow && (adapted.notes.length > 0 || project.shader?.enabled) && (
      <div className="gs-shader-status note" role="note" title={adapted.notes.join(' ')} data-testid={`gs-shader-status-${layer.id}`}>
        {adapted.notes.length ? adapted.notes.join(' ') : 'Shader layer · base gradient tools remain active'}
      </div>
    )}
  </>;
}

const InteractiveCanvas = memo(InteractiveCanvasInner, (previous, next) =>
  previous.layer === next.layer
  && previous.interactive === next.interactive
  && previous.netKey === next.netKey
  && previous.project.shader === next.project.shader
  && previous.project.canvas === next.project.canvas
  && previous.project.background === next.project.background
  && mixLayerOf(previous.project, previous.layer) === mixLayerOf(next.project, next.layer));

export default InteractiveCanvas;
