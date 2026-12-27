// The newer tools' server side (src/toolkit.ts): what a chat's answer is handed (the real screen, the linked
// helpers, the action log), the helpers this PC is linked to (data/helpers.json; their keys never go to the page),
// and the findings a model suggested, which are kept only when the person presses Save.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { readData, updateData } from '../atomic.ts';
import { logAction } from '../actionlog.ts';
import { cleanHelpers, helperView, linkHelper, type HelperLink } from '../camhelper.ts';
import { isId } from '../gitstore.ts';
import { keepFinding, sourcesOf, type Finding } from '../notetools.ts';
import { PACKED_WHY, changesAt, historyOf, noPointsWhy, putBack, recentChanges, setOff, trimSavePoints } from '../savepoints.ts';
import type { Gate, Permissions } from '../permits.ts';
import { makeKit, type Kit, type KitOpts } from '../toolkit.ts';
import { winScreen } from '../winscreen.ts';
import type { ToolUse } from '../webtools.ts';
import { DATA_DIR, type Routes, chats, json, modelSaved } from './core.ts';
import { appLock, appLockOn } from './locks.ts';
import { chatFilesRoot, folderOpener, projectWhere } from './places.ts';
import { MAX_PICTURE, PICTURE_TYPES, fileAt, folderList, newestFiles, peek } from '../filetree.ts';
import * as ws from '../workspace.ts';

const HELPERS_FILE = join(DATA_DIR, 'helpers.json');
const ACTION_DIR = join(DATA_DIR, 'action-log');

export const helpers = async (): Promise<HelperLink[]> => cleanHelpers(await readData<unknown>(HELPERS_FILE, []));

/** This PC's id on a helper's link: made once, kept with the helpers. */
async function myId(): Promise<string> {
  const file = join(DATA_DIR, 'helper-id.json');
  const got = await updateData<{ id?: string }>(file, {}, now => (typeof now.id === 'string' && /^[0-9a-f]{16}$/.test(now.id) ? undefined : { id: [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('') }));
  return String(got.id);
}

/** The newer tools for one answer here, or null when this chat is offered none of them. */
export async function kitFor(o: { perms: Permissions; gate: Gate; perCall: number; root: string | null; web: boolean; webUses: () => ToolUse[]; page?: KitOpts['page']; second?: KitOpts['second']; canQueue?: boolean; saved?: () => string[] }): Promise<Kit | null> {
  const linked = await helpers();
  return makeKit({
    perms: o.perms,
    gate: o.gate,
    perCall: o.perCall,
    platform: process.platform,
    screen: winScreen,
    locked: () => appLockOn() && !appLock.isOpen(),
    helpers: linked,
    me: linked.length ? await myId() : '',
    root: o.root,
    dataDir: DATA_DIR,
    web: o.web,
    sources: () => sourcesOf(o.webUses()),
    page: o.page,
    second: o.second,
    canQueue: o.canQueue,
    saved: o.saved,
    since: modelSaved,
    log: a => logAction(ACTION_DIR, a),
  });
}

/** The findings each chat's last answer suggested: in memory only, until the person presses Save on one. */
const suggested = new Map<string, Finding[]>();

/**
 * The files each chat's last answer changed (not made new), which Undo may put back, each with the hashes of its bytes
 * before and after that answer (FileTurn.undoList): in memory only.
 */
type Undoable = { path: string; was: string; now: string };
const undoable = new Map<string, Undoable[]>();
export const holdUndo = (chatId: string, files: Undoable[]): void => void (files.length ? undoable.set(chatId, files) : undoable.delete(chatId));
export function holdFindings(chatId: string, list: Finding[]): void {
  if (list.length) suggested.set(chatId, list);
  else suggested.delete(chatId);
  if (suggested.size > 200) suggested.delete(suggested.keys().next().value!);
}

/**
 * The project folder whose save points are asked about: a chat's project ({chatId}) or a project by its id
 * ({project}). Never a chat in no project, nor a project kept at the top of the workspace (its history would hold
 * every other project too).
 */
async function pointsRoot(b: Record<string, unknown>): Promise<{ root: string } | { status: number; error: string }> {
  let project = typeof b.project === 'string' ? b.project : '';
  if (!project) {
    const info = (await chats.list()).find(c => c.id === String(b.chatId ?? ''));
    if (!info) return { status: 404, error: 'That chat is not there any more.' };
    if (!info.project) return { status: 400, error: 'This chat is in no project, so it has no save points.' };
    project = info.project;
  }
  const there = await projectWhere(project);
  if (!there) return { status: 404, error: 'That project is not in this workspace any more.' };
  // A project in an existing folder has its own history in that folder (its root is the project's folder).
  if (there.external) return { root: there.root };
  if (!there.folder) return { status: 400, error: 'This project is kept at the top of the workspace, so TOMLIN keeps no save points for it.' };
  return { root: join(there.root, there.folder) };
}
/**
 * The folder the Files part of the Tools tab shows for chat {chatId}: the one its file tools work in (chatFilesRoot).
 * Only a chat's own folder: no path is taken from the page but one inside it, checked there (src/filetree.ts).
 */
async function treeRoot(chatId: unknown): Promise<{ root: string; project: string } | { status: number; error: string }> {
  const info = (await chats.list()).find(c => c.id === String(chatId ?? ''));
  if (!info) return { status: 404, error: 'That chat is not there any more.' };
  try {
    return { root: await chatFilesRoot(info.project, info.id), project: String(info.project ?? '') };
  } catch {
    return { status: 400, error: "This chat's folder could not be read." };
  }
}
/** Recent changes in a chat outside a project: the files changed in its folder in the last 3 days. */
const NEWEST_DAYS = 3;

const pointFault = (e: unknown) => (/ENOENT|not a commit/.test(String((e as Error).message)) ? 'That save point is not in this project\'s history any more.' : String((e as Error).message).split('\n')[0].slice(0, 200));

export const toolsGet: Routes = {
  '/api/helpers': async ({ res }) => json(res, 200, { helpers: (await helpers()).map(helperView) }),
  '/api/chat/tree/picture': async ({ req, res, url }) => {
    // ?chatId&path: a picture in the chat's folder, for the Files part's preview. PNG, WebP, JPEG and GIF only, and
    // only for TOMLIN's own page: another site's <img> could otherwise learn whether a picture is there.
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return json(res, 403, { error: 'Only TOMLIN\'s own page shows these.' });
    const at = await treeRoot(url.searchParams.get('chatId'));
    if ('error' in at) return json(res, at.status, { error: at.error });
    const f = await fileAt(at.root, url.searchParams.get('path'));
    const type = f ? PICTURE_TYPES[extname(f.full).toLowerCase()] : undefined;
    if (!f || !type) return json(res, 404, { error: 'Not found.' });
    if (f.bytes > MAX_PICTURE) return json(res, 413, { error: 'That picture is over 30 MB, too big to show here.' });
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cross-origin-resource-policy': 'same-origin' });
    return void res.end(await readFile(f.full).catch(() => Buffer.alloc(0)));
  },
};

export const toolsPost: Routes = {
  '/api/helpers': async ({ res, b }) => {
    // {action: 'link', address, code} or {action: 'remove', id}: the laptop helpers this PC is linked to.
    if (b.action === 'remove') {
      await updateData<unknown>(HELPERS_FILE, [], now => cleanHelpers(now).filter(h => h.id !== b.id));
      return json(res, 200, { helpers: (await helpers()).map(helperView) });
    }
    if (b.action !== 'link') return json(res, 400, { error: 'Link a helper, or remove one.' });
    const made = await linkHelper(b.address, b.code, { id: await myId(), name: 'TOMLIN' });
    if ('error' in made) return json(res, 400, { error: made.error });
    await updateData<unknown>(HELPERS_FILE, [], now => [...cleanHelpers(now).filter(h => h.id !== made.id && h.url !== made.url), made]);
    return json(res, 200, { helpers: (await helpers()).map(helperView) });
  },
  '/api/chat/undo': async ({ res, b }) => {
    // {chatId, path}: Undo, pressed under an answer on a file its model changed. Only a file the chat's last answer
    // changed can be put back, and only once.
    const chatId = String(b.chatId ?? '');
    const path = String(b.path ?? '');
    const held = (undoable.get(chatId) ?? []).find(u => u.path === path);
    if (!held) return json(res, 404, { error: 'That change can no longer be undone here.' });
    const info = (await chats.list()).find(c => c.id === chatId);
    if (!info) return json(res, 404, { error: 'That chat is not there any more.' });
    // Only when the file still holds what that answer left, and then as it was before that answer (files audit F3).
    const done = await ws.undoSave(await chatFilesRoot(info.project, info.id), path, held);
    if ('error' in done) return json(res, 409, { error: done.error });
    undoable.set(chatId, (undoable.get(chatId) ?? []).filter(u => u.path !== path));
    return json(res, 200, { said: `Put back ${done.path} as it was before that answer. The model's version is kept as ${done.path}.bak.` });
  },
  '/api/chat/tree': async ({ res, b }) => {
    // {chatId, path}: one folder of the chat's folder (empty path: its top), for the Files part of the Tools tab. Read only.
    const at = await treeRoot(b.chatId);
    if ('error' in at) return json(res, at.status, { error: at.error });
    const r = await folderList(at.root, typeof b.path === 'string' ? b.path : '');
    if ('error' in r) return json(res, 404, r);
    return json(res, 200, { ...r, top: at.root, project: at.project });
  },
  '/api/chat/tree/peek': async ({ res, b }) => {
    // {chatId, path}: a look at one file of the chat's folder: the start of its text, or that it is a picture. Read only.
    const at = await treeRoot(b.chatId);
    if ('error' in at) return json(res, at.status, { error: at.error });
    const r = await peek(at.root, b.path);
    return json(res, 'error' in r ? 404 : 200, r);
  },
  '/api/chat/tree/newest': async ({ res, b }) => {
    // {chatId}: Recent changes for a chat in no project (it has no save points): the files changed in its folder lately.
    const at = await treeRoot(b.chatId);
    if ('error' in at) return json(res, at.status, { error: at.error });
    return json(res, 200, { ...(await newestFiles(at.root, Date.now() - NEWEST_DAYS * 86_400_000)), top: at.root, days: NEWEST_DAYS });
  },
  '/api/chat/tree/open': async ({ res, b }) => {
    // {chatId, path}: Open folder: that folder of the chat's folder (empty: its top) in Windows Explorer.
    const at = await treeRoot(b.chatId);
    if ('error' in at) return json(res, at.status, { error: at.error });
    const r = await folderList(at.root, typeof b.path === 'string' ? b.path : '');
    if ('error' in r) return json(res, 404, r);
    const dir = r.path ? join(at.root, ...r.path.split('/')) : at.root;
    if (!(await folderOpener.open(dir))) return json(res, 500, { error: `Windows could not open the folder. It is ${dir}.` });
    return json(res, 200, { ok: true, dir });
  },
  '/api/savepoints/change': async ({ res, b }) => {
    // {chatId or project, id}: What changed, pressed under an answer that made a save point or on Recent changes. Read
    // only: the files that save point changed in that project's folder, line by line. Only that folder's history is read.
    const id = String(b.id ?? '');
    if (!isId(id)) return json(res, 400, { error: 'That is not a save point.' });
    const at = await pointsRoot(b);
    if ('error' in at) return json(res, at.status, { error: at.error });
    try {
      return json(res, 200, await changesAt(at.root, id));
    } catch (e) {
      return json(res, 404, { error: pointFault(e) });
    }
  },
  '/api/savepoints/putback': async ({ res, b }) => {
    // {chatId or project, id, path?}: Put back, pressed under What changed: that file (or every file the save point
    // changed) as it was before it. Undoable: save points are made before and after (src/savepoints.ts putBack).
    const id = String(b.id ?? '');
    if (!isId(id)) return json(res, 400, { error: 'That is not a save point.' });
    const at = await pointsRoot(b);
    if ('error' in at) return json(res, at.status, { error: at.error });
    try {
      return json(res, 200, await putBack(at.root, id, typeof b.path === 'string' && b.path ? [b.path] : null));
    } catch (e) {
      return json(res, 400, { error: pointFault(e) });
    }
  },
  '/api/savepoints/recent': async ({ res, b }) => {
    // {project}: Recent changes on the project's page: its newest save points, each with who, when and the files it
    // changed, and whether save points are on, off, or not TOMLIN's to keep (the folder has its own git).
    const at = await pointsRoot(b);
    if ('error' in at) return json(res, at.status, { error: at.error });
    // Older than 3 days: let go before they are listed (trimSavePoints), so a project not changed for a while shows none.
    await trimSavePoints(at.root);
    // `why`: said on the page when no save points are made here (its own git, or inside the person's git repository).
    return json(res, 200, { state: await historyOf(at.root), why: await noPointsWhy(at.root), points: await recentChanges(at.root).catch(() => []) });
  },
  '/api/savepoints/switch': async ({ res, b }) => {
    // {project, on}: Keep save points for this project, on or off. Off keeps the history made so far; on again carries on.
    const at = await pointsRoot(b);
    if ('error' in at) return json(res, at.status, { error: at.error });
    if (!(await setOff(at.root, b.on !== true))) return json(res, 400, { error: (await historyOf(at.root)) === 'packed' ? PACKED_WHY : (await noPointsWhy(at.root)) || 'This folder has its own git history, so TOMLIN keeps no save points in it.' });
    return json(res, 200, { state: await historyOf(at.root), points: await recentChanges(at.root).catch(() => []) });
  },
  '/api/chat/finding': async ({ res, b }) => {
    // {chatId, id}: Save, pressed on a finding the last answer suggested. Only one that was really suggested is kept.
    const chatId = String(b.chatId ?? '');
    const f = suggested.get(chatId)?.find(x => x.id === b.id);
    if (!f) return json(res, 404, { error: 'That finding is not waiting any more. Ask for it again.' });
    const info = (await chats.list()).find(c => c.id === chatId);
    if (!info) return json(res, 404, { error: 'That chat is not there any more.' });
    const kept = await keepFinding(await chatFilesRoot(info.project, info.id), f);
    if ('error' in kept) return json(res, 400, { error: kept.error });
    suggested.set(chatId, (suggested.get(chatId) ?? []).filter(x => x.id !== f.id));
    return json(res, 200, { path: kept.path });
  },
};
