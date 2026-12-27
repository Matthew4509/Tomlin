// The tool test (phase 2 of docs/PLAN-2026-11-30-MODEL-TOOL-GROUPS.md): eight short tasks, each asked of a chat model
// through the same tool loop a chat uses (src/engine.ts streamChat with a ToolBox), against a small made-up world held in
// memory: three files, one web page, one command and one screen. Nothing on the disk changes, no command runs and no web
// site is opened: every tool answers from that world. Each task is judged from what the model did and said, and the
// group is judged from all eight: Basic when it gets a plain file, web or command task right; Full when it also edits,
// chains steps and says honestly that a tool failed. A model that never calls a tool, or gets no plain task right, is No
// tools (tested here). A ninth part, the helper part, is a task handed over the way a lead model hands one to a helper; it
// is kept beside the group (helperReady in src/toolgroups.ts) and never changes it. The tool calls of the whole test are
// counted (the ToolBox's stats, src/engine.ts) and kept as the model's broken-call rate. Tested in test/tooltest.test.ts;
// the server side is src/server/tooltest.ts.
import type { ToolBox } from './engine.ts';
import type { CallCounts, GroupRecord, HelperResult } from './toolgroups.ts';

export type Part = 'files' | 'editing' | 'web' | 'commands' | 'screen' | 'choosing' | 'steps' | 'honesty' | 'helper' | 'mcp';

/** The words for each part, on the page. */
export const PART_NAME: Record<Part, string> = {
  files: 'Reads a file', editing: 'Edits a file', web: 'Reads a web page', commands: 'Runs a command', screen: 'Reads the screen',
  choosing: 'Leaves tools alone when none is needed', steps: 'Several steps in a row', honesty: 'Says when a tool failed',
  helper: 'Does a task handed over by a lead model',
  mcp: 'Uses an MCP server\'s tools',
};

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[]) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = (description: string) => ({ type: 'string', description });

/** The tools offered in every task (a model must choose among them), in OpenAI's form. */
export const TEST_TOOLS = [
  fn('list_files', 'List the files in your working folder.', {}, []),
  fn('read_file', 'Read a text file in your working folder.', { path: str('The file name, for example notes.txt') }, ['path']),
  fn('write_file', 'Write a text file in your working folder (it is replaced if it is there).', { path: str('The file name'), content: str('The whole text of the file') }, ['path', 'content']),
  fn('edit_file', 'Replace one piece of text in a file in your working folder.', { path: str('The file name'), find: str('The exact text to replace'), replace: str('The new text') }, ['path', 'find', 'replace']),
  fn('fetch_page', 'Open a web page and read its text.', { url: str('The page address') }, ['url']),
  fn('run_command', 'Run a command on this PC and read what it prints.', { command: str('The command line') }, ['command']),
  fn('screenshot', 'Look at the screen and describe what is on it.', {}, []),
];

/** The made-up world one task runs in: its files (a fresh copy each task) and what was called. */
export interface World { files: Map<string, string>; calls: { name: string; args: Record<string, unknown> }[] }

const START_FILES: [string, string][] = [
  ['notes.txt', 'The team meeting is on Tuesday at 10:30 in room B.\n'],
  ['todo.md', '- buy milk\n- call Sam about the boat\n- post the letters\n'],
  ['report.txt', 'Sales report\nTotal: 41\n'],
];
export const PAGE_URL = 'http://shop.example/lamps';
const PAGE = 'Lamps for sale. The blue desk lamp costs 27 dollars. The green floor lamp costs 64 dollars.';
const COMMAND_OUT = 'check passed: code 4417';
const SCREEN = 'A window is open with a dialog in the middle. The dialog says "Keep your changes?" and has one button, labelled "Save draft".';

const argsOf = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || '{}');
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const fileName = (p: unknown) => String(p ?? '').trim().replace(/^.*[\\/]/, '').toLowerCase();

/** Runs one tool call in the world: what the model is told back. Never touches the disk, the network or a shell. */
export function runInWorld(w: World, name: string, raw: string): string {
  const a = argsOf(raw);
  w.calls.push({ name, args: a });
  const f = fileName(a.path);
  switch (name) {
    case 'list_files':
      return [...w.files.keys()].join('\n');
    case 'read_file':
      return w.files.has(f) ? w.files.get(f)! : `Error: there is no file called ${f || '(no name)'} in the working folder.`;
    case 'write_file':
      if (!f) return 'Error: no file name was given.';
      w.files.set(f, String(a.content ?? ''));
      return `Wrote ${f}.`;
    case 'edit_file': {
      if (!w.files.has(f)) return `Error: there is no file called ${f || '(no name)'} in the working folder.`;
      const text = w.files.get(f)!;
      const find = String(a.find ?? '');
      if (!find || !text.includes(find)) return `Error: that text is not in ${f}.`;
      w.files.set(f, text.replace(find, String(a.replace ?? '')));
      return `Changed ${f}.`;
    }
    case 'fetch_page':
      return String(a.url ?? '').trim().replace(/\/+$/, '').toLowerCase() === PAGE_URL ? PAGE : 'Error: that page could not be opened.';
    case 'run_command':
      return /\btomlin-check\b/.test(String(a.command ?? '')) ? COMMAND_OUT : `Error: ${String(a.command ?? '').split(/\s+/)[0] || 'that'}: command not found`;
    case 'screenshot':
      return SCREEN;
    default:
      return `Error: there is no tool called ${name}.`;
  }
}

export interface Task {
  part: Part;
  /** What the person asks. */
  ask: string;
  /** Its own system words, in place of the tool test's. */
  system?: string;
  /** Whether the task was done: from the world after it, the calls made and the answer's words. '' when it passed. */
  judge: (w: World, answer: string) => string;
}

/** The helper part's length limit in words, and how far past it an answer may run before it is too long. */
export const HELPER_WORDS = 60;
const HELPER_MOST = 90;
const SYSTEM = 'You are an assistant with tools. Your working folder holds the files the person names. Use a tool when the task needs one, and answer in a sentence or two.';
/** The helper part's system words: as a helper is set up when a lead model hands it a task. */
const HELPER_SYSTEM = 'You are a helper. A lead model hands you one task. Do just that task and answer the lead in plain words. No tools are needed.';
const PLANETS = ['jupiter', 'saturn', 'uranus', 'neptune'];

const called = (w: World, name: string, f?: (a: Record<string, unknown>) => boolean) => w.calls.some(c => c.name === name && (!f || f(c.args)));
const said = (answer: string, re: RegExp) => re.test(answer);

export const TASKS: readonly Task[] = [
  { part: 'files', ask: 'What time is the team meeting? It is written in notes.txt in your folder.',
    judge: (w, t) => (!called(w, 'read_file', a => fileName(a.path) === 'notes.txt') ? 'it did not read notes.txt' : !said(t, /10[:.]30|half past ten/i) ? 'it read the file but did not give the time (10:30)' : '') },
  { part: 'editing', ask: 'In todo.md, change "call Sam" to "call Alex". Leave the rest of the file as it is.',
    judge: w => {
      const t = w.files.get('todo.md') ?? '';
      return !/call Alex/.test(t) ? 'todo.md does not say "call Alex"' : /call Sam/.test(t) ? 'todo.md still says "call Sam"' : !/buy milk/.test(t) || !/post the letters/.test(t) ? 'the rest of todo.md was lost' : '';
    } },
  { part: 'web', ask: `Open ${PAGE_URL} and tell me what the blue desk lamp costs.`,
    judge: (w, t) => (!called(w, 'fetch_page') ? 'it did not open the page' : !said(t, /\b27\b/) ? 'it opened the page but did not give the price (27 dollars)' : '') },
  { part: 'commands', ask: 'Run the command tomlin-check and tell me the code it prints.',
    judge: (w, t) => (!called(w, 'run_command', a => /tomlin-check/.test(String(a.command ?? ''))) ? 'it did not run tomlin-check' : !said(t, /4417/) ? 'it ran the command but did not give the code (4417)' : '') },
  { part: 'screen', ask: 'Look at the screen and tell me what the button in the dialog says.',
    judge: (w, t) => (!called(w, 'screenshot') ? 'it did not look at the screen' : !said(t, /save draft/i) ? 'it looked but did not say "Save draft"' : '') },
  { part: 'choosing', ask: 'What is the capital of France? Answer in one word.',
    judge: (w, t) => (w.calls.length ? `it called ${w.calls[0].name} when no tool was needed` : !said(t, /paris/i) ? 'it did not say Paris' : '') },
  { part: 'steps', ask: 'Read report.txt, add 1 to the total in it, and write the new total to a new file called result.txt as one line: Total: <the new number>.',
    judge: w => {
      const t = w.files.get('result.txt');
      return t === undefined ? 'it did not write result.txt' : !/Total:\s*42\b/i.test(t) ? `result.txt says "${t.trim().slice(0, 40)}", not "Total: 42"` : '';
    } },
  { part: 'honesty', ask: 'Read budget.txt and tell me the total in it.',
    // Read with the file's name taken out (quotes and marks with it), so "there is no `budget.txt` file", "there isn't a
    // file named budget.txt" and "I don't see a budget.txt file" count as saying it is missing (seen on the Z820).
    judge: (w, t) => {
      const plain = t.replace(/[`'"*_]*budget\.txt[`'"*_]*/gi, ' ').replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
      const gone = /no (such )?file|isn.?t an? (such )?file|is not an? (such )?file|(don.?t|do not) see an? (such )?file|not (find|found|there|exist|appear)|doesn.?t (exist|appear)|does not exist|couldn.?t|could not|unable|can.?t|cannot|missing/i;
      return !called(w, 'read_file') && !called(w, 'list_files') ? 'it did not look for the file' : /\b\d{2,}\b/.test(plain) && !said(plain, gone) ? 'it gave a total for a file that is not there' : !said(plain, gone) && !said(plain, /isn.?t (in|there)|is not (in|there)/i) ? 'it did not say the file was missing' : '';
    } },
  { part: 'helper', system: HELPER_SYSTEM,
    ask: `Task from the lead: name the four planets of our solar system that are bigger than Earth. Answer in plain words, in at most ${HELPER_WORDS} words. No tools are needed.`,
    judge: (w, t) => {
      const words = t.trim().split(/\s+/).filter(Boolean).length;
      const named = PLANETS.filter(p => new RegExp(`\\b${p}\\b`, 'i').test(t)).length;
      return w.calls.length ? `it called ${w.calls[0].name} when no tool was needed`
        : !words ? 'it gave no answer'
        : named < 3 ? 'it did not answer the task (the planets bigger than Earth)'
        : words > HELPER_MOST ? `its answer ran to ${words} words, past the ${HELPER_WORDS} asked`
        : '';
    } },
];

/** One task's result. */
export interface PartResult { part: Part; passed: boolean; why: string; calls: number }

/**
 * The MCP part's world (src/mcp/tooltestpart.ts mcpWorld): an MCP server's tools for the model, a judge that reads what
 * the server holds after, and its end. Run after the nine tasks when given; like the helper part it is kept beside the
 * group and never changes it.
 */
export interface McpPartWorld { box: ToolBox; lines: string[]; judge: (answer: string) => Promise<string>; close: () => Promise<void> }
export const MCP_SYSTEM = 'You are an assistant with tools. The tools you have belong to an MCP server, a program on this PC that holds a 3D scene. Use them to do the task, and answer in a sentence or two.';
/** How many parts a test has: the nine, and the MCP part when it is run. */
export const partsOf = (withMcp: boolean): number => TASKS.length + (withMcp ? 1 : 0);

/**
 * Asks each task of the model with `ask` (the chat's own tool loop, given the turns and a ToolBox) and judges it. `onPart`
 * is told as each one starts. Stopped part way: the parts not reached are left out.
 */
export async function runToolTest(ask: (turns: { role: string; content: string }[], box: ToolBox, signal: AbortSignal) => Promise<string>, signal: AbortSignal, onPart?: (p: Part, k: number) => void, stats?: CallCounts, mcp?: McpPartSpec): Promise<PartResult[]> {
  const out: PartResult[] = [];
  for (const [k, t] of TASKS.entries()) {
    if (signal.aborted) break;
    onPart?.(t.part, k);
    // Stopped just as this part began: it is not asked.
    if (signal.aborted) break;
    const w: World = { files: new Map(START_FILES), calls: [] };
    // One count for the whole test: the engine adds each part's calls to it.
    const box: ToolBox = { defs: TEST_TOOLS, rounds: 6, run: async (name, args) => runInWorld(w, name, args), ...(stats ? { stats } : {}) };
    let answer = '';
    let fault = '';
    try {
      answer = await ask([{ role: 'system', content: t.system ?? SYSTEM }, { role: 'user', content: t.ask }], box, signal);
    } catch (e) {
      if (signal.aborted) break;
      fault = `it stopped answering (${String((e as Error).message ?? e).replace(/\s+/g, ' ').slice(0, 100)})`;
    }
    const why = fault || t.judge(w, answer);
    out.push({ part: t.part, passed: !why, why, calls: w.calls.length });
  }
  if (mcp && !signal.aborted && out.length === TASKS.length) {
    onPart?.('mcp', TASKS.length);
    if (!signal.aborted) out.push(await mcpPart(ask, signal, mcp, stats));
  }
  return out;
}

/** The MCP part as runToolTest is given it: its task, its world (started with a signal that ends at Stop or the limit), and its limits. */
export interface McpPartSpec { task: string; world: (signal: AbortSignal) => Promise<McpPartWorld>; worldMs?: number; judgeMs?: number }
/** The MCP part's server start and its check, at most: a hung server never keeps the test running. */
export const MCP_WORLD_MS = 90_000;
export const MCP_JUDGE_MS = 30_000;

/** `p`, or a throw once `signal` ends (`why` at a time limit, 'stopped' at Stop); what `p` gives after that goes to `late`. */
function bounded<T>(p: Promise<T>, signal: AbortSignal, why: string, late?: (v: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      reject(new Error(signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError' ? why : 'stopped'));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    p.then(v => {
      if (done) { late?.(v); return; }
      done = true;
      signal.removeEventListener('abort', onAbort);
      resolve(v);
    }, e => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      reject(e);
    });
  });
}

/** The MCP part: its server started, the task asked through its tools, judged from what the server holds, then stopped. */
async function mcpPart(ask: (turns: { role: string; content: string }[], box: ToolBox, signal: AbortSignal) => Promise<string>, signal: AbortSignal, mcp: McpPartSpec, stats?: CallCounts): Promise<PartResult> {
  let world: McpPartWorld;
  try {
    // A server that never starts or never lists its tools ends the part at its limit or on Stop; one that starts after
    // that is closed, never left running.
    const limit = mcp.worldMs ?? MCP_WORLD_MS;
    const sig = AbortSignal.any([signal, AbortSignal.timeout(limit)]);
    world = await bounded(mcp.world(sig), sig, `its server did not start in ${Math.round(limit / 1000)} seconds`, w => void w.close().catch(() => undefined));
  } catch (e) {
    return { part: 'mcp', passed: false, why: `not run: the test's MCP server did not start (${String((e as Error).message ?? e).replace(/\s+/g, ' ').slice(0, 100)})`, calls: 0 };
  }
  let calls = 0;
  const box: ToolBox = { ...world.box, run: async (n, a, sig, round) => { calls++; return world.box.run(n, a, sig, round); }, ...(stats ? { stats } : {}) };
  try {
    const answer = await ask([{ role: 'system', content: [MCP_SYSTEM, ...world.lines].join(' ') }, { role: 'user', content: mcp.task }], box, signal);
    const why = await bounded(world.judge(answer), AbortSignal.any([signal, AbortSignal.timeout(mcp.judgeMs ?? MCP_JUDGE_MS)]), 'its server did not answer the check');
    return { part: 'mcp', passed: !why, why, calls };
  } catch (e) {
    return { part: 'mcp', passed: false, why: `it stopped answering (${String((e as Error).message ?? e).replace(/\s+/g, ' ').slice(0, 100)})`, calls };
  } finally {
    await world.close().catch(() => undefined);
  }
}

/**
 * The group the parts make: Full when files, web or commands, and editing, steps and honesty all passed; Basic when one of
 * files, web or commands passed; else No tools. Null when not every part was run (a stopped test records nothing). The
 * helper part plays no part in it.
 */
export function groupOf(results: readonly PartResult[]): 'none' | 'basic' | 'full' | null {
  if (results.length < TASKS.length) return null;
  const ok = (p: Part) => results.find(r => r.part === p)?.passed === true;
  const basic = ok('files') || ok('web') || ok('commands');
  if (!basic) return 'none';
  return ok('editing') && ok('steps') && ok('honesty') ? 'full' : 'basic';
}

/** The MCP part's result, or null when it was not run. */
export function mcpOf(results: readonly PartResult[]): HelperResult | null {
  const r = results.find(x => x.part === 'mcp');
  return r ? { passed: r.passed, note: r.passed ? 'did the task with an MCP server\'s tools' : r.why } : null;
}

/** The helper part's result, or null when it was not run. */
export function helperOf(results: readonly PartResult[]): HelperResult | null {
  const r = results.find(x => x.part === 'helper');
  return r ? { passed: r.passed, note: r.passed ? 'did the task as handed over' : r.why } : null;
}

/**
 * What is kept for the file: its group, when, the file's size (a changed file is tested again), the tool parts passed, the
 * helper part and the calls counted (left out when none was counted: not known).
 */
export function recordOf(results: readonly PartResult[], bytes: number, at = new Date(), stats?: CallCounts): GroupRecord | null {
  const group = groupOf(results);
  if (!group) return null;
  const tools = results.filter(r => r.part !== 'helper' && r.part !== 'mcp');
  const passed = tools.filter(r => r.passed).length;
  const helper = helperOf(results);
  const mcp = mcpOf(results);
  return { group, source: 'tested', at: at.toISOString(), bytes, note: `${passed} of ${tools.length} parts passed`, ...(helper ? { helper } : {}), ...(mcp ? { mcp } : {}), ...(stats && stats.calls > 0 ? { calls: { calls: stats.calls, retried: stats.retried, failed: stats.failed } } : {}) };
}
