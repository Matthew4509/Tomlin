// A permit card nobody answers (B10): the answer waits for it only so long (Settings, Chat permissions, "Wait for your
// OK"; 2 minutes unless changed, or Wait for me), then the model is told "not allowed yet: no answer" and finishes with
// what it has, and the answer says what it skipped. The card stays open: Allow pressed later lets that one step go ahead
// in a follow-up answer, sent as a message in the chat. Pure parts and the store of late cards; the chat's side is in
// src/server/chat.ts (the Gate's ask and POST /api/chat/permit), the card in public/chatview.js. Tested in
// test/permitwait.test.ts.

import type { Kind, Permit } from './permits.ts';
import { PERMIT_WAIT_MS } from './toolsnotice.ts';

/** The waits that can be picked, in the order shown; 0 is Wait for me (no time limit, as before B10). */
export const PERMIT_WAITS: Array<{ ms: number; name: string }> = [
  { ms: 60_000, name: '1 minute' },
  { ms: 2 * 60_000, name: '2 minutes' },
  { ms: 5 * 60_000, name: '5 minutes' },
  { ms: 10 * 60_000, name: '10 minutes' },
  { ms: 0, name: 'Wait for me' },
];

/** A saved or sent wait, kept only when it is one of PERMIT_WAITS (else what it was). */
export function cleanPermitWait(v: unknown, was: number = PERMIT_WAIT_MS): number {
  return PERMIT_WAITS.some(w => w.ms === v) ? (v as number) : PERMIT_WAITS.some(w => w.ms === was) ? was : PERMIT_WAIT_MS;
}

/** "2 minutes", "1 minute", "30 seconds" (a test's short wait). */
export function waitName(ms: number): string {
  if (ms > 0 && ms < 60_000) {
    const s = Math.max(1, Math.round(ms / 1000));
    return `${s} second${s === 1 ? '' : 's'}`;
  }
  const min = Math.round(ms / 60_000);
  return `${min} minute${min === 1 ? '' : 's'}`;
}

const VERBS: Record<string, string> = {
  reading: 'read', saving: 'save', changing: 'change', searching: 'search', looking: 'look', listing: 'list',
  opening: 'open', running: 'run', checking: 'check', clicking: 'click', typing: 'type', pressing: 'press',
  bringing: 'bring', downloading: 'download', asking: 'ask', finding: 'find', writing: 'write', using: 'use',
};

/**
 * The step a card asks about, as an action: "Reading notes.txt…" is "read notes.txt", "Searching the web: “x”" is
 * "search the web: “x”". Words that do not start with a known "-ing" word are only given a small first letter. A
 * card that asks a question ("Ask Rosa on office-pc to help?", a helper's) loses its question mark: "ask Rosa on office-pc
 * to help".
 */
export function actionOf(what: string): string {
  const w = what.replace(/…$/, '').replace(/[.?]$/, '').trim();
  const m = /^(\S+)(.*)$/s.exec(w);
  if (!m) return 'do this step';
  const verb = VERBS[m[1].toLowerCase()];
  return verb ? verb + m[2] : m[1][0].toLowerCase() + m[1].slice(1) + m[2];
}

/** The floating note on a card while it waits. */
export function waitingNote(what: string, ms: number): string {
  const doing = actionOf(what);
  return ms > 0
    ? `Waiting for your OK to ${doing}. The answer carries on without it in ${waitName(ms)}.`
    : `Waiting for your OK to ${doing}. The answer waits until you answer.`;
}

/** Said under the answer for a step that was skipped because nobody answered its card. */
export function skippedLine(what: string): string {
  return `Couldn't ${actionOf(what)}: no permission given.`;
}

/** What the model is told when the card for its call ran out (or the person moved on): not a no, a "not yet". */
export function notYetWords(what: string): string {
  const doing = actionOf(what);
  return `Not allowed yet: no answer. Nobody answered the question to ${doing}, so it was NOT done and nothing came from it. `
    + 'Do not ask for it again in this answer. Finish your answer with what you already have, and do not state anything as if it came from that step. '
    + `Say plainly in your answer what you skipped, in these words: "${skippedLine(what)}"`;
}

/** The message sent in the chat when Allow is pressed on a card that ran out: the follow-up answer does that step. */
export function followUpWords(what: string): string {
  return `Allowed now: ${actionOf(what)}. Do that step, then answer again using what it gives.`;
}

/** Said on the card once its wait has run out: it stays open. */
export function lateCardWords(ms: number, moved = false): string {
  return `${moved ? 'You sent a new message' : `No answer came in ${waitName(ms)}`}, so the answer carried on without it. Allow it now and it will be done in a follow-up answer.`;
}

/**
 * A timer for one card: `fire` runs once after `ms` (0: never, Wait for me). The returned function stops it. Each card
 * has its own.
 */
export function cardTimer(ms: number, fire: () => void): () => void {
  if (!(ms > 0)) return () => undefined;
  const t = setTimeout(fire, ms);
  return () => clearTimeout(t);
}

/** A card that ran out, kept so Allow pressed later can still be taken. */
export interface LateCard {
  id: string;
  kind: Kind;
  what: string;
  /** The exact step a late Allow is for: `what`, and for a card that shows its arguments their hash (CardExtra.exact). */
  key?: string;
  /** A helper card's offers (staff ids for each task, in order): a late Allow may carry a pick among them. */
  choices?: string[][];
  at: number;
}

/**
 * The cards that ran out, by chat, and the steps allowed on them since (each used once, by the next answer in that chat
 * that asks for exactly that step). Both are let go after `keepMs` (an hour): a card left open overnight is not a yes
 * the next day. Held in memory: a restart of TOMLIN forgets them, and the card's Allow then says so.
 */
export class LatePermits {
  private readonly cards = new Map<string, LateCard[]>();
  private readonly grants = new Map<string, Array<{ kind: Kind; what: string; picks?: Record<string, string>; at: number }>>();
  private readonly keepMs: number;
  private readonly now: () => number;
  constructor(keepMs = 60 * 60_000, now = () => Date.now()) {
    this.keepMs = keepMs;
    this.now = now;
  }

  private fresh<T extends { at: number }>(list: T[] | undefined): T[] {
    const t = this.now();
    return (list ?? []).filter(x => t - x.at < this.keepMs);
  }

  /** A card ran out: kept open for a late answer. */
  add(chatId: string, card: Omit<LateCard, 'at'>): void {
    const list = this.fresh(this.cards.get(chatId)).filter(c => c.id !== card.id);
    list.push({ ...card, at: this.now() });
    this.cards.set(chatId, list.slice(-20));
  }

  /** The card that ran out with this id (taken away: a card is answered once), or null. */
  take(chatId: string, id: string): LateCard | null {
    const list = this.fresh(this.cards.get(chatId));
    const card = list.find(c => c.id === id) ?? null;
    this.cards.set(chatId, list.filter(c => c !== card));
    return card;
  }

  /**
   * Allow pressed late: the next ask for exactly this step in this chat goes ahead without a card. `picks`: the helpers
   * picked on a late helper card, kept with the yes so the follow-up uses them, not the first offers.
   */
  allow(chatId: string, kind: Kind, what: string, picks?: Record<string, string>): void {
    const list = this.fresh(this.grants.get(chatId));
    list.push({ kind, what, ...(picks && Object.keys(picks).length ? { picks } : {}), at: this.now() });
    this.grants.set(chatId, list.slice(-20));
  }

  /** An ask for this step has a late Allow waiting: used up, and the answer is Once. */
  use(chatId: string, kind: Kind, what: string): Permit | null {
    return this.useWith(chatId, kind, what)?.permit ?? null;
  }

  /** As use(), with the helpers picked on the late card (if any). */
  useWith(chatId: string, kind: Kind, what: string): { permit: Permit; picks?: Record<string, string> } | null {
    const list = this.fresh(this.grants.get(chatId));
    const i = list.findIndex(g => g.kind === kind && g.what === what);
    if (i < 0) {
      this.grants.set(chatId, list);
      return null;
    }
    const [g] = list.splice(i, 1);
    this.grants.set(chatId, list);
    return { permit: 'once', ...(g.picks ? { picks: g.picks } : {}) };
  }
}

/** Every chat's late cards (one TOMLIN, one store). */
export const latePermits = new LatePermits();
