// Get by torrent (Models page): a model fetched by the qBittorrent app on this PC (src/torrent.ts), then checked file by
// file against Pirate Face's SHA-256. A chat model goes into the models folder and is written down as downloaded
// (data/model-sources.json, via: 'torrent'), so it shows as a Hugging Face download does. A picture, helper or video
// model's files (TOMLIN's own list, registry/) each go exactly where TOMLIN looks for them (models/image, helpers, video),
// renamed in qBittorrent, so the model shows as on this PC. This PC only: a linked PC does not get them yet.
import { statSync } from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { images } from './panes.ts';
import { registry as videoRegistry } from './videomodels.ts';
import type { Registry, RegistryModel } from '../registry.ts';
import { HOME, type Routes, chatModels, json } from './core.ts';
import { keepSource } from './hf.ts';
import { writeAtomic } from '../atomic.ts';
import { plainFault } from '../plainfault.ts';
import { SPARE, freeOn } from '../modelhome.ts';
import * as T from '../torrent.ts';

/** One torrent TOMLIN added: which model, where its files are, and how far it is. */
export interface TorrentItem {
  hash: string; repo: string; rev: string; name: string; dir: string;
  /** dest: where a picture or video model's file must end up; index: its number in qBittorrent, once known. */
  files: (T.PfFile & { dest?: string; index?: number })[];
  /** A picture, helper or video model's id (TOMLIN's list); none for a chat model. */
  model?: string;
  /** Failed the SHA-256 check and its file could not be moved aside: the models list still leaves it out (src/torrentdirs.ts). */
  unusable?: true;
  state: 'adding' | 'downloading' | 'checking' | 'done' | 'failed'; error: string; added: string;
}
interface Saved { tracker: string; list: TorrentItem[] }

const FILE = join(HOME.data, 'torrents.json');
let saved: Saved | null = null;
async function load(): Promise<Saved> {
  if (saved) return saved;
  try {
    const j = JSON.parse(await readFile(FILE, 'utf8'));
    // A check cut off by TOMLIN stopping is done again. One cut off while being added had its files never chosen: it fails,
    // with what to do (nothing else would move it on).
    const list: TorrentItem[] = Array.isArray(j?.list) ? j.list : [];
    const cut = list.some(x => x.state === 'adding');
    saved = {
      tracker: T.cleanTracker(j?.tracker),
      list: list.map(x =>
        x.state === 'checking' ? { ...x, state: 'downloading' as const }
        : x.state === 'adding' ? { ...x, state: 'failed' as const, error: 'TOMLIN stopped while this torrent was being added, so its files were never chosen. If it is in qBittorrent, remove it there, then get it again.' }
        : x),
    };
    if (cut) void save();
  } catch {
    saved = { tracker: '', list: [] };
  }
  return saved;
}
const save = () => writeAtomic(FILE, JSON.stringify(saved, null, 2)).catch(e => console.error(`The torrents list was not saved: ${(e as Error).message}`));
function set(hash: string, change: Partial<TorrentItem>): void {
  if (!saved) return;
  saved.list = saved.list.map(x => (x.hash === hash ? { ...x, ...change } : x));
  void save();
}

/** Pirate Face's entries, read once per half hour each, only when a person asks. */
const looked = new Map<string, { at: number; got: Promise<T.PfEntry | null> }>();
function look(repo: string): Promise<T.PfEntry | null> {
  const hit = looked.get(repo);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.got;
  const got = T.pfLook(repo);
  looked.set(repo, { at: Date.now(), got });
  got.catch(() => looked.delete(repo));
  return got;
}

/**
 * After the magnet is added: waits for its file list, keeps only the chosen size, checks the room, starts it. Any fault
 * takes the torrent out of qBittorrent (its files are left), so it never fetches every file of the torrent.
 */
async function choose(x: TorrentItem, tracker: string): Promise<void> {
  try {
    let files: T.QbFile[] = [];
    for (let i = 0; i < 120 && !files.length; i++) {
      files = await T.qbFiles(x.hash).catch(() => []);
      if (!files.length) await new Promise(ok => setTimeout(ok, 1000));
    }
    if (!files.length) throw new Error('qBittorrent did not get the torrent\'s file list within two minutes (no one sharing it yet?). The torrent was taken out of qBittorrent: try again later.');
    const { want, skip } = T.splitFiles(files, x.files);
    if (want.length !== x.files.length) throw new Error('The torrent\'s files do not match Pirate Face\'s list for that size.');
    const bytes = want.reduce((n, f) => n + f.size, 0);
    const free = await freeOn(x.dir);
    if (bytes + SPARE > free) {
      throw new Error(`Not enough free disk space: ${x.name} needs ${(bytes / 1e9).toFixed(1)} GB and the drive has ${(free / 1e9).toFixed(1)} GB free. The torrent was taken out of qBittorrent.`);
    }
    // Each wanted file's number in qBittorrent, so it is found again after a rename; a picture or video model's file is
    // moved to the top of the save folder under the name TOMLIN looks for (split_files/vae/x.safetensors -> x.safetensors).
    const files2 = x.files.map(pf => ({ ...pf, index: want.find(q => T.splitFiles([q], [pf]).want.length)!.index }));
    for (const pf of files2) {
      const q = want.find(w => w.index === pf.index)!;
      if (pf.dest && q.name !== basename(pf.dest)) await T.qbRename(x.hash, q.name, basename(pf.dest));
    }
    await T.qbChoose(x.hash, want, skip, tracker);
    set(x.hash, { state: 'downloading', files: files2 });
  } catch (e) {
    await fetch(`${T.QB}/api/v2/torrents/delete`, { method: 'POST', body: new URLSearchParams({ hashes: x.hash, deleteFiles: 'false' }), signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    set(x.hash, { state: 'failed', error: plainFault(e) });
  }
}

/** Checks a whole torrent's files against Pirate Face's SHA-256, one torrent at a time; a match is written down as downloaded. */
let checking = false;
async function check(x: TorrentItem, t: T.QbTorrent): Promise<void> {
  if (checking) return;
  checking = true;
  set(x.hash, { state: 'checking' });
  try {
    const files = await T.qbFiles(x.hash);
    for (const pf of x.files) {
      const f = pf.index != null ? files.find(q => q.index === pf.index) : files.find(q => T.splitFiles([q], [pf]).want.length);
      if (!f) throw new Error(`${pf.path} is not in the torrent.`);
      const path = join(t.save_path, ...f.name.replace(/\.!qB$/i, '').split('/'));
      const got = await T.sha256File(path);
      if (got !== pf.sha256) {
        // Moved aside, so the models list never finds it; if it cannot be (held open), the list leaves it out all the same.
        const aside = await rename(path, `${path}.failed`).then(() => true, () => false);
        if (!aside) set(x.hash, { unusable: true });
        throw new Error(`${pf.path.split('/').pop()} does not match Pirate Face's SHA-256${aside ? ` (renamed to ${basename(path)}.failed)` : ''}. Delete it in qBittorrent and get it again.`);
      }
    }
    // A chat model is written down as downloaded; a picture or video model is on this PC once its files are there (by size).
    if (!x.model) await keepSource(x.name, { repo: x.repo, rev: x.rev, bytes: t.size, at: new Date().toISOString(), via: 'torrent', files: x.files.map(f => ({ path: f.path, sha256: f.sha256 })) });
    // Saved before the models list is walked again: it leaves out a torrent's files until the list on disk says done.
    set(x.hash, { state: 'done', error: '' });
    await save();
    if (!x.model) chatModels.forget();
    // A picture or video model's files are seen whole at once (their sizes are otherwise kept a while).
    else {
      images.registry.forget();
      videoRegistry.forget();
    }
  } catch (e) {
    set(x.hash, { state: 'failed', error: plainFault(e) });
  } finally {
    checking = false;
  }
}

/** The list with qBittorrent's progress; a torrent that has become whole is checked (by a page asking, or by sweep). */
async function lines() {
  const s = await load();
  const qb = await T.qbStatus();
  const open = s.list.filter(x => x.state === 'downloading' || x.state === 'checking');
  const info = qb.state === 'ok' ? await T.qbInfo(open.map(x => x.hash)).catch(() => []) : [];
  for (const x of open) {
    const t = info.find(i => i.hash === x.hash);
    if (x.state === 'downloading' && t && T.qbWhole(t)) void check(x, t);
  }
  return {
    qb: { ...qb, words: T.qbWords(qb.state) },
    tracker: !!s.tracker,
    list: s.list.map(x => {
      const t = info.find(i => i.hash === x.hash);
      return { hash: x.hash, repo: x.repo, name: x.name, model: x.model ?? '', state: x.state, error: x.error, progress: t?.progress ?? (x.state === 'done' ? 1 : 0), bytes: t?.size ?? 0, speed: t?.dlspeed ?? 0, seeds: t?.num_seeds ?? 0, qbState: t?.state ?? '' };
    }),
  };
}

/** Checks finished torrents with no page open: every 30 s while one is being fetched (asks only the local qBittorrent). */
async function sweep(): Promise<void> {
  const s = await load();
  if (s.list.some(x => x.state === 'downloading')) await lines();
}
setTimeout(() => void sweep().catch(() => undefined), 3000).unref();
setInterval(() => void sweep().catch(() => undefined), 30_000).unref();

// ---- Picture, helper and video models (TOMLIN's list): each file is matched to a Pirate Face torrent by repo, path and SHA-256 ----

/** A model in TOMLIN's picture or video list, with the list it is in. */
function regModel(id: string): { reg: Registry; m: RegistryModel } | null {
  for (const reg of [images.registry, videoRegistry]) {
    const m = reg.get(id);
    if (m) return { reg, m };
  }
  return null;
}
const whole = (path: string, bytes: number) => {
  try {
    return statSync(path).size === bytes;
  } catch {
    return false;
  }
};
type RegGroup = { e: T.PfEntry; dir: string; files: (T.PfFile & { dest: string; bytes: number })[] };
/** The files a model still needs that Pirate Face has (same path, same SHA-256), one torrent per repo; and the ones it has not. */
async function regPlan(reg: Registry, m: RegistryModel): Promise<{ missing: number; groups: RegGroup[]; not: string[] }> {
  const missing = m.files.filter(f => !whole(reg.filePath(m, f), f.bytes));
  const not: string[] = missing.filter(f => !f.repo || !f.path).map(f => reg.fileName(f));
  const groups: RegGroup[] = [];
  const repos = [...new Set(missing.flatMap(f => (f.repo && f.path ? [f.repo] : [])))];
  for (const [i, repo] of repos.entries()) {
    // Pirate Face is asked one repo at a time, a second apart (its terms: do not disrupt it).
    if (i) await new Promise(ok => setTimeout(ok, 1000));
    const fs = missing.filter(f => f.repo === repo);
    const e = await look(repo).catch(() => null);
    if (!e) {
      not.push(...fs.map(f => reg.fileName(f)));
      continue;
    }
    const files: RegGroup['files'] = [];
    for (const f of fs) {
      const pf = e.files.find(p => p.path === f.path && p.sha256 === f.sha256.toLowerCase());
      if (pf) files.push({ ...pf, dest: reg.ownPath(m, f), bytes: f.bytes });
      else not.push(reg.fileName(f));
    }
    // One torrent goes into one folder: files of one repo bound for two folders (a LoRA beside its model) are not offered.
    const dirs = [...new Set(files.map(f => dirname(f.dest)))];
    if (dirs.length > 1) not.push(...files.map(f => basename(f.dest)));
    else if (files.length) groups.push({ e, dir: dirs[0], files });
  }
  return { missing: missing.length, groups, not };
}

// ---- Search: one ask of Pirate Face per search (its own search, grouped by family), never one per row ----

const searched = new Map<string, { at: number; got: Promise<unknown> }>();
async function pfSearch(q: string): Promise<unknown> {
  const hit = searched.get(q);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.got;
  const got = (async () => {
    let r: Response;
    try {
      r = await fetch(`https://pirateface.co/api/models/lineage/search?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new Error('Pirate Face could not be reached. Check the internet connection, then search again.');
    }
    if (!r.ok) throw new Error(`Pirate Face answered ${r.status}. Try again later.`);
    return r.json();
  })();
  for (const [k, v] of searched) if (Date.now() - v.at >= 10 * 60_000) searched.delete(k);
  searched.set(q, { at: Date.now(), got });
  got.catch(() => searched.delete(q));
  return got;
}

export const torrentsGet: Routes = {
  '/api/torrents': async ({ res }) => json(res, 200, await lines()),
};

export const torrentsPost: Routes = {
  '/api/torrents/look': async ({ res, b }) => {
    // {repo}: Pirate Face's entry for it: seeds, and its sizes by name (as Hugging Face's are named).
    try {
      const e = await look(String(b.repo ?? ''));
      if (!e) return json(res, 200, { listed: false });
      return json(res, 200, { listed: true, seeders: e.seeders, leechers: e.leechers, rev: e.rev, models: T.pfModels(e.files).map(m => m.name) });
    } catch (e) {
      return json(res, 502, { error: (e as Error).message });
    }
  },
  '/api/torrents/tracker': async ({ res, b }) => {
    // {url}: the person's own seeding tracker from Pirate Face (so seeding counts for them); '' clears it.
    const s = await load();
    const url = T.cleanTracker(b.url);
    if (String(b.url ?? '').trim() && !url) return json(res, 400, { error: 'That is not a Pirate Face seeding tracker. Copy it from Pirate Face (it ends in /announce).' });
    s.tracker = url;
    await save();
    return json(res, 200, { tracker: !!url });
  },
  '/api/torrents/get': async ({ res, b }) => {
    // {repo, name}: adds that size's torrent to qBittorrent, into the models folder; only its files download.
    const repo = String(b.repo ?? '');
    const name = String(b.name ?? '');
    const s = await load();
    const qb = await T.qbStatus();
    if (qb.state !== 'ok') return json(res, 409, { error: T.qbWords(qb.state) });
    try {
      const e = await look(repo);
      if (!e) return json(res, 404, { error: 'Pirate Face has no torrent for that model.' });
      const m = T.pfModels(e.files).find(x => x.name === name);
      if (!m) return json(res, 404, { error: `Pirate Face's torrent has no ${name}.` });
      // A torrent here is kept by qBittorrent's own id (S1-43: a hybrid torrent's is not Pirate Face's hash), so it is
      // looked for by that id too.
      const inQb = await T.qbIdOf(e.hash).catch(() => null);
      if (s.list.some(x => (x.hash === e.hash || (!!inQb && x.hash === inQb)) && x.state !== 'failed' && x.state !== 'done')) return json(res, 409, { error: 'That torrent is being fetched already. One size at a time: wait for it to finish.' });
      if (inQb) return json(res, 409, { error: 'That torrent is in qBittorrent already. Choose its files there, or remove it there and try again.' });
      // Recommended setting, turned on by TOMLIN: unfinished files end in .!qB.
      await T.qbRecommend().catch(() => undefined);
      const dir = join(chatModels.own, repo.split('/')[1].replace(/-GGUF$/i, ''));
      // Kept by qBittorrent's own id (a hybrid torrent's is not Pirate Face's v1 hash).
      const id = await T.qbAdd(e.magnet, dir, e.hash);
      const x: TorrentItem = { hash: id, repo, rev: e.rev, name, dir, files: m.files, state: 'adding', error: '', added: new Date().toISOString() };
      s.list = [...s.list.filter(y => y.hash !== id), x];
      await save();
      void choose(x, s.tracker);
      return json(res, 200, await lines());
    } catch (e) {
      return json(res, 502, { error: plainFault(e) });
    }
  },
  '/api/torrents/search': async ({ res, b }) => {
    // {q, terms}: the models on Pirate Face matching the words that have a torrent, with their seeds (one ask per search).
    const q = String(b.q ?? '').trim().slice(0, 100);
    if (!q) return json(res, 400, { error: 'Type a model name, then press Search.' });
    const terms = (Array.isArray(b.terms) ? b.terms : []).map(String);
    try {
      return json(res, 200, { found: T.pfFound(await pfSearch(q.toLowerCase()), terms) });
    } catch (e) {
      return json(res, 502, { error: plainFault(e) });
    }
  },
  '/api/torrents/model-look': async ({ res, b }) => {
    // {id}: a picture, helper or video model: how many of its missing files Pirate Face has, the seeds, and the rest.
    const r = regModel(String(b.id ?? ''));
    if (!r) return json(res, 404, { error: 'That model is not in TOMLIN\'s list.' });
    try {
      const p = await regPlan(r.reg, r.m);
      const files = p.groups.flatMap(g => g.files);
      return json(res, 200, { missing: p.missing, found: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), seeds: p.groups.map(g => ({ repo: g.e.repo, seeders: g.e.seeders })), not: p.not });
    } catch (e) {
      return json(res, 502, { error: plainFault(e) });
    }
  },
  '/api/torrents/model-get': async ({ res, b }) => {
    // {id}: adds one torrent per repo, each with only this model's files, each file going where TOMLIN looks for it.
    const r = regModel(String(b.id ?? ''));
    if (!r) return json(res, 404, { error: 'That model is not in TOMLIN\'s list.' });
    const qb = await T.qbStatus();
    if (qb.state !== 'ok') return json(res, 409, { error: T.qbWords(qb.state) });
    const s = await load();
    try {
      const p = await regPlan(r.reg, r.m);
      if (!p.missing) return json(res, 409, { error: `${r.m.name} is on this PC already.` });
      if (p.not.length) return json(res, 409, { error: `Pirate Face has no torrent for ${p.not.join(', ')}. Use Download instead (it downloads from Hugging Face).` });
      if (s.list.some(x => x.model === r.m.id && ['adding', 'downloading', 'checking'].includes(x.state))) return json(res, 409, { error: 'That model is being fetched already.' });
      for (const g of p.groups) if (await T.qbIdOf(g.e.hash).catch(() => null)) return json(res, 409, { error: `The torrent of ${g.e.repo} is in qBittorrent already (another model uses it). Remove it there, then try again.` });
      await T.qbRecommend().catch(() => undefined);
      for (const g of p.groups) {
        const id = await T.qbAdd(g.e.magnet, g.dir, g.e.hash);
        const x: TorrentItem = { hash: id, repo: g.e.repo, rev: g.e.rev, name: r.m.name, dir: g.dir, model: r.m.id, files: g.files.map(({ path, sha256, dest }) => ({ path, sha256, dest })), state: 'adding', error: '', added: new Date().toISOString() };
        s.list = [...s.list.filter(y => y.hash !== id), x];
        void choose(x, s.tracker);
      }
      await save();
      return json(res, 200, await lines());
    } catch (e) {
      return json(res, 502, { error: plainFault(e) });
    }
  },
  '/api/torrents/forget': async ({ res, b }) => {
    // {hash}: takes a finished or failed line off TOMLIN's list (qBittorrent and the files are left as they are).
    const s = await load();
    s.list = s.list.filter(x => x.hash !== String(b.hash ?? '') || x.state === 'downloading' || x.state === 'checking');
    await save();
    return json(res, 200, await lines());
  },
};
