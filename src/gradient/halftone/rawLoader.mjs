/* Test-only helper: lets plain Node run modules that use Vite's `import x from './file?raw'`.
 *   npx tsx --import ./src/gradient/halftone/rawLoader.mjs --test src/gradient/halftone/halftone.test.ts
 * (Vite / Vitest do this natively; this is only for running the tests without them.) */
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
export async function resolve(specifier, context, next) {
  if (specifier.endsWith('?raw')) {
    const r = await next(specifier.slice(0, -4), context);
    return { ...r, url: r.url + '?raw', shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url.endsWith('?raw')) {
    const text = await readFile(fileURLToPath(url.slice(0, -4)), 'utf8');
    return { format: 'module', source: 'export default ' + JSON.stringify(text) + ';', shortCircuit: true };
  }
  return next(url, context);
}
`), import.meta.url);
