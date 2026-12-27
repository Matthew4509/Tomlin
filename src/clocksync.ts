// The network clock (K1-K4, 16 Dec 2026). A linked PC (a node) whose clock is more than CLOCK_GAP_MS from the admin PC's
// says so on its card, in its own window and in its log (K1). Its owner's switch "clock outdate sync [auto]" (K2: Auto,
// Ask first, Only warn; Auto unless changed) lets the admin PC set that clock to its own time over the existing link, at
// CLOCK_DOOR (a host's door only, never a guest's or a peer's). How the node sets it: on Debian (a Bootable USB stick or
// installed Debian) with "timedatectl set-time", which a polkit rule from the start script lets TOMLIN's service run and
// nothing else (K3, tools/usbnode/start.sh); on Windows through a small elevated task made once with one Windows prompt,
// which can only set the clock to a time TOMLIN writes in a file, checked strictly there (K4). A PC without either only
// warns. Plain parts, tested in test/clocksync.test.ts; the node's side is src/jobrun/clocknode.ts, the admin PC's
// src/jobrun/clockhost.ts.

/** The node's door: the admin PC's time, to set this PC's clock to. */
export const CLOCK_DOOR = '/worker/clock-set';
/** Gap between the two clocks above which a node warns, and is set (decision 1 of the reliability bundle). */
export const CLOCK_GAP_MS = 2 * 60_000;
/** The switch's name, as its owner wrote it. */
export const CLOCK_LABEL = 'clock outdate sync [auto]';

export type ClockMode = 'auto' | 'ask' | 'warn';
/** The switch's three choices, Auto first (the default). */
export const CLOCK_MODES: readonly { id: ClockMode; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'ask', label: 'Ask first' },
  { id: 'warn', label: 'Only warn' },
];
/** The switch as kept: Auto unless Ask first or Only warn was chosen. */
export const cleanClockMode = (v: unknown): ClockMode => (v === 'ask' || v === 'warn' ? v : 'auto');

/** Whether a gap (ms) is over the line. */
export const clockOff = (gapMs: number): boolean => Number.isFinite(gapMs) && Math.abs(gapMs) > CLOCK_GAP_MS;

const UNITS: readonly [string, number][] = [
  ['year', 365.25 * 86_400_000],
  ['month', 30.44 * 86_400_000],
  ['week', 7 * 86_400_000],
  ['day', 86_400_000],
  ['hour', 3_600_000],
  ['minute', 60_000],
];

/** How large a gap is, in its largest whole unit: "3 years", "1 hour", "5 minutes"; under a minute "less than a minute". */
export function gapSize(gapMs: number): string {
  const a = Math.abs(gapMs);
  for (const [name, ms] of UNITS) {
    const n = Math.floor(a / ms);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'}`;
  }
  return 'less than a minute';
}

/**
 * A node's clock against another's, in words. `gapMs` is the node's time less the other's (negative: behind). `than` is
 * whose: "the admin PC" gives "3 years behind the admin PC" or "5 minutes ahead of the admin PC".
 */
export const gapWords = (gapMs: number, than: string): string => `${gapSize(gapMs)} ${gapMs < 0 ? 'behind' : 'ahead of'} ${than}`;

/** What the node says of its own clock (its window and its log), or null when it is within the gap. */
export function clockWarningHere(gapMs: number): string | null {
  if (!clockOff(gapMs)) return null;
  return `This PC's clock is ${gapWords(gapMs, 'the admin PC')}: secure downloads (models, TOMLIN updates) fail until it is set, and times in its log read wrong.`;
}

/** What the admin PC says of a linked PC's clock (its card), or null when it is within the gap. */
export function clockWarningThere(name: string, gapMs: number): string | null {
  if (!clockOff(gapMs)) return null;
  return `"${name}"'s clock is ${gapWords(gapMs, 'this PC')}: secure downloads there (models, TOMLIN updates) fail until it is set.`;
}

/** What a node says of its switch in its hello (a host's only): the choice, and whether it can set its clock at all. */
export interface ClockHello {
  mode: ClockMode;
  can: boolean;
  /** 'linux' or 'windows': what to do to let it set its clock, when it cannot. */
  os: 'linux' | 'windows' | 'other';
}
/** A hello's clock part as read on the admin PC; null from an older TOMLIN or a guest link. */
export function cleanClockHello(v: unknown): ClockHello | null {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  return { mode: cleanClockMode(x.mode), can: x.can === true, os: x.os === 'linux' || x.os === 'windows' ? x.os : 'other' };
}

/** The last time the admin PC set (or tried to set) a node's clock by itself, by the node's id. */
export interface ClockTry { at: number; ok: boolean; said: string }
export const clockTries = new Map<string, ClockTry>();
/** A node whose clock could not be set is tried again no sooner than this. */
export const CLOCK_RETRY_MS = 30 * 60_000;

/** What a linked PC's card shows of its clock: null when it is within the gap. */
export interface ClockCard {
  /** The warning (K1). */
  words: string;
  /** What happens next, in words (the switch, or how to let TOMLIN set it). */
  next: string;
  /** Ask first and able: the card offers its button. */
  button: boolean;
}
export function clockCard(name: string, gapMs: number, hc: ClockHello | null, last?: ClockTry | null): ClockCard | null {
  const words = clockWarningThere(name, gapMs);
  if (!words) return null;
  if (!hc) return { words, next: `Its TOMLIN cannot be set from here: update it there, or set its clock by hand.`, button: false };
  if (hc.mode === 'warn') return { words, next: `Its owner chose Only warn for "${CLOCK_LABEL}": set its clock there.`, button: false };
  if (!hc.can) {
    const how = hc.os === 'windows'
      ? `on that PC, press "Set up clock sync" (Network, This PC; one Windows prompt), or set its clock by hand`
      : hc.os === 'linux'
        ? 'mint its stick again (or install TOMLIN again on its Debian) so TOMLIN may set it, or set its clock by hand'
        : 'set its clock by hand';
    return { words, next: `TOMLIN is not let set its clock there yet: ${how}.`, button: false };
  }
  if (hc.mode === 'ask') return { words, next: `Its owner chose Ask first: set it to this PC's time with the button.${last && !last.ok ? ` Last try: ${last.said}` : ''}`, button: true };
  if (last && !last.ok) return { words, next: `It could not be set to this PC's time by itself: ${last.said}`, button: true };
  return { words, next: `It is set to this PC's time by itself ("${CLOCK_LABEL}" is on Auto there).`, button: false };
}

// ---- The time sent: checked strictly on the node, and again by the Windows task ----

/** Earliest and latest time a clock is set to: a time outside them is refused, whoever sent it. */
export const SET_TIME_MIN = Date.UTC(2025, 0, 1);
export const SET_TIME_MAX = Date.UTC(2100, 0, 1);
/**
 * The only form of time taken: ISO 8601 in UTC, to the second or the millisecond ("2026-12-16T09:30:00.000Z"). ASCII
 * digits only ([0-9], not \d: .NET's \d takes other scripts' digits too); the same pattern is checked by the Windows task.
 */
export const SET_TIME_PATTERN = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,3})?Z$';
const SET_TIME_RE = new RegExp(SET_TIME_PATTERN);

/** The time `v` names, in ms, when it is exactly that form, a real date and inside the range; else null. */
export function cleanSetTime(v: unknown): number | null {
  if (typeof v !== 'string' || v.length > 24 || !SET_TIME_RE.test(v)) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t < SET_TIME_MIN || t >= SET_TIME_MAX) return null;
  // A date that does not exist (30 February) is refused, not moved on to the next month.
  const back = new Date(t).toISOString();
  if (back.slice(0, 19) !== v.slice(0, 19)) return null;
  return t;
}

/**
 * "timedatectl set-time" with `t` in UTC (it reads a bare time as local): the arguments only, never a shell. Never asks
 * for a password on the PC's screen: polkit's rule says yes, or it is refused.
 */
export function linuxSetTimeArgs(t: number): string[] {
  const iso = new Date(t).toISOString();
  return ['--no-ask-password', 'set-time', `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`];
}

/**
 * A time zone name as an admin PC's hello sends it (L5): an IANA name this Node.js knows ("Asia/Tokyo", "UTC"),
 * letters, digits and _ + - in up to three parts; else null.
 */
export function cleanZone(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.length > 64 || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(v)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: v }).resolvedOptions().timeZone ? v : null;
  } catch {
    return null;
  }
}

/** The polkit rule the start script writes for K3: TOMLIN's service may set the time with timedated, and nothing else. */
export const POLKIT_CLOCK_ACTION = 'org.freedesktop.timedate1.set-time';

// ---- The node's door ----

export interface ClockSideDeps {
  mode: () => ClockMode;
  pcName: () => string;
  /** Whether this PC can set its clock (Debian's polkit rule, or the Windows task). */
  can: () => Promise<boolean>;
  /** Sets the clock to `at()` (the sent time moved on by the time since it came): null when done, else why not. */
  set: (at: () => number) => Promise<string | null>;
  /** A line in this PC's log. */
  said: (line: string) => void;
  /** Wall clock and a steady clock (for tests). */
  now?: () => number;
  steady?: () => number;
}

/** Why a node cannot set its clock, in words for the admin PC. */
export function cannotWords(name: string, os: ClockHello['os']): string {
  if (os === 'windows') return `"${name}" cannot set its clock yet: on that PC, press "Set up clock sync" (Network, This PC; one Windows prompt) once.`;
  if (os === 'linux') return `"${name}" cannot set its clock: its Debian has no rule letting TOMLIN set the time (mint the stick again, or install TOMLIN again).`;
  return `"${name}" cannot set its clock from TOMLIN.`;
}

/** The node's door: one request from a linked host. Never throws. */
export function clockSide(d: ClockSideDeps & { os: ClockHello['os'] }) {
  const now = d.now ?? Date.now;
  const steady = d.steady ?? (() => performance.now());
  let busy = false;
  return async (body: Record<string, unknown>, who: { name: string }): Promise<{ status: number; json: Record<string, unknown> }> => {
    const came = steady();
    const name = d.pcName();
    const t = cleanSetTime(body.time);
    if (t === null) return { status: 400, json: { error: `"${name}" refused that time: only a UTC time in ISO form, from 2025 to 2099, is taken.` } };
    const mode = d.mode();
    if (mode === 'warn') return { status: 403, json: { error: `"${name}" only warns about its clock: its owner chose Only warn for "${CLOCK_LABEL}".`, mode } };
    if (mode === 'ask' && body.asked !== true) return { status: 409, json: { error: `"${name}" asks first: its owner chose Ask first for "${CLOCK_LABEL}". Press the button on its card to set it.`, mode, ask: true } };
    const gap = now() - t;
    if (!clockOff(gap)) return { status: 200, json: { said: `"${name}"'s clock is already within ${CLOCK_GAP_MS / 60_000} minutes of that time: left as it is.`, set: false } };
    if (!(await d.can().catch(() => false))) return { status: 501, json: { error: cannotWords(name, d.os), cannot: true } };
    if (busy) return { status: 409, json: { error: `"${name}" is setting its clock now. Try again in a minute.` } };
    busy = true;
    try {
      const at = () => t + (steady() - came);
      const why = await d.set(at).catch(e => String((e as Error)?.message ?? e));
      if (why) {
        d.said(`"${who.name}" asked to set this PC's clock to its time (this clock was ${gapWords(gap, 'it')}), but it was not set: ${why}`);
        return { status: 500, json: { error: `"${name}" could not set its clock: ${why}` } };
      }
      const said = `This PC's clock was ${gapWords(gap, `"${who.name}"`)}: set to its time (${new Date(at()).toISOString().slice(0, 19).replace('T', ' ')} UTC).`;
      d.said(said);
      return { status: 200, json: { said: `"${name}"'s clock was ${gapWords(gap, 'this PC')}: it is set to this PC's time now.`, set: true, gap } };
    } finally {
      busy = false;
    }
  };
}

// ---- Windows (K4): the elevated task, made once with one Windows prompt ----

/** The task's folder and name in Task Scheduler. */
export const WIN_TASK_FOLDER = 'TOMLIN';
export const WIN_TASK_NAME = 'Set clock';
export const WIN_TASK = `\\${WIN_TASK_FOLDER}\\${WIN_TASK_NAME}`;
/** The file TOMLIN writes the time in, in its data folder; the task reads it, never writes or deletes anything. */
export const WIN_ASK_FILE = 'clock-ask.txt';
/** A time written longer ago than this is not used by the task (a stale file, or one left over). */
export const WIN_ASK_FRESH_S = 60;

/** The task's description: names the file it reads, so TOMLIN can tell its own task, made for this data folder, apart. */
export const winTaskDescription = (askFile: string): string => `TOMLIN: sets this PC's clock to the time TOMLIN writes in ${askFile}. Nothing else.`;

const psq = (s: string): string => `'${String(s).replace(/['‘’‚‛]/g, m => m + m)}'`;

/**
 * The script the task runs (as SYSTEM, started by TOMLIN, never by a timer): reads at most 64 bytes from the ask file,
 * takes only a time in SET_TIME_PATTERN's form, a real date from 2025 to 2099, written in the last WIN_ASK_FRESH_S
 * seconds; then sets the clock to it moved on by the time since it was written. It writes nothing and runs nothing else.
 */
export function winTaskScript(askFile: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $f = ${psq(askFile)}`,
    '  $i = Get-Item -LiteralPath $f -Force',
    '  if ($i.PSIsContainer -or $i.Length -gt 64 -or ($i.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 2 }',
    '  $age = ([DateTime]::UtcNow - $i.LastWriteTimeUtc).TotalSeconds',
    `  if ($age -lt -5 -or $age -gt ${WIN_ASK_FRESH_S}) { exit 3 }`,
    '  $t = ([IO.File]::ReadAllText($f)).Trim()',
    `  if ($t -cnotmatch ${psq(SET_TIME_PATTERN)}) { exit 4 }`,
    "  $forms = [string[]]@(\"yyyy-MM-dd'T'HH:mm:ss'Z'\", \"yyyy-MM-dd'T'HH:mm:ss.FFF'Z'\")",
    "  $d = [DateTime]::ParseExact($t, $forms, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AdjustToUniversal,AssumeUniversal')",
    '  if ($d.Year -lt 2025 -or $d.Year -gt 2099) { exit 5 }',
    '  $d = $d.AddSeconds([Math]::Max(0, $age))',
    '  Set-Date -Date $d.ToLocalTime() | Out-Null',
    '  exit 0',
    '} catch { exit 1 }',
  ].join('\n');
}

/** A script as PowerShell's -EncodedCommand takes it (UTF-16LE, base64): nothing in it is read by a shell. */
export const psEncode = (script: string): string => Buffer.from(script, 'utf16le').toString('base64');

/** A Windows account's SID, as whoami prints it; anything else is refused before it goes in a script. */
export const isSid = (v: unknown): v is string => typeof v === 'string' && /^S-1-5(-[0-9]{1,10}){1,14}$/.test(v);
/** The SID from "whoami /user /fo csv /nh" ("pc\name","S-1-5-21-..."), or null. */
export function sidOf(whoamiCsv: string): string | null {
  const m = /"(S-1-5(?:-[0-9]{1,10}){1,14})"\s*$/m.exec(String(whoamiCsv).trim());
  return m && isSid(m[1]) ? m[1] : null;
}

/** PowerShell's own path, so a powershell.exe in another folder on the PATH is never the one run. */
export const WIN_POWERSHELL = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;

/**
 * The one-time setup, run elevated (one Windows prompt): makes the task \TOMLIN\Set clock, run as SYSTEM, started only
 * on demand, its action winTaskScript encoded in its own arguments (no script file anyone could change). Its security
 * lets SYSTEM and Administrators change it, and the person who set it up (`userSid`) only read and run it.
 */
export function winSetupScript(askFile: string, userSid: string, powershell = WIN_POWERSHELL): string {
  if (!isSid(userSid)) throw new Error('not a Windows account id');
  const action = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${psEncode(winTaskScript(askFile))}`;
  const sddl = `D:P(A;;FA;;;SY)(A;;FA;;;BA)(A;;GRGX;;;${userSid})`;
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  $s = New-Object -ComObject Schedule.Service',
    '  $s.Connect()',
    "  $root = $s.GetFolder('\\')",
    `  try { $folder = $root.GetFolder(${psq(WIN_TASK_FOLDER)}) } catch { $folder = $root.CreateFolder(${psq(WIN_TASK_FOLDER)}) }`,
    '  $def = $s.NewTask(0)',
    `  $def.RegistrationInfo.Description = ${psq(winTaskDescription(askFile))}`,
    "  $def.RegistrationInfo.Author = 'TOMLIN'",
    '  $def.Settings.Enabled = $true',
    '  $def.Settings.AllowDemandStart = $true',
    '  $def.Settings.StartWhenAvailable = $false',
    '  $def.Settings.DisallowStartIfOnBatteries = $false',
    '  $def.Settings.StopIfGoingOnBatteries = $false',
    "  $def.Settings.ExecutionTimeLimit = 'PT1M'",
    '  $def.Settings.MultipleInstances = 2',
    '  $def.Settings.Hidden = $true',
    '  $def.Principal.RunLevel = 1',
    '  $a = $def.Actions.Create(0)',
    `  $a.Path = ${psq(powershell)}`,
    `  $a.Arguments = ${psq(action)}`,
    // 6: create or update; 5: a service account (SYSTEM), no password.
    `  $folder.RegisterTaskDefinition(${psq(WIN_TASK_NAME)}, $def, 6, 'SYSTEM', $null, 5, ${psq(sddl)}) | Out-Null`,
    '  exit 0',
    '} catch { exit 1 }',
  ].join('\n');
}

/**
 * The arguments for the plain (not elevated) PowerShell that asks Windows for the one prompt: it starts the setup
 * elevated, waits for it, and ends with its exit code (a prompt answered No ends in an error, code 1).
 */
export function winElevateArgs(setup: string, powershell = WIN_POWERSHELL): string[] {
  const inner = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${psEncode(setup)}`;
  return ['-NoProfile', '-NonInteractive', '-Command', `$p = Start-Process -FilePath ${psq(powershell)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList ${psq(inner)}; exit $p.ExitCode`];
}

/** The plain PowerShell that prints the task's description (nothing when there is no such task). */
export const winTaskQueryArgs = (): string[] => ['-NoProfile', '-NonInteractive', '-Command', `(Get-ScheduledTask -TaskPath ${psq(`\\${WIN_TASK_FOLDER}\\`)} -TaskName ${psq(WIN_TASK_NAME)} -ErrorAction Stop).Description`];
/** Whether that description is TOMLIN's task, made for this data folder's ask file. */
export const winTaskIsOurs = (said: string, askFile: string): boolean => String(said).trim() === winTaskDescription(askFile);
/** The arguments that start the task now ("schtasks /Run"): the person who set it up may run it, not change it. */
export const winTaskRunArgs = (): string[] => ['/Run', '/TN', WIN_TASK];
