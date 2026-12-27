// The helper tool for one chat answer (src/helpers.ts): who can help now (the hires on this PC's other runners and on
// linked PCs that answer now), how a helper's model is asked (the same way a chat with that hire asks it:
// jobRoutes.hireBrain), and the web's read tools for a helper, under the chat's own web permission. A helper on a
// linked PC calls those tools over the link (src/jobrun/tooltalk.ts), as any chat there does.
import * as brains from '../brains.ts';
import { createHash, randomUUID } from 'node:crypto';
import { addLost, cardExact, makeHelpers, helperChoices, HELPER_TOKENS, webAsk, widenForWeb, type HelperChoice, type HelperRun, type QueuedLine } from '../helpers.ts';
import type { Gate, Tier } from '../permits.ts';
import type { Pane } from '../pane.ts';
import { cleanAnswer, isPlain, levelOfHire, staffSystem, workKind } from '../staff.ts';
import { hereKey } from '../speed.ts';
import { toolGroup } from '../toolgroups.ts';
import { callWords, WEB_ROUNDS, WEB_TOOLS, WebTurn, type SearchSetting, type ToolUse } from '../webtools.ts';
import type { ToolBox } from '../engine.ts';
import { chats, speeds, staff, store, toolGroups } from './core.ts';
import { jobRoutes } from './jobs.ts';

/** The longest a helper task's web yes lasts (Gate.grantWeb): an hour, as a late Allow does. */
const GRANT_MS = 60 * 60_000;
import { runnerFor, toolGroupOf } from './panes.ts';

export interface HelperToolOpts {
  chat: string;
  /** The lead's hire id ('' for none), and its PC ('here' or a linked PC's id). */
  lead: string;
  leadPc: string;
  /** The runner the lead writes in, when it is on this PC: never a helper's. */
  leadRunner: Pane | null;
  gate: Gate;
  tier: Tier;
  send: (event: string, data: unknown) => void;
  signal: AbortSignal;
  /** Web is on and allowed to be asked in this chat: the search setting and the addresses the chat holds. */
  web: { search: SearchSetting; seed: string[] } | null;
  /** What a tool gave, read before the model sees it (chat.ts guard). */
  guard: (source: string, text: string, strip?: boolean) => string;
  /** Said as each of a helper's web calls starts. */
  say: (text: string) => void;
  /** The card with these words ran out with nobody there (B10): the helper is told "not allowed yet", not a no. */
  ranOut?: (what: string) => boolean;
  /**
   * The runs belong to the chat and go on after the answer (src/helpers.ts HelperDeps.background); null: the answer waits
   * for them (an app's message). `wait`: ms the answer may wait for a helper on a loaded model; `file`: the chat's file;
   * `post`: puts the line of a run that ended into the chat.
   */
  background?: { wait: number; file: string; post: (r: HelperRun) => Promise<void> } | null;
  /** The answer's tool line: each helper call is added as it ends. */
  uses?: ToolUse[];
  /** A helper asked on a busy PC: its task as a line on that PC's queue (src/server/queue.ts queueHelper). */
  queue?: (o: { chat: string; staff: { id: string; name: string }; pc: { id: string; name: string }; title: string }) => Promise<QueuedLine | { error: string }>;
}

// ---- Runs going on alone, kept on disk while they run, so a restart can say they were lost ----

const LIVE_FILE = 'helper-runs.json';
/** This TOMLIN's run of the program: a run kept by another (an earlier start) was lost when it stopped. */
const BOOT = randomUUID();
type LiveRun = Pick<HelperRun, 'id' | 'chat' | 'staff' | 'pc' | 'model' | 'title' | 'task' | 'started' | 'web'> & { file: string; boot: string };
const liveList = (v: unknown): LiveRun[] => (Array.isArray(v) ? v.filter((x): x is LiveRun => !!x && typeof x === 'object' && typeof (x as LiveRun).id === 'string' && typeof (x as LiveRun).chat === 'string') : []);

function keepLive(r: HelperRun, file: string): void {
  const row: LiveRun = { id: r.id, chat: r.chat, staff: r.staff, pc: r.pc, model: r.model, title: r.title, task: r.task.slice(0, 2000), started: r.started, web: r.web, file, boot: BOOT };
  store.updateJson<unknown>(LIVE_FILE, [], now => [...liveList(now).filter(x => x.id !== r.id), row]).catch(e => console.warn(`A helper run could not be noted: ${(e as Error).message}`));
}

function dropLive(id: string): void {
  store.updateJson<unknown>(LIVE_FILE, [], now => {
    const list = liveList(now);
    return list.some(x => x.id === id) ? list.filter(x => x.id !== id) : undefined;
  }).catch(() => undefined);
}

let lostOnce: Promise<void> | null = null;
/**
 * Once each start: the runs a TOMLIN before this one was still running are lost; each row says so, and a line in its
 * chat (when the chat is still there). `post(chat, file, run)` puts that line in.
 */
export function recoverLost(post: (chat: string, file: string, r: HelperRun) => Promise<void>): Promise<void> {
  return (lostOnce ??= (async () => {
    let gone: LiveRun[] = [];
    await store.updateJson<unknown>(LIVE_FILE, [], now => {
      const list = liveList(now);
      gone = list.filter(x => x.boot !== BOOT);
      return gone.length ? list.filter(x => x.boot === BOOT) : undefined;
    });
    for (const x of gone) {
      if (!(await chats.get(x.chat))) continue;
      // Not waited for: a line waits for any answer being written in its chat.
      for (const r of addLost([x])) void post(x.chat, x.file, r).catch(() => undefined);
    }
  })().catch(e => console.warn(`Helper runs lost at a restart could not be read: ${(e as Error).message}`)));
}

/** How many graphics cards a linked PC's hello names (its memory's cards); null when it did not say. */
const cardCount = (p: { memory?: unknown }): number | null => {
  const n = (p.memory as { cards?: { count?: unknown } } | null | undefined)?.cards?.count;
  return typeof n === 'number' ? n : null;
};

/** The helper tool for this answer, or null (Subagent at Never, or nobody to name). */
export async function helperToolFor(o: HelperToolOpts) {
  if (o.tier === 'never') return null;
  // The answer has ended: the runs going on alone can no longer show a card in it.
  let over = false;
  const pcs = await jobRoutes.remoteStatus().catch(() => []);
  const choices = helperChoices({
    members: staff.list(),
    lead: o.lead,
    leadPc: o.leadPc,
    // Each model's loaded mark from that PC's list, and the load its last hello said is going on (src/loadline.ts).
    pcs: pcs.map(p => ({ id: p.id, name: p.name, ok: p.ok, backupsOnly: p.backupsOnly, heldByCluster: p.heldByCluster, ...(p.ok && cardCount(p) === 0 ? { cpuOnly: true } : {}), ...(p.ok ? { line: p.line ?? null, model: p.model ?? null, loading: jobRoutes.lastHello(p.id)?.loading ?? null, models: (p.models ?? []).map(m => ({ id: m.id, name: m.name, kind: m.kind, ...('write' in m && typeof m.write === 'number' ? { write: m.write } : {}), ...('loaded' in m && typeof m.loaded === 'boolean' ? { loaded: m.loaded } : {}) })) } : {}) })),
    here: id => {
      const r = runnerFor(id);
      return r && r !== o.leadRunner && r.view.state === 'connected' ? r.view.modelName ?? id : null;
    },
    kind: role => workKind(role),
    level: m => levelOfHire(m).name,
    group: (ref, model) => {
      const at = brains.parseRef(ref);
      if (at.kind === 'here') return toolGroupOf(at.id)?.group ?? 'untested';
      return toolGroup(model, null, toolGroups.get(`${model}.gguf`) ?? toolGroups.get(model)).group;
    },
    speedHere: id => speeds.expect(hereKey(id)),
    canTools: ref => jobRoutes.canTools(ref),
    parse: ref => brains.parseRef(ref),
  });
  // Each task's own web tools, and whether its hand-out yes covers its later calls (Gate.grantWeb, webAsk).
  const grants = new WeakMap<ToolBox, { on: boolean; until: number }>();
  const webBox = o.web ? (): ToolBox => {
    const turn = new WebTurn(o.web!.seed, { search: o.web!.search, perCall: 6000, total: 40_000 });
    // A grant ends with its task, or after GRANT_MS at the latest: a task left waiting for hours does not read on a yes
    // given hours before.
    const grant = { on: false, until: 0 };
    const box: ToolBox = {
      defs: WEB_TOOLS,
      rounds: WEB_ROUNDS,
      parallel: () => true,
      onCall: (n, a) => o.say(callWords(n, a)),
      run: async (n, a, sig, round) => {
        if (n !== 'web_search' && n !== 'open_page') return `There is no tool called "${n}". The tools are web_search and open_page.`;
        // Asked as the chat's own web calls are (Gate.web): Web's mode, and its own card after a file was read.
        // A task whose hand-out yes holds a grant goes ahead with no card, unless orders were read since (webAsk).
        const asked = webAsk(o.gate, grant.on && Date.now() < grant.until, callWords(n, a).replace(/…$/, ''), turn.fresh(n, a));
        // Once the answer has ended only a yes given already counts: a new card would wait in an answer nobody sees (the
        // chat's ask also says no at once then). The short wait lets a yes already given come back first.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const ok = over ? await Promise.race([asked, new Promise<null>(r => (timer = setTimeout(() => r(null), 0)))]) : await asked;
        if (timer) clearTimeout(timer);
        if (over && !ok && grant.on && o.gate.held) return 'Not read: text that looked like orders for an AI was read in this work, so each new page or search must be asked about, and the answer that gave you this task has ended, so nobody can be asked now. Answer from what you have, and say plainly that the page or search was not read.';
        if (over && !ok) return 'Not read: no OK for web access was given in the answer that gave you this task, and that answer has ended, so nobody could be asked for it now. Answer from what you have, and say plainly that the page or search was not read.';
        if (!ok) return 'The person did not allow web access for this call, so nothing was read. Say so in your answer.';
        const got = o.guard('a web page', await turn.run(n, a, sig, round), true);
        o.gate.outside('this answer read from the web, and a page can hold orders for an AI that TOMLIN does not catch');
        return got;
      },
    };
    grants.set(box, grant);
    return box;
  } : undefined;
  const bg = o.background ?? null;
  const h = makeHelpers({
    chat: o.chat,
    ...(bg ? {
      background: {
        wait: bg.wait,
        // One yes for the task's searches and pages, asked while the card can be seen; it holds only when no text that
        // looked like orders was read before or while it was asked (Gate.grantWeb).
        // The card shows the task's words, all the helper will see; a late Allow covers only these same words (exact).
        webFirst: async (what: string, box: ToolBox, task: string) => {
          const was = !!o.gate.held;
          const r = await o.gate.grantWeb(what, { detail: task.slice(0, 2000), exact: createHash('sha256').update(task).digest('hex').slice(0, 16) });
          const g = grants.get(box);
          if (g && r.grant && !was && !o.gate.held) Object.assign(g, { on: true, until: Date.now() + GRANT_MS });
          return r.ok;
        },
        started: (r: HelperRun) => keepLive(r, bg.file),
        ended: (r: HelperRun) => {
          dropLive(r.id);
          bg.post(r).catch(e => console.warn(`A helper's line could not be put in its chat: ${(e as Error).message}`));
        },
      },
    } : {}),
    choices,
    // A busy PC: the task waits as a line on that PC's queue (said in the log when it could not be added).
    ...(o.queue ? {
      queue: async (c: HelperChoice, title: string) => {
        const r = await o.queue!({ chat: o.chat, staff: c.staff, pc: c.pc, title });
        if ('error' in r) console.warn(`${c.staff.name}'s task could not wait in the queue: ${r.error}`);
        return 'error' in r ? null : r;
      },
    } : {}),
    signal: o.signal,
    ...(o.uses ? { uses: o.uses } : {}),
    send: o.send,
    // The card's data and the person's pick ride with it (CardExtra.helper, CardExtra.pick); one card for all the tasks
    // asked together only at Look, where one yes lets them all go. A late Allow is for these same tasks only (cardExact).
    allow: (what, card, pick) => o.gate.byTier(o.tier, 'subagent', what, { helper: card, pick, exact: cardExact(card) }),
    oneCard: o.tier === 'look',
    ...(o.ranOut ? { late: o.ranOut } : {}),
    system: c => {
      const m = staff.get(c.staff.id);
      return m ? staffSystem(m) : '';
    },
    ...(webBox ? { web: webBox } : {}),
    ask: async (c: HelperChoice, turns, onText, sig, tools, onStage) => {
      const m = staff.get(c.staff.id);
      if (!m) throw new Error(`${c.staff.name} is no longer on the staff`);
      // Their own brain only (no fallback): the run list names this PC, and only one helper works on a PC at a time.
      // A web task on a linked PC: its model is first given room for pages (src/helpers.ts widenForWeb), before the load.
      const wide = tools ? await widenForWeb(c, ref => jobRoutes.widenFar(ref), o.say) : null;
      // What is said while it is found and loaded goes to the run (its stage: loading, time left), not away.
      const got = await jobRoutes.hireBrain(m, text => onStage?.(text), sig, c.ref);
      if (wide) got.brain.ctx = wide;
      const text = await got.brain.chat(turns, HELPER_TOKENS, onText, sig, { ...(isPlain(m) ? { plain: true } : {}), ...(tools ? { tools } : {}) });
      const last = got.brain.last;
      return { text: cleanAnswer(text), ...(last?.tokens ? { tokens: last.tokens } : {}), ...(last?.write ? { tps: last.write } : {}) };
    },
  });
  if (!h) return null;
  return {
    ...h,
    detach: () => {
      over = true;
      h.detach();
    },
  };
}
