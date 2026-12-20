// The helper tool for one chat answer (src/helpers.ts): who can help now (the hires on this PC's other runners and on
// linked PCs that answer now), how a helper's model is asked (the same way a chat with that hire asks it:
// jobRoutes.hireBrain), and the web's read tools for a helper, under the chat's own web permission. A helper on a
// linked PC calls those tools over the link (src/jobrun/tooltalk.ts), as any chat there does.
import * as brains from '../brains.ts';
import { makeHelpers, helperChoices, HELPER_TOKENS, type HelperChoice } from '../helpers.ts';
import type { Gate, Tier } from '../permits.ts';
import type { Pane } from '../pane.ts';
import { cleanAnswer, isPlain, levelOfHire, staffSystem, workKind } from '../staff.ts';
import { hereKey } from '../speed.ts';
import { toolGroup } from '../toolgroups.ts';
import { callWords, WEB_ROUNDS, WEB_TOOLS, WebTurn, type SearchSetting } from '../webtools.ts';
import type { ToolBox } from '../engine.ts';
import { speeds, staff, toolGroups } from './core.ts';
import { jobRoutes } from './jobs.ts';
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
}

/** The helper tool for this answer, or null (Subagent at Never, or nobody to name). */
export async function helperToolFor(o: HelperToolOpts) {
  if (o.tier === 'never') return null;
  const pcs = await jobRoutes.remoteStatus().catch(() => []);
  const choices = helperChoices({
    members: staff.list(),
    lead: o.lead,
    leadPc: o.leadPc,
    pcs: pcs.map(p => ({ id: p.id, name: p.name, ok: p.ok, backupsOnly: p.backupsOnly, heldByCluster: p.heldByCluster, ...(p.ok ? { line: p.line ?? null, model: p.model ?? null, models: (p.models ?? []).map(m => ({ id: m.id, name: m.name, kind: m.kind, ...('write' in m && typeof m.write === 'number' ? { write: m.write } : {}) })) } : {}) })),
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
  const webBox = o.web ? (): ToolBox => {
    const turn = new WebTurn(o.web!.seed, { search: o.web!.search, perCall: 6000, total: 40_000 });
    return {
      defs: WEB_TOOLS,
      rounds: WEB_ROUNDS,
      parallel: () => true,
      onCall: (n, a) => o.say(callWords(n, a)),
      run: async (n, a, sig, round) => {
        if (n !== 'web_search' && n !== 'open_page') return `There is no tool called "${n}". The tools are web_search and open_page.`;
        // Asked as the chat's own web calls are (Gate.web): Web's mode, and its own card after a file was read.
        if (!(await o.gate.web(callWords(n, a).replace(/…$/, ''), turn.fresh(n, a)))) return 'The person did not allow web access for this call, so nothing was read. Say so in your answer.';
        const got = o.guard('a web page', await turn.run(n, a, sig, round), true);
        o.gate.outside('this answer read from the web, and a page can hold orders for an AI that TOMLIN does not catch');
        return got;
      },
    };
  } : undefined;
  return makeHelpers({
    chat: o.chat,
    choices,
    signal: o.signal,
    send: o.send,
    allow: what => o.gate.byTier(o.tier, 'subagent', what),
    system: c => {
      const m = staff.get(c.staff.id);
      return m ? staffSystem(m) : '';
    },
    ...(webBox ? { web: webBox } : {}),
    ask: async (c: HelperChoice, turns, onText, sig, tools) => {
      const m = staff.get(c.staff.id);
      if (!m) throw new Error(`${c.staff.name} is no longer on the staff`);
      // Their own brain only (no fallback): the run list names this PC, and only one helper works on a PC at a time.
      const got = await jobRoutes.hireBrain(m, () => undefined, sig, c.ref);
      const text = await got.brain.chat(turns, HELPER_TOKENS, onText, sig, { ...(isPlain(m) ? { plain: true } : {}), ...(tools ? { tools } : {}) });
      const last = got.brain.last;
      return { text: cleanAnswer(text), ...(last?.tokens ? { tokens: last.tokens } : {}), ...(last?.write ? { tps: last.write } : {}) };
    },
  });
}
