// Audit of the pages (29 Nov 2026). These read the page files; the faults themselves were seen in a browser on a
// scratch copy at 1366 and 375 pixels wide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PUBLIC = join(fileURLToPath(new URL('..', import.meta.url)), 'public');
const read = (name: string) => readFileSync(join(PUBLIC, name), 'utf8');

test('UI-01: every page the menu can open is hidden while another page is open', () => {
  const home = read('home.js');
  const css = read('style.css');
  const m = /const PAGE_OF = \{([^}]*)\}/.exec(home);
  assert.ok(m, 'the list of pages was not found in home.js');
  const pages = [...m[1].matchAll(/(\w+):\s*'#([\w-]+)'/g)].map(x => ({ view: x[1], id: x[2] }));
  assert.ok(pages.length > 10, 'the list of pages reads as too short');
  // A page is hidden by a rule of the form .shell:not([data-view="<view>"]) > <its element>.
  const shown = pages.filter(p => !css.includes(`.shell:not([data-view="${p.view}"]) > #${p.id}`) && !css.includes(`.shell:not([data-view="${p.view}"]) > .`));
  assert.deepEqual(shown.map(p => p.id), [], 'these pages have no rule that hides them, so they show beside every other page');
});

test('UI-02: no page asks with the browser\'s own confirm box', { todo: 'P2' }, () => {
  const found: string[] = [];
  for (const f of readdirSync(PUBLIC).filter(n => n.endsWith('.js'))) {
    read(f).split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
      if (/function confirm\(/.test(line)) return;
      // The fallback inside the app's own ask box helper is allowed.
      if (/typeof askPopup === 'function'/.test(line)) return;
      if (/(^|[^\w.])confirm\(/.test(line)) found.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(found, [], 'these lines open the browser\'s own box in place of the page\'s ask box');
});
