import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Code2, Image as ImageIcon, Redo2, Settings2, Undo2, Video, Wand2 } from 'lucide-react';
import { useMedia } from '../shared/useMedia';
import AnimationPanel from './components/AnimationPanel';
import ApplySheet, { type ApplyOptions } from './components/ApplySheet';
import ScenesPanel from './components/ScenesPanel';
import EffectsPanel from './components/EffectsPanel';
import ImageExportPanel from './components/ImageExportPanel';
import InteractivePanel from './components/InteractivePanel';
import GradientPanel from './components/GradientPanel';
import HalftonePanel from './components/halftone/HalftonePanel';
import LayersPanel from './components/LayersPanel';
import OutputPanel, { type Fmt } from './components/OutputPanel';
import PreviewStage from './components/PreviewStage';
import PresetsPanel from './components/PresetsPanel';
import ProjectMenu from './components/ProjectMenu';
import TransformPanel from './components/TransformPanel';
import TexturePanel from './components/TexturePanel';
import TextPanel from './components/TextPanel';
import VideoExportPanel from './components/VideoExportPanel';
import NetStage from './components/net/NetStage';
import { NetBody, NetTabBar } from './components/net/NetPanels';
import { NetUiCtx, activeNetLayer, createNetUi, useNetUiState } from './components/net/netUi';
import { Empty } from './components/ui';
import { StudioCtx } from './components/studioContext';
import { normalizeProject, type GradientProject } from './engine/model';
import { loadProject, saveProject } from './engine/persist';
import { createStudioStore, useStore } from './engine/store';
import './studio.css';
import './components/net/net-editor.css';

type Tab = 'layers' | 'gradient' | 'text' | 'transform' | 'fx' | 'texture' | 'animate' | 'shader' | 'scenes' | 'halftone' | 'presets';
const TABS: { id: Tab; label: string }[] = [
  { id: 'layers', label: 'Layers' }, { id: 'gradient', label: 'Gradient' }, { id: 'text', label: 'Text' }, { id: 'transform', label: 'Transform' }, { id: 'fx', label: 'FX' }, { id: 'texture', label: 'Texture' },
  { id: 'animate', label: 'Animate' }, { id: 'shader', label: 'Shader' }, { id: 'scenes', label: 'Scenes' }, { id: 'halftone', label: 'Halftone' }, { id: 'presets', label: 'Presets' },
];

/** The panel that slides up from the output bar: code, still image export or video export. */
type Sheet = 'code' | 'image' | 'video';
const SHEET_TITLE: Record<Sheet, string> = { code: 'Code', image: 'Image export', video: 'Video export' };

export interface GradientStudioProps {
  onClose: () => void;
  /** a gradient already applied to the current shape (so it can be re-edited) */
  initial?: GradientProject | null;
  /** name of the ShapeForge shape that "Apply to Shape" targets; null hides the action */
  shapeName?: string | null;
  hasPaint?: boolean;
  onApply?: (project: GradientProject, opts: ApplyOptions) => void;
  onRemovePaint?: () => void;
}

export default function GradientStudio({ onClose, initial, shapeName, hasPaint = false, onApply, onRemovePaint }: GradientStudioProps) {
  const [store] = useState(() => createStudioStore(initial ? normalizeProject(JSON.parse(JSON.stringify(initial))) : loadProject()));
  const wide = useMedia('(min-width: 1000px)');
  const [tab, setTab] = useState<Tab>('presets');
  const [dockOpen, setDockOpen] = useState(true), [dockHeight, setDockHeight] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null), [fmt, setFmt] = useState<Fmt>('css');
  const [playing, setPlaying] = useState(false);
  const [menu, setMenu] = useState<'project' | 'apply' | null>(null);
  const [netUi] = useState(createNetUi);
  const grid = useNetUiState(netUi, s => s.grid);
  const [netLayers, setNetLayers] = useState(false);
  const [toast, setToast] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const dockResize = useRef<{ pointerId: number; y: number; height: number } | null>(null);

  const announce = useCallback((m: string) => { setToast(m); if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => setToast(''), 2200); }, []);
  const stopPlayback = useCallback(() => setPlaying(false), []);
  const ctx = useMemo(() => ({ store, announce }), [store, announce]);
  const toggleSheet = (next: Sheet) => setSheet(current => current === next ? null : next);
  const clampDockHeight = (height: number) => {
    const min = 120;
    const max = Math.max(min, Math.min(window.innerHeight * 0.75, window.innerHeight - 320));
    return Math.round(Math.max(min, Math.min(max, height)));
  };
  const startDockResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const height = dockRef.current?.getBoundingClientRect().height ?? 260;
    dockResize.current = {
      pointerId: event.pointerId,
      y: event.clientY,
      height,
    };
    setDockHeight(height);
  };
  const moveDockResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dockResize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDockHeight(clampDockHeight(drag.height + drag.y - event.clientY));
  };
  const endDockResize = () => { dockResize.current = null; };
  const keyDockResize = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const current = dockHeight ?? dockRef.current?.getBoundingClientRect().height ?? 260;
    setDockHeight(clampDockHeight(current + (event.key === 'ArrowUp' ? 24 : -24)));
  };
  /** Header switch: swap the main preview (and the right-hand tools) between the studio and the grid mesh editor. Nothing is converted or moved. */
  const toggleGrid = () => {
    const on = !netUi.get().grid;
    if (on) { const l = activeNetLayer(store.getState().project, store.getState().layerId); if (l && l.id !== store.getState().layerId) store.select(l.id); }
    netUi.set({ grid: on });
    setNetLayers(false);
    announce(on ? 'Grid mesh editor' : 'Studio preview');
  };

  useEffect(() => store.subscribe(() => saveProject(store.getState().project)), [store]);
  const layerId = useStore(store, s => s.layerId);
  const canUndo = useStore(store, s => s.past.length > 0), canRedo = useStore(store, s => s.future.length > 0);
  const project = useStore(store, s => s.project);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); }
      else if (mod && k === 'y') { e.preventDefault(); store.redo(); }
      else if (k === 'escape') { if (menu) setMenu(null); else if (sheet) setSheet(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, menu, sheet]);

  const body = (t: Tab) => {
    if (t === 'presets') return <PresetsPanel onApplied={() => { if (!wide) setDockHeight(null); }} />;
    if (t === 'scenes') return <ScenesPanel />;
    if (t === 'halftone') return <HalftonePanel layerId={layerId} />;
    if (t === 'shader') return <InteractivePanel layerId={layerId} />;
    if (!layerId) return <Empty>Select a layer in the Layers tab.</Empty>;
    if (t === 'layers') return <LayersPanel />;
    if (t === 'gradient') return <GradientPanel layerId={layerId} />;
    if (t === 'text') return <TextPanel layerId={layerId} />;
    if (t === 'transform') return <TransformPanel layerId={layerId} />;
    if (t === 'fx') return <EffectsPanel layerId={layerId} />;
    if (t === 'texture') return <TexturePanel layerId={layerId} />;
    return <AnimationPanel layerId={layerId} />;
  };
  const tabs = wide ? TABS.filter(t => t.id !== 'layers') : TABS;
  const activeTab = wide && tab === 'layers' ? 'gradient' : tab;
  const tabBar = (cls: string) => <div className={cls} role="tablist" aria-label="Gradient tools">
    {tabs.map(t => <button key={t.id} type="button" role="tab" aria-selected={activeTab === t.id} className={`ptab ${activeTab === t.id ? 'active' : ''}`} onClick={() => { setTab(t.id); setDockOpen(true); }} data-testid={`gs-tab-${t.id}`}>{t.label}</button>)}
  </div>;

  const stage = grid
    ? <NetStage store={store} ui={netUi} playing={playing} onTogglePlay={() => setPlaying(p => !p)} onPlaybackComplete={stopPlayback} />
    : <PreviewStage store={store} mode={activeTab === 'transform' ? 'transform' : 'gradient'} playing={playing} onTogglePlay={() => setPlaying(p => !p)} onPlaybackComplete={stopPlayback} />;

  const apply = (o: ApplyOptions) => { onApply?.(store.snapshot(), o); setMenu(null); };
  const showApply = !!onApply && !!shapeName;

  const header = <header className="gs-top">
    <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to ShapeForge" data-testid="gs-back"><ArrowLeft /></button>
    <div className="gs-title"><b>Gradient Studio</b><small>{project.name} · {project.canvas.w}×{project.canvas.h}</small></div>
    <button type="button" className={`gs-gridsw ${grid ? 'on' : ''}`} role="switch" aria-checked={grid} onClick={toggleGrid} title={grid ? 'Back to the studio preview' : 'Switch to the grid mesh editor'} data-testid="gs-grid-switch">
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path className="gsw-line" d="M4 4h12M4 10h12M4 16h12M4 4v12M10 4v12M16 4v12" />
        {[4, 10, 16].flatMap(y => [4, 10, 16].map(x => <circle key={`${x}-${y}`} className="gsw-dot" cx={x} cy={y} r={1.9} />))}
      </svg>
      <span className="gsw-label">Grid editor</span><span className="gsw-track" aria-hidden="true" />
    </button>
    <button type="button" className="icon-btn" onClick={() => store.undo()} disabled={!canUndo} aria-label="Undo" data-testid="gs-undo"><Undo2 /></button>
    <button type="button" className="icon-btn" onClick={() => store.redo()} disabled={!canRedo} aria-label="Redo" data-testid="gs-redo"><Redo2 /></button>
    <button type="button" className="icon-btn" onClick={() => setMenu(menu === 'project' ? null : 'project')} aria-label="Project settings" aria-expanded={menu === 'project'} data-testid="gs-menu"><Settings2 /></button>
  </header>;

  const outbar = <footer className="gs-outbar">
    <button type="button" className={`btn big ${sheet === 'video' ? 'on' : ''}`} onClick={() => toggleSheet('video')} aria-expanded={sheet === 'video'} data-testid="gs-video"><Video />Video</button>
    <button type="button" className={`btn big ${sheet === 'image' ? 'on' : ''}`} onClick={() => toggleSheet('image')} aria-expanded={sheet === 'image'} data-testid="gs-image"><ImageIcon />Image</button>
    {showApply && <button type="button" className="btn big" onClick={() => setMenu(menu === 'apply' ? null : 'apply')} data-testid="gs-apply"><Wand2 />Shape</button>}
    <button type="button" className={`btn big icon ${sheet === 'code' ? 'on' : ''}`} onClick={() => toggleSheet('code')} aria-expanded={sheet === 'code'} aria-label="Show code" data-testid="gs-code"><Code2 />{sheet === 'code' ? <ChevronDown /> : <ChevronUp />}</button>
  </footer>;

  const sheetBody = sheet === 'code' ? <OutputPanel fmt={fmt} setFmt={setFmt} /> : sheet === 'image' ? <ImageExportPanel /> : sheet === 'video' ? <VideoExportPanel /> : null;

  const overlays = <>
    {menu === 'project' && <div className="gs-pop"><ProjectMenu onClose={() => setMenu(null)} /></div>}
    {menu === 'apply' && showApply && <div className="gs-pop"><ApplySheet shapeName={shapeName!} hasPaint={hasPaint} onApply={apply} onRemove={() => { onRemovePaint?.(); setMenu(null); }} onClose={() => setMenu(null)} /></div>}
    {toast && <div className="toast-note" role="status" data-testid="gs-toast">{toast}</div>}
  </>;

  return <StudioCtx.Provider value={ctx}>
    <NetUiCtx.Provider value={netUi}>
    <div className={`gs ${wide ? 'gs-wide' : ''}${grid ? ' gs-grid' : ''}`} data-testid="gradient-studio" role="application" aria-label="Gradient Studio">
      {header}
      {wide ? <>
        <aside className="gs-left" aria-label="Layers"><div className="gs-panelhead">Layers</div><div className="gs-panelbody"><LayersPanel /></div></aside>
        <section className="gs-center">{stage}</section>
        <aside className="gs-right" aria-label={grid ? 'Grid mesh tools' : 'Tools'}>{grid ? <NetTabBar cls="panel-tabs" /> : tabBar('panel-tabs')}<div className="gs-panelbody">{grid ? <NetBody /> : body(activeTab)}</div></aside>
        <section className={`gs-bottom ${sheet ? 'open' : ''} ${sheet === 'image' || sheet === 'video' ? 'xp-tall' : ''}`} aria-label={sheet ? SHEET_TITLE[sheet] : 'Output'}>
          <div className="gs-bottom-bar"><b>{sheet ? SHEET_TITLE[sheet] : 'Output'}</b>{outbar}</div>
          {sheet && <div className="gs-bottom-body">{sheetBody}</div>}
        </section>
      </> : <>
        <div className="gs-main">
          {stage}
          <div className="gs-tabrow">{grid
            ? <NetTabBar cls="gs-tabs" dim={netLayers} onPick={() => { setNetLayers(false); setDockOpen(true); }}
              extra={<button type="button" role="tab" aria-selected={netLayers} className={`ptab ${netLayers ? 'active' : ''}`} onClick={() => { setNetLayers(true); setDockOpen(true); }} data-testid="ns-tab-layers">Layers</button>} />
            : tabBar('gs-tabs')}
            <button type="button" className="icon-btn" onClick={() => setDockOpen(!dockOpen)} aria-label={dockOpen ? 'Collapse panel' : 'Expand panel'} data-testid="gs-dock-toggle">{dockOpen ? <ChevronDown /> : <ChevronUp />}</button>
            {dockOpen && <button type="button" className="gs-dock-resize" aria-label="Resize tools panel. Drag or use the arrow keys." aria-controls="gs-dock" onPointerDown={startDockResize} onPointerMove={moveDockResize} onPointerUp={endDockResize} onPointerCancel={endDockResize} onLostPointerCapture={endDockResize} onKeyDown={keyDockResize} data-testid="gs-dock-resize" />}
          </div>
          {dockOpen && <div ref={dockRef} id="gs-dock" className="gs-dock" style={dockHeight === null ? undefined : { height: dockHeight }} data-testid="gs-dock">
            {grid ? (netLayers ? <LayersPanel /> : <NetBody />) : body(activeTab)}
          </div>}
        </div>
        {outbar}
        {sheet && <section className="gs-outsheet" aria-label={SHEET_TITLE[sheet]}><div className="gs-sheet-grab" onClick={() => setSheet(null)} />{sheetBody}</section>}
      </>}
      {overlays}
    </div>
    </NetUiCtx.Provider>
  </StudioCtx.Provider>;
}
