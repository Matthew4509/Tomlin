// The newer tools' server side (src/toolkit.ts): what a chat's answer is handed (the real screen, the linked
// helpers, the action log), the helpers this PC is linked to (data/helpers.json; their keys never go to the page),
// and the findings a model suggested, which are kept only when the person presses Save.
import { join } from 'node:path';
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
import { chatFilesRoot, projectWhere } from './places.ts';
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

/** The files each chat's last answer changed (not made new), which Undo may put back: in memory only. */
const undoable = new Map<string, string[]>();
export const holdUndo = (chatId: string, paths: string[]): void => void (paths.length ? undoable.set(chatId, [...new Set(paths)]) : undoable.delete(chatId));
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
const pointFault = (e: unknown) => (/ENOENT|not a commit/.test(String((e as Error).message)) ? 'That save point is not in this project\'s history any more.' : String((e as Error).message).split('\n')[0].slice(0, 200));

export const toolsGet: Routes = {
  '/api/helpers': async ({ res }) => json(res, 200, { helpers: (await helpers()).map(helperView) }),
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
    if (!(undoable.get(chatId) ?? []).includes(path)) return json(res, 404, { error: 'That change can no longer be undone here.' });
    const info = (await chats.list()).find(c => c.id === chatId);
    if (!info) return json(res, 404, { error: 'That chat is not there any more.' });
    const done = await ws.undoSave(await chatFilesRoot(info.project, info.id), path);
    if ('error' in done) return json(res, 400, { error: done.error });
    undoable.set(chatId, (undoable.get(chatId) ?? []).filter(p => p !== path));
    return json(res, 200, { said: `Put back ${done.path} as it was. The model's version is kept as ${done.path}.bak.` });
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
