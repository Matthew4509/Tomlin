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

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { addRows, parseCast, noFolderWords });
