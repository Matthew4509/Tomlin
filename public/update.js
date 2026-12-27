// @ts-check
// Update this install: Check for updates (the newest signed release) or Update via zip, then the linked PCs from here.
// A plain script of the one page: it shares home.js's names (homeUi, setView, keepFocus, ...) and runs after it, in the
// order index.html lists (home.js, nodes.js, linking.js, update.js, adminpc.js).
'use strict';

// ---- Update this install: Check for updates (the newest signed release on GitHub) or Update via zip (a zip uploaded here) becomes
// this PC's next copy; then the linked PCs from here ----

/**
 * "Enjoying this app? Please give us a star on GitHub", above Update this install: only when the server says this
 * install has been updated before and has staff, models and chats (src/starask.ts). Not now, or pressing Star on
 * GitHub, puts it away for good in this browser.
 */
const STAR_KEY = 'tomlin.starAsk.done';
function starDone() {
  try {
    return localStorage.getItem(STAR_KEY) === '1';
  } catch {
    return false;
  }
}
function starPutAway() {
  try {
    localStorage.setItem(STAR_KEY, '1');
  } catch {
    // No storage here: it is simply asked again next time.
  }
  $('#star-ask').hidden = true;
}
function drawStarAsk(v) {
  const box = $('#star-ask');
  if (!box) return;
  box.hidden = !v.star || !v.repo || starDone();
  if (box.hidden) return;
  $('#star-ask-go').href = `https://github.com/${v.repo}`;
}
$('#star-ask-hide')?.addEventListener('click', starPutAway);
$('#star-ask-go')?.addEventListener('click', starPutAway);

async function drawInstall() {
  const v = await api('/api/install/zip').catch(() => null);
  if (!v) return;
  // A copy started another way (node src/server.ts) cannot start the new one: said, and neither way is offered.
  $('#node-install-pick').hidden = !v.restarts;
  $('#node-install-git').hidden = !v.restarts || !v.repo;
  // The explanation names the Check for updates and Update via zip buttons: not shown when they are not (a copy started by npm start).
  $('#node-install-help').hidden = !v.restarts;
  $('#node-install-hand-zip').hidden = !v.restarts;
  if (v.repo) $('#node-install-releases').href = `https://github.com/${v.repo}/releases`;
  drawStarAsk(v);
  // The newer llama.cpp runners, under Update this install (their own section of the page).
  void drawLatestRunners();
  // A download from git still going (the page was left and opened again): followed again.
  if (v.git && ['downloading', 'checking', 'opening'].includes(v.git.state) && !gitFollowing) followGit();
  // The heading is the version that runs; the row says when it was put on this PC (its build in the tooltip).
  $('#node-install-title').textContent = `TOMLIN ${v.version}`;
  const when = v.installed ? new Date(v.installed).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : 'not known';
  const line = $('#node-install-line');
  line.textContent = `${when}.${v.restarts ? '' : ' It was not started by its installed program or Start TOMLIN.cmd, so it cannot update itself from a zip here: close it, unzip the new version and run Install TOMLIN.cmd there.'}`;
  line.title = `TOMLIN ${v.version}${v.build ? `, build ${v.build}` : ''}`;
  if (v.ready && $('#node-install-ask').hidden) askInstall(v.ready, v.version);
}

/**
 * A zip that is not signed by TOMLIN's maker: the warning, with Cancel as the default (it has the focus, so Enter
 * presses it) and Install anyway set apart from it. True = Install anyway.
 */
function askUnsigned(box, z, mine, what) {
  return new Promise(done => {
    const end = ok => {
      box.replaceChildren();
      box.hidden = true;
      done(ok);
    };
    const cancel = el('button', { class: 'btn primary', type: 'button', text: 'Cancel', onclick: () => end(false) });
    app.askFor?.(box, () => end(false));
    box.classList.add('page-ask');
    box.setAttribute('role', 'alert');
    box.replaceChildren(
      el('span', {}, el('b', { class: 'fault-line', text: `Warning: this zip is not signed by TOMLIN's maker. ${z.warning}` }), ` It holds TOMLIN ${z.version}; this PC runs ${mine}. Install it only if you trust where it came from, for example a zip you made yourself. ${what}`),
      cancel,
      el('button', { class: 'btn danger install-anyway', type: 'button', text: 'Install anyway', onclick: () => end(true) }),
    );
    box.hidden = false;
    cancel.focus();
  });
}

/**
 * The zip is checked: Update now (it is started once as a test, then this copy ends and the new one starts), or Cancel
 * (the opened copy is removed). Not signed by TOMLIN's maker (a zip picked by hand): a warning, and Install anyway.
 */
async function askInstall(z, mine) {
  const box = $('#node-install-ask');
  const same = z.version === mine;
  const what = button => `${button} tests it, then restarts TOMLIN as ${z.version} (about 30 seconds): anything being written or drawn stops. The old copy stays beside the new one.`;
  const go = z.signed === false
    ? await askUnsigned(box, z, mine, what('Install anyway'))
    : await askHere(box, `TOMLIN ${z.version}${z.build ? ` (build ${z.build})` : ''}${same ? ', the same version with other files' : ''}: signed by TOMLIN and checked. This PC runs ${mine}. ${what('Update now')}`, 'Update now', 'Cancel', false);
  if (!go) {
    await api('/api/install/zip-drop', {}).catch(() => undefined);
    return;
  }
  installSaid(`Starting TOMLIN ${z.version} once as a test (up to a minute and a half)…`, 1);
  try {
    // An unsigned zip on a PC with the app lock: the PIN (or password) is asked, and asked again after a wrong one.
    let appPin;
    let r;
    for (;;) {
      try {
        r = await api('/api/install/zip-go', { version: z.version, anyway: z.signed === false, ...(appPin === undefined ? {} : { appPin }) });
        break;
      } catch (e) {
        if (!e.data?.needPin) throw e;
        appPin = await askAppPin(appPin === undefined ? '' : e.message, undefined, { about: 'A zip that is not signed by TOMLIN\'s maker is installed only with the app lock PIN (or password).', button: 'Install anyway' });
        if (appPin === null) {
          installSaid('');
          sayHere(box, 'Not updated: no PIN was typed.');
          return;
        }
      }
    }
    installSaid(`TOMLIN ${r.version} passed its test start and is starting (${r.folder}). This page opens again by itself when it answers.`, 1);
    waitForVersion(r.version);
  } catch (e) {
    installSaid('');
    sayHere(box, `Not updated: ${e.message}`);
  }
}

function installSaid(text, frac) {
  $('#node-install-progress').hidden = !text;
  $('#node-install-said').textContent = text ?? '';
  $('#node-install-fill').style.width = `${Math.round(Math.min(1, frac ?? 0) * 100)}%`;
}

/** Asks every 2 seconds until this PC answers with the new version (or 3 minutes pass), then opens the page again. */
async function waitForVersion(version) {
  const ask = () => fetch('/api/install/zip', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null), () => null);
  // The copy answering now: with a zip of the same version it answers that version at once, so the new copy is the one
  // that answers after this one stopped answering, or whose folder or build is not this one's.
  const old = await ask();
  let gone = !old;
  for (const t0 = Date.now(); Date.now() - t0 < 180_000;) {
    await new Promise(r => setTimeout(r, 2000));
    const v = await ask();
    if (!v) gone = true;
    if (v?.version === version && (gone || old.version !== version || v.installed !== old.installed || v.build !== old.build)) return location.reload();
  }
  installSaid(`TOMLIN ${version} has not answered for 3 minutes. Look at its window by the clock (or the Start TOMLIN window): it says what happened.`, 1);
}

// ---- Check for updates ----

/** A download's size: "180 MB" under a gigabyte, "1.2 GB" over. */
const dlSize = n => (n < 2 ** 30 ? `${Math.max(1, Math.round(n / 2 ** 20))} MB` : gb(n));
const gitBox = () => $('#node-install-git-box');
function gitSay(...kids) {
  gitBox().hidden = !kids.length;
  gitBox().replaceChildren(...kids);
}
/**
 * Check for updates, pressed (`btn`): GitHub's newest TOMLIN, said through `say(...nodes)`, with a Download button when it is
 * newer than this PC (`download(version, button)` takes it). One function for both places it is pressed: Update this
 * install on Manage updates (2.0.63).
 */
async function checkGit(btn, say, download) {
  btn.disabled = true;
  say(el('p', { class: 'hint', role: 'status', text: 'Asking GitHub for the newest TOMLIN…' }));
  try {
    const r = await api('/api/install/git-check', {});
    const when = r.published ? ` (${new Date(r.published).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })})` : '';
    if (!r.newer) say(el('p', { class: 'hint', role: 'status', text: `This PC runs the newest TOMLIN on GitHub: ${r.mine}${r.version !== r.mine ? ` (GitHub's newest is ${r.version})` : ''}.` }));
    else {
      say(el('p', { class: 'hint', role: 'status', text: `TOMLIN ${r.version} is on GitHub${when}${r.bytes ? `, a ${dlSize(r.bytes)} download` : ''}. This PC runs ${r.mine}.${r.notes ? ` ${r.notes}` : ''}` }),
        el('div', { class: 'team-actions' }, el('button', { class: 'btn primary', type: 'button', text: `Download ${r.version}`, onclick: ev => download(r.version, ev.currentTarget) })));
    }
  } catch (err) {
    say(el('p', { class: 'fault-line', role: 'alert', text: err.message }));
  } finally {
    btn.disabled = false;
  }
}
$('#node-install-git').addEventListener('click', e => {
  $('#node-install-ask').hidden = true;
  checkGit(e.currentTarget, gitSay, getGit);
});

async function getGit(version, button) {
  button.disabled = true;
  try {
    await api('/api/install/git-get', { version });
  } catch (err) {
    button.disabled = false;
    return gitSay(el('p', { class: 'fault-line', role: 'alert', text: err.message }));
  }
  gitSay();
  followGit();
}
/** The download from git, asked every second: its progress on the bar, then Update now, or why it stopped. */
let gitFollowing = false;
async function followGit() {
  gitFollowing = true;
  $('#node-install-git').disabled = true;
  $('#node-install-pick').classList.add('is-busy');
  try {
    // A failed read (TOMLIN busy for a moment) is asked again, up to five in a row, before the bar is cleared: the
    // download goes on meanwhile.
    let missed = 0;
    for (;;) {
      const v = await api('/api/install/zip').catch(() => null);
      if (!v && ++missed < 5) {
        await new Promise(r => setTimeout(r, 2000));
        continue;
      }
      if (!v) {
        installSaid('');
        return gitSay(el('p', { class: 'fault-line', role: 'alert', text: 'TOMLIN did not answer about the download. It may still be going: open this page again in a minute to follow it.' }));
      }
      missed = 0;
      const g = v.git;
      if (!g) return installSaid('');
      if (g.state === 'downloading') installSaid(`Downloading TOMLIN ${g.version} from GitHub${g.bytes ? `: ${Math.round((g.got / g.bytes) * 100)}% of ${dlSize(g.bytes)}` : `: ${dlSize(g.got)}`}`, g.bytes ? g.got / g.bytes : 0);
      else if (g.state === 'checking') installSaid(`Checking TOMLIN ${g.version}'s signature…`, 1);
      else if (g.state === 'opening') installSaid('Opening the zip and checking every part…', 1);
      else if (g.state === 'ready') {
        installSaid('');
        if (v.ready) askInstall(v.ready, v.version);
        return;
      } else {
        installSaid('');
        return gitSay(el('p', { class: 'fault-line', role: 'alert', text: g.error }));
      }
      await new Promise(r => setTimeout(r, 1000));
    }
  } finally {
    gitFollowing = false;
    $('#node-install-git').disabled = false;
    $('#node-install-pick').classList.remove('is-busy');
  }
}

/** The .sig file's text as the header carries it (base64); '!' for one that is not a signature file (it checks as one TOMLIN does not make). */
async function sigHeader(sig) {
  if (sig.size > 64 * 1024) return '!';
  try {
    return btoa(await sig.text());
  } catch {
    return '!';
  }
}

$('#node-install-file').addEventListener('change', async e => {
  // The zip, and its signature (tomlin-<version>.zip.sig) when it was picked with it.
  const picked = /** @type {HTMLInputElement} */ (e.target);
  const files = [...(picked.files ?? [])];
  picked.value = '';
  if (!files.length) return;
  const box = $('#node-install-ask');
  box.hidden = true;
  gitSay();
  const file = files.find(f => /\.zip$/i.test(f.name));
  if (!file) return sayHere(box, `${files[0].name} is not a zip. Pick the tomlin-<version>.zip file, with its .sig file beside it (hold Ctrl to pick both).`);
  const sig = files.find(f => f.name.toLowerCase() === `${file.name.toLowerCase()}.sig`) ?? files.find(f => /\.sig$/i.test(f.name));
  const sigText = sig ? await sigHeader(sig) : '';
  // XMLHttpRequest, not fetch: it says how much of the file has gone up.
  const x = new XMLHttpRequest();
  x.open('POST', '/api/install/zip');
  x.setRequestHeader('content-type', 'application/zip');
  if (sigText) x.setRequestHeader('x-tomlin-sig', sigText);
  $('#node-install-pick').classList.add('is-busy');
  installSaid(`Uploading ${file.name}…`, 0);
  x.upload.onprogress = p => p.lengthComputable && installSaid(p.loaded < p.total ? `Uploading ${file.name}: ${Math.round((p.loaded / p.total) * 100)}%` : 'Opening the zip and checking every part…', p.loaded / p.total);
  x.onloadend = () => {
    $('#node-install-pick').classList.remove('is-busy');
    installSaid('');
    /** @type {any} */
    let r = null;
    try {
      r = JSON.parse(x.responseText);
    } catch {
      // said below
    }
    if (x.status !== 200 || !r?.version) return sayHere(box, r?.error ?? (x.status ? `The zip was not taken (the server said ${x.status}). Try again.` : 'The upload stopped: TOMLIN is not answering. Start it again, then upload the zip again.'));
    askInstall(r, r.mine);
  };
  x.send(file);
});

/** What the last Update all could not start: stays through every refresh, until the next press. */
let updateAllFaults = '';
/** True while Update all / Fast update is starting the updates: the buttons keep Updating… through every refresh. */
let updatingAll = false;

/** While Update all runs: each of its buttons says Updating… after a spinning ring, and the lines under them say what it is doing. */
function updateAllBusy(buttons, words) {
  for (const x of buttons) x.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Updating…');
  for (const q of ['#node-update-all-line', '#net-push-line']) $(q)?.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), words);
}

/**
 * Update all and Fast update (the Network page, and the heading of Linked PCs in the left panel): every linked PC that is
 * behind this one and can be updated now, read fresh; a PC without this PC's admin key asks its own PIN once.
 */
async function updateAllLinked() {
  // One run at a time: the update grid draws fresh buttons every 2 s, so it can be pressed again while a run goes.
  if (updatingAll) return;
  const buttons = /** @type {HTMLButtonElement[]} */ (['#node-update-all', '#node-fast-update', '#rail-fast-update', '#net-push-updates'].map(q => $(q)).filter(Boolean));
  for (const x of buttons) x.disabled = true;
  updateAllFaults = '';
  // From the press until every PC has started: Updating… with a spinning ring, as Scan for hardware changes does
  // (asking each PC and its PIN takes a few seconds, and the left panel's ring only shows once a PC says it is updating).
  // The left panel's Manage button is only greyed out: it opens Manage, it is not this run.
  const busy = buttons.filter(x => x.id !== 'rail-fast-update');
  const labels = busy.map(x => [...x.childNodes]);
  // Manage updates' line describes Push updates to network: put back after, unless something could not start.
  const pushLine = $('#net-push-line');
  const about = pushLine ? [...pushLine.childNodes] : [];
  updatingAll = true;
  updateAllBusy(busy, 'Asking the linked PCs which can update…');
  try {
    await updateAllRun(busy);
  } finally {
    updatingAll = false;
    busy.forEach((x, i) => x.replaceChildren(...labels[i]));
    if (pushLine && !updateAllFaults) pushLine.replaceChildren(...about);
    for (const x of buttons) x.disabled = false;
    refreshOthers();
  }
}

async function updateAllRun(buttons) {
  const failed = [];
  let can = [];
  try {
    can = ((await api('/api/nodes/others')).pcs ?? []).filter(p => p.ok && p.update && !p.update.why && !p.updating);
  } catch (err) {
    failed.push(err.message);
  }
  if (!can.length && !failed.length) {
    // Nothing can be started from here now: Network says why for each PC.
    updateAllFaults = 'No linked PC can be updated from here now.';
    $('#node-update-all-line')?.replaceChildren(updateAllFaults);
    openNodes();
    return;
  }
  // A PC that holds this PC's admin key asks nothing. One that does not asks its own PIN once (audit X2); Cancel skips
  // that one. One typed for a PC is tried on the next ones first.
  const held = {};
  // A PC with work in progress that an update would interrupt is not started: listed after the others, each with its
  // two choices (Update now anyway, Update once it's done).
  const busy = [];
  let started = 0;
  for (const p of can) {
    // Named as its card is: two linked PCs can share a name.
    const shown = app.pcShown?.(p.id, p.name) ?? p.name;
    updateAllBusy(buttons, `Starting the update on "${shown}"…`);
    const r = await updatePcWithPin({ ...p, name: shown }, held, { collect: true }).catch(err => void failed.push(`"${shown}": ${err.message}`));
    if (r === null) failed.push(`"${shown}": its PIN was not typed.`);
    else if (r?.busy) busy.push(r.busy);
    else if (r) started++;
  }
  const words = updateAllWords(started, busy);
  if (busy.length) started += (await askBusyUpdate(busy, words, held)).length;
  updateAllFaults = failed.length ? `Not started on ${failed.join(' ')}` : '';
  // The PCs left waiting for a choice are said on the line too, until the next press.
  if (busy.length) updateAllFaults = [words, updateAllFaults].filter(Boolean).join(' ');
  const line = $('#node-update-all-line');
  if (line) line.textContent = updateAllFaults;
  // On Manage updates too, under Push updates to network: what could not start, or nothing when all did.
  if (updateAllFaults && $('#net-push-line')) $('#net-push-line').textContent = updateAllFaults;
  // The updates under way show in a window of their own: only the linked PCs and how each goes (network.js).
  if (started) app.openUpdates?.();
}

// The top of the Network page: Scan for hardware changes (this PC and every linked PC read their hardware again,
// src/jobrun/hwscan.ts), and the home network looked at as Find PCs on my network does: a PC there that is not linked
// here is said too, with Add it (Add another PC, where it is linked: nothing is added without that press). Manage
// updates: Push updates to network (the same run as Update all linked PCs).
$('#net-hw-scan').addEventListener('click', async e => {
  const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
  const said = $('#net-head-said');
  const label = b.textContent;
  b.disabled = true;
  // While it runs: the button says Scanning…, and a spinning ring sits before the line.
  b.textContent = 'Scanning…';
  said.hidden = false;
  said.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Reading the hardware of this PC and each linked PC, and looking for new PCs on the home network…');
  const net = api('/api/remotes', { action: 'scan', port: 8741 }).then(x => newOnNetwork(x.found ?? []), () => null);
  try {
    const r = await api('/api/network/hardware-scan', {});
    const fresh = await net;
    const one = fresh?.length === 1;
    said.replaceChildren(r.said, ...(fresh?.length ? [' ', el('strong', { text: one ? 'New PC found on the network:' : `${fresh.length} new PCs found on the network:` }), ' ',
      fresh.map(x => `${x.f.name || 'a PC'} (${String(x.f.url).replace('http://', '')})`).join(', '), '. ',
      el('button', { class: 'btn', type: 'button', text: one ? 'Add it' : 'Add them', title: 'Opens Add another PC, where each is linked', onclick: () => app.openAddPc?.() })] : []));
    // This PC's new figures come with the next status (every second); the linked PCs' are read again now.
    refreshOthers();
  } catch (err) {
    said.textContent = err.message;
  }
  b.textContent = label;
  b.disabled = false;
});
$('#net-push-updates').addEventListener('click', () => updateAllLinked());

/** The linked PCs this one can update now (behind it, and nothing stopping it), on the Update all button. */
function drawUpdateAll(pcs) {
  // One already being updated is not counted: it shows "Updating" on its card, with See progress.
  const can = pcs.filter(p => p.ok && p.update && !p.update.why && !p.updating);
  const stuck = pcs.filter(p => p.ok && p.update?.why);
  const off = pcs.filter(p => !p.ok).length;
  const b = $('#node-update-all');
  // Fast update: at the right of the Linked PCs heading, only while some linked PC can be updated now.
  const fast = $('#node-fast-update');
  // A refresh while Update all is starting the updates leaves its buttons and line as they are (Updating…).
  if (updatingAll) return;
  b.disabled = !can.length;
  b.textContent = can.length ? `Update all linked PCs (${can.length})` : 'Update all linked PCs';
  const push = $('#net-push-updates');
  if (push) push.textContent = can.length ? `Push updates to network (${can.length})` : 'Push updates to network';
  if (fast) {
    fast.hidden = !can.length;
    fast.replaceChildren(clusterIcon(ICON_BOLT), `Fast update (${can.length})`);
  }
  b.onclick = updateAllLinked;
  if (fast) fast.onclick = updateAllLinked;
  const state = stuck.length ? `Behind but not updatable from here now: ${stuck.map(p => `"${p.name}"`).join(', ')} (${stuck.length === 1 ? 'its tile says' : 'their tiles say'} why).`
    : can.length ? '' : pcs.length ? `Every linked PC that answers runs this version${off ? ` (${off} not answering now)` : ''}.` : 'No linked PCs yet.';
  $('#node-update-all-line').textContent = [updateAllFaults, state].filter(Boolean).join(' ');
  drawHostPin();
}

// ---- Newer llama.cpp runners: the newest chat runner build from llama.cpp's GitHub (src/server/runnerlatest.ts), for a
// model the runners that come with TOMLIN cannot read yet. Check now, then per device: Install, Test it with a model
// (the gear's Test now), Use it, Go back. Drawn under Update this install on Manage updates. ----

/** The section, made once and put before Update your linked PCs. */
let latestBox = /** @type {HTMLElement | null} */ (null);
/** The last answer of /api/runtimes/latest, a fault to show, and the timer that follows a download. */
const latestUi = { v: /** @type {any} */ (null), said: '', timer: 0, test: /** @type {Record<string, string>} */ ({}), testSaid: /** @type {Record<string, string>} */ ({}) };

const LATEST_DEVICE = { cpu: 'Processor (CPU)', vulkan: 'Any graphics chip (Vulkan)', cuda: 'NVIDIA card (CUDA)' };

function latestSection() {
  if (latestBox) return latestBox;
  const page = $('#updates-page');
  if (!page) return null;
  latestBox = el('section', { class: 'set-part', id: 'upd-runners', 'aria-labelledby': 'upd-runners-title' });
  page.insertBefore(latestBox, $('#upd-network'));
  return latestBox;
}

async function latestAsk(body) {
  try {
    latestUi.v = await api('/api/runtimes/latest', body);
    latestUi.said = latestUi.v.said ?? '';
  } catch (e) {
    latestUi.said = e.message;
    if (e.data?.devices) latestUi.v = e.data;
  }
  drawLatestRunners(false);
}

/** A download running: the box is asked again every 2 s until it ends. */
function latestFollow() {
  clearTimeout(latestUi.timer);
  if (!latestUi.v?.devices?.some(d => d.getting && !d.getting.done && !d.getting.error)) return;
  latestUi.timer = setTimeout(async () => {
    latestUi.v = await api('/api/runtimes/latest').catch(() => latestUi.v);
    drawLatestRunners(false);
  }, 2000);
}

/** Test now with one chat model on that runner (the same test as the gear's Test now), followed until it ends. */
async function latestTest(d, model, said) {
  said.textContent = 'Starting the test…';
  try {
    await api('/api/runner-test', { model, runner: d.id });
    for (;;) {
      await new Promise(r => setTimeout(r, 1500));
      const t = (await api('/api/runner-test')).test;
      if (!t) break;
      said.textContent = t.state === 'running' ? t.now || 'Testing…' : t.said;
      if (t.state !== 'running') break;
    }
  } catch (e) {
    said.textContent = e.message;
  }
  latestUi.testSaid[d.device] = said.textContent ?? '';
}

function latestRow(d) {
  const g = d.getting;
  const running = g && !g.done && !g.error;
  const lines = [];
  if (d.offer) lines.push(d.offer.newer ? `llama.cpp ${d.offer.build}${d.offer.cuda ? `, CUDA ${d.offer.cuda}` : ''}: ${dlSize(d.offer.bytes)}. Newer than ${d.here ? `${d.here}, the newest here` : 'any here'}.` : `Nothing newer: llama.cpp's newest, ${d.offer.build}, is no newer than ${d.here} here.`);
  if (d.installed) lines.push(`Installed: ${d.installed.name}.${d.use ? ' Used first for this device.' : ' Auto picks it only after the runners that come with TOMLIN.'}`);
  if (d.why) lines.push(d.why);
  if (g?.error) lines.push(`✕ ${g.error}`);
  const side = el('span', { class: 'set-side' });
  const step = (text, body, cls = 'btn', title = '') => el('button', { class: cls, type: 'button', text, title, onclick: e => { e.currentTarget.disabled = true; latestAsk(body); } });
  if (running) {
    const pc = g.bytes ? Math.floor((g.got / g.bytes) * 100) : 0;
    side.append(el('span', { class: 'hint', role: 'status', text: `${g.checking ? 'Checking' : 'Downloading'} ${pc}% of ${dlSize(g.bytes)}` }), step('Stop', { action: 'stop', device: d.device }, 'btn quiet'));
  } else if (d.offer && d.offer.newer && !d.offer.same) {
    side.append(step(`Install ${dlSize(d.offer.bytes)}`, { action: 'install', device: d.device }, 'btn primary', 'Downloads it from llama.cpp\'s GitHub, checks each file by its SHA-256 and unpacks it for this PC. Nothing changes for your models until you choose Use it.'));
  }
  if (d.installed && !running) {
    if (!d.why) side.append(d.use ? step('Stop using it', { action: 'use', device: d.device, on: false }, 'btn quiet', 'Auto picks the runner as before; it stays installed.') : step('Use it', { action: 'use', device: d.device }, 'btn', 'Puts it first for this device: each model uses it from its next load.'));
    side.append(step('Go back', { action: 'back', device: d.device }, 'btn quiet', 'Takes it off this PC: models held to it go back to Auto. The runners that come with TOMLIN stay as they are.'));
  }
  const row = el('div', { class: 'set-row' }, el('span', { class: 'set-txt' }, el('b', { text: LATEST_DEVICE[d.device] ?? d.device }), ...lines.map(t => el('span', { class: t.startsWith('✕') ? 'set-about fault-line' : 'set-about', text: t }))), side);
  if (!d.installed || running) return [row];
  // Test it with a model: one of this PC's own chat models, on this runner only.
  const models = (app.models?.chat ?? []).filter(m => m.where !== 'ollama');
  if (!models.length) return [row, el('p', { class: 'hint', text: 'Test it with a model: there is no chat model on this PC to test with yet.' })];
  const pick = el('select', { 'aria-label': `Model to test ${d.installed.name} with`, onchange: e => { latestUi.test[d.device] = e.target.value; } }, ...models.map(m => el('option', { value: m.id, text: m.name })));
  pick.value = latestUi.test[d.device] && models.some(m => m.id === latestUi.test[d.device]) ? latestUi.test[d.device] : models[0].id;
  const said = el('span', { class: 'hint', role: 'status', text: latestUi.testSaid[d.device] ?? '' });
  const go = el('button', { class: 'btn', type: 'button', text: 'Test', title: 'Loads that model on this runner only, asks a short question, a short answer and a long prompt. Nothing is changed: you choose afterwards.', onclick: e => { e.currentTarget.disabled = true; latestTest(d, pick.value, said).finally(() => { go.disabled = false; }); } });
  return [row, el('div', { class: 'set-block' }, el('label', { class: 'mp-to' }, el('span', { text: 'Test it with a model ' }), pick), ' ', go, ' ', said)];
}

/** Draws the box; `ask` (opening the page) reads where it stands first. */
async function drawLatestRunners(ask = true) {
  const box = latestSection();
  if (!box) return;
  if (ask) latestUi.v = await api('/api/runtimes/latest').catch(() => latestUi.v);
  const v = latestUi.v;
  const check = el('button', { class: 'btn', type: 'button', text: 'Check now', title: 'Asks llama.cpp\'s GitHub for its newest build', onclick: e => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Checking…'; latestAsk({ action: 'check' }); } });
  const linux = v && v.platform !== 'win32';
  const when = v?.checked ? `Last checked ${new Date(v.checked.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${v.checked.build ? `: llama.cpp's newest build is ${v.checked.build}` : ''}.` : 'Not checked yet.';
  const rows = (v?.devices ?? []).flatMap(latestRow);
  box.replaceChildren(
    el('h3', { id: 'upd-runners-title', text: 'Newer llama.cpp runners' }),
    el('div', { class: 'set-card' },
      el('div', { class: 'set-row' },
        el('span', { class: 'set-txt' }, el('b', { text: 'From llama.cpp\'s GitHub' }),
          el('span', { class: 'set-about', text: linux ? 'On Linux the runners come with the Bootable USB stick: mint the stick again on your admin PC to get a newer one.' : 'For a model the runners that come with TOMLIN cannot read yet. Each file is checked by its SHA-256 before it is used. Not tried by TOMLIN\'s maker: test it with a model first; Go back takes it away again.' })),
        linux ? null : el('span', { class: 'set-side' }, check)),
      linux ? null : el('div', { class: 'set-block' },
        el('p', { class: v?.checked?.error ? 'hint fault-line' : 'hint', role: 'status', text: [v?.checked?.error || when, latestUi.said].filter(Boolean).join(' ') }),
        v?.checked && !v.checked.error && !rows.length ? el('p', { class: 'hint', text: 'Nothing this PC can use came with that build.' }) : null),
      ...rows));
  latestFollow();
}
