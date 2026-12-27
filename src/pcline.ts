// The [pc] line of the log: one INFO line at every start, and as the first entry of each new day's file, saying what
// machine this is (how TOMLIN runs here, the system, the processor, the memory, each graphics card, the runners that are
// installed and the drive the models are on). A log sent to someone who helps then says what it ran on by itself. It
// holds no name of a person or a PC, no address, no folder and no key: only what is passed in as facts, and of the
// models folder only its drive letter. Pure: the server gathers the facts (src/server/pcfacts.ts). Tested in
// test/pcline.test.ts.

/** How this TOMLIN runs: as src/claude.ts copyKind says, or from a Bootable USB stick, or on a PC's own Debian. */
export type PcKind = 'installed' | 'dev' | 'folder' | 'stick' | 'debian';

export interface PcLineFacts {
  kind: PcKind;
  /** A Bootable USB stick: what it keeps over a power-off, as its start script said (src/memlog.ts KEPT_AS); null: not said. */
  kept?: 'live' | 'file' | 'none' | null;
  /** The system, such as "Windows 10.0.19045" or "Debian GNU/Linux 13 (trixie)". */
  os: string;
  cpu: string;
  cores: number;
  threads: number;
  /** Processors in the PC, when there is more than one. */
  sockets?: number;
  /** What the processor can do; null or unset: not known. */
  avx?: boolean | null;
  avx2?: boolean | null;
  /** Memory in bytes. */
  ram: number;
  cards: { name: string; total: number | null; vendor?: string; cc?: number | null }[];
  /** The NVIDIA driver's version; null: none, or not read. */
  driver?: string | null;
  /** Linux: an NVIDIA card is there but its driver is not installed. */
  nvidiaNoDriver?: boolean;
  /** The runners installed: the build ("b11284"; '' when its name gives none), what it runs on, and the engine. */
  runners: { engine: 'llama' | 'sd'; build: string; device: 'cpu' | 'vulkan' | 'cuda' | 'rocm'; cuda?: string }[];
  /** The drive the models folder is on ("C:"); anything else is left out (a path is never written). */
  modelsDrive?: string;
}

const KIND: Record<PcKind, string> = {
  installed: 'Installed copy',
  dev: 'Developer checkout',
  folder: 'Copy started from a folder',
  stick: 'Bootable USB stick',
  debian: 'Debian install',
};
const KEPT = { live: 'its storage is kept', file: 'its own folder is kept, Linux updates are not', none: 'nothing is kept over a power-off' };

/** One short piece of the line: no line breaks, no separator of the line's own. */
const piece = (s: unknown, max = 80) => String(s ?? '').replace(/[\r\n·]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** "Intel(R) Core(TM) i7-4790 CPU @ 3.60GHz" as "Intel Core i7-4790". */
export const cpuShort = (name: string): string => piece(name.replace(/\((?:R|TM|C)\)/gi, ' ').replace(/\bCPU\b/g, ' ').replace(/@.*$/, ' ').replace(/\b\d+-Core Processor\b/i, ' ').replace(/\bProcessor\b/i, ' ')) || 'processor not read';

/** Bytes as whole gigabytes ("24 GB"), or one decimal under 10 GB that is not whole ("1.5 GB"). */
const gb = (bytes: number): string => {
  const g = bytes / 2 ** 30;
  const near = Math.round(g);
  return `${g >= 10 || Math.abs(g - near) < 0.06 ? near : g.toFixed(1)} GB`;
};

/** An NVIDIA card's sm level as its compute capability: 50 is "5.0", 86 is "8.6", 120 is "12.0". */
const level = (cc: number) => `${Math.floor(cc / 10)}.${cc % 10}`;

const DEVICE = { cpu: 'CPU', vulkan: 'Vulkan', cuda: 'CUDA', rocm: 'ROCm' };

/** The [pc] line's text (the log puts the time, INFO and [pc] before it). */
export function pcLine(f: PcLineFacts): string {
  const parts: string[] = [];
  const kept = f.kind === 'stick' && f.kept ? `, ${KEPT[f.kept]}` : '';
  parts.push(`${KIND[f.kind] ?? KIND.folder}${kept} (${piece(f.os, 60) || 'system not read'})`);

  const can = f.avx2 ? ', AVX2' : f.avx ? ', AVX (no AVX2)' : f.avx === false ? ', no AVX' : '';
  const sockets = (f.sockets ?? 1) > 1 ? `${f.sockets} processors, ` : '';
  parts.push(`${cpuShort(f.cpu)}, ${sockets}${f.cores} core${f.cores === 1 ? '' : 's'} ${f.threads} thread${f.threads === 1 ? '' : 's'}${can}`);

  parts.push(f.ram > 0 ? `${gb(f.ram)} RAM` : 'RAM not read');

  // The driver is the PC's, not a card's: said once, with the first NVIDIA card.
  let driverSaid = false;
  const cards = f.cards.filter(c => piece(c.name)).map(c => {
    const nvidia = c.vendor === 'nvidia' || /nvidia|geforce|quadro|\brtx\b|\bgtx\b|tesla/i.test(c.name);
    const bits = [`${piece(c.name, 60)}${c.total ? ` ${gb(c.total)}` : ''}`];
    if (nvidia && !driverSaid) {
      driverSaid = true;
      bits.push(f.driver ? `driver ${piece(f.driver, 20)}` : f.nvidiaNoDriver ? 'NVIDIA driver not installed' : 'driver not read');
    }
    if (nvidia && c.cc) bits.push(`CUDA level ${level(c.cc)}`);
    return bits.join(', ');
  });
  parts.push(cards.length ? cards.join('; ') : 'no graphics card found');

  const runners = [...new Set(f.runners.map(r => {
    const on = r.device === 'cuda' && r.cuda ? `CUDA ${piece(r.cuda, 8)}` : DEVICE[r.device] ?? piece(r.device, 12);
    return `${r.engine === 'sd' ? 'pictures ' : ''}${piece(r.build, 20)} ${on}`.replace(/\s+/g, ' ').trim();
  }))];
  parts.push(`runners: ${runners.length ? runners.join(', ') : 'none installed'}`);

  const drive = /^[A-Za-z]:$/.exec(String(f.modelsDrive ?? '').trim())?.[0];
  if (drive) parts.push(`models on ${drive.toUpperCase()}`);
  return parts.join(' · ');
}

/** What a processor can do, from Linux's /proc/cpuinfo (its "flags" line); null when the line is not there. */
export function flagsFromCpuinfo(text: string): { avx: boolean; avx2: boolean } | null {
  const flags = /^flags\s*:\s*(.*)$/m.exec(text)?.[1];
  if (flags === undefined) return null;
  const has = new Set(flags.trim().split(/\s+/));
  return { avx: has.has('avx'), avx2: has.has('avx2') };
}

/** The same from Windows' own answer (src/server/pcfacts.ts asks it): "avx=True avx2=False"; null when it is not that. */
export function flagsFromProbe(stdout: string): { avx: boolean; avx2: boolean } | null {
  const m = /avx=(True|False)\s+avx2=(True|False)/i.exec(stdout);
  return m ? { avx: m[1].toLowerCase() === 'true', avx2: m[2].toLowerCase() === 'true' } : null;
}

/** The newest [pc] line among a log's lines (oldest first), without its time and level; '' when there is none. */
export function newestPcLine(lines: string[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\d{2}:\d{2}:\d{2} INFO \[pc\] (.+)$/.exec(lines[i]);
    if (m) return m[1].trim();
  }
  return '';
}
