// The node's side of the network clock (src/clocksync.ts, K1-K4): what the admin PC's hello says of the gap between the
// two clocks (this PC's window and log), the switch "clock outdate sync [auto]" in its hello, the door that sets this
// PC's clock to the admin PC's time, and, on Windows, the one-time setup of the task that may set it.
import { execFile } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as clock from '../clocksync.ts';

/** Where the start script (tools/usbnode/start.sh) writes TOMLIN's polkit rules on Debian. */
export const POLKIT_RULE_FILE = '/etc/polkit-1/rules.d/50-tomlin-node.rules';
/** How long whether this PC can set its clock is taken as known (it is looked at again after a setup, and before a set). */
const CAN_MS = 10 * 60_000;
/** What a hello showed of the gap is shown for this long after it (the admin PC says hello about once a minute). */
const SEEN_MS = 15 * 60_000;
/** The same warning is written to the log again no sooner than this. */
const WARN_AGAIN_MS = 6 * 3600_000;

export interface ClockNodeDeps {
  mode: () => clock.ClockMode;
  pcName: () => string;
  /** The file the Windows task reads the time from (in TOMLIN's data folder). */
  askFile: () => string;
  /** A line in this PC's log, a warning or not. */
  warn: (line: string) => void;
  info: (line: string) => void;
  /** Started from a Bootable USB stick: it takes the admin PC's time zone (L5). */
  stick?: () => boolean;
  /** This TOMLIN's time zone now, and how it is changed (process.env.TZ: Node.js reads it again at once). */
  zoneNow?: () => string;
  setZone?: (zone: string) => void;
}

type Ran = { code: number; out: string; err: string };
const run = (file: string, args: string[], ms: number): Promise<Ran> => new Promise(done => {
  execFile(file, args, { timeout: ms, windowsHide: true }, (e, out, err) => done({ code: e ? (typeof (e as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number((e as { code?: unknown }).code) : 1) : 0, out: String(out ?? ''), err: String(err ?? '') || (e ? e.message : '') }));
});
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const systemRoot = () => process.env.SystemRoot || 'C:\\Windows';
const powershell = () => join(systemRoot(), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

export function clockNode(dp: ClockNodeDeps) {
  const zoneNow = dp.zoneNow ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone || '');
  const setZone = dp.setZone ?? ((zone: string) => { process.env.TZ = zone; });
  const os: clock.ClockHello['os'] = process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'other';
  let canNow = false;
  let canAt = 0;
  let checking: Promise<boolean> | null = null;
  /** Debian: the start script's polkit rule names timedated's set-time. Windows: TOMLIN's task, made for this data folder. */
  const check = async (): Promise<boolean> => {
    if (os === 'linux') return readFile(POLKIT_RULE_FILE, 'utf8').then(t => t.includes(clock.POLKIT_CLOCK_ACTION), () => false);
    if (os === 'windows') {
      const r = await run(powershell(), clock.winTaskQueryArgs(), 20_000);
      return r.code === 0 && clock.winTaskIsOurs(r.out, dp.askFile());
    }
    return false;
  };
  const can = (fresh = false): Promise<boolean> => {
    if (!fresh && canAt && Date.now() - canAt < CAN_MS) return Promise.resolve(canNow);
    checking ??= check().catch(() => false).then(v => {
      canNow = v;
      canAt = Date.now();
      return v;
    }).finally(() => { checking = null; });
    return checking;
  };
  /** As last looked, never waited for (a hello has 3 s); looked at again in the background when it is old. */
  const canSoon = (): boolean => {
    if (!canAt || Date.now() - canAt > CAN_MS) void can();
    return canNow;
  };

  // What the admin PC's last hello showed: this PC's time less its own, and who said it.
  let seen: { gap: number; at: number; by: string } | null = null;
  let warned = '';
  let warnedAt = 0;
  /** A host's hello carries its time (`now`): the gap is learned from it, and said in the log when it is over the line. */
  const saw = (hostNow: unknown, by: string, hostZone?: unknown): void => {
    // A stick has no time zone of its own (its Debian is on UTC): it takes the one of the admin PC it is plugged into,
    // so its jobs and log read the same times as that PC's (L5). TOMLIN's own clock only: the PC's is never changed.
    const zone = clock.cleanZone(hostZone);
    if (zone && dp.stick?.() && dp.mode() !== 'warn' && zone !== zoneNow()) {
      const was = zoneNow();
      setZone(zone);
      dp.info(`This stick's time zone is ${zone} now (it was ${was || 'not set'}), as on "${by}".`);
    }
    const t = Number(hostNow);
    if (!Number.isSafeInteger(t) || t < clock.SET_TIME_MIN || t >= clock.SET_TIME_MAX) return;
    const gap = Date.now() - t;
    seen = { gap, at: Date.now(), by };
    const words = clock.clockWarningHere(gap);
    if (words) {
      // Said again when its size in words changes, or after some hours: never once a minute.
      const key = clock.gapWords(gap, '');
      if (key !== warned || Date.now() - warnedAt > WARN_AGAIN_MS) {
        dp.warn(`${words} (as "${by}" sees it; "${clock.CLOCK_LABEL}" is ${clock.CLOCK_MODES.find(m => m.id === dp.mode())?.label} here.)`);
        warned = key;
        warnedAt = Date.now();
      }
    } else if (warned) {
      dp.info(`This PC's clock is within ${clock.CLOCK_GAP_MS / 60_000} minutes of "${by}"'s again.`);
      warned = '';
    }
  };

  const set = async (at: () => number): Promise<string | null> => {
    if (os === 'linux') {
      const r = await run('timedatectl', clock.linuxSetTimeArgs(at()), 15_000);
      return r.code === 0 ? null : `timedatectl refused it (${r.err.trim().slice(0, 300) || `code ${r.code}`})`;
    }
    if (os === 'windows') {
      const file = dp.askFile();
      try {
        await writeFile(file, new Date(at()).toISOString());
        const r = await run(join(systemRoot(), 'System32', 'schtasks.exe'), clock.winTaskRunArgs(), 15_000);
        if (r.code !== 0) return `Windows did not start TOMLIN's clock task (${(r.err || r.out).trim().slice(0, 300) || `code ${r.code}`}). Press "Set up clock sync" on This PC again.`;
        // The task sets the clock within a few seconds: watched for 15.
        for (let i = 0; i < 30; i++) {
          await sleep(500);
          if (Math.abs(Date.now() - at()) < 30_000) return null;
        }
        return 'TOMLIN\'s clock task ran, but the clock did not change (see Task Scheduler, TOMLIN, Set clock, Last Run Result).';
      } finally {
        await rm(file, { force: true }).catch(() => undefined);
      }
    }
    return 'TOMLIN cannot set the clock on this system.';
  };

  const side = clock.clockSide({ os, mode: dp.mode, pcName: dp.pcName, can: () => can(true), set, said: dp.info });
  /** The door: after a set, the gap shown here is cleared until the next hello. */
  const door = async (body: Record<string, unknown>, who: { name: string }) => {
    const a = await side(body, who);
    if (a.json.set === true) {
      seen = null;
      warned = '';
    }
    return a;
  };

  let setupSaid = '';
  /** Windows: the one-time setup, with one Windows prompt (src/clocksync.ts winSetupScript). Never run by itself. */
  const setup = async (): Promise<{ said: string } | { error: string }> => {
    if (os !== 'windows') return { error: 'Only a Windows PC needs this setup: on Debian, the start script lets TOMLIN set the clock.' };
    const who = await run(join(systemRoot(), 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], 15_000);
    const sid = clock.sidOf(who.out);
    if (!sid) return { error: 'Could not read this Windows account, so clock sync was not set up.' };
    const ps = powershell();
    const r = await run(ps, clock.winElevateArgs(clock.winSetupScript(dp.askFile(), sid, ps), ps), 10 * 60_000);
    const ok = await can(true);
    if (ok) {
      setupSaid = 'Clock sync is set up: the admin PC can set this PC\'s clock when it is more than 2 minutes out.';
      dp.info(`${setupSaid} (Task Scheduler: TOMLIN, Set clock.)`);
      return { said: setupSaid };
    }
    return { error: r.code === 0 ? 'The setup ran, but TOMLIN\'s clock task is not there. Try again.' : 'Clock sync was not set up: the Windows prompt was answered No or closed, or the setup failed.' };
  };

  return {
    os,
    saw,
    door,
    setup,
    can,
    hello: (): clock.ClockHello => ({ mode: dp.mode(), can: canSoon(), os }),
    /** For this PC's window (Network, This PC). */
    view: () => {
      const s = seen && Date.now() - seen.at < SEEN_MS ? seen : null;
      return { mode: dp.mode(), label: clock.CLOCK_LABEL, modes: clock.CLOCK_MODES, os, can: canSoon(), warning: s ? clock.clockWarningHere(s.gap) : null, by: s?.by ?? null, setupSaid };
    },
  };
}
export type ClockNode = ReturnType<typeof clockNode>;
