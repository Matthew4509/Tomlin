// @ts-check
// Which chat messages ask for a picture ("can you draw a lighthouse", "send me a selfie"), and what to draw for one, in
// the person's own words with the asking taken off. One test for both sides: the chat page sends such a message with
// no model loaded, and the server (src/chatpic.ts) queues it for the artist. Before, the page had its own looser test,
// which cleared ordinary messages ("draw a conclusion from these figures") and never sent them (outside audit C04).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * @typedef {{ kind: 'self' | 'thing', subject: string }} PictureAsk
 * kind: self for "send me a selfie" (a picture of the one asked), thing for anything else; subject: what was asked
 * for, without the asking words.
 */

// In a block of their own, so only pictureAsk and askedPrompt are names the page's other scripts see.
const { pictureAsk, askedPrompt } = (() => {
  const SELF = /\b(?:selfies?|(?:a\s+)?(?:pic|picture|photo|pict|snap)\s+of\s+(?:you|yourself)|see\s+(?:you|what\s+you\s+look\s+like)|show\s+(?:me\s+)?(?:you|yourself)|what\s+you\s+look\s+like)\b/i;
  const MAKE = /^\s*(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:(?:make|draw|create|generate|paint|render|show|send|give|take|snap)(?:\s+(?:me|us))?|i\s+(?:want|need|would\s+like)|let\s+me\s+see)\s+(?:an?\s+|the\s+|some\s+|one\s+)?(?:(?:new|quick|little|nice|good|cute)\s+)?(?:(?:cartoon|anime|comic|manga|chibi)\s+)?(?:profile\s+)?(?:image|picture|pic|photo|photograph|illustration|drawing|artwork|selfie|snap|avatar|headshot|cartoon|portrait)s?\b/i;
  const OF = /^\s*(?:of|showing|with|for)\s+/i;
  /** The verbs that make a new picture ("show", "send" and "give" can be about one already there). */
  const MAKING = /^\s*(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:make|draw|create|generate|paint|render)\b/i;
  /** "draw me a red fox", "can you paint a lighthouse": a drawing verb straight onto the thing, with no picture word. */
  const DRAW = /^\s*(?:please\s+)?(?:(?:can|could|will|would)\s+you\s+)?(?:please\s+)?(?:draw|paint|sketch|illustrate)(?:\s+(?:me|us))?\s+(?:an?|the|some|two|three|\d+)\s+/i;
  /** The other meanings of draw ("draw up a plan", "draw a conclusion") and drawing in code ("draw a circle on the canvas"). */
  const NOT_A_PICTURE = /^(?:up|out|on|in|from|back|near|close|attention|breath|conclusions?|lines?|comparisons?|parallels?|distinctions?|blanks?|cards?|lots|straws?|plans?|contracts?|budgets?|lists?)\b|\b(?:canvas|svg|css|html|code|python|javascript|typescript|js|function|chart|graph|plot|table|matplotlib|turtle|ascii|opengl|pygame|unity|script|program|in\s+(?:c|c#|c\+\+|java|rust|go))\b/i;

  /**
   * Whether a chat message asks for a picture. Needs a clear request: "can you draw a lighthouse", "send me a selfie",
   * "show me a picture of your kitchen", "/image ..." is handled elsewhere. Plain talk about pictures does not count.
   * @param {string} message
   * @returns {PictureAsk | null}
   */
  function pictureAsk(message) {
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
    const after = make ? text.slice(make[0].length) : '';
    const rest = after.replace(OF, '').trim();
    if (SELF.test(text)) return { kind: 'self', subject: rest };
    if (!rest) return null;
    // "the <picture>" is one already there ("show me the image dimensions", "send the photo of the receipt to Bob",
    // "make the image for the header bigger"), unless a making verb is followed by "of" or "showing": "make me the
    // picture of a lighthouse", "draw the picture of my cat".
    if (make && /\bthe\s/i.test(make[0]) && !(MAKING.test(make[0]) && /^\s*(?:of|showing)\s+/i.test(after))) return null;
    return { kind: 'thing', subject: rest.replace(/[?!.\s]+$/, '') };
  }

  /** The kind of picture named in the ask ("cartoon", "profile picture", "photo"); a plain "image" or "picture" names none. */
  const KIND = /(?:(?:cartoon|anime|comic|manga|chibi)\s+)?(?:profile\s+)?(?:image|picture|pic|photo|photograph|illustration|drawing|artwork|selfie|snap|avatar|headshot|cartoon|portrait)s?$/i;

  /**
   * What to draw for a clear ask of a thing, in the person's own words with the asking taken off: "draw me a cartoon of a
   * dog" is "cartoon of a dog", "make an image of a red bicycle" is "a red bicycle". Empty for a selfie or no ask.
   * @param {string} message
   * @returns {string}
   */
  function askedPrompt(message) {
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

  return { pictureAsk, askedPrompt };
})();

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { pictureAsk, askedPrompt });
