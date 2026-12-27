// @ts-check
// Character sets (charsets.js): a cast list read into names and words, the Add rows, and the words for a chat with
// no project folder.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The Add rows: this chat's newest pictures, then the newest of the rest (older pictures kept with no chat, and other
 * chats'), so a picture from before this chat can always be added too. A row with nothing in it is left out.
 */
function addRows(mine, all, every = true) {
  const ids = new Set(mine.map(p => p.id));
  const rest = all.filter(p => !ids.has(p.id));
  return [
    mine.length ? { title: 'Add from this chat\'s newest pictures:', pictures: mine } : null,
    rest.length ? { title: every ? (mine.length ? 'Or from older pictures and other chats:' : 'Add from the newest pictures of every chat:') : (mine.length ? 'Or from this project\'s other chats:' : 'Add from this project\'s newest pictures:'), pictures: rest } : null,
  ].filter(Boolean);
}

/**
 * G3: a cast from a list, one character a line: "Name: what they look like" (or "Name - ..."). A name already kept is
 * left as it is; the rest are saved one by one, and what was made is said.
 */
function parseCast(text) {
  return String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const m = /^([^:]{1,40}?)\s*(?::|\s[-\u2013\u2014]\s)\s*(.*)$/.exec(l);
    return m ? { name: m[1].trim(), words: m[2].trim().slice(0, 600) } : { name: l.slice(0, 40).trim(), words: '' };
  });
}

/** The words above "Make a project for these characters": a chat in no project, or in one kept at the top of the workspace. */
function noFolderWords(top, name) {
  return top
    ? `${name} is kept at the top of the workspace, so it has no folder of its own for characters and locations. Make a project for these characters: it gets its own folder, and this chat moves into it.`
    : 'Characters and locations are kept in a project, and this chat is in none. Make a project for these characters, or put this chat in one you have.';
}

/**
 * The values the Character sets editor is drawn with when it is drawn again over itself (a sheet's views coming in
 * every 10 s, Add, the every-project tick): a name, words, leave-out words or Reference tick the person changed and has
 * not saved (it differs from the card the editor was last drawn from, `drawn`) stays as they left it; the rest come from
 * the card as it is now, so new views still come in. `typed` is null when the editor showed another card, or none.
 */
function keepTyped(drawn, typed, card) {
  const files = (card.pictures ?? []).map(p => String(p).split('/').pop());
  if (!drawn || !typed) return { name: card.name ?? '', words: card.words ?? '', avoid: card.avoid ?? '', refs: files.filter(f => (card.refs ?? []).includes(f)) };
  const pick = k => (typeof typed[k] === 'string' && typed[k] !== (drawn[k] ?? '') ? typed[k] : card[k] ?? '');
  const ticks = typed.ticks ?? {};
  const refs = files.filter(f => (f in ticks && ticks[f] !== (drawn.refs ?? []).includes(f) ? ticks[f] : (card.refs ?? []).includes(f)));
  return { name: pick('name'), words: pick('words'), avoid: pick('avoid'), refs };
}

/**
 * A sheet's views in the queue `q` (its /api/queue answer, null when it could not be read): those of card `c` in
 * `project` added since `since`, and those still waiting or drawing. Null when the queue was not read, so the watcher
 * asks again instead of saying the views are drawn (pictures audit PC-09).
 */
function sheetLeft(q, project, c, since) {
  if (!q || !Array.isArray(q.items)) return null;
  const mine = q.items.filter(i => i.project === project && i.card?.kind === c.kind && i.card?.name === c.name && i.added >= since);
  return { mine, left: mine.filter(i => i.state === 'waiting' || i.state === 'running') };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { addRows, parseCast, noFolderWords, keepTyped, sheetLeft });
