// Work in progress on a linked PC that an update would interrupt (the new version starts there in the same window, so
// whatever runs there ends): said before "Update it" or "Update all" sends anything, with two choices, Update now anyway
// and Update once it's done. Only what this PC already knows or that PC's existing doors say is read: its hello (its
// line, a model loading, a model answering), its downloads list, its speed test and runner tests, its agents' runs, the
// transfers between this PC and it, and the answers this PC is waiting for from it. What a PC does not say (an older
// TOMLIN without that door) is simply not listed. Pure: the words and the waiting list's rules; src/jobrun/copies.ts
// asks the PCs and keeps the list. Tested in test/updatebusy.test.ts.

/** An answer this PC is waiting for from that PC now (src/jobrun/links.ts asksTo). */
export interface AskNow {
  /** The chat it is for (its title); '' when it is not a chat. */
  chat: string;
  /** A job's step (its project is the job). */
  job: boolean;
  /** Work from the queue with no job: an agent's run. */
  agent: boolean;
}

/** What is known about one linked PC now; every part may be missing (not asked, not answered, an older TOMLIN). */
export interface Signs {
  /** Its line (src/nodeline.ts): how many answers run and wait there. */
  line?: { running: number; waiting: number } | null;
  /** A chat model it is loading now. */
  loading?: { name: string } | null;
  /** Its shared models, each marked when it answers or draws now. */
  models?: { name: string; busy?: boolean; kind?: string }[] | null;
  /** Its own downloads list (/worker/dl-queue). */
  downloads?: { name: string; state: string; got?: number; bytes?: number }[] | null;
  /** The transfers between this PC and it (src/carry.ts Transfers), the update itself left out. */
  transfers?: { kind: string; what: string; state: string; done?: number; bytes?: number }[] | null;
  /** The answers this PC waits for from it. */
  asks?: AskNow[] | null;
  /** Its speed test (/worker/tune-state): the model's name while one runs. */
  speedTest?: string | null;
  /** Its runner tests (/worker/tune-runner-test-state, -check-state): true while one runs. */
  runnerTest?: boolean;
  /** Its agents' runs going now (/worker/agents list): each run's name. */
  agentRuns?: string[] | null;
}

const pct = (done: unknown, bytes: unknown) => (Number(bytes) > 0 && Number(done) >= 0 ? ` (${Math.min(100, Math.floor((Number(done) / Number(bytes)) * 100))}%)` : '');
const short = (s: unknown, max = 60) => {
  const t = String(s ?? '').replace(/[\u0000-\u001f]+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** A transfer's words: what goes which way. */
const TRANSFER: Record<string, (what: string) => string> = {
  copy: w => `copying ${w} from it`,
  send: w => `sending ${w} to it`,
  move: w => `moving ${w} to it`,
  backup: () => 'keeping a restore point of this PC on it',
  bring: w => `bringing back the restore point ${w} from it`,
  projects: () => 'backing up your projects to it',
  restore: () => 'bringing your projects back from it',
  fetch: w => `downloading ${w} there`,
  runner: w => `sending the runner ${w} to it`,
  linux: () => 'its Linux updates',
  pull: w => `updating this PC to ${w} from it`,
};

/**
 * What is in progress there, each as a few plain words ("downloading Qwen4-32B (40%)", "answering in chat "Blog""),
 * the most telling first; empty when nothing known is in progress.
 */
export function inProgress(s: Signs): string[] {
  const out: string[] = [];
  const downloads = (s.downloads ?? []).filter(x => x && (x.state === 'running' || x.state === 'waiting'));
  const running = downloads.find(x => x.state === 'running') ?? downloads[0];
  if (running) {
    const more = downloads.length - 1;
    out.push(`downloading ${short(running.name)}${running.state === 'running' ? pct(running.got, running.bytes) : ''}${more > 0 ? ` and ${more} more in its downloads list` : ''}`);
  }
  // A download this PC asked for is in that PC's list already: said once, from the list.
  for (const t of (s.transfers ?? []).filter(x => x && x.state === 'working' && x.kind !== 'update' && !(x.kind === 'fetch' && running))) {
    out.push(`${(TRANSFER[t.kind] ?? (w => `a transfer of ${w}`))(short(t.what))}${pct(t.done, t.bytes)}`);
  }
  const asks = s.asks ?? [];
  const chats = [...new Set(asks.map(a => short(a.chat, 40)).filter(Boolean))];
  for (const c of chats.slice(0, 3)) out.push(`answering in chat "${c}"`);
  if (chats.length > 3) out.push(`answering in ${chats.length - 3} more chats`);
  if (asks.some(a => !a.chat && a.job)) out.push('working on a job step');
  if (asks.some(a => !a.chat && !a.job && a.agent)) out.push('answering for an agent run started here');
  if (asks.some(a => !a.chat && !a.job && !a.agent)) out.push('answering for this PC');
  // Its line counts every answer there: what this PC does not account for is someone else's (another linked PC, a guest).
  const line = s.line ? Math.max(0, s.line.running) + Math.max(0, s.line.waiting) : 0;
  const others = line - asks.length;
  const busyModels = (s.models ?? []).filter(m => m && m.busy);
  if (others > 0) out.push(asks.length ? `answering ${others} more ${others === 1 ? 'request' : 'requests'} in its line` : `answering ${others} ${others === 1 ? 'request' : 'requests'} in its line`);
  else if (!asks.length && busyModels.length) out.push(`${busyModels[0].kind === 'image' ? 'drawing with' : 'answering with'} ${short(busyModels[0].name, 40)}`);
  if (s.loading?.name) out.push(`loading ${short(s.loading.name, 40)}`);
  for (const r of (s.agentRuns ?? []).slice(0, 2)) out.push(`running its agent "${short(r, 40)}"`);
  if ((s.agentRuns ?? []).length > 2) out.push(`running ${(s.agentRuns ?? []).length - 2} more of its agents`);
  if (s.speedTest) out.push(`a speed test of ${short(s.speedTest, 40)}`);
  if (s.runnerTest) out.push('a runner test');
  return out;
}

/** "Worker PC has work in progress an update would interrupt: downloading Qwen4 (40%), answering in chat "Blog"." */
export function busyWords(name: string, items: string[]): string {
  return `${name} has work in progress an update would interrupt: ${items.join(', ')}.`;
}

const pcs = (n: number) => `${n} ${n === 1 ? 'PC' : 'PCs'}`;

/**
 * Update all's summary: "2 PCs are updating now. 1 PC has work in progress that an update would interrupt: Worker PC
 * (downloading …)." `failed`: the PCs it could not start on, each with its reason.
 */
export function allWords(o: { started: number; busy: { name: string; items: string[] }[]; failed?: string[] }): string {
  const parts: string[] = [];
  if (o.started) parts.push(`${pcs(o.started)} ${o.started === 1 ? 'is' : 'are'} updating now.`);
  if (o.busy.length) parts.push(`${pcs(o.busy.length)} ${o.busy.length === 1 ? 'has' : 'have'} work in progress that an update would interrupt: ${o.busy.map(b => `${b.name} (${b.items.join(', ')})`).join('; ')}.`);
  if (o.failed?.length) parts.push(`Not started on ${o.failed.join(' ')}`);
  return parts.join(' ') || 'No linked PC was updated.';
}

// ---- "Update once it's done": the ask is kept on this PC and that PC looked at again until nothing is in progress ----

/** That PC is looked at again this often. */
export const LATER_EVERY_MS = 30_000;
/** A waiting ask gives up after this long. */
export const LATER_GIVE_UP_MS = 24 * 3600_000;

export interface Later {
  pc: string;
  pcName: string;
  /** When "Update once it's done" was pressed (ms). */
  since: number;
  /** What holds it now, as last seen. */
  doing: string[];
  /** Why it ended without updating ('' while it waits); kept until Stop or the next ask. */
  ended: string;
}

/** What one look at that PC found. */
export type Look =
  /** It does not answer: it may be off, and is looked at again. */
  | { state: 'off' }
  /** It runs this version already. */
  | { state: 'current' }
  /** It cannot be updated from here now (in use by its owner, a tick taken off): why, in words. */
  | { state: 'cannot'; why: string }
  | { state: 'busy'; items: string[] }
  | { state: 'free' };

/** What a waiting ask does after a look: wait on, start the update, or end with words (`drop`: nothing left to say). */
export function laterStep(l: Later, look: Look, now: number): { act: 'wait'; doing: string[] } | { act: 'start' } | { act: 'end'; said: string; drop?: boolean } {
  if (look.state === 'current') return { act: 'end', said: '', drop: true };
  if (look.state === 'free') return { act: 'start' };
  if (now - l.since >= LATER_GIVE_UP_MS) {
    const what = look.state === 'busy' ? `it still had work in progress (${look.items.join(', ')})` : look.state === 'off' ? 'it was off or not answering' : look.why;
    return { act: 'end', said: `${l.pcName} was not updated: TOMLIN waited 24 hours for it and gave up, because ${what}. Press Update it to try again.` };
  }
  return { act: 'wait', doing: look.state === 'busy' ? look.items : look.state === 'off' ? ['it is off or not answering now'] : [look.why] };
}

/** The waiting line on that PC's card: "Waiting to update: it starts by itself once nothing is in progress there (now: …)." */
export function laterWords(l: Pick<Later, 'doing' | 'ended'>): string {
  if (l.ended) return l.ended;
  return `Waiting to update: it starts by itself once nothing is in progress there${l.doing.length ? ` (now: ${l.doing.join(', ')})` : ''}. Looked at every 30 seconds, for up to 24 hours.`;
}
