/* Builds src/gradient/halftone/halftoneRuntime.js, the renderer carried by animated halftone code exports.
 * Run after changing halftoneRuntimeEntry.ts or any renderer module it imports. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const entry = path.join(root, 'src/gradient/halftone/halftoneRuntimeEntry.ts');
const output = path.join(root, 'src/gradient/halftone/halftoneRuntime.js');
const header = `/* GENERATED FILE, do not edit. Built from halftoneRuntimeEntry.ts and the studio renderer by
 * scripts/buildHalftoneRuntime.mjs (runs before \`npm run dev\` / \`npm run build\`). */
`;

async function main() {
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'SFHalftone',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
  });
  const next = header + result.outputFiles[0].text;
  const current = await readFile(output, 'utf8').catch(() => '');
  if (current === next) {
    console.log('[halftone runtime] up to date');
    return;
  }
  await writeFile(output, next);
  console.log(`[halftone runtime] rebuilt halftoneRuntime.js (${(next.length / 1024).toFixed(1)} KB)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error('[halftone runtime] build failed:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
