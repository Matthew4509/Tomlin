// @ts-check
// What is under way across this PC and its linked PCs, by kind, for the top bar's activity chip and the Network
// activity window (dlchip.js). The kinds, most important first: updating a PC, downloading from the internet, backing
// up, transferring models (between PCs, and moves between this PC's own drives). When several run at once the chip
// names the most important one, "Updating Z820 · 40% · 2 more", and the window lists them all, in that order.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The kinds, most important first. */
const ACT_ORDER = /** @type {const} */ (['update', 'download', 'backup', 'transfer']);
/** The word for each kind: the chip's first word and the window's heading. */
const ACT_WORD = { update: 'Updating', download: 'Downloading', backup: 'Backing up', transfer: 'Transferring' };

/** Copies between PCs that update a PC's software: TOMLIN itself, its Linux updates and its runners (src/jobrun/copies.ts). */
const ACT_UPDATE_KINDS = ['update', 'pull', 'bring', 'linux', 'runner'];
/** Copies that back a PC up, or bring a backup back. */
const ACT_BACKUP_KINDS = ['backup', 'projects', 'restore'];

/**
 * The kind of a copy between PCs, from its `kind` (src/jobrun/copies.ts): the rest (copy, move, send) are transfers.
 * @param {{ kind: string }} t
 * @returns {'update' | 'backup' | 'transfer'}
 */
function actKindOf(t) {
  return ACT_UPDATE_KINDS.includes(t.kind) ? 'update' : ACT_BACKUP_KINDS.includes(t.kind) ? 'backup' : 'transfer';
}

/**
 * Every job under way as one list, most important kind first, the running one of each kind before the ones waiting.
 * `open`: download lines running or pending; `copies`: copies between PCs going now; `here`: this PC's own drive jobs
 * (GET /api/activity/here).
 * @param {{ state: string; words?: string; pcName: string }[]} open
 * @param {{ kind: string; pcName: string; queued?: boolean; done?: number; bytes?: number; stage?: string }[]} copies
 * @param {{ move?: { got: number; bytes: number } | null; backup?: { got: number; bytes: number } | null } | null} here
 * @returns {{ kind: 'update' | 'download' | 'backup' | 'transfer'; pct: string; waiting: boolean; pcName: string; src: string; item: any }[]}
 */
function actJobs(open, copies, here) {
  const pctOf = (/** @type {number} */ got, /** @type {number} */ bytes) => (bytes ? `${Math.floor((got / bytes) * 100)}%` : 'starting');
  const all = [
    ...copies.map(t => ({ kind: actKindOf(t), pct: dlCopyPct(t), waiting: !!t.queued, pcName: t.pcName, src: 'copy', item: t })),
    ...open.map(x => ({ kind: /** @type {const} */ ('download'), pct: x.state === 'running' ? x.words || 'starting' : 'pending', waiting: x.state !== 'running', pcName: x.pcName, src: 'download', item: x })),
    ...(here?.backup ? [{ kind: /** @type {const} */ ('backup'), pct: pctOf(here.backup.got, here.backup.bytes), waiting: false, pcName: 'This PC', src: 'drive-backup', item: here.backup }] : []),
    ...(here?.move ? [{ kind: /** @type {const} */ ('transfer'), pct: pctOf(here.move.got, here.move.bytes), waiting: false, pcName: 'This PC', src: 'drive-move', item: here.move }] : []),
  ];
  // A stable sort: within a kind, the order each list gave is kept.
  return all.sort((a, b) => ACT_ORDER.indexOf(a.kind) - ACT_ORDER.indexOf(b.kind) || Number(a.waiting) - Number(b.waiting));
}

/**
 * The chip for the list actJobs gives: the most important job named, "Updating Z820 · 40%", with "· 2 more" when there
 * are others, and a title counting each kind. null when nothing is under way.
 * @param {ReturnType<typeof actJobs>} jobs
 * @returns {{ text: string; title: string } | null}
 */
function actChip(jobs) {
  if (!jobs.length) return null;
  const top = jobs[0];
  // An update says which PC: two can update at once, and the PC is what matters. Pull and bring update this PC.
  const who = top.kind !== 'update' ? '' : ['pull', 'bring'].includes(top.item.kind) ? ' this PC' : ` ${top.pcName}`;
  const more = jobs.length > 1 ? ` · ${jobs.length - 1} more` : '';
  const counts = ACT_ORDER.map(k => [k, jobs.filter(j => j.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${ACT_WORD[k]}: ${n}`);
  return { text: `${ACT_WORD[top.kind]}${who} · ${top.pct}${more}`, title: `${counts.join(', ')}. Press to see everything under way on your PCs, with Stop and Cancel.` };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { ACT_ORDER, ACT_WORD, actKindOf, actJobs, actChip });
