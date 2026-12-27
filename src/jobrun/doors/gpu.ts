// The GPU door (src/gpu.ts): a linked admin PC sends an app's WebGPU compute shader to run here on this PC's graphics
// card, with no AI model. Only when this PC's owner ticked "Run GPU compute for apps" (allow.gpu), never for a guest
// link, never while this PC's owner has asked for it back, a model here is loaded on the card or answering, or another GPU job
// runs. Dawn runs in a child process of its own: it failing gives "no_gpu" and never stops this PC.
import * as carry from '../../carry.ts';
import { cleanGpuJob, gpuRefusal, runGpuJob } from '../../gpu.ts';
import { log } from '../../log.ts';
import { hostLog } from '../../pclog.ts';
import { inUse } from '../../pcbusy.ts';
import { d } from '../shared.ts';
import { doneTally, loadedHere, loadedRefusal } from './compute.ts';
import type { Door } from './door.ts';

export const gpuCompute: Door = async (c, n) => {
  const { res, body, who, guest, away } = c;
  const { workerJson } = n;
  const name = n.shareState.name;
  if (guest) return workerJson(res, 403, { error: `"${name}" never runs compute for a guest link.`, code: 'guest_link' });
  if (!carry.cleanAllow(n.shareState.allow).gpu) return workerJson(res, 403, { error: `"${name}" has not allowed GPU compute for apps (its owner ticks "Run GPU compute for apps" on This PC).`, code: 'gpu_off' });
  if (away) return workerJson(res, 409, { error: `"${name}" is being used by its owner for now.`, code: 'owner_away' });
  if (d.busy()) return workerJson(res, 409, { error: `"${name}" is answering with a model now. Try again when it has finished.`, code: 'gpu_busy' });
  // A model loaded here (on the card or not): in use for chats, as the host's GET /pcs says, unless the app reserved this PC.
  const loaded = loadedRefusal(`"${name}"`, { ...loadedHere(), reservedByMe: body.reserved === true });
  if (loaded) return workerJson(res, loaded.status, { error: loaded.error, code: loaded.code });
  const no = gpuRefusal();
  if (no) return workerJson(res, no.status, { error: `"${name}": ${no.error}`, code: no.code });
  const use = await inUse({ node: true }).catch(() => ({ busy: false, why: '' }));
  if (use.busy) return workerJson(res, 409, { error: `"${name}" is in use: ${use.why}.`, code: 'in_use' });
  const asked = cleanGpuJob(body);
  if ('error' in asked) return workerJson(res, asked.status, { error: asked.error, code: asked.code });
  // The link closing (the host gave up or was stopped) stops the job here too.
  const stop = new AbortController();
  res.once('close', () => { if (!res.writableEnded) stop.abort(); });
  const a = await runGpuJob(asked.job, stop.signal, `link:${who.hash}`);
  if (!a.ok) {
    log.info('compute', `GPU for ${hostLog(who)}: refused or failed (${a.code}): ${a.error}`);
    return workerJson(res, a.status, { error: a.error, code: a.code });
  }
  doneTally.add(who.name, `the GPU (${a.adapter})`, a.ms);
  return workerJson(res, 200, { outputs: a.outputs, ms: a.ms, dispatches: a.dispatches, workgroups: a.workgroups, longestDispatchMs: a.longestDispatchMs, adapter: a.adapter, backend: a.backend, job: a.job });
};
