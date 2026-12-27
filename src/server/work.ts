// The workspace: its files, the live preview, the blog writer and Start project.
import type { ServerResponse } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { basename, extname, join } from 'node:path';
import { externalWhy } from '../externalfolder.ts';
import * as externals from '../externalstore.ts';
import { repeatWatch, streamChat } from '../engine.ts';
import { cleanPrompt } from '../chatpic.ts';
import { toneOf } from '../persona.ts';
import { nowModel, sizeB, roleOf, drawsFor, drawsPictures, type StaffMember } from '../staff.ts';
import * as ws from '../workspace.ts';
import { blogAsk, blogSystem, splitPost, blogSlug, blogFile, isBlogPath, withoutFrontMatter, BLOG_PICTURE_SYSTEM } from '../blog.ts';
import { saveProjectFiles } from '../projectsave.ts';
import * as project from '../project.ts';
import { jobId, validId, cleanProjectFolder, cleanTeam, datedFolder, folderStamp, projectFolderFrom, type Team } from '../jobs.ts';
import { checkMessage, REFUSAL } from '../filter.ts';
import { HOME, ROOT, type Routes, SECURITY_HEADERS, chats, json, shortName, staff, staffId, store, workspaceDir } from './core.ts';
import { chat, chatFit, chatList, images, lastUsed, main, runOf } from './panes.ts';
import { answeringBusy, askOnce, endAnswer, imageSpecialist, takeChat } from './answering.ts';
import { jobRoutes } from './jobs.ts';
import { plainPictureAsk } from '../picturestep.ts';
import { appLock, appLockOn } from './locks.ts';

// ---- Live preview (PLAN F10 G7): the workspace's pages, shown in a sandbox beside a job ----
// Served at /preview/<key>/<path>: the key is made at each start and given only to the page (through /api/preview,
// behind the app lock), so the frame's own requests need no cookie. Every answer carries a CSP sandbox: the page runs
// its own scripts but has no origin of its own, cannot call TOMLIN or any other address (connect-src 'none'),
// cannot load anything from outside this PC, and cannot send a form.
// The key is made again each time the app locks (T20), so a key given out before it locked opens nothing after.
let PREVIEW_KEY = randomBytes(16).toString('hex');
let keyLocks = 0;
function previewKey(): string {
  if (appLock.locks !== keyLocks) [PREVIEW_KEY, keyLocks] = [randomBytes(16).toString('hex'), appLock.locks];
  return PREVIEW_KEY;
}
const PREVIEW_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8', '.xml': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const PREVIEW_HEADERS = {
  'content-security-policy': "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'; frame-ancestors 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};

/** The key a preview frame named is this start's key, compared in constant time. */
export function samePreviewKey(given: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(previewKey());
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function previewFile(res: ServerResponse, path: string): Promise<void> {
  const m = /^\/preview\/([a-f0-9]{32})\/(.+)$/.exec(path);
  const notHere = (why: string) => {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...PREVIEW_HEADERS });
    res.end(why);
  };
  if (!m || !samePreviewKey(m[1])) return notHere('This preview is out of date: press Reload in the job window.');
  // The frame's own requests carry no cookie, so the key opens it; while the app lock is shut, it opens nothing.
  if (appLockOn() && !appLock.isOpen()) return notHere('TOMLIN is locked. Open it with its PIN, then press Reload.');
  let rel: string;
  try {
    rel = decodeURIComponent(m[2]);
  } catch {
    return notHere('Not found.');
  }
  const type = PREVIEW_TYPES[extname(rel).toLowerCase()];
  const full = type ? await ws.inside(await workspaceDir(), rel, false) : null;
  const st = full ? await stat(full).catch(() => null) : null;
  if (!full || !st?.isFile() || st.size > ws.MAX_BYTES) return notHere(`${rel} is not in the workspace (or is not a file a page can show).`);
  res.writeHead(200, { 'content-type': type, ...PREVIEW_HEADERS });
  res.end(await readFile(full));
}

/** The pages the preview can show (newest first), the key, and a stamp that changes whenever a workspace file does. */
async function previewView() {
  const files = await ws.listEvery(await workspaceDir());
  return {
    key: previewKey(),
    pages: files.filter(f => /\.html?$/i.test(f.path) && !f.path.startsWith('jobs/')).map(f => f.path),
    stamp: files.reduce((t, f) => (f.at > t ? f.at : t), '') + `:${files.length}`,
  };
}

// ---- Files and the blog writer ----

/** The blog post, written by the connected chat model and streamed to the page. Nothing is saved until the person says. */
async function blogWrite(res: ServerResponse, b: Record<string, unknown>): Promise<void> {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', ...SECURITY_HEADERS });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const ask = blogAsk(b);
  if (!ask) { send('error', { text: 'Type what the post is about first.' }); return void res.end(); }
  if (chat.view.state !== 'connected' || !chat.worker.base) { send('error', { text: 'No chat model is loaded: the blog writer uses the one in the host\'s chat. Press Connect there, then press Write the post again.' }); return void res.end(); }
  const verdict = checkMessage(ask.topic, { recent: [] });
  if (!verdict.ok) { send('refused', { text: REFUSAL[verdict.reason] }); return void res.end(); }
  if (answeringBusy(main())) { send('error', { text: 'The chat model is answering in a chat now. Wait for it to finish (or press Stop in that chat), then press Write the post again.' }); return void res.end(); }
  const ac = new AbortController();
  takeChat(ac, main(), '', '', 'The blog writer');
  res.once('close', () => endAnswer(ac));
  lastUsed.chat = Date.now();
  res.on('close', () => ac.abort());
  let shown = '';
  try {
    // The tone picked in the blog writer, else the chat's.
    const tone = toneOf(typeof b.tone === 'string' && b.tone ? b.tone : (await store.settings()).tone).prompt;
    const repeats = repeatWatch();
    await streamChat(chat.worker.base, chat.view.model ?? '', [{ role: 'system', content: blogSystem(ask, tone) }, { role: 'user', content: `Write the post about: ${ask.topic}` }], text => {
      const cut = repeats(text);
      shown = cut ?? text;
      send('text', { text: shown });
      if (cut !== null) ac.abort();
    }, ac.signal, 2048);
  } catch (error) {
    if (!ac.signal.aborted) { send('error', { text: `The model stopped part-way: ${(error as Error).message}. Try again.` }); return void res.end(); }
  } finally {
    endAnswer(ac);
    lastUsed.chat = Date.now();
  }
  const post = splitPost(shown);
  send('done', { title: post.title, body: post.body, words: post.body.split(/\s+/).filter(Boolean).length });
  res.end();
}

/** Saves the post as blog/<name>.md in the workspace (never over an existing post: a number is added). */
async function blogSave(b: Record<string, unknown>) {
  const root = await workspaceDir();
  const title = String(b.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const text = String(b.body ?? '').trim();
  if (!title || !text) return { status: 400, body: { error: 'The post needs a title and some text.' } };
  // Saving the same post again writes over its own file (the old version is kept as .bak); a new post gets a new name.
  const again = isBlogPath(b.path) && (await ws.read(root, b.path).then(r => !('error' in r))) ? b.path : '';
  // A new post claims its name by making the file only if it is not there ('wx'): two saves at once never share one,
  // and a file there that cannot be read is passed by, not written over (as Save note does: L11, after audit W-F02).
  const r = again ? await ws.save(root, again, blogFile(title, text)) : await ws.saveNew(root, `blog/${blogSlug(title)}.md`, blogFile(title, text));
  return 'error' in r ? { status: 400, body: r } : { status: 200, body: { path: r.path } };
}

/** A saved post's title and opening (the picture prompt is written from them). */
async function blogOpening(path: unknown) {
  const root = await workspaceDir();
  const file = await ws.read(root, path);
  if ('error' in file) return { error: file.error, root, file: null, name: '', opening: '' };
  const title = /^title:\s*(".*")\s*$/m.exec(file.text)?.[1];
  // A title edited by hand with quotes inside is not JSON: the file's name stands in for it (S1-19), never a fault.
  const name = (() => { try { const t: unknown = title ? JSON.parse(title) : ''; return typeof t === 'string' && t ? t : file.path; } catch { return file.path; } })();
  const opening = withoutFrontMatter(file.text).replace(/^#.*\n/, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim().slice(0, 900);
  return { error: '', root, file, name, opening };
}

/** Said when the chat model is answering already: the picture prompt waits its turn as a post does (S1-17). */
const PROMPT_BUSY = 'The chat model is answering in a chat now. Wait for it to finish (or press Stop in that chat), then try again.';
/** The picture prompt from the chat model, taking the runner as the blog writer does (null: it is answering now). */
async function promptOnce(name: string, opening: string): Promise<string | null> {
  if (answeringBusy(main())) return null;
  const ac = new AbortController();
  takeChat(ac, main(), '', '', 'The blog writer');
  try {
    return cleanPrompt(await askOnce(BLOG_PICTURE_SYSTEM, `Title: ${name}\n\n${opening}`, 120, ac.signal));
  } finally {
    endAnswer(ac);
  }
}

/**
 * The picture prompt for a saved post, written by the chat model and shown in the "Send to…" card before anything is
 * drawn (read it, change it, copy it, or send it to an artist). The artist suggested is the one chosen to draw, unless
 * they only make icons (the designer would turn the post's photo into one).
 */
async function blogPrompt(b: Record<string, unknown>) {
  if (chat.view.state !== 'connected') return { status: 409, body: { error: 'Connect a chat model first: it writes the picture prompt from the post.' } };
  const post = await blogOpening(b.path);
  if (!post.file) return { status: 404, body: { error: post.error } };
  const prompt = await promptOnce(post.name, post.opening);
  if (prompt === null) return { status: 409, body: { error: PROMPT_BUSY } };
  if (!prompt) return { status: 500, body: { error: 'The chat model could not think of a picture. Try again.' } };
  const chosen = await imageSpecialist();
  return { status: 200, body: { prompt, as: chosen && drawsFor(chosen.role, 'blog') ? `staff:${chosen.id}` : '' } };
}

/**
 * A picture for a saved post: drawn from the prompt sent from the card (or one the chat model writes now), by the artist
 * picked there (or none: this PC's picture model), and copied next to the post.
 */
async function blogPicture(b: Record<string, unknown>) {
  // {chat, as}: the chat the picture goes into ('' = none) and who draws it ('' = nobody), named by the page. The
  // server's open chat and "Draw as" are whichever window chose last, so they decide neither.
  if (typeof b.chat !== 'string' || typeof b.as !== 'string') return { status: 400, body: { error: 'Nothing was drawn: this names no chat or artist for the picture (the page may be from an older TOMLIN). Reload the page, then draw again.' } };
  const inChat = b.chat ? await chats.get(b.chat) : null;
  if (b.chat && !inChat) return { status: 404, body: { error: 'Nothing was drawn: the chat this picture was for is not there any more (it may have been deleted in another window). Open a chat from the list, then draw again.' } };
  const given = typeof b.prompt === 'string' ? b.prompt.replace(/\s+/g, ' ').trim().slice(0, 1000) : '';
  if (!given && chat.view.state !== 'connected') return { status: 409, body: { error: 'Connect a chat model first: it writes the picture prompt from the post.' } };
  if (images.pane.view.state !== 'connected') return { status: 409, body: { error: 'Connect a picture model in the Images window first. Nothing loads by itself.' } };
  const post = await blogOpening(b.path);
  if (!post.file) return { status: 404, body: { error: post.error } };
  // Only a blog post is rewritten with its picture: any other file named here would lose its first heading (F15).
  if (!isBlogPath(post.file.path)) return { status: 400, body: { error: 'A picture is added to a blog post only (a file in the blog folder). Nothing was drawn.' } };
  const { root, file, name } = post;
  const prompt = given || (await promptOnce(name, post.opening));
  if (prompt === null) return { status: 409, body: { error: PROMPT_BUSY } };
  if (!prompt) return { status: 500, body: { error: 'The chat model could not think of a picture. Try again.' } };
  // Picked in the card ("staff:<id>", or '' for nobody).
  const who = staffId(b.as) ? staff.get(b.as.slice(6)) ?? null : null;
  if (b.as && (!who || !drawsPictures(who.role))) return { status: 400, body: { error: 'That artist is not on the team any more. Pick another in the card.' } };
  // The blog writer is opened from a chat: its picture belongs to the chat that window had open.
  const job = await images.generate({ prompt, drafts: 1, source: 'chat', mode: 'blog', chat: inChat?.id, ...(who ? { as: who.id } : {}) });
  if (!('id' in job)) return { status: 422, body: { error: job.error } };
  await job.done;
  const pic = job.results[0];
  if (!pic) return { status: 500, body: { error: job.error ?? 'The picture did not come out. Try again.' } };
  await images.gallery.update(pic.id, { kept: true });
  const from = await images.gallery.file(pic.output);
  if (!from) return { status: 500, body: { error: 'The picture file is missing.' } };
  const ext = pic.output.slice(pic.output.lastIndexOf('.'));
  // Beside the post, never over a file of that name there (files audit F15).
  const picRel = await ws.copyInNew(root, file.path.replace(/\.md$/i, '') + ext, from);
  if (!picRel) return { status: 400, body: { error: 'Could not place the picture next to the post.' } };
  const base = picRel.split('/').pop()!;
  // Read again: the post may have been changed in Files while the picture was drawn (minutes), and that change stays.
  const again = await blogOpening(b.path);
  const body = withoutFrontMatter(again.file?.text ?? file.text).replace(/^#.*\n+/, '').replace(/^!\[[^\]]*\]\([^)]*\)\s*/, '');
  const text = blogFile(name, body.trim(), { picture: base, alt: pic.altText ?? name });
  const saved = await ws.save(root, file.path, text);
  return 'error' in saved ? { status: 400, body: saved } : { status: 200, body: { path: file.path, picture: picRel, prompt } };
}

// ---- Start project: the questions, the look, who could do each kind of work; code writes the cards into the job folder ----

/** Everyone and everything that could do project work: hires here and on linked PCs, and models nobody was hired on yet. */
async function projectCandidates(): Promise<project.Candidate[]> {
  const s = await store.settings();
  const models = chatList();
  const pictures = images.list();
  const fitLevel = (id: string) => chatFit(id, runOf(s, id)).level;
  const local = (m: { id: string; name: string; bytes: number }, hire: StaffMember | null): project.Candidate =>
    ({ kind: 'chat', hire: hire?.name ?? null, role: hire?.role ?? null, model: shortName(m.name), where: 'This PC', sizeB: sizeB(m.name, m.bytes), ctx: runOf(s, m.id).ctx, fit: fitLevel(m.id) });
  const out: project.Candidate[] = [];
  for (const h of staff.list()) {
    const now = nowModel(h);
    if (roleOf(h.role).kind) {
      // A Videographer makes clips: not a candidate for a step (a picture or words).
      const x = drawsPictures(h.role) ? pictures.find(p => p.id === now && p.installed) : undefined;
      if (x) out.push({ kind: 'image', hire: h.name, role: h.role, model: shortName(x.name), where: 'This PC', sizeB: 0, ctx: 0, fit: x.fit.level });
    } else if (now?.startsWith('remote:')) {
      const r = s.remotes.find(x => x.id === now.slice(7));
      const hello = r ? jobRoutes.lastHello(r.id) : null;
      if (r && hello?.model) out.push({ kind: 'chat', hire: h.name, role: h.role, model: shortName(hello.model), where: r.name, sizeB: sizeB(hello.model, 0), ctx: hello.ctx, fit: 'ok' });
    } else {
      const m = models.find(x => x.id === now);
      if (m) out.push(local(m, h));
    }
  }
  for (const m of models) out.push(local(m, null));
  for (const x of pictures.filter(p => p.installed)) out.push({ kind: 'image', hire: null, role: null, model: shortName(x.name), where: 'This PC', sizeB: 0, ctx: 0, fit: x.fit.level });
  return out;
}

/** Projects saved from Start project that have no plan yet (newest first). */
async function savedProjects() {
  const root = await workspaceDir();
  // Only the jobs folder, every file in it: the newest 500 of the whole workspace left older projects out.
  const files = new Set((await ws.listEvery(root, 'jobs')).map(f => f.path));
  const out: { id: string; statement: string; created: string }[] = [];
  for (const f of files) {
    const m = /^jobs\/([^/]+)\/project\.json$/.exec(f);
    if (!m || files.has(`jobs/${m[1]}/plan.json`)) continue;
    const r = await ws.read(root, f);
    if ('error' in r) continue;
    try {
      const p = JSON.parse(r.text);
      out.push({ id: m[1], statement: String(p.name || p.answers?.statement || p.prompt || ''), created: String(p.created ?? '') });
    } catch { /* a broken file is left alone */ }
  }
  return out.sort((a, b) => b.created.localeCompare(a.created));
}

/** The hires who chat: who may lead a project (artists and designers draw). */
const chatHireIds = () => staff.list().filter(m => !roleOf(m.role).kind).map(m => m.id);
/** The hires who draw: the ones an artist seat may name. */
const artistIds = () => staff.list().filter(m => drawsPictures(m.role)).map(m => m.id);
/**
 * A new project's team: {pm} (Home's Staff) and {team: {coder, writer, artist, audit, expect}} (the Planner page), so
 * every seat is set when the project is made, not only once a plan exists (8 Dec 2026: the coder and writer had to be
 * written into project.json by hand).
 */
const newTeam = (b: Record<string, unknown>): Team => {
  const t = b.team && typeof b.team === 'object' ? (b.team as Record<string, unknown>) : {};
  return cleanTeam({ ...t, pm: String(b.pm ?? t.pm ?? '') }, chatHireIds(), undefined, artistIds());
};

/**
 * A new folder of this project's own, `base` or "base 2", "base 3"...: making it is what claims the name, so two projects
 * at the same moment cannot share one. A name already there, or a link leading out of the workspace, is passed over.
 */
async function newFolder(root: string, base: string, nameOf: (n: number) => string = n => (n === 1 ? base : `${base} ${n}`)): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const name = nameOf(n);
    const full = await ws.inside(root, name, false);
    if (!full) continue;
    try {
      await mkdir(full);
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new Error(`no free name for ${base}`);
}

/**
 * Home's name, folder and project manager, cleaned: the folder is made inside the workspace, never through a link that
 * leads out of it. Left empty, it is a new one named after the project (the date and time when the name cannot be one);
 * one the person typed may already be there, for projects they share a folder on purpose. An error in words when the
 * folder cannot be one. Call it after everything else that can refuse: a refused project leaves no folder behind.
 */
async function projectPlace(b: Record<string, unknown>): Promise<{ folder: string; team: Team } | { error: string }> {
  const typed = String(b.folder ?? '').trim();
  // {dated: true} (the Planner page) with no name and no folder typed: the date and a letter, "2026-12-08a".
  const now = new Date();
  const dated = !typed && b.dated === true && !/[\p{L}\p{N}]/u.test(String(b.name ?? ''));
  let folder = typed ? cleanProjectFolder(typed) : dated ? datedFolder(now, 1) : projectFolderFrom(b.name);
  if (!folder) return { error: 'Use a plain folder name for the project, such as 2026-10-07-1116 or tip-calculator (no : * ? " < > |, and not "jobs", "chats" or "notes": those folders are kept for the plans, quick chats and notes). It is made inside the workspace folder; to work somewhere else, change the workspace folder in Files.' };
  try {
    const root = await workspaceDir();
    await mkdir(root, { recursive: true });
    if (typed) {
      const full = await ws.inside(root, folder, false);
      if (!full) return { error: 'That project folder leads outside the workspace folder (it goes through a link to somewhere else), so nothing was made. Type another name, or leave it empty.' };
      await mkdir(full, { recursive: true });
    } else folder = dated ? await newFolder(root, folder, n => datedFolder(now, n)) : await newFolder(root, folder);
  } catch (err) {
    return { error: `The project folder could not be made in the workspace folder (${(err as NodeJS.ErrnoException).code ?? 'Windows would not make it'}). Check the workspace folder in Files, then try again.` };
  }
  return { folder, team: newTeam(b) };
}

/**
 * "Lets create a project" on Home, Lets go!: the project's folder, its Scope card (the person's own words, by code) and
 * the default design brief, then a chat in it with the hire picked under Staff (Default: the hire on the strongest worker
 * available). The page sends the prompt in that chat as a normal message, and its first answer is also kept as a file
 * in the project. Without {go: true} (Claude's own calls) only the project is made, as before.
 * {go: true, plan: true} (Home's Lets go! now): no chat; the page adds the project to the queue, which plans and splits
 * it as a project started anywhere else (a plain picture request becomes one picture step) and runs its steps.
 */
async function projectCreate(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const planned = b.go === true && b.plan === true;
  const go = b.go === true && !planned;
  const picked = b.go === true && typeof b.pm === 'string' && b.pm ? staff.get(b.pm) : undefined;
  if (b.go === true && b.pm && (!picked || roleOf(picked.role).kind)) return { status: 400, body: { error: 'That hire is not on the staff any more (or only draws). Pick another under Staff, or Default, then press Lets go! again.' } };
  // Planned: a planner is needed, unless the request is a picture alone (that needs an artist, not a planner).
  const pictureOnly = planned && plainPictureAsk(String(b.prompt ?? '').trim() || String(b.about ?? '').trim());
  if (planned && !pictureOnly && !picked && !(await jobRoutes.strongestHire())) return { status: 409, body: { error: 'Nobody can plan it now: each hire who chats is on a PC that is off or not answering, is on a PC set to Backups only, or has no model that fits. Turn that PC on, or move a hire to this PC (Staff), then press Lets go! again. Nothing was made.' } };
  if (pictureOnly && !staff.list().some(m => drawsPictures(m.role))) return { status: 409, body: { error: 'Nobody on the team draws: hire an artist (Setup staff), then press Lets go! again. Nothing was made.' } };
  const hire = go ? picked ?? (await jobRoutes.strongestHire()) : null;
  if (go && !hire) return { status: 409, body: { error: 'Nobody can take the prompt now: each hire who chats is on a PC that is off or not answering, is on a PC set to Backups only, or has no model that fits. Turn that PC on, or move a hire to this PC (Staff), then press Lets go! again. Nothing was made.' } };
  // {fromChat: true}: "+ New project…" in a chat's project list, a name alone (never with Lets go!, which sends a prompt).
  const nameOnly = b.fromChat === true && !go;
  const words = project.cleanQuick(b, '', nameOnly);
  if ('error' in words) return { status: 400, body: words };
  const verdict = checkMessage([words.name, words.about, words.prompt].join('\n'), { recent: [] });
  if (!verdict.ok) return { status: 400, body: { error: REFUSAL[verdict.reason] } };
  // "Use an existing folder": the project works in that folder, in place (no copy, no new folder). Set here, by this PC's
  // owner (this is the page's own door; a guest or a linked PC has none), and checked as src/externalfolder.ts says.
  const existing = typeof b.existingFolder === 'string' ? b.existingFolder.trim() : '';
  const outside = existing ? externalWhy(existing) : null;
  if (outside && 'error' in outside) return { status: 400, body: { error: `${outside.error} Nothing was made.` } };
  // A project in an existing folder gets its own folder in the workspace too (made from its name, never one typed): if
  // that outside folder is cleared or its entry lost, it works there, never in the workspace's top with every other
  // project's files (planner audit PR1).
  const place = await projectPlace(outside ? { ...b, folder: '', dated: false, name: String(b.name ?? '').trim() || `Project ${'folder' in outside ? basename(outside.folder) : ''}` } : b);
  if ('error' in place) return { status: 400, body: place };
  const q = project.cleanQuick(b, place.folder, nameOnly);
  if ('error' in q) return { status: 400, body: q };
  // Named by the folder when no name is typed (the folder itself stays out of the project's own files).
  if (outside && 'folder' in outside && !String(b.name ?? '').trim()) q.name = `Project ${basename(outside.folder)}`;
  // A mini description that wishes for what nobody can promise goes on the Scope card as a hope, not as the statement.
  const hope = q.about && project.wishLine(q.about) ? q.about : null;
  const wish = project.wishLine(q.about, q.prompt);
  const now = new Date();
  const id = jobId(now);
  const scope = project.quickScope(q, hope);
  const brief = project.designBrief(project.DESIGN_DEFAULT);
  const root = await workspaceDir();
  // The chat the prompt goes into: made first, so the project file names it (Recent projects opens it).
  const made = hire ? await chats.create(`staff:${hire.id}`) : null;
  // project.json last, and the folder taken away on a failure: a failed one is never listed, nor shown twice after a retry (third audit CR09).
  const saved = await saveProjectFiles(root, id, { 'project.json': JSON.stringify({ id, created: now.toISOString(), ...q, team: place.team, wish, ...(made && hire ? { chat: made.id, hire: hire.id } : {}) }, null, 2), 'scope.md': scope, 'design.md': brief });
  if ('error' in saved) {
    if (made) await chats.remove(made.id);
    return { status: 500, body: { error: `The project could not be saved in the workspace folder (${saved.error}).` } };
  }
  // The folder is kept in TOMLIN's own data folder, not in the project's files (src/externalstore.ts).
  if (outside && 'folder' in outside) await externals.set(id, outside.folder);
  if (made) {
    await chats.setProject(made.id, id);
    await chats.mark(made.id, { saveAnswer: true });
  }
  return { status: 200, body: { id, name: q.name, folder: q.folder, path: outside && 'folder' in outside ? outside.folder : join(root, ...q.folder.split('/')), ...(made && hire ? { chat: made.id, hire: hire.name } : {}), ...(planned ? { plan: true, picture: pictureOnly } : {}) } };
}

/**
 * {id, team}: the seats of a project with no plan yet (the Planner page's staff chips), kept in its project.json; the
 * plan takes them when it is made (src/jobrun/actions.ts). A project with a plan changes its team with /api/jobs/change.
 */
async function projectTeam(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  if (!validId(b.id)) return { status: 400, body: { error: 'That is not one of the projects here.' } };
  if (await jobRoutes.loadJob(b.id)) return { status: 409, body: { error: 'This project has a plan now: its team is changed on the plan.' } };
  const root = await workspaceDir();
  const r = await ws.read(root, project.projectPath(b.id, 'project.json'));
  if ('error' in r) return { status: 404, body: { error: 'That project is not in this workspace any more.' } };
  let p: Record<string, unknown>;
  try {
    p = JSON.parse(r.text) as Record<string, unknown>;
  } catch {
    return { status: 409, body: { error: "That project's project.json is damaged, so its team cannot be saved. Mend the file in a text editor, or make the project again." } };
  }
  const base = cleanTeam(p.team ?? {}, chatHireIds(), undefined, artistIds());
  const team = cleanTeam(b.team ?? {}, chatHireIds(), base, artistIds());
  const saved = await ws.save(root, project.projectPath(b.id, 'project.json'), JSON.stringify({ ...p, team }, null, 2), false);
  if ('error' in saved) return { status: 500, body: { error: `The team could not be saved (${saved.error}).` } };
  return { status: 200, body: { id: b.id, team } };
}

/** The pencil on the Scope card or the design brief: the person's own text replaces the card the planner and the steps read. */
async function projectCard(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const which = b.which === 'scope' || b.which === 'design' ? b.which : null;
  if (!validId(b.id) || !which) return { status: 400, body: { error: 'That card is not one of a project here.' } };
  const text = String(b.text ?? '').replace(/\r/g, '').trim();
  if (!text) return { status: 400, body: { error: 'The card is empty: type what it should say, or press Cancel to keep it as it was.' } };
  if (text.length > 6000) return { status: 400, body: { error: `The card is ${text.length.toLocaleString()} characters: keep it under 6,000, so a small model can still read it with the step.` } };
  const verdict = checkMessage(text, { recent: [] });
  if (!verdict.ok) return { status: 400, body: { error: REFUSAL[verdict.reason] } };
  const r = await ws.save(await workspaceDir(), project.projectPath(b.id, which === 'scope' ? 'scope.md' : 'design.md'), `${text}\n`, false);
  if ('error' in r) return { status: 404, body: { error: 'That project has no such card any more (its folder was moved or deleted).' } };
  return { status: 200, body: { text } };
}

async function projectSetup() {
  return {
    // Home's form: the default folder (the date and time), where it goes, and who may lead a project.
    folder: folderStamp(),
    workspace: await workspaceDir(),
    staff: staff.list().filter(m => !roleOf(m.role).kind).map(m => ({ id: m.id, name: m.name, role: roleOf(m.role).name })),
    questions: project.QUESTIONS,
    look: { type: project.TYPE_STYLES, weights: project.WEIGHTS, sizes: project.SIZES, palettes: project.PALETTES, layouts: project.LAYOUTS, defaults: project.DESIGN_DEFAULT },
    suggestions: project.suggestHires(await projectCandidates()),
    saved: await savedProjects(),
  };
}

const projectTexts = (a: project.Answers) => [a.what, ...a.must];

export async function projectPost(p: string, b: Record<string, unknown>, res: ServerResponse): Promise<boolean> {
  if (p !== '/api/projects/check' && p !== '/api/projects/save') return false;
  const raw = (b.answers && typeof b.answers === 'object' ? b.answers : {}) as Record<string, unknown>;
  const a = project.cleanAnswers(p === '/api/projects/check' ? { ...raw, statement: '' } : raw);
  if ('error' in a) return json(res, 400, { error: a.error }), true;
  const verdict = checkMessage(projectTexts(a).join('\n'), { recent: [] });
  if (!verdict.ok) return json(res, 400, { error: REFUSAL[verdict.reason] }), true;
  const hope = projectTexts(a).find(t => project.wishLine(t)) ?? null;
  const wish = hope ? project.wishLine(hope) : null;
  // A wish is not a function: it goes on the Scope card as "Hope, not promised", not as F3.
  if (hope && a.must.includes(hope)) a.must = a.must.filter(t => t !== hope);
  if (p === '/api/projects/check') return json(res, 200, { statement: a.statement, wish, answers: a }), true;
  const design = project.cleanDesign((b.design && typeof b.design === 'object' ? b.design : {}) as Record<string, unknown>);
  // The name, folder and project manager typed on Home's "Lets create a project" come with it.
  const home = (b.home && typeof b.home === 'object' ? b.home : {}) as Record<string, unknown>;
  const place = await projectPlace(home);
  if ('error' in place) return json(res, 400, place), true;
  const now = new Date();
  const id = jobId(now);
  const scope = project.scopeCard(a, hope);
  const brief = project.designBrief(design);
  const root = await workspaceDir();
  const name = String(home.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) || `Project ${place.folder}`;
  const saved = await saveProjectFiles(root, id, { 'project.json': JSON.stringify({ id, created: now.toISOString(), name, folder: place.folder, team: place.team, answers: a, design, wish }, null, 2), 'scope.md': scope, 'design.md': brief });
  if ('error' in saved) return json(res, 500, { error: `The project could not be saved in the workspace folder (${saved.error}).` }), true;
  return json(res, 200, { id, scope, design: brief, chars: scope.length + brief.length, folder: `jobs/${id}` }), true;
}

async function projectGet(id: string | null) {
  if (!validId(id)) return null;
  const root = await workspaceDir();
  const read = async (f: 'scope.md' | 'design.md' | 'project.json') => {
    const r = await ws.read(root, project.projectPath(id, f));
    return 'error' in r ? null : r.text;
  };
  const [scope, design, meta] = await Promise.all([read('scope.md'), read('design.md'), read('project.json')]);
  if (!scope || !design || !meta) return null;
  // A damaged project.json only costs the one-line statement: the scope and design still open.
  const p = (() => { try { return JSON.parse(meta) ?? {}; } catch { return {}; } })();
  return { id, scope, design, chars: scope.length + design.length, statement: String(p.answers?.statement || p.prompt || p.about || ''), folder: `jobs/${id}`, team: p.team && typeof p.team === 'object' ? p.team : null };
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const workGet: Routes = {
  '/api/preview': async ({ res }) => json(res, 200, await previewView()),
  '/api/files': async ({ res }) => {
    const root = await workspaceDir();
    return json(res, 200, { folder: root, files: await ws.list(root) });
  },
  '/api/projects/setup': async ({ res }) => json(res, 200, await projectSetup()),
  '/api/projects/get': async ({ res, url }) => {
    const pr = await projectGet(url.searchParams.get('id'));
    return pr ? json(res, 200, pr) : json(res, 404, { error: 'That project is not in this workspace any more.' });
  },
  '/api/files/read': async ({ res, url }) => {
    const r = await ws.read(await workspaceDir(), url.searchParams.get('path'));
    return json(res, 'error' in r ? 404 : 200, r);
  },
  '/api/files/picture': async ({ res, url }) => {
    const full = await ws.inside(await workspaceDir(), url.searchParams.get('path'), false);
    const type = ({ '.png': 'image/png', '.webp': 'image/webp' } as Record<string, string>)[extname(full ?? '').toLowerCase()];
    if (!full || !type) return json(res, 404, { error: 'Not found.' });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(await readFile(full).catch(() => Buffer.alloc(0)));
  },
};

/** POST requests answered here, by path (the body is read already). */
export const workPost: Routes = {
  '/api/files/save': async ({ res, b }) => {
    // The person's own typing in Files is not a model's, so a command later does not ask about it (src/modelsaved.ts).
    // Save under a code block in an answer (fromAnswer) writes words a model wrote: it is marked as a model save, so the
    // next command in that folder asks first, and older copies are kept as a model save keeps them.
    const fromAnswer = b.fromAnswer === true;
    const r = await ws.save(await workspaceDir(), b.path, b.text, b.create !== false, fromAnswer, !fromAnswer, b.newOnly === true);
    return json(res, 'error' in r ? 400 : 200, r);
  },
  '/api/files/folder': async ({ res, b }) => {
    // A network folder, or one Windows runs files from (Startup, AppData, Program Files ...): said why, nothing changed.
    const typed = String(b.path ?? '').trim().replace(/^["“”'](.*)["“”']$/, '$1').trim();
    const why = typed ? ws.systemFolderWhy(typed) : null;
    if (why) return json(res, 400, { error: `${why[0].toUpperCase()}${why.slice(1)}. Nothing was changed.` });
    const path = ws.cleanFolder(b.path);
    if (path === null) return json(res, 400, { error: 'Use a full folder path such as C:\\Users\\you\\Documents\\Writing (not a drive root or a Windows folder). Leave it empty for the default folder.' });
    // TOMLIN's own folders (the app, and the home with your chats) are never a workspace: Files could read your
    // chats there, and a job step could write over the app's own code.
    if (path && ws.overlaps(path, [ROOT, HOME.home])) return json(res, 400, { error: `That folder is (or holds) one of TOMLIN's own folders (${HOME.home} or ${ROOT}). Choose a folder of your own, such as one in Documents. Nothing was changed.` });
    // mkdir answers with the first folder it made, so a typo in the path is reported, not silently made.
    let made: string | undefined;
    if (path) {
      try {
        made = await mkdir(path, { recursive: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        const why = code === 'ENOENT' ? 'that drive is not on this PC' : code === 'EACCES' || code === 'EPERM' ? 'Windows does not allow writing there' : 'Windows would not make it';
        return json(res, 400, { error: `Could not use that folder: ${why}. Check the drive letter and the spelling, or choose a folder in your own Documents. Nothing was changed.` });
      }
    }
    await store.saveSettings({ workspace: path });
    const root = await workspaceDir();
    return json(res, 200, { folder: root, made: made ?? null, files: await ws.list(root) });
  },
  '/api/blog': async ({ res, b }) => {
    return blogWrite(res, b);
  },
  '/api/blog/save': async ({ res, b }) => {
    const r = await blogSave(b);
    return json(res, r.status, r.body);
  },
  '/api/blog/picture': async ({ res, b }) => {
    const r = await blogPicture(b);
    return json(res, r.status, r.body);
  },
  '/api/blog/prompt': async ({ res, b }) => {
    const r = await blogPrompt(b);
    return json(res, r.status, r.body);
  },
  '/api/projects/create': async ({ res, b }) => {
    const r = await projectCreate(b);
    return json(res, r.status, r.body);
  },
  '/api/projects/folder': async ({ res, b }) => {
    // {project, folder}: a project's own settings: work in an existing folder from now on, or '' to go back to its folder
    // in the workspace. The files stay where they are; nothing is copied or deleted.
    const id = String(b.project ?? '');
    if (!validId(id) || !(await jobRoutes.loadJob(id)) && !(await jobRoutes.projectInfo(id))) return json(res, 404, { error: 'That project is not in this workspace any more.' });
    const typed = String(b.folder ?? '').trim();
    if (!typed) {
      // A project made in an existing folder before it had a folder of its own in the workspace: cleared, it would work in
      // the workspace's top, over every other project's files (planner audit PR1). It keeps its outside folder.
      if (externals.get(id)) {
        const job = await jobRoutes.loadJob(id);
        const own = job ? cleanProjectFolder(job.folder ?? '') : cleanProjectFolder((await jobRoutes.projectInfo(id))?.folder ?? '');
        if (!own) return json(res, 409, { error: 'This project has no folder of its own in the workspace, so it keeps working in its existing folder: going back would put it in the top of the workspace, beside every other project\'s files. Nothing was changed. Make a new project for the workspace instead.' });
      }
      await externals.set(id, '');
      return json(res, 200, { project: id, folder: '' });
    }
    const e = externalWhy(typed);
    if ('error' in e) return json(res, 400, { error: `${e.error} Nothing was changed.` });
    await externals.set(id, e.folder);
    return json(res, 200, { project: id, folder: e.folder });
  },
  '/api/projects/folder/check': async ({ res, b }) => {
    // {folder}: whether the folder can be used, in words, before the page makes the project (nothing is changed).
    const e = externalWhy(String(b.folder ?? ''));
    return json(res, 'error' in e ? 400 : 200, e);
  },
  '/api/projects/team': async ({ res, b }) => {
    const r = await projectTeam(b);
    return json(res, r.status, r.body);
  },
  '/api/projects/card': async ({ res, b }) => {
    const r = await projectCard(b);
    return json(res, r.status, r.body);
  },
};
