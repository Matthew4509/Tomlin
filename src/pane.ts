// A pane's connection: Disconnected -> Loading -> Connected -> Unloading -> Disconnected (or Failed). Auto tries the
// graphics chip first and falls back to the CPU, saying which was used and why. Disconnect ends the worker and
// records the memory before, during and after, so the bar can show it really came back.
import { freemem, totalmem } from 'node:os';
import { Worker, type Asked, type LaunchSpec, type WorkerView } from './worker.ts';
import type { Device } from './runtimes.ts';
import { log } from './log.ts';
import { MAX_STOPPED, maxFault, ranOutOfMemory } from './llama.ts';
import { RUNNER_WORD } from './vcrt.ts';
import { LoadTrack, type LoadPlan } from './loadeta.ts';
import { watchDrive } from './diskwatch.ts';
import { speedTestRunning, stopSpeedTest } from './speedtest.ts';

export interface ConnectRequest {
  model: string;
  modelName: string;
  asked: Asked;
  threads: number;
  /** Devices to try, best first, already limited to what is installed and what `asked` allows. */
  devices: Device[];
  expectedSeconds: number;
  /** What the load is (src/loadeta.ts): its size, drive and lenders, for the loading screen's estimate and progress. */
  plan?: LoadPlan;
  build: (device: Device) => LaunchSpec;
  /** A second try on the same device with other settings, given the runner's last lines (null = no second try). */
  retry?: (device: Device, tail: string) => LaunchSpec | null;
  /** Plain words for why it failed, from the runner's last lines; `pin` is the runner build that start used. */
  why: (tail: string, pin?: string) => string;
  /**
   * A fault of the file itself (unknown packing, unknown kind of model, damaged bytes), from the runner's last lines: no
   * other device would read the file either, so the next one is not tried (src/llama.ts fileFault).
   */
  fileFault?: (tail: string) => boolean;
  /**
   * Once a start answers: why it must count as failed all the same ('' when it is fine), from its lines about the
   * devices (a card runner that put the model on the CPU), so the next device is tried and the reason is said.
   */
  started?: (device: Device, facts: string[]) => string;
  /** Said once connected (why Auto chose what it chose). */
  note?: string;
  /** Said after `note` once it ends, read then: what a start or its second try changed (the cards it runs on). */
  noteLater?: () => string | undefined;
}

/** A chat runner that crashed while loaded, or a model that did not load (src/faults.ts keeps the record). */
export interface PaneFault {
  kind: 'crash' | 'load';
  model: string;
  modelName: string;
  pin: string;
  device: Device | '';
  tail: string;
  /** What the pane said, in its own words. */
  error: string;
}

/**
 * A runner's last lines for the log: lines that carry a prompt left out, then whole lines from the end up to about `max`
 * characters, starting with "…" when some were left out. One line longer than that keeps its end, from a word start.
 */
export function runnerSaid(detail: string, max = 600): string {
  const lines = String(detail ?? '').split(/\r?\n/).filter(l => l.trim() && !/prompt/i.test(l));
  const kept: string[] = [];
  let size = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const add = lines[i].length + (kept.length ? 1 : 0);
    if (size + add > max) break;
    kept.unshift(lines[i]);
    size += add;
  }
  if (kept.length === lines.length) return kept.join('\n');
  if (kept.length) return `…${kept.join('\n')}`;
  const end = lines.at(-1)!.slice(-max);
  const from = end.search(/\s\S/);
  return `…${from >= 0 ? end.slice(from + 1) : end}`;
}

const DEVICE_NAME: Record<Device, string> ={ cpu: 'the CPU', vulkan: 'the graphics chip (Vulkan)', cuda: 'the NVIDIA card (CUDA)', rocm: 'the AMD card (ROCm)' };
const upFirst = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
const ramUsed = () => totalmem() - freemem();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** A runner that ran this long since its last start counts as well again: a later stop gets two restarts afresh. */
const WELL_AGAIN_MS = 10 * 60_000;

export class Pane {
  /** Told of every chat runner fault on this PC (set by the server: src/server/faults.ts). */
  static onFault: ((f: PaneFault) => void) | null = null;
  /**
   * Told when a chat runner stopped because a PC lending to it went away (set by the server: src/server/faults.ts), so
   * the lender's own reason can be said: `say` puts those words in place of MAX_STOPPED while the pane is still failed.
   */
  static onLenderStop: ((p: Pane, tail: string, say: (error: string) => void) => void) | null = null;
  /** Every chat pane, so an answer that came back whole can be put down to the runner that wrote it (by its address). */
  static readonly chats = new Set<Pane>();
  /** How long to wait before each restart of a chat runner that stopped on its own while loaded: two at most. */
  static restartWaits: number[] = [3000, 10_000];
  /**
   * Runs a restart as a turn of the server's placement (src/server/panes.ts connectChat's line), so no other load is
   * placed in the same moment; set by the server. None: started at once (S5).
   */
  static placeTurn: (<T>(start: () => Promise<T>) => Promise<T>) | null = null;
  /** Why a model that stopped on its own must not be started again here ('' when it may), set by the server. */
  restartWhy: ((model: string) => string) | null = null;
  /** Each start, restart and drop takes a new number: a restart waiting from an older one is let go. */
  private startNo = 0;
  /** Each load (connect) takes a new number, a Disconnect does not: a fault of an overtaken load is left alone (S4). */
  private loadNo = 0;
  /** The last start asked, kept for a restart. */
  private lastReq: ConnectRequest | null = null;
  /** Restarts since the person last loaded it (or since it last ran well for a while). */
  private restarts = 0;
  private upSince = 0;
  readonly worker: Worker;
  private baseline = 0;
  private connectedRam = 0;
  /** The unload under way, if any: a connect (or a second unload) waits for it rather than racing it. */
  private ending: Promise<WorkerView> | null = null;
  /** Called on every change of state, e.g. to remember load times. */
  onChange: ((view: WorkerView) => void) | null = null;

  private readonly name: string;

  constructor(pane: 'chat' | 'image') {
    this.name = pane;
    this.worker = new Worker(pane);
    if (pane === 'chat') Pane.chats.add(this);
    this.worker.onExit = () => {
      const v = this.worker.view;
      if (v.state === 'connected') {
        const no = this.startNo;
        const stoppedAt = Date.now();
        this.set({ state: 'failed', error: 'The model stopped on its own (often: the PC ran out of memory). Press Connect to load it again.', detail: this.worker.tail(), pid: null });
        // Its last lines arrive just after it ends: a PC lending its card for Max mode that took it back is said so.
        setTimeout(() => {
          const tail = this.worker.tail();
          if (this.worker.view.state === 'failed' && maxFault(tail)) {
            this.set({ error: MAX_STOPPED, detail: tail });
            Pane.onLenderStop?.(this, tail, error => {
              if (this.startNo === no && this.worker.view.state === 'failed') this.set({ error });
            });
          }
          // A runner crash (not a lending PC that left) is kept as a fault, with its last lines.
          else if (this.name === 'chat') {
            this.fault('crash', v, tail, 'The model stopped on its own.');
            this.afterCrash(no, tail, stoppedAt);
          }
        }, 500);
      }
    };
  }

  /**
   * A chat runner that stopped on its own while loaded is started again, twice at most (Pane.restartWaits), then left
   * stopped with the reason. Never after it ran out of memory: it would only run out again. A drop or a new load
   * meanwhile takes a new start number, so this restart is let go. Nor when another model started loading here since it
   * stopped (`stoppedAt`): placed while this one was down, it may have taken this one's room on the card, and the two
   * together could run out of memory or fall back to the CPU (S5); the restart is a placement turn, so that is known.
   */
  private afterCrash(no: number, tail: string, stoppedAt = Date.now()): void {
    const req = this.lastReq;
    if (no !== this.startNo || this.view.state !== 'failed' || !req) return;
    if (this.upSince && Date.now() - this.upSince > WELL_AGAIN_MS) this.restarts = 0;
    if (ranOutOfMemory(tail)) {
      this.set({ error: 'The model ran out of memory and stopped, so it was not started again: it would only run out again. Close other programs, or choose a smaller context or a smaller model, then press Connect.' });
      return;
    }
    const not = this.restartWhy?.(req.model) ?? '';
    if (not) {
      this.set({ error: `The model stopped on its own. It was not started again here: ${not}.` });
      return;
    }
    const waits = Pane.restartWaits;
    if (this.restarts >= waits.length) {
      this.set({ error: `The model stopped on its own again after ${waits.length === 1 ? 'a restart' : `${waits.length} restarts`}, so it is not started again. Its last lines are below. Press Connect to load it again.` });
      log.warn('chat model', `${req.modelName}: stopped on its own after ${waits.length} restarts; not started again.`);
      return;
    }
    const wait = waits[this.restarts++];
    this.set({ error: `The model stopped on its own, so it starts again in ${Math.round(wait / 100) / 10} s (restart ${this.restarts} of ${waits.length}).` });
    log.warn('chat model', `${req.modelName}: stopped on its own; restart ${this.restarts} of ${waits.length} in ${wait} ms.`);
    setTimeout(() => {
      if (no !== this.startNo || this.view.state !== 'failed') return;
      const start = async (): Promise<unknown> => {
        if (no !== this.startNo || this.view.state !== 'failed') return;
        const since = [...Pane.chats].find(o => o !== this && (o.view.state === 'loading' || o.view.state === 'connected') && (o.view.loadStartedAt ?? 0) >= stoppedAt);
        if (since) {
          this.set({ error: `The model stopped on its own. It was not started again by itself: ${since.view.modelName || 'another model'} started loading here after it stopped, and the two might not fit together. Press Connect to load it again.` });
          log.warn('chat model', `${req.modelName}: stopped on its own; not started again, since ${since.view.modelName ?? 'another model'} started loading meanwhile.`);
          return;
        }
        // Not waited for here: the next placement goes on once this one shows as loading (as a placed load does).
        const loading = this.connect(req, { again: true });
        loading.catch(e => console.error('Could not start the model again:', e));
      };
      const turn = Pane.placeTurn ? Pane.placeTurn(start) : start();
      void turn.catch(e => console.error('Could not start the model again:', e));
    }, wait).unref?.();
  }

  get view(): WorkerView {
    return this.worker.view;
  }

  private fault(kind: PaneFault['kind'], v: WorkerView, tail: string, error: string): void {
    if (!v.model) return;
    try {
      Pane.onFault?.({ kind, model: v.model, modelName: v.modelName ?? v.model, pin: v.pin ?? '', device: v.device ?? '', tail, error });
    } catch (e) {
      console.error('Could not keep the runner fault:', e);
    }
  }

  private set(change: Partial<WorkerView>): void {
    // The runner's last lines, without any that carry a prompt (the picture runner prints what it was asked to draw):
    // the log never holds a chat's words or a prompt.
    const said = change.detail ? runnerSaid(String(change.detail)) : '';
    if (change.state === 'failed') log.error(`${this.name} model`, `${this.worker.view.modelName ?? change.modelName ?? ''}: ${change.error ?? ''}${said ? ` (runner said: ${said})` : ''}`);
    this.worker.view = { ...this.worker.view, ...change };
    this.onChange?.(this.worker.view);
  }

  busy(): boolean {
    return this.view.state === 'loading' || this.view.state === 'unloading';
  }

  /**
   * Loads the model; while it loads, the bytes read from its drive are counted for the loading screen
   * (src/diskwatch.ts), and the counting stops when the load ends, however it ends.
   */
  async connect(req: ConnectRequest, o: { again?: boolean } = {}): Promise<WorkerView> {
    this.startNo++;
    this.lastReq = req;
    if (!o.again) this.restarts = 0;
    let watch: { stop: () => void } | null = null;
    try {
      return await this.connectNow(req, () => {
        // Counted from each start (a new watch counts from nothing): a second start reads the file again.
        watch?.stop();
        const track = this.worker.track;
        if (!track) return;
        const w = watchDrive(
          track.plan.drive,
          (bytes, now) => {
            if (this.worker.track === track) track.disk(bytes, now);
          },
          // typeperf gave nothing (a counter name it does not know): not counted, rather than counted as no bytes.
          () => void (track.watched = false),
        );
        track.watched = w.counting;
        watch = w;
      });
    } finally {
      (watch as { stop: () => void } | null)?.stop();
    }
  }

  /**
   * connectSteps, with a fault of its own caught: a throw in req.build or req.retry, no free port, or a start that threw
   * at once ends the runner and fails the pane with the reason, never left 'loading' for good with every later load
   * refused until Disconnect (S4). A start overtaken meanwhile (a new Connect, Disconnect) is left to the one now.
   */
  private async connectNow(req: ConnectRequest, started: () => void): Promise<WorkerView> {
    const no = ++this.loadNo;
    try {
      return await this.connectSteps(req, started);
    } catch (e) {
      const why = `This model did not load: ${(e as Error)?.message ?? String(e)}`.replace(/\.?$/, '.');
      log.error(`${this.name} model`, `${req.modelName}: the start failed: ${(e as Error)?.stack ?? e}`);
      if (no !== this.loadNo || this.view.state !== 'loading') return this.view;
      await this.worker.end().catch(() => undefined);
      if (no !== this.loadNo || this.view.state !== 'loading') return this.view;
      this.set({ state: 'failed', error: why, detail: null, stage: null, pid: null });
      return this.view;
    }
  }

  private async connectSteps(req: ConnectRequest, started: () => void): Promise<WorkerView> {
    // Drop then Connect at once: the old process is ended first, so the new one is never started beside it unseen.
    if (this.ending) await this.ending;
    if (this.view.state === 'connected' || this.view.state === 'loading') await this.disconnect();
    // This start's number: a Connect or Disconnect that comes while it waits for the speed test makes it give way.
    const no = this.startNo;
    if (!req.devices.length) {
      this.set({ state: 'failed', error: req.asked === 'gpu' ? 'GPU cannot be used here: this PC has no graphics chip TOMLIN can use, or no graphics build is installed for it. Press the gear wheel beside Connect, select Run on, pick Auto (or CPU), then press Connect.' : `No model runner (${RUNNER_WORD}) is installed. Run "npm run fetch" in the TOMLIN folder.`, detail: null });
      return this.view;
    }
    this.baseline = ramUsed();
    const lastUnload = this.view.lastUnload;
    this.worker.view = { ...Worker.empty(req.asked, req.threads), lastUnload };
    const startedAt = Date.now();
    this.worker.track = req.plan ? new LoadTrack(req.plan, startedAt) : null;
    this.set({ state: 'loading', model: req.model, modelName: req.modelName, loadStartedAt: startedAt, expectedSeconds: req.plan ? this.worker.track!.view(startedAt).firstSeconds : req.expectedSeconds });
    // A load always wins over Max mode's speed test: llama-bench is ended first, so the card's room is the load's.
    if (speedTestRunning()) {
      this.set({ stage: 'Waiting for the speed test for Max mode to stop' });
      const ended = await stopSpeedTest();
      log.info(`${this.name} model`, `${req.modelName}: the speed test for Max mode was stopped so this load gets the graphics card${ended ? '' : ' (it had not ended after 15 s, so the load starts all the same)'}.`);
      // Another load (or a Disconnect) came meanwhile: its runner is the one, never two on one card.
      if (no !== this.startNo || this.view.state !== 'loading') return this.view;
    }
    // The devices that could not run it, each run of them with the same reason said once ("CUDA and Vulkan could not run
    // it (…), so it runs on the CPU"): the reason's first sentence only, so its advice is never repeated per device.
    const fell: { devices: Device[]; said: string; next: Device }[] = [];
    const noteNow = () => [...(req.note ? [req.note] : []), ...((later => (later ? [later] : []))(req.noteLater?.())), ...fell.map(f => `${upFirst(f.devices.map(d => DEVICE_NAME[d]).join(' and '))} could not run it (${f.said}), so it runs on ${DEVICE_NAME[f.next]}.`)].join(' ') || null;
    for (let i = 0; i < req.devices.length; i++) {
      const device = req.devices[i];
      let spec: LaunchSpec | null = req.build(device);
      let result: 'ready' | 'failed' | 'cancelled' = 'failed';
      let tail = '';
      for (let attempt = 0; spec && attempt < 2; attempt++) {
        this.set({ device, stage: `Starting on ${DEVICE_NAME[device]}` });
        // A new start reads the weights again: its progress is counted from nothing (the clock runs on).
        this.worker.track?.restart();
        started();
        result = await this.worker.launch(spec);
        if (result !== 'failed') break;
        tail = this.worker.tail();
        await this.worker.end();
        // A start that ran out of time is not started again: the same file would take as long again (src/loadlimit.ts).
        spec = attempt === 0 && !this.worker.timedOut ? req.retry?.(device, tail) ?? null : null;
      }
      if (result === 'cancelled' || this.view.state !== 'loading') {
        // Ready, but Disconnect came meanwhile: the runner it started is ended too, never left holding memory.
        if (result === 'ready') await this.worker.end();
        return this.view;
      }
      let noCard = '';
      if (result === 'ready') {
        const seconds = Math.round((Date.now() - (this.view.loadStartedAt ?? Date.now())) / 100) / 10;
        // A moment for the last start lines to arrive before they are read.
        await sleep(300);
        // Disconnect pressed in that moment: it is ending the runner, so the runner is never said to be connected.
        if (this.view.state !== 'loading') return this.view;
        // The runner ended in that moment (it answered, then stopped): a failed start, said from its last lines.
        if (!this.worker.pid) tail = this.worker.tail();
        else {
          noCard = req.started?.(device, this.worker.facts) ?? '';
          if (!noCard) {
            this.connectedRam = ramUsed();
            this.upSince = Date.now();
            this.set({ state: 'connected', pid: this.worker.pid, loadSeconds: seconds, stage: null, note: noteNow() });
            return this.view;
          }
          tail = noCard;
          await this.worker.end();
          if (this.view.state !== 'loading') return this.view;
        }
      }
      const why = noCard ? `${noCard[0].toUpperCase()}${noCard.slice(1)}.` : req.why(tail, this.view.pin ?? undefined);
      // The file itself is at fault: CUDA, then Vulkan, then the CPU would each fail the same way (and a 100 GB file
      // read three times takes many minutes), so the first such fault is the answer.
      const fileAtFault = !noCard && !!req.fileFault?.(tail);
      if (i < req.devices.length - 1 && !this.worker.timedOut && !fileAtFault) {
        const said = noCard || why.replace(/^This model did not load: /, '').split(/(?<=\.)\s+/)[0].replace(/\.$/, '');
        const last = fell.at(-1);
        if (last && last.said === said) last.devices.push(device);
        else fell.push({ devices: [device], said, next: req.devices[i + 1] });
        fell.at(-1)!.next = req.devices[i + 1];
        continue;
      }
      this.set({ state: 'failed', error: why, detail: tail, stage: null, pid: null, note: noteNow() });
      if (this.name === 'chat' && !maxFault(tail)) this.fault('load', this.view, tail, why);
      return this.view;
    }
    return this.view;
  }

  /** Ends the worker (also while it is still loading) and reports how much memory came back. */
  disconnect(): Promise<WorkerView> {
    this.startNo++;
    this.ending ??= this.end().finally(() => { this.ending = null; });
    return this.ending;
  }

  private async end(): Promise<WorkerView> {
    if (this.view.state === 'disconnected') return this.view;
    const t0 = Date.now();
    const loaded = this.view.state === 'connected' ? Math.max(this.connectedRam, ramUsed()) : ramUsed();
    this.set({ state: 'unloading', stage: 'Ending the model process' });
    this.worker.track = null;
    const gone = await this.worker.end();
    // Give Windows a moment to hand the pages back before reading the figure.
    await sleep(1200);
    const report = { seconds: Math.round((Date.now() - t0) / 100) / 10, baseline: this.baseline, loaded, after: ramUsed(), gone };
    this.worker.view = { ...Worker.empty(this.view.asked, this.view.threads), lastUnload: report };
    this.onChange?.(this.worker.view);
    return this.view;
  }
}
