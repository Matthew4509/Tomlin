// More rounds for an answer that is getting on with the person's files. A file answer starts with a set number of rounds
// of tool calls (FILE_ROUNDS in src/filetools.ts). When they are used up, the calls of the last block of rounds are
// looked at: another block is granted only when it read a file it had not read before or saved one it had not saved
// before, and did not go round in circles. An MCP answer (Grow.mcp) also gets on with a call that worked and was not made
// before. Never past a ceiling, so every answer ends. A round whose every call Blender's safe mode refused is not counted
// (freeRound, at most FREE_ROUNDS an answer), and the model is told when ROUNDS_WARN rounds are left (roundsLeftLine).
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
  const times = new Map<string, number>();
  for (const c of [...before.filter(c => !forgot(c)), ...block]) times.set(callKey(c), (times.get(callKey(c)) ?? 0) + 1);
  if (block.some(c => (times.get(callKey(c)) ?? 0) >= LOOP_TIMES)) return false;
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

/**
 * The rounds an answer may have once its `rounds` are used up: `rounds + step` (never past `most`) when moreRounds says
 * yes, else `rounds` (no more). Without `grow`, always `rounds`.
 */
export function grownRounds(rounds: number, grow: Grow | undefined, before: readonly CallSeen[], block: readonly CallSeen[], folded = false): number {
  if (!grow || rounds >= grow.most || !moreRounds(before, block, folded, grow.mcp === true)) return rounds;
  return Math.min(grow.most, rounds + Math.max(1, grow.step));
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

/** When this many rounds are left the model is told so, once (roundsLeftLine). */
export const ROUNDS_WARN = 3;
/** Put after the last result of the round that leaves ROUNDS_WARN rounds: finish, rather than be cut off mid-build. */
export const roundsLeftLine = (left: number): string => `[TOMLIN: ${left} round${left === 1 ? '' : 's'} of tool calls ${left === 1 ? 'is' : 'are'} left in this answer. Finish the work and save or render what is needed, then answer.]`;
