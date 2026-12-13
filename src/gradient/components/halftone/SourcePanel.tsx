import { useEffect, useRef, useState } from 'react';
import { ImageUp, Plus, RotateCcw, SlidersHorizontal, Sparkles, Trash2, Upload } from 'lucide-react';
import { Seg } from '../../../shared/controls';
import { ColorInput } from '../ui';
import { defaultLayer, defaultRoute } from '../../halftone/defaults';
import { importSourceFile, sourceBaseStats } from '../../halftone/rasterLoader';
import { suggestProcessing } from '../../halftone/rasterProc';
import { getRaster, rasterKey } from '../../halftone/sources';
import { defaultProc, fileSourceSpec, getProc, isFileSource, normalizeProc, svgEdge } from '../../halftone/sourceProc';
import { describeRemovals, hasRemovals, isSvgDataUrl } from '../../halftone/svgSafe';
import type { RouteSource, RouteTarget, SourceProcessing, SourceSpec } from '../../halftone/types';
import { Group, Note, Num, Pick, Tog, type HT } from './kit';

/* ═══════════ Source: one panel for Image and SVG ═══════════
 * A halftone has ONE source. It can be a picture or an SVG (both are "file sources" and share every control below), or a generated
 * source (gradient, noise, pattern, text — chosen in Mapping). The file is never changed: every slider here describes a derived
 * raster, so you can always come back to the original.
 */

const kb = (chars: number) => (chars > 1e6 ? `${(chars / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(chars / 1000))} KB`);
const ZERO_CROP = { l: 0, t: 0, r: 0, b: 0 };

/** The processed raster as the halftone reads it (checkerboard shows transparency). Appears as soon as the raster is registered. */
function ProcessedPreview({ spec }: { spec: SourceSpec }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = rasterKey(spec, 1, 1);
  useEffect(() => {
    let alive = true, tries = 0, timer = 0;
    const paint = () => {
      const c = ref.current;
      if (!c || !alive) return;
      const r = key ? getRaster(key) : undefined;
      if (!r) { if (tries++ < 60) timer = window.setTimeout(paint, 250); return; }
      const levels = [r, ...(r.mips ?? [])];
      const p = levels.find(q => Math.max(q.w, q.h) <= 280) ?? levels[levels.length - 1];
      c.width = p.w; c.height = p.h;
      c.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.w, p.h), 0, 0);
    };
    paint();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [key]);
  return <canvas ref={ref} className="ht-srcprev" role="img" aria-label="The source as the halftone reads it, after processing" />;
}

/** A compact card for a file source that is edited elsewhere (the Source tab): the processed picture, its name and one button to go there. */
export function SourceSummary({ spec, onOpen }: { spec: SourceSpec; onOpen: () => void }) {
  const svg = spec.kind === 'svg', meta = spec.meta;
  if (!spec.imageData) return <>
    <Note tone="warn">No {svg ? 'SVG' : 'picture'} yet — a flat grey is used until you choose one.</Note>
    <button type="button" className="btn small" onClick={onOpen}><Upload />Choose a file in the Source tab</button>
  </>;
  return <div className="ht-srcfile">
    <ProcessedPreview spec={spec} />
    <div className="ht-srcmeta">
      <b title={meta?.name}>{meta?.name || (svg ? 'SVG artwork' : 'Picture')}</b>
      <small>{svg ? 'Vector' : 'Picture'}{meta?.width ? ` · ${Math.round(meta.width)} × ${Math.round(meta.height)}` : ''} · {kb(spec.imageData.length)}</small>
      <button type="button" className="btn small" onClick={onOpen}><SlidersHorizontal />Edit in Source tab</button>
    </div>
  </div>;
}

export interface SourceFileControlsProps {
  spec: SourceSpec;
  onChange: (p: Partial<SourceSpec>, key?: string) => void;
  disabled?: boolean;
  /** which kind of file the upload button should ask for while the source has none */
  want?: 'image' | 'svg';
  /** a second line of controls for artists: shape plane, channel weights, resolution */
  advanced?: boolean;
}

/** Everything that describes a picture / SVG source. Used for the layer's main source (Source tab) and for mask and per-ink sources. */
export function SourceFileControls({ spec, onChange, disabled, want, advanced = true }: SourceFileControlsProps) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const p = getProc(spec);
  const has = isFileSource(spec) && !!spec.imageData;
  const svg = spec.kind === 'svg' || (!!spec.imageData && isSvgDataUrl(spec.imageData));
  const meta = spec.meta;
  const setProc = (q: Partial<SourceProcessing>, key?: string) => onChange({ proc: normalizeProc({ ...p, ...q }, p) }, key ?? `ht:src:proc:${Object.keys(q).join(',')}`);
  const setCrop = (q: Partial<SourceProcessing['crop']>) => setProc({ crop: { ...p.crop, ...q } }, `ht:src:crop:${Object.keys(q).join(',')}`);
  const kind = want ?? (svg ? 'svg' : 'image');

  const upload = async (f?: File) => {
    if (!f) return;
    setBusy('Reading file…'); setError('');
    try {
      const r = await importSourceFile(f);
      // replacing keeps the transform and the processing recipe; a crop belongs to the old picture, so it is cleared
      onChange({ imageData: r.imageData, kind: r.kind, meta: r.meta, fit: has ? spec.fit : r.fit, proc: { ...(spec.proc ?? defaultProc()), crop: ZERO_CROP }, svg: spec.svg ?? { parts: 'all' } });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read that file'); }
    finally { setBusy(''); }
  };
  const autoTune = async () => {
    setBusy('Analysing…'); setError('');
    try { setProc(suggestProcessing(await sourceBaseStats(spec)), 'ht:src:autotune'); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not analyse the source'); }
    finally { setBusy(''); }
  };

  return <div className="ht-stack" data-testid="ht-source-file">
    <input ref={input} type="file" accept={kind === 'svg' ? 'image/svg+xml,.svg' : 'image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/*'} hidden data-testid="ht-source-input" onChange={e => { void upload(e.target.files?.[0]); e.target.value = ''; }} />
    {!has && <>
      <button type="button" className="btn primary" disabled={disabled || !!busy} onClick={() => input.current?.click()}><Upload />{busy || (kind === 'svg' ? 'Choose an SVG file' : 'Choose a picture')}</button>
      <Note tone="warn">No file yet — a flat grey is used until you choose one. {kind === 'svg' ? 'SVG files are cleaned on import (scripts, event handlers and external files are removed) and stay vector.' : 'PNG, JPG and WebP work, including transparent PNGs.'}</Note>
    </>}
    {has && <>
      <div className="ht-srcfile">
        <ProcessedPreview spec={spec} />
        <div className="ht-srcmeta">
          <b title={meta?.name}>{meta?.name || (svg ? 'SVG artwork' : 'Picture')}</b>
          <small>{svg ? 'Vector' : 'Picture'}{meta?.width ? ` · ${Math.round(meta.width)} × ${Math.round(meta.height)}` : ''}{meta?.hasAlpha && !svg ? ' · transparent' : ''}</small>
          <small>{kb(spec.imageData.length)} stored · raster {svg ? svgEdge(spec) : p.resolution} px</small>
        </div>
      </div>
      <div className="btn-row">
        <button type="button" className="btn small" disabled={disabled || !!busy} onClick={() => input.current?.click()}><Upload />Replace</button>
        <button type="button" className="btn small" disabled={disabled || !!busy} onClick={() => void autoTune()} title="Stretch flat tones, add local contrast and set a good sampling quality for this file"><Sparkles />Auto-tune</button>
        <button type="button" className="btn small" disabled={disabled} onClick={() => onChange({ proc: defaultProc() })}><RotateCcw />Reset processing</button>
        <button type="button" className="btn small danger" disabled={disabled} onClick={() => onChange({ imageData: '', meta: undefined, kind: 'linear' })}><Trash2 />Remove</button>
      </div>
      {busy && <Note>{busy}</Note>}
      {!spec.proc && <Note>This file was added with an older version. It still renders as before; moving any control here switches it to the high-quality pipeline.</Note>}
      {svg && meta?.svg && <div className="ht-svginfo">
        <small>{meta.svg.shapes.toLocaleString()} shapes · {meta.svg.groups.toLocaleString()} groups · {meta.svg.elements.toLocaleString()} elements{meta.svg.hasStroke ? ' · strokes' : ''}{meta.svg.hasGradient ? ' · gradients' : ''}{meta.svg.hasMaskOrClip ? ' · masks / clips' : ''}{meta.svg.hasText ? ' · text' : ''}</small>
        {meta.svg.colors.length > 0 && <span className="ht-swatches" aria-label="Colours found in the SVG">{meta.svg.colors.map(c => <i key={c} style={{ background: c }} title={c} />)}</span>}
        {hasRemovals(meta.svg.removed) && <Note tone="warn">Removed for safety on import: {describeRemovals(meta.svg.removed)}.</Note>}
        {meta.svg.warnings.map(w => <Note key={w}>{w}</Note>)}
      </div>}
    </>}
    {error && <Note tone="warn">{error}</Note>}

    {has && <>
      <Group title="Fit & transform">
        <Seg value={spec.fit} onChange={fit => onChange({ fit })} label="Fit" options={[{ id: 'cover', label: 'Cover' }, { id: 'contain', label: 'Contain' }, { id: 'stretch', label: 'Stretch' }]} />
        <Num label="Zoom" value={spec.zoom} min={0.1} max={10} step={0.01} def={1} onChange={zoom => onChange({ zoom }, 'ht:src:zoom')} hint={svg ? 'The vector is re-rendered as you zoom, so it stays sharp.' : undefined} />
        <Num label="Offset X" value={spec.offsetX} min={-100} max={100} step={0.5} unit="%" def={0} onChange={offsetX => onChange({ offsetX }, 'ht:src:ox')} />
        <Num label="Offset Y" value={spec.offsetY} min={-100} max={100} step={0.5} unit="%" def={0} onChange={offsetY => onChange({ offsetY }, 'ht:src:oy')} />
        <Num label="Rotation" value={p.rotation} min={-180} max={180} step={0.5} unit="°" def={0} onChange={rotation => setProc({ rotation })} />
        <div className="ht-row"><Tog label="Flip horizontal" checked={p.flipX} onChange={flipX => setProc({ flipX })} /><Tog label="Flip vertical" checked={p.flipY} onChange={flipY => setProc({ flipY })} /></div>
        <Num label="Crop left" value={p.crop.l} min={0} max={90} step={0.5} unit="%" def={0} onChange={l => setCrop({ l })} />
        <Num label="Crop top" value={p.crop.t} min={0} max={90} step={0.5} unit="%" def={0} onChange={t => setCrop({ t })} />
        <Num label="Crop right" value={p.crop.r} min={0} max={90} step={0.5} unit="%" def={0} onChange={r => setCrop({ r })} />
        <Num label="Crop bottom" value={p.crop.b} min={0} max={90} step={0.5} unit="%" def={0} onChange={b => setCrop({ b })} />
        <button type="button" className="btn small" disabled={disabled} onClick={() => onChange({ fit: svg ? 'contain' : 'cover', zoom: 1, offsetX: 0, offsetY: 0, proc: { ...p, rotation: 0, flipX: false, flipY: false, crop: ZERO_CROP } })}><RotateCcw />Reset transform</button>
        {svg && <Note>An SVG crop changes its viewBox, so the cropped artwork is re-rendered from its geometry and stays sharp.</Note>}
      </Group>

      <Group title="Tone">
        <Num label="Exposure" value={p.exposure} min={-4} max={4} step={0.05} unit="EV" def={0} onChange={exposure => setProc({ exposure })} />
        <Num label="Brightness" value={p.brightness} min={-1} max={1} step={0.01} def={0} onChange={brightness => setProc({ brightness })} />
        <Num label="Contrast" value={p.contrast} min={-0.95} max={0.95} step={0.01} def={0} onChange={contrast => setProc({ contrast })} />
        <Num label="Gamma" value={p.gamma} min={0.2} max={5} step={0.01} def={1} onChange={gamma => setProc({ gamma })} />
        <Num label="Auto levels" value={p.autoLevels} min={0} max={1} step={0.01} def={0} onChange={autoLevels => setProc({ autoLevels })} hint="Stretches the picture's own darkest and lightest tones to full black and white." />
        {p.autoLevels > 0 && <Num label="Auto-levels clip" value={p.autoClip} min={0} max={10} step={0.1} unit="%" def={0.5} onChange={autoClip => setProc({ autoClip })} />}
        <Tog label="Threshold (pure black / white)" checked={p.thresholdOn} onChange={thresholdOn => setProc({ thresholdOn })} />
        {p.thresholdOn && <><Num label="Threshold" value={p.threshold} min={0} max={1} step={0.01} def={0.5} onChange={threshold => setProc({ threshold })} /><Num label="Threshold softness" value={p.thresholdSoft} min={0} max={0.5} step={0.005} def={0.02} onChange={thresholdSoft => setProc({ thresholdSoft })} /></>}
        <Tog label="Invert" checked={p.invert} onChange={invert => setProc({ invert })} />
        {(svg || meta?.hasAlpha) && !p.invert && <Note>Dark artwork on a transparent background draws nothing in looks that put light dots on dark paper (like Poster Dots on Black). Turn on Invert to flip it.</Note>}
      </Group>

      <Group title="Colour">
        <Num label="Grayscale" value={p.grayscale} min={0} max={1} step={0.01} def={0} onChange={grayscale => setProc({ grayscale })} />
        <Num label="Saturation" value={p.saturation} min={-1} max={2} step={0.01} def={0} onChange={saturation => setProc({ saturation })} />
        <Num label="Hue shift" value={p.hue} min={-180} max={180} step={1} unit="°" def={0} onChange={hue => setProc({ hue })} />
        <Pick label="Channel mapping" value={p.channel} onChange={channel => setProc({ channel })} options={[
          { id: 'off', label: 'Keep colour' }, { id: 'luma', label: 'Luminance' }, { id: 'red', label: 'Red channel' }, { id: 'green', label: 'Green channel' }, { id: 'blue', label: 'Blue channel' },
          { id: 'saturation', label: 'Saturation' }, { id: 'value', label: 'Brightness (max channel)' }, { id: 'custom', label: 'Custom RGB mix' }]} />
        {p.channel === 'custom' && ['Red', 'Green', 'Blue'].map((n, i) => <Num key={n} label={`${n} weight`} value={p.weights[i]} min={-2} max={2} step={0.01} def={[0.3, 0.59, 0.11][i]} onChange={v => setProc({ weights: p.weights.map((w, j) => (j === i ? v : w)) as SourceProcessing['weights'] })} />)}
        <Tog label="Extract one colour" checked={p.extractOn} onChange={extractOn => setProc({ extractOn })} />
        {p.extractOn && <>
          <Num label="Colour (hue)" value={p.extractHue} min={0} max={360} step={1} unit="°" def={0} onChange={extractHue => setProc({ extractHue })} hint="0 red · 60 yellow · 120 green · 180 cyan · 240 blue · 300 magenta" />
          <Num label="Range" value={p.extractRange} min={2} max={180} step={1} unit="°" def={40} onChange={extractRange => setProc({ extractRange })} />
          <Num label="Softness" value={p.extractSoft} min={0} max={1} step={0.01} def={0.5} onChange={extractSoft => setProc({ extractSoft })} />
          <Seg value={p.extractMode} onChange={extractMode => setProc({ extractMode })} label="Extraction" options={[{ id: 'isolate', label: 'Keep only this colour' }, { id: 'remove', label: 'Remove this colour' }]} />
        </>}
      </Group>

      <Group title="Detail">
        <Num label="Blur" value={p.blur} min={0} max={40} step={0.1} def={0} onChange={blur => setProc({ blur })} hint="Radius in px at 1000 px wide: smooths noise before it becomes dots." />
        <Num label="Sharpen" value={p.sharpen} min={0} max={4} step={0.01} def={0} onChange={sharpen => setProc({ sharpen })} />
        {p.sharpen > 0 && advanced && <Num label="Sharpen radius" value={p.sharpenRadius} min={0.3} max={20} step={0.1} def={1.2} onChange={sharpenRadius => setProc({ sharpenRadius })} />}
        <Num label="Local contrast" value={p.detail} min={-1} max={3} step={0.01} def={0} onChange={detail => setProc({ detail })} hint="Enhances detail at a larger scale than sharpening — good for faces and texture." />
        {p.detail !== 0 && advanced && <Num label="Local contrast radius" value={p.detailRadius} min={2} max={80} step={0.5} def={12} onChange={detailRadius => setProc({ detailRadius })} />}
        <Pick label="Edge detection" value={p.edgeMode} onChange={edgeMode => setProc({ edgeMode })} options={[{ id: 'off', label: 'Off' }, { id: 'overlay', label: 'Draw edges over the picture' }, { id: 'only', label: 'Edges only' }]} />
        {p.edgeMode !== 'off' && <><Num label="Edge amount" value={p.edgeAmount} min={0} max={4} step={0.01} def={1} onChange={edgeAmount => setProc({ edgeAmount })} /><Num label="Edge smoothing" value={p.edgeRadius} min={0} max={12} step={0.1} def={1} onChange={edgeRadius => setProc({ edgeRadius })} /></>}
      </Group>

      <Group title="Transparency & edges">
        <Pick label="Transparent pixels" value={p.alpha} onChange={alpha => setProc({ alpha })} options={[{ id: 'keep', label: 'Keep (cut-outs get no dots)' }, { id: 'flatten', label: 'Flatten onto a colour' }, { id: 'as-tone', label: 'Coverage becomes tone (opaque = dark)' }]} />
        {p.alpha === 'flatten' && <div className="ht-row"><span className="field-label">Background</span><ColorInput color={p.background} alpha={1} showAlpha={false} label="Flatten background colour" onChange={background => setProc({ background })} /></div>}
        <Pick label="Outside the source" value={p.outside} onChange={outside => setProc({ outside })} options={[{ id: 'transparent', label: 'Transparent (no dots)' }, { id: 'extend', label: 'Extend the edge pixels' }, { id: 'white', label: 'White' }, { id: 'black', label: 'Black' }, { id: 'auto', label: 'Automatic (white for Contain)' }]} />
        <Pick label="Masks and mask routes read" value={p.scalarFrom} onChange={scalarFrom => setProc({ scalarFrom })} options={[{ id: 'luma', label: 'Luminance (transparent = white)' }, { id: 'alpha', label: 'Transparency (opaque = 1)' }, { id: 'both', label: 'Luminance × transparency' }]} />
        <Note>Use “Transparency” to confine dots to the shape of a transparent PNG or an SVG, with any of the mask features.</Note>
      </Group>

      <Group title="Quality">
        <Num label={svg ? 'Raster resolution (vector re-render)' : 'Raster resolution'} value={p.resolution} min={256} max={4096} step={128} unit="px" def={2048} onChange={resolution => setProc({ resolution })} hint={svg ? 'The SVG is rendered from its geometry at this size, and larger when you zoom in.' : 'Longest edge of the working copy. Pictures are never enlarged beyond their own size.'} />
        <Num label="Cell averaging" value={p.cellAverage} min={0} max={2} step={0.01} def={1} onChange={cellAverage => setProc({ cellAverage })} hint="Each dot reads the average of the source under its own cell instead of a single point. 1 is true halftone tone; 0 samples one point." />
        {svg && <Seg value={spec.svg?.parts ?? 'all'} onChange={parts => onChange({ svg: { parts } })} label="SVG parts" options={[{ id: 'all', label: 'Fills + strokes' }, { id: 'fill', label: 'Fills only' }, { id: 'stroke', label: 'Strokes only' }]} />}
        {advanced && <>
          <Pick label="Shape depth is measured from" value={p.shapeFrom} onChange={shapeFrom => setProc({ shapeFrom })} options={[{ id: 'auto', label: 'Automatic (transparency, else dark areas)' }, { id: 'alpha', label: 'Transparency' }, { id: 'luma', label: 'Dark areas' }]} />
          <Num label="Shape depth range" value={p.shapeRange} min={2} max={200} step={1} unit="px" def={24} onChange={shapeRange => setProc({ shapeRange })} hint="How far from the outline the “Shape depth” route fades, in px at 1000 px wide." />
        </>}
      </Group>
    </>}
  </div>;
}

/* ───────────── what a source can drive: one-click routes ───────────── */

const QUICK_ROUTES: { label: string; source: RouteSource; target: RouteTarget; amount: number; offset: number; hint: string }[] = [
  { label: 'Edges → dot size', source: 'edge', target: 'size', amount: 0.6, offset: 0.5, hint: 'Dots swell along outlines and fine detail; flat areas stay as they are' },
  { label: 'Local contrast → spacing', source: 'local', target: 'spacing', amount: 0.5, offset: 0.5, hint: 'Dots drift apart where the picture is busy' },
  { label: 'Hue → colour', source: 'hue', target: 'color', amount: 0.5, offset: 0, hint: 'The picture’s hue rotates the ink colour' },
  { label: 'Saturation → opacity', source: 'saturation', target: 'opacity', amount: 0.6, offset: 0, hint: 'Vivid areas print stronger, greys fainter' },
  { label: 'Shape depth → density', source: 'shape', target: 'density', amount: 0.8, offset: 0, hint: 'Dots thin out towards the outline of the artwork' },
  { label: 'Transparency → opacity', source: 'alpha', target: 'opacity', amount: 1, offset: 0, hint: 'Soft, semi-transparent edges print fainter' },
];

/* ───────────── the Source tab ───────────── */

/** Adds a NEW halftone object (a layer of this document) that is built from a picture or an SVG. Each object keeps its own source, look, visibility, lock, blend and motion. */
export function AddSourceObject({ ht, label = 'Add an image / SVG halftone object' }: { ht: HT; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const full = ht.doc.layers.length >= 24;
  const add = async (f?: File) => {
    if (!f) return;
    setBusy(true); setError('');
    try {
      const r = await importSourceFile(f);
      const name = f.name.replace(/\.[^.]+$/, '').slice(0, 40) || (r.kind === 'svg' ? 'SVG' : 'Image');
      ht.editDoc(d => {
        if (d.layers.length >= 24) return d;
        const l = defaultLayer({ name: `${name} halftone`, seed: Math.floor(Math.random() * 99999) });
        l.mapping = { ...l.mapping, source: fileSourceSpec(l.mapping.source, r) };
        return { ...d, layers: [...d.layers, l], selected: l.id };
      });
      ht.announce(`Added “${name}” as a halftone object`);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not read that file'); }
    finally { setBusy(false); }
  };
  return <>
    <input ref={input} type="file" accept="image/*,.svg" hidden data-testid="ht-add-object-input" onChange={e => { void add(e.target.files?.[0]); e.target.value = ''; }} />
    <button type="button" className="btn small" disabled={busy || full || ht.locked} onClick={() => input.current?.click()}><Plus />{busy ? 'Reading file…' : label}</button>
    {error && <Note tone="warn">{error}</Note>}
  </>;
}

export function SourceSection({ ht, advanced }: { ht: HT; advanced: boolean }) {
  const { sub, patchMap, editSub, doc } = ht;
  const spec = sub.mapping.source;
  const family: 'image' | 'svg' | 'generated' = spec.kind === 'image' ? 'image' : spec.kind === 'svg' ? 'svg' : 'generated';
  const [pending, setPending] = useState<'image' | 'svg' | null>(null);
  const hasData = !!spec.imageData;
  const dataIsSvg = hasData && isSvgDataUrl(spec.imageData);
  const choose = (next: 'image' | 'svg' | 'generated') => {
    if (next === 'generated') { patchMap('source', { kind: isFileSource(spec) ? 'linear' : spec.kind }); setPending(null); return; }
    // the file that is already stored is reused when it matches; otherwise the upload button asks for the right kind
    if (hasData && dataIsSvg === (next === 'svg')) { patchMap('source', { kind: next, proc: spec.proc ?? defaultProc() }); setPending(null); return; }
    patchMap('source', { kind: next, imageData: '', meta: undefined }); setPending(next);
  };
  const addRoute = (q: (typeof QUICK_ROUTES)[number]) => editSub(s => (s.mapping.routes.length >= 16 ? s : { ...s, mapping: { ...s.mapping, routes: [...s.mapping.routes, defaultRoute({ source: q.source, target: q.target, amount: q.amount, offset: q.offset })] } }));
  const totalData = doc.layers.reduce((n, l) => n + (l.mapping.source.imageData?.length ?? 0) + (l.mapping.mask.enabled ? l.mapping.mask.source.imageData?.length ?? 0 : 0), 0);
  const mixed = new Set(doc.layers.map(l => (l.mapping.source.kind === 'image' ? 'Image' : l.mapping.source.kind === 'svg' ? 'SVG' : 'Generated')));

  return <div className="ht-sec" data-testid="ht-source">
    <Group title="Source" hint={sub.name}>
      <Seg value={family} onChange={choose} label="Source type" testId="ht-source-type" options={[{ id: 'image', label: 'Image' }, { id: 'svg', label: 'SVG' }, { id: 'generated', label: 'Generated' }]} />
      {family === 'generated'
        ? <Note>This halftone is driven by a generated source (gradient, noise, pattern, text…) — choose and edit it in Mapping → Source. Pick Image or SVG to halftone your own artwork; every preset, pattern, shape, warp, field, ink and animation works the same with all of them.</Note>
        : <SourceFileControls spec={spec} want={pending ?? (family === 'svg' ? 'svg' : 'image')} advanced={advanced} disabled={ht.locked} onChange={(p, key) => { patchMap('source', p, key); if (p.imageData) setPending(null); }} />}
    </Group>

    {family !== 'generated' && hasData && <Group title="Drive the halftone from this source" hint="one click adds a route">
      <div className="ht-chips">
        {QUICK_ROUTES.map(q => <button type="button" key={q.label} className="chip" title={q.hint} disabled={sub.mapping.routes.length >= 16} onClick={() => addRoute(q)}>{q.label}</button>)}
      </div>
      <Note>Tone already follows the source’s luminance. These add extra routes you can fine-tune (with curves) in Mapping → Routing: size, spacing, density, rotation, shape, colour and opacity can each follow luminance, alpha, red / green / blue, hue, saturation, edge strength, local contrast or shape depth.</Note>
    </Group>}

    <Group title="Composition" hint={`${doc.layers.length} object${doc.layers.length === 1 ? '' : 's'} · ${[...mixed].join(' + ')}`}>
      <AddSourceObject ht={ht} />
      <Note>Every object has its own source, look, visibility, lock, blend mode, group and animation, so a photo, a logo and a generated pattern can be layered in one composition. Switch between them in the Layers tab.</Note>
      {totalData > 3_200_000 && <Note tone="warn">The pictures in this project are large ({kb(totalData)}). Browsers limit autosave storage, so the project may not be restored after a reload — export the project JSON to keep a copy, or lower the raster resolution / use smaller pictures.</Note>}
    </Group>
  </div>;
}

export const SourceTabIcon = ImageUp;
