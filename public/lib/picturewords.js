// @ts-check
// Words and small answers about pictures: where a picture in progress shows (images.js), the line for styles with
// no sample (stylepick.js), and what a list put in the queue says (queue.js).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * Whether the picture being drawn shows as "Picture in progress" in the chat open now: in the chat it was asked from,
 * else (a queued one, asked from no chat) in its own artist's chats, never in another artist's. This PC's own pictures
 * pane (no chat open) and a picture drawn for a linked PC show it everywhere. The top bar's chip shows it either way.
 */
function progressHere(j, chatId, who) {
  if (!chatId || j.forPc) return true;
  if (j.chat) return j.chat === chatId;
  return !!j.as && who === `staff:${j.as}`;
}

/**
 * The one line above the tiles for the styles with no sample at all for this model: '' when every style has one (its
 * own or another model's). `data`: what GET /api/stylesamples gave.
 */
function missingLine(data, model, modelName) {
  const styles = (data?.styles ?? []).filter(s => s.mode !== 'auto');
  const own = model ? data?.samples?.[model] ?? {} : {};
  const any = id => !!own[id] || Object.values(data?.samples ?? {}).some(x => x?.[id]);
  const none = styles.filter(s => !any(s.id));
  if (!none.length) return '';
  const name = modelName || 'this model';
  return none.length === styles.length ? `No style samples yet for ${name}: the tiles show a ? until Make the style samples draws them.` : `No sample yet for ${name} in ${none.map(s => s.name).join(', ')} (the tiles with a ?).`;
}

/** What a list put in the queue says: how many, for what, and where they come in. */
function listAdded(n, forWhat, inChat) {
  return `${n} picture${n === 1 ? '' : 's'} added to the queue ${forWhat}.${inChat ? ` ${n === 1 ? 'It comes' : 'They come'} into this chat as ${n === 1 ? 'it is' : 'they are'} drawn;` : ''} Home says when ${n === 1 ? 'it is' : 'they are'} back.`;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { progressHere, missingLine, listAdded });
