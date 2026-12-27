// @ts-check
// The Queue page's layout (public/queuepage.js): one column per PC, each with the work lined up for it, top first.
// A project is one line in the queue, but its items run on several PCs: its items still to do are spread over the PCs
// of their doers, as the Planner's lanes do (lib/plannerstages.js). Kept apart from the page so it can be tested.
'use strict';

/** 'here' and 'pc:<id>' (the queue's lanes) as the PC ids the rest of the page uses ('here' or the linked PC's id). */
function pcOfLane(lane) {
  const s = String(lane ?? '');
  return s === 'here' ? 'here' : s.startsWith('pc:') ? s.slice(3) : '';
}

const cut = (t, n = 90) => {
  const s = String(t ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

/**
 * `items`: /api/queue's lines (every state); `jobs`: project id → /api/jobs/get's {job: {steps}, team}; `staff`: hires
 * {id, name, role, model}; `pcs`: [{id, label, offline}] with this PC first. Returns {cols: [{id, label, offline,
 * cards}], loose: cards}; a card is {key, who, task, project, state ('running' | 'waiting'), note, seconds, eta}.
 * `loose` holds the work with no PC known yet (the strongest worker, picked when it runs).
 */
function queueColumns(items, jobs, staff, pcs) {
  const hire = id => staff.find(m => m.id === id);
  /** @type {Map<string, any[]>} */
  const by = new Map();
  const loose = [];
  const put = (pc, card) => {
    if (!pc) return loose.push(card);
    if (!by.has(pc)) by.set(pc, []);
    by.get(pc)?.push(card);
  };
  const live = items.filter(x => x.state === 'running' || x.state === 'waiting');
  // The steps that have a picture line waiting or drawing: that line is the card, not the step. One whose line has
  // finished (back, failed or cancelled, and not yet marked) is still shown as its step (planner audit PQ11).
  const drawn = new Set(live.filter(x => x.kind === 'picture' && x.project && typeof x.pstep === 'number').map(x => `${x.project}:${x.pstep}`));
  // A project's pictures with no line yet are added behind the ones in the queue when the project goes on: they go last.
  const later = [];
  for (const it of live) {
    const base = { project: it.projectName || '', seconds: it.state === 'running' ? it.seconds ?? null : null, eta: it.state === 'running' ? it.eta ?? null : null };
    if (it.kind !== 'project') {
      const who = it.as ? hire(it.as)?.name ?? '' : '';
      const task = it.kind === 'picture' ? `Picture: ${cut(it.title, 70)}` : it.kind === 'chat' ? `Reply: ${cut(it.title, 70)}` : cut(it.title);
      put(pcOfLane(it.at?.[0]), { ...base, key: it.id, who: who || (it.kind === 'picture' ? 'The artist' : it.kind === 'chat' ? 'A chat' : it.kind === 'load' ? 'TOMLIN' : 'A hire'), task, state: it.state, note: it.state === 'running' ? it.stage || 'Running now' : '' });
      continue;
    }
    const j = jobs[it.project];
    const steps = j?.job?.steps ?? [];
    if (!steps.length) {
      // Not planned yet: its first work is the plan, on the project manager's PC.
      const pm = doerOf(j?.team ?? {}, 'pm', staff);
      put(pcOfLane(it.at?.[0]) || (pm ? pcOfRef(pm.model) : ''), { ...base, key: `${it.id}:plan`, who: pm?.name ?? 'The project manager', task: 'Make the plan', state: it.state, note: it.state === 'running' ? it.stage || 'Planning' : '' });
      continue;
    }
    const m = /^Step (\d+):/.exec(it.stage ?? '');
    const runningStep = it.state === 'running' && m ? Number(m[1]) - 1 : -1;
    let before = -1;
    steps.forEach((s, n) => {
      if (s.status !== 'todo' || drawn.has(`${it.project}:${n}`)) return;
      const doer = doerOf(j.team ?? {}, seatOfRole(s.role), staff, s.role);
      const state = n === runningStep ? 'running' : 'waiting';
      const isPicture = seatOfRole(s.role) === 'artist';
      const note = state === 'running' ? 'Running now' : isPicture ? 'A picture: drawn while the other items run' : before >= 0 ? `After item ${before + 1}` : 'Next for this project';
      (isPicture && state === 'waiting' ? (pc, c) => later.push([pc, c]) : put)(doer ? pcOfRef(doer.model) : '', { ...base, seconds: state === 'running' ? base.seconds : null, eta: state === 'running' ? base.eta : null, key: `${it.id}:${n}`, who: doer?.name ?? 'Picked when it runs', task: `Item ${n + 1}: ${cut(s.title, 70)}`, state, note });
      if (!isPicture) before = n;
    });
  }
  for (const [pc, c] of later) put(pc, c);
  // What runs now on top of each column; the rest keep the queue's order.
  for (const cards of by.values()) cards.sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));
  loose.sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));
  const known = new Set(pcs.map(p => p.id));
  const all = [...pcs, ...[...by.keys()].filter(id => !known.has(id)).map(id => ({ id, label: 'A linked PC', offline: false }))];
  // This PC first, then the linked PCs that are on, then the ones that are off.
  const cols = all.map(p => ({ ...p, cards: by.get(p.id) ?? [] }))
    .sort((a, b) => (a.id === 'here' ? -1 : b.id === 'here' ? 1 : Number(a.offline) - Number(b.offline)));
  return { cols, loose };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { queueColumns, pcOfLane });
