// The compute door (src/compute.ts): a linked admin PC sends an app's WebAssembly job to run here on this PC's CPU and
// RAM, with no AI model. Only when this PC's owner ticked "Run compute for apps" (allow.compute), never for a guest
// link, never while this PC's owner has asked for it back, a model here is answering or loaded (unless the app reserved
// this PC), or a person is using it. One job at a time.
import * as carry from '../../carry.ts';
import { appThreads, cleanJob, cpuComputing, runJob, stopJob } from '../../compute.ts';
import { stopGpuJob } from '../../gpu.ts';
import { log } from '../../log.ts';
import { hostLog } from '../../pclog.ts';
import { inUse } from '../../pcbusy.ts';
import { availableParallelism } from 'node:os';
import { d } from '../shared.ts';
import type { Door } from './door.ts';

/**
 * Compute jobs that went well, added up: one log line a minute for each asking PC and module (how many, the median
 * time), not one per job. A busy app sent a line a second and could fill the day's log and hide later faults. A failure
 * still gets its own line. `write`, `now` and `everyMs` are for tests; `flush` writes what is held now.
 */
export class DoneTally {
  private held = new Map<string, { pc: string; what: string; ms: number[] }>();
  private since = 0;
  private timer: NodeJS.Timeout | null = null;
  private write: (line: string) => void;
  private now: () => number;
  private everyMs: number;
  constructor(write: (line: string) => void = line => log.info('compute', line), now: () => number = Date.now, everyMs = 60_000) {
    this.write = write;
    this.now = now;
    this.everyMs = everyMs;
  }

  /** One job done for `pc` (its name), on `what` (the module, or the GPU), in `ms`. */
  add(pc: string, what: string, ms: number): void {
    if (this.held.size && this.now() - this.since >= this.everyMs) this.flush();
    if (!this.held.size) {
      this.since = this.now();
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this.flush();
        }, this.everyMs);
        this.timer.unref?.();
      }
    }
    const k = JSON.stringify([pc, what]);
    const h = this.held.get(k) ?? { pc, what, ms: [] };
    h.ms.push(ms);
    this.held.set(k, h);
  }

  /** Writes a line for each asking PC and module held, and starts again. */
  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const h of this.held.values()) {
      const sorted = [...h.ms].sort((a, b) => a - b);
      const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
      this.write(`for "${h.pc}": ${h.ms.length} ${h.ms.length === 1 ? 'job' : 'jobs'} done on ${h.what}, median ${mid} ms`);
    }
    this.held.clear();
  }
}

/** The compute and GPU doors' tally. */
export const doneTally = new DoneTally();

/** A refusal of an app's job: its status, code and plain words. */
export interface NotFree { status: 409; code: string; error: string }

/**
 * A PC with a model loaded is in use for chats (or pictures), as GET /app/v1/pcs says (not freeForWork): an app's job is
 * refused there, unless that app reserved the PC (POST /pcs/reserve frees the models not answering; one loaded after is
 * the app's own choice). `name`: the PC as the words start ("This PC", or its name in quotes).
 */
export function loadedRefusal(name: string, o: { chat: boolean; picture?: boolean; reservedByMe: boolean }): NotFree | null {
  if (o.reservedByMe) return null;
  if (o.chat) return { status: 409, code: 'loaded', error: `${name} has a chat model loaded (it is in use for chats). Free it or reserve the PC first.` };
  if (o.picture) return { status: 409, code: 'loaded', error: `${name} has a picture model loaded (it is in use for pictures). Free it or reserve the PC first.` };
  return null;
}

/** What is loaded on this PC, as its hello tells a linked PC: a chat model in a runner (or loading), a picture model connected. */
export const loadedHere = () => ({ chat: d.chatList().some(m => !!d.runnerFor(m.id)), picture: d.imagePane?.view?.state === 'connected' });

/**
 * A person using a PC (a full-screen program, another program on its card, a key press lately: src/pcbusy.ts), by its
 * owner's "Agents may run while I use this PC" setting; `node` gives that setting's default (on for a PC shared as a
 * node, off otherwise), as the Agents page shows it. A look that fails holds nothing.
 */
export async function inUseRefusal(name: string, o: { node: boolean; ownGpu?: boolean }): Promise<NotFree | null> {
  const use = await inUse(o).catch(() => ({ busy: false, why: '' }));
  return use.busy ? { status: 409, code: 'in_use', error: `${name} is in use: ${use.why}.` } : null;
}

export const compute: Door = async (c, n) => {
  const { res, body, who, guest, away } = c;
  const { workerJson } = n;
  const name = n.shareState.name;
  if (guest) return workerJson(res, 403, { error: `"${name}" never runs compute for a guest link.`, code: 'guest_link' });
  if (!carry.cleanAllow(n.shareState.allow).compute) return workerJson(res, 403, { error: `"${name}" has not allowed compute for apps (its owner ticks "Run compute for apps" on This PC).`, code: 'compute_off' });
  if (away) return workerJson(res, 409, { error: `"${name}" is being used by its owner for now.`, code: 'owner_away' });
  if (d.busy()) return workerJson(res, 409, { error: `"${name}" is answering with a model now. Try again when it has finished.`, code: 'busy' });
  if (cpuComputing()) return workerJson(res, 409, { error: `"${name}" is running another compute job.`, code: 'computing' });
  // A model loaded here and idle between chats: in use for chats, as the host's GET /pcs says, unless the host says the
  // app reserved this PC (the reserve freed the models not answering here).
  const loaded = loadedRefusal(`"${name}"`, { ...loadedHere(), reservedByMe: body.reserved === true });
  if (loaded) return workerJson(res, loaded.status, { error: loaded.error, code: loaded.code });
  // A person at that PC (a full-screen program, another program on its card, or a key press lately), by its owner's own
  // "Agents may run while I use this PC" setting (src/pcbusy.ts): on for a node unless its owner turned it off.
  const use = await inUse({ node: true }).catch(() => ({ busy: false, why: '' }));
  if (use.busy) return workerJson(res, 409, { error: `"${name}" is in use: ${use.why}.`, code: 'in_use' });
  // At most the threads this PC's owner lets apps use ("CPU threads apps may use": all but one unless changed).
  const asked = cleanJob(body, appThreads(availableParallelism(), n.shareState.computeThreads));
  if ('error' in asked) return workerJson(res, asked.status, { error: asked.error, code: asked.code });
  // The link closing (the host gave up or was stopped) stops the job here too.
  const stop = new AbortController();
  res.once('close', () => { if (!res.writableEnded) stop.abort(); });
  const a = await runJob(asked.job, stop.signal, `link:${who.hash}`);
  if (!a.ok) {
    log.info('compute', `for ${hostLog(who)}: refused or failed (${a.code}): ${a.error}`);
    return workerJson(res, a.status, { error: a.error, code: a.code });
  }
  doneTally.add(who.name, `module ${a.module}`, a.ms);
  return workerJson(res, 200, { outputs: a.outputs, ms: a.ms, threads: a.threads, module: a.module, job: a.job });
};

/** Stops a job (CPU or GPU) the same linked PC started here (POST /app/v1/compute/stop on that PC). */
export const computeStop: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  if (guest) return n.workerJson(res, 403, { error: 'A guest link runs no compute.', code: 'guest_link' });
  const id = typeof body.job === 'string' ? body.job : '';
  if (!stopJob(id, `link:${who.hash}`) && !stopGpuJob(id, `link:${who.hash}`)) return n.workerJson(res, 404, { error: `No job "${id.slice(0, 20)}" from this PC is running on "${n.shareState.name}".`, code: 'no_job' });
  log.info('compute', `stopped for ${hostLog(who)}: job ${id}`);
  return n.workerJson(res, 200, { ok: true });
};
