// How well a model uses tools (src/toolgroups.ts): the group comes from a test here, a published score or the file, and
// never from a guess; unknown says Not tested. The pages show it and filter on it (read as source).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLISHED, TEST_PARTS, ToolGroups, cleanLevel, levelPass, publishedFor, recordKey, toolGroup } from '../src/toolgroups.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('a file with no place for tools is No tools; one with a place is Not tested; an unreadable one is never No tools', () => {
  assert.equal(toolGroup('a.gguf', { images: false, tools: false }).group, 'none');
  assert.equal(toolGroup('a.gguf', { images: false, tools: false }).source, 'file');
  assert.equal(toolGroup('a.gguf', { images: false, tools: true }).group, 'untested');
  assert.equal(toolGroup('a.gguf', null).group, 'untested');
  assert.equal(toolGroup('a.gguf', { images: true, tools: true }).sees, true);
  assert.equal(toolGroup('a.gguf', { images: false, tools: true }).sees, false);
  assert.match(toolGroup('a.gguf', { images: false, tools: true }).tip, /from its file/);
});

test('a test run here sets Basic or Full, and wins over the file', () => {
  const g = toolGroup('Qwen3.5-2B-Q4_K_M.gguf', { images: false, tools: true }, { group: 'basic', source: 'tested' });
  assert.equal(g.group, 'basic');
  assert.match(g.tip, /tested here/);
  assert.equal(toolGroup('x.gguf', { images: false, tools: true }, { group: 'full', source: 'tested' }).label, 'Full tools');
});

test('the published table holds only entries with a source, and a name that matches none says Not tested', () => {
  for (const p of PUBLISHED) assert.ok(p.source && p.match instanceof RegExp);
  assert.equal(publishedFor('Never-Heard-Of-7B-Q4_K_M.gguf'), null);
  assert.equal(toolGroup('Never-Heard-Of-7B-Q4_K_M.gguf', { images: false, tools: true }).group, 'untested');
});

test('the filter: Any passes all, Basic or better passes Basic and Full, Full passes Full only; unknown passes only Any', () => {
  assert.equal(cleanLevel('full'), 'full');
  assert.equal(cleanLevel('nonsense'), 'any');
  for (const g of ['none', 'untested', 'basic', 'full'] as const) assert.equal(levelPass(g, 'any'), true);
  assert.deepEqual((['none', 'untested', 'basic', 'full'] as const).map(g => levelPass(g, 'basic')), [false, false, true, true]);
  assert.deepEqual((['none', 'untested', 'basic', 'full'] as const).map(g => levelPass(g, 'full')), [false, false, false, true]);
  assert.equal(levelPass(null, 'basic'), false);
});

test('results are kept per model file: a Q2 and a Q4 are two records, saved and read back; a bad file is ignored', async () => {
  assert.notEqual(recordKey('M-Q2_K.gguf'), recordKey('M-Q4_K_M.gguf'));
  assert.equal(recordKey('D:\\models\\M-Q4_K_M.GGUF'), 'm-q4_k_m.gguf');
  const dir = mkdtempSync(join(tmpdir(), 'toolgroups-'));
  try {
    const t = await ToolGroups.load(dir);
    assert.equal(t.get('M-Q4_K_M.gguf'), null);
    await t.set('M-Q4_K_M.gguf', { group: 'full', source: 'tested', at: '2026-11-30' });
    const again = await ToolGroups.load(dir);
    assert.equal(again.get('m-q4_k_m.gguf')?.group, 'full');
    assert.equal(again.get('M-Q2_K.gguf'), null);
    writeFileSync(join(dir, 'tool-groups.json'), JSON.stringify({ 'a.gguf': { group: 'full', source: 'guess' }, 'b.gguf': { group: 'basic', source: 'tested' } }));
    const odd = await ToolGroups.load(dir);
    assert.equal(odd.get('a.gguf'), null, 'only a test is kept as a record');
    assert.equal(odd.get('b.gguf')?.group, 'basic');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the eight test parts are named once', () => {
  assert.equal(TEST_PARTS.length, 8);
  assert.equal(new Set(TEST_PARTS).size, 8);
});

test('the server gives each chat model its group, and the pages show it with a filter', () => {
  assert.match(src('src/server/core.ts'), /toolGroups = await ToolGroups\.load\(HOME\.data\)/);
  assert.match(src('src/server/panes.ts'), /toolGroup\(m\.file, capsOf\.get\(id\) \?\? null, toolGroups\.get\(m\.file, m\.bytes\)\)/);
  assert.match(src('src/server/panes.ts'), /toolGroup: toolGroupOf\(m\.id\)/, 'the Models page row');
  assert.match(src('src/server/team.ts'), /toolGroup: toolGroupOf\(x\.id\)/g, 'the hire cards and the staff model list');
  const models = src('public/models.js');
  assert.match(models, /toolFilter\('mp-tools'/);
  assert.match(models, /toolLevelPass\(/);
  assert.match(models, /toolMarks\(/);
  assert.match(src('public/hire.js'), /toolFilter\('hs-tools-level'/);
  assert.match(src('public/hire.js'), /toolMarks\(c\)/);
  assert.match(src('public/team.js'), /toolMarks\(m\.models\.find/);
  assert.match(src('public/team.js'), /x\.toolGroup\.label/);
  const app = src('public/app.js');
  for (const w of ['No tools', 'Basic tools', 'Full tools', 'Tools not tested', 'Sees pictures', 'Basic or better']) assert.ok(app.includes(w), w);
  // No hex colours and no font under 12px in what was added.
  assert.doesNotMatch(src('public/style.css').split('The tool group mark')[1] ?? '', /#[0-9a-f]{3,6}\b|font-size:\s*(?:\d|1[01])px/i);
});
