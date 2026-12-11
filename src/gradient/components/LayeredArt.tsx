import { memo, useMemo, useRef } from 'react';
import { effectDefs, filterCss, layerCss, stableNames } from '../engine/css';
import type { GradientLayer, GradientProject } from '../engine/model';
import { planSingleLayer, resolveRenderProject } from '../interactive/singleLayer';
import { normalizeInteractiveSettings } from '../interactive/types';
import InteractiveCanvas from './InteractiveCanvas';
import TrailFxOverlay from './TrailFxOverlay';
import MeshFieldCanvas from './MeshFieldCanvas';
import HalftoneCanvas from './HalftoneCanvas';
import NetLiveCanvas from './net/NetLiveCanvas';
import { bleedOf } from '../engine/geom';
import { usesHalftone } from '../halftone/bridge';
import { usesNet } from '../net/bridge';
import { netFxOf } from '../net/types';
import { netSourceKey } from '../net/netSource';
import { rasterizeMeshLayer } from '../engine/meshField';
import type { TrailFxRuntime } from '../interactive/trailfx/runtime';

/** One <style> per layer: React only rewrites the style of the layer that actually changed, so dragging a handle on one
 *  layer never forces the browser to re-rasterise (blur!) the others. */
const LayerStyle = memo(function LayerStyle({ layer, canvas, rootSel, scope }: { layer: GradientLayer; canvas: GradientProject['canvas']; rootSel: string; scope: string }) {
  // live: the halftone is painted by <HalftoneCanvas>, so its baked SVG background is skipped here
  const css = useMemo(() => layerCss(layer, { canvas } as GradientProject, { rootSel, names: { ...stableNames, scope }, live: true }), [layer, canvas, rootSel, scope]);
  return <style>{css}</style>;
});

interface Props { project: GradientProject; rootClass: string; playing?: boolean; interactiveShaders?: boolean; className?: string; testId?: string }

/** The live DOM composition of a project — the same CSS the Output panel exports, scoped to `.rootClass`. */
function LayeredArt({ project: source, rootClass, playing = false, interactiveShaders = false, className = '', testId }: Props) {
  // Keep the original CSS stack intact and draw one shared procedural overlay on its host layer.
  const project = useMemo(() => resolveRenderProject(source), [source]);
  const singleLayer = useMemo(() => planSingleLayer(source), [source]);
  const visible = project.layers.filter(l => l.visible);
  const halftoneSources = useMemo(() => {
    const sources = new Map<string, ReturnType<typeof rasterizeMeshLayer>>();
    const meshes = new Map<string, ReturnType<typeof rasterizeMeshLayer>>();
    for (const layer of visible) {
      if (!usesHalftone(layer) || !layer.halftone?.sourceLayerId) continue;
      const mesh = project.layers.find(candidate => candidate.id === layer.halftone!.sourceLayerId && candidate.type === 'mesh' && !candidate.text);
      if (mesh) {
        let raster = meshes.get(mesh.id);
        if (!raster) { raster = rasterizeMeshLayer(mesh, project.canvas.w, project.canvas.h); meshes.set(mesh.id, raster); }
        sources.set(layer.id, raster);
      }
    }
    return sources;
  }, [project]);
  const effectKey = JSON.stringify([project.canvas, visible.map(l => [l.id, l.effects, l.type === 'mesh' ? l.mesh.points.map(point => point.effects) : []])]);
  const names = { ...stableNames, scope: rootClass };
  const defs = useMemo(() => effectDefs(project, names), [effectKey, rootClass]);
  const rootSel = `.${rootClass}`;
  // Trail FX: a project-level multi-pass pointer effect drawn over the layers. Only the live stage (`gs-art`) runs it, so
  // thumbnails and the before/after comparison never open extra WebGL contexts.
  const trailFx = useMemo(() => normalizeInteractiveSettings(source.shader), [source.shader]);
  const trailFxRuntimeRef = useRef<TrailFxRuntime | null>(null);
  return <div className={`${rootClass} gs-art-root${playing ? ' gs-play' : ''} ${className}`} style={{ backgroundColor: project.background || undefined }} data-testid={testId} data-single-layer={project !== source ? 'on' : undefined}>
    {visible.map(l => <LayerStyle key={l.id} layer={l} canvas={project.canvas} rootSel={rootSel} scope={rootClass} />)}
    {[...visible].reverse().map(l => {
      const meshFieldEnabled = l.type === 'mesh' && l.mesh.field.enabled && !l.text;
      const halftone = usesHalftone(l);
      const net = usesNet(l);
      const nodeScope = net && netFxOf(l.net!).scope === 'nodes';
      const nodeEffectFilter = nodeScope ? filterCss(l, `${rootClass}-${stableNames.cls(l)}`) : '';
      return <i
        key={l.id}
        className={`g-layer g-${l.id}${project.shader?.enabled && l.shader?.enabled ? ' gs-layer-shader' : ''}`}
        style={meshFieldEnabled || halftone || net ? { backgroundImage: 'none', backgroundColor: 'transparent' } : undefined}
      >
      {project.shader?.enabled && l.shader?.enabled && (project.shader.renderBackend !== 'css'
        || (l.shader.procedural?.enabled && l.shader.procedural.mode === 'full' && l.shader.procedural.mesh.render === 'unified-field'))
        && (!singleLayer.active || l.id === singleLayer.hostId)
        && <InteractiveCanvas project={project} layer={l} interactive={interactiveShaders} netKey={net ? netSourceKey(rootClass, l.id) : undefined} />}
      {meshFieldEnabled && <MeshFieldCanvas
        layer={l}
        canvas={project.canvas}
        animationKey={`${rootClass}-${stableNames.cls(l)}`}
        animationScale={1 + 2 * bleedOf(l, project.canvas)}
      />}
      {net && <NetLiveCanvas net={l.net!} canvas={project.canvas} bleed={bleedOf(l, project.canvas)} playing={playing} animation={l.anim} testId={`gs-net-${l.id}`}
        nodeEffectFilter={nodeEffectFilter} nodeTexture={nodeScope && l.texture.enabled ? l.texture : undefined}
        sourceKey={project.shader?.enabled && l.shader?.enabled ? netSourceKey(rootClass, l.id) : undefined} />}
      {halftone && <HalftoneCanvas doc={l.halftone!} canvas={project.canvas} bleed={bleedOf(l, project.canvas)} playing={playing} testId={`gs-halftone-${l.id}`} sourceRaster={halftoneSources.get(l.id)} sourceKey={halftoneSources.get(l.id)?.key} trailFxRuntimeRef={trailFxRuntimeRef} />}
      {l.text
        ? <span className="g-text">{l.text.content}</span>
        : l.type === 'mesh' && !meshFieldEnabled && [...l.mesh.points].map((point, index) => ({ point, index })).reverse().map(({ point, index }) => <i key={point.id} className={`mesh-point-${index}`} />)}
      </i>;
    })}
    {rootClass === 'gs-art' && trailFx.trailFx?.enabled && <TrailFxOverlay config={trailFx.trailFx} touch={trailFx.touchEnabled} sharedRuntimeRef={trailFxRuntimeRef} />}
    {defs && <svg width="0" height="0" style={{ position: 'absolute' }}><defs dangerouslySetInnerHTML={{ __html: defs }} /></svg>}
  </div>;
}
export default memo(LayeredArt);
