// @ts-check
// Small answers about one chat for All chats (chats.js): whether it is in the Role pick, and its tile's small line.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** Whether chat `c` is in the Role pick `pick` ('*', 'kind:image', 'role:writer'). */
function roleMatches(c, pick) {
  if (pick === '*') return true;
  return pick.startsWith('kind:') ? c.roleKind === pick.slice(5) : c.roleId === pick.slice(5);
}

/** A chat tile's small line: its first message; an artist's chat with pictures and no message says how many it has. */
function chatMini(c) {
  if (c.preview) return c.preview;
  const n = c.pictures ?? 0;
  return n ? `${n} picture${n === 1 ? '' : 's'}, no message` : 'No message yet';
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { roleMatches, chatMini });
