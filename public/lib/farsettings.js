// @ts-check
// The chat's Model settings for a hire whose model runs on a linked PC: the words and what can be changed, all about
// THAT PC (its cores, the reading speed it measured, the context, cache, guessing model and runner it keeps). Nothing
// here is read from this PC. `far` is what POST /api/network/far-settings answered (null while it is being asked).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

const farTokens = n => (n >= 1024 ? `${Math.round(n / 1024)}k` : String(n));

/** How long reading `n` word-pieces takes at `perSecond`, in plain words. */
function farReadTime(n, perSecond) {
  const s = n / perSecond;
  if (s < 50) return 'under a minute';
  if (s < 5400) return `about ${Math.max(1, Math.round(s / 60))} min`;
  return `about ${Math.round(s / 360) / 10} hours`;
}

/**
 * The panel's header, its one line, what may be changed from here, and the figures line. Every figure names its PC.
 * @param {any} far
 * @param {string} pcName
 */
function farInfo(far, pcName) {
  const name = pcName || 'that PC';
  const none = { ctx: false, cache: false, draft: false, runner: false, force: false };
  const head = `Settings on ${name}`;
  if (!far) return { head, say: `Reading the settings on ${name}…`, can: none, hint: '', ready: false };
  if (far.reachable === false) return { head, say: String(far.said || `${name} is off or not answering, so its settings cannot be read now.`), can: none, hint: '', ready: false };
  const m = far.model;
  if (!m) return { head, say: `${name} does not lend this model any more, so its settings there cannot be shown. Change the hire's model in Edit staff.`, can: none, hint: '', ready: false };
  const can = { ctx: far.can?.ctx === true, cache: far.can?.cache === true, draft: far.can?.draft === true, runner: far.can?.runner === true, force: far.can?.force === true };
  let say = '';
  if (far.guest) say = `${name} is linked as a guest: its settings are its owner's to change.`;
  else if (far.away) say = `${name} is being used by its owner for now, so its settings cannot be changed from here.`;
  else if (far.tuneOff) say = `These are set on ${name}: its owner has not ticked "Allow host to test and change model run settings" there, so they are shown here, not changed.`;
  else if (!can.ctx || !can.cache) say = `These are set on ${name}; it runs an older TOMLIN, update it to change them here.`;
  const allowed = far.tune === true && !far.guest && !far.away;
  const open = allowed ? can : none;
  const cpu = far.cpu ? `${name} has ${far.cpu.cores} cores (${far.cpu.threads} threads).` : `${name} did not say how many cores it has.`;
  const ps = Number(m.read) > 0 ? Number(m.read) : 0;
  const reads = ps
    ? `Reads about ${Math.round(ps)} tokens a second on ${name}: a full ${farTokens(m.ctx)} takes ${farReadTime(m.ctx, ps)} before the first word.`
    : `Reading speed on ${name}: not known yet (it is measured there from its answers, and an older TOMLIN does not say it).`;
  const hint = [`${m.name} on ${name}.`, cpu, m.trained ? `Trained up to ${farTokens(m.trained)}.` : '', reads].filter(Boolean).join(' ');
  return { head, say, can: open, hint, ready: true };
}

/** The context sizes this model on that PC offers, each with what a full one takes to read at its reading speed. */
function farSizes(far, pcName) {
  const m = far?.model;
  if (!m) return [];
  const ps = Number(m.read) > 0 ? Number(m.read) : 0;
  const all = (far.contexts ?? [8192]).filter(n => !m.trained || n <= Math.max(8192, m.trained) || n === m.ctx);
  return all.map(n => ({ value: n, text: `${farTokens(n)} tokens${n === 8192 ? ' (default)' : ''}${ps ? ` · ${farReadTime(n, ps)} to read on ${pcName || 'that PC'}` : ''}` }));
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { farInfo, farSizes });
