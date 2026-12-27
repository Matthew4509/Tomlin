// The Production board for one project (public/board.js, src/board.ts): its cast with each card's pictures and the
// model they came from, the PCs that draw for it (each by its own name, its card, whether it is busy now, and how long
// a picture takes there, measured), and its line of waiting pictures by card, with when each PC should finish.
// Move gives a card's waiting pictures to another artist; Share out does it for every card at once.
import * as B from '../board.ts';
import * as brains from '../brains.ts';
import type { QItem } from '../queue.ts';
import { drawsPictures } from '../staff.ts';
import { isVideographer } from '../clips.ts';
import { memOfReport, picturePcOf } from '../calc.ts';
import { type Routes, hardware, json, staff, store } from './core.ts';
import { cardsOf, folderFor } from './cards.ts';
import { images } from './panes.ts';
import { imageSpecialist } from './answering.ts';
import { jobRoutes } from './jobs.ts';
import { boardQueue, laneOfHire, reassignWaiting } from './queue.ts';

/** A picture on a PC with no time measured yet counts as this long (seconds) when the board adds up a PC's work. */
const UNKNOWN = 600;

async function artists(): Promise<B.BoardArtist[]> {
  const s = await store.settings();
  const labels = brains.pcLabels(s.remotes);
  return staff.list().filter(m => drawsPictures(m.role) && !isVideographer(m)).map(m => {
    const lane = laneOfHire(m);
    const ref = brains.parseRef(brains.refsOf(m)[0]);
    const model = ref.kind === 'remote' ? ref.model ?? '' : ref.kind === 'here' ? ref.id : '';
    const pc = lane.startsWith('pc:') ? lane.slice(3) : '';
    return {
      id: m.id, name: m.name, lane, laneName: pc ? labels[pc] ?? s.remotes.find(r => r.id === pc)?.name ?? 'a linked PC' : 'This PC',
      model, modelName: model ? images.registry.get(model)?.name?.replace(/\s*\(.*\)$/, '') ?? model : 'No model given',
    };
  });
}

/** Everything the board shows, or an error for a project with no folder of its own. */
async function board(project: string, known = true) {
  const f = await folderFor(project);
  if ('error' in f) return { status: f.status, body: { error: f.error } };
  const q = boardQueue();
  const team = await artists();
  // A picture with no artist named is drawn by the first artist on the team (as the queue does).
  const first = (await imageSpecialist())?.id ?? '';
  const items: QItem[] = q.items.map(it => (it.kind === 'picture' && !it.as ? { ...it, as: first } : it));
  const artistOf = (id: string) => team.find(a => a.id === id);
  const laneOfItem = (it: QItem) => (it.state === 'running' ? it.lanes?.[0] ?? null : it.kind === 'picture' ? artistOf(it.as ?? '')?.lane ?? null : null);
  const secs = B.secondsPerLane(items);
  const load = B.laneLoad(items, laneOfItem, secs, it => q.left(it.id), UNKNOWN);

  // The PCs: this one and each linked one, by the name every screen gives it.
  const s = await store.settings();
  const labels = brains.pcLabels(s.remotes);
  const status = s.remotes.length ? await jobRoutes.remoteStatus({ known }) : [];
  const outside = new Set(q.busyOutside());
  const here = picturePcOf(hardware);
  const pcs = [{ lane: 'here', name: 'This PC', vram: here.vram, ram: here.ram, on: true, away: false }, ...s.remotes.map(r => {
    const st = status.find(x => x.id === r.id);
    const mem = memOfReport(st?.ok ? st.memory : null);
    return { lane: `pc:${r.id}`, name: labels[r.id] ?? r.name, vram: mem.vram, ram: mem.ram, on: !!st?.ok, away: !!(st?.ok && st.away) };
  })].map(pc => {
    const running = items.find(it => it.state === 'running' && it.lanes?.[0] === pc.lane);
    const mine = items.filter(it => it.project === project && it.kind === 'picture' && it.card);
    const doneHere = mine.filter(it => it.state === 'done' && it.lanes?.[0] === pc.lane).length;
    const leftHere = mine.filter(it => (it.state === 'waiting' || it.state === 'running') && laneOfItem(it) === pc.lane).length;
    return {
      ...pc,
      // Busy: drawing for the queue, or for something started outside it (F3: the side panel said Available).
      state: !pc.on ? 'off' : pc.away ? 'away' : running || outside.has(pc.lane) ? 'busy' : 'free',
      running: running ? { title: running.title, card: running.card?.name ?? '', project: running.projectName ?? '', ...q.step(running.id), left: q.left(running.id) } : null,
      artists: team.filter(a => a.lane === pc.lane).map(a => ({ id: a.id, name: a.name, model: a.modelName })),
      seconds: secs[pc.lane] ?? null,
      done: doneHere,
      left: leftHere,
      ends: load[pc.lane] ?? 0,
    };
  });

  // The cast: each card, its pictures, and the models (by artist) it was drawn with.
  const cards = await cardsOf(f.folder).catch(() => []);
  const by = B.drawnBy(items, project);
  const main = B.castModel(items, project, team);
  const line = B.lineOf(items, project);
  const cast = cards.map(c => {
    const k = B.cardKey(c);
    const models = [...new Set((by.get(k) ?? []).map(id => artistOf(id)?.model ?? '').filter(Boolean))];
    const waiting = line.filter(g => B.cardKey(g.card) === k).reduce((n, g) => n + g.waiting.length + (g.running ? 1 : 0), 0);
    return {
      kind: c.kind, name: c.name, words: c.words, pictures: c.pictures.length, folder: c.folder,
      thumb: c.refs[0] ? `${c.folder}/${c.refs[0]}` : c.pictures.at(-1) ?? '',
      models: models.map(m => team.find(a => a.model === m)?.modelName ?? m),
      // G7: drawn with more than one model, or with another model than most of the cast.
      odd: models.length > 1 || (!!main && models.length === 1 && models[0] !== main),
      waiting,
    };
  });
  // When each card's last picture should be done: its PC's work added up in queue order (what draws now first).
  const groupEnds = new Map<string, number>();
  const sum: Record<string, number> = {};
  const order = [...items.filter(it => it.state === 'running'), ...items.filter(it => it.state === 'waiting')];
  for (const it of order) {
    const lane = laneOfItem(it);
    if (!lane) continue;
    const per = secs[lane] ?? UNKNOWN;
    sum[lane] = (sum[lane] ?? 0) + (it.state === 'running' ? q.left(it.id) ?? per : per);
    if (it.project === project && it.kind === 'picture' && it.card) groupEnds.set(`${B.cardKey(it.card)}|${it.as ?? ''}`, sum[lane]);
  }
  const lineView = line.map(g => {
    const a = artistOf(g.as);
    return { card: g.card, as: g.as, artist: a?.name ?? 'No artist', model: a?.modelName ?? '', pc: a?.laneName ?? '', lane: a?.lane ?? '', waiting: g.waiting.length, running: !!g.running, ends: groupEnds.get(`${B.cardKey(g.card)}|${g.as}`) ?? 0 };
  });
  const info = await jobRoutes.projectInfo(project).catch(() => null);
  return {
    status: 200,
    body: {
      project, name: info?.name ?? 'Project', castModel: team.find(a => a.model === main)?.modelName ?? '', cast, pcs, line: lineView,
      // Only artists with a model can take work (Move to…, Share out): one with none given cannot draw.
      artists: team.filter(a => a.model).map(a => ({ id: a.id, name: a.name, pc: a.laneName, lane: a.lane, model: a.modelName })),
      paused: false,
    },
  };
}

/** What Share out would move now (nothing is changed). */
async function sharePlan(project: string, oneModel: boolean) {
  const q = boardQueue();
  const team = await artists();
  const first = (await imageSpecialist())?.id ?? '';
  const items: QItem[] = q.items.map(it => (it.kind === 'picture' && !it.as ? { ...it, as: first } : it));
  const artistOf = (id: string) => team.find(a => a.id === id);
  const laneOfItem = (it: QItem) => (it.state === 'running' ? it.lanes?.[0] ?? null : it.kind === 'picture' ? artistOf(it.as ?? '')?.lane ?? null : null);
  const secs = B.secondsPerLane(items);
  const s = await store.settings();
  const status = s.remotes.length ? await jobRoutes.remoteStatus({ known: true }) : [];
  const open = new Set(['here', ...status.filter(r => r.ok && !r.away).map(r => `pc:${r.id}`)]);
  // A card's model: from the pictures drawn or drawing now; waiting ones can still move, so they do not fix it.
  const modelOf = new Map<string, string>();
  for (const it of items) {
    if (it.project !== project || it.kind !== 'picture' || !it.card || (it.state !== 'done' && it.state !== 'running')) continue;
    const m = artistOf(it.as ?? '')?.model;
    if (m && !modelOf.has(B.cardKey(it.card))) modelOf.set(B.cardKey(it.card), m);
  }
  return B.shareOut({
    groups: B.lineOf(items, project), artists: team.filter(a => a.model), open, secs, modelOf, oneModel, unknown: UNKNOWN,
    load: B.laneLoad(items, laneOfItem, secs, it => q.left(it.id), UNKNOWN), castModel: B.castModel(items, project, team),
  });
}

export const boardGet: Routes = {
  '/api/board': async ({ res, url }) => {
    const r = await board(url.searchParams.get('project') ?? '', url.searchParams.get('ask') !== '1');
    return json(res, r.status, r.body);
  },
};

export const boardPost: Routes = {
  '/api/board/move': async ({ res, b }) => {
    // {project, card: {kind, name}, from, to}: that card's waiting pictures for `from` go to artist `to`.
    const project = String(b.project ?? '');
    // The project first, as Share does: a project gone while its board was open moved its pictures, then said it failed (third audit CR10).
    const f = await folderFor(project);
    if ('error' in f) return json(res, f.status, { error: f.error });
    const card = b.card as { kind?: unknown; name?: unknown } | null;
    const to = String(b.to ?? '');
    if (!(await artists()).some(a => a.id === to && a.model)) return json(res, 400, { error: 'Pick an artist on your staff who has a picture model (Staff).' });
    if (!card || typeof card.name !== 'string' || typeof card.kind !== 'string') return json(res, 400, { error: 'Which character?' });
    const first = (await imageSpecialist())?.id ?? '';
    const ids = boardQueue().items.filter(it => it.project === project && it.kind === 'picture' && it.state === 'waiting' && it.card?.kind === card.kind && it.card?.name === card.name && (it.as || first) === String(b.from ?? '')).map(it => it.id);
    const n = await reassignWaiting(ids, to);
    const r = await board(project);
    return json(res, r.status, { ...r.body, moved: n });
  },
  '/api/board/share': async ({ res, b }) => {
    // {project, oneModel, apply}: what Share out would move; with apply, it is done.
    const project = String(b.project ?? '');
    const f = await folderFor(project);
    if ('error' in f) return json(res, f.status, { error: f.error });
    const moves = await sharePlan(project, b.oneModel !== false);
    let moved = 0;
    if (b.apply === true) for (const m of moves) moved += await reassignWaiting(m.ids, m.to);
    const r = await board(project);
    return json(res, r.status, { ...r.body, moves: moves.map(m => ({ card: m.card, from: m.from, to: m.to, count: m.ids.length })), moved });
  },
};
