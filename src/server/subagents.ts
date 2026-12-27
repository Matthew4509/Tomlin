// GET /api/chat/subagents?chat=<id>: the chat side panel's Sub agents part (public/subagentsside.js). The lists are
// made in src/subagents.ts; here they are fed: the chat's helper runs, who could help it now (helperChoices, given what
// the helper tool gives it in src/server/helpertool.ts, so both say the same), the team, and the queue's pictures for
// this chat. Reads only: nothing is started, loaded or asked.
import * as brains from '../brains.ts';
import { helperChoices, runsOf } from '../helpers.ts';
import { levelOfHire, workKind } from '../staff.ts';
import { hereKey } from '../speed.ts';
import { toolGroup } from '../toolgroups.ts';
import { subagentsOf, type PictureNow } from '../subagents.ts';
import { chats, json, speeds, staff, staffId, toolGroups, type Routes } from './core.ts';
import { jobRoutes } from './jobs.ts';
import { runnerFor, toolGroupOf } from './panes.ts';

/** The chat's own hire and where its model is: never listed as its own helper, and its runner never counted free. */
function leadOf(who: unknown) {
  const id = staffId(who);
  const m = id ? staff.get(id.slice(6)) : undefined;
  const ref = brains.parseRef(m?.model ?? '');
  return {
    lead: m?.id ?? '',
    leadPc: ref.kind === 'remote' ? ref.pc : 'here',
    leadRunner: ref.kind === 'here' ? runnerFor(ref.id) : null,
  };
}

/** The pictures the queue draws for this chat now, each with its artist and their PC. */
async function picturesFor(chat: string): Promise<PictureNow[]> {
  // Read on each ask, not at start: queue.ts reaches back into the server's parts.
  const { boardQueue } = await import('./queue.ts');
  const q = boardQueue();
  const out: PictureNow[] = [];
  for (const it of q.items) {
    if (it.kind !== 'picture' || it.chat !== chat || (it.state !== 'waiting' && it.state !== 'running')) continue;
    const m = it.as ? staff.get(it.as) : undefined;
    const ref = brains.parseRef(it.on ?? m?.model ?? '');
    out.push({
      staff: { id: m?.id ?? '', name: m?.name ?? 'The artist' },
      pc: { id: it.lanes?.find(l => l.startsWith('pc:'))?.slice(3) ?? 'here', name: it.laneName || 'this PC' },
      model: ref.kind === 'here' ? ref.id : ref.kind === 'remote' ? ref.model ?? '' : '',
      state: it.state,
      left: it.state === 'running' ? q.left(it.id) : null,
      title: it.title,
    });
  }
  return out;
}

export const subagentsGet: Routes = {
  '/api/chat/subagents': async ({ res, url }) => {
    const id = String(url.searchParams.get('chat') ?? '');
    const info = id ? await chats.get(id).catch(() => null) : null;
    const { lead, leadPc, leadRunner } = leadOf(info?.who);
    const pcs = await jobRoutes.remoteStatus().catch(() => []);
    // As src/server/helpertool.ts gives helperChoices its PCs: each model's loaded mark, and the load going on there.
    const pcsNow = pcs.map(p => ({ id: p.id, name: p.name, ok: p.ok, backupsOnly: p.backupsOnly, heldByCluster: p.heldByCluster, ...(p.ok ? { line: p.line ?? null, model: p.model ?? null, loading: jobRoutes.lastHello(p.id)?.loading ?? null, models: (p.models ?? []).map(m => ({ id: m.id, name: m.name, kind: m.kind, ...('write' in m && typeof m.write === 'number' ? { write: m.write } : {}), ...('loaded' in m && typeof m.loaded === 'boolean' ? { loaded: m.loaded } : {}) })) } : {}) }));
    const members = staff.list();
    const parse = (ref: string) => brains.parseRef(ref);
    const choices = helperChoices({
      members,
      lead,
      leadPc,
      pcs: pcsNow,
      here: mid => {
        const r = runnerFor(mid);
        return r && r !== leadRunner && r.view.state === 'connected' ? r.view.modelName ?? mid : null;
      },
      kind: role => workKind(role),
      level: m => levelOfHire(m).name,
      group: (ref, model) => {
        const at = brains.parseRef(ref);
        if (at.kind === 'here') return toolGroupOf(at.id)?.group ?? 'untested';
        return toolGroup(model, null, toolGroups.get(`${model}.gguf`) ?? toolGroups.get(model)).group;
      },
      speedHere: mid => speeds.expect(hereKey(mid)),
      canTools: ref => jobRoutes.canTools(ref),
      parse,
    });
    const view = subagentsOf({
      runs: id ? runsOf(id) : [],
      choices,
      members,
      lead,
      leadPc,
      pcs: pcsNow,
      kind: role => workKind(role),
      parse,
      here: mid => {
        const r = runnerFor(mid);
        if (!r) return null;
        const name = r.view.modelName ?? mid;
        return { state: r === leadRunner ? 'lead' : r.view.state === 'loading' ? 'loading' : 'connected', name };
      },
      pictures: id ? await picturesFor(id).catch(() => []) : [],
    });
    return json(res, 200, view);
  },
};
