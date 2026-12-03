// @ts-check
// My PC's words (pcs.js): what linked PCs may do here, and this PC's role line.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The short names of what linked PCs may do here (the ticks on This PC), in the order they are shown there. */
const PERM_WORDS = [['pull', 'share models'], ['receive', 'accept models'], ['backup', 'backups'], ['update', 'remote updates'], ['tune', 'run settings'], ['off', 'turn this PC off'], ['peer', 'direct links'], ['give', 'give updates'], ['lend', 'cluster']];
/** My PC's Permissions row: on or off, and which are on ("3 of 9 on: share models, backups, turn this PC off"). */
function permsWords(sh) {
  if (!sh?.on) return 'Off: this PC is not a node, so linked PCs may do nothing here.';
  const allow = sh.allow ?? {};
  const on = PERM_WORDS.filter(([k]) => allow[k] === true).map(([, w]) => w);
  return on.length ? `On: ${on.length} of ${PERM_WORDS.length} (${on.join(', ')}).` : `On as a node, but every permission is off.`;
}

/** My PC's role line: "Admin PC; not a node", "Admin PC; a node", "Admin PC; a node and a network backup". */
function roleWords(sh) {
  if (!sh?.on) return 'Admin PC; not a node';
  return sh.allow?.backup === true ? 'Admin PC; a node and a network backup' : 'Admin PC; a node';
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { PERM_WORDS, permsWords, roleWords });
