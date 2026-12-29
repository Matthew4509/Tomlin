// Tools over the link: a chat model on a linked PC may use the tools of the PC that asked (files, web, research, the
// subagent check ...). The model's loop (ask, read its calls, ask again) runs on the PC that holds the model, as it
// does for the web tools; what is different is who RUNS a call. The model's PC does not run it: it sends the call back
// on the open answer as a "tool" event, the asking PC runs it (with its own permissions, folder and cards) and posts
// the result to /worker/tool-result, and the loop goes on. So the model's PC never sees a folder, a page or a
// permission of the asking PC except the one result it was given.
//
// Host side (the PC that asked): toWire, hostHandler. Model's side (the node): cleanWire, nodeBox, ToolWaits.
// Tested in test/tooltalk.test.ts; the whole path with a real model in docs/handoffs/tests-2026-11-10-real-models.
import { randomBytes } from 'node:crypto';
import { setTimeout as nap } from 'node:timers/promises';
import type { ToolBox } from '../engine.ts';
import { TOOL_END } from '../outbox.ts';
import { GROW_MS, MOST_ROUNDS, type Grow, type RoundsEnd, type RoundsEndSaid } from '../rounds.ts';
import { claimRecheckMcp } from '../claims.ts';
import { blindWords, capPictures, PictureShelf, shownWords, type ToolPicture } from '../toolpics.ts';

/** How long the model's PC waits for the asking PC to run one call (a permission card waits up to 10 minutes). */
export const TOOL_WAIT_MS = 15 * 60_000;
/** A guest's call is waited for 2 minutes only (guest audit P2-3: 12 calls of 15 minutes held this PC's model for hours). */
export const GUEST_TOOL_WAIT_MS = 2 * 60_000;
/**
 * A call is waited on only while the asking PC still follows the answer: with nobody following for this long (longer
 * than the 2 minutes that PC takes to come back after its connection drops), it went away for good (it was restarted,
 * or turned off), so no result can come. The whole answer is then ended, as Stop would end it, and this PC's line moves:
 * an answer waiting on calls for a PC that had restarted held a linked PC's line for hours (5 Dec 2026), 15 minutes a
 * call over up to 24 rounds.
 */
export const TOOL_GONE_MS = 150_000;
/** How often a waiting call looks whether the asking PC still follows. */
const GONE_LOOK_MS = 5_000;

/** Whether the asking PC still follows the answer, and how the answer is ended when it is gone. */
export interface Asker {
  present: () => boolean;
  giveUp: () => void;
}
/** The most tools one answer may offer, and the biggest definition, argument and result taken over the link. */
export const MAX_DEFS = 48;
export const MAX_DEF_CHARS = 12_000;
export const MAX_ARGS_CHARS = 20_000;
/**
 * The biggest call's arguments the model's PC sends back over the link: a whole file to save is often past
 * MAX_ARGS_CHARS (about 450 lines), and was cut there, so the asking PC read it as not JSON and the save never happened
 * (tool audit T1). A call past this is answered on the model's PC, in words, and never sent cut.
 */
export const MAX_LINK_ARGS_CHARS = 200_000;
export const MAX_RESULT_CHARS = 200_000;
/** The most rounds an answer is given at the start (48 from 2.3.58: MCP answers on a linked PC, src/mcp/kit.ts MCP_FAR_ROUNDS; 24 before). */
export const MAX_ROUNDS = 48;
/**
 * The most rounds one answer may grow to (src/rounds.ts: an answer that is getting on is granted more): the same safety
 * ceiling as on the asking PC (MOST_ROUNDS), so a model here and one on a linked PC end the same way. 60 before.
 */
export const MAX_GROWN = MOST_ROUNDS;
/**
 * Said in the hello of a PC that grows an MCP answer sent with `grow` and says when it ran out (a toolnote of kind
 * "out"). A PC without it is sent an MCP answer's tools with no grow and keeps to its start (48), as before, so the
 * asking PC still knows it ran out from its last call's round.
 */
export const ROUNDS_CAN = 'rounds-grow';

/**
 * What goes over: the definitions the model is shown, how many rounds of calls, and which may run side by side. `grow`:
 * the model's PC grants more rounds itself while the answer is getting on (src/rounds.ts); a PC from before it came
 * leaves it out and stops at `rounds`.
 */
export interface WireTools {
  defs: unknown[];
  rounds: number;
  parallel: string[];
  grow?: Grow;
  /** Offered a program's MCP tools: a change claimed with no call is asked again on the model's PC (src/claims.ts). */
  claimCheck?: boolean;
}

const nameOf = (def: unknown): string | null => {
  const f = (def as { function?: { name?: unknown } } | null)?.function;
  return typeof f?.name === 'string' && /^[A-Za-z_][\w-]{0,63}$/.test(f.name) ? f.name : null;
};

/** The asking PC's tool box as it goes over the link. */
export function toWire(box: Pick<ToolBox, 'defs' | 'rounds' | 'parallel' | 'grow' | 'claimCheck'>): WireTools {
  const names = box.defs.map(nameOf).filter((n): n is string => !!n);
  return { defs: box.defs, rounds: box.rounds, parallel: box.parallel ? names.filter(n => box.parallel!(n)) : [], ...(box.grow ? { grow: { step: box.grow.step, most: box.grow.most, ...(box.grow.mcp ? { mcp: true } : {}), ...(box.grow.ms ? { ms: timeLeft(box.grow) } : {}) } } : {}), ...(box.claimCheck ? { claimCheck: true } : {}) };
}

/**
 * The time budget as it goes over the link: what is left of it now, counted from the start of the question (Grow.from),
 * at least 1 ms (none left: the other PC grows no more). The two PCs' clocks may differ, so no time of day goes over.
 */
export const timeLeft = (grow: Pick<Grow, 'ms' | 'from'>, now = Date.now()): number => Math.max(1, Math.floor((grow.ms ?? 0) - (grow.from ? Math.max(0, now - grow.from) : 0)));

/** The most rounds an answer may have, grown or not: what the asking PC holds the other PC to. */
export const roundsCap = (box: Pick<ToolBox, 'rounds' | 'grow'>): number => Math.max(1, box.rounds, box.grow ? Math.min(MAX_GROWN, box.grow.most) : 0);

/**
 * The box as it is sent to a PC with `can` in its hello: one that cannot grow an MCP answer (no ROUNDS_CAN) gets it with
 * no grow, so it keeps to the rounds given and this PC sees when it ran out (Q5). A file answer's grow goes to every PC.
 */
export function boxForPc<T extends Pick<ToolBox, 'grow'>>(box: T, can: readonly string[]): T {
  if (!box.grow?.mcp || can.includes(ROUNDS_CAN)) return box;
  const { grow: _grow, ...rest } = box;
  return rest as T;
}

/** The most calls this PC runs for one answer on a linked PC: MAX_HOST_CALLS, or two a round for an answer that grows. */
export const hostCalls = (box: Pick<ToolBox, 'rounds' | 'grow'>): number => (box.grow ? Math.max(MAX_HOST_CALLS, roundsCap(box) * 2) : MAX_HOST_CALLS);
/** A `grow` from the wire, within MAX_GROWN, or null when it is not one. */
function cleanGrow(v: unknown, rounds: number): Grow | null {
  const g = v as Partial<Grow> | null | undefined;
  if (!g || typeof g !== 'object') return null;
  const step = Math.floor(Number(g.step));
  const most = Math.min(MAX_GROWN, Math.floor(Number(g.most)));
  // The time budget: never longer than this PC's own (GROW_MS).
  const ms = Math.min(GROW_MS, Math.floor(Number(g.ms)));
  return Number.isFinite(step) && step >= 1 && Number.isFinite(most) && most > rounds ? { step: Math.min(step, MAX_GROWN), most, ...(g.mcp === true ? { mcp: true } : {}), ...(Number.isFinite(ms) && ms > 0 ? { ms } : {}) } : null;
}

/** What the model's PC accepts from the wire: well-formed function definitions only, capped. Null: no tools asked. */
export function cleanWire(v: unknown): WireTools | null {
  const w = v as Partial<WireTools> | null | undefined;
  if (!w || typeof w !== 'object' || !Array.isArray(w.defs)) return null;
  const defs: unknown[] = [];
  const seen = new Set<string>();
  for (const d of w.defs) {
    const n = nameOf(d);
    if (!n || seen.has(n) || (d as { type?: unknown }).type !== 'function' || JSON.stringify(d).length > MAX_DEF_CHARS) continue;
    seen.add(n);
    defs.push(d);
    if (defs.length >= MAX_DEFS) break;
  }
  if (!defs.length) return null;
  const parallel = (Array.isArray(w.parallel) ? w.parallel : []).filter((n): n is string => typeof n === 'string' && seen.has(n));
  // A wire that grows may start past MAX_ROUNDS (never past MAX_GROWN); one that does not keeps to MAX_ROUNDS, as before.
  const asked = Math.max(1, Math.floor(Number(w.rounds) || 1));
  const grow = cleanGrow(w.grow, Math.min(MAX_ROUNDS, asked));
  const rounds = Math.min(grow ? Math.min(MAX_GROWN, grow.most) : MAX_ROUNDS, asked);
  return { defs, rounds, parallel, ...(grow ? { grow } : {}), ...(w.claimCheck === true ? { claimCheck: true } : {}) };
}

/** Calls the model's PC has sent and is waiting on, by "link|rid|id". */
export class ToolWaits {
  private waits = new Map<string, (result: string, pictures?: ToolPicture[]) => void>();

  /** As waitWith, the result's text only. */
  wait(key: string, signal: AbortSignal, ms = TOOL_WAIT_MS, asker?: Asker, goneMs = TOOL_GONE_MS): Promise<string> {
    return this.waitWith(key, signal, ms, asker, goneMs).then(r => r.text);
  }

  /**
   * Waits for the result of one call: it comes, or the answer is stopped, or the time runs out, or (`asker` given) the
   * asking PC has followed the answer no more for TOOL_GONE_MS: then the answer is given up (asker.giveUp).
   */
  waitWith(key: string, signal: AbortSignal, ms = TOOL_WAIT_MS, asker?: Asker, goneMs = TOOL_GONE_MS): Promise<{ text: string; pictures: ToolPicture[] }> {
    return new Promise(resolve => {
      const end = (text: string, pictures: ToolPicture[] = []) => {
        clearTimeout(timer);
        clearInterval(look);
        signal.removeEventListener('abort', onAbort);
        this.waits.delete(key);
        resolve({ text, pictures });
      };
      const onAbort = () => end('The answer was stopped before this tool finished.');
      const timer = setTimeout(() => end('The tool did not give a result in time (the PC that asked did not answer).'), ms);
      let awaySince = 0;
      const look = asker
        ? setInterval(() => {
            if (asker.present()) return void (awaySince = 0);
            awaySince ||= Date.now();
            if (Date.now() - awaySince < goneMs) return;
            end('The PC that asked went away while this tool waited for it, so the answer was ended.');
            asker.giveUp();
          }, Math.min(GONE_LOOK_MS, Math.max(50, Math.floor(goneMs / 4))))
        : undefined;
      look?.unref?.();
      this.waits.set(key, end);
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** A result arrived (with the pictures it brought, already checked: src/toolpics.ts cleanWirePictures): true when a call was waiting for it. */
  give(key: string, result: string, pictures: ToolPicture[] = []): boolean {
    const end = this.waits.get(key);
    if (!end) return false;
    end(String(result).slice(0, MAX_RESULT_CHARS), capPictures(pictures));
    return true;
  }

  get size(): number {
    return this.waits.size;
  }
}

/**
 * The model's PC: a tool box whose calls go back to the asking PC. `prefix` is "link|rid|", so one asking PC's answers
 * never meet another's. Calls by a name that was not offered are answered here, in words, and not sent. Each call's id
 * starts with a tag of this box (stable review N4): an answer run again after this PC restarted counts its calls from 1
 * again, and the asking PC, which answers a known id from what it already got, gave the new run's first call the old
 * run's result. Once a call's wait is over its end is said (TOOL_END), so the outbox no longer gives it to a PC that
 * comes back (RB3). Pictures a result brought (an MCP tool's) are shown to this PC's model when `sees` (it was started
 * with its vision add-on); else the result says plainly that it cannot see them (src/toolpics.ts).
 */
export function nodeBox(wire: WireTools, send: (event: string, data: Record<string, unknown>) => void, waits: ToolWaits, prefix: string, waitMs = TOOL_WAIT_MS, asker?: Asker, goneMs = TOOL_GONE_MS, sees = false): ToolBox {
  const offered = new Set(wire.defs.map(nameOf));
  const parallel = new Set(wire.parallel);
  const tag = randomBytes(4).toString('hex');
  const shelf = new PictureShelf();
  let n = 0;
  return {
    picturesOf: text => shelf.take(text),
    defs: wire.defs,
    rounds: wire.rounds,
    // The time budget here counts from when the ask came (the asking PC sent what was left of it: timeLeft).
    ...(wire.grow ? { grow: wire.grow.ms ? { ...wire.grow, from: Date.now() } : wire.grow } : {}),
    // Asked of the asking PC: an answer that says it changed the program with no call sent there is asked once more.
    ...(wire.claimCheck ? { claimCheck: true, recheck: (text: string) => claimRecheckMcp(text, n) } : {}),
    parallel: name => parallel.has(name),
    // A call the engine here answered itself (it could not be read, or it was the same as in the rounds before) never
    // goes to the asking PC as a call: it is told as a note, so the chat there shows the same status line as its own.
    onBroken: (name, why) => send(TOOL_NOTE, { kind: 'broken', name, why: String(why).slice(0, 300) }),
    onRepeat: name => send(TOOL_NOTE, { kind: 'repeat', name }),
    // The rounds ran out here (grown ones too): the asking PC is told, with why, as its own engine tells it (ROUNDS_CAN).
    onOutOfRounds: (rounds, end) => send(TOOL_NOTE, { kind: 'out', rounds, ...(end ? { why: end.why, onward: end.onward } : {}) }),
    run: async (name, args, signal, round) => {
      if (!offered.has(name)) return `There is no tool called "${name}".`;
      const said = String(args);
      if (said.length > MAX_LINK_ARGS_CHARS) return `This ${name} call is too long to send to the PC that asked (${said.length.toLocaleString('en')} letters; ${MAX_LINK_ARGS_CHARS.toLocaleString('en')} at most), so it was not run. Split the work: save a long file in parts, or change it with edit_file.`;
      const id = `${tag}-${round}-${++n}`;
      const wait = waits.waitWith(prefix + id, signal, waitMs, asker, goneMs);
      send('tool', { id, name, args: said, round });
      const got = await wait.finally(() => send(TOOL_END, { id }));
      if (!got.pictures.length) return got.text;
      if (!sees) return `${got.text}\n${blindWords(got.pictures.length)}`;
      const text = `${got.text}\n${shownWords(got.pictures.length)}`;
      shelf.put(text, got.pictures);
      return text;
    },
  };
}

/**
 * The event the model's PC sends for a call its engine answered itself, not run (`kind` broken or repeat), or when its
 * rounds ran out (`kind` out, ROUNDS_CAN). A PC from before it came sends none, and one from before it ignores it (an
 * event it does not know).
 */
export const TOOL_NOTE = 'toolnote';

/** Why the rounds ended, as the model's PC said it (one of growRounds' words), or null. */
const ENDS: readonly RoundsEnd[] = ['ceiling', 'time', 'stall', 'loop'];
const endOf = (data: Record<string, unknown>): RoundsEndSaid | null => (ENDS.includes(data.why as RoundsEnd) ? { why: data.why as RoundsEnd, onward: data.onward === true } : null);

/**
 * The asking PC: a note from the model's PC (TOOL_NOTE) told to this PC's box, as onBroken or onRepeat, so its chat says
 * it as it does for a call of its own. Only a tool it offered, and no more notes than MAX_HOST_CALLS * 2 for one answer.
 * Its rounds running out there (kind out) is told once, as onOutOfRounds, within the rounds this PC holds it to.
 */
export function hostNotes(box: Pick<ToolBox, 'defs' | 'onBroken' | 'onRepeat'> & Partial<Pick<ToolBox, 'onOutOfRounds' | 'rounds' | 'grow'>>): (data: Record<string, unknown>) => void {
  const offered = new Set(box.defs.map(nameOf).filter((n): n is string => !!n));
  let told = 0;
  let out = false;
  return data => {
    if (data.kind === 'out') {
      if (out) return;
      out = true;
      const given = box.rounds ?? 1;
      const rounds = Math.max(1, Math.min(roundsCap({ rounds: given, ...(box.grow ? { grow: box.grow } : {}) }), Math.floor(Number(data.rounds)) || given));
      const end = endOf(data);
      try {
        if (end) box.onOutOfRounds?.(rounds, end);
        else box.onOutOfRounds?.(rounds);
      } catch {
        // Saying it is never allowed to stop the answer.
      }
      return;
    }
    const name = typeof data.name === 'string' ? data.name : '';
    if (!offered.has(name) || told >= MAX_HOST_CALLS * 2) return;
    try {
      if (data.kind === 'broken') {
        told++;
        box.onBroken?.(name, typeof data.why === 'string' ? data.why.slice(0, 300) : '');
      } else if (data.kind === 'repeat') {
        told++;
        box.onRepeat?.(name);
      }
    } catch {
      // Saying it is never allowed to stop the answer.
    }
  };
}

/** The most calls the model's PC may have this PC run for one answer, whatever it says. */
export const MAX_HOST_CALLS = 64;

/**
 * How long the asking PC waits before it posts a result again when the post failed (the Wi-Fi blipped as it went): two
 * more tries, then the call is left to the model's PC, which gives it again when the answer is followed again (RB3).
 */
export const POST_RETRY_MS: readonly number[] = [2_000, 5_000];

/**
 * A result's post that the model's PC answered: thrown on for an answer worth posting again (it could not take it now:
 * a fault there, or too busy taking in other large requests), so the post is tried again. A 404 ("no call is waiting
 * for that result any more") is final: that call ended there.
 */
export function postTaken(res: { status: number }): void {
  if (res.status >= 500 || res.status === 429) throw new Error(`the result was not taken there (${res.status}).`);
}

/**
 * The tools this PC offers to a PC it is only a guest on: none that reads or writes this PC's files, notes, screen or
 * commands (that PC's owner is not this PC's owner), only the web, sums and a finding shown to the person here.
 */
export const GUEST_SIDE_TOOLS: readonly string[] = ['web_search', 'open_page', 'calculate', 'suggest_finding'];

/** A tool box cut down to the tools named in `keep` (null: none left to offer). Calls by other names are refused here. */
export function onlyTools<T extends Pick<ToolBox, 'defs' | 'run'>>(box: T, keep: readonly string[]): T | null {
  const defs = box.defs.filter(d => keep.includes(nameOf(d) ?? ''));
  if (!defs.length) return null;
  return { ...box, defs, run: (name, args, signal, round) => (keep.includes(name) ? box.run(name, args, signal, round) : Promise.resolve(`There is no tool called "${name}".`)) };
}

/**
 * The asking PC: runs each call the model's PC sends, once (a connection that came back may send the same call again:
 * the result already got is posted again), and posts the result. Never throws: a tool that fails gives its words.
 * Only a tool it offered (by name), no more than hostCalls calls, and no more rounds than it offered (grown to its
 * most, roundsCap: the model's PC decides when to grow): the rounds are counted here (each new round number the other PC
 * gives is one more), never taken from the number it sends.
 */
export function hostHandler(box: Pick<ToolBox, 'run' | 'onCall' | 'defs' | 'rounds' | 'grow' | 'picturesOf'>, signal: AbortSignal, post: (id: string, result: string, pictures?: ToolPicture[]) => Promise<unknown>, retryMs: readonly number[] = POST_RETRY_MS, rid = ''): (data: Record<string, unknown>) => void {
  const calls = new Map<string, Promise<HostResult>>();
  /**
   * A result is posted, and posted again after a failure (POST_RETRY_MS) until the answer is stopped: one lost post
   * left the model's PC waiting 15 minutes for a result already got here, and then told it the tool gave none (RB3).
   */
  const postSure = async (id: string, got: HostResult) => {
    for (let i = 0; ; i++) {
      try {
        await (got.pictures?.length ? post(id, got.text, got.pictures) : post(id, got.text));
        return;
      } catch {
        // Tried again below, while the answer goes on.
      }
      if (signal.aborted || i >= retryMs.length) return;
      await nap(retryMs[i], undefined, { signal }).catch(() => undefined);
      if (signal.aborted) return;
    }
  };
  const offered = new Set(box.defs.map(nameOf).filter((n): n is string => !!n));
  const cap = roundsCap(box);
  const most = hostCalls(box);
  /** The round numbers the other PC has used, in the order they came: a call's round here is its place in this list. */
  const rounds: string[] = [];
  let ran = 0;
  return data => {
    const id = typeof data.id === 'string' ? data.id.slice(0, 40) : '';
    const name = typeof data.name === 'string' ? data.name : '';
    if (!id || !name) return;
    const args = typeof data.args === 'string' ? data.args : '';
    // A call of the same request id that an earlier run here already ran (a job step asked again after "Lost the
    // connection part-way" follows the answer still running there, which sends its waiting call again): its result is
    // posted, never run a second time (round 2 F2). Only a call id with the run's tag (nodeBox): a node before 2.3.41
    // numbers its calls from "0-1" again on every run, so a fresh run there under the same request id would be given the
    // old run's results and its tools would never run.
    const keep = rid && RUN_TAGGED.test(id) ? rid : '';
    let call = calls.get(id) ?? (keep ? ranBefore(keep, id) : undefined);
    if (call) calls.set(id, call);
    if (!call) {
      // Every new call is counted, whatever its name or round: past twice the cap, the other PC is sending without end
      // (calls by names never offered, or in ever new rounds), and a new one gets no answer at all.
      if (calls.size >= most * 2) return;
      const said = String(data.round ?? '').slice(0, 20);
      if (!rounds.includes(said)) rounds.push(said);
      const round = rounds.indexOf(said);
      if (++ran > most) call = Promise.resolve({ text: `This PC runs no more than ${most} tool calls for one answer. Answer with what you have.` });
      else if (!offered.has(name)) call = Promise.resolve({ text: `There is no tool called "${name}".` });
      else if (round >= cap) call = Promise.resolve({ text: `This PC runs tools for no more than ${cap} rounds in one answer. Answer with what you have.` });
      if (call) {
        calls.set(id, call);
        if (keep) keepRan(keep, id, call);
        void call.then(result => postSure(id, result));
        return;
      }
      try {
        box.onCall?.(name, args);
      } catch {
        // Saying what it is doing is never allowed to stop the call.
      }
      // The pictures it brought go with it (an MCP tool's, src/toolpics.ts): the other PC shows them to its model when
      // it can see, and says plainly that it cannot when it cannot.
      call = box.run(name, args, signal, round).then(
        r => {
          const pictures = capPictures(box.picturesOf?.(String(r)) ?? []);
          return { text: String(r).slice(0, MAX_RESULT_CHARS), ...(pictures.length ? { pictures } : {}) };
        },
        e => ({ text: `The tool failed: ${(e as Error).message}` }),
      );
      calls.set(id, call);
      if (keep) keepRan(keep, id, call);
    }
    void call.then(result => postSure(id, result));
  };
}

/** How long a call's result is kept by its request id after it was last asked for (F2). */
export const RAN_KEEP_MS = 15 * 60_000;
/** A call id that carries its run's tag (nodeBox: "<8 hex>-<round>-<n>"): only these are kept and given again by request id. */
const RUN_TAGGED = /^[0-9a-f]{8}-[^-]+-\d+$/;
/** A call's result as the asking PC posts it: its text, and the pictures it brought (none from most tools). */
interface HostResult {
  text: string;
  pictures?: ToolPicture[];
}

/** The calls run for each request id, across hostHandlers (one is made for each run of an answer). */
const ranByRid = new Map<string, { call: Promise<HostResult>; at: number }>();
function ranBefore(rid: string, id: string, now = Date.now()): Promise<HostResult> | undefined {
  const k = `${rid}|${id}`;
  const r = ranByRid.get(k);
  if (!r) return undefined;
  if (now - r.at > RAN_KEEP_MS) {
    ranByRid.delete(k);
    return undefined;
  }
  r.at = now;
  return r.call;
}
function keepRan(rid: string, id: string, call: Promise<HostResult>, now = Date.now()): void {
  for (const [k, r] of ranByRid) if (now - r.at > RAN_KEEP_MS) ranByRid.delete(k);
  ranByRid.set(`${rid}|${id}`, { call, at: now });
  // Never without end: the oldest go first.
  while (ranByRid.size > 2000) ranByRid.delete(ranByRid.keys().next().value!);
}
