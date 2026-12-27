// This PC's settings, its data and updates (src/keep.ts: the home folder, import, backups), and Connect Claude.
import type { ServerResponse } from 'node:http';
import { cleanSearch } from '../webtools.ts';
import { cleanPermissions } from '../permits.ts';
import { readdir, readFile } from 'node:fs/promises';
import { exists } from './disk.ts';
import { dirname, join, resolve } from 'node:path';
import * as inst from '../installer.ts';
import { installedExe } from '../autostart.ts';
import { release } from 'node:os';
import { reportNames, sendReportZip } from './reportzip.ts';
import { lastLines, log, logFile } from '../log.ts';
import { buildReport, issueLink, scrub } from '../report.ts';
import { repoOf } from '../release.ts';
import { toneOf } from '../persona.ts';
import { cleanBackupMinutes } from '../store.ts';
import { answerBackupAsk } from '../backupask.ts';
import { drawsPictures } from '../staff.ts';
import * as claude from '../claude.ts';
import { DEFAULT_RULES, PROJECT_RULES_MAX, RULES_MAX, getRules, readProjectRules, saveProjectRules, rulesBlock, resetRules, rulesTooLong, saveRules, projectRulesForModel } from '../rules.ts';
import * as keep from '../keep.ts';
import { clearDamaged, damaged } from '../atomic.ts';
import { BUILD, HOME, PORT, ROOT, type Routes, VERSION, chatModels, hardware, json, publicSettings, ready, runtimes, staff, store, workspaceDir } from './core.ts';
import { backupRunning } from './bridge.ts';
import { askedOf, chatList, cleanRun, images, runOf, threadsOf } from './panes.ts';
import { setWho, whoId } from './people.ts';
import { jobRoutes } from './jobs.ts';
import { appKeyPin, appKeys } from './apps.ts';
import { endsAt } from '../appkeys.ts';

/** The Import question, while it is unanswered (the page asks it once). */
let offer = ready.state === 'offer' ? ready.sources : null;
// Decide later on that question: not asked again until TOMLIN starts again (a reload of the page does not ask).
let offerLater = false;

// ---- Your data and updates (src/keep.ts): the home folder, import, backups ----

/** True when Start TOMLIN.cmd starts TOMLIN again after it ends with keep.RESTART_CODE. */
const canRestart = process.env.TOMLIN_LOOP === '1';
/** When this run started: the page waits for a different one after asking for a restart. */
const startedAt = Date.now();

/**
 * Connect Claude (src/claude.ts): the prompt that makes Claude the project manager of this PC's network. Nothing secret
 * goes in it: no PIN, setup code or link key (the linked PCs are reached through this copy's own API).
 */
async function claudeView(appKey?: string) {
  const node = jobRoutes.shareView();
  // Handovers are kept in docs/handoffs (2.0.35); older copies kept them in the app folder itself.
  const listed = (dir: string) => readdir(dir).catch(() => [] as string[]);
  const kept = claude.newestHandoff(await listed(join(ROOT, 'docs', 'handoffs')));
  const handoff = kept ? `docs\\handoffs\\${kept}` : claude.newestHandoff(await listed(ROOT));
  // Read on each ask, so it is right after an update, a move or a repair: the app folder is this running copy; the
  // install folder is the one it sits in, else this PC's install (when there is one), as the Startup file finds it.
  const inInstall = installedExe(ROOT) !== null;
  const folder = inInstall ? dirname(ROOT) : inst.places().root;
  const install = (await exists(join(folder, inst.CURRENT))) ? { folder, current: inst.currentCopy(folder) } : null;
  const kind = claude.copyKind({ inInstall, git: await exists(join(ROOT, '.git')) });
  const prompt = claude.claudePrompt({
    version: VERSION,
    appFolder: ROOT,
    homeFolder: HOME.home,
    handoff,
    port: PORT,
    pcName: node.name !== 'Worker PC' ? node.name : 'This PC',
    node: { on: node.on, port: node.port },
    rules: rulesBlock(),
    kind,
    install,
    ...(appKey ? { appKey } : {}),
  });
  // The key made for Claude, if there is one: when it was made and last used (never the key: TOMLIN does not keep it).
  const key = appKeys.list().find(k => k.name.toLowerCase() === claude.CLAUDE_KEY_NAME.toLowerCase());
  return {
    prompt,
    key: key ? { made: key.made, expires: key.expires, last: key.last ?? null, paused: key.paused === true, expired: endsAt(key) <= Date.now() } : null,
    where: { appFolder: ROOT, kind, version: VERSION, homeFolder: HOME.home, installFolder: install?.folder ?? null, current: install?.current?.dir ?? null, port: PORT },
  };
}

/**
 * Files found damaged since the start (src/atomic.ts): said once on the page, in plain words, with where each was kept
 * and the way back (a backup from before).
 */
function damagedNote(): string {
  const list = damaged();
  if (!list.length) return '';
  const names = (some: typeof list) => some.map(x => `${x.file.slice(HOME.data.length + 1).replace(/\\/g, '/')} (kept as ${x.keptAs}, beside it)`).join('; ');
  const lost = list.filter(x => !x.mended);
  const mended = list.filter(x => x.mended);
  return [
    lost.length ? `Some of your data could not be read, so TOMLIN started without it: ${names(lost)}.` : '',
    mended.length ? `Some of your data could not be read, so TOMLIN put it back from its last good save: ${names(mended)}.` : '',
    'This happens when the PC loses power while a file is being saved. Nothing was saved over the damaged file.',
    lost.length ? 'To get it back, put back a backup from before it happened (Settings, Your data and updates), or send the kept file to someone who helps.' : '',
  ].filter(Boolean).join('\n');
}

async function keepView() {
  const v = keep.readVersion(HOME);
  const hurt = damagedNote();
  return {
    home: HOME.home,
    version: VERSION,
    canRestart,
    startedAt,
    note: [hurt, v?.note ?? ''].filter(Boolean).join('\n\n'),
    noteTitle: hurt ? 'Some data could not be read' : v?.noteTitle ?? '',
    offer: offerLater ? null : offer?.map(s => ({ dir: s.dir, version: s.version, at: s.at, chats: s.chats, modelBytes: s.modelBytes, here: resolve(s.dir).toLowerCase() === ROOT.toLowerCase() })) ?? null,
    // A restore point that came back from another PC unchecked is marked: Put back asks first (deep audit SEC-04).
    backups: await keep.listBackups(HOME).then(async list => {
      const unchecked = await keep.uncheckedBrought(HOME.backups);
      return list.map(x => (unchecked.has(x.name) ? { ...x, unchecked: true } : x));
    }),
    uncheckedAsk: keep.UNCHECKED_ASK,
    dataBytes: keep.folderBytes(HOME.data),
  };
}

/** Ends this run so Start TOMLIN.cmd starts it again (the models end with it); the planned step runs at that start. */
function restartSoon() {
  if (!canRestart) return;
  setTimeout(() => process.exit(keep.RESTART_CODE), 400).unref();
}

/**
 * Opens a program on this PC (Notepad, Explorer) without waiting for it. True when it started; false when Windows could
 * not start it (Notepad is an optional app in Windows 11), which is logged and never ends TOMLIN.
 */
async function openOnPc(program: string, args: string[]): Promise<boolean> {
  const cp = await import('node:child_process');
  return new Promise(done => {
    const child = cp.spawn(program, args, { detached: true, stdio: 'ignore' });
    child.once('spawn', () => (child.unref(), done(true)));
    child.once('error', e => (log.error('Open on this PC', `${program}: ${e.message}`), done(false)));
  });
}

/** One backup at a time: a second press while one is being made waits for it instead of writing the same zip. */
let backingUp: Promise<unknown> | null = null;

async function keepAction(res: ServerResponse, b: Record<string, unknown>) {
  const restartWords = canRestart ? 'TOMLIN is starting again to do it (about 10 seconds).' : 'It happens the next time TOMLIN starts: close its window and start it again.';
  switch (b.do) {
    case 'bring-in': {
      const from = offer?.find(s => s.dir === b.from);
      if (!from) return json(res, 400, { error: 'That copy is not one TOMLIN offered to import. Close this window and open the page again.' });
      if (backupRunning()) return json(res, 409, { error: backupRunning() });
      await keep.planNext(HOME, { do: 'bring-in', from: from.dir });
      restartSoon();
      return json(res, 200, { restarting: canRestart, said: restartWords });
    }
    case 'start-empty':
      await keep.startEmpty(HOME, VERSION);
      offer = null;
      return json(res, 200, await keepView());
    case 'backup': {
      if (backingUp) return json(res, 409, { error: 'A backup is being made now. Wait for it to finish (it shows in the list below).' });
      const making = keep.backupSaying(HOME, 'by hand');
      backingUp = making;
      const { name, links } = await making.finally(() => { backingUp = null; });
      const left = links.length ? ` Not in it: what ${links.length === 1 ? 'this link leads' : `these ${links.length} links lead`} to (${links.slice(0, 3).map(l => l.replace(/\//g, '\\')).join(', ')}${links.length > 3 ? '…' : ''}). A backup does not follow links: back those folders up yourself.` : '';
      return json(res, 200, { ...(await keepView()), said: `Backed up as "${name.replace(/\.zip$/, '')}".${left}` });
    }
    case 'restore': {
      const name = (await keep.listBackups(HOME)).find(x => x.name === b.name)?.name;
      if (!name) return json(res, 400, { error: 'That backup is no longer in the backups folder. Close this window and open it again.' });
      if (backupRunning()) return json(res, 409, { error: backupRunning() });
      // One that came back from another PC unchecked is put back only once the page has asked (and said what stays).
      if (b.unchecked !== true && (await keep.uncheckedBrought(HOME.backups)).has(name)) return json(res, 409, { error: keep.UNCHECKED_ASK, unchecked: true });
      await keep.planNext(HOME, { do: 'restore', name });
      restartSoon();
      return json(res, 200, { restarting: canRestart, said: restartWords });
    }
    case 'later':
      offerLater = true;
      return json(res, 200, { ok: true });
    case 'note-shown':
      clearDamaged();
      await keep.noteShown(HOME);
      return json(res, 200, { ok: true });
    case 'open':
      if (process.platform === 'win32' && !(await openOnPc('explorer', [HOME.home]))) return json(res, 500, { error: `Windows could not open the folder. It is ${HOME.home}.` });
      return json(res, 200, { ok: true });
    case 'open-log': {
      // Today's log in the PC's own text viewer (Notepad), or the logs folder when nothing was logged today.
      const file = logFile();
      const there = !!file && (await exists(file));
      const folder = join(HOME.data, 'logs');
      // Without Notepad (it can be removed in Windows 11) the logs folder opens instead.
      const inNotepad = process.platform === 'win32' && !!file && there && (await openOnPc('notepad', [file]));
      if (process.platform === 'win32' && file && !inNotepad) await openOnPc('explorer', [folder]);
      const said = inNotepad ? `Opened ${file}.` : there ? `Notepad is not on this PC, so the logs folder (${folder}) is open: today's log is ${file}.` : `Nothing went wrong today, so today's log is empty. The logs folder (${folder}) is open: it keeps the last 7 days.`;
      return json(res, 200, { ok: true, file, empty: !there, said });
    }
    default:
      return json(res, 400, { error: 'Unknown action.' });
  }
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const settingsGet: Routes = {
  '/api/keep': async ({ res }) => json(res, 200, await keepView()),
  '/api/claude': async ({ res }) => json(res, 200, await claudeView()),
  '/api/rules': async ({ res }) => json(res, 200, { ...getRules(), defaults: DEFAULT_RULES, max: RULES_MAX }),
  // ?project=<id>: that project's own rules (jobs/<id>/rules.md), on top of the standing ones.
  '/api/rules/project': async ({ res, url }) => {
    const id = url.searchParams.get('project');
    const root = await workspaceDir();
    return json(res, 200, { project: id, text: await readProjectRules(root, id), held: (await projectRulesForModel(root, id)).held, max: PROJECT_RULES_MAX });
  },
};

/** POST requests answered here, by path (the body is read already). */
export const settingsPost: Routes = {
  // Home's question after the update that made project backups start off: turn them back on, or keep them off.
  '/api/backup-ask': async ({ res, b }) => json(res, 200, await answerBackupAsk(store, b.on === true)),
  // Generate key (Connect Claude): an app key named "Claude" with a project manager's ticks, for this PC and the PCs
  // linked as its own (never a guest link). This PC's app lock PIN is needed, as for any app key. One made before is
  // removed in the same step. The answer is the prompt with the key in it, this once: TOMLIN keeps only its hash.
  '/api/claude/key': async ({ res, b }) => {
    const refused = await appKeyPin(b.appPin);
    if (refused) return json(res, refused.status, refused);
    const linked = (await store.settings()).remotes.filter(r => r.role !== 'guest').map(r => r.id);
    const r = await appKeys.make({ name: claude.CLAUDE_KEY_NAME, ticks: [...claude.CLAUDE_TICKS], pcs: ['here', ...linked] }, id => linked.includes(id), true);
    if ('error' in r) return json(res, 400, r);
    return json(res, 200, { ...(await claudeView(r.key)), made: true });
  },
  '/api/settings': async ({ res, b }) => {
    const pane = b.pane === 'image' ? 'image' : 'chat';
    const change: Record<string, unknown> = {};
    if ('threads' in b) change.threads = threadsOf(b.threads);
    if ('idleMinutes' in b) {
      change.idleMinutes = Math.max(0, Math.min(1440, Math.floor(Number(b.idleMinutes) || 0)));
      change.idleSet = true;
    }
    if ('asked' in b) change.asked = askedOf(b.asked);
    if ('preload' in b && pane === 'chat') change.preload = b.preload === true;
    if ('model' in b) change.model = typeof b.model === 'string' ? b.model : null;
    // Everything is checked before anything is saved, so a refused change never leaves half of the others saved.
    const to = 'who' in b ? whoId(b.who) : null;
    const hostModel = 'hostModel' in b ? (typeof b.hostModel === 'string' ? b.hostModel : '') : null;
    if (hostModel && !chatList().some(m => m.id === hostModel)) return json(res, 400, { error: 'That model is not on this PC any more. Pick another, or get one under Models: add or remove.' });
    // {opened}: the chat that choice opened ('' for none yet), for the window that asked to read by its id.
    const opened = to !== null ? await setWho(to) : null;
    if ('tone' in b) await store.saveSettings({ tone: toneOf(b.tone).id });
    // Web search ({provider, url, key}): a key not sent is kept (the page never has it); key '' takes it away.
    if (b.webSearch && typeof b.webSearch === 'object') {
      const was = (await store.settings()).webSearch;
      const asked = b.webSearch as Record<string, unknown>;
      await store.saveSettings({ webSearch: cleanSearch({ ...asked, key: 'key' in asked ? asked.key : was?.key }) });
    }
    // Permissions ({files, web: ask | auto, webDelay, tiers, ...}): what a chat's model may do without asking
    // (src/permits.ts). Only what is sent changes (a tier not named keeps its saved one): the pages send just the change.
    if (b.permissions && typeof b.permissions === 'object') await store.saveSettings({ permissions: cleanPermissions(b.permissions, (await store.settings()).permissions) });
    if (hostModel !== null) await store.saveSettings({ hostModel });
    if ('imageAs' in b) {
      const v = String(b.imageAs);
      const m = staff.get(v);
      await store.saveSettings({ imageAs: m && drawsPictures(m.role) ? m.id : '' });
    }
    if ('projectBackupMinutes' in b) await store.saveSettings({ projectBackupMinutes: cleanBackupMinutes(b.projectBackupMinutes) });
    if ('draftDays' in b) {
      const days = [0, 7, 30, 90].includes(Number(b.draftDays)) ? Number(b.draftDays) : 0;
      await store.saveSettings({ draftDays: days });
      await images.gallery.clearDrafts(days).catch(() => 0);
    }
    // The chat gear sends what it shows; a setup the speed finder chose (its other fields) is kept.
    if (typeof b.runModel === 'string' && chatModels.path(b.runModel)) await store.saveSettings({ run: { [b.runModel]: cleanRun({ ...runOf(await store.settings(), b.runModel), ...(b.run && typeof b.run === 'object' ? b.run : {}) }, b.runModel) } });
    return json(res, 200, { ...publicSettings(await store.saveSettings({ [pane]: change })), ...(opened !== null ? { opened } : {}) });
  },
  // {text?, on?} saves the person's rules; {reset: true} puts the 12 defaults back (src/rules.ts).
  '/api/rules': async ({ res, b }) => {
    if (b.reset !== true && 'text' in b && typeof b.text !== 'string') return json(res, 400, { error: 'The standing rules were not saved: they must be text. Reload the page, then try again.' });
    const long = b.reset !== true && 'text' in b ? rulesTooLong(b.text) : '';
    if (long) return json(res, 400, { error: long });
    const r = b.reset === true ? await resetRules(HOME.data) : await saveRules(HOME.data, { ...('text' in b ? { text: b.text } : {}), ...('on' in b ? { on: b.on } : {}) });
    return json(res, 200, { ...r, defaults: DEFAULT_RULES, max: RULES_MAX });
  },
  '/api/rules/project': async ({ res, b }) => {
    const text = await saveProjectRules(await workspaceDir(), b.project, b.text);
    return text === null ? json(res, 400, { error: 'There is no such project.' }) : json(res, 200, { project: b.project, text, max: PROJECT_RULES_MAX });
  },
  // "Report a problem": the scrubbed text of a report for the project's GitHub issues, and the new-issue link that carries it.
  // {note?, fault?, model?}. Nothing is sent from here: the page shows the text and the person opens the link or copies it.
  '/api/report': async ({ res, b }) => {
    const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8')) as { repository?: unknown };
    const repo = repoOf(process.env.TOMLIN_RELEASE_REPO ?? pkg.repository);
    const names = await reportNames();
    const gpus = hardware.gpus.filter(g => !g.integrated || (g.total ?? 0) > 0);
    const edited = b.edited && typeof b.edited === 'object' ? (b.edited as Record<string, unknown>) : null;
    const r = edited && typeof edited.body === 'string' ? { title: scrub(String(edited.title ?? '').slice(0, 120), names), body: scrub(edited.body.slice(0, 20000), names) } : buildReport({
      version: VERSION,
      build: BUILD || undefined,
      os: `Windows ${release()}`,
      ram: hardware.ram,
      cards: gpus.map(g => ({ name: g.name, total: g.total })),
      driver: hardware.nvidiaDriver ?? null,
      runners: Object.entries(runtimes.pins).map(([id, p]) => `${p.name}: ${runtimes.installedPin(id) ? 'installed' : 'not installed'}`),
      model: typeof b.model === 'string' ? b.model.slice(0, 200) : undefined,
      fault: typeof b.fault === 'string' ? b.fault.slice(0, 1000) : undefined,
      note: typeof b.note === 'string' ? b.note : undefined,
      log: lastLines(60).lines,
    }, names);
    if (!repo) return json(res, 200, { ...r, url: null, cut: false, repo: null });
    return json(res, 200, { ...r, ...issueLink(repo, r), repo });
  },
  // "Download report (.zip)" (src/reportzip.ts): a summary and the last 5 days of logs of this PC and the PCs linked as
  // its own, scrubbed, as one download. {note?, fault?}; ?pc=<id> (or {pc}): that linked PC alone, from its warning-sign
  // window. Only TOMLIN's own page may ask (its Origin); nothing is sent anywhere but to the browser that asked.
  '/api/report/zip': async ({ req, res, url, b }) => sendReportZip(req, res, {
    note: typeof b.note === 'string' ? b.note : undefined,
    fault: typeof b.fault === 'string' ? b.fault.slice(0, 1000) : undefined,
    only: String(url.searchParams.get('pc') ?? (typeof b.pc === 'string' ? b.pc : '')).slice(0, 80) || undefined,
  }),
  '/api/keep': async ({ res, b }) => keepAction(res, b),
};
