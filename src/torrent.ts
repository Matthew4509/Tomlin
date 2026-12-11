// Chat models by torrent: Pirate Face's index (read only when a person asks, never per list row) and the qBittorrent
// app on this PC, through its Web UI. TOMLIN never runs a torrent itself, so the person can pause, stop or slow it in
// qBittorrent at any time. TOMLIN adds the magnet with the save folder and the one size chosen, and checks each file
// against Pirate Face's SHA-256 when it is whole.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { groupGguf } from './download.ts';

/** qBittorrent's Web UI on this PC (Tools > Options > Web UI). */
export const QB = (process.env.TOMLIN_QBITTORRENT || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const PF = 'https://pirateface.co';

export interface PfFile { path: string; sha256: string }
export interface PfEntry { repo: string; rev: string; seeders: number; leechers: number; magnet: string; hash: string; files: PfFile[] }

/** Pirate Face's answer for one repo, checked; null when it is not one TOMLIN can use. */
export function pfEntry(repo: string, j: unknown): PfEntry | null {
  const o = j as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.magnet !== 'string' || !o.magnet.startsWith('magnet:?')) return null;
  const hash = String(o.infohash ?? /urn:btih:([0-9a-f]{40})/i.exec(o.magnet)?.[1] ?? '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(hash)) return null;
  const files = (Array.isArray(o.files) ? o.files : [])
    .map(f => ({ path: String((f as PfFile)?.path ?? '').replace(/\\/g, '/'), sha256: String((f as PfFile)?.sha256 ?? '').toLowerCase() }))
    .filter(f => f.path && !f.path.split('/').includes('..') && /^[0-9a-f]{64}$/.test(f.sha256));
  return { repo, rev: String(o.revision ?? ''), seeders: Number(o.seeders) || 0, leechers: Number(o.leechers) || 0, magnet: o.magnet, hash, files };
}

/** A torrent's chat models, named as Hugging Face's are ("Qwen4-35B-A3B-UD-Q4_K_XL"): the parts of each together. */
export function pfModels(files: PfFile[]): { name: string; files: PfFile[] }[] {
  return groupGguf(files.map(f => ({ ...f, bytes: 0 }))).map(m => ({ name: m.name, files: m.files.map(f => ({ path: f.path, sha256: f.sha256 })) }));
}

/** True for a repo name as owner/model, neither part only dots ("owner/.." would reach outside the models folder). */
export const repoOk = (repo: string): boolean => /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.split('/').some(p => /^\.+$/.test(p));

/** Pirate Face's entry for a repo: null when it is not listed there. */
export async function pfLook(repo: string): Promise<PfEntry | null> {
  if (!repoOk(repo)) throw new Error('That is not a model name Pirate Face knows (owner/model).');
  let r: Response;
  try {
    r = await fetch(`${PF}/api/torrents?repo=${encodeURIComponent(repo)}`, { signal: AbortSignal.timeout(15_000) });
  } catch {
    throw new Error('Pirate Face could not be reached. Check the internet connection, then try again.');
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Pirate Face answered ${r.status}. Try again later.`);
  const e = pfEntry(repo, await r.json());
  if (!e) throw new Error('Pirate Face\'s answer for that model could not be read.');
  return e;
}

// ---- Pirate Face's search: one ask per search (its own search, grouped by family), never one per row ----

export interface PfFound { repo: string; kind: string; format: string; seeders: number }
/** Every repo in Pirate Face's search answer that matched the words and has a torrent, most seeds first. */
export function pfFound(groups: unknown, terms: string[] = []): PfFound[] {
  const out = new Map<string, PfFound>();
  const walk = (n: unknown): void => {
    const o = n as { repoId?: unknown; kind?: unknown; format?: unknown; seeders?: unknown; seeded?: unknown; hit?: unknown; children?: unknown; root?: unknown };
    if (!o || typeof o !== 'object') return;
    if (o.root) walk(o.root);
    if (typeof o.repoId === 'string' && repoOk(o.repoId) && o.hit === true && o.seeded === true) {
      const kind = String(o.kind ?? '');
      // Abliterated and uncensored models only when ticked, as the Hugging Face search does.
      const term = /abliterat/i.test(kind) || /abliterat/i.test(o.repoId) ? 'abliterated' : /uncensor/i.test(kind) || /uncensor/i.test(o.repoId) ? 'uncensored' : '';
      if (!term || terms.includes(term)) out.set(o.repoId, { repo: o.repoId, kind, format: String(o.format ?? ''), seeders: Number(o.seeders) || 0 });
    }
    if (Array.isArray(o.children)) o.children.forEach(walk);
  };
  for (const g of Array.isArray(groups) ? groups : []) for (const r of Array.isArray((g as { originals?: unknown })?.originals) ? (g as { originals: unknown[] }).originals : []) walk(r);
  // GGUF first (the ones TOMLIN runs as they are), then most seeds.
  const gguf = (x: PfFound) => (x.format === 'gguf' ? 1 : 0);
  return [...out.values()].sort((a, b) => gguf(b) - gguf(a) || b.seeders - a.seeders || a.repo.localeCompare(b.repo)).slice(0, 60);
}
// ---- qBittorrent's Web UI ----

export type QbState = 'ok' | 'login' | 'off' | 'none';
/** Whether qBittorrent can be used: ok, its Web UI asks for a login, its Web UI is off, or it is not installed. */
export async function qbStatus(): Promise<{ state: QbState; version?: string }> {
  try {
    const r = await fetch(`${QB}/api/v2/app/version`, { signal: AbortSignal.timeout(3000) });
    if (r.status === 401 || r.status === 403) return { state: 'login' };
    if (r.ok) return { state: 'ok', version: (await r.text()).trim() };
  } catch {
    // Nothing answers: installed with its Web UI off, or not installed.
  }
  const dirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean) as string[];
  const installed = process.platform === 'win32' ? dirs.some(d => existsSync(join(d, 'qBittorrent', 'qbittorrent.exe'))) : existsSync('/usr/bin/qbittorrent-nox') || existsSync('/usr/bin/qbittorrent');
  return { state: installed ? 'off' : 'none' };
}

/** What a qBittorrent state means, for a person. */
export function qbWords(s: QbState): string {
  if (s === 'ok') return 'qBittorrent found.';
  if (s === 'login') return 'qBittorrent\'s Web UI asks for a password: in qBittorrent, Tools > Options > Web UI, tick "Bypass authentication for clients on localhost".';
  if (s === 'off') return 'qBittorrent is installed but its Web UI is off: in qBittorrent, Tools > Options > Web UI, tick Web User Interface (port 8080) and "Bypass authentication for clients on localhost".';
  return 'qBittorrent was not found. Install it from qbittorrent.org (TOMLIN does not install it), then turn on its Web UI.';
}

async function qbPost(path: string, form: Record<string, string>): Promise<string> {
  const r = await fetch(`${QB}/api/v2/${path}`, { method: 'POST', body: new URLSearchParams(form), signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`qBittorrent answered ${r.status} to ${path}.`);
  return r.text();
}
async function qbGet<T>(path: string): Promise<T> {
  const r = await fetch(`${QB}/api/v2/${path}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`qBittorrent answered ${r.status} to ${path.split('?')[0]}.`);
  return r.json() as Promise<T>;
}

export interface QbFile { index: number; name: string; size: number; progress: number; priority: number }
export interface QbTorrent { hash: string; state: string; progress: number; size: number; downloaded: number; dlspeed: number; num_seeds: number; save_path: string; trackers_count?: number }

/** Recommended: unfinished files end in .!qB, so TOMLIN's models list never shows half a model as whole. */
export const qbRecommend = () => qbPost('app/setPreferences', { json: JSON.stringify({ incomplete_files_ext: true }) });

export async function qbInfo(hashes: string[]): Promise<QbTorrent[]> {
  return hashes.length ? qbGet<QbTorrent[]>(`torrents/info?hashes=${hashes.join('|')}`) : [];
}
export const qbFiles = (hash: string) => qbGet<QbFile[]>(`torrents/files?hash=${hash}`);

/**
 * qBittorrent's own id for a torrent: a hybrid torrent (v1 and v2) goes by its v2 hash cut to 40 characters, not the v1
 * hash Pirate Face gives (seen with qBittorrent 5.3). Found by either; null when it is not in qBittorrent.
 */
export async function qbIdOf(v1: string): Promise<string | null> {
  const all = await qbGet<(QbTorrent & { infohash_v1?: string })[]>('torrents/info');
  return all.find(t => t.hash === v1 || t.infohash_v1 === v1)?.hash ?? null;
}

/** Adds a magnet into `dir` with no folder of its own; it stops once it has the file list, so the sizes can be chosen. Gives qBittorrent's id for it. */
export async function qbAdd(magnet: string, dir: string, v1: string): Promise<string> {
  const said = await qbPost('torrents/add', { urls: magnet, savepath: dir, contentLayout: 'NoSubfolder', stopCondition: 'MetadataReceived', tags: 'TOMLIN' });
  if (/fail/i.test(said) || /"success_count":0/.test(said)) throw new Error('qBittorrent would not add the torrent.');
  // qBittorrent 5 says the id; 4 says only "Ok.", so it is looked up.
  const id = (/"added_torrent_ids":\["([0-9a-f]{40})"/.exec(said) ?? [])[1];
  return id ?? (await qbIdOf(v1)) ?? v1;
}

/** qBittorrent's files that are a model's (its name ends with Pirate Face's path), and the rest. */
export function splitFiles(files: QbFile[], want: PfFile[]): { want: QbFile[]; skip: QbFile[] } {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\.!qB$/i, '').toLowerCase();
  const paths = want.map(w => norm(w.path));
  const isWanted = (f: QbFile) => paths.some(p => norm(f.name) === p || norm(f.name).endsWith(`/${p}`));
  return { want: files.filter(isWanted), skip: files.filter(f => !isWanted(f)) };
}

/** Downloads only the chosen size's files, then starts the torrent (and adds the person's seeding tracker, when set). */
export async function qbChoose(hash: string, want: QbFile[], skip: QbFile[], tracker: string): Promise<void> {
  if (skip.length) await qbPost('torrents/filePrio', { hash, id: skip.map(f => f.index).join('|'), priority: '0' });
  if (want.length) await qbPost('torrents/filePrio', { hash, id: want.map(f => f.index).join('|'), priority: '1' });
  if (tracker) await qbPost('torrents/addTrackers', { hash, urls: tracker });
  // qBittorrent 5 says start; 4 said resume.
  await qbPost('torrents/start', { hashes: hash }).catch(() => qbPost('torrents/resume', { hashes: hash }));
}

/** Moves a torrent's file to `newPath` inside its save folder (a picture model's file goes where TOMLIN looks for it). */
export const qbRename = (hash: string, oldPath: string, newPath: string) => qbPost('torrents/renameFile', { hash, oldPath, newPath });

/** A whole file's SHA-256. */
export function sha256File(path: string): Promise<string> {
  return new Promise((ok, no) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', d => h.update(d)).on('error', no).on('end', () => ok(h.digest('hex')));
  });
}

/** A seeding tracker as Pirate Face gives it (http://tracker.pirateface.co:6970/<key>/announce); '' when it is not one. */
export function cleanTracker(url: unknown): string {
  const u = String(url ?? '').trim();
  return /^https?:\/\/tracker\.pirateface\.co(?::\d+)?\/[0-9a-z]{16,}\/announce$/i.test(u) ? u : '';
}

/** Whether a torrent's state means all its chosen files are whole on disk (seeding, or stopped after finishing). */
export const qbWhole = (t: QbTorrent) => t.progress >= 1 && !/^(checking|metaDL|moving|allocating)/i.test(t.state);
