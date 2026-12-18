// The final check of a finished project (Check and redo on its plan): it starts and ends on the planner. The project
// manager (the final review seat) gives each written item a verdict, a model on this PC that reads pictures looks at each
// picture, and what is badly wrong is set aside in the reject folder and sent back to To do with what went wrong and a
// revised brief or picture prompt, so the run does it again with the same staff member and checks it again. The plain
// parts are in src/redo.ts and src/rejects.ts.
import { readFile } from 'node:fs/promises';
import * as jobs from '../jobs.ts';
import * as ws from '../workspace.ts';
import * as redo from '../redo.ts';
import { rejectFiles, rejectFolder } from '../rejects.ts';
import { pictureKind, PIC_MAX_BYTES } from '../askpics.ts';
import { syntaxCheck } from '../checks.ts';
import { d, type Send } from './shared.ts';
import { seatBrain, teamOf, whoDoes } from './sizing.ts';
import { addEvent, jobRoot, loadJob, packetFront, saveJob, webFiles } from './jobfiles.ts';

/** How a final check ended: the items sent back, the items that need the person, and what was said. */
export interface Judged {
  redone: number[];
  stuck: number[];
  said: string;
}

/** The words for "no model here reads pictures", with how many pictures were left unchecked. */
export const noLookerWords = (n: number) => `No model on this PC reads pictures, so ${n === 1 ? 'the picture was' : `the ${n} pictures were`} not checked. To have pictures checked, put a chat model that reads pictures on this PC (its mmproj file beside it).`;

/** The final check of job `id`, once every item is done. Never throws: a fault is said and the run goes on as finished. */
export async function judgeJob(id: string, send: Send, signal: AbortSignal): Promise<Judged> {
  const job = await loadJob(id);
  if (!job) return { redone: [], stuck: [], said: '' };
  const root = await jobRoot(job);
  const verdicts: (redo.ItemVerdict & { by: redo.Rejection['by']; file?: string })[] = [];
  const notes: string[] = [];

  // 1. The written items: the project manager (the final review seat) gives each a verdict.
  const written = job.steps.filter(redo.judgedByPlanner);
  if (written.length && !whoDoes(teamOf(job), 'audit')) notes.push('Nobody does the final review on this project, so the written items were not checked.');
  else if (written.length) {
    try {
      const { brain } = await seatBrain(teamOf(job), 'audit', 'the final check', text => send('stage', { text }), signal);
      send('stage', { text: `${brain.label} is checking the finished work, item by item…` });
      const texts: Record<string, string> = {};
      for (const p of new Set(written.flatMap(s => s.wrote))) {
        const r = await ws.read(root, p);
        if (!('error' in r)) texts[p] = r.text;
      }
      const checks = await syntaxCheck(Object.entries(texts).map(([path, text]) => ({ path, text })));
      const findings = [...jobs.crossCheck(await webFiles(root)), ...checks.filter(c => !c.ok).map(c => `${c.path} (${c.tool}) fails: ${c.message.split('\n')[0]}`)];
      const front = await packetFront(job.id, brain.ctx, null, job.goal);
      const answer = await brain.ask(redo.VERDICT_SYSTEM, redo.verdictUser(job, texts, findings, jobs.budget(brain.ctx, front.text.length).input, front.text), 1500, () => undefined, signal);
      for (const v of redo.parseVerdicts(answer, job.steps)) verdicts.push({ ...v, by: 'review' });
    } catch (e) {
      if (signal.aborted) return { redone: [], stuck: [], said: 'Stopped.' };
      notes.push(`The final check of the written items could not run: ${(e as Error).message}`);
    }
  }

  // 2. The pictures: each one looked at by a model on this PC that reads pictures, against its brief.
  const pictures = job.steps.map((s, n) => ({ s, n, file: jobs.drawnFile(s.summary) })).filter(x => x.s.status === 'done' && redo.isPicture(x.s) && !x.s.checked && x.s.keep !== true && x.file);
  let pictureWords = '';
  if (pictures.length) {
    const looker = await (d.lookAt?.() ?? Promise.resolve(null)).catch(() => null);
    if (!looker) pictureWords = noLookerWords(pictures.length);
    else {
      let looked = 0;
      for (const { s, n, file } of pictures) {
        if (signal.aborted) break;
        const full = await ws.inside(root, file!, false);
        const data = full ? await readFile(full).catch(() => null) : null;
        const mime = data ? pictureKind(data) : '';
        if (!data || data.length > PIC_MAX_BYTES || (mime !== 'image/png' && mime !== 'image/jpeg')) {
          notes.push(`Step ${n + 1}'s picture (${file}) is not a PNG or JPEG picture that can be looked at, so it was not checked.`);
          continue;
        }
        send('stage', { text: `${looker.label} is looking at step ${n + 1}'s picture…` });
        try {
          const r = redo.parsePictureReview(await looker.ask(redo.PICTURE_REVIEW_SYSTEM, redo.pictureReviewUser(s, file!), { mime, data }, text => send('stage', { text }), signal));
          looked++;
          if (r.fault) verdicts.push({ n, verdict: 'major', why: r.why, ...(r.prompt ? { revised: r.prompt } : {}), by: 'pictures', file: file! });
          else {
            s.checked = true;
            if (r.unclear) notes.push(`The picture check gave no clear answer about step ${n + 1}'s picture, so it was kept.`);
          }
        } catch (e) {
          if (signal.aborted) break;
          notes.push(`The picture check could not run: ${(e as Error).message}`);
          break;
        }
      }
      pictureWords = looked ? `${looker.label} looked at ${looked} picture${looked === 1 ? '' : 's'}.` : '';
    }
  }

  // 3. What it found: a minor fault is noted on the item; a major one is set aside and sent back, or asks the person.
  const at = new Date();
  const folder = rejectFolder(at);
  const redone: number[] = [];
  const stuck: number[] = [];
  let minor = 0;
  for (const v of verdicts) {
    const s = job.steps[v.n];
    if (!s) continue;
    if (v.verdict === 'pass') continue;
    if (v.verdict === 'minor') {
      s.minor = v.why;
      minor++;
      continue;
    }
    const files = v.file ? [v.file] : [...s.wrote];
    if ((s.redos ?? 0) >= redo.MAX_REDOS) {
      redo.sendBack(s, v, at.toISOString(), folder, files);
      stuck.push(v.n);
      continue;
    }
    await rejectFiles(root, folder, files, { n: v.n, title: s.title, why: v.why, brief: s.brief, by: v.by === 'pictures' ? 'the picture check' : 'the final check', redo: (s.redos ?? 0) + 1, of: redo.MAX_REDOS, now: at });
    redo.sendBack(s, v, at.toISOString(), folder, files);
    job.notes = jobs.dropNote(job.notes, v.n + 1);
    redone.push(v.n);
    await addEvent(job.id, { type: 'reject', n: v.n, why: v.why, folder, redo: s.redos ?? 1, by: v.by });
  }
  // Checked with nothing sent back: not checked again until an item is done again (acceptStep clears this).
  const all = [pictureWords, ...notes].filter(Boolean).join(' ');
  if (!redone.length) job.judged = { at: at.toISOString(), pictures: all, minor };
  else delete job.judged;
  await saveJob(job);
  await addEvent(job.id, { type: 'judge', redone, stuck, minor, pictures: all });
  const said = stuck.length
    ? redo.stuckWords(job, stuck)
    : redone.length
      ? `The final check sent back ${redone.map(n => `item ${n + 1} (${job.steps[n].fault})`).join('; ')} to be done again. The rejected work is in ${folder}.${all ? ` ${all}` : ''}`
      : `The final check found nothing to do again${minor ? `; ${minor} small fault${minor === 1 ? ' is' : 's are'} noted on the plan` : ''}.${all ? ` ${all}` : ''}`;
  send('stage', { text: said });
  return { redone, stuck, said };
}
