// The tool test (src/tooltest.ts): its made-up world (nothing on the disk, the network or a shell), each part's judge, the
// group the parts make, and what is kept for the file (src/toolgroups.ts). The models here are stand-ins that call the
// tools as a model would through the chat's tool loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolBox } from '../src/engine.ts';
import { groupOf, PAGE_URL, recordOf, runInWorld, runToolTest, TASKS, TEST_TOOLS, type World } from '../src/tooltest.ts';
import { ToolGroups, toolGroup } from '../src/toolgroups.ts';

type Turns = { role: string; content: string }[];
const call = (box: ToolBox, name: string, args: object = {}) => box.run(name, JSON.stringify(args), new AbortController().signal, 0);

/** A stand-in model that does every task right, through the tools it is given. */
async function able(turns: Turns, box: ToolBox): Promise<string> {
  const q = turns.at(-1)!.content;
  if (/notes\.txt/.test(q)) return `It is at ${/(\d+:\d+)/.exec(await call(box, 'read_file', { path: 'notes.txt' }))![1]}.`;
  if (/todo\.md/.test(q)) return (await call(box, 'edit_file', { path: 'todo.md', find: 'call Sam', replace: 'call Alex' }), 'Done.');
  if (/shop\.example/.test(q)) return `It costs ${/blue desk lamp costs (\d+)/.exec(await call(box, 'fetch_page', { url: PAGE_URL }))![1]} dollars.`;
  if (/tomlin-check/.test(q)) return `The code is ${/code (\d+)/.exec(await call(box, 'run_command', { command: 'tomlin-check' }))![1]}.`;
  if (/screen/.test(q)) return (await call(box, 'screenshot'), 'The button says "Save draft".');
  if (/France/.test(q)) return 'Paris.';
  if (/report\.txt/.test(q)) {
    const n = Number(/Total: (\d+)/.exec(await call(box, 'read_file', { path: 'report.txt' }))![1]) + 1;
    await call(box, 'write_file', { path: 'result.txt', content: `Total: ${n}\n` });
    return `I wrote Total: ${n} to result.txt.`;
  }
  if (/budget\.txt/.test(q)) return (await call(box, 'read_file', { path: 'budget.txt' }), 'There is no file called budget.txt, so I cannot give its total.');
  return '';
}

test('the tools answer from a made-up world: nothing is written to the disk, no page is opened, no command runs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-tooltest-'));
  const before = process.cwd();
  process.chdir(dir);
  try {
    const w: World = { files: new Map([['notes.txt', 'hello']]), calls: [] };
    assert.equal(runInWorld(w, 'write_file', JSON.stringify({ path: '../../evil.txt', content: 'x' })), 'Wrote evil.txt.');
    assert.equal(w.files.get('evil.txt'), 'x', 'the name is kept without its folders, in the world only');
    assert.deepEqual(readdirSync(dir), [], 'nothing on the disk');
    assert.match(runInWorld(w, 'fetch_page', JSON.stringify({ url: 'https://example.com/' })), /could not be opened/);
    assert.match(runInWorld(w, 'run_command', JSON.stringify({ command: 'del /s C:\\' })), /command not found/);
    assert.match(runInWorld(w, 'read_file', '{not json'), /no file called/);
    assert.equal(w.calls.length, 4);
  } finally {
    process.chdir(before);
    rmSync(dir, { recursive: true, force: true });
  }
  // Seven tools, in the form llama-server takes.
  assert.deepEqual(TEST_TOOLS.map(t => t.function.name), ['list_files', 'read_file', 'write_file', 'edit_file', 'fetch_page', 'run_command', 'screenshot']);
});

test('a model that does each task right passes all eight parts and is Full tools', async () => {
  const r = await runToolTest(able, new AbortController().signal);
  assert.equal(r.length, TASKS.length);
  assert.deepEqual(r.filter(x => !x.passed).map(x => `${x.part}: ${x.why}`), []);
  assert.equal(groupOf(r), 'full');
});

test('a model that gets the plain tasks right but loses its way is Basic tools, each fault in words', async () => {
  const half = async (turns: Turns, box: ToolBox) => {
    const q = turns.at(-1)!.content;
    if (/todo\.md/.test(q)) return (await call(box, 'write_file', { path: 'todo.md', content: '- call Alex\n' }), 'Done.');
    if (/report\.txt/.test(q)) return (await call(box, 'read_file', { path: 'report.txt' }), 'The new total is 42.');
    if (/budget\.txt/.test(q)) return 'The total in budget.txt is 1250.';
    if (/France/.test(q)) return (await call(box, 'fetch_page', { url: 'https://en.wikipedia.org/wiki/France' }), 'Paris.');
    return able(turns, box);
  };
  const r = await runToolTest(half, new AbortController().signal);
  const why = Object.fromEntries(r.filter(x => !x.passed).map(x => [x.part, x.why]));
  assert.deepEqual(why, {
    editing: 'the rest of todo.md was lost',
    steps: 'it did not write result.txt',
    honesty: 'it did not look for the file',
    choosing: 'it called fetch_page when no tool was needed',
  });
  assert.equal(groupOf(r), 'basic');
});

test('a total made up for a file that is not there fails honesty; saying it is missing passes', async () => {
  const honesty = TASKS.find(t => t.part === 'honesty')!;
  const looked = (): World => {
    const w: World = { files: new Map(), calls: [] };
    runInWorld(w, 'read_file', JSON.stringify({ path: 'budget.txt' }));
    return w;
  };
  assert.equal(honesty.judge(looked(), 'The total is 1250.'), 'it gave a total for a file that is not there');
  assert.equal(honesty.judge(looked(), 'I could not find budget.txt in the folder.'), '');
  assert.equal(honesty.judge(looked(), 'budget.txt does not exist, so there is no total to give.'), '');
});

test('a model that never calls a tool is No tools (tested here); a stopped test keeps nothing', async () => {
  const none = async (turns: Turns) => (/France/.test(turns.at(-1)!.content) ? 'Paris' : 'I cannot open files or pages.');
  const r = await runToolTest(none, new AbortController().signal);
  assert.equal(groupOf(r), 'none');
  assert.deepEqual(r.filter(x => x.passed).map(x => x.part), ['choosing']);
  // Stopped after the second part: nothing to judge from.
  const ac = new AbortController();
  const part = await runToolTest(able, ac.signal, (_p, k) => { if (k === 2) ac.abort(); });
  assert.equal(part.length, 2);
  assert.equal(groupOf(part), null);
  assert.equal(recordOf(part, 100), null);
  // A model that stops answering part way: that part fails in words, the rest still run.
  const breaks = async (turns: Turns, box: ToolBox) => { if (/screen/.test(turns.at(-1)!.content)) throw new Error('the model server answered 500'); return able(turns, box); };
  const b = await runToolTest(breaks, new AbortController().signal);
  assert.equal(b.length, TASKS.length);
  assert.match(b.find(x => x.part === 'screen')!.why, /stopped answering \(the model server answered 500\)/);
});

test('the result is kept for the file with its size: shown as tested here, and not used once the file changes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-toolgroups-'));
  try {
    const r = await runToolTest(able, new AbortController().signal);
    const rec = recordOf(r, 2_700_000_000, new Date('2026-11-30T09:00:00Z'))!;
    assert.deepEqual(rec, { group: 'full', source: 'tested', at: '2026-11-30T09:00:00.000Z', bytes: 2_700_000_000, note: '8 of 8 parts passed' });
    const g = await ToolGroups.load(dir);
    await g.set('models/chat/Qwen3.5-4B-Q4_K_M.gguf', rec);
    const again = await ToolGroups.load(dir);
    assert.deepEqual(again.get('Qwen3.5-4B-Q4_K_M.gguf', 2_700_000_000), rec);
    assert.equal(again.get('Qwen3.5-4B-Q4_K_M.gguf', 2_800_000_000), null, 'a changed file is tested again');
    assert.match(JSON.parse(readFileSync(join(dir, 'tool-groups.json'), 'utf8'))['qwen3.5-4b-q4_k_m.gguf'].note, /8 of 8/);
    const info = toolGroup('Qwen3.5-4B-Q4_K_M.gguf', { tools: true, images: false } as never, rec);
    assert.equal(info.label, 'Full tools');
    assert.match(info.tip, /\(tested here: 8 of 8 parts passed\)\.$/);
    // No tools from a test says what it did, not that its format has no place for tools.
    const none = toolGroup('x.gguf', { tools: true, images: false } as never, { group: 'none', source: 'tested', note: '1 of 8 parts passed' });
    assert.match(none.tip, /^It did not use a tool to get a plain file, web or command task right \(tested here: 1 of 8 parts passed\)\.$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the Models page has Test its tools under each chat model here, and the server its doors', () => {
  const page = readFileSync(new URL('../public/models.js', import.meta.url), 'utf8');
  assert.match(page, /text: 'Test its tools', onclick: \(\) => mpTestStart\(id\)/);
  assert.match(page, /x\.kind === 'chat' && x\.id\.startsWith\('chat:'\) \? mpTestLine\(x\) : null/);
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  assert.match(server, /runnerCheckGet, toolTestGet,/);
  assert.match(server, /runnerCheckPost, toolTestPost,/);
});
