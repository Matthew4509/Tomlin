// Chats: every conversation is its own file, data/chats/<id>.json (the lines), listed in data/chats/index.json (who it
// is with, its title, when it was started and last used). A chat is with one person: the manager, one hire
// ("staff:<id>"); that never changes, so one person's answers are never read by another. Pictures drawn while a chat is open carry its id in the gallery (src/gallery.ts), so each chat keeps its own.
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DamagedFile, readHeld, removeAtomic, setAside } from './atomic.ts';
import type { ChatLine, Store } from './store.ts';
import { chatFolder } from './folders.ts';

export interface ChatInfo {
  id: string;
  /** 'manager', 'staff:<id>', or 'node:<paired PC id>:<hire id>' (a hire who lives on a paired PC). */
  who: string;
  title: string;
  created: string;
  updated: string;
  messages: number;
  /** Set when he gave it a name himself: the first message no longer renames it. */
  named?: boolean;
  /** Its first message's first 100 characters, on one line (All chats shows it on hover); '' when it has none. */
  preview?: string;
  /** The handoff this chat started from (written by the model at the end of the chat named in `from`). */
  opening?: string;
  from?: string;
  /** How full the chat was at its last answer, in percent of what the model can read (src/memory.ts fill). */
  fill?: number;
  /** The "getting large" bar was answered at this fill (75, or 90 after a second Ignore; 100 once handed off). */
  askedLarge?: number;
  /** Think was chosen in this chat's box (the model works an answer out first); Quick when not set. */
  think?: boolean;
  /** Web was switched on in this chat's box: the model may search the web and read pages (src/webtools.ts). */
  web?: boolean;
  /** Max was switched on in this chat's box: for a model that fits this PC alone, linked PCs lend to raise its tokens a second (src/maxmode.ts). */
  max?: boolean;
  /** Allow for this thread was pressed: the model may use the file tools here without asking (src/filetools.ts). */
  files?: boolean;
  /** Web set to Auto for this thread on the permission card: the web tools are used here without asking (src/permits.ts). */
  webOk?: boolean;
  /** Pinned in the left panel: it stays under Projects, above the recent chats, until unpinned. */
  pinned?: boolean;
  /** The project (its job id) this chat's work belongs to; none = Default, the chats by date. */
  project?: string;
  /** Its own folder in the workspace while it is in Default, "chats/2026-10-07-1530" (src/folders.ts), named once. */
  folder?: string;
  /** Started by Lets go! on Home: its first answer is also saved into the project folder as a file, then this is cleared. */
  saveAnswer?: boolean;
  /** Its "Short, mid and long memory" tick is off (src/layers.ts): it works as a chat under 16K does. */
  layersOff?: boolean;
  /** Its "Sum up what a fold lets go" tick is on: at each fold the model sums up the messages that leave (src/layers.ts). Off unless ticked. */
  foldSums?: boolean;
  /** Its last answer was built in layers: no "getting large" bar (the oldest messages stop being sent at a fold, and the log keeps what matters). */
  layered?: boolean;
  /** The prompt read speed of its last answer on a linked PC (tokens a second), for the size of its latest messages. */
  readSpeed?: number;
}

// Not "New chat": that is the button that starts one, and a chat called it read like the button in its own menu.
export const NEW_TITLE = 'Untitled chat';
/** The name an unnamed chat had before 2.1.20: read as unnamed, so its first message still names it. */
export const OLD_NEW_TITLE = 'New chat';
const INDEX = 'chats/index.json';
const ID = /^[a-f0-9]{12}$/;

/** The first `n` characters of `s`, never ending in half of an emoji (a lone first half of a pair is dropped). */
export const cutText = (s: string, n: number): string => s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');

/** A chat's title from its first message: one line, about 48 characters, cut at a word. */
export function titleFrom(text: string): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (!one) return NEW_TITLE;
  if (one.length <= 48) return one;
  const cut = cutText(one, 48);
  const at = cut.lastIndexOf(' ');
  return `${(at > 24 ? cut.slice(0, at) : cut).replace(/[\s,.;:!?-]+$/, '')}…`;
}

/** The chat's facts after its lines changed: count, last used, and the title from the first message he typed. */
export function describe(info: ChatInfo, lines: ChatLine[], now = new Date().toISOString()): ChatInfo {
  const first = lines.find(l => l.role === 'user' && !l.refused);
  const title = info.named || info.title !== NEW_TITLE || !first ? info.title : titleFrom(first.content);
  return { ...info, title, preview: previewOf(lines), messages: lines.length, updated: lines.length !== info.messages ? now : info.updated };
}

/** A chat's first message (not a refused one), its first 100 characters on one line: '' when there is none. */
export const PREVIEW_CHARS = 100;
export function previewOf(lines: ChatLine[]): string {
  const first = lines.find(l => l.role === 'user' && !l.refused);
  return first ? cutText(String(first.content ?? '').replace(/\s+/g, ' ').trim(), PREVIEW_CHARS) : '';
}

/** A name given to a chat (a subject), as kept: one line, at most 80 characters. */
export function cleanTitle(title: unknown): string {
  return cutText(String(title ?? '').replace(/\s+/g, ' ').trim(), 80);
}

/**
 * Where "Create new subject" lands with this person: their chat already called that (in any case) opens; else the chat
 * on the asking window's screen (openId) takes the name when it is theirs and still empty and unnamed; else null, and
 * a new chat is made.
 */
export function subjectFor(list: ChatInfo[], who: string, title: string, openId: string, project = ''): { chat: ChatInfo; existed: boolean } | null {
  // A subject belongs to its project: "blog photos" with the artist for one project is not the one for another.
  const same = list.find(c => c.who === who && c.title.toLowerCase() === title.toLowerCase() && (c.project ?? '') === project);
  if (same) return { chat: same, existed: true };
  const empty = list.find(c => c.id === openId && c.who === who && !c.messages && !c.named && c.title === NEW_TITLE);
  return empty ? { chat: empty, existed: false } : null;
}

/** Which kind of person a "who" setting is: the chat is with them. */
export function whoKind(who: string): string {
  return who.startsWith('staff:') || who.startsWith('node:') ? who : 'manager';
}

/**
 * The chat a send, Stop or other chat action names: {chatId} for a chat that exists, or {chatId: '', who} for a new
 * chat with that person (made by its first message). A body that names no chat is refused: the server's "chat open now"
 * is whichever window opened one last, so a message sent without its own chat could land in someone else's.
 */
export function namedChat(b: Record<string, unknown>, newAllowed = true): { id: string } | { who: string } | { error: string } {
  if (typeof b.chatId !== 'string' || b.chatId.length > 80) return { error: 'This names no chat, so nothing was done (the page may be from an older TOMLIN). Reload the page, then try again.' };
  if (b.chatId) return { id: b.chatId };
  if (!newAllowed) return { error: 'This chat has no messages yet, so there is nothing to do this to.' };
  if (typeof b.who !== 'string' || !b.who || b.who.length > 80) return { error: 'This names no chat and nobody to start one with. Pick who the chat is with, then send again.' };
  return { who: whoKind(b.who) };
}

/**
 * A chat named in an address (?chat=<id>, or ?chat=&who=<person> for a chat with no messages yet, and &plain= for how
 * the host talks), as namedChat reads a body. An address with no ?chat names nothing, and is refused there.
 */
export function chatQuery(q: URLSearchParams): Record<string, unknown> {
  const get = (k: string) => q.get(k) ?? undefined;
  return { chatId: get('chat'), who: get('who'), plain: get('plain') };
}

/** The old one-file-per-person chats (before chats existed), turned into one chat each. Only files with lines move. */
export function oldChats(files: string[]): Array<{ file: string; who: string }> {
  return files.flatMap(f => {
    if (f === 'chat.json') return [{ file: f, who: 'manager' }];
    const m = /^chat-staff-([a-z0-9-]{1,40})\.json$/.exec(f);
    return m ? [{ file: f, who: `staff:${m[1]}` }] : [];
  });
}

/** One entry of "Recent chats" in the left panel: a chat in no project, or a project with all its chats. */
export type RecentEntry =
  | { kind: 'chat'; id: string; at: string; pinned: boolean }
  | { kind: 'project'; project: string; at: string; pinned: boolean; newest: string; chats: string[] };

/**
 * "Recent chats" as one list: a project is one entry (its newest chat shown; its chats pinned first, then newest
 * first) and a chat in no project (or in one no longer known) is its own; entries by latest use, pinned ones on top. So
 * many projects never bury a recent chat in no project: each takes one place, as a chat does.
 */
export function recentEntries(list: Array<Pick<ChatInfo, 'id' | 'updated' | 'project' | 'pinned'>>, known: (project: string) => boolean, pinnedProjects: string[]): RecentEntry[] {
  const groups = new Map<string, typeof list>();
  const out: RecentEntry[] = [];
  for (const c of list) {
    if (c.project && known(c.project)) groups.set(c.project, [...(groups.get(c.project) ?? []), c]);
    else out.push({ kind: 'chat', id: c.id, at: c.updated, pinned: !!c.pinned });
  }
  for (const [project, cs] of groups) {
    const byTime = [...cs].sort((a, b) => b.updated.localeCompare(a.updated));
    out.push({ kind: 'project', project, at: byTime[0].updated, pinned: pinnedProjects.includes(project), newest: byTime[0].id, chats: [...byTime.filter(c => c.pinned), ...byTime.filter(c => !c.pinned)].map(c => c.id) });
  }
  return out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.at.localeCompare(a.at));
}

const PINNED_PROJECTS = 'chats/pinned-projects.json';
/** The folders of chats deleted since: their files stay on the disk, so no new chat is given one of them. */
const USED_FOLDERS = 'chats/used-folders.json';
const PROJECT_ID = /^[A-Za-z0-9][\w.-]{0,99}$/;

/**
 * What can still be read of a damaged chats list, by chat id: who it is with, its title, when it was started, its
 * project and whether it was named, each only where its whole value is still there (a list cut short loses the rest).
 */
export function salvage(text: string): Map<string, { who?: string; title?: string; created?: string; project?: string; named?: boolean }> {
  const out = new Map<string, { who?: string; title?: string; created?: string; project?: string; named?: boolean }>();
  const starts = [...text.matchAll(/"id"\s*:\s*"([a-f0-9]{12})"/g)];
  for (const [i, m] of starts.entries()) {
    // The entry's fields are those after its id, up to the next id (the list is written id first).
    const part = text.slice(m.index!, starts[i + 1]?.index ?? text.length);
    const str = (k: string): string | undefined => {
      const v = new RegExp(`"${k}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(part)?.[1];
      if (!v) return undefined;
      try {
        const s = JSON.parse(v) as unknown;
        return typeof s === 'string' ? s : undefined;
      } catch {
        return undefined;
      }
    };
    const who = str('who');
    const project = str('project');
    out.set(m[1], {
      ...(who && /^(manager|partner|staff:[a-z0-9-]{1,40}|node:[\w.:-]{1,80})$/.test(who) ? { who } : {}),
      ...(str('title') ? { title: cleanTitle(str('title')) || undefined } : {}),
      ...(str('created') && !Number.isNaN(Date.parse(str('created')!)) ? { created: str('created') } : {}),
      ...(project && PROJECT_ID.test(project) ? { project } : {}),
      ...(/"named"\s*:\s*true/.test(part) ? { named: true } : {}),
    });
  }
  return out;
}

/** Chats left in the list by the private chat (taken out of the app) are never listed or opened; their files stay as they are. */
const shown = (c: ChatInfo) => c.who !== 'partner';

export class Chats {
  private cache: ChatInfo[] | null = null;
  private store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  file(id: string): string {
    if (!ID.test(id)) throw new Error('Not a chat.');
    return `chats/${id}.json`;
  }

  /** The list being read: two asks at once share one read (each with its own copy, the second's change undid the first's). */
  private reading: Promise<ChatInfo[]> | null = null;

  private async index(): Promise<ChatInfo[]> {
    if (this.cache) return this.cache;
    this.reading ??= this.readIndex().then(list => {
      // An entry missing its title or times (or with ones that are not words) is kept, with them filled in, so sorting
      // and naming never stop on it.
      const words = (v: unknown, or: string) => (typeof v === 'string' ? v : or);
      this.cache ??= list.filter(c => c && ID.test(c.id) && typeof c.who === 'string')
        .map(c => ({ ...c, title: !c.named && c.title === OLD_NEW_TITLE ? NEW_TITLE : words(c.title, NEW_TITLE), created: words(c.created, ''), updated: words(c.updated, words(c.created, '')) }));
      return this.cache;
    }).finally(() => {
      this.reading = null;
    });
    return this.reading;
  }

  /**
   * The list as the file holds it. A list that is damaged (cut short by a power cut) or not a list at all is set aside,
   * never saved over, and the list is made again from the chats' own files, with who each was with and its name read
   * from what is left of the damaged list (see `rebuilt`), and saved.
   */
  private async readIndex(): Promise<ChatInfo[]> {
    const file = join(this.store.dir, INDEX);
    let got: unknown;
    try {
      got = await this.store.readJson<unknown>(INDEX, [], { leave: true });
    } catch (e) {
      if (!(e instanceof DamagedFile)) throw e;
      got = undefined;
    }
    if (Array.isArray(got)) return got as ChatInfo[];
    const text = (await readHeld(file).catch(() => null)) ?? '';
    await setAside(file);
    const list = await this.rebuilt(text);
    await this.store.writeJson(INDEX, list);
    return list;
  }

  /**
   * The list made again from the chats' files (data/chats/<id>.json): each with its count, preview, times and the title
   * its first message gives it. Who each chat was with, its name and project are read from `damaged` (what was left of
   * the list) where they are still there; a chat whose person cannot be read is put with the host, so it is still listed.
   */
  private async rebuilt(damaged: string): Promise<ChatInfo[]> {
    const known = salvage(damaged);
    const names = await readdir(join(this.store.dir, 'chats')).catch(() => [] as string[]);
    const ids = new Set([...names.map(n => /^([a-f0-9]{12})\.json$/.exec(n)?.[1]).filter((x): x is string => !!x), ...known.keys()]);
    const out: ChatInfo[] = [];
    for (const id of ids) {
      const k = known.get(id) ?? {};
      const lines = names.includes(`${id}.json`) ? await this.store.chat(this.file(id)).catch(() => [] as ChatLine[]) : [];
      const good = Array.isArray(lines) ? lines : [];
      const first = good.find(l => typeof l?.at === 'string')?.at;
      const last = [...good].reverse().find(l => typeof l?.at === 'string')?.at;
      const created = k.created ?? first ?? new Date().toISOString();
      const base: ChatInfo = { id, who: k.who ?? 'manager', title: k.title ?? NEW_TITLE, created, updated: created, messages: 0, ...(k.named ? { named: true } : {}), ...(k.project ? { project: k.project } : {}) };
      out.push(describe(base, good, last ?? created));
    }
    return out;
  }

  // A save that fails (a full disk) leaves the list in memory changed and the file not: the list is read from the file
  // again, so a refused rename or new chat never shows as done (and comes undone at the next start).
  private async write(): Promise<void> {
    // A save that failed a moment ago let the list go: a change made to it meanwhile is not saved, and never as an empty
    // list over the file (which still holds every chat).
    if (!this.cache) throw new Error('The list of chats could not be saved just now. Try again.');
    try {
      await this.store.writeJson(INDEX, this.cache);
    } catch (e) {
      this.cache = null;
      throw e;
    }
  }

  /** Newest first (by when it was last used). */
  async list(): Promise<ChatInfo[]> {
    return (await this.index()).filter(shown).sort((a, b) => b.updated.localeCompare(a.updated) || b.created.localeCompare(a.created));
  }

  async get(id: unknown): Promise<ChatInfo | null> {
    return typeof id === 'string' ? (await this.index()).find(c => c.id === id && shown(c)) ?? null : null;
  }

  /** `id`: one the caller made (a fresh one by default), so it knows the chat even when the list could not be written. */
  async create(who: string, at = new Date().toISOString(), id = randomBytes(6).toString('hex')): Promise<ChatInfo> {
    const c: ChatInfo = { id, who, title: NEW_TITLE, created: at, updated: at, messages: 0 };
    this.store.chatMade(this.file(id));
    (await this.index()).push(c);
    await this.write();
    return c;
  }

  /** The chat with this person used most recently, if any. */
  async latestFor(who: string): Promise<ChatInfo | null> {
    return (await this.list()).find(c => c.who === who) ?? null;
  }

  async lines(id: string): Promise<ChatLine[]> {
    return this.store.chat(this.file(id));
  }

  /**
   * Chats saved before previews were kept get theirs from their file, once each (All chats asks for every chat's).
   * Nothing else about them changes.
   */
  async fillPreviews(): Promise<void> {
    const list = await this.index();
    let changed = false;
    for (const c of list) {
      if (c.preview !== undefined || !c.messages) continue;
      c.preview = previewOf(await this.store.chat(this.file(c.id)).catch(() => [] as ChatLine[]));
      changed = true;
    }
    if (changed) await this.write();
  }

  /** Called whenever a chat file is written: keeps the list's title, count and time right. */
  async saved(file: string, lines: ChatLine[]): Promise<void> {
    const id = /^chats\/([a-f0-9]{12})\.json$/.exec(file)?.[1];
    const list = await this.index();
    const i = list.findIndex(c => c.id === id);
    if (i < 0) return;
    list[i] = describe(list[i], lines);
    await this.write();
  }

  /** Changes a chat's own facts (fill, the handoff answer); the title and count are kept by saved(). */
  async mark(id: string, patch: Partial<Pick<ChatInfo, 'fill' | 'askedLarge' | 'think' | 'web' | 'max' | 'files' | 'webOk' | 'pinned' | 'saveAnswer' | 'layersOff' | 'foldSums' | 'layered' | 'readSpeed'>>): Promise<ChatInfo | null> {
    const c = (await this.index()).find(x => x.id === id);
    if (!c) return null;
    Object.assign(c, patch);
    await this.write();
    return c;
  }

  /** The projects pinned to the top of "Recent chats", in the order pinned. */
  async pinnedProjects(): Promise<string[]> {
    const got = await this.store.readJson<unknown>(PINNED_PROJECTS, []);
    return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string' && PROJECT_ID.test(x)) : [];
  }

  async pinProject(project: string, on: boolean): Promise<string[]> {
    if (!PROJECT_ID.test(project)) throw new Error('Not a project.');
    let out: string[] = [];
    await this.store.updateJson<unknown>(PINNED_PROJECTS, [], raw => {
      const now = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && PROJECT_ID.test(x) && x !== project) : [];
      out = on ? [...now, project] : now;
      return out;
    });
    return out;
  }

  /** A new chat with the same person that carries on from `from`, with the handoff it ends with as its opening note. */
  async carryOn(from: ChatInfo, opening: string, at = new Date().toISOString()): Promise<ChatInfo> {
    const c = await this.create(from.who, at);
    const base = from.title.replace(/ \(carried on(?: \d+)?\)$/, '');
    const n = (await this.index()).filter(x => x.title.startsWith(`${base} (carried on`)).length;
    // It stays where the old chat was: in its project (Save and picture hand-ins go there), with its Think and Web, and
    // its "Sum up what a fold lets go" tick (without it the fold summaries copied with the log are never sent, D1).
    Object.assign(c, { title: `${base} (carried on${n ? ` ${n + 1}` : ''})`, named: true, opening, from: from.id, ...(from.project ? { project: from.project } : {}), ...(from.think ? { think: true } : {}), ...(from.web ? { web: true } : {}), ...(from.max ? { max: true } : {}), ...(from.foldSums ? { foldSums: true } : {}) });
    await this.write();
    return c;
  }

  /**
   * A picture asked for in an artist's chat (drawn in the pictures pane, not written as a line): the chat moves to the
   * top of the list, and a chat still called "New chat" takes its name from the first thing asked.
   */
  async touch(id: string, asked: string, at = new Date().toISOString()): Promise<ChatInfo | null> {
    const c = (await this.index()).find(x => x.id === id);
    if (!c) return null;
    if (!c.named && c.title === NEW_TITLE) c.title = titleFrom(asked);
    c.updated = at;
    await this.write();
    return c;
  }

  async rename(id: string, title: string): Promise<ChatInfo | null> {
    const list = await this.index();
    const c = list.find(x => x.id === id);
    const clean = cleanTitle(title);
    if (!c || !clean) return null;
    Object.assign(c, { title: clean, named: true });
    await this.write();
    return c;
  }

  /** Puts a chat in a project (its job id), or back in Default (''). */
  /** The chat's own workspace folder (chats/<when it was started>), named the first time it is asked for, then kept. */
  async folderOf(id: string): Promise<string | null> {
    // Read first, then looked at and named with no wait in between (outside audit W-F01): two chats started in the same
    // minute asking at once get two folders, and one chat asked twice at once keeps the one it was given first.
    const used = await this.usedFolders();
    const list = await this.index();
    const c = list.find(x => x.id === id);
    if (!c) return null;
    if (!c.folder || !/^chats\/\d{4}-\d{2}-\d{2}-\d{4}(-\d+)?$/.test(c.folder)) {
      c.folder = chatFolder(c.created, [...list.map(x => x.folder ?? ''), ...used]);
      await this.write();
    }
    return c.folder;
  }

  private async usedFolders(): Promise<string[]> {
    const got = await this.store.readJson<unknown>(USED_FOLDERS, []);
    return Array.isArray(got) ? got.filter((x): x is string => typeof x === 'string') : [];
  }

  /** Saving the used folders one at a time, so two chats deleted at once both stay on it. */
  private keeping: Promise<void> = Promise.resolve();

  private keepFolder(folder: string): Promise<void> {
    const run = this.keeping.then(async () => {
      const used = await this.usedFolders();
      if (!used.includes(folder)) await this.store.writeJson(USED_FOLDERS, [...used, folder]);
    });
    this.keeping = run.catch(() => undefined);
    return run;
  }

  async setProject(id: string, project: string): Promise<ChatInfo | null> {
    const c = (await this.index()).find(x => x.id === id);
    if (!c) return null;
    if (project) c.project = project;
    else delete c.project;
    await this.write();
    return c;
  }

  async remove(id: string): Promise<boolean> {
    const was = (await this.index()).find(c => c.id === id);
    if (!was) return false;
    // Its folder is kept from new chats first: a failed save of that stops the delete, so the folder is never freed.
    const kept = was.folder;
    if (kept) await this.keepFolder(kept);
    const list = await this.index();
    const i = list.findIndex(c => c.id === id);
    if (i < 0) return false;
    const [gone] = list.splice(i, 1);
    await this.write();
    // Marked deleted once the list says so: an answer still running saves nothing, and a change with no mark (a
    // cleanup after a failed start) never writes the file back after it goes.
    this.store.chatEmptied(this.file(id), true);
    // A folder given to it while it was being deleted (folderOf at the same moment) is kept from new chats too.
    if (gone.folder && gone.folder !== kept) await this.keepFolder(gone.folder);
    // In the file's turn: a save of it still being written finishes first, then the file goes (it never comes back).
    await removeAtomic(join(this.store.dir, this.file(id)));
    return true;
  }

  /**
   * Once, the first time chats exist: each old per-person chat file with lines becomes one chat (its title from the
   * first message, its time from the last line). The old files are left where they were, untouched.
   */
  async moveOld(files: string[]): Promise<ChatInfo[]> {
    // A list that is there (even a damaged one, which index() sets aside and makes again) means this was done before.
    if ((await readHeld(join(this.store.dir, INDEX))) !== null) {
      await this.index();
      return [];
    }
    const made: ChatInfo[] = [];
    // The list gone while chats are still there (deleted by hand): they are listed again from their files.
    this.cache = await this.rebuilt('');
    for (const { file, who } of oldChats(files)) {
      const lines = await this.store.chat(file);
      if (!Array.isArray(lines) || !lines.length) continue;
      const c = await this.create(who, lines[0].at || new Date().toISOString());
      await this.store.writeJson(this.file(c.id), lines);
      const i = this.cache.findIndex(x => x.id === c.id);
      this.cache[i] = describe(c, lines, lines[lines.length - 1].at || c.created);
      made.push(this.cache[i]);
    }
    await this.write();
    return made;
  }
}
