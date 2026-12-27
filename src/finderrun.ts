// The speed finder's run (src/speedfinder.ts has its rules): each try is loaded with its setup in memory only (nothing
// is saved), warmed, timed with the same prompts, and at the end, after Stop or after a fault, the PC is put back as
// it was. The loading, asking and measuring are passed in (src/server/finder.ts on a real PC; a stand-in in
// test/finderrun.test.ts).
import { onDiskSpread, paceOf, recommend, sameWords, TOKENS, type Result, type Setup } from './speedfinder.ts';
import type { RunOptions } from './store.ts';

const GB = 2 ** 30;

/** Shared card memory (Windows' "borrowed") a row may hold beyond the yardstick's before it counts toward a spill. */
export const SPILL_GROWTH = 0.3 * GB;
/** A row with that growth writing under this share of the best row's speed went over the card's edge. */
export const SPILL_SLOWER = 0.7;
/** Card memory left free over which a row cannot have spilled, whatever it borrowed. */
export const SPILL_FREE = 1 * GB;

/**
 * A row that spilled over the card into shared memory: Windows quietly moved card memory to RAM (the driver's fallback,
 * no out-of-memory error) and the speed fell. Its runner borrowed more than the yardstick's by over SPILL_GROWTH, and it
 * wrote under 70% of the best row (Qwen 4 on the 3060, 14 Dec 2026: 15.7 tok/s at 23 layers' experts in RAM against
 * 27.5 at 25). A file read whole into RAM (-lm none) is not a spill: llama.cpp's CUDA build pins the host RAM that holds
 * the CPU-side weights, and Windows counts pinned memory as the card's shared memory (a row read whole showed 14.0 GB
 * borrowed against 0.56 GB for the mapped yardstick, with the same card use, Dec 2026).
 */
export function spilledRow(row: { run: RunOptions; borrowed: number | null; write: number | null; pace?: number | null; cardFree?: number | null }, a: { run: RunOptions; borrowed: number | null }, best: number): boolean {
  if (row.run.load === 'whole' && a.run.load !== 'whole') return false;
  // A card with over 1 GB left free has not spilled: the borrowed RAM is pinned host memory for the weights kept in RAM
  // (more of it the more experts are in RAM, now that Auto reads the file in). The Z820's every-expert-in-RAM rows were
  // marked spilled with 6-7 GB of the card free and 15-17 GB borrowed (18 Dec 2026).
  if (typeof row.cardFree === 'number' && row.cardFree > SPILL_FREE) return false;
  // Judged on the speed rows are ranked by (Y4: the median of the prompts), against `best` on the same measure.
  const speed = row.pace ?? row.write;
  if (row.borrowed === null || a.borrowed === null || speed === null) return false;
  return row.borrowed > a.borrowed + SPILL_GROWTH && speed < best * SPILL_SLOWER;
}

/** The speed a row is ranked by (Y4): the median of its prompts, the write prompt for a row without one. */
const rankSpeed = (r: { pace: number | null; write: number | null }) => r.pace ?? r.write;

/**
 * The model the finder holds now: the one under test while its test runs, else one it has unloaded for a moment and is
 * loading again (the put back after a test, or Go with this config / Undo). A node keeps its "loaded for a linked PC"
 * mark on it meanwhile (src/jobrun/node.ts): without this, the gap between unload and load read as "gone", the mark was
 * lost, and the model loaded again stayed for good, never dropped after 10 minutes and never making way (P1-4).
 */
export function finderHolds(job: { model: string; run: { state: string } | null } | null, reloading: ReadonlySet<string>): string | null {
  if (job && (!job.run || job.run.state === 'running')) return job.model;
  return reloading.values().next().value ?? null;
}

/**
 * Waits after a try's runner has ended until Windows has handed its memory back: free RAM read every `stepMs`, done
 * when it has risen less than `still` over the last `quiet` readings, or when it reaches `enough`, or after `maxMs`.
 * Ending a runner waits only a moment (src/pane.ts), and a 150 GB one takes Windows far longer to give back: the
 * next try's room check then saw the last one's memory as used and refused it (DeepSeek on Worker PC, 13 Dec 2026:
 * "needs about 160.4 GB, only 144.5 GB is free" on a 224 GB PC, three setups of four not tried). The free bytes at the end.
 */
export async function settleFree(o: { read: () => number; sleep: (ms: number) => Promise<void>; enough?: number; stepMs?: number; quiet?: number; still?: number; maxMs?: number; stopped?: () => boolean }): Promise<number> {
  const step = o.stepMs ?? 1000;
  const quiet = o.quiet ?? 3;
  const still = o.still ?? 0.5 * GB;
  const tries = Math.ceil((o.maxMs ?? 90_000) / step);
  const seen = [o.read()];
  for (let i = 0; i < tries; i++) {
    const now = seen[seen.length - 1];
    if (o.enough !== undefined && now >= o.enough) return now;
    if (seen.length > quiet && now - seen[seen.length - 1 - quiet] < still) return now;
    if (o.stopped?.()) return now;
    await o.sleep(step);
    seen.push(o.read());
  }
  return seen[seen.length - 1];
}

export interface FinderDeps {
  /** Loads the model with this setup (not saved). Seconds to load, or the runner's own words why not. */
  load: (run: RunOptions) => Promise<{ seconds: number } | { error: string }>;
  /**
   * One answer to a fixed prompt, with llama-server's own timings. 'chat': the write prompt asked the way a chat asks
   * (streamed, with the file tools and the chat's sampling, through the chat's own code), so the two can be set side by side.
   */
  ask: (kind: 'warm' | 'write' | 'read' | 'code' | 'chat') => Promise<{ text: string; write: number; read: number; firstWord: number; accepted: number | null }>;
  /** What the runner holds now; cardFree null without a card. */
  memory: () => Promise<{ cardBytes: number; ramBytes: number; borrowed: number; cardFree: number | null }>;
  ramFit: (run: RunOptions) => 'ok' | 'tight' | 'no';
  /** The model as it was before the test: loaded again with its saved setup if it was loaded, else let go. */
  putBack: () => Promise<void>;
}

export interface RowRun extends Setup {
  state: 'waiting' | 'running' | 'done' | 'failed' | 'not tried';
  why: string;
  write: number | null;
  read: number | null;
  copy: number | null;
  /** Writing speed on the code prompt (a guessing trick often gains more there than on prose). */
  code: number | null;
  /** Writing speed of the write prompt asked as a chat asks it (streamed, tools offered); null when it could not be timed. */
  chat: number | null;
  firstWord: number | null;
  loadSeconds: number | null;
  cardBytes: number | null;
  ramBytes: number | null;
  borrowed: number | null;
  cardFree: number | null;
  accepted: number | null;
  sameWords: boolean | null;
  spilled: boolean;
  ramFit: 'ok' | 'tight' | 'no';
  /** Loaded much slower than row a: read from disk, so its figure may be low. */
  slowLoad: boolean;
  /** Y3: the headline and ranking speed, the median of write, copy, code and chat (src/speedfinder.ts paceOf). */
  pace: number | null;
  /** Y3: the prompts split far apart (src/speedfinder.ts onDiskSpread): parts of the model are still on the disk. */
  onDisk: boolean;
}

export interface FinderRun {
  state: 'running' | 'done' | 'stopped' | 'failed';
  said: string;
  now: string;
  rows: RowRun[];
  best: string | null;
  keep: boolean;
  why: Record<string, string>;
  /** Full: row a measured again at the end moved more than 10% (something else was running?). */
  drift: boolean;
  /** The recommended setup started again the way a chat starts it (null: the test did not get that far). */
  check: CheckRun | null;
  /**
   * Seconds the first load took, the one that reads the file into memory before any row (often most of a big model's
   * test when it comes off a disk: about 15 minutes for Flash Next and DeepSeek on the Z820, 25 Dec 2026). Absent
   * until it is done, and when it did not load.
   */
  firstLoad?: number;
}

/** How a model's file is read (RunOptions.load; 'auto': not set). */
export type LoadWay = 'auto' | 'resident' | 'lazy' | 'whole';
export const LOAD_WORDS: Record<LoadWay, string> = { auto: 'Auto', resident: 'lazy mode off', lazy: 'lazy mode on', whole: 'the whole file read into RAM at the start' };

/**
 * The check after the rows: the recommended setup started fresh, with no warm-up, and asked twice as a chat asks (new
 * words, the chat's sampling). The rows are each warmed first and measured on a fixed prompt, so a setup can win them
 * and still write slower in a real chat (Qwen 4 on Worker PC: 26 t/s in the test, 10-14 in chats, Dec 2026). When the
 * chat falls under CHECK_SHORT of the test's figure, the other ways of reading the file are tried the same way, and one
 * that writes clearly faster (CHECK_GAIN) is recommended in its place.
 */
export interface CheckRun {
  /** The row checked: the one the rows' own figures recommended. */
  row: string;
  /** That row's figure in the test (the slower of its fixed-prompt and chat-ask speeds). */
  expect: number;
  /** The two chat asks straight after the fresh start: the first and the second (null: not timed). */
  first: number | null;
  then: number | null;
  /** The other ways of reading the file, tried because the chat fell short: the slower of their two chat asks. */
  tried: { load: LoadWay; chat: number | null; why: string }[];
  /** ok: within CHECK_SHORT of the test; short: under it, and no other way did clearly better; fixed: another way did,
   *  and is recommended (row `check-<way>`); stopped: Stop, a fault or the time limit cut it off. */
  verdict: 'ok' | 'short' | 'fixed' | 'stopped';
  said: string;
}
export const CHECK_SHORT = 0.85;
export const CHECK_GAIN = 1.1;

export const LIMIT_MS = 45 * 60_000;

/** The write prompt: new text (src/speed.ts TEST_PROMPT is the same kind; this one is fixed here so rows compare). */
export const WRITE_PROMPT = 'Write about 150 words on why people bake their own bread at home. Plain sentences, no lists, no headings.';

/** The code prompt: a small program, where a guessing trick often gains more than on prose (code repeats its words). */
export const CODE_PROMPT = 'Write a JavaScript function parseCsvLine(line) that splits one line of CSV into an array of fields. A quoted field may hold commas and doubled quotes (""). Add short comments, then three example calls with their results as comments. Code only.';

/** The read prompt: a passage TOMLIN wrote itself (about 800 tokens), then a copy with one word changed. */
export const READ_PROMPT = `Read this passage, then do what the last line asks.

Marsh Lane Hardware has been the shop at the corner of Marsh Lane and Station Road for forty-one years. The shop opens at half past seven on weekdays, because the builders who work on the new houses past the river like to collect nails, screws and sandpaper before their day starts. On Saturdays the shop opens at eight and closes at one, and the owner says the morning rush on a Saturday is the busiest three hours of the week. Inside, the shop is long and narrow, with a counter at the back and shelves on both walls that reach almost to the ceiling. A ladder on wheels runs along the left wall, and only the staff are allowed to climb it.

The shop sells more than tools. There are paint tins in every colour the supplier makes, garden hoses, light bulbs, mouse traps, extension leads, bird seed and a small rack of seeds for vegetables that sells out every spring. Customers often say that if the shop does not stock something, it probably does not exist. That is not quite true, but the owner keeps a notebook behind the counter where people can write down what they could not find, and every month she reads it and orders the things that appear more than twice.

Three people work in the shop. The owner, Ruth, started as a Saturday helper when she was fifteen and bought the business from the man who trained her. Her nephew Daniel works the mornings and handles deliveries in a white van that has the name of the shop painted on both doors. The third member of staff, a retired carpenter called Owen, comes in three afternoons a week. He cuts timber to size on an old saw in the yard behind the shop, and he gives free advice to anyone who asks how to hang a door or fix a dripping tap. Some customers come in only to talk to him.

The shop has changed in small ways over the years. A card machine sits beside the old till, which still works and is kept for the days when the network fails. The shop has a website with its opening hours and a telephone number, but nothing can be ordered online, and Ruth says that is on purpose: people should see a hinge before they buy it. In winter the shop sells firewood and grit for icy paths, and in summer it sells deck chairs and barbecue charcoal. Each change of season means a weekend of moving shelves.

Other shops on the street have closed. The bakery became a phone repair counter, and the bank became a coffee house. Ruth thinks the hardware shop survives because it does something a warehouse cannot: it sells one screw if one screw is all you need, and someone will tell you which one. The council gave the shop a small award last year for serving the town, and the certificate hangs above the counter beside a photograph of the shop on its first day, with its first owner standing in the doorway in a brown coat.

Next year the lease comes up for renewal. The landlord has said he wants to keep the shop, and Ruth has plans to repaint the front in dark green and to fix the sign, which has been missing a letter since a storm two winters ago. Daniel wants to add a shelf of small electrical parts for people who repair their own radios and lamps. Owen says he will keep coming in as long as his knees allow, and that the saw in the yard will outlast all of them.

Copy the first paragraph back with every "shop" changed to "store". Write nothing else.`;

/** The body every row is sent: the same prompt, temperature 0 and a fixed seed, thinking off, the prompt read again each time. */
export function request(kind: 'warm' | 'write' | 'read' | 'code') {
  return {
    messages: [{ role: 'user', content: kind === 'read' ? READ_PROMPT : kind === 'code' ? CODE_PROMPT : WRITE_PROMPT }],
    max_tokens: kind === 'warm' ? TOKENS.warm : kind === 'write' ? TOKENS.write : kind === 'code' ? TOKENS.code : TOKENS.copy,
    temperature: 0,
    seed: 42,
    cache_prompt: false,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
  };
}

/**
 * The runner a chosen row's saved setup was found with: the row's own (a row held to a runner), else what the last
 * start ran on (a row on Auto).
 */
export const foundRunner = (row: { runner?: string }, last: { runner?: string; device: string } | null): string =>
  row.runner || last?.runner || last?.device || 'cpu';

/** llama-server's answer and timings: the text, writing and reading speed, seconds to the first word, guesses kept. */
export function timingsOf(json: unknown): { text: string; write: number; read: number; firstWord: number; accepted: number | null } {
  const j = (json && typeof json === 'object' ? json : {}) as { choices?: { message?: { content?: unknown } }[]; timings?: Record<string, unknown> };
  const t = j.timings ?? {};
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const drafted = n(t.draft_n);
  return {
    text: String(j.choices?.[0]?.message?.content ?? ''),
    write: Math.round(n(t.predicted_per_second) * 10) / 10,
    read: Math.round(n(t.prompt_per_second) * 10) / 10,
    firstWord: Math.round(n(t.prompt_ms) / 100) / 10,
    accepted: drafted ? Math.round((n(t.draft_n_accepted) / drafted) * 100) / 100 : null,
  };
}

/**
 * A start fault that may pass if the same setup is loaded again after a short wait: the runner stopped by itself or
 * crashed, the card's driver reset ("device lost"), or the last runner's memory not yet handed back. Running out of
 * memory, a damaged file or a kind of model the runner cannot read fails the same way again, and a load can take ten
 * minutes, so those are not tried again. Read from the plain words src/llama.ts whyItFailed gives (and the room check's).
 */
export function mayPass(error: string): boolean {
  if (/ran out of (free )?memory|out of memory|not enough memory|allocat|damaged|incomplete|newer than the runner|cannot read|not there any more|chat format|has none/i.test(error)) return false;
  return /stopped while opening|stopped by itself|crash|device lost|device_lost|driver reset|only [\d.]+ GB is free|not yet|handed back|exited/i.test(error);
}

/** The start ran out of memory: on the card ('card'), in RAM ('ram'), or something else (null). */
export function memoryFault(error: string): 'card' | 'ram' | null {
  if (!/ran out of (free )?memory|out of memory|not enough memory|failed to allocate|unable to allocate|allocation of size \d+ failed/i.test(error)) return null;
  return /graphics card|card memory|on the card|the card|vram|gpu|cuda|vulkan/i.test(error) && !/\(RAM\)/.test(error) ? 'card' : 'ram';
}

/** A start fault's first sentence, without "This model did not load:" (the row says that itself). */
const reasonOf = (error: string) => {
  const s = error.replace(/^This model did not load:\s*/i, '').trim();
  const end = s.search(/\.\s/);
  return (end > 0 ? s.slice(0, end) : s.replace(/\.$/, '')).trim();
};

/** The wait before a start that failed in a way that may pass is tried once more. */
export const RETRY_MS = 5000;

/** The longest a try's start is waited for (src/server/finder.ts load). */
export const LOAD_WAIT_MS = 15 * 60_000;

/**
 * A start still loading when the wait ran out: said so (not "It did not load this way"), and worded to pass mayPass
 * ("not yet"), as the first read of a big file from a hard disk can take that long and the second read is from memory
 * (Qwen3.8-Flash-Next on the Z820, Dec 2026: row a's start ran out the wait, the next row loaded in a few minutes).
 */
export const stillLoading = (ms: number) => `It was still loading after ${Math.round(ms / 60_000)} minutes, so it is not yet loaded (the first read of a big file from a slow disk can take that long)`;

/** The longest one timed answer is waited for (src/server/finder.ts ask). */
export const ANSWER_LIMIT_MS = 15 * 60_000;

/**
 * Aborts `ac` after `ms`. `fault(e)` turns the abort it caused into words that say so ("This operation was aborted"
 * says nothing: a Copy-ahead row on Qwen3.5-35B gave no answer for 15 minutes, Dec 2026); Stop's own abort and any other
 * fault are passed on as they are.
 */
export function answerLimit(ac: AbortController, ms: number) {
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    ac.abort();
  }, ms);
  return {
    clear: () => clearTimeout(timer),
    fault: (e: unknown): unknown => (late ? new Error(`its answer did not end within ${Math.round(ms / 60_000)} minutes, so it was cut off (the runner may hang on this setup)`) : e),
  };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** How many settings differ from row a's (the yardstick's). */
const changes = (a: RunOptions, b: RunOptions) => new Set([...Object.keys(a), ...Object.keys(b)].filter(k => k !== 'found' && JSON.stringify((a as unknown as Record<string, unknown>)[k]) !== JSON.stringify((b as unknown as Record<string, unknown>)[k]))).size;
const trick = (r: RunOptions) => !!r.draft || r.spec === 'ngram' || r.spec === 'mtp';

/**
 * Runs the rows (row a first). `plan`, when given, picks the rows again once the model is loaded as it is now (its
 * start read: what it holds on the card), in place of `rows`. `stopped` is asked between steps; `again` (Full) measures row a once more at the end;
 * `onChange` is told after each step. Never throws: a fault ends the run as failed, with the PC put back.
 * Row a that does not load (the PC changed since it was saved: a second card Auto now spreads it over) is a failed row,
 * not the end of the test: `rescue` adds rows made for an out-of-memory fault (src/speedfinder.ts rescueRows), and the
 * first row that loads is the yardstick in its place.
 */
export async function runFinder(o: { rows: Setup[]; plan?: (mem: { cardBytes: number; ramBytes: number; borrowed: number; cardFree: number | null }) => Setup[]; rescue?: (fault: 'card' | 'ram') => Setup[]; deps: FinderDeps; stopped?: () => boolean; again?: boolean; clock?: () => number; sleep?: (ms: number) => Promise<void>; onChange?: (run: FinderRun) => void }): Promise<FinderRun> {
  const clock = o.clock ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  const start = clock();
  const d = o.deps;
  const blank = { why: '', write: null, read: null, copy: null, code: null, chat: null, firstWord: null, loadSeconds: null, cardBytes: null, ramBytes: null, borrowed: null, cardFree: null, accepted: null, sameWords: null, spilled: false, ramFit: 'ok' as const, slowLoad: false, pace: null, onDisk: false };
  const run: FinderRun = { state: 'running', said: '', now: 'Loading the model once, to read its file into memory…', rows: o.rows.map(s => ({ ...s, ...blank, why: '', state: 'waiting' })), best: null, keep: false, why: {}, drift: false, check: null };
  const tell = () => o.onChange?.(run);
  const stopped = () => o.stopped?.() === true;
  let a = run.rows[0];
  let aText = '';

  const measure = async (row: RowRun): Promise<void> => {
    row.state = 'running';
    run.now = `Loading: ${row.name}…`;
    tell();
    const l = await d.load(row.run);
    if ('error' in l) {
      row.state = 'failed';
      row.why = l.error;
      return;
    }
    row.loadSeconds = l.seconds;
    if (row !== a && a.loadSeconds && l.seconds > a.loadSeconds * 2) row.slowLoad = true;
    run.now = `Measuring: ${row.name}…`;
    tell();
    await d.ask('warm');
    const first = await d.ask('write');
    const second = await d.ask('write');
    const writes = [first.write, second.write];
    if (Math.abs(first.write - second.write) > 0.1 * Math.max(first.write, second.write)) writes.push((await d.ask('write')).write);
    const read = await d.ask('read');
    const code = await d.ask('code');
    // Asked as a chat asks: one of the prompts the row is ranked by (paceOf); a fault here does not spoil the row.
    const chat = stopped() ? null : await d.ask('chat').catch(() => null);
    const mem = await d.memory();
    Object.assign(row, { write: median(writes), read: read.read, copy: read.write, code: code.write, chat: chat?.write ?? null, firstWord: first.firstWord, accepted: first.accepted ?? read.accepted, cardBytes: mem.cardBytes, ramBytes: mem.ramBytes, borrowed: mem.borrowed, cardFree: mem.cardFree, ramFit: d.ramFit(row.run) });
    row.pace = paceOf(row);
    row.onDisk = onDiskSpread(row, trick(row.run));
    if (row === a) aText = first.text;
    else if (trick(row.run) && aText) row.sameWords = sameWords(aText, first.text);
    // Whether it spilled is judged once every row is measured (spilledRow: against the best row's speed).
    row.state = 'done';
  };

  // Why row a (the setup saved now) did not load; '' when it did.
  let lost = '';
  try {
    // The file read into memory once, so no row pays for reading it from disk. Told first, so the page (and a linked PC
    // asking for the state) says so for those minutes, not only that the test is starting.
    tell();
    const loadFrom = clock();
    let warm = await d.load(a.run);
    // A fault that may pass (the runner stopped by itself, memory not yet handed back) is tried once more after a
    // moment; one that fails the same way every time (out of memory, a damaged file) is not, as a load can take minutes.
    if ('error' in warm && mayPass(warm.error) && !stopped()) {
      run.now = 'It did not load: trying once more in a moment…';
      tell();
      await sleep(RETRY_MS);
      if (!stopped()) warm = await d.load(a.run);
    }
    if (!('error' in warm)) run.firstLoad = Math.round((clock() - loadFrom) / 100) / 10;
    if ('error' in warm) {
      if (stopped()) throw new Error(warm.error);
      // The saved setup does not load now (sized before the PC changed: a second card that Auto now spreads it over ran
      // out of memory, Dec 2026). A failed row, not the end of the test: the other rows may load.
      lost = reasonOf(warm.error);
      a.state = 'failed';
      const fault = memoryFault(warm.error);
      // Only running out of memory points at the PC having changed; a slow first load or a crash does not.
      a.why = `Your saved setup does not load now: ${lost}${fault ? ' (have the cards or RAM changed?)' : ''}`;
      if (fault && o.rescue) {
        const fresh = o.rescue(fault).filter(s => !run.rows.some(r => r.id === s.id || JSON.stringify(r.run) === JSON.stringify(s.run)));
        run.rows.splice(1, 0, ...fresh.map(s => ({ ...s, ...blank, why: s.why, state: 'waiting' as const })));
      }
      tell();
      // The next row that loads reads the file in, and is the yardstick every row is compared with in row a's place.
      // (The rows are not picked again from what it holds: that reading is of row a loaded.)
      let first: RowRun | undefined;
      for (const row of run.rows.slice(1)) {
        if (stopped() || clock() - start >= LIMIT_MS) break;
        // A sweep step after the first, and a row that follows the sweep, wait for the sweep.
        if ((row.sweep ?? 0) > 0 || row.follows === 'sweep') continue;
        run.now = `Loading: ${row.name}…`;
        tell();
        const l = await d.load(row.run);
        if (!('error' in l)) {
          first = row;
          break;
        }
        row.state = 'failed';
        row.why = l.error;
        tell();
      }
      if (!first) throw new Error(stopped() ? 'stopped' : `${a.why} No other setup loaded either.`);
      await d.ask('warm');
      a = first;
    } else {
      await d.ask('warm');
      if (o.plan) {
        const planned = o.plan(await d.memory());
        run.rows = planned.map(s => ({ ...s, ...blank, why: '', state: 'waiting' }));
        tell();
      }
      a = run.rows[0];
    }
    for (const row of run.rows) {
      // Row a that did not load, or a row that failed to load while the yardstick was found.
      if (row.state === 'failed') continue;
      if (stopped()) {
        row.state = 'not tried';
        row.why = 'Stopped before this one.';
        continue;
      }
      if (clock() - start >= LIMIT_MS) {
        row.state = 'not tried';
        row.why = 'Not tried (time limit: 45 minutes).';
        continue;
      }
      // A sweep step after one that failed (or left the card too full) would only fail harder.
      if (row.sweep !== undefined && row.sweep > 0) {
        const before = run.rows.find(r => r.sweep === row.sweep! - 1);
        if (before && (before.state !== 'done' || (before.cardFree !== null && before.cardFree < 0.5 * GB))) {
          row.state = 'not tried';
          row.why = 'Not tried: the step before did not fit on the card.';
          continue;
        }
      }
      // A row that follows the sweep takes the best step's N (fastest that loaded), plus its own.
      // A step that spilled over the card is not the best, however it compares. Row a at N on Auto (a sweep step with
      // no N of its own) being the best leaves the row's own N.
      if (row.follows === 'sweep') {
        const top = Math.max(0, ...run.rows.filter(r => r.state === 'done' && rankSpeed(r)).map(r => rankSpeed(r)!));
        const best = run.rows.filter(r => r.sweep !== undefined && r.state === 'done' && r.write && (r === a || !spilledRow(r, a, top))).sort((x, y) => rankSpeed(y)! - rankSpeed(x)!)[0];
        if (best?.run.place === 'layers' && best.run.moeCpu !== undefined) row.run = { ...row.run, place: 'layers', moeCpu: best.run.moeCpu + (row.plus ?? 0) };
      }
      // A row whose model stops part-way (a card driver that resets, "device lost") fails alone: the next row loads afresh.
      // The yardstick (row a, or the first row that loaded in its place) is the measure every row is judged by, so its
      // fault still ends the test; two such faults end it too, so a
      // card that keeps resetting is not asked again and again.
      if (row === a) await measure(row);
      else {
        try {
          await measure(row);
        } catch (e) {
          if (stopped()) throw e;
          row.state = 'failed';
          row.why = `It stopped part-way: ${(e as Error).message}`;
          if (run.rows.filter(r => r.why.startsWith('It stopped part-way')).length >= 2) throw new Error(`two setups stopped part-way (${(e as Error).message})`);
        }
      }
      tell();
    }
    if (o.again && !stopped() && a.state === 'done' && clock() - start < LIMIT_MS) {
      run.now = 'Measuring what you have once more…';
      tell();
      const again: RowRun = { ...a, ...blank, state: 'waiting' };
      const l = await d.load(a.run);
      if (!('error' in l)) {
        await d.ask('warm');
        const w = median([(await d.ask('write')).write, (await d.ask('write')).write]);
        again.write = w;
        if (a.write && Math.abs(w - a.write) > 0.1 * a.write) run.drift = true;
      }
    }
    run.state = stopped() ? 'stopped' : 'done';
  } catch (e) {
    // Stop cuts off the answer being timed: that is a stop, not a fault.
    run.state = stopped() ? 'stopped' : 'failed';
    if (run.state === 'failed') run.said = `The test stopped: ${(e as Error).message}`;
    for (const r of run.rows) if (r.state === 'waiting' || r.state === 'running') {
      r.state = 'not tried';
      r.why = run.state === 'stopped' ? 'Stopped before this one finished.' : 'Not tried: the test stopped.';
    }
  }
  // Y4: a row is ranked by the median of its prompts (paceOf: write, copy, code, chat), not the write prompt alone. The
  // fixed prompt alone said 26 t/s for a setup whose chats wrote 10-14 (Qwen 4, Worker PC, Dec 2026); the slower of
  // write and chat (the rule before) hid MTP, which wrote 33-36 on copy, code and chat and 23.7 on write (Z820, 18 Dec).
  const honest = (r: RowRun) => r.pace ?? r.write;
  const top = Math.max(0, ...run.rows.filter(r => r.state === 'done' && rankSpeed(r)).map(r => rankSpeed(r)!));
  for (const r of run.rows) if (r !== a && r.state === 'done') r.spilled = spilledRow(r, a, top);
  const results: Result[] = run.rows.map(r => ({ id: r.id, ok: r.state === 'done', write: honest(r), read: r.read, cardFree: r.cardFree, spilled: r.spilled, ramFit: r.ramFit, sameWords: r.sameWords, cache: r.run.cache, changes: changes(a.run, r.run) }));
  const rec = recommend(results, a.id);
  // The yardstick not measured (the test stopped before it): nothing to compare with, so nothing is recommended.
  const measured = a.state === 'done';
  if (lost && run.rows[0]?.id === 'a') rec.why.a = 'it does not load now';
  Object.assign(run, { best: measured ? rec.best || null : null, keep: measured && rec.keep, why: rec.why });

  // The check (CheckRun): the recommended setup started the way a chat starts it.
  const picked = run.rows.find(r => r.id === run.best && r.state === 'done');
  // The check asks as a chat asks, so it is held to the row's own chat figure (the median of the prompts can sit above
  // it: a trick's fast copy prompt); a row without one, to its rank figure.
  const expect = picked ? (picked.chat !== null && picked.chat > 0 ? Math.min(picked.chat, honest(picked) ?? picked.chat) : honest(picked)) : null;
  if (run.state === 'done' && picked && expect) {
    const c: CheckRun = { row: picked.id, expect, first: null, then: null, tried: [], verdict: 'stopped', said: '' };
    run.check = c;
    // Still running while it checks: the model stays held (finderHolds), and a caller waiting for the end keeps waiting.
    run.state = 'running';
    const out = () => stopped() || clock() - start >= LIMIT_MS;
    /** A fresh start with this setup, no warm-up, then two chat asks: the slower of the two (null: it did not start). */
    const fresh = async (r: RunOptions): Promise<{ first: number; then: number; chat: number } | { error: string }> => {
      const l = await d.load(r);
      if ('error' in l) return l;
      const first = (await d.ask('chat')).write;
      const then = (await d.ask('chat')).write;
      return { first, then, chat: Math.min(first, then) };
    };
    try {
      run.now = `Checking it the way a chat starts it: ${picked.name}…`;
      tell();
      const got = out() ? null : await fresh(picked.run);
      if (got && !('error' in got)) {
        Object.assign(c, { first: got.first, then: got.then });
        if (got.chat >= expect * CHECK_SHORT) {
          c.verdict = 'ok';
          c.said = `Checked the way a chat starts it: ${got.first} and ${got.then} t/s, against ${expect} in the test.`;
        } else {
          const now: LoadWay = picked.run.load ?? 'auto';
          // The whole file read in only where the test itself offered it (the PC has the RAM for it).
          const ways = (['resident', 'lazy', 'whole'] as LoadWay[]).filter(w => w !== now && (w !== 'whole' || run.rows.some(r => r.run.load === 'whole')));
          for (const w of ways) {
            if (out()) break;
            run.now = `A chat wrote slower than the test: trying ${LOAD_WORDS[w]}…`;
            tell();
            const t = await fresh({ ...picked.run, load: w as Exclude<LoadWay, 'auto'> });
            c.tried.push('error' in t ? { load: w, chat: null, why: t.error } : { load: w, chat: t.chat, why: '' });
            tell();
          }
          const top = c.tried.filter(t => t.chat !== null).sort((x, y) => y.chat! - x.chat!)[0];
          const short = `A chat started fresh wrote ${got.first} and ${got.then} t/s, under the ${expect} the test measured.`;
          if (top && top.chat! >= got.chat * CHECK_GAIN) {
            const w = top.load as Exclude<LoadWay, 'auto'>;
            const row: RowRun = { ...picked, id: `check-${w}`, name: `${picked.name}, with ${LOAD_WORDS[w]}`, why: `Added by the check: ${short} With ${LOAD_WORDS[w]} it wrote ${top.chat}.`, run: { ...picked.run, load: w }, chat: top.chat, pace: top.chat, onDisk: false, state: 'done' };
            run.rows.push(row);
            Object.assign(run, { best: row.id, keep: false });
            c.verdict = 'fixed';
            c.said = `${short} With ${LOAD_WORDS[w]} it wrote ${top.chat}, so that is recommended instead.`;
          } else if (!out() || c.tried.length === ways.length) {
            c.verdict = 'short';
            c.said = `${short} ${c.tried.length ? `No other way of reading the file did clearly better (${c.tried.map(t => `${LOAD_WORDS[t.load]}: ${t.chat ?? 'did not start'}`).join('; ')}), so lazy mode is not the cause here.` : ''} The model may be spilling past the card, or the drive the file is on may be slow.`.trim();
          }
        }
      } else if (got) c.said = `The check could not start it again: ${got.error}`;
      if (c.verdict === 'stopped' && !c.said) c.said = 'The check was cut off (Stop or the 45-minute limit).';
    } catch (e) {
      c.verdict = 'stopped';
      c.said = stopped() ? 'Stopped during the check.' : `The check stopped: ${(e as Error).message}`;
    }
    run.state = 'done';
  }
  // Row a did not load: said plainly, with the best that did (never applied here: Go with this config does that).
  if (lost && run.state === 'done') {
    const best = run.rows.find(r => r.id === run.best && r.state === 'done');
    run.said = `Your saved setup did not load now: ${lost}. The others were compared with the first that loaded (${a.name}). ${best ? `The best that loaded: ${best.name}. Go with this config saves it.` : 'None that loaded passed every check, so nothing is recommended.'}`;
  }

  run.now = 'Putting it back as it was…';
  tell();
  try {
    await d.putBack();
  } catch (e) {
    run.said = `${run.said ? `${run.said} ` : ''}It could not be loaded again as it was: ${(e as Error).message}`;
  }
  run.now = '';
  tell();
  return run;
}
