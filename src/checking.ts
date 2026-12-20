// Model files that came in whole from another PC and are not yet proved: the check that compares them with the file
// they were copied from (src/carry.ts verifySent on the sending PC, verifyPulled here) has not passed yet. The models
// list leaves them out (src/models.ts, as it does a torrent's files not yet checked), so a copy is never listed as
// installed, offered to a hire or loaded before it is proved. Kept in memory only: a restart lists them again, as before.
//
// A file leaves this list when its check passes (the sender says so at /worker/carry-checked, or the pull here proved
// it), when it is set aside or deleted after a check that failed, or when nothing has read or written it for
// CHECK_IDLE_MS: an older TOMLIN sending it never says its check passed, and a check that could not finish (Stop, a
// dropped link) says so in its own words, so the file is then listed as it was before this list existed.
import { resolve } from 'node:path';

/** How long a file waits with no part of its check read before it is listed anyway. */
export const CHECK_IDLE_MS = 10 * 60_000;

const waiting = new Map<string, number>();
const keyOf = (file: string) => resolve(file).toLowerCase();

/** `file` came in whole and waits for its check. */
export function awaitCheck(file: string, now = Date.now()): void {
  waiting.set(keyOf(file), now);
}

/** A part of `file` was read for its check (or written): it waits on from now. False when it was not waiting. */
export function touchCheck(file: string, now = Date.now()): boolean {
  const k = keyOf(file);
  if (!waiting.has(k)) return false;
  waiting.set(k, now);
  return true;
}

/** `file` was proved, set aside or deleted: listed again (or gone). True when it was waiting. */
export function endCheck(file: string): boolean {
  return waiting.delete(keyOf(file));
}

/** Whether `file` waits for its check now. */
export function checkPending(file: string, now = Date.now()): boolean {
  return checkingFiles(now).has(keyOf(file));
}

/** The files waiting for their check (lower case, whole paths); a file idle too long is let go first. */
export function checkingFiles(now = Date.now()): Set<string> {
  for (const [k, at] of waiting) if (now - at > CHECK_IDLE_MS) waiting.delete(k);
  return new Set(waiting.keys());
}

/** For tests: forgets every file. */
export function resetChecks(): void {
  waiting.clear();
}
