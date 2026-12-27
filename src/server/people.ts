// Who a chat can be with, which chat is open, the Chats tab's list and the profile photos.
import type { ServerResponse } from 'node:http';
import { isVideographer, VIDEOGRAPHER } from '../clips.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as brains from '../brains.ts';
import { WHO, whoOf, cleanName } from '../persona.ts';
import { levelOfHire, makesVideo, roleOf, type StaffMember } from '../staff.ts';
import { isFaceKey, visibleFaces } from '../faces.ts';
import { LOOK_OPTIONS, cleanLook } from '../look.ts';
import * as mute from '../mute.ts';
import { inFileTurn } from '../atomic.ts';
import { cleanTitle, recentEntries, subjectFor, whoKind, type ChatInfo } from '../chats.ts';
import * as nodestaff from '../nodestaff.ts';
import { HOME, HOST_NAME, HOST_ON, SECURITY_HEADERS, type Route, type Routes, chatLogs, chats, decoded, faces, json, mutes, publicSettings, shortName, withQuant, staff, staffId, store, workspaceDir } from './core.ts';
import { chat, chatList, images, runners } from './panes.ts';
import { hireModel, type HireModel } from '../hiremodel.ts';
import { VIDEO_MODELS, isHdModel, shortVideoName, takesStartPicture, wordsOnlyLine } from '../videomodels.ts';
import { videoList } from './videomodels.ts';
import { leftPerson } from '../leavers.ts';
import { chatWork, stopChats } from './answering.ts';
import { liveAnswers } from './chat.ts';
import { jobRoutes } from './jobs.ts';
import { moveChatFiles, projectFolder, saveToOf } from './places.ts';
import { bridgePictures } from './bridge.ts';
import { Previews } from '../previews.ts';
import * as chatFolders from '../chatfolders.ts';
import { pageLines } from '../lastwork.ts';

export const whoList = () => [...WHO.map(({ id, name, hint }) => ({ id, name, hint })), ...staff.list().filter(m => !roleOf(m.role).kind).map(m => ({ id: 'staff:' + m.id, name: m.name + ' (' + roleOf(m.role).name + ', ' + levelOfHire(m).name + ')', hint: roleOf(m.role).hint, staff: true }))];
export const whoId = (v: unknown) => staffId(v) ?? whoOf(v).id;

// ---- Chats: which one is open, starting one, the list for the left panel ----

/** Whether the person a chat is with is still here: a hire who left is not. */
// A hire who lived on a linked PC ('node:<pc>:<hire>') is retired, and the host is off for now: their old chats are kept to read.
export const chatPersonHere = (who: string) => (who.startsWith('staff:') ? !!staffId(who) : !who.startsWith('node:') && HOST_ON);

/** The chat open now, if it is still with the person chosen; null when the next message should start a new one. */
export async function openChat(): Promise<ChatInfo | null> {
  const s = await store.settings();
  const c = await chats.get(s.chatId);
  // A chat with someone who left stays open to read (sending says why it cannot go on).
  return c && (c.who === whoKind(s.who) || !chatPersonHere(c.who)) ? c : null;
}

/**
 * The chat a send names (src/chats.ts namedChat), and who answers in it: a hire's chat is theirs; the host answers as
 * the plain way of talking the page sends (Standard, Professional, Friend), else the one last chosen. A new chat is not
 * made here: its first message makes it (chatToSend).
 */
export type SendTarget = { chat: ChatInfo | null; who: string };
export async function sendTarget(named: { id: string } | { who: string }, plain?: unknown): Promise<SendTarget | { error: string; status: number }> {
  const s = await store.settings();
  const host = () => (typeof plain === 'string' && whoOf(plain).id === plain ? plain : whoKind(s.who) === 'manager' ? s.who : 'standard');
  if ('id' in named) {
    const c = await chats.get(named.id);
    if (!c) return { error: 'That chat is not there any more (it may have been deleted in another window). Pick a chat from the list, or start a new one.', status: 404 };
    return { chat: c, who: c.who === 'manager' ? host() : c.who };
  }
  if (!chatPeople().some(p => p.who === named.who)) return { error: 'The person this chat was to be with is not on the team any more. Pick someone from the list.', status: 400 };
  return { chat: null, who: named.who === 'manager' ? host() : named.who };
}

/** The chat a message goes into: the one named, or a new one with that person, which becomes the open chat. */
export async function chatToSend(t: SendTarget): Promise<ChatInfo> {
  if (t.chat) return t.chat;
  const made = await chats.create(whoKind(t.who));
  // In the same turn as a person picked (setWho), so a pick at that moment and this chat never mix (third audit CR18).
  await inFileTurn('people:setWho', () => store.saveSettings({ who: whoId(t.who), chatId: made.id }));
  return made;
}

/**
 * The host is off: when the one chosen to answer is still the host (a new install, settings from before 2.0.31, or the
 * one chosen was fired), the first hire who chats takes over, with their latest chat. With nobody hired the page says
 * to hire someone. Run at start and when the team or the one chosen changes, never when a window reads its chat: a
 * read in one window must not change what another reopens. Gives the chat to reopen when it chose again, else null.
 */
export async function offHost(): Promise<string | null> {
  if (HOST_ON) return null;
  const s = await store.settings();
  if (whoKind(s.who) !== 'manager') return null;
  const first = staff.list().find(m => !roleOf(m.role).kind);
  if (!first) return null;
  const open = await chats.get(s.chatId);
  // An old host chat he opened to read stays open; the next message goes to the hire.
  return (await store.saveSettings({ who: `staff:${first.id}`, ...(open && open.who === 'manager' && s.chatId ? {} : { chatId: (await chats.latestFor(`staff:${first.id}`))?.id ?? '' }) })).chatId;
}

/**
 * Chooses who answers; when that is someone else than the open chat is with, their latest chat opens (or none yet).
 * Gives that chat's id ('' for none), so the window that chose reads it by id, not whichever chat another window opens
 * in between.
 */
export function setWho(to: string): Promise<string> {
  // One pick at a time: two picks at once saved one's person and the other's chat, so the chat left open was none of
  // them (third audit CR18).
  return inFileTurn('people:setWho', async () => {
    // An artist's chat is the pictures pane: they become the one who draws there.
    const s = await store.saveSettings({ who: to, ...(isArtistWho(to) ? { imageAs: to.startsWith('staff:') ? to.slice(6) : to } : {}) });
    const open = await chats.get(s.chatId);
    const opened = !open || open.who !== whoKind(to) ? (await store.saveSettings({ chatId: (await chats.latestFor(whoKind(to)))?.id ?? '' })).chatId : s.chatId;
    // The host is off: the host chosen (firing the one chosen does that) hands over to the first hire who chats.
    return (await offHost()) ?? opened;
  });
}

/**
 * This PC's chat or picture models, by id and short name, read once per turn of the event loop: a page asks for every
 * hire's model in one go, and each read checks every model file on disk (1,000 staff took Home 28 seconds).
 */
let hereNow: { chat?: { id: string; name: string }[]; picture?: { id: string; name: string }[]; video?: { id: string; name: string }[] } | null = null;
/** A Videographer's video model and the PC it is made on: their first brain ref ('' when none is chosen). */
export function clipModelOf(m: StaffMember): { model: string; pc: string } {
  const first = brains.parseRef(brains.refsOf(m)[0] ?? m.model ?? '');
  const model = first.kind === 'here' ? first.id : first.kind === 'remote' ? first.model ?? '' : '';
  return { model, pc: first.kind === 'remote' ? first.pc : 'here' };
}

/**
 * Whether a Videographer's model can start a clip from a picture, and the line said when it cannot; `hd` when it is
 * made for 720p (the 720p sizes are offered under the box).
 */
function startPictureOf(m: StaffMember): { startPicture: boolean; wordsOnly?: string; hd?: boolean } {
  const { model } = clipModelOf(m);
  const hd = isHdModel(model) ? { hd: true } : {};
  return takesStartPicture(model) ? { startPicture: true, ...hd } : { startPicture: false, wordsOnly: wordsOnlyLine(model), ...hd };
}

function modelsHere(picture: boolean, video = false): { id: string; name: string }[] {
  if (!hereNow) {
    hereNow = {};
    setImmediate(() => { hereNow = null; });
  }
  if (video) return (hereNow.video ??= videoList().filter(x => x.installed).map(x => ({ id: x.id, name: x.short })));
  return picture
    ? (hereNow.picture ??= images.list().filter(x => x.installed).map(x => ({ id: x.id, name: shortName(x.name.replace(/\s*\(.*\)$/, '')) || x.name })))
    : (hereNow.chat ??= chatList().map(x => ({ id: x.id, name: withQuant(x.name) || x.name })));
}

/**
 * The model a hire uses now and whether it is here (src/hiremodel.ts): the one answer All staff, Edit staff, New chat,
 * the chat's head and the left panel all show. A linked PC's models are as it last said (kept while it is off).
 */
export function hireModelOf(m: StaffMember): HireModel {
  const s = store.peek();
  const video = makesVideo(m.role);
  const picture = !video && !!roleOf(m.role).kind;
  const here = modelsHere(picture, video);
  const pcs = (s?.remotes ?? []).map(r => {
    const h = jobRoutes.lastHello(r.id);
    const list = h?.can?.includes('models') ? h.models : r.models ?? null;
    const loaded = picture ? h?.image?.name ?? null : h?.model ?? null;
    // A linked PC does not say which video models it has yet: a Videographer there is named from the list.
    return { id: r.id, name: r.name, backupsOnly: r.backupsOnly === true, loaded: video ? null : loaded ? (picture ? shortName(loaded) : withQuant(loaded)) || loaded : null, models: video ? VIDEO_MODELS.map(x => ({ id: x.id, name: shortVideoName(x) })) : list ? list.filter(x => (x.kind === 'image') === picture).map(x => ({ id: x.id, name: (picture ? shortName(x.name) : withQuant(x.name)) || x.name })) : null };
  });
  // No model given: the main chat runner answers (else any chat model loaded); an artist, the picture model loaded.
  const on = video ? null : picture
    ? (images.pane.view.state === 'connected' ? images.pane.view.model : null)
    : chat.view.state === 'connected' ? chat.view.model : runners.find(p => p.view.state === 'connected')?.view.model ?? null;
  return hireModel(m.model, { picture, video, here, pcs, ...(video ? { known: VIDEO_MODELS.map(x => ({ id: x.id, name: shortVideoName(x) })) } : {}), connected: on ? here.find(x => x.id === on)?.name ?? on : null });
}

/** Everyone a new chat can be with: the manager and each hire who chats. */
export function chatPeople() {
  const s = store.peek()!;
  const models = chatList();
  const modelName = (id: string | null | undefined) => shortName(models.find(m => m.id === id)?.name) || 'no model given';
  // A hire's preferred brain: a model here, or what a paired PC said it has loaded the last time it was asked.
  const where = (m: StaffMember): { model: string; pc: string; pcId?: string; farModel?: string } => {
    const b = brains.parseRef(m.model);
    if (b.kind !== 'remote') return { model: modelName(m.model), pc: 'this PC' };
    const r = s.remotes.find(x => x.id === b.pc);
    const h = r ? jobRoutes.lastHello(r.id) : null;
    // Two linked PCs with one name ("Worker PC") are told apart (src/brains.ts pcLabels).
    // On a PC this one is a guest on, said so ("Office Z820, guest").
    const pc = r ? `${brains.pcLabels(s.remotes)[r.id] ?? r.name}${r.role === 'guest' ? ', guest' : ''}` : 'a PC no longer paired';
    // One of the models that PC lets linked PCs use, by name; else what it had loaded when it last answered.
    if (b.model) return { model: shortName(jobRoutes.sharedName(b.pc, b.model)), pc, ...(r ? { pcId: r.id, farModel: b.model } : {}) };
    return { model: h?.model ? shortName(h.model) : 'what it has loaded', pc, ...(r ? { pcId: r.id } : {}) };
  };
  const pictures = images.list();
  // roleId: the role by its id ('host' for the host), for what "Write it as a prompt for…" asks (src/sendto.ts).
  const people: Array<{ who: string; name: string; avatar: string; role: string; roleId: string; model: string; pc: string; pcId?: string; farModel?: string; hint: string; kind: 'chat' | 'image'; named?: boolean; use?: HireModel; video?: boolean; startPicture?: boolean; wordsOnly?: string; hd?: boolean }> = [
    // The host: this PC's own assistant, not one of the staff (it answers on the chat model connected here). Off for now.
    ...(HOST_ON ? [{ kind: 'chat' as const, who: 'manager', name: s.managerName || HOST_NAME, avatar: s.managerName ? s.managerName.slice(0, 2).toUpperCase() : 'H', named: !!s.managerName, role: 'Not staff: this PC\'s own assistant', roleId: 'host', model: modelName(s.hostModel || s.chat.model), pc: 'this PC', hint: 'The host: this PC\'s own assistant, not one of the staff. It answers on its own model (the pencil beside it in the left panel), and how it talks (Standard, Professional, Friend) is set in the chat settings.' }] : []),
    ...staff.list().filter(m => !roleOf(m.role).kind || isVideographer(m)).map(m => ({
      kind: 'chat' as const, who: `staff:${m.id}`, name: m.name, avatar: m.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(), role: roleOf(m.role).name, roleId: roleOf(m.role).id, ...where(m), use: hireModelOf(m), hint: roleOf(m.role).hint,
      // A Videographer's chat is the chat pane, with the clip choices under the box (public/clips.js).
      ...(isVideographer(m) ? { video: true, role: 'Videographer', roleId: VIDEOGRAPHER, hint: `${m.name} makes short clips: what you type in their chat is what the clip shows.`, ...startPictureOf(m) } : {}),
    })),
    // Artists: their chat is the pictures pane, and what you type there is drawn word for word.
    ...staff.list().filter(m => roleOf(m.role).kind && !isVideographer(m)).map(m => ({
      kind: 'image' as const, who: `staff:${m.id}`, name: m.name, avatar: m.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(), role: `${roleOf(m.role).name} · draws what you ask`, roleId: roleOf(m.role).id,
      model: String(m.model ?? '').startsWith('remote:') ? 'draws on a linked PC' : shortName(pictures.find(x => x.id === m.model)?.name.replace(/\s*\(.*\)$/, '')) || 'the picture model connected here', pc: String(m.model ?? '').startsWith('remote:') ? where(m).pc : 'this PC',
      use: hireModelOf(m),
      hint: `${m.name} draws: what you type in their chat goes to the picture model just as you type it.`,
    })),
  ];
  return people;
}

/** Whether a "who" is an artist: a picture hire. */
export function isArtistWho(who: string): boolean {
  const m = staffId(who) ? staff.get(who.slice(6)) : undefined;
  return !!m && !!roleOf(m.role).kind;
}

/** Said (by the app, no model) when a picture is asked for in a chat that does not draw: who draws, and where. */
export function artistPointer(): string {
  const names = chatPeople().filter(p => p.kind === 'image').map(p => p.name.split(/\s+/)[0]);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
  return names.length
    ? `Pictures are drawn by ${list === names[0] ? 'your artist, ' : ''}${list}. Open ${names[0]} in the left panel (or New chat, then ${names[0]}) and type what to draw: the words go to the picture model just as you type them.`
    : 'Pictures are drawn by an artist. Hire one under Staff: hire and edit (pick the role Artist), then open their chat and type what to draw: the words go to the picture model just as you type them.';
}

/** Everyone who can have a profile photo: you, the chat people (as above) and the picture specialists. */
function facePeople() {
  const initials = (name: string) => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return [
    { who: 'me', name: 'You', avatar: 'You', role: 'Your own photo, beside your messages' },
    ...chatPeople().map(({ who, name, avatar, role }) => ({ who, name, avatar, role })),
    ...staff.list().filter(m => roleOf(m.role).kind && !chatPeople().some(p => p.who === `staff:${m.id}`)).map(m => ({ who: `staff:${m.id}`, name: m.name, avatar: initials(m.name), role: roleOf(m.role).name })),
  ];
}

async function facesView() {
  // looks: each hire's drawn person (src/look.ts), for those with one; lookOptions: the parts and their colours to draw.
  // Someone who left keeps the picture they had beside their kept chats (src/staff.ts Leaver).
  const leavers = [...new Set((await chats.list()).map(c => c.who))].flatMap(who => {
    const l = who.startsWith('staff:') && !staffId(who) ? staff.leaver(who.slice(6)) : undefined;
    return l ? [{ id: who.slice(6), look: l.look, initials: l.initials, role: l.role }] : [];
  });
  const everyone = [...staff.list(), ...leavers];
  const looks = Object.fromEntries(everyone.flatMap(m => { const l = cleanLook(m.look); return l ? [[`staff:${m.id}`, l]] : []; }));
  // madeUp: each hire with no saved look who did not choose "Show initials instead", with the role their made-up look
  // comes from (public/look.js fromId: the same look Edit staff > Look shows), drawn as their round picture.
  return { faces: visibleFaces(await faces.all()), people: facePeople(), looks, madeUp: Object.fromEntries(everyone.filter(m => !cleanLook(m.look) && !m.initials).map(m => [`staff:${m.id}`, m.role])), lookOptions: LOOK_OPTIONS };
}

/**
 * Work kept for a chat elsewhere that must end when the chat is deleted (a Videographer's shot list and clips,
 * src/server/shots.ts): each is told the chat's id before it goes.
 */
export const chatGone: Array<(chat: string) => Promise<void> | void> = [];

/**
 * Deletes one chat: its answer stops and its log goes. The work stays: the pictures and documents sent in it, the
 * pictures MCP tools sent, a Videographer's start pictures and frames, and its folder's files; its drawn pictures are
 * kept in the gallery unless `pictures`.
 */
async function dropChat(c: ChatInfo, pictures: boolean) {
  // Marked first: an answer still running for it saves nothing after this, so its file is never written again, and an
  // answer stopped here before its first word sees the mark and says the chat was deleted, not that the message is kept.
  store.chatEmptied(chats.file(c.id));
  stopChats(a => a.chatId === c.id);
  for (const gone of chatGone) await Promise.resolve(gone(c.id)).catch(error => console.warn(`Work for a deleted chat could not be stopped: ${(error as Error).message}`));
  // The chat goes first, then what points at it: a remove that fails (a full disk) left its pictures let go or deleted,
  // its folder forgotten and it no longer the open chat, while the chat stayed (L10, after audit W-F06-2).
  await chats.remove(c.id);
  // The chat is gone now: each tidy-up after it runs whatever the one before did, and one that fails is logged, never
  // said as the delete failing (jobs round 3).
  const tidy = async <T>(what: string, job: () => Promise<T>, none: T): Promise<T> => {
    try {
      return await job();
    } catch (error) {
      console.warn(`Deleted chat ${c.id}: ${what} could not be tidied (${(error as Error).message})`);
      return none;
    }
  };
  // A folder given to it (Folder in the chat box) is forgotten with it; the folder itself is never touched.
  await tidy('its folder', () => chatFolders.set(c.id, ''), undefined);
  await tidy('the open chat', () => inFileTurn('people:setWho', async () => {
    if ((await store.settings()).chatId === c.id) await store.saveSettings({ chatId: '' });
  }), undefined);
  const n = await tidy('its pictures', () => images.gallery.forgetChat(c.id, pictures), 0);
  // The documents and pictures sent in it are the person's work, kept as their files are.
  await tidy('its log', () => chatLogs.drop(c.id), undefined);
  await tidy('its mute', async () => {
    if ((await mutes.get()).items[`chat:${c.id}`]) await mutes.change(m => mute.set(m, `chat:${c.id}`, 'off'));
  }, undefined);
  return n;
}

/** Whether a chat is with a hire who left the team (not the host, not a linked PC's retired hire). */
const isLeft = (who: string) => who.startsWith('staff:') && !staffId(who);

/** The Chats tab's list (newest first), each with whom and how many pictures. */
async function chatsView() {
  const people = chatPeople();
  // A picture list that cannot be read now (the Images pane says so) does not take the chats away.
  const pics = await images.gallery.countByChat().catch(() => ({} as Record<string, number>));
  const nameOf = (who: string) => people.find(p => p.who === who) ?? (who.startsWith('node:') ? { name: 'Someone on another PC', avatar: '?', role: 'Worked on a linked PC (linked PCs no longer lend staff)' } : who.startsWith('staff:') ? leftPerson(who.slice(6), staff.leaver(who.slice(6))) : { name: HOST_NAME, avatar: '?', role: '' });
  // left: with someone who left the team (All chats can hide them, or clear them together).
  await chats.fillPreviews().catch(() => undefined);
  const list = (await chats.list()).map(c => {
    const p = nameOf(c.who);
    const here = chatPersonHere(c.who);
    // roleId and roleKind: for All chats' Role filter (the role's id, and 'chat' or 'image'; '' when not known).
    const roleId = 'roleId' in p && p.roleId && p.roleId !== 'host' ? p.roleId : '';
    return { ...c, name: p.name, avatar: p.avatar, role: p.role, roleId, roleKind: roleId ? roleOf(roleId).kind ?? 'chat' : '', here, ...(isLeft(c.who) ? { left: true } : {}), pictures: pics[c.id] ?? 0 };
  });
  const open = await openChat();
  // "Recent chats" in the left panel: projects as one entry each, chats in no project on their own (src/chats.ts).
  const ids = [...new Set(list.map(c => c.project).filter((p): p is string => !!p))];
  const live = new Set((await Promise.all(ids.map(async p => ((await projectKnown(p)) ? p : '')))).filter(Boolean));
  const recent = recentEntries(list, p => live.has(p), await chats.pinnedProjects());
  // Nobody to list (a fresh install: the host is off and nobody is hired): the window says so and offers Hire staff.
  const nobody = people.some(p => p.kind === 'chat') ? undefined : 'Nobody is hired yet, so there is nobody to talk to. Hire someone first: pick their PC and model, and their chat opens here.';
  return { chats: list, current: open ? open.id : '', people, recent, previews: await previewsView([...live]), ...(nobody ? { nobody } : {}) };
}

// ---- Chat previews (src/previews.ts): a picture of each project's running site beside its chats in a person's window ----

/** A project's folder on disk when it has one of its own in the workspace (the top of the workspace is not a site). */
async function siteFolder(project: string): Promise<string | null> {
  const f = await projectFolder(project);
  return f ? join(await workspaceDir(), ...f.split('/')) : null;
}
const previews = new Previews(join(HOME.data, 'previews.json'), { folderOf: siteFolder, find: bridgePictures.find, take: bridgePictures.take });

/** A message sent in a chat of this project: the day's picture, in the background (never holds up the message). */
export async function previewsTake(project: string | undefined): Promise<void> {
  try {
    await previews.use();
    if (project) await previews.firstMessage(project);
  } catch (e) {
    console.error('A chat preview picture was not taken:', e);
  }
}

/** Each project's picture time and icon, and its short description (the name alone often says nothing). */
async function previewsView(projects: string[]) {
  const pics = await previews.view(projects).catch(() => ({} as Awaited<ReturnType<Previews['view']>>));
  const out: Record<string, { at: number | null; icon: boolean; about: string }> = {};
  for (const p of projects) {
    const job = await jobRoutes.loadJob(p);
    const info = job ? null : await jobRoutes.projectInfo(p);
    const about = job ? (job.name ? job.goal : '') : info?.name ? info.goal : '';
    out[p] = { at: pics[p]?.at ?? null, icon: !!pics[p]?.icon, about: String(about ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) };
  }
  return out;
}

/** GET /api/previews/picture?project= (or /icon): the picture or icon the Bridge keeps for that project's folder. */
const previewFile = (which: 'picture' | 'icon'): Route => async ({ res, url }) => {
  const dir = await siteFolder(String(url.searchParams.get('project') ?? ''));
  const f = dir ? await bridgePictures.file(dir, which) : null;
  const data = f ? await readFile(f.file).catch(() => null) : null;
  if (!f || !data) return json(res, 404, { error: 'No picture of this project yet.' });
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': f.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
  return void res.end(data);
};

/** The chats being answered now, by whom and where (job steps are Home's own line). */
/** The person a chat's `who` names. The host answers as a plain way of talking (Standard, Professional, Friend). */
export function personFor(who: string, people = chatPeople()) {
  return people.find(x => x.who === who) ?? (!staffId(who) && !nodestaff.parseNodeWho(who) ? people.find(x => x.who === 'manager') : undefined);
}

export async function answeringNow() {
  const known = chatPeople();
  return Promise.all([...chatWork.values()].map(async w => {
    const p = personFor(w.who, known);
    // pcId: the linked PC the answer is written on ('here' for this PC), so a PC's window can say what it is doing for you.
    return { who: w.who, name: p?.name ?? 'Someone', role: p?.role.replace(/ · draws what you ask$/, '') ?? '', pc: p?.pc ?? '', pcId: p?.pcId ?? (p?.pc === 'this PC' ? 'here' : ''), chat: w.chatId, title: (await chats.get(w.chatId))?.title ?? '', what: w.what, seconds: Math.max(0, Math.round((Date.now() - w.startedAt) / 1000)) };
  }));
}

/** A profile photo: GET /api/faces/file/<who>. */
export async function faceFile(face: RegExpExecArray, res: ServerResponse): Promise<void> {
  // A broken %-escape names nobody: not found.
  const who = decoded(face[1]);
  const file = who === null ? null : await faces.path(who);
  if (!file) return json(res, 404, { error: 'Not found.' });
  const png = await readFile(file).catch(() => null);
  if (!png) return json(res, 404, { error: 'Not found.' });
  res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
  return void res.end(png);
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const peopleGet: Routes = {
  // The chats being answered now, with the PC each is written on (a PC's window: what it is doing for you, Go to chat).
  '/api/answering': async ({ res }) => json(res, 200, { answering: await answeringNow() }),
  '/api/chats': async ({ res }) => {
    // Opening the page is a use: after a 5-hour gap a new "day" of chat preview pictures starts.
    await previewsTake(undefined);
    return json(res, 200, await chatsView());
  },
  '/api/previews/picture': previewFile('picture'),
  '/api/previews/icon': previewFile('icon'),
  '/api/faces': async ({ res }) => json(res, 200, await facesView()),
};

/** A project a chat can be in: planned (a job), or saved on Home and not planned yet. */
const projectKnown = async (id: string) => !!(await jobRoutes.loadJob(id)) || !!(await jobRoutes.projectInfo(id));

const openOrNew: Route = async ({ res, p, b }) => {
  // Starting a chat loads nothing: it picks the person (and their model in the list); Connect is still his.
  const target = p === '/api/chats/new' ? null : await chats.get(b.id);
  if (p === '/api/chats/open' && !target) return json(res, 404, { error: 'That chat is not there any more. Pick another from the list.' });
  const kind = target ? target.who : String(b.who ?? '');
  if (!target && !chatPeople().some(x => x.who === kind)) return json(res, 400, { error: 'Choose who the chat is with.' });
  // The manager answers as the plain "who" last chosen (Standard, Professional, Friend), sent by the page.
  const plain = whoOf(b.plain).id === b.plain ? whoOf(b.plain).id : (await store.settings()).who;
  const to = kind === 'manager' ? (staffId(plain) ? 'standard' : whoOf(plain).id) : kind;
  // A subject (a chat named for what it is about): one already called that opens, an empty chat open now takes the name.
  const title = p === '/api/chats/new' && b.title !== undefined ? cleanTitle(b.title) : '';
  if (p === '/api/chats/new' && b.title !== undefined && !title) return json(res, 400, { error: 'Type a name for the subject first.' });
  // The project it is made for (Tools, Create new subject): checked, so a chat never points at a project that is gone.
  const project = p === '/api/chats/new' && typeof b.project === 'string' ? b.project : '';
  if (project && !(await projectKnown(project))) return json(res, 404, { error: 'That project is not in this workspace any more. Pick another, or Default.' });
  // {chatId}: the chat on that window's screen, the only one that may take the name (the server's open chat is
  // whichever window opened one last). None sent: a new chat is made.
  const onScreen = typeof b.chatId === 'string' ? b.chatId : '';
  // One new chat or subject at a time: two Creates at once (a double click, two windows) both read the list before
  // either was made, so a subject came twice (third audit CR17).
  const making = async () => {
    const found = title ? subjectFor(await chats.list(), kind, title, onScreen, project) : null;
    const made = target ?? found?.chat ?? (await chats.create(kind));
    const named = title && !found?.existed ? (await chats.rename(made.id, title)) ?? made : made;
    // A new subject (or the empty chat that took its name) goes into that project at once; one found is in it already.
    return { found, c: p === '/api/chats/new' && !found?.existed && (named.project ?? '') !== project ? (await chats.setProject(named.id, project)) ?? named : named };
  };
  const { found, c } = target ? await making() : await inFileTurn('people:newChat', making);
  // Opening another chat leaves an answer running (Working now and "Open the chat" bring it back); opening the chat
  // being answered shows it carrying on.
  const busyHere = [...chatWork.values()].some(w => w.chatId === c.id);
  const member = c.who.startsWith('staff:') ? staff.get(c.who.slice(6)) : undefined;
  const artist = !!member && !!roleOf(member.role).kind;
  // Who answers and the open chat in one save, in the same turn as a person picked (setWho): a pick between the two
  // saves left the person of one and the chat of the other (third audit CR18).
  await inFileTurn('people:setWho', () => store.saveSettings({ ...(chatPersonHere(c.who) ? { who: whoId(to) } : {}), chatId: c.id, ...(chatPersonHere(c.who) && isArtistWho(c.who) ? { imageAs: member ? member.id : c.who } : {}) }));
  return json(res, 200, { chat: { ...c, here: chatPersonHere(c.who), live: liveAnswers.has(c.id) }, existed: !!found?.existed, answering: busyHere, lines: pageLines(await chats.lines(c.id)), model: artist ? null : member?.model ?? (c.who === 'manager' ? (await store.settings()).hostModel || null : null), imageModel: artist ? member!.model ?? null : null, settings: publicSettings(await store.settings()) });
};

/** POST requests answered here, by path (the body is read already). */
export const peoplePost: Routes = {
  '/api/chats/new': openOrNew,
  '/api/chats/open': openOrNew,
  '/api/names': async ({ res, b }) => {
    // {who: 'manager', name}: the name he gives the manager.
    const name = cleanName(b.name);
    if (name === null) return json(res, 400, { error: 'That name cannot be used: use letters, spaces, hyphens or apostrophes, up to 30 characters.' });
    if (b.who === 'manager') {
      await store.saveSettings({ managerName: name });
    } else {
      return json(res, 400, { error: 'Choose who to name.' });
    }
    return json(res, 200, await chatsView());
  },
  '/api/chats/project': async ({ res, b }) => {
    // A chat's work belongs to a project (its job id), or to Default (''): the chats by date.
    const c = await chats.get(b.id);
    if (!c) return json(res, 404, { error: 'That chat is not there any more. Pick another from the list.' });
    const project = String(b.project ?? '');
    if (project && !(await projectKnown(project))) return json(res, 404, { error: 'That project is not in this workspace any more. Pick another, or Default.' });
    const now = await chats.setProject(c.id, project);
    // Put in a project ("saved properly"): the files saved from this quick chat move into the project.
    const said = now && project ? await moveChatFiles(now) : '';
    return json(res, 200, { chat: now && { ...now, saveTo: await saveToOf(now) }, said, ...(await chatsView()) });
  },
  '/api/chats/pin': async ({ res, b }) => {
    // {id, on}: a pinned chat sits at the top of Recent chats (or of its project's list there) until unpinned.
    const c = await chats.get(b.id);
    if (!c) return json(res, 404, { error: 'That chat is not there any more (it may have been deleted in another window). Pick another from the list.' });
    await chats.mark(c.id, { pinned: b.on === true });
    return json(res, 200, await chatsView());
  },
  '/api/chats/pin-project': async ({ res, b }) => {
    // {project, on}: a project pinned to the top of "Recent chats" in the left panel, until unpinned.
    const project = String(b.project ?? '');
    if (!project || !(await projectKnown(project))) return json(res, 404, { error: 'That project is not in this workspace any more. Pick another from the list.' });
    await chats.pinProject(project, b.on === true);
    return json(res, 200, await chatsView());
  },
  '/api/chats/rename': async ({ res, b }) => {
    const c = await chats.get(b.id);
    const r = c ? await chats.rename(c.id, String(b.title ?? '')) : null;
    return r ? json(res, 200, { chat: r }) : json(res, 400, { error: 'Type a name for the chat.' });
  },
  '/api/faces': async ({ res, b }) => {
    // {who, picture}: that picture becomes who's profile photo; {who, picture: null}: their photo is taken away.
    const who = String(b.who ?? '');
    const person = isFaceKey(who) ? facePeople().find(x => x.who === who) : undefined;
    if (!person) return json(res, 404, { error: 'That person is not on the team any more. Pick someone from the list.' });
    if (b.picture === null) {
      await faces.clear(who);
      return json(res, 200, await facesView());
    }
    // {file}: a gallery file (the old one-per-browser photo, moved in once by the page).
    const pic = typeof b.file === 'string' ? (await images.gallery.all()).find(x => x.output === b.file) : await images.gallery.get(String(b.picture ?? ''));
    const file = pic && !pic.removed ? await images.gallery.file(pic.output) : null;
    if (!pic || !file) return json(res, 404, { error: 'That picture is not in the gallery any more. Pick another one.' });
    await faces.set(who, await readFile(file), { id: pic.id, prompt: pic.prompt });
    return json(res, 200, await facesView());
  },
  '/api/chats/delete': async ({ res, b }) => {
    const c = await chats.get(b.id);
    if (!c) return json(res, 404, { error: 'That chat is not there any more.' });
    const pictures = await dropChat(c, b.pictures === 'delete');
    return json(res, 200, { ok: true, pictures, deleted: b.pictures === 'delete' });
  },
  // Clear chats from people who left (the Chats tab asks first): every chat with a hire who left the team, with their
  // photos; their pictures stay in the gallery unless {pictures: 'delete'}.
  '/api/chats/delete-left': async ({ res, b }) => {
    const gone = (await chats.list()).filter(c => isLeft(c.who));
    let pictures = 0;
    for (const c of gone) pictures += Number(await dropChat(c, b.pictures === 'delete')) || 0;
    for (const who of new Set(gone.map(c => c.who))) await faces.clear(who);
    return json(res, 200, { ok: true, removed: gone.length, pictures, deleted: b.pictures === 'delete', ...(await chatsView()) });
  },
};
