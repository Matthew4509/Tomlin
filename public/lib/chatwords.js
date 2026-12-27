// @ts-check
// Small answers about one chat for All chats (chats.js): whether it is in the Role pick, and its tile's small line.
// Also how an answer's own "[Done in this answer: …]" line is shown (app.js formatted).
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

/**
 * An answer's words as shown: a "[Done in this answer: …]" line is never TOMLIN's in an answer (TOMLIN's record of what
 * was done goes only to the model), so one the model wrote itself is shown as its own words, never as done: while it is
 * written, and in chats kept before the server marked it (src/memory.ts markModelTraces says the same words).
 */
function modelTraceMarked(text) {
  const t = String(text ?? '');
  if (!/Done in this answer\s*[:：]/i.test(t)) return t;
  return outsideFences(t, part => part.replace(/(?:[\[［]|^([ \t>-]*))[ \t]*(?:\*\*|__)?[ \t]*Done in this answer\s*[:：]\s*(?:\*\*|__)?\s*([^\]］\n]*)[\]］]?/gim, (_m, lead, said) => `${lead ?? ''}(The model wrote this itself, so it is not TOMLIN's record and may not have been done: ${String(said).trim().replace(/[*_]+$/, '').trim() || 'nothing named'})`));
}

/** `text` with `fn` applied outside its fenced code blocks only (src/memory.ts outsideFences says the same). */
function outsideFences(text, fn) {
  if (!/```|~~~/.test(text)) return fn(text);
  const out = [];
  let buf = [];
  let fence = '';
  const flush = () => {
    if (buf.length) out.push(fn(buf.join('\n')));
    buf = [];
  };
  for (const line of text.split('\n')) {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = '';
      continue;
    }
    if (m) {
      flush();
      out.push(line);
      fence = m[1];
      continue;
    }
    buf.push(line);
  }
  flush();
  return out.join('\n');
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { roleMatches, chatMini, modelTraceMarked });
