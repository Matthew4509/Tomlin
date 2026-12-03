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

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { dlLeft });
