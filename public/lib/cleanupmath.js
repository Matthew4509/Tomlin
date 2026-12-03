// @ts-check
// The sums of Free up space (cleanup.js): the same as tally() and tallyWords() in src/cleanup.ts. test/cleanup.test.ts
// runs both and compares.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** A size in words: "1.5 GB", or MB under one GB. */
function gbWords(n) {
  return n <= 0 ? '0 GB' : n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`;
}
/** What the ticked rows free, against what a wanted model needs (`wanted` null: just freeing space). */
function tally(ticked, free, wanted, spare = 2 * 2 ** 30) {
  const freed = ticked.reduce((n, r) => n + r.bytes, 0);
  const need = wanted === null ? 0 : wanted + spare;
  const left = Math.max(0, need - free - freed);
  return { need, free, freed, left, enough: wanted === null ? freed > 0 : left === 0 };
}
function tallyWords(t) {
  return `${t.need ? `Needs ${gbWords(t.need)}, ` : ''}free ${gbWords(t.free)}, freed so far ${gbWords(t.freed)}`;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { gbWords, tally, tallyWords });
