// Notifications (person and event, never content), Mute, and the scratch pad and snippets.
import type { ChatLine } from '../store.ts';
import { chatOfficeKind, officeEventOf, OfficeFeed, whoFor, type JobEvent } from '../home.ts';
import * as mute from '../mute.ts';
import * as notes from '../notes.ts';
import * as notify from '../notify.ts';
import { type Routes, HOME, chats, json, mutes, noteStore, notifier, staff } from './core.ts';
import { chatPeople } from './people.ts';
import { jobRoutes } from './jobs.ts';
import { bridgePromptsFile, readBridgePrompts } from '../bridgeprompts.ts';

/**
 * The Bridge's prompts into the prompt library (src/bridgeprompts.ts), by themselves at each start (src/server.ts).
 * Each comes in once; the Bridge's file is only read. Null when the Bridge has no prompts file.
 */
export async function bringInBridgePrompts(): Promise<Omit<notes.Imported, 'notes'> | null> {
  const list = await readBridgePrompts(bridgePromptsFile(HOME.data));
  if (!list) return null;
  let counts = { added: 0, merged: 0, already: 0, left: 0 };
  await noteStore.change(n => {
    const { notes: next, ...c } = notes.importSnippets(n, list);
    counts = c;
    return { ok: true, notes: next };
  });
  return counts;
}

// ---- Notifications (src/notify.ts): person and event, never content; Mute decides first ----

const personKey = (who: string) => (who.startsWith('staff:') || who.startsWith('node:') ? who : 'manager');

/** What each hire just did, for the office chat (Home's staff rows carry it: src/server/team.ts). */
export const officeFeed = new OfficeFeed();

/** A job's event into the office chat: told by the hire who did it (nobody hired for the role: nothing). */
async function officeJob(id: string, e: JobEvent, people: { id: string; name: string; role: string }[]): Promise<void> {
  const got = officeEventOf(e, officeFeed.lastRole(id));
  if ('role' in e && e.role) officeFeed.worked(id, e.role);
  const hire = got?.role ? whoFor(got.role, people).id : null;
  if (!got || !hire) return;
  const job = await jobRoutes.loadJob(id).catch(() => null);
  const { role: _role, ...news } = got;
  void _role;
  officeFeed.add(hire, { ...news, job: job?.name || job?.goal?.slice(0, 60) || 'a project' });
}

export async function tellJob(id: string, e: JobEvent): Promise<void> {
  try {
    const people = staff.list().map(m => ({ id: m.id, name: m.name, role: m.role }));
    await officeJob(id, e, people).catch(() => undefined);
    const told = notify.jobTold(e, role => whoFor(role, people).name);
    if (!told) return;
    const hire = told.role ? whoFor(told.role, people).id : null;
    if (!mute.shouldTell(await mutes.get(), [`room:${id}`, hire ? `staff:${hire}` : null], told.event)) return;
    await notifier.tell(told.event, told.text, `room:${id}`);
  } catch {
    // A notification is never worth a fault.
  }
}

/** The answer just written to a chat file, when it is new: "Rosa answered." */
const chatToldAt = new Map<string, string>();
export async function tellChat(file: string, lines: ChatLine[]): Promise<void> {
  try {
    const id = /^chats\/([a-f0-9]{12})\.json$/.exec(file)?.[1];
    const last = lines[lines.length - 1];
    if (!id || last?.role !== 'assistant' || Date.now() - Date.parse(last.at) > 15_000 || chatToldAt.get(id) === last.at) return;
    chatToldAt.set(id, last.at);
    const c = await chats.get(id);
    if (!c) return;
    const kind = chatOfficeKind(last);
    if (kind && c.who.startsWith('staff:')) officeFeed.add(c.who.slice(6), { kind, chat: c.title || 'a chat' });
    if (!mute.shouldTell(await mutes.get(), [`chat:${id}`, personKey(c.who)], 'finished')) return;
    const who = chatPeople().find(p => p.who === c.who)?.name ?? 'TOMLIN';
    // A Speed Test or Crash Test hire answering run after run is not news: it stays in Thoughts, with no sound or pop-up.
    if (notify.isTestHire(who)) return;
    await notifier.tell('finished', notify.chatTold(who), `chat:${id}`);
  } catch {
    // A notification is never worth a fault.
  }
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const noticesGet: Routes = {
  '/api/mute': async ({ res }) => json(res, 200, mute.view(await mutes.get())),
  '/api/notes': async ({ res }) => json(res, 200, await noteStore.get()),
};

/** POST requests answered here, by path (the body is read already). */
export const noticesPost: Routes = {
  '/api/mute': async ({ res, b }) => {
    // Mute or unmute one chat, staff member or job room, or all of them; or the "stuck still tells me" tick.
    const key = 'key' in b ? (b.key === 'all' ? 'all' : mute.isKey(b.key) ? b.key : null) : undefined;
    const length = 'key' in b ? (b.for === 'off' ? 'off' : mute.isLength(b.for) ? b.for : null) : undefined;
    if (key === null) return json(res, 400, { error: 'Mute what? That chat, person or job room is not known here.' });
    if (length === null) return json(res, 400, { error: 'Mute for how long? Pick 1 hour, until tomorrow morning or until you unmute.' });
    // Changed from the mutes as they are when it is saved, in their file's turn (jobs round 2, after third audit R04).
    return json(res, 200, mute.view(await mutes.change(now => {
      let m = 'stuckTells' in b ? { ...now, stuckTells: b.stuckTells !== false } : now;
      if (key && length) m = mute.set(m, key, length);
      return m;
    })));
  },
  '/api/notes': async ({ res, b }) => {
    // {scratch}: the scratch pad's words; {add, subject?, project?}: a new snippet (global, or kept with that project);
    // {remove: id}; {restore: snippet, at}: Undo of a delete.
    const how = 'scratch' in b ? (n: notes.Notes) => notes.setScratch(n, b.scratch, b.was) : 'add' in b ? (n: notes.Notes) => notes.addSnippet(n, b.add, new Date(), b.subject, b.project) : 'remove' in b ? (n: notes.Notes) => notes.removeSnippet(n, b.remove) : 'restore' in b ? (n: notes.Notes) => notes.restoreSnippet(n, b.restore, b.at) : null;
    if (!how) return json(res, 400, { error: 'Unknown notes action: reload the page (it may be older than TOMLIN) and try again.' });
    const { result: r, saved } = await noteStore.change(how);
    // A clash (another window saved the scratch pad meanwhile) sends back what is saved, for the window to offer.
    if (!r.ok) return json(res, r.clash ? 409 : 400, { error: r.error, ...(r.clash ? { notes: saved } : {}) });
    return json(res, 200, { ...saved, id: r.id ?? null });
  },
  '/api/notify': async ({ res, b }) => json(res, 200, await notifier.save(b as Partial<notify.NotifySettings>)),
  '/api/notify/test': async ({ res }) => {
    notifier.test();
    return json(res, 200, { ok: true });
  },
};
