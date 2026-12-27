// Graphics card check and fix for a linked Debian PC (D2, 20 Dec 2026): the PC's window under Manage says when its
// NVIDIA card is not used with CUDA (the driver missing, Secure Boot, the CUDA build refused or crashing, so it runs on
// Vulkan or the CPU), why, and what to do. One fix is offered, only where it is known to help: an NVIDIA card older
// than RTX 20 / GTX 16 (Maxwell, Pascal, Volta) on a PC with Debian installed, whose driver is too old for the Linux
// CUDA build's PTX (src/runtimes.ts LINUX_CUDA: 570.26 or newer). Debian 13 has only 550, and NVIDIA's own Debian repo
// starts at 590, which has only the open kernel modules (Turing and newer), so the fix is NVIDIA's 580 installer, the
// branch whose proprietary modules still list those cards (its README, read 20 Dec 2026).
//
// The check is read-only and runs as TOMLIN's plain user. The fix needs root: TOMLIN writes "fix" to the root helper's
// ask file (tools/usbnode/start.sh, "NVIDIA driver fix"), and the helper uses its OWN address and SHA-256 for the
// installer, never one sent to it, so nothing TOMLIN says can make root run another file. Only over the link made with
// the PC's admin key, only after the owner ticked the warning on the admin PC, and only when the check offers it.
// Plain parts and the node's side are here (test/nvfix.test.ts); the doors are src/jobrun/doors/nvfix.ts, the admin
// PC's side src/jobrun/nvfixhost.ts, the page public/gpufix.js.
import { execFile } from 'node:child_process';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { driverAtLeast, LINUX_CUDA_NATIVE } from './runtimes.ts';
import { nvWords, type NvState } from './nvstate.ts';

/** In a node's hello `can`: its root helper for the driver fix is there (a PC with Debian installed, 2.3.28 or later). */
export const NVFIX_CAN = 'nvidia-fix';
export const NVFIX_RUN = '/run/tomlin-node/nvfix';
export const NVFIX_CHECK_DOOR = '/worker/nvfix-check';
export const NVFIX_START_DOOR = '/worker/nvfix-start';

/** The driver the fix installs. Must match tools/usbnode/start.sh (NVFIX_V, NVFIX_SUM): a test checks they agree. */
export const FIX_DRIVER = {
  version: '580.196.11',
  url: 'https://download.nvidia.com/XFree86/Linux-x86_64/580.196.11/NVIDIA-Linux-x86_64-580.196.11.run',
  // NVIDIA's own NVIDIA-Linux-x86_64-580.196.11.run.sha256sum, read 20 Dec 2026.
  sha256: 'ffc99e852d31cc0d01d246a35374c8ff18035b4adb328ead4cd06ef878dac57e',
  mb: 380,
} as const;
/** Where start.sh keeps the names of the old holds it released, once (tools/usbnode/start.sh, holds-release). */
export const RELEASED = '/var/lib/tomlin-apt/released';
/** The six kinds of package the old Linux-updates helper held (start.sh, uninstall.sh). */
const HELD_KIND = /^(?:linux-image-|linux-headers-|linux-kbuild-|nvidia-|libnvidia-|firmware-nvidia-)[a-z0-9.+-]{0,100}$/;

/** RELEASED's text as package names: only names of those six kinds, each once, at most 64. */
export const readReleased = (text: string): string[] =>
  [...new Set(text.split(/\r?\n/).map(l => l.trim()).filter(l => HELD_KIND.test(l)))].slice(0, 64);

/** The lowest driver whose PTX compiler takes the Linux CUDA build's code (src/runtimes.ts linuxDriverFor(LINUX_CUDA)). */
export const PTX_DRIVER = '570.26';
/** Maxwell (5.0) is the oldest the 580 driver's proprietary modules support; Kepler (3.x) is in NVIDIA's 470 legacy line. */
const FIX_CC_MIN = 50;

export type FixState = 'idle' | 'starting' | 'running' | 'done' | 'restart' | 'failed';
const FIX_STATES: FixState[] = ['idle', 'starting', 'running', 'done', 'restart', 'failed'];

/** What a node knows about its card, read as its plain user. */
export interface CardFacts {
  /** NVIDIA cards on the PCI bus (a display device of vendor 10de), found with no driver. */
  pci: number;
  /** Each card as nvidia-smi says it: name and compute level (5.0 → 50); empty with no driver loaded. */
  cards: { name: string; cc: number | null }[];
  /** The loaded driver (/proc/driver/nvidia/version), or ''. */
  driver: string;
  /** The start script's word for the driver (src/nvstate.ts). */
  nv: NvState | '';
  /** Why TOMLIN will not use its CUDA chat runner here ('' when it can): src/runtimes.ts pinWhy, as the hello says it. */
  cudaWhy: string;
  /** The last chat runner start, when it was a CUDA one that failed (its first lines). */
  cudaCrash: string;
  secureBoot: boolean | null;
  /** 'stick' (a live Bootable USB stick) or 'installed' (Debian installed on its drive). */
  kind: 'stick' | 'installed';
  arch: string;
  debian: string;
  kernel: string;
  /**
   * The kernel and NVIDIA packages whose old holds TOMLIN released on this installed PC (T9-01 follow-up), as its start
   * script kept them (RELEASED); none when it had none. An older node sends no such field, and an older admin PC ignores it.
   */
  released?: string[];
  /** The root helper for the fix is there, and how its last fix went. */
  helper: boolean;
  fix: { state: FixState; step: string; said: string };
}

export interface Finding {
  /** ok: the card is used with CUDA; warn: it works, but not at its best; fault: it is not used, or only through Vulkan. */
  level: 'ok' | 'warn' | 'fault' | 'none';
  /** One line for the PC's card. */
  title: string;
  /** What was found, a line each. */
  lines: string[];
  /** What to do, in words ('' when nothing). */
  todo: string;
  /** The fix TOMLIN can do itself here, or null; `why` says why not when one would help but cannot be done here. */
  fix: { driver: string; mb: number; source: string; steps: string[] } | null;
  noFix?: string;
}

/** "5.0" or "8.6" (nvidia-smi's compute_cap) as 50 or 86; null when it is not a level. */
export const ccOf = (s: string): number | null => {
  const m = /^\s*(\d{1,2})\.(\d)\s*$/.exec(s);
  return m ? Number(m[1]) * 10 + Number(m[2]) : null;
};

/** nvidia-smi --query-gpu=name,compute_cap --format=csv,noheader lines as cards. */
export const readCards = (text: string): { name: string; cc: number | null }[] =>
  text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).slice(0, 16).map(l => {
    const at = l.lastIndexOf(',');
    return at < 0 ? { name: l.slice(0, 80), cc: null } : { name: l.slice(0, at).trim().slice(0, 80), cc: ccOf(l.slice(at + 1)) };
  });

/** The driver version out of /proc/driver/nvidia/version ("... Kernel Module  550.163.01  ..."), or ''. */
export const readDriver = (text: string): string => /Kernel Module(?: for [\w-]+)?\s+(\d{3}\.\d{1,3}(?:\.\d{1,3})?)/.exec(text)?.[1] ?? '';

const levelName = (cc: number) => (cc >= 75 ? 'RTX 20 / GTX 16 or newer' : cc >= 70 ? 'Volta' : cc >= 60 ? 'Pascal' : cc >= 50 ? 'Maxwell' : 'Kepler or older');

/** What the facts mean, and the fix when there is one that helps here. */
export function diagnose(f: CardFacts): Finding {
  if (!f.pci && !f.cards.length) return { level: 'none', title: 'No NVIDIA card', lines: ['No NVIDIA graphics card was found in this PC.'], todo: '', fix: null };
  const lines: string[] = [];
  const named = f.cards.length ? f.cards.map(c => `${c.name}${c.cc ? ` (level ${(c.cc / 10).toFixed(1)}, ${levelName(c.cc)})` : ''}`).join(', ') : `${f.pci} NVIDIA card${f.pci === 1 ? '' : 's'} (no driver loaded, so not named yet)`;
  lines.push(`Card: ${named}.`);
  lines.push(`Driver: ${f.driver ? `NVIDIA ${f.driver}` : 'none loaded'}.${f.nv && f.nv !== 'loaded' ? ` ${nvWords(f.nv)}` : ''}`);
  if (f.debian || f.kernel) lines.push(`System: Debian ${f.debian || '(release not read)'}${f.kernel ? `, kernel ${f.kernel}` : ''}, ${f.kind === 'stick' ? 'started from a USB stick' : 'installed on its drive'}.`);
  if (f.secureBoot) lines.push('Secure Boot: on.');
  if (f.fix.state !== 'idle' && f.fix.said) lines.push(`Last fix: ${f.fix.said}`);
  const fixRunning = f.fix.state === 'starting' || f.fix.state === 'running';
  if (fixRunning) return { level: 'warn', title: 'Driver fix running', lines, todo: 'Wait for it: TOMLIN on that PC is stopped while the driver changes, and starts again by itself.', fix: null };
  if (f.fix.state === 'restart') return { level: 'fault', title: 'Restart needed for the new driver', lines, todo: 'Restart that PC once: the new driver loads at its next start.', fix: null };
  if (f.secureBoot || f.nv === 'secureboot') return { level: 'fault', title: 'Card not used: Secure Boot is on', lines, todo: nvWords('secureboot'), fix: null };
  if (!f.driver) return { level: 'fault', title: 'Card not used: no NVIDIA driver', lines, todo: nvWords(f.nv) || "NVIDIA's driver is not loaded. Start that PC once with a network cable plugged in: its start script puts the driver in by itself.", fix: null };
  const old = f.cards.filter(c => c.cc !== null && c.cc < LINUX_CUDA_NATIVE);
  const ptxShort = old.length > 0 && !driverAtLeast(f.driver, PTX_DRIVER);
  if (f.cudaWhy || ptxShort || f.cudaCrash) {
    const why = f.cudaWhy || (ptxShort ? `its driver ${f.driver} is older than ${PTX_DRIVER}, which the CUDA build needs for a card older than RTX 20` : `the CUDA runner crashed there: ${f.cudaCrash}`);
    lines.push(`CUDA: not used, so chats run through Vulkan (slower on this card): ${why.replace(/\.$/, '')}.`);
    const finding: Finding = { level: 'fault', title: 'Card runs on Vulkan, not CUDA', lines, todo: '', fix: null };
    if (!ptxShort) {
      finding.todo = f.cudaCrash && !f.cudaWhy ? 'Try Test now with the CUDA runner on that PC (Models, Model runners). If it crashes again, its setup log says why.' : 'See the line above: it says what that PC needs.';
      return finding;
    }
    const tooOld = old.filter(c => (c.cc ?? 0) < FIX_CC_MIN);
    const noFix = tooOld.length ? `${tooOld.map(c => c.name).join(', ')} is ${levelName(tooOld[0].cc ?? 0)}: NVIDIA's 580 driver does not support it (its last driver is the 470 legacy line, too old for this CUDA build), so it stays on Vulkan.`
      : f.kind === 'stick' ? "On a USB stick the driver is Debian's own, built at its start, so TOMLIN cannot change it there. Install TOMLIN onto that PC's drive (Install onto a drive), then this fix is offered."
      : f.arch && f.arch !== 'x64' ? `This PC is ${f.arch}: the fix is for 64-bit Intel and AMD PCs only.`
      : !f.helper ? 'Its root helper for the fix is not running yet. Update that PC to TOMLIN 2.3.28 or later if it is older; then restart it once (the start files that come with an update take over at its next start), and check again.'
      : '';
    if (noFix) return { ...finding, todo: noFix, noFix };
    return {
      ...finding,
      todo: `NVIDIA's driver ${FIX_DRIVER.version} supports this card with CUDA. TOMLIN can install it on that PC for you (Fix), or you can install it there yourself.`,
      fix: {
        driver: FIX_DRIVER.version,
        mb: FIX_DRIVER.mb,
        source: FIX_DRIVER.url,
        steps: [
          `downloads NVIDIA's installer (${FIX_DRIVER.mb} MB) from download.nvidia.com and checks it against NVIDIA's own SHA-256`,
          "puts in what the installer needs from Debian (the kernel's headers, a compiler, DKMS)",
          'stops TOMLIN on that PC while the driver changes (its chats and work stop for 10 to 30 minutes)',
          `takes out Debian's NVIDIA driver ${f.driver} and installs NVIDIA's ${FIX_DRIVER.version} (proprietary modules, rebuilt by DKMS after kernel updates)`,
          "starts TOMLIN again; if the new driver did not install, it puts Debian's driver back",
        ],
      },
    };
  }
  return { level: 'ok', title: 'Card used with CUDA', lines: [...lines, 'CUDA: TOMLIN can use its CUDA chat runner on this card.'], todo: '', fix: null };
}

// ---- The node's side ----

export interface NvfixDeps {
  pcName: () => string;
  /** The root helper's folder in /run: `ask` is written here; `state`, `step` and `said` are read from it. */
  run: string;
  helper: () => boolean;
  /** Only the admin PC's own link (made with this PC's admin key). */
  admin: (key: string) => boolean;
  /** This PC's facts (the real ones: readFacts below). */
  facts: () => Promise<Omit<CardFacts, 'helper' | 'fix'>>;
}

export function nvfixSide(d: NvfixDeps) {
  const read = async (name: string) => (await readFile(join(d.run, name), 'utf8').catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 600);
  async function check(): Promise<{ facts: CardFacts; finding: Finding }> {
    const s = (await read('state')) as FixState;
    const facts: CardFacts = { ...(await d.facts()), helper: d.helper(), fix: { state: FIX_STATES.includes(s) ? s : 'idle', step: await read('step'), said: await read('said') } };
    return { facts, finding: diagnose(facts) };
  }
  async function handle(p: string, b: Record<string, unknown>, who: { key: string }): Promise<{ status: number; json: Record<string, unknown> }> {
    if (p === NVFIX_CHECK_DOOR) return { status: 200, json: await check() };
    if (p !== NVFIX_START_DOOR) return { status: 404, json: { error: 'this PC does not know that door.' } };
    if (!d.admin(who.key)) return { status: 403, json: { error: `"${d.pcName()}" changes its graphics driver only for the admin PC it was set up from.` } };
    if (b.agree !== true) return { status: 400, json: { error: 'Tick the warning first: the fix downloads from NVIDIA and changes that PC\'s driver as root.' } };
    const c = await check();
    if (!c.finding.fix) return { status: 409, json: { error: c.finding.noFix || c.finding.todo || 'No driver fix is needed or possible on that PC now.', finding: c.finding } };
    await writeFile(join(d.run, 'state'), 'starting');
    await writeFile(join(d.run, 'said'), 'Asked for the driver fix: it starts within a few seconds.');
    await writeFile(join(d.run, 'ask'), 'fix');
    return { status: 200, json: { state: 'starting' } };
  }
  return { handle, check };
}

const run = (cmd: string, args: string[], ms = 8000): Promise<string> =>
  new Promise(res => execFile(cmd, args, { timeout: ms, windowsHide: true }, (e, out) => res(e ? '' : String(out))));

/** This PC's card facts, read as TOMLIN's plain user (Linux only). */
export async function readFacts(o: { nv: () => NvState | ''; cudaWhy: () => string; cudaCrash: () => string; kind: 'stick' | 'installed'; pci?: string; released?: string }): Promise<Omit<CardFacts, 'helper' | 'fix'>> {
  const pciDir = o.pci ?? '/sys/bus/pci/devices';
  let pci = 0;
  for (const dev of await readdir(pciDir).catch(() => [] as string[])) {
    const [vendor, cls] = await Promise.all([readFile(join(pciDir, dev, 'vendor'), 'utf8').catch(() => ''), readFile(join(pciDir, dev, 'class'), 'utf8').catch(() => '')]);
    if (vendor.trim() === '0x10de' && cls.trim().startsWith('0x03')) pci++;
  }
  const sb = await readdir('/sys/firmware/efi/efivars').catch(() => null);
  const sbName = sb?.find(n => n.startsWith('SecureBoot-'));
  const sbBytes = sbName ? await readFile(join('/sys/firmware/efi/efivars', sbName)).catch(() => null) : null;
  const os = await readFile('/etc/os-release', 'utf8').catch(() => '');
  const osv = (k: string) => new RegExp(`^${k}="?([^"\\n]*)"?$`, 'm').exec(os)?.[1] ?? '';
  // Kept by start.sh on an installed PC only (a stick never had the hold there to release).
  const released = o.kind === 'installed' ? readReleased(await readFile(o.released ?? RELEASED, 'utf8').catch(() => '')) : [];
  return {
    pci,
    cards: readCards(await run('nvidia-smi', ['--query-gpu=name,compute_cap', '--format=csv,noheader'])),
    driver: readDriver(await readFile('/proc/driver/nvidia/version', 'utf8').catch(() => '')),
    nv: o.nv(),
    cudaWhy: o.cudaWhy(),
    cudaCrash: o.cudaCrash(),
    secureBoot: sbBytes && sbBytes.length >= 5 ? sbBytes[4] === 1 : sb ? false : null,
    kind: o.kind,
    arch: process.arch,
    debian: [osv('VERSION_ID'), osv('VERSION_CODENAME')].filter(Boolean).join(' '),
    kernel: (await run('uname', ['-r'])).trim(),
    ...(released.length ? { released } : {}),
  };
}
