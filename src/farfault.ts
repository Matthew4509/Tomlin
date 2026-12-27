// A linked PC's fault with a chat, in plain words: which PC, what went wrong, and what to do (src/server/chat.ts uses it
// for a hire who lives on another PC). Tested in test/farfault.test.ts.

/** A refusal that far PC words itself (its line let it go, or the model is too new for its runners): passed on as it is. */
const ITS_OWN = [/^waited \d+ minutes in the line there\b/, /\bis a newer kind of model\b/];

/** The words of src/engine.ts ContextFull: llama.cpp counted more word-pieces than the model's context holds. */
const CONTEXT_FULL = /the chat came to ([\d,]+) word-pieces, more than the ([\d,]+) this model's context holds/;

/** A linked PC's refusal of a chat longer than its model's context: the pieces it counted and the context, else null. */
export function contextFullOf(error: unknown): { tokens: number; ctx: number } | null {
  const m = CONTEXT_FULL.exec(String((error as Error)?.message ?? error ?? ''));
  if (!m) return null;
  const tokens = Number(m[1].replace(/,/g, '')), ctx = Number(m[2].replace(/,/g, ''));
  return tokens > 0 && ctx > 0 ? { tokens, ctx } : null;
}

/**
 * A linked PC that never answered (its connection was lost before a word came, and it did not come back): said as an
 * error, never ended as an empty answer.
 */
export const noAnswerWords = (pc: string): string => `"${pc}" did not answer: it may be busy loading a model from a slow drive, or off the network. Nothing was written.`;

/** A paired PC's fault in plain words: which PC, what went wrong, and what to do. Messages that already say so pass through. */
export function awayFault(pc: string, error: unknown): string {
  const said = (error as Error).message;
  // The connection cut part-way (that PC restarted its link, went to sleep, or lost the network): Node's own words for it
  // ("terminated", "fetch failed", "other side closed") mean nothing to a person reading them.
  if (/^(terminated|fetch failed|other side closed|socket hang up)\b|ECONNRESET|UND_ERR_SOCKET/i.test(said)) return `${pc} cut the link part-way (it restarted its link, went to sleep or lost the network). Press Send again once it is back.`;
  if (!/^The worker (said|went quiet|stopped)/.test(said)) return said;
  const why = said.replace(/^The worker said: /, '').replace(/^The worker /, 'it ').replace(/\.$/, '');
  // A refusal before any words (it does not fit there): said as it is, not as a PC that stopped part-way (1 Dec).
  if (/^The worker said: /.test(said) && /\b(too big for|does not fit)\b/.test(why)) return `"${pc}" cannot run it: ${why}.`;
  // Its line let it go, or no runner there is new enough: that PC is on and answering, and said what to do.
  if (/^The worker said: /.test(said) && ITS_OWN.some(re => re.test(why))) return `"${pc}" ${/^waited/.test(why) ? '' : 'cannot run it: '}${why}.`;
  // The chat was longer than the model's context there (5 Dec 2026: a 353,148-piece message at 262,144 was said as a PC
  // that stopped answering, "check that PC is on"). Nothing is wrong with that PC: the message is too long for it.
  const full = CONTEXT_FULL.exec(why);
  if (full) return `"${pc}" could not read it all: ${full[0]}. That PC is fine: the message (with the chat before it) is too long for this model there. Send a shorter message, start a new chat, or add the text as a document (it is then read whole when it fits, or the parts that match).`;
  return `${pc} stopped answering part-way (${why}). Check that PC is on and TOMLIN is still open there, then press Send again.`;
}
