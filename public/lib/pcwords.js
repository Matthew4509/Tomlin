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

/**
 * For each linked PC whose shown name another linked PC also has (two machines both called "Worker PC"): the words that
 * tell it apart, the computer's own name when the two differ there, else its address (with the port only when two
 * share an address too). A PC with a name of its own is not in the list. `nameOf` is the page's pcName (a name the
 * owner gave it here, else its own).
 * @param {{ id: string; name?: string; computer?: string; url?: string }[]} pcs
 * @param {(id: string, name: string) => string} nameOf
 * @returns {Record<string, string>}
 */
function twinWords(pcs, nameOf) {
  /** @param {unknown} n */
  const key = n => String(n ?? '').trim().toLowerCase();
  const shown = pcs.map(p => key(nameOf(p.id, p.name ?? '')));
  /** @param {string | undefined} url */
  const urlOf = url => { try { return new URL(url ?? ''); } catch { return null; } };
  const ips = pcs.map(p => urlOf(p.url)?.hostname ?? p.url);
  /** @type {Record<string, string>} */
  const out = {};
  for (const [i, p] of pcs.entries()) {
    const twins = pcs.filter((x, j) => j !== i && shown[j] === shown[i]);
    if (!twins.length) continue;
    const own = String(p.computer ?? '').trim();
    out[p.id] = /** @type {string} */ (own && key(own) !== shown[i] && twins.every(x => key(x.computer) !== key(own)) ? own
      : ips.filter(x => x === ips[i]).length > 1 ? urlOf(p.url)?.host ?? p.url : ips[i]);
  }
  return out;
}

/**
 * A name as a list shows it (app.pcShown): a linked PC's gets its telling words (`label`, app.pcLabel); this PC's and a
 * PC not linked keep the name given.
 * @param {string} id
 * @param {string} name
 * @param {{ id: string }[]} pcs
 * @param {(id: string) => string} label
 */
const pcShownOf = (id, name, pcs, label) => (id && id !== 'here' && pcs.some(x => x.id === id) ? label(id) : name);

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { PERM_WORDS, permsWords, roleWords, twinWords, pcShownOf });
