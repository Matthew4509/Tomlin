// @ts-check
// Put back's words under What changed (chatview.js) and on a project's Recent changes (projectpage.js).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** Recent changes shows this many save points, and as many again each time "Show earlier ones" is pressed. */
const POINTS_STEP = 10;

/** Said on a project's page while its save points are off. */
const POINTS_OFF_WORDS = 'Save points are off: your files are saved as always, but no save point is made after an answer, so its changes cannot be seen or put back here. The save points below stay.';

/**
 * A Put back button's words for a save point's files: its text and title, and the question asked first when pressing
 * it takes files away ('' when it takes none away: a file that was new in the save point is removed by putting back).
 * @param {{ path: string, kind: 'new' | 'gone' | 'changed' | 'left' }[]} files the files the save point changed
 * @param {boolean} answer an answer's save point (false: a put back's own)
 * @param {string} [path] one file; none: all of them
 * @returns {{ text: string, title: string, ask: string, yes: string }}
 */
function putBackWords(files, answer, path = '') {
  const that = answer ? 'this answer' : 'this save point';
  const mine = path ? files.filter(f => f.path === path) : files;
  const news = mine.filter(f => f.kind === 'new').map(f => f.path);
  const one = news.length === 1;
  const list = `${news.slice(0, 3).join(', ')}${news.length > 3 ? ` and ${news.length - 3} more` : ''}`;
  const away = news.length ? ` ${news.length === mine.length ? (one ? 'It was' : 'They were') : `${news.length} ${one ? 'was' : 'were'}`} new in ${that}, so putting back takes ${one ? 'it' : 'them'} away.` : '';
  return {
    text: path ? 'Put back this file' : files.length === 1 ? 'Put back' : 'Put back all',
    title: `${path ? `Puts ${path} back as it was before ${that}` : `Puts every file ${that} changed back as it was before it`} (it can be undone).${away}`,
    ask: news.length ? `Putting back takes away ${one ? list : `${news.length} files`} from the folder: ${one ? 'it was' : `they were`} new in ${that}${one ? '' : ` (${list})`}. It can be undone: putting back makes a save point too.` : '',
    yes: one ? 'Take it away' : 'Take them away',
  };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { POINTS_STEP, POINTS_OFF_WORDS, putBackWords });
