// Hosted live: is each project's live address up? One plain GET per site when the Bridge starts and every 5, 10 or 15
// minutes, as chosen in the Live sites panel (15 to start with), and on "Check now". Different domains are asked at
// the same time (up to 4 at once), so one slow site does not hold up the rest; two addresses on the same domain are
// asked one after the other, 10 s apart. The last answer per project is kept in <data>/live.json.
'use strict';
const fs = require('fs');
const cfg = require('./config');
const { keyOf } = require('./projects');
const { checkSite, isLocalHost, runByHost } = require('./live');
const { state, refreshProjectsAsync, saveSettings } = require('./state');

const EVERY_CHOICES = [5, 10, 15];
const everyMin = () => EVERY_CHOICES.includes(state.settings.liveEveryMin) ? state.settings.liveEveryMin : 15;
const live = { state: {}, rev: 0, busy: false };
try { live.state = JSON.parse(fs.readFileSync(cfg.LIVE_FILE, 'utf8')) || {}; } catch {}

// Live requests are paced 5 s apart; only an on-this-PC address (tests) is asked faster.
function liveOpts(url) {
  return isLocalHost(new URL(url).hostname) ? { gapMs: 200, minGapMs: 0 } : {};
}
function liveOf(p) {
  const s = p.liveUrl && live.state[keyOf(p.dir)];
  return s && s.url === p.liveUrl ? s : null;
}
function saveLive() { try { fs.writeFileSync(cfg.LIVE_FILE, JSON.stringify(live.state, null, 2)); } catch {} }
function forget(dir) { delete live.state[keyOf(dir)]; saveLive(); live.rev++; }
async function checkLive(p) {
  const r = await checkSite(p.liveUrl, { ...liveOpts(p.liveUrl), retryMs: 5000, timeout: 10000 });
  live.state[keyOf(p.dir)] = r;
  saveLive();
  live.rev++;
  return r;
}
async function checkAllLive() {
  if (live.busy) return;
  live.busy = true; live.rev++;
  try {
    // The async list: a round comes long after every folder's minute-long cache has run out, and the plain
    // refreshProjects() would then walk every project folder with sync reads, the server answering nobody meanwhile.
    const list = (await refreshProjectsAsync()).filter(p => p.liveUrl);
    // One queue per domain (paced 10 s apart, as before); up to 4 domains are asked at the same time.
    await runByHost(list, p => new URL(p.liveUrl).hostname.replace(/^www\./, ''), checkLive,
      { gapMs: 10000, parallel: 4, onError: (e, p) => console.error('Live check of ' + p.liveUrl + ' failed: ' + ((e && e.message) || e)) });
    // Every site failing before any answer, on two or more domains, points at this PC's connection, not the sites.
    const results = list.map(liveOf).filter(Boolean);
    if (new Set(list.map(p => { try { return new URL(p.liveUrl).hostname; } catch { return ''; } })).size >= 2 && results.length && results.every(r => r.net)) {
      for (const r of results) { r.state = 'unsure'; r.reason = 'No live site answered at all, so this PC is probably offline. ' + r.reason; }
      saveLive();
    }
  } finally { live.busy = false; live.rev++; }
}

// The round timer: a few seconds after start, then every everyMin(). Changing the choice restarts the wait from now.
let timer = null;
function scheduleLive(firstMs) {
  clearTimeout(timer);
  timer = setTimeout(() => { checkAllLive().catch(e => console.error('Live checks stopped: ' + ((e && e.message) || e))).finally(() => scheduleLive()); }, firstMs != null ? firstMs : everyMin() * 60000);
  timer.unref();
}
function setLiveEvery(min) {
  min = Number(min);
  if (!EVERY_CHOICES.includes(min)) return { ok: false, error: 'Choose 5, 10 or 15 minutes.' };
  state.settings.liveEveryMin = min;
  saveSettings();
  scheduleLive();
  return { ok: true, every: min };
}

module.exports = { live, everyMin, scheduleLive, setLiveEvery, liveOpts, liveOf, forget, checkLive, checkAllLive };
