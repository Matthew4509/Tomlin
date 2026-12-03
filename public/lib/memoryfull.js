// @ts-check
// How full a notebook is (memorypage.js): as a number for its bar, and in words.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The fuller of the two limits (entries, characters), in per cent, not rounded. */
function memShare(f) {
  return Math.max(f.entries / f.maxEntries, f.chars / f.maxChars) * 100;
}
function memPct(f) {
  return Math.min(100, Math.round(memShare(f)));
}
/** How full, in words: "under 1%" for a little (1 entry of 200 is not "1% full"), else the rounded per cent. */
function memFullWords(f) {
  return memShare(f) > 0 && memShare(f) < 1 ? 'under 1%' : `${memPct(f)}%`;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { memShare, memPct, memFullWords });
