// An answer as it is being written, kept on disk as it grows (at most every few seconds), so a TOMLIN that is killed,
// crashes or loses power part way does not lose it: the chat reopened with the message and nothing under it (stress
// test CHAT-S18, 5 Dec 2026). One small file per chat in data/half-answers, removed when the answer ends however it ends.
// At the next start each one left is put in its chat under the message, marked as cut off with why. Tested in
// test/halfanswer.test.ts.
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.ts';
import type { ChatLine } from './store.ts';
import { notSaved } from './log.ts';

/** How often a growing answer is written. */
export const HALF_EVERY_MS = 3000;
export const KILLED_NOTE = 'TOMLIN was closed (or the PC stopped) while this answer was being written, so it was cut off here. Send the message again for a whole answer.';
const ID = /^[A-Za-z0-9_-]{1,80}$/;

interface Half {
  /** The chat file's lines when the answer started (his message the last of them). */
  count: number;
  text: string;
  ran?: string;
  at: string;
}

interface Open {
  half: Half;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Lets a write that waits on `timer` count as done when the answer ends first. */
  dropped: (() => void) | null;
  ended: boolean;
  /** The last write asked for (waiting or under way), done when it has settled. */
  last: Promise<void>;
}

export class HalfAnswers {
  private readonly dir: string;
  private readonly every: number;
  private readonly open = new Map<string, Open>();
  /** Writes asked for and not settled yet, of every chat (settled() waits for them). */
  private readonly writing = new Set<Promise<void>>();

  constructor(dir: string, every = HALF_EVERY_MS) {
    this.dir = dir;
    this.every = every;
  }

  private file = (chat: string) => join(this.dir, `${chat}.json`);

  /** An answer starts in `chat`, whose file holds `count` lines (his message the last). */
  begin(chat: string, count: number, ran?: string): void {
    if (!ID.test(chat)) return;
    this.open.set(chat, { half: { count, text: '', ...(ran ? { ran } : {}), at: new Date().toISOString() }, at: 0, timer: null, dropped: null, ended: false, last: Promise.resolve() });
  }

  /** The answer so far: written now if the last write was long enough ago, else a little later. */
  grow(chat: string, text: string): void {
    const o = this.open.get(chat);
    if (!o || o.ended) return;
    o.half.text = text;
    if (o.timer) return;
    const write = async (): Promise<void> => {
      o.timer = null;
      o.dropped = null;
      if (o.ended || !o.half.text.trim()) return;
      o.at = Date.now();
      await writeAtomic(this.file(chat), JSON.stringify(o.half)).catch(notSaved('chat', this.file(chat)));
      // Ended while it was being written: the file is not left behind.
      if (o.ended) await rm(this.file(chat), { force: true }).catch(() => undefined);
    };
    const wait = this.every - (Date.now() - o.at);
    const done = wait <= 0 ? write() : new Promise<void>(resolve => {
      o.dropped = resolve;
      o.timer = setTimeout(() => void write().then(resolve), wait);
    });
    o.last = done;
    this.writing.add(done);
    void done.then(() => this.writing.delete(done));
  }

  /** Once every write asked for so far (one waiting for its turn too) has settled: the folder is as it will stay. */
  async settled(): Promise<void> {
    while (this.writing.size) await Promise.all([...this.writing]);
  }

  /** The answer ended (kept in the chat, or not): its file goes. */
  async end(chat: string): Promise<void> {
    const o = this.open.get(chat);
    if (o) {
      o.ended = true;
      if (o.timer) clearTimeout(o.timer);
      o.timer = null;
      o.dropped?.();
      this.open.delete(chat);
      // A write under way finishes (and takes its file away) before the file is removed here.
      await o.last;
    }
    if (ID.test(chat)) await rm(this.file(chat), { force: true }).catch(() => undefined);
  }

  /**
   * At the start: each answer left part way by the run before is put in its chat under his message (`put`: the store's
   * change of that chat), unless something was written there since. Gives how many were put back.
   */
  async recover(put: (chat: string, change: (lines: ChatLine[]) => ChatLine[] | undefined) => Promise<unknown>, owed: (chat: string) => boolean | Promise<boolean> = () => false): Promise<number> {
    let n = 0;
    for (const name of await readdir(this.dir).catch(() => [] as string[])) {
      // A copy a write left when the run before was killed mid-swap (src/atomic.ts): never read, so it goes.
      if (/^[A-Za-z0-9_-]{1,80}\.json\.[\w-]+\.tmp$/.test(name)) {
        await rm(join(this.dir, name), { force: true }).catch(() => undefined);
        continue;
      }
      const chat = name.endsWith('.json') ? name.slice(0, -5) : '';
      if (!ID.test(chat)) continue;
      try {
        const h = JSON.parse(await readFile(this.file(chat), 'utf8')) as Half;
        // Written on a linked PC that finishes it alone (src/outbox.ts): its answer is collected into the chat, so it is
        // not cut off, and no "cut off" line goes in beside it.
        const collected = await owed(chat);
        if (!collected && typeof h?.text === 'string' && h.text.trim() && Number.isInteger(h.count)) {
          let added = false;
          await put(chat, lines => {
            // Answered since (or emptied): nothing to put back.
            if (lines.length !== h.count || lines.at(-1)?.role !== 'user') return undefined;
            added = true;
            return [...lines, { role: 'assistant', content: `${h.text.trimEnd()} …`, at: h.at, note: KILLED_NOTE, ...(typeof h.ran === 'string' ? { ran: h.ran } : {}) }];
          });
          if (added) n++;
        }
      } catch {
        // A damaged file or a chat that is gone: nothing to put back.
      }
      await rm(this.file(chat), { force: true }).catch(() => undefined);
    }
    return n;
  }
}
