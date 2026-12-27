// The action log: one line for every action a model's tool took on this PC, and for every one that was refused
// (bringing a window to the front, a click, a key, a named command, a refused look or git read). A file a day in
// data/action-log, beside data/logs, 30 days kept. A line holds the kind, the window or folder, the action in words,
// how it ended and the time: never text read from a screen, a file's text, a command's output or a chat's words.
// Tested in test/toolkit.test.ts.
import { appendFile, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { notSaved } from './log.ts';

export interface Action { kind: string; window: string; action: string; outcome: string }

export const ACTION_KEEP_DAYS = 30;
const MAX_DAY_BYTES = 5 * 2 ** 20;
const NAME = /^(\d{4}-\d{2}-\d{2})\.log$/;
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// The last line of a day's file once it is full, so the log never stops recording without saying so.
const FULL = 'the action log is full for today (5 MB): later actions today are not recorded';
const one = (s: string, most: number) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, most);

/** The lines asked for so far, written one after another in the order they were asked for. */
let queue: Promise<void> = Promise.resolve();

/**
 * Adds a line; a log that cannot be written never stops the app. Older files go when a new day's file starts. The line
 * is written off the app's one thread, after every line asked for before it; the promise is settled once it is written
 * (or could not be), and never fails.
 */
export function logAction(dir: string, a: Action, now = new Date()): Promise<void> {
  queue = queue.then(() => writeLine(dir, a, now));
  return queue;
}

async function writeLine(dir: string, a: Action, now: Date): Promise<void> {
  try {
    const file = join(dir, `${day(now)}.log`);
    let size = -1;
    try {
      size = (await stat(file)).size;
    } catch {
      await mkdir(dir, { recursive: true });
      const cutoff = day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (ACTION_KEEP_DAYS - 1)));
      for (const f of await readdir(dir)) {
        const m = NAME.exec(f);
        if (m && m[1] < cutoff) await rm(join(dir, f), { force: true });
      }
    }
    if (size >= MAX_DAY_BYTES) {
      // Full: one line says so (once), and nothing more is written today.
      const tail = Buffer.alloc(Math.min(size, 400));
      const fh = await open(file, 'r');
      try {
        await fh.read(tail, 0, tail.length, size - tail.length);
      } finally {
        await fh.close();
      }
      if (!tail.toString('utf8').includes(FULL)) await appendFile(file, `${now.toISOString()}\tlog\t-\t${FULL}\tfull\n`);
      return;
    }
    await appendFile(file, `${now.toISOString()}\t${one(a.kind, 20)}\t${one(a.window, 120)}\t${one(a.action, 160)}\t${one(a.outcome, 160)}\n`);
  } catch (e) {
    // Never a fault of the action itself, but the log says so.
    notSaved('actions', 'the action log')(e);
  }
}
