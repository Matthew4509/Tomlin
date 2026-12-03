// "possible loop detected - end now?" for a chat whose model runs on a linked PC (2 Dec 2026). The linked PC runs the
// stream and its loop check; the person sits at the main PC. So the node sends the question up the answer stream it
// already returns (a `loopask` event), and waits for the answer through its sealed door /worker/loop. The main PC shows
// it in the chat as its own question and posts the person's answer back over the link.
//
// Only a node whose hello says LOOP_CAN is asked (an older one would never answer the question), only for an answer
// with a request id (the door finds the answer by it), and never a guest's (guests stay unattended). With nobody
// answering in LOOP_WAIT_MS (the link dropped, or the main PC went away), the node stops the working at once, as an
// unattended answer does. While the PC that asked has lost its connection, the wait does not run out: the node works on
// by itself (its outbox keeps the answer) and puts the question again when that PC comes back, which then has a whole
// LOOP_WAIT_MS to answer. The working's own limit (its room) still ends it meanwhile.

import { log } from '../log.ts';

/** What a node's hello says when it can put a suspected loop to the PC that asked (src/jobrun/node.ts). */
export const LOOP_CAN = 'loop-ask';

/** The node's sealed door the main PC answers the question through. Not a guest door (src/guestpass.ts GUEST_DOORS). */
export const LOOP_DOOR = '/worker/loop';

/** How long the node waits for the answer before it stops the working as if nobody were there. */
export const LOOP_WAIT_MS = 3 * 60_000;

type Send = (event: string, data: Record<string, unknown>) => void;

/**
 * The node's open questions, one per answer, by "link|rid" (so one linked PC can never answer another's). `ask` is the
 * engine's loopAsk: it sends `loopask` up the answer stream and resolves true (end now) or false (continue for longer).
 */
export class LoopWaits {
  private waits = new Map<string, (end: boolean) => void>();

  /**
   * `followed`: whether the PC that asked still has its connection open to this answer (src/outbox.ts followed). While
   * it has not, the wait is held at its full length, so a PC that comes back gets all of it.
   */
  ask(key: string, seconds: number, over: AbortSignal, send: Send, ms = LOOP_WAIT_MS, followed: () => boolean = () => true): Promise<boolean> {
    return new Promise<boolean>(resolve => {
      if (over.aborted) return resolve(true);
      // A question still open for this answer (should not happen: the engine asks one at a time) is ended first.
      this.waits.get(key)?.(true);
      let deadline = Date.now() + ms;
      let away = false;
      const tick = () => {
        if (!followed()) away = true;
        // Seen back (it was asked the question again as it rejoined, src/outbox.ts join): the whole wait from now.
        else if (away) {
          away = false;
          deadline = Date.now() + ms;
        } else if (Date.now() >= deadline) return end(true);
        timer = setTimeout(tick, away ? Math.min(5000, ms) : Math.min(5000, Math.max(10, deadline - Date.now())));
      };
      let timer: ReturnType<typeof setTimeout> = setTimeout(tick, Math.min(5000, ms));
      const end = (v: boolean) => {
        clearTimeout(timer);
        over.removeEventListener('abort', onOver);
        if (this.waits.get(key) === end) this.waits.delete(key);
        // The main PC takes its line away (it may have answered already: harmless).
        send('loopend', {});
        resolve(v);
      };
      // The working ended (the answer began, the stream ended, Stop): the engine ignores what this resolves to.
      const onOver = () => end(false);
      this.waits.set(key, end);
      over.addEventListener('abort', onOver, { once: true });
      send('loopask', { seconds: Math.max(0, Math.round(seconds) || 0) });
    });
  }

  /** The main PC's answer arrived: true when a question was waiting for it. */
  give(key: string, end: boolean): boolean {
    const done = this.waits.get(key);
    if (!done) return false;
    done(end);
    return true;
  }

  get size(): number {
    return this.waits.size;
  }
}

/** Whether a node serving an answer puts a suspected loop to the PC that asked: it asked for it, with a request id, and is no guest. */
export const nodeAsks = (b: Record<string, unknown>, rid: string | null | undefined, guest: boolean): boolean => b.loopAsk === true && !!rid && !guest;

/** Whether the main PC asks a node to put a suspected loop to it: someone is watching, the node can, there is a request id, and it is no guest's link. */
export const linkAsks = (can: readonly string[], rid: string | null | undefined, guest: boolean, loopAsk: unknown): boolean => typeof loopAsk === 'function' && !!rid && !guest && can.includes(LOOP_CAN);

/**
 * The main PC's side, for one answer stream: a `loopask` from the node is put to the person (the chat's loopAsk), and
 * their answer posted back (`post`); `loopend`, a stream cut, or the answer's end (close) takes the question away.
 */
export function loopRelay(loopAsk: (seconds: number, over: AbortSignal) => Promise<boolean>, post: (answer: 'end' | 'more') => Promise<unknown>, warn: (text: string) => void = t => log.warn('link', t)) {
  // The person's answer must reach the node: a failed post is tried twice more (2 s, then 5 s apart), and said in the log
  // when it never got there (before, it was dropped silently and the node ended the working at its wait's end).
  const deliver = async (answer: 'end' | 'more') => {
    let why = '';
    for (const wait of [0, 2000, 5000]) {
      if (wait) await new Promise(r => setTimeout(r, wait));
      try {
        const res = (await post(answer)) as { ok?: boolean; status?: number } | undefined;
        // 404: the question had already ended there (answered in another window, or its working ended): nothing lost.
        if (!res || res.ok !== false || res.status === 404) return;
        why = `it answered ${res.status}`;
      } catch (e) {
        why = (e as Error).message;
      }
    }
    warn(`The answer "${answer === 'end' ? 'end now' : 'continue for longer'}" to a possible loop did not reach the linked PC (${why}); it ends the working itself when its wait runs out.`);
  };
  let open: AbortController | null = null;
  const close = () => {
    open?.abort();
    open = null;
  };
  const on = (ev: string, data: Record<string, unknown>) => {
    if (ev === 'loopend') return close();
    if (ev !== 'loopask') return;
    close();
    const over = new AbortController();
    open = over;
    const answer = (end: boolean) => {
      if (over.signal.aborted) return;
      if (open === over) open = null;
      void deliver(end ? 'end' : 'more');
    };
    loopAsk(Number(data.seconds) || 0, over.signal).then(answer, () => answer(true));
  };
  return { on, close };
}
