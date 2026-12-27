// What the link door (src/jobrun/node.ts, /worker/agents) and the keep-awake timer need from the agents part of the
// server (src/server/agents.ts), without importing it: the server fills these in when it starts.
export const agentDoor: {
  /**
   * An admin PC's ask over the link: list, save, delete, pause, run, stop, allow, reports, report, and unlinked (that
   * admin PC removed this PC: the jobs it set here end). `link`: the link it came on (its keep) and the admin PCs'
   * links there are now.
   */
  handle: (body: Record<string, unknown>, link?: { keep: string; hosts: string[] }) => Promise<{ status: number; body: unknown }>;
  /** Agent runs going now: Windows is kept awake while there is one (src/keepawake.ts). */
  running: number;
  /**
   * The link of an admin PC removed on this PC (`gone`), with the admin PCs' links left: the jobs it set end.
   * `pauseOwn` false (the look at start): only jobs of links that are gone are dropped, none of this PC's own paused.
   */
  linkGone: (gone: string, left: string[], pauseOwn?: boolean) => Promise<number>;
  /** The links of the admin PCs linked to this PC now; null until src/jobrun/node.ts has read them at start. */
  hostLinks: () => string[] | null;
} = {
  handle: async () => ({ status: 503, body: { error: 'Agents are not started on this PC yet.' } }),
  running: 0,
  linkGone: async () => 0,
  hostLinks: () => null,
};

let read = false;
let readNow: () => void = () => undefined;
const readSoon = new Promise<void>(r => (readNow = r));
/** The links are read (src/jobrun/node.ts startShare, even when share.json could not be read): linked jobs go on. */
export function linksAreRead(): void {
  read = true;
  readNow();
}
/** Waits for the links to be read, at most `ms`: true once they are, false at the cap. */
export function linksWait(ms: number): Promise<boolean> {
  if (read) return Promise.resolve(true);
  return new Promise(r => {
    const t = setTimeout(() => r(false), ms);
    void readSoon.then(() => { clearTimeout(t); r(true); });
  });
}

/**
 * The admin PCs' links left once the link `keep` ends: only one link of that keep goes, so another link with the same
 * keep (a backups claim makes one) still counts as there, and the jobs it set stay. Pure.
 */
export function hostsLeft(hosts: readonly string[], keep: string): string[] {
  const i = hosts.indexOf(keep);
  return i < 0 ? [...hosts] : [...hosts.slice(0, i), ...hosts.slice(i + 1)];
}

/** What telling a PC its link ended came to: `failed`, jobs of an older PC that could not be paused (they still run). */
export interface Ended { how: 'ended' | 'paused' | 'none'; count: number; failed: number }

/** Remove's words for it (src/jobrun/linking.ts), '' when that PC ended the jobs itself. `name`: that PC's name. */
export function removeNote(name: string, e: { how: string; count: number; failed?: number }): string {
  const jobs = (n: number) => `${n} standing job${n === 1 ? ' was' : 's were'}`;
  if (e.how === 'none') return `"${name}" did not answer, so the standing jobs this PC set there could not be ended now: it is told to end them when it is next on (or remove this PC under Network on that PC).`;
  if (e.how !== 'paused') return '';
  const failed = e.failed ?? 0;
  return `Its TOMLIN is older, so it cannot tell whose standing jobs are whose: ${jobs(e.count)} paused there, not deleted.${failed ? ` ${failed} could not be paused and still run there: pause or delete ${failed === 1 ? 'it' : 'them'} on that PC.` : ''} To delete them, update TOMLIN on that PC and remove this PC under Network there, then delete them on its Agents page (a PC still linked to an admin PC leaves its jobs to it).`;
}

/**
 * The admin PC removing a linked PC: that PC is told to end the jobs this PC set there (`post` asks its /worker/agents).
 * A PC older than "unlinked" does not know it and cannot tell whose jobs are whose (a node keeps up to 10 admin links,
 * and may have jobs of its own): each of its jobs not paused already is paused instead, which its owner or an admin PC
 * can undo. `how`: 'ended' (that PC ended them), 'paused' (an older PC: paused) or 'none' (it did not answer: it is off,
 * and its jobs end when its own Network removes the link, or are not run while the link is gone there).
 * All of it is held to one deadline (`ms`), so Remove never waits long on a slow PC: the pauses are asked at once, and
 * `signal` is passed to each ask so it can stop.
 */
export async function endLinkedThere(post: (b: Record<string, unknown>, signal?: AbortSignal) => Promise<{ status: number; body: any }>, ms = 15_000): Promise<Ended> {
  const stop = new AbortController();
  let paused = 0;
  let asked = 0;
  let older = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(r => { timer = setTimeout(() => { stop.abort(); r('late'); }, ms); });
  const work = (async (): Promise<Ended> => {
    const said = await post({ action: 'unlinked' }, stop.signal);
    if (said.status === 200) return { how: 'ended', count: Number(said.body?.ended) || 0, failed: 0 };
    // 400 or 404 ("That job is not here any more"): a TOMLIN from before "unlinked".
    if (said.status !== 400 && said.status !== 404) return { how: 'none', count: 0, failed: 0 };
    const list = await post({ action: 'list' }, stop.signal);
    if (list.status !== 200 || !Array.isArray(list.body?.jobs)) return { how: 'none', count: 0, failed: 0 };
    older = true;
    const ids = (list.body.jobs as { id?: unknown; paused?: unknown }[]).filter(j => j.paused !== true).map(j => j.id).filter((x): x is string => typeof x === 'string');
    asked = ids.length;
    await Promise.all(ids.map(job => post({ action: 'pause', job, paused: true }, stop.signal).then(r => { if (r.status === 200) paused++; }, () => undefined)));
    return { how: 'paused', count: paused, failed: asked - paused };
  })().catch(() => ({ how: 'none' as const, count: 0, failed: 0 }));
  try {
    const got = await Promise.race([work, late]);
    // Out of time: what was paused so far is said; nothing at all, as not answered.
    return got === 'late' ? (older ? { how: 'paused', count: paused, failed: asked - paused } : { how: 'none', count: 0, failed: 0 }) : got;
  } finally {
    clearTimeout(timer);
  }
}
