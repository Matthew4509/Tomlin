// The Windows settings a node that runs on its own needs (This PC, "Windows settings for a node"): read here, never
// changed. The page shows each step with its PowerShell lines in a box with Copy; Check asks this for which are done.
// Read: sleep and hibernate timeouts on mains power (powercfg's two last hex values are the AC and DC index, in every
// Windows language), the hibernation file, automatic sign-in, and the "finish setting up your device" reminders.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface NodeWinFacts {
  /** Minutes before sleep on mains power (0: never); null when not read. */
  sleepAc: number | null;
  /** Minutes before hibernate on mains power (0: never); null when not read. */
  hibernateAc: number | null;
  /** Hibernation (the hidden file) on; null when not read. */
  hibernation: boolean | null;
  autoSignIn: boolean | null;
  /** The "finish setting up your device" reminders off. */
  remindersOff: boolean | null;
}

export interface NodeWinStep {
  id: 'awake' | 'signin' | 'reminders';
  ok: boolean | null;
  said: string;
}

/** The AC index from `powercfg /query` text: the second-last hex value (the last is DC), as whole minutes. */
export function acMinutes(text: string): number | null {
  const hex = [...String(text).matchAll(/0x([0-9a-f]{8})/gi)].map(m => parseInt(m[1], 16));
  if (hex.length < 2) return null;
  return Math.round(hex[hex.length - 2] / 60);
}

/** Each step, done or not, in words: from what was read. */
export function judge(f: NodeWinFacts): NodeWinStep[] {
  const awakeKnown = f.sleepAc !== null && f.hibernation !== null;
  const awake = awakeKnown && f.sleepAc === 0 && (f.hibernation === false || f.hibernateAc === 0);
  const awakeSaid = !awakeKnown ? 'Could not read the power settings.'
    : awake ? `Never sleeps on mains power${f.hibernation ? '' : ', hibernation off'}.`
    : [f.sleepAc ? `Sleeps after ${f.sleepAc} min` : '', f.hibernation ? 'hibernation is on' : ''].filter(Boolean).join(', ') + '.';
  return [
    { id: 'awake', ok: awakeKnown ? awake : null, said: awakeSaid.charAt(0).toUpperCase() + awakeSaid.slice(1) },
    { id: 'signin', ok: f.autoSignIn, said: f.autoSignIn === null ? 'Could not read the sign-in setting.' : f.autoSignIn ? 'Signs in by itself after a restart.' : 'Waits at the sign-in screen after a restart.' },
    { id: 'reminders', ok: f.remindersOff, said: f.remindersOff === null ? 'Could not read the reminder setting.' : f.remindersOff ? 'Setup reminders are off.' : 'Setup reminders are on.' },
  ];
}

/** Reads the settings (about a second; null off Windows). */
export async function read(): Promise<NodeWinFacts | null> {
  if (process.platform !== 'win32') return null;
  const ps = [
    `$s = (powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE) -join ' '`,
    `$h = (powercfg /query SCHEME_CURRENT SUB_SLEEP HIBERNATEIDLE) -join ' '`,
    `$p = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -ErrorAction SilentlyContinue`,
    `$w = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon' -ErrorAction SilentlyContinue`,
    `$e = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\UserProfileEngagement' -ErrorAction SilentlyContinue`,
    `[pscustomobject]@{ sleep = $s; hib = $h; hibernation = $p.HibernateEnabled; auto = [string]$w.AutoAdminLogon; scoobe = $e.ScoobeSystemSettingEnabled } | ConvertTo-Json -Compress`,
  ].join('; ');
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30_000 });
    return factsFrom(JSON.parse(stdout.trim()) as Record<string, unknown>);
  } catch {
    return { sleepAc: null, hibernateAc: null, hibernation: null, autoSignIn: null, remindersOff: null };
  }
}

/** What the PowerShell above answered, as facts (tested on its own). */
export function factsFrom(j: Record<string, unknown>): NodeWinFacts {
  const hib = j.hibernation;
  return {
    sleepAc: acMinutes(String(j.sleep ?? '')),
    hibernateAc: acMinutes(String(j.hib ?? '')),
    // No value at all: Windows' default, which is on.
    hibernation: hib === null || hib === undefined ? true : Number(hib) !== 0,
    autoSignIn: String(j.auto ?? '') === '1',
    remindersOff: j.scoobe !== null && j.scoobe !== undefined && Number(j.scoobe) === 0,
  };
}
