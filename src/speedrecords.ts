// Speed records: a model's measured speed on this PC, kept until something that changes it changes. Each record holds
// the speed, whether it ran on the card or the processor, the setup it ran with, and the fingerprint it was measured
// under: the PC (processor and its flags, graphics card and driver, RAM), the runner build (a hash of its files), the
// model file (its size and a hash of its first and last few MB) and the settings (context, threads, batch, cache type).
// While the fingerprint matches, the record is the figure and nothing is tested again. When a part changes, the record
// is kept, marked with what changed ("measured before the driver update"), and replaced by the next test of that
// model. One record feeds every place that shows a speed: the model's row, each hire on it, and the PC (a linked PC
// sends its own in its hello, beside Max mode's figures in src/speedtest.ts).
// Kept in data/speed-records.json, with the file hashes (each kept by size and time, so a file is hashed again only
// when it changes). The bounded tuner (tune) is here too: one setting at a time, the faster kept, 2 minutes at most.
// Pure parts first (tested in test/speedrecords.test.ts), then the store.
import { createHash } from 'node:crypto';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readData, writeAtomic } from './atomic.ts';

/** The PC part of a fingerprint. `ram`: whole GB, so a reading a few MB off is not a change. */
export interface PcPrint {
  cpu: string;
  /** The processor's flags that change llama.cpp's speed ("avx avx2"); '' when not read yet. */
  flags: string;
  card: string;
  driver: string;
  ram: number;
}

/** The settings part: what the tuner may change, and the context. `threads`/`batch` 0: the runner's own choice. */
export interface SetupPrint {
  ctx: number;
  threads: number;
  batch: number;
  cache: 'f16' | 'q8_0' | 'q4_0';
}

export interface Print {
  pc: PcPrint;
  /** The runner it ran on: its id here and a hash of its files ('' when not known). */
  runner: { id: string; hash: string };
  /** The model file: its size and a hash of its first and last few MB. */
  model: { bytes: number; hash: string };
  settings: SetupPrint;
}

export interface SpeedRecord {
  /** printKey(print): one record per fingerprint. */
  key: string;
  /** The model's id on this PC. */
  model: string;
  /** Its name as shown. */
  name: string;
  /** Tokens written a second. */
  write: number;
  /** Tokens of the prompt read a second, when known. */
  read?: number;
  /** Where the weights ran: the graphics card (all or part), or the processor only. */
  device: 'card' | 'processor';
  at: string;
  /** What measured it: Test speed, the speed finder's Go with this config, or the tuner. */
  by: 'test' | 'finder' | 'tuner';
  print: Print;
}

/** What a view shows: the record's figure, and '' when its fingerprint matches now, else what changed since. */
export interface RecordView {
  write: number;
  read?: number;
  device: 'card' | 'processor';
  at: string;
  by: SpeedRecord['by'];
  setup: SetupPrint;
  /** '' while it holds; else what changed, in words ("measured before the driver update"). */
  stale: string;
}

const canon = (p: Print): string => JSON.stringify([
  [p.pc.cpu, p.pc.flags, p.pc.card, p.pc.driver, p.pc.ram],
  [p.runner.id, p.runner.hash],
  [p.model.bytes, p.model.hash],
  [p.settings.ctx, p.settings.threads, p.settings.batch, p.settings.cache],
]);

/** A short key for a fingerprint: the same parts give the same key, any part changed gives another. */
export const printKey = (p: Print): string => createHash('sha256').update(canon(p)).digest('hex').slice(0, 20);

/** The parts of `now` that differ from `was`, in the order they are told (the PC first, then the runner, model, settings). */
export function changedParts(was: Print, now: Print): ('processor' | 'flags' | 'card' | 'driver' | 'ram' | 'runner' | 'model' | 'settings')[] {
  const out: ReturnType<typeof changedParts> = [];
  if (was.pc.cpu !== now.pc.cpu) out.push('processor');
  else if (was.pc.flags && now.pc.flags && was.pc.flags !== now.pc.flags) out.push('flags');
  if (was.pc.card !== now.pc.card) out.push('card');
  else if (was.pc.driver !== now.pc.driver) out.push('driver');
  if (was.pc.ram !== now.pc.ram) out.push('ram');
  if (was.runner.id !== now.runner.id || (was.runner.hash && now.runner.hash && was.runner.hash !== now.runner.hash)) out.push('runner');
  if (was.model.bytes !== now.model.bytes || (was.model.hash && now.model.hash && was.model.hash !== now.model.hash)) out.push('model');
  const a = was.settings;
  const b = now.settings;
  if (a.ctx !== b.ctx || a.threads !== b.threads || a.batch !== b.batch || a.cache !== b.cache) out.push('settings');
  return out;
}

const PART_WORDS: Record<ReturnType<typeof changedParts>[number], string> = {
  processor: 'the processor changed',
  flags: 'the processor\'s features changed',
  card: 'the graphics card changed',
  driver: 'the driver update',
  ram: 'the RAM changed',
  runner: 'the runner update',
  model: 'the model file changed',
  settings: '',
};

const listWords = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** The settings that differ, as "threads 8, now 12". */
function settingWords(a: SetupPrint, b: SetupPrint): string {
  const own = (n: number) => (n > 0 ? String(n) : 'Auto');
  const out: string[] = [];
  if (a.ctx !== b.ctx) out.push(`context ${a.ctx.toLocaleString('en-GB')}, now ${b.ctx.toLocaleString('en-GB')}`);
  if (a.threads !== b.threads) out.push(`threads ${own(a.threads)}, now ${own(b.threads)}`);
  if (a.batch !== b.batch) out.push(`batch ${own(a.batch)}, now ${own(b.batch)}`);
  if (a.cache !== b.cache) out.push(`cache ${a.cache}, now ${b.cache}`);
  return out.join('; ');
}

/** What changed since a record was measured, in words; '' when nothing did. */
export function staleWords(was: Print, now: Print): string {
  const parts = changedParts(was, now);
  if (!parts.length) return '';
  const before = parts.filter(p => p !== 'settings').map(p => PART_WORDS[p]);
  const said: string[] = [];
  if (before.length) said.push(`measured before ${listWords(before)}`);
  if (parts.includes('settings')) said.push(`measured with other settings (${settingWords(was.settings, now.settings)})`);
  return said.join('; ');
}

/** The view of a record against the fingerprint now (`now` null: not worked out yet, so not marked). */
export function viewOf(r: SpeedRecord, now: Print | null): RecordView {
  return { write: r.write, ...(r.read ? { read: r.read } : {}), device: r.device, at: r.at, by: r.by, setup: r.print.settings, stale: now ? staleWords(r.print, now) : '' };
}

/**
 * The record for model `model` under fingerprint `now`: the one measured under it when there is one (fresh), else the
 * nearest one kept (same settings first, then the newest), to be shown marked with what changed. Null: none kept.
 */
export function pick(records: SpeedRecord[], model: string, now: Print): { record: SpeedRecord; fresh: boolean } | null {
  const mine = records.filter(r => r.model === model);
  if (!mine.length) return null;
  const key = printKey(now);
  const exact = mine.find(r => r.key === key);
  if (exact) return { record: exact, fresh: true };
  const newest = (xs: SpeedRecord[]) => [...xs].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  const same = mine.filter(r => !changedParts(r.print, now).includes('settings'));
  return { record: newest(same.length ? same : mine), fresh: false };
}

/** Whether a test is needed for `model` now: none kept, or none measured under this fingerprint. */
export const needsTest = (records: SpeedRecord[], model: string, now: Print): boolean => !pick(records, model, now)?.fresh;

/** The most records kept for one model (one per setup it was measured with). */
export const KEEP_PER_MODEL = 6;

/**
 * The records after `rec` is kept: it replaces the one with the same fingerprint, and every record of the same model
 * whose PC, runner or model file differ from it (those were measured before the change; settings alone are another
 * setup, still true). At most KEEP_PER_MODEL per model, the newest kept.
 */
export function putRecord(records: SpeedRecord[], rec: SpeedRecord): SpeedRecord[] {
  const kept = records.filter(r => r.model !== rec.model || (r.key !== rec.key && changedParts(r.print, rec.print).every(p => p === 'settings')));
  const mine = kept.filter(r => r.model === rec.model).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, KEEP_PER_MODEL - 1);
  return [...kept.filter(r => r.model !== rec.model), ...mine, rec];
}

const text = (v: unknown, n = 200) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').slice(0, n) : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const CACHES = ['f16', 'q8_0', 'q4_0'] as const;
const cacheOf = (v: unknown): SetupPrint['cache'] => (CACHES.includes(v as SetupPrint['cache']) ? (v as SetupPrint['cache']) : 'f16');

/** A record as read from the file (null when it is not one). */
export function cleanRecord(x: unknown): SpeedRecord | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const p = (o.print ?? {}) as Record<string, Record<string, unknown>>;
  const write = num(o.write);
  if (!(write > 0 && write < 10_000) || !text(o.model) || Number.isNaN(Date.parse(text(o.at)))) return null;
  const print: Print = {
    pc: { cpu: text(p.pc?.cpu), flags: text(p.pc?.flags), card: text(p.pc?.card), driver: text(p.pc?.driver, 40), ram: Math.round(num(p.pc?.ram)) },
    runner: { id: text(p.runner?.id, 80), hash: text(p.runner?.hash, 80) },
    model: { bytes: num(p.model?.bytes), hash: text(p.model?.hash, 80) },
    settings: { ctx: Math.round(num(p.settings?.ctx)), threads: Math.round(num(p.settings?.threads)), batch: Math.round(num(p.settings?.batch)), cache: cacheOf(p.settings?.cache) },
  };
  const read = num(o.read);
  return {
    key: printKey(print), model: text(o.model), name: text(o.name) || text(o.model), write: Math.round(write * 10) / 10, ...(read > 0 ? { read: Math.round(read * 10) / 10 } : {}),
    device: o.device === 'processor' ? 'processor' : 'card', at: text(o.at, 40), by: o.by === 'finder' || o.by === 'tuner' ? o.by : 'test', print,
  };
}

// ---- What a hello carries: this PC's records, as views, by model id and name (no path, no part names) ----

export interface HelloRecord extends RecordView {
  model: string;
  name: string;
}

/** A linked PC's records from its hello: only what can be shown (null when none). */
export function cleanHelloRecords(x: unknown): HelloRecord[] | null {
  if (!Array.isArray(x)) return null;
  const out: HelloRecord[] = [];
  for (const r of x.slice(0, 200) as Record<string, unknown>[]) {
    const write = num(r?.write);
    if (!r || !(write > 0 && write < 10_000) || !text(r.model, 300)) continue;
    const s = (r.setup ?? {}) as Record<string, unknown>;
    const read = num(r.read);
    out.push({
      model: text(r.model, 300), name: text(r.name, 200), write, ...(read > 0 ? { read } : {}), device: r.device === 'processor' ? 'processor' : 'card', at: text(r.at, 40),
      by: r.by === 'finder' || r.by === 'tuner' ? r.by : 'test', setup: { ctx: Math.round(num(s.ctx)), threads: Math.round(num(s.threads)), batch: Math.round(num(s.batch)), cache: cacheOf(s.cache) }, stale: text(r.stale, 300),
    });
  }
  return out.length ? out : null;
}

/** The record a linked PC sent for one of its models (by its id there, else its name). */
export const helloRecordFor = (list: HelloRecord[] | null | undefined, id: string, name = ''): HelloRecord | null =>
  list?.find(r => r.model === id) ?? (name ? list?.find(r => r.name === name || r.model.replace(/\.gguf$/i, '') === name) : undefined) ?? null;

// ---- The bounded tuner ----

export type TuneSetting = 'threads' | 'batch' | 'cache';
export interface TuneSetup {
  threads: number;
  batch: number;
  cache: SetupPrint['cache'];
}
export interface TuneStep {
  setting: TuneSetting | 'start';
  setup: TuneSetup;
  /** Tokens written a second; null when it did not run (failed, or the time was up). */
  write: number | null;
  kept: boolean;
}
export interface TuneResult {
  best: TuneSetup;
  write: number;
  /** The figure of the setup it started from. */
  start: number;
  steps: TuneStep[];
  /** done: every choice tried; time: 2 minutes were up; busy: something needed the model or the PC; failed: the start setup gave no figure. */
  ended: 'done' | 'time' | 'busy' | 'failed';
  why: string;
}

/** The tuner's limit: it stops trying after this. */
export const TUNE_MS = 120_000;
/** A try must beat the best so far by this share to be kept: a reading a little higher is noise, not a faster setup. */
export const TUNE_GAIN = 1.02;
/** The order the settings are tried in. */
export const TUNE_ORDER: TuneSetting[] = ['threads', 'batch', 'cache'];

/** The values worth trying for each setting on a PC with `cores` physical cores and `logical` threads. */
export function tuneChoices(cores: number, logical: number): Record<TuneSetting, (number | string)[]> {
  const c = Math.max(1, Math.round(cores));
  const l = Math.max(c, Math.round(logical));
  const threads = [...new Set([c, l, Math.max(1, c - 1), Math.max(1, Math.round(c / 2))])];
  return { threads, batch: [512, 1024, 2048], cache: ['f16', 'q8_0'] };
}

/**
 * Tries `start`, then one setting at a time (threads, then batch, then cache), each other value of it against the best
 * so far, keeping a try only when it is faster by TUNE_GAIN. Stops when every value is tried, when `limitMs` has passed
 * since it began (a try still running then is not counted: `measure` is given the deadline to stop it), or when
 * `busy` says something needs the PC (a person's answer, a loan).
 */
export async function tune(o: {
  start: TuneSetup;
  choices: Partial<Record<TuneSetting, (number | string)[]>>;
  measure: (s: TuneSetup, deadline: number) => Promise<number | null>;
  busy?: () => string;
  clock?: () => number;
  limitMs?: number;
}): Promise<TuneResult> {
  const clock = o.clock ?? Date.now;
  const deadline = clock() + (o.limitMs ?? TUNE_MS);
  const steps: TuneStep[] = [];
  const over = () => clock() >= deadline;
  const first = await o.measure(o.start, deadline);
  const firstOk = first !== null && first > 0 && !over();
  steps.push({ setting: 'start', setup: o.start, write: firstOk ? first : null, kept: firstOk });
  if (!firstOk) return { best: o.start, write: 0, start: 0, steps, ended: over() ? 'time' : 'failed', why: over() ? 'the time was up before the first setup gave a figure' : 'the setup it has now gave no figure' };
  let best = o.start;
  let write = first;
  const end = (ended: TuneResult['ended'], why: string): TuneResult => ({ best, write, start: first, steps, ended, why });
  for (const setting of TUNE_ORDER) {
    for (const value of o.choices[setting] ?? []) {
      if (value === best[setting]) continue;
      if (over()) return end('time', 'the 2 minutes were up');
      const busy = o.busy?.() ?? '';
      if (busy) return end('busy', busy);
      const setup = { ...best, [setting]: value } as TuneSetup;
      const got = await o.measure(setup, deadline);
      // A try that ended after the deadline was cut short: its figure does not count.
      const ok = got !== null && got > 0 && !over();
      const kept = ok && got! > write * TUNE_GAIN;
      steps.push({ setting, setup, write: ok ? got : null, kept });
      if (kept) {
        best = setup;
        write = got!;
      }
    }
  }
  return over() ? end('time', 'the 2 minutes were up') : end('done', '');
}

// ---- Hashes of files, each kept by size and time ----

export interface HashCache {
  [path: string]: { size: number; mtime: number; hash: string };
}

/** How much of each end of a model file is hashed. */
export const MODEL_ENDS = 4 * 2 ** 20;

/** A hash of a model file: its size, its first and its last MODEL_ENDS bytes (not the whole file). */
export async function modelFileHash(path: string, size: number): Promise<string> {
  const h = createHash('sha256').update(String(size));
  const f = await open(path, 'r');
  try {
    const n = Math.min(MODEL_ENDS, size);
    const head = Buffer.alloc(n);
    await f.read(head, 0, n, 0);
    h.update(head);
    if (size > n) {
      const tail = Buffer.alloc(Math.min(MODEL_ENDS, size - n));
      await f.read(tail, 0, tail.length, size - tail.length);
      h.update(tail);
    }
  } finally {
    await f.close();
  }
  return h.digest('hex').slice(0, 20);
}

/** A hash of every file in a runner's folder (its program and libraries; not its subfolders), names and contents. */
export async function folderHash(dir: string): Promise<string> {
  const names = (await readdir(dir, { withFileTypes: true })).filter(e => e.isFile()).map(e => e.name).sort();
  const h = createHash('sha256');
  for (const name of names) {
    const f = await open(join(dir, name), 'r');
    try {
      h.update(name);
      const buf = Buffer.alloc(4 * 2 ** 20);
      for (let pos = 0; ; ) {
        const { bytesRead } = await f.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        h.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } finally {
      await f.close();
    }
  }
  return h.digest('hex').slice(0, 20);
}

/**
 * The hash of `path` (a file or a folder), from `cache` while its size and time are as they were; worked out with
 * `hash` otherwise and kept. A folder's size and time are those of its newest, biggest-summed files.
 */
export async function cachedHash(cache: HashCache, path: string, hash: (path: string, size: number) => Promise<string>): Promise<{ hash: string; changed: boolean }> {
  const st = await stat(path);
  let size = st.size;
  let mtime = st.mtimeMs;
  if (st.isDirectory()) {
    size = 0;
    for (const e of await readdir(path, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const s = await stat(join(path, e.name));
      size += s.size;
      mtime = Math.max(mtime, s.mtimeMs);
    }
  }
  const had = cache[path];
  if (had && had.size === size && had.mtime === mtime) return { hash: had.hash, changed: false };
  const got = await hash(path, size);
  cache[path] = { size, mtime, hash: got };
  return { hash: got, changed: true };
}

// ---- The store ----

export const RECORDS_FILE = 'speed-records.json';

export class SpeedRecords {
  private records: SpeedRecord[] = [];
  hashes: HashCache = {};
  private saving: Promise<void> = Promise.resolve();
  private file: string;

  private constructor(file: string) {
    this.file = file;
  }

  static async load(dir: string): Promise<SpeedRecords> {
    const s = new SpeedRecords(join(dir, RECORDS_FILE));
    const got = await readData<{ records?: unknown; hashes?: unknown }>(s.file, {});
    s.records = (Array.isArray(got?.records) ? got.records : []).map(cleanRecord).filter((r): r is SpeedRecord => !!r);
    if (got?.hashes && typeof got.hashes === 'object') {
      for (const [k, v] of Object.entries(got.hashes as Record<string, Record<string, unknown>>)) {
        if (v && typeof v.hash === 'string' && Number.isFinite(v.size) && Number.isFinite(v.mtime)) s.hashes[k] = { size: Number(v.size), mtime: Number(v.mtime), hash: v.hash.slice(0, 80) };
      }
    }
    return s;
  }

  all(): SpeedRecord[] {
    return this.records;
  }

  /** The record for `model` under `now` (see pick). */
  lookup(model: string, now: Print): { record: SpeedRecord; fresh: boolean } | null {
    return pick(this.records, model, now);
  }

  /** Keeps a new measurement (see putRecord) and saves. */
  put(rec: Omit<SpeedRecord, 'key'>): SpeedRecord {
    const full = { ...rec, key: printKey(rec.print) };
    this.records = putRecord(this.records, full);
    this.save();
    return full;
  }

  /** Saves (records and the hash cache), one write after another. */
  save(): Promise<void> {
    this.saving = this.saving.then(() => writeAtomic(this.file, JSON.stringify({ records: this.records, hashes: this.hashes }))).catch(e => console.warn(`Speed records could not be saved: ${(e as Error).message}`));
    return this.saving;
  }

  flush(): Promise<void> {
    return this.saving;
  }
}
