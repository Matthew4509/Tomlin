// A RAM test from the admin PC, on a Linux node (a Bootable USB stick, a PC with Debian installed): TOMLIN's own write
// and read-back of fixed patterns over a bounded part of the memory Linux has free, in a thread of its own. Asked from
// the admin PC (More, Memory test; src/jobrun/ramhost.ts), answered at /worker/ram-test (src/jobrun/doors/ramtest.ts).
//
// What it can and cannot find: it tests only the memory it is given, which Linux picks; memory holding a model, other
// programs or Linux itself is not tested, and a fault that comes and goes may not show in one pass. Freeing the PC's
// memory first (More, Free its memory) gives it more to test. A full test of every byte is a memory tester started
// instead of Linux (memtest86+), which writes nothing back to TOMLIN.
//
// Never while that PC works: not while a model answers or loads, a copy is sent there (a stream into its memory), or a
// speed test runs. Work that comes in while it runs stops it at once, and its memory is let go.
import { Worker } from 'node:worker_threads';

export const RAM_CAN = 'ram-test';
export const RAM_TEST_DOOR = '/worker/ram-test';

const GB = 2 ** 30;
/** The memory is taken and tested in pieces of this size. */
export const PIECE = 64 * 2 ** 20;
/** The least worth testing. */
export const LEAST = 256 * 2 ** 20;
/** The most tested in one go. */
export const MOST = 256 * GB;
/** The most passes asked for. */
export const MOST_PASSES = 4;

/** The patterns of one pass, in order (each written over all of the memory taken, then all of it read back). */
export const PATTERNS = ['zeros', 'ones', 'checkerboard', 'checkerboard inverted', 'own address', 'own address inverted', 'walking bit', 'random'] as const;

/**
 * How many bytes are tested: what was asked (GB), at most what Linux has available less what is kept for everything
 * else (1.5 GB, or a tenth of the RAM when that is more), in whole pieces. 0 when that is under LEAST.
 */
export function testBytes(o: { available: number; total: number; askedGb?: number | null }): number {
  const keep = Math.max(1.5 * GB, 0.1 * o.total);
  const room = Math.max(0, o.available - keep);
  const asked = typeof o.askedGb === 'number' && Number.isFinite(o.askedGb) && o.askedGb > 0 ? o.askedGb * GB : room;
  const bytes = Math.floor(Math.min(asked, room, MOST) / PIECE) * PIECE;
  return bytes >= LEAST ? bytes : 0;
}

/** One word read back that was not what was written. */
export interface RamBad {
  pattern: string;
  /** Where in the memory taken (bytes from its start; Linux picks which RAM that is). */
  at: number;
  wrote: string;
  read: string;
}

/** The test as it is now, or as it ended. */
export interface RamTestView {
  state: 'idle' | 'running' | 'done' | 'stopped' | 'failed';
  started: string | null;
  ended: string | null;
  /** Bytes asked, and bytes Linux gave (it may give less). */
  bytes: number;
  tested: number;
  passes: number;
  pass: number;
  pattern: string;
  /** 0 to 1, over all the passes. */
  done: number;
  /** Words read back wrong, and the first few. */
  errors: number;
  bad: RamBad[];
  why: string;
  /** Counts each test started, so the admin PC logs each result once. */
  run: number;
}

const IDLE: RamTestView = { state: 'idle', started: null, ended: null, bytes: 0, tested: 0, passes: 0, pass: 0, pattern: '', done: 0, errors: 0, bad: [], why: '', run: 0 };

/**
 * The thread's code: plain JavaScript, so it needs no TypeScript in the thread. `flip` (tests only) changes one word
 * after it is written, as a bad bit would.
 */
const CODE = `'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { bytes, piece, passes, patterns, stop, flip } = workerData;
const halt = new Int32Array(stop);
const pieces = [];
let tested = 0;
try {
  while (tested + piece <= bytes && Atomics.load(halt, 0) === 0) { pieces.push(new Uint32Array(new ArrayBuffer(piece))); tested += piece; }
} catch { /* Linux gave less: what was taken is tested */ }
const words = piece / 4;
let errors = 0;
const bad = [];
const hex = v => '0x' + (v >>> 0).toString(16).padStart(8, '0');
// What each word of a piece should hold, made once per piece (or once per pattern, when every piece is alike): written
// with one copy, read back with one compare, and looked at word by word only when the compare differs.
const ref = new Uint32Array(words);
const refBytes = Buffer.from(ref.buffer);
const seedOf = (pass, p, c) => ((pass * 7919 + p * 104729 + c * 2654435761) ^ 0x9e3779b9) >>> 0 || 1;
const alike = name => name !== 'own address' && name !== 'own address inverted' && name !== 'random';
const makeRef = (name, pass, p, c) => {
  const base = c * words;
  switch (name) {
    case 'zeros': ref.fill(0); break;
    case 'ones': ref.fill(0xffffffff); break;
    case 'checkerboard': for (let i = 0; i < words; i += 2) { ref[i] = 0x55555555; ref[i + 1] = 0xaaaaaaaa; } break;
    case 'checkerboard inverted': for (let i = 0; i < words; i += 2) { ref[i] = 0xaaaaaaaa; ref[i + 1] = 0x55555555; } break;
    case 'own address': for (let i = 0; i < words; i++) ref[i] = base + i; break;
    case 'own address inverted': for (let i = 0; i < words; i++) ref[i] = ~(base + i); break;
    case 'walking bit': for (let i = 0; i < words; i++) ref[i] = 1 << (i & 31); break;
    default: { let x = seedOf(pass, p, c); for (let i = 0; i < words; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; ref[i] = x; } }
  }
};
const total = passes * patterns.length * pieces.length * 2;
let steps = 0;
const tell = (pass, name) => parentPort.postMessage({ kind: 'progress', pass, pattern: name, done: total ? steps / total : 1, tested, errors, bad });
let stopped = Atomics.load(halt, 0) !== 0;
outer: for (let pass = 1; pass <= passes && !stopped; pass++) {
  for (let p = 0; p < patterns.length; p++) {
    const name = patterns[p];
    if (alike(name)) makeRef(name, pass, p, 0);
    for (let c = 0; c < pieces.length; c++) {
      if (Atomics.load(halt, 0) !== 0) { stopped = true; break outer; }
      if (!alike(name)) makeRef(name, pass, p, c);
      pieces[c].set(ref);
      if (flip && flip.pattern === name && flip.piece === c) pieces[c][flip.word] ^= 1 << flip.bit;
      steps++;
      if ((steps & 7) === 0) tell(pass, name);
    }
    for (let c = 0; c < pieces.length; c++) {
      if (Atomics.load(halt, 0) !== 0) { stopped = true; break outer; }
      if (!alike(name)) makeRef(name, pass, p, c);
      const a = pieces[c];
      if (!Buffer.from(a.buffer).equals(refBytes)) {
        for (let i = 0; i < words; i++) {
          if (a[i] === ref[i]) continue;
          errors++;
          if (bad.length < 8) bad.push({ pattern: name, at: (c * words + i) * 4, wrote: hex(ref[i]), read: hex(a[i]) });
        }
      }
      steps++;
      if ((steps & 7) === 0) tell(pass, name);
    }
  }
}
pieces.length = 0;
parentPort.postMessage({ kind: 'end', stopped, tested, errors, bad, done: total ? steps / total : 1 });
`;

/** What the tester needs: why it may not run now (null when it may), and the node's log. */
export interface RamTestDeps {
  busy: () => Promise<string | null> | string | null;
  say: (warn: boolean, text: string) => void;
  /** How often work is looked for while it runs. */
  everyMs?: number;
  /** Tests only: a word changed after it is written. */
  flip?: { pattern: string; piece: number; word: number; bit: number };
  piece?: number;
}

const gbText = (b: number) => `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB`;

/** The result in words, for the node's log and the admin PC's. */
export function resultWords(v: RamTestView): string {
  const what = `${gbText(v.tested)} of free memory, ${v.passes} pass${v.passes === 1 ? '' : 'es'} of ${PATTERNS.length} patterns`;
  if (v.state === 'failed') return `RAM test could not run: ${v.why}`;
  if (v.state === 'stopped') return `RAM test stopped (${v.why}) after ${Math.round(v.done * 100)}% of ${what}: ${v.errors ? `${v.errors} word${v.errors === 1 ? '' : 's'} read back wrong so far. First: ${v.bad.slice(0, 3).map(b => `${b.pattern} at ${gbText(b.at)}: wrote ${b.wrote}, read ${b.read}`).join('; ')}` : 'no error so far'}.`;
  if (v.errors) return `RAM test found errors: ${v.errors} word${v.errors === 1 ? '' : 's'} read back wrong in ${what}. First: ${v.bad.slice(0, 3).map(b => `${b.pattern} at ${gbText(b.at)}: wrote ${b.wrote}, read ${b.read}`).join('; ')}. This PC's RAM is faulty: test each stick of RAM alone with memtest86+ to find which.`;
  return `RAM test passed: ${what}, no error. Only the memory Linux gave the test was tested (not what holds models, programs or Linux), so this is not proof for all of the RAM: memtest86+ tests all of it.`;
}

/** One test at a time on this PC. */
export class RamTester {
  private view: RamTestView = { ...IDLE };
  private halt: Int32Array | null = null;
  private timer: NodeJS.Timeout | null = null;
  private runs = 0;
  private d: RamTestDeps;
  constructor(d: RamTestDeps) {
    this.d = d;
  }

  state(): RamTestView {
    return { ...this.view, bad: [...this.view.bad] };
  }

  running(): boolean {
    return this.view.state === 'running';
  }

  /** Stops a test that runs (work came in); its memory is let go as its thread ends. */
  stop(why: string): boolean {
    if (!this.halt || this.view.state !== 'running') return false;
    if (!this.view.why) this.view.why = why;
    Atomics.store(this.halt, 0, 1);
    return true;
  }

  /** Starts a test of `bytes` (testBytes), `passes` times. Refused while one runs or the PC works. */
  async start(bytes: number, passes: number): Promise<{ ok: true; view: RamTestView } | { ok: false; error: string }> {
    if (this.running()) return { ok: false, error: 'a RAM test is running there already.' };
    const busy = await this.d.busy();
    if (busy) return { ok: false, error: `not while ${busy}. Try again when it has finished.` };
    const piece = this.d.piece ?? PIECE;
    const n = Math.max(1, Math.min(MOST_PASSES, Math.floor(passes) || 1));
    if (bytes < piece) return { ok: false, error: 'too little memory is free there to test (free its memory first: More, Free its memory).' };
    this.halt = new Int32Array(new SharedArrayBuffer(4));
    const run = ++this.runs;
    this.view = { ...IDLE, state: 'running', started: new Date().toISOString(), bytes, passes: n, pass: 1, pattern: PATTERNS[0], run };
    this.d.say(false, `RAM test started: ${gbText(bytes)} of free memory, ${n} pass${n === 1 ? '' : 'es'} of ${PATTERNS.length} patterns.`);
    let w: Worker;
    try {
      w = new Worker(CODE, { eval: true, workerData: { bytes, piece, passes: n, patterns: [...PATTERNS], stop: this.halt.buffer, flip: this.d.flip ?? null } });
    } catch (e) {
      this.end('failed', (e as Error).message);
      return { ok: false, error: this.view.why };
    }
    w.on('message', (m: { kind: string; pass?: number; pattern?: string; done: number; tested: number; errors: number; bad: RamBad[]; stopped?: boolean }) => {
      if (run !== this.view.run) return;
      this.view.done = m.done;
      this.view.tested = m.tested;
      this.view.errors = m.errors;
      this.view.bad = m.bad;
      if (m.kind === 'progress') {
        this.view.pass = m.pass ?? this.view.pass;
        this.view.pattern = m.pattern ?? this.view.pattern;
      } else if (m.kind === 'end') this.end(m.stopped ? 'stopped' : 'done', this.view.why);
    });
    w.on('error', e => {
      if (run === this.view.run && this.running()) this.end('failed', e.message);
    });
    w.on('exit', () => {
      if (run === this.view.run && this.running()) this.end('failed', 'the test\'s thread ended early (out of memory?)');
    });
    // Work that starts here while it runs stops it (a model answering, a copy coming in, a speed test).
    this.timer = setInterval(() => {
      void Promise.resolve(this.d.busy()).then(why => {
        if (why) this.stop(why);
      }, () => undefined);
    }, this.d.everyMs ?? 2000);
    this.timer.unref();
    return { ok: true, view: this.state() };
  }

  private end(state: RamTestView['state'], why: string): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.halt = null;
    this.view = { ...this.view, state, why, ended: new Date().toISOString() };
    this.d.say(state === 'failed' || this.view.errors > 0, resultWords(this.view));
  }
}
