// A linked PC removed while it was off keeps the standing jobs this PC set there (AJ3 tells it only when it answers).
// The link it was is kept aside on the disk ("tell it later", data/link-end-later.json) and tried again now and then:
// once it answers, it is told to end those jobs, and the record goes. A PC linked here again (the same id, or a new link
// at the same address) drops its record first, so jobs set over the new link are never ended by an old record.
import { endLinkedThere, type Ended } from '../agentdoor.ts';
import type { Remote } from '../store.ts';

export const END_LATER_FILE = 'link-end-later.json';
/** How often the kept links are tried again. */
export const END_LATER_EVERY_MS = 15 * 60_000;
/** A record not answered for this long is given up (that PC was likely set up again, or is gone for good). */
export const END_LATER_KEEP_MS = 60 * 24 * 3600_000;

/** One removed link waiting to be told: the link as it was (its address and keys), and when it was removed. */
export interface EndLater { remote: Remote; at: string }

/** What reads and writes the record (the data store's JSON helpers). */
export interface EndLaterStore {
  readJson<T>(file: string, fallback: T): Promise<T>;
  writeJson(file: string, value: unknown): Promise<void>;
}

/** The record as read from its file: entries with a link (id, address, token) and a time; anything else is dropped. */
export function cleanEndLater(v: unknown): EndLater[] {
  if (!Array.isArray(v)) return [];
  return v.filter((e): e is EndLater => {
    const r = (e as EndLater | null)?.remote;
    return !!r && typeof r === 'object' && typeof r.id === 'string' && typeof r.url === 'string' && typeof r.token === 'string' && typeof (e as EndLater).at === 'string';
  });
}

let turn: Promise<unknown> = Promise.resolve();
/** One change of the record at a time, each from the one before it. */
function change(store: EndLaterStore, fn: (list: EndLater[]) => EndLater[] | null): Promise<void> {
  const run = turn.then(async () => {
    const list = cleanEndLater(await store.readJson<unknown>(END_LATER_FILE, []));
    const next = fn(list);
    if (next) await store.writeJson(END_LATER_FILE, next);
  });
  turn = run.catch(() => undefined);
  return run;
}

/** A link removed that did not answer: kept to be told later (one record per PC; a newer one takes its place). */
export const keepEndLater = (store: EndLaterStore, r: Remote, now = new Date()): Promise<void> =>
  change(store, list => [...list.filter(e => e.remote.id !== r.id), { remote: r, at: now.toISOString() }]);

/** That PC is linked here again (`id`, at `url`): its old record goes, so nothing ends the jobs of the new link. */
export const dropEndLater = (store: EndLaterStore, id: string, url = ''): Promise<void> =>
  change(store, list => {
    const next = list.filter(e => e.remote.id !== id && !(url && e.remote.url === url));
    return next.length === list.length ? null : next;
  });

/**
 * Tries each kept link once: one linked here again is dropped untold; one that answers is told to end the jobs this PC
 * set there and dropped; one silent stays (until END_LATER_KEEP_MS). `linked`: the links here now, read just before each
 * ask. `post`: asks that PC's /worker/agents over the kept link. Gives what was told, by PC id.
 */
export async function tryEndLater(store: EndLaterStore, linked: () => Promise<readonly Remote[]>, post: (r: Remote, body: Record<string, unknown>, signal?: AbortSignal) => Promise<{ status: number; body: any }>, now = Date.now()): Promise<Record<string, Ended>> {
  const told: Record<string, Ended> = {};
  const list = cleanEndLater(await store.readJson<unknown>(END_LATER_FILE, []));
  for (const e of list) {
    const r = e.remote;
    const here = await linked();
    if (here.some(x => x.id === r.id || x.url === r.url)) { await dropEndLater(store, r.id); continue; }
    if (now - Date.parse(e.at) > END_LATER_KEEP_MS) { await dropEndLater(store, r.id); continue; }
    const ended = await endLinkedThere((body, signal) => post(r, body, signal)).catch((): Ended => ({ how: 'none', count: 0, failed: 0 }));
    if (ended.how === 'none') continue;
    told[r.id] = ended;
    // Only the record that was tried: one kept again meanwhile (removed once more) stays.
    await change(store, l => l.filter(x => !(x.remote.id === r.id && x.at === e.at)));
  }
  return told;
}
