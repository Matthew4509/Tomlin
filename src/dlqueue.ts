// The downloads list of one PC: chat models from Hugging Face lined up, downloaded one at a time, in the order added.
// Each PC keeps its own list (data/download-queue.json), so a linked PC handed 100 downloads works through them alone,
// with the PC that asked turned off; a restart carries on with the one that was running (a file carries on from its
// .part). A download goes into the models folder ('models') or onto one of the PC's Model store drives ('store', the
// Network page's drive jobs, src/drivejobs.ts). Pure: the list, its order and its words; src/server/hf.ts runs it.
// Tested in test/dlqueue.test.ts.

export type DlState = 'waiting' | 'running' | 'done' | 'failed' | 'stopped' | 'cancelled';
export type DlTo = 'models' | 'store';

/**
 * `as`: the file name it is kept under in the models folder, when not its own (a vision add-on, named for its model:
 * src/capabilities.ts visionSaveName). The Model store keeps the repo's own paths.
 */
export interface DlFile { path: string; bytes: number; sha256: string; as?: string }

/** A plain file name for `as` (a .gguf, a chat template .jinja, a licence .txt or a README .md): no folder, no drive, nothing Windows reads as another place. */
export const safeSaveName = (name: string): boolean => name.length <= 200 && /^[^\\/:*?"<>|\x00-\x1f]+\.(?:gguf|jinja|txt|md)$/i.test(name) && !/^\.+$/.test(name.replace(/\.(?:gguf|jinja|txt|md)$/i, ''));

export interface DlItem {
  id: string;
  repo: string;
  rev: string;
  /** The model's name (its file name without .gguf, as Hugging Face lists it). */
  name: string;
  bytes: number;
  files: DlFile[];
  to: DlTo;
  /** The Model store drive ("E:") for 'store'; '' for the models folder. */
  drive: string;
  /**
   * For 'models': another folder this PC keeps models in (a models folder: chat\ inside it), when the models folder's
   * drive had no room for it (src/autodrive.ts); unset: the models folder as it is when it runs.
   */
  home?: string;
  /** Why it went to `home`, in plain words (the drives and their free space). */
  placed?: string;
  state: DlState;
  got: number;
  error: string;
  added: string;
  ended?: string;
  /** Who added it: 'This PC', or the linked PC that asked. */
  by: string;
  /** It failed because a file of its name is already there and is not it (download.ts FileClash): what Fix now shows. */
  clash?: DlClash;
}

/** `path`: the download's own file (one of its files' paths); `have`: the size of the one there; `want`: this file's size. */
export interface DlClash { kind: 'other' | 'damaged'; path: string; have: number; want: number }

function cleanClash(v: unknown, files: DlFile[]): DlClash | null {
  const o = (v && typeof v === 'object' ? v : null) as Record<string, unknown> | null;
  if (!o) return null;
  const kind = o.kind === 'damaged' ? 'damaged' : o.kind === 'other' ? 'other' : null;
  const path = str(o.path, 500);
  if (!kind || !files.some(f => f.path === path)) return null;
  return { kind, path, have: num(o.have), want: num(o.want) };
}

/** Finished lines kept under the list (newest first), so he can see what came and went. */
export const KEEP_FINISHED = 20;
/** The Model store folder on a store drive, under the drive's TOMLIN folder (src/modelhome.ts DRIVE_PARENT). */
export const STORE_FOLDER = 'TOMLIN\\Model store';
/** Where the Model store was before 2.2.64, loose at the top of the drive: still used on a drive that has it and not the new one. */
export const OLD_STORE_FOLDER = 'TOMLIN Model store';

/**
 * The Model store folder on a drive: <drive>\TOMLIN\Model store, or the old <drive>\TOMLIN Model store when the drive has
 * that one and not the new one (a store filled before 2.2.64 keeps being used, and a download part way there goes on).
 */
export function storeRoot(drive: string, has: (path: string) => boolean): string {
  const now = `${drive}\\${STORE_FOLDER}`;
  const old = `${drive}\\${OLD_STORE_FOLDER}`;
  return !has(now) && has(old) ? old : now;
}

const STATES: DlState[] = ['waiting', 'running', 'done', 'failed', 'stopped', 'cancelled'];
const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/**
 * A file's path inside a model's folder, as Hugging Face gives it: "/" between folders, no drive, no climbing out, and no
 * "\\" or ":" (git allows them in a name; Windows reads them as a folder or a drive, so "..\\..\\x.gguf" would land
 * outside the folder).
 */
export function safeFilePath(path: string): boolean {
  return !!path && path.length <= 500 && !/^\/|[\\:\x00-\x1f]|(^|\/)\.{1,2}(\/|$)/.test(path);
}

function cleanFile(v: unknown): DlFile | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const path = str(o.path, 500);
  const sha256 = str(o.sha256, 64).toLowerCase();
  if (!safeFilePath(path) || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  // A save name that is not a plain file name is never kept: the file goes under its own name.
  const as = str(o.as, 200);
  return { path, bytes: num(o.bytes), sha256, ...(as && safeSaveName(as) ? { as } : {}) };
}

export function cleanItem(v: unknown): DlItem | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const files = Array.isArray(o.files) ? o.files.map(cleanFile) : [];
  if (!files.length || files.some(f => !f)) return null;
  const repo = str(o.repo, 200);
  const to: DlTo = o.to === 'store' ? 'store' : 'models';
  const drive = str(o.drive, 3).toUpperCase();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !str(o.name) || !str(o.id, 40)) return null;
  if (to === 'store' && !/^[A-Z]:$/.test(drive)) return null;
  const state = STATES.includes(o.state as DlState) ? (o.state as DlState) : 'waiting';
  // Another models folder: a whole path on a drive letter, never climbing out of it.
  const home = to === 'models' ? str(o.home, 400) : '';
  const homeOk = /^[A-Za-z]:\\/.test(home) && !/(^|[\\/])\.\.([\\/]|$)/.test(home);
  return {
    id: str(o.id, 40), repo, rev: str(o.rev, 80) || 'main', name: str(o.name), bytes: num(o.bytes), files: files as DlFile[],
    to, drive: to === 'store' ? drive : '', ...(homeOk ? { home, ...(str(o.placed, 600) ? { placed: str(o.placed, 600) } : {}) } : {}), state, got: num(o.got), error: str(o.error, 600), added: str(o.added, 40) || new Date(0).toISOString(),
    ...(str(o.ended, 40) ? { ended: str(o.ended, 40) } : {}), by: str(o.by, 80) || 'This PC',
    ...(state === 'failed' && cleanClash(o.clash, files as DlFile[]) ? { clash: cleanClash(o.clash, files as DlFile[])! } : {}),
  };
}

export const cleanList = (v: unknown): DlItem[] => (Array.isArray(v) ? v.map(cleanItem).filter((x): x is DlItem => !!x) : []);

/** Read at start: the one that was running when TOMLIN stopped is first in line again (its file carries on). */
export const afterRestart = (list: DlItem[]): DlItem[] => list.map(x => (x.state === 'running' ? { ...x, state: 'waiting' as const } : x));

const open = (x: DlItem) => x.state === 'waiting' || x.state === 'running';

/** The next to start: the first one waiting, none while one runs. */
export const nextUp = (list: DlItem[]): DlItem | undefined => (list.some(x => x.state === 'running') ? undefined : list.find(x => x.state === 'waiting'));

/** The same model to the same place, already in the list and not finished. */
export const sameOpen = (list: DlItem[], x: Pick<DlItem, 'repo' | 'name' | 'to' | 'drive'>): DlItem | undefined =>
  list.find(y => open(y) && y.repo === x.repo && y.name === x.name && y.to === x.to && y.drive === x.drive);

/** Its place in line: 0 running, 1 next, …; -1 when it is not in line. */
export function placeOf(list: DlItem[], id: string): number {
  const line = list.filter(open).sort((a, b) => (a.state === 'running' ? -1 : b.state === 'running' ? 1 : 0));
  return line.findIndex(x => x.id === id);
}

/** What the ones not yet finished will still write on a drive (by drive letter, "" for the models folder). */
export function stillToCome(list: DlItem[], to: DlTo, drive: string): number {
  return list.filter(x => open(x) && x.to === to && x.drive === drive).reduce((n, x) => n + Math.max(0, x.bytes - x.got), 0);
}

/** Every one not finished stays; finished ones are kept up to KEEP_FINISHED, newest first. */
export function trimmed(list: DlItem[]): DlItem[] {
  const done = list.filter(x => !open(x)).sort((a, b) => String(b.ended ?? '').localeCompare(String(a.ended ?? ''))).slice(0, KEEP_FINISHED);
  return list.filter(x => open(x) || done.includes(x));
}

/** Cancel: one waiting is taken out of line at once ('cancelled'); one running is stopped by its runner. */
export function cancelled(list: DlItem[], id: string, at: string): { list: DlItem[]; stopRunning: boolean; found: boolean } {
  const x = list.find(y => y.id === id);
  if (!x) return { list, stopRunning: false, found: false };
  if (x.state === 'running') return { list, stopRunning: true, found: true };
  if (x.state !== 'waiting') return { list, stopRunning: false, found: true };
  return { list: list.map(y => (y.id === id ? { ...y, state: 'cancelled' as const, ended: at } : y)), stopRunning: false, found: true };
}

/** Download again (a stopped, failed or cancelled one): back at the end of the line, carrying on from what it has. */
export function again(list: DlItem[], id: string): DlItem[] {
  const x = list.find(y => y.id === id);
  if (!x || open(x) || x.state === 'done') return list;
  return [...list.filter(y => y.id !== id), { ...x, state: 'waiting', error: '', ended: undefined }];
}

/**
 * Remove (a stopped, failed or cancelled one): the line goes, and its half-downloaded files with it. `files` are the
 * ones to delete: its own, less any that a line still waiting or running writes to the same place (Download pressed
 * again on the same model makes a new line that carries on from the same half file). `why` says why nothing was done.
 */
export function removed(list: DlItem[], id: string): { list: DlItem[]; files: DlFile[]; item?: DlItem; why?: 'gone' | 'open' | 'done' } {
  const x = list.find(y => y.id === id);
  if (!x) return { list, files: [], why: 'gone' };
  if (open(x)) return { list, files: [], why: 'open' };
  if (x.state === 'done') return { list, files: [], why: 'done' };
  const inUse = new Set(list.filter(y => open(y) && y.to === x.to && y.drive === x.drive && (y.home ?? '') === (x.home ?? '')).flatMap(y => y.files.map(f => f.path)));
  return { list: list.filter(y => y.id !== id), files: x.files.filter(f => !inUse.has(f.path)), item: x };
}

/** Takes the finished lines away. */
export const cleared = (list: DlItem[]): DlItem[] => list.filter(open);

/** How far one is, as the list says it: "56%", "pending", "done", "stopped", "cancelled", "failed". */
export function dlWords(x: Pick<DlItem, 'state' | 'got' | 'bytes'>): string {
  if (x.state === 'running') return x.bytes ? `${Math.min(99, Math.floor((x.got / x.bytes) * 100))}%` : 'starting';
  if (x.state === 'waiting') return 'pending';
  return x.state;
}

/** Where it goes, as the list says it: "models folder", "models folder D:\\TOMLIN\\models" or "Model store E:". */
export const whereWords = (x: Pick<DlItem, 'to' | 'drive'> & { home?: string }): string => (x.to === 'store' ? `Main model storage ${x.drive}` : x.home ? `models folder ${x.home}` : 'models folder');

/** One line as a linked PC sends it (no file list: the PC that shows it does not need it). */
export const lineOf = (x: DlItem) => ({ id: x.id, repo: x.repo, name: x.name, bytes: x.bytes, got: x.got, state: x.state, to: x.to, drive: x.drive, error: x.error, added: x.added, ended: x.ended ?? '', by: x.by, words: dlWords(x), where: whereWords(x), ...(x.placed ? { said: x.placed } : {}), ...(x.clash ? { clash: x.clash } : {}) });
export type DlLine = ReturnType<typeof lineOf>;

/** The list as shown: the one running, then the ones waiting in order, then the finished ones, newest first. */
export function shown(list: DlItem[]): DlLine[] {
  const run = list.filter(x => x.state === 'running');
  const wait = list.filter(x => x.state === 'waiting');
  const done = list.filter(x => !open(x)).sort((a, b) => String(b.ended ?? '').localeCompare(String(a.ended ?? '')));
  return [...run, ...wait, ...done].map(lineOf);
}
