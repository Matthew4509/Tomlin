// The GPU worker (src/gpu.ts): a child process of its own, so Dawn failing to load, a driver fault or the card being
// lost ends this process and never TOMLIN. It takes one message, a check ("probe") or one app's job, answers, and ends.
// It has no files or network of its own to give a shader: a shader reads and writes only the buffers made here.
import { DISPATCH_LIMIT_MS, FIRST_COUNT, nextCount } from './gpusize.ts';

type Probe = { ok: true; adapter: string; vendor: string; architecture: string; driver: string; backend: 'd3d12' | 'vulkan'; at: string } | { ok: false; reason: string; backend: string; at: string };
interface JobIn { wgsl: string; entry: string; workgroups: number; buffers: { binding: number; type: 'storage' | 'read' | 'uniform'; size: number; data: Uint8Array | null; out: boolean }[] }

const backend = process.env.TOMLIN_GPU_BACKEND === 'vulkan' ? 'vulkan' : 'd3d12';
const say = (m: unknown) => new Promise<void>(r => (process.send ? process.send(m, () => r()) : r()));
const fail = async (code: string, error: string) => {
  await say({ type: 'error', code, error: error.slice(0, 600) });
  process.exit(0);
};
// A software device (no card, or no driver for it) is not a graphics card for this.
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|basic render|microsoft basic|warp/i;

type Any = any;

/** Dawn names the card in "device" ("nvidia-quadro-p2000"); "description" is the driver on D3D12. */
function cardName(info: Any): string {
  const dev = String(info.device ?? '').trim();
  if (!dev) return String(info.description || info.vendor || 'a graphics device').trim().slice(0, 120);
  const vendor = String(info.vendor ?? '').toLowerCase();
  return dev.split(/[-_\s]+/).filter(Boolean).map(w => (w === vendor || w.length <= 3 || /\d/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ').slice(0, 120);
}

let instance: Any = null;

async function adapterOf(): Promise<{ adapter: Any; probe: Probe }> {
  const at = new Date().toISOString();
  let webgpu: Any;
  try {
    webgpu = await import('webgpu');
  } catch (e) {
    return { adapter: null, probe: { ok: false, reason: `Dawn did not load (${String((e as Error).message ?? e).split('\n')[0].slice(0, 200)})`, backend, at } };
  }
  Object.assign(globalThis, webgpu.globals);
  let adapter: Any = null;
  try {
    // Kept for the life of the process: Dawn's instance collected while its device is in use crashes the process.
    instance = webgpu.create([`backend=${backend}`]);
    adapter = await instance.requestAdapter({ powerPreference: 'high-performance' });
  } catch (e) {
    return { adapter: null, probe: { ok: false, reason: `Dawn found no ${backend === 'd3d12' ? 'Direct3D 12' : 'Vulkan'} device (${String((e as Error).message ?? e).slice(0, 200)})`, backend, at } };
  }
  if (!adapter) return { adapter: null, probe: { ok: false, reason: `no ${backend === 'd3d12' ? 'Direct3D 12' : 'Vulkan'} graphics device was found`, backend, at } };
  const info = adapter.info ?? {};
  const name = cardName(info);
  if (info.isFallbackAdapter === true || adapter.isFallbackAdapter === true || SOFTWARE.test(`${info.description} ${info.device} ${info.architecture}`)) {
    return { adapter: null, probe: { ok: false, reason: `only a software graphics device (${name}): no card driver for ${backend === 'd3d12' ? 'Direct3D 12' : 'Vulkan'}`, backend, at } };
  }
  return { adapter, probe: { ok: true, adapter: name, vendor: String(info.vendor ?? '').slice(0, 40), architecture: String(info.architecture ?? '').slice(0, 40), driver: String(info.description ?? '').slice(0, 80), backend, at } };
}

const dbg = (s: string) => { if (process.env.TOMLIN_GPU_DEBUG) process.stderr.write(`gpu: ${s}\n`); };
async function runJob(job: JobIn, adapter: Any): Promise<void> {
  const G = globalThis as Any;
  const biggest = Math.max(...job.buffers.map(b => b.size));
  const limits = adapter.limits;
  if (biggest > Number(limits.maxStorageBufferBindingSize) || biggest > Number(limits.maxBufferSize)) {
    return fail('too_big', `A buffer of ${biggest} bytes is more than this card takes in one buffer (${Number(limits.maxStorageBufferBindingSize)} bytes).`);
  }
  // WebGPU's defaults (128 MB a storage binding, 256 MB a buffer), raised to the biggest buffer asked, never past the card.
  dbg('device');
  const device = await adapter.requestDevice({ requiredLimits: {
    maxStorageBufferBindingSize: Math.min(Number(limits.maxStorageBufferBindingSize), Math.max(biggest, 128 << 20)),
    maxBufferSize: Math.min(Number(limits.maxBufferSize), Math.max(biggest, 256 << 20)),
  } });
  let done = false;
  device.lost.then((l: Any) => { if (!done) void fail('no_gpu', `The graphics card was lost during the job (${String(l?.message || l?.reason || 'no reason given').slice(0, 200)}).`); });
  const errors: string[] = [];
  device.addEventListener?.('uncapturederror', (e: Any) => { errors.push(String(e?.error?.message ?? 'an error').slice(0, 300)); });

  dbg('module');
  const module = device.createShaderModule({ code: job.wgsl });
  const info = await module.getCompilationInfo();
  const msgs = (info.messages ?? []).filter((m: Any) => m.type === 'error');
  if (msgs.length) return fail('bad_wgsl', `The shader does not compile: ${msgs.slice(0, 5).map((m: Any) => `line ${m.lineNum}:${m.linePos} ${m.message}`).join('; ')}`);

  const S = G.GPUShaderStage.COMPUTE;
  const U = G.GPUBufferUsage;
  dbg('layout');
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: S, buffer: { type: 'uniform' } },
    ...job.buffers.map(b => ({ binding: b.binding, visibility: S, buffer: { type: b.type === 'uniform' ? 'uniform' : b.type === 'read' ? 'read-only-storage' : 'storage' } })),
  ] });
  device.pushErrorScope('validation');
  dbg('pipeline');
  const pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: job.entry } });
  const tomlin = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
  const bufs = job.buffers.map(b => {
    const buf = device.createBuffer({ size: b.size, usage: (b.type === 'uniform' ? U.UNIFORM : U.STORAGE) | U.COPY_DST | (b.out ? U.COPY_SRC : 0) });
    if (b.data && b.data.length) {
      const padded = new Uint8Array(Math.ceil(b.data.length / 4) * 4);
      padded.set(b.data);
      device.queue.writeBuffer(buf, 0, padded);
    }
    return buf;
  });
  dbg('group');
  const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: tomlin } }, ...job.buffers.map((b, i) => ({ binding: b.binding, resource: { buffer: bufs[i] } }))] });
  const v = await device.popErrorScope();
  if (v) {
    // The driver's own words, its doubled quotes made single (""x"" read as a typo); a missing entry point is said as one (L32).
    const said = String(v.message).replace(/""([^"]*)""/g, '"$1"').slice(0, 400);
    if (/entry ?point/i.test(said) && /(doesn't|does not|not) exist|not found|missing/i.test(said)) return fail('bad_wgsl', `The shader has no entry point "${job.entry}": name its @compute function that, or send "entry" with its name (${said}).`);
    return fail('bad_wgsl', `The shader does not fit its buffers: ${said} (binding 0 is TOMLIN's own uniform; the entry point is "${job.entry}").`);
  }
  await say({ type: 'compiled' });

  let first = 0, count = Math.min(job.workgroups, FIRST_COUNT), dispatch = 0, longest = 0;
  while (first < job.workgroups) {
    device.queue.writeBuffer(tomlin, 0, new Uint32Array([first >>> 0, count, dispatch, job.workgroups >>> 0]));
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(count);
    pass.end();
    const t = performance.now();
    dbg('submit ' + count);
    device.queue.submit([enc.finish()]);
    await device.queue.onSubmittedWorkDone();
    const ms = performance.now() - t;
    if (errors.length) return fail('failed', `The graphics card refused the job: ${errors.slice(0, 3).join('; ')}`);
    longest = Math.max(longest, ms);
    dispatch++;
    first += count;
    await say({ type: 'dispatch', ms });
    if (ms > DISPATCH_LIMIT_MS) return fail('too_long', `One dispatch of ${count} workgroup${count === 1 ? '' : 's'} took ${Math.round(ms)} ms, near the point where the system resets the card (about 2 s): give each workgroup less work.`);
    count = nextCount(count, ms, job.workgroups - first);
  }
  // Read back the buffers asked for.
  const outs: string[] = [];
  for (let i = 0; i < job.buffers.length; i++) {
    const b = job.buffers[i];
    if (!b.out) continue;
    const read = device.createBuffer({ size: b.size, usage: U.MAP_READ | U.COPY_DST });
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(bufs[i], 0, read, 0, b.size);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(G.GPUMapMode.READ);
    outs.push(Buffer.from(read.getMappedRange()).toString('base64'));
    read.unmap();
  }
  if (errors.length) return fail('failed', `The graphics card refused the job: ${errors.slice(0, 3).join('; ')}`);
  done = true;
  await say({ type: 'done', outputs: outs, dispatches: dispatch, longest });
  device.destroy();
  process.exit(0);
}

process.once('message', async (m: { type: string; job?: JobIn }) => {
  try {
    const { adapter, probe } = await adapterOf();
    await say({ type: 'adapter', probe });
    if (m.type === 'probe') process.exit(0);
    if (!adapter) return fail('no_gpu', `No graphics card TOMLIN can use for compute: ${(probe as { reason: string }).reason}.`);
    await runJob(m.job as JobIn, adapter);
  } catch (e) {
    await fail('no_gpu', `The GPU job failed (${String((e as Error)?.message ?? e).slice(0, 300)}).`);
  }
});
// The parent gone: nothing to answer to.
process.on('disconnect', () => process.exit(0));
