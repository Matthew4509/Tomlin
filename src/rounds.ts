// More rounds for an answer that is getting on with the person's files. A file answer starts with a set number of rounds
// of tool calls (FILE_ROUNDS in src/filetools.ts). When they are used up, the calls of the last block of rounds are
// looked at: another block is granted only when it read a file it had not read before or saved one it had not saved
// before, and did not go round in circles. An MCP answer (Grow.mcp) also gets on with a call that worked and was not made
// before. A block that only tried new calls that failed is still trying (TRY_BLOCKS in a row), so try, fail and retry is
// not cut. An answer ends for going round in circles or for a block with nothing new, not for a count: the ceiling
// (MOST_ROUNDS) and the time budget (GROW_MS) are only there so every answer ends (growRounds says which ended it). A
// round whose every call Blender's safe mode refused is not counted (freeRound, at most FREE_ROUNDS an answer), and the
// model is told when ROUNDS_WARN rounds are left before a real end (roundsLeftLine, warnNow).
// Plain parts, tested in test/rounds.test.ts; used by src/engine.ts streamChat, here and on a linked PC
// (src/jobrun/tooltalk.ts).

/** One tool call as the model wrote it: the tool's name and its arguments. */
export interface CallSeen {
  name: string;
  args: string;
  /** What it sent back did not say it failed (toolFailed); unset for a call kept before this was. */
  ok?: boolean;
}

/** How a tool box grows: `step` more rounds at a time while the answer gets on, never past `most` in all. */
export interface Grow {
  step: number;
  most: number;
  /** An answer with MCP tools: a call that worked and was not made before counts as getting on, as a new read or save does. */
  mcp?: boolean;
  /** No more rounds are granted once the answer has run this long, in ms (unset: no time budget). */
  ms?: number;
  /**
   * When the time budget started (Date.now()): the start of the question, so the time before the first round (a model
   * loading, a long first answer) counts too. Unset: the end of the first round of calls. Never sent over the wire: a
   * linked PC is sent the time left (src/jobrun/tooltalk.ts timeLeft) and counts from when the ask came.
   */
  from?: number;
}

/**
 * The most rounds an answer that keeps getting on may grow to. A safety net, not the end of a normal answer: a CAD build
 * in Blender (test of 26 Dec 2026) failed 9 to 11 of about 25 calls a turn on old API names, recovered each time, and was
 * still cut at the old fixed limit. 200 is far past any build seen; the stall and loop rules end a stuck one long before.
 */
export const MOST_ROUNDS = 200;
/**
 * The most time an answer may run on while it gets on: a slow model on a linked PC takes a minute or more a round, so an
 * hour is about 40 to 60 rounds there, and a model stuck in a slow round of retries does not hold the PC all day. Carry
 * on (by itself, twice: src/server/chat.ts) picks up an answer that was still getting on when it ended here.
 */
export const GROW_MS = 60 * 60_000;
/**
 * Blocks in a row granted while they only try: a call not made before that failed (an old API name, a script with a
 * fault), with nothing new that worked. One more such block is a stall. Two, so a model that fails, reads the fault and
 * tries another way is not cut mid-fix.
 */
export const TRY_BLOCKS = 2;

/** Why an answer that grows was given no more rounds: its ceiling, its time, a block with nothing new, or a loop. */
export type RoundsEnd = 'ceiling' | 'time' | 'stall' | 'loop';
/** How an answer's rounds ended: why, and whether its last block was still getting on (then Carry on may go by itself). */
export interface RoundsEndSaid {
  why: RoundsEnd;
  onward: boolean;
}
/** What one answer keeps of its calls between rounds, for a tool box that grows (src/engine.ts streamChat). */
export interface RoundsSeen {
  /** The calls of the blocks before the last, and of the last one. */
  before: CallSeen[];
  block: CallSeen[];
  /** Blocks in a row that only tried (TRY_BLOCKS). */
  tried?: number;
  /** When the answer's time budget started (Date.now(): Grow.from, else the end of its first round of calls), for Grow.ms. */
  since?: number;
  /** Why no more rounds were granted, once they were not. */
  end?: RoundsEndSaid;
  /** The model was told how many rounds are left (roundsLeftLine): once an answer. */
  warned?: boolean;
}

/** The same call made this many times in one answer is a loop. Twice is not: a file read again after a failed edit is common. */
export const LOOP_TIMES = 3;

const READS = new Set(['read_file']);
const SAVES = new Set(['save_file', 'edit_file']);

/** The arguments as an object, or null when they are not one. */
function argsOf(args: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(args) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A file's path as one key: slashes one way, no leading "./", case left out (Windows). */
function pathKey(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  return v.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').toLowerCase();
}

/** One key for a call, so the same call written with its arguments in another order or spacing is still the same. */
export function callKey(c: CallSeen): string {
  const a = argsOf(c.args);
  if (!a) return `${c.name}\u0000${c.args.trim()}`;
  const sorted = Object.keys(a).sort().map(k => [k, a[k]]);
  return `${c.name}\u0000${JSON.stringify(sorted)}`;
}

/** What a call read (the file and its part) or saved (the file), or null for any other call. */
function fileOf(c: CallSeen): { read?: string; saved?: string } | null {
  if (!READS.has(c.name) && !SAVES.has(c.name)) return null;
  const a = argsOf(c.args);
  const path = pathKey(a?.path);
  if (!path) return null;
  if (SAVES.has(c.name)) return { saved: path };
  const part = Number(a?.part);
  return { read: `${path}#${Number.isFinite(part) && part > 1 ? Math.floor(part) : 1}` };
}

/** Whether a call of the last block was made LOOP_TIMES times or more in the whole answer (moreRounds says how `folded` counts). */
function looped(before: readonly CallSeen[], block: readonly CallSeen[], folded: boolean): boolean {
  const forgot = (c: CallSeen) => folded && READS.has(c.name);
  const times = new Map<string, number>();
  for (const c of [...before.filter(c => !forgot(c)), ...block]) times.set(callKey(c), (times.get(callKey(c)) ?? 0) + 1);
  return block.some(c => (times.get(callKey(c)) ?? 0) >= LOOP_TIMES);
}

/**
 * Whether an answer whose rounds are used up gets another block: `before` the calls of the blocks before the last,
 * `block` the calls of the last one. Yes only when the last block read a file (or part of a long file) it had not read
 * before, or saved a file it had not saved before; and no call of the last block was made LOOP_TIMES times or more
 * in the whole answer (the same tool with the same arguments).
 * `folded`: the answer's older results were cut down to save room (src/workfold.ts), so what the blocks before read is
 * gone from what the model sees: reading it again is what the cut tells it to do, not a loop. Then a read counts as
 * new unless this block read it already, and only this block's reads count towards LOOP_TIMES. Saves count across the
 * whole answer either way, and the ceiling still ends every answer.
 */
export function moreRounds(before: readonly CallSeen[], block: readonly CallSeen[], folded = false, mcp = false): boolean {
  if (!block.length) return false;
  const forgot = (c: CallSeen) => folded && READS.has(c.name);
  if (looped(before, block, folded)) return false;
  const read = new Set<string>();
  const saved = new Set<string>();
  for (const c of before) {
    const f = fileOf(c);
    if (f?.read && !forgot(c)) read.add(f.read);
    if (f?.saved) saved.add(f.saved);
  }
  // An MCP answer: a call (not a file read or save) that worked and was not made before in this answer.
  const made = new Set(before.map(callKey));
  return block.some(c => {
    const f = fileOf(c);
    // A read or save that did not work (no such file, refused, not saved) is no progress, however new its path
    // (Codex audit 27 Dec 2026, finding 7).
    if (f) return c.ok !== false && ((!!f.read && !read.has(f.read)) || (!!f.saved && !saved.has(f.saved)));
    return mcp && c.ok === true && !made.has(callKey(c));
  });
}

/** The last block tried a call it had not made before, and that call failed: trying another way, not stuck. */
function triedNew(before: readonly CallSeen[], block: readonly CallSeen[]): boolean {
  const made = new Set(before.map(callKey));
  return block.some(c => c.ok === false && !made.has(callKey(c)));
}

/**
 * The rounds an answer may have once its `rounds` are used up, and why it ends when it is given none. A loop ends it (a
 * call made LOOP_TIMES times); a block that got on (moreRounds) is granted `step` more; a block that only tried new calls
 * that failed is granted too while `tried` (such blocks in a row before it) is under TRY_BLOCKS; anything else is a
 * stall. Never past `most`, nor once `ms` (how long its calls have run) reaches Grow.ms.
 */
export function growRounds(rounds: number, grow: Grow, before: readonly CallSeen[], block: readonly CallSeen[], seen: { folded?: boolean; tried?: number; ms?: number } = {}): { rounds: number; tried: number; end?: RoundsEndSaid } {
  const folded = seen.folded === true;
  const was = seen.tried ?? 0;
  if (!block.length) return { rounds, tried: was, end: { why: 'stall', onward: false } };
  if (looped(before, block, folded)) return { rounds, tried: was, end: { why: 'loop', onward: false } };
  const onward = moreRounds(before, block, folded, grow.mcp === true);
  if (!onward && !(triedNew(before, block) && was < TRY_BLOCKS)) return { rounds, tried: was, end: { why: 'stall', onward: false } };
  const tried = onward ? 0 : was + 1;
  if (rounds >= grow.most) return { rounds, tried, end: { why: 'ceiling', onward } };
  if (grow.ms && (seen.ms ?? 0) >= grow.ms) return { rounds, tried, end: { why: 'time', onward } };
  return { rounds: Math.min(grow.most, rounds + Math.max(1, grow.step)), tried };
}

/**
 * The rounds an answer may have once its `rounds` are used up (growRounds, with no block before it that only tried and
 * no time spent). Without `grow`, always `rounds`.
 */
export function grownRounds(rounds: number, grow: Grow | undefined, before: readonly CallSeen[], block: readonly CallSeen[], folded = false): number {
  return grow ? growRounds(rounds, grow, before, block, { folded }).rounds : rounds;
}

/**
 * Whether the model is told now that ROUNDS_WARN rounds are left (`left`, after round `round`, 0 the first). A box that
 * grows is told only before a real end: at its ceiling, or when its time will be up by then (its rounds so far took `ms`);
 * the end of a block that is getting on is not an end, it grows. A box that does not grow is told when it has 12 rounds
 * or more (files, MCP, research).
 */
export function warnNow(rounds: number, left: number, grow: Grow | undefined, round: number, ms: number): boolean {
  if (left !== ROUNDS_WARN) return false;
  if (!grow) return rounds >= 12;
  if (rounds >= grow.most) return true;
  return !!grow.ms && ms + (ms / Math.max(1, round + 1)) * ROUNDS_WARN >= grow.ms;
}

/** The answer to a call says it did not work: a tool error, a refusal, or the program not reached (blender-mcp's words too). */
const FAILED = /\bRejected by safe mode\b|\bError [a-z]+ing [^:\n]{0,60}:|\bCommunication error with \w+|\bCould not connect to \w+|\bThe tool did not work\b|\bThere is no tool called\b/;
/** A file tool's own refusals (src/workspace.ts, src/filetools.ts), as the answer starts: never words inside a file read. */
const FILE_FAILED = /^\s*(?:Not saved:|Not changed:|There is no such file\b)/;
export const toolFailed = (result: string): boolean => FAILED.test(result.slice(0, 4000)) || FILE_FAILED.test(result);

/** blender-mcp's safe mode refused the script before it ran (src/mcp/kit.ts BLENDER_SAFE_LINE): nothing was done. */
const REFUSED = /\bRejected by safe mode\b/;
/** The most rounds an answer is not charged for, all its calls refused by safe mode, so a refusal loop still ends. */
export const FREE_ROUNDS = 4;
/** Whether a round's results were all refusals by safe mode (none ran): then it is not counted, up to FREE_ROUNDS. */
export const freeRound = (results: readonly string[]): boolean => results.length > 0 && results.every(r => REFUSED.test(r.slice(0, 4000)));

/** What Carry on sends (public/app.js CARRY_ON): short, so the last answer's calls (src/lastwork.ts) say where it got to. */
export const CARRY_ON = 'Carry on from where you stopped.';
/**
 * How many times the chat page sends Carry on by itself for one message of the person's: an MCP answer that ended at
 * its ceiling or time while still getting on picks up on its own, not one that stalled or looped. Two, so a long build
 * goes on with nobody at the PC but a model that never ends does not run all night; the button is there after that.
 */
export const AUTO_CARRY_MOST = 2;
/** The page's count of Carry ons it sent by itself, taken only with the Carry on words (else 0: the person's own message). */
export const carriedOf = (n: unknown, message: string): number => (message === CARRY_ON && typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= AUTO_CARRY_MOST ? n : 0);
/**
 * Whether Carry on goes by itself after an answer, and its count then (0: no). Only for an answer whose rounds ran out
 * (`out` rounds, so its last round still called a tool) at the ceiling or the time budget with its last block getting
 * on (`end`); not when `held` (stopped, hurried, a guest's link), and no more than AUTO_CARRY_MOST times for one
 * message of the person's (`carried`: how many went by themselves before this answer).
 */
export function autoCarryNext(out: number, end: RoundsEndSaid | null | undefined, carried: number, held: boolean): number {
  if (!out || held || !end?.onward || (end.why !== 'ceiling' && end.why !== 'time')) return 0;
  return carried < AUTO_CARRY_MOST ? carried + 1 : 0;
}

/**
 * Why an answer whose rounds ran out (`out` rounds) stopped, for the words under it (public/app.js stoppedWords): the
 * end its box said, or '' when it said none (a box that does not grow, or a linked PC that keeps to the rounds given:
 * then the rounds were the limit). '' too when it did not run out.
 */
export const outWhyOf = (out: number, end: RoundsEndSaid | null | undefined): RoundsEnd | '' => (out > 0 && end ? end.why : '');

/** When this many rounds are left the model is told so, once (roundsLeftLine). */
export const ROUNDS_WARN = 3;
/** Put after the last result of the round that leaves ROUNDS_WARN rounds: finish, rather than be cut off mid-build. */
export const roundsLeftLine = (left: number): string => `[TOMLIN: ${left} round${left === 1 ? '' : 's'} of tool calls ${left === 1 ? 'is' : 'are'} left in this answer. Finish the work and save or render what is needed, then answer.]`;
