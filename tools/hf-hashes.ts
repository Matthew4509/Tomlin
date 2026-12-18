// Fills registry/hashes/hf-hashes.json: the SHA-256 of every published version of the model files of some Hugging Face repos,
// which ships with TOMLIN (src/hfhashes.ts reads it; no copy of TOMLIN ever asks Hugging Face for it). Run on the maker's
// PC only, before a bake:
//   node tools/hf-hashes.ts                     every repo on the list now, plus the repos this PC's TOMLIN downloaded from
//   node tools/hf-hashes.ts --repo <owner/name> also that repo (more than one --repo is fine)
//   node tools/hf-hashes.ts --only <owner/name> that repo only
//   node tools/hf-hashes.ts --dry               names the repos it would read, and asks nothing
//   node tools/hf-hashes.ts --wait <ms>         time between two questions to Hugging Face (2000 if not given)
// For each repo it reads the list of commits, then each commit's files not read before, one question at a time at a
// slow pace, so a file Hugging Face replaced in place keeps every version. A repo whose every commit was read is marked
// allRevisions; one cut short keeps what it had and is read again next time. TOMLIN_HOME points it at another home.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHome } from '../src/keep.ts';
import { HF_HASHES_FILE, parseHashes, type HfFile, type HfHashesFile, type HfRepo, type HfVersion } from '../src/hfhashes.ts';

/** The files kept: model files only (an LFS file's oid is its SHA-256). */
export const MODEL_FILE = /\.(gguf|safetensors|onnx|pth|ckpt|pt|bin)$/i;

/** One answer from Hugging Face: its JSON, and the next page's address when there is one (its Link header). */
export type Get = (url: string) => Promise<{ json: unknown; next?: string }>;

const API = 'https://huggingface.co/api/models';
const enc = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');

/** Every page of one list, following "next" (and stopping on a page seen before). */
async function pages(get: Get, url: string): Promise<unknown[]> {
  const out: unknown[] = [];
  const seen = new Set<string>();
  for (let at: string | undefined = url; at && !seen.has(at); ) {
    seen.add(at);
    const r = await get(at);
    if (!Array.isArray(r.json)) throw new Error(`Hugging Face did not give a list for ${at}`);
    out.push(...r.json);
    at = r.next;
  }
  return out;
}

/** A repo's commits, newest first as Hugging Face gives them: id and date (YYYY-MM-DD). */
export async function commitsOf(get: Get, repo: string): Promise<{ id: string; date: string }[]> {
  const list = await pages(get, `${API}/${enc(repo)}/commits/main`);
  return list.flatMap(c => {
    const o = c as { id?: unknown; date?: unknown };
    return typeof o?.id === 'string' && /^[0-9a-f]{40}$/i.test(o.id) ? [{ id: o.id.toLowerCase(), date: typeof o.date === 'string' ? o.date.slice(0, 10) : '' }] : [];
  });
}

/** The model files of a repo at one commit: path, SHA-256 and size. */
export async function filesAt(get: Get, repo: string, commit: string): Promise<{ path: string; sha256: string; bytes: number }[]> {
  const list = await pages(get, `${API}/${enc(repo)}/tree/${commit}?recursive=true`);
  return list.flatMap(e => {
    const o = e as { type?: unknown; path?: unknown; size?: unknown; lfs?: { oid?: unknown; size?: unknown } };
    if (o?.type !== 'file' || typeof o.path !== 'string' || !MODEL_FILE.test(o.path)) return [];
    const sha = o.lfs?.oid;
    const bytes = typeof o.lfs?.size === 'number' ? o.lfs.size : o.size;
    return typeof sha === 'string' && /^[0-9a-f]{64}$/i.test(sha) && typeof bytes === 'number' ? [{ path: o.path, sha256: sha.toLowerCase(), bytes }] : [];
  });
}

/**
 * Reads one repo: every commit not read before, oldest first, each file's versions added to what the list had (a version
 * keeps the date of the first commit it was seen in). A question that fails ends the repo there: what was read is kept,
 * and it is not marked allRevisions, so the next run carries on.
 */
export async function readRepo(get: Get, repo: string, had: HfRepo | undefined, today: string, say: (s: string) => void = () => undefined): Promise<HfRepo> {
  const files = new Map<string, HfVersion[]>((had?.files ?? []).map(f => [f.path, f.versions.map(v => ({ ...v }))]));
  const read = new Set(had?.read ?? []);
  let whole = true;
  let commits: { id: string; date: string }[] = [];
  try {
    commits = await commitsOf(get, repo);
  } catch (e) {
    say(`  ${repo}: its commits could not be read (${(e as Error).message}); kept as it was.`);
    return had ?? { repo, checked: '', allRevisions: false, files: [] };
  }
  const todo = commits.filter(c => !read.has(c.id)).reverse();
  say(`  ${repo}: ${commits.length} commits, ${todo.length} not read before.`);
  for (const c of todo) {
    let got: Awaited<ReturnType<typeof filesAt>>;
    try {
      got = await filesAt(get, repo, c.id);
    } catch (e) {
      say(`  ${repo}: stopped at commit ${c.id.slice(0, 8)} (${(e as Error).message}); the rest next time.`);
      whole = false;
      break;
    }
    for (const f of got) {
      // A seed entry may name the file by its name alone, in lower case: it is the same file.
      const key = [...files.keys()].find(k => k === f.path || (!k.includes('/') && k === f.path.split('/').pop()!.toLowerCase())) ?? f.path;
      const vs = files.get(key) ?? [];
      const v = vs.find(x => x.sha256 === f.sha256);
      if (!v) vs.push({ sha256: f.sha256, bytes: f.bytes, commit: c.id, ...(c.date ? { date: c.date } : {}) });
      else if (!v.commit || (c.date && (!v.date || c.date < v.date))) Object.assign(v, { commit: c.id, ...(c.date ? { date: c.date } : {}) });
      files.delete(key);
      files.set(f.path, vs);
    }
    read.add(c.id);
  }
  const out: HfFile[] = [...files].map(([path, versions]) => ({ path, versions: versions.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')) })).sort((a, b) => a.path.localeCompare(b.path));
  return { repo, checked: today, allRevisions: whole && commits.length > 0, read: [...read].sort(), files: out };
}

/** The repos this PC's TOMLIN downloaded from (its download record and download list). */
export function reposDownloadedHere(data = resolveHome().data): string[] {
  const out = new Set<string>();
  const json = (n: string): unknown => {
    try {
      return JSON.parse(readFileSync(join(data, n), 'utf8').replace(/^﻿/, ''));
    } catch {
      return null;
    }
  };
  const ok = (r: unknown): r is string => typeof r === 'string' && /^[\w.-]+\/[\w.-]+$/.test(r);
  for (const s of Object.values((json('model-sources.json') ?? {}) as Record<string, { repo?: unknown; via?: unknown }>)) if (ok(s?.repo)) out.add(s.repo);
  const q = json('download-queue.json');
  for (const x of Array.isArray(q) ? q : []) if (ok(x?.repo)) out.add(x.repo);
  return [...out];
}

/** The list as written: one file a line, so a change shows plainly in a diff. */
export function listText(list: HfHashesFile): string {
  const repo = (r: HfRepo) => {
    const head = { repo: r.repo, checked: r.checked, allRevisions: r.allRevisions, ...(r.read ? { read: r.read } : {}) };
    return `  ${JSON.stringify(head).slice(0, -1)}, "files": [\n${r.files.map(f => `   ${JSON.stringify(f)}`).join(',\n')}\n  ]}`;
  };
  return `{\n "format": 1,\n "built": ${JSON.stringify(list.built)},\n "repos": [\n${list.repos.map(repo).join(',\n')}\n ]\n}\n`;
}

/** Hugging Face, politely: one question at a time, `wait` ms apart; a "too many" answer waits a minute and asks again. */
export function politeGet(wait: number, fetcher: typeof fetch = fetch): Get {
  let last = 0;
  return async url => {
    for (let tries = 0; ; tries++) {
      const pause = last + wait - Date.now();
      if (pause > 0) await new Promise(r => setTimeout(r, pause));
      last = Date.now();
      const r = await fetcher(url, { headers: { 'user-agent': 'tomlin-hash-list' } });
      if (r.status === 429 && tries < 3) {
        await new Promise(res => setTimeout(res, 60_000));
        continue;
      }
      if (!r.ok) throw new Error(`Hugging Face said ${r.status}`);
      const link = r.headers.get('link') ?? '';
      const next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1];
      return { json: await r.json(), ...(next ? { next } : {}) };
    }
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const named = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
  const wi = args.indexOf('--wait');
  const wait = wi >= 0 ? Math.max(500, Number(args[wi + 1]) || 2000) : 2000;
  let list: HfHashesFile;
  try {
    list = parseHashes(readFileSync(HF_HASHES_FILE, 'utf8'));
  } catch {
    list = { format: 1, built: '', repos: [] };
  }
  const only = named('--only');
  const repos = only.length ? only : [...new Set([...list.repos.map(r => r.repo), ...reposDownloadedHere(), ...named('--repo')])];
  console.log(`${repos.length} repos to read, one question every ${wait / 1000} s:`);
  for (const r of repos) console.log(`  ${r}`);
  if (args.includes('--dry')) return;
  const get = politeGet(wait);
  const today = new Date().toISOString().slice(0, 10);
  const byRepo = new Map(list.repos.map(r => [r.repo, r]));
  for (const repo of repos) {
    byRepo.set(repo, await readRepo(get, repo, byRepo.get(repo), today, s => console.log(s)));
    // Written after every repo: a run cut short keeps what it read.
    list = { format: 1, built: today, repos: [...byRepo.values()].sort((a, b) => a.repo.localeCompare(b.repo)) };
    writeFileSync(HF_HASHES_FILE, listText(list), 'utf8');
  }
  const files = list.repos.reduce((n, r) => n + r.files.length, 0);
  console.log(`registry/hashes/hf-hashes.json: ${list.repos.length} repos (${list.repos.filter(r => r.allRevisions).length} with every version), ${files} files.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(e => {
    console.error(`Stopped: ${(e as Error).message}`);
    process.exitCode = 1;
  });
}
