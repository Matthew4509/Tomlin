// What this PC has and how busy it is, for the top bar: CPU %, RAM, graphics chips and their memory, and how much
// each loaded model's process holds. Sampled once a second while TOMLIN runs.
//
// Graphics memory on Windows comes from the system's own counters (typeperf, kept running, one line a second), which
// work for every make of chip; an NVIDIA card is read with nvidia-smi as well, which knows its true total.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { builtIn } from './devices.ts';
import { ccFromName, ccNumber } from './runtimes.ts';
import { onExit } from './exithook.ts';
import { gbShort } from './bytes.ts';

const run = promisify(execFile);

/** Where nvidia-smi is: on PATH, then System32 (newer drivers put it there), then the NVSMI folder older drivers use. */
export const NVIDIA_SMI = [
  'nvidia-smi',
  `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\nvidia-smi.exe`,
  `${process.env.ProgramFiles ?? 'C:\\Program Files'}\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe`,
];

/**
 * A card's memory when nvidia-smi cannot be run: Windows' AdapterRAM is 32-bit, so a bigger card reads 4 GB (or just
 * under); a size in its name ("GTX 1060 6GB") is believed over that. Under 4 GB, or no size in the name: as read.
 */
export function totalFromName(name: string, total: number | null): number | null {
  if (total === null || total < 4 * 2 ** 30 - 2 ** 20) return total;
  const m = /(\d+(?:\.\d+)?)\s*GB\b/i.exec(name);
  const named = m ? Number(m[1]) * 2 ** 30 : 0;
  return named > total ? named : total;
}

export interface Gpu {
  name: string;
  /** 'nvidia' cards can use the CUDA builds; every other chip uses Vulkan. */
  vendor: 'nvidia' | 'amd' | 'intel' | 'other';
  /** Its own memory in bytes, when it has some (an Intel chip built into the processor shares the RAM instead). */
  total: number | null;
  integrated: boolean;
  /**
   * An NVIDIA card's sm level (compute capability 8.6 is 86): from nvidia-smi, else from its name; null when neither
   * says. Which CUDA build suits the card comes from it (src/runtimes.ts cudaOrder).
   */
  cc?: number | null;
  /**
   * An NVIDIA card in compute-only mode (TCC: data-centre cards often are on Windows): CUDA uses it, the Vulkan runner
   * and Windows' graphics readings cannot see it. `smiIndex`: its place in nvidia-smi's list (for nvidia-smi -i).
   */
  tcc?: boolean;
  smiIndex?: number;
}

export interface HardwareInfo {
  cpuName: string;
  cores: number;
  threads: number;
  ram: number;
  gpus: Gpu[];
  /** The NVIDIA driver's version (e.g. "581.57"), from nvidia-smi; null with no NVIDIA card, or when it could not be read. */
  nvidiaDriver?: string | null;
  /**
   * Linux: an NVIDIA card is in the PC, but NVIDIA's driver is not installed (nvidia-smi lists nothing), so no runner can
   * use it. On a Bootable USB stick the start script puts the driver in by itself (tools/usbnode/start.sh).
   */
  nvidiaNoDriver?: boolean;
  /** Processors in the PC (2 on a Z820), when read (Linux: /proc/cpuinfo). */
  sockets?: number;
}

/** Linux: the processor's real cores and sockets from /proc/cpuinfo (each "physical id" with its "core id"s). */
export function linuxCpu(cpuinfo: string): { cores: number; sockets: number } | null {
  const cores = new Set<string>();
  const sockets = new Set<string>();
  for (const block of cpuinfo.split(/\n\s*\n/)) {
    const phys = /^physical id\s*:\s*(\d+)/m.exec(block)?.[1];
    const core = /^core id\s*:\s*(\d+)/m.exec(block)?.[1];
    if (phys === undefined || core === undefined) continue;
    sockets.add(phys);
    cores.add(`${phys}:${core}`);
  }
  return cores.size ? { cores: cores.size, sockets: sockets.size } : null;
}

/** One graphics device as Linux lists it under /sys/class/drm/cardN/device. */
export interface DrmCard { vendor: string; vram: number | null; name?: string; boot?: boolean }

/**
 * Linux's graphics devices as the lines readHardware reads from Windows ("GPU|name|memory|"), so gpusFrom treats both
 * alike. NVIDIA cards are left to nvidia-smi (without its driver the runners cannot use them anyway); AMD cards give
 * their memory (mem_info_vram_total); an Intel chip shares the RAM.
 */
export function linuxCim(cards: DrmCard[]): string {
  const out: string[] = [];
  for (const c of cards) {
    const v = c.vendor.toLowerCase();
    // A chip in the processor (an APU) keeps a small slice of the RAM (512 MB to 2 GB); a card has its own.
    if (v === '0x1002') out.push(`GPU|${c.name || ((c.vram ?? 0) > 2 * 2 ** 30 ? 'AMD Radeon card' : 'AMD Radeon Graphics')}|${c.vram ?? 0}|`);
    else if (v === '0x8086') out.push(`GPU|${c.name || 'Intel(R) UHD Graphics'}|0|`);
  }
  return out.join('\n');
}

/** Linux: the graphics devices under /sys/class/drm (card0, card1...), their vendor and memory. */
/**
 * Linux: an NVIDIA display device on the PCI bus (vendor 0x10de, class 0x03…), bound to a driver or not. A Bootable USB
 * stick keeps nouveau off, so a card without NVIDIA's driver has no DRM entry and only shows here (1 Dec, HP 800 K1200).
 */
export function pciNvidiaDisplay(root = '/sys/bus/pci/devices'): boolean {
  let names: string[] = [];
  try {
    names = readdirSync(root);
  } catch {
    return false;
  }
  return names.some(n => {
    try {
      return readFileSync(`${root}/${n}/vendor`, 'utf8').trim().toLowerCase() === '0x10de' && /^0x03/i.test(readFileSync(`${root}/${n}/class`, 'utf8').trim());
    } catch {
      return false;
    }
  });
}

function readDrm(): DrmCard[] {
  const out: DrmCard[] = [];
  let names: string[] = [];
  try {
    names = readdirSync('/sys/class/drm').filter(n => /^card\d+$/.test(n));
  } catch {
    return out;
  }
  for (const n of names) {
    const dev = `/sys/class/drm/${n}/device`;
    try {
      const vendor = readFileSync(`${dev}/vendor`, 'utf8').trim();
      let vram: number | null = null;
      try {
        vram = Number(readFileSync(`${dev}/mem_info_vram_total`, 'utf8').trim()) || null;
      } catch {
        // Not an AMD card.
      }
      out.push({ vendor, vram });
    } catch {
      // Not a PCI device.
    }
  }
  return out;
}

export interface ProcessUse {
  pid: number;
  /** Memory the process holds in RAM (its working set), bytes. */
  ram: number;
  /** Graphics memory: on the card itself, and borrowed from RAM. */
  gpuDedicated: number;
  gpuShared: number;
  /**
   * Its card memory was read in this reading (a graphics counter or nvidia-smi listed it). False while the counters
   * are starting again after a model started, or where nothing lists it: its 0 then means "not read", not "none".
   */
  gpuRead?: boolean;
}

export interface Snapshot {
  at: number;
  cpu: { percent: number; cores: number; threads: number; name: string };
  ram: { used: number; total: number };
  /**
   * busy: how hard the chip is working, 0-100, null when unknown; models: the part of that the loaded models use.
   * unread: Windows gives no readings for the chip (see unreadOf): 'all', or 'busy' when nvidia-smi still gives its memory.
   */
  gpu: { name: string; used: number; total: number | null; shared: boolean; busy: number | null; models: number | null; unread?: 'all' | 'busy' } | null;
  processes: Record<number, ProcessUse>;
}

/** The chip a counter instance belongs to, e.g. luid_0x00000000_0x0000bd43 (the same in the memory and engine counters). */
export const chipOf = (instance: string) => /luid_0x[0-9a-f]+_0x[0-9a-f]+/i.exec(instance)?.[0].toLowerCase() ?? null;

/**
 * How busy each graphics chip is, from Windows' per-engine counters, counted the way Task Manager does: each kind of
 * engine (3D, Compute, Copy…) added up over every program, and the busiest kind is the chip's figure. `models` is the
 * same sum over the watched processes only.
 */
export function engineBusy(values: Map<string, number>, pids: number[] = []): Map<string, { all: number; models: number }> {
  const sums = new Map<string, { all: number; models: number }>();
  for (const [col, value] of values) {
    const m = /GPU Engine\(pid_(\d+)_(luid_0x[0-9a-f]+_0x[0-9a-f]+)_phys_\d+_eng_\d+_engtype_([^)]*)\)\\Utilization Percentage/i.exec(col);
    if (!m || !Number.isFinite(value)) continue;
    const key = `${m[2].toLowerCase()}|${m[3]}`;
    const s = sums.get(key) ?? { all: 0, models: 0 };
    s.all += value;
    if (pids.includes(Number(m[1]))) s.models += value;
    sums.set(key, s);
  }
  const chips = new Map<string, { all: number; models: number }>();
  for (const [key, s] of sums) {
    const chip = key.slice(0, key.indexOf('|'));
    const c = chips.get(chip) ?? { all: 0, models: 0 };
    chips.set(chip, { all: Math.max(c.all, s.all), models: Math.max(c.models, s.models) });
  }
  for (const [chip, c] of chips) chips.set(chip, { all: Math.min(100, Math.round(c.all)), models: Math.min(100, Math.round(c.models)) });
  return chips;
}

/** typeperf's output, fed as it comes: calls back with each line's values by column name. */
export function perfLines(onValues: (values: Map<string, number>) => void): (text: string) => void {
  let columns: string[] = [];
  let buffer = '';
  return (text: string) => {
    buffer += text;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      const cols = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]);
      if (cols[0] === '(PDH-CSV 4.0)') columns = cols;
      else if (cols.length === columns.length && cols.length > 1) {
        const values = new Map<string, number>();
        for (let i = 1; i < cols.length; i++) values.set(columns[i], Number(cols[i]) || 0);
        onValues(values);
      }
    }
  };
}

/** A typeperf kept running: kill() stops it. */
export interface Perf {
  kill(): void;
}

/**
 * typeperf, one line a second, started from the hardware thread (offThread). Every start of a program holds the thread
 * that starts it while Windows makes the process (40 to 200 ms each second of readings on an idle PC, measured; far
 * longer while an antivirus scans each new process or the PC is busy), so the readings' programs are never started on
 * TOMLIN's own thread, which answers the pages. Started here, as before, only where that thread cannot start.
 */
function perf(counters: string[], onValues: (values: Map<string, number>) => void): Perf {
  const feed = perfLines(onValues);
  const args = [...counters, '-si', '1'];
  const off = offThread();
  if (off) return off.perf(args, feed);
  const tp: ChildProcess = spawn('typeperf.exe', args, { windowsHide: true });
  tp.stdout?.on('data', (b: Buffer) => feed(b.toString()));
  tp.on('error', () => undefined);
  return tp;
}

/** What execFile gives: its output, or an error (a timeout, no such program, a non-zero end). */
export type Run = (exe: string, args: string[], opts: { timeout: number; maxBuffer?: number }) => Promise<{ stdout: string }>;

/** A program run to its end, from the hardware thread (offThread); on this thread only where that cannot start. */
const runProgram: Run = (exe, args, opts) => {
  const off = offThread();
  if (off) return off.run(exe, args, opts);
  return run(exe, args, { windowsHide: true, timeout: opts.timeout, ...(opts.maxBuffer ? { maxBuffer: opts.maxBuffer } : {}) });
};

/**
 * The hardware thread's code: the processor's times (os.cpus() waited 300 to 500 ms on a busy Windows PC: it reads the
 * registry for each core), at once and then every `every` ms (a number from the server: 1000 or 10000), posted as an
 * array; and the readings' programs (nvidia-smi, tasklist, typeperf, PowerShell), started here so a slow process start
 * holds this thread, never the server's. { id, run } runs one to its end and posts { id, stdout, error }; { id, perf }
 * keeps typeperf running, posts { id, pid } and then { id, data } for its output; { id, kill } stops it.
 */
export const CPU_READER = `
const { parentPort } = require('node:worker_threads');
const { cpus } = require('node:os');
const { execFile, spawn } = require('node:child_process');
let every = 1000;
let timer = null;
const read = () => { parentPort.postMessage(cpus().map(c => c.times)); timer = setTimeout(read, every); };
const perfs = new Map();
parentPort.on('message', m => {
  if (m && typeof m === 'object') {
    if (m.run) {
      try {
        execFile(m.exe, m.args, { windowsHide: true, timeout: m.timeout, ...(m.maxBuffer ? { maxBuffer: m.maxBuffer } : {}) }, (error, stdout) => {
          parentPort.postMessage({ id: m.id, stdout: String(stdout ?? ''), error: error ? String(error.message || error) : null });
        });
      } catch (error) {
        parentPort.postMessage({ id: m.id, stdout: '', error: String((error && error.message) || error) });
      }
    } else if (m.perf) {
      try {
        const tp = spawn('typeperf.exe', m.args, { windowsHide: true });
        perfs.set(m.id, tp);
        if (tp.pid) parentPort.postMessage({ id: m.id, pid: tp.pid });
        tp.stdout.on('data', b => parentPort.postMessage({ id: m.id, data: b.toString() }));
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
`;

/** The hardware thread as the server holds it: its processor times, and the programs it starts. */
export interface HardwareThread {
  /** Calls back with each reading of the processor's times. */
  onCpu(fn: (times: CpuTimes[]) => void): void;
  /** How often the processor's times are read (ms). */
  every(ms: number): void;
  run: Run;
  perf(args: string[], feed: (text: string) => void): Perf;
}

let thread: HardwareThread | null | undefined;

/**
 * The one hardware thread (started at first use, never keeping TOMLIN running), or null where no thread can start, or
 * once it has failed: the programs are then started on this thread, as before. A program asked of it when it fails
 * counts as one that did not answer. A typeperf it started is ended as TOMLIN ends, by its process id.
 */
export function offThread(): HardwareThread | null {
  if (thread !== undefined) return thread;
  try {
    thread = hardwareThread(new Worker(CPU_READER, { eval: true }));
  } catch {
    thread = null;
  }
  return thread;
}

/** The server's side of a hardware thread (exported for tests, which give it a thread of their own). */
export function hardwareThread(w: Worker, onFail: () => void = () => { thread = null; }): HardwareThread {
  w.unref();
  let next = 0;
  const runs = new Map<number, { ok: (v: { stdout: string }) => void; fail: (e: Error) => void }>();
  const feeds = new Map<number, (text: string) => void>();
  const pids = new Map<number, number>();
  const cpuFns: ((times: CpuTimes[]) => void)[] = [];
  let failed = false;
  const fail = () => {
    if (failed) return;
    failed = true;
    onFail();
    for (const r of runs.values()) r.fail(new Error('the hardware thread ended'));
    runs.clear();
    feeds.clear();
    for (const pid of pids.values()) stopPid(pid);
    pids.clear();
  };
  w.on('message', (m: unknown) => {
    if (Array.isArray(m)) {
      for (const fn of cpuFns) fn(m as CpuTimes[]);
      return;
    }
    const msg = m as { id: number; stdout?: string; error?: string | null; pid?: number; data?: string };
    if (msg.pid !== undefined) {
      if (feeds.has(msg.id)) pids.set(msg.id, msg.pid);
      else stopPid(msg.pid);
    } else if (msg.data !== undefined) feeds.get(msg.id)?.(msg.data);
    else {
      const r = runs.get(msg.id);
      runs.delete(msg.id);
      if (msg.error) r?.fail(new Error(msg.error));
      else r?.ok({ stdout: msg.stdout ?? '' });
    }
  });
  w.on('error', fail);
  w.on('exit', fail);
  onExit(() => {
    for (const pid of pids.values()) stopPid(pid);
  });
  return {
    onCpu: fn => { cpuFns.push(fn); },
    every: ms => { if (!failed) w.postMessage(ms); },
    run: (exe, args, opts) => new Promise((ok, no) => {
      if (failed) return no(new Error('the hardware thread ended'));
      const id = ++next;
      runs.set(id, { ok, fail: no });
      w.postMessage({ id, run: true, exe, args, timeout: opts.timeout, maxBuffer: opts.maxBuffer });
    }),
    perf: (args, feed) => {
      const id = ++next;
      if (!failed) {
        feeds.set(id, feed);
        w.postMessage({ id, perf: true, args });
      }
      return {
        kill: () => {
          if (!feeds.delete(id)) return;
          pids.delete(id);
          if (!failed) w.postMessage({ id, kill: true });
        },
      };
    },
  };
}

/** Ends a process by its id; one already gone is passed over. */
function stopPid(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // already ended
  }
}

function vendorOf(name: string): Gpu['vendor'] {
  if (/nvidia|quadro|geforce|rtx|gtx|tesla/i.test(name)) return 'nvidia';
  if (/amd|radeon/i.test(name)) return 'amd';
  if (/intel/i.test(name)) return 'intel';
  return 'other';
}

/**
 * The graphics chips, from readHardware's PowerShell lines ("GPU|name|AdapterRAM|qwMemorySize") and nvidia-smi.
 * AdapterRAM is 32-bit: every card of 4 GB or more reads 4 GB (or 0, when the size wraps). The registry's
 * HardwareInformation.qwMemorySize, read from each present device's own driver key (so a card taken out, whose key stays,
 * never counts), holds the true size for every make; it is believed when larger. An NVIDIA card then takes nvidia-smi's
 * figure, else the size in its name. A chip built into the processor (devices.ts builtIn) has no memory of its own.
 */
export function gpusFrom(cim: string, smi: SmiRow[], caps: (number | null)[], modes: string[] = []): Gpu[] {
  const gpus: Gpu[] = [];
  for (const line of cim.split(/\r?\n/)) {
    const [kind, name, adapterRam, registry] = line.trim().split('|');
    if (kind !== 'GPU' || !name || /basic display|basic render|remote display|virtual/i.test(name)) continue;
    const adapter = Number(adapterRam) > 0 ? Number(adapterRam) : null;
    const reg = Number(registry) > 0 ? Number(registry) : null;
    gpus.push({ name, vendor: vendorOf(name), total: reg !== null && reg > (adapter ?? 0) ? reg : adapter, integrated: builtIn(name) });
  }
  // Each card once: two cards of the same make have the same name, so a card already matched is not matched again.
  const matched = new Set<Gpu>();
  const windowsListed = new Set(gpus);
  for (const [k, g] of smi.entries()) {
    const known = gpus.find(x => x.vendor === 'nvidia' && !matched.has(x) && (x.name.includes(g.name) || g.name.includes(x.name)));
    if (known) matched.add(known);
    const cc = caps.length === smi.length ? caps[k] : null;
    const mode = modes.length === smi.length ? { smiIndex: k, ...(modes[k] === 'TCC' ? { tcc: true } : {}) } : {};
    if (known) {
      // "[N/A]" (a TCC or MIG card): what Windows said stands.
      known.total = g.total ?? known.total;
      known.cc = cc;
      Object.assign(known, mode);
    } else gpus.push({ name: g.name, vendor: 'nvidia', total: g.total, integrated: false, cc, ...mode });
  }
  // nvidia-smi answered but did not list a card Windows lists (Code 43, a card the driver gave up on): the runners
  // cannot use it either, so it is not a card here (audit C11).
  if (smi.length) for (const g of [...gpus]) if (g.vendor === 'nvidia' && windowsListed.has(g) && !matched.has(g)) gpus.splice(gpus.indexOf(g), 1);
  // No nvidia-smi answered: a 4 GB-capped report is checked against the size in its name.
  for (const g of gpus) if (g.vendor === 'nvidia' && !matched.has(g)) g.total = totalFromName(g.name, g.total);
  for (const g of gpus) if (g.vendor === 'nvidia') g.cc = g.cc ?? ccFromName(g.name);
  for (const g of gpus) if (g.integrated) g.total = null;
  return gpus;
}

/**
 * The cards in the order TOMLIN would use them: a card with memory of its own before a chip in the processor, an NVIDIA
 * card (the CUDA runners) before any other make, then the most memory first. Windows lists them in slot order, so a
 * PC with an old 2 GB card in the first slot and a 12 GB RTX in the second showed the old one everywhere.
 */
export function strongestFirst<T extends { vendor: string; total: number | null; integrated: boolean }>(gpus: T[]): T[] {
  return gpus
    .map((g, i) => ({ g, i }))
    .sort((a, b) => Number(a.g.integrated) - Number(b.g.integrated) || Number(b.g.vendor === 'nvidia') - Number(a.g.vendor === 'nvidia') || (b.g.total ?? 0) - (a.g.total ?? 0) || a.i - b.i)
    .map(x => x.g);
}

/** The processor's cores, and each graphics chip with its registry memory size from its own driver key (see gpusFrom). */
const VIDEO_PS = [
  'Get-CimInstance Win32_Processor | % { "CPU|$($_.NumberOfCores)" }',
  'Get-CimInstance Win32_VideoController | % { $m = ""; try { $d = (Get-ItemProperty -LiteralPath "HKLM:\\SYSTEM\\CurrentControlSet\\Enum\\$($_.PNPDeviceID)" -Name Driver -ErrorAction Stop).Driver; '
    + 'if ($d) { $p = Get-ItemProperty -LiteralPath "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\$d" -ErrorAction Stop; $m = $p."HardwareInformation.qwMemorySize"; '
    + 'if (-not $m) { $b = $p."HardwareInformation.MemorySize"; if ($b -is [byte[]]) { $m = [BitConverter]::ToUInt32($b, 0) } else { $m = $b } } } } catch {}; "GPU|$($_.Name)|$($_.AdapterRAM)|$m" }',
].join('; ');

/** What Windows listed at start, kept to read the cards again when nvidia-smi answers late (SmiReader.takeBack). */
let lastCim = '';

/** The processor's cores as Windows last gave them (null: not read yet, or not Windows). */
export function coresRead(): number | null {
  let cores = 0;
  for (const line of lastCim.split(/\r?\n/)) {
    const [kind, a] = line.trim().split('|');
    if (kind === 'CPU') cores += Number(a) || 0;
  }
  return cores || null;
}

/**
 * What changed between two readings of a PC's hardware, in plain words ([] when nothing): the processor, its cores,
 * the RAM, the graphics chips and the NVIDIA driver. For "Scan for hardware changes" on the Network page.
 */
export function hardwareChanges(was: HardwareInfo, now: HardwareInfo): string[] {
  const gb = (n: number | null) => (n ? gbShort(n) : 'no memory of its own');
  const cards = (h: HardwareInfo) => h.gpus.map(g => `${g.name} (${gb(g.total)})`).sort().join(', ') || 'none';
  const out: string[] = [];
  if (was.cpuName !== now.cpuName) out.push(`processor ${was.cpuName} → ${now.cpuName}`);
  else if (was.cores !== now.cores || was.threads !== now.threads) out.push(`processor ${was.cores} cores, ${was.threads} threads → ${now.cores} cores, ${now.threads} threads`);
  if (Math.round(was.ram / 2 ** 30) !== Math.round(now.ram / 2 ** 30)) out.push(`RAM ${gb(was.ram)} → ${gb(now.ram)}`);
  // Windows always lists at least a basic display adapter, so no cards at all means PowerShell and nvidia-smi did not
  // answer in time (a busy PC), and a driver gone means nvidia-smi did not: not read this time, not taken out.
  const cardsUnread = !now.gpus.length && was.gpus.length > 0;
  const driverUnread = cardsUnread || (!!was.nvidiaDriver && !now.nvidiaDriver && now.gpus.some(g => g.vendor === 'nvidia'));
  if (!cardsUnread && cards(was) !== cards(now)) out.push(`graphics ${cards(was)} → ${cards(now)}`);
  if (!driverUnread && (was.nvidiaDriver ?? null) !== (now.nvidiaDriver ?? null)) out.push(`NVIDIA driver ${was.nvidiaDriver ?? 'none'} → ${now.nvidiaDriver ?? 'none'}`);
  return out;
}

/** Read at start, and again on "Scan for hardware changes": the processor, RAM and graphics chips. */
export async function readHardware(): Promise<HardwareInfo> {
  const list = cpus();
  const info: HardwareInfo = { cpuName: list[0]?.model.trim() ?? 'Processor', cores: Math.max(1, Math.round(list.length / 2)), threads: list.length, ram: totalmem(), gpus: [] };
  if (process.platform === 'linux') {
    try {
      const c = linuxCpu(readFileSync('/proc/cpuinfo', 'utf8'));
      if (c) {
        info.cores = c.cores;
        info.sockets = c.sockets;
      }
    } catch {
      // The guesses from os.cpus().
    }
    const rows = await smi.rows();
    const caps = rows.length ? await smi.caps() : [];
    info.nvidiaDriver = rows.find(g => g.driver)?.driver ?? null;
    const drm = readDrm();
    info.gpus = strongestFirst(gpusFrom(linuxCim(drm), rows, caps, []));
    // Seen on the bus, not by its driver: said, never left as "no graphics card" (1 Dec, a stick node with a 4 GB card).
    // With nouveau kept off (a stick's node entries), the card has no /sys/class/drm entry at all: the PCI bus is read too.
    if (!rows.length && (drm.some(c => c.vendor.toLowerCase() === '0x10de') || pciNvidiaDisplay())) info.nvidiaNoDriver = true;
    return info;
  }
  if (process.platform !== 'win32') return info;
  let cim = '';
  try {
    const { stdout } = await runProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', VIDEO_PS], { timeout: 20_000 });
    cim = stdout;
  } catch {
    // read below from the last good answer, or the guesses from os.cpus()
  }
  // A timed-out reading leaves the last good list for the late-answer repair (SmiReader.takeBack), and is read in its
  // place: a busy PC whose PowerShell did not answer keeps its other cards and its true core count.
  if (cim) lastCim = cim;
  else cim = lastCim;
  let cores = 0;
  for (const line of cim.split(/\r?\n/)) {
    const [kind, a] = line.trim().split('|');
    if (kind === 'CPU') cores += Number(a) || 0;
  }
  if (cores) info.cores = cores;
  const rows = await smi.rows();
  const caps = rows.length ? await smi.caps() : [];
  const modes = rows.length ? await smi.modes() : [];
  info.nvidiaDriver = rows.find(g => g.driver)?.driver ?? null;
  info.gpus = strongestFirst(gpusFrom(cim, rows, caps, modes));
  return info;
}

/** The NVIDIA cards as one: how many, their memory added up. Null when nvidia-smi gave nothing (or only "[N/A]"). */
export function cardsTogether(cards: Array<{ total: number | null; used: number | null }>): { count: number; total: number; used: number } | null {
  const read = cards.filter((c): c is { total: number; used: number | null } => c.total !== null);
  if (!read.length) return null;
  return { count: read.length, total: read.reduce((a, c) => a + c.total, 0), used: read.reduce((a, c) => a + (c.used ?? 0), 0) };
}

/**
 * `fn`, never running twice at once: a call while one is still running is skipped. The once-a-second reading waits on
 * nvidia-smi and tasklist (10 s each at worst), so overlapping ticks would pile up processes.
 */
export function oneAtATime(fn: () => Promise<void>): () => Promise<void> {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } finally {
      running = false;
    }
  };
}

/** The NVIDIA cards' name as one: "RTX 3060", "2 × RTX 3060", or each by name when they differ ("RTX 3090 + GTX 1060"). */
export function cardsName(cards: Array<{ name: string }>): string {
  const count = new Map<string, number>();
  for (const c of cards) count.set(c.name, (count.get(c.name) ?? 0) + 1);
  return [...count].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name)).join(' + ');
}


/** One card as nvidia-smi gives it: memory in bytes, null when it says "[N/A]" (a TCC or MIG card). */
export interface SmiRow {
  name: string;
  total: number | null;
  used: number | null;
  driver: string | null;
}

/** nvidia-smi's answer to the query below: each card's name, memory (MB there, bytes here) and the driver's version. */
export function smiRows(stdout: string): SmiRow[] {
  const mb = (s: string | undefined) => (/^\d+(\.\d+)?$/.test(s ?? '') ? Number(s) * 2 ** 20 : null);
  return stdout.split(/\r?\n/).filter(Boolean).map(l => {
    const [name, total, used, driver] = l.split(',').map(s => s.trim());
    return { name, total: mb(total), used: mb(used), driver: /^\d+(\.\d+)+$/.test(driver ?? '') ? driver : null };
  });
}

/**
 * nvidia-smi's list of the programs holding card memory ("pid, MB" a line): bytes per process, added up over the cards.
 * A line it cannot put a figure to ("[N/A]") is left out.
 */
export function smiApps(stdout: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const l of stdout.split(/\r?\n/)) {
    const [pid, mb] = l.split(',').map(s => s.trim());
    if (/^\d+$/.test(pid ?? '') && /^\d+(\.\d+)?$/.test(mb ?? '')) out.set(Number(pid), (out.get(Number(pid)) ?? 0) + Number(mb) * 2 ** 20);
  }
  return out;
}

/** How long nvidia-smi is left alone after no place answered (an Optimus card asleep, an antivirus holding it). */
export const SMI_RETRY = 60_000;

/**
 * nvidia-smi: found once (one of `places`), then asked every second. When no place answers it is asked again once a
 * minute rather than never (audit C5: one slow answer at start meant no NVIDIA readings all session), and takeBack()
 * says once that it answered after not answering, so the cards are read again.
 */
export class SmiReader {
  /** The place that answered; null while none has. */
  at: string | null = null;
  private failedAt: number | null = null;
  private back = false;
  private ask: (exe: string, args: string[]) => Promise<string>;
  private now: () => number;
  private places: string[];
  constructor(
    ask: (exe: string, args: string[]) => Promise<string> = async (exe, args) => (await runProgram(exe, args, { timeout: 10_000 })).stdout,
    now: () => number = Date.now,
    places: string[] = NVIDIA_SMI,
  ) {
    this.ask = ask;
    this.now = now;
    this.places = places;
  }

  async rows(): Promise<SmiRow[]> {
    if (this.at === null && this.failedAt !== null && this.now() - this.failedAt < SMI_RETRY) return [];
    for (const exe of this.at ? [this.at] : this.places) {
      try {
        const out = await this.ask(exe, ['--query-gpu=name,memory.total,memory.used,driver_version', '--format=csv,noheader,nounits']);
        if (this.at === null && this.failedAt !== null) this.back = true;
        this.at = exe;
        this.failedAt = null;
        return smiRows(out);
      } catch {
        // the next place, if any
      }
    }
    // No place answered: no NVIDIA card, no driver tool, or one too slow now. One that worked before may answer again.
    if (this.at === null) this.failedAt = this.now();
    return [];
  }

  /**
   * Card memory per process (smiApps), asked on its own as caps(): empty when it cannot say. Used where Windows'
   * counters are not there to say it (Linux), so a loaded model is not counted as another program's memory.
   */
  async apps(): Promise<Map<number, number>> {
    if (!this.at) return new Map();
    try {
      return smiApps(await this.ask(this.at, ['--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits']));
    } catch {
      return new Map();
    }
  }

  /** True once after nvidia-smi answers having not answered before. */
  takeBack(): boolean {
    const was = this.back;
    this.back = false;
    return was;
  }

  /**
   * Each NVIDIA card's sm level, in nvidia-smi's order, asked on its own: a driver too old to know compute_cap refuses
   * the whole question, and the memory reading must not go with it. [] when it cannot say.
   */
  /** Each NVIDIA card's driver mode ('WDDM', 'TCC'), in nvidia-smi's order, asked on its own as caps(); [] when it cannot say. */
  async modes(): Promise<string[]> {
    if (!this.at) return [];
    try {
      return (await this.ask(this.at, ['--query-gpu=driver_model.current', '--format=csv,noheader'])).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  async caps(): Promise<(number | null)[]> {
    if (!this.at) return [];
    try {
      return (await this.ask(this.at, ['--query-gpu=compute_cap', '--format=csv,noheader'])).split(/\r?\n/).filter(l => l.trim()).map(ccNumber);
    } catch {
      return [];
    }
  }
}
const smi = new SmiReader();

/** The last good reading per process: on a busy PC tasklist can time out, and a loaded model then read as 0 MB. */
const lastRam = new Map<number, number>();

/** The memory of each process in tasklist's lines ("name","pid","session","#","12,345 K"), for the pids in `want` (bytes). */
export function ramFromTasklist(stdout: string, want: Set<number>): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of stdout.split(/\r?\n/)) {
    const cols = [...line.matchAll(/"([^"]*)"/g)].map(m => m[1]);
    const pid = Number(cols[1]);
    if (cols.length >= 5 && want.has(pid)) out.set(pid, Number(cols[4].replace(/[^\d]/g, '')) * 1024);
  }
  return out;
}

/**
 * A process's own memory from its /proc/<pid>/status (bytes): RssAnon, what it allocated itself (a model read in, its
 * context cache). Pages of a mapped model file are left out: Linux counts them as file cache, which freemem already
 * counts as free, so adding them would count them twice where a model that makes way is weighed. VmRSS when the kernel
 * gives no RssAnon (before Linux 4.5); 0 when neither is there.
 */
export function ramFromProcStatus(text: string): number {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  return kb('RssAnon') ?? kb('VmRSS') ?? 0;
}

/** How one process's memory is read: tasklist's lines on Windows, /proc/<pid>/status on Linux. */
export type RamReader = (pid: number) => Promise<number | undefined>;

const readRam = (os: string): RamReader | null => {
  if (os === 'win32') {
    return async pid => {
      const { stdout } = await runProgram('tasklist.exe', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 10_000, maxBuffer: 1 << 20 });
      return ramFromTasklist(stdout, new Set([pid])).get(pid);
    };
  }
  if (os === 'linux') return async pid => ramFromProcStatus(await readFile(`/proc/${pid}/status`, 'utf8'));
  return null;
};

/** Memory of each process in `pids` (bytes): working set from tasklist on Windows, RssAnon on Linux. A process missing
 * from a slow or failed sample keeps its last good reading. Each process is asked for by its id: a list of every process
 * took about a second of CPU and up to a minute on a PC with 400 processes, once a second while a model was loaded; one
 * asked for alone takes about 50 ms. `os` and `read` are for tests. */
export async function processRam(pids: number[], os: string = process.platform, read: RamReader | null = readRam(os)): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!pids.length || !read) return out;
  for (const pid of [...lastRam.keys()]) if (!pids.includes(pid)) lastRam.delete(pid);
  await Promise.all(pids.map(async pid => {
    try {
      const bytes = await read(pid);
      if (bytes) out.set(pid, bytes);
    } catch {
      // the last good reading below stands in
    }
  }));
  for (const pid of pids) {
    const v = out.get(pid);
    if (v) lastRam.set(pid, v);
    else if (lastRam.has(pid)) out.set(pid, lastRam.get(pid)!);
  }
  return out;
}

/** True while a process with this id is still running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How long the graphics counters may take to give a first reading before the chip counts as not read at all. */
export const COUNTER_GRACE = 15_000;

/**
 * What Windows cannot read for the chip shown. Nothing while it reports any chip's memory (Task Manager's GPU graph
 * reads the same counters), or while the counters are still starting; else 'all', or 'busy' when nvidia-smi gives the
 * memory. A driver with no counters (an old one, or none) is the usual cause: Task Manager then shows no GPU at all.
 */
export function unreadOf(adapters: number, sinceStart: number, smi: boolean): 'all' | 'busy' | undefined {
  if (adapters > 0 || sinceStart < COUNTER_GRACE) return undefined;
  return smi ? 'busy' : 'all';
}

type CpuTimes = ReturnType<typeof cpus>[number]['times'];

/** With nothing asking for a reading this long (no page open, no linked PC asking), the costly readings slow down. */
export const QUIET_AFTER = 30_000;
/** How often nvidia-smi and the models' memory are read while nothing asks: each is a program started (about 50 ms of CPU). */
export const QUIET_EVERY = 30_000;
/** A reading that starts a program is due: every second while something asks for readings, else once in QUIET_EVERY. */
export const readDue = (now: number, askedAt: number, lastAt: number) => now - askedAt < QUIET_AFTER || now - lastAt >= QUIET_EVERY;

/**
 * Samples once a second. `watch(pids)` names the model processes whose memory the bar shows; the graphics counters
 * are restarted when that list changes (the system's counters only list processes that existed when they started).
 * While nothing reads `latest` (a node nobody opens, a PC left with no page open), nvidia-smi and the models' memory
 * are read once in 30 s instead of every second, and the graphics engine counters (how busy the chip is, restarted
 * every 30 s) stop until the next reading is asked for: on an idle NVIDIA PC that was 3,600 nvidia-smi and 120
 * typeperf starts an hour.
 */
export class Sampler {
  info: HardwareInfo;
  private snap: Snapshot;
  private askedAt = Date.now();
  private smiAt = 0;
  private smiLast: SmiRow[] = [];
  private ramAt = 0;
  private lastCpu: CpuTimes[] = cpus().map(c => c.times);
  private cpuThread: HardwareThread | null = null;
  private cpuNew: CpuTimes[] | null = null;
  private cpuQuiet = false;
  private cpuPercent = 0;
  private pids: number[] = [];
  private typeperf: Perf | null = null;
  private countersStarted = 0;
  private gpuValues = new Map<string, number>();
  private enginePerf: Perf | null = null;
  private engineValues = new Map<string, number>();
  private engineStarted = 0;
  private pidsChanged = 0;
  private timer: NodeJS.Timeout | null = null;
  private nvidia = false;
  private smiApps = new Map<number, number>();

  constructor(info: HardwareInfo) {
    this.info = info;
    this.nvidia = info.gpus.some(g => g.vendor === 'nvidia');
    this.snap = { at: Date.now(), cpu: { percent: 0, cores: info.cores, threads: info.threads, name: info.cpuName }, ram: { used: totalmem() - freemem(), total: totalmem() }, gpu: null, processes: {} };
  }

  /** The newest reading, for a page or a caller that reads it again and again: the costly readings run every second from now. */
  get latest(): Snapshot {
    this.asked();
    return this.snap;
  }

  /** The newest reading without asking for more (a linked PC's hello, once a minute): up to 30 s old while nothing asks. */
  get last(): Snapshot {
    return this.snap;
  }

  private quiet(): boolean {
    return Date.now() - this.askedAt >= QUIET_AFTER;
  }

  private asked(): void {
    const wasQuiet = this.quiet();
    this.askedAt = Date.now();
    if (wasQuiet && this.timer && !this.enginePerf) this.restartEngines();
  }

  start(): void {
    this.restartCounters();
    const tick = oneAtATime(() => this.tick());
    this.timer = setInterval(() => void tick(), 1000);
    this.timer.unref();
    onExit(() => {
      this.typeperf?.kill();
      this.enginePerf?.kill();
    });
  }

  watch(pids: number[]): void {
    const next = [...new Set(pids)].sort();
    if (next.join() === this.pids.join()) return;
    this.pids = next;
    this.pidsChanged = Date.now();
    // A model started or ended: the card and the models' memory are read again at the next tick, asked or not.
    this.smiAt = 0;
    this.ramAt = 0;
    this.restartCounters();
  }

  private restartCounters(): void {
    if (process.platform !== 'win32') return;
    this.typeperf?.kill();
    this.gpuValues.clear();
    this.countersStarted = Date.now();
    const counters = ['\\GPU Adapter Memory(*)\\Dedicated Usage', '\\GPU Adapter Memory(*)\\Shared Usage'];
    for (const pid of this.pids) counters.push(`\\GPU Process Memory(pid_${pid}_*)\\Dedicated Usage`, `\\GPU Process Memory(pid_${pid}_*)\\Shared Usage`);
    this.typeperf = perf(counters, values => { this.gpuValues = values; });
    if (!this.quiet()) this.restartEngines();
  }

  /**
   * The engine counters list one entry per program that has used the chip, fixed when typeperf starts, so they are
   * started again every 30 s (and a few seconds after a model starts, once it has opened the chip). The last reading
   * stays until the new one arrives.
   */
  private restartEngines(): void {
    if (process.platform !== 'win32') return;
    this.enginePerf?.kill();
    this.engineStarted = Date.now();
    this.enginePerf = perf(['\\GPU Engine(*)\\Utilization Percentage'], values => { this.engineValues = values; });
  }

  /**
   * The processor's times, read on a thread of their own: os.cpus() waited 300 to 500 ms on a busy Windows PC (it reads
   * the registry for each core), and once a second on the server's own thread that held every request for a third of
   * the time. Each second while something asks for readings, every 10 s while nothing does. The same thread starts the
   * readings' programs (offThread). Null where no thread can start (the times are then read here, as before).
   */
  private cpuReader(): HardwareThread | null {
    const off = offThread();
    if (off && off !== this.cpuThread) off.onCpu(times => { if (offThread() === off) this.cpuNew = times; });
    this.cpuThread = off;
    return off;
  }

  private async tick(): Promise<void> {
    const reader = this.cpuReader();
    const quietNow = this.quiet();
    if (reader && quietNow !== this.cpuQuiet) reader.every(quietNow ? 10_000 : 1000);
    this.cpuQuiet = quietNow;
    const now = reader ? this.cpuNew : cpus().map(c => c.times);
    this.cpuNew = null;
    if (now) {
      let busy = 0;
      let all = 0;
      now.forEach((t, i) => {
        const p = this.lastCpu[i] ?? t;
        const idle = t.idle - p.idle;
        const total = t.user - p.user + t.nice - p.nice + t.sys - p.sys + t.irq - p.irq + idle;
        busy += total - idle;
        all += total;
      });
      this.lastCpu = now;
      if (all) this.cpuPercent = Math.round((busy / all) * 100);
    }

    const t = Date.now();
    if (this.quiet() && this.enginePerf) {
      // Nothing asks: how busy the chip is goes unread (not kept, so an old figure is never shown) until something asks.
      this.enginePerf.kill();
      this.enginePerf = null;
      this.engineValues = new Map();
    }
    const since = t - this.engineStarted;
    if (this.enginePerf && (since > 30_000 || (this.engineStarted - this.pidsChanged < 12_000 && since > 5_000))) this.restartEngines();

    // Graphics: per adapter (the busiest one is the one in use), per watched process.
    const adapters = new Map<string, { dedicated: number; shared: number }>();
    const perPid = new Map<number, { dedicated: number; shared: number }>();
    for (const [col, value] of this.gpuValues) {
      const adapter = /GPU Adapter Memory\((luid_[^)]+)\)\\(Dedicated|Shared) Usage/.exec(col);
      const chip = adapter && chipOf(adapter[1]);
      if (adapter && chip) {
        const a = adapters.get(chip) ?? { dedicated: 0, shared: 0 };
        a[adapter[2] === 'Dedicated' ? 'dedicated' : 'shared'] += value;
        adapters.set(chip, a);
      }
      const proc = /GPU Process Memory\(pid_(\d+)_[^)]*\)\\(Dedicated|Shared) Usage/.exec(col);
      if (proc) {
        const p = perPid.get(Number(proc[1])) ?? { dedicated: 0, shared: 0 };
        p[proc[2] === 'Dedicated' ? 'dedicated' : 'shared'] += value;
        perPid.set(Number(proc[1]), p);
      }
    }
    let gpu: Snapshot['gpu'] = null;
    const card = this.info.gpus.find(g => !g.integrated) ?? this.info.gpus[0];
    if (card) {
      // The chip shown: a card is the one with the most memory of its own; a chip in the processor, the most borrowed.
      const [chip, best] = [...adapters].sort(([, a], [, b]) => (card.integrated ? b.shared - a.shared : b.dedicated - a.dedicated))[0] ?? [];
      const busy = chip && this.engineValues.size ? (engineBusy(this.engineValues, this.pids).get(chip) ?? { all: 0, models: 0 }) : null;
      const work = { busy: busy?.all ?? null, models: busy?.models ?? null };
      const since = Date.now() - this.countersStarted;
      if (this.nvidia && card.vendor === 'nvidia') {
        // Every NVIDIA card together: a model is split across them, so what fits is what all of them hold.
        if (readDue(t, this.askedAt, this.smiAt)) {
          this.smiLast = await smi.rows();
          // Not Windows (a PC started from a stick): no counters say which process holds the card's memory, nvidia-smi does.
          if (process.platform !== 'win32') this.smiApps = this.pids.length ? await smi.apps() : new Map();
          this.smiAt = t;
        }
        for (const [pid, bytes] of this.smiApps) if (!perPid.has(pid)) perPid.set(pid, { dedicated: bytes, shared: 0 });
        const rows = this.smiLast;
        if (smi.takeBack()) {
          // nvidia-smi answered late: the cards' true memory, sm level and the driver, read again in place.
          this.info.gpus.splice(0, Infinity, ...strongestFirst(gpusFrom(lastCim, rows, await smi.caps(), await smi.modes())));
          this.info.nvidiaDriver = rows.find(g => g.driver)?.driver ?? null;
        }
        const all = cardsTogether(rows);
        const unread = unreadOf(adapters.size, since, !!all);
        gpu = { name: all ? cardsName(rows) || card.name : card.name, used: all?.used ?? 0, total: all?.total ?? card.total, shared: false, ...work, ...(unread ? { unread } : {}) };
      } else {
        const unread = unreadOf(adapters.size, since, false);
        gpu = card.integrated
          // A chip inside the processor borrows from RAM: Windows lets it take up to half.
          ? { name: card.name, used: best?.shared ?? 0, total: Math.round(totalmem() / 2), shared: true, ...work, ...(unread ? { unread } : {}) }
          : { name: card.name, used: best?.dedicated ?? 0, total: card.total, shared: false, ...work, ...(unread ? { unread } : {}) };
      }
    }

    let ram = lastRam;
    if (readDue(t, this.askedAt, this.ramAt)) {
      ram = await processRam(this.pids);
      this.ramAt = t;
    }
    const processes: Record<number, ProcessUse> = {};
    for (const pid of this.pids) {
      const g = perPid.get(pid);
      processes[pid] = { pid, ram: ram.get(pid) ?? 0, gpuDedicated: g?.dedicated ?? 0, gpuShared: g?.shared ?? 0, gpuRead: !!g };
    }
    this.snap = {
      at: Date.now(),
      cpu: { percent: this.cpuPercent, cores: this.info.cores, threads: this.info.threads, name: this.info.cpuName },
      ram: { used: totalmem() - freemem(), total: totalmem() },
      gpu,
      processes,
    };
  }
}
