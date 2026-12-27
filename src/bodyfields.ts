// Three small readers for a request's fields (T78), used first where the sender is another PC (src/jobrun/doors/,
// src/server/backups.ts): Number('') is 0 and String(undefined) is "undefined", so a field left out or sent empty was
// read as file 0 or the word "undefined". Good input reads exactly as before. No imports: any file can use them.

/** Text from a request, at most `max` characters: a string as it is, a finite number as its digits, anything else ''. */
export function text(v: unknown, max: number): string {
  if (typeof v === 'string') return v.slice(0, max);
  if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, max);
  return '';
}

/**
 * A whole number from a request: a safe integer, or one written as digits (with a minus sign at most). Anything else,
 * the empty text included (Number('') is 0), is NaN, which every range check refuses.
 */
export function int(v: unknown): number {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : NaN;
  if (typeof v === 'string' && /^\s*-?\d{1,15}\s*$/.test(v)) return Number(v);
  return NaN;
}

/** `v` when it is one of `list`, else `dflt` (undefined without one). */
export function oneOf<T extends string>(v: unknown, list: readonly T[]): T | undefined;
export function oneOf<T extends string>(v: unknown, list: readonly T[], dflt: T): T;
export function oneOf<T extends string>(v: unknown, list: readonly T[], dflt?: T): T | undefined {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : dflt;
}
