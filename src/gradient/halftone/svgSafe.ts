import type { SvgParts, SvgReport } from './types';

/* ═══════════ Safe SVG import ═══════════
 * An uploaded SVG is untrusted markup. This module is DOM-free: it tokenises the text itself and rebuilds the document from an
 * ALLOWLIST of elements and attributes, so nothing that is not known to be inert can survive:
 *   · scripts, event handlers (on*), <foreignObject>, <iframe>/<object>/<embed>, animation (SMIL can rewrite href), <link>, <meta>
 *   · every external reference — only `#fragment` links and embedded png / jpeg / webp / gif data URLs are kept
 *   · DOCTYPE / ENTITY declarations (so no entity expansion and no external entities), processing instructions, comments
 *   · CSS that imports, loads fonts or references anything but `url(#id)`
 * What is kept is the artwork: paths, shapes, groups, text, gradients, patterns, clips, masks, markers, filters, <use>, <style>.
 * The result is still the ORIGINAL VECTOR — it is stored as SVG text and only ever rasterised, at a chosen resolution, for sampling.
 */

export const MAX_SVG_CHARS = 6_000_000;
const MAX_ELEMENTS = 60_000, MAX_DEPTH = 80, MAX_STYLE = 250_000, MAX_ATTR = 1_500_000;

const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'switch', 'a',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
  'text', 'tspan', 'textpath', 'title', 'desc',
  'lineargradient', 'radialgradient', 'stop', 'pattern', 'clippath', 'mask', 'marker', 'style',
  'filter', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap',
  'fedistantlight', 'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr', 'fegaussianblur', 'feimage', 'femerge', 'femergenode',
  'femorphology', 'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence',
]);
/** subtrees dropped whole (the reason is counted in the report) */
const DROP: Record<string, keyof SvgReport['removed']> = {
  script: 'scripts', foreignobject: 'foreign', iframe: 'foreign', object: 'foreign', embed: 'foreign', audio: 'foreign', video: 'foreign', canvas: 'foreign', applet: 'foreign',
  animate: 'animation', animatemotion: 'animation', animatetransform: 'animation', animatecolor: 'animation', set: 'animation', discard: 'animation', mpath: 'animation',
  link: 'external', meta: 'other', base: 'external', metadata: 'other', handler: 'scripts', listener: 'scripts',
};
/** element names whose children are text */
const TEXTY = new Set(['text', 'tspan', 'textpath', 'title', 'desc']);

const ATTRS = new Set((
  'id class style transform viewBox preserveAspectRatio width height x y cx cy r rx ry x1 y1 x2 y2 d points pathLength ' +
  'fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset ' +
  'opacity clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits filter marker-start marker-mid marker-end markerWidth markerHeight markerUnits refX refY orient ' +
  'font-family font-size font-weight font-style font-variant font-stretch text-anchor dx dy rotate textLength lengthAdjust letter-spacing word-spacing text-decoration dominant-baseline baseline-shift ' +
  'direction unicode-bidi writing-mode startOffset method spacing side offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod fx fy fr ' +
  'patternUnits patternContentUnits patternTransform visibility display color mix-blend-mode isolation vector-effect shape-rendering paint-order ' +
  'in in2 result type values mode operator k1 k2 k3 k4 scale xChannelSelector yChannelSelector baseFrequency numOctaves seed stitchTiles tableValues slope intercept amplitude exponent ' +
  'azimuth elevation surfaceScale diffuseConstant specularConstant specularExponent kernelMatrix order divisor bias targetX targetY edgeMode preserveAlpha radius stdDeviation ' +
  'flood-color flood-opacity lighting-color color-interpolation-filters filterUnits primitiveUnits z limitingConeAngle pointsAtX pointsAtY pointsAtZ kernelUnitLength dx dy ' +
  'version xml:space xml:lang lang'
).split(/\s+/).map(a => [a.toLowerCase(), a] as const)) as unknown as Map<string, string>;
const ATTR_CANON = new Map<string, string>([...(ATTRS as unknown as Iterable<[string, string]>)]);
const URL_ATTRS = new Set(['fill', 'stroke', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid', 'marker-end', 'style', 'flood-color', 'lighting-color', 'stop-color']);

interface Node { name: string; attrs: [string, string][]; kids: (Node | string)[]; parent: Node | null }

const SAFE_DATA_IMG = /^data:image\/(?:png|jpe?g|webp|gif)(?:;[a-z0-9=._+-]+)*;base64,[a-z0-9+/=\s]+$/i;
/** an href is allowed only when it points inside the document, or (for <image>) embeds a raster */
function safeHref(v: string, allowData: boolean): boolean {
  const s = v.trim();
  return (/^#[^\s'"()<>]+$/.test(s)) || (allowData && SAFE_DATA_IMG.test(s));
}
const ZERO_WIDTH = String.fromCharCode(0x200b, 0x200c, 0x200d, 0x200e, 0x200f);
const CTL_RE = new RegExp('[\\x00-\\x20\\x7f-\\x9f\\s' + ZERO_WIDTH + ']+', 'g');
const stripCtl = (s: string) => s.replace(CTL_RE, '');
const BAD_SCHEME = /(?:java|vb)script:|data:text|data:application|livescript:|mocha:/i;

/** CSS values: keep only `url(#id)` references; anything that could fetch or execute is removed with its declaration */
function cleanDeclarations(css: string, counts: SvgReport['removed']): string {
  return css.split(';').map(d => d.trim()).filter(Boolean).filter(d => {
    const flat = stripCtl(d).toLowerCase();
    if (/expression\(|behavior:|-moz-binding|@import|image-set\(|src:|image\(/.test(flat) || BAD_SCHEME.test(flat)) { counts.other++; return false; }
    const urls = d.match(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi) ?? [];
    if (urls.length !== (d.match(/url\(/gi) ?? []).length) { counts.external++; return false; }
    for (const u of urls) { const inner = u.replace(/^url\(\s*['"]?/i, '').replace(/['"]?\s*\)$/, '').trim(); if (!inner.startsWith('#')) { counts.external++; return false; } }
    return true;
  }).join(';');
}
function cleanStyleSheet(css: string, counts: SvgReport['removed']): string {
  let s = css.replace(/\/\*[\s\S]*?\*\//g, '');
  s = s.replace(/@(?:import|charset|namespace|font-face)\b[^;{]*(?:;|\{[^}]*\})/gi, () => { counts.external++; return ''; });
  // rules: selector { declarations } — rebuild with cleaned declarations; @media/@supports blocks are flattened away
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith('@')) continue;
    if (/[<>]/.test(sel.replace(/\s*>\s*/g, ' '))) continue;
    const body = cleanDeclarations(m[2], counts);
    if (body) out.push(`${sel}{${body}}`);
  }
  return out.join('\n').slice(0, MAX_STYLE);
}
const cleanAttr = (name: string, value: string, counts: SvgReport['removed']): string | null => {
  const flat = stripCtl(value).toLowerCase();
  if (BAD_SCHEME.test(flat)) { counts.scripts++; return null; }
  if (name === 'style') { const c = cleanDeclarations(value, counts); return c || null; }
  if (URL_ATTRS.has(name) && /url\(/i.test(value)) {
    const m = value.match(/url\(\s*(['"]?)([^'")]*)\1\s*\)/i);
    if (!m || !m[2].trim().startsWith('#') || (value.match(/url\(/gi) ?? []).length > 1) { counts.external++; return null; }
  }
  return value;
};

const escText = (s: string) => s.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;');

/** a forgiving tokenizer: yields tags (with quote-aware attribute parsing) and text; skips comments, PIs, DOCTYPE and CDATA wrappers */
function tokenize(src: string, counts: SvgReport['removed']): ({ t: 'open' | 'close' | 'self'; name: string; attrs: [string, string][] } | { t: 'text'; v: string })[] {
  const out: ReturnType<typeof tokenize> = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { out.push({ t: 'text', v: src.slice(i) }); break; }
    if (lt > i) out.push({ t: 'text', v: src.slice(i, lt) });
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<![CDATA[', lt)) { const e = src.indexOf(']]>', lt + 9); out.push({ t: 'text', v: src.slice(lt + 9, e < 0 ? n : e) }); i = e < 0 ? n : e + 3; continue; }
    if (src.startsWith('<!', lt)) {
      // DOCTYPE, possibly with an internal subset [...] — dropped entirely, entities are never defined or expanded
      counts.other++;
      let depth = 0, j = lt + 2;
      for (; j < n; j++) { const c = src[j]; if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break; }
      i = j + 1; continue;
    }
    if (src.startsWith('<?', lt)) { const e = src.indexOf('?>', lt + 2); i = e < 0 ? n : e + 2; continue; }
    // a tag
    let j = lt + 1;
    const closing = src[j] === '/';
    if (closing) j++;
    const ns = j;
    while (j < n && !/[\s/>]/.test(src[j])) j++;
    const rawName = src.slice(ns, j);
    if (!/^[a-zA-Z][\w:.-]*$/.test(rawName)) { out.push({ t: 'text', v: '<' }); i = lt + 1; continue; }
    const attrs: [string, string][] = [];
    let self = false;
    while (j < n) {
      while (j < n && /\s/.test(src[j])) j++;
      if (j >= n) break;
      if (src[j] === '>') { j++; break; }
      if (src[j] === '/') { if (src[j + 1] === '>') { self = true; j += 2; break; } j++; continue; }
      const as = j;
      while (j < n && !/[\s=/>]/.test(src[j])) j++;
      const an = src.slice(as, j);
      while (j < n && /\s/.test(src[j])) j++;
      let val = '';
      if (src[j] === '=') {
        j++;
        while (j < n && /\s/.test(src[j])) j++;
        const q = src[j];
        if (q === '"' || q === "'") { const e = src.indexOf(q, j + 1); val = src.slice(j + 1, e < 0 ? n : e); j = e < 0 ? n : e + 1; }
        else { const vs = j; while (j < n && !/[\s>]/.test(src[j])) j++; val = src.slice(vs, j); }
      }
      if (an) attrs.push([an, val]);
      if (attrs.length > 400) break;
    }
    out.push({ t: closing ? 'close' : self ? 'self' : 'open', name: rawName, attrs });
    i = j;
  }
  return out;
}

const decodeEntities = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-f]{1,6});/gi, (m, e: string) => {
  if (e[0] !== '#') return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()] ?? m;
  const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return code > 0 && code < 0x110000 && !(code >= 0xd800 && code < 0xe000) ? String.fromCodePoint(code) : '';
});

const NAMED: Record<string, string> = { black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', orange: '#ffa500', purple: '#800080', gray: '#808080', grey: '#808080', pink: '#ffc0cb', brown: '#a52a2a', cyan: '#00ffff', magenta: '#ff00ff', navy: '#000080', teal: '#008080', lime: '#00ff00', maroon: '#800000', silver: '#c0c0c0', gold: '#ffd700' };
function normColor(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  const m = s.match(/^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/);
  if (m) { const c = [m[1], m[2], m[3]].map(x => Math.max(0, Math.min(255, Math.round(x.endsWith('%') ? parseFloat(x) * 2.55 : parseFloat(x))))); return `#${c.map(x => x.toString(16).padStart(2, '0')).join('')}`; }
  return NAMED[s] ?? null;
}

const UNIT: Record<string, number> = { px: 1, pt: 4 / 3, pc: 16, mm: 3.7795, cm: 37.795, in: 96, '': 1 };
const lengthPx = (v: string | undefined): number | null => {
  if (!v) return null;
  const m = v.trim().match(/^([+-]?[\d.]+(?:e[+-]?\d+)?)\s*([a-z%]*)$/i);
  if (!m || m[2] === '%') return null;
  const k = UNIT[m[2].toLowerCase()];
  const n = parseFloat(m[1]) * (k ?? NaN);
  return Number.isFinite(n) && n > 0 ? n : null;
};

export interface SanitizedSvg { svg: string; report: SvgReport; viewBox: [number, number, number, number] }

/** Parse, filter and re-serialise an SVG. Throws (with a message fit for the UI) when the text is not an SVG or is too large. */
export function sanitizeSvg(text: string): SanitizedSvg {
  if (text.length > MAX_SVG_CHARS) throw new Error(`That SVG is too large (${(text.length / 1e6).toFixed(1)} MB, limit ${MAX_SVG_CHARS / 1e6} MB)`);
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!/<svg[\s>/]/i.test(src)) throw new Error('That file is not a valid SVG');
  const counts: SvgReport['removed'] = { scripts: 0, handlers: 0, external: 0, foreign: 0, animation: 0, other: 0 };
  const warnings: string[] = [];
  const colors = new Set<string>();
  const stats = { elements: 0, shapes: 0, groups: 0, hasText: false, hasStroke: false, hasGradient: false, hasFilter: false, hasMaskOrClip: false, hasImage: false };

  const root: Node = { name: '#root', attrs: [], kids: [], parent: null };
  let cur = root, depth = 0, dropDepth = 0, dropName = '', svgRoot: Node | null = null, truncated = false;
  const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

  const noteColor = (v: string) => { const c = normColor(v); if (c && colors.size < 24) colors.add(c); };
  const buildAttrs = (name: string, raw: [string, string][]): [string, string][] => {
    const out: [string, string][] = [];
    for (const [rn, rv] of raw) {
      const ln = rn.toLowerCase();
      if (ln.startsWith('on')) { counts.handlers++; continue; }
      const v = decodeEntities(rv);
      if (v.length > MAX_ATTR) { counts.other++; continue; }
      if (ln === 'href' || ln === 'xlink:href') {
        if (!(name === 'use' || name === 'image' || name === 'lineargradient' || name === 'radialgradient' || name === 'pattern' || name === 'filter' || name === 'textpath' || name === 'a' || name === 'feimage')) { counts.external++; continue; }
        if (name === 'a') continue;                                    // links are meaningless in an exported sample
        if (!safeHref(v, name === 'image' || name === 'feimage')) { counts.external++; continue; }
        out.push(['href', v.trim()]); continue;
      }
      if (ln === 'xmlns' || ln === 'xmlns:xlink' || ln.startsWith('xmlns:') || ln.startsWith('data-') || ln.includes(':') && ln !== 'xml:space' && ln !== 'xml:lang') { continue; }
      const canon = ATTR_CANON.get(ln);
      if (!canon) { continue; }
      const cleaned = cleanAttr(canon, v, counts);
      if (cleaned === null) continue;
      out.push([canon, cleaned]);
      if (canon === 'fill' || canon === 'stroke' || canon === 'stop-color') { if (canon === 'stroke' && cleaned !== 'none') stats.hasStroke = true; noteColor(cleaned); }
      if (canon === 'style') { for (const d of cleaned.split(';')) { const [k, val] = d.split(':'); if (k && val && /^(fill|stroke|stop-color)$/.test(k.trim().toLowerCase())) { noteColor(val); if (k.trim().toLowerCase() === 'stroke' && val.trim() !== 'none') stats.hasStroke = true; } } }
    }
    return out;
  };

  for (const tok of tokenize(src, counts)) {
    if (tok.t === 'text') {
      if (dropDepth > 0 || cur === root) continue;
      if (cur.name === 'style') { cur.kids.push(tok.v); continue; }
      if (TEXTY.has(cur.name) && tok.v.length) cur.kids.push(tok.v);
      continue;
    }
    const name = tok.name.replace(/^svg:/i, '').toLowerCase();
    if (tok.t === 'close') {
      if (dropDepth > 0) { if (name === dropName) { dropDepth--; } continue; }
      // close the nearest matching open element (tolerates sloppy nesting)
      let n: Node | null = cur;
      while (n && n !== root && n.name !== name) n = n.parent;
      if (n && n !== root) { cur = n.parent ?? root; depth = Math.max(0, depth - 1); }
      continue;
    }
    if (dropDepth > 0) { if (tok.t === 'open' && name === dropName) dropDepth++; continue; }
    if (stats.elements >= MAX_ELEMENTS) { truncated = true; break; }
    const why = DROP[name];
    if (why || !ELEMENTS.has(name)) {
      if (why) counts[why]++; else counts.other++;
      if (tok.t === 'open') { dropDepth = 1; dropName = name; }
      continue;
    }
    if (name === 'svg' && !svgRoot && cur !== root) { /* nested <svg> is allowed */ }
    if (depth >= MAX_DEPTH) { counts.other++; if (tok.t === 'open') { dropDepth = 1; dropName = name; } continue; }
    const attrs = buildAttrs(name, tok.attrs);
    if ((name === 'image' || name === 'feimage') && !attrs.some(a => a[0] === 'href')) { counts.external++; if (tok.t === 'open') { dropDepth = 1; dropName = name; } continue; }
    if (name === 'use' && !attrs.some(a => a[0] === 'href')) { counts.external++; if (tok.t === 'open') { dropDepth = 1; dropName = name; } continue; }
    const node: Node = { name, attrs, kids: [], parent: cur };
    cur.kids.push(node);
    stats.elements++;
    if (SHAPES.has(name)) stats.shapes++;
    if (name === 'g' || name === 'symbol') stats.groups++;
    if (name === 'text' || name === 'tspan' || name === 'textpath') stats.hasText = true;
    if (name === 'lineargradient' || name === 'radialgradient') stats.hasGradient = true;
    if (name === 'filter') stats.hasFilter = true;
    if (name === 'mask' || name === 'clippath') stats.hasMaskOrClip = true;
    if (name === 'image') stats.hasImage = true;
    if (name === 'svg' && !svgRoot && cur === root) svgRoot = node;
    if (tok.t === 'open') { cur = node; depth++; }
  }
  if (!svgRoot) throw new Error('That file is not a valid SVG');
  if (truncated) warnings.push(`Very large drawing: only the first ${MAX_ELEMENTS.toLocaleString()} elements were kept`);

  // ── geometry of the root ──
  const get = (n: Node, a: string) => n.attrs.find(x => x[0] === a)?.[1];
  let vb: [number, number, number, number] | null = null;
  const vbRaw = get(svgRoot, 'viewBox');
  if (vbRaw) { const p = vbRaw.trim().split(/[\s,]+/).map(Number); if (p.length === 4 && p.every(Number.isFinite) && p[2] > 0 && p[3] > 0) vb = [p[0], p[1], p[2], p[3]]; }
  const wpx = lengthPx(get(svgRoot, 'width')), hpx = lengthPx(get(svgRoot, 'height'));
  if (!vb) {
    if (wpx && hpx) vb = [0, 0, wpx, hpx];
    else { vb = [0, 0, wpx ?? 300, hpx ?? 150]; warnings.push('No viewBox or size found — the browser default of 300 × 150 was assumed; set the crop or zoom if the artwork is cut off'); }
  }
  svgRoot.attrs = svgRoot.attrs.filter(a => !['viewBox', 'width', 'height', 'x', 'y', 'preserveAspectRatio'].includes(a[0]));
  const usesHref = (n: Node | string): boolean => typeof n !== 'string' && (n.attrs.some(a => a[0] === 'href') || n.kids.some(usesHref));
  const head = `<svg xmlns="http://www.w3.org/2000/svg"${usesHref(svgRoot) ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : ''} viewBox="${vb.map(v => +v.toFixed(4)).join(' ')}" width="${+vb[2].toFixed(3)}" height="${+vb[3].toFixed(3)}" preserveAspectRatio="xMidYMid meet"`;

  const ser = (n: Node | string, isRoot = false): string => {
    if (typeof n === 'string') return escText(n);
    const attrs = n.attrs.map(([k, v]) => ` ${k === 'href' ? 'xlink:href' : k}="${escAttr(v)}"`).join('');
    if (n.name === 'style') {
      const css = cleanStyleSheet(n.kids.map(k => (typeof k === 'string' ? k : '')).join(''), counts);
      return css ? `<style>${css.replace(/</g, '')}</style>` : '';
    }
    const inner = n.kids.map(k => ser(k)).join('');
    const tag = n.name === 'textpath' ? 'textPath' : n.name === 'clippath' ? 'clipPath' : n.name === 'lineargradient' ? 'linearGradient' : n.name === 'radialgradient' ? 'radialGradient'
      : n.name.startsWith('fe') ? CAMEL[n.name] ?? n.name : n.name;
    const open = isRoot ? `${head}${attrs}` : `<${tag}${attrs}`;
    return inner ? `${open}${isRoot ? '' : ''}>${inner}</${isRoot ? 'svg' : tag}>` : isRoot ? `${open}></svg>` : `${open}/>`;
  };
  const svg = ser(svgRoot, true);
  if (stats.elements === 0 || stats.elements === 1 && stats.shapes === 0 && !stats.hasText && !stats.hasImage) warnings.push('This SVG contains no drawable shapes');
  if (stats.hasFilter) warnings.push('Filters are rendered by the browser into the source raster; they are not converted to geometry');
  if (stats.hasText) warnings.push('Text is rendered with the fonts available in this browser — convert text to outlines for portable results');
  return {
    svg, viewBox: vb,
    report: { viewBox: vb, elements: stats.elements, shapes: stats.shapes, groups: stats.groups, hasText: stats.hasText, hasStroke: stats.hasStroke, hasGradient: stats.hasGradient, hasFilter: stats.hasFilter, hasMaskOrClip: stats.hasMaskOrClip, hasImage: stats.hasImage, colors: [...colors], removed: counts, warnings },
  };
}
const CAMEL: Record<string, string> = {
  feblend: 'feBlend', fecolormatrix: 'feColorMatrix', fecomponenttransfer: 'feComponentTransfer', fecomposite: 'feComposite', feconvolvematrix: 'feConvolveMatrix', fediffuselighting: 'feDiffuseLighting',
  fedisplacementmap: 'feDisplacementMap', fedistantlight: 'feDistantLight', fedropshadow: 'feDropShadow', feflood: 'feFlood', fefunca: 'feFuncA', fefuncb: 'feFuncB', fefuncg: 'feFuncG', fefuncr: 'feFuncR',
  fegaussianblur: 'feGaussianBlur', feimage: 'feImage', femerge: 'feMerge', femergenode: 'feMergeNode', femorphology: 'feMorphology', feoffset: 'feOffset', fepointlight: 'fePointLight',
  fespecularlighting: 'feSpecularLighting', fespotlight: 'feSpotLight', fetile: 'feTile', feturbulence: 'feTurbulence',
};

export const hasRemovals = (r: SvgReport['removed']) => r.scripts + r.handlers + r.external + r.foreign + r.animation > 0;
export function describeRemovals(r: SvgReport['removed']): string {
  const parts: string[] = [];
  if (r.scripts) parts.push(`${r.scripts} script${r.scripts > 1 ? 's' : ''}`);
  if (r.handlers) parts.push(`${r.handlers} event handler${r.handlers > 1 ? 's' : ''}`);
  if (r.external) parts.push(`${r.external} external reference${r.external > 1 ? 's' : ''}`);
  if (r.foreign) parts.push(`${r.foreign} embedded page element${r.foreign > 1 ? 's' : ''}`);
  if (r.animation) parts.push(`${r.animation} animation${r.animation > 1 ? 's' : ''}`);
  return parts.join(', ');
}

/* ───────────── storage form ───────────── */

export const svgToDataUrl = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
export function svgFromDataUrl(url: string): string {
  const m = url.match(/^data:image\/svg\+xml(?:;[^,]*)?,/i);
  if (!m) throw new Error('Not an SVG data URL');
  const body = url.slice(m[0].length);
  if (/;base64/i.test(m[0])) {
    const bin = atob(body);
    return new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));
  }
  try { return decodeURIComponent(body); } catch { return body; }
}
export const isSvgDataUrl = (url: string) => /^data:image\/svg\+xml/i.test(url);

/** SVG data URLs this session has already cleaned, compared by exact content (never by a flag stored in the project, which pasted JSON could fake).
 *  Cleaned output is a fixed point of the sanitiser, so a verified string is not parsed again every time a document is normalised. */
const verified = new Set<string>();
export const isVerifiedSvgUrl = (url: string) => verified.has(url);
export function markVerifiedSvgUrl(url: string) {
  if (verified.size >= 16) verified.delete(verified.values().next().value as string);
  verified.add(url);
}

/** Re-run the sanitiser over stored SVG data (projects, pasted JSON, presets): the stored form is never trusted. */
export function sanitizeSvgDataUrl(url: string): { url: string; report: SvgReport } | null {
  try {
    const s = sanitizeSvg(svgFromDataUrl(url)), clean = svgToDataUrl(s.svg);
    markVerifiedSvgUrl(clean);
    return { url: clean, report: s.report };
  } catch { return null; }
}

/* ───────────── raster preparation ───────────── */

const ROOT_RE = /^<svg\b([^>]*)>/;
/** The markup that is handed to the browser's image decoder: explicit size, a (possibly cropped) viewBox, and an optional fills-only / strokes-only view. */
export function prepareSvgForRaster(svg: string, o: { viewBox: [number, number, number, number]; width: number; height: number; parts: SvgParts }): string {
  const m = svg.match(ROOT_RE);
  if (!m) return svg;
  const keep = [...m[1].matchAll(/\s([a-zA-Z:-]+)="([^"]*)"/g)].filter(a => !['viewBox', 'width', 'height', 'preserveAspectRatio'].includes(a[1])).map(a => ` ${a[1]}="${a[2]}"`).join('');
  const head = `<svg${keep} viewBox="${o.viewBox.map(v => +v.toFixed(4)).join(' ')}" width="${Math.max(1, Math.round(o.width))}" height="${Math.max(1, Math.round(o.height))}" preserveAspectRatio="none">`;
  // appearance overrides apply to drawn artwork only — never to what is inside <defs>, masks, clip paths, patterns or markers, where it would change how they work
  const drawn = 'path,rect,circle,ellipse,line,polyline,polygon,text,tspan,textPath';
  const sel = drawn.split(',').map(t => `${t}:not(defs *):not(mask *):not(clipPath *):not(pattern *):not(marker *):not(symbol *)`).join(',');
  const style = o.parts === 'fill' ? `<style>${sel}{stroke:none!important}</style>` : o.parts === 'stroke' ? `<style>${sel}{fill:none!important}</style>` : '';
  return head + style + svg.slice(m[0].length);
}
