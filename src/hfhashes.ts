// TOMLIN's list of the SHA-256 of model files as Hugging Face published them (registry/hashes/hf-hashes.json), so a file whose
// hash is worked out anyway (a model audit with --hash, the byte-for-byte check after a Send or a Copy) can be said to be
// the published file, or not any published version of it, instead of "checked by size only".
//
// The list is made on the maker's PC by tools/hf-hashes.ts and ships in the repo. Nothing here ever asks Hugging Face
// or anything else on the network: this file reads one local file and compares strings.
//
// Every published version of a file is kept (Hugging Face sometimes replaces a file in place with one of the same size),
// so a match on any of them counts as good. A file not on the list is fine: it may come from LM Studio or anywhere else.
// Only a file the list knows (by its repo, or by its name and a published size) whose hash matches no published version
// is called so, and only when the list holds every version of that repo; nothing is ever blocked, moved or deleted here.
// Tested in test/hfhashes.test.ts.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** One published version of a file: its SHA-256 and size, and the commit and date it was published in when known. */
export interface HfVersion { sha256: string; bytes: number; commit?: string; date?: string }
/** One file of a repo, with every version of it the list holds. `path`: its path in the repo. */
export interface HfFile { path: string; versions: HfVersion[] }
/**
 * One repo. `allRevisions`: every commit of it was read, so the list holds every version of its files (false for one
 * read at a single revision: a file differing from it then proves nothing). `read`: the commits read (so a new run
 * reads only new ones). `checked`: the day it was last read.
 */
export interface HfRepo { repo: string; checked: string; allRevisions: boolean; read?: string[]; files: HfFile[] }
export interface HfHashesFile { format: 1; built: string; repos: HfRepo[] }

export const HF_HASHES_FILE = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'registry', 'hashes', 'hf-hashes.json');

const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
const baseOf = (p: string) => p.replace(/\\/g, '/').split('/').pop()!.toLowerCase();

/** An empty list (the file is missing or unreadable: every file is then "not on the list"). */
export const emptyHashes = (): HfHashesFile => ({ format: 1, built: '', repos: [] });

/** Reads a list from its text; anything not in the right shape is left out (never throws). */
export function parseHashes(text: string): HfHashesFile {
  let j: unknown;
  try {
    j = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return emptyHashes();
  }
  const o = j as Partial<HfHashesFile> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.repos)) return emptyHashes();
  const repos: HfRepo[] = [];
  for (const r of o.repos) {
    if (!r || typeof r.repo !== 'string' || !Array.isArray(r.files)) continue;
    const files: HfFile[] = [];
    for (const f of r.files) {
      if (!f || typeof f.path !== 'string' || !Array.isArray(f.versions)) continue;
      const versions = f.versions.filter(v => v && isSha(v.sha256) && Number.isSafeInteger(v.bytes) && v.bytes >= 0).map(v => ({ ...v, sha256: v.sha256.toLowerCase() }));
      if (versions.length) files.push({ path: f.path, versions });
    }
    repos.push({ repo: r.repo, checked: String(r.checked ?? ''), allRevisions: r.allRevisions === true, ...(Array.isArray(r.read) ? { read: r.read.filter(x => typeof x === 'string') } : {}), files });
  }
  return { format: 1, built: String(o.built ?? ''), repos };
}

/** One file of the list, found by name or hash. */
interface Entry { repo: string; path: string; allRevisions: boolean; versions: HfVersion[] }
/** The list, indexed by file name (lower case) and by SHA-256. */
export interface HashIndex { byName: Map<string, Entry[]>; bySha: Map<string, { entry: Entry; version: HfVersion }>; built: string; files: number }

export function indexHashes(list: HfHashesFile): HashIndex {
  const byName = new Map<string, Entry[]>();
  const bySha = new Map<string, { entry: Entry; version: HfVersion }>();
  let files = 0;
  for (const r of list.repos) for (const f of r.files) {
    const entry: Entry = { repo: r.repo, path: f.path, allRevisions: r.allRevisions, versions: f.versions };
    const key = baseOf(f.path);
    byName.set(key, [...(byName.get(key) ?? []), entry]);
    for (const v of f.versions) if (!bySha.has(v.sha256)) bySha.set(v.sha256, { entry, version: v });
    files++;
  }
  return { byName, bySha, built: list.built, files };
}

/**
 * The list with what this PC wrote down when it downloaded a model added (Hugging Face's SHA-256 of each file, from
 * data/model-sources.json), so a file that matches its download record is said to match its published file even when
 * the shipped list does not hold its repo. Added as one version only (a file differing from it proves nothing alone).
 */
export function withRecorded(index: HashIndex, repo: string, sums: Record<string, string>): HashIndex {
  if (!repo) return index;
  const add = Object.entries(sums).filter(([, sha]) => isSha(sha) && !index.bySha.has(sha.toLowerCase()));
  if (!add.length) return index;
  const byName = new Map(index.byName);
  const bySha = new Map(index.bySha);
  for (const [name, sha] of add) {
    const version: HfVersion = { sha256: sha.toLowerCase(), bytes: 0 };
    const entry: Entry = { repo, path: name, allRevisions: false, versions: [version] };
    byName.set(baseOf(name), [...(byName.get(baseOf(name)) ?? []), entry]);
    bySha.set(version.sha256, { entry, version });
  }
  return { byName, bySha, built: index.built, files: index.files + add.length };
}

let shipped: HashIndex | null = null;
/** The list that ships with TOMLIN, read once (from disk only). */
export function shippedHashes(file = HF_HASHES_FILE): HashIndex {
  if (file !== HF_HASHES_FILE) return indexHashes(readList(file));
  shipped ??= indexHashes(readList(file));
  return shipped;
}
function readList(file: string): HfHashesFile {
  try {
    return parseHashes(readFileSync(file, 'utf8'));
  } catch {
    return emptyHashes();
  }
}

/**
 * What the list says about one file:
 * - match: its hash is a published version (`older`: not the newest one the list holds);
 * - unlisted: the list does not know it (fine: it may come from anywhere);
 * - unproved: the list knows it but not every version of it, and this one is not among those it holds (proves nothing);
 * - differs: the list holds every version of it, and its hash is none of them.
 */
export type HfVerdict =
  | { kind: 'match'; repo: string; path: string; older: boolean; date?: string }
  | { kind: 'unlisted' }
  | { kind: 'unproved'; repo: string; path: string }
  | { kind: 'differs'; repo: string; path: string };

/**
 * Checks a file against the list. `repo`: the repo TOMLIN's own download record says it came from, when it has one.
 * Without it, a file the list knows by name counts as that file only when its size is a published size of it: a file of
 * the same name and another size is someone else's build (LM Studio's, another uploader's), so it is "not on the list".
 */
export function checkPublished(index: HashIndex, f: { name: string; bytes: number; sha256: string; repo?: string }): HfVerdict {
  const sha = f.sha256.toLowerCase();
  const all = index.byName.get(baseOf(f.name)) ?? [];
  const named = f.repo ? all.filter(e => e.repo.toLowerCase() === f.repo!.toLowerCase()) : all;
  const hit = named.flatMap(e => e.versions.filter(v => v.sha256 === sha).map(v => ({ e, v })))[0];
  if (hit) return matchOf(hit.e, hit.v);
  // Under another name (renamed after download): still the published bytes.
  const any = index.bySha.get(sha);
  if (any) return matchOf(any.entry, any.version);
  const same = f.repo ? named : named.filter(e => e.versions.some(v => v.bytes === f.bytes));
  if (!same.length) return { kind: 'unlisted' };
  const full = same.find(e => e.allRevisions);
  return full ? { kind: 'differs', repo: full.repo, path: full.path } : { kind: 'unproved', repo: same[0].repo, path: same[0].path };
}
function matchOf(e: Entry, v: HfVersion): HfVerdict {
  const newest = [...e.versions].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))[0];
  return { kind: 'match', repo: e.repo, path: e.path, older: !!v.date && !!newest.date && newest.sha256 !== v.sha256, ...(v.date ? { date: v.date } : {}) };
}

/** The verdict in plain words, for one file. */
export function verdictWords(v: HfVerdict): string {
  switch (v.kind) {
    case 'match': return `Matches the published file (${v.repo} on Hugging Face${v.older ? `, the version of ${v.date}, not the newest` : ''})`;
    case 'unlisted': return "Not on TOMLIN's list (fine for files from other sources)";
    case 'unproved': return `Not the version on TOMLIN's list of ${v.repo}, which does not hold every version of it yet: neither proved good nor bad`;
    case 'differs': return `Does not match any published version of this file (${v.repo} on Hugging Face)`;
  }
}

/**
 * One sentence for a model of one or more files whose SHA-256 is known, for after a Send or a Copy: all published, one
 * that matches no published version (named), or not on the list. '' when there is nothing to say (no hashes).
 */
export function publishedSentence(index: HashIndex, files: { name: string; bytes: number; sha256: string }[]): string {
  if (!files.length) return '';
  const vs = files.map(f => ({ f, v: checkPublished(index, f) }));
  const bad = vs.filter(x => x.v.kind === 'differs');
  if (bad.length) return `${bad.map(x => x.f.name).join(', ')}: ${verdictWords(bad[0].v)}. Nothing was changed because of this.`;
  if (vs.every(x => x.v.kind === 'match')) return `${verdictWords(vs[0].v)}${files.length > 1 ? ', every part' : ''}.`;
  if (vs.some(x => x.v.kind === 'unproved')) return `${verdictWords(vs.find(x => x.v.kind === 'unproved')!.v)}.`;
  return `${verdictWords({ kind: 'unlisted' })}.`;
}
