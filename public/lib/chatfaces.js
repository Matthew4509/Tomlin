// @ts-check
// The faces in the chat pane and beside the pictures pane's heading (faces.js): the open chat's person.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The chat pane: the photo left of the model list is the open chat's person; the chat lines show both faces. `page` is
 * the page's own names unless a test gives its own.
 * @param {any} [page]
 */
function drawChatFaces(page) {
  // The page's names (script-level in app.js and faces.js), read only when no `page` is given.
  const p = page ?? { $, app, chatWho, personOf, pictureOf };
  const who = p.chatWho();
  const person = p.personOf(who);
  const name = person?.name ?? 'This person';
  const face = p.app.faceOf(who);
  // No photo: their drawn look (Edit staff: the pencil on their picture), when they have one.
  const drawn = face ? null : p.pictureOf(who);
  const avatar = p.$('#chat-avatar');
  const img = /** @type {HTMLImageElement} */ (p.$('.avatar-img', avatar));
  avatar.classList.toggle('has-photo', !!(face || drawn));
  img.hidden = !(face || drawn);
  if (face) {
    img.src = face.url;
    avatar.title = `${name}'s profile photo: ${face.prompt}. To change it, open a picture and press "Set as profile photo".`;
    avatar.setAttribute('aria-label', `${name}'s profile photo`);
  } else if (drawn) {
    img.src = drawn;
    avatar.title = `${name}'s look, from Staff: Edit Staff, Look. A profile photo takes its place once set: open a picture and press "Set as profile photo".`;
    avatar.setAttribute('aria-label', `${name}'s look`);
  } else {
    img.removeAttribute('src');
    avatar.title = `${name} has no profile photo yet. Open a picture and press "Set as profile photo".`;
    avatar.setAttribute('aria-label', `${name}: no profile photo yet`);
  }
  // An artist's chat is the pictures pane: the same face beside its heading, so it is plain who the chat is with.
  const imgAvatar = p.$('#image-avatar');
  if (imgAvatar) {
    const shown = person?.kind === 'image' ? face?.url ?? drawn : null;
    imgAvatar.hidden = !shown;
    if (shown) /** @type {HTMLImageElement} */ (p.$('.avatar-img', imgAvatar)).src = shown;
    imgAvatar.title = shown ? `${name}${face ? "'s profile photo" : "'s look"}` : '';
  }
  p.$('#avatar-line').hidden = !face;
  p.$('#avatar-line-name').textContent = `${name}'s profile photo is set.`;
  const log = p.$('#chat-log');
  const me = p.app.faceOf('me');
  log.classList.toggle('face-them', !!(face || drawn));
  log.classList.toggle('face-me', !!me);
  if (face || drawn) log.style.setProperty('--face-them', `url("${face?.url ?? drawn}")`);
  else log.style.removeProperty('--face-them');
  if (me) log.style.setProperty('--face-me', `url("${me.url}")`);
  else log.style.removeProperty('--face-me');
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { drawChatFaces });
