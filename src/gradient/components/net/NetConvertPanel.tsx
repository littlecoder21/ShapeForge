import { useEffect, useMemo, useRef, useState } from 'react';
import { Section, Seg, Switch } from '../../../shared/controls';
import type { GradientLayer, GradientProject } from '../../engine/model';
import { renderProject } from '../../engine/raster';
import { useStore } from '../../engine/store';
import { usesNet } from '../../net/bridge';
import { matchLabel, netError, netFromRaster, suggestGrid, type Raster } from '../../net/convert';
import type { NetMesh } from '../../net/types';
import { Empty } from '../ui';
import { useStudio } from '../studioContext';
import { Btn, Num, Pick, Row, useNetPanel } from './netHooks';
import { NetThumb } from './NetThumb';

/* Convert tab: turns a Freeform mesh layer, any layer, the whole artwork or an uploaded image into an editable grid mesh. The source is
 * never modified — the result is a new layer, and the source is only hidden when you ask for that. */

const MAX_EDGE = 192;

const rasterOf = (c: HTMLCanvasElement): Raster => ({ w: c.width, h: c.height, data: c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data });
const sourceRaster = (project: GradientProject, only: GradientLayer | null): Raster => {
  const scale = MAX_EDGE / Math.max(project.canvas.w, project.canvas.h);
  return rasterOf(renderProject(only ? { ...project, layers: [{ ...only, visible: true }] } : project, scale).canvas);
};

interface Picture { name: string; src: CanvasImageSource; w: number; h: number; close: () => void }
async function loadPicture(file: File): Promise<Picture> {
  try {
    const bmp = await createImageBitmap(file);
    return { name: file.name, src: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
  } catch {
    const url = URL.createObjectURL(file);
    const img = new Image();
    await new Promise<void>((ok, fail) => { img.onload = () => ok(); img.onerror = () => fail(new Error('This file could not be read as an image')); img.src = url; });
    return { name: file.name, src: img, w: img.naturalWidth || 1, h: img.naturalHeight || 1, close: () => URL.revokeObjectURL(url) };
  }
}
function pictureRaster(p: Picture, canvas: { w: number; h: number }, fit: 'cover' | 'stretch'): Raster {
  const k = MAX_EDGE / Math.max(canvas.w, canvas.h), w = Math.max(8, Math.round(canvas.w * k)), h = Math.max(8, Math.round(canvas.h * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  if (fit === 'stretch') ctx.drawImage(p.src, 0, 0, w, h);
  else { const s = Math.max(w / p.w, h / p.h), dw = p.w * s, dh = p.h * s; ctx.drawImage(p.src, (w - dw) / 2, (h - dh) / 2, dw, dh); }
  return rasterOf(c);
}

function RasterView({ raster }: { raster: Raster | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !raster) return;
    el.width = raster.w; el.height = raster.h;
    el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(raster.data as ArrayLike<number> as number[]), raster.w, raster.h), 0, 0);
  }, [raster]);
  return <canvas ref={ref} className="ns-thumb" aria-hidden="true" />;
}

const kindLabel = (l: GradientLayer) => (usesNet(l) ? 'Grid mesh' : l.type === 'mesh' ? 'Freeform mesh' : l.type[0].toUpperCase() + l.type.slice(1));

export default function NetConvertPanel() {
  const { store, announce } = useStudio();
  const { actions, ui, frame } = useNetPanel();
  const project = useStore(store, s => s.project);
  const layers = project.layers;

  /** layers first, Freeform meshes at the top because that is the common case */
  const ordered = useMemo(() => [...layers].sort((a, b) => Number(b.type === 'mesh' && !usesNet(b)) - Number(a.type === 'mesh' && !usesNet(a))), [layers]);
  const [source, setSource] = useState<string>(() => {
    const free = store.getState().project.layers.find(l => l.type === 'mesh' && !usesNet(l) && l.visible);
    const other = store.getState().project.layers.find(l => !usesNet(l) && l.visible);
    return free ? `layer:${free.id}` : other ? `layer:${other.id}` : 'art';
  });
  const [picture, setPicture] = useState<Picture | null>(null);
  const [fit, setFit] = useState<'cover' | 'stretch'>('cover');
  const [rows, setRows] = useState(5), [cols, setCols] = useState(6), [adaptive, setAdaptive] = useState(0.6), [refine, setRefine] = useState(3), [margin, setMargin] = useState(0);
  const [hide, setHide] = useState(true);
  const [raster, setRaster] = useState<Raster | null>(null);
  const [result, setResult] = useState<{ net: NetMesh; mae: number; psnr: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [stamp, setStamp] = useState(0);

  const layer = source.startsWith('layer:') ? layers.find(l => l.id === source.slice(6)) ?? null : null;
  const useImage = source === 'image';

  // capture the source (again whenever the source, the fit or an explicit refresh changes — not on every edit of the artwork)
  useEffect(() => {
    setProblem('');
    try {
      let r: Raster | null = null;
      if (useImage) r = picture ? pictureRaster(picture, frame, fit) : null;
      else r = sourceRaster(store.getState().project, layer);
      setRaster(r);
      if (r) { const g = suggestGrid(r); setRows(g.rows); setCols(g.cols); }
    } catch (error) { setRaster(null); setProblem(error instanceof Error ? error.message : 'The source could not be read'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, picture, fit, stamp, layer?.id, frame.w, frame.h]);

  useEffect(() => () => picture?.close(), [picture]);

  // convert (debounced: moving a slider should not freeze the panel)
  useEffect(() => {
    if (!raster) { setResult(null); return; }
    setBusy(true);
    const t = window.setTimeout(() => {
      try {
        const net = netFromRaster(raster, { rows, cols, adaptive, refine, margin, seed: 1, name: 'Converted mesh' });
        setResult({ net, ...netError(net, raster) });
      } catch (error) { setResult(null); setProblem(error instanceof Error ? error.message : 'Conversion failed'); }
      setBusy(false);
    }, 220);
    return () => window.clearTimeout(t);
  }, [raster, rows, cols, adaptive, refine, margin]);

  const sourceName = useImage ? picture?.name ?? 'image' : layer ? layer.name : 'artwork';
  const hidden = (): string[] => (!hide ? [] : layer ? [layer.id] : useImage ? [] : layers.filter(l => l.visible).map(l => l.id));
  const add = () => {
    if (!result) return;
    const ids = hidden();
    const name = `Grid · ${sourceName}`.slice(0, 60);
    actions.addNetLayer({ ...result.net, name }, name, { hide: ids, above: layer?.id });
    ui.set({ tab: 'mesh' });
    announce(`Converted to a ${rows} × ${cols} grid mesh — ${ids.length ? 'the original is hidden, not deleted' : 'the original is untouched'}`);
  };
  const pick = async (file: File | undefined) => {
    if (!file) return;
    try { const p = await loadPicture(file); setPicture(old => { old?.close(); return p; }); setSource('image'); setProblem(''); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'This file could not be read as an image'); }
  };

  const options = [
    { id: 'art', label: 'Current artwork (all visible layers)' },
    ...ordered.map(l => ({ id: `layer:${l.id}`, label: `${kindLabel(l)} — ${l.name}` })),
    { id: 'image', label: picture ? `Image — ${picture.name}` : 'Image file…' },
  ];

  return <>
    <Section title="Source" hint="never modified">
      <Pick label="Convert" value={source} options={options} onChange={setSource} testId="ns-convert-source" />
      <Row>
        <label className="btn ns-file" title="Choose a picture to turn into a grid mesh">
          Choose image…
          <input type="file" accept="image/*" onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} data-testid="ns-convert-file" />
        </label>
        <Btn onClick={() => setStamp(s => s + 1)} disabled={useImage} title="Capture the artwork again (after you changed it)" testId="ns-convert-refresh">Capture again</Btn>
      </Row>
      {useImage && <Seg label="Fit to canvas" value={fit} options={[{ id: 'cover', label: 'Fill (crop)' }, { id: 'stretch', label: 'Stretch' }]} onChange={setFit} testId="ns-convert-fit" />}
      {useImage && !picture && <Empty>Choose an image. It is only used to read colours — it is not stored in the project.</Empty>}
      {problem && <p className="hint ns-warn" role="alert">{problem}</p>}
      <div className="ns-compare" data-testid="ns-convert-preview">
        <figure><RasterView raster={raster} /><figcaption>Source</figcaption></figure>
        <figure>{result ? <NetThumb net={result.net} aspect={frame.w / Math.max(1, frame.h)} w={MAX_EDGE} /> : <div className="ns-thumb ns-thumb-empty" />}<figcaption>Grid mesh {busy ? '…' : ''}</figcaption></figure>
      </div>
      {result && <p className="hint ns-match" data-testid="ns-convert-match"><b>{matchLabel(result.mae)} match</b> · {Number.isFinite(result.psnr) ? `${result.psnr.toFixed(1)} dB` : 'identical'} · average error {result.mae.toFixed(1)} / 255</p>}
    </Section>

    <Section title="Grid" hint={`${rows} × ${cols} nodes`}>
      <Num label="Rows" value={rows} min={3} max={16} step={1} set={v => setRows(Math.round(v))} testId="ns-convert-rows" />
      <Num label="Columns" value={cols} min={3} max={16} step={1} set={v => setCols(Math.round(v))} testId="ns-convert-cols" />
      <Btn wide disabled={!raster} onClick={() => { if (raster) { const g = suggestGrid(raster); setRows(g.rows); setCols(g.cols); } }} title="Picks a size from how much detail the picture has" testId="ns-convert-suggest">Suggest a size</Btn>
      <Num label="Follow the detail" value={adaptive} min={0} max={1} step={0.01} def={0.6} set={setAdaptive} testId="ns-convert-adaptive" />
      <Num label="Colour refinement" value={refine} min={0} max={6} step={1} def={3} set={v => setRefine(Math.round(v))} testId="ns-convert-refine" />
      <Num label="Extend past the edge" value={margin} min={0} max={20} step={0.5} unit="%" def={0} set={setMargin} testId="ns-convert-margin" />
      <p className="hint">“Follow the detail” puts more lines where the picture changes most and fewer across flat areas. Refinement renders the mesh, compares it to the source and nudges every node colour to close the gap.</p>
    </Section>

    <Section title="Create">
      {!useImage && <Switch label={layer ? 'Hide the original layer' : 'Hide the original layers'} checked={hide} onChange={setHide} testId="ns-convert-hide" />}
      <Btn wide onClick={add} disabled={!result || busy} testId="ns-convert-add">Add as a new grid mesh layer</Btn>
      <p className="hint">The grid mesh is a normal editable layer: every node, handle and colour can be changed afterwards. Hiding is reversible from the Layers panel.</p>
    </Section>
  </>;
}
