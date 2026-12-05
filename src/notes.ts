// The scratch pad and the prompt library in the chat's right panel: one free note, and a list of saved prompts or notes
// to put into the message box again, each either global (every chat: "Snippets (global)") or kept with one project (that
// project's chats); each may carry a subject to sort by. Kept in data/notes.json. Only the page reads them: no model sees a note or a
// snippet unless he puts it into the message box himself.
// Plain functions, tested in test/notes.test.ts; the server keeps the file, the page draws it (public/notes.js).
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { readData, writeAtomic } from './atomic.ts';

export interface Snippet {
  id: string;
  text: string;
  /** What it is for, typed when it was saved ("blog"); '' for none. Only for sorting and finding it again. */
  subject: string;
  /** A name brought in with it (a Bridge prompt's title); '' for none. */
  title: string;
  /** The project it is kept with (its id); '' for global. */
  project: string;
  /** When it was saved (ISO). */
  at: string;
}

export interface Notes {
  scratch: string;
  /** Newest first. */
  snippets: Snippet[];
  /**
   * The Bridge prompts already brought in (their keys: see `bridgeKey`), so each comes in once: one deleted here
   * afterwards does not come back at the next start.
   */
  bridgeSeen: string[];
}

export const SCRATCH_MAX = 20_000;
export const SNIPPET_MAX = 20_000;
export const SNIPPETS_MAX = 1_000;
export const SUBJECT_MAX = 80;
export const TITLE_MAX = 120;
export const SEEN_MAX = 5_000;

const ID = /^[a-z0-9]{6,24}$/;
const text = (x: unknown) => (typeof x === 'string' ? x.replace(/\r\n?/g, '\n') : '');
const oneLine = (x: unknown, max: number) => text(x).replace(/\s+/g, ' ').trim().slice(0, max);
const subjectOf = (x: unknown) => oneLine(x, SUBJECT_MAX);
const PROJECT = /^[A-Za-z0-9._-]{1,80}$/;
/** A project id as sent, or '' (global) when it is none or not one. */
export const projectOf = (x: unknown) => (typeof x === 'string' && PROJECT.test(x) ? x : '');

/** Whatever was read from the file, made safe to use: unknown fields dropped, sizes kept to their limits. */
export function clean(raw: unknown): Notes {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Notes>;
  const seen = new Set<string>();
  const snippets = (Array.isArray(r.snippets) ? r.snippets : [])
    .map(s => ({ id: String(s?.id ?? ''), text: text(s?.text).trim().slice(0, SNIPPET_MAX), subject: subjectOf(s?.subject), title: oneLine(s?.title, TITLE_MAX), project: projectOf(s?.project), at: String(s?.at ?? '') }))
    .filter(s => ID.test(s.id) && s.text && !seen.has(s.id) && (seen.add(s.id), true))
    .slice(0, SNIPPETS_MAX);
  const bridgeSeen = [...new Set((Array.isArray(r.bridgeSeen) ? r.bridgeSeen : []).filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200))].slice(-SEEN_MAX);
  return { scratch: text(r.scratch).slice(0, SCRATCH_MAX), snippets, bridgeSeen };
}

export type Change = { ok: true; notes: Notes; id?: string } | { ok: false; error: string; clash?: boolean };

/**
 * The scratch pad's new words (written whole each time). `was`: the words the window's pad started from; when the pad
 * holds other words now (another window saved meanwhile), nothing is saved over them (clash). None sent: saved anyway.
 */
export function setScratch(n: Notes, words: unknown, was?: unknown): Change {
  const t = text(words);
  if (typeof was === 'string' && text(was).slice(0, SCRATCH_MAX) !== n.scratch && t !== n.scratch) return { ok: false, clash: true, error: "Another window changed the scratch pad while you typed here, so this was not saved over it. Keep mine saves the words here; Use the other window's puts its words here instead." };
  if (t.length > SCRATCH_MAX) return { ok: false, error: `The scratch pad holds up to ${SCRATCH_MAX.toLocaleString('en-GB')} characters, and this is ${t.length.toLocaleString('en-GB')}. Move the rest into a snippet or a file (Files and blog writer), then it saves again.` };
  return { ok: true, notes: { ...n, scratch: t } };
}

/**
 * A new snippet on top, global or kept with `project`. The same words saved again in the same place move to the top
 * instead of being kept twice (taking the subject typed this time, when one was).
 */
export function addSnippet(n: Notes, words: unknown, now = new Date(), subject: unknown = '', project: unknown = '', title: unknown = ''): Change {
  const t = text(words).trim();
  const sub = subjectOf(subject);
  const proj = projectOf(project);
  const name = oneLine(title, TITLE_MAX);
  if (!t) return { ok: false, error: 'Nothing to save: type the prompt or note first, then press Save.' };
  if (t.length > SNIPPET_MAX) return { ok: false, error: `A snippet holds up to ${SNIPPET_MAX.toLocaleString('en-GB')} characters, and this is ${t.length.toLocaleString('en-GB')}. Keep the part you need (the scratch pad holds more), then save again.` };
  const same = n.snippets.find(s => s.text === t && s.project === proj);
  const snip = same ? { ...same, subject: sub || same.subject, title: name || same.title, at: now.toISOString() } : { id: randomBytes(6).toString('hex'), text: t, subject: sub, title: name, project: proj, at: now.toISOString() };
  const rest = n.snippets.filter(s => s.id !== snip.id);
  if (!same && rest.length >= SNIPPETS_MAX) return { ok: false, error: `The library is full (${SNIPPETS_MAX} snippets). Delete one you no longer use, then save again.` };
  return { ok: true, notes: { ...n, snippets: [snip, ...rest] }, id: snip.id };
}

/** One prompt to bring in: what the Bridge's prompts page kept (its category's name becomes the subject). */
export interface Incoming {
  /** The Bridge's id for it; '' when it had none (a file from an old Bridge). */
  id: string;
  title: string;
  text: string;
  subject: string;
}

/** What marks a Bridge prompt as brought in: its id, or (no id) a fingerprint of its words. */
export function bridgeKey(p: Pick<Incoming, 'id' | 'text'>): string {
  const id = typeof p.id === 'string' ? p.id.trim() : '';
  if (id && id.length <= 190) return `id:${id}`;
  return `t:${createHash('sha256').update(text(p.text).trim()).digest('hex').slice(0, 40)}`;
}

export interface Imported {
  notes: Notes;
  /** New snippets made. */
  added: number;
  /** Ones whose words were here already: their name and subject were filled in where the snippet had none. */
  merged: number;
  /** Brought in before (or empty): left alone. */
  already: number;
  /** No room in the library: not brought in yet, and tried again next time. */
  left: number;
}

/**
 * Prompts brought in from the Bridge's prompts page into Snippets (global), in their order, below what is there.
 * Nothing in them is lost: words already here keep one snippet, which takes the prompt's name and subject when it has
 * none; the same words under another name or subject become a snippet of their own. Each prompt comes in once (`bridgeSeen`), so
 * bringing them in again adds nothing and a snippet deleted afterwards stays deleted. When the library is full, the
 * rest wait (`left`), unmarked, for the next time.
 */
export function importSnippets(n: Notes, list: Incoming[], now = new Date()): Imported {
  const seen = new Set(n.bridgeSeen);
  const snippets = [...n.snippets];
  const out = { added: 0, merged: 0, already: 0, left: 0 };
  for (const p of list) {
    const key = bridgeKey(p);
    const t = text(p?.text).trim().slice(0, SNIPPET_MAX);
    if (seen.has(key) || !t) {
      if (!t) seen.add(key);
      out.already++;
      continue;
    }
    const title = oneLine(p.title, TITLE_MAX);
    const subject = subjectOf(p.subject);
    const at = snippets.findIndex(s => !s.project && s.text === t && (!s.title || !title || s.title === title) && (!s.subject || !subject || s.subject === subject));
    if (at >= 0) {
      const s = snippets[at];
      snippets[at] = { ...s, title: s.title || title, subject: s.subject || subject };
      out.merged++;
    } else if (snippets.length >= SNIPPETS_MAX) {
      out.left++;
      continue;
    } else {
      snippets.push({ id: randomBytes(6).toString('hex'), text: t, subject, title, project: '', at: now.toISOString() });
      out.added++;
    }
    seen.add(key);
  }
  return { notes: { ...n, snippets, bridgeSeen: [...seen].slice(-SEEN_MAX) }, ...out };
}

/** Takes a snippet out. Gone already counts as done (two windows open on the same library). */
export function removeSnippet(n: Notes, id: unknown): Change {
  return { ok: true, notes: { ...n, snippets: n.snippets.filter(s => s.id !== id) } };
}

/** Undo of a delete: the snippet back where it was (by its place in the list when it was deleted). */
export function restoreSnippet(n: Notes, raw: unknown, at: unknown): Change {
  const s = clean({ snippets: [raw] }).snippets[0];
  if (!s) return { ok: false, error: 'That snippet cannot be put back: save it again from the scratch pad or the message box.' };
  if (n.snippets.some(x => x.id === s.id)) return { ok: true, notes: n, id: s.id };
  if (n.snippets.length >= SNIPPETS_MAX) return { ok: false, error: `The library is full (${SNIPPETS_MAX} snippets). Delete one you no longer use, then press Undo again.` };
  const place = Math.min(Math.max(0, Number.isInteger(at) ? (at as number) : 0), n.snippets.length);
  const snippets = [...n.snippets];
  snippets.splice(place, 0, s);
  return { ok: true, notes: { ...n, snippets }, id: s.id };
}

/** The file, read once and written whole through a temporary file. */
export class NotesStore {
  private cache: Notes | null = null;
  private loading: Promise<Notes> | null = null;
  private turn: Promise<unknown> = Promise.resolve();
  private file: string;
  constructor(dir: string) {
    this.file = join(dir, 'notes.json');
  }

  async get(): Promise<Notes> {
    if (this.cache) return this.cache;
    // Everyone asking while it is being read shares one read, so a late read never replaces a save made meanwhile.
    this.loading ??= (async () => {
      // Not there: empty. Damaged: set aside and reported (src/atomic.ts), never saved over.
      this.cache = clean(await readData<unknown>(this.file, { scratch: '', snippets: [], bridgeSeen: [] }));
      return this.cache;
    })().finally(() => { this.loading = null; });
    return this.loading;
  }

  /** On the disk first, then in memory: a save that failed is never shown as saved. */
  private async write(n: Notes): Promise<Notes> {
    const next = clean(n);
    await writeAtomic(this.file, JSON.stringify(next, null, 1));
    this.cache = next;
    return next;
  }

  /** Runs after every change asked for before, so each one looks at what the last one saved. */
  private inOrder<T>(job: () => Promise<T>): Promise<T> {
    const run = this.turn.then(job);
    this.turn = run.catch(() => undefined);
    return run;
  }

  /** Works out a change from what is saved now and saves it. `saved`: the notes afterwards (as they were, when refused). */
  change(how: (n: Notes) => Change): Promise<{ result: Change; saved: Notes }> {
    return this.inOrder(async () => {
      const now = await this.get();
      const result = how(now);
      return { result, saved: result.ok ? await this.write(result.notes) : now };
    });
  }

  save(n: Notes): Promise<Notes> {
    return this.inOrder(() => this.write(n));
  }
}
