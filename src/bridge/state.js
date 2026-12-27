// What the Bridge holds while it runs: its settings, the project list, the local copies it started, token counts.
// One copy for the whole server (a Node module is loaded once), so every route sees the same state.
'use strict';
const path = require('path');
const { Worker } = require('worker_threads');
const cfg = require('./config');
const Settings = require('./settings');
const { listProjects, listProjectsAsync, projectFolders, keyOf } = require('./projects');
const Backup = require('./backup');

// Names, live addresses and extra start commands set without writing into any project (README: projects.json).
const OVERRIDES = path.join(cfg.DATA, 'projects.json');

const state = {
  settings: Settings.load(cfg.SETTINGS_FILE, cfg.DEFAULT_ROOT),
  projects: [],
  running: new Map(), // id -> { child, pid, port, name, started, log, url }
  tokens: { per: {}, month: {}, at: null, busy: false, error: null },
  // Backups to a drive (backup.js): its own file, data/bridge/backups.json. Drives come from Windows (platform
  // drive-info.ps1). Never a backup folder inside TOMLIN's app folder or its home.
  backups: Backup.create({ dataDir: cfg.DATA, listDrives: () => require('./platform').drives(), keyOf, version: cfg.VERSION, appDir: [cfg.APP, cfg.HERE] }),
};

function saveSettings() { Settings.save(cfg.SETTINGS_FILE, state.settings); }
function refreshProjects(fresh) { state.projects = listProjects(state.settings, { bridgeDir: cfg.HERE, overridesFile: OVERRIDES, fresh }); return state.projects; }
async function refreshProjectsAsync(fresh) { state.projects = await listProjectsAsync(state.settings, { bridgeDir: cfg.HERE, overridesFile: OVERRIDES, fresh }); return state.projects; }
// The folders the list will hold, without reading them (cheap): lets slow reads start before the list is built.
function projectDirs() { return projectFolders(state.settings, { bridgeDir: cfg.HERE }).map(f => f.dir); }
// A miss (a folder added a moment ago): the list again from the folder walks already cached, never a walk on this
// thread, and the full read in the background to fill in a new folder's date and description.
let refreshing = null;
function refreshInBackground() {
  if (!refreshing) refreshing = refreshProjectsAsync().catch(() => state.projects).finally(() => { refreshing = null; });
  return refreshing;
}
function cachedProjects() {
  state.projects = listProjects(state.settings, { bridgeDir: cfg.HERE, overridesFile: OVERRIDES, stale: true, cacheOnly: true });
  refreshInBackground();
  return state.projects;
}
function findProject(id) { return state.projects.find(p => p.id === id) || cachedProjects().find(p => p.id === id); }
const projectName = id => { const p = state.projects.find(x => x.id === id); return p ? p.name : id; };

// The project the Bridge itself is running on a port, if any: { id, name, port }.
function ownPortUser(port) {
  for (const [id, r] of state.running) if (r.port === port) return { id, name: projectName(id), port };
  return null;
}
// Every port a project's start commands use, merged alternates included (the same app on the next port).
const commandPorts = p => p.commands.flatMap(c => (c.alts || [c]).map(a => ({ ...c, ...a }))).filter(c => c.port);

// Counting reads 2+ GB of transcripts (~30 s), so it runs in a worker thread and never holds up a request.
// The worker keeps its per-file cache between counts, so a recount only rereads transcripts that grew.
let tokenWorker = null;
// A count asked for while one is under way (a folder added during the start-up count, Recount pressed twice) runs
// again when the worker answers, over the list as it is then, so no project is left showing 0 as a finished count.
let countAgain = false;
function refreshTokens() {
  if (state.tokens.busy) { countAgain = true; return; }
  // No projects (a new home, a test copy): nothing to count, so the transcripts are not read at all.
  if (!state.projects.length) { state.tokens = { per: {}, month: {}, at: new Date().toISOString(), busy: false, error: null }; return; }
  state.tokens.busy = true;
  if (!tokenWorker) {
    tokenWorker = new Worker(path.join(__dirname, 'tokens-worker.js'));
    tokenWorker.on('message', m => {
      state.tokens = m.error ? { ...state.tokens, busy: false, error: m.error } : { per: m.total, month: m.month, at: new Date().toISOString(), busy: false, error: null };
      if (countAgain) { countAgain = false; refreshTokens(); }
    });
    tokenWorker.on('error', e => { state.tokens = { ...state.tokens, busy: false, error: String(e.message || e) }; tokenWorker = null; });
    tokenWorker.unref();
  }
  tokenWorker.postMessage({ projects: state.projects.map(p => ({ id: p.id, dir: p.dir })) });
}

module.exports = { state, saveSettings, refreshProjects, refreshProjectsAsync, refreshInBackground, projectDirs, findProject, projectName, ownPortUser, commandPorts, refreshTokens };
