// Starting a program that may start programs of its own, and ending it with everything it started. On Windows the
// tree is ended with taskkill /T /F; elsewhere the program is started as the head of its own process group and the
// whole group is ended, since killing the head alone leaves its children running (a test runner's server holding its
// port). A group started this way does not end with TOMLIN by itself, so it is ended as TOMLIN exits.
// Tested in test/proc.test.ts.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { onExit } from './exithook.ts';

/** What killTree uses, so the tests can stand in for the PC (another platform, a kill that fails). */
export interface TreeDeps {
  platform?: NodeJS.Platform;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  spawn?: typeof spawn;
  spawnSync?: typeof spawnSync;
}

type Tree = Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>;

/**
 * Ends `child` and everything it started. `wait`: block until taskkill has run (as TOMLIN exits). Never throws: a
 * taskkill that cannot be started, or a group already gone, is passed over.
 */
export function killTree(child: Tree, opts: { wait?: boolean } & TreeDeps = {}): void {
  const pid = child.pid;
  if (!pid) return;
  const ended = () => child.exitCode !== null || child.signalCode !== null;
  try {
    if ((opts.platform ?? process.platform) === 'win32') {
      // taskkill finds the tree through the program's own process: once it has gone, its children cannot be found
      // (and its number may already belong to another program).
      if (ended()) return;
      const a = ['/pid', String(pid), '/T', '/F'];
      if (opts.wait) (opts.spawnSync ?? spawnSync)('taskkill', a, { windowsHide: true, stdio: 'ignore', timeout: 5000 });
      else (opts.spawn ?? spawn)('taskkill', a, { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    } else {
      // The group outlives its head, so it is ended even when the head has gone. One not started as a group (no such
      // group) falls back to the program alone.
      try { (opts.kill ?? process.kill)(-pid, 'SIGKILL'); } catch { if (!ended()) child.kill('SIGKILL'); }
    }
  } catch {
    // Already gone.
  }
}

/**
 * spawn() with no window, and elsewhere than Windows as the head of its own process group (detached), so killTree can
 * end everything it starts. Such a group is ended as TOMLIN exits, until the program has closed.
 */
export function spawnTree(exe: string, args: readonly string[], opts: SpawnOptions = {}): ChildProcess {
  const group = process.platform !== 'win32';
  const child = spawn(exe, args, { windowsHide: true, ...opts, detached: group });
  if (group) {
    const off = onExit(() => killTree(child, { wait: true }));
    child.once('close', off);
    child.once('error', off);
  }
  return child;
}
