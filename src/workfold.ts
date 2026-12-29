// A long answer that works with tools (files, code), kept inside the model's context: src/engine.ts streamChat.
// - foldWork: once the tool turns grow large, older results are cut down (src/researchtools.ts foldToolTurns) and the
//   whole files inside older save_file / edit_file calls become a short stub (the file is on the drive), and older long
//   script arguments (MCP code tools) keep only their start. Old working goes at the same moment and in each round after.
//   Never before the fold: below it the tool turns are sent unchanged each round, so the runner reads only the new
//   round (its prompt cache); cutting old turns every round would make it read the last rounds again each time.
// - compactWork: the context filled part-way (llama.cpp refused the ask): only the last round stays whole, and a
//   handoff made from TOMLIN's own record (the files this answer saved) tells the model to check and carry on.
// Tested in test/workfold.test.ts.

import { foldToolTurns } from './researchtools.ts';

type Turn = Record<string, unknown>;
type Call = { id?: string; function?: { name?: string; arguments?: string } };

/** Characters of tool turns (results and the model's own call arguments) before they are folded. */
export const WORK_FOLD_OVER = 48_000;
/** A larger context folds later: at this share of it ... */
export const FOLD_SHARE = 0.85;
/**
 * ... or with this share of the context left for the answer and the next results (the answer's own room: src/memory.ts
 * gives an answer a quarter of the context), at least FOLD_LEFT_MIN and at most FOLD_LEFT, whichever comes first.
 */
export const FOLD_LEFT_SHARE = 0.25;
export const FOLD_LEFT_MIN = 4096;
export const FOLD_LEFT = 16_384;
/** Characters per word-piece, counted low (code runs near 3), so a fold comes early rather than late. */
const CHARS_PER_PIECE = 3;

/** The word-pieces left free for the answer and the next results at a context of `ctx`: a quarter of it, 4K to 16K. */
export const foldLeftFor = (ctx: number): number => Math.max(FOLD_LEFT_MIN, Math.min(FOLD_LEFT, Math.floor(ctx * FOLD_LEFT_SHARE)));

/**
 * The characters of tool turns an answer may hold before they are folded, with a context of `ctx` word-pieces, the rest
 * of the ask (system, chat) `otherChars` long and an answer of up to `answerTokens`: the fold comes at 85% of the
 * context or with a quarter of it (4K to 16K, or the answer's room, if larger) left, whichever is first, and never before
 * WORK_FOLD_OVER. So an 8K-16K context folds as it always has, a 32K one keeps half as much again whole (a fixed 16K left
 * folded a 32K chat's tool rounds from about 16K, and a long Blender answer lost its own earlier work: L1, 25 Dec 2026),
 * and a 64K-1M one keeps far more whole (at 64K a coding answer re-read the same files again and again once its reads
 * were cut at 12K, Dec 2026). A context not known (0) folds as before.
 */
export function foldOverFor(ctx: number, otherChars = 0, answerTokens = 0): number {
  if (!Number.isFinite(ctx) || ctx <= 0) return WORK_FOLD_OVER;
  const at = Math.min(Math.floor(ctx * FOLD_SHARE), ctx - Math.max(foldLeftFor(ctx), answerTokens));
  const forTools = at - Math.ceil(otherChars / CHARS_PER_PIECE);
  return Math.max(WORK_FOLD_OVER, forTools * CHARS_PER_PIECE);
}

/** Whether these tool turns were folded before (older results cut down). */
export function wasFolded(turns: Turn[]): boolean {
  return turns.some(t => t.role === 'tool' && /\n\[(The rest of this result|Kept for you by TOMLIN)/.test(text(t)));
}

/** How many times one answer may be compacted after the context filled. */
export const MAX_COMPACTS = 2;
const STUB = 'TOMLIN dropped this copy to save room; the file is on the drive: read_file it if you need it';
export const HANDOFF_MARK = '[TOMLIN: your context filled part-way through this answer.';

const text = (t: Turn) => (typeof t.content === 'string' ? t.content : '');
const callsOf = (t: Turn): Call[] => (Array.isArray(t.tool_calls) ? (t.tool_calls as Call[]) : []);
const isSave = (name: unknown) => name === 'save_file' || name === 'edit_file';

function argsOf(c: Call): Record<string, unknown> | null {
  try {
    const a = JSON.parse(String(c.function?.arguments ?? ''));
    return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The working sent back with a round's calls (engine.ts, tool audit T5), or ''. */
const workingOf = (t: Turn) => (typeof t.reasoning_content === 'string' ? t.reasoning_content : '');

/** All the characters the tool turns hold: results, call arguments and the working sent back with them. */
export function workSize(turns: Turn[]): number {
  return turns.reduce((s, t) => s + text(t).length + workingOf(t).length + callsOf(t).reduce((n, c) => n + String(c.function?.arguments ?? '').length, 0), 0);
}

/** The tool turns with the working taken off every round before the last `keepRounds`: folding makes room, and old working is the first to go. */
export function dropWorking(turns: Turn[], keepRounds: number): Turn[] {
  const rounds = turns.map((t, i) => (t.role === 'assistant' ? i : -1)).filter(i => i >= 0);
  const keepFrom = keepRounds <= 0 ? Number.POSITIVE_INFINITY : rounds.length > keepRounds ? rounds[rounds.length - keepRounds] : 0;
  return turns.map((t, i) => {
    if (i >= keepFrom || !('reasoning_content' in t)) return t;
    const { reasoning_content: _gone, ...rest } = t;
    return rest;
  });
}

/**
 * A long text argument of any other call (a Blender script sent to an MCP code tool, 300-1,200 word-pieces each) is cut
 * to its start once it is older than the last rounds kept whole: SCRIPT_KEEP characters, ended at a line break, then a
 * line saying the rest was cut. A comment line, so a model that copies it into a new script still sends Python that runs.
 */
export const SCRIPT_OVER = 800;
export const SCRIPT_KEEP = 500;
export const SCRIPT_MARK = '# [TOMLIN: the rest of this old script';

/** One long argument cut to its start, with the line saying so; a short one, or one cut before, as it is. */
export function shortScript(v: string): string {
  if (v.length <= SCRIPT_OVER || v.includes(SCRIPT_MARK)) return v;
  const head = v.slice(0, SCRIPT_KEEP);
  const nl = head.lastIndexOf('\n');
  const kept = (nl >= SCRIPT_KEEP / 2 ? head.slice(0, nl) : head).trimEnd();
  return `${kept}\n${SCRIPT_MARK} (${(v.length - kept.length).toLocaleString('en-GB')} more characters) was cut here to save room. It was sent whole and ran: its result is below. Do not send it again unless that result says it failed.]`;
}

/**
 * The calls before the last `keepRounds` rounds made smaller (still JSON objects): save_file / edit_file lose their file
 * text (the file is on the drive), and any other call's long text arguments are cut to their start (shortScript).
 */
export function stubSaves(turns: Turn[], keepRounds = 2): Turn[] {
  const rounds = turns.map((t, i) => (t.role === 'assistant' ? i : -1)).filter(i => i >= 0);
  const keepFrom = rounds.length > keepRounds ? rounds[rounds.length - keepRounds] : 0;
  return turns.map((t, i) => {
    if (i >= keepFrom || t.role !== 'assistant' || !callsOf(t).length) return t;
    let changed = false;
    const calls = callsOf(t).map(c => {
      const a = argsOf(c);
      if (!a) return c;
      let out: Record<string, unknown>;
      if (isSave(c.function?.name)) {
        out = { path: a.path };
        for (const k of ['text', 'find', 'replace']) {
          const v = a[k];
          if (typeof v === 'string') out[k] = v.startsWith(STUB) || v.length <= 200 ? v : `${STUB} (${v.length.toLocaleString('en-GB')} characters).`;
        }
      } else {
        if (!Object.values(a).some(v => typeof v === 'string' && shortScript(v) !== v)) return c;
        out = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, typeof v === 'string' ? shortScript(v) : v]));
      }
      changed = true;
      return { ...c, function: { ...c.function, arguments: JSON.stringify(out) } };
    });
    return changed ? { ...t, tool_calls: calls } : t;
  });
}

/** Folded once the tool turns are large (or were folded before); small ones are sent as they are. */
export function foldWork(turns: Turn[], over = WORK_FOLD_OVER): Turn[] {
  const big = workSize(turns) > over;
  const was = wasFolded(turns);
  if (!big && !was) return turns;
  // Stubbed first, so the "calls you already made" list is built from the stubs (folding twice gives the same thing).
  return foldToolTurns(stubSaves(dropWorking(turns, 2)), '', big ? 0 : Number.POSITIVE_INFINITY);
}

/** The files this answer saved or changed, from the calls and what the tool answered (never the model's own words). */
export function savedSoFar(turns: Turn[]): string[] {
  const said = new Map<string, string>();
  for (const t of turns) if (t.role === 'tool') said.set(String(t.tool_call_id ?? ''), text(t));
  const out: string[] = [];
  for (const t of turns) {
    for (const c of callsOf(t)) {
      if (!isSave(c.function?.name)) continue;
      const r = said.get(String(c.id ?? '')) ?? '';
      // The name runs up to the end the tool's own words put after it, so a name with spaces, a colon or brackets
      // ("project files/one.txt", "draft(2).txt") is kept whole (outside audit R2, 17 Dec 2026).
      const m = /^(Saved|Changed) ([^\n]+?)(?: \(new file\)\.| \(the old one is kept as | in this run's folder\.|: \d+ line\(s\) replaced by |\.(?:\n|$))/.exec(r);
      if (m) out.push(`${m[2]} (${m[1] === 'Saved' ? 'saved whole' : 'changed'})`);
    }
  }
  return [...new Set(out)];
}

/**
 * The context filled part-way: older results cut, file texts stubbed, only the last round kept whole, and a handoff
 * (an earlier one replaced) saying what was saved and to check before going on.
 */
export function compactWork(turns: Turn[]): Turn[] {
  const saved = savedSoFar(turns);
  // The context is full: no working goes back at all.
  const kept = dropWorking(turns.filter(t => !(t.role === 'user' && text(t).startsWith(HANDOFF_MARK))), 0);
  const small = foldToolTurns(stubSaves(kept, 1), '', 0, 1);
  const handoff = `${HANDOFF_MARK} Older tool results and file texts were dropped to make room; nothing on the drive was changed.]\n${saved.length ? `Files this answer has saved so far:\n${saved.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n` : 'No file has been saved in this answer yet.\n'}Check before you go on: list_files, and read_file the last file you were working on to see it is whole. Do not write again a file that is done. Then carry on from where you stopped, and keep each save to one file.`;
  return [...small, { role: 'user', content: handoff }];
}
