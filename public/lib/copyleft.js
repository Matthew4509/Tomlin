// @ts-check
// How long a copy between PCs has left, from its own speed so far (the Downloads chip, dlchip.js).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** "about 25 min left", from the copy's own speed so far; '' until it has moved enough to tell. */
function dlLeft(t) {
  const secs = (Date.now() - (t.started ?? Date.now())) / 1000;
  if (!t.bytes || !t.done || secs < 10) return '';
  const left = (t.bytes - t.done) / (t.done / secs);
  if (!Number.isFinite(left) || left <= 0) return '';
  return left < 90 ? 'about a minute left' : left < 5400 ? `about ${Math.round(left / 60)} min left` : `about ${(left / 3600).toFixed(1)} h left`;
}

/**
 * How far a copy between PCs is, for the chip: "56%"; "finishing" once every byte is there and the other end checks,
 * unpacks or starts it (an update waits up to 3 minutes for that PC to start again: the chip said "Downloading · 100%"
 * all that time); "starting" before its size is known.
 * @param {{ done?: number; bytes?: number; stage?: string }} t
 */
function dlCopyPct(t) {
  if (!t.bytes) return 'starting';
  if (t.stage === 'check' || t.stage === 'start' || (t.done ?? 0) >= t.bytes) return 'finishing';
  return `${Math.floor(((t.done ?? 0) / t.bytes) * 100)}%`;
}

/** What keeps a PC on for each kind of copy between PCs (src/jobrun/copies.ts). */
const DL_WHY = /** @type {Record<string, string>} */ ({ backup: 'backup in progress', projects: 'backup in progress', restore: 'backup in progress', update: 'update in progress', pull: 'update in progress', bring: 'update in progress' });
/** @param {{ kind: string }} t */
const dlWhy = t => DL_WHY[t.kind] ?? 'copy in progress';

/**
 * Which PCs must stay on for what is going now, and why: a copy between PCs (`copies`) needs this PC and the other one;
 * a download from the internet (`open`) needs only the PC downloading it.
 * @param {{ kind: string; pcName: string }[]} copies
 * @param {{ pc?: string; pcName: string }[]} open
 * @returns {string[]}
 */
function dlStayOn(copies, open) {
  /** @type {Map<string, string>} */
  const why = new Map();
  /** @param {string} name @param {string} w */
  const add = (name, w) => { if (!why.has(name)) why.set(name, w); };
  for (const t of copies) {
    add('This PC', dlWhy(t));
    add(t.pcName, dlWhy(t));
  }
  for (const x of open) add(x.pcName === 'This PC' || x.pc === 'here' ? 'This PC' : x.pcName, 'download in progress');
  return [...why].map(([name, w]) => `${name} (${w})`);
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { dlLeft, dlCopyPct, dlWhy, dlStayOn });
