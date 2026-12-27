// The program (TOMLIN.exe; Smart Manager.exe in an install made before the TOMLIN name) is built on the PC by the
// installer, once. An update pushed from a linked PC brings a new tools/tray.cs but never a new program, so a fix to the program would need the installer run by hand on every PC.
// Instead an installed copy, once it is running, builds the program again when tools/tray.cs is not the one it was
// built from (tray.sha256 in the install folder says which). Windows lets a running program be renamed but not
// replaced: the running one becomes "TOMLIN.old.exe" and the new one takes its name, used from the next start
// (the next sign-in, or Quit and start it again). Plain functions, tested in test/trayfresh.test.ts.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CURRENT, cscArgs, exeIn, mayFollow, places, sideExe } from './installer.ts';
import { notSaved } from './log.ts';

/** Beside the program: the SHA-256 of the tools/tray.cs it was built from. */
export const STAMP = 'tray.sha256';
/** The program renamed while it runs, so a new one can take its name ("TOMLIN.old.exe"). */
export const oldExe = (exe: string): string => sideExe(exe, 'old');

/** The SHA-256 of a copy's tools/tray.cs, the same with either line ending. */
export async function traySum(appRoot: string): Promise<string> {
  const text = (await readFile(join(appRoot, 'tools', 'tray.cs'), 'utf8')).replace(/\r\n/g, '\n');
  return createHash('sha256').update(text).digest('hex');
}

/** True when something is at `path` (asked without holding up the rest of TOMLIN). */
const there = (path: string) => access(path).then(() => true, () => false);

export type Build = (o: { out: string; source: string; icon: string }) => Promise<void>;

/** The C# compiler that comes with Windows, as the installer runs it. */
export const cscBuild = (csc: string[] = places().csc): Build => async o => {
  let exe: string | undefined;
  for (const c of csc) if (await there(c)) {
    exe = c;
    break;
  }
  if (!exe) throw new Error('the C# compiler that comes with Windows (.NET Framework 4) is not on this PC');
  await promisify(execFile)(exe, cscArgs(o), { windowsHide: true, maxBuffer: 1 << 20 }).catch(e => {
    throw new Error(String((e as { stdout?: string }).stdout || (e as Error).message).trim().slice(0, 400));
  });
};

/**
 * An installed copy's program, made the one its tools/tray.cs describes. 'not-installed': this copy is not in an
 * install folder (an unzipped copy, the source tree); 'same': nothing to do; 'built': the new program is in place.
 */
/** A rename that tries again for a few seconds while a virus scanner holds a freshly built program. */
export async function renameSoon(from: string, to: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await rename(from, to);
    } catch (e) {
      if (i >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise(r => setTimeout(r, 300 * i));
    }
  }
}

export async function refreshTray(appRoot: string, build: Build = cscBuild()): Promise<'not-installed' | 'same' | 'built'> {
  const dir = dirname(resolve(appRoot));
  const exe = exeIn(dir);
  const old = oldExe(exe);
  if (!(await there(exe)) || !(await there(join(dir, CURRENT))) || !(await there(join(appRoot, 'tools', 'tray.cs')))) return 'not-installed';
  // Only the copy current.txt names builds it: an older copy kept beside it (for going back) never puts its own back.
  const named = (await readFile(join(dir, CURRENT), 'utf8').catch(() => '')).trim();
  if (named && resolve(dir, named).toLowerCase() !== resolve(appRoot).toLowerCase()) return 'same';
  // The one renamed last time is not running any more once the PC (or TOMLIN) has started again.
  await rm(old, { force: true }).catch(() => undefined);
  const sum = await traySum(appRoot);
  if ((await readFile(join(dir, STAMP), 'utf8').catch(() => '')).trim() === sum) return 'same';
  const fresh = sideExe(exe, 'new');
  const icon = (await there(join(dir, 'icon.ico'))) ? join(dir, 'icon.ico') : join(appRoot, 'public', 'icon.ico');
  await rm(fresh, { force: true });
  await build({ out: fresh, source: join(appRoot, 'tools', 'tray.cs'), icon });
  if (await there(old)) {
    // The one renamed last time is still running (nothing has started again since): try again at the next start.
    await rm(fresh, { force: true });
    throw new Error(`${basename(old)} is still in use; the program is built again at the next start`);
  }
  await renameSoon(exe, old);
  try {
    await renameSoon(fresh, exe);
  } catch (error) {
    await rename(old, exe).catch(notSaved('tray', exe));
    throw error;
  }
  await writeFile(join(dir, STAMP), sum);
  return 'built';
}

/** Runs reg.exe with these words: what it printed, or a throw when it failed (a key or value that is not there). */
export type Reg = (args: string[]) => Promise<string>;
const regExe: Reg = async args => (await promisify(execFile)('reg', args, { windowsHide: true })).stdout;

/**
 * The entry in Settings > Apps made to say the version that runs. An update made inside the app (Check git, Check zip,
 * or one sent from a linked PC) brings a new copy but never runs setup, so the entry kept the version first installed
 * (2.0.81 after an update to 2.0.99). Only the copy current.txt names in the install folder changes it, only its
 * version, and only when the entry is there: a missing entry is for Repair to make. Never touches another install.
 */
export async function followAppsEntry(appRoot: string, version: string, env: NodeJS.ProcessEnv = process.env, reg: Reg = regExe): Promise<'none' | 'same' | 'set'> {
  const p = places(env);
  const dir = dirname(resolve(appRoot));
  if (!p.uninstallKey || resolve(p.root).toLowerCase() !== dir.toLowerCase() || !mayFollow(appRoot, p.root, env)) return 'none';
  const named = (await readFile(join(dir, CURRENT), 'utf8').catch(() => '')).trim();
  if (!named || resolve(dir, named).toLowerCase() !== resolve(appRoot).toLowerCase()) return 'none';
  let said: string;
  try {
    said = await reg(['query', p.uninstallKey, '/v', 'DisplayVersion']);
  } catch {
    return 'none';
  }
  if ((/DisplayVersion\s+REG_SZ\s+(\S*)/i.exec(said)?.[1] ?? '') === version) return 'same';
  await reg(['add', p.uninstallKey, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f']);
  return 'set';
}
