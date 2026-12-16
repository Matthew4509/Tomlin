// @ts-check
// The Planner page's stages and lanes (public/planner.js), worked out by code from a plan's steps: nothing here asks the
// server. A plan's steps keep their own order (each step only needs what earlier steps made); the page shows them in
// five stages:
//   1 Code              the coder's steps before any writing or picture (stylesheet, page shells)
//   2 Articles          the writer's steps (article 1 ... n)
//   3 Images            the artist's and designer's steps (image 1 ... n)
//   4 Coder review      the coder's steps after the writing or a picture started (put the articles and images in)
//   5 Final review      not a step: the end-of-job report and the tests
// A plain script for the page, which Node can import too (test/plannerstages.test.ts): its names go on globalThis.
'use strict';

/** The five stages: number, name, the kind of hire who does them, and what each waits for (in words). */
const PLANNER_STAGES = [
  { n: 1, name: 'Code', seat: 'coder', role: 'coder', waits: '' },
  { n: 2, name: 'Articles and writing', seat: 'writer', role: 'writer', waits: '' },
  { n: 3, name: 'Planned images', seat: 'artist', role: 'artist', waits: '' },
  { n: 4, name: 'Coder review: put the articles and images into the pages', seat: 'coder', role: 'coder', waits: 'Waits for 1, 2 and 3' },
  { n: 5, name: 'Final review', seat: 'audit', role: '', waits: 'Waits for 4' },
];

/**
 * The stages in the order the page draws them (L11): those with items in the order of their first item, then the
 * empty ones (still drawn, so an item can be added), then the Final review. `st`: stagesOf(steps).
 */
function stageOrder(st) {
  const first = n => st.indexOf(n);
  const work = PLANNER_STAGES.filter(s => s.n !== 5);
  const full = work.filter(s => first(s.n) >= 0).sort((a, b) => first(a.n) - first(b.n));
  return [...full, ...work.filter(s => first(s.n) < 0), ...PLANNER_STAGES.filter(s => s.n === 5)];
}

/** Whether a step draws (no files to write). */
const drawsStep = s => s.role === 'artist' || s.role === 'designer';

/** Each step's stage (1 to 4), in the plan's order. */
function stagesOf(steps) {
  const first = steps.findIndex(s => s.role === 'writer' || drawsStep(s));
  return steps.map((s, i) => (drawsStep(s) ? 3 : s.role === 'writer' ? 2 : first >= 0 && i > first ? 4 : 1));
}

/**
 * Where a new item of stage `stage` goes in the plan, so the run order still holds: after the last step of that stage;
 * with none yet, writing and pictures go before the coder's review (stage 4), code of stage 1 before the first writing
 * or picture, and stage 4 at the end.
 */
function insertAt(steps, stage) {
  const st = stagesOf(steps);
  const last = st.lastIndexOf(stage);
  if (last >= 0) return last + 1;
  if (stage === 4) return steps.length;
  if (stage === 1) {
    const first = st.findIndex(x => x !== 1);
    return first >= 0 ? first : steps.length;
  }
  const review = st.indexOf(4);
  return review >= 0 ? review : steps.length;
}

/** The seat a step's role belongs to: the coder's, the writer's or the artist's. */
const seatOfRole = role => (role === 'writer' ? 'writer' : role === 'artist' || role === 'designer' ? 'artist' : 'coder');

/**
 * The hire who does a seat, as the server picks (src/jobrun/sizing.ts whoDoes, src/picturestep.ts stepArtist): the one
 * picked; on Default the first hire in that role, else the project manager (coder, writer) or the first who draws
 * (artist); 'none' means the project manager. `staff`: [{id, name, role, draws}]. Null: nobody (or the strongest worker,
 * which is picked when it runs).
 */
function doerOf(team, seat, staff) {
  const byId = id => staff.find(m => m.id === id) ?? null;
  // The project manager on Default: a hire in the Project manager role, else the strongest worker (null here).
  const pm = team?.pm ? byId(team.pm) : staff.find(m => !m.draws && m.role === 'pm') ?? null;
  const v = team?.[seat] ?? 'default';
  if (seat === 'pm') return pm;
  if (seat === 'artist') {
    const drawers = staff.filter(m => m.draws);
    return drawers.find(m => m.id === v) ?? drawers.find(m => m.role === 'artist') ?? drawers[0] ?? null;
  }
  if (seat === 'audit') return v === 'none' ? null : v === 'default' ? pm : byId(v) ?? pm;
  if (v === 'none') return pm;
  if (v !== 'default') return byId(v) ?? pm;
  return staff.find(m => !m.draws && m.role === seat) ?? pm;
}

/** The PC a model ref is on: 'here' for this PC, a linked PC's id, or '' when the hire has no model. */
function pcOfRef(ref) {
  const far = /^remote:([^:]+)/.exec(String(ref ?? ''));
  return far ? far[1] : ref ? 'here' : '';
}

/**
 * One lane per PC that has a hire in this plan, each with its blocks in run order: {pc, blocks: [{i, who, state}]}.
 * A step whose doer is not known yet (the strongest worker, picked when it runs) goes in the lane '' ("Picked when it
 * runs"). `state` per step: 'done', 'skipped', 'running', 'waiting' (for him) or 'todo'. On one PC there is one lane:
 * the hires take turns on it.
 */
function lanesOf(steps, team, staff, live = {}) {
  /** @type {Map<string, { pc: string, blocks: any[] }>} */
  const lanes = new Map();
  steps.forEach((s, i) => {
    const who = doerOf(team, seatOfRole(s.role), staff);
    const pc = who ? pcOfRef(who.model) : '';
    const state = s.status !== 'todo' ? s.status : live.running === i ? 'running' : live.waiting === i ? 'waiting' : 'todo';
    if (!lanes.has(pc)) lanes.set(pc, { pc, blocks: [] });
    lanes.get(pc)?.blocks.push({ i, who: who?.name ?? '', state });
  });
  // This PC first, then linked PCs as they first come in the plan, then the steps with nobody picked yet.
  return [...lanes.values()].sort((a, b) => (a.pc === 'here' ? -1 : b.pc === 'here' ? 1 : a.pc === '' ? 1 : b.pc === '' ? -1 : 0));
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { PLANNER_STAGES, stageOrder, stagesOf, insertAt, seatOfRole, doerOf, pcOfRef, lanesOf });
