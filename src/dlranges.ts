// A big download fetched as several byte ranges at once (src/download.ts fetchChecked): a server that slows each
// connection down (Hugging Face does) sends the file many times faster over 8 connections than over one. Each range is
// written into "<file>.part" at its own place, and "<file>.ranges.part" beside it says how much of each range is in, so
// a stopped download (Stop, a fault, TOMLIN closed) carries on from there. This only fetches: the size and SHA-256
// check of the whole file, and putting it in place, stay with fetchChecked.
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { access, open, readFile, rm, stat, truncate, type FileHandle } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeAtomic } from './atomic.ts';
import { log, notSaved } from './log.ts';

/** How a download in ranges is tuned; every one has a default (tests make them small). */
export interface RangeTune {
  /** Connections at once (8). 1: never in ranges. */
  conns?: number;
  /** Files smaller than this many bytes use one connection (64 MB). */
  min?: number;
  /** Tries of one range that add no byte before the range gives up (4). */
  tries?: number;
  /** The wait before a range tries again, times the tries so far (1.5 s). */
  waitMs?: number;
  /** A try that adds fewer bytes than this before it fails is a slow one (64 KB). */
  slowBytes?: number;
  /** Slow tries of one range in a row before the range gives up (16). */
  slowTries?: number;
}
export const RANGE_CONNS = 8;
export const RANGE_MIN = 64 * 2 ** 20;
/** A try that fails with less than this added made almost no progress. */
export const SLOW_BYTES = 64 * 2 ** 10;
/** That many tries in a row with almost no progress end the download. */
export const SLOW_TRIES = 16;

/** One range: [first byte, the byte after its last, bytes of it that are in]. */
type Piece = [number, number, number];
export interface RangePlan {
  bytes: number;
  sha256: string;
  pieces: Piece[];
}

/** The notes file of a download in ranges. Its name ends in .part, so what clears old parts away clears it too. */
export const rangesOf = (dest: string) => `${dest}.ranges.part`;
/** Whether a file is there, asked of the disk without holding the app up. */
const there = (p: string): Promise<boolean> => access(p).then(() => true, () => false);
const full = (p: Piece) => p[2] >= p[1] - p[0];
export const planGot = (plan: RangePlan) => plan.pieces.reduce((n, p) => n + p[2], 0);
/** Bytes from the start of the file with no gap in them: what one connection could carry on from. */
function unbroken(plan: RangePlan): number {
  let n = 0;
  for (const p of plan.pieces) {
    n += p[2];
    if (!full(p)) break;
  }
  return n;
}

/**
 * The notes of `dest`'s download, when they are of this very file (same size and hash) and its .part holds what they
 * say; null otherwise (no notes, damaged ones, another file's, or a .part shorter than the notes claim).
 */
export async function readPlan(dest: string, bytes: number, hash: string): Promise<RangePlan | null> {
  try {
    const o = JSON.parse(await readFile(rangesOf(dest), 'utf8')) as RangePlan;
    if (o.bytes !== bytes || o.sha256 !== hash || !Array.isArray(o.pieces) || !o.pieces.length) return null;
    let at = 0;
    let top = 0;
    for (const p of o.pieces) {
      if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isSafeInteger)) return null;
      if (p[0] !== at || p[1] <= p[0] || p[2] < 0 || p[2] > p[1] - p[0]) return null;
      at = p[1];
      if (p[2]) top = p[0] + p[2];
    }
    if (at !== bytes) return null;
    if (top && (await stat(`${dest}.part`)).size < top) return null;
    return { bytes, sha256: hash, pieces: o.pieces };
  } catch {
    return null;
  }
}

/**
 * Bytes of `dest` already downloaded into its .part. A .part written in ranges has gaps, so its size on disk says
 * nothing: the notes do.
 */
export function partHave(dest: string): number {
  try {
    const o = JSON.parse(readFileSync(rangesOf(dest), 'utf8')) as RangePlan;
    const n = o.pieces.reduce((sum, p) => sum + p[2], 0);
    if (Number.isSafeInteger(n) && n >= 0) return Math.min(n, o.bytes);
  } catch {
    // No notes: a .part written from its start, whose size is what it holds.
  }
  try {
    return statSync(`${dest}.part`).size;
  } catch {
    return 0;
  }
}

/** partHave, read without holding TOMLIN's thread. */
export async function partHaveAsync(dest: string): Promise<number> {
  try {
    const o = JSON.parse(await readFile(rangesOf(dest), 'utf8')) as RangePlan;
    const n = o.pieces.reduce((sum, p) => sum + p[2], 0);
    if (Number.isSafeInteger(n) && n >= 0) return Math.min(n, o.bytes);
  } catch {
    // No notes: a .part written from its start, whose size is what it holds.
  }
  return stat(`${dest}.part`).then(st => st.size, () => 0);
}

/**
 * Before anything but a download in ranges writes `dest`'s .part (a copy from a linked PC carries on from the .part's
 * size, and takes every byte before that as there): a .part with gaps is cut back to its unbroken start, and its notes
 * go. A .part whose notes cannot be read goes whole. Nothing happens when there are no notes.
 */
export async function oneWriter(dest: string): Promise<void> {
  const side = rangesOf(dest);
  if (!(await there(side))) return;
  const part = `${dest}.part`;
  try {
    const o = JSON.parse(await readFile(side, 'utf8')) as RangePlan;
    const keep = unbroken(o);
    if (!Number.isSafeInteger(keep) || keep < 0) throw new Error('not notes');
    if (await there(part)) await truncate(part, Math.min(keep, (await stat(part)).size));
  } catch {
    await rm(part, { force: true });
  }
  await rm(side, { force: true });
}

/** The ranges of a download that has its first `have` bytes: what is left, in at most `conns` equal pieces. */
function newPlan(have: number, bytes: number, hash: string, conns: number, min: number): RangePlan {
  const rest = bytes - have;
  const least = Math.max(1, Math.ceil(min / conns));
  const n = Math.max(1, Math.min(conns, Math.floor(rest / least)));
  const size = Math.ceil(rest / n);
  const pieces: Piece[] = have ? [[0, have, have]] : [];
  for (let at = have; at < bytes; at += size) pieces.push([at, Math.min(bytes, at + size), 0]);
  return { bytes, sha256: hash, pieces };
}

/**
 * Lets `file` have gaps that take no room and no time. On Windows a write far past a file's end otherwise fills the gap
 * with zeros first: for a model of tens of GB that is minutes of disk work, and it holds up every other file the app
 * reads or writes meanwhile. False when the drive cannot do it (exFAT, FAT32): that download uses one connection.
 * Other systems' usual drives leave gaps empty by themselves.
 */
function gapsFree(file: string): Promise<boolean> {
  if (process.platform !== 'win32') return Promise.resolve(true);
  return new Promise(done => {
    execFile('fsutil', ['sparse', 'setflag', file], { windowsHide: true, timeout: 15_000 }, err => done(!err));
  });
}

/** The server does not answer ranges (or not of this file): the download goes on over one connection. */
class NoRanges extends Error {
  /** 416: the server has no such range, so the file there is not the one the notes are of. */
  gone = false;
}

export interface RangeJob {
  url: string;
  dest: string;
  bytes: number;
  hash: string;
  /** Bytes at the start of the .part a single connection wrote before (no notes yet). */
  have: number;
  /** The notes read at the start (readPlan), when there are any. */
  plan: RangePlan | null;
  signal?: AbortSignal;
  /** A range that gets no byte for this long is tried again. */
  stallMs: number;
  onGot: (got: number) => void;
  tune?: RangeTune;
}

/**
 * Fetches what is missing of the file in ranges. 'whole': every byte is in the .part (not yet checked). 'single': the
 * ranges cannot be used here; the .part holds only an unbroken start of the file (it may be empty) and the notes are
 * gone, so one connection carries on from the .part's size. Throws when stopped or when it could not finish: the .part
 * and the notes stay, and the next try carries on from them.
 */
export async function fetchRanges(job: RangeJob): Promise<'whole' | 'single'> {
  const { url, dest, bytes, signal } = job;
  const conns = Math.max(1, Math.floor(job.tune?.conns ?? RANGE_CONNS));
  const tries = Math.max(1, job.tune?.tries ?? 4);
  const waitMs = job.tune?.waitMs ?? 1500;
  const slowBytes = Math.max(1, job.tune?.slowBytes ?? SLOW_BYTES);
  const slowTries = Math.max(1, job.tune?.slowTries ?? SLOW_TRIES);
  const part = `${dest}.part`;
  const side = rangesOf(dest);
  const plan = job.plan ?? newPlan(job.have, bytes, job.hash, conns, job.tune?.min ?? RANGE_MIN);
  let got = planGot(plan);
  job.onGot(got);
  if (signal?.aborted) throw signal.reason ?? new Error('Stopped.');

  let fh: FileHandle | null = await open(part, (await there(part)) ? 'r+' : 'w+');
  /** Back to a .part one connection can carry on from: its unbroken start, and no notes. */
  const toSingle = async (): Promise<'single'> => {
    clearInterval(notes);
    await saving?.catch(() => undefined);
    await fh?.close();
    fh = null;
    await truncate(part, Math.min(unbroken(plan), (await stat(part)).size));
    await rm(side, { force: true });
    return 'single';
  };
  let saving: Promise<void> | null = null;
  const save = (): Promise<void> => (saving ??= writeAtomic(side, JSON.stringify(plan)).finally(() => (saving = null)));
  let notes: NodeJS.Timeout | undefined;
  /** The server answered a range rightly in this run. */
  let answered = false;
  try {
    if (!(await gapsFree(part))) {
      log.warn('download', `${dest}: this drive cannot hold a file with gaps, so it is downloaded over one connection.`);
      return await toSingle();
    }
    // The notes are there before the first byte is written out of order, so a .part with gaps is never left without them.
    await save();
    notes = setInterval(() => void save().catch(notSaved('download', side)), 2000);
    notes.unref?.();

    /** One request for what is missing of `p`, written as it comes. Ends normally only when `p` is whole. */
    const attempt = async (p: Piece, all: AbortSignal, opened: () => void): Promise<void> => {
      const from = p[0] + p[2];
      const own = new AbortController();
      const stalled = new Error(`The server stopped sending for ${Math.round(job.stallMs / 1000)} seconds, so the download was stopped. Press Download again to carry on from where it stopped.`);
      let timer: NodeJS.Timeout | undefined;
      const awake = () => {
        clearTimeout(timer);
        timer = setTimeout(() => own.abort(stalled), job.stallMs);
        timer.unref?.();
      };
      try {
        awake();
        // Each range asks the first address again and follows where it sends it: the address a server sends a download
        // on to is often good for a short while only, and a fresh one is one small answer away.
        const res = await fetch(url, { headers: { range: `bytes=${from}-${p[1] - 1}` }, redirect: 'follow', signal: AbortSignal.any([all, own.signal]) });
        if (res.status !== 206 || !res.body) {
          await res.body?.cancel().catch(() => undefined);
          // 200: the whole file, the range ignored. 416: it has no such range (the file changed).
          if (res.status === 200 || res.status === 416) throw Object.assign(new NoRanges(), { gone: res.status === 416 });
          throw new Error(`The download could not go on: the server answered ${res.status}. Try again later.`);
        }
        // An answer that does not say it starts where this range does, or is of a file of another size, is never
        // written: it would land in the wrong place.
        const cr = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)/i.exec(res.headers.get('content-range') ?? '');
        if (!cr || Number(cr[1]) !== from || Number(cr[2]) >= p[1] || (cr[3] !== '*' && Number(cr[3]) !== bytes)) {
          await res.body.cancel().catch(() => undefined);
          throw new NoRanges();
        }
        answered = true;
        opened();
        const reader = res.body.getReader();
        try {
          while (!full(p)) {
            awake();
            const { done, value } = await reader.read();
            // The wait for the disk is not the server's: it is not timed.
            clearTimeout(timer);
            if (done) break;
            // Nothing past the range's end is written, whatever the server sends.
            const chunk = value.subarray(0, Math.min(value.length, p[1] - p[0] - p[2]));
            await fh!.write(chunk, 0, chunk.length, p[0] + p[2]);
            p[2] += chunk.length;
            got += chunk.length;
            job.onGot(got);
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        if (!full(p)) throw new Error(`The server stopped sending part way (${got} of ${bytes} bytes). Press Download again to carry on from where it stopped.`);
      } catch (e) {
        throw own.signal.aborted && !all.aborted ? stalled : e;
      } finally {
        clearTimeout(timer);
      }
    };

    /**
     * A range tried until it is whole; it gives up after `tries` in a row that added no byte, and after `slowTries` in
     * a row that each added only a little: a server that sends a byte or two an answer and stops would otherwise be
     * asked again for ever, the download never ending and never failing.
     */
    const whole = async (p: Piece, all: AbortSignal, opened: () => void): Promise<void> => {
      let fails = 0;
      let slow = 0;
      while (!full(p)) {
        const before = p[2];
        try {
          await attempt(p, all, opened);
        } catch (e) {
          if (all.aborted || e instanceof NoRanges) throw e;
          if (p[2] > before) fails = 0;
          slow = p[2] - before >= slowBytes ? 0 : slow + 1;
          if (slow >= slowTries) throw new Error(`The server is sending too slowly: ${slow} tries in a row each brought almost nothing (${got} of ${bytes} bytes are here), so the download was stopped. Press Download again later to carry on from where it stopped.`);
          if (++fails >= tries) throw e;
          await sleep(waitMs * fails, undefined, { signal: all }).catch(() => undefined);
        }
      }
    };

    /** Every range not yet whole, `n` at a time. The first fault stops them all and is given back; null: all are in. */
    const run = async (n: number): Promise<unknown> => {
      const stop = new AbortController();
      const all = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
      const todo = plan.pieces.filter(p => !full(p));
      let fault: unknown = null;
      // Only one connection asks until the server has answered a range rightly: one that cannot is not asked 8 times.
      let opened!: () => void;
      const gate = new Promise<void>(r => (opened = r));
      const worker = async (k: number): Promise<void> => {
        if (k) await gate;
        for (;;) {
          const p = all.aborted ? undefined : todo.shift();
          // The gate is opened on the way out too: a Stop before the first range was asked left the others waiting on
          // it for ever, and the whole download list with them (outside audit D1, 17 Dec 2026).
          if (!p) {
            opened();
            return;
          }
          try {
            await whole(p, all, opened);
          } catch (e) {
            fault ??= e;
            stop.abort();
            opened();
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(n, todo.length) }, (_, k) => worker(k)));
      return fault;
    };

    let fault = await run(conns);
    // A range that kept failing while the others ran (a server that will not have that many connections at once): what
    // is missing is fetched one range at a time, over one connection.
    if (fault && !signal?.aborted && !(fault instanceof NoRanges) && conns > 1) fault = await run(1);
    clearInterval(notes);
    // Going over to one connection cuts the .part back to its unbroken start. When ranges were answered rightly in this
    // run and later ranges hold bytes, that would throw them away (the progress fell from 6.7 GB to 2.5 GB, and the
    // throw-away bytes were fetched again): the download ends with a fault instead, the .part and its notes stay, and the
    // next try carries on in ranges. A server that answers no range on that next try still goes over to one connection.
    if (fault instanceof NoRanges && !signal?.aborted) {
      if (!answered || fault.gone || planGot(plan) <= unbroken(plan)) return await toSingle();
      fault = new Error(`The server stopped answering parts of the file (${got} of ${bytes} bytes are here), so the download was stopped. Press Download again to carry on from where it stopped.`);
    }
    // A save on its way holds older counts: it is let finish, then the last counts are written.
    await (saving as Promise<void> | null)?.catch(() => undefined);
    await save();
    if (signal?.aborted) throw signal.reason ?? fault ?? new Error('Stopped.');
    if (fault) throw fault;
    return 'whole';
  } finally {
    clearInterval(notes);
    await (fh as FileHandle | null)?.close().catch(() => undefined);
  }
}
