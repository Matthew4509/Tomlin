// The facts for the log's [pc] line (src/pcline.ts), read on this PC: how this copy runs (installed, a developer
// checkout, started from a folder, a Bootable USB stick, a PC's own Debian), the system, and what the processor can do.
// The hardware and the runners are passed in by the server (src/server/core.ts), which has read them already. Nothing
// here is a name of a person or a PC, and of the models folder only the drive letter is kept.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { platform, release } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { installedExe } from './autostart.ts';
import { copyKind } from './claude.ts';
import type { HardwareInfo } from './hardware.ts';
import { KEPT_AS } from './memlog.ts';
import { flagsFromCpuinfo, flagsFromProbe, type PcKind, type PcLineFacts } from './pcline.ts';
import { buildOf, type Runtimes } from './runtimes.ts';
import { readStick } from './usbnode.ts';

const run = promisify(execFile);

/** How this copy runs. A stick's config with a voucher is a PC installed on its own Debian (src/usbnode.ts). */
export function kindHere(root: string, env: NodeJS.ProcessEnv = process.env): { kind: PcKind; kept?: 'live' | 'file' | 'none' | null } {
  const stick = readStick(env);
  if (stick?.voucher) return { kind: 'debian' };
  if (stick) {
    let kept: 'live' | 'file' | 'none' | null = null;
    try {
      const said = readFileSync(KEPT_AS, 'utf8').trim();
      if (said === 'live' || said === 'file' || said === 'none') kept = said;
    } catch {
      // A start script from before it said: not known.
    }
    return { kind: 'stick', kept };
  }
  return { kind: copyKind({ inInstall: installedExe(root) !== null, git: existsSync(join(root, '.git')) }) };
}

/** The system in a few words: "Windows 10.0.19045", or Linux's own name for itself ("Debian GNU/Linux 13 (trixie)"). */
export function osWords(): string {
  if (platform() === 'win32') return `Windows ${release()}`;
  if (platform() === 'linux') {
    try {
      const pretty = /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(readFileSync('/etc/os-release', 'utf8'))?.[1];
      if (pretty) return pretty.trim();
    } catch {
      // Below.
    }
    return `Linux ${release()}`;
  }
  return `${platform()} ${release()}`;
}

/** Windows says what the processor can do through one kernel call (39: AVX, 40: AVX2). */
const PROBE = "$t = Add-Type -Name Cpu -Namespace TomlinProbe -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(uint f);'; 'avx=' + $t::IsProcessorFeaturePresent(39) + ' avx2=' + $t::IsProcessorFeaturePresent(40)";

/** Whether the processor has AVX and AVX2; null when it could not be read (the line then says nothing of it). Never throws. */
export async function readCpuFlags(): Promise<{ avx: boolean; avx2: boolean } | null> {
  try {
    if (platform() === 'linux') return flagsFromCpuinfo(await readFile('/proc/cpuinfo', 'utf8'));
    if (platform() !== 'win32') return null;
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(PROBE, 'utf16le').toString('base64')], { windowsHide: true, timeout: 20_000 });
    return flagsFromProbe(stdout);
  } catch {
    return null;
  }
}

/** The [pc] line's facts now. `flags`: what readCpuFlags gave (null: not known). */
export function pcFacts(o: { root: string; hardware: HardwareInfo; runtimes: Runtimes; modelsDir: string; flags: { avx: boolean; avx2: boolean } | null; env?: NodeJS.ProcessEnv }): PcLineFacts {
  const h = o.hardware;
  const runners: PcLineFacts['runners'] = [];
  for (const [id, pin] of Object.entries(o.runtimes.pins)) {
    try {
      if (o.runtimes.installedPin(id)) runners.push({ engine: pin.engine, build: pin.engine === 'llama' ? buildOf(pin.name) : '', device: pin.device, ...(pin.device === 'cuda' ? { cuda: pin.cuda?.version ?? /CUDA (\d+(?:\.\d+)?)/.exec(pin.name)?.[1] } : {}) });
    } catch {
      // A runner folder that cannot be read is not listed.
    }
  }
  return {
    ...kindHere(o.root, o.env),
    os: osWords(),
    cpu: h.cpuName,
    cores: h.cores,
    threads: h.threads,
    ...(h.sockets ? { sockets: h.sockets } : {}),
    avx: o.flags?.avx ?? null,
    avx2: o.flags?.avx2 ?? null,
    ram: h.ram,
    // A chip built into the processor with no memory of its own is not a card to load a model on.
    cards: h.gpus.filter(g => !g.integrated || (g.total ?? 0) > 0).map(g => ({ name: g.name, total: g.total, vendor: g.vendor, cc: g.cc ?? null })),
    driver: h.nvidiaDriver ?? null,
    nvidiaNoDriver: h.nvidiaNoDriver === true,
    runners,
    modelsDrive: /^[A-Za-z]:/.exec(o.modelsDir)?.[0] ?? '',
  };
}
