// Answers a linked PC still owes this PC's chats (src/outbox.ts): kept in data/owed.json from the moment one is asked
// for until it is in its chat. Collected at Reconnect (the button under the answer), at every start, and once a minute
// while any are owed. The node keeps each finished answer until it is collected (three days at most).
import { cleanOwed, inAlready, owedExpired, owedExpiredWhy, reconnectSaid, settle, withOwedLine, type Collected, type Owed } from '../outbox.ts';
import { cleanAnswer, isPlain } from '../staff.ts';
import { INBOX_GROUP, takeSuggestion } from '../memory.ts';
import type { ChatInfo } from '../chats.ts';
import { type Routes, byStaff, chats, json, ledger, notebooks, staff, staffId, store } from './core.ts';
import { cleanUsed, staffOfWho } from '../meter.ts';
import { jobRoutes } from './jobs.ts';
import { pageLines } from '../lastwork.ts';

const FILE = 'owed.json';

/**
 * A collected answer tidied as one that came in live is (src/server/chat.ts): a hire's answer is cleaned (a Default
 * hire's is kept as it came, REMEMBER line and all: it was never sent the rule), and a hire's "REMEMBER: ..." line
 * comes off as a suggestion, which waits in that hire's Inbox once the answer is in (it is never just dropped).
 */
export function tidyFor(c: Pick<ChatInfo, 'who'>, text: string): { text: string; suggest: string | null; scope: string } {
  const member = staffId(c.who) ? staff.get(c.who.slice(6)) : undefined;
  const scope = member ? `staff:${member.id}` : 'team';
  if (member && isPlain(member)) return { text, suggest: null, scope };
  const s = takeSuggestion(member ? cleanAnswer(text) : text);
  return { text: s.answer, suggest: s.suggest, scope };
}

export async function owedList(): Promise<Owed[]> {
  return cleanOwed(await store.readJson<unknown>(FILE, []));
}

/**
 * Answers still coming in live on this PC: owed on the disk (in case this PC stops), but not collected while their
 * own chat turn is still following them (it would put the answer in twice).
 */
const live = new Set<string>();

/** An answer asked for now: owed until it is in its chat, and followed live until it comes in or the connection is lost. */
export async function addOwed(o: Owed): Promise<void> {
  live.add(o.rid);
  await store.updateJson<unknown>(FILE, [], now => [...cleanOwed(now).filter(x => x.rid !== o.rid), o]);
}

/** The connection was lost and did not come back: from now on it is collected (Reconnect, every start, each minute). */
export const notLive = (rid: string) => void live.delete(rid);

export async function dropOwed(rid: string): Promise<void> {
  live.delete(rid);
  await store.updateJson<unknown>(FILE, [], now => {
    const list = cleanOwed(now);
    return list.some(x => x.rid === rid) ? list.filter(x => x.rid !== rid) : undefined;
  });
}

/**
 * The chat was cleared: nothing owed to it is collected any more (it would come back into the emptied chat), and each
 * linked PC is told so it does not keep the answer for nobody.
 */
export async function dropOwedFor(chatId: string): Promise<void> {
  let gone: Owed[] = [];
  await store.updateJson<unknown>(FILE, [], now => {
    const list = cleanOwed(now);
    gone = list.filter(x => x.chatId === chatId);
    return gone.length ? list.filter(x => x.chatId !== chatId) : undefined;
  });
  if (!gone.length) return;
  for (const o of gone) live.delete(o.rid);
  const remotes = (await store.settings()).remotes;
  for (const pc of new Set(gone.map(o => o.pc))) {
    const r = remotes.find(x => x.id === pc);
    if (r) await jobRoutes.owedTaken(r, gone.filter(o => o.pc === pc).map(o => o.rid)).catch(() => undefined);
  }
}

/** One collection at a time: Reconnect pressed during the minute's round waits for it, so nothing is put in twice. */
let round: Promise<unknown> = Promise.resolve();

/**
 * Asks the linked PCs for the answers owed to `chatId` (every chat when none is given) and puts each one that came
 * into its chat. A chat whose stand-in line is missing (this PC stopped before it could write one) gets it first.
 * Says what happened: how many came in, how many are still being written, and which PCs did not answer.
 */
export function collect(chatId?: string): Promise<Collected> {
  const next = round.then(() => collectNow(chatId), () => collectNow(chatId));
  round = next.catch(() => undefined);
  return next;
}

async function collectNow(chatId?: string): Promise<Collected> {
  const out: Collected = { got: 0, working: 0, off: [], gone: 0, failed: 0 };
  const owed = (await owedList()).filter(o => (!chatId || o.chatId === chatId) && !live.has(o.rid));
  if (!owed.length) return out;
  // Each chat's mark as the list was read: a chat cleared while this round asks its PC is not written into again.
  const marks = new Map(owed.map(o => [o.chatId, store.chatMark(`chats/${o.chatId}.json`)]));
  const remotes = (await store.settings()).remotes;
  for (const o of owed) {
    const c = await chats.get(o.chatId);
    const r = remotes.find(x => x.id === o.pc);
    // The chat was deleted, or that PC unlinked: nothing to put it into, or nobody to ask.
    if (!c) {
      await dropOwed(o.rid);
      if (r) await jobRoutes.owedTaken(r, [o.rid]);
      continue;
    }
    const file = chats.file(c.id);
    await store.changeChat(file, lines => withOwedLine(lines, o), marks.get(o.chatId));
    if (!r) {
      await store.changeChat(file, lines => settle(lines, o.rid, { state: 'gone', why: `${o.name} is no longer linked to this PC, so this answer cannot be collected. Send your message again.` }), marks.get(o.chatId));
      await dropOwed(o.rid);
      out.gone++;
      continue;
    }
    const said = await jobRoutes.owedNow(r, o.rid);
    if (!said) {
      // Not answering for longer than it keeps a finished answer: given up, said once under it, never asked again.
      if (owedExpired(o)) {
        await store.changeChat(file, lines => settle(lines, o.rid, { state: 'gone', why: owedExpiredWhy(o.name) }), marks.get(o.chatId));
        await dropOwed(o.rid);
        out.gone++;
        continue;
      }
      if (!out.off.includes(r.name)) out.off.push(r.name);
      continue;
    }
    const tidied = said.state === 'gone' ? null : tidyFor(c, said.text);
    const tidy = said.state === 'gone' || !tidied ? said : { ...said, text: tidied.text };
    // In already (CR01): a round before put it in, then could not clear it from owed.json. Not put in, nor counted, again.
    let already = false;
    await store.changeChat(file, lines => ((already = inAlready(lines, o.rid)), settle(lines, o.rid, tidy)), marks.get(o.chatId));
    if (said.state === 'working') {
      out.working++;
      continue;
    }
    await dropOwed(o.rid);
    if (already) {
      if (said.state !== 'gone') await jobRoutes.owedTaken(r, [o.rid]);
      continue;
    }
    if (said.state === 'gone') out.gone++;
    else if (said.state === 'error') {
      // Stopped part-way there (CR02): its words so far are in, with the note; not counted as one that came in.
      out.failed++;
      await jobRoutes.owedTaken(r, [o.rid]);
    } else {
      // What it used counts for that PC under the chat's project (its own log settles it at the next minute's read).
      const used = cleanUsed(said.done?.usage);
      if (used) {
        ledger.add(o.pc, c.project ?? '', used);
        byStaff.add(staffOfWho(c.who), used);
      }
      out.got++;
      // Its REMEMBER line waits in the Inbox, as a live answer's does (src/server/chat.ts); never sent to a model there.
      if (tidied?.suggest) await notebooks.add(tidied.scope, tidied.suggest, 'suggested', INBOX_GROUP).catch(() => null);
      await jobRoutes.owedTaken(r, [o.rid]);
    }
  }
  return out;
}

/** Collected once the jobs have started (each start), then once a minute while any answer is owed. */
export function startOwed(): void {
  setTimeout(() => void collect().catch(() => undefined), 8000).unref();
  setInterval(() => void owedList().then(l => (l.length ? collect() : null)).catch(() => undefined), 60_000).unref();
}

/** Reconnect's words (src/outbox.ts reconnectSaid, where they are tested). */
export { reconnectSaid };

export const owedPost: Routes = {
  '/api/chat/reconnect': async ({ res, b }) => {
    // {chatId}: Reconnect under an answer a linked PC was still writing when the connection was lost.
    const c = await chats.get(b.chatId);
    if (!c) return json(res, 404, { error: 'That chat is not there any more.' });
    const r = await collect(c.id);
    return json(res, 200, { ...r, said: reconnectSaid(r), lines: pageLines(await chats.lines(c.id)) });
  },
};
