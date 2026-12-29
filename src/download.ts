// Downloads that are checked before they are kept: a pinned model (pins.json), or a .gguf from a Hugging Face link,
// where Hugging Face's own SHA-256 for that exact revision is the check. A file is written as name.part, carries on
// from a partial file, and is renamed only when its size and SHA-256 match. A big file comes in several byte ranges at
// once when the server answers ranges (src/dlranges.ts), and over one connection when it does not.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { capsFromHf, repoDrafterFile, repoNoteFile, repoTemplateFile, repoVisionFile, type Caps } from './capabilities.ts';
import { RANGE_CONNS, RANGE_MIN, fetchRanges, planGot, rangesOf, readPlan, type RangeTune } from './dlranges.ts';
import { safeFilePath } from './dlqueue.ts';
import { log } from './log.ts';

export async function sha256(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

export interface Progress {
  got: number;
  bytes: number;
  checking: boolean;
}

// ---- Who writes a model file's .part now ----
// A download (here) and a copy from a linked PC (src/carry.ts) both write "<file>.part": two at once on one file (a
// file two picture models share, such as a VAE or TAESD) mixed their bytes, and the file failed its check or a piece
// was refused. Each says here which file it writes; the other waits for it or is refused.

const writers = new Map<string, { by: 'download' | 'copy'; at: number; done?: Promise<unknown> }>();
const keyOf = (file: string) => resolve(file).toLowerCase();
/** How long a copy's last piece holds its file for: a copy that stopped sending lets it go after this. */
export const COPY_HOLD_MS = 120_000;

/** What writes `file` now: 'download' (fetchChecked), 'copy' (a piece from a linked PC in the last COPY_HOLD_MS), or null. */
export function writerOf(file: string, now = Date.now()): 'download' | 'copy' | null {
  const w = writers.get(keyOf(file));
  if (!w) return null;
  if (w.by === 'copy' && now - w.at >= COPY_HOLD_MS) return null;
  return w.by;
}

/** A piece from a linked PC was written to `file` (src/carry.ts): a download of it waits until the copy is done. */
export function copyWrote(file: string): void {
  writers.set(keyOf(file), { by: 'copy', at: Date.now() });
}
/** That copy is whole (or was dropped): the file is free again. */
export function copyDone(file: string): void {
  const k = keyOf(file);
  if (writers.get(k)?.by === 'copy') writers.delete(k);
}

/**
 * Downloads `url` to `dest` (via dest.part), checks size and hash, then keeps it. A download of the same file already
 * running (another model shares it) is waited for, and its file used: one file is downloaded once. A copy from a linked
 * PC writing it now refuses the download, in words. `tune` sets how a big file is fetched in ranges (tests make it small).
 */
export async function fetchChecked(url: string, dest: string, bytes: number, hash: string, onProgress?: (p: Progress) => void, signal?: AbortSignal, tune?: RangeTune): Promise<'kept' | 'already'> {
  const key = keyOf(dest);
  for (;;) {
    const w = writers.get(key);
    if (!w || (w.by === 'copy' && Date.now() - w.at >= COPY_HOLD_MS)) break;
    if (w.by === 'copy') throw new Error(`A linked PC is sending ${basename(dest)} to this PC now. Download again once that copy has finished (or stop it).`);
    onProgress?.({ got: 0, bytes, checking: false });
    await w.done?.catch(() => undefined);
    if (signal?.aborted) throw signal.reason ?? new Error('Stopped.');
  }
  const done = fetchOnce(url, dest, bytes, hash, onProgress, signal, tune);
  const mine = { by: 'download' as const, at: Date.now(), done };
  writers.set(key, mine);
  try {
    return await done;
  } catch (e) {
    // Every failed download is said in the log with its cause (2 Dec 2026): fetch says only "terminated" or "fetch
    // failed", and its cause (the other side closed, a TLS fault, a timeout) is what tells one from another.
    if (!signal?.aborted) {
      const cause = (e as { cause?: { code?: unknown; message?: unknown } })?.cause;
      log.warn('download', `${basename(dest)} failed: ${(e as Error)?.message ?? String(e)}${cause ? ` (cause: ${String(cause.code ?? 'no code')}, ${String(cause.message ?? '')})` : ''}`);
    }
    throw e;
  } finally {
    if (writers.get(key) === mine) writers.delete(key);
  }
}

/**
 * A file of the download's name is already where it would go and is not it: another model with the same file name
 * ('other', any size but this one), or this file damaged ('damaged': the same size, the wrong bytes). Never written
 * over: the downloads list keeps the facts so Fix now can show both and let the person choose (src/server/hf.ts).
 */
export class FileClash extends Error {
  readonly kind: 'other' | 'damaged';
  readonly dest: string;
  readonly have: number;
  readonly want: number;
  constructor(kind: 'other' | 'damaged', dest: string, have: number, want: number, message: string) {
    super(message);
    this.name = 'FileClash';
    this.kind = kind;
    this.dest = dest;
    this.have = have;
    this.want = want;
  }
}

const BAD_HASH = 'The downloaded file did not match its SHA-256 check, so it was deleted. Try again; if it fails again, the file on the server has changed.';

async function fetchOnce(url: string, dest: string, bytes: number, hash: string, onProgress?: (p: Progress) => void, signal?: AbortSignal, tune?: RangeTune): Promise<'kept' | 'already'> {
  if ((await stat(dest).catch(() => null))?.size === bytes && (await sha256(dest)) === hash) return 'already';
  // Another model with the same file name (a different repo, or another size of it): never written over. The same size
  // with the wrong bytes is this file, damaged (a faulty RAM stick flips bits in a file as it is written): said as such.
  const there = await stat(dest).catch(() => null);
  if (there?.size === bytes) throw new FileClash('damaged', dest, there.size, bytes, `${basename(dest)} is already on this PC, but it is damaged: its bytes do not match the SHA-256 Hugging Face gives for it. Press Fix now to delete it and download it again.`);
  if (there) throw new FileClash('other', dest, there.size, bytes, `A different model file named ${basename(dest)} is already on this PC. Press Fix now to see both and choose.`);
  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  const side = rangesOf(dest);
  const sizeNow = () => stat(part).then(s => s.size, () => 0);
  // A .part written in ranges has gaps: its notes say what it holds, not its size. Notes that are not of this file and
  // this .part are dropped, and the .part is read as one written from its start.
  // Notes of another file (another SHA-256 or size: the same file name from another repo): the .part beside them is
  // that file's start, never this one's, so it goes too (read as this file's first bytes, the whole check failed at the end).
  const notesOf = await readFile(side, 'utf8').then(t => JSON.parse(t) as { bytes?: unknown; sha256?: unknown } | null).catch(() => null);
  if (notesOf && typeof notesOf === 'object' && (notesOf.sha256 !== hash || notesOf.bytes !== bytes)) await rm(part, { force: true });
  let plan = await readPlan(dest, bytes, hash);
  if (!plan) await rm(side, { force: true });
  let have = plan ? planGot(plan) : await sizeNow();
  // Downloaded whole last time but not yet checked (it stopped before the last step): checked now, not fetched again.
  if (have === bytes) {
    onProgress?.({ got: have, bytes, checking: true });
    if ((await sha256(part)) === hash) {
      await rename(part, dest);
      await rm(side, { force: true });
      return 'kept';
    }
  }
  if (have >= bytes) {
    await rm(part, { force: true });
    await rm(side, { force: true });
    plan = null;
    have = 0;
  }
  // A big file comes in ranges, several at once. A download begun in ranges is finished in ranges whatever its size:
  // only they can fill its gaps.
  if (plan || (bytes >= (tune?.min ?? RANGE_MIN) && (tune?.conns ?? RANGE_CONNS) > 1)) {
    const how = await fetchRanges({ url, dest, bytes, hash, have, plan, signal, stallMs: STALL_MS, tune, onGot: got => onProgress?.({ got, bytes, checking: false }) });
    if (how === 'whole') {
      // The whole file is checked as one, read back from the disk, just as one that came over one connection is.
      onProgress?.({ got: bytes, bytes, checking: true });
      if ((await sha256(part)) !== hash) {
        await rm(part, { force: true });
        await rm(side, { force: true });
        throw new Error(BAD_HASH);
      }
      await rename(part, dest);
      await rm(side, { force: true });
      return 'kept';
    }
    // The server does not answer ranges: one connection carries on from the unbroken start the .part was cut back to.
    have = await sizeNow();
  }
  // A server that stops sending (a connection left open with nothing on it) ends the download with a fault after a
  // while with no byte, so the downloads list is never held for ever; the .part stays, and Download again carries on.
  const stall = new AbortController();
  const stalled = new Error(`The server stopped sending for ${Math.round(STALL_MS / 1000)} seconds, so the download was stopped. Press Download again to carry on from where it stopped.`);
  let timer: NodeJS.Timeout | undefined;
  const awake = (on = true) => {
    clearTimeout(timer);
    if (!on) return;
    timer = setTimeout(() => stall.abort(stalled), STALL_MS);
    timer.unref?.();
  };
  const both = signal ? AbortSignal.any([signal, stall.signal]) : stall.signal;
  try {
    awake();
    return await fetchPart(url, dest, part, have, bytes, hash, both, awake, onProgress, () => stall.signal.aborted ? stalled : null);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a download waits with no byte from the server before it ends with a fault. */
export const STALL_MS = 60_000;

async function fetchPart(url: string, dest: string, part: string, have: number, bytes: number, hash: string, signal: AbortSignal, awake: (on?: boolean) => void, onProgress: ((p: Progress) => void) | undefined, stallFault: () => Error | null): Promise<'kept'> {
  let res: Response;
  try {
    res = await fetch(url, { headers: have ? { range: `bytes=${have}-` } : {}, redirect: 'follow', signal });
    // 416: the server cannot go on from where the part stopped (the file changed): the part goes, and it starts again.
    if (res.status === 416 && have) {
      await rm(part, { force: true });
      have = 0;
      awake();
      res = await fetch(url, { redirect: 'follow', signal });
    }
  } catch (e) {
    throw stallFault() ?? e;
  }
  if (!res.ok || !res.body) throw new Error(`The download could not start: the server answered ${res.status}. Try again later.`);
  if (have && res.status !== 206) have = 0; // the server ignored the range: start again
  // A part answer that does not start where the part file ends (Content-Range "bytes <start>-...") would be written in
  // the wrong place: it is not used, and the file starts again.
  if (have && res.status === 206) {
    const start = /^bytes\s+(\d+)-/i.exec(res.headers.get('content-range') ?? '')?.[1];
    if (start !== undefined && Number(start) !== have) {
      await res.body.cancel().catch(() => undefined);
      await rm(part, { force: true });
      have = 0;
      awake();
      try {
        res = await fetch(url, { redirect: 'follow', signal });
      } catch (e) {
        throw stallFault() ?? e;
      }
      if (!res.ok || !res.body) throw new Error(`The download could not start: the server answered ${res.status}. Try again later.`);
    }
  }
  let got = have;
  onProgress?.({ got, bytes, checking: false });
  // A server that sends more than the file's listed size is cut off there: nothing past that size is written.
  const tooBig = new Error('The server sent more than the file\'s listed size, so the download was stopped and deleted. Try again later.');
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      if (got + chunk.length > bytes) return done(tooBig);
      got += chunk.length;
      awake();
      onProgress?.({ got, bytes, checking: false });
      done(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(res.body as never), counter, createWriteStream(part, { flags: have ? 'a' : 'w' }), { signal });
  } catch (e) {
    if (e === tooBig) await rm(part, { force: true });
    throw stallFault() ?? e;
  }
  awake(false);
  // The server ended the file early with no fault (a dropped connection can look like a whole answer): what came is
  // kept, never hashed and thrown away, and Download again carries on from there.
  // But an answer that came whole at its own stated length and is still short (a web page sent instead of the file) is
  // not the file: it goes, as one that fails its check does.
  const said = Number(res.headers.get('content-length') ?? NaN);
  const page = /^\s*text\/html/i.test(res.headers.get('content-type') ?? '');
  if (got < bytes && (page || (Number.isFinite(said) && got === have + said))) {
    await rm(part, { force: true });
    throw new Error('The downloaded file did not match its SHA-256 check (the server sent something else, shorter than the file), so it was deleted. Try again later.');
  }
  if (got < bytes) throw new Error(`The server stopped sending ${basename(dest)} part way (${got} of ${bytes} bytes). Press Download again to carry on from where it stopped.`);
  // Every byte is in: the check that follows reads the disk, not the server, so it is not timed.
  onProgress?.({ got, bytes, checking: true });
  const actual = await sha256(part);
  if (actual !== hash) {
    await rm(part, { force: true });
    throw new Error(BAD_HASH);
  }
  await rename(part, dest);
  return 'kept';
}

// ---- Hugging Face links ----

export interface HfFile {
  /** Path inside the repo. */
  path: string;
  bytes: number;
  sha256: string;
}

export interface HfModel {
  /** Shown name: the file name, without parts. */
  name: string;
  /** All its files (more than one when the model comes in parts), in order. */
  files: HfFile[];
  bytes: number;
  /** Its vision add-on in the repo (an mmproj beside it, src/capabilities.ts repoVisionFile), downloaded with it; not in `bytes`. */
  vision?: HfFile;
  /** Its MTP drafter in the repo (src/capabilities.ts repoDrafterFile): a small guesser run beside it for faster answers. Not in `bytes`. */
  drafter?: HfFile;
  /**
   * The repo's chat template for it (a .jinja file, src/capabilities.ts repoTemplateFile), downloaded with it. A small
   * file Hugging Face keeps in git, not large-file storage: `oid` is git's own hash of it, as Hugging Face lists it.
   */
  template?: GitFile;
  /** The repo's licence and README for it (src/capabilities.ts repoNoteFile), kept beside it: the terms it comes under. */
  licence?: GitFile;
  readme?: GitFile;
}

/** A small file Hugging Face keeps in git, not large-file storage: `oid` is git's own hash of it, as it lists it. */
export interface GitFile { path: string; bytes: number; oid: string }

/** The most a small file that comes with a model may be: a chat template, a licence or a README (each a few KB to tens of KB). */
export const TEMPLATE_MOST = 512 * 1024;

/** git's own hash of a file's bytes ("blob <size>\0" then the bytes, SHA-1), as Hugging Face lists a small file's oid. */
export const gitBlobHash = (b: Buffer): string => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');

export interface HfLookup {
  repo: string;
  rev: string;
  licence: string;
  models: HfModel[];
  /** Parameters (from the GGUF header Hugging Face reads), when it says. */
  params: number | null;
  /** False when its header has no chat template and its task is not chat (a video or music model): not a chat model. */
  chat: boolean;
  /** Reads pictures / has a place for tools, from its task, its files and its chat template (src/capabilities.ts). */
  caps: Caps;
}

/** A repo's info as a chat model: false only when Hugging Face read its GGUF header, found no chat template, and its task is not a chat one. */
export function chatMeta(meta: { gguf?: { total?: unknown; architecture?: unknown; chat_template?: unknown }; pipeline_tag?: unknown }): boolean {
  return !meta.gguf || !!meta.gguf.chat_template || CHAT_TAGS.has(String(meta.pipeline_tag ?? ''));
}

/** owner/repo, and a file path when the link points at one. Only huggingface.co links are taken. */
export function parseHfLink(link: string): { repo: string; rev: string; path: string } | null {
  let u: URL;
  try {
    u = new URL(link.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !/^(www\.)?huggingface\.co$/i.test(u.hostname)) return null;
  let parts: string[];
  try {
    parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    // A broken %-escape ("...GGUF%"): not a link it can use.
    return null;
  }
  if (parts.length < 2 || ['api', 'datasets', 'spaces', 'docs', 'models'].includes(parts[0])) return null;
  const repo = `${parts[0]}/${parts[1]}`;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  if ((parts[2] === 'blob' || parts[2] === 'resolve' || parts[2] === 'tree') && parts[3]) {
    return { repo, rev: parts[3], path: parts.slice(4).join('/') };
  }
  return { repo, rev: 'main', path: '' };
}

const SPLIT = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;

/** Groups .gguf files into models: parts of one model together, add-ons left out (vision: mmproj; the small draft heads some repos carry for faster answers: mtp-...). */
export function groupGguf(files: HfFile[]): HfModel[] {
  const models = new Map<string, HfModel>();
  for (const f of files) {
    const base = f.path.split('/').pop()!;
    if (!/\.gguf$/i.test(base) || /mmproj/i.test(base) || /^mtp[-_]/i.test(base)) continue;
    const split = SPLIT.exec(f.path);
    const key = split ? split[1] : f.path;
    const m = models.get(key) ?? { name: (split ? split[1] : f.path.replace(/\.gguf$/i, '')).split('/').pop()!, files: [], bytes: 0 };
    m.files.push(f);
    m.bytes += f.bytes;
    models.set(key, m);
  }
  for (const m of models.values()) m.files.sort((a, b) => a.path.localeCompare(b.path));
  // Sizes kept in folders of their own under one file name (Q8_0/model.gguf, Q4_K_M/model.gguf): each named with its
  // folder, so Download gets the one picked, not the first of that name.
  const count = new Map<string, number>();
  for (const m of models.values()) count.set(m.name, (count.get(m.name) ?? 0) + 1);
  for (const m of models.values()) {
    if ((count.get(m.name) ?? 0) < 2) continue;
    const folder = m.files[0].path.split('/').slice(0, -1).join('/');
    m.name = `${m.name} (${folder || 'top folder'})`;
  }
  return [...models.values()].sort((a, b) => a.bytes - b.bytes);
}

/**
 * Asks Hugging Face, with its faults in words: no connection (Node's own "fetch failed") and a time limit run out each
 * say that Hugging Face could not be reached and what to do.
 */
export async function hfFetch(url: string, signal?: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { signal: signal ?? AbortSignal.timeout(15_000) });
  } catch (e) {
    // Stopped on purpose (the asker's own signal): passed on as it is.
    if (signal?.aborted) throw e;
    if ((e as Error)?.name === 'TimeoutError') throw new Error('Hugging Face took too long to answer. Check this PC\'s internet connection, then try again.');
    throw new Error('Hugging Face could not be reached. Check that this PC is connected to the internet (and that nothing blocks huggingface.co), then try again.');
  }
}

/**
 * Hugging Face's answer read as JSON. A web page in its place (a network that wants a sign-in first, a proxy) or a broken
 * answer is said in words, never as the JavaScript fault it would be.
 */
export async function hfJson(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    throw new Error('Hugging Face sent an answer TOMLIN could not read (a web page, not the list it asked for). If this network asks you to sign in first (hotel or office Wi-Fi), sign in, then try again; otherwise try again later.');
  }
}

/** Whether a fault is hfFetch's own "not reached" or "took too long" (no internet, DNS, refused, the site down), not an answer from Hugging Face. */
export const hfUnreached = (error: unknown): boolean => /^Hugging Face (could not be reached|took too long)/.test((error as Error)?.message ?? '');

/** What a Hugging Face link offers: its .gguf models at one fixed revision, each file with Hugging Face's SHA-256. */
export async function lookUpHf(link: string): Promise<HfLookup> {
  const at = parseHfLink(link);
  if (!at) throw new Error('That is not a Hugging Face model link. Paste a link that starts https://huggingface.co/ followed by the model\'s owner and name.');
  const info = await hfFetch(`https://huggingface.co/api/models/${at.repo}/revision/${encodeURIComponent(at.rev)}`);
  if (info.status === 401 || info.status === 404) throw new Error(`Hugging Face has no public model ${at.repo}. Check the link.`);
  if (!info.ok) throw new Error(`Hugging Face answered ${info.status}. Try again later.`);
  const meta = (await hfJson(info) ?? {}) as { sha: string; gated?: unknown; cardData?: { license?: string }; gguf?: { total?: number; chat_template?: unknown }; pipeline_tag?: unknown; siblings?: { rfilename?: unknown }[] };
  if (meta.gated) throw new Error('This model needs a Hugging Face account and an accepted licence to download. Download it with LM Studio or the website, then use Search this PC.');
  const dir = at.path && !/\.gguf$/i.test(at.path) ? at.path : at.path.split('/').slice(0, -1).join('/');
  // Every folder, not only the top one: bigger models keep each size in a folder of its own (Q4_K_M/...-00001-of-00003.gguf).
  const entries = await hfTree(at.repo, meta.sha, dir);
  // A name Windows would read as another folder or a drive ("..\\x.gguf") is never offered: it could be written anywhere.
  const files = entries.filter(e => e.type === 'file' && e.lfs && safeFilePath(String(e.path ?? ''))).map(e => ({ path: e.path, bytes: e.lfs!.size, sha256: e.lfs!.oid }));
  let models = groupGguf(files);
  if (/\.gguf$/i.test(at.path)) {
    const want = SPLIT.exec(at.path)?.[1] ?? at.path;
    models = models.filter(m => (SPLIT.exec(m.files[0].path)?.[1] ?? m.files[0].path) === want);
  }
  if (!models.length) throw new Error('No .gguf model files at that link. Chat models here are GGUF files: look for a repo whose name ends in -GGUF.');
  const params = paramsOf(at.repo, Number(meta.gguf?.total) > 0 ? Number(meta.gguf!.total) : null);
  if (!/\.gguf$/i.test(at.path)) models = wholeModels(models, params);
  // Each model's vision add-on, when the repo has one for it: without it the model cannot look at pictures here.
  // And its chat template, when the repo keeps one beside it (the maker's fix for the one inside the model file), and
  // the repo's licence and README: small files kept in git, each listed with git's own hash.
  const small = entries.filter(e => e.type === 'file' && !e.lfs && safeFilePath(String(e.path ?? '')) && e.size > 0 && e.size <= TEMPLATE_MOST && /^[0-9a-f]{40}$/i.test(String(e.oid ?? '')));
  const git = (p: string | null): GitFile | undefined => {
    const e = p ? small.find(x => x.path === p) : undefined;
    return e ? { path: e.path, bytes: e.size, oid: String(e.oid).toLowerCase() } : undefined;
  };
  const smallPaths = small.map(e => e.path);
  models = models.map(m => {
    const v = repoVisionFile(m.files[0].path, files.map(f => f.path));
    const file = v ? files.find(f => f.path === v) : undefined;
    const template = git(repoTemplateFile(m.files[0].path, smallPaths.filter(p => /\.jinja$/i.test(p))));
    const licence = git(repoNoteFile(m.files[0].path, smallPaths, 'licence'));
    const readme = git(repoNoteFile(m.files[0].path, smallPaths, 'readme'));
    const d = repoDrafterFile(m.files[0].path, files.map(f => f.path));
    const drafter = d ? files.find(f => f.path === d) : undefined;
    return { ...m, ...(file ? { vision: file } : {}), ...(drafter ? { drafter } : {}), ...(template ? { template } : {}), ...(licence ? { licence } : {}), ...(readme ? { readme } : {}) };
  });
  return { repo: at.repo, rev: meta.sha, licence: meta.cardData?.license ?? 'not stated', models, params, chat: chatMeta(meta), caps: capsFromHf({ pipeline_tag: meta.pipeline_tag, files: (meta.siblings ?? []).map(s => String(s?.rfilename ?? '')), chat_template: meta.gguf?.chat_template }) };
}

type TreeEntry = { type: string; path: string; size: number; oid?: string; lfs?: { oid: string; size: number } };
/** A repo's files at one revision, every folder down (Hugging Face pages a long list: its Link header names the next page). */
/** Pages of a repo's file list read at most (Hugging Face gives 1,000 files a page). */
const TREE_PAGES = 50;
async function hfTree(repo: string, rev: string, dir: string): Promise<TreeEntry[]> {
  let url: string | null = `https://huggingface.co/api/models/${repo}/tree/${rev}${dir ? `/${dir.split('/').map(encodeURIComponent).join('/')}` : ''}?recursive=true`;
  const all: TreeEntry[] = [];
  for (let page = 0; url && page < TREE_PAGES; page++) {
    const r: Response = await hfFetch(url);
    if (!r.ok) throw new Error(`Hugging Face answered ${r.status} for the file list. Try again later.`);
    const lot = await hfJson(r);
    if (!Array.isArray(lot)) throw new Error('Hugging Face sent a file list TOMLIN could not read. Try again later.');
    all.push(...(lot as TreeEntry[]));
    url = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get('link') ?? '')?.[1] ?? null;
  }
  // Never cut off without a word: a split model offered with the parts seen so far downloads, says done, and cannot load.
  if (url) throw new Error(`That repo holds more files than TOMLIN reads (over ${TREE_PAGES} pages). Paste the link to the model's own folder or file instead.`);
  return all;
}

/** Every file Hugging Face keeps in large-file storage at one revision of a repo, with its SHA-256 (one ask, paged). */
export async function hfHashes(repo: string, rev: string): Promise<{ path: string; sha256: string }[]> {
  return (await hfTree(repo, rev, '')).filter(e => e.type === 'file' && e.lfs).map(e => ({ path: e.path, sha256: e.lfs!.oid }));
}

/**
 * The sizes that are a whole model: a file under half a bit a parameter, or one named as a draft (mtp, FastMTP,
 * draft, dflash, eagle) or an importance matrix (imatrix) with far fewer bits than the model has parameters (under 1.2 a parameter: antirez/deepseek-v4's 3.5 GB MTP
 * file of a 284B model, unsloth's imatrix_unsloth.gguf) is left out. A whole model with MTP or IMATRIX in its name is
 * kept by its size. Parameters not known, or nothing left: every one is kept.
 */
export function wholeModels(models: HfModel[], params: number | null): HfModel[] {
  if (!params) return models;
  const bits = (m: HfModel) => (m.bytes * 8) / params;
  const whole = models.filter(m => bits(m) >= 0.5 && (!/mtp|draft|dflash|eagle|imatrix/i.test(m.name) || bits(m) >= 1.2));
  return whole.length ? whole : models;
}

/** A repo's parameters: the GGUF header's, unless it says far fewer than the name (a small draft or vision file read first). */
export function paramsOf(repo: string, total: number | null): number | null {
  const named = paramsFromName(repo.split('/')[1] ?? '');
  return named && (!total || total < named / 2) ? named : total || null;
}

/** The size most people pick: Q4_K_M when there is one, else the smallest file of at least 4 bits, else the biggest. */
export function usualModel(models: HfModel[]): HfModel | null {
  if (!models.length) return null;
  return models.find(m => /q4_k_m/i.test(m.name))
    ?? models.find(m => /(?:^|[-_.])(?:i?q4|q5|q6|q8)/i.test(m.name))
    ?? models[models.length - 1];
}

/** Parameters from a repo or file name ("Qwen3.5-9B", "35B-A3B", "0.8B", "270M"), for when Hugging Face does not say. */
export function paramsFromName(name: string): number | null {
  const m = /(?:^|[^\w.])(\d+(?:\.\d+)?)\s*([BM])(?![a-z])/i.exec(name.replace(/[-_]A\d+(?:\.\d+)?B/i, ''));
  if (!m) return null;
  const n = Number(m[1]) * (m[2].toUpperCase() === 'B' ? 1e9 : 1e6);
  return n > 0 ? n : null;
}

export interface HfFound { repo: string; downloads: number; likes: number; gated: boolean; params: number | null; caps: Caps }

const CHAT_TAGS = new Set(['text-generation', 'image-text-to-text', 'conversational', 'text2text-generation']);

/**
 * Hugging Face's list answer -> the repos worth showing: GGUF, not private, most downloaded first. When the answer
 * carries the file list and the GGUF header (asked with expand), a repo with no model file of its own (only a vision
 * add-on, or nothing at all) and one that is not a chat model (pictures, speech, search vectors: no chat template and
 * no chat task) are left out: they cannot be used in a chat.
 */
export function hfFound(list: unknown): HfFound[] {
  if (!Array.isArray(list)) return [];
  const fileName = (s: unknown) => String((s as { rfilename?: unknown } | null)?.rfilename ?? '');
  return list.flatMap(x => {
    const r = x as Record<string, unknown>;
    const repo = String(r.id ?? r.modelId ?? '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || r.private === true) return [];
    if (Array.isArray(r.siblings) && !r.siblings.some(s => /\.gguf$/i.test(fileName(s)) && !/mmproj/i.test(fileName(s)))) return [];
    const g = r.gguf as { total?: unknown; chat_template?: unknown } | undefined;
    if (g && !g.chat_template && !CHAT_TAGS.has(String(r.pipeline_tag ?? ''))) return [];
    const params = paramsOf(repo, Number(g?.total) || null);
    const caps = capsFromHf({ pipeline_tag: r.pipeline_tag, files: Array.isArray(r.siblings) ? r.siblings.map(fileName) : [], chat_template: g?.chat_template });
    return [{ repo, downloads: Number(r.downloads) || 0, likes: Number(r.likes) || 0, gated: !!r.gated && r.gated !== 'false', params, caps }];
  }).sort((a, b) => b.downloads - a.downloads);
}

/** 9 -> "9B" for Hugging Face's parameter filter (it takes 0.5B, 9B, 120B). */
const hfB = (n: number) => `${Math.round(n * 100) / 100}B`;

/**
 * One lot of GGUF models on Hugging Face, most downloaded first, cut to the chat ones: those whose name matches `q`
 * ("all": every one), and, given `minB`/`maxB` (billions of parameters), only that size. The words may be left out
 * when a size is given. Hugging Face pages by a cursor, not a page number: `cursor` is the `next` of the lot before
 * (null for the first), and `next` is null on the last lot. `limit` is the lot's size (40, or a share of it).
 */
export async function searchHf(q: string, size: { minB?: number | null; maxB?: number | null } = {}, cursor: string | null = null, limit = 40, signal?: AbortSignal): Promise<{ found: HfFound[]; next: string | null }> {
  const every = /^all$/i.test(q.trim());
  const words = every ? '' : q.replace(/[^\w .+-]/g, ' ').trim().slice(0, 80);
  const minB = Number(size.minB) > 0 ? Number(size.minB) : null;
  const maxB = Number(size.maxB) > 0 ? Number(size.maxB) : null;
  if (!every && words.length < 2 && !minB && !maxB) return { found: [], next: null };
  const range = [minB ? `min:${hfB(minB)}` : '', maxB ? `max:${hfB(maxB)}` : ''].filter(Boolean).join(',');
  const expand = ['gguf', 'siblings', 'downloads', 'likes', 'gated', 'pipeline_tag', 'private'].map(e => `expand[]=${e}`).join('&');
  const url = `https://huggingface.co/api/models?${words.length >= 2 ? `search=${encodeURIComponent(words)}&` : ''}filter=gguf${range ? `&num_parameters=${range}` : ''}&sort=downloads&direction=-1&limit=${Math.max(1, Math.min(100, Math.round(limit)))}&${expand}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
  const r = await hfFetch(url, signal);
  if (!r.ok) throw new Error(`Hugging Face did not answer the search (${r.status}). Try again in a minute.`);
  return { found: hfFound(await hfJson(r)), next: nextCursor(r.headers.get('link')) };
}

/**
 * A page cursor sent back by the page: one place per search (null = from the top, false = that search has no more).
 * Anything else starts every search from the top.
 */
export function cursorPlaces(cursor: unknown, searches: number): (string | null | false)[] {
  const place = (c: unknown) => c === null || c === false || (typeof c === 'string' && /^[\w+/=-]{1,2000}$/.test(c));
  return Array.isArray(cursor) && cursor.length === searches && cursor.every(place) ? cursor : Array.from({ length: searches }, () => null);
}

/** The cursor in Hugging Face's Link header (`<…&cursor=…>; rel="next"`), or null on the last lot. */
export function nextCursor(link: string | null): string | null {
  const at = /[?&]cursor=([^&>]+)[^>]*>;\s*rel="next"/.exec(link ?? '');
  return at ? decodeURIComponent(at[1]) : null;
}

export function hfUrl(repo: string, rev: string, path: string): string {
  return `https://huggingface.co/${repo}/resolve/${rev}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
