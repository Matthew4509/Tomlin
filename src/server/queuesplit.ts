// Split the queue (the Queue page): for a hire with chat messages waiting behind the one running, the other PCs that
// hold the same model file (by name and size, as Model storage means it: src/modelcopies.ts), each with its measured
// speed, to tick; Share the queue keeps the ticked PCs in data/queue.json, and the queue then starts the next waiting
// message on whichever of them is free (src/queue.ts startsOf). The rules are in src/queuesplit.ts.
import * as brains from '../brains.ts';
import { modelKey } from '../carry.ts';
import { placeOf } from '../modelcopies.ts';
import * as S from '../queuesplit.ts';
import { hereKey } from '../speed.ts';
import { roleOf } from '../staff.ts';
import { netPcs } from '../jobrun/copies.ts';
import { type Routes, chatModels, json, speeds, staff } from './core.ts';
import { ownLane, setShare, splitNow } from './queue.ts';

const sameSize = (a: number, b: number) => !(a > 0 && b > 0) || a === b;

/** One hire's card: where their model is, and each other PC as a row. Null when their model's file is not known. */
async function cardOf(member: { id: string; name: string; model?: string | null; fallback?: string | null; role: string }, pcs: Awaited<ReturnType<typeof netPcs>>, shared: string[]) {
  const refs = brains.refsOf(member);
  const at = refs[0] ? brains.parseRef(refs[0]) : { kind: 'none' as const };
  const here = chatModels.list().filter(m => !m.id.startsWith('ollama:'));
  let file = '';
  let bytes = 0;
  if (at.kind === 'here') {
    file = at.id;
    bytes = here.find(m => m.id === at.id)?.bytes ?? 0;
  } else if (at.kind === 'remote' && at.model) {
    file = at.model;
    bytes = pcs.find(p => p.id === at.pc)?.models.find(m => m.id === at.model)?.bytes ?? 0;
  }
  if (!file) return null;
  const home = ownLane(refs);
  const key = modelKey('chat', file);
  const places: S.PlaceIn[] = [];
  // This PC, when the hire's model lives on a linked PC.
  const mine = here.filter(m => modelKey('chat', m.id) === key);
  const same = mine.find(m => sameSize(bytes, m.bytes));
  places.push({ lane: 'here', name: 'This PC', ok: true, state: same ? 'has' : mine.length ? 'different' : 'none', ...(same ? { ref: same.id, tps: speeds.expect(hereKey(same.id)) } : {}) });
  for (const pc of pcs) {
    // A Backups only PC is sent no work.
    if (pc.backupsOnly) continue;
    const p = placeOf({ kind: 'chat', id: file, bytes }, pc);
    const there = p.state === 'has' ? pc.models.find(m => m.kind !== 'image' && modelKey('chat', m.id) === key && sameSize(bytes, m.bytes)) : undefined;
    places.push({ lane: `pc:${pc.id}`, name: pc.name, ok: pc.ok, state: there ? 'has' : p.state === 'has' ? 'none' : p.state, why: p.why, ...(there ? { ref: brains.remoteRef(pc.id, there.id), tps: (there as { write?: number }).write ?? null } : {}) });
  }
  return { home, homeName: places.find(p => p.lane === home)?.name ?? 'its own PC', bytes, rows: S.splitRows(places, { home, bytes, shared }) };
}

/** The cards the page shows: one per chat hire whose queue is shared, or who has 2 or more messages waiting behind one. */
async function splitView() {
  const { q, staffOf } = await splitNow();
  const ids = new Set([...staffOf.values(), ...(q.shares ?? []).map(s => s.staff)]);
  if (!ids.size) return { cards: [] };
  const pcs = await netPcs(true);
  const cards = [];
  for (const id of ids) {
    const m = staff.get(id);
    if (!m || roleOf(m.role).kind) continue;
    const share = (q.shares ?? []).find(s => s.staff === id);
    const n = S.waitingOf(q.items.filter(x => staffOf.get(x.id) === id));
    if (!S.cardShows(n, !!share)) continue;
    const c = await cardOf(m, pcs, share?.lanes.map(l => l.lane) ?? []);
    if (!c) continue;
    cards.push({ staff: { id, name: m.name }, home: c.homeName, ...n, sharing: share?.lanes.map(l => ({ lane: l.lane, name: l.name })) ?? [], since: share?.since ?? null, rows: c.rows, line: S.cardLine(n, c.rows, share?.lanes.map(l => l.name) ?? []) });
  }
  return { cards };
}

export const queueSplitGet: Routes = {
  '/api/queue/split': async ({ res }) => json(res, 200, await splitView()),
};

export const queueSplitPost: Routes = {
  '/api/queue/split': async ({ res, b }) => {
    // {staff, lanes: ['pc:<id>', 'here', ...]}: Share the queue with those PCs; {staff, stop: true}: Stop sharing.
    const id = typeof b.staff === 'string' ? b.staff : '';
    const m = id ? staff.get(id) : undefined;
    if (!m) return json(res, 404, { error: 'That staff member is not on the team any more.' });
    const first = m.name.split(/\s+/)[0];
    if (b.stop === true) {
      await setShare(id, null);
      return json(res, 200, { said: `${first}'s queue is back on ${first}'s own PC. Messages already running finish where they are.`, ...(await splitView()) });
    }
    if (roleOf(m.role).kind) return json(res, 400, { error: `${first} draws pictures: only chat messages can be shared for now.` });
    const want = (Array.isArray(b.lanes) ? b.lanes : []).filter((x): x is string => typeof x === 'string').slice(0, S.SHARE_MOST);
    if (!want.length) return json(res, 400, { error: 'Tick at least one PC to share with.' });
    const c = await cardOf(m, await netPcs(true), []);
    if (!c) return json(res, 409, { error: `Which model file ${first} runs on is not known, so no PC can be matched to it.` });
    const lanes: S.ShareLane[] = [];
    for (const lane of want) {
      const row = c.rows.find(r => r.lane === lane);
      if (!row) return json(res, 400, { error: 'One of the PCs ticked is not linked to this one any more.' });
      if (!row.can || !row.ref) return json(res, 409, { error: `${row.name} cannot take ${first}'s work now: ${row.words}` });
      lanes.push({ lane, ref: row.ref, name: row.name });
    }
    await setShare(id, { staff: id, lanes, since: new Date().toISOString() });
    return json(res, 200, { said: `${first}'s queue is shared with ${lanes.map(l => l.name).join(', ')}: each takes the next waiting message when it is free.`, ...(await splitView()) });
  },
};
