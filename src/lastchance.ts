// The last-chance fault handler's rule (T1), apart from the server so a test can load it: a fault nobody caught is not
// all alike. A connection the other end dropped (a reset, a closed pipe, a stream ended early) is network noise: one short
// line in the log and counted. Anything else is logged in full, counted, and told once on the page, so the owner knows to restart TOMLIN when
// it is idle; TOMLIN carries on, since it holds loaded models, downloads and linked PCs' jobs.

/** The words of the one notice (Home's notifications) after the first fault that is not network noise. */
export const LAST_CHANCE_NOTICE = 'Something failed in the background. TOMLIN carries on, but restart it when it is idle (the details are in the log: Settings, Your data, Open log).';

const NOISE = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED']);

/** A dropped connection or a stream ended early: the other end's doing, not a fault in TOMLIN. */
export function networkNoise(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (NOISE.has(code) || code.startsWith('ERR_STREAM_'));
}

export class LastChance {
  /** Faults that were not network noise, since TOMLIN started. */
  faults = 0;
  noise = 0;
  private told = false;

  /** 'noise': count only; 'tell': log it and show the notice (the first real fault); 'log': log it (told already). */
  take(e: unknown): 'noise' | 'tell' | 'log' {
    if (networkNoise(e)) {
      this.noise++;
      return 'noise';
    }
    this.faults++;
    if (this.told) return 'log';
    this.told = true;
    return 'tell';
  }
}
