// @ts-check
// The staff list's order after a row is dropped on another (home.js).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The list of ids with `id` taken out and put before (or after) `at`. */
const staffOrder = (ids, id, at, after) => {
  const rest = ids.filter(x => x !== id);
  const k = rest.indexOf(at);
  if (k < 0) return ids;
  rest.splice(k + (after ? 1 : 0), 0, id);
  return rest;
};

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { staffOrder });
