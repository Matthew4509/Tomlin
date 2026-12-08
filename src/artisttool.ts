// ask_artist: a chat hire (the coder, the project manager) asks the artist for a picture, through the queue, and may
// name a picture of the project to write over (Redo's way: src/queue.ts replaceOf). Offered with the file tools, and
// asked like a save, since it can write over a file. The plain parts are here, tested in test/asktheartist.test.ts;
// the queueing is src/server/queue.ts askArtist.
import type { ToolDef } from './webtools.ts';

export const ASK_ARTIST: ToolDef = {
  type: 'function',
  function: {
    name: 'ask_artist',
    description: 'Ask the artist to draw a picture for this project. It goes in the queue and is drawn on the artist\'s PC; you do not wait for it. Give `replace` to put the new picture over an existing picture file of the project, so the pages that show it get the new one. Never write picture files yourself.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'What to draw, in plain words: the subject, the style and the colours, as one picture.' },
        replace: { type: 'string', description: 'Optional: the picture file to replace, as the page refers to it, for example specialists/images/2026-12-08-2223 header.png.' },
      },
      required: ['prompt'],
    },
  },
};

/** Added to the system turn when ask_artist is offered. */
export const ARTIST_LINE = 'For a new or changed picture, call ask_artist with what to draw (and `replace` with the picture file the page uses, to change that picture). The artist draws it through the queue; say that it is queued and that the page shows the new picture once it is drawn. Never save a picture file yourself.';

/** "%20" in a page's src as a space; a broken one as it is. */
const unescaped = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

/** The model's arguments, cleaned: the prompt, and the file to replace as a path from the chat's folder; or why not. */
export function artistArgs(args: string): { prompt: string; replace: string } | { error: string } {
  let a: { prompt?: unknown; replace?: unknown };
  try {
    a = JSON.parse(args || '{}') as typeof a;
  } catch {
    return { error: 'The call was not readable: give `prompt` (and `replace` if a picture is to be changed).' };
  }
  const prompt = typeof a?.prompt === 'string' ? a.prompt.replace(/\s+/g, ' ').trim() : '';
  if (!prompt) return { error: 'Say what to draw in `prompt`.' };
  // As a page names it: "../specialists/images/x.png" from an article is the project's specialists/images/x.png.
  let replace = typeof a.replace === 'string' ? unescaped(a.replace.trim()).replace(/\\/g, '/') : '';
  while (/^\.{1,2}\//.test(replace)) replace = replace.replace(/^\.{1,2}\//, '');
  return { prompt: prompt.slice(0, 1500), replace };
}

/** The line shown while it runs. */
export const artistCallWords = (args: string): string => {
  const a = artistArgs(args);
  return 'error' in a ? 'Asking the artist…' : a.replace ? `Asking the artist to redraw ${a.replace.split('/').at(-1)}…` : 'Asking the artist for a picture…';
};
