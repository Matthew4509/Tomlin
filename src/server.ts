// TOMLIN's local server: serves the page, runs the two panes (chat, image) as separate worker processes that load only
// on Connect and unload on Disconnect, and offers the same things to other apps through OpenAI-style endpoints.
// Listens on 127.0.0.1 only.
// The parts live in src/server/ by area, each with its own routes; this file puts them together, guards every
// request and sends it to the area that answers it.
import './timernames.ts';
import { cutSlowClients, keepSocketsOpen } from './sockettimeouts.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { log, notSaved } from './log.ts';
import { dataStarted } from './keep.ts';
import { keepReasoned, REASONED_FILE } from './engine.ts';
import { watchLoop } from './loopwatch.ts';
import { takeWaitDoor } from './waitdoor.ts';
import { followStarted } from './installer.ts';
import { roleOf } from './staff.ts';
import { gateOf, otherSiteAsks } from './applock.ts';
import { followAppsEntry, refreshTray } from './trayfresh.ts';
import { moveStartup } from './autostart.ts';
import { ALREADY_RUNNING, AskError, HOME, PORT, ROOT, type Route, type Routes, VERSION, apiError, body, decoded, hooks, saidError, json, starting, staff, staticFile, store, modelsHome, backupsHome, runtimes, notifier, mutes, chatModels } from './server/core.ts';
import { startDiskCare } from './diskcare.ts';
import { readStick } from './usbnode.ts';
import { settingsGet, settingsPost } from './server/settings.ts';
import { appLock, appLockAction, appLockOn, appLockView, appOk, takeSeat, withSeat } from './server/locks.ts';
import { images, loadModel, openAiChat, panesGet, panesPost, unloadPane } from './server/panes.ts';
import './server/preload.ts';
import { answeringGet, answeringPost, askOnce } from './server/answering.ts';
import { faceFile, offHost, peopleGet, peoplePost } from './server/people.ts';
import { addDoc, chatGet, chatPost } from './server/chat.ts';
import { subagentsGet } from './server/subagents.ts';
import { helpGet, helpPost } from './server/help.ts';
import { picturesGet, picturesPost } from './server/pictures.ts';
import { clipFile, clipHooks, clipsGet, clipsPost } from './server/clips.ts';
import { shotsGet, shotsPost } from './server/shots.ts';
import { previewFile, projectPost, workGet, workPost } from './server/work.ts';
import { teamGet, teamPost } from './server/team.ts';
import { hfGet, hfPost, resumeDownloads } from './server/hf.ts';
import { torrentsGet, torrentsPost } from './server/torrents.ts';
import { modelHomeGet, modelHomePost } from './server/modelhome.ts';
import { backupsGet, backupsPost } from './server/backups.ts';
import { backupHomeGet, backupHomePost } from './server/backuphome.ts';
import { bringInBridgePrompts, noticesGet, noticesPost, tellChat } from './server/notices.ts';
import { SNIPPETS_MAX as notesMax } from './notes.ts';
import { thispcGet, thispcPost } from './server/thispc.ts';
import { sitecheckGet, sitecheckPost } from './server/sitecheck.ts';
import { usbGet, usbPost } from './server/usb.ts';
import { remoteGet, remotePost, startRemote } from './server/remote.ts';
import { jobRoutes, startJobs } from './server/jobs.ts';
import { owedPost, startOwed } from './server/owed.ts';
import { handInClip, handInPicture, handInVoice, placesGet, placesPost } from './server/places.ts';
import { voiceFile, voiceGet, voiceHooks, voicePost } from './server/voice.ts';
import { cardsGet, cardsPost } from './server/cards.ts';
import { toolsGet, toolsPost } from './server/tools.ts';
import { todoGet, todoPost } from './server/todo.ts';
import { costsGet, costsPost, pcPhotoFile } from './server/costs.ts';
import { queueGet, queuePost, startQueue } from './server/queue.ts';
import { queueSplitGet, queueSplitPost } from './server/queuesplit.ts';
import { recommendGet } from './server/recommend.ts';
import { boardGet, boardPost } from './server/board.ts';
import { styleSamplesGet } from './server/stylesamples.ts';
import { pairingGet, pairingPost } from './server/pairing.ts';
import { agentsGet, agentsPost, startAgents } from './server/agents.ts';
import { installGet, installPost } from './server/install.ts';
import { runtimesGet, runtimesPost } from './server/runtimes.ts';
import { finderGet, finderPost } from './server/finder.ts';
import { runnerCheckGet, runnerCheckPost } from './server/runnercheck.ts';
import { toolTestGet, toolTestPost } from './server/tooltest.ts';
import { faultsGet, faultsPost, watchRunners } from './server/faults.ts';
import { videoGet, videoPost } from './server/video.ts';
import { selfUpdateGet, selfUpdatePost, takeZip } from './server/selfupdate.ts';
import { BRIDGE_PATH, bridgeRoute, startBridge } from './server/bridge.ts';
import { videoModelFiles, videoModelsGet, videoModelsPost } from './server/videomodels.ts';
import { setVideoRunner } from './server/clips.ts';
import { videoRunner } from './video.ts';
import { videoNode } from './jobrun/node.ts';
import { appApi, appHooks, appsGet, appsPost, carriesAppKey } from './server/apps.ts';
import { mcpGet, mcpPost } from './server/mcp.ts';

/** Microsoft Edge, which opens TOMLIN in a window of its own (app mode); null when it is not on this PC. */
function appWindowBrowser(): string | null {
  for (const root of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    const exe = root ? join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '';
    if (exe && existsSync(exe)) return exe;
  }
  return null;
}

// The parts that reach across areas, joined now that every part is in place.
hooks.chatSaved = tellChat;
images.askChat = askOnce;
images.onKept = handInPicture;
clipHooks.made = handInClip;
voiceHooks.made = handInVoice;
images.recipe = id => {
  const m = staff.get(id);
  const r = m ? roleOf(m.role) : null;
  return r?.kind && r.recipe ? r.recipe : null;
};

/**
 * Started once as a test by the copy it is to replace, over an empty home of its own (src/newcopy.ts): it must answer,
 * and reaches nothing outside that home (no Bridge part, no sharing, no linked PCs, no window, no program rebuilt).
 */
const TEST_START = process.env.TOMLIN_TEST_START === '1';

await store.settings();
// A stop of TOMLIN's one thread (3 s or more) is said in the log (src/loopwatch.ts).
watchLoop();
// Models seen reasoning when not asked (src/engine.ts): kept, so the first answer after a restart gets the 12k room.
keepReasoned(await store.readJson<unknown>(REASONED_FILE, []).catch(() => []), list => void store.writeJson(REASONED_FILE, list).catch(e => log.warn('start', `The list of models that always reason could not be kept: ${(e as Error).message}`)));
// The host is off: a host still chosen in old settings hands over to the first hire who chats, once, here (a window
// reading its chat changes nothing).
await offHost();
startJobs();
startOwed();
/**
 * Starts a part whose file another program may hold past the read's wait (a backup or sync program, a virus scanner):
 * TOMLIN starts without it, says so in words, and tries it again every 30 seconds until it starts. Before, the start
 * stopped there and the page said "getting ready" for ever.
 */
async function startOrLater(what: string, start: () => Promise<void>): Promise<void> {
  try {
    await start();
  } catch (e) {
    log.error('start', e);
    console.warn(`${what} could not start yet (${(e as NodeJS.ErrnoException).code === 'EBUSY' || (e as NodeJS.ErrnoException).code === 'EPERM' ? 'its file is held by another program' : (e as Error).message}). TOMLIN runs without it for now and tries again every 30 seconds.`);
    // One try at a time: the next is timed from the end of the last (a read can wait 30 seconds itself).
    const again = () => setTimeout(() => void start().then(() => console.log(`${what} has started.`), again), 30_000).unref();
    again();
  }
}
await startOrLater('The queue', startQueue);
// Agents' standing jobs (src/server/agents.ts): their timer adds runs to the queue.
await startOrLater('The agents', startAgents);
// The Bridge's saved prompts into the prompt library (src/bridgeprompts.ts), before the Bridge starts: each comes in
// once, so they are kept in TOMLIN's own data whether or not the Bridge is there. A fault here never stops the start.
try {
  const c = await bringInBridgePrompts();
  if (c?.added || c?.merged) console.log(`The Bridge's prompts: ${c.added} brought into Snippets (global)${c.merged ? `, ${c.merged} matched ones already there` : ''}.`);
  if (c?.left) console.warn(`The Bridge's prompts: ${c.left} wait for room in the prompt library (it holds ${notesMax} snippets); they come in at a later start.`);
} catch (e) {
  log.error('bridge-prompts', e);
  console.warn(`${(e as Error).message} TOMLIN tries again at the next start.`);
}
// The Bridge part: projects, local copies, audits, git, live sites and prompts (/bridge/).
if (!TEST_START) startBridge();

// ---- Routes ----

const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ORIGINS = new Set([...HOSTS].map(h => `http://${h}`));
/** Every area's routes by path; a path answered by two areas stops the start (it would answer only one). */
function routesOf(...tables: Routes[]): Map<string, Route> {
  const all = new Map<string, Route>();
  for (const t of tables) {
    for (const [path, route] of Object.entries(t)) {
      if (all.has(path)) throw new Error(`Two parts of the server answer ${path}.`);
      all.set(path, route);
    }
  }
  return all;
}
const GET = routesOf(
  helpGet,
  usbGet,
  remoteGet,
  backupHomeGet,
  toolsGet,
  panesGet,
  teamGet,
  hfGet,
  torrentsGet,
  noticesGet,
  settingsGet,
  thispcGet,
  workGet,
  chatGet,
  subagentsGet,
  peopleGet,
  answeringGet,
  placesGet,
  cardsGet,
  picturesGet,
  clipsGet,
  voiceGet,
  shotsGet,
  costsGet,
  queueGet,
  queueSplitGet,
  recommendGet,
  boardGet,
  styleSamplesGet,
  pairingGet,
  agentsGet,
  installGet,
  selfUpdateGet,
  runtimesGet,
  finderGet,
  runnerCheckGet,
  toolTestGet,
  faultsGet,
  videoGet,
  todoGet,
  sitecheckGet,
  videoModelsGet,
  modelHomeGet,
  backupsGet,
  appsGet,
  mcpGet,
  jobRoutes.getRoutes,
  images.getRoutes,
);
const POST = routesOf(
  helpPost,
  usbPost,
  remotePost,
  backupHomePost,
  toolsPost,
  settingsPost,
  teamPost,
  workPost,
  chatPost,
  noticesPost,
  panesPost,
  thispcPost,
  hfPost,
  torrentsPost,
  answeringPost,
  peoplePost,
  picturesPost,
  clipsPost,
  voicePost,
  shotsPost,
  owedPost,
  placesPost,
  cardsPost,
  costsPost,
  queuePost,
  queueSplitPost,
  boardPost,
  pairingPost,
  agentsPost,
  installPost,
  selfUpdatePost,
  runtimesPost,
  finderPost,
  runnerCheckPost,
  toolTestPost,
  faultsPost,
  videoPost,
  todoPost,
  sitecheckPost,
  videoModelsPost,
  modelHomePost,
  backupsPost,
  appsPost,
  mcpPost,
  jobRoutes.postRoutes,
  images.postRoutes,
);
// The app API (/app/v1, src/server/apps.ts) does nothing of its own: each of its routes goes through these.
appHooks.route = (method, path) => (method === 'GET' ? GET : POST).get(path);
appHooks.load = loadModel;

// The holding page's socket (src/waitdoor.ts) when it is listening, so the port never goes quiet; else a new one.
// Runner faults and whole answers go to the run history (the crash notice reads it).
watchRunners();
// Clips: one engine for this PC, used by a Videographer's chat here and by linked PCs' clips (src/videolink.ts).
if (!process.env.TOMLIN_FAKE_VIDEO) {
  const localVideo = videoRunner({ resolve: videoModelFiles });
  setVideoRunner(localVideo);
  videoNode.setRunner(localVideo);
}
const server = takeWaitDoor() ?? createServer();
/** A /v1 path: its refusals are in the OpenAI shape ({error: {message, type, code}}), which OpenAI's clients read. */
const isV1 = (path: string) => path === '/v1' || path.startsWith('/v1/');
/** Each answer has its own seat (src/server/locks.ts takeSeat): the page's own /api calls fill it once they pass the lock. */
server.on('request', (req, res) => withSeat(() => answer(req, res)));
async function answer(req: IncomingMessage, res: ServerResponse) {
  try {
    // Only this PC, by its own address (a web page cannot reach in by another name), and a browser page from
    // another site cannot post here. Programs on this PC (no Origin header) can use the API.
    if (!HOSTS.has(req.headers.host ?? '')) return json(res, 403, { error: `Open TOMLIN at http://127.0.0.1:${PORT}` });
    const origin = req.headers.origin;
    if (origin && !ORIGINS.has(origin)) return json(res, 403, { error: 'Requests must come from TOMLIN\'s own page or a program on this PC.' });
    // An address that cannot be read (such as //) is the asker's mistake, not a fault here.
    const url = URL.parse(req.url ?? '/', `http://${req.headers.host}`);
    if (!url) return json(res, 400, { error: 'That address cannot be read.' });
    const p = url.pathname;
    // A browser page of another site or another port on this PC (an <img>, a link, a GET that sends no Origin) is not
    // answered on the API, nor sent the unlock cookie's answers (S1, T9). Programs send no Sec-Fetch-Site and pass.
    if (otherSiteAsks(p, req.headers['sec-fetch-site'], `${BRIDGE_PATH}api/`)) {
      const said = 'Only TOMLIN\'s own page or a program on this PC can use this.';
      return isV1(p) ? apiError(res, 403, said, 'forbidden') : json(res, 403, { error: said });
    }
    // An app's key opens only the app API: a call carrying one is never the page, so no page route (keys, the lock,
    // permissions, anything else) answers it. While locked, the lock's 423 comes first, as for any program.
    const appKeyed = carriesAppKey(req) && (p === '/api' || p.startsWith('/api/') || p.startsWith(`${BRIDGE_PATH}api/`));
    const notForApps = () => json(res, 403, { error: 'An app\'s key opens only the app API (/app/v1); TOMLIN\'s own routes do not answer it.' });
    // The app lock, before anything else: while locked only the page's files and the lock's own door answer.
    // Every reply below is awaited, so a fault in one reaches the catch at the end and is answered, never left waiting.
    if (p === '/api/applock') return appKeyed ? notForApps() : void (req.method === 'POST' ? await appLockAction(req, res, await body(req, 4096)) : json(res, 200, appLockView(req)));
    if (appLockOn()) {
      // The Bridge's page while locked goes to the lock screen (its files and API stay shut, below).
      if (req.method === 'GET' && (p === '/bridge' || (p.startsWith(BRIDGE_PATH) && !p.startsWith(`${BRIDGE_PATH}api/`))) && !appOk(req)) {
        res.writeHead(302, { location: '/', 'cache-control': 'no-store' });
        return void res.end();
      }
      const gate = gateOf(p);
      if (gate === 'door' && !appLock.isOpen()) return apiError(res, 423, 'TOMLIN is locked. Open it with its PIN in the browser first.', 'locked');
      if (gate === 'shut' && !appOk(req)) return json(res, 423, { error: 'TOMLIN is locked. Type the PIN to open it.', locked: true });
    }
    if (appKeyed) return notForApps();
    // The page's own call, past the lock: its open browser is this PC's admin, so the app lock PIN is not asked again.
    if (p === '/api' || p.startsWith('/api/')) takeSeat(req, res);
    if (req.method === 'GET' && p.startsWith('/preview/')) return void (await previewFile(res, p));
    // The app API for other programs on this PC: its own key on every call, its own small list of routes.
    if (p === '/app' || p.startsWith('/app/')) return void (await appApi(req, res, p));
    if (await bridgeRoute(req, res, p)) return;

    if (req.method === 'GET') {
      const route = GET.get(p);
      if (route) return void (await route({ req, res, url, p, b: {} }));
      const face = /^\/api\/faces\/file\/([^/]+)$/.exec(p);
      if (face) return await faceFile(face, res);
      const pcPhoto = /^\/api\/pc\/photo\/([^/]+)$/.exec(p);
      // A broken %-escape names no PC: not found, as any other name that has no photo.
      const pcKey = pcPhoto ? decoded(pcPhoto[1]) : null;
      if (pcPhoto) return pcKey === null ? json(res, 404, { error: 'Not found.' }) : await pcPhotoFile(pcKey, res);
      if (await clipFile(req, res, p)) return;
      if (await voiceFile(req, res, p)) return;
      // A gallery picture's file (src/images.ts); the image area's exact paths are in GET above.
      if (await images.get(req, res, url)) return;
      if (!p.startsWith('/api/') && !p.startsWith('/v1/')) return void (await staticFile(res, p));
      return isV1(p) ? apiError(res, 404, 'Not found.', 'not_found') : json(res, 404, { error: 'Not found.' });
    }
    if (req.method !== 'POST') return isV1(p) ? apiError(res, 405, 'Not allowed.', 'method_not_allowed') : json(res, 405, { error: 'Not allowed.' });

    if (p === '/v1/chat/completions') return void (await openAiChat(req, res));
    if (p === '/v1/images/generations') return void (await images.openAi(req, res, await body(req)));

    const load = /^\/api\/models\/([^/]+)\/(load|unload)$/.exec(p);
    if (load) {
      // A broken %-escape names no model (said as it was sent).
      const id = decoded(load[1]);
      if (id === null) return json(res, 404, { error: `There is no model ${load[1]}.` });
      return await loadModel(id, load[2] as 'load' | 'unload', req, res);
    }
    const paneOff = /^\/api\/panes\/(chat|image)\/unload$/.exec(p);
    if (paneOff) return await unloadPane(paneOff, res);

    if (p === '/api/chat/doc') return void (await addDoc(req, res));
    // Update this install: the body is a TOMLIN zip (This PC: models and updates).
    if (p === '/api/install/zip') return void (await takeZip(req, res));
    const b = await body(req);
    const route = POST.get(p);
    if (route) return void (await route({ req, res, url, p, b }));
    if (await projectPost(p, b, res)) return;
    return isV1(p) ? apiError(res, 404, 'Not found.', 'not_found') : json(res, 404, { error: 'Not found.' });
  } catch (error) {
    // A request the asker got wrong (not JSON, too large) is answered with its own status and words, not logged as a fault.
    if (error instanceof AskError && !res.headersSent) {
      if (!isV1((req.url ?? '').split('?')[0])) return json(res, error.status, { error: error.message });
      return apiError(res, error.status, error.message, error.status === 413 ? 'request_too_large' : 'invalid_request_error');
    }
    log.error(`${req.method} ${(req.url ?? '').split('?')[0]}`, error);
    if (!res.headersSent) json(res, 500, { error: saidError(error) });
    else res.end();
  }
}

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${PORT} is already in use: TOMLIN may already be running. Open http://127.0.0.1:${PORT} or close the other window.`
    : `TOMLIN could not start: ${error.message}`);
  process.exit(error.code === 'EADDRINUSE' ? ALREADY_RUNNING : 1);
});

const started = () => {
  starting.on = false;
  const clear =async () => images.gallery.clearDrafts((await store.settings()).draftDays).catch(() => 0);
  void clear();
  setInterval(clear, 3_600_000).unref();
  console.log(`TOMLIN ${VERSION} is running at http://127.0.0.1:${PORT}  (nothing is loaded until you press Connect; ${process.env.TOMLIN_TRAY === '1' ? 'quit it from its icon by the clock' : 'close this window to stop'})`);
  console.log(`Your chats, staff, pictures and downloaded models are kept in ${HOME.home}`);
  if (TEST_START) return;
  // Started whole: the data is marked as this copy's from now on (an older copy then refuses it, src/keep.ts U4). Not in
  // a test start, which never writes the data's version (round 2 F10).
  void dataStarted(HOME).catch(e => log.warn('app', `The data's version could not be marked: ${(e as Error).message}`));
  // An install's current.txt follows the copy that started, so the installed program starts this one next time.
  followStarted(ROOT, process.env, line => log.info('app', line));
  // A new copy started by Start TOMLIN.cmd after an update from a linked PC: it answered, so it is kept (no going back).
  // "Start TOMLIN when this PC starts" moves to it only now that it has answered (the copy before it left it as it was).
  const prev = process.env.TOMLIN_PREV;
  if (prev) void writeFile(join(ROOT, '.started-ok'), '').catch(notSaved('app', '.started-ok'));
  if (prev) void moveStartup(prev, ROOT).catch(() => undefined);
  // Started again after a new copy failed to start: "Start TOMLIN when this PC starts", if it points at that copy (an
  // older copy moved it before the new one started), points here again.
  const failed = process.env.TOMLIN_FAILED;
  if (failed) void moveStartup(failed, ROOT).catch(() => false).then(() => console.log(`The new version in ${failed} did not start, so this version runs again.`));
  // Start TOMLIN.cmd asks for the browser only now, once the page can answer (opened earlier, it showed "can't reach this page").
  // Its own window (Microsoft Edge app mode: no tabs, no address bar), else a tab in the default browser.
  if (process.env.TOMLIN_OPEN === '1' && process.platform === 'win32') {
    const url = `http://127.0.0.1:${PORT}/`;
    const edge = appWindowBrowser();
    import('node:child_process').then(cp => {
      const child = edge
        ? cp.spawn(edge, [`--app=${url}`, '--window-size=1280,860'], { detached: true, stdio: 'ignore' })
        : cp.spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', e => console.error(`The page could not be opened (${e.message}). Open ${url} in a browser.`));
      child.unref();
    }).catch(() => undefined);
  }
  // What could fill a drive is kept within bounds, and a nearly full drive is said (src/diskcare.ts lists each cleanup).
  // The downloads list carries on where it was (src/dlqueue.ts): the one that was running starts again from its .part.
  resumeDownloads();
  startDiskCare({ data: HOME.data, models: () => [modelsHome.dir(), HOME.models], get keptRoot() { return backupsHome.dir(); }, runtimes, notifier, mutes, stick: readStick() !== null, memory: () => chatModels.memory });
  // The link to TOMLIN OS (Settings, Allow remote connections) carries on if it was switched on and linked; off otherwise.
  void startRemote().catch(error => console.error(`The link to TOMLIN OS could not start: ${(error as Error).message}`));
  // Sharing this PC as a worker is off unless its owner turned it on in Jobs.
  void jobRoutes.startShare().catch(error => console.error(`Sharing as a worker could not start: ${(error as Error).message}`));
  // Linked PCs are asked once at start, so their staff show as on (or off) straight away.
  void jobRoutes.remoteStatus().catch(() => undefined);
  // An installed copy whose update brought a changed tools/tray.cs builds the program again (src/trayfresh.ts).
  if (process.platform === 'win32') {
    void refreshTray(ROOT)
      .then(r => r === 'built' && console.log('TOMLIN\'s program (by the clock) was built again for this version: the new one runs from the next start.'))
      .catch(error => console.error(`TOMLIN's program (by the clock) could not be built again: ${(error as Error).message}`));
    // Settings > Apps says this version too, after an update made inside the app (src/trayfresh.ts).
    void followAppsEntry(ROOT, VERSION).catch(error => console.error(`Settings > Apps still shows the version before this one: ${(error as Error).message}`));
  }
};
keepSocketsOpen(server);
// A body that stalls or dribbles, and a reply never read, no longer hold a connection for ever (HTTP-S11, S13).
cutSlowClients(server, { say: line => log.warn('http', line) });
if (server.listening) started();
else server.listen(PORT, '127.0.0.1', started);
