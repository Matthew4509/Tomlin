// Whether two whole copies of one model on two drives are byte for byte the same: each part's whole SHA-256 on both
// sides, read once and remembered by the file's path, size and last change (kept on disk when a file is named). A copy
// of the same name and size was taken as the same model: a load used the faster one unchecked (an older version of the
// same size, or flipped bits, loaded silently), and "Delete this copy" deleted the good one while a damaged copy stayed
// (models audit R1, R2). Reads wait while a model loads or answers, or a speed test runs (`busy`), so a proof never slows
// a load or an answer, nor skews speed figures.
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { writeAtomicSync } from './atomic.ts';
import { notSaved } from './log.ts';

/** The most file sums kept (the oldest go first): about 100 bytes each. */
const KEEP = 4000;
/** How long a proof waits, each time, while a model loads. */
const WAIT_MS = 15_000;
/** A proof that could not be finished (a file changed or could not be read part-way) is not asked again for this long, unless a file changes again. */
export const PROOF_RETRY_MS = 24 * 60 * 60_000;
/** The stamps of a pair's files now, as one string (a file not there counts as such). */
const stampsOf = (base: string[], alt: string[]) => [...base, ...alt].map(p => stampOf(p) ?? `gone:${p.toLowerCase()}`).join('\n');

/** One file as it is now: its path (lower case), size and last change; null when it is not there. */
function stampOf(p: string): string | null {
  try {
    const s = statSync(p);
    return s.isFile() ? `${resolve(p).toLowerCase()}|${s.size}|${Math.round(s.mtimeMs)}` : null;
  } catch {
    return null;
  }
}

/** What holds a proof back: a model loading, any answer (a picture or video job too), or a speed test running (COPY-P2-1). */
export const proofWaits = (now: { loading: boolean; answering: boolean; testing: boolean }): boolean => now.loading || now.answering || now.testing;

export class CopyProof {
  /** Each file's whole SHA-256, by its stamp (a file changed since has another stamp, so it is read again). */
  private sums = new Map<string, string>();
  private read = false;
  private line: { base: string[]; alt: string[] }[] = [];
  private running: Promise<void> | null = null;
  /**
   * Pairs whose proof could not be finished, with their files' stamps then and when: not queued again at every load,
   * which read both whole copies each time (max round 2), until a day has passed or a file changed since.
   */
  private failed = new Map<string, { stamps: string; at: number }>();
  /** True while a model loads or answers, or a speed test runs (proofWaits): a proof waits before each piece of `path` it reads. */
  busy: (path: string) => boolean = () => false;
  private file: string | null;
  constructor(file: string | null = null) {
    this.file = file;
  }

  private load(): void {
    if (this.read || !this.file) return void (this.read = true);
    this.read = true;
    try {
      const kept = JSON.parse(readFileSync(this.file, 'utf8')) as unknown;
      if (kept && typeof kept === 'object') for (const [k, v] of Object.entries(kept)) if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) this.sums.set(k, v);
    } catch {
      // None kept yet, or unreadable: proved again as needed.
    }
  }

  private save(): void {
    while (this.sums.size > KEEP) this.sums.delete(this.sums.keys().next().value!);
    if (this.file) {
      try {
        writeAtomicSync(this.file, JSON.stringify(Object.fromEntries(this.sums)));
      } catch (e) {
        // Kept in memory for this run.
        notSaved('copy', this.file)(e);
      }
    }
  }

  /**
   * Whether `alt` (each part, in the order of `base`) is byte for byte `base`: true or false once both were read as
   * they are now, undefined while not proved (or a file is not there). No file is read here, only their sizes and times.
   */
  said(base: string[], alt: string[]): boolean | undefined {
    this.load();
    if (!base.length || base.length !== alt.length) return false;
    let same = true;
    for (const [k, b] of base.entries()) {
      const sb = stampOf(b);
      const sa = stampOf(alt[k]);
      if (!sb || !sa) return undefined;
      const hb = this.sums.get(sb);
      const ha = this.sums.get(sa);
      if (!hb || !ha) return undefined;
      if (hb !== ha) same = false;
    }
    return same;
  }

  /** Reads what is not proved yet of both copies and says whether they are the same (false when a file cannot be read). */
  async prove(base: string[], alt: string[]): Promise<boolean> {
    for (const p of [...base, ...alt]) {
      const st = stampOf(p);
      if (!st) return false;
      if (this.sums.has(st)) continue;
      const sum = await this.hash(p).catch(() => null);
      if (!sum || stampOf(p) !== st) return false;
      this.sums.set(st, sum);
      this.save();
    }
    return this.said(base, alt) === true;
  }

  /** Proved in the background, one pair at a time (each pair once while it waits). */
  later(base: string[], alt: string[]): void {
    const key = [...base, '|', ...alt].join('\n').toLowerCase();
    if (this.line.some(x => [...x.base, '|', ...x.alt].join('\n').toLowerCase() === key)) return;
    const f = this.failed.get(key);
    if (f && f.stamps === stampsOf(base, alt) && Date.now() - f.at < PROOF_RETRY_MS) return;
    this.line.push({ base, alt });
    if (this.running) return;
    this.running = (async () => {
      while (this.line.length) {
        const next = this.line[0];
        await this.prove(next.base, next.alt).catch(() => false);
        const k = [...next.base, '|', ...next.alt].join('\n').toLowerCase();
        // Not proved either way (a file changed or could not be read part-way): kept as tried, with its files as they are now.
        if (this.said(next.base, next.alt) === undefined) this.failed.set(k, { stamps: stampsOf(next.base, next.alt), at: Date.now() });
        else this.failed.delete(k);
        this.line.shift();
      }
    })().finally(() => {
      this.running = null;
    });
  }

  /** Waits for the proofs asked for with later() (for tests and a delete that waits). */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  private async hash(p: string): Promise<string> {
    while (this.busy(p)) await new Promise(r => setTimeout(r, WAIT_MS).unref());
    const h = createHash('sha256');
    const s = createReadStream(p, { highWaterMark: 4 * 2 ** 20 });
    let since = 0;
    for await (const chunk of s as AsyncIterable<Buffer>) {
      h.update(chunk);
      since += chunk.length;
      // About each GB: wait while a model loads (its reads come first).
      if (since >= 2 ** 30) {
        since = 0;
        while (this.busy(p)) await new Promise(r => setTimeout(r, WAIT_MS).unref());
      }
    }
    return h.digest('hex');
  }
}
