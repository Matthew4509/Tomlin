// Bootable USB, the install stick's second boot entry "Install TOMLIN onto this PC's Debian": run as root on the
// stick's live system, on tty1, by tools/usbnode/stickinstall.sh (started by the boot hook on tomlin.install=1).
//   node tools/stickinstall.ts
// 1. Says what it does and does not do (adds TOMLIN to a Debian already on this PC; never formats, unlike Install onto
//    a drive in the PC's window on the admin PC, which wipes the drive picked there) and
//    goes on only when INSTALL is typed.
// 2. Looks at every drive read-only (ext4 mounted with noload, so not even its journal is replayed) and lists each with
//    its disk, size, Debian version, the PC's name and free space; the ones TOMLIN cannot go on say why
//    (src/debianscan.ts holds those rules).
// 3. On the drive picked: mounts it (and its own /usr, /var, /var/lib or /opt partitions, from its fstab), runs the
//    stick's own installer (tools/usbnode/install.sh) inside it by chroot, with the service enabled for its next boot
//    and not started here, then checks what was put there and unmounts all of it.
// Not yet run on a real stick or a real Debian drive (12 Dec 2026).
import { spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { afterWords, extraMounts, ext4State, findSpec, flatDevices, judge, LINUX_FS, listLine, MIN_FREE, noneWhy, readRoot, gb, type Dev, type Seen } from '../src/debianscan.ts';

const STICK = process.env.TOMLIN_STICK_ROOT ?? '/run/live/medium';
const WORK = '/run/tomlin-install';
const LOG = join(WORK, 'install.log');
const TARGET = join(WORK, 'target');

mkdirSync(WORK, { recursive: true });
const log = (s: string) => {
  try {
    appendFileSync(LOG, `${new Date().toISOString()} ${s}\n`);
  } catch {}
};
const say = (s = '') => {
  console.log(s);
  log(s);
};
function run(cmd: string, args: string[], o: SpawnSyncOptions = {}): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...o });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  log(`$ ${cmd} ${args.join(' ')} -> ${r.status}${out.trim() ? `\n${out.trim()}` : ''}`);
  return { ok: r.status === 0, out: typeof r.stdout === 'string' ? r.stdout : '' };
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q: string) => (await rl.question(q)).trim();

function stickVersion(): string | null {
  try {
    return JSON.parse(readFileSync(join(STICK, 'tomlin', 'app', 'package.json'), 'utf8')).version ?? null;
  } catch {
    return null;
  }
}

/** The disk the stick is on (every part of it is left alone). */
function stickDisk(devs: Dev[]): string | null {
  const src = run('findmnt', ['-n', '-o', 'SOURCE', STICK]).out.trim().replace(/\[.*\]$/, '');
  return devs.find(d => d.path === src)?.disk ?? null;
}

function devices(): Dev[] {
  return flatDevices(run('lsblk', ['-J', '-b', '-o', 'NAME,PATH,PKNAME,TYPE,FSTYPE,SIZE,LABEL,UUID,PARTUUID']).out);
}

/** Read-only, and for each file system the option that keeps it from writing even its journal or log. */
function roOptions(fs: string): string {
  return fs === 'ext4' || fs === 'ext3' ? 'ro,noload' : fs === 'xfs' ? 'ro,norecovery' : fs === 'btrfs' ? 'ro,rescue=nologreplay' : 'ro';
}

function freeAt(dir: string): number | undefined {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return undefined;
  }
}

function scan(devs: Dev[]): Seen[] {
  const stick = stickDisk(devs);
  const stickTomlin = stickVersion();
  const seen: Seen[] = [];
  let n = 0;
  for (const d of devs) {
    if (!d.fstype || d.type === 'loop' || d.type === 'rom' || d.fstype === 'squashfs' || d.fstype === 'swap') continue;
    const fs = d.fstype.toLowerCase();
    if (!LINUX_FS.includes(fs) || (stick && d.disk === stick)) {
      seen.push(judge(d, { stickDisk: stick, stickTomlin }));
      continue;
    }
    const state = fs === 'ext4' ? ext4State(run('dumpe2fs', ['-h', d.path]).out) : undefined;
    const at = join(WORK, 'scan', String(++n));
    mkdirSync(at, { recursive: true });
    if (!run('mount', ['-t', fs, '-o', roOptions(fs), d.path, at]).ok) {
      seen.push({ ...judge(d, { stickDisk: stick, stickTomlin, state }), why: 'could not be opened read-only (see the log).' });
      continue;
    }
    try {
      seen.push(judge(d, { stickDisk: stick, stickTomlin, facts: readRoot(at), state, free: freeAt(at) }));
    } finally {
      run('umount', [at]);
    }
  }
  return seen;
}

function nvidiaCard(): boolean {
  const base = '/sys/bus/pci/devices';
  try {
    return readdirSync(base).some(d => {
      try {
        return readFileSync(join(base, d, 'vendor'), 'utf8').trim() === '0x10de' && readFileSync(join(base, d, 'class'), 'utf8').trim().startsWith('0x03');
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

function secureBoot(): boolean | null {
  const dir = '/sys/firmware/efi/efivars';
  if (!existsSync('/sys/firmware/efi')) return null;
  try {
    const f = readdirSync(dir).find(n => n.startsWith('SecureBoot-'));
    if (!f) return false;
    const b = readFileSync(join(dir, f));
    return b[b.length - 1] === 1;
  } catch {
    return false;
  }
}

/** The file in an unpacked Node.js folder naming the tarball it came from (install.sh reads and writes the same). */
const NODE_MARK = '.tomlin-from';

/** Whether the Node.js in `dir` must be unpacked again: none there, or not from `tarball` (an older one, or cut short). */
function nodeStale(dir: string, tarball: string | undefined): boolean {
  if (!existsSync(join(dir, 'bin', 'node'))) return true;
  if (!tarball) return false;
  try {
    return readFileSync(join(dir, NODE_MARK), 'utf8').trim() !== tarball;
  } catch {
    return true;
  }
}

const isLink = (p: string) => {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Our mounts under the target, deepest first, from what Linux says is mounted (so nothing is left behind). */
function ourMounts(): string[] {
  const lines = readFileSync('/proc/mounts', 'utf8').split('\n');
  const dirs = lines.map(l => l.split(' ')[1]?.replace(/\\040/g, ' ')).filter((d): d is string => !!d && (d === TARGET || d.startsWith(`${TARGET}/`)));
  return dirs.sort((a, b) => b.length - a.length);
}

function unmountAll(): boolean {
  run('sync', []);
  for (let round = 0; round < 3 && ourMounts().length; round++) for (const d of ourMounts()) run('umount', [d]);
  for (const d of ourMounts()) run('umount', ['-l', d]);
  return ourMounts().length === 0;
}

async function install(s: Seen, all: Dev[]): Promise<boolean> {
  mkdirSync(TARGET, { recursive: true });
  try {
    if (!run('mount', ['-t', 'ext4', s.dev.path, TARGET]).ok) {
      say(`${s.dev.path} could not be opened to write to. Nothing was changed.`);
      return false;
    }
    const facts = readRoot(TARGET);
    if (facts.os?.ID !== 'debian') {
      say('That drive no longer reads as a Debian. Nothing was changed.');
      return false;
    }
    for (const l of extraMounts(facts.fstab)) {
      const d = findSpec(l.spec, all);
      if (!d) {
        say(`This Debian keeps ${l.dir} on a partition of its own (${l.spec}) that the stick cannot find. Nothing was changed.`);
        return false;
      }
      if (!run('mount', [...(l.type && l.type !== 'auto' ? ['-t', l.type] : []), d.path, join(TARGET, l.dir)]).ok) {
        say(`${l.dir} (${d.path}) could not be opened. Nothing was changed.`);
        return false;
      }
    }
    const opt = freeAt(join(TARGET, 'opt'));
    if (opt !== undefined && opt < MIN_FREE) {
      say(`Only ${gb(opt)} free where TOMLIN goes (/opt): it needs about ${gb(MIN_FREE)}. Nothing was changed.`);
      return false;
    }
    // What the installer inside needs of Linux: devices, processes and the kernel's view, and an empty /run of its own
    // (the stick's /run is not shown to it).
    for (const [args, dir] of [
      [['--bind', '/dev'], 'dev'],
      [['--bind', '/dev/pts'], 'dev/pts'],
      [['-t', 'proc', 'proc'], 'proc'],
      [['-t', 'sysfs', 'sysfs'], 'sys'],
      [['-t', 'tmpfs', 'tmpfs'], 'run'],
    ] as const) {
      if (!run('mount', [...args, join(TARGET, dir)]).ok) {
        say(`Could not prepare ${dir} for the install. Nothing was changed.`);
        return false;
      }
    }
    // The stick, read-only, where the installer finds it (its own folder's parent: /mnt/tomlin-stick/tomlin).
    mkdirSync(join(TARGET, 'mnt', 'tomlin-stick'), { recursive: true });
    if (!run('mount', ['--bind', STICK, join(TARGET, 'mnt', 'tomlin-stick')]).ok) {
      say('Could not show the stick to the installer. Nothing was changed.');
      return false;
    }
    run('mount', ['-o', 'remount,bind,ro', join(TARGET, 'mnt', 'tomlin-stick')]);

    // Node.js unpacked onto the drive with the stick's own tar and xz first: a small Debian may have no xz, and inside
    // the chroot there is no network to fetch it (the installer then uses this copy as it is). Unpacked again when the
    // one there came from another tarball (an older Node), or was never finished (no mark): a re-run starts over.
    const nodeDir = join(TARGET, 'opt', 'tomlin-medium', 'node');
    const tarball = readdirSync(join(STICK, 'tomlin', 'downloads')).find(f => /^node-v.*-linux-x64\.tar\.xz$/.test(f));
    if (nodeStale(nodeDir, tarball)) {
      rmSync(nodeDir, { recursive: true, force: true });
      mkdirSync(nodeDir, { recursive: true });
      if (!tarball || !run('tar', ['--strip-components=1', '-xJf', join(STICK, 'tomlin', 'downloads', tarball), '-C', nodeDir]).ok) {
        say('Node.js could not be unpacked from the stick onto the drive. On the admin PC, mint the stick again.');
        return false;
      }
      writeFileSync(join(nodeDir, NODE_MARK), `${tarball}\n`);
    }

    say('');
    say(`Installing TOMLIN onto ${s.dev.path} (a few minutes)...`);
    const r = spawnSync('chroot', [TARGET, '/usr/bin/env', '-i', 'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'HOME=/root', 'LANG=C.UTF-8', 'TOMLIN_INSTALL_CHROOT=1', '/bin/sh', '/mnt/tomlin-stick/tomlin/stick/install.sh'], { stdio: 'inherit' });
    log(`install.sh in chroot -> ${r.status}`);
    if (r.status !== 0) {
      say('');
      say('The installer stopped (its words are above). What it copied stays on the drive; running this entry again starts over and keeps this PC\'s identity.');
      return false;
    }

    // Checked: everything the next boot needs is there, and Node.js runs on that Debian.
    const need: Array<[string, boolean]> = [
      ['the service', existsSync(join(TARGET, 'etc/systemd/system/tomlin-node-installed.service'))],
      ['the service enabled for the next boot', isLink(join(TARGET, 'etc/systemd/system/multi-user.target.wants/tomlin-node-installed.service'))],
      ['this PC\'s node identity', existsSync(join(TARGET, 'var/lib/tomlin-node/tomlin-node.json'))],
      ['the start script', existsSync(join(TARGET, 'opt/tomlin-medium/stick/start.sh'))],
      ['TOMLIN itself', existsSync(join(TARGET, 'opt/tomlin-medium/app/src/server.ts'))],
      ['the plain user tomlin-node', /^tomlin-node:/m.test(readFileSync(join(TARGET, 'etc/passwd'), 'utf8'))],
      ['Node.js running on that Debian', run('chroot', [TARGET, '/opt/tomlin-medium/node/bin/node', '-e', 'process.exit(0)']).ok],
    ];
    const missing = need.filter(([, ok]) => !ok).map(([what]) => what);
    if (missing.length) {
      say(`The install did not finish: missing ${missing.join(', ')}. Running this entry again starts over and keeps this PC's identity.`);
      return false;
    }
    say('Checked: TOMLIN, its service (enabled for the next boot), this PC\'s identity and its user are in place.');
    return true;
  } finally {
    try {
      // The install's log goes onto the drive too, for whoever looks after it.
      if (existsSync(join(TARGET, 'var/log'))) appendFileSync(join(TARGET, 'var/log/tomlin-install.log'), readFileSync(LOG, 'utf8'));
    } catch {}
    const clean = unmountAll();
    try {
      rmdirSync(join(TARGET, 'mnt', 'tomlin-stick'));
    } catch {}
    say(clean ? `${s.dev.path} is unmounted.` : `${s.dev.path} could not be unmounted cleanly: turn the PC off with its power button only after the screen says so below.`);
  }
}

async function main(): Promise<number> {
  if (process.getuid?.() !== 0) {
    say('This runs as root, from the stick\'s "Install TOMLIN onto this PC\'s Debian" boot entry.');
    return 1;
  }
  say('Install TOMLIN onto this PC\'s Debian');
  say('');
  say('This adds TOMLIN to a Debian 12 or 13 that is already installed on this PC, so the PC starts as a TOMLIN node');
  say('from its own drive, with no stick. It never formats, and changes nothing until you pick one. To put TOMLIN on an');
  say('empty drive instead, use Install onto a drive in that PC\'s window on your main PC, which wipes the drive you pick.');
  say('It writes only /opt/tomlin-medium, /var/lib/tomlin-node, a user named tomlin-node and its service.');
  say('No Debian on this PC yet? Turn it off now: install Debian from a plain Debian USB first (that can wipe the drive');
  say('it goes on, so back up first), then boot this entry again.');
  say('');
  if ((await ask('Type INSTALL and press Enter to look at this PC\'s drives (anything else stops): ')) !== 'INSTALL') {
    say('Stopped. Nothing was changed.');
    return 1;
  }
  say('');
  say('Looking at the drives (read-only)...');
  const all = devices();
  const seen = scan(all);
  const ok = seen.filter(s => s.ok);
  say('');
  let n = 0;
  for (const s of seen) say(listLine(s.ok ? ++n : null, s));
  say('');
  if (!ok.length) {
    say(noneWhy(seen));
    return 1;
  }
  const pick = await ask(ok.length === 1 ? 'Type 1 and press Enter to install onto it (anything else stops): ' : `Type the number of the drive to install onto, 1 to ${ok.length} (anything else stops): `);
  const chosen = ok[Number(pick) - 1];
  if (!/^\d+$/.test(pick) || !chosen) {
    say('Stopped. Nothing was changed.');
    return 1;
  }
  if ((await ask(`TOMLIN goes onto ${chosen.dev.path} (${chosen.version}${chosen.name ? `, named ${chosen.name}` : ''}). Type yes to go on: `)).toLowerCase() !== 'yes') {
    say('Stopped. Nothing was changed.');
    return 1;
  }
  const done = await install(chosen, all);
  if (!done) return 1;
  say('');
  for (const l of afterWords({ nvidia: nvidiaCard(), secureBoot: secureBoot() })) say(l);
  return 0;
}

let code = 1;
try {
  code = await main();
} catch (e) {
  say(`Stopped by a fault: ${(e as Error).message}. See ${LOG}.`);
  unmountAll();
} finally {
  rl.close();
}
process.exit(code);
