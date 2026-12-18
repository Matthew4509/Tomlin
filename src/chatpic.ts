// Pictures asked for in a chat: which messages ask for one (the app then queues it for the artist in the person's own
// words, or says which artist draws), and the prompt line cleaned from a model's answer. The plain functions are tested
// in test/chatpic.test.ts.

export interface PictureAsk {
  /** self: "send me a selfie" (a picture of the one asked); thing: anything else. */
  kind: 'self' | 'thing';
  /** What was asked for, without the asking words. */
  subject: string;
}

const SELF = /\b(?:selfies?|(?:a\s+)?(?:pic|picture|photo|pict|snap)\s+of\s+(?:you|yourself)|see\s+(?:you|what\s+you\s+look\s+like)|show\s+(?:me\s+)?(?:you|yourself)|what\s+you\s+look\s+like)\b/i;
const MAKE = /^\s*(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:(?:make|draw|create|generate|paint|render|show|send|give|take|snap)(?:\s+(?:me|us))?|i\s+(?:want|need|would\s+like)|let\s+me\s+see)\s+(?:an?\s+|the\s+|some\s+|one\s+)?(?:(?:new|quick|little|nice|good|cute)\s+)?(?:(?:cartoon|anime|comic|manga|chibi)\s+)?(?:profile\s+)?(?:image|picture|pic|photo|photograph|illustration|drawing|artwork|selfie|snap|avatar|headshot|cartoon|portrait)s?\b/i;
const OF = /^\s*(?:of|showing|with|for)\s+/i;
/** "draw me a red fox", "can you paint a lighthouse": a drawing verb straight onto the thing, with no picture word. */
const DRAW = /^\s*(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:draw|paint|sketch|illustrate)(?:\s+(?:me|us))?\s+(?:an?|the|some|two|three|\d+)\s+/i;
/** The other meanings of draw ("draw up a plan", "draw a conclusion") and drawing in code ("draw a circle on the canvas"). */
const NOT_A_PICTURE = /^(?:up|out|on|in|from|back|near|close|attention|breath|conclusions?|lines?|comparisons?|parallels?|distinctions?|blanks?|cards?|lots|straws?|plans?|contracts?|budgets?|lists?)\b|\b(?:canvas|svg|css|html|code|python|javascript|typescript|js|function|chart|graph|plot|table|matplotlib|turtle|ascii|opengl|pygame|unity|script|program|in\s+(?:c|c#|c\+\+|java|rust|go))\b/i;

/**
 * Whether a chat message asks for a picture. Needs a clear request: "can you draw a lighthouse", "send me a selfie",
 * "show me a picture of your kitchen", "/image ..." is handled elsewhere. Plain talk about pictures does not count.
 */
export function pictureAsk(message: string): PictureAsk | null {
  const text = message.trim();
  if (!text || text.length > 600) return null;
  const make = MAKE.exec(text);
  if (!make) {
    // No picture word: "draw me a red fox" still asks for one, when what follows is a thing to draw.
    const draw = DRAW.exec(text);
    const thing = draw ? text.slice(draw[0].length).trim() : '';
    if (draw && thing && !NOT_A_PICTURE.test(thing) && !SELF.test(text)) return { kind: 'thing', subject: `${draw[0].trim().split(/\s+/).pop()} ${thing}`.replace(/[?!.\s]+$/, '') };
  }
  if (!make && !/^\s*(?:please\s+)?(?:send|show)\s+(?:me\s+)?(?:a\s+)?selfie\b/i.test(text)) return null;
  const rest = make ? text.slice(make[0].length).replace(OF, '').trim() : '';
  if (SELF.test(text)) return { kind: 'self', subject: rest };
  if (!rest) return null;
  return { kind: 'thing', subject: rest.replace(/[?!.\s]+$/, '') };
}

/** The kind of picture named in the ask ("cartoon", "profile picture", "photo"); a plain "image" or "picture" names none. */
const KIND = /(?:(?:cartoon|anime|comic|manga|chibi)\s+)?(?:profile\s+)?(?:image|picture|pic|photo|photograph|illustration|drawing|artwork|selfie|snap|avatar|headshot|cartoon|portrait)s?$/i;

/**
 * What to draw for a clear ask of a thing, in the person's own words with the asking taken off: "draw me a cartoon of a
 * dog" is "cartoon of a dog", "make an image of a red bicycle" is "a red bicycle". Empty for a selfie or no ask.
 */
export function askedPrompt(message: string): string {
  const ask = pictureAsk(message);
  if (!ask || ask.kind !== 'thing' || !ask.subject) return '';
  const text = message.trim();
  const make = MAKE.exec(text)?.[0] ?? '';
  const kind = KIND.exec(make)?.[0] ?? '';
  // The joining word as asked: "an avatar for my shop", "a drawing showing two cats".
  const join = OF.exec(text.slice(make.length))?.[0].trim().toLowerCase() || 'of';
  const named = kind && !/^(?:image|picture|pic|snap)s?$/i.test(kind) ? `${kind.toLowerCase()} ${join} ` : '';
  return `${named}${ask.subject}`.slice(0, 600);
}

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
