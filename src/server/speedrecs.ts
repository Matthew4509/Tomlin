// This PC's speed records (src/speedrecords.ts): the fingerprint here now, a record kept after each measurement (Test
// speed, the speed finder's Go with this config, the tuner), and the record as each view shows it: a model's row, each
// hire on a model, and the hello a linked PC reads. Views never wait for a hash: the fingerprint now is worked out in
// the background (each file hashed once, again only when its size or time changes) and the last one worked out is used.
import { dirname } from 'node:path';
import { SpeedRecords, cachedHash, folderHash, modelFileHash, printKey, viewOf, type HelloRecord, type PcPrint, type Print, type RecordView, type SetupPrint } from '../speedrecords.ts';
import type { RunOptions } from '../store.ts';
import { sendRecords } from '../speedtest.ts';
import { HOME, chatModels, cpuFlagsNow, hardware, runtimes, store } from './core.ts';

const GB = 2 ** 30;
export const records = await SpeedRecords.load(HOME.data);

/** This PC's part of the fingerprint now. */
export function pcPrintHere(): PcPrint {
  const f = cpuFlagsNow();
  const card = hardware.gpus.find(g => !g.integrated);
  return {
    cpu: hardware.cpuName,
    flags: f ? [f.avx ? 'avx' : '', f.avx2 ? 'avx2' : ''].filter(Boolean).join(' ') || 'none' : '',
    card: card?.name ?? '',
    driver: card?.vendor === 'nvidia' ? hardware.nvidiaDriver ?? '' : '',
    ram: Math.round(hardware.ram / GB),
  };
}

/** The settings of `id` as saved (context, threads, batch, cache); 0: Auto (the runner's, or the PC's, own choice). */
export function setupHere(id: string): SetupPrint {
  const s = store.peek();
  const r = (s?.run?.[id] ?? {}) as Partial<RunOptions>;
  return { ctx: Number(r.ctx) || 0, threads: Number(r.threads) || s?.chat.threads || 0, batch: Number(r.batch) || 0, cache: r.cache === 'q8_0' || r.cache === 'q4_0' ? r.cache : 'f16' };
}

async function runnerHash(pin: string): Promise<string> {
  const exe = pin ? runtimes.exePin(pin) : null;
  if (!exe) return pin ? 'not installed' : '';
  try {
    const got = await cachedHash(records.hashes, dirname(exe), dir => folderHash(dir));
    if (got.changed) void records.save();
    return got.hash;
  } catch {
    return '';
  }
}

async function modelHash(id: string): Promise<Print['model']> {
  const path = chatModels.path(id);
  if (!path) return { bytes: 0, hash: 'not here' };
  try {
    const got = await cachedHash(records.hashes, path, modelFileHash);
    if (got.changed) void records.save();
    return { bytes: records.hashes[path]?.size ?? 0, hash: got.hash };
  } catch {
    return { bytes: chatModels.list().find(m => m.id === id)?.bytes ?? 0, hash: '' };
  }
}

/** The whole fingerprint of model `id` on runner `pin` with `setup` (its saved settings when not given). */
export async function printOf(id: string, pin: string, setup: SetupPrint = setupHere(id)): Promise<Print> {
  const [runner, model] = await Promise.all([runnerHash(pin), modelHash(id)]);
  return { pc: pcPrintHere(), runner: { id: pin, hash: runner }, model, settings: setup };
}

/** The fingerprint now per model, as last worked out, and when. */
const nowPrints = new Map<string, { print: Print; at: number }>();
const working = new Set<string>();
const REFRESH_MS = 60_000;

function refresh(id: string, pin: string): void {
  const had = nowPrints.get(id);
  if (working.has(id) || (had && Date.now() - had.at < REFRESH_MS)) return;
  working.add(id);
  void printOf(id, pin).then(p => void nowPrints.set(id, { print: p, at: Date.now() }), () => undefined).finally(() => working.delete(id));
}

/**
 * The record of model `id` here as a view shows it: the figure, when it was measured, and what changed since ('' while
 * the fingerprint matches). Null: never measured. Never waits: the fingerprint is the last one worked out.
 */
export function recordNow(id: string): RecordView | null {
  const mine = records.all().filter(r => r.model === id);
  if (!mine.length) return null;
  const newest = [...mine].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  refresh(id, newest.print.runner.id);
  const had = nowPrints.get(id)?.print ?? null;
  // Its settings are read now (no hash needed); the rest is as last worked out.
  const now = had ? { ...had, settings: setupHere(id) } : null;
  if (!now) return viewOf(newest, null);
  const got = records.lookup(id, now);
  return got ? viewOf(got.record, now) : null;
}

/** Whether model `id` needs measuring under its fingerprint now (none kept, or none for what it is now). */
export async function needsTest(id: string, pin: string): Promise<boolean> {
  return !records.lookup(id, await printOf(id, pin))?.fresh;
}

/**
 * Keeps a measurement of model `id`: tokens written (and read) a second, on runner `pin` and `device`, with `setup`
 * (its saved settings when not given). The record replaces any measured before a change (src/speedrecords.ts putRecord).
 */
export async function keepRecord(id: string, m: { name: string; write: number; read?: number; pin: string; device: string; by: 'test' | 'finder' | 'tuner'; setup?: SetupPrint }): Promise<RecordView | null> {
  if (!(m.write > 0)) return null;
  const setup = m.setup ?? setupHere(id);
  const print = await printOf(id, m.pin, setup);
  const rec = records.put({ model: id, name: m.name, write: Math.round(m.write * 10) / 10, ...(m.read && m.read > 0 ? { read: Math.round(m.read * 10) / 10 } : {}), device: m.device === 'cpu' || m.device === 'processor' ? 'processor' : 'card', at: new Date().toISOString(), by: m.by, print });
  // Its saved settings: the fingerprint now is the one just measured under.
  if (printKey({ ...print, settings: setupHere(id) }) === printKey(print)) nowPrints.set(id, { print, at: Date.now() });
  return viewOf(rec, print);
}

/** Every model's record here, for the hello a linked PC reads (by id and name: no path, no part names). */
export function helloRecords(): HelloRecord[] {
  const ids = [...new Set(records.all().map(r => r.model))];
  const out: HelloRecord[] = [];
  for (const id of ids) {
    const v = recordNow(id);
    if (v) out.push({ model: id, name: records.all().find(r => r.model === id)?.name ?? id, ...v });
  }
  return out;
}

sendRecords(helloRecords);
