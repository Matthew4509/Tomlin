// What apps say they use on this PC (2.4.2, POST /app/v1/pcs/using): an app of this PC that holds this PC, or an app
// on a linked host that holds this PC there (sent here by /worker/app-use). Shown under "TOMLIN is using" on a node's
// lock screen, so the line is true when an app runs its own work here; the callers log what changes. In memory only.
import { USE_FRESH_MS, type AppUse } from './appreserve.ts';

export interface UseLine extends AppUse {
  app: string;
  /** The linked PC whose app says it (its name), or null: an app on this PC. */
  from: string | null;
}

const lines = new Map<string, UseLine>();
const idOf = (from: string | null, app: string) => `${from ?? ''}\u0000${app}`;

/** An app's report kept: 'new' (first, or after it went stale), 'changed' (another "what"), or 'same'. */
export function noteAppUse(line: UseLine, now = Date.now()): 'new' | 'changed' | 'same' {
  const id = idOf(line.from, line.app);
  const was = lines.get(id);
  lines.set(id, line);
  if (!was || now - was.at >= USE_FRESH_MS) return 'new';
  return was.what !== line.what ? 'changed' : 'same';
}

/** An app's report let go (its hold ended). True when there was a fresh one. */
export function endAppUse(from: string | null, app: string, now = Date.now()): boolean {
  const id = idOf(from, app);
  const was = lines.get(id);
  lines.delete(id);
  return !!was && now - was.at < USE_FRESH_MS;
}

/** The fresh reports, oldest first. */
export function appUsesNow(now = Date.now()): UseLine[] {
  for (const [id, l] of lines) if (now - l.at >= USE_FRESH_MS) lines.delete(id);
  return [...lines.values()].sort((a, b) => a.at - b.at);
}

/** For tests: forget every report. */
export const clearAppUse = () => lines.clear();

const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;

/** 'Seed miner (from Desk) is using: CPU 40% · GPU 95% · 6.0 GB of card memory: "frames 1-200"'. */
export function appUseWords(l: Pick<UseLine, 'app' | 'from' | 'cpu' | 'gpu' | 'vramMb' | 'what'>): string {
  const parts = [l.cpu === null ? '' : `CPU ${l.cpu}%`, l.gpu === null ? '' : `GPU ${l.gpu}%`, l.vramMb === null ? '' : `${gb(l.vramMb)} of card memory`].filter(Boolean);
  return `${l.app}${l.from ? ` (from ${l.from})` : ''} is using: ${parts.join(' · ')}${l.what ? `: "${l.what}"` : ''}`;
}

/** The door a host sends its app's use report through, to the linked PC it is about (a host's door only). */
export const APP_USE_DOOR = '/worker/app-use';

/**
 * TOMLIN's own work (a chat, an agent, a job step) is about to use `pc` ('here' or a linked PC's id): an app holding
 * it for its own work is asked to give it back first (src/server/apps.ts sets this; until then nothing waits).
 */
export type PcWanted = (pc: string, forWhat: string, stage: (text: string) => void, signal: AbortSignal) => Promise<void>;
let wanted: PcWanted = async () => undefined;
export const setPcWanted = (f: PcWanted) => { wanted = f; };
export const pcWanted: PcWanted = (pc, forWhat, stage, signal) => wanted(pc, forWhat, stage, signal);
