// One loaded model = one worker process (llama-server for chat, sd-server for images). Connect starts it and waits
// until it answers; Disconnect ends the process and waits until Windows says it is gone, so its memory is really
// back. Nothing starts on its own.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { constants, setPriority } from 'node:os';
import { alive } from './hardware.ts';
import { forget, remember } from './runnerkeys.ts';
import { startFact } from './runnerpush.ts';
import type { Device } from './runtimes.ts';
import * as leftovers from './leftovers.ts';
import { libDirEnv } from './libdir.ts';
import { dllLine, dllNotFound } from './vcrt.ts';
import { watchRunner } from './runnerexit.ts';
import { onExit } from './exithook.ts';
import { timeUpLine } from './loadlimit.ts';
import type { LoadTrack, LoadView } from './loadeta.ts';

export type PaneState = 'disconnected' | 'loading' | 'connected' | 'unloading' | 'failed';
export type Asked = 'auto' | 'gpu' | 'cpu';

export interface UnloadReport {
  seconds: number;
  /** RAM in use: before Connect, while connected, and after the process ended (bytes). */
  baseline: number;
  loaded: number;
  after: number;
  /** The process is gone (checked with the system, not assumed). */
  gone: boolean;
}

export interface WorkerView {
  state: PaneState;
  model: string | null;
  modelName: string | null;
  device: Device | null;
  asked: Asked;
  threads: number;
  pid: number | null;
  /** What went wrong, in plain words; detail = the runner's own last lines. */
  error: string | null;
  detail: string | null;
  /** Something worth saying that is not a fault, e.g. "The graphics chip ran out of memory, so this runs on the CPU". */
  note: string | null;
  loadStartedAt: number | null;
  /** Expected load time, for the progress bar (an estimate: the last load of this model, or its size). */
  expectedSeconds: number;
  loadSeconds: number | null;
  /** What the runner is doing while it loads, from its own output ("reading the model file"). */
  stage: string | null;
  lastUnload: UnloadReport | null;
  /** The runner build it was started with (runtimes.json id, such as llama-cuda), for the fault record and the run history. */
  pin?: string | null;
  /** While a chat model loads: the loading screen's figures (src/loadeta.ts), filled in by the status. */
  load?: LoadView | null;
}

export interface LaunchSpec {
  exe: string;
  /**
   * `key`: new for every start; a runner that can take one is started with it (src/runnerkeys.ts). `host`: the loopback
   * address it is to listen on (127.0.0.1 for chat; a new private one for pictures: pictureHost).
   */
  args: (port: number, key: string, host: string) => string[];
  /** Resolves true once the runner answers on `host`:`port`. */
  ready: (port: number, host: string) => Promise<boolean>;
  device: Device;
  /** Which build of that device's runner it is ('cuda13' for the CUDA 13.4 one), for what a start says it ran on. */
  runner?: string;
  /** The runner build (runtimes.json id): kept in the view (WorkerView.pin). */
  id?: string;
  /** Most seconds to wait; a big model read from a hard disk can take minutes. */
  timeoutSeconds: number;
  /** More environment for the runner (expert parallel's LLAMA_EXPERT_SPLIT); unset: none. */
  env?: Record<string, string>;
}

/**
 * What a runner is started with besides this PC's own settings: a CUDA runner gets room for the code the NVIDIA driver
 * compiles for the card (a Pascal card's is compiled at the first start and kept; with too little room it is compiled
 * again at every start). A size the PC's owner set is kept. Undefined: the runner gets this PC's settings as they are.
 */
export function runnerEnv(device: Device, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv | undefined {
  if (device !== 'cuda') return undefined;
  return { ...base, CUDA_CACHE_MAXSIZE: base.CUDA_CACHE_MAXSIZE || String(4 * 2 ** 30) };
}

/** The last chat runner start on this PC: on which device, seconds until it answered, and its own lines about the card. */
export let lastStart: { device: Device; runner?: string; seconds: number | null; lines: string[] } | null = null;

/**
 * A new loopback address for the picture runner: 127.x.y.z, x, y and z each 1 to 254 (so never 127.0.0.1). sd-server
 * takes no key and its build answers other sites' pages (it sends CORS headers), so it is kept off the one loopback
 * address a web page would try. The address is new at every start and kept only in this process (Worker.host); the
 * whole of 127/8 answers on loopback (Windows included).
 */
export function pictureHost(bytes: Uint8Array = randomBytes(3)): string {
  return `127.${[0, 1, 2].map(i => 1 + (bytes[i] % 254)).join('.')}`;
}

export function freePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, host, () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** How long one "is it ready" ask of a loading runner may take before it counts as not ready yet. */
export const READY_ASK_MS = 5000;

/**
 * Whole lines from pieces of a stream: a line's start is held until its end comes. Progress bars redraw with a
 * carriage return, so it ends a line too. A held part past 4,000 characters is let go as it is, and so is a picture
 * runner's progress bar; `rest()` gives what is held when the stream ends.
 */
export function lineSplitter(): ((piece: string) => string[]) & { rest: () => string[] } {
  let held = '';
  const split = (piece: string) => {
    const parts = (held + piece).split(/\r\n|\r|\n/);
    held = parts.pop() ?? '';
    // A "\r" at the very end may be the first half of "\r\n": the "\n" then makes an empty line, which is dropped.
    // The picture runner's bar ends in its rate with no line end ("| 3/20 - 1.20s/it"): it is whole, and shown now.
    if (held.length > 4000 || /\d\/\d+ - [\d.]+(s\/it|it\/s)\s*$/.test(held)) {
      parts.push(held);
      held = '';
    }
    return parts.filter(Boolean);
  };
  const rest = () => {
    const last = held;
    held = '';
    return last ? [last] : [];
  };
  return Object.assign(split, { rest });
}

/** Loading stages from what llama-server and sd-server print, so the bar can say what it is doing. */
function stageOf(line: string): string | null {
  if (/load_tensors|loading tensors|loading model|load_model|llama_model_load|model_loader/i.test(line)) return 'Reading the model file';
  if (/text encoder|clip|t5|llm.*load|conditioner/i.test(line)) return 'Reading the text encoder';
  if (/vae|taesd/i.test(line)) return 'Reading the image decoder';
  if (/warming up|warmup/i.test(line)) return 'Warming up';
  if (/kv.?cache|context/i.test(line)) return 'Setting aside memory for the conversation';
  if (/listening|server is listening|HTTP server/i.test(line)) return 'Starting to listen';
  return null;
}

export class Worker {
  readonly pane: 'chat' | 'image';
  view: WorkerView;
  port: number | null = null;
  /** The loopback address the runner listens on: 127.0.0.1 for chat, a new private one at each picture runner start. */
  host = '127.0.0.1';
  private child: ChildProcess | null = null;
  /** One more for every end(): a start that sees it change starts nothing. */
  private ends = 0;
  private log: string[] = [];
  private errors: string[] = [];
  /** The last start ran out of its time (src/loadlimit.ts). */
  timedOut = false;
  /** This start's lines about the devices it found and used (runnerpush.startFact), from the first on. */
  facts: string[] = [];
  /** The load being followed (src/loadeta.ts): it reads the runner's progress dots as they come. */
  track: LoadTrack | null = null;
  /** Lines from the runner, for listeners (image progress reads them). */
  onLine: ((line: string) => void) | null = null;
  onExit: (() => void) | null = null;
  /** Takes this worker's step off the exit list (src/exithook.ts); set only while a runner is held, so a pane with none adds nothing. */
  private dropExit: (() => void) | null = null;

  constructor(pane: 'chat' | 'image') {
    this.pane = pane;
    this.view = Worker.empty('auto', 0);
  }

  /** A runner is held: it is ended with TOMLIN. */
  private holdExit(): void {
    this.dropExit ??= onExit(() => this.killNow());
  }

  /** No runner is held now: the exit step goes. */
  private letExit(): void {
    this.dropExit?.();
    this.dropExit = null;
  }

  static empty(asked: Asked, threads: number): WorkerView {
    return { state: 'disconnected', model: null, modelName: null, device: null, asked, threads, pid: null, error: null, detail: null, note: null, loadStartedAt: null, expectedSeconds: 0, loadSeconds: null, stage: null, lastUnload: null };
  }

  get base(): string | null {
    return this.port ? `http://${this.host}:${this.port}` : null;
  }

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  /** The runner's last lines, error lines first. */
  tail(n = 8): string {
    const last = this.log.slice(-n);
    return [...this.errors.filter(e => !last.includes(e)), ...last].join('\n');
  }

  /**
   * Starts the runner and waits until it answers. Returns 'ready', 'failed' (it stopped or never answered: the
   * caller may try another device) or 'cancelled' (Disconnect was pressed while it loaded).
   */
  async launch(spec: LaunchSpec): Promise<'ready' | 'failed' | 'cancelled'> {
    const ends = this.ends;
    const host = this.pane === 'image' ? pictureHost() : '127.0.0.1';
    const port = await freePort(host);
    // Ended while the port was found (Disconnect pressed at once): nothing is started, so nothing is left running.
    if (this.ends !== ends) return 'cancelled';
    const key = randomBytes(24).toString('hex');
    this.log = [];
    this.errors = [];
    this.facts = [];
    this.timedOut = false;
    const child = spawn(spec.exe, spec.args(port, key, host), { windowsHide: true, env: libDirEnv(spec.exe, spec.env ? { ...(runnerEnv(spec.device) ?? process.env), ...spec.env } : runnerEnv(spec.device)) });
    const started = Date.now();
    // Ended without Disconnect (or a load that ran out of time): its exit and last error lines go in the log.
    const exitLog = watchRunner(child, spec.exe, () => this.child !== child, { feed: true });
    const start = this.pane === 'chat' ? { device: spec.device, ...(spec.runner ? { runner: spec.runner } : {}), seconds: null as number | null, lines: [] as string[] } : null;
    if (start) lastStart = start;
    // A picture runner works below normal priority: on a PC with few cores, TOMLIN itself and Windows (the network, the
    // link to the PC that asked) still get their turn, and a long picture on the CPU is not mistaken for a lost PC.
    if (this.pane === 'image' && child.pid) {
      try {
        setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not allowed here: it runs at normal priority, as before.
      }
    }
    leftovers.started(child.pid, spec.exe);
    this.child = child;
    this.holdExit();
    this.port = port;
    this.host = host;
    const base = `http://${host}:${port}`;
    remember(base, key);
    this.view = { ...this.view, device: spec.device, pid: child.pid ?? null, stage: 'Starting the runner', pin: spec.id ?? null };
    const keep = (lines: string[]) => {
      this.log = [...this.log, ...lines].slice(-60);
      this.errors = [...this.errors, ...lines.filter(l => /\b(error|failed|out of memory)\b|^\S+\s+E\s|FilterExpression|unknown (test|filter)/i.test(l))].slice(-8);
      const facts = lines.filter(startFact);
      if (facts.length && this.facts.length < 40) this.facts = [...this.facts, ...facts].slice(0, 40);
      if (start) start.lines = [...start.lines, ...facts].slice(0, 12);
      for (const l of lines) {
        if (this.view.state === 'loading') {
          const s = stageOf(l);
          if (s) this.view.stage = s;
        }
        this.onLine?.(l);
      }
    };
    // Each stream on its own, whole lines only: a pipe cuts a line anywhere, and a cut "using device CUDA0" line once
    // made a start on the card look like one on the CPU.
    for (const stream of [child.stdout, child.stderr]) {
      const split = lineSplitter();
      // Decoded as a stream: a character of two or more bytes (a model path in another language) cut by a chunk stays whole.
      stream?.setEncoding('utf8');
      const errors = stream === child.stderr;
      const take = (lines: string[]) => {
        if (errors) for (const l of lines) exitLog.line(l);
        keep(lines);
      };
      stream?.on('data', (b: string) => {
        this.track?.text(b);
        take(split(b));
      });
      stream?.on('end', () => take(split.rest()));
    }
    let exited = false;
    child.on('exit', code => {
      exited = true;
      forget(base);
      // Ended before it said a word, for want of a DLL: on a clean Windows, the Visual C++ Runtime (src/vcrt.ts).
      if (dllNotFound(code)) this.errors = [...this.errors, dllLine()];
      leftovers.ended(child.pid);
      if (this.child === child) {
        this.child = null;
        this.port = null;
        this.letExit();
        this.onExit?.();
      }
    });
    child.on('error', () => {
      exited = true;
    });
    const until = Date.now() + spec.timeoutSeconds * 1000;
    while (Date.now() < until) {
      // Ended from outside (Disconnect while loading).
      if (this.child !== child && !exited) return 'cancelled';
      if (this.child !== child) return this.view.state === 'unloading' ? 'cancelled' : 'failed';
      if (exited) return 'failed';
      try {
        // Never longer than the time left: an "is it ready" ask the runner takes and never answers held the load past
        // its limit (stress test DL-S18, 5 Dec 2026).
        const asked = spec.ready(port, host);
        asked.catch(() => undefined);
        const left = Math.max(50, Math.min(READY_ASK_MS, until - Date.now()));
        let timer: ReturnType<typeof setTimeout> | undefined;
        const ok = await Promise.race([asked, new Promise<boolean>(r => { timer = setTimeout(() => r(false), left); })]).finally(() => clearTimeout(timer));
        if (ok) {
          if (start) start.seconds = Math.round((Date.now() - started) / 100) / 10;
          return 'ready';
        }
      } catch {
        // not listening yet
      }
      await sleep(400);
    }
    // Out of time: said in the runner's tail (whyItFailed reads it) and not started again (pane.ts reads timedOut).
    this.timedOut = true;
    this.errors = [...this.errors, timeUpLine(spec.timeoutSeconds)].slice(-8);
    this.log = [...this.log, timeUpLine(spec.timeoutSeconds)].slice(-60);
    await this.end();
    return 'failed';
  }

  /** Ends the runner and waits until the system no longer lists it. True when it is gone. */
  async end(): Promise<boolean> {
    this.ends++;
    const child = this.child;
    if (this.port) forget(`http://${this.host}:${this.port}`);
    this.child = null;
    this.port = null;
    this.letExit();
    if (!child?.pid) return true;
    const pid = child.pid;
    const exited = new Promise<void>(r => (child.exitCode !== null || child.signalCode !== null ? r() : child.once('exit', () => r())));
    child.kill();
    await Promise.race([exited, sleep(5000)]);
    if (alive(pid) && process.platform === 'win32') {
      // It did not end when asked: force it, with anything it started.
      await new Promise(r => execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => r(null)));
    } else if (alive(pid)) child.kill('SIGKILL');
    for (let i = 0; i < 25 && alive(pid); i++) await sleep(200);
    return !alive(pid);
  }

  private killNow(): void {
    if (this.child && this.child.exitCode === null) this.child.kill();
  }
}
