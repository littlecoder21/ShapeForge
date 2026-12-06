/* Builds src/gradient/net/netRuntime.js: the script that "Code" exports of a grid mesh carry.
 *
 * The runtime is NOT a second implementation of the mesh renderer. It is the studio's own renderer (net/raster.ts and everything it
 * imports) bundled with the page-side glue in net/netRuntimeEntry.ts, so an exported page draws exactly what the studio draws.
 *
 *   node scripts/buildNetRuntime.mjs        rebuild (only writes the file when the result changed)
 *
 * `npm run dev` and `npm run build` run it first (see "predev" / "prebuild" in package.json). It never fails the calling command: if
 * esbuild cannot be found the checked-in netRuntime.js is kept and a warning is printed. net/netRuntime.test.ts checks that the
 * checked-in file matches the sources. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const ENTRY = path.join(ROOT, 'src/gradient/net/netRuntimeEntry.ts');
export const OUTPUT = path.join(ROOT, 'src/gradient/net/netRuntime.js');

export const HEADER = `/* GENERATED FILE, do not edit. Built from src/gradient/net/netRuntimeEntry.ts and the studio renderer it imports by
 * scripts/buildNetRuntime.mjs (runs before \`npm run dev\` / \`npm run build\`; run \`node scripts/buildNetRuntime.mjs\` after changing the renderer). */
`;

async function loadEsbuild() {
  try { return await import('esbuild'); } catch { /* fall through */ }
  if (process.env.ESBUILD_PATH) return import(pathToFileURL(path.resolve(process.env.ESBUILD_PATH)).href);
  return null;
}

/** The runtime source, or null when esbuild is not available. */
export async function bundleNetRuntime() {
  const esbuild = await loadEsbuild();
  if (!esbuild) return null;
  const result = await esbuild.build({
    entryPoints: [ENTRY], bundle: true, write: false, format: 'iife', globalName: 'SFNet', platform: 'browser',
    target: 'es2020', minify: true, legalComments: 'none', logLevel: 'silent',
  });
  return HEADER + result.outputFiles[0].text;
}

async function main() {
  const next = await bundleNetRuntime();
  if (next === null) { console.warn('[net runtime] esbuild not found, keeping the existing netRuntime.js'); return; }
  const current = await readFile(OUTPUT, 'utf8').catch(() => '');
  if (current === next) { console.log('[net runtime] up to date'); return; }
  await writeFile(OUTPUT, next);
  console.log(`[net runtime] rebuilt netRuntime.js (${(next.length / 1024).toFixed(1)} KB)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => { console.warn('[net runtime] build skipped:', error instanceof Error ? error.message : error); });
}
