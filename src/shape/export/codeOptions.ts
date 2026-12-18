/* Code export for the Shape studio: format catalogue, output options and the "all files" package.
 * Pure string work (no DOM, no geometry imports) so it can be unit-tested; the sheet feeds it the generated code. */

export type CodeFormat = 'SVG' | 'PAGE SVG' | 'SVG PATH' | 'CSS PATH' | 'POLYGON' | 'REACT' | 'HTML + CSS' | 'JSON';
export type CodeLang = 'svg' | 'html' | 'css' | 'tsx' | 'json' | 'text';

export interface FormatInfo { id: CodeFormat; label: string; ext: string; mime: string; lang: CodeLang; hint: string }

export const FORMAT_INFO: Record<CodeFormat, FormatInfo> = {
  'SVG': { id: 'SVG', label: 'SVG', ext: 'svg', mime: 'image/svg+xml', lang: 'svg', hint: 'The selected shape as a standalone SVG file. Strokes, gradients and text are included.' },
  'PAGE SVG': { id: 'PAGE SVG', label: 'Page SVG', ext: 'svg', mime: 'image/svg+xml', lang: 'svg', hint: 'Every visible shape on this page in one SVG, at artboard coordinates.' },
  'SVG PATH': { id: 'SVG PATH', label: 'Path data', ext: 'txt', mime: 'text/plain', lang: 'text', hint: 'Just the d attribute, to paste into your own <path>.' },
  'CSS PATH': { id: 'CSS PATH', label: 'clip-path', ext: 'css', mime: 'text/css', lang: 'css', hint: 'A pixel-sized clip-path: path(). Size the element to the shape, or use Polygon for fluid sizing.' },
  'POLYGON': { id: 'POLYGON', label: 'Polygon', ext: 'css', mime: 'text/css', lang: 'css', hint: 'A clip-path: polygon() in % or px that scales with the element.' },
  'REACT': { id: 'REACT', label: 'React', ext: 'tsx', mime: 'text/plain', lang: 'tsx', hint: 'A React component with its CSS.' },
  'HTML + CSS': { id: 'HTML + CSS', label: 'HTML + CSS', ext: 'html', mime: 'text/html', lang: 'html', hint: 'A ready-to-open snippet. Shapes with an animation also export their CSS and JavaScript.' },
  'JSON': { id: 'JSON', label: 'JSON', ext: 'json', mime: 'application/json', lang: 'json', hint: 'The editable shape: points, handles, fill, stroke and text data.' },
};

export const FORMAT_GROUPS: { id: string; label: string; formats: CodeFormat[] }[] = [
  { id: 'vector', label: 'Vector', formats: ['SVG', 'PAGE SVG', 'SVG PATH'] },
  { id: 'css', label: 'CSS', formats: ['CSS PATH', 'POLYGON'] },
  { id: 'code', label: 'Code', formats: ['REACT', 'HTML + CSS', 'JSON'] },
];

export const FORMAT_IDS: CodeFormat[] = FORMAT_GROUPS.flatMap(group => group.formats);

export interface ExportOptions {
  /** Strip indentation and line breaks (SVG, Page SVG, JSON). */
  minify: boolean;
  /** Drop the fixed width/height of the root <svg> so it fills its container (SVG, Page SVG). */
  responsive: boolean;
  /** Class used by the HTML + CSS and React exports. */
  className: string;
  /** Component name used by the React export. */
  componentName: string;
}

export const DEFAULT_EXPORT_OPTIONS: ExportOptions = { minify: false, responsive: false, className: 'shape', componentName: 'Shape' };

export function sanitizeClassName(value: string, fallback = 'shape'): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (!cleaned) return fallback;
  return /^[a-z_]/.test(cleaned) ? cleaned : `s-${cleaned}`;
}

export function sanitizeComponentName(value: string, fallback = 'Shape'): string {
  const name = value.trim().split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join('');
  if (!name) return fallback;
  return /^\d/.test(name) ? `Shape${name}` : name;
}

export function slugOf(name: string, fallback = 'shapeforge'): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || fallback;
}

/** Removes comments and the line breaks between tags. Spaces inside a line (text content) are never touched. */
export function minifySvg(code: string): string {
  return code.replace(/<!--[\s\S]*?-->/g, '').replace(/>[ \t]*\r?\n\s*</g, '><').replace(/\s*\r?\n\s*/g, ' ').trim();
}

/** Takes the fixed size off the root <svg> so the file scales with its container (its viewBox keeps the proportions). */
export function responsiveSvg(code: string): string {
  return code.replace(/<svg\b[^>]*>/, tag => (/\sviewBox="/.test(tag) ? tag.replace(/\s+(?:width|height)="[^"]*"/g, '') : tag));
}

/** Renames the CSS class and the React component of the HTML + CSS / React exports. */
export function renameCode(code: string, className: string, componentName: string): string {
  const cls = sanitizeClassName(className), component = sanitizeComponentName(componentName);
  let out = code;
  if (cls !== 'shape') {
    out = out
      .replace(/(class(?:Name)?=")shape(?=[" ])/g, `$1${cls}`)
      .replace(/(^|\n)\.shape(?![\w-])/g, `$1.${cls}`)
      .replace('/* shape.css */', `/* ${cls}.css */`);
  }
  if (component !== 'Shape') out = out.replace(/export function Shape\(/, `export function ${component}(`);
  return out;
}

export function applyExportOptions(format: CodeFormat, code: string, options: ExportOptions): string {
  if (format === 'SVG' || format === 'PAGE SVG') {
    let out = code;
    if (options.responsive) out = responsiveSvg(out);
    if (options.minify) out = minifySvg(out);
    return out;
  }
  if (format === 'JSON') {
    if (!options.minify) return code;
    try { return JSON.stringify(JSON.parse(code)); } catch { return code; }
  }
  if (format === 'REACT' || format === 'HTML + CSS') return renameCode(code, options.className, options.componentName);
  return code;
}

export function codeStats(text: string): { bytes: number; lines: number } {
  const bytes = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length;
  return { bytes, lines: text ? text.split('\n').length : 0 };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface AnimatedParts { html: string; css: string; javascript: string }

/** HTML + CSS output is `<markup>\n\n<style>…</style>`; the package wants them as separate files. */
export function splitHtmlCss(code: string): { html: string; css: string } {
  const match = code.match(/^([\s\S]*?)\s*<style>\n?([\s\S]*?)\n?<\/style>\s*$/);
  return match ? { html: match[1].trim(), css: match[2].trim() } : { html: code.trim(), css: '' };
}

/** React output is `<component>\n\n/* shape.css *\/\n<css>`. */
export function splitReact(code: string): { component: string; css: string } {
  const at = code.search(/\n\n\/\* [\w-]+\.css \*\/\n/);
  if (at < 0) return { component: code.trim(), css: '' };
  return { component: code.slice(0, at).trim(), css: code.slice(at).replace(/^\n\n\/\* [\w-]+\.css \*\/\n/, '').trim() };
}

const page = (title: string, head: string, body: string) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/[<>&]/g, '')}</title>
${head}
</head>
<body>
${body}
</body>
</html>
`;

export interface PackageInput {
  name: string;
  slug: string;
  svg: string;
  pageSvg: string;
  json: string;
  pathData: string;
  clipPath: string;
  polygon: string;
  react: string;
  htmlCss: string;
  animated: AnimatedParts | null;
  options: ExportOptions;
  precision: number;
}

/** Everything the sheet can show, as named files (the "All files" zip and its README). */
export function buildPackage(input: PackageInput): Record<string, string> {
  const { options } = input;
  const cls = sanitizeClassName(options.className), component = sanitizeComponentName(options.componentName);
  const files: Record<string, string> = {};
  const svg = applyExportOptions('SVG', input.svg, options);
  const pageSvg = applyExportOptions('PAGE SVG', input.pageSvg, options);
  files[`${input.slug}.svg`] = `${svg}\n`;
  files[`${input.slug}-page.svg`] = `${pageSvg}\n`;
  files[`${input.slug}.json`] = `${applyExportOptions('JSON', input.json, options)}\n`;
  files['path-data.txt'] = `${input.pathData}\n`;
  files['clip-path.css'] = `.${cls}-clip {\n  ${input.clipPath.replace(/^\/\*[\s\S]*?\*\/\n/, '')}\n}\n`;
  files['polygon.css'] = `.${cls}-polygon {\n  ${input.polygon}\n}\n`;

  if (input.animated) {
    files['index.html'] = page(input.name, '<link rel="stylesheet" href="style.css">', `${input.animated.html}\n<script src="script.js"></script>`);
    files['style.css'] = `${input.animated.css}\n`;
    files['script.js'] = `${input.animated.javascript}\n`;
  } else {
    const parts = splitHtmlCss(renameCode(input.htmlCss, cls, component));
    files['index.html'] = page(input.name, parts.css ? '<link rel="stylesheet" href="style.css">' : '', parts.html);
    if (parts.css) files['style.css'] = `${parts.css}\n`;
  }

  const react = splitReact(renameCode(input.react, cls, component));
  files[`${component}.tsx`] = `${react.component}\n`;
  if (react.css) files[`${cls}.css`] = `${react.css}\n`;

  files['README.md'] = readme(input, Object.keys(files), cls, component);
  return files;
}

function readme(input: PackageInput, names: string[], cls: string, component: string): string {
  const info: Record<string, string> = {
    [`${input.slug}.svg`]: 'the selected shape as a standalone SVG',
    [`${input.slug}-page.svg`]: 'every visible shape on the page in one SVG',
    [`${input.slug}.json`]: 'the editable shape data',
    'path-data.txt': 'the path data (the d attribute)',
    'clip-path.css': 'a pixel-sized clip-path: path() rule',
    'polygon.css': 'a fluid clip-path: polygon() rule',
    'index.html': input.animated ? 'a ready-to-open page with the animated shape' : 'a ready-to-open page with the shape',
    'style.css': 'the page styles',
    'script.js': 'the animation script',
    [`${component}.tsx`]: `the React component <${component} />`,
    [`${cls}.css`]: 'the styles for the React component',
  };
  const list = names.filter(name => name !== 'README.md').map(name => `- \`${name}\` — ${info[name] ?? 'export file'}`).join('\n');
  return `# ${input.name}

Exported from ShapeForge (precision ${input.precision}).

## Files

${list}

## Use it

- **Plain page:** open \`index.html\` in a browser${input.animated ? ' (keep \`style.css\` and \`script.js\` next to it)' : ''}.
- **Inline SVG:** paste the contents of \`${input.slug}.svg\` into your HTML. Pick "Responsive" in the export options to let it fill its container.
- **React:** copy \`${component}.tsx\` and \`${cls}.css\` into your project and \`import { ${component} } from './${component}'\`.
- **Clip an element:** add the rule from \`polygon.css\` (fluid) or \`clip-path.css\` (fixed pixel size) to your own element.
`;
}
