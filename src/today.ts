// Today's date for a model: no model knows it, so a web look-up could not tell what is new (found 4 Dec 2026: "latest
// release" was answered from training, and searches carried old years).

/** The clock the date line reads: a test puts its own in. */
export const clock = { now: (): Date => new Date() };

/**
 * One short line for the system turn of a chat answer: the day, the date and this PC's time zone, in plain words
 * ("Today is Friday 4 December 2026 (time zone Australia/Sydney, UTC+11:00)."). `zone`: a time zone name in place of
 * this PC's own.
 */
export function todayLine(now: Date = clock.now(), zone?: string): string {
  let tz = zone;
  try {
    tz ||= Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    // No zone known: UTC below.
  }
  const parts = (z: string | undefined) => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZoneName: 'longOffset', ...(z ? { timeZone: z } : {}) }).formatToParts(now);
  let p: Intl.DateTimeFormatPart[];
  try {
    p = parts(tz);
  } catch {
    // A zone name this Node does not know.
    tz = 'UTC';
    p = parts(tz);
  }
  const of = (type: string) => p.find(x => x.type === type)?.value ?? '';
  // "GMT+11:00" is said as "UTC+11:00", and plain "GMT" as "UTC".
  const offset = of('timeZoneName').replace(/^GMT/, 'UTC');
  const where = tz && tz !== 'UTC' && offset ? `time zone ${tz}, ${offset}` : 'UTC';
  return `Today is ${of('weekday')} ${of('day')} ${of('month')} ${of('year')} (${where}).`;
}
