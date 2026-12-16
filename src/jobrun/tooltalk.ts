// Tools over the link: a chat model on a linked PC may use the tools of the PC that asked (files, web, research, the
// subagent check ...). The model's loop (ask, read its calls, ask again) runs on the PC that holds the model, as it
// does for the web tools; what is different is who RUNS a call. The model's PC does not run it: it sends the call back
// on the open answer as a "tool" event, the asking PC runs it (with its own permissions, folder and cards) and posts
// the result to /worker/tool-result, and the loop goes on. So the model's PC never sees a folder, a page or a
// permission of the asking PC except the one result it was given.
//
// Host side (the PC that asked): toWire, hostHandler. Model's side (the node): cleanWire, nodeBox, ToolWaits.
// Tested in test/tooltalk.test.ts; the whole path with a real model in docs/handoffs/tests-2026-11-10-real-models.
import type { ToolBox } from '../engine.ts';
import type { Grow } from '../rounds.ts';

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
export const MAX_RESULT_CHARS = 200_000;
export const MAX_ROUNDS = 24;
/** The most rounds one answer may grow to (src/rounds.ts: a file answer that is getting on is granted more). */
export const MAX_GROWN = 60;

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
}

const nameOf = (def: unknown): string | null => {
  const f = (def as { function?: { name?: unknown } } | null)?.function;
  return typeof f?.name === 'string' && /^[A-Za-z_][\w-]{0,63}$/.test(f.name) ? f.name : null;
};

/** The asking PC's tool box as it goes over the link. */
export function toWire(box: Pick<ToolBox, 'defs' | 'rounds' | 'parallel' | 'grow'>): WireTools {
  const names = box.defs.map(nameOf).filter((n): n is string => !!n);
  return { defs: box.defs, rounds: box.rounds, parallel: box.parallel ? names.filter(n => box.parallel!(n)) : [], ...(box.grow ? { grow: { step: box.grow.step, most: box.grow.most } } : {}) };
}

/** The most rounds an answer may have, grown or not: what the asking PC holds the other PC to. */
export const roundsCap = (box: Pick<ToolBox, 'rounds' | 'grow'>): number => Math.max(1, box.rounds, box.grow ? Math.min(MAX_GROWN, box.grow.most) : 0);

/** A `grow` from the wire, within MAX_GROWN, or null when it is not one. */
function cleanGrow(v: unknown, rounds: number): Grow | null {
  const g = v as Partial<Grow> | null | undefined;
  if (!g || typeof g !== 'object') return null;
  const step = Math.floor(Number(g.step));
  const most = Math.min(MAX_GROWN, Math.floor(Number(g.most)));
  return Number.isFinite(step) && step >= 1 && Number.isFinite(most) && most > rounds ? { step: Math.min(step, MAX_GROWN), most } : null;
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
  const rounds = Math.max(1, Math.min(MAX_ROUNDS, Math.floor(Number(w.rounds) || 1)));
  const grow = cleanGrow(w.grow, rounds);
  return { defs, rounds, parallel, ...(grow ? { grow } : {}) };
}

/** Calls the model's PC has sent and is waiting on, by "link|rid|id". */
export class ToolWaits {
  private waits = new Map<string, (result: string) => void>();

  /**
   * Waits for the result of one call: it comes, or the answer is stopped, or the time runs out, or (`asker` given) the
   * asking PC has followed the answer no more for TOOL_GONE_MS: then the answer is given up (asker.giveUp).
   */
  wait(key: string, signal: AbortSignal, ms = TOOL_WAIT_MS, asker?: Asker, goneMs = TOOL_GONE_MS): Promise<string> {
    return new Promise<string>(resolve => {
      const end = (text: string) => {
        clearTimeout(timer);
        clearInterval(look);
        signal.removeEventListener('abort', onAbort);
        this.waits.delete(key);
        resolve(text);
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

  /** A result arrived: true when a call was waiting for it. */
  give(key: string, result: string): boolean {
    const end = this.waits.get(key);
    if (!end) return false;
    end(String(result).slice(0, MAX_RESULT_CHARS));
    return true;
  }

  get size(): number {
    return this.waits.size;
  }
}

/**
 * The model's PC: a tool box whose calls go back to the asking PC. `prefix` is "link|rid|", so one asking PC's answers
 * never meet another's. Calls by a name that was not offered are answered here, in words, and not sent.
 */
export function nodeBox(wire: WireTools, send: (event: string, data: Record<string, unknown>) => void, waits: ToolWaits, prefix: string, waitMs = TOOL_WAIT_MS, asker?: Asker, goneMs = TOOL_GONE_MS): ToolBox {
  const offered = new Set(wire.defs.map(nameOf));
  const parallel = new Set(wire.parallel);
  let n = 0;
  return {
    defs: wire.defs,
    rounds: wire.rounds,
    ...(wire.grow ? { grow: wire.grow } : {}),
    parallel: name => parallel.has(name),
    run: async (name, args, signal, round) => {
      if (!offered.has(name)) return `There is no tool called "${name}".`;
      const id = `${round}-${++n}`;
      const wait = waits.wait(prefix + id, signal, waitMs, asker, goneMs);
      send('tool', { id, name, args: String(args).slice(0, MAX_ARGS_CHARS), round });
      return wait;
    },
  };
}

/** The most calls the model's PC may have this PC run for one answer, whatever it says. */
export const MAX_HOST_CALLS = 64;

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
 * Only a tool it offered (by name), no more than MAX_HOST_CALLS calls, and no more rounds than it offered (grown to its
 * most, roundsCap: the model's PC decides when to grow): the rounds are counted here (each new round number the other PC
 * gives is one more), never taken from the number it sends.
 */
export function hostHandler(box: Pick<ToolBox, 'run' | 'onCall' | 'defs' | 'rounds' | 'grow'>, signal: AbortSignal, post: (id: string, result: string) => Promise<unknown>): (data: Record<string, unknown>) => void {
  const calls = new Map<string, Promise<string>>();
  const offered = new Set(box.defs.map(nameOf).filter((n): n is string => !!n));
  const cap = roundsCap(box);
  /** The round numbers the other PC has used, in the order they came: a call's round here is its place in this list. */
  const rounds: string[] = [];
  let ran = 0;
  return data => {
    const id = typeof data.id === 'string' ? data.id.slice(0, 40) : '';
    const name = typeof data.name === 'string' ? data.name : '';
    if (!id || !name) return;
    const args = typeof data.args === 'string' ? data.args : '';
    let call = calls.get(id);
    if (!call) {
      // Every new call is counted, whatever its name or round: past twice the cap, the other PC is sending without end
      // (calls by names never offered, or in ever new rounds), and a new one gets no answer at all.
      if (calls.size >= MAX_HOST_CALLS * 2) return;
      const said = String(data.round ?? '').slice(0, 20);
      if (!rounds.includes(said)) rounds.push(said);
      const round = rounds.indexOf(said);
      if (++ran > MAX_HOST_CALLS) call = Promise.resolve(`This PC runs no more than ${MAX_HOST_CALLS} tool calls for one answer. Answer with what you have.`);
      else if (!offered.has(name)) call = Promise.resolve(`There is no tool called "${name}".`);
      else if (round >= cap) call = Promise.resolve(`This PC runs tools for no more than ${cap} rounds in one answer. Answer with what you have.`);
      if (call) {
        calls.set(id, call);
        void call.then(result => post(id, result)).catch(() => undefined);
        return;
      }
      try {
        box.onCall?.(name, args);
      } catch {
        // Saying what it is doing is never allowed to stop the call.
      }
      call = box.run(name, args, signal, round).then(
        r => String(r).slice(0, MAX_RESULT_CHARS),
        e => `The tool failed: ${(e as Error).message}`,
      );
      calls.set(id, call);
    }
    void call.then(result => post(id, result)).catch(() => undefined);
  };
}
