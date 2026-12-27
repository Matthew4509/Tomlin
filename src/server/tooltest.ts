// Test its tools (Models page): the tool test (src/tooltest.ts) run on one chat model file on this PC. The model is
// loaded if it is not (one model at a time, as the runner test does), each of the nine parts (and the MCP part, src/mcp/tooltestpart.ts) is asked through the same
// tool loop a chat uses, and the group it earns is kept for that file (data/tool-groups.json, src/toolgroups.ts) with the
// helper part and the tool calls counted over the test (its broken-call rate), then
// the PC is put back as it was. Each part's answer counts as work on that runner, so nothing is swapped out under it.
import { streamChat } from '../engine.ts';
import { PART_NAME, partsOf, recordOf, runToolTest, type Part, type PartResult } from '../tooltest.ts';
import { MCP_TASK, mcpWorld } from '../mcp/tooltestpart.ts';
import { brokenWords, GROUP_NAME, type CallCounts } from '../toolgroups.ts';
import { startSeconds } from '../loadlimit.ts';
import { chatModels, json, store, toolGroups, type Routes } from './core.ts';
import { connectChat, main, runnerFor, runners } from './panes.ts';
import { answeringBusy, endAnswer, takeChat } from './answering.ts';
import { finderBusy } from './finder.ts';
import { checkBusy } from './runnercheck.ts';

const nameOf = (file: string) => file.split('/').pop()!.replace(/\.gguf$/i, '');

let job: { model: string; name: string; state: 'running' | 'done' | 'stopped'; now: string; results: (PartResult & { name: string })[]; said: string; stop: boolean } | null = null;
let answer: AbortController | null = null;
/** The running test's own stop: Stop ends any part, the MCP part's server start too, not only an answer. */
let testStop: AbortController | null = null;

/** What runs now, for the other tests and for unloading: a tool test of a model, or ''. */
export const toolTestBusy = (): string => (job?.state === 'running' ? `a tool test of ${job.name} is running here` : '');

const view = () => ({ job: job ? { model: job.model, name: job.name, state: job.state, now: job.now, results: job.results, said: job.said, parts: partsOf(true) } : null });

export async function start(id: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (job?.state === 'running') return { status: 409, body: { error: `${toolTestBusy()}. Wait for it, or stop it.` } };
  const busy = finderBusy() || checkBusy();
  if (busy) return { status: 409, body: { error: `Not now: ${busy}.` } };
  if (answeringBusy()) return { status: 409, body: { error: 'Something is answering on this PC now. Wait for it to finish, then test the model.' } };
  const entry = chatModels.list().find(m => m.id === id);
  if (!entry) return { status: 404, body: { error: 'That chat model is not on this PC.' } };
  const s = await store.settings();
  // Asked again after the wait: a second Start pressed meanwhile found no test running either (CHAT-P2-5).
  if (toolTestBusy()) return { status: 409, body: { error: `${toolTestBusy()}. Wait for it, or stop it.` } };
  const me = { model: id, name: nameOf(entry.file), state: 'running' as 'running' | 'done' | 'stopped', now: 'Starting…', results: [] as (PartResult & { name: string })[], said: '', stop: false };
  job = me;
  // What is loaded now: put back afterwards (loading this one may swap another out to make room).
  const before = runners.filter(p => p.view.model && p.view.state === 'connected').map(p => ({ model: p.view.model!, main: p === main() }));
  const wasLoaded = !!runnerFor(id);
  void (async () => {
    try {
      let pane = runnerFor(id);
      if (!pane || pane.view.state !== 'connected') {
        me.now = `Loading ${me.name}…`;
        const c = await connectChat(id, s.chat.asked, s.chat.threads, false);
        if ('error' in c) throw new Error(c.error);
        pane = c.runner;
        const tries = Math.ceil((startSeconds(entry.bytes, false) + 60) * 2);
        for (let t = 0; t < tries && pane.view.state === 'loading' && !me.stop; t++) await new Promise(r => setTimeout(r, 500));
      }
      if (me.stop) throw new Error('stopped');
      if (pane.view.state !== 'connected' || !pane.worker.base) throw new Error(pane.view.error || 'the model did not load');
      const base = pane.worker.base;
      const ac = new AbortController();
      testStop = ac;
      if (me.stop) ac.abort();
      // The calls of every part, counted by the chat's tool loop.
      const stats: CallCounts = { calls: 0, retried: 0, failed: 0 };
      const results = await runToolTest(async (turns, box, signal) => {
        const one = new AbortController();
        answer = one;
        takeChat(one, pane!, '', '', 'The tool test');
        // Each part gets five minutes at most: a slow PC answers slowly, a model in a loop never does.
        const timer = setTimeout(() => one.abort(), 5 * 60_000);
        try {
          return (await streamChat(base, pane!.view.model ?? id, turns as never, () => undefined, AbortSignal.any([signal, one.signal]), 700, { tools: box, think: false })).text;
        } finally {
          clearTimeout(timer);
          endAnswer(one);
          answer = null;
        }
      }, ac.signal, (p: Part, k: number) => {
        if (me.stop) ac.abort();
        me.now = `Part ${k + 1} of ${partsOf(true)}: ${PART_NAME[p]}…`;
        // The parts done so far, as they come.
        me.results = me.results.slice(0, k);
      }, stats, { task: MCP_TASK, world: (signal) => mcpWorld(undefined, signal) }).then(r => r.map(x => ({ ...x, name: PART_NAME[x.part] })));
      me.results = results;
      const rec = me.stop ? null : recordOf(results, entry.bytes, new Date(), stats);
      if (rec) {
        await toolGroups.set(entry.file, rec);
        me.said = `${me.name}: ${GROUP_NAME[rec.group]} (tested here), ${rec.note}. ${rec.helper ? (rec.helper.passed ? 'A good helper' : `Not a helper: ${rec.helper.note}`) : 'Helper part not run'}. ${rec.mcp ? (rec.mcp.passed ? 'Uses MCP tools' : `MCP part: ${rec.mcp.note}`) : 'MCP part not run'}. ${brokenWords(rec.calls).label}.`;
        me.state = 'done';
      } else {
        me.state = 'stopped';
        me.said = 'Stopped. Nothing was kept.';
      }
    } catch (e) {
      me.state = 'stopped';
      me.said = me.stop ? 'Stopped. Nothing was kept.' : `The test stopped: ${(e as Error).message}. Nothing was kept.`;
    }
    if (testStop && job === me) testStop = null;
    me.now = 'Putting the PC back as it was…';
    try {
      if (!wasLoaded) for (const p of runners.filter(r => r.view.model === me.model)) await p.disconnect();
      for (const b of before) {
        if (!runnerFor(b.model)) {
          const c = await connectChat(b.model, s.chat.asked, s.chat.threads, b.main);
          if ('error' in c) me.said += ` "${b.model}" could not be loaded again: ${c.error}`;
        }
      }
    } catch (e) {
      me.said += ` It could not be put back as it was: ${(e as Error).message}`;
    }
    me.now = '';
  })();
  return { status: 202, body: view() };
}

export function stop() {
  if (job) job.stop = true;
  answer?.abort();
  testStop?.abort();
  return view();
}

export const toolTestGet: Routes = {
  '/api/tool-test': ({ res }) => json(res, 200, view()),
};

export const toolTestPost: Routes = {
  '/api/tool-test/start': async ({ res, b }) => {
    const r = await start(String(b.id ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/tool-test/stop': ({ res }) => json(res, 200, stop()),
};
