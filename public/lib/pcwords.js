// @ts-check
// My PC's words (pcs.js): what linked PCs may do here, and this PC's role line; and a linked PC's state on the Network map.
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

/**
 * The one role this PC has, never two: "node" (other PCs send it work), "backup" (a node that keeps other PCs' backups:
 * its Enable backups tick is on), "guest" (not a node, and linked to other PCs with guest passes only: given by those
 * PCs' passes, not picked here) or "admin" (not a node: it uses its own models and the PCs it links).
 * @param {{ on?: boolean, allow?: { backup?: boolean } } | null | undefined} sh this PC's node state (/api/nodes share)
 * @param {boolean} [guestOnly] every PC linked here is linked with a guest pass (and there is at least one)
 * @returns {'admin' | 'node' | 'backup' | 'guest'}
 */
function pcRole(sh, guestOnly = false) {
  if (sh?.on === true) return sh.allow?.backup === true ? 'backup' : 'node';
  return guestOnly ? 'guest' : 'admin';
}
/** The words of each role: Admin and Node as the choice at the top of This PC names them; Backup is a node with Enable backups on. */
const ROLE_NAMES = { admin: 'Admin', node: 'Node', backup: 'Backup', guest: 'Guest pass' };
/** My PC's role line: the one role, "Admin", "Node", "Backup" or "Guest pass". */
function roleWords(sh, guestOnly = false) {
  return ROLE_NAMES[pcRole(sh, guestOnly)];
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

/**
 * The id of the linked PC that answers now on this one's box (one PC, two systems: src/jobrun/links.ts sameBoxOff), or
 * '' when this one is a PC of its own. `twinOf` comes with Home's PCs (/api/home/pcs), `sameBoxId` with the Network
 * list (/api/nodes/others); the one it names must be in the same list. A guest link (Home's `guest`, the Network list's
 * role 'guest') is never one of your own PCs: it is no one's twin and no twin of it is folded away (UI walk round 2, P2-C).
 * @param {{ id: string; twinOf?: string; sameBoxId?: string; guest?: boolean; role?: string }} p
 * @param {{ id: string; guest?: boolean; role?: string }[]} pcs
 */
const twinIdOf = (p, pcs) => {
  const guest = (/** @type {{ guest?: boolean; role?: string }} */ x) => x.guest === true || x.role === 'guest';
  const on = p.twinOf || p.sameBoxId || '';
  return on && on !== p.id && !guest(p) && pcs.some(x => x.id === on && !guest(x)) ? on : '';
};

/**
 * The PCs as one row per box: the off system of a box whose other system answers now is left out, as that one stands
 * for the box (UI walk P1-1: "Worker PC Off" beside "Z820 On" at one address was the same PC twice).
 * @param {any[]} pcs (each { id, twinOf?, sameBoxId? } and the rest of its row, kept as it is)
 * @returns {any[]}
 */
const foldTwins = pcs => pcs.filter(p => !twinIdOf(p, pcs));

/**
 * How a linked PC is now, on its Network map box (netmap.js). Before the full list is read the box has the left panel's
 * state as it is (`light`, src/home.ts pcState); after, the same words for the same state, so an off PC does not go
 * from "Off: not answering" to another wording a minute later.
 * @param {{ light?: boolean; text?: string; ok?: boolean; relink?: boolean; answered?: boolean; away?: string | null; backupsOnly?: boolean; model?: string | null }} p
 * @returns {string}
 */
function netMapState(p) {
  if (p.light) return p.text ?? '';
  if (!p.ok) return p.relink || p.answered ? 'Not linked any more: find it again and link again' : 'Off: not answering';
  if (p.away) return 'Logged off: "I need to log off for now"';
  return p.backupsOnly ? 'Keeps backups' : p.model ? `On: ${p.model}` : 'Asleep: no model loaded';
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { PERM_WORDS, permsWords, pcRole, ROLE_NAMES, roleWords, twinWords, pcShownOf, twinIdOf, foldTwins, netMapState });
