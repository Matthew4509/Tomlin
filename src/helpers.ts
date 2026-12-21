// Helpers: the model writing a chat's answer (the lead) hands one task in words to another hire, whose model answers it
// on its own PC (this PC's runner, or a linked PC), and gets back only that answer. Several at once on different PCs:
// at most 3 working for one chat, and one helper on a PC at a time (the next one for that PC waits). A helper has no
// tools, except the web's read tools when the lead asks for them (`web: true`): a page read and summarised by a helper
// does not fill the lead's context. Plan: docs/PLAN-2026-12-20-HELPERS-AND-TOOL-CALLS.md, part A.
//
// The plain parts are here with everything from outside handed in (the helper's model, the card, the web's tools, the
// chat's stream), so test/helpers.test.ts runs them with made-up brains. The chat's side is in src/server/chat.ts.
import type { ChatTurn, ToolBox } from './engine.ts';
import type { ToolDef } from './webtools.ts';
import type { ToolGroup } from './toolgroups.ts';

export type RunState = 'waiting' | 'working' | 'done' | 'failed' | 'stopped';

/** One task given to one helper. `pc.id` is 'here' for this PC. Times are ms since 1970. */
export interface HelperRun {
  id: string;
  chat: string;
  staff: { id: string; name: string };
  pc: { id: string; name: string };
  model: string;
  task: string;
  state: RunState;
  text: string;
  tokens: number;
  tps: number;
  started: number;
  ended?: number;
  error?: string;
}

/** A hire the lead may name: where their model is, its level, its tool group and its last speed (null: not measured). */
export interface HelperChoice {
  staff: { id: string; name: string };
  pc: { id: string; name: string };
  model: string;
  /** The brain to ask (a model id on this PC, or remote:<pc>:<model>). */
  ref: string;
  level: string;
  group: ToolGroup;
  tps: number | null;
  /** Its PC can call this PC's tools over the link (always true here): needed for a task with the web. */
  tools: boolean;
  /** Its PC has work running or waiting now (a chat, a speed test, another PC's work): '' when it is free. */
  busy?: string;
}

/** What the helper's model gave. */
export interface HelperAnswer {
  text: string;
  tokens?: number;
  tps?: number;
}

export interface HelperDeps {
  chat: string;
  choices: HelperChoice[];
  /** Asks the helper's model; `onText` is given the whole answer so far. `tools`: the web's read tools, when asked for. */
  ask: (c: HelperChoice, turns: ChatTurn[], onText: (text: string) => void, signal: AbortSignal, tools?: ToolBox) => Promise<HelperAnswer>;
  /** The helper's role prompt (src/staff.ts staffSystem). */
  system: (c: HelperChoice) => string;
  /** The Subagent permission's card for one helper (its tier decides when it is asked). */
  allow: (what: string) => Promise<boolean>;
  /** The chat's stream. */
  send: (event: string, data: unknown) => void;
  /** The web's read tools for one helper's task, under the chat's own web permission; none when Web is off in this chat. */
  web?: () => ToolBox | null;
  /** The answer's own end (Stop in the chat): every helper of it stops. */
  signal: AbortSignal;
  /** The longest one helper may take (ms). */
  timeout?: number;
  now?: () => number;
}

export const HELPER_TOOL = 'ask_helper';
/** The most of a helper's answer handed back to the lead (characters). */
export const RESULT_MAX = 6000;
/** At most this many helpers work at once for one chat. */
export const PER_CHAT = 3;
/** How long a helper's answer may be (word-pieces). */
export const HELPER_TOKENS = 1500;
const KEEP_RUNS = 50;
const KEEP_CHATS = 100;
const TEXT_EVERY_MS = 250;

/** The words on the card, after "<who> asks:". */
export const helperAsk = (c: HelperChoice, task: string, web: boolean): string =>
  `allow a helper? ${c.staff.name} would work on this task with ${c.model} on ${c.pc.name}${web ? ', reading web pages for it' : ''}: "${oneLine(task, 160)}"`;

/**
 * The line for the system turn when helpers are offered. `web`: Web is on in this chat. With it off the line used to
 * offer web reading all the same, and a slow model wrote helper calls for web questions that could only be refused
 * (HP 800, overnight test 21 Dec 2026).
 */
export const helperLine = (web: boolean): string => `You can give a task to a helper with ask_helper: another hire whose model works on it on its own PC and sends back only its answer. Give each helper one clear task in words with all it needs, since it does not see this chat. Several helpers can work at once: call ask_helper for each in the same turn. ${web ? 'Give a helper a page or a search to read and summarise (web: true), and you get back only its summary. ' : 'Web is off in this chat, so helpers cannot search or read web pages either. '}A helper can be wrong: check what it says before you rely on it. Put the helpers\' answers together in your own answer here in the chat; do not save them to a file unless the person asked for one.`;

const oneLine = (s: string, most: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > most ? `${t.slice(0, most - 1)}…` : t;
};

/** Choices fit to be named: never a model in the No tools group; Full and Basic before untested, then the faster. */
export function fitChoices(all: HelperChoice[]): HelperChoice[] {
  const rank: Record<ToolGroup, number> = { full: 0, basic: 0, untested: 1, none: 9 };
  // A helper whose PC is busy now comes after every free one: its task would wait behind that work (a speed test held
  // two helpers for their whole 15 minutes while a free PC had the same kind of model).
  return all.filter(c => c.group !== 'none').sort((a, b) => Number(!!a.busy) - Number(!!b.busy) || rank[a.group] - rank[b.group] || (b.tps ?? 0) - (a.tps ?? 0));
}

/**
 * The tool as the lead is offered it, its description naming each helper. Only what stays the same from one answer to
 * the next, in name order: the tools sit at the start of the prompt, and the helpers' speeds and busy state (which move
 * after every relayed answer) changed it each time, so the runner read the whole chat again on every message (37 minutes
 * on the HP 800 for what took a minute elsewhere, overnight test 21 Dec 2026). Busy is said when a busy helper is asked.
 */
export function helperDef(choices: HelperChoice[], web: boolean): ToolDef {
  const named = [...choices].sort((a, b) => a.staff.name.localeCompare(b.staff.name) || a.pc.name.localeCompare(b.pc.name));
  const list = named.map(c => `${c.staff.name} (on ${c.pc.name}, ${c.level}, ${c.model}${c.group === 'untested' ? ', untested with tools' : ''})`).join('; ');
  return {
    type: 'function',
    function: {
      name: HELPER_TOOL,
      description: `Give one task to a helper: another hire whose model works on it on its own PC; you get back only its answer. It does not see this chat, so say all it needs in the task. Several helpers can work at the same time: call this once for each in the same turn. ${web ? 'Give a helper a page or a search to read and summarise (web: true), and you get back only its summary, not the page. ' : ''}The helpers: ${list}.`,
      parameters: {
        type: 'object',
        properties: {
          staff: { type: 'string', enum: named.map(c => c.staff.name), description: 'The helper\'s name, as listed.' },
          task: { type: 'string', description: 'The task in plain words, with everything the helper needs to do it.' },
          ...(web ? { web: { type: 'boolean', description: 'true when the task needs web pages searched or read (the helper reads them and sends back a summary).' } } : {}),
        },
        required: ['staff', 'task'],
      },
    },
  };
}

// ---- The runs kept for each chat (memory only), and the places they wait for ----

const runs = new Map<string, HelperRun[]>();

function keep(run: HelperRun): void {
  const list = runs.get(run.chat) ?? [];
  list.push(run);
  if (list.length > KEEP_RUNS) list.splice(0, list.length - KEEP_RUNS);
  runs.delete(run.chat);
  runs.set(run.chat, list);
  while (runs.size > KEEP_CHATS) runs.delete(runs.keys().next().value!);
}

/** A chat's helper runs, oldest first, with their whole text (for a page opened later). */
export const runsOf = (chat: string): HelperRun[] => (runs.get(chat) ?? []).map(r => ({ ...r }));

/** For the tests: every run and place let go. */
export function resetHelpers(): void {
  runs.clear();
  pcBusy.clear();
  working.clear();
  waiting.splice(0);
}

/** PCs with a helper working now (any chat), and each chat's helpers working now. */
const pcBusy = new Set<string>();
const working = new Map<string, number>();
const waiting: Array<{ chat: string; pc: string; go: () => void }> = [];

const free = (chat: string, pc: string) => !pcBusy.has(pc) && (working.get(chat) ?? 0) < PER_CHAT;

function take(chat: string, pc: string): void {
  pcBusy.add(pc);
  working.set(chat, (working.get(chat) ?? 0) + 1);
}

function letGo(chat: string, pc: string): void {
  pcBusy.delete(pc);
  const n = (working.get(chat) ?? 1) - 1;
  if (n > 0) working.set(chat, n);
  else working.delete(chat);
  // The first that waited and can go now, goes (in the order they came).
  for (let i = 0; i < waiting.length; i++) {
    const w = waiting[i];
    if (!free(w.chat, w.pc)) continue;
    waiting.splice(i--, 1);
    take(w.chat, w.pc);
    w.go();
  }
}

/** Waits for the run's place (its PC free, and fewer than 3 working for its chat). False: stopped while it waited. */
function place(chat: string, pc: string, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (free(chat, pc) && !waiting.some(w => w.pc === pc)) {
    take(chat, pc);
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    const w = { chat, pc, go: () => { signal.removeEventListener('abort', off); resolve(true); } };
    const off = () => {
      const i = waiting.indexOf(w);
      if (i >= 0) waiting.splice(i, 1);
      resolve(false);
    };
    waiting.push(w);
    signal.addEventListener('abort', off, { once: true });
  });
}

let seq = 0;
const newId = () => `h${Date.now().toString(36)}${(seq++).toString(36)}`;

// ---- One answer's helpers ----

/** The helper tool for one answer, or null when there is no helper to name. */
export function makeHelpers(d: HelperDeps): { defs: ToolDef[]; lines: string[]; has: (name: string) => boolean; words: (args: string) => string; run: (name: string, args: string, signal?: AbortSignal) => Promise<string> } | null {
  const choices = fitChoices(d.choices);
  if (!choices.length) return null;
  // Busy helpers already pointed elsewhere in this answer: asked again, the task goes to them and waits.
  const pointed = new Set<HelperChoice>();
  const standing = (c: HelperChoice) => (c.group === 'untested' ? 1 : 0);
  const now = d.now ?? Date.now;
  const named = (args: string): { c?: HelperChoice; task: string; web: boolean; bad?: string } => {
    let a: Record<string, unknown>;
    try {
      a = args.trim() ? (JSON.parse(args) as Record<string, unknown>) : {};
    } catch {
      return { task: '', web: false, bad: `Those arguments were not valid JSON. Call ${HELPER_TOOL} again with {"staff": "<a name>", "task": "<the task>"}.` };
    }
    const who = String(a.staff ?? '').trim().toLowerCase();
    const task = String(a.task ?? '').trim();
    const c = choices.find(x => x.staff.name.toLowerCase() === who) ?? choices.find(x => x.staff.name.split(/\s+/)[0].toLowerCase() === who);
    const names = choices.map(x => x.staff.name).join(', ');
    if (!c) return { task, web: false, bad: `There is no helper called "${String(a.staff ?? '')}". The helpers you can ask: ${names}.` };
    if (!task) return { c, task, web: false, bad: `Say the task: call ${HELPER_TOOL} again with "task" in plain words.` };
    return { c, task: task.slice(0, 8000), web: a.web === true };
  };

  const run = async (name: string, args: string, signal?: AbortSignal): Promise<string> => {
    if (name !== HELPER_TOOL) return `There is no tool called "${name}".`;
    const got = named(args);
    if (got.bad || !got.c) return got.bad ?? 'Not done.';
    const c = got.c;
    const tools = got.web ? d.web?.() ?? null : null;
    if (got.web && !tools) return `Not done: Web is not on in this chat, so ${c.staff.name} cannot read pages for you. Do it without the web, or say the person can turn Web on.`;
    if (got.web && !c.tools) return `Not done: ${c.pc.name} runs an older TOMLIN that cannot read pages for a helper. Ask another helper, or do it yourself.`;
    // Busy now (the tool no longer says so): a free helper as good (tested with tools when this one is) is named
    // once instead of waiting behind that PC's work. With none, or asked for this one again, the task waits as before.
    if (c.busy && !pointed.has(c)) {
      const free = choices.find(x => x !== c && !x.busy && standing(x) <= standing(c) && (!got.web || x.tools));
      if (free) pointed.add(c);
      if (free) return `Not asked: ${c.pc.name} is busy now (${c.busy}), so ${c.staff.name}'s task would wait. ${free.staff.name} (on ${free.pc.name}) is free: call ${HELPER_TOOL} with staff "${free.staff.name}", or do it yourself.`;
    }
    if (!(await d.allow(helperAsk(c, got.task, got.web)))) return `The person did not allow a helper for this task, so nothing was asked of ${c.staff.name}. Do this part yourself, or say plainly that it was not done.`;

    const r: HelperRun = { id: newId(), chat: d.chat, staff: { ...c.staff }, pc: { ...c.pc }, model: c.model, task: got.task, state: 'waiting', text: '', tokens: 0, tps: 0, started: now() };
    keep(r);
    let sent = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const emit = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      // `at`: where `add` starts in the whole text, so a page that hears an event twice (a replayed answer) adds it once.
      const at = sent;
      const add = r.text.slice(sent);
      sent = r.text.length;
      const end = r.state === 'done' || r.state === 'failed' || r.state === 'stopped';
      d.send('helper', { id: r.id, state: r.state, staff: r.staff, pc: r.pc, model: r.model, task: r.task, add, at, tokens: r.tokens, tps: r.tps, started: r.started, ...(r.ended !== undefined ? { ended: r.ended } : {}), ...(r.error ? { error: r.error } : {}), ...(end ? { text: r.text } : {}) });
    };
    emit();

    const stops = [d.signal, ...(signal ? [signal] : []), AbortSignal.timeout(d.timeout ?? 15 * 60_000)];
    const stop = AbortSignal.any(stops);
    const stopped = () => d.signal.aborted || !!signal?.aborted;
    const end = (state: RunState, error?: string) => {
      r.state = state;
      r.ended = now();
      if (error) r.error = error;
      emit();
    };

    if (!(await place(d.chat, c.pc.id, stop))) {
      end('stopped');
      return `Stopped: ${c.staff.name} was not asked (the answer was stopped while the helper waited for ${c.pc.name}).`;
    }
    let firstAt = 0;
    try {
      r.state = 'working';
      emit();
      const system = [d.system(c), `You are a helper: another model gave you the task below. Do just that task and answer in plain words, in under 600 words. You do not see its chat${tools ? '' : ' and have no tools'}.${tools ? ' You can search the web and read pages: read what the task needs, then answer with a summary of what you found and the addresses you read.' : ''}`].filter(Boolean).join('\n\n');
      const turns: ChatTurn[] = [{ role: 'system', content: system }, { role: 'user', content: got.task }];
      const answer = await d.ask(c, turns, text => {
        if (!text || text === r.text) return;
        if (!firstAt) firstAt = now();
        r.text = text;
        // About four characters a word-piece while it writes; the model's own count once it has finished.
        r.tokens = Math.max(1, Math.round(text.length / 4));
        const secs = (now() - firstAt) / 1000;
        r.tps = secs > 0.5 ? Math.round((r.tokens / secs) * 10) / 10 : 0;
        if (!timer) timer = setTimeout(emit, TEXT_EVERY_MS);
      }, stop, tools ?? undefined);
      if (stopped()) {
        end('stopped');
        return `Stopped: ${c.staff.name}'s task was stopped.`;
      }
      const text = (answer.text ?? '').trim();
      r.text = text;
      if (answer.tokens) r.tokens = answer.tokens;
      else r.tokens = Math.max(text ? 1 : 0, Math.round(text.length / 4));
      if (answer.tps) r.tps = Math.round(answer.tps * 10) / 10;
      if (!text) {
        end('failed', 'it gave no answer');
        return `${c.staff.name} on ${c.pc.name} gave no answer. Carry on without this part, or do it yourself.`;
      }
      end('done');
      const cut = text.length > RESULT_MAX;
      return `${c.staff.name} (${c.model} on ${c.pc.name}) answered:\n\n${cut ? text.slice(0, RESULT_MAX) : text}${cut ? `\n\n[cut: the answer was ${text.length} characters; this is its first ${RESULT_MAX}]` : ''}`;
    } catch (e) {
      if (stopped()) {
        end('stopped');
        return `Stopped: ${c.staff.name}'s task was stopped.`;
      }
      const why = oneLine(stop.aborted ? `it took longer than ${Math.round((d.timeout ?? 15 * 60_000) / 60_000)} minutes` : (e as Error)?.message || String(e), 300).replace(/\.$/, '');
      end('failed', why);
      return `${c.staff.name} on ${c.pc.name} could not do it: ${why}. Carry on without this part, or do it yourself.`;
    } finally {
      if (timer) clearTimeout(timer);
      letGo(d.chat, c.pc.id);
    }
  };

  return {
    defs: [helperDef(choices, !!d.web)],
    lines: [helperLine(!!d.web)],
    has: name => name === HELPER_TOOL,
    words: args => {
      const got = named(args);
      return got.c ? `Asking ${got.c.staff.name} on ${got.c.pc.name} to help…` : 'Asking a helper…';
    },
    run,
  };
}

// ---- Who can help now ----

/** A linked PC as remoteStatus gives it (only what is read here). */
export interface PcNow {
  id: string;
  name: string;
  ok: boolean;
  backupsOnly?: boolean;
  heldByCluster?: boolean;
  /** Its work line now (the hello's): what is running and waiting there. */
  line?: { running: number; waiting: number } | null;
  model?: string | null;
  models?: Array<{ id: string; name: string; kind?: string; write?: number }>;
}

export interface ChoiceInput {
  members: Array<{ id: string; name: string; model?: string | null; role: string }>;
  /** The lead's hire id ('' for a chat with no hire). */
  lead: string;
  /** The lead's own PC ('here' or a linked PC's id): never a helper's (its model is busy writing the answer). */
  leadPc: string;
  pcs: PcNow[];
  /** A model on this PC that is loaded now in a runner other than the lead's: its name; else null. */
  here: (id: string) => string | null;
  /** A chat model's role kind (chat, image, video): only chat hires help. */
  kind: (role: string) => string;
  level: (m: { model?: string | null }) => string;
  group: (ref: string, model: string) => ToolGroup;
  /** The last speed measured here for a model on this PC (tok/s). */
  speedHere: (id: string) => number | null;
  canTools: (ref: string) => boolean;
  parse: (ref: string) => { kind: 'none' } | { kind: 'here'; id: string } | { kind: 'remote'; pc: string; model?: string };
}

/** The hires who can help now: not the lead, a chat role, and a PC that answers now with their model. */
export function helperChoices(i: ChoiceInput): HelperChoice[] {
  const out: HelperChoice[] = [];
  for (const m of i.members) {
    if (m.id === i.lead || i.kind(m.role) !== 'chat' || !m.model) continue;
    const ref = i.parse(m.model);
    if (ref.kind === 'here') {
      // A second runner here answers beside the lead's; the lead's own runner never does (it is writing the answer).
      const name = i.here(ref.id);
      if (!name) continue;
      out.push({ staff: { id: m.id, name: m.name }, pc: { id: 'here', name: 'this PC' }, model: name, ref: m.model, level: i.level(m), group: i.group(m.model, name), tps: i.speedHere(ref.id), tools: true });
    } else if (ref.kind === 'remote') {
      if (ref.pc === i.leadPc) continue;
      const pc = i.pcs.find(p => p.id === ref.pc);
      if (!pc?.ok || pc.backupsOnly || pc.heldByCluster) continue;
      const there = ref.model ? pc.models?.find(x => x.id === ref.model) : null;
      if (ref.model && (!there || there.kind === 'image')) continue;
      const name = there?.name ?? pc.model ?? '';
      if (!name) continue;
      const busy = pc.line && (pc.line.running > 0 || pc.line.waiting > 0) ? `${pc.line.running} running, ${pc.line.waiting} waiting` : '';
      out.push({ staff: { id: m.id, name: m.name }, pc: { id: pc.id, name: pc.name }, model: name, ref: m.model, level: i.level(m), group: i.group(m.model, name), tps: there?.write ?? null, tools: i.canTools(m.model), ...(busy ? { busy } : {}) });
    }
  }
  return out;
}
