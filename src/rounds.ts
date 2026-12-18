// More rounds for an answer that is getting on with the person's files. A file answer starts with a set number of rounds
// of tool calls (FILE_ROUNDS in src/filetools.ts). When they are used up, the calls of the last block of rounds are
// looked at: another block is granted only when it read a file it had not read before or saved one it had not saved
// before, and did not go round in circles. Never past a ceiling, so every answer ends. Plain parts, tested in
// test/rounds.test.ts; used by src/engine.ts streamChat, here and on a linked PC (src/jobrun/tooltalk.ts).

/** One tool call as the model wrote it: the tool's name and its arguments. */
export interface CallSeen {
  name: string;
  args: string;
}

/** How a tool box grows: `step` more rounds at a time while the answer gets on, never past `most` in all. */
export interface Grow {
  step: number;
  most: number;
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
export function moreRounds(before: readonly CallSeen[], block: readonly CallSeen[], folded = false): boolean {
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
  return block.some(c => {
    const f = fileOf(c);
    return !!f && ((!!f.read && !read.has(f.read)) || (!!f.saved && !saved.has(f.saved)));
  });
}

/**
 * The rounds an answer may have once its `rounds` are used up: `rounds + step` (never past `most`) when moreRounds says
 * yes, else `rounds` (no more). Without `grow`, always `rounds`.
 */
export function grownRounds(rounds: number, grow: Grow | undefined, before: readonly CallSeen[], block: readonly CallSeen[], folded = false): number {
  if (!grow || rounds >= grow.most || !moreRounds(before, block, folded)) return rounds;
  return Math.min(grow.most, rounds + Math.max(1, grow.step));
}
