import { Fragment, useDeferredValue, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, Download, FileArchive } from 'lucide-react';
import { exportCode, exportPageSvg, UNITS, type ShapeModel, type Unit } from '../../lib/shape/geometry';
import { combineAnimatedHtml, exportAnimatedHtmlParts } from '../../lib/shape/animation';
import { shapeAnimation } from '../panels/AnimationPanel';
import type { Page } from '../state/document';
import DraftNumber from '../../shared/DraftNumber';
import { Seg, Switch } from '../../shared/controls';
import { ZipWriter } from '../../gradient/export/zip';
import {
  applyExportOptions, buildPackage, codeStats, FORMAT_GROUPS, FORMAT_INFO, formatBytes, sanitizeClassName, sanitizeComponentName, slugOf,
  type AnimatedParts, type CodeFormat, type CodeLang, type ExportOptions,
} from './codeOptions';
import './export.css';

/* The Code sheet: format groups, options that belong to the chosen format, a live preview, copy / download, and every file as a zip.
 * Laid out like the Gradient studio's Output panel (grouped formats, highlighted code, per-format actions). */

export interface CodeSheetProps {
  shape: ShapeModel;
  page: Page;
  format: string;
  onFormat: (format: string) => void;
  precision: number;
  onPrecision: (n: number) => void;
  tolerance: number;
  unit: Unit;
  onUnit: (unit: Unit) => void;
  polygonSamples: number;
  onPolygonSamples: (n: number) => void;
  options: ExportOptions;
  onOptions: (patch: Partial<ExportOptions>) => void;
  announce: (message: string) => void;
  compact?: boolean;
}

const MAX_LINES = 2500;
const MAX_HIGHLIGHT = 80_000;

const saveBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
};

/** Long embedded images (data URIs) are shown shortened; copy and download still carry the real data. */
const collapseDataUris = (text: string) => text.replace(/data:image\/(png|svg\+xml|webp|jpeg);base64,[A-Za-z0-9+/=]{400,}/g, (match, kind: string) => `data:image/${kind};base64,…[${Math.max(1, Math.round(match.length * 0.75 / 1024))} KB embedded image]`);

/* ───────────── light syntax colouring (text → spans, never HTML) ───────────── */
type Rule = [RegExp, (m: RegExpExecArray) => string | undefined];
const MARKUP: Rule[] = [[/(<!--.*?-->)|(<\/?[A-Za-z][\w:-]*|\/?>)|("[^"]*"|'[^']*')|([\w:-]+)(?==)|\b(export|function|return|const|import|from)\b/g, m => (m[1] ? 'tk-com' : m[2] ? 'tk-tag' : m[3] ? 'tk-str' : m[4] ? 'tk-attr' : 'tk-kw')]];
const CSS: Rule[] = [[/(\/\*.*?\*\/)|(--?[a-z][\w-]*)(?=\s*:)|([a-z-]+)(?=\()|("[^"]*")|(#[0-9a-fA-F]{3,8}\b|-?\d*\.?\d+(?:px|%|em|rem|vw|vh|s|ms|deg)?)|(^\s*[.#][\w-]+)/g, m => (m[1] ? 'tk-com' : m[2] ? 'tk-prop' : m[3] ? 'tk-fn' : m[4] ? 'tk-str' : m[5] ? 'tk-num' : 'tk-sel')]];
const JSON_RULES: Rule[] = [[/("(?:[^"\\]|\\.)*")(?=\s*:)|("(?:[^"\\]|\\.)*")|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)|\b(true|false|null)\b/g, m => (m[1] ? 'tk-prop' : m[2] ? 'tk-str' : m[3] ? 'tk-num' : 'tk-kw')]];

function tokenize(line: string, rules: Rule[]): ReactNode {
  const [re, classify] = rules[0];
  re.lastIndex = 0;
  const out: ReactNode[] = [];
  let last = 0, match: RegExpExecArray | null;
  while ((match = re.exec(line))) {
    if (match[0] === '') { re.lastIndex++; continue; }
    if (match.index > last) out.push(line.slice(last, match.index));
    out.push(<span key={match.index} className={classify(match)}>{match[0]}</span>);
    last = match.index + match[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out.length ? out : line;
}

function CodeView({ text, lang, testId }: { text: string; lang: CodeLang; testId: string }) {
  const shown = useMemo(() => collapseDataUris(text), [text]);
  const rows = useMemo(() => {
    const lines = shown.split('\n');
    const cut = lines.length > MAX_LINES;
    const list = cut ? lines.slice(0, MAX_LINES) : lines;
    const plain = shown.length > MAX_HIGHLIGHT || lang === 'text';
    let css = lang === 'css';
    const body = list.map(line => {
      if (lang === 'tsx' && /^\/\* [\w-]+\.css \*\/$/.test(line)) css = true;
      const rules = lang === 'json' ? JSON_RULES : css ? CSS : MARKUP;
      return plain ? line : tokenize(line, rules);
    });
    return { body, hidden: cut ? lines.length - MAX_LINES : 0 };
  }, [shown, lang]);
  return <pre className="sfx-code" tabIndex={0} data-testid={testId}><code>
    {rows.body.map((row, i) => <Fragment key={i}><span className="sfx-line">{row}</span>{'\n'}</Fragment>)}
    {rows.hidden > 0 && <span className="sfx-line sfx-more">{`${rows.hidden} more lines are in the copy and download.`}</span>}
  </code></pre>;
}

/* ───────────── preview ───────────── */
const svgUri = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

function Preview({ format, code, htmlDoc, ratio }: { format: CodeFormat; code: string; htmlDoc: string; ratio: string }) {
  if (format === 'SVG' || format === 'PAGE SVG') return <div className="sfx-preview-box sfx-checker"><img src={svgUri(code)} alt="The exported SVG" /></div>;
  if (format === 'POLYGON') {
    const clip = code.match(/clip-path:\s*(polygon\([^;]*\))/)?.[1];
    return <div className="sfx-preview-box sfx-checker">{clip ? <div className="sfx-clip" style={{ clipPath: clip, aspectRatio: ratio }} role="img" aria-label="The shape clipped from a box" /> : <p className="sfx-note">Nothing to preview.</p>}</div>;
  }
  if (format === 'HTML + CSS') return <div className="sfx-preview-box sfx-checker"><iframe title="The exported HTML" sandbox="allow-scripts" srcDoc={htmlDoc} /></div>;
  return null;
}

export default function CodeSheet(props: CodeSheetProps) {
  const { format: formatId, onFormat, precision, onPrecision, tolerance, unit, onUnit, polygonSamples, onPolygonSamples, options, onOptions, announce, compact } = props;
  const format: CodeFormat = formatId in FORMAT_INFO ? formatId as CodeFormat : 'SVG';
  const info = FORMAT_INFO[format];
  const shape = useDeferredValue(props.shape), page = useDeferredValue(props.page);
  const [view, setView] = useState<'code' | 'preview'>('code');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const slug = slugOf(shape.name);
  const component = sanitizeComponentName(options.componentName), cls = sanitizeClassName(options.className);

  const animation = shapeAnimation(shape);
  const animated = useMemo<AnimatedParts | null>(() => {
    if (!animation?.keyframes.length) return null;
    try { return exportAnimatedHtmlParts(shape, animation, precision); } catch { return null; }
  }, [shape, animation, precision]);
  const showAnimated = format === 'HTML + CSS' && !!animated;

  const raw = useMemo(() => {
    if (format === 'PAGE SVG') return exportPageSvg(page.shapes, precision, page);
    return exportCode(shape, format, precision, tolerance, unit, page, polygonSamples);
  }, [format, shape, page, precision, tolerance, unit, polygonSamples]);
  const code = useMemo(() => (showAnimated ? combineAnimatedHtml(animated!) : applyExportOptions(format, raw, options)), [showAnimated, animated, format, raw, options]);
  const stats = useMemo(() => codeStats(code), [code]);
  const ratio = useMemo(() => (format === 'POLYGON' ? exportCode(shape, 'HTML + CSS', precision, tolerance, unit, page, polygonSamples).match(/aspect-ratio:\s*([\d.]+ \/ [\d.]+)/)?.[1] ?? '3 / 2' : '3 / 2'), [format, shape, precision, tolerance, unit, page, polygonSamples]);
  const htmlDoc = useMemo(() => {
    if (format !== 'HTML + CSS') return '';
    const inner = showAnimated ? `${animated!.html}\n<style>${animated!.css}</style>\n<script>${animated!.javascript}</script>` : raw;
    return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}body{min-height:100vh;display:grid;place-items:center;padding:10px;box-sizing:border-box;font-family:system-ui}</style>${inner}`;
  }, [format, showAnimated, animated, raw]);
  const previewable = format === 'SVG' || format === 'PAGE SVG' || format === 'POLYGON' || format === 'HTML + CSS';

  const points = format === 'POLYGON' ? (raw.match(/(?:^|[(,]\s*)[-\d.]+(?:%|px|rem|em|vw|vh)?\s+[-\d.]+(?:%|px|rem|em|vw|vh)?/g)?.length ?? 0) : 0;

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); announce(`${label} copied`); return true; }
    catch { announce('Clipboard unavailable in this browser'); return false; }
  };
  const copyAll = async () => { if (await copy(code, showAnimated ? 'HTML, CSS and JavaScript' : info.label)) { setCopied(true); window.setTimeout(() => setCopied(false), 1500); } };

  const fileName = format === 'REACT' ? `${component}.tsx`
    : format === 'PAGE SVG' ? `${slug}-page.svg`
    : format === 'SVG PATH' ? 'path-data.txt'
    : format === 'CSS PATH' ? 'clip-path.css'
    : format === 'POLYGON' ? 'polygon.css'
    : `${slug}.${info.ext}`;
  const download = () => {
    const body = format === 'REACT' ? code.replace(/\n\n\/\* [\w-]+\.css \*\/\n[\s\S]*$/, '\n') : code;
    saveBlob(fileName, new Blob([body], { type: `${info.mime};charset=utf-8` }));
    announce(`${fileName} downloaded`);
  };

  const downloadZip = async () => {
    setBusy(true);
    try {
      const gen = (f: CodeFormat) => (f === 'PAGE SVG' ? exportPageSvg(page.shapes, precision, page) : exportCode(shape, f, precision, tolerance, unit, page, polygonSamples));
      const files = buildPackage({
        name: shape.name, slug, svg: gen('SVG'), pageSvg: gen('PAGE SVG'), json: gen('JSON'), pathData: gen('SVG PATH'), clipPath: gen('CSS PATH'),
        polygon: gen('POLYGON'), react: gen('REACT'), htmlCss: gen('HTML + CSS'), animated, options, precision,
      });
      const zip = new ZipWriter();
      for (const [name, content] of Object.entries(files)) await zip.add(`${slug}/${name}`, new Blob([content], { type: 'text/plain;charset=utf-8' }));
      saveBlob(`${slug}-export.zip`, await zip.finish());
      announce(`${Object.keys(files).length} files downloaded as ${slug}-export.zip`);
    } catch (error) {
      announce(error instanceof Error ? `Export failed: ${error.message}` : 'Export failed');
    } finally { setBusy(false); }
  };

  /* options that belong to the chosen format */
  const optionControls: ReactNode[] = [];
  optionControls.push(<div className="sfx-opt" key="precision"><span>Decimals</span><Seg value={precision} label="Decimals" options={[0, 1, 2, 3].map(n => ({ id: n, label: String(n) }))} onChange={onPrecision} testId="export-precision" /></div>);
  if (format === 'POLYGON') {
    optionControls.push(<div className="sfx-opt" key="unit"><span>Units</span><Seg value={unit} label="Units" options={UNITS.map(u => ({ id: u, label: u }))} onChange={onUnit} testId="export-units" /></div>);
    optionControls.push(<div className="sfx-opt" key="points"><span>Points</span><DraftNumber className="sfx-num" integer min={1} max={300} value={polygonSamples} label="Polygon points" testId="export-polygon-points" onCommit={onPolygonSamples} /></div>);
  }
  if (format === 'SVG' || format === 'PAGE SVG') optionControls.push(<div className="sfx-opt" key="responsive"><Switch label="Responsive (fills its box)" checked={options.responsive} onChange={value => onOptions({ responsive: value })} testId="export-responsive" /></div>);
  if (format === 'SVG' || format === 'PAGE SVG' || format === 'JSON') optionControls.push(<div className="sfx-opt" key="minify"><Switch label="Minify" checked={options.minify} onChange={value => onOptions({ minify: value })} testId="export-minify" /></div>);
  if ((format === 'REACT' || format === 'HTML + CSS') && !showAnimated) {
    optionControls.push(<label className="sfx-opt" key="class"><span>CSS class</span><input className="sfx-input" value={options.className} onChange={event => onOptions({ className: event.target.value })} onBlur={() => onOptions({ className: cls })} spellCheck={false} data-testid="export-class" /></label>);
    if (format === 'REACT') optionControls.push(<label className="sfx-opt" key="component"><span>Component</span><input className="sfx-input" value={options.componentName} onChange={event => onOptions({ componentName: event.target.value })} onBlur={() => onOptions({ componentName: component })} spellCheck={false} data-testid="export-component" /></label>);
  }

  const sections: [string, string, string][] = showAnimated ? [['html', 'HTML', animated!.html], ['css', 'CSS', animated!.css], ['javascript', 'JavaScript', animated!.javascript]] : [];

  return <div className={`sfx ${compact ? 'sfx-compact' : ''}`} data-testid="code-sheet">
    <div className="sfx-top">
      <div className="sfx-formats" role="tablist" aria-label="Export format">
        {FORMAT_GROUPS.map(group => <Fragment key={group.id}>
          <span className="sfx-group" aria-hidden="true">{group.label}</span>
          {group.formats.map(id => <button key={id} type="button" role="tab" aria-selected={format === id} className={`sfx-tab ${format === id ? 'active' : ''}`} onClick={() => onFormat(id)} data-testid={`tab-${id.toLowerCase().replaceAll(' ', '-')}`}>
            {id === 'HTML + CSS' && animated ? 'HTML + CSS + JS' : FORMAT_INFO[id].label}
          </button>)}
        </Fragment>)}
      </div>
      <div className="sfx-actions">
        <button type="button" className="btn" onClick={download} title={`Download ${fileName}`} data-testid="button-download"><Download /><span className="sfx-label">Download</span></button>
        <button type="button" className="btn" onClick={downloadZip} disabled={busy} title="Every format as separate files, with a README" data-testid="button-download-zip"><FileArchive /><span className="sfx-label">{busy ? 'Packing…' : 'All files'}</span></button>
        <button type="button" className="btn primary" onClick={copyAll} aria-label={showAnimated ? 'Copy all HTML, CSS, and JavaScript' : 'Copy code'} data-testid="button-copy">{copied ? <Check /> : <Copy />}{copied ? 'Copied' : showAnimated ? 'Copy all' : 'Copy'}</button>
      </div>
    </div>
    <div className="sfx-meta">
      <p className="sfx-hint">{info.hint}</p>
      <span className="sfx-chip" data-testid="export-stats">{formatBytes(stats.bytes)} · {stats.lines} line{stats.lines === 1 ? '' : 's'}{points ? ` · ${points} points` : ''}</span>
    </div>
    {optionControls.length > 0 && <div className="sfx-options" aria-label="Export options" data-testid="export-options">{optionControls}</div>}
    {previewable && <div className="sfx-viewtabs"><Seg value={view} label="Show" options={[{ id: 'code', label: 'Code' }, { id: 'preview', label: 'Preview' }]} onChange={setView} testId="export-view" /></div>}
    <div className={`sfx-body ${previewable ? 'has-preview' : ''} view-${view}`}>
      <div className="sfx-codecol">
        {showAnimated ? <div className="sfx-sections">{sections.map(([id, label, content]) => <section className="sfx-section" key={id}>
          <div className="sfx-section-head"><strong>{label}</strong><button type="button" className="btn small" onClick={() => copy(content, label)} data-testid={`button-copy-${id}`}>Copy {label}</button></div>
          <div data-testid={`code-section-${id}`}><CodeView text={content} lang={id === 'html' ? 'html' : id === 'css' ? 'css' : 'text'} testId={`code-view-${id}`} /></div>
        </section>)}</div> : <CodeView text={code} lang={info.lang} testId="code-output" />}
      </div>
      {previewable && <aside className="sfx-previewcol" aria-label="Preview"><Preview format={format} code={code} htmlDoc={htmlDoc} ratio={ratio} /></aside>}
    </div>
  </div>;
}
