// A short picture of a PC at one moment, for the log lines about a model stream or copy and its check
// (src/jobrun/streamlog.ts): how busy its processor is, its RAM, the models loaded there and what each is doing, a speed
// test or a stream running there, its processor's temperature where Linux says it, and how long it has been on.
// Taken on the PC itself (this PC, or a linked PC at its /worker/stream-said door); a field an older TOMLIN does not
// send stays out, and is said as "not said by that PC".
import { readdir, readFile } from 'node:fs/promises';
import { uptime } from 'node:os';
import { join } from 'node:path';
import type { Transfer } from '../carry.ts';
import { pcLogId } from '../pclog.ts';
import { d } from './shared.ts';

/** What one model loaded there is doing. */
export type Doing = 'answering' | 'speed test' | 'loading' | 'idle';

export interface PcSnap {
  /** The processor, % busy. */
  cpu?: number | null;
  ram?: { used: number; total: number } | null;
  /** The chat models loaded or loading there, each with what it is doing; `doing` absent: that PC named it only. */
  models?: { name: string; doing?: Doing }[];
  /** A speed test running there, in its own words; '' for none. */
  speedTest?: string;
  /** The model sends, copies and the like that PC runs now (its own: one it receives is the sender's). */
  streams?: string[];
  /** The processor's temperature (°C); null: that system does not say it (Windows, or no sensor). */
  tempC?: number | null;
  /** How long that PC has been on, in seconds. */
  up?: number | null;
}

/** Where Linux keeps its thermal zones and its hardware sensors (changed in tests). */
export const SYS = { thermal: '/sys/class/thermal', hwmon: '/sys/class/hwmon' };

/** The processor sensors' names under hwmon (Intel, AMD). */
const CPU_HWMON = /^(coretemp|k10temp|zenpower|cpu_thermal|soc_thermal)$/;

/**
 * The processor's temperature in °C, as Linux says it: the hwmon sensor of the processor (Intel coretemp, AMD k10temp),
 * else the thermal zone of the processor package (x86_pkg_temp), else the hottest thermal zone. Null on any other
 * system, or when none can be read. Never throws.
 */
export async function cpuTemp(platform: NodeJS.Platform = process.platform): Promise<number | null> {
  if (platform !== 'linux') return null;
  const milli = async (p: string) => {
    const v = Number((await readFile(p, 'utf8').catch(() => '')).trim());
    return Number.isFinite(v) && v > 0 && v < 150_000 ? Math.round(v / 100) / 10 : null;
  };
  for (const h of await readdir(SYS.hwmon).catch(() => [] as string[])) {
    const name = (await readFile(join(SYS.hwmon, h, 'name'), 'utf8').catch(() => '')).trim();
    if (!CPU_HWMON.test(name)) continue;
    const t = await milli(join(SYS.hwmon, h, 'temp1_input'));
    if (t !== null) return t;
  }
  let hottest: number | null = null;
  for (const z of (await readdir(SYS.thermal).catch(() => [] as string[])).filter(x => x.startsWith('thermal_zone'))) {
    const type = (await readFile(join(SYS.thermal, z, 'type'), 'utf8').catch(() => '')).trim();
    const t = await milli(join(SYS.thermal, z, 'temp'));
    if (t === null) continue;
    if (type === 'x86_pkg_temp') return t;
    hottest = hottest === null ? t : Math.max(hottest, t);
  }
  return hottest;
}

/** The streams this PC runs now (src/jobrun/copies.ts sets it: that file imports this one). */
let streamsNow: () => Transfer[] = () => [];
export const setStreams = (f: () => Transfer[]) => void (streamsNow = f);

/** This PC's picture now. Never throws: what cannot be read is left out. */
export async function snapHere(): Promise<PcSnap> {
  const out: PcSnap = {};
  try {
    const s = d.stats();
    out.cpu = s.cpu;
    out.ram = s.ram.total > 0 ? { used: s.ram.used, total: s.ram.total } : null;
  } catch {
    // Meters not there (not started yet): left out.
  }
  try {
    const testing = d.finderTesting?.() ?? null;
    out.speedTest = d.tuneBusy?.() ?? '';
    out.models = [];
    for (const m of d.chatList()) {
      const p = d.runnerFor(m.id);
      const state = p?.view.state;
      if (testing !== m.id && state !== 'connected' && state !== 'loading') continue;
      const doing: Doing = testing === m.id ? 'speed test' : state === 'loading' ? 'loading' : p && d.busy(p) ? 'answering' : 'idle';
      out.models.push({ name: m.name, doing });
    }
  } catch {
    // The model list cannot be read now: left out.
  }
  try {
    out.streams = streamsNow().filter(t => t.state === 'working').slice(0, 6).map(t => `${t.kind} of ${t.what} with ${pcLogId(t.pc, t.pcName)}${t.stage ? ` (${t.stage})` : ''}${t.bytes > 0 ? ` ${Math.floor((t.done / t.bytes) * 100)}%` : ''}`);
  } catch {
    out.streams = [];
  }
  out.tempC = await cpuTemp();
  out.up = Math.round(uptime());
  return out;
}

const num = (v: unknown, max = Number.MAX_SAFE_INTEGER): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : null);
const text = (v: unknown, n: number) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '').slice(0, n);
const DOINGS: readonly Doing[] = ['answering', 'speed test', 'loading', 'idle'];

/** A picture another PC sent, made safe: numbers kept as numbers, words short; a field it did not send stays out. */
export function cleanSnap(x: unknown): PcSnap | null {
  const o = x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  if (!o) return null;
  const out: PcSnap = {};
  if ('cpu' in o) out.cpu = num(o.cpu, 100);
  if ('ram' in o) {
    const r = o.ram && typeof o.ram === 'object' ? (o.ram as Record<string, unknown>) : null;
    const used = num(r?.used);
    const total = num(r?.total);
    out.ram = used !== null && total ? { used, total } : null;
  }
  if (Array.isArray(o.models)) {
    out.models = o.models.slice(0, 8).flatMap(m => {
      const v = m && typeof m === 'object' ? (m as Record<string, unknown>) : null;
      const name = text(v?.name, 120);
      if (!name) return [];
      return [DOINGS.includes(v!.doing as Doing) ? { name, doing: v!.doing as Doing } : { name }];
    });
  }
  if ('speedTest' in o) out.speedTest = text(o.speedTest, 160);
  if (Array.isArray(o.streams)) out.streams = o.streams.slice(0, 6).map(s => text(s, 160)).filter(Boolean);
  if ('tempC' in o) out.tempC = num(o.tempC, 150);
  if ('up' in o) out.up = num(o.up);
  return out;
}

/** An older PC's meters (its /worker/stats answer: processor, RAM and the models loaded there, by name) as a picture. */
export function snapOfStats(x: unknown): PcSnap | null {
  const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
  if (!o || num(o.cpu, 100) === null) return null;
  const r = o.ram && typeof o.ram === 'object' ? (o.ram as Record<string, unknown>) : null;
  const loaded = o.loaded && typeof o.loaded === 'object' ? (o.loaded as Record<string, unknown>) : null;
  const models = Array.isArray(loaded?.chat) ? loaded.chat.slice(0, 8).map(n => text(n, 120)).filter(Boolean).map(name => ({ name })) : undefined;
  const used = num(r?.used);
  const total = num(r?.total);
  return { cpu: Math.round(num(o.cpu, 100)!), ram: used !== null && total ? { used, total } : null, ...(models ? { models } : {}) };
}

const GB = (n: number) => (n / 2 ** 30).toFixed(1);

/** "2 h 7 min", "4 min 2 s", "38 s". */
export function spanWords(s: number): string {
  const t = Math.max(0, Math.round(s));
  if (t < 60) return `${t} s`;
  if (t < 3600) return `${Math.floor(t / 60)} min${t % 60 ? ` ${t % 60} s` : ''}`;
  if (t < 86_400) return `${Math.floor(t / 3600)} h${Math.floor((t % 3600) / 60) ? ` ${Math.floor((t % 3600) / 60)} min` : ''}`;
  return `${Math.floor(t / 86_400)} days ${Math.floor((t % 86_400) / 3600)} h`;
}

const NOT_SAID = 'not said by that PC';

/**
 * A picture in words, one line. `short`: processor, RAM, models and temperature only (a passed check's line).
 * Null: that PC gave no picture at all (it did not answer).
 */
export function snapWords(s: PcSnap | null, short = false): string {
  if (!s) return `${NOT_SAID} (it did not answer)`;
  const parts: string[] = [];
  parts.push(s.cpu === undefined || s.cpu === null ? `processor ${NOT_SAID}` : `processor ${Math.round(s.cpu)}%`);
  parts.push(!s.ram ? `RAM ${NOT_SAID}` : `RAM ${GB(s.ram.used)} of ${GB(s.ram.total)} GB used (${GB(Math.max(0, s.ram.total - s.ram.used))} GB free)`);
  if (!s.models) parts.push(`models ${NOT_SAID}`);
  else parts.push(s.models.length ? `models: ${s.models.map(m => `${m.name} (${m.doing ?? 'loaded'})`).join(', ')}` : 'no model loaded');
  if (!short) {
    parts.push(s.speedTest === undefined ? `speed test ${NOT_SAID}` : s.speedTest ? `speed test running (${s.speedTest})` : 'no speed test');
    parts.push(s.streams === undefined ? `streams ${NOT_SAID}` : s.streams.length ? `its own streams: ${s.streams.join('; ')}` : 'no stream of its own');
  }
  parts.push(s.tempC === undefined ? `processor temperature ${NOT_SAID}` : s.tempC === null ? 'no processor temperature (its system does not say it)' : `processor ${s.tempC.toFixed(1)} °C`);
  if (!short) parts.push(s.up === undefined || s.up === null ? `time on ${NOT_SAID}` : `on for ${spanWords(s.up)}`);
  return parts.join(', ');
}
