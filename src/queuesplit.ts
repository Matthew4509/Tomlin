// Split the queue (the Queue page): a staff member with work waiting behind the one running can have other PCs that
// hold the same model file take the next waiting item whenever they are free. Each PC ticked loads that staff
// member's model there (remote:<pc>:<file>) and answers as them; the answers come back in the same chats. Pure: who
// can be shared with, the card's rows, and the lanes an item may start on. The server (src/server/queuesplit.ts) reads
// the linked PCs and keeps the shares in data/queue.json beside the items.
// v1: chat messages only. Two messages of one chat are never answered at once (each answer reads the one before).

/** One PC a staff member's queue is shared with: its lane ('here' or 'pc:<id>'), the model ref used there, its name. */
export interface ShareLane {
  lane: string;
  ref: string;
  name: string;
}

export interface Share {
  staff: string;
  lanes: ShareLane[];
  since: string;
}

/** The most PCs one share holds (more than any network TOMLIN knows of today). */
export const SHARE_MOST = 16;

const LANE = /^(here|pc:[\w-]{1,40})$/;
const cleanStr = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : undefined);

/** The shares as read from disk: anything unknown left out, one share per staff member. */
export function cleanShares(raw: unknown): Share[] {
  const out: Share[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const s = r && typeof r === 'object' ? (r as Record<string, unknown>) : null;
    const staff = typeof s?.staff === 'string' && /^[\w-]{1,40}$/.test(s.staff) ? s.staff : '';
    if (!staff || out.some(x => x.staff === staff)) continue;
    const lanes: ShareLane[] = [];
    for (const l of Array.isArray(s!.lanes) ? s!.lanes : []) {
      const x = l && typeof l === 'object' ? (l as Record<string, unknown>) : null;
      const lane = typeof x?.lane === 'string' && LANE.test(x.lane) ? x.lane : '';
      const ref = cleanStr(x?.ref, 400);
      if (!lane || !ref || lanes.some(y => y.lane === lane)) continue;
      lanes.push({ lane, ref, name: cleanStr(x?.name, 80) ?? 'a linked PC' });
    }
    if (lanes.length) out.push({ staff, lanes: lanes.slice(0, SHARE_MOST), since: cleanStr(s!.since, 40) ?? new Date(0).toISOString() });
  }
  return out;
}

/**
 * The other lanes a waiting item may start on: the lanes of its staff member's share, leaving out its own PC. Empty for
 * an item that is not a chat message, or whose staff member's queue is not shared.
 */
export function choicesFor(it: { kind: string }, staffId: string | undefined, home: string[], shares: Share[]): ShareLane[] {
  if (it.kind !== 'chat' || !staffId) return [];
  const s = shares.find(x => x.staff === staffId);
  return s ? s.lanes.filter(l => !home.includes(l.lane)) : [];
}

/**
 * The share lanes a message may start on now: this PC, or a linked PC that answers (`ok`: its lanes, 'pc:<id>'). A PC
 * that is off, or no longer linked, is left out, so a message never starts there only to fail and go back (planner
 * audit PQ4).
 */
export function lanesNow(choices: ShareLane[], ok: Set<string>): ShareLane[] {
  return choices.filter(l => l.lane === 'here' || ok.has(l.lane));
}

// ---- The card ----

/** What is known of one place for the card: this PC or a linked PC, and what it holds of the staff member's model. */
export interface PlaceIn {
  lane: string;
  name: string;
  /** Answers now. */
  ok: boolean;
  /** has: the same file (name and size); different: a file of that name with another size; none; unknown (with why). */
  state: 'has' | 'different' | 'none' | 'unknown';
  why?: string;
  /** The model's ref there when it has it (remote:<pc>:<file>, or the file's id on this PC). */
  ref?: string;
  /** That PC's measured speed for the model (tok/s), or null. */
  tps?: number | null;
}

export interface SplitRow {
  lane: string;
  name: string;
  /** Can be ticked. */
  can: boolean;
  ticked: boolean;
  /** "59.3 tok/s", "? (not measured)", or why it cannot be ticked. */
  words: string;
  ref?: string;
}

const gb = (bytes: number) => (bytes > 0 ? `${(bytes / 1e9).toFixed(bytes >= 10e9 ? 0 : 1)} GB` : 'size not known');

/** One row per other PC: tickable when it holds the same file and answers now, greyed with the reason otherwise. */
export function splitRows(places: PlaceIn[], o: { home: string; bytes: number; shared: string[] }): SplitRow[] {
  return places.filter(p => p.lane !== o.home).map(p => {
    const base = { lane: p.lane, name: p.name, ticked: false };
    if (p.state === 'has' && p.ref) {
      if (!p.ok) return { ...base, can: false, words: 'Off now: nothing can run there.' };
      const words = typeof p.tps === 'number' && p.tps > 0 ? `${p.tps.toFixed(1)} tok/s` : '? (not measured)';
      return { ...base, can: true, ticked: o.shared.includes(p.lane), words, ref: p.ref };
    }
    if (p.state === 'different') return { ...base, can: false, words: 'Has a file of that name with another size: not the same model.' };
    if (p.state === 'unknown') return { ...base, can: false, words: `Not known: ${p.why || 'it did not say which models it holds'}.` };
    return { ...base, can: false, words: `No copy of this model (${gb(o.bytes)}): copy it there first.` };
  });
}

/** The items of one staff member the card counts: chat messages waiting and running, and in how many chats. */
export function waitingOf(items: { kind: string; state: string; chat?: string }[]): { waiting: number; running: number; chats: number } {
  const mine = items.filter(x => x.kind === 'chat' && (x.state === 'waiting' || x.state === 'running'));
  return { waiting: mine.filter(x => x.state === 'waiting').length, running: mine.filter(x => x.state === 'running').length, chats: new Set(mine.map(x => x.chat ?? '')).size };
}

/** The card shows while the queue is shared, or when 2 or more wait behind the one running (3 waiting with none running yet). */
export function cardShows(n: { waiting: number; running: number }, sharing: boolean): boolean {
  return sharing || n.waiting >= (n.running ? 2 : 3);
}

/** The card's line under its title: what sharing would do now, or why it would not help. */
export function cardLine(n: { waiting: number; running: number; chats: number }, rows: SplitRow[], sharing: string[]): string {
  const lined = `${n.waiting} waiting${n.running ? `, ${n.running} running` : ''}`;
  if (sharing.length) return `${lined}. Shared with ${sharing.join(', ')}: each takes the next waiting message when it is free.`;
  if (n.chats < 2) return `${lined}, all in one chat: its messages are answered one after another, so sharing would not help.`;
  if (!rows.some(r => r.can)) return `${lined}. No other PC can take them now: none holds the same model file and answers.`;
  return `${lined}. Tick the PCs to share with: each loads the same model and takes the next waiting message when it is free.`;
}
