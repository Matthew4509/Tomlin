// A fault's words for the page (src/server/core.ts re-exports it), apart from the server so a test can load it.
import { randomBytes } from 'node:crypto';
import { log } from './log.ts';

/** A programming mistake (a bug in TOMLIN, not something a person can act on): its own message means nothing to them. */
/** The ref each bug was given: the same fault said twice (the app-call log, then the answer) has one ref and one log line. */
const refs = new WeakMap<object, string>();
const isBug = (e: unknown) => e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError || e instanceof SyntaxError;

/**
 * A fault's words for the page. A message written for people (thrown on purpose) is shown as it is; a system error
 * (a file held, a disk full: it has a code, and often a full path) becomes one plain sentence, its detail in the log;
 * a programming mistake (T6) is said as something that went wrong with a short ref, and the log carries the ref and the
 * real error, so the words on screen find its line.
 */
export function saidError(error: unknown): string {
  const e = error as NodeJS.ErrnoException;
  // A full disk: said as one (the log may not take the details either), with the drive and what to do.
  if (e && (e.code === 'ENOSPC' || e.code === 'EDQUOT')) {
    const drive = typeof e.path === 'string' ? /^([A-Za-z]:)[\\/]/.exec(e.path)?.[1]?.toUpperCase() : undefined;
    return `The disk${drive ? ` (drive ${drive})` : ''} is full, so TOMLIN could not save that. Free some space on it (empty the Recycle Bin, or delete big files you do not need), then try again. Nothing saved before was changed.`;
  }
  if (e && typeof e.code === 'string' && /^E[A-Z]+$/.test(e.code)) return `Something went wrong in TOMLIN: a file or folder could not be used (${e.code}). The details are in the log (Settings, Your data, Open log).`;
  if (isBug(error)) {
    let ref = refs.get(error as object);
    if (!ref) {
      ref = randomBytes(3).toString('hex');
      refs.set(error as object, ref);
      log.error('fault', `ref ${ref}: ${(error as Error).stack ?? (error as Error).message}`);
    }
    return `Something went wrong in TOMLIN (ref ${ref}). The details are in the log (Settings, Your data, Open log).`;
  }
  return `Something went wrong in TOMLIN: ${e?.message ?? String(error)}`;
}
