// The hardware thread (src/hardware.ts offThread starts it): it reads the processor's times every `every` ms and sends
// them, and runs the programs the server asks of it (nvidia-smi and the like, and typeperf), so their start never
// holds the server's own thread.
import { parentPort } from 'node:worker_threads';
import { cpus } from 'node:os';
import { execFile, spawn, type ChildProcess } from 'node:child_process';

type Ask = { id: number; run?: boolean; exe: string; args: string[]; timeout?: number; maxBuffer?: number; perf?: boolean; kill?: boolean };
const post = (m: unknown) => parentPort?.postMessage(m);
let every = 1000;
let timer: ReturnType<typeof setTimeout> | undefined;
const read = () => { post(cpus().map(c => c.times)); timer = setTimeout(read, every); };
const perfs = new Map<number, ChildProcess>();
parentPort?.on('message', (m: Ask | number | string) => {
  if (m && typeof m === 'object') {
    if (m.run) {
      try {
        execFile(m.exe, m.args, { windowsHide: true, timeout: m.timeout, ...(m.maxBuffer ? { maxBuffer: m.maxBuffer } : {}) }, (error, stdout) => {
          post({ id: m.id, stdout: String(stdout ?? ''), error: error ? String(error.message || error) : null });
        });
      } catch (error) {
        post({ id: m.id, stdout: '', error: String((error && (error as Error).message) || error) });
      }
    } else if (m.perf) {
      try {
        const tp = spawn('typeperf.exe', m.args, { windowsHide: true });
        perfs.set(m.id, tp);
        if (tp.pid) post({ id: m.id, pid: tp.pid });
        tp.stdout.on('data', (b: Buffer) => post({ id: m.id, data: b.toString() }));
        tp.on('error', () => undefined);
        tp.on('exit', () => { if (perfs.get(m.id) === tp) perfs.delete(m.id); });
      } catch {
        // no readings from it: the chip's figures stay unread, as when typeperf is missing
      }
    } else if (m.kill) {
      perfs.get(m.id)?.kill();
      perfs.delete(m.id);
    }
    return;
  }
  every = Number(m) || 1000;
  clearTimeout(timer);
  read();
});
read();
