// One step: sized to its worker, run with checks and retries, saved, and read by the reviewer.
import { callWords, WEB_ROUNDS, WEB_TOOLS, WebTurn, webWords, type ToolUse } from '../webtools.ts';
import { webGuard } from '../promptscan.ts';
import { createHash } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import * as jobs from '../jobs.ts';
import type { Job } from '../jobs.ts';
import * as ws from '../workspace.ts';
import { ownedByTomlin } from '../folders.ts';
import { withheldWhy } from '../filetools.ts';
import { afterStep, sameFolder } from '../savepoints.ts';
import { syntaxCheck, type CheckResult } from '../checks.ts';
import { checkMessage, REFUSAL } from '../filter.ts';
import { roleOf, levelOfHire, stepRoleText, type StaffMember } from '../staff.ts';
import * as home from '../home.ts';
import * as seats from '../seats.ts';
import { d, type Send } from './shared.ts';
import type { AskOpts } from '../engine.ts';
import * as memory from '../memory.ts';
import { brainForRef } from './who.ts';
import { workAs } from '../meter.ts';
import { lostOf } from './links.ts';
import { seatBrain, sizeStep, teamOf, whoDoes } from './sizing.ts';
import { addEvent, jobRoot, left, loadEvents, packetFront, saveHandoff, saveJob, webFiles } from './jobfiles.ts';
import type { Brain, StepResult } from '../jobrun.ts';

// ---- One step ----

/** Whether a file is on the disk, whatever kind or size: a read that fails does not mean it is not there. */
async function thereOnDisk(root: string, rel: string): Promise<boolean> {
  const full = await ws.inside(root, rel, false);
  return !!full && stat(full).then(s => s.isFile(), () => false);
}

/**
 * A step planned with no files, whose answer is real work: never thrown away with only its summary kept. New files it
 * names in FILE blocks become the step's files (an existing one is never written over this way), and any other words
 * go into "step-<n> answer.md" in the project, so saving the step keeps them.
 */
async function adoptAnswer(raw: string, parsed: jobs.Result, step: jobs.Step, i: number, root: string): Promise<jobs.Result> {
  const fresh: string[] = [];
  for (const name of parsed.dropped) {
    const path = ws.cleanPath(name.replace(/^[`'"\s]+|[`'"\s]+$/g, ''));
    if (path && !fresh.includes(path) && (await ws.inside(root, path)) && !(await thereOnDisk(root, path))) fresh.push(path);
  }
  const got = fresh.length ? jobs.parseResult(raw, fresh) : parsed;
  step.files = fresh;
  if (fresh.length && !got.dropped.length) return got;
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
  const words = raw.replace(/\r/g, '').replace(/^.*SUMMARY\**\s*:.*$/gim, '').trim();
  if (!flat(words) || flat(words) === flat(got.summary)) return got;
  let path = `step-${i + 1} answer.md`;
  for (let n = 2; await thereOnDisk(root, path); n++) path = `step-${i + 1} answer ${n}.md`;
  step.files = [...fresh, path];
  return { ...got, files: [...got.files, { path, text: `${words}\n` }] };
}

/** One step, with the room told: who it was given to, which of his notes went with the brief, and what came back. */
export async function doStep(job: Job, i: number, send: Send, signal: AbortSignal): Promise<{ result: StepResult } | { error: string }> {
  // Sized first: the step may become parts (job.steps changes) or go to a bigger worker.
  const sized = await sizeStep(job, i, send);
  const step = job.steps[i];
  if ('error' in sized) {
    await addEvent(job.id, { type: 'failed', n: i, role: step.role, error: sized.error });
    return sized;
  }
  const notes = home.pendingNotes(await loadEvents(job.id), step.role);
  const ids = notes.map(x => x.id);
  const r = await runStep(job, i, send, signal, notes.map(x => x.text), worker => addEvent(job.id, { type: 'step', n: i, title: step.title, role: step.role, worker, notes: ids }), sized.seat);
  if ('error' in r) await addEvent(job.id, { type: 'failed', n: i, role: step.role, error: r.error });
  else await addEvent(job.id, { type: 'result', n: i, role: step.role, files: r.result.files.map(f => f.path), flags: r.result.problems.length + r.result.warnings.length + (r.result.risky ? 1 : 0), worker: r.result.worker, tries: r.result.tries, notes: ids, ...(r.result.web?.length ? { web: webWords(r.result.web) } : {}) });
  return r;
}

async function runStep(job: Job, i: number, send: Send, signal: AbortSignal, ownerNotes: string[], started: (worker: string) => Promise<void>, seat: seats.Seat | null = null): Promise<{ result: StepResult } | { error: string }> {
  const step = job.steps[i];
  const role = jobs.workerRole(step);
  const kind = roleOf(step.role);
  if (!role) return { error: `Step ${i + 1} is a picture for the ${kind.name.toLowerCase()}: draw it in an artist's chat (brief: ${step.brief}), then press Mark done.` };
  const verdict = checkMessage(`${step.title}\n${step.brief}`, { recent: [] });
  if (!verdict.ok) return { error: REFUSAL[verdict.reason] };
  // Who does it is the job's team (Roles in its Overview): a hire runs on their own brain; else the strongest worker.
  const team = teamOf(job);
  let hire: StaffMember | null = whoDoes(team, role)?.hire ?? null;
  let brain!: Brain;
  // Picks the step's brain (again after a reload with a bigger context); a reason it cannot, or null.
  const pick = async (): Promise<string | null> => {
    try {
      // `seat`: the step was moved to another worker (too big for its own).
      if (seat) {
        brain = (await brainForRef(seat.ref, `step ${i + 1}`, 'in the job\'s Overview (Roles)', text => send('stage', { text }), signal)).brain;
        hire = null;
        workAs(null);
      } else {
        const got = await seatBrain(team, role, `the ${role} for step ${i + 1}`, text => send('stage', { text }), signal);
        // A smaller backup (an intern) writes drafts, never a step across several files: that waits for the hire.
        if (got.hire && got.intern && step.files.length > 1) {
          const first = got.hire.name.split(/\s+/)[0];
          return `${first}'s backup is a smaller model (an intern), and step ${i + 1} changes ${step.files.length} files together: that waits for ${first}. Pick a bigger backup in ${first}'s chat, or wait for ${first}'s PC, then press Run step ${i + 1} again.`;
        }
        brain = got.brain;
        hire = got.hire;
      }
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const cannot = await pick();
  if (cannot) return { error: cannot };
  const root = await jobRoot(job);
  const texts: Record<string, string | null> = {};
  let size = 0;
  for (const f of step.files) {
    const r = await ws.read(root, f);
    // There but not readable here (over 1 MB): "does not exist yet" would have the worker write a new file over it.
    if ('error' in r && (await thereOnDisk(root, f))) return { error: `Step ${i + 1} names ${f}, which is there but cannot be used by a step: ${r.error} Nothing was changed. Take it out of the step's files, or make the file smaller.` };
    // Keys and passwords are never given to a model, here as in a chat's tools (withheldWhy, audit P6).
    const withheld = withheldWhy(f, 'error' in r ? null : r.text);
    if (withheld) return { error: `Step ${i + 1} names ${f}, which a step cannot use: ${withheld.replace(/^Not read: /, '').replace(/ Tell the person;.*$/, '')} Nothing was changed. Take it out of the step's files.` };
    texts[f] = 'error' in r ? null : r.text;
    size += texts[f]?.length ?? 0;
  }
  // A long file on a small context (6 Nov build tests, fault 2: 8,192 cut edits off three times; 32,768 worked): a model
  // on this PC that is not answering anything is reloaded with JOB_CTX first, when the bigger cache fits in free memory.
  // Saved in the model's run options, so the person sees it there and it stays.
  const localId = brain.model?.() ?? null;
  const pane = localId ? d.runnerFor(localId) : null;
  if (localId && pane && pane.view.state === 'connected' && !d.busy(pane)) {
    const now = d.runOn(pane);
    const want = { ...now, ctx: jobs.JOB_CTX };
    const was = d.fit(localId, now), will = d.fit(localId, want);
    const biggest = Math.max(0, ...Object.values(texts).map(t => t?.length ?? 0));
    const ctx = jobs.raiseContext(now.ctx, biggest, Math.max(0, will.need - was.need), will.free);
    if (ctx) {
      send('stage', { text: `${brain.label} has a ${now.ctx.toLocaleString()}-token context and this step's biggest file is ${biggest.toLocaleString()} characters: long edits get cut off at that size. Reloading it with ${ctx.toLocaleString()} (saved in its run options; there is memory for it)…` });
      const s = await d.store.settings();
      // Only the context over what was saved (J2-23): with nothing saved, the settings worked out for this load (its
      // place, cache and the rest) stay automatic, not fixed as chosen ones.
      await d.store.saveSettings({ run: { [localId]: { ...(s.run[localId] ?? {}), ctx } as typeof now } });
      await pane.disconnect();
      const again = await pick();
      if (again) return { error: again };
    }
  }
  const front = await packetFront(job.id, brain.ctx, hire ?? null, `${step.title} ${step.brief}`);
  const b = jobs.budget(brain.ctx, front.text.length);
  // Sized before it ran (sizeStep); this stays as the last guard (a linked PC may have changed its model since).
  const room = seats.stepRoom(brain.ctx, front.text.length);
  if (size > room) return { error: `The files for step ${i + 1} hold ${size.toLocaleString()} characters, more than ${brain.label} can read in one go with a ${brain.ctx.toLocaleString()}-token context (about ${room.toLocaleString()}). Give that model a bigger context (chat settings), name fewer files in the step, or split the file first.` };
  // Files too long to write out whole in the answer are changed by edit blocks that code checks (PLAN F10 G2).
  const edit = jobs.editFiles(step.files, texts, Math.floor(b.answer * 2.2));
  if (edit.length) send('stage', { text: `${edit.join(' and ')} ${edit.length > 1 ? 'are' : 'is'} too long to write out whole: the ${role} changes ${edit.length > 1 ? 'them' : 'it'} with find-and-replace blocks, checked before anything is saved.${jobs.contextAdvice(brain.ctx) ? ` ${jobs.contextAdvice(brain.ctx)}` : ''}` });
  const system = jobs.workerSystem([stepRoleText(kind.id, hire), hire ? levelOfHire(hire).style : ''].filter(Boolean).join(' '), job, step, i + 1, front.text, edit);
  // A script or style step does not hold the page, so it is told the page's real ids (read-only).
  const pageTexts: Record<string, string> = {};
  if (step.files.some(f => /\.(m?js|css)$/i.test(f)) && !step.files.some(f => /\.html?$/i.test(f))) {
    for (const f of (await ws.list(root)).filter(f => /\.html?$/i.test(f.path) && !f.path.startsWith('jobs/')).slice(0, 4)) {
      const r = await ws.read(root, f.path);
      if (!('error' in r)) pageTexts[f.path] = r.text;
    }
  }
  const pageNote = jobs.pageNote(pageTexts, step.files);
  // A code step is told every picture drawn so far by its file name (the notes keep only their newest lines).
  const first = jobs.workerUser(step, texts, job.notes, ownerNotes, edit, step.role === 'coder' ? jobs.picturesDrawn(job.steps) : []) + (pageNote ? `\n\n${pageNote}` : '');
  await saveHandoff(job, i, brain, front.parts, system, first);
  await started(brain.label);
  let user = first;
  let parsed: jobs.Result = { files: [], summary: '', dropped: [] };
  let raw = '';
  // Web on for this job: the addresses its person gave (the goal, their notes: jobs.webSeedOf) may be opened, in the
  // room the step's context has left. A model on this PC gets the tools; a linked PC that writes the step runs them itself.
  const web: ToolUse[] = [];
  // A page that looked like orders for an AI (src/promptscan.ts webGuard): fenced as data, no more web for this step
  // (a later try included: a step writes files with no card to ask on), and said with the result for him to check.
  let riskyWeb = '';
  const webAsk = async (): Promise<AskOpts | undefined> => {
    if (job.web !== true || riskyWeb) return undefined;
    const left = Math.max(0, brain.ctx * memory.CHARS_PER_TOKEN - system.length - user.length - b.answer * memory.CHARS_PER_TOKEN);
    const total = Math.max(2000, Math.min(40_000, Math.floor(left * 0.6)));
    const perCall = Math.max(1500, Math.min(10_000, Math.floor(total / 3)));
    const seed = jobs.webSeedOf(job, ownerNotes);
    const turn = new WebTurn(seed, { search: (await d.store.settings()).webSearch ?? { provider: 'duckduckgo' }, perCall, total, onStatus: text => send('stage', { text }) });
    webTurns.push(turn);
    const run = webGuard((n: string, a: string, s: AbortSignal, r: number) => turn.run(n, a, s, r), why => {
      riskyWeb = why;
      send('stage', { text: `A web page looked like it held orders for an AI (${why}): it was marked as data and no more pages are read for this step.` });
    });
    return { tools: { defs: WEB_TOOLS, run, rounds: WEB_ROUNDS, onCall: (n, a) => send('stage', { text: callWords(n, a) }) }, web: { seed, perCall, total } };
  };
  const webTurns: WebTurn[] = [];
  let checks: CheckResult[] = [];
  let problems: string[] = [];
  let prevProblems: string[] = [];
  let tries = 0;
  const planned = step.files;
  // New files the last try left out (all else passed): the retry asks for only them, and keeps what came back before.
  let missing: string[] = [];
  let carry: jobs.Result['files'] = [];
  for (let attempt = 0; attempt < jobs.STEP_TRIES; attempt++) {
    tries = attempt + 1;
    if (attempt) send('stage', { text: `Check failed: ${problems[0]} Asking the ${role} to fix it (try ${attempt + 1} of ${jobs.STEP_TRIES}).` });
    try {
      const turnsBefore = webTurns.length;
      raw = await brain.ask(system, user, b.answer, text => send('text', { text }), signal, await webAsk());
      // Only a turn this try made (J2-24): with no web this try (webAsk gave none), the last turn is an earlier try's.
      const turn = webTurns.length > turnsBefore ? webTurns.at(-1) : undefined;
      web.push(...(turn?.uses.length ? turn.uses : brain.tools ?? []));
    } catch (e) {
      // The linked PC carries on and keeps the result: running the step again collects it instead of doing it again.
      if (lostOf(e)) return { error: `${(e as Error).message} Press Run step ${i + 1} again once that PC is back: its finished work is collected, not done again.` };
      return { error: (e as Error).message };
    }
    if (!planned.length) step.files = [];
    parsed = jobs.parseResult(raw, step.files, edit);
    if (!planned.length) parsed = await adoptAnswer(raw, parsed, step, i, root);
    // Edit blocks become whole files here, by code; a block that does not match one place is refused.
    const editProblems: string[] = [];
    for (const f of edit) {
      if (parsed.files.some(x => x.path === f)) continue;
      const mine = (parsed.edits ?? []).filter(e => e.path === f);
      if (!mine.length) continue;
      const r = jobs.applyEdits(f, texts[f] ?? '', mine);
      if ('problems' in r) editProblems.push(...r.problems);
      else parsed.files.push({ path: f, text: r.text });
    }
    // Files kept from the try before, which only left out new files: this try was asked for just those.
    for (const f of carry) if (!parsed.files.some(x => x.path === f.path)) parsed.files.push(f);
    // A file with Windows line ends keeps them when it comes back whole (edit blocks keep them in applyEdits).
    for (const f of parsed.files) f.text = jobs.sameLineEnds(texts[f.path], f.text);
    checks = await syntaxCheck(parsed.files);
    problems = [...editProblems, ...checks.filter(c => !c.ok).map(c => `${c.path} (${c.tool}): ${c.message.split('\n').slice(0, 3).join(' ')}`)];
    // A long file sent back as a fragment would lose the rest if saved.
    problems.push(...jobs.shrunk(texts, parsed.files));
    // A change to a long file can lose its ending (the program start, the last functions): send it back, unless the step's own words name what goes.
    for (const f of parsed.files) {
      const was = texts[f.path];
      if (was == null) continue;
      const said = `${step.title} ${step.brief}`.toLowerCase();
      const gone = jobs.droppedDefinitions(was, f.text).filter(n => !said.includes(n.toLowerCase()));
      if (gone.length) problems.push(`${f.path}: the change removed ${gone.slice(0, 5).join(', ')}${gone.length > 5 ? '…' : ''}. The file must still have everything it had, so put ${gone.length === 1 ? 'it' : 'them'} back and change only what the step needs.`);
      // A failing test is fixed in the code, not by deleting the test (unless the step says to remove tests).
      const fewer = /\b(remove|delete|drop)\b[^.]*\btests?\b/.test(said) ? null : jobs.droppedTests(was, f.text);
      if (fewer) problems.push(`${f.path}: the change left ${fewer.after} tests where there were ${fewer.before}. Keep every test; fix the code so the tests pass, not the tests.`);
    }
    // An answer stopped by its length limit may end part way through a file that still passes the checks.
    if (brain.cut) problems.push('The answer was cut off at its length limit, so a file may be unfinished. Send the files again, shorter: change only what the step needs.');
    if (step.files.length && !parsed.files.length && !editProblems.length) problems.push(edit.length ? `No change came back: give EDIT blocks for ${edit[0]} in the "=== EDIT: ${edit[0]} ===" form.` : `No file came back in the "=== FILE: ${step.files[0]} ===" form.`);
    // Some files came back but a planned new one did not: not done, never passed quietly (fault L1).
    missing = planned.length && parsed.files.length ? jobs.missingNew(step.files, texts, parsed.files) : [];
    if (missing.length) problems.push(jobs.missingWords(missing));
    // A small model often sends the files back as they were and says it fixed them.
    if (parsed.files.length && parsed.files.every(f => texts[f.path] != null && texts[f.path]!.replace(/\s+$/, '') === f.text.replace(/\s+$/, ''))) problems.push('The answer changed nothing: every file came back exactly as it was.');
    if (!problems.length) break;
    // The same "nothing changed" twice: a third try only costs minutes. The step may already be done.
    const same = jobs.repeatsNoChange(problems, prevProblems);
    prevProblems = [...problems];
    if (same) {
      problems.unshift('It came back unchanged twice, so the step may already be done: if the files already do what the step asks, press Mark done.');
      break;
    }
    if (brain.cut && jobs.contextAdvice(brain.ctx)) send('stage', { text: jobs.contextAdvice(brain.ctx) });
    carry = missing.length && problems.length === 1 ? [...parsed.files] : [];
    user = `${first}\n\n${jobs.fixMessage(problems, step.files, edit, missing)}`;
  }
  // The files a step with none planned ended up with go on the plan, so saving it (now or by hand later) may write them.
  if (!planned.length && step.files.length) await saveJob(job);
  const warnings = jobs.crossCheck(await webFiles(root, parsed.files));
  const risky = riskyWeb ? `A web page read for this step looked like it held orders for an AI (${riskyWeb}). It was marked as data and the web was stopped there, but check these files before you save them.` : '';
  return { result: { ...parsed, raw, checks, problems, warnings, base: Object.fromEntries(step.files.map(f => [f, textHash(texts[f] ?? null)])), exists: Object.fromEntries(step.files.map(f => [f, texts[f] != null])), tries, worker: brain.label, ...(web.length ? { web } : {}), ...(risky ? { risky } : {}) } };
}

/** A file's text as a short fingerprint (null: no file), kept with a step's result to see a change made after it ran. */
export const textHash = (text: string | null): string => (text == null ? 'none' : createHash('sha256').update(text).digest('hex').slice(0, 32));

/**
 * A save point of the project folder after a step saved files in it (src/savepoints.ts), named for the project and the
 * step, so the step's files are not taken for the next chat answer's work. Not for a job kept at the top of the
 * workspace: that history would hold every other project too. A fault here never fails the step: it is logged.
 */
export async function stepPoint(job: Job, i: number, root: string, wrote: string[]): Promise<string> {
  try {
    if (!wrote.length || (await sameFolder(root, await d.workspaceDir()))) return '';
    const p = await afterStep(root, job.name || job.goal, i + 1, [...new Set(wrote)]);
    if (/^No save point was kept/.test(p.said)) console.error(`Job ${job.id}, step ${i + 1}: ${p.said}`);
    return p.id;
  } catch (e) {
    console.error(`Job ${job.id}, step ${i + 1}: no save point (${(e as Error).message || String(e)})`);
    return '';
  }
}

const firstLine = (e: unknown) => ((e as Error)?.message || String(e)).split('\n')[0].slice(0, 160);

/**
 * Puts a step's files back as they were before it saved them (a new one is removed), and says what was put back and what
 * could not be: words to add to the reason the save stopped.
 */
async function putBack(root: string, before: { path: string; text: string | null }[], wrote: string[]): Promise<string> {
  const stuck: string[] = [];
  for (const b of before.filter(x => wrote.includes(x.path))) {
    try {
      if (b.text != null) {
        const back = await ws.save(root, b.path, b.text);
        if ('error' in back) stuck.push(b.path);
      } else {
        const full = await ws.inside(root, b.path);
        if (full) await rm(full, { force: true });
      }
    } catch {
      stuck.push(b.path);
    }
  }
  const back = wrote.filter(p => !stuck.includes(p));
  return `${back.length ? ` Nothing was kept: ${back.join(', ')} ${back.length > 1 ? 'were' : 'was'} put back as before.` : ''}${stuck.map(p => (before.find(b => b.path === p)?.text != null ? ` ${p} could not be put back: its text from before the step is in ${p}.bak.` : ` ${p} is new from this step and could not be removed.`)).join('')}`;
}

/** Saves a step's files (only the step's own) and marks it done; the names in the files go into the notes. */
export async function acceptStep(job: Job, i: number, files: { path?: unknown; text?: unknown }[], summary: unknown, auto = false, base?: Record<string, string>): Promise<{ job: Job } | { error: string; status: number }> {
  const step = job.steps[i];
  if (!step || step.status !== 'todo') return { status: 409, error: 'That step is not waiting to be done.' };
  if (step.files.length && !files.length) return { status: 400, error: 'There are no files to save for this step. Run it again, or press Mark done if you made the files yourself.' };
  for (const f of files) {
    const path = ws.cleanPath(f?.path);
    if (!path || !step.files.includes(path) || typeof f.text !== 'string') return { status: 400, error: `This step may not write ${String(f?.path)}.` };
    // A plan that names TOMLIN's own files (a planted plan.json) never gets them written (audit P5).
    if (ownedByTomlin(path)) return { status: 400, error: `${path}: a step never writes TOMLIN's own files (project plans, rules and cards, the person's notes). Nothing was saved.` };
  }
  const root = await jobRoot(job);
  // Every file is checked before any is saved, and each one's text now is kept: a later file that fails puts the earlier
  // ones back, so a step never leaves a project half changed.
  const before: { path: string; text: string | null }[] = [];
  for (const f of files) {
    const path = ws.cleanPath(f.path)!;
    if (!(await ws.inside(root, path))) return { status: 400, error: `${path}: that is not a file this step can save inside the project.` };
    if (Buffer.byteLength(String(f.text)) > ws.MAX_BYTES) return { status: 400, error: `${path}: that is over 1 MB, too big to save here. Nothing was saved.` };
    const now = await ws.read(root, path);
    // There but not readable (over 1 MB): saved over, it could not even be put back if a later file failed.
    if ('error' in now && (await thereOnDisk(root, path))) return { status: 409, error: `${path} is there but cannot be used by a step: ${now.error} Nothing was saved.` };
    const text = 'error' in now ? null : now.text;
    // Changed since the step read it (an editor, a chat, another step): saving would lose that change.
    if (base && path in base && base[path] !== textHash(text)) return { status: 409, error: `${path} has changed since this step was written, so saving would lose that change. Nothing was saved. Run the step again so it starts from the file as it is now.` };
    before.push({ path, text });
  }
  const wrote: string[] = [];
  for (const f of files) {
    // A save that throws (a read-only file, one held by another program, a full disk) is put back like one that says
    // why: the earlier files of the step were left changed and the step To do (outside audit M5, 17 Dec 2026).
    const r = await ws.save(root, f.path, f.text).catch((e: unknown) => ({ error: `it could not be saved (${firstLine(e)}).` }));
    if ('error' in r) return { status: 400, error: `${String(f.path)}: ${r.error}${await putBack(root, before, wrote)}` };
    wrote.push(r.path);
  }
  // The plan is saved last: when that save fails, the files go back as they were, so the step stays To do with nothing
  // changed and Save works again (before, the files kept the new text and the next Save met its own change: third audit CR13).
  const was = JSON.stringify({ step, notes: job.notes, judged: job.judged });
  step.status = 'done';
  step.summary = String(summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
  step.wrote = wrote;
  // New work: the final check (Check and redo) looks at the project afresh, and what was wrong last time is told no more.
  delete job.judged;
  delete step.fault;
  delete step.minor;
  delete step.checked;
  job.notes = jobs.addNote(job.notes, i + 1, step.title, step.summary, files.map(f => jobs.factsOf(ws.cleanPath(f.path)!, String(f.text))));
  try {
    await saveJob(job);
  } catch (e) {
    const old = JSON.parse(was) as { step: Job['steps'][number]; notes: string; judged?: Job['judged'] };
    for (const k of Object.keys(step) as (keyof typeof step)[]) delete step[k];
    Object.assign(step, old.step);
    job.notes = old.notes;
    if (old.judged === undefined) delete job.judged;
    else job.judged = old.judged;
    return { status: 500, error: `The plan could not be saved (${firstLine(e)}), so the step is still To do.${await putBack(root, before, wrote)} Press Save again.` };
  }
  await addEvent(job.id, { type: 'saved', n: i, files: wrote, auto, left: left(job) });
  await stepPoint(job, i, root, wrote);
  return { job };
}

/** The reviewer reads one step's proposed files against its brief and the names in the other files. */
export async function reviewStep(job: Job, i: number, files: { path: string; text: string }[], findings: string[], send: Send, signal: AbortSignal): Promise<{ ok: boolean | null; problems: string[]; text: string } | { error: string }> {
  let brain: Brain;
  try {
    brain = (await seatBrain(teamOf(job), 'audit', 'the final reviewer', text => send('stage', { text }), signal)).brain;
  } catch (e) {
    return { error: (e as Error).message };
  }
  send('stage', { text: `The reviewer (${brain.label}) is reading step ${i + 1}…` });
  const notes = home.pendingNotes(await loadEvents(job.id), 'reviewer');
  const front = await packetFront(job.id, brain.ctx, null, `${job.steps[i].title} ${job.steps[i].brief}`);
  try {
    const text = await brain.ask(jobs.REVIEW_SYSTEM, jobs.reviewUser(job, job.steps[i], files, findings, jobs.budget(brain.ctx, front.text.length).input, notes.map(x => x.text), front.text), 500, t => send('review-text', { text: t }), signal);
    const rv = jobs.parseReview(text);
    await addEvent(job.id, { type: 'review', n: i, ok: rv.ok, problems: rv.problems.length, notes: notes.map(x => x.id) });
    return { ...rv, text };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
