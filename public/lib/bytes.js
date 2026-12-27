// @ts-check
// Sizes in words on the page (T62), by the same rules as src/bytes.ts (test/bytes.test.ts runs both and compares): GB
// means 2^30 bytes, as Windows shows sizes, so one file reads as the same size on every panel; a size below 0 shows as 0.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** One decimal: "0.4 GB", "12.3 GB". @param {number} n */
function gbText(n) {
  return `${(Math.max(0, n) / 2 ** 30).toFixed(1)} GB`;
}
/** Whole from 10 GB, one decimal under: "9.5 GB", "13 GB". The short form for lists of models and drives. @param {number} n */
function gbShort(n) {
  const b = Math.max(0, n);
  return `${(b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)} GB`;
}
/** GB with one decimal from 1 GB, whole MB under it (at least 1 MB): "1.5 GB", "240 MB". @param {number} n */
function gbOrMb(n) {
  return n >= 2 ** 30 ? gbText(n) : `${Math.max(1, Math.round(n / 2 ** 20))} MB`;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { gbText, gbShort, gbOrMb });
