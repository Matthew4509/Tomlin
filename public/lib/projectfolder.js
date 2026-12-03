// @ts-check
// The folder a new project gets from its typed name, as the server makes it (homeview.js shows it as it is typed).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The name a project gets when none is typed: "Project " and the date and time now, as its folder is then named. */
function folderNow() {
  const n = new Date();
  const p = x => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}-${p(n.getHours())}${p(n.getMinutes())}`;
}

/**
 * The folder a typed name gives the project, as the server makes it (src/jobs.ts projectFolderFrom, folders.ts
 * firstWords): its plain words, at most 40 characters; none: the date and time. One already there gets " 2" and so on.
 */
function folderFromName(name) {
  const words = name.replace(/[^\p{L}\p{N}\s-]+/gu, ' ').replace(/\s+/g, ' ').trim().split(' ');
  let out = '';
  for (const w of words) {
    if ((out ? `${out} ${w}` : w).length > 40) break;
    out = out ? `${out} ${w}` : w;
  }
  out = (out || words[0]?.slice(0, 40) || '').replace(/[-\s]+$/, '');
  return /[\p{L}\p{N}]/u.test(out) && !/^(jobs|chats|notes|node_modules|con|prn|aux|nul|com\d|lpt\d)$/i.test(out) ? out : folderNow();
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { folderNow, folderFromName });
