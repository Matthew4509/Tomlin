// GPU compute for apps (PLAN-2026-12-11-GPU-COMPUTE-IDLE-DROP.md part 3, Phase 2): an app sends a WebGPU compute
// shader (WGSL) and its buffers; this PC, or a linked PC at its own door (src/jobrun/doors/gpu.ts), runs it on its
// graphics card through Dawn (npm "webgpu"), with no AI model, and sends back the buffers it asked for.
// - Dawn runs only in a child process of its own (src/gpuworker.ts), one for each job and one for the check at start:
//   Dawn failing to load, a driver fault or the card being lost ends that process, never TOMLIN. The app is told
//   "no_gpu".
// - A shader reads and writes only the buffers it is given: no files, network or programs. Graphics drivers have faults,
//   so it is a separate tick from CPU compute, on the key and on each linked PC.
// - The work goes in dispatches of about 150 ms each (src/gpusize.ts), one submit each, so none comes near the Windows
//   graphics reset (about 2 s). TOMLIN picks how many workgroups each dispatch gets; the shader reads which ones from
//   binding 0 (see GPU_HEADER).
// - One GPU job at a time on a PC, and never while a model is loaded on its card or answering ("gpu_busy").
import { fork, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { markGpuJob, MAX_SECONDS } from './compute.ts';
import { compilerBeforeJob, compilerPlaces, type CompilerPlaces } from './gpucompiler.ts';

export const GPU_DOOR = '/worker/gpu-compute';
/** In a node's hello `can`: it has the GPU door (and says its GPU check in `gpu`). */
export const GPU_CAN = 'gpu-compute';
export const MAX_WGSL = 256 << 10;
export const MAX_BUFFERS = 8;
/** One buffer on the card, and all of them together. */
export const MAX_BUFFER = 256 << 20;
export const MAX_BUFFERS_TOTAL = 1 << 30;
/** The data an app sends into its buffers, all together. */
export const MAX_GPU_INPUT = 1 << 20;
/** The buffers read back, all together. */
export const MAX_GPU_OUTPUT = 1 << 20;
/** The workgroups of one job, over all its dispatches. */
export const MAX_WORKGROUPS = 2 ** 31;
export const MAX_UNIFORM = 64 << 10;
/** The body a node takes at its GPU door. */
export const GPU_BODY = 4 << 20;
/** The child's own start, Dawn's load and the shader's build: no dispatch message within this ends it. */
export const START_MS = 30_000;
/** No word from a dispatch within this (a dispatch is ~150 ms): the card or its driver hangs, and the child is ended. */
export const DISPATCH_KILL_MS = 5_000;

/** What TOMLIN puts at @group(0) @binding(0): the shader adds `tomlin.first` to its workgroup_id.x to know its item. */
export const GPU_HEADER = 'struct Tomlin { first: u32, count: u32, dispatch: u32, total: u32 };\n@group(0) @binding(0) var<uniform> tomlin: Tomlin;';

export type GpuBufferKind = 'storage' | 'read' | 'uniform';
export interface GpuBuffer { binding: number; type: GpuBufferKind; size: number; data?: Buffer; out: boolean }
export interface GpuJob { wgsl: string; entry: string; workgroups: number; buffers: GpuBuffer[]; seconds: number; id: string }

/** This PC's graphics card as Dawn sees it: checked once at start, and again by each job. */
export type GpuProbe =
  | { ok: true; adapter: string; vendor: string; architecture: string; driver: string; backend: 'd3d12' | 'vulkan'; at: string }
  | { ok: false; reason: string; backend?: string; at: string };

export type GpuAnswer =
  | { ok: true; outputs: string[]; ms: number; dispatches: number; workgroups: number; longestDispatchMs: number; adapter: string; backend: string; job: string }
  | { ok: false; status: number; code: string; error: string };

const JOB_ID = /^[0-9a-f]{12}$/;
const b64 = (v: unknown, max: number): Buffer | null => {
  if (typeof v !== 'string' || v.length > Math.ceil(max / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(v)) return null;
  return Buffer.from(v, 'base64');
};
const whole = (v: unknown, lo: number, hi: number, d: number) => (v === undefined ? d : Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : null);
type Bad = { status: number; code: string; error: string };
const bad = (error: string, status = 400, code = 'bad_request'): Bad => ({ status, code, error });

/** The job as asked, checked before anything starts. */
export function cleanGpuJob(b: Record<string, unknown>): { job: GpuJob } | Bad {
  if (typeof b.wgsl !== 'string' || !b.wgsl.trim()) return bad('"wgsl": the compute shader as WGSL text.', 400, 'bad_wgsl');
  if (Buffer.byteLength(b.wgsl) > MAX_WGSL) return bad(`The shader is over ${MAX_WGSL >> 10} KB.`, 413, 'too_big');
  const entry = b.entry === undefined ? 'main' : typeof b.entry === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(b.entry) ? b.entry : null;
  if (!entry) return bad('"entry": the name of the shader\'s @compute function (default "main").');
  const workgroups = whole(b.workgroups, 1, MAX_WORKGROUPS, NaN);
  if (workgroups === null || Number.isNaN(workgroups)) return bad(`"workgroups": how many workgroups the whole job runs, 1 to ${MAX_WORKGROUPS}. TOMLIN splits them into dispatches of about 150 ms.`);
  const seconds = whole(b.seconds, 1, MAX_SECONDS, 60);
  if (seconds === null) return bad(`"seconds": 1 to ${MAX_SECONDS}.`);
  if (b.job !== undefined && (typeof b.job !== 'string' || !JOB_ID.test(b.job))) return bad('"job": 12 hex characters.');
  if (!Array.isArray(b.buffers) || b.buffers.length > MAX_BUFFERS) return bad(`"buffers": a list of at most ${MAX_BUFFERS} buffers, each {"binding", "type", "size" or "data", "out"}.`);
  const buffers: GpuBuffer[] = [];
  let input = 0, total = 0, output = 0;
  for (const raw of b.buffers as unknown[]) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const binding = whole(o.binding, 1, 15, NaN);
    if (binding === null || Number.isNaN(binding)) return bad('Each buffer\'s "binding" is 1 to 15 (binding 0 is TOMLIN\'s own: which workgroups a dispatch runs).');
    if (buffers.some(x => x.binding === binding)) return bad(`Binding ${binding} is given twice.`);
    const type = o.type === undefined ? 'storage' : o.type === 'storage' || o.type === 'read' || o.type === 'uniform' ? o.type : null;
    if (!type) return bad(`Buffer ${binding}: "type" is "storage" (read and write), "read" (read only) or "uniform".`);
    const data = o.data === undefined ? undefined : b64(o.data, MAX_GPU_INPUT);
    if (data === null) return bad(`Buffer ${binding}: "data" is base64, at most ${MAX_GPU_INPUT >> 10} KB for all buffers together.`, 413, 'too_big');
    const cap = type === 'uniform' ? MAX_UNIFORM : MAX_BUFFER;
    const asked = whole(o.size, 4, cap, data ? data.length : NaN);
    if (asked === null || Number.isNaN(asked)) return bad(`Buffer ${binding}: "size" in bytes, 4 to ${cap}, or "data".`);
    const size = Math.ceil(Math.max(asked, data?.length ?? 0, 4) / 16) * 16;
    if (size > cap) return bad(`Buffer ${binding} is over ${cap} bytes.`, 413, 'too_big');
    const out = o.out === true;
    if (out && type !== 'storage') return bad(`Buffer ${binding}: only a "storage" buffer can be read back ("out": true).`);
    input += data?.length ?? 0;
    total += size;
    if (out) output += size;
    buffers.push({ binding, type, size, ...(data ? { data } : {}), out });
  }
  if (input > MAX_GPU_INPUT) return bad(`The buffers' data is over ${MAX_GPU_INPUT >> 10} KB together.`, 413, 'too_big');
  if (total > MAX_BUFFERS_TOTAL) return bad(`The buffers are over ${MAX_BUFFERS_TOTAL >> 30} GB together.`, 413, 'too_big');
  if (output > MAX_GPU_OUTPUT) return bad(`The buffers read back ("out": true) are over ${MAX_GPU_OUTPUT >> 10} KB together.`, 413, 'too_big');
  if (!buffers.some(x => x.out)) return bad('Mark at least one "storage" buffer "out": true: it is what comes back.');
  return { job: { wgsl: b.wgsl, entry, workgroups, buffers, seconds, id: typeof b.job === 'string' ? b.job : randomBytes(6).toString('hex') } };
}

/** The job as sent on to a linked PC (the same fields the app sent). */
export const gpuJobBody = (j: GpuJob) => ({ kind: 'wgsl', wgsl: j.wgsl, entry: j.entry, workgroups: j.workgroups, seconds: j.seconds, job: j.id, buffers: j.buffers.map(x => ({ binding: x.binding, type: x.type, size: x.size, ...(x.data ? { data: x.data.toString('base64') } : {}), ...(x.out ? { out: true } : {}) })) });

/** A GPU check as a linked PC said it: made safe; null when it said none (an older TOMLIN). */
export function cleanProbe(raw: unknown): GpuProbe | null {
  const o = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!o) return null;
  const s = (v: unknown, n = 120) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n) : '');
  const at = s(o.at, 30);
  if (o.ok === true) return { ok: true, adapter: s(o.adapter), vendor: s(o.vendor, 40), architecture: s(o.architecture, 40), driver: s(o.driver, 80), backend: o.backend === 'vulkan' ? 'vulkan' : 'd3d12', at };
  return { ok: false, reason: s(o.reason, 300) || 'not known', ...(typeof o.backend === 'string' ? { backend: s(o.backend, 20) } : {}), at };
}

// ---- The child process ----

/** Where the child is: tests point this at a stand-in. */
export const gpuHooks: {
  worker: string;
  /** Why this PC's card is not free for an app now (a model loaded on it or answering, another program on it), or ''. Set by the server. */
  cardBusy?: () => string;
  /** Told of each GPU job that ran here, for the log. */
  done?: (ms: number, ok: boolean) => void;
  /** This PC's owner agreed to Microsoft's shader compiler being copied here (src/gpucompiler.ts). Set by the server. */
  compilerAgreed?: () => boolean;
  /** Where that file comes from and goes (tests give temporary folders). */
  compiler?: CompilerPlaces;
  /** A line for the log (INFO). */
  said?: (line: string) => void;
  /** Starts the child in place of fork (tests give a stand-in that sends its events in a set order). */
  start?: () => ChildProcess;
} = { worker: fileURLToPath(new URL('./gpuworker.ts', import.meta.url)) };

/** Dawn's backend for this system: D3D12 on Windows (its Vulkan did not load on a Windows test PC, 11 Dec 2026), Vulkan on Linux. */
export const backendHere = (): 'd3d12' | 'vulkan' => (process.platform === 'win32' ? 'd3d12' : 'vulkan');

type ChildMsg = { type: 'adapter'; probe: GpuProbe } | { type: 'compiled' } | { type: 'dispatch'; ms: number } | { type: 'done'; outputs: string[]; dispatches: number; longest: number } | { type: 'error'; code: string; error: string };

function startChild(): ChildProcess {
  if (gpuHooks.start) return gpuHooks.start();
  // Its own Node, with nothing of TOMLIN's flags; its errors kept for the reason given.
  return fork(gpuHooks.worker, [], { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...process.env, TOMLIN_GPU_BACKEND: backendHere() }, serialization: 'advanced' });
}

/** The last lines the child wrote to its error stream: the reason for a crash. */
function tail(err: string): string {
  return err.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(-3).join(' ').slice(0, 300);
}

let probe: GpuProbe | null = null;
let probing: Promise<GpuProbe> | null = null;
/** The worker the running check uses: a check asked of another worker waits for it, then runs its own. */
let probingWorker = '';
/** This PC's GPU check as it stands (null before the first one ended). */
export const gpuProbeNow = (): GpuProbe | null => probe;

/** Checks this PC's card in a child process: Dawn's load and an adapter, nothing run. Never throws. */
export function probeGpu(timeoutMs = START_MS): Promise<GpuProbe> {
  if (probing && probingWorker === gpuHooks.worker) return probing;
  if (probing) return probing.then(() => probeGpu(timeoutMs));
  probingWorker = gpuHooks.worker;
  probing = new Promise<GpuProbe>(resolve => {
    const at = () => new Date().toISOString();
    let child: ChildProcess;
    try {
      child = startChild();
    } catch (e) {
      return resolve({ ok: false, reason: `the GPU worker did not start (${(e as Error).message.slice(0, 200)})`, at: at() });
    }
    let err = '';
    let ended = false;
    child.stderr?.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-4000); });
    const end = (p: GpuProbe) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (!child.killed && child.exitCode === null) child.kill();
      resolve(p);
    };
    const timer = setTimeout(() => end({ ok: false, reason: `Dawn gave no answer in ${Math.round(timeoutMs / 1000)} s`, backend: backendHere(), at: at() }), timeoutMs);
    timer.unref?.();
    child.on('message', (m: ChildMsg) => {
      if (m.type === 'adapter') end(m.probe);
      else if (m.type === 'error') end({ ok: false, reason: m.error, backend: backendHere(), at: at() });
    });
    child.on('error', e => end({ ok: false, reason: `the GPU worker failed (${e.message.slice(0, 200)})`, at: at() }));
    // 'close', not 'exit': 'exit' can come before the worker's last message has been read (see runGpuJob).
    child.on('close', (code, sig) => end({ ok: false, reason: `the GPU worker ended (${sig ?? `code ${code}`})${tail(err) ? `: ${tail(err)}` : ''}`, backend: backendHere(), at: at() }));
    try {
      child.send({ type: 'probe' });
    } catch (e) {
      end({ ok: false, reason: `the GPU worker could not be asked (${(e as Error).message.slice(0, 200)})`, at: at() });
    }
  }).then(p => {
    probe = p;
    probing = null;
    checkedAt = Date.now();
    failures = p.ok ? 0 : failures + 1;
    if (!p.ok) checkLater();
    return p;
  });
  return probing;
}

// A failed check is not for good (Dawn still loading while models load, a driver being updated): it is made again,
// never two at once, at most once every RECHECK_MS when a job asks, and in the background with a growing wait.
/** The least time between the end of a failed check and the next one a job's ask starts. */
export const RECHECK_MS = 2_000;
/** The background re-check after a failure: its first wait, doubled after each failure up to RECHECK_MAX_MS. */
export const RECHECK_FIRST_MS = 30_000;
export const RECHECK_MAX_MS = 15 * 60_000;
let checkedAt = 0;
let failures = 0;
let later: ReturnType<typeof setTimeout> | null = null;

/** Starts a new check when the last one failed, none runs, and the last ended at least `gapMs` ago. */
function recheck(gapMs: number): void {
  if (probing || !probe || probe.ok || Date.now() - checkedAt < gapMs) return;
  void probeGpu();
}

/** The background re-check after a failed one. Not in tests (as the start check), so they never reach the real card. */
function checkLater(): void {
  if (later || (process.env.NODE_TEST_CONTEXT && process.env.TOMLIN_GPU_PROBE !== '1')) return;
  const ms = Math.min(RECHECK_MAX_MS, RECHECK_FIRST_MS * 2 ** Math.max(0, failures - 1));
  later = setTimeout(() => { later = null; recheck(0); }, ms);
  later.unref?.();
}

/** The GPU job running on this PC now, if any. */
interface Running { id: string; owner: string; startedAt: number; stop: AbortController; why?: { code: string; error: string } }
let current: Running | null = null;
export const gpuComputing = () => current !== null;
/** The GPU job running here now, for the hello and GET /app/v1/compute. */
export const gpuNow = () => (current ? { job: current.id, owner: current.owner, startedAt: new Date(current.startedAt).toISOString() } : null);
/** Stops the GPU job `id` when it is running here and `owner` asked for it. */
export function stopGpuJob(id: string, owner: string): boolean {
  if (!current || current.id !== id || current.owner !== owner) return false;
  current.stop.abort();
  return true;
}

/** Stops the GPU job running here, whoever started it, with its own code and words (its owner took the PC back). True when one was stopped. */
export function stopAnyGpuJob(why: { code: string; error: string }): boolean {
  if (!current) return false;
  current.why = why;
  current.stop.abort();
  return true;
}

/** Why a GPU job may not start here now (with its code), or null. Asked by the app route and by the node's door. */
export function gpuRefusal(): { status: number; code: string; error: string } | null {
  // Refused for now; the card is checked again in the background, so it is used again once it answers.
  if (probe && !probe.ok) recheck(RECHECK_MS);
  if (probe && !probe.ok) return { status: 409, code: 'no_gpu', error: `No graphics card TOMLIN can use for compute: ${probe.reason}.` };
  if (current) return { status: 409, code: 'gpu_busy', error: 'Its graphics card is running another app\'s GPU job. Try again when it has finished.' };
  const why = gpuHooks.cardBusy?.() ?? '';
  if (why) return { status: 409, code: 'gpu_busy', error: `Its graphics card is in use: ${why}.` };
  return null;
}

/**
 * Runs the job on this PC's card in a child process of its own. Its answer: each "out" buffer as base64, in the order
 * given. Refused when a GPU job runs already; stopped when its time runs out, a dispatch hangs, or `signal` ends it.
 * Never throws: Dawn failing or the card being lost gives "no_gpu".
 */
export async function runGpuJob(job: GpuJob, signal?: AbortSignal, owner = ''): Promise<GpuAnswer> {
  if (current) return { ok: false, status: 409, code: 'gpu_busy', error: 'Its graphics card is running another app\'s GPU job. Try again when it has finished.' };
  const t0 = Date.now();
  const mine: Running = { id: job.id, owner, startedAt: t0, stop: new AbortController() };
  current = mine;
  markGpuJob(true);
  const stopped = signal ? AbortSignal.any([signal, mine.stop.signal]) : mine.stop.signal;
  let child: ChildProcess | null = null;
  let answer: GpuAnswer;
  try {
    // An update or a new install brought an app folder without Microsoft's shader compiler: put back, before Dawn
    // loads, only when this PC's owner agreed (src/gpucompiler.ts). Without it Dawn's own compiler does the work.
    let agreed = false;
    try { agreed = gpuHooks.compilerAgreed?.() === true; } catch { /* not agreed */ }
    const line = await compilerBeforeJob(agreed, gpuHooks.compiler ?? compilerPlaces());
    if (line) try { gpuHooks.said?.(line); } catch { /* the log is not worth failing the job for */ }
    answer = await new Promise<GpuAnswer>(resolve => {
      let err = '';
      let ended = false;
      let adapter: GpuProbe | null = null;
      let watch: ReturnType<typeof setTimeout> | null = null;
      const finish = (a: GpuAnswer) => {
        if (ended) return;
        ended = true;
        clearTimeout(allTimer);
        if (watch) clearTimeout(watch);
        stopped.removeEventListener('abort', onStop);
        if (child && child.exitCode === null && !child.killed) child.kill();
        resolve(a);
      };
      const fail = (status: number, code: string, error: string) => finish({ ok: false, status, code, error });
      const arm = (ms: number, why: string) => {
        if (watch) clearTimeout(watch);
        watch = setTimeout(() => fail(408, 'too_long', why), ms);
      };
      const allTimer = setTimeout(() => fail(408, 'too_long', `It ran over its ${job.seconds} seconds and was stopped.`), job.seconds * 1000);
      const onStop = () => fail(409, mine.why?.code ?? 'stopped', mine.why?.error ?? 'Stopped.');
      if (stopped.aborted) return onStop();
      stopped.addEventListener('abort', onStop, { once: true });
      try {
        child = startChild();
      } catch (e) {
        return fail(503, 'no_gpu', `The GPU worker did not start (${(e as Error).message.slice(0, 200)}).`);
      }
      child.stderr?.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-4000); });
      arm(START_MS, `Its graphics card did not start the job in ${START_MS / 1000} s, so it was stopped.`);
      child.on('message', (m: ChildMsg) => {
        if (m.type === 'adapter') {
          adapter = m.probe;
          probe = m.probe;
        } else if (m.type === 'compiled') arm(DISPATCH_KILL_MS, `One dispatch ran over ${DISPATCH_KILL_MS / 1000} s and was stopped: give each workgroup less work.`);
        else if (m.type === 'dispatch') arm(DISPATCH_KILL_MS, `One dispatch ran over ${DISPATCH_KILL_MS / 1000} s and was stopped: give each workgroup less work.`);
        else if (m.type === 'done') {
          const a = adapter && adapter.ok ? adapter : null;
          finish({ ok: true, outputs: m.outputs, ms: Date.now() - t0, dispatches: m.dispatches, workgroups: job.workgroups, longestDispatchMs: Math.round(m.longest), adapter: a?.adapter ?? '', backend: a?.backend ?? backendHere(), job: job.id });
        } else if (m.type === 'error') {
          if (m.code === 'no_gpu' && !(adapter && adapter.ok)) {
            probe = { ok: false, reason: m.error, backend: backendHere(), at: new Date().toISOString() };
            checkedAt = Date.now();
            failures++;
            checkLater();
          }
          const status = m.code === 'bad_wgsl' || m.code === 'bad_request' ? 400 : m.code === 'too_big' ? 413 : m.code === 'too_long' ? 408 : m.code === 'no_gpu' ? 503 : 422;
          fail(status, m.code, m.error);
        }
      });
      child.on('error', e => fail(503, 'no_gpu', `The GPU worker failed (${e.message.slice(0, 200)}).`));
      // 'close', not 'exit': the worker sends "done" and ends at once, and its 'exit' can come before that message (and
      // its last error lines) has been read from the pipe; 'close' comes after the message channel and stderr are drained.
      // On 'exit' a whole job was lost as "ended before the job did (code 0)" (2 in 474 jobs, stress run 13-14 Dec).
      child.on('close', (code, sig) => fail(503, 'no_gpu', `The GPU worker ended before the job did (${sig ?? `code ${code}`})${tail(err) ? `: ${tail(err)}` : ''}.`));
      try {
        child.send({ type: 'job', job: { wgsl: job.wgsl, entry: job.entry, workgroups: job.workgroups, buffers: job.buffers.map(x => ({ binding: x.binding, type: x.type, size: x.size, data: x.data ? new Uint8Array(x.data) : null, out: x.out })) } });
      } catch (e) {
        fail(503, 'no_gpu', `The GPU worker could not be asked (${(e as Error).message.slice(0, 200)}).`);
      }
    });
  } catch (e) {
    answer = { ok: false, status: 503, code: 'no_gpu', error: `The GPU job failed (${(e as Error).message.slice(0, 200)}).` };
  } finally {
    const c = child as ChildProcess | null;
    if (c && c.exitCode === null && !c.killed) c.kill();
    current = null;
    markGpuJob(false);
  }
  try { gpuHooks.done?.(Date.now() - t0, answer.ok); } catch { /* the log is not worth failing the job for */ }
  return answer;
}
