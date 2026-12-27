// Pictures asked for in a chat: which messages ask for one (the app then queues it for the artist in the person's own
// words, or says which artist draws), and the prompt line cleaned from a model's answer. The plain functions are tested
// in test/chatpic.test.ts.
// The test itself is the page's too (public/lib/pictureask.js), so the two can never differ again.
import '../public/lib/pictureask.js';

export interface PictureAsk {
  /** self: "send me a selfie" (a picture of the one asked); thing: anything else. */
  kind: 'self' | 'thing';
  /** What was asked for, without the asking words. */
  subject: string;
}

const shared = globalThis as unknown as { pictureAsk: (message: string) => PictureAsk | null; askedPrompt: (message: string) => string };

/**
 * Whether a chat message asks for a picture. Needs a clear request: "can you draw a lighthouse", "send me a selfie",
 * "show me a picture of your kitchen", "/image ..." is handled elsewhere. Plain talk about pictures does not count.
 */
export const pictureAsk = (message: string): PictureAsk | null => shared.pictureAsk(message);

/**
 * What to draw for a clear ask of a thing, in the person's own words with the asking taken off: "draw me a cartoon of a
 * dog" is "cartoon of a dog", "make an image of a red bicycle" is "a red bicycle". Empty for a selfie or no ask.
 */
export const askedPrompt = (message: string): string => shared.askedPrompt(message);

/** Said to the person (by the app, no model) once their picture is in the queue. */
export function queuedPictureWords(who: string, prompt: string, kept: 'project' | 'gallery'): string {
  const where = kept === 'project' ? 'It goes into the project\'s specialists\\images folder too.' : 'It is kept in the gallery too.';
  return `${who} is drawing "${prompt}": it is in the queue, and shows in this chat once drawn (a few minutes when the PC is free). ${where} This chat's pictures are listed under Tools, Pictures, on the right.`;
}

/** The model's answer as one clean prompt line; empty when it wrote nothing usable. */
export function cleanPrompt(raw: string): string {
  const line = raw.split('\n').map(s => s.trim()).find(Boolean) ?? '';
  const s = line.replace(/^(?:(?:image|picture|photo)\s+)?(?:prompt|picture|image)\s*:\s*/i, '').replace(/^["'“*_\s]+|["'”*_\s]+$/g, '').replace(/[<>{}*_`#]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.split(' ').slice(0, 60).join(' ');
}
