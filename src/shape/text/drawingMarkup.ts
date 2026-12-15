import type { StrokeCap, StrokeJoin, TextStrokePath, TimelineSettings } from '../../lib/shape/geometry';
import { cssEasing, easingDef } from './easing';
import { cleanPath, parseTransform, serializePath, strokeVariant, tryParsePath } from './pathMath';
import { buildSchedule, normalizeTimeline, type Schedule } from './strokeTimeline';

/*
 * SVG markup for the handwriting / outline draw animation.
 *
 * Why strokes can never "leak" before they are drawn
 * --------------------------------------------------
 * The old markup hid a stroke with `stroke-dasharray:100; stroke-dashoffset:100` and round caps. At that
 * offset a zero-length dash sits exactly on the end of the path and GPU / WebKit renderers paint it as a
 * round-cap dot. This markup never relies on a dash to hide anything:
 *   1. a stroke is `visibility:hidden` until its start time (keyframes interpolate hidden→visible, which is
 *      visible for 0 < progress < 1 only),
 *   2. the dash pattern is `100 200` and the hidden offset is 100, so no dash boundary touches the path,
 *   3. zero-length sub-paths and segments are removed before they are written (cleanPath),
 *   4. the base markup carries no dash at all, so renderers that ignore CSS show the finished drawing.
 */

export interface DrawingStyle {
  color: string;
  width: number;
  cap: StrokeCap;
  join: StrokeJoin;
  opacity: number;
}

export const DEFAULT_DRAWING_STYLE: DrawingStyle = { color: '#69dfb5', width: 3, cap: 'round', join: 'round', opacity: 1 };

export function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character]!);
}

const COLOR = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%a-z]+\))$/;
export const safeColor = (value: string | undefined, fallback: string) => value && COLOR.test(value.trim()) ? value.trim() : fallback;
const clampNumber = (value: unknown, min: number, max: number, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function hashString(value: string): string {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

const variantCache = new Map<string, string | null>();

/** Final geometry for a stroke: reverse/start applied exactly, degenerate pieces removed. null = nothing drawable. */
export function resolveStrokeD(path: Pick<TextStrokePath, 'd' | 'reverse' | 'startPercent' | 'closed'>): string | null {
  const key = `${path.reverse ? 1 : 0}|${path.startPercent}|${path.closed ? 1 : 0}|${path.d}`;
  const cached = variantCache.get(key);
  if (cached !== undefined) return cached;
  let result: string | null = null;
  const varied = strokeVariant(path.d, path.reverse, path.startPercent, path.closed);
  const parsed = tryParsePath(varied);
  if (parsed) {
    const cleaned = cleanPath(parsed);
    if (cleaned.length) result = serializePath(cleaned, 3);
  }
  if (variantCache.size > 4000) variantCache.clear();
  variantCache.set(key, result);
  return result;
}

const pct = (value: number) => `${Number(value.toFixed(4))}%`;

function keyframes(name: string, start: number, end: number, cycle: number, easing: string): string {
  const a = Math.min(100, Math.max(0, start / cycle * 100)), b = Math.min(100, Math.max(a, end / cycle * 100));
  const timing = `animation-timing-function:${cssEasing(easing)}`;
  const hidden = 'stroke-dashoffset:100;visibility:hidden';
  const shown = 'stroke-dashoffset:0;visibility:visible';
  const frames: string[] = [];
  if (a > 0) frames.push(`0%{${hidden}}`, `${pct(a)}{${hidden};${timing}}`);
  else frames.push(`0%{${hidden};${timing}}`);
  if (b >= 100) frames.push(`100%{${shown}}`);
  else frames.push(`${pct(b)}{${shown}}`, `100%{${shown}}`);
  return `@keyframes ${name}{${frames.join('')}}`;
}

const STATIC_CSS = '.sf-anim .sf-s{stroke-dasharray:100 200;animation-fill-mode:both;animation-delay:var(--sf-delay,0s);animation-play-state:var(--sf-state,running)}'
  + '@media(prefers-reduced-motion:reduce){.sf-anim .sf-s{animation:none!important;stroke-dasharray:none!important;visibility:visible!important}}';

export interface DrawingInput {
  strokes: readonly TextStrokePath[];
  timeline?: Partial<TimelineSettings> | null;
  style: DrawingStyle;
  /** autoplay the CSS animation; false renders every stroke fully drawn */
  playing: boolean;
  /** freeze the animation at this time (seconds) for scrubbing */
  time?: number | null;
  /** unique prefix for keyframe / mask names so several text objects can share one document */
  scope?: string;
}

export interface DrawingMarkup {
  css: string;
  defs: string;
  body: string;
  schedule: Schedule;
  /** strokes that were skipped because their path data is invalid or has no length */
  skipped: string[];
}

function strokeAttrs(path: TextStrokePath, style: DrawingStyle) {
  const color = safeColor(path.color, safeColor(style.color, DEFAULT_DRAWING_STYLE.color));
  const width = clampNumber(path.width, 0.1, 200, clampNumber(style.width, 0.1, 200, 3));
  const opacity = clampNumber(path.opacity, 0, 1, clampNumber(style.opacity, 0, 1, 1));
  const cap = path.cap ?? style.cap, join = path.join ?? style.join;
  const transform = path.transform && parseTransform(path.transform) ? ` transform="${escapeXml(path.transform)}"` : '';
  return { color, width, opacity, cap, join, transform };
}

export function buildDrawingMarkup(input: DrawingInput): DrawingMarkup {
  const timeline = normalizeTimeline(input.timeline);
  const resolved: { path: TextStrokePath; d: string }[] = [];
  const skipped: string[] = [];
  for (const path of input.strokes) {
    if (path.visible === false) continue;
    const d = resolveStrokeD(path);
    if (d) resolved.push({ path, d }); else skipped.push(path.name);
  }
  const schedule = buildSchedule(resolved.map(item => item.path), timeline);
  const scope = input.scope ?? `sf${hashString(JSON.stringify([schedule.items.map(item => [item.id, item.start, item.end, item.easing]), timeline.loop]))}`;
  const animate = input.playing && schedule.items.length > 0;
  const cycle = Math.max(0.04, schedule.cycle);
  const frozen = animate && typeof input.time === 'number' && Number.isFinite(input.time);
  let css = '';
  let defs = '';
  let body = '';
  resolved.forEach(({ path, d }, order) => {
    const item = schedule.items[order];
    const attrs = strokeAttrs(path, input.style);
    const common = `data-stroke-id="${escapeXml(path.id)}" data-stroke-order="${order + 1}"`;
    let animation = '';
    if (animate) {
      const name = `${scope}-${order}`;
      css += keyframes(name, item.start, item.end, cycle, item.easing);
      animation = `animation-name:${name};animation-duration:${Number(cycle.toFixed(4))}s;animation-iteration-count:${timeline.loop ? 'infinite' : 1}`;
    }
    if (path.fillD) {
      const fillD = tryParsePath(path.fillD);
      const cleanedFill = fillD ? serializePath(cleanPath(fillD), 3) : '';
      if (!cleanedFill) { skipped.push(path.name); return; }
      const maskId = `${scope}-m${order}`;
      const reveal = Math.max(attrs.width, 1) * 3 + 4;
      defs += `<mask id="${maskId}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000">`
        + `<path class="sf-s" d="${escapeXml(d)}" fill="none" stroke="#fff" stroke-width="${Number(reveal.toFixed(2))}" stroke-linecap="round" stroke-linejoin="round" pathLength="100"${animation ? ` style="${animation}"` : ''} data-sf-reveal="${order}"/></mask>`;
      body += `<path d="${escapeXml(cleanedFill)}"${attrs.transform} fill="${attrs.color}"${attrs.opacity < 1 ? ` fill-opacity="${attrs.opacity}"` : ''} mask="url(#${maskId})" ${common}/>`;
    } else {
      body += `<path class="sf-s" d="${escapeXml(d)}"${attrs.transform} fill="none" stroke="${attrs.color}" stroke-width="${Number(attrs.width.toFixed(2))}" stroke-linecap="${attrs.cap}" stroke-linejoin="${attrs.join}"${attrs.opacity < 1 ? ` stroke-opacity="${attrs.opacity}"` : ''} pathLength="100"${animation ? ` style="${animation}"` : ''} ${common} data-sf-reveal="${order}"/>`;
    }
  });
  if (animate) css = STATIC_CSS + css;
  const rootStyle = frozen ? ` style="--sf-delay:-${Number(Math.max(0, input.time ?? 0).toFixed(4))}s;--sf-state:paused"` : '';
  const group = `<g class="sf-draw${animate ? ' sf-anim' : ''}"${rootStyle}>${body}</g>`;
  return { css: css ? `<style>${css}</style>` : '', defs: defs ? `<defs>${defs}</defs>` : '', body: group, schedule, skipped };
}

/* ─────────────────────────────── exports ─────────────────────────────── */

export interface ExportFrame { width: number; height: number; background?: string }

/** One complete SVG document: static typography + (optionally animated) strokes. */
export function svgDocument(frame: ExportFrame, typography: string, drawing: DrawingMarkup): string {
  const bg = frame.background ? `<rect width="${frame.width}" height="${frame.height}" fill="${safeColor(frame.background, 'none')}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${frame.width}" height="${frame.height}" viewBox="0 0 ${frame.width} ${frame.height}">${drawing.css}${drawing.defs}${bg}${typography}${drawing.body}</svg>`;
}

const PLAYER_SCRIPT = `(function(){
var data=JSON.parse(document.getElementById('sf-data').textContent);
var els=[];[].forEach.call(document.querySelectorAll('[data-sf-reveal]'),function(n){els[parseInt(n.getAttribute('data-sf-reveal'),10)]=n});
var reduce=window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches;
var bar=document.getElementById('sf-scrub'),play=document.getElementById('sf-play'),loopBox=document.getElementById('sf-loop'),speedSel=document.getElementById('sf-speed');
function bez(a,b,c,d,t){if(t<=0)return 0;if(t>=1)return 1;if(a===b&&c===d)return t;var cx=3*a,bx=3*(c-a)-cx,ax=1-cx-bx,cy=3*b,by=3*(d-b)-cy,ay=1-cy-by;
function sx(s){return((ax*s+bx)*s+cx)*s}function dx(s){return(3*ax*s+2*bx)*s+cx}var s=t,i,e;
for(i=0;i<8;i++){e=sx(s)-t;if(Math.abs(e)<1e-7)return((ay*s+by)*s+cy)*s;var sl=dx(s);if(Math.abs(sl)<1e-6)break;s-=e/sl}
var lo=0,hi=1;s=t;for(i=0;i<40;i++){var v=sx(s);if(Math.abs(v-t)<1e-7)break;if(v<t)lo=s;else hi=s;s=(lo+hi)/2}return((ay*s+by)*s+cy)*s}
function paint(t){
for(var i=0;i<data.items.length;i++){var it=data.items[i],el=els[it.i];if(!el)continue;var p=t<=it.s?0:t>=it.e?1:bez(it.b[0],it.b[1],it.b[2],it.b[3],(t-it.s)/(it.e-it.s));
el.style.strokeDashoffset=String(100*(1-p));el.style.visibility=p>0?'visible':'hidden'}
if(bar)bar.value=String(Math.min(t,data.total))}
els.forEach(function(el){el.setAttribute('stroke-dasharray','100 200')});
var clock=0,last=null,running=false,raf=0;
function wrap(t){if(data.loop&&loopBox.checked&&data.cycle>0)return t%data.cycle;return Math.min(t,data.total)}
function frame(now){if(!running)return;if(last===null)last=now;clock+=(now-last)/1000*parseFloat(speedSel.value);last=now;
var t=wrap(clock);paint(t);if(!(data.loop&&loopBox.checked)&&clock>=data.total){running=false;play.textContent='Replay';return}raf=requestAnimationFrame(frame)}
function start(){if(!(data.loop&&loopBox.checked)&&clock>=data.total)clock=0;running=true;last=null;play.textContent='Pause';raf=requestAnimationFrame(frame)}
function stop(){running=false;cancelAnimationFrame(raf);play.textContent='Play'}
play.addEventListener('click',function(){running?stop():start()});
bar.max=String(data.total);bar.addEventListener('input',function(){stop();clock=parseFloat(bar.value);paint(clock)});
document.getElementById('sf-restart').addEventListener('click',function(){clock=0;paint(0);start()});
if(reduce){paint(data.total);play.textContent='Play'}else{paint(0);start()}
})();`;

/** Standalone HTML player: deterministic time-based JavaScript engine with play / pause / scrub / loop / speed. */
export function htmlPlayer(frame: ExportFrame, typography: string, staticDrawing: DrawingMarkup, loop: boolean, title = 'ShapeForge drawing'): string {
  // the player addresses elements by visible order (data-sf-reveal), not by position in the input list
  const ordered = staticDrawing.schedule.items.map((item, order) => ({ i: order, s: Number(item.start.toFixed(4)), e: Number(item.end.toFixed(4)), b: easingDef(item.easing).bezier }));
  const data = JSON.stringify({ items: ordered, total: Number(staticDrawing.schedule.total.toFixed(4)), cycle: Number(staticDrawing.schedule.cycle.toFixed(4)), loop });
  const svg = svgDocument(frame, typography, staticDrawing);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeXml(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;gap:12px;background:#14171b;color:#cfd6dd;font:13px system-ui,sans-serif}
figure{margin:0;padding:16px;max-width:min(96vw,1100px)}svg{display:block;width:100%;height:auto;overflow:visible}
.sf-controls{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:center;padding:0 16px 20px}.sf-controls input[type=range]{width:min(60vw,360px)}
.sf-controls button,.sf-controls select{background:#252a31;color:inherit;border:1px solid #39414a;border-radius:8px;padding:8px 12px;font:inherit}</style></head>
<body><figure>${svg}</figure>
<div class="sf-controls"><button id="sf-play" type="button">Pause</button><button id="sf-restart" type="button">Restart</button>
<input id="sf-scrub" type="range" min="0" max="${Number(staticDrawing.schedule.total.toFixed(3))}" step="0.001" value="0" aria-label="Scrub animation">
<label><input id="sf-loop" type="checkbox"${loop ? ' checked' : ''}> Loop</label>
<select id="sf-speed" aria-label="Speed"><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option></select></div>
<script type="application/json" id="sf-data">${data}</script>
<script>${PLAYER_SCRIPT}</script></body></html>`;
}
