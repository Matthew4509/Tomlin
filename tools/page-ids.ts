// Makes types/page-ids.d.ts: every id in the page (public/index.html) with the kind of element that carries it, so the
// page type check (npm run typecheck:page) knows that $('#who') is a pick list and $('#prompt') a text box.
//   node tools/page-ids.ts            writes the file again (run it after adding or removing an id in index.html)
//   node tools/page-ids.ts --check    writes nothing; fails when the file no longer matches the page (the test runs this)
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const OUT = join(ROOT, 'types', 'page-ids.d.ts');
/** The drawing tags an id sits on: their types come from the SVG list, not the HTML one. */
const SVG = new Set(['svg', 'path', 'circle', 'rect', 'g', 'line', 'polyline', 'polygon', 'ellipse', 'text', 'defs', 'use']);

const html = await readFile(join(ROOT, 'public', 'index.html'), 'utf8');
const ids = new Map<string, string>();
for (const m of html.matchAll(/<([a-z][a-z0-9]*)\b[^<>]*?\sid="([^"]+)"/g)) {
  if (!ids.has(m[2])) ids.set(m[2], SVG.has(m[1]) ? `SVGElementTagNameMap['${m[1]}']` : `HTMLElementTagNameMap['${m[1]}']`);
}
const text = [
  '// Written by tools/page-ids.ts from public/index.html: do not edit by hand. Run `node tools/page-ids.ts` after an id',
  '// is added to the page or taken off it.',
  'interface PageIds {',
  ...[...ids].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, type]) => `  '${id}': ${type};`),
  '}',
  '',
].join('\n');

if (process.argv.includes('--check')) {
  const now = await readFile(OUT, 'utf8').catch(() => '');
  if (now.replaceAll('\r\n', '\n') !== text) {
    console.log('types/page-ids.d.ts no longer matches public/index.html: run `node tools/page-ids.ts`.');
    process.exitCode = 1;
  } else console.log(`types/page-ids.d.ts matches the page (${ids.size} ids).`);
} else {
  await writeFile(OUT, text);
  console.log(`types/page-ids.d.ts written: ${ids.size} ids.`);
}
