// Compute for apps (PLAN-2026-12-11-APP-API-COMPUTE.md): an app sends a WebAssembly module and its input; this PC, or a
// linked PC at its own door (src/jobrun/doors/compute.ts), runs it on its CPU and RAM with no AI model, and sends back
// what it wrote. The module can only calculate: its only imports are its memory (capped), an abort, and a fixed list of
// hashes and key maths done by Node's own crypto. It has no files, no network, no clock, no random and no other program.
// One job at a time on a PC; each thread runs its own copy of the module and is stopped when the time runs out.
//
// The module's side (any language that compiles to WebAssembly; the test apps use AssemblyScript):
//   import  env.memory                       the memory (TOMLIN makes it: `memoryMb` at most)
//   import  env.abort(msg, file, line, col)  optional: ends that thread with an error
//   import  crypto.*                         optional: see CRYPTO below
//   export  input(len: i32): i32             room for the input; TOMLIN writes the input there
//   export  run(ptr, len, thread, threads): i32   does the work; returns where its answer is: [u32 length][bytes]
import { Worker } from 'node:worker_threads';
import { createHash, randomBytes } from 'node:crypto';
import * as v8 from 'node:v8';
import { freemem } from 'node:os';

export const COMPUTE_DOOR = '/worker/compute';
/** Stops a job on a linked PC: its owner's host asks with the job id. */
export const COMPUTE_STOP_DOOR = '/worker/compute-stop';
/** In a node's hello `can`: it has the compute doors. */
export const COMPUTE_CAN = 'compute';
export const MAX_WASM = 2 << 20;
export const MAX_INPUT = 1 << 20;
export const MAX_OUTPUT = 1 << 20;
/** Under the link's 300 s for one request, so the answer always gets back. */
export const MAX_SECONDS = 280;
export const MAX_MEMORY_MB = 2048;
/** The body a node takes at its compute door: the module and the input as base64, sealed. */
export const COMPUTE_BODY = 4 * MAX_WASM;

/** The imports a module may ask for, and nothing else. */
export const CRYPTO = ['sha256', 'sha512', 'ripemd160', 'hmac_sha512', 'pbkdf2_sha512', 'secp256k1_pub', 'secp256k1_tweak_add'] as const;
const ALLOWED = new Set(['env.memory', 'env.abort', ...CRYPTO.map(n => `crypto.${n}`)]);

export interface ComputeJob { wasm: Buffer; input: Buffer; threads: number; seconds: number; memoryMb: number; id: string }
/** A job's id: 12 hex characters, made by the PC the app asked. */
export const newJobId = () => randomBytes(6).toString('hex');
const JOB_ID = /^[0-9a-f]{12}$/;
export type ComputeAnswer =
  | { ok: true; outputs: string[]; ms: number; threads: number; module: string; job: string }
  | { ok: false; status: number; code: string; error: string };

const b64 = (v: unknown, max: number): Buffer | null => {
  if (typeof v !== 'string' || v.length > Math.ceil(max / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  return Buffer.from(v, 'base64');
};
const whole = (v: unknown, lo: number, hi: number, d: number) => (v === undefined ? d : Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : null);

/**
 * The threads an app's CPU job may use on a PC with `threads` logical processors: all but one, so TOMLIN itself (its page,
 * its links, a model's answer) keeps one: a job on every thread stalled TOMLIN for seconds at a time.
 */
export const appThreads = (threads: number): number => Math.max(1, Math.floor(threads) - 1);

/** The job as asked, checked; `cores` caps the threads. */
export function cleanJob(b: Record<string, unknown>, cores: number): { job: ComputeJob } | { status: number; code: string; error: string } {
  const wasm = b64(b.wasm, MAX_WASM);
  if (!wasm || !wasm.length) return { status: 400, code: 'bad_wasm', error: `"wasm": the module as base64, at most ${MAX_WASM >> 20} MB.` };
  if (wasm.length > MAX_WASM) return { status: 413, code: 'too_big', error: `The module is over ${MAX_WASM >> 20} MB.` };
  const input = b.input === undefined ? Buffer.alloc(0) : b64(b.input, MAX_INPUT);
  if (!input || input.length > MAX_INPUT) return { status: 413, code: 'too_big', error: `"input": base64, at most ${MAX_INPUT >> 10} KB.` };
  const threads = whole(b.threads, 1, 1024, cores);
  const seconds = whole(b.seconds, 1, MAX_SECONDS, 60);
  const memoryMb = whole(b.memoryMb, 16, MAX_MEMORY_MB, 256);
  if (threads === null) return { status: 400, code: 'bad_request', error: '"threads": a whole number from 1 to 1024 (a PC runs at most one fewer than its threads, so TOMLIN keeps one).' };
  if (seconds === null) return { status: 400, code: 'bad_request', error: `"seconds": 1 to ${MAX_SECONDS}.` };
  if (memoryMb === null) return { status: 400, code: 'bad_request', error: `"memoryMb": 16 to ${MAX_MEMORY_MB}.` };
  if (b.job !== undefined && (typeof b.job !== 'string' || !JOB_ID.test(b.job))) return { status: 400, code: 'bad_request', error: '"job": 12 hex characters.' };
  return { job: { wasm, input, threads: Math.min(threads, Math.max(1, cores)), seconds, memoryMb, id: typeof b.job === 'string' ? b.job : newJobId() } };
}

/** The job as sent on to a linked PC (the same fields the app sent). */
export const jobBody = (j: ComputeJob) => ({ wasm: j.wasm.toString('base64'), input: j.input.toString('base64'), threads: j.threads, seconds: j.seconds, memoryMb: j.memoryMb, job: j.id });

// Each module is compiled once, kept by its SHA-256 (the last few), and the compiled module itself goes to every thread
// of every job: a fresh compile in each thread ran its first job on V8's quick first-pass code, 2.2 s against 0.55 s
// for the same slice once optimised (a 4-core test PC, 11 Dec 2026). Compiled with the optimising compiler from the start
// (no first pass, no tiering up), so the first job is as fast as the rest.
const MODULES_KEPT = 8;
const modules = new Map<string, Promise<WebAssembly.Module>>();
let eager = false;
function compiled(wasm: Buffer): Promise<WebAssembly.Module> {
  if (!eager) {
    eager = true;
    // Only for WebAssembly compiled from here on; TOMLIN's own code is not WebAssembly.
    v8.setFlagsFromString('--no-liftoff');
    v8.setFlagsFromString('--no-wasm-dynamic-tiering');
  }
  const key = createHash('sha256').update(wasm).digest('hex');
  let m = modules.get(key);
  if (m) {
    modules.delete(key);
    modules.set(key, m);
    return m;
  }
  m = WebAssembly.compile(new Uint8Array(wasm));
  m.catch(() => modules.delete(key));
  modules.set(key, m);
  for (const old of modules.keys()) if (modules.size > MODULES_KEPT) modules.delete(old);
  return m;
}

/** Why this module may not run (an import outside the list, or a missing export), or null. */
export async function moduleWhy(wasm: Buffer): Promise<string | null> {
  let m: WebAssembly.Module;
  try {
    m = await compiled(wasm);
  } catch (e) {
    return `That is not a WebAssembly module TOMLIN can read (${(e as Error).message.slice(0, 120)}).`;
  }
  const bad = WebAssembly.Module.imports(m).find(i => !ALLOWED.has(`${i.module}.${i.name}`) || (i.name === 'memory') !== (i.kind === 'memory'));
  if (bad) return `The module asks for "${bad.module}.${bad.name}", which TOMLIN never gives: only env.memory, env.abort and ${CRYPTO.map(n => `crypto.${n}`).join(', ')}.`;
  if (!WebAssembly.Module.imports(m).some(i => i.module === 'env' && i.name === 'memory')) return 'The module must import its memory as env.memory (TOMLIN makes it, with the cap asked).';
  const ex = new Set(WebAssembly.Module.exports(m).filter(e => e.kind === 'function').map(e => e.name));
  if (!ex.has('input') || !ex.has('run')) return 'The module must export input(len) and run(ptr, len, thread, threads).';
  return null;
}

/** HMAC rounds one native PBKDF2 call may take: about 0.3 s on a quick PC, about a second on one three times slower. */
export const PBKDF2_NATIVE = 500_000;
/** The iterations one pbkdf2_sha512 call may ask for (more are cut to this). */
export const PBKDF2_MAX = 10_000_000;

// One thread's copy, in a worker of its own. It is given the module's bytes and its input, and nothing else.
const THREAD = `
const { parentPort, workerData } = require('node:worker_threads');
const c = require('node:crypto');
// wasm: the module compiled once in the main thread (src/compute.ts compiled), so instantiate gives an Instance.
// initial and maximum in 64 KB pages, worked out by src/compute.ts memoryPages.
const { wasm, input, thread, threads, initial, maximum } = workerData;
const memory = new WebAssembly.Memory({ initial, maximum });
const mem = () => Buffer.from(memory.buffer);
const at = (p, n) => mem().subarray(p >>> 0, (p >>> 0) + (n >>> 0));
const put = (p, b) => { b.copy(mem(), p >>> 0); };
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const big = b => BigInt('0x' + b.toString('hex'));
const ecdh = c.createECDH('secp256k1');
// PBKDF2: up to ${PBKDF2_NATIVE} HMAC rounds (iterations x 64-byte blocks) in one native call, which terminate() cannot
// break; past that one HMAC at a time, so a thread stopped at its time limit ends between two of them.
const pbkdf2 = (pw, salt, iter, len) => {
  if (!len) return Buffer.alloc(0);
  const blocks = Math.ceil(len / 64);
  if (iter * blocks <= ${PBKDF2_NATIVE}) return c.pbkdf2Sync(pw, salt, iter, len, 'sha512');
  const key = c.createSecretKey(pw);
  const out = Buffer.alloc(blocks * 64);
  const n = Buffer.alloc(4);
  for (let b = 1; b <= blocks; b++) {
    n.writeUInt32BE(b);
    let u = c.createHmac('sha512', key).update(salt).update(n).digest();
    const t = out.subarray((b - 1) * 64, b * 64);
    u.copy(t);
    for (let i = 1; i < iter; i++) {
      u = c.createHmac('sha512', key).update(u).digest();
      for (let k = 0; k < 64; k++) t[k] ^= u[k];
    }
  }
  return out.subarray(0, len);
};
const crypto = {
  sha256: (p, n, o) => put(o, c.createHash('sha256').update(at(p, n)).digest()),
  sha512: (p, n, o) => put(o, c.createHash('sha512').update(at(p, n)).digest()),
  ripemd160: (p, n, o) => put(o, c.createHash('ripemd160').update(at(p, n)).digest()),
  hmac_sha512: (kp, kn, dp, dn, o) => put(o, c.createHmac('sha512', Buffer.from(at(kp, kn))).update(at(dp, dn)).digest()),
  pbkdf2_sha512: (pp, pn, sp, sn, iter, o, on) => {
    // The output must land inside the module's own memory: refused at once, never worked out first and cut short.
    if ((o >>> 0) + (on >>> 0) > memory.buffer.byteLength) throw new Error('pbkdf2_sha512: its output (' + (on >>> 0) + ' bytes at ' + (o >>> 0) + ') runs past the end of the module\\'s ' + memory.buffer.byteLength + ' bytes');
    put(o, pbkdf2(Buffer.from(at(pp, pn)), Buffer.from(at(sp, sn)), Math.max(1, Math.min(iter >>> 0, ${PBKDF2_MAX})), on >>> 0));
  },
  secp256k1_pub: (k, o) => { try { ecdh.setPrivateKey(Buffer.from(at(k, 32))); put(o, ecdh.getPublicKey(null, 'compressed')); return 1; } catch { return 0; } },
  secp256k1_tweak_add: (k, t, o) => { const a = big(Buffer.from(at(t, 32))); if (a >= N) return 0; const s = (a + big(Buffer.from(at(k, 32)))) % N; if (s === 0n) return 0; put(o, Buffer.from(s.toString(16).padStart(64, '0'), 'hex')); return 1; },
};
const env = { memory, abort: () => { throw new Error('the module stopped itself (abort)'); } };
WebAssembly.instantiate(wasm, { env, crypto }).then(instance => {
  const x = instance.exports;
  const p = x.input(input.length) >>> 0;
  put(p, Buffer.from(input));
  const o = x.run(p, input.length, thread, threads) >>> 0;
  const n = mem().readUInt32LE(o);
  if (n > ${MAX_OUTPUT}) throw new Error('its answer is over 1 MB');
  parentPort.postMessage({ out: Buffer.from(at(o + 4, n)).toString('base64') });
}).catch(e => parentPort.postMessage({ error: String(e && e.message || e).slice(0, 300), link: e instanceof WebAssembly.LinkError }));
`;

/** The share of this PC's free RAM all the threads of one job may grow to together (never more). */
export const MEMORY_SHARE = 0.75;
const PAGE = 65536;
/** How long a stopped job waits for its threads to end before this PC is said to be free. */
export const THREADS_GONE_MS = 3000;

/** The memory limits the module itself declares on its env.memory import, read from its bytes; null when not found. */
export function memoryImport(wasm: Buffer): { min: number; max?: number; shared: boolean } | null {
  let i = 8;
  const u = () => { let r = 0, s = 0, b: number; do { b = wasm[i++]; r += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80 && i < wasm.length); return r; };
  const name = () => { const n = u(); const t = wasm.subarray(i, i + n).toString('utf8'); i += n; return t; };
  const limits = () => { const f = wasm[i++]; const min = u(); const max = f & 1 ? u() : undefined; return { min, max, shared: (f & 2) !== 0 }; };
  try {
    while (i < wasm.length) {
      const id = wasm[i++];
      const size = u();
      const end = i + size;
      if (id !== 2) { i = end; continue; }
      for (let n = u(); n > 0; n--) {
        const mod = name(), field = name(), kind = wasm[i++];
        if (kind === 0) u();
        else if (kind === 1) { i++; limits(); }
        else if (kind === 2) { const l = limits(); if (mod === 'env' && field === 'memory') return l.max === undefined ? { min: l.min, shared: l.shared } : l; }
        else if (kind === 3) i += 2;
        else return null;
      }
      return null;
    }
  } catch { /* a module cut short: let instantiate say why */ }
  return null;
}

/**
 * The memory one thread of the job gets, in 64 KB pages, or why it cannot run. `memoryMb` a thread, and all threads
 * together at most MEMORY_SHARE of the free RAM; it starts at 16 MB, or at the size the module declares.
 */
export function memoryPages(job: ComputeJob, wasm: Buffer, freeMb: number): { initial: number; maximum: number } | { error: string } {
  // Never past the share of free RAM, also on a PC with little free (a 2 GB floor here once let a job take more than it had).
  const totalMb = Math.floor(freeMb * MEMORY_SHARE);
  const mb = Math.min(job.memoryMb, Math.max(16, Math.floor(totalMb / job.threads)));
  let maximum = Math.ceil(mb * 1048576 / PAGE);
  const own = memoryImport(wasm);
  if (own?.shared) return { error: 'The module asks for shared memory; TOMLIN gives each thread a memory of its own (not shared).' };
  if (own && own.min > maximum) return { error: `The module asks for ${Math.ceil(own.min * PAGE / 1048576)} MB of memory at start; this job's threads get ${mb} MB each (raise "memoryMb", or use fewer threads).` };
  if (own?.max !== undefined) maximum = Math.min(maximum, own.max);
  return { initial: Math.max(Math.min(maximum, 256), own?.min ?? 0), maximum };
}

/** The job running on this PC now, if any: who asked (an app key's id, or a linked PC's), and its own Stop. */
interface Running { id: string; owner: string; startedAt: number; threads: number; module: string; stop: AbortController; why?: { code: string; error: string } }
let current: Running | null = null;
const idleWaiters = new Set<() => void>();
/** An app's GPU job running here (src/gpu.ts): AI work waits for it too, as it does for a CPU job. */
let gpuJob = false;
/** Whether a job (CPU or GPU) is running on this PC now. */
export const computing = () => current !== null || gpuJob;
/** Whether a CPU (WebAssembly) job is running on this PC now: a GPU job does not hold one back. */
export const cpuComputing = () => current !== null;
/** Said by src/gpu.ts as its job starts and ends; work waiting for this PC goes on once neither kind runs. */
export function markGpuJob(on: boolean): void {
  gpuJob = on;
  if (!on && !current) for (const w of [...idleWaiters]) w();
}
/** The job running here now, for the app that asked (GET /app/v1/compute) and the hello. */
export const computeNow = () => (current ? { job: current.id, owner: current.owner, startedAt: new Date(current.startedAt).toISOString(), threads: current.threads, module: current.module } : null);
/** Stops the job `id` when it is running here and `owner` asked for it. True when it was stopped. */
export function stopJob(id: string, owner: string): boolean {
  if (!current || current.id !== id || current.owner !== owner) return false;
  current.stop.abort();
  return true;
}
/** Stops the CPU job running here, whoever started it, with its own code and words (its owner took the PC back). True when one was stopped. */
export function stopAnyJob(why: { code: string; error: string }): boolean {
  if (!current) return false;
  current.why = why;
  current.stop.abort();
  return true;
}
/**
 * Waits until no job runs here (AI work that arrives mid-job waits for it, D2), at most `maxMs`.
 * True when this PC is free of compute; false when the wait ran out or `signal` ended it.
 */
export function computeIdle(maxMs: number, signal?: AbortSignal): Promise<boolean> {
  if (!computing()) return Promise.resolve(true);
  return new Promise(ok => {
    const done = (v: boolean) => { clearTimeout(t); idleWaiters.delete(free); signal?.removeEventListener('abort', gone); ok(v); };
    const free = () => done(true);
    const gone = () => done(false);
    const t = setTimeout(gone, maxMs);
    idleWaiters.add(free);
    signal?.addEventListener('abort', gone, { once: true });
  });
}
/** Told of each job that ran here to its end, for the usage log (src/meter.ts addCompute). */
export const computeHooks: { done?: (ms: number, threads: number) => void } = {};

/**
 * Runs the job on this PC: one copy of the module a thread, each told its thread number. Its answer: each thread's
 * output (base64), in thread order. Refused when a job runs already; stopped when the time runs out or `signal` ends it.
 */
export async function runJob(job: ComputeJob, signal?: AbortSignal, owner = ''): Promise<ComputeAnswer> {
  const why = await moduleWhy(job.wasm);
  if (why) return { ok: false, status: 400, code: 'bad_wasm', error: why };
  if (current) return { ok: false, status: 409, code: 'computing', error: 'This PC is running another compute job. Try again when it has finished.' };
  const room = memoryPages(job, job.wasm, freemem() / 1048576);
  if ('error' in room) return { ok: false, status: 400, code: 'bad_wasm', error: room.error };
  const t0 = Date.now();
  const mine: Running = { id: job.id, owner, startedAt: t0, threads: job.threads, module: moduleTag(job.wasm), stop: new AbortController() };
  current = mine;
  const stopped = signal ? AbortSignal.any([signal, mine.stop.signal]) : mine.stop.signal;
  const workers: Worker[] = [];
  const gone: Promise<unknown>[] = [];
  try {
    const mod = await compiled(job.wasm);
    const outs = await new Promise<string[]>((ok, bad) => {
      const got: string[] = new Array(job.threads);
      let left = job.threads;
      const end = (e: Error & { code?: string }) => { for (const w of workers) void w.terminate(); bad(e); };
      const timer = setTimeout(() => end(Object.assign(new Error(`It ran over its ${job.seconds} seconds and was stopped.`), { code: 'too_long' })), job.seconds * 1000);
      const onStop = () => { clearTimeout(timer); end(Object.assign(new Error(mine.why?.error ?? 'Stopped.'), { code: mine.why?.code ?? 'stopped' })); };
      if (stopped.aborted) return onStop();
      stopped.addEventListener('abort', onStop, { once: true });
      for (let t = 0; t < job.threads; t++) {
        const w = new Worker(THREAD, { eval: true, workerData: { wasm: mod, input: job.input, thread: t, threads: job.threads, initial: room.initial, maximum: room.maximum }, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 } });
        workers.push(w);
        gone.push(new Promise(r => w.once('exit', r)));
        w.once('message', (m: { out?: string; error?: string; link?: boolean }) => {
          if (m.error !== undefined) { clearTimeout(timer); return end(Object.assign(new Error(`Thread ${t}: ${m.error}`), { code: m.link ? 'bad_wasm' : /memory|grow/i.test(m.error) ? 'memory' : 'failed' })); }
          got[t] = m.out ?? '';
          if (--left === 0) { clearTimeout(timer); ok(got); }
        });
        w.once('error', e => { clearTimeout(timer); end(Object.assign(new Error(`Thread ${t}: ${e.message}`), { code: 'failed' })); });
      }
    });
    return { ok: true, outputs: outs, ms: Date.now() - t0, threads: job.threads, module: mine.module, job: job.id };
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'failed';
    return { ok: false, status: code === 'too_long' ? 408 : code === 'memory' ? 507 : code === 'bad_wasm' ? 400 : code === 'stopped' || code === 'owner_away' ? 409 : 422, code, error: (e as Error).message };
  } finally {
    // "Free" only once the threads are gone (a thread in a native call ends when the call does), waited for at most
    // THREADS_GONE_MS so the answer is never held long.
    for (const w of workers) void w.terminate();
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all(gone), new Promise(r => { wait = setTimeout(r, THREADS_GONE_MS); })]);
    clearTimeout(wait);
    current = null;
    // Counted whether it ended well, ran out of time or was stopped: the CPU was used all the same.
    try { computeHooks.done?.(Date.now() - t0, job.threads); } catch { /* the count is not worth failing the job for */ }
    if (!gpuJob) for (const w of [...idleWaiters]) w();
  }
}

/** The first 12 characters of the module's SHA-256: what the call log keeps of it. */
export const moduleTag = (wasm: Buffer) => createHash('sha256').update(wasm).digest('hex').slice(0, 12);
