// The log lines about a model stream, send, copy or move and its byte check, on both PCs. A failed check writes one
// line on this PC with a picture of both PCs at that moment (src/jobrun/pcsnap.ts), how fast the bytes went and how
// long it all took; a passed check writes one short line, so a pass can be set beside a failure. The other PC is told
// at its /worker/stream-said door and writes the same story in its own log, with its own picture, and gives that
// picture back. An older TOMLIN there has no such door: its meters (/worker/stats) stand in, and the rest is said as
// "not said by that PC".
import { SUM_RANGE, withDiff, type RangeDiff, type Wire } from '../carry.ts';
import { log } from '../log.ts';
import { hostLog } from '../pclog.ts';
import type { Door } from './doors/door.ts';
import { cleanSnap, snapHere, snapOfStats, snapWords, spanWords, type PcSnap } from './pcsnap.ts';

export const SAID_DOOR = '/worker/stream-said';

/** Where the lines go and where this PC's picture comes from (changed in tests). */
export const streamLogHooks: { say: Pick<typeof log, 'info' | 'warn'>; here: () => Promise<PcSnap> } = { say: log, here: snapHere };

/** stream: into the other PC's memory; send, move: to it; copy, move-here: from it to this PC. */
export type How = 'stream' | 'send' | 'move' | 'copy' | 'move-here';
const HOWS: readonly How[] = ['stream', 'send', 'move', 'copy', 'move-here'];

/** What a check was of, and how it went. */
export interface CheckNote {
  ok: boolean;
  how: How;
  /** The model's name (or its file's). */
  name: string;
  /** All its bytes. */
  bytes: number;
  /** The ranges the check compared (a passed check matched them all). */
  ranges: number;
  /** The bytes that went over the link this time and how long that took; null: nothing went (already there). */
  sent: { bytes: number; ms: number } | null;
  /** How long the check took. */
  checkMs: number;
  /** Why it failed, in the check's words (with what the closer look found, src/carry.ts withDiff). */
  bad?: string;
  /** The closer look itself (src/carry.ts narrowDiff), for one short part of this PC's line; not sent to the other PC. */
  diff?: RangeDiff | null;
}

/** A failed check's part of a note: its words with the closer look's sentence after them, and the closer look. */
export const failNote = (bad: string, diff: RangeDiff | null, pc: string): Pick<CheckNote, 'bad' | 'diff'> => ({ bad: withDiff(bad, diff, pc), diff });

/** The closer look in one short part, for searching logs: "closer look: bit-flips, 3 bits in 1 piece; read again: there changed, here same". */
export function diffTag(d: RangeDiff | null | undefined): string {
  if (!d) return '';
  const what = !d.narrowed ? 'not narrowed' : d.compared ? `${d.pattern}, ${d.bitsDiffer} bit${d.bitsDiffer === 1 ? '' : 's'} in ${d.piecesDiffer} piece${d.piecesDiffer === 1 ? '' : 's'}` : d.pattern;
  return ` [closer look: ${what}; read again: there ${d.there}, here ${d.here}]`;
}

/** The ranges a check of these files compares (src/carry.ts verifySent, verifyPulled). */
export const rangesOf = (files: { bytes: number }[], range?: number) => {
  const step = Math.min(SUM_RANGE, range ?? SUM_RANGE);
  return files.reduce((n, f) => n + Math.ceil(f.bytes / step), 0);
};

/**
 * A progress that notes how many bytes went while it ran, and for how long: `took()` gives them (null when none
 * went). The first figure it is told is where the send started (a send cut short earlier carries on from there).
 */
export function timed<P extends { done?: number }>(progress: (p: P) => void, now: () => number = Date.now) {
  const start = now();
  let first: number | null = null;
  let last = 0;
  return {
    progress: (p: P) => {
      if (typeof p.done === 'number') {
        if (first === null) first = p.done;
        last = Math.max(last, p.done);
      }
      progress(p);
    },
    took: (): { bytes: number; ms: number } | null => {
      const bytes = first === null ? 0 : last - first;
      return bytes > 0 ? { bytes, ms: Math.max(1, now() - start) } : null;
    },
  };
}

const GBs = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);

/** "16.3 GB in 4 min 2 s at 67.2 MB/s (538 Mbit/s)". */
export function speedWords(s: { bytes: number; ms: number }): string {
  const perS = s.bytes / (s.ms / 1000);
  return `${GBs(s.bytes)} in ${spanWords(s.ms / 1000)} at ${(perS / 2 ** 20).toFixed(1)} MB/s (${Math.round((perS * 8) / 1e6)} Mbit/s)`;
}

/** What it was, from this PC's side ('here') or from the other PC's ('there'). `pc`: the other PC as the log names it (src/pclog.ts). */
function whatWords(n: CheckNote, pc: string, side: 'here' | 'there'): string {
  const size = `${n.name} (${GBs(n.bytes)})`;
  if (side === 'here') {
    if (n.how === 'stream') return `stream of ${size} into the memory of ${pc}`;
    if (n.how === 'send' || n.how === 'move') return `${n.how} of ${size} to ${pc}`;
    return `${n.how === 'copy' ? 'copy' : 'move'} of ${size} from ${pc} to this PC`;
  }
  if (n.how === 'stream') return `stream of ${size} from ${pc} into this PC's memory`;
  if (n.how === 'send' || n.how === 'move') return `${n.how} of ${size} from ${pc} to this PC`;
  return `${n.how === 'copy' ? 'copy' : 'move'} of ${size} from this PC to ${pc}`;
}

const sentWords = (n: CheckNote) => (n.sent ? `sent ${speedWords(n.sent)}` : 'nothing went over the link this time (it was there already)');

/**
 * The line for one check. `side`: 'here' is the PC that ran the check (it sent or took the bytes), with `here` and
 * `there` its own and the other PC's picture; 'there' is the other PC's own line, with its picture as `here`.
 */
export function checkLine(n: CheckNote, pc: string, side: 'here' | 'there', here: PcSnap | null, there?: PcSnap | null): string {
  const what = whatWords(n, pc, side);
  const timing = `${sentWords(n)}; the check took ${spanWords(n.checkMs / 1000)}`;
  if (n.ok) {
    const pic = side === 'here' ? `${pc}: ${snapWords(there ?? null, true)}` : `This PC: ${snapWords(here, true)}`;
    return `Checked: ${what}, ${timing}; checked: ${n.ranges} ranges matched. ${pic}.`;
  }
  const bad = (n.bad ?? 'it differs').replace(/[.\s]+$/, '');
  const by = side === 'there' ? ` (checked by ${pc})` : '';
  const pics = side === 'here' ? `This PC at the failure: ${snapWords(here)}. ${pc} at the failure: ${snapWords(there ?? null)}.` : `This PC at the failure: ${snapWords(here)}.`;
  return `Check failed: ${what}${by}: ${bad}.${side === 'here' ? diffTag(n.diff) : ''} ${timing}. ${pics}`;
}

/** Waits for `p` at most `ms`; null when it threw or took longer. */
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([p.catch(() => null), new Promise<null>(r => setTimeout(() => r(null), ms).unref())]);

/** The other PC's picture: told of the check at its door (it logs its own line), or its meters (an older TOMLIN), or null. */
export async function snapThere(w: Wire, n: CheckNote, ms = 10_000): Promise<PcSnap | null> {
  const { diff: _diff, ...told } = n;
  const said = await within(w.ask(SAID_DOOR, { ...told, bad: n.bad ?? '' }), ms);
  const snap = said ? cleanSnap(said.snap) : null;
  if (snap) return snap;
  return snapOfStats(await within(w.ask('/worker/stats', {}), ms));
}

/**
 * Writes the line for one check in this PC's log (WARN for a failure, INFO for a pass), after the other PC's picture
 * (and its own line) is asked. Never throws, and never holds the copy up more than a few seconds.
 */
export async function logCheck(w: Wire, n: CheckNote, pc: string, ms = 10_000): Promise<void> {
  try {
    const [here, there] = await Promise.all([within(streamLogHooks.here(), 5000), snapThere(w, n, ms)]);
    streamLogHooks.say[n.ok ? 'info' : 'warn']('transfer', checkLine(n, pc, 'here', here, there));
  } catch {
    // A log line must never stop a copy.
  }
}

const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
const text = (v: unknown, n: number) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '').slice(0, n);

/** A note another PC sent, made safe; null when it is not one. */
export function cleanNote(b: Record<string, unknown>): CheckNote | null {
  const how = HOWS.includes(b.how as How) ? (b.how as How) : null;
  const name = text(b.name, 200);
  if (!how || !name || typeof b.ok !== 'boolean') return null;
  const s = b.sent && typeof b.sent === 'object' ? (b.sent as Record<string, unknown>) : null;
  return { ok: b.ok, how, name, bytes: int(b.bytes), ranges: int(b.ranges), sent: s && int(s.bytes) > 0 ? { bytes: int(s.bytes), ms: Math.max(1, int(s.ms)) } : null, checkMs: int(b.checkMs), ...(b.ok ? {} : { bad: text(b.bad, 1500) }) };
}

/**
 * The other side's door: the PC that checked a stream or copy with this PC says how it went. This PC writes the same
 * story in its own log with its own picture now, and gives that picture back. Read and log only: nothing is changed.
 */
export const streamSaid: Door = async (c, n) => {
  const note = cleanNote(c.body);
  if (!note) return n.workerJson(c.res, 400, { error: 'that is not a check of a model.' });
  const snap = await within(streamLogHooks.here(), 5000);
  streamLogHooks.say[note.ok ? 'info' : 'warn']('transfer', checkLine(note, hostLog(c.who), 'there', snap));
  return n.workerJson(c.res, 200, { snap });
};
