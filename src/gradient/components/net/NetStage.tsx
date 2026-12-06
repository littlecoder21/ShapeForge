import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { Eye, EyeOff, Hand, Magnet, Maximize, Minus, MousePointer2, Pause, Play, Plus, Square } from 'lucide-react';
import { clampViewport, fitViewport, nextStop, pinchViewport, screenToCanvas, zoomAt, type V2, type Viewport } from '../../../lib/shape/viewport';
import { previewDurationMs } from '../../engine/animation';
import { cloneNet } from '../../net/normalize';
import { allNodeKeys, moveNodes, nodesInRect } from '../../net/edit';
import { indexOfKey, resolveGrid, type Grid } from '../../net/grid';
import { dragHandle } from '../../net/handles';
import { bendEdge, pickAt, snapPoint, type Hit } from '../../net/pick';
import { resetCells } from '../../net/regions';
import { HANDLE_MODES, HANDLE_MODE_INFO, HANDLE_LABEL, type HandleDir, type NetMesh } from '../../net/types';
import { useStore, type StudioStore } from '../../engine/store';
import { CHECKER } from '../ui';
import LayeredArt from '../LayeredArt';
import { useStudio } from '../studioContext';
import NetOverlay from './NetOverlay';
import { useNetActions } from './netActions';
import { activeNetLayer, useNetUiState, type NetUi } from './netUi';

/* The grid editor: the main preview while the Switch is on. The artwork is the same live DOM composition the normal preview shows (so
 * every other layer, effect and texture is in context); the net, nodes and handles are an SVG overlay on top. Zoom / pan / pinch only
 * change the view transform, never the project. All edits go through the studio store, so undo / redo and autosave just work, and a
 * whole drag is one undo step (store.begin / end). */

const THRESH = 5, LONG_PRESS_MS = 520, DOUBLE_MS = 340;
/* Smooth dragging: a dragged node / handle trails the pointer with an exponential ease (time constant in ms, independent of the frame
 * rate) and glides the last bit onto the release point, so a drag feels like moving something on butter instead of snapping to every
 * pointer sample. The ease only ever shows the drag: where the pointer is let go is where the node ends up, exactly. */
const EASE_MS = 30, EASE_EPS_PX = 0.08, GLIDE_MAX_MS = 420;

type Gesture =
  | { t: 'idle' } | { t: 'locked' }
  | { t: 'pending'; id: number; s: V2; hit: Hit | null; shift: boolean; type: string; timer: number }
  | { t: 'pan'; id: number; s: V2; vp: Viewport }
  | { t: 'pinch'; ids: [number, number]; vp: Viewport; mid: V2; dist: number }
  | { t: 'nodes'; id: number; start: NetMesh; keys: string[]; anchor: string; p0: V2 }
  | { t: 'handle'; id: number; start: NetMesh; key: string; dir: HandleDir }
  | { t: 'bend'; id: number; start: NetMesh; grid: Grid; edge: Extract<Hit, { kind: 'edge' }> }
  | { t: 'marquee'; id: number; s: V2; add: boolean; base: ReadonlySet<string> };

type Drag = Extract<Gesture, { t: 'nodes' | 'handle' | 'bend' }>;
/** Where an eased drag is currently shown: a node delta in % (nodes) or the pointer position in canvas px (handle, bend).
 *  `last` is the last pointer sample (screen px), so the drag can finish its glide after the pointer is gone. */
interface Ease { id: number; x: number; y: number; at: number; last: V2; done: boolean }

/** Where a handle is drawn, in canvas px. */
function handleAt(grid: Grid, net: NetMesh, key: string, dir: HandleDir): V2 | null {
  const at = indexOfKey(net, key); if (!at) return null;
  const i = at.r * grid.nc + at.c, p = grid.P[i], hv = grid.HV[dir][i];
  return { x: p.x + hv.x, y: p.y + hv.y };
}

interface Props { store: StudioStore; ui: NetUi; playing: boolean; onTogglePlay: () => void; onPlaybackComplete: () => void }
interface MenuState { x: number; y: number; hit: Hit | null }
const typing = (t: EventTarget | null) => { const el = t as HTMLElement | null; return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable); };

function NetStage({ store, ui, playing, onTogglePlay, onPlaybackComplete }: Props) {
  const { announce } = useStudio();
  const actions = useNetActions();
  const project = useStore(store, s => s.project);
  const layerId = useStore(store, s => s.layerId);
  const st = useNetUiState(ui, s => s);
  const layer = activeNetLayer(project, layerId);
  const net = layer?.net ?? null;
  const { w, h } = project.canvas;
  const grid = useMemo(() => (net ? resolveGrid(net, project.canvas) : null), [net, project.canvas]);

  const shown = useMemo(() => (st.solo && layer ? { ...project, layers: project.layers.map(l => ({ ...l, visible: l.id === layer.id ? true : false })) } : project), [project, st.solo, layer]);

  const wrapRef = useRef<HTMLDivElement>(null), worldRef = useRef<HTMLDivElement>(null), readRef = useRef<HTMLDivElement>(null);
  const vpRef = useRef<Viewport>({ x: 0, y: 0, zoom: 1 }), sizeRef = useRef({ w: 0, h: 0 }), userMoved = useRef(false);
  const pointers = useRef(new Map<number, V2 & { type: string }>()), gest = useRef<Gesture>({ t: 'idle' }), raf = useRef(0), anim = useRef(0), hoverRaf = useRef(0);
  const space = useRef(false), lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const ease = useRef<Ease | null>(null), glide = useRef<{ d: Drag; raf: number; since: number } | null>(null);
  const [pct, setPct] = useState(100);
  const [hover, setHover] = useState<{ node: string | null; edge: string | null; cell: string | null }>({ node: null, edge: null, cell: null });
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [panning, setPanning] = useState(false);
  const live = useRef({ net, grid, st, frame: project.canvas });
  live.current = { net, grid, st, frame: project.canvas };

  /* ───── playback (same contract as the main preview) ───── */
  const completed = useRef(false);
  const duration = useMemo(() => previewDurationMs(project), [project]);
  useEffect(() => {
    if (!playing || duration === null) return;
    completed.current = false;
    const timer = setTimeout(() => { completed.current = true; onPlaybackComplete(); }, duration + 50);
    return () => clearTimeout(timer);
  }, [playing, duration, onPlaybackComplete]);

  /* ───── viewport ───── */
  const applyView = useCallback((v: Viewport) => {
    const vp = clampViewport(v, sizeRef.current.w, sizeRef.current.h, w, h);
    vpRef.current = vp;
    if (worldRef.current) worldRef.current.style.transform = `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})`;
    wrapRef.current?.style.setProperty('--inv', String(1 / vp.zoom));
    const p = Math.round(vp.zoom * 100); setPct(prev => (prev === p ? prev : p));
  }, [w, h]);
  const animateTo = useCallback((t: Viewport) => {
    cancelAnimationFrame(anim.current);
    const f = { ...vpRef.current }, t0 = performance.now();
    const step = (now: number) => { const k = Math.min(1, (now - t0) / 160), e = 1 - (1 - k) ** 3; applyView({ x: f.x + (t.x - f.x) * e, y: f.y + (t.y - f.y) * e, zoom: f.zoom * (t.zoom / f.zoom) ** e }); if (k < 1) anim.current = requestAnimationFrame(step); };
    anim.current = requestAnimationFrame(step);
  }, [applyView]);
  const fit = useCallback((animate = true) => { userMoved.current = false; const t = fitViewport(sizeRef.current.w, sizeRef.current.h, w, h); animate ? animateTo(t) : applyView(t); }, [animateTo, applyView, w, h]);
  const zoomBy = useCallback((dir: 1 | -1) => { userMoved.current = true; const { w: sw, h: sh } = sizeRef.current, v = vpRef.current; animateTo(zoomAt(v, sw / 2, sh / 2, nextStop(v.zoom, dir))); }, [animateTo]);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    sizeRef.current = { w: el.clientWidth, h: el.clientHeight };
    userMoved.current = false; applyView(fitViewport(el.clientWidth, el.clientHeight, w, h));
    const ro = new ResizeObserver(() => {
      const old = sizeRef.current, nw = el.clientWidth, nh = el.clientHeight;
      if (nw === old.w && nh === old.h) return;
      const v = vpRef.current, c = screenToCanvas(v, old.w / 2, old.h / 2);
      sizeRef.current = { w: nw, h: nh };
      if (!userMoved.current) applyView(fitViewport(nw, nh, w, h)); else applyView({ zoom: v.zoom, x: nw / 2 - c.x * v.zoom, y: nh / 2 - c.y * v.zoom });
    });
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(anim.current); cancelAnimationFrame(raf.current); cancelAnimationFrame(hoverRaf.current); };
  }, [applyView, w, h]);

  useEffect(() => {
    const el = wrapRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault(); userMoved.current = true; cancelAnimationFrame(anim.current);
      const r = el.getBoundingClientRect(), v = vpRef.current;
      if (e.ctrlKey || e.metaKey) applyView(zoomAt(v, e.clientX - r.left, e.clientY - r.top, v.zoom * Math.exp(-e.deltaY * 0.01)));
      else applyView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [applyView]);

  /* ───── helpers ───── */
  const local = (e: { clientX: number; clientY: number }): V2 => { const r = wrapRef.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const setRead = (t: string | null) => { const el = readRef.current; if (!el) return; if (t === null) el.classList.remove('on'); else { el.textContent = t; el.classList.add('on'); } };
  const pick = (s: V2, type: string): Hit | null => {
    const L = live.current; if (!L.net || !L.grid) return null;
    return pickAt(L.net, L.grid, screenToCanvas(vpRef.current, s.x, s.y), vpRef.current.zoom, { touch: type !== 'mouse', selected: L.st.nodes, handles: L.st.showHandles });
  };
  const snapOpts = (alt: boolean) => { const L = live.current; return { grid: L.st.snapGrid && !alt, step: L.st.snapStep, nodes: L.st.snapNodes && !alt, canvas: L.st.snapNodes && !alt, tol: (8 / vpRef.current.zoom / L.frame.w) * 100 }; };

  const selectHit = (hit: Hit | null, shift: boolean) => {
    const cur = ui.get();
    if (!hit) { if (!shift) ui.clearSelection(); return; }
    if (hit.kind === 'node') {
      const next = new Set(shift ? cur.nodes : []);
      if (shift && next.has(hit.key)) next.delete(hit.key); else next.add(hit.key);
      ui.selectNodes(next, next.has(hit.key) ? hit.key : [...next].pop() ?? null);
    } else if (hit.kind === 'handle') {
      if (!cur.nodes.has(hit.key)) ui.selectNodes([hit.key]); else ui.set({ primary: hit.key });
    } else if (hit.kind === 'edge') ui.set({ edge: hit.key, nodes: new Set(), primary: null, cells: new Set() });
    else {
      const next = new Set(shift ? cur.cells : []);
      if (shift && next.has(hit.key)) next.delete(hit.key); else next.add(hit.key);
      ui.set({ cells: next, nodes: new Set(), primary: null, edge: null });
    }
  };

  const shiftHeld = useRef(false), altHeld = useRef(false);
  const layerIdOf = () => { const s = store.getState(); return activeNetLayer(s.project, s.layerId)?.id ?? ''; };

  const beginGesture = (g: Extract<Gesture, { t: 'pending' }>) => {
    const L = live.current, hit = g.hit; if (!L.net || !L.grid) return false;
    const vp = vpRef.current, p = screenToCanvas(vp, g.s.x, g.s.y);
    if (hit?.kind === 'handle') {
      const n = L.net.nodes[hit.key];
      if (n.locked) { announce('That node is locked'); gest.current = { t: 'locked' }; return true; }
      if (!L.st.nodes.has(hit.key)) ui.selectNodes([hit.key]); else ui.set({ primary: hit.key });
      const from = handleAt(L.grid, L.net, hit.key, hit.dir) ?? p;   // the handle glides from where it is to the pointer, with no jump
      ease.current = { id: g.id, x: from.x, y: from.y, at: 0, last: g.s, done: false };
      store.begin(); gest.current = { t: 'handle', id: g.id, start: L.net, key: hit.key, dir: hit.dir }; return true;
    }
    if (hit?.kind === 'node') {
      if (L.net.nodes[hit.key].locked) { selectHit(hit, g.shift); announce('That node is locked — unlock it to move it'); gest.current = { t: 'locked' }; return true; }
      let keys = [...L.st.nodes];
      if (!L.st.nodes.has(hit.key)) { ui.selectNodes(g.shift ? [...L.st.nodes, hit.key] : [hit.key], hit.key); keys = g.shift ? [...keys, hit.key] : [hit.key]; } else ui.set({ primary: hit.key });
      ease.current = { id: g.id, x: 0, y: 0, at: 0, last: g.s, done: false };
      store.begin(); gest.current = { t: 'nodes', id: g.id, start: L.net, keys, anchor: hit.key, p0: p }; return true;
    }
    if (hit?.kind === 'edge' && L.st.tool === 'select') {
      if (L.net.surface.mode === 'straight') { announce('Edges are straight — set the surface to Curved in the Mesh tab to bend them'); gest.current = { t: 'locked' }; return true; }
      ui.set({ edge: hit.key, nodes: new Set(), primary: null, cells: new Set() });
      ease.current = { id: g.id, x: hit.at.x, y: hit.at.y, at: 0, last: g.s, done: false };
      store.begin(); gest.current = { t: 'bend', id: g.id, start: L.net, grid: L.grid, edge: hit }; return true;
    }
    // empty space / cell: a selection box with the mouse (or when Box is on); one finger pans on touch
    if (L.st.tool === 'select' && (g.type === 'mouse' || L.st.box)) { gest.current = { t: 'marquee', id: g.id, s: g.s, add: g.shift, base: g.shift ? L.st.nodes : new Set() }; return true; }
    gest.current = { t: 'pan', id: g.id, s: g.s, vp: { ...vp } }; userMoved.current = true; setPanning(true);
    return true;
  };

  /** Shows the drag at the pointer: at once, or (smooth dragging) one step of the ease towards it. True once it has arrived. */
  const applyDrag = (d: Drag, cur: V2, instant: boolean): boolean => {
    const L = live.current, f = L.frame, pc = screenToCanvas(vpRef.current, cur.x, cur.y);
    let tx: number, ty: number, a0 = { x: 0, y: 0 }, guide: { x: number | null; y: number | null } | null = null;
    if (d.t === 'nodes') {
      // where the anchor node is heading, in % of the canvas: the pointer's move, locked to an axis with Shift, then snapped
      a0 = d.start.nodes[d.anchor];
      let dx = ((pc.x - d.p0.x) / f.w) * 100, dy = ((pc.y - d.p0.y) / f.h) * 100;
      if (shiftHeld.current) { if (Math.abs(dx) * f.w > Math.abs(dy) * f.h) dy = 0; else dx = 0; }
      const snapped = snapPoint(d.start, new Set(d.keys), { x: a0.x + dx, y: a0.y + dy }, snapOpts(altHeld.current));
      guide = { x: snapped.guideX, y: snapped.guideY };
      tx = snapped.x - a0.x; ty = snapped.y - a0.y;
    } else { tx = pc.x; ty = pc.y; }

    const now = performance.now();
    if (!ease.current || ease.current.id !== d.id) ease.current = { id: d.id, x: tx, y: ty, at: 0, last: cur, done: false };
    const e = ease.current;
    e.last = { x: cur.x, y: cur.y };
    // an eased frame moves a share of the way that depends on the time since the last one (a first frame counts as 1/60 s)
    const dt = e.at ? Math.min(64, Math.max(1, now - e.at)) : 16.7;
    const k = instant || !L.st.smoothDrag ? 1 : 1 - Math.exp(-dt / EASE_MS);
    e.x += (tx - e.x) * k; e.y += (ty - e.y) * k; e.at = now;
    const eps = EASE_EPS_PX / vpRef.current.zoom, epsX = d.t === 'nodes' ? (eps / f.w) * 100 : eps, epsY = d.t === 'nodes' ? (eps / f.h) * 100 : eps;
    e.done = !(Math.abs(tx - e.x) > epsX || Math.abs(ty - e.y) > epsY);   // written so that a non-number can never keep the loop running
    if (e.done) { e.x = tx; e.y = ty; e.at = 0; }   // arrived: exactly on the target, not within a hair of it

    if (guide) { const gx = guide.x, gy = guide.y; setGuides(prev => (prev.x === gx && prev.y === gy ? prev : { x: gx, y: gy })); }
    const id = layerIdOf();
    if (d.t === 'nodes') {
      const next = moveNodes(d.start, d.keys, e.x, e.y);
      store.updateLayer(id, { net: next });
      const moved = next.nodes[d.anchor];
      setRead(`X ${moved.x.toFixed(2)}%   Y ${moved.y.toFixed(2)}%${d.keys.length > 1 ? `   ·   ${d.keys.length} nodes` : ''}`);
    } else if (d.t === 'handle') {
      const next = dragHandle(d.start, f, d.key, d.dir, { x: e.x, y: e.y });
      store.updateLayer(id, { net: next });
      const n = next.nodes[d.key], v = n.h[d.dir];
      setRead(`${HANDLE_LABEL[d.dir]} handle   ${v.x.toFixed(2)}%  ${v.y.toFixed(2)}%${n.mode === 'auto' ? '' : `   ·   ${HANDLE_MODE_INFO[n.mode].label}`}`);
    } else {
      store.updateLayer(id, { net: bendEdge(d.start, f, d.grid, d.edge, d.edge.t, d.edge.at, { x: e.x, y: e.y }) });
      setRead('Bending edge');
    }
    return e.done;
  };

  /** The end of a drag: one undo step for the whole thing. */
  const endDrag = () => {
    store.end(); setRead(null); ease.current = null;
    setGuides(prev => (prev.x === null && prev.y === null ? prev : { x: null, y: null }));
  };
  /** After the pointer is released the drag finishes its ease onto the release point (a few frames), then it is committed. */
  const glideOut = (d: Drag) => {
    const e = ease.current;
    if (!e || e.id !== d.id || e.done) { endDrag(); return; }
    const step = () => {
      const gl = glide.current; if (!gl) return;
      gl.raf = 0;
      if (applyDrag(gl.d, e.last, performance.now() - gl.since > GLIDE_MAX_MS)) { glide.current = null; endDrag(); return; }
      gl.raf = requestAnimationFrame(step);
    };
    glide.current = { d, raf: requestAnimationFrame(step), since: performance.now() };
  };
  /** Ends a running glide at once, on the release point (anything else the person does next must see the finished drag). */
  const landGlide = () => {
    const gl = glide.current; if (!gl) return;
    cancelAnimationFrame(gl.raf); glide.current = null;
    if (ease.current) applyDrag(gl.d, ease.current.last, true);
    endDrag();
  };
  const landRef = useRef(landGlide); landRef.current = landGlide;
  useEffect(() => {
    const land = () => { if (glide.current) landRef.current(); };
    window.addEventListener('pointerdown', land, true); window.addEventListener('keydown', land, true);
    return () => { window.removeEventListener('pointerdown', land, true); window.removeEventListener('keydown', land, true); land(); };
  }, []);

  const frame = () => {
    raf.current = 0;
    const g = gest.current;
    if (g.t === 'pinch') {
      const a = pointers.current.get(g.ids[0]), b = pointers.current.get(g.ids[1]); if (!a || !b) return;
      applyView(pinchViewport(g.vp, g.mid, g.dist, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, Math.hypot(a.x - b.x, a.y - b.y))); return;
    }
    if (g.t === 'idle' || g.t === 'locked') return;
    const cur = pointers.current.get(g.id); if (!cur) return;
    if (g.t === 'pending') {
      if (Math.hypot(cur.x - g.s.x, cur.y - g.s.y) < THRESH) return;
      window.clearTimeout(g.timer);
      if (!beginGesture(g)) return;
    }
    const now = gest.current;
    if (now.t === 'pan') { applyView({ ...now.vp, x: now.vp.x + cur.x - now.s.x, y: now.vp.y + cur.y - now.s.y }); return; }
    if (now.t === 'marquee') { setMarquee({ x0: now.s.x, y0: now.s.y, x1: cur.x, y1: cur.y }); return; }
    if (now.t === 'nodes' || now.t === 'handle' || now.t === 'bend') { if (!applyDrag(now, cur, false)) schedule(); }
  };
  const schedule = () => { if (!raf.current) raf.current = requestAnimationFrame(frame); };

  const openMenu = (s: V2, hit: Hit | null) => {
    const r = wrapRef.current!.getBoundingClientRect();
    if (hit?.kind === 'node' && !live.current.st.nodes.has(hit.key)) ui.selectNodes([hit.key]);
    if (hit?.kind === 'cell') ui.set({ cells: new Set([hit.key]), nodes: new Set(), primary: null, edge: null });
    if (hit?.kind === 'edge') ui.set({ edge: hit.key, nodes: new Set(), primary: null, cells: new Set() });
    setMenu({ x: Math.min(s.x, r.width - 214), y: Math.min(s.y, r.height - 20), hit });
  };

  const onDown = (e: RPointerEvent) => {
    if ((e.target as HTMLElement).closest('.ns-ui')) return;
    setMenu(null);
    if (e.pointerType === 'mouse' && e.button === 2) { openMenu(local(e), pick(local(e), 'mouse')); return; }
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    try { wrapRef.current!.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    const s = local(e); pointers.current.set(e.pointerId, { ...s, type: e.pointerType });
    shiftHeld.current = e.shiftKey; altHeld.current = e.altKey;
    cancelAnimationFrame(anim.current);
    if (pointers.current.size >= 2) {
      window.clearTimeout((gest.current as { timer?: number }).timer ?? 0);
      const ids = [...pointers.current.keys()].slice(0, 2) as [number, number];
      const cg = gest.current;
      if (cg.t === 'nodes' || cg.t === 'handle' || cg.t === 'bend') { store.updateLayer(layerIdOf(), { net: cg.start }); store.end(); }
      const a = pointers.current.get(ids[0])!, b = pointers.current.get(ids[1])!;
      gest.current = { t: 'pinch', ids, vp: { ...vpRef.current }, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
      userMoved.current = true; setMarquee(null); return;
    }
    if (e.button === 1 || live.current.st.tool === 'hand' || space.current) { gest.current = { t: 'pan', id: e.pointerId, s, vp: { ...vpRef.current } }; userMoved.current = true; setPanning(true); return; }
    const hit = pick(s, e.pointerType);
    const timer = e.pointerType === 'mouse' ? 0 : window.setTimeout(() => {
      const cg = gest.current;
      if (cg.t === 'pending' && cg.id === e.pointerId) { gest.current = { t: 'locked' }; openMenu(s, hit); }
    }, LONG_PRESS_MS);
    gest.current = { t: 'pending', id: e.pointerId, s, hit, shift: e.shiftKey, type: e.pointerType, timer };
  };

  const onMove = (e: RPointerEvent) => {
    shiftHeld.current = e.shiftKey; altHeld.current = e.altKey;
    const k = pointers.current.get(e.pointerId);
    if (!k) {
      if (e.pointerType !== 'mouse' || gest.current.t !== 'idle' || menu) return;
      const s = local(e);
      cancelAnimationFrame(hoverRaf.current);
      hoverRaf.current = requestAnimationFrame(() => {
        const hit = pick(s, 'mouse'), el = wrapRef.current; if (!el) return;
        const next = { node: hit?.kind === 'node' ? hit.key : null, edge: hit?.kind === 'edge' ? hit.key : null, cell: hit?.kind === 'cell' ? hit.key : null };
        setHover(p => (p.node === next.node && p.edge === next.edge && p.cell === next.cell ? p : next));
        el.style.cursor = space.current || live.current.st.tool === 'hand' ? 'grab' : hit?.kind === 'handle' || hit?.kind === 'node' ? 'grab' : hit?.kind === 'edge' ? 'crosshair' : '';
      });
      return;
    }
    const s = local(e); k.x = s.x; k.y = s.y; schedule();
  };

  const finish = (e: RPointerEvent, cancelled: boolean) => {
    const k = pointers.current.get(e.pointerId); if (!k) return;
    const at = local(e); if (!cancelled) { k.x = at.x; k.y = at.y; }
    cancelAnimationFrame(raf.current); raf.current = 0; if (!cancelled) frame();
    cancelAnimationFrame(raf.current); raf.current = 0;   // an eased drag asks for one more step; the glide below finishes it
    const g = gest.current; pointers.current.delete(e.pointerId);
    if (g.t === 'pending' && g.id === e.pointerId) {
      window.clearTimeout(g.timer);
      gest.current = { t: 'idle' };
      if (!cancelled) {
        selectHit(g.hit, g.shift);
        const now = performance.now(), prev = lastTap.current;
        lastTap.current = { t: now, x: g.s.x, y: g.s.y };
        if (prev && now - prev.t < DOUBLE_MS && Math.hypot(prev.x - g.s.x, prev.y - g.s.y) < 24) { lastTap.current = null; onDouble(g.hit); }
      }
    } else if (g.t === 'pinch') gest.current = pointers.current.size ? { t: 'locked' } : { t: 'idle' };
    else if ((g.t === 'nodes' || g.t === 'handle' || g.t === 'bend') && g.id === e.pointerId) {
      gest.current = { t: 'idle' };
      if (cancelled) { store.updateLayer(layerIdOf(), { net: g.start }); endDrag(); } else glideOut(g);
    } else if (g.t === 'marquee' && g.id === e.pointerId) {
      setMarquee(null);
      const L = live.current;
      if (!cancelled && L.net) {
        const a = screenToCanvas(vpRef.current, g.s.x, g.s.y), b = screenToCanvas(vpRef.current, at.x, at.y);
        const keys = nodesInRect(L.net, (a.x / L.frame.w) * 100, (a.y / L.frame.h) * 100, (b.x / L.frame.w) * 100, (b.y / L.frame.h) * 100);
        ui.selectNodes(new Set([...g.base, ...keys]));
      }
      gest.current = { t: 'idle' };
    } else if (g.t === 'pan' && g.id === e.pointerId) { gest.current = { t: 'idle' }; setPanning(false); }
    if (!pointers.current.size) { gest.current = { t: 'idle' }; setPanning(false); }
  };

  /** double click / tap: an edge gets a new line at that spot, a node opens its inspector */
  const onDouble = (hit: Hit | null) => {
    if (!hit) return;
    if (hit.kind === 'edge') actions.insertLine(hit.axis === 'h' ? 'col' : 'row', hit.axis === 'h' ? hit.c : hit.r, hit.t);
    else if (hit.kind === 'node') ui.set({ tab: 'node' });
    else if (hit.kind === 'cell') ui.set({ tab: 'regions' });
  };

  /* ───── keyboard ───── */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      shiftHeld.current = e.shiftKey; altHeld.current = e.altKey;
      if (k === ' ') { if ((e.target as HTMLElement | null)?.closest?.('button, a, [role="switch"], [role="radio"], [role="tab"]')) return; if (!space.current) { space.current = true; if (wrapRef.current) wrapRef.current.style.cursor = 'grab'; } e.preventDefault(); return; }
      if (mod && k === 'a') { e.preventDefault(); actions.selectAll(); return; }
      if (mod && k === 'c') { e.preventDefault(); actions.copySettings(); return; }
      if (mod && k === 'v') { e.preventDefault(); actions.pasteSettings(); return; }
      if (mod) return;
      const step = e.altKey ? 0.01 : e.shiftKey ? 1 : 0.1;
      if (k === 'arrowleft') { e.preventDefault(); actions.nudge(-step, 0); }
      else if (k === 'arrowright') { e.preventDefault(); actions.nudge(step, 0); }
      else if (k === 'arrowup') { e.preventDefault(); actions.nudge(0, -step); }
      else if (k === 'arrowdown') { e.preventDefault(); actions.nudge(0, step); }
      else if (k === 'escape') { if (menu) setMenu(null); else ui.clearSelection(); }
      else if (k === 'delete' || k === 'backspace') { e.preventDefault(); actions.deleteSelectedLine(); }
      else if (k === 'l') { const n = live.current.net, key = ui.get().primary; actions.setLocked(!(n && key && n.nodes[key]?.locked)); }
      else if (k === 'x') { if (e.shiftKey) actions.showAllNodes(); else actions.setHidden(true); }
      else if (k === 'v') ui.set({ tool: 'select' });
      else if (k === 'h') ui.set({ tool: 'hand' });
      else if (k === 'o') ui.set(s => ({ showNet: !s.showNet }));
      else if (k === '0') fit(true);
      else if (k === '+' || k === '=') zoomBy(1);
      else if (k === '-' || k === '_') zoomBy(-1);
      else if (k.length === 1 && k >= '1' && k <= '4') actions.setMode(HANDLE_MODES[Number(k) - 1]);
      else if (k === 'tab') {
        const n = live.current.net; if (!n) return;
        e.preventDefault();
        const all = allNodeKeys(n), i = all.indexOf(ui.get().primary ?? ''), next = all[(i + (e.shiftKey ? -1 : 1) + all.length) % all.length];
        ui.selectNodes([next]);
      }
    };
    const onUp = (e: KeyboardEvent) => { if (e.key === ' ') { space.current = false; if (wrapRef.current) wrapRef.current.style.cursor = ''; } shiftHeld.current = e.shiftKey; altHeld.current = e.altKey; };
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onUp);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onUp); };
  }, [actions, ui, fit, zoomBy, menu]);

  /* ───── context menu ───── */
  const M = (label: string, run: () => void, o: { hint?: string; danger?: boolean; off?: boolean } = {}) =>
    <button type="button" key={label} className={`ns-mi${o.danger ? ' danger' : ''}`} disabled={o.off} onClick={() => { setMenu(null); run(); }}><span>{label}</span>{o.hint && <kbd>{o.hint}</kbd>}</button>;
  const menuItems = (m: MenuState): ReactNode[] => {
    const n = net; if (!n) return [];
    const hit = m.hit, out: ReactNode[] = [];
    const head = (t: string) => out.push(<div key={`h-${t}`} className="ns-mh">{t}</div>);
    if (hit?.kind === 'node') {
      const a = indexOfKey(n, hit.key); if (!a) return out;
      const node = n.nodes[hit.key], multi = st.nodes.size > 1;
      head(multi ? `${st.nodes.size} nodes` : `Node ${a.r + 1}·${a.c + 1}`);
      out.push(M('Select row', () => actions.selectRow(a.r)), M('Select column', () => actions.selectCol(a.c)));
      head('Handles');
      HANDLE_MODES.forEach((mode, i) => out.push(M(HANDLE_MODE_INFO[mode].label, () => actions.setMode(mode), { hint: String(i + 1) })));
      out.push(M('Reset to smooth', () => actions.resetHandlesOfSelection()), M('Retract handles', () => actions.retractSelection()));
      head('Node');
      out.push(M(node.locked ? 'Unlock' : 'Lock', () => actions.setLocked(!node.locked), { hint: 'L' }), M('Hide controls', () => actions.setHidden(true), { hint: 'X' }),
        M('Copy settings', () => actions.copySettings(), { hint: 'Ctrl C' }), M('Paste settings', () => actions.pasteSettings(), { hint: 'Ctrl V', off: !st.clip }));
      head('Grid lines');
      out.push(M('Insert row above', () => a.r > 0 && actions.insertLine('row', a.r - 1), { off: a.r === 0 }), M('Insert row below', () => a.r < n.rows.length - 1 && actions.insertLine('row', a.r), { off: a.r === n.rows.length - 1 }),
        M('Insert column left', () => a.c > 0 && actions.insertLine('col', a.c - 1), { off: a.c === 0 }), M('Insert column right', () => a.c < n.cols.length - 1 && actions.insertLine('col', a.c), { off: a.c === n.cols.length - 1 }),
        M('Delete row', () => actions.deleteLine('row', a.r), { danger: true }), M('Delete column', () => actions.deleteLine('col', a.c), { danger: true }));
    } else if (hit?.kind === 'edge') {
      const col = hit.axis === 'h';
      head(col ? 'Row line segment' : 'Column line segment');
      out.push(M(col ? 'Insert column here' : 'Insert row here', () => actions.insertLine(col ? 'col' : 'row', col ? hit.c : hit.r, hit.t)));
      const linear = n.edges?.[hit.key]?.mode === 'linear';
      out.push(M(linear ? 'Make curved' : 'Make straight', () => actions.editor.edit(m2 => { const c = cloneNet(m2); c.edges = { ...(c.edges ?? {}) }; if (linear) delete c.edges[hit.key]; else c.edges[hit.key] = { mode: 'linear' }; if (!Object.keys(c.edges).length) delete c.edges; return c; })));
      out.push(M(col ? `Delete row ${hit.r + 1}` : `Delete column ${hit.c + 1}`, () => actions.deleteLine(col ? 'row' : 'col', col ? hit.r : hit.c), { danger: true }));
    } else if (hit?.kind === 'cell') {
      head(`Cell ${hit.i + 1}·${hit.j + 1}`);
      out.push(M('Subdivide cell', () => actions.subdivideCellAt(hit.i, hit.j)), M('Create region from cell', () => actions.createRegionFromSelection()),
        M('Reset cell adjustments', () => actions.editor.edit(m2 => resetCells(m2, [hit.key]))));
    } else {
      head('Grid');
      out.push(M('Select all nodes', () => actions.selectAll(), { hint: 'Ctrl A' }), M('Invert selection', () => actions.invertSelection()), M('Select border', () => actions.selectBorder()),
        M('Show hidden nodes', () => actions.showAllNodes(), { hint: '⇧X' }), M('Subdivide whole grid', () => actions.subdivide()), M('Fit view', () => fit(true), { hint: '0' }));
    }
    return out;
  };

  /* ───── render ───── */
  const hasSel = st.nodes.size > 0;
  const anchorRow = (() => { if (!net || !st.primary) return null; return indexOfKey(net, st.primary); })();
  const addLine = (axis: 'row' | 'col') => {
    if (!net) return;
    const a = anchorRow, count = axis === 'row' ? net.rows.length : net.cols.length;
    const at = a ? (axis === 'row' ? a.r : a.c) : Math.floor((count - 2) / 2);
    actions.insertLine(axis, Math.min(at, count - 2));
  };
  const toolBtn = (on: boolean, label: string, onClick: () => void, icon: ReactNode, testId: string, text?: string) =>
    <button type="button" className={`ns-tb${on ? ' on' : ''}`} onClick={onClick} aria-pressed={on} aria-label={label} title={label} data-testid={testId}>{icon}{text && <span>{text}</span>}</button>;

  return <div className={`gs-stage ns-stage${panning ? ' panning' : ''}`} ref={wrapRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={e => finish(e, false)} onPointerCancel={e => finish(e, true)} onContextMenu={e => e.preventDefault()} data-testid="ns-stage" data-grid-editor="on">
    <div className="gs-world" ref={worldRef} style={{ width: w, height: h } as CSSProperties}>
      <div className="gs-checker" style={{ background: CHECKER }} />
      <LayeredArt project={shown} rootClass="gs-art" playing={playing} testId="gs-art" />
      {net && <NetOverlay net={net} frame={project.canvas} nodes={st.nodes} primary={st.primary} cells={st.cells} edge={st.edge} region={st.region}
        hoverCell={hover.cell} hoverEdge={hover.edge} hoverNode={hover.node} showNet={st.showNet} showHandles={st.showHandles} showCells={st.showCells} showRegions={st.showRegions}
        guideX={guides.x} guideY={guides.y} />}
    </div>
    {marquee && <div className="ns-marquee" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }} />}
    <div className="gs-readout" ref={readRef} />

    {net && <div className="ns-toolbar ns-ui" role="toolbar" aria-label="Grid editor tools" data-testid="ns-toolbar">
      <div className="ns-group">
        {toolBtn(st.tool === 'select', 'Select and move (V)', () => ui.set({ tool: 'select' }), <MousePointer2 />, 'ns-tool-select')}
        {toolBtn(st.tool === 'hand', 'Pan (H or hold Space)', () => ui.set({ tool: 'hand' }), <Hand />, 'ns-tool-hand')}
        {toolBtn(st.box, 'Box select with one finger (touch)', () => ui.set(s => ({ box: !s.box })), <Square strokeDasharray="3 2" />, 'ns-tool-box')}
      </div>
      <div className="ns-group">
        <button type="button" className="ns-tb txt" onClick={() => addLine('row')} title="Insert a row after the selected node" data-testid="ns-add-row"><Plus />Row</button>
        <button type="button" className="ns-tb txt" onClick={() => addLine('col')} title="Insert a column after the selected node" data-testid="ns-add-col"><Plus />Col</button>
      </div>
      <div className="ns-group">
        {toolBtn(st.showNet, 'Show the net (O)', () => ui.set(s => ({ showNet: !s.showNet })), st.showNet ? <Eye /> : <EyeOff />, 'ns-toggle-net')}
        <button type="button" className={`ns-tb txt${st.showHandles !== 'none' ? ' on' : ''}`} onClick={() => ui.set(s => ({ showHandles: s.showHandles === 'selected' ? 'all' : s.showHandles === 'all' ? 'none' : 'selected' }))} title="Handles: selected nodes → all nodes → hidden" data-testid="ns-toggle-handles">Handles: {st.showHandles === 'selected' ? 'selected' : st.showHandles === 'all' ? 'all' : 'off'}</button>
        {toolBtn(st.snapNodes, 'Snap to other nodes and canvas guides (hold Alt to bypass)', () => ui.set(s => ({ snapNodes: !s.snapNodes })), <Magnet />, 'ns-toggle-snap')}
        <button type="button" className={`ns-tb txt${st.snapGrid ? ' on' : ''}`} onClick={() => ui.set(s => ({ snapGrid: !s.snapGrid }))} title={`Snap to a ${st.snapStep}% grid`} data-testid="ns-toggle-snapgrid">Grid {st.snapStep}%</button>
        <button type="button" className={`ns-tb txt${st.solo ? ' on' : ''}`} onClick={() => ui.set(s => ({ solo: !s.solo }))} title="Show only the grid mesh layer" data-testid="ns-toggle-solo">Solo</button>
      </div>
    </div>}

    {!net && <div className="ns-empty ns-ui" data-testid="ns-empty">
      <h3>Grid mesh editor</h3>
      <p>Build advanced gradients on a connected net of nodes with Bézier handles. Start from a preset, a blank net, or convert what you have — your current layers stay untouched.</p>
      <div className="ns-empty-actions">
        <button type="button" className="btn primary" onClick={() => actions.ensureLayer()} data-testid="ns-start-preset">Start with “Smooth Aurora”</button>
        <button type="button" className="btn" onClick={() => actions.newBlank()} data-testid="ns-start-blank">Blank 4 × 4 net</button>
        <button type="button" className="btn" onClick={() => { actions.ensureLayer(); ui.set({ tab: 'presets' }); }}>Browse presets</button>
      </div>
    </div>}

    {net && !hasSel && !st.cells.size && !st.edge && <div className="ns-hint" aria-hidden>Click a node · drag to move · drag an edge to bend it · double-click an edge to add a line · right-click for more</div>}

    <div className="gs-hud ns-ui" onPointerDown={e => e.stopPropagation()}>
      <div className="zoom-hud" role="group" aria-label="Zoom">
        <button type="button" onClick={() => zoomBy(-1)} aria-label="Zoom out" data-testid="ns-zoom-out"><Minus /></button>
        <button type="button" className="pct" onClick={() => { userMoved.current = true; const { w: sw, h: sh } = sizeRef.current; animateTo(zoomAt(vpRef.current, sw / 2, sh / 2, 1)); }} aria-label="Reset zoom to 100%" data-testid="ns-zoom-pct">{pct}%</button>
        <button type="button" onClick={() => zoomBy(1)} aria-label="Zoom in" data-testid="ns-zoom-in"><Plus /></button>
        <button type="button" className="fit" onClick={() => fit(true)} aria-label="Fit to screen" data-testid="ns-zoom-fit"><Maximize /><span>Fit</span></button>
      </div>
      <button type="button" className={`gs-play-btn ${playing ? 'on' : ''}`} onClick={onTogglePlay} aria-pressed={playing} aria-label={playing ? 'Pause animation preview' : 'Play animation preview'} data-testid="ns-play">{playing ? <Pause /> : <Play />}</button>
    </div>

    {menu && <div className="ns-menu ns-ui" style={{ left: menu.x, top: menu.y }} role="menu" data-testid="ns-menu" onPointerDown={e => e.stopPropagation()}>{menuItems(menu)}</div>}
  </div>;
}

export default memo(NetStage);
