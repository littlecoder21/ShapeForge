import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyExportOptions, buildPackage, codeStats, DEFAULT_EXPORT_OPTIONS, formatBytes, minifySvg, renameCode, responsiveSvg,
  sanitizeClassName, sanitizeComponentName, slugOf, splitHtmlCss, splitReact, FORMAT_GROUPS, FORMAT_IDS,
} from './codeOptions';

const svg = `<svg width="1000px" height="600px" viewBox="0 0 1000 600" xmlns="http://www.w3.org/2000/svg">
  <svg x="0" y="0" width="283" height="173" viewBox="0 0 283 173">
    <text x="1" y="2">Hello  world</text>
  </svg>
  <path d="M0 0L10 10" fill="none" stroke="#fff" />
</svg>`;

const react = `export function Shape() {\n  return <div className="shape" />;\n}\n\n/* shape.css */\n.shape {\n  width: 100%;\n  aspect-ratio: 3 / 2;\n  clip-path: polygon(0 0, 100% 0);\n  background: #fff;\n}`;
const html = `<div class="shape"></div>\n\n<style>\n.shape {\n  width: 100%;\n  background: #fff;\n}\n</style>`;

test('every format belongs to exactly one group', () => {
  assert.equal(FORMAT_IDS.length, 8);
  assert.equal(new Set(FORMAT_IDS).size, 8);
  assert.equal(FORMAT_GROUPS.length, 3);
});

test('names are cleaned into valid class, component and file names', () => {
  assert.equal(sanitizeClassName('  My Hero Shape! '), 'my-hero-shape');
  assert.equal(sanitizeClassName('9lives'), 's-9lives');
  assert.equal(sanitizeClassName('***'), 'shape');
  assert.equal(sanitizeComponentName('hero shape-2'), 'HeroShape2');
  assert.equal(sanitizeComponentName('3d blob'), 'Shape3dBlob');
  assert.equal(sanitizeComponentName(''), 'Shape');
  assert.equal(slugOf('Blob · polygon'), 'blob-polygon');
  assert.equal(slugOf('!!!'), 'shapeforge');
});

test('minify removes line breaks and indentation but keeps spaces inside text', () => {
  const out = minifySvg(svg);
  assert.ok(!out.includes('\n'));
  assert.match(out, /<text x="1" y="2">Hello {2}world<\/text>/);
  assert.match(out, /><svg x="0"/);
  assert.ok(out.length < svg.length);
});

test('responsive drops only the root size and keeps the viewBox', () => {
  const out = responsiveSvg(svg);
  assert.doesNotMatch(out.split('\n')[0], /width=|height=/);
  assert.match(out.split('\n')[0], /viewBox="0 0 1000 600"/);
  assert.match(out, /<svg x="0" y="0" width="283" height="173"/); // the nested text frame keeps its own size
  assert.equal(responsiveSvg('<svg width="5">'), '<svg width="5">'); // no viewBox: left alone
});

test('options apply per format', () => {
  const on = { ...DEFAULT_EXPORT_OPTIONS, minify: true, responsive: true };
  assert.ok(!applyExportOptions('SVG', svg, on).includes('\n'));
  assert.equal(applyExportOptions('SVG PATH', 'd="M0 0"', on), 'd="M0 0"');
  assert.equal(applyExportOptions('JSON', '{\n  "a": 1\n}', on), '{"a":1}');
  assert.equal(applyExportOptions('JSON', '{\n  "a": 1\n}', DEFAULT_EXPORT_OPTIONS), '{\n  "a": 1\n}');
  assert.equal(applyExportOptions('JSON', 'not json', on), 'not json');
  assert.equal(applyExportOptions('SVG', svg, DEFAULT_EXPORT_OPTIONS), svg);
});

test('class and component names are renamed consistently', () => {
  const out = renameCode(react, 'hero', 'Hero Blob');
  assert.match(out, /export function HeroBlob\(\)/);
  assert.match(out, /className="hero"/);
  assert.match(out, /\n\.hero \{/);
  assert.match(out, /\/\* hero\.css \*\//);
  assert.doesNotMatch(out, /\.shape/);
  const h = renameCode(html, 'hero', 'Shape');
  assert.match(h, /class="hero"/);
  assert.match(h, /\n\.hero \{/);
  assert.equal(renameCode(html, 'shape', 'Shape'), html);
  // a different class that merely starts with "shape" is not renamed by accident
  assert.equal(renameCode('.shape-layer { top: 0 }', 'hero', 'Shape'), '.shape-layer { top: 0 }');
});

test('html and react output split into their files', () => {
  const h = splitHtmlCss(html);
  assert.equal(h.html, '<div class="shape"></div>');
  assert.match(h.css, /^\.shape \{[\s\S]*\}$/);
  const r = splitReact(react);
  assert.match(r.component, /^export function Shape\(\)/);
  assert.match(r.css, /^\.shape \{/);
  assert.deepEqual(splitHtmlCss('<b>x</b>'), { html: '<b>x</b>', css: '' });
});

test('stats and sizes', () => {
  assert.deepEqual(codeStats('a\nb'), { bytes: 3, lines: 2 });
  assert.equal(codeStats('').lines, 0);
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(40 * 1024), '40 KB');
});

const input = (extra = {}) => ({
  name: 'Hero blob', slug: 'hero-blob', svg, pageSvg: svg, json: '{\n  "a": 1\n}', pathData: 'd="M0 0"',
  clipPath: '/* note */\nclip-path: path("M0 0");', polygon: 'clip-path: polygon(0 0, 100% 0);', react, htmlCss: html,
  animated: null, options: { ...DEFAULT_EXPORT_OPTIONS, className: 'hero', componentName: 'HeroBlob' }, precision: 1, ...extra,
});

test('the package holds a runnable page, component and readme', () => {
  const files = buildPackage(input());
  assert.deepEqual(Object.keys(files).sort(), ['HeroBlob.tsx', 'README.md', 'clip-path.css', 'hero-blob-page.svg', 'hero-blob.json', 'hero-blob.svg', 'hero.css', 'index.html', 'path-data.txt', 'polygon.css', 'style.css'].sort());
  assert.match(files['index.html'], /<link rel="stylesheet" href="style.css">/);
  assert.match(files['index.html'], /<div class="hero"><\/div>/);
  assert.match(files['style.css'], /^\.hero \{/);
  assert.match(files['HeroBlob.tsx'], /export function HeroBlob/);
  assert.match(files['hero.css'], /^\.hero \{/);
  assert.doesNotMatch(files['clip-path.css'], /note/); // the explanatory comment is not repeated inside the rule
  assert.match(files['README.md'], /HeroBlob\.tsx/);
  assert.match(files['README.md'], /hero-blob\.svg/);
});

test('an animated shape gets separate html, css and script files', () => {
  const files = buildPackage(input({ animated: { html: '<div id="s"></div>', css: '#s{opacity:1}', javascript: 'console.log(1)' } }));
  assert.match(files['index.html'], /<script src="script.js"><\/script>/);
  assert.match(files['index.html'], /<div id="s"><\/div>/);
  assert.equal(files['style.css'], '#s{opacity:1}\n');
  assert.equal(files['script.js'], 'console.log(1)\n');
  assert.match(files['README.md'], /script\.js/);
});
