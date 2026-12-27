// A copy's check reads the copy back from its drive, not from the memory the system keeps of a file it has just
// written (the file cache): a check of a copy just written that reads it the usual way is given the bytes still in
// memory, and proves the memory, not the drive. Here the file is read with the cache bypassed:
// - Windows: a small helper (C#, compiled in memory by PowerShell each time it starts: no built file is kept or loaded,
//   so nothing another account can write to is ever run) opens it with FILE_FLAG_NO_BUFFERING, reads it in aligned
//   pieces into an aligned buffer and writes the bytes to its output;
// - Linux: dd with iflag=direct (O_DIRECT).
// Each says a short mark first, so nothing else on its output is ever taken for the file's bytes. Where neither can run
// (another system, a folder in RAM that refuses O_DIRECT, PowerShell blocked), the rest is read the usual way and the
// answer says `disk: false`, so the words never claim a read of the drive that did not happen. A drive that answers a
// read with an error is not that: the range fails (DiskReadError) and the log says the file and where, since the
// usual read would be given the copy still in memory and pass a copy whose drive could not read it.
//
// A check asks for a file's ranges in order (src/carry.ts): one helper reads the whole file from the first range asked,
// and each next range takes the bytes that follow. A range asked out of order starts a new helper there; a range asked
// while the helper is still busy with another (a request sent again after the network dropped) gets a helper of its own.
import { spawn } from 'node:child_process';
import { createHash, type Hash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { log } from './log.ts';

/** What the helper says before the file's bytes. */
export const MARK = Buffer.from('TMLNDSK1');
/** Where a helper starts: a multiple of this before the first byte asked (any drive's sector size divides it). */
const ALIGN = 65536;
/** A helper left with no range asked of it this long is ended. */
const IDLE_MS = 30_000;
/** A helper that gives nothing for this long while a range waits on it is ended, and the rest is read the usual way. */
export const STALL = { ms: 60_000 };

/**
 * A helper that reads `file` from byte `start` to its end, with the cache bypassed: its output is MARK, then the bytes.
 * `readError`, once the helper has ended: true when the drive answered a read with an error (not when the helper could
 * not run, was blocked or was ended).
 */
export type DiskHelper = { out: Readable; kill: () => void; readError?: Promise<boolean> };
export type DiskSpawner = (file: string, start: number) => DiskHelper | null;

/** The drive answered a read of the file with an error: the range fails (it is never read the usual way instead). */
export class DiskReadError extends Error {}

/** What the Windows helper exits with when a read of the drive failed. */
const READ_FAILED = 5;

const CS = `using System; using System.IO; using System.Runtime.InteropServices; using Microsoft.Win32.SafeHandles;
public static class TomlinDiskRead {
  [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)] static extern SafeFileHandle CreateFileW(string n, uint a, uint s, IntPtr sa, uint d, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool ReadFile(SafeFileHandle h, IntPtr b, int n, out int r, IntPtr o);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetFilePointerEx(SafeFileHandle h, long d, out long p, uint m);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr VirtualAlloc(IntPtr a, UIntPtr s, uint t, uint p);
  public static int Run(string path, long start) {
    const int CH = 4 << 20;
    SafeFileHandle h = CreateFileW(path, 0x80000000, 7, IntPtr.Zero, 3, 0x20000000 | 0x08000000, IntPtr.Zero);
    if (h.IsInvalid) return 2;
    long pos;
    if (!SetFilePointerEx(h, start, out pos, 0)) return 3;
    IntPtr buf = VirtualAlloc(IntPtr.Zero, (UIntPtr)CH, 0x3000, 4);
    if (buf == IntPtr.Zero) return 4;
    byte[] m = new byte[CH];
    Stream o = Console.OpenStandardOutput();
    byte[] mark = System.Text.Encoding.ASCII.GetBytes("${MARK.toString('ascii')}");
    o.Write(mark, 0, mark.Length);
    while (true) {
      int got;
      if (!ReadFile(h, buf, CH, out got, IntPtr.Zero)) { o.Flush(); return ${READ_FAILED}; }
      if (got <= 0) break;
      Marshal.Copy(buf, m, 0, got);
      o.Write(m, 0, got);
      if (got < CH) break;
    }
    o.Flush();
    return 0;
  }
}`;

// Compiled in memory (no assembly file is written to be loaded): about 0.2 s more at each helper's start than loading a built file, and a
// helper reads a whole file, so it is paid once a file. A built file in the temp folder could be swapped by another
// account of this PC (that folder lets others write to it) and would then run as this one.
const PS = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -TypeDefinition $env:TOMLIN_DISKREAD_SRC',
  'exit ([TomlinDiskRead]::Run($env:TOMLIN_DISKREAD_FILE, [long]$env:TOMLIN_DISKREAD_START))',
].join('\n');

/** True once the helper has ended by itself having said a read failed (`failed` on its exit code and error output). */
function readErrorOf(p: ReturnType<typeof spawn>, failed: (code: number | null, err: string) => boolean): Promise<boolean> {
  let err = '';
  p.stderr?.on('data', (b: Buffer) => void (err.length < 4096 && (err += b.toString('utf8'))));
  return new Promise(res => {
    p.on('error', () => res(false));
    p.on('close', (code, signal) => res(!signal && failed(code, err)));
  });
}

/** Helper files an older TOMLIN built in the temp folder: deleted once (never loaded). */
let tidied = false;
function tidyOld(): void {
  if (tidied) return;
  tidied = true;
  void readdir(tmpdir())
    .then(names => Promise.all(names.filter(n => /^tomlin-diskread-[0-9a-f]{12}\.dll(\.\d+\.tmp)?$/.test(n)).map(n => rm(join(tmpdir(), n), { force: true }).catch(() => undefined))))
    .catch(() => undefined);
}

/** The helper for this system, or null where there is none. */
export function platformSpawner(platform: NodeJS.Platform = process.platform): DiskSpawner {
  if (process.env.TOMLIN_DISK_READ === '0') return () => null;
  if (platform === 'win32') {
    return (file, start) => {
      tidyOld();
      const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], {
        env: { ...process.env, TOMLIN_DISKREAD_SRC: CS, TOMLIN_DISKREAD_FILE: resolve(file), TOMLIN_DISKREAD_START: String(start) },
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      const readError = readErrorOf(p, code => code === READ_FAILED);
      return { out: p.stdout!, kill: () => void p.kill(), readError };
    };
  }
  if (platform === 'linux') {
    return (file, start) => {
      // The file's name goes as an argument, never into the command's text.
      const p = spawn('sh', ['-c', `printf '%s' "${MARK.toString('ascii')}" && exec dd if="$1" iflag=direct,skip_bytes skip=${start} bs=4M status=none`, 'diskread', resolve(file)], { stdio: ['ignore', 'pipe', 'pipe'] });
      // dd says "error reading ...: Input/output error" (EIO) when the drive fails a read. Any other refusal (a folder
      // that does not take O_DIRECT says "Invalid argument") is read the usual way instead.
      const readError = readErrorOf(p, (code, err) => code !== 0 && /Input\/output error/i.test(err));
      return { out: p.stdout!, kill: () => void p.kill(), readError };
    };
  }
  return () => null;
}

let spawner: DiskSpawner = platformSpawner();
/** For tests: the helper used (or the system's own again). */
export function useSpawner(s?: DiskSpawner): void {
  for (const r of readers.values()) r.end();
  readers.clear();
  spawner = s ?? platformSpawner();
}

/** One helper's output, taken a number of bytes at a time. */
class Reader {
  private left: Buffer | null = null;
  private done = false;
  private wake: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** The next byte of the file this reader gives. */
  pos: number;
  /** The byte after the ranges queued on it (pos once none is): the next range in order starts here. */
  next: number;
  /** Ranges queued on it and not yet done. */
  queued = 0;
  /** False once it gave less than asked (it ended or failed): it is not asked again. */
  ok = true;
  /** One range at a time. */
  turn: Promise<unknown> = Promise.resolve();
  /** True once its mark was read and it is at its first range (false: it is not the helper; throws: the drive failed a read). */
  ready: Promise<boolean> = Promise.resolve(true);
  /** A helper for one range only (another was busy where it is listed): ended after it. */
  single = false;
  private h: DiskHelper;
  readonly size: number;
  private onEnd: () => void;
  constructor(h: DiskHelper, start: number, size: number, onEnd: () => void) {
    this.h = h;
    this.size = size;
    this.onEnd = onEnd;
    this.pos = start;
    this.next = start;
    h.out.on('readable', () => this.poke());
    h.out.on('end', () => ((this.done = true), this.poke()));
    h.out.on('close', () => ((this.done = true), this.poke()));
    h.out.on('error', () => ((this.done = true), this.poke()));
  }
  private poke() {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
  /** Up to `n` bytes, each given to `on` as it comes; how many came. */
  async take(n: number, on: (b: Buffer) => void): Promise<number> {
    let got = 0;
    while (got < n) {
      if (this.left) {
        const b = this.left.subarray(0, n - got);
        this.left = this.left.length > b.length ? this.left.subarray(b.length) : null;
        on(b);
        got += b.length;
        continue;
      }
      const c = this.h.out.read() as Buffer | null;
      if (c) {
        this.left = c;
        continue;
      }
      if (this.done) break;
      let t: NodeJS.Timeout | undefined;
      const woke = await new Promise<boolean>(r => {
        this.wake = () => r(true);
        t = setTimeout(() => r(false), STALL.ms);
      });
      clearTimeout(t);
      if (!woke) {
        // Stalled: the helper is ended, so the check is not held for ever (the caller reads the rest the usual way).
        this.wake = null;
        this.done = true;
        this.h.kill();
        break;
      }
    }
    return got;
  }
  /** Once the helper gave less than asked: whether the drive failed a read (it is waited for a while, then taken as no). */
  async readFailed(): Promise<boolean> {
    if (!this.h.readError) return false;
    let t: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>(r => (t = setTimeout(() => r(false), 10_000)));
    const failed = await Promise.race([this.h.readError, late]);
    clearTimeout(t);
    return failed;
  }
  idle() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.end(), IDLE_MS);
    this.timer.unref();
  }
  busy() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  end() {
    this.busy();
    this.ok = false;
    this.h.kill();
    this.onEnd();
  }
}

const readers = new Map<string, Reader>();

/** A file's key among the readers: one file, however its name is written (Windows names ignore case; Linux names do not). */
const keyOf = (file: string) => (process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file));

/** The drive failed a read of `file` at or after byte `at`: said in the log (the file and where), and the range fails. */
function readFailure(file: string, at: number): DiskReadError {
  log.warn('copy', `${resolve(file)}: the drive answered a read with an error at or after byte ${at}, so the check of this copy failed (it was not read the usual way instead, which could have been given the copy still in memory).`);
  return new DiskReadError(`${basename(file)} could not be read from its drive (the drive answered a read with an error at or after byte ${at}), so it is NOT checked.`);
}

/**
 * A new helper for `file` that is to give byte `from` next: started at the aligned place before it, its mark and the
 * bytes before `from` read first (in its turn, so ranges queued on it wait for that). `key`: listed under it, for the
 * next range in order; null for a helper of one range only. Null when this system has none.
 */
function open(file: string, from: number, size: number, key: string | null): Reader | null {
  const start = from - (from % ALIGN);
  const h = spawner(file, start);
  if (!h) return null;
  const r: Reader = new Reader(h, start, size, () => {
    if (key && readers.get(key) === r) readers.delete(key);
  });
  r.single = !key;
  if (key) readers.set(key, r);
  r.ready = (async () => {
    const mark = Buffer.alloc(MARK.length);
    let at = 0;
    const m = await r.take(MARK.length, b => void (b.copy(mark, at), (at += b.length)));
    if (m !== MARK.length || !mark.equals(MARK)) return false;
    // The bytes before `from` (to the aligned start) are read and let go.
    if (from > start) {
      const got = await r.take(from - start, () => undefined);
      if (got !== from - start) {
        if (await r.readFailed()) throw readFailure(file, start + got);
        return false;
      }
    }
    r.pos = from;
    return true;
  })();
  r.turn = r.ready.catch(() => undefined);
  return r;
}

/**
 * The helper that gives the range of `len` bytes from `from`, the range queued on it before anything is awaited (so a
 * second range asked meanwhile sees where this one ends): the helper already at `from` when there is one; else a new
 * one, listed for the next range (or, while the listed one is still busy with other ranges, one for this range only).
 */
function claim(file: string, from: number, len: number, size: number): Reader | null {
  const key = keyOf(file);
  const had = readers.get(key);
  let r: Reader | null;
  if (had && had.ok && had.next === from) r = had;
  else {
    const busy = !!had && had.ok && had.queued > 0;
    if (had && !busy) had.end();
    r = open(file, from, size, busy ? null : key);
    if (!r) return null;
  }
  r.next = from + len;
  r.queued++;
  r.busy();
  return r;
}

/**
 * The SHA-256 of `len` bytes of `file` from `from`, read from its drive with the cache bypassed where this system allows
 * (`disk` true), else the usual way (`disk` false). `whole`, when given, is fed the same bytes, as src/carry.ts sumRange.
 * Throws DiskReadError when the drive answered a read with an error.
 */
export async function diskSumRange(file: string, from: number, len: number, whole?: Hash): Promise<{ sha256: string; disk: boolean }> {
  const h = createHash('sha256');
  const feed = (b: Buffer) => {
    h.update(b);
    whole?.update(b);
  };
  let got = 0;
  let disk = false;
  const size = await stat(file).then(s => s.size, () => -1);
  let r: Reader | null = null;
  try {
    r = size >= 0 ? claim(file, from, len, size) : null;
  } catch {
    r = null;
  }
  if (r) {
    const me = r;
    const mine = me.turn.then(async () => {
      me.busy();
      try {
        // In its turn, the helper is where this range starts (unless it failed on the way): checked again here, so
        // no range is ever given another range's bytes.
        if (!(await me.ready) || !me.ok || me.pos !== from) return;
        got = await me.take(len, feed);
        me.pos += got;
        disk = got === len;
        if (!disk && (await me.readFailed())) throw readFailure(file, me.pos);
      } finally {
        me.queued--;
        if (!disk || me.single || me.pos >= me.size) me.end();
        else if (!me.queued) me.idle();
      }
    });
    me.turn = mine.catch(() => undefined);
    await mine;
  }
  // Whatever the helper did not give is read the usual way: the sum is right, and says it was not all from the drive.
  if (got < len) for await (const chunk of createReadStream(file, { start: from + got, end: from + len - 1 })) feed(chunk as Buffer);
  return { sha256: h.digest('hex'), disk };
}

/** A whole file's SHA-256, read from its drive where this system allows (as diskSumRange). */
export async function diskHashFile(file: string, signal?: AbortSignal): Promise<{ sha256: string; disk: boolean }> {
  const size = (await stat(file)).size;
  const whole = createHash('sha256');
  let disk = true;
  const STEP = 256 * 2 ** 20;
  for (let at = 0; at < size; at += STEP) {
    if (signal?.aborted) throw new Error('Stopped.');
    const r = await diskSumRange(file, at, Math.min(STEP, size - at), whole);
    disk &&= r.disk;
  }
  return { sha256: whole.digest('hex'), disk: size > 0 && disk };
}
