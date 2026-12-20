// How fast each model answers, where it runs: the speed of every real answer (tokens written a second, and how fast the
// prompt was read), and speed tests run on purpose (Test speed: one fixed example prompt). A person, a linked PC and a
// model on this PC show their expected speed from these: the average of recent real answers once there are a few, else
// the last test. Kept in data/speed.json, a few dozen figures per model; never a word of what was asked or answered.
import { join } from 'node:path';
import { readData, writeAtomic } from './atomic.ts';

/** One measured answer or test. */
export interface Sample {
  at: string;
  /** Tokens written a second (the answer). */
  write: number;
  /** Tokens written in all: a short answer's speed says little (start-up costs swamp it). */
  tokens: number;
  /** Tokens of the prompt read a second, when the model said. */
  read?: number;
  /** Seconds to the first word, when it was timed (tests are). */
  first?: number;
  /** Seconds from asking to the last word, when it was timed (tests are). */
  total?: number;
  /** Whether a test finished with a real answer (tests only). */
  ok?: boolean;
  /** What the hardware was when a test ran, so a later change in speed can be traced to a change in the PC. */
  snap?: Snap;
  /** The model as it ran. */
  model?: ModelInfo;
}

/** The PC at the moment of a test. Every field is optional: a linked PC tells only what its hello carries. */
export interface Snap {
  node?: string;
  gpu?: string;
  vram?: string;
  driver?: string;
  cpu?: string;
  ram?: string;
}

/** The model as a test ran it. */
export interface ModelInfo {
  name?: string;
  quant?: string;
  ctx?: number;
  backend?: string;
}

const text = (v: unknown, max = 120) => (typeof v === 'string' ? v.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, max) : '');
function cleanGroup<T extends object>(raw: unknown, keys: (keyof T & string)[]): T | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    const v = (raw as Record<string, unknown>)[k];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.round(v);
    else if (text(v)) out[k] = text(v);
  }
  return Object.keys(out).length ? (out as T) : undefined;
}

/** The quantisation named in a model's file name ("Q4_K_M", "UD-Q2_K_XL", "IQ3_XS", "F16"); '' when it does not say. */
export const quantOf = (name: string) => /(?:^|[-_.\s])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|BF16|F16|F32))(?=$|[-_.\s])/i.exec(name)?.[1].toUpperCase() ?? '';

export interface Track {
  /** The model's name, as shown. */
  name: string;
  /** Where it ran, in words ("this PC", or the linked PC's name). */
  where: string;
  answers: Sample[];
  tests: Sample[];
}

/** What a row shows: the expected speed and where the figure comes from, plus the last answers for the chart. */
export interface Summary {
  name: string;
  where: string;
  /** Expected tokens written a second (null: not measured yet). */
  expect: number | null;
  /** 'answers' = the average of recent real answers; 'test' = the last speed test. */
  basis: 'answers' | 'test' | null;
  /** The average of the recent real answers, and how many. */
  average: { write: number; read: number | null; n: number } | null;
  /** The last speed test: the baseline. */
  test: Sample | null;
  /** Up to 20 recent real answers, oldest first, for the chart. */
  recent: Sample[];
  /** The kept speed tests, newest first, each with the hardware and model it ran on (the results history). */
  history: Sample[];
}

/** The fixed example prompt of a speed test (about 150 words: long enough to measure, short enough to wait for). */
export const TEST_PROMPT = 'Write about 150 words on why people bake their own bread. Plain sentences, no headings.';
export const TEST_TOKENS = 220;

const KEEP_ANSWERS = 40;
const KEEP_TESTS = 10;
/** Answers this short are not counted: the start-up cost swamps their speed. */
export const MIN_TOKENS = 24;
/** Real answers needed before their average is trusted over a test. */
export const MIN_ANSWERS = 3;
/** Real answers older than this no longer count (a driver, a setting or the card may have changed). */
const FRESH_MS = 30 * 86_400_000;

/** The key of a model where it runs: on this PC by its file id, on a linked PC by that PC's id and the model's name. */
export const hereKey = (modelId: string) => `here|${modelId}`;
export const pcKey = (pcId: string, model: string) => `pc:${pcId}|${model}`;

const round1 = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** A figure that can be kept: a real speed, enough tokens for it to mean something. */
export function cleanSample(s: Partial<Sample> | null | undefined, at = new Date().toISOString()): Sample | null {
  const write = Number(s?.write);
  const tokens = Math.round(Number(s?.tokens) || 0);
  if (!(write > 0 && write < 10_000) || tokens < MIN_TOKENS) return null;
  const read = Number(s?.read);
  const first = Number(s?.first);
  const total = Number(s?.total);
  const snap = cleanGroup<Snap>(s?.snap, ['node', 'gpu', 'vram', 'driver', 'cpu', 'ram']);
  const model = cleanGroup<ModelInfo>(s?.model, ['name', 'quant', 'ctx', 'backend']);
  return {
    at: typeof s?.at === 'string' ? s.at : at,
    write: round1(write),
    tokens,
    ...(read > 0 && read < 1_000_000 ? { read: round1(read) } : {}),
    ...(first >= 0 && first < 3600 ? { first: round1(first) } : {}),
    ...(total > 0 && total < 86_400 ? { total: round1(total) } : {}),
    ...(typeof s?.ok === 'boolean' ? { ok: s.ok } : {}),
    ...(snap ? { snap } : {}),
    ...(model ? { model } : {}),
  };
}

/** The summary of one track at `now`: expected = the average of fresh real answers once there are a few, else the last test. */
export function summarise(t: Track | undefined, now = Date.now()): Summary | null {
  if (!t) return null;
  const fresh = t.answers.filter(a => now - Date.parse(a.at) < FRESH_MS).slice(-20);
  const reads = fresh.map(a => a.read).filter((x): x is number => typeof x === 'number');
  const average = fresh.length ? { write: round1(mean(fresh.map(a => a.write))), read: reads.length ? Math.round(mean(reads)) : null, n: fresh.length } : null;
  const test = t.tests.at(-1) ?? null;
  const fromAnswers = average && average.n >= MIN_ANSWERS;
  return {
    name: t.name,
    where: t.where,
    expect: fromAnswers ? average!.write : test ? test.write : average ? average.write : null,
    basis: fromAnswers ? 'answers' : test ? 'test' : average ? 'answers' : null,
    average,
    test,
    recent: t.answers.slice(-20),
    history: [...t.tests].reverse(),
  };
}

export class Speeds {
  private all: Record<string, Track> = {};
  private file: string;
  private saving: Promise<void> = Promise.resolve();
  private saveFailed = false;
  /** Keys (or 'pc:<id>|' starts) being speed-tested now: their answers count as the test, not as real answers. */
  testing = new Set<string>();

  private constructor(dir: string) {
    this.file = join(dir, 'speed.json');
  }

  static async load(dir: string): Promise<Speeds> {
    const s = new Speeds(dir);
    {
      const got = await readData<Record<string, Track> | null>(s.file, null);
      if (got && typeof got === 'object' && !Array.isArray(got)) {
        for (const [k, t] of Object.entries(got)) {
          if (!t || typeof t !== 'object') continue;
          const clean = (xs: unknown) => (Array.isArray(xs) ? xs.map(x => cleanSample(x as Sample)).filter((x): x is Sample => !!x) : []);
          s.all[k] = { name: String(t.name ?? ''), where: String(t.where ?? ''), answers: clean(t.answers).slice(-KEEP_ANSWERS), tests: clean(t.tests).slice(-KEEP_TESTS) };
        }
      }
    }
    return s;
  }

  /** Keeps one figure (a real answer, or a test) for a model where it ran. Returns false when it was too small to count. */
  add(key: string, name: string, where: string, sample: Partial<Sample>, kind: 'answer' | 'test'): boolean {
    const s = cleanSample(sample);
    if (!s || !key) return false;
    if (kind === 'answer' && [...this.testing].some(k => key.startsWith(k))) return false;
    const t = (this.all[key] ??= { name, where, answers: [], tests: [] });
    t.name = name || t.name;
    t.where = where || t.where;
    if (kind === 'test') t.tests = [...t.tests, s].slice(-KEEP_TESTS);
    else t.answers = [...t.answers, s].slice(-KEEP_ANSWERS);
    // True means it counts (kept in memory). A save that fails is said in the log, once until a save works again
    // (audit F1: it was dropped without a word).
    this.saving = this.saving.then(() => writeAtomic(this.file, JSON.stringify(this.all))).then(() => {
      this.saveFailed = false;
    }, (e: Error) => {
      if (!this.saveFailed) console.warn(`Speed figures could not be saved (${this.file}): ${e.message}. They are kept until TOMLIN closes.`);
      this.saveFailed = true;
    });
    return true;
  }

  get(key: string): Summary | null {
    return summarise(this.all[key]);
  }

  /** The expected speed only (a row's "about 12 tokens a second"). */
  expect(key: string): number | null {
    return this.get(key)?.expect ?? null;
  }

  /**
   * A linked PC's figures (pc:<from>|...) moved to another id (its old card taken over): a model the new id has figures
   * for already keeps both, the old ones first. Gives how many were moved.
   */
  movePc(from: string, to: string): number {
    if (!from || !to || from === to) return 0;
    const start = pcKey(from, '');
    let moved = 0;
    for (const k of Object.keys(this.all).filter(x => x.startsWith(start))) {
      const t = this.all[k];
      const key = pcKey(to, k.slice(start.length));
      const have = this.all[key];
      this.all[key] = have ? { name: have.name || t.name, where: have.where || t.where, answers: [...t.answers, ...have.answers].slice(-KEEP_ANSWERS), tests: [...t.tests, ...have.tests].slice(-KEEP_TESTS) } : t;
      delete this.all[k];
      moved++;
    }
    if (moved) this.saving = this.saving.then(() => writeAtomic(this.file, JSON.stringify(this.all))).catch((e: Error) => console.warn(`Speed figures could not be saved (${this.file}): ${e.message}.`));
    return moved;
  }

  /** Waits for the last write (tests). */
  flush(): Promise<void> {
    return this.saving;
  }
}
