/**
 * What an answer looked like as it reached this PC, beside the runner's own writing speed (review C4): a linked PC's
 * answer as its stream came in, and a Max answer as this PC's runner sent its word-pieces.
 *
 * A runner reports how fast it wrote. That number never shows the pacing, the network or a stall in between: a slow
 * runner shows as low tok/s; slow delivery shows as fine tok/s with long gaps here. Every time is taken on this PC's
 * own clock (one that only goes forward), never set against the other PC's. Pure apart from the clock, so the figures
 * can be tested.
 */
import type { StreamBytes } from './link.ts';

export interface Delivery {
  /** Seconds from the ask to the first words here (one decimal). */
  firstWord: number;
  /** How many `text` events came in (a Max answer: word-pieces from the runner). */
  events: number;
  /** The longest wait between two `text` events, in seconds (two decimals). */
  longestGap: number;
  /** The 95th-percentile wait between `text` events, in seconds (two decimals). */
  p95Gap: number;
  /** Bytes of the stream's body as they came on the link, sealed, every reconnect included; 0 for a model here. */
  bytes: number;
  /** The same once the link opened them (event stream as read here). */
  opened?: number;
  /** Seconds from the end of the stream here (that PC's done, or the runner's last piece) to this PC's done to the page. */
  after?: number;
}

/** The figures as counted, with when the stream ended here (ms on the same clock), for `after`. */
export interface DeliveryRead extends Delivery {
  endedAt: number;
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;

/** The value at the given share (0..1) of numbers already sorted, nearest rank; 0 for none. */
const atShare = (sorted: ArrayLike<number>, share: number): number => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]! : 0);

/** The value at the given share (0..1) of a list of numbers, nearest rank; 0 for none. */
export function percentile(values: number[], share: number): number {
  return atShare([...values].sort((a, b) => a - b), share);
}

/** The clock the figures are timed by: it only goes forward, so a PC clock put right part way is never a gap. */
const steady = () => performance.now();

/** One answer's delivery as it is counted (deliveryWatch). */
export type Watch = ReturnType<typeof deliveryWatch>;

/**
 * Counts one answer's delivery: started when it is asked, fed each text event (`t`: its time, when the caller already
 * read the clock; `gap` false: the wait before it is not a gap, as after a round of tool calls), the byte counts of
 * each stream read for it, and the end.
 */
export function deliveryWatch(now: () => number = steady) {
  const began = now();
  let first = 0;
  let last = 0;
  let events = 0;
  let ended = 0;
  const gaps: number[] = [];
  const counts: StreamBytes[] = [];
  return {
    /** A `text` event arrived. */
    text(t = now(), gap = true) {
      events++;
      if (!first) first = t;
      else if (gap) gaps.push(t - last);
      last = t;
    },
    /** A stream read for this answer (each reconnect is another): its bytes are added as they are read. */
    bytes(count: StreamBytes | undefined) {
      if (count) counts.push(count);
    },
    /** The stream said done (or the runner finished): the time `after` is counted from. */
    done(t = now()) {
      ended = t;
    },
    /** The figures so far; null when no words came. */
    result(): DeliveryRead | null {
      if (!events) return null;
      // Sorted as numbers without a compare call: tens of thousands of a Max answer's gaps in a few ms.
      const sorted = Float64Array.from(gaps).sort();
      const wire = counts.reduce((n, c) => n + c.wire, 0);
      const opened = counts.reduce((n, c) => n + c.opened, 0);
      return {
        firstWord: round((first - began) / 1000, 1),
        events,
        longestGap: round((sorted.at(-1) ?? 0) / 1000, 2),
        p95Gap: round(atShare(sorted, 0.95) / 1000, 2),
        bytes: wire,
        ...(opened ? { opened } : {}),
        endedAt: ended || now(),
      };
    },
  };
}

/** The figures to keep with the line, without the time it ended. */
export function forLine(read: DeliveryRead): Delivery {
  const { endedAt: _, ...del } = read;
  return del;
}

/** The figures for the done event and the log: `after` counted to now, on the same clock as the watch's. */
export function finished(read: DeliveryRead, now = steady()): Delivery {
  return { ...forLine(read), after: round(Math.max(0, now - read.endedAt) / 1000, 2) };
}

/** A size said plainly: bytes, KB or MB. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${round(bytes / (1024 * 1024), 1)} MB`;
}

/**
 * The log line: the runner's own writing speed beside what reached this PC. `here`: a Max answer, written by this PC's
 * runner (its word-pieces as they were read here), not a linked PC's stream.
 */
export function deliveryWords(label: string, written: number, del: Delivery, here = false): string {
  const speed = written > 0 ? `wrote at ${round(written, 1)} word-pieces/s${here ? '' : ' there'}` : 'gave no speed';
  const got = here ? '' : `, ${sizeWords(del.bytes)} received${del.opened ? ` (${sizeWords(del.opened)} once opened)` : ''}`;
  const after = del.after !== undefined ? `, done here ${del.after} s after ${here ? 'the runner finished' : 'that PC said done'}` : '';
  return `${label}: ${speed}; here, first word after ${del.firstWord} s, ${del.events} ${here ? 'word-pieces' : 'text events'}, largest gap ${del.longestGap} s, 95% of gaps under ${del.p95Gap} s${got}${after}`;
}
