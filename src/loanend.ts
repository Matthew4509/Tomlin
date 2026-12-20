// A PC lending its card or RAM (Max mode, a Cluster) that ends the loan takes its RPC server away mid-work, and the
// runner here stops on llama.cpp's "Remote RPC server crashed or returned malformed response". That is the lender's
// stop, not a crash of this PC's runner: the lender keeps why its last loan to each PC ended (src/jobrun/maxnode.ts) and
// says it in its hello to that PC (loanEnded), so the fault here names the lender and its reason, and nothing is marked
// against the expert-parallel runner (src/maxmode.ts MaxSpeeds.epCrashed).

/** The runner's last lines say the RPC server of a lending PC went away under it. */
export const RPC_GONE = /Remote RPC server crashed|RPC server (?:crashed|returned malformed response)/i;

/** Said after a lender's stop: nothing was kept against the expert-parallel runner (src/maxmode.ts MaxSpeeds.epCrashed). */
export const LENDER_NOT_CRASH = 'This PC\'s runner did not crash, so nothing is held against expert parallel: it is used again at the next load.';

/** How a lender's last loan to the PC asking ended: why (in the lender's words) and when. */
export interface LoanEnded {
  why: string;
  at: string;
}

/** A loan's end this long before the fault, or less, is the one that stopped the runner. */
export const LOAN_END_RECENT_MS = 3 * 60_000;
/** A loan's end this long after the fault still counts (the two PCs' clocks, and the lender's end is said first). */
const LOAN_END_SLACK_MS = 15_000;
/** The most of a lender's reason kept (its RPC server's last lines can be long). */
export const LOAN_END_CHARS = 600;

/**
 * A loanEnded field out of a hello made safe: undefined when the field was not sent (an older TOMLIN, which cannot
 * say), null when that PC says no loan to this PC ended, or one that is not in the expected form.
 */
export function cleanLoanEnded(x: unknown): LoanEnded | null | undefined {
  if (x === undefined) return undefined;
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (typeof o.why !== 'string' || !o.why.trim() || typeof o.at !== 'string' || Number.isNaN(Date.parse(o.at))) return null;
  return { why: o.why.replace(/\s+/g, ' ').trim().slice(0, LOAN_END_CHARS), at: new Date(Date.parse(o.at)).toISOString() };
}

/** A lender's reason, said in its own words ("this PC's disk"), put as the PC that borrowed reads it ("its disk"). */
export const theirWords = (why: string): string =>
  why.replace(/\bthis PC's\b/g, 'its').replace(/\bThis PC's\b/g, 'Its').replace(/\bthis PC\b/g, 'it').replace(/\bThis PC\b/g, 'It').replace(/[.\s]+$/, '');

/** What one lender said when asked after the fault: `answered` false when it could not be reached. */
export interface LenderSaid {
  name: string;
  answered: boolean;
  /** As cleanLoanEnded gives it: undefined when it answered without the field (an older TOMLIN). */
  ended?: LoanEnded | null;
}

/**
 * Whether the runner's stop was a lender's (`lender`), and the words for the fault: a lender that ended its loan to this
 * PC around the fault (`faultAt`, ms) is named with its reason; one that could not be reached fell away; one that
 * answered without being able to say (an older TOMLIN) stopped lending with no reason given. Every lender answered and
 * none ended a loan to this PC: not a lender's stop (lender false, no words).
 */
export function lenderEnd(said: LenderSaid[], faultAt: number): { lender: boolean; words: string } {
  const near = (e: LoanEnded | null | undefined): e is LoanEnded => {
    if (!e) return false;
    const at = Date.parse(e.at);
    return at >= faultAt - LOAN_END_RECENT_MS && at <= faultAt + LOAN_END_SLACK_MS;
  };
  const stopped = said.filter(s => s.answered && near(s.ended));
  const gone = said.filter(s => !s.answered);
  const silent = said.filter(s => s.answered && s.ended === undefined);
  const words = [
    ...stopped.map(s => `"${s.name}" stopped lending: ${theirWords((s.ended as LoanEnded).why)}.`),
    ...gone.map(s => `"${s.name}" fell away: it stopped answering this PC while it lent to it.`),
    // Only when nothing better was found: an older TOMLIN does not say how its loan ended.
    ...(stopped.length || gone.length ? [] : silent.map(s => `"${s.name}" stopped lending, and could not say why (its TOMLIN is older than this one).`)),
  ];
  return { lender: words.length > 0, words: words.join(' ') };
}
