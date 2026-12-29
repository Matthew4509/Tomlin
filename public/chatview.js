// @ts-check
// The open chat: "This chat is getting large", showing a chat and following its answer, the draft, sending (and
// Connect then send), Help and the chat's profile photo. Moved out of app.js, whose helpers it uses; loaded right after it.
'use strict';

// ---- Following the answer: kept at the newest only while the person is there; scrolled up, it stays put ----
// While an answer is written the log follows it only when it was at the bottom. Scrolled up to read, it stays where it
// is and the down arrow shows; one press jumps back to the newest and follows again.
let chatStuck = true;
const chatJump = $('#chat-jump');
const chatNearEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
log.addEventListener('scroll', () => {
  chatStuck = chatNearEnd();
  chatJump.hidden = chatStuck;
}, { passive: true });
/** To the newest, and following again (Send, a chat opened, the arrow). */
app.chatToEnd = () => {
  log.scrollTop = log.scrollHeight;
  chatStuck = true;
  chatJump.hidden = true;
};
chatJump.addEventListener('click', () => app.chatToEnd());

// ---- "This chat is getting large" (PLAN F10 G1): a handoff into a new chat, or Ignore (asked again at 90%) ----
const large = $('#chat-large');
function drawLarge(l) {
  large.hidden = !l;
  if (!l) return;
  const write = el('button', { class: 'btn primary', type: 'button', text: 'Write a handoff and start fresh' });
  const ignore = el('button', { class: 'btn quiet', type: 'button', text: 'Ignore' });
  write.addEventListener('click', writeHandoff);
  ignore.addEventListener('click', () => {
    large.hidden = true;
    // Refused: the bar comes back with why (it would only be asked again at 90%).
    api('/api/chat/large', chatNamed()).catch(error => {
      large.hidden = false;
      app.chatNote(`Ignore was not kept: ${error.message}`);
    });
  });
  large.replaceChildren(
    el('p', { text: l.fill > 100
      ? `This chat is getting large: it now needs ${l.fill}% of what the model can read, so the oldest messages are only summarised. A handoff carries the work into a new chat that starts clear.`
      : `This chat is getting large: it fills about ${l.fill}% of what the model can read. Past 100% the oldest messages are only summarised. A handoff carries the work into a new chat that starts clear.` }),
    el('div', { class: 'team-actions' }, write, ignore));
}

/** The handoff written into a new chat that carries on from this one (the bar's button, and Memory's in a layered chat). */
function writeHandoff() {
  if (streamingHere()) return app.chatNote(busyNote('try again'));
  large.hidden = true;
  log.querySelector('.empty')?.remove();
  const out = el('div', { class: 'msg assistant', role: 'article', 'aria-label': (app.chatPerson && app.chatPerson.who === app.chatWho?.() && String(app.chatPerson.name ?? '').trim()) || 'TOMLIN' }, typingNote('Writing the handoff'));
  log.append(out);
  log.scrollTop = log.scrollHeight;
  talk('/api/chat/handoff', chatNamed(), out, '');
}
app.writeHandoff = writeHandoff;

/** A chat's lines on screen, and who and what it is (chats.js draws the title and the left panel). */
/**
 * A question in the chat's own box (#chat-ask: "Load X and send?", "busy: add to the queue?") belongs to the chat it was
 * asked in: opening another chat calls it off, so its answer can never send into the chat now on screen.
 */
const chatKey = () => `${app.chatId ?? ''}|${app.chatWho?.() ?? ''}`;
app.chatKey = chatKey;
app.askFor = (box, cancel) => {
  // Any box keeps how to call its question off (a window that closes calls it off); only the chat's belongs to one chat.
  box.cancelAsk = cancel;
  if (box.id === 'chat-ask') box.askKey = chatKey();
};
function dropOtherAsk() {
  const box = /** @type {HTMLElement & { cancelAsk?: (() => void) | null, askKey?: string }} */ ($('#chat-ask'));
  if (box && !box.hidden && box.cancelAsk && box.askKey !== chatKey()) {
    const cancel = box.cancelAsk;
    box.cancelAsk = null;
    cancel();
  }
}
function showChat(r) {
  // The other chats' box words kept over the app lock: taken once the app is open and a chat is shown, never on the
  // locked page (it is started again when the PIN is typed, and would lose them).
  if (!keptTaken && !app.lockShown) {
    keptTaken = true;
    takeKeptDrafts(r.chat?.id ?? '');
  }
  // The chat being left: app.onChat (below) makes the new one the chat on screen.
  const was = chatKey();
  drawChat(r.lines, r.chat);
  setThink(!!r.chat?.think);
  setWeb(!!r.chat?.web);
  setMax(!!r.chat?.max);
  // Where this chat's last answer ran, for the chat head ("Rowan · Coder · on laptop 9B").
  // A helper's line (it worked on alone) ran on its own PC: not where this chat's answers run.
  app.lastRan = [...r.lines].reverse().find(l => l.ran && !l.picture && !l.helper)?.ran ?? '';
  app.onChat?.(r.chat ?? null);
  // No chat on screen now (the open one was deleted): what is in the box stays there, and is not kept for a chat that is
  // gone. The next chat opened shows it with a note that it came from the deleted chat, before that chat's own words:
  // only while the box still holds those words as they were (sent, or changed for a new chat, they are not the deleted
  // chat's any more), and only the first chat opened after it.
  if (!r.chat) {
    if (was.split('|')[0] && (input.value.trim() || pendingPic)) fromDeleted = { text: input.value, pic: pendingPic };
  } else if (chatKey() !== was) {
    const left = fromDeleted && input.value === fromDeleted.text && pendingPic === fromDeleted.pic ? fromDeleted : null;
    fromDeleted = null;
    if (left) {
      input.value = '';
      pendingPic = null;
    }
    swapDraft(was, chatKey());
    if (left) {
      input.value = withMessage(left.text.trim() ? left.text : '', input.value);
      if (left.pic && !pendingPic) pendingPic = left.pic;
      drawPic();
      app.chatNote('The words in the box were typed in a chat that was deleted: they are not sent until you press Send.');
    }
  }
  syncSend();
  restoreDraft(r.chat?.id ?? '');
  if (r.chat?.live) followAnswer(r.chat.id);
  dropOtherAsk();
  drainQueue();
}

/**
 * An answer still being written in this chat, asked before a reload (or from another window): it carries on in the
 * server, and this page follows it from where it is now, as if it had asked. Stop works on it as on any answer.
 */
function followAnswer(chatId) {
  // A new chat's answer streams under "new:<who>" until its id comes ('chat' event): it is this window's own, followed already.
  if (!chatId || streamOf(chatId)) return;
  const out = el('div', { class: 'msg assistant', role: 'article', 'aria-label': (app.chatPerson && app.chatPerson.who === app.chatWho?.() && String(app.chatPerson.name ?? '').trim()) || 'TOMLIN' }, typingNote());
  log.querySelector('.empty')?.remove();
  log.append(out);
  log.scrollTop = log.scrollHeight;
  talk('/api/chat/follow', { chatId }, out, '');
}

/** Chats whose helper line came while an answer was being written in them: read again once that answer ends. */
const helperLater = new Set();
/**
 * A helper that went on alone has its line in chat `id` now (chathelpers.js): the chat is read again to show it
 * (`reload`; never over an answer being written, which would lose it), then the lead answers again with what the
 * helpers found: the follow-up message is sent now, or waits in the queue behind the answer being written, never two at
 * once. The server gives that follow-up once, so a second page open on the chat sends nothing, and only for a line
 * that came while the person was in the chat: a chat opened later sends nothing (its line waits in Urgent).
 */
async function helperCatchUp(id, reload) {
  if (!id || id !== (app.chatId ?? '')) return;
  if (streams.has(hereKey())) return void helperLater.add(id);
  if (reload) {
    const r = await api(`/api/chat?id=${encodeURIComponent(id)}`).catch(() => null);
    if (!r || id !== (app.chatId ?? '')) return;
    if (streams.has(hereKey())) return void helperLater.add(id);
    showChat(r);
  }
  const f = await api('/api/chat/helpers/follow', { chatId: id }).catch(() => null);
  if (!f?.followUp || id !== (app.chatId ?? '')) return;
  if (streams.has(hereKey())) queueFollowUp(f.followUp);
  else send(f.followUp);
}
app.helperPosted = helperCatchUp;
/**
 * Reply and answer on Urgent (homeview.js): chat `id` is open now, and the lead answers again with every helper answer
 * still waiting there, however long ago it came (asked: true). Sent now, or queued behind the answer being written.
 */
async function helperReply(id) {
  if (!id || id !== (app.chatId ?? '')) return false;
  const f = await api('/api/chat/helpers/follow', { chatId: id, asked: true }).catch(() => null);
  if (!f?.followUp || id !== (app.chatId ?? '')) return false;
  if (streams.has(hereKey())) queueFollowUp(f.followUp);
  else send(f.followUp);
  return true;
}
app.helperReply = helperReply;

// The app lock starts the page again so no chat stays on screen: a message being typed is kept in this tab and put
// back in its own chat's box once the app is open again. So are the words in the boxes of the chats not on screen
// (boxDrafts, below); a picture waiting in a box is not kept: the page starts again without it, as before.
const DRAFT_KEY = 'app-lock-draft';
const DRAFTS_KEY = 'app-lock-drafts';
app.keepDraft = () => {
  // Locked again before any chat was shown: the list kept from the last lock is taken first, so it is kept again with
  // these, not written over (cold audit of 9f9ea427).
  if (!keptTaken) {
    keptTaken = true;
    takeKeptDrafts('');
  }
  // A message held out of its box while a question about it is up ("busy: add to the queue?") is kept too, first in
  // its box's words (cold audit round 2).
  let text = input.value;
  const words = new Map([...boxDrafts].map(([key, d]) => [key, d.text]));
  for (const h of heldOut) {
    const key = boxNow(h.key);
    if (key === chatKey()) text = withMessage(h.message, text);
    else words.set(key, withMessage(h.message, words.get(key) ?? ''));
  }
  const others = [...words].filter(([, t]) => t.trim());
  try {
    if (text.trim()) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ chat: app.chatId ?? '', key: chatKey(), text }));
    // None: a list kept from an earlier lock must not come back.
    if (others.length) sessionStorage.setItem(DRAFTS_KEY, JSON.stringify(others));
    else sessionStorage.removeItem(DRAFTS_KEY);
  } catch {
    // Not kept: the browser refuses storage here.
  }
};
function restoreDraft(chatId) {
  // Not on the locked page: it starts again when the PIN is typed, and the draft must still be there then.
  if (app.lockShown) return;
  /** @type {{ chat: string, text: string } | null} */
  let d = null;
  try {
    d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null');
  } catch {
    return;
  }
  if (!d || d.chat !== chatId || input.value.trim()) return;
  input.value = d.text;
  try {
    sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Already gone.
  }
}

/**
 * The message box of each chat not on screen (its words and its picture), by chatKey. The box belongs to the chat it was
 * typed in: opening another chat puts that chat's own back, and a message that was not sent from a chat since left (its
 * model did not load, or loaded after the switch) goes back into its own chat's box, never into the one on screen
 * (outside audit C01, C02). Kept in this page only: a reload starts with empty boxes, as before.
 * @type {Map<string, { text: string, pic: { url: string, name: string, why: string } | null }>}
 */
const boxDrafts = new Map();
/** Messages held out of their box while a question about them is up, as { key, message } (talk, "busy: add to the queue?"). */
const heldOut = new Set();
/** New chats given their id, by the box they were typed in ('|who' to the id): that box is the chat's own from then on. */
const madeFrom = new Map();
/**
 * The box a message typed in box `key` is in now: a new chat's box ('|who') is the chat's own ('<id>|who') once the page
 * has moved to it by its id (app.onChat, after its first answer), or put it away under that id (third audit round 2).
 */
const boxNow = key => (id => (id && (app.chatId === id || boxDrafts.has(`${id}${key}`)) ? `${id}${key}` : key))(key.split('|')[0] ? '' : madeFrom.get(key));
/** Set once the kept drafts were taken (showChat); a deleted chat's box words (a copy, to know them by) wait to be shown in the next chat opened. */
let keptTaken = false;
/** @type {{ text: string, pic: { url: string, name: string, why: string } | null } | null} */
let fromDeleted = null;
/**
 * The other chats' box words kept over the app lock (app.keepDraft), back once the app is open again (showChat): never
 * read on the locked page, so none sits in memory there and the list is still there when the PIN opens the app.
 */
function takeKeptDrafts(shown) {
  try {
    const kept = JSON.parse(sessionStorage.getItem(DRAFTS_KEY) ?? 'null');
    if (Array.isArray(kept)) for (const [key, text] of kept) if (typeof key === 'string' && typeof text === 'string') boxDrafts.set(key, { text, pic: null });
    sessionStorage.removeItem(DRAFTS_KEY);
    // The open chat's own draft, when another chat is shown first: kept with the others for its chat, so a second lock
    // before it is opened does not write over it (it has one place in the tab; cold audit of 9f9ea427).
    const own = JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? 'null');
    if (own && typeof own.key === 'string' && typeof own.text === 'string' && own.chat !== shown && own.text.trim()) {
      const d = boxDrafts.get(own.key);
      boxDrafts.set(own.key, { text: d?.text.trim() ? `${own.text}\n${d.text}` : own.text, pic: d?.pic ?? null });
      sessionStorage.removeItem(DRAFT_KEY);
    }
  } catch {
    // None kept, or the browser refuses storage here.
  }
}
/** The box and its picture put away for chat `was` (nothing typed: nothing kept), and chat `now`'s own put back. */
function swapDraft(was, now) {
  if (input.value.trim() || pendingPic) boxDrafts.set(was, { text: input.value, pic: pendingPic });
  const d = boxDrafts.get(now);
  boxDrafts.delete(now);
  input.value = d?.text ?? '';
  pendingPic = d?.pic ?? null;
  drawPic();
}
/** A box's words with `message` put back before them. */
const withMessage = (message, had) => (!message ? had : had.trim() ? `${message}\n${had}` : message);
/**
 * Whether a box still starts with `message` (spaces before and after it do not count), as a line of its own: the
 * message carried on in the same line ("go" made "go home") is the person's change to it, not words typed after it.
 */
const messageAtStart = (box, message) => !!message.trim() && box.trimStart().startsWith(message.trim()) && /^[ \t]*(\n|$)/.test(box.trimStart().slice(message.trim().length));
/** Said when a message goes as first typed while its box holds the person's changes to it (they stay in the box). */
const sentAsTyped = (box, message) => void (box.trim() && !messageAtStart(box, message) && app.chatNote(`Your message is sent as you first typed it: "${message.length > 80 ? `${message.slice(0, 80)}…` : message}". Your changes stay in the box.`));
/** A box's words with `message` taken off their start (it was sent): anything typed after it stays; a box that no longer starts with it is left as it is. */
const withoutMessage = (box, message) => (!messageAtStart(box, message) ? box : (rest => (rest.trim() ? rest.replace(/^[ \t]*\n/, '') : ''))(box.trimStart().slice(message.trim().length)));
/**
 * A message that was not sent, back into the box of the chat it was typed in (`key`): the box on screen when that chat is
 * open, else kept for it, before anything typed there since. `text` '': only its picture goes back. `inBox`: the message
 * never left that box (a question about it was up), so a box with words in it is left as it is: they are the message, or
 * the person's own changes to it. A picture added to that box since is the one kept (it is the one on screen there): the
 * message's own is not, and that is said.
 * @param {string} key
 * @param {string} text
 * @param {{ url: string, name: string } | null} pic
 * @param {boolean} [inBox]
 */
function backInBox(key, text, pic, inBox = false) {
  const here = chatKey() === key;
  const d = here ? { text: input.value, pic: pendingPic } : boxDrafts.get(key);
  const words = inBox && d?.text.trim() ? d.text : withMessage(text, d?.text ?? '');
  const other = !!pic && !!d?.pic && d.pic.url !== pic.url;
  if (other) app.chatNote('The picture that went with your message was not put back: another picture waits in its box now. Add it again if it should go too.');
  const keepPic = d?.pic ?? (pic ? { url: pic.url, name: pic.name, why: '' } : null);
  if (!here) return void boxDrafts.set(key, { text: words, pic: keepPic });
  input.value = words;
  if (pic && !d?.pic) putPicBack(pic.url, pic.name);
}
/** Words for chat `key` that could not be sent there (Send to with another chat opened first): they wait in its box. */
app.keepForChat = (key, text) => backInBox(key, text, null);
/**
 * A message that waited in chat `key`'s box has gone another way (the backup window's Send to): it comes out of that
 * box, and words typed after it stay; a box that no longer starts with it is left as it is.
 */
app.tookFromBox = (typed, message) => {
  const key = boxNow(typed);
  if (chatKey() === key) return void (input.value = withoutMessage(input.value, message));
  const d = boxDrafts.get(key);
  if (!d) return;
  const text = withoutMessage(d.text, message);
  if (text.trim() || d.pic) boxDrafts.set(key, { ...d, text });
  else boxDrafts.delete(key);
};
// The first chat load: a refusal is said in the chat (not an empty page with no reason).
api('/api/chat').then(showChat).catch(error => app.chatNote(`The chat could not be read: ${error.message}`));

app.chatNote = text => {
  log.querySelector('.empty')?.remove();
  // Said again straight after (Send pressed again while the model loads, Reconnect while that PC is off): one line, counted.
  sayOnce(log, text, t => el('div', { class: 'msg system', text: t }));
  log.scrollTop = log.scrollHeight;
};

/**
 * The answers streaming into this window, one per chat: chat id -> { ac, out, inPlace } (its bubble; in place: a
 * Continue grows the answer it carries on). Another chat can be opened, and sent to, while one streams; coming back to
 * it shows it carrying on. Send and Stop are the open chat's own.
 */
const streams = new Map();
/** An answer's place in `streams`: its chat's id, or for a chat not made yet the person it is with (two of those are two chats). */
const streamKey = (id, who) => id || `new:${who ?? ''}`;
/** The answer streaming into a chat in this window: by its key, or a new chat's by the id the server gave it since. */
const streamOf = id => streamIn(streams, id);
const hereKey = () => streamKey(app.chatId ?? '', app.chatWho?.());
const streamingHere = () => streams.has(hereKey());
/**
 * Said when something is asked while this chat's answer is still on its way: what it is doing now (its model loading,
 * reading the message) when the answer has not started, else that it is still answering. `then`: what to do after.
 */
const busyNote = then => {
  const now = String(streams.get(hereKey())?.now ?? '').trim().replace(/[.…:]+$/, '');
  return now ? `${now}… Wait for the answer, or press Stop, then ${then}.` : `This chat is still answering: wait for it, or press Stop, then ${then}.`;
};
app.liveChat = id => streams.has(id);
/** Send and Stop for the chat on screen: Stop while its own answer streams, Send otherwise. */
function syncSend() {
  const busy = streams.has(hereKey());
  // Send stays pressable while it answers: a message then waits in the queue above the box (see below).
  sendBtn.disabled = false;
  sendBtn.title = busy ? 'This chat is answering: the message waits in the queue and is sent when the answer ends' : '';
  stopBtn.hidden = !busy;
  drawQueue();
}

// ---- Messages waiting while this chat answers (public/lib/sendqueue.js): one queue per chat, kept in this page only
// (not across a reload). Each is sent when the answer before it ends, one at a time, in order; a failed answer holds the
// rest until Resume. ----
/** chat key (its id, or `new:<who>` for a chat not made yet) -> its queue. */
const queues = new Map();
const queueBox = $('#chat-queue');
/** A speed test running for this chat's model blocks the chat (finder.js): messages wait too. */
const testBlocks = () => !!app.speedTestFor?.(String(app.chatWho?.() ?? ''))?.running;
const hereQueue = () => queues.get(hereKey());
/** The queue box above the message box: "Queued (2)", each message's first line with Edit, Send now and Cancel. */
function drawQueue() {
  const q = hereQueue();
  // The queued message whose Edit box is being typed in: the cursor goes back into it once it is drawn again.
  const typing = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.queuedEdit ?? '';
  queueBox.hidden = !q?.items.length;
  if (!q?.items.length) return queueBox.replaceChildren();
  const held = q.items[0].draft !== undefined;
  const why = q.paused ? q.why || 'The last answer failed.' : testBlocks() ? 'A speed test is running for this model: they are sent when it ends.' : held ? 'Held while you change a message: Save or Back sends it on.' : '';
  const head = el('div', { class: 'queue-head' }, el('strong', { text: `Queued (${q.items.length})` }), why ? el('span', { class: 'hint', text: why }) : null,
    q.paused ? el('button', { class: 'btn primary', type: 'button', text: 'Resume', onclick: () => { queueResume(q); drawQueue(); kickQueue(hereKey()); } }) : null);
  const rows = q.items.map(item => {
    const li = el('li', { 'data-queued': String(item.id) });
    const show = () => li.replaceChildren(
      el('span', { class: 'queue-text', text: queueLine(item), title: item.message }), item.picture ? el('span', { class: 'hint', text: ' (with a picture)' }) : '',
      el('button', { class: 'btn quiet', type: 'button', text: 'Edit', onclick: () => edit(true) }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Send now', title: 'Stop the answer now and send this next', onclick: () => sendQueuedNow(item.id) }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', title: 'Take this message out of the queue', onclick: () => { queueCancel(q, item.id); drawQueue(); } }));
    /**
     * Its Edit box. The words being changed are kept on the item (`draft`) until Save or Back, so the box is drawn again
     * with them when the queue is (the answer ending, another message queued), and the queue holds at it: it is never
     * sent with its old words while it is open (outside audit C05).
     */
    function edit(focus) {
      if (item.draft === undefined) item.draft = item.message;
      const box = el('textarea', { rows: '3', 'aria-label': 'Change this queued message', 'data-queued-edit': String(item.id) });
      box.value = item.draft;
      box.addEventListener('input', () => { item.draft = box.value; });
      const done = () => { delete item.draft; drawQueue(); kickQueue(hereKey()); };
      li.replaceChildren(box,
        el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: () => { if (queueEdit(q, item.id, box.value)) done(); else box.focus(); } }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Back', onclick: done }),
        // Taken out of the queue from its Edit box too: Back sends it on, so this is the way to drop it unsent.
        el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', title: 'Take this message out of the queue', onclick: () => { delete item.draft; queueCancel(q, item.id); drawQueue(); kickQueue(hereKey()); } }));
      if (!focus) return;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }
    if (item.draft !== undefined) edit(typing === String(item.id));
    else show();
    return li;
  });
  queueBox.replaceChildren(head, el('ol', {}, ...rows));
}
/** A message into this chat's queue (a picture goes with it unchanged). */
function enqueue(message, from, picture) {
  const key = hereKey();
  let q = queues.get(key);
  if (!q) queues.set(key, (q = newSendQueue()));
  queueAdd(q, message, from, picture);
  // A new message while a card waits (B10): the answer carries on without it now, and the card stays open.
  const s = streams.get(key);
  if (s?.permitOpen) api('/api/chat/permit', { chatId: s.liveId || key, answer: 'later', id: s.permitOpen }).catch(() => undefined);
  // The message leaves the box; anything after it there (words put back by Send to) stays.
  input.value = withoutMessage(input.value, message);
  drawQueue();
}
/**
 * TOMLIN's follow-up message into this chat's queue (a helper answered): unlike a typed one it leaves the message box
 * and any open card alone.
 */
function queueFollowUp(message) {
  const key = hereKey();
  let q = queues.get(key);
  if (!q) queues.set(key, (q = newSendQueue()));
  queueAdd(q, message, '', null);
  drawQueue();
}
/** Sends the next waiting message when nothing is answering, and no test blocks, in the chat on screen. */
function drainQueue(key = hereKey()) {
  if (key !== hereKey() || streams.has(key) || testBlocks()) return;
  const q = queues.get(key);
  // The next message is open in its Edit box: held until Save or Back (which send it on), never sent with its old words.
  if (q?.items[0]?.draft !== undefined) return;
  const item = q && queueTake(q);
  if (!q || !item) return;
  if (!q.items.length) queues.delete(key);
  drawQueue();
  send(item.message, item.from, false, false, false, 0, null, item.picture);
}
/** After an answer ends the chat may still be opening (a new chat's id arrives a moment later): tried again for a second. */
function kickQueue(key, tries = 0) {
  if (!queues.get(key)?.items.length) return;
  if (key === hereKey()) return drainQueue(key);
  if (tries < 10) setTimeout(() => kickQueue(key, tries + 1), 100);
}
app.chatQueueKick = () => kickQueue(hereKey());
function sendQueuedNow(id) {
  const q = hereQueue();
  if (!q || !queueFront(q, id)) return;
  queueResume(q);
  drawQueue();
  // The answer this Stop ends comes back as "Stopped before the answer began": asked for here, so it does not hold the
  // queue, and the message moved to the front goes when that answer ends.
  const s = streams.get(hereKey());
  if (s) {
    s.forNext = true;
    stopBtn.click();
  } else drainQueue();
}
/** A message from the Send to card (sendto.js): where it came from, and that Send was the ask to load a model. */
const sentWith = { from: '', asked: false };
/**
 * `retry`: the failed answer's bubble when the same message is asked again from its card: it goes, and the message stays once.
 * @param {HTMLElement | null} [retry]
 * @param {string | null} [picture] The picture sent with it (a data: URL).
 */
function send(message, from = '', agree = false, now = false, scanOk = false, room = 0, retry = null, picture = null) {
  log.querySelector('.empty')?.remove();
  if (retry) retry.remove();
  const mine = retry ? null : userBubble(message, /** @type {any} */ (picture));
  if (mine && from) mine.append(/** @type {HTMLElement} */ (sentLine({ from })));
  if (mine) log.append(mine);
  const out = el('div', { class: 'msg assistant', role: 'article', 'aria-label': (app.chatPerson && app.chatPerson.who === app.chatWho?.() && String(app.chatPerson.name ?? '').trim()) || 'TOMLIN' }, typingNote());
  log.append(out);
  app.chatToEnd();
  large.hidden = true;
  // The server takes the count only with the Carry on words (src/rounds.ts carriedOf).
  const carry = app.carryCount ?? 0;
  app.carryCount = 0;
  return talk('/api/chat', { ...chatNamed(), message, ...(carry ? { carry } : {}), ...(from ? { from } : {}), ...(agree ? { agree: true } : {}), ...(now ? { now: true } : {}), ...(scanOk ? { scanOk: true } : {}), ...(room ? { room } : {}), ...(retry ? { retry: true } : {}), ...(thinkOn() ? { think: true } : {}), ...(webOn() ? { web: true } : {}), ...(maxOn() ? { max: true } : {}), ...(picture ? { picture } : {}), ...(app.newChatFolder?.() ?? {}) }, out, message, from);
}

// ---- A picture for the model to look at (src/askpics.ts): added with the button, pasted or dropped; sent with the next message ----
/** The largest side a picture is sent at: a model reads a bigger one as many more word-pieces, and sees little more. */
const PIC_SIDE = 1024;
/** The largest picture file taken from the PC (it is made smaller before it is sent). */
const PIC_FILE_MAX = 30 * 1024 * 1024;
const PIC_KINDS = ['image/png', 'image/jpeg', 'image/webp'];
/** The picture waiting for the next message: { url (a data: URL), name, why (why it cannot go to this chat's model, or '') }. */
/** @type {{ url: string, name: string, why: string } | null} */
let pendingPic = null;
const picBar = $('#chat-pic');
function drawPic() {
  picBar.hidden = !pendingPic;
  if (!pendingPic) return picBar.replaceChildren();
  const x = el('button', { class: 'link', type: 'button', text: '×', title: 'Take the picture off this message', 'aria-label': 'Take the picture off this message', onclick: () => { pendingPic = null; drawPic(); } });
  picBar.replaceChildren(...[el('img', { src: pendingPic.url, alt: `The picture to send: ${pendingPic.name}` }), el('span', { text: pendingPic.why ? pendingPic.name : `${pendingPic.name} goes with your next message` }), x, pendingPic.why ? el('p', { class: 'pic-why', text: pendingPic.why }) : null].filter(Boolean));
}
/** Why a picture cannot go with a message in the chat on screen now ('' when it can), as the server says. */
async function picWhy() {
  try {
    return (await api('/api/chat/sees', { ...chatNamed(), model: panes.chat.model.value ?? '' })).why ?? '';
  } catch (err) {
    return err.message;
  }
}
/** A picture as a PNG or JPEG data: URL no wider or taller than PIC_SIDE (a WebP is made a PNG: the model runner cannot read WebP). */
async function picUrl(blob) {
  const bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, PIC_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && blob.type !== 'image/webp' && blob.size <= 6 * 1024 * 1024) {
    bitmap.close();
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error('That picture could not be read.'));
      r.readAsDataURL(blob);
    });
  }
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return blob.type === 'image/jpeg' ? canvas.toDataURL('image/jpeg', 0.9) : canvas.toDataURL('image/png');
}
/** Puts a picture on the next message (a file picked, pasted or dropped, or a gallery picture); says why when it cannot go. */
app.attachPicture = async (blob, name = 'picture') => {
  if (app.isClipChat?.()) return app.chatNote('A Videographer makes clips from words and a start picture: use Start picture under the box.');
  if (!PIC_KINDS.includes(blob.type)) return app.chatNote(`${name} is not a picture that can be sent: add a PNG, JPEG or WebP picture.`);
  if (blob.size > PIC_FILE_MAX) return app.chatNote(`${name} is too large (over ${PIC_FILE_MAX >> 20} MB): add a smaller picture.`);
  const key = chatKey();
  let url;
  try {
    url = await picUrl(blob);
  } catch {
    return app.chatNote(`${name} could not be read as a picture.`);
  }
  // Another chat came on screen while a large picture was read: it waits in the box of the chat it was added to.
  const box = boxNow(key);
  if (chatKey() !== box) {
    boxDrafts.set(box, { text: boxDrafts.get(box)?.text ?? '', pic: { url, name, why: '' } });
    return;
  }
  pendingPic = { url, name, why: '' };
  drawPic();
  const why = await picWhy();
  if (pendingPic?.url === url) {
    pendingPic.why = why;
    drawPic();
  }
  input.focus();
};
/** A picture sent back to the box (the message was not sent after all). */
const putPicBack = (url, name = 'picture') => {
  pendingPic = { url, name, why: '' };
  drawPic();
};
$('#pic-add').addEventListener('click', () => $('#pic-file').click());

// ---- Add to the queue: several messages at once, one per line (lib/sendqueue.js queueLinesOf), each answered in this
// chat in turn by the queue (src/server/queue.ts), even while an answer is being given here; the same adding as "busy:
// add to the queue" (queue.js app.addToQueue). What is in the message box starts the list, and leaves it once added. ----
$('#chatq-open').addEventListener('click', () => {
  const dlg = /** @type {HTMLDialogElement} */ ($('#chatq-dlg'));
  const box = /** @type {HTMLTextAreaElement} */ ($('#chatq-text'));
  showFault($('#chatq-fault'), null);
  if (!app.chatId) return app.chatNote('Send a first message to start this chat, then add more to its queue.');
  const from = input.value.trim();
  box.value = from ? `${from}\n` : '';
  dlg.dataset.from = from;
  dlg.showModal();
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
});
$('#chatq-cancel').addEventListener('click', () => /** @type {HTMLDialogElement} */ ($('#chatq-dlg')).close());
$('#chatq-form').addEventListener('submit', async e => {
  e.preventDefault();
  const dlg = /** @type {HTMLDialogElement} */ ($('#chatq-dlg'));
  const lines = queueLinesOf(/** @type {HTMLTextAreaElement} */ ($('#chatq-text')).value);
  if (!lines.length) return showFault($('#chatq-fault'), 'Type a message first: one message per line.');
  const chat = app.chatId;
  const add = /** @type {HTMLButtonElement} */ ($('#chatq-add'));
  add.disabled = true;
  try {
    await app.addToQueue(lines.map(message => ({ kind: 'chat', chat, message, think: thinkOn() })));
  } catch (err) {
    return showFault($('#chatq-fault'), err.message);
  } finally {
    add.disabled = false;
  }
  dlg.close();
  if (dlg.dataset.from && app.chatId === chat) input.value = withoutMessage(input.value, dlg.dataset.from);
  app.chatNote(`${lines.length === 1 ? 'The message is' : `${lines.length} messages are`} in the queue: answered in this chat one after another, in order, each when the answer before it has ended. Home says when they are back.`);
});
$('#pic-file').addEventListener('change', e => {
  const pick = /** @type {HTMLInputElement} */ (e.target);
  const file = pick.files?.[0];
  pick.value = '';
  if (file) app.attachPicture(file, file.name);
});
// A picture pasted into the message box goes on the next message.
input.addEventListener('paste', e => {
  const file = [...(e.clipboardData?.files ?? [])].find(f => PIC_KINDS.includes(f.type));
  if (!file) return;
  e.preventDefault();
  app.attachPicture(file, file.name || 'pasted picture');
});
app.isPictureFile = f => PIC_KINDS.includes(f.type);

/**
 * Under an answer with Max on, from a model that fits this PC and is loaded here alone: what a Max load needs and about how
 * long (the server's words), with "Reload with linked PCs" and "Not now". Nothing loads by itself: the press is the ask.
 */
function maxCard(text, model) {
  const said = el('span', { class: 'hint', role: 'status' });
  const go = el('button', { class: 'btn primary', type: 'button', text: 'Reload with linked PCs' });
  const no = el('button', { class: 'btn quiet', type: 'button', text: 'Not now' });
  const card = el('div', { class: 'tier-card max-card' }, el('p', { text }), el('div', { class: 'row' }, go, no), said);
  no.addEventListener('click', () => card.remove());
  go.addEventListener('click', async () => {
    if (streamingHere()) return app.chatNote(busyNote('reload'));
    go.disabled = no.disabled = true;
    said.textContent = 'Unloading it and loading it again with the linked PCs…';
    try {
      await loadModel(model, { device: /** @type {HTMLSelectElement} */ (panes.chat.device).value, threads: Number(/** @type {HTMLInputElement} */ (panes.chat.threads).value) || 0, max: true });
      said.textContent = 'Loading with the linked PCs: the top of this chat shows how far it is. Send your next message once it says Connected.';
    } catch (err) {
      said.textContent = `Not reloaded: ${err.message}`;
      go.disabled = no.disabled = false;
    }
  });
  return card;
}

/**
 * Under an answer whose working filled its room: a drop-down of the bigger sizes and a button that asks the same
 * message again with the one picked. `room`: { now, sizes } as the server sent it (tokens).
 */
function roomCard(room, message, from, failed) {
  const pick = el('select', { 'aria-label': 'Room for the working' }, ...room.sizes.map(s => el('option', { value: String(s), text: `${Math.round(s / 1024)}k word-pieces` })));
  const go = el('button', { class: 'btn primary', type: 'button', text: 'Give it more room and ask again' });
  go.addEventListener('click', () => {
    if (streamingHere()) return app.chatNote(busyNote('ask again'));
    go.disabled = true;
    send(message, from, false, false, false, Number(pick.value), failed);
  });
  return el('div', { class: 'row room-card' }, el('span', { class: 'hint', text: `Room now ${Math.round(room.now / 1024)}k:` }), pick, go);
}

/**
 * Under an answer given with Web off when the message asked for it: says so, offers the switch (turned on, then the
 * same message asked again), and shows the web permission rows (Manual or Auto) so they can be set from here.
 */
function webOffCard(text, message, from) {
  const go = el('button', { class: 'btn primary', type: 'button', text: 'Turn Web on and ask again' });
  go.addEventListener('click', () => {
    if (streamingHere()) return app.chatNote(busyNote('ask again'));
    go.disabled = true;
    setWeb(true);
    api('/api/chat/web', { chatId: app.chatId ?? '', on: true }).catch(() => undefined);
    send(message, from);
  });
  const rows = app.permissionRows?.();
  return el('div', { class: 'tier-card web-off-card' },
    el('p', { text }),
    el('div', { class: 'row' }, go),
    rows ? el('details', { class: 'permit-now' }, el('summary', { text: 'Web permissions (Manual asks each time, Auto goes ahead)' }), rows) : '');
}

/** Chats where the quiet Web-off line was shown (the last 200, kept in this browser): it is said once a chat. */
const WEB_HINT_KEY = 'tomlin.webOffHint';
function webHintFirst() {
  const id = app.chatId ?? '';
  if (!id) return true;
  let seen = [];
  try { seen = JSON.parse(localStorage.getItem(WEB_HINT_KEY) ?? '[]'); } catch { seen = []; }
  if (!Array.isArray(seen)) seen = [];
  if (seen.includes(id)) return false;
  try { localStorage.setItem(WEB_HINT_KEY, JSON.stringify([...seen, id].slice(-200))); } catch { /* not kept: shown again next time */ }
  return true;
}

/** The quiet line under an answer in a chat with Web off (once a chat), with the switch turned on from here. */
function webOffHint(text) {
  const on = el('button', { class: 'link', type: 'button', text: 'Turn Web on' });
  on.addEventListener('click', () => {
    setWeb(true);
    api('/api/chat/web', { chatId: app.chatId ?? '', on: true }).catch(() => undefined);
    on.replaceWith('Web is on for your next message.');
  });
  return el('p', { class: 'hint web-off-hint' }, `${text} `, on);
}

/**
 * The chat on screen, named in everything sent about it (the server's "open chat" is whichever window opened one
 * last): its id, or for a chat with no messages yet who it is with, and how the host talks.
 */
function chatNamed() {
  return { chatId: app.chatId ?? '', who: String(app.chatWho?.() ?? ''), ...(typeof plainWho === 'function' ? { plain: plainWho() } : {}) };
}

/**
 * This PC is a node and what is about to run touches a linked PC's work (their model answering, or pushed out of
 * memory): "Using this can impact connected users", with why, and a tick. True only when I agree is ticked and Go ahead
 * pressed. The button stays pressable and says why when the tick is missing.
 */
app.agreeImpact = text => new Promise(resolve => {
  const dlg = /** @type {HTMLDialogElement & { askOpen?: (() => void) | null }} */ ($('#impact-dlg'));
  $('#impact-text').textContent = text;
  $('#impact-agree').checked = false;
  $('#impact-why').textContent = '';
  let done = false;
  // A second question while this window is open answers the first no (its handlers are about to go), as askReplace does.
  askReplace(dlg, () => { if (!done) { done = true; resolve(false); } });
  const end = v => {
    if (done) return;
    done = true;
    dlg.askOpen = null;
    if (dlg.open) dlg.close();
    resolve(v);
  };
  $('#impact-form').onsubmit = e => {
    e.preventDefault();
    if (!$('#impact-agree').checked) {
      $('#impact-why').textContent = 'Tick "I agree" first: it says you know the linked PC may have to wait.';
      return;
    }
    end(true);
  };
  $('#impact-cancel').onclick = () => end(false);
  dlg.onclose = () => end(false);
  if (!dlg.open) dlg.showModal();
});
/**
 * Characters nobody can see that change what a model reads or how text looks: the same list as src/promptscan.ts
 * INVISIBLE_CLASS (test/promptscan.test.ts holds them equal). Shown in the warning as [U+XXXX], so they can be seen.
 */
const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/u;
/**
 * The message looks like a pasted attempt to take a model over (the server read it, src/promptscan.ts): the whole text in
 * a box that scrolls, the flagged parts marked and what was found in words. True only when "I understand the risks of
 * harm" is ticked and Continue pressed; Continue cannot be pressed before the tick. Cancel (or Escape) is false.
 */
const SCAN_WORDS = { title: 'This message looks risky', hint: '' };
app.scanWarn = (scan, message, words = {}) => new Promise(resolve => {
  const dlg = /** @type {HTMLDialogElement & { askOpen?: (() => void) | null }} */ ($('#scan-dlg'));
  const agree = $('#scan-agree');
  const go = $('#scan-go');
  // A document has its own heading and words; a message the ones in the page (kept from the first time).
  const hint = $('#scan-form .hint');
  if (!SCAN_WORDS.hint) SCAN_WORDS.hint = hint.textContent;
  $('#scan-title').textContent = words.title ?? SCAN_WORDS.title;
  hint.textContent = words.hint ?? SCAN_WORDS.hint;
  agree.checked = false;
  go.disabled = true;
  agree.onchange = () => { go.disabled = !agree.checked; };
  $('#scan-reasons').replaceChildren(...(scan.reasons ?? []).map(r => el('li', { text: r })));
  // The text in pieces: plain, and marked where flagged (overlapping marks are joined). Invisible characters show as [U+XXXX].
  const seen = text => [...text].map(c => (INVISIBLE.test(c) ? el('span', { class: 'scan-hidden', title: 'A character you cannot see', text: `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]` }) : c));
  const pieces = [];
  let at = 0;
  for (const h of [...(scan.hits ?? [])].sort((a, b) => a.start - b.start)) {
    const start = Math.max(h.start, at);
    if (h.end <= start) continue;
    if (start > at) pieces.push(...seen(message.slice(at, start)));
    pieces.push(el('mark', { title: h.why }, ...seen(message.slice(start, h.end))));
    at = h.end;
  }
  if (at < message.length) pieces.push(...seen(message.slice(at)));
  $('#scan-text').replaceChildren(...pieces);
  $('#scan-text').scrollTop = 0;
  let done = false;
  // A second question while this window is open answers the first no (its handlers are about to go), as askReplace does.
  askReplace(dlg, () => { if (!done) { done = true; resolve(false); } });
  const end = v => {
    if (done) return;
    done = true;
    dlg.askOpen = null;
    if (dlg.open) dlg.close();
    resolve(v);
  };
  $('#scan-form').onsubmit = e => {
    e.preventDefault();
    if (agree.checked) end(true);
  };
  $('#scan-cancel').onclick = () => end(false);
  dlg.onclose = () => end(false);
  if (!dlg.open) dlg.showModal();
});
/**
 * Send to…: the text goes into this chat's box and is sent at once, as if typed and sent here. What the box held (the
 * chat's own words and a waiting picture) is not part of it and is never sent with it: it is put aside and back in the
 * box once the text has left it, after the text when that is still waiting there (outside audit C01).
 */
app.sendNow = (text, from, carry = 0) => {
  const own = input.value;
  // Carry on sent by itself (app.js carryOnBy): how many times it went by itself for the person's message, taken by
  // the next send only; 0 for any other.
  app.carryCount = carry;
  const ownPic = pendingPic;
  input.value = text.trim();
  pendingPic = null;
  drawPic();
  Object.assign(sentWith, { from: from ?? '', asked: true });
  $('#chat-form').requestSubmit();
  if (own.trim()) input.value = input.value.trim() ? `${input.value}\n${own}` : own;
  if (ownPic && !pendingPic) {
    pendingPic = ownPic;
    drawPic();
  }
};

/**
 * A message sent again from its box (a backup PC picked for it, backup.js): only its words go, not what was typed after
 * them there; those stay in the box. Only into the chat it was typed in (`key`): with another chat on screen nothing is
 * sent or changed, and false says so (its message waits in its own box). Only its own picture (`picture`) goes with
 * it: another waiting in the box is put aside and back, as Send to does (third audit UI08, cold audit of 9f9ea427).
 * @param {string} message
 * @param {string} [key]
 * @param {string | null} [picture]
 */
app.sendAgain = (message, key = chatKey(), picture = null) => {
  if (chatKey() !== boxNow(key)) return false;
  sentAsTyped(input.value, message);
  const rest = withoutMessage(input.value, message);
  const ownPic = pendingPic && pendingPic.url !== picture ? pendingPic : null;
  if (ownPic) {
    pendingPic = null;
    drawPic();
  }
  input.value = message;
  $('#chat-form').requestSubmit();
  if (rest.trim()) input.value = input.value.trim() ? `${input.value}\n${rest}` : rest;
  if (ownPic && !pendingPic) {
    pendingPic = ownPic;
    drawPic();
  }
  return true;
};

/** Says one line to a screen reader. The chat log itself is not a live region (a streamed answer would be read again on
 * every piece, and a whole chat when it opens): only this line is, once when an answer starts and once when it ends. */
app.srSay = (/** @type {unknown} */ text) => {
  const box = document.getElementById('chat-sr');
  if (!box) return;
  box.textContent = '';
  const say = String(text ?? '').trim().slice(0, 4000);
  if (say) setTimeout(() => { box.textContent = say; }, 50);
};

/** Streams one answer into `out`: a new message's, the rest of a cut answer (Continue), or a handoff. */
async function talk(url, body, out, message, from = '') {
  const ac = new AbortController();
  // The chat this answer belongs to, and who it is with, as they were when it was sent (another may be open by the end).
  const chatId = app.chatId ?? '';
  // chats.js (which makes chatUi) loads after this file: a page opened while an answer runs follows it before then.
  const who = (typeof chatUi === 'undefined' ? undefined : chatUi.open?.who) ?? app.chatWho?.();
  // Their name for the screen reader's "Rita answered" (who is an id such as staff:rita): TOMLIN when not known.
  const whoName = (app.chatPerson && app.chatPerson.who === who && String(app.chatPerson.name ?? '').trim()) || 'TOMLIN';
  const key = hereKey();
  const here = () => hereKey() === key;
  // The box the message was typed in: one the server takes it out of goes back there, whichever chat is on screen then.
  const typedKey = chatKey();
  /** The message taken out of the chat by the server, back in its own box; said when that box is not on screen (cold audit of 9f9ea427). */
  const backTyped = pic => {
    backInBox(typedKey, message, pic);
    if (message && chatKey() !== typedKey) app.chatNote('Your message did not go, and it was typed in another chat: it is back in that chat\'s box.');
  };
  const scroll = () => { if (out.isConnected && chatStuck) log.scrollTop = log.scrollHeight; };
  streams.set(key, { ac, out, inPlace: url === '/api/chat/continue' });
  syncSend();
  const t0 = performance.now();
  let first = 0;
  // Nothing back yet (no word, status or working): after 3 s the "writing a reply" line counts the seconds and says the
  // model may be loading first, so a minute's wait for a big model, or one on another PC, does not look like a crash.
  let heard = false;
  const waitTick = setInterval(() => {
    const s = Math.round((performance.now() - t0) / 1000);
    paintDoing();
    const note = /** @type {HTMLElement | null} */ (out.querySelector('.typing > span:last-child'));
    if (heard || s < 3 || !note) return;
    note.textContent = `Waiting for the first word, ${s} s. The model may be loading first: a big one, or one on another PC, can take a minute or more.`;
  }, 1000);
  // Agreed after "Using this can impact connected users": sent again once this stream has ended.
  /** @type {boolean | 'now' | 'reload'} */
  let again = false;
  // Shown as risky and he ticked the risk and pressed Continue: sent again with that said (scanOk).
  let scanned = false;
  // Why the answer did not come (an error, a refusal, the message sent back to the box): the queue waits for Resume then.
  let failed = '';
  // The server said Carry on goes by itself after this answer (autoCarry): sent once this stream has ended.
  /** @type {{ rounds: number, n: number, why: string } | null} */
  let carryBy = null;
  // The model's working before its answer (Think): folded above the answer as it streams. While it works, Answer now
  // stops the working and asks for the answer with what it has worked out so far.
  /** @type {HTMLElement | null} */
  let thought = null;
  /** @type {HTMLButtonElement | null} */
  let hurry = null;
  // "possible loop detected - end now?": shown under the working while the model may be going round in circles; the
  // model keeps working until a button is pressed (src/server/chat.ts loopAsk).
  /** @type {HTMLElement | null} */
  let loopLine = null;
  // The words written so far (the last 'text'), kept on screen under a status.
  /** @type {HTMLElement | null} */
  let said = null;
  // The words of the last 'text', and the drafts: words taken off the screen when the model went to check something
  // (a search, a file), kept folded above the answer ("Before it checked").
  let saidText = '';
  /** @type {string[]} */
  const drafted = [];
  /** @type {HTMLElement | null} */
  let draftLine = null;
  // A "may it?" card not answered yet: whatever comes while it waits (words, a status, the working) is drawn above it and
  // never in its place. Sent again after a save call, the answer's words took the card away unseen, and it ran out after
  // five minutes with nobody knowing it was there (8 Dec 2026).
  /** @type {HTMLElement | null} */
  let openCard = null;
  // Cards that ran out unanswered (B10) stay in the bubble until answered: a second card in the same answer is drawn
  // under them, never in their place.
  /** @type {HTMLElement[]} */
  const lateCards = [];
  const keptLate = () => lateCards.filter(c => !c.dataset.answered && c !== openCard);
  const put = (...nodes) => out.replaceChildren(...nodes, ...keptLate(), ...(openCard && !openCard.dataset.answered ? [openCard] : []));
  const withThought = (...rest) => put(...(thought ? [thought] : []), ...(draftLine ? [draftLine] : []), ...(loopLine ? [loopLine] : []), ...(hurry ? [hurry] : []), ...rest);
  const loopAsk = text => {
    const words = el('span', { class: 'hint' });
    const line = el('div', { class: 'loop-ask', role: 'alert' });
    const answered = async a => {
      for (const b of line.querySelectorAll('button')) b.disabled = true;
      try {
        await api('/api/chat/loop', { chatId: streams.get(key)?.liveId ?? chatId, answer: a });
        if (a === 'end') words.textContent = 'Ending now: asking for the answer with the working so far…';
      } catch (e) {
        words.textContent = e.message;
        for (const b of line.querySelectorAll('button')) b.disabled = false;
      }
    };
    line.append(el('p', { text }), el('div', { class: 'row' },
      el('button', { class: 'btn primary', type: 'button', text: 'end now', onclick: () => answered('end') }),
      el('button', { class: 'btn quiet', type: 'button', text: 'continue for longer', onclick: () => answered('more') })), words);
    return line;
  };
  // A card's answer (src/server/chat.ts POST /api/chat/permit). A card that ran out (B10) and is allowed now gives back
  // the words of a follow-up message: sent now, or queued behind an answer being written in this chat.
  // `picks`: on a helper card, the helper the person picked for a task (Change helper), by the task's place on the card.
  const answerCard = async (a, id, cardChat, picks = null) => {
    const r = await api('/api/chat/permit', { chatId: cardChat, answer: a, id, ...(picks ? { picks } : {}) });
    if (r?.followUp && here()) {
      if (streams.has(hereKey())) enqueue(r.followUp, '', null);
      else send(r.followUp);
    }
    return r;
  };
  const hurryButton = () => {
    const b = el('button', { class: 'btn quiet answer-now', type: 'button', text: 'Answer now', title: 'Stop working it out and answer with what it has worked out so far' });
    b.addEventListener('click', async () => {
      b.disabled = true;
      b.textContent = 'Asking for the answer…';
      try {
        await api('/api/chat/answer-now', { chatId: streams.get(key)?.liveId ?? chatId });
      } catch (e) {
        b.textContent = e.message;
      }
    });
    return b;
  };
  // "See what it is doing": blinking dots while it works (before the first word, in its working, between tools) and a link
  // that opens what the stream has said so far: the step now, the steps before it, seconds so far, and its working text.
  let ended = false;
  let doingOpen = false;
  let step = 'Sent: waiting for the model to start';
  /** @type {string[]} */
  const steps = [];
  let working = '';
  // What a helper is doing while it has no words yet (its model loading, waiting for its PC): said in place of "no working text".
  let helperSaid = '';
  const stepNow = (/** @type {unknown} */ t) => {
    const s = String(t ?? '').trim();
    if (!s) return;
    step = s;
    if (steps.at(-1) !== s) steps.push(s);
    if (steps.length > 6) steps.shift();
  };
  const dots = el('span', { class: 'typing-dots working-dots', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
  const doingLink = el('button', { class: 'link doing-open', type: 'button', text: 'See what it is doing', 'aria-expanded': 'false' });
  const doingEl = el('span', { class: 'doing-line' }, dots, doingLink);
  const doingPanel = el('div', { class: 'doing-panel', hidden: true, role: 'status' });
  doingLink.addEventListener('click', () => {
    doingOpen = !doingOpen;
    doingLink.setAttribute('aria-expanded', String(doingOpen));
    doingLink.textContent = doingOpen ? 'Hide what it is doing' : 'See what it is doing';
    paintDoing();
  });
  function paintDoing() {
    if (ended || !out.isConnected) {
      doingEl.remove();
      doingPanel.remove();
      return;
    }
    // The pill already has its own dots; written words with nothing else going on need none.
    dots.hidden = !!out.querySelector('.typing') || (!!first && !out.querySelector('.status-now'));
    doingPanel.hidden = !doingOpen;
    if (doingOpen) {
      doingPanel.replaceChildren(
        el('p', { text: `Now: ${step}` }),
        el('p', { class: 'hint', text: `Working for ${Math.round((performance.now() - t0) / 1000)} s` }),
        steps.length > 1 ? el('ul', {}, ...steps.slice(0, -1).map(s => el('li', { text: s }))) : '',
        working ? el('pre', { class: 'doing-think', text: working.length > 1500 ? `…${working.slice(-1500)}` : working }) : el('p', { class: 'hint', text: helperSaid || 'It has not sent any working text.' }));
    }
    if (out.lastElementChild !== doingPanel) out.append(doingEl, doingPanel);
  }
  paintDoing();
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
    // The answer followed ended just before: it is in the chat now, so the chat is shown again.
    if (url === '/api/chat/follow' && res.status === 404) {
      out.remove();
      if (here()) again = 'reload';
      return;
    }
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `TOMLIN answered ${res.status}.`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        // Names with a dash are read whole: "permit-end" read as "permit" drew a second, empty card (outside audit I14, 17 Dec 2026).
        const ev = /^event: ([\w-]+)/m.exec(block)?.[1];
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
        if (ev && ['status', 'progress', 'reading', 'thinking', 'text', 'done', 'error'].includes(ev)) heard = true;
        if (['done', 'error', 'note', 'refused', 'impact', 'scan', 'queue', 'backup'].includes(ev ?? '')) ended = true;
        if (['impact', 'scan', 'queue', 'backup'].includes(ev ?? '')) failed ||= 'The last message was not sent.';
        if (ev === 'status') stepNow(data.text);
        else if (ev === 'progress') stepNow(progressText(data));
        else if (ev === 'reading') stepNow(readingText(data));
        else if (ev === 'thinking') {
          working = String(data.text ?? '');
          stepNow('Thinking it through first');
        } else if (ev === 'text') stepNow('Writing the answer');
        else if (ev === 'permit') stepNow('Waiting for your answer on a card');
        else if (ev === 'helper' && (data.state === 'working' || data.state === 'waiting')) {
          // The helper's stage says what it is doing ("Move Test on office-pc: loading Qwen3.5-4B, about 1 min left").
          const stageText = typeof data.stage?.text === 'string' ? data.stage.text.trim() : '';
          helperSaid = stageText;
          stepNow(stageText ? `${stageText} (Subagents)` : `A helper is ${data.state === 'working' ? 'working' : 'waiting'}: ${data.staff?.name ?? 'helper'}${data.pc?.name ? ` on ${data.pc.name}` : ''} (Subagents)`);
        } else if (ev === 'helper') helperSaid = '';
        const live = streams.get(key);
        if (live) live.now = ev === 'status' ? data.text : ev === 'progress' ? progressText(data) : ev === 'reading' && !first && !thought ? readingText(data) || live.now : ev === 'text' || ev === 'thinking' ? '' : live.now;
        if (ev === 'thinking') {
          thought = thoughtFold(data.text, data.seconds, false, /** @type {any} */ (thought));
          hurry ??= hurryButton();
          if (thought.parentNode !== out) withThought();
          scroll();
        } else if (ev === 'text') {
          if (!first) {
            first = performance.now();
            out.setAttribute('aria-busy', 'true');
            if (here()) app.srSay?.('Writing the answer');
          }
          if (thought) /** @type {HTMLElement} */ (thought.querySelector('summary')).textContent = 'Thought first: the answer follows';
          hurry = null;
          loopLine = null;
          // Words taken away to check something (the next round writes the answer afresh): kept in the drafts fold.
          const now = String(data.text ?? '');
          if (!now.trim() && saidText.trim()) {
            drafted.push(saidText.trim());
            draftLine = draftsFold(drafted, /** @type {any} */ (draftLine));
          }
          saidText = now;
          // Kept, so a status while it searches shows under the words already written, not instead of them.
          said = el('div', { class: 'msg-words' }, formatted(data.text));
          withThought(said);
          scroll();
        } else if (ev === 'chat' || ev === 'brain') {
          // A new chat's id, known once its first message is in: Stop and Answer now reach this answer by it (a Stop
          // pressed before it came is sent now).
          const s = streams.get(key);
          // A new chat's box is that chat's from now on: a message sent again from it (a backup pick) still finds it.
          if (data.chat && !typedKey.split('|')[0]) madeFrom.set(typedKey, data.chat);
          if (s && data.chat) {
            s.liveId = data.chat;
            if (s.stopAsked) {
              s.stopAsked = false;
              api('/api/chat/stop', { chatId: data.chat }).catch(() => undefined);
            }
          }
          if (ev === 'brain' && here()) app.onBrain?.(data.ran);
        } else if (ev === 'loopask') {
          // The working may be going round in circles: the person decides (end now, or continue for longer).
          loopLine = loopAsk(data.text);
          if (thought) withThought();
          else put(loopLine);
          scroll();
        } else if (ev === 'loopend') {
          // Answered (here or in another window), or the working ended: the line goes.
          loopLine?.remove();
          loopLine = null;
        } else if (ev === 'status') {
          hurry = null;
          // What it is doing now (a search, a page) goes under what it has written so far, which stays. An open loop
          // question stays too (only its answer, the words or the end take it away), so it can still be answered.
          if (said) withThought(said, el('span', { class: 'hint status-now', text: data.text }));
          // The working (and drafts) stay too: a tool call being written says so every second (overnight test, 21 Dec 2026).
          else if (loopLine || thought || draftLine) withThought(el('span', { class: 'hint status-now', text: data.text }));
          else put(data.text);
        } else if (ev === 'permit' && PERMIT_WORDS[data.kind]) {
          // A newer kind (the screen, the laptop helper, git, notes, a click, a key, a command): its own card.
          hurry = null;
          const cardChat = streams.get(key)?.liveId || chatId;
          const s0 = streams.get(key);
          if (s0) s0.permitOpen = data.id;
          openCard = tierCard(data, (a, picks) => answerCard(a, data.id, cardChat, picks));
          out.replaceChildren(...keptLate(), openCard);
          scroll();
        } else if (ev === 'permit') {
          // "May this chat use your files / the web?" (src/permits.ts): the answer waits for it. Allow once lasts this
          // answer; Auto for this chat is kept on the chat; Auto always is saved in Settings. The card also shows where
          // every permission stands now, and they can be changed on it.
          hurry = null;
          const kind = data.kind === 'web' ? 'web' : 'files';
          const cardChat = streams.get(key)?.liveId || chatId;
          const s0 = streams.get(key);
          if (s0) s0.permitOpen = data.id;
          const said = el('span', { class: 'hint' });
          const card = el('div', { class: 'permit' });
          const answered = async (a) => {
            card.dataset.answered = '1';
            // Answered: the floating "Waiting for your OK" note goes at once.
            card.querySelector('.permit-wait')?.remove();
            for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (card.querySelectorAll('.permit-answers button'))) b.disabled = true;
            try {
              const r = await answerCard(a, data.id, cardChat);
              said.textContent = r?.followUp ? 'Allowed: a follow-up answer below does it.' : a === 'no' ? card.dataset.late ? 'Not allowed: nothing was done.' : `Not allowed: answering without ${kind === 'web' ? 'the web' : 'your files'}…` : 'Allowed. Working…';
            } catch (err) {
              said.textContent = err.message;
              // Not answered: the answer still waits, so the buttons can be pressed again.
              delete card.dataset.answered;
              for (const b of /** @type {NodeListOf<HTMLButtonElement>} */ (card.querySelectorAll('.permit-answers button'))) b.disabled = false;
            }
          };
          const answer = (a, words, primary) => el('button', { class: primary ? 'btn primary' : 'btn quiet', type: 'button', text: words, onclick: () => answered(a) });
          const thread = data.thread ?? {};
          const doing = kind === 'web'
            ? `${data.who} wants to use the web: ${data.what}.`
            : `${data.who} wants to use your files (${data.what}), in ${data.folder}. Files can be read and saved there; nothing is run or deleted.`;
          // Switching the asked kind to Auto here answers the card too (Auto always): only the save that turned it to Auto
          // (P8-21: another switch saved while it reads Auto answers nothing), and never a held card (this one use only).
          let kindWas = app.models?.settings?.permissions?.[kind] ?? 'ask';
          const rows = app.permissionRows?.(perms => {
            const was = kindWas;
            kindWas = perms?.[kind] ?? kindWas;
            if (!data.held && was !== 'auto' && perms?.[kind] === 'auto' && !card.querySelector('.permit-answers button:disabled')) answered('always');
          });
          const threadOn = app.PERMISSION_KINDS?.filter(k => thread[k.kind]).map(k => k.name) ?? [];
          // Held (the answer read text that looked like orders for an AI): this one use only, nothing kept.
          card.append(
            el('p', { text: doing }),
            // A change by edit_file: the lines taken out and put in.
            data.detail ? el('pre', { class: 'permit-detail', text: String(data.detail) }) : '',
            // A helper's task handed out after a file here was read (data.grant): one yes for its searches and pages.
            data.grant ? el('p', { class: 'permit-held', text: `Why it asks: ${data.held}.` }) : data.held ? heldLine(data.held) : '',
            el('div', { class: 'row permit-answers' },
              answer('once', data.grant ? 'Allow for this task' : data.held ? 'Allow this once' : 'Allow once', true),
              ...(data.held ? [] : [answer('thread', 'Auto: this chat only'), answer('always', 'Auto: always')]),
              answer('no', 'Don\'t allow')),
            // B10: how long the answer waits for it, floating at the foot of the chat while it waits.
            data.note ? el('p', { class: 'permit-wait', role: 'status', text: String(data.note) }) : '',
            said,
            data.grant ? el('p', { class: 'hint', text: 'Asked for each helper task with the web once a file or document here was read, even with Web on Auto.' }) : '',
            el('details', { class: 'permit-now', open: true },
              el('summary', { text: `Your permissions now${threadOn.length ? ` (Auto in this chat: ${threadOn.join(', ')})` : ''}` }),
              rows ?? ''));
          openCard = readFirst(card);
          out.replaceChildren(...keptLate(), openCard);
          scroll();
        } else if (ev === 'progress') {
          put(el('span', { class: 'hint', text: progressText(data) }));
        } else if (ev === 'reading') {
          // Before the first word: how far the model has read the chat (gone once the answer or its working begins).
          const said = readingText(data);
          if (said && !first && !thought) put(el('span', { class: 'hint', text: said }));
        } else if (ev === 'picture') {
          out.replaceChildren(pictureBubble({ output: data.output, prompt: data.prompt }, data.caption));
          scroll();
        } else if (ev === 'note') {
          out.className = 'msg system';
          out.textContent = data.text;
        } else if (ev === 'refused') {
          failed = String(data.text ?? 'refused');
          out.replaceChildren(data.text);
          if (here()) app.srSay?.(data.text);
          out.classList.add('system');
          scroll();
        } else if (ev === 'done' && data.picture) {
          if (data.ran || data.note) out.append(el('span', { class: 'speed', text: [data.ran ? `drawn ${data.ran}` : '', data.note].filter(Boolean).join(' · ') }));
          scroll();
        } else if (ev === 'done' && data.handoff) {
          // The handoff opens a new chat with the same person; the old one stays in the list as it was. Shown only when
          // its chat is still the one on screen: another chat opened meanwhile is not taken away.
          const r = here() ? await api(chatUrl(data.handoff)).catch(() => null) : null;
          if (r?.chat) showChat(r);
        } else if (ev === 'done') {
          // A card that ran out and is not answered yet stays under the answer (B10): Allow on it still does the step.
          openCard = null;
          const late = keptLate();
          thought = data.thought?.text ? thoughtFold(data.thought.text, data.thought.seconds, true, /** @type {any} */ (thought)) : null;
          // The drafts the server kept win; a linked PC older than 2.3.4 sends none, so those seen here stay.
          const drafts = Array.isArray(data.drafts) && data.drafts.length ? data.drafts : drafted;
          draftLine = drafts.length ? draftsFold(drafts, /** @type {any} */ (draftLine)) : null;
          hurry = null;
          loopLine = null;
          withThought(data.text ? formatted(data.text) : '(no answer)');
          // The answer's own words, for Files' "Add last answer" (P8-39): the bubble's text has lost its line breaks.
          if (data.text) out.dataset.answer = data.text;
          out.setAttribute('aria-busy', 'false');
          if (here()) app.srSay?.(`${whoName} answered: ${data.text || '(no answer)'}`);
          out.append(...late);
          // Only its working came back after it filled its room: the bigger sizes, as when nothing came (roomCard).
          // The working stays in the chat as this answer, so asking again sends the message anew (no retry).
          if (data.room?.sizes?.length && message && here()) out.append(roomCard(data.room, message, from, null));
          if (data.perSecond > 0 && here()) {
            chatSpeeds.push(data.perSecond);
            drawAverage();
          }
          if (data.cut) out.append(continueButton());
          else if (data.outOfRounds > 0 && data.autoCarry > 0) {
            carryBy = { rounds: data.outOfRounds, n: data.autoCarry, why: data.outWhy ?? '' };
            out.append(carryOnLine(data.outOfRounds, data.autoCarry, data.outWhy));
          } else if (data.outOfRounds > 0) out.append(carryOnButton(data.outOfRounds, data.outWhy));
          if (data.waiting) {
            out.append(reconnectLine(data.waiting));
            watchOwed(chatId);
          }
          if (data.large && here()) drawLarge(data.large);
          const secs = ((performance.now() - t0) / 1000).toFixed(1);
          const stats = statsLine([`First word after ${first ? ((first - t0) / 1000).toFixed(1) : secs} s`, `whole answer ${secs} s`, data.ran, data.perSecond ? `${data.perSecond.toFixed(1)} tokens a second` : '', deliveryFigure(data), ...roundsFigures(data)], [readSaid(data), ...webLine(data.tools), data.filesSaved ?? '', data.note, permFold(data.perm)]);
          if (stats) out.append(stats);
          if (data.unsaved) out.append(saveAnswerAgain(chatId, message, data.text));
          if (data.findings?.length) out.append(findingsCard(streams.get(key)?.liveId ?? chatId, data.findings));
          if (data.undo?.length) out.append(undoCard(streams.get(key)?.liveId ?? chatId, data.undo));
          if (data.savePoint) out.append(whatChanged(streams.get(key)?.liveId ?? chatId, data.savePoint));
          // The Tools tab's Recent changes reads the project's save points again (recentside.js).
          if (data.savePoint) app.onSavePoint?.();
          // The Tools tab's Files and, outside a project, Recent changes read the chat's folder again (filesside.js).
          else if (data.filesSaved || data.undo?.length) app.onFilesSaved?.();
          if (data.text && !data.saved && !data.continued) {
            // A chat made by this first message is not open in the list yet: the person picked for it is.
            const acts = msgActs(data.text, true, who);
            if (acts) out.append(acts);
            const mine = out.previousElementSibling;
            const pinMine = mine?.classList.contains('user') && !data.saved ? msgActs(message, false) : null;
            if (pinMine) mine.append(pinMine);
          }
          if (!data.continued) app.offerMemory?.(data, out);
        } else if (ev === 'error' && !data.backup) {
          // An error marked `backup` only ends the stream after the Pick a backup card, which says it all.
          out.className = 'msg system';
          out.textContent = data.text;
          if (here()) app.srSay?.(data.text);
          failed = String(data.text ?? 'error');
          if (data.room?.sizes?.length && message && here()) out.append(roomCard(data.room, message, from, out));
          scroll();
        } else if (ev === 'weboff') {
          if (data.quiet) {
            if (here() && !webOn() && webHintFirst()) out.append(webOffHint(data.text));
          } else if (message && here()) out.append(webOffCard(data.text, message, from));
          scroll();
        } else if (ev === 'maxload') {
          if (here()) out.append(maxCard(data.text, data.model));
          scroll();
        } else if (ev === 'permit-end' && data.late && openCard && !openCard.dataset.answered) {
          // Nobody answered the card in time, or a new message was sent (B10): the answer carries on without it, and the
          // card stays open, so Allow pressed now does that step in a follow-up answer.
          openCard.dataset.late = '1';
          lateCards.push(openCard);
          openCard.querySelector('.permit-wait')?.remove();
          openCard.append(el('p', { class: 'hint', role: 'status', text: String(data.text ?? '') }));
          scroll();
        } else if (ev === 'permit-end') {
          // Nobody answered the card in time: its buttons go, and why is said on it (crash.js).
          app.permitEnded?.(out, data.text);
          openCard = null;
          scroll();
        } else if (ev === 'tools' && app.toolsNotice) {
          // The model has no Tools mark: which PC and model, and models that have it. It only offers (crash.js). Said once
          // a chat for each model: not again under every later answer while it is already showing.
          if (!out.parentElement?.querySelector(`.tools-notice[data-model="${CSS.escape(String(data.model ?? ''))}"]`)) out.append(app.toolsNotice(data));
          scroll();
        } else if (ev === 'fault' && app.crashNotice) {
          // The runner crashed: the notice names the PC and the fault, and offers what to try (crash.js). It asks first.
          out.append(app.crashNotice(data));
          scroll();
        } else if (ev === 'impact') {
          // A linked PC is using that model on this PC: the message comes out of the chat (nothing was saved), and is
          // sent again only when he agrees.
          out.previousElementSibling?.classList.contains('user') && out.previousElementSibling.remove();
          out.remove();
          // Back in the box, before anything typed since; agreed, it leaves the box again (outside audit C01).
          backTyped(null);
          if (message && here() && (await app.agreeImpact(data.text))) {
            sentAsTyped(input.value, message);
            input.value = withoutMessage(input.value, message);
            again = true;
          }
        } else if (ev === 'scan') {
          // The message looks like a pasted attempt to take a model over: it comes out of the chat (nothing was saved) and
          // is shown whole with what was flagged; it goes again only when he ticks the risk and presses Continue.
          out.previousElementSibling?.classList.contains('user') && out.previousElementSibling.remove();
          out.remove();
          backTyped(null);
          if (message && here() && (await app.scanWarn(data, message))) {
            sentAsTyped(input.value, message);
            input.value = withoutMessage(input.value, message);
            scanned = true;
          }
        } else if (ev === 'queue') {
          // The hire's PC is busy with the queue: the message comes out of the chat (nothing was saved), and he picks:
          // add it to the queue, send it now anyway, or not now (it stays in the box).
          out.previousElementSibling?.classList.contains('user') && out.previousElementSibling.remove();
          out.remove();
          const pic = body.picture ? { url: body.picture, name: 'picture' } : null;
          const s = streams.get(key);
          if (s && data.chat) s.liveId = data.chat;
          if (data.chat && !typedKey.split('|')[0]) madeFrom.set(typedKey, data.chat);
          if (message && here()) {
            // Out of the box while the question is up: a Send pressed meanwhile has nothing to send again, so "Send now
            // anyway" is the only way it goes (cold audit of 9f9ea427). Not now (or another chat opened, which calls it
            // off) puts it back in its own box; queued, only its picture goes back (the queue takes the words).
            const held = { key: typedKey, message };
            heldOut.add(held);
            const how = await app.offerQueue(data, message, thinkOn()).finally(() => heldOut.delete(held));
            if (how === 'now' && here()) again = 'now';
            else if (how === 'queued') backInBox(typedKey, '', pic);
            else backTyped(pic);
          } else backTyped(pic);
        } else if (ev === 'helper') {
          // A helper the lead gave a task to (ask_helper): its row in Subagents (chathelpers.js), kept with this chat.
          app.onHelper?.(streams.get(key)?.liveId || chatId, data);
        } else if (ev === 'backup') {
          // Their PC is off: the message comes out of the chat until a backup is picked, then it is sent again.
          if (!message) return;
          if (!here()) {
            out.className = 'msg system';
            out.textContent = 'Their PC is off, so this was not sent. Open this chat again and send it once more to pick a backup.';
            backTyped(body.picture ? { url: body.picture, name: 'picture' } : null);
            continue;
          }
          out.previousElementSibling?.classList.contains('user') && out.previousElementSibling.remove();
          out.remove();
          backInBox(typedKey, message, body.picture ? { url: body.picture, name: 'picture' } : null);
          app.openBackup?.(data, message, typedKey, body.picture ?? null);
        }
        paintDoing();
      }
    }
    // The stream ended with no done or error (TOMLIN stopped, or the link to it went, mid-answer): the half answer is said
    // to be cut, and messages waiting behind it hold (failed) instead of going on after it.
    if (!ended && !ac.signal.aborted) {
      failed = 'it was cut off before it finished';
      if (here()) app.chatNote('The answer was cut off before it finished: TOMLIN or the link to it stopped. Open the chat again to see what was kept.');
    }
  } catch (error) {
    if (!ac.signal.aborted) {
      out.className = 'msg system';
      out.textContent = error.message;
      failed = error.message;
    }
  } finally {
    clearInterval(waitTick);
    ended = true;
    out.setAttribute('aria-busy', 'false');
    paintDoing();
    const sentTo = streams.get(key)?.liveId || chatId;
    // Stopped by Send now on a queued message: that stop is not a failed answer.
    const forNext = !!streams.get(key)?.forNext;
    streams.delete(key);
    syncSend();
    scroll();
    // Messages waiting in this chat go on one at a time: held (with Resume) when this answer failed or its message came back.
    const q = queues.get(key);
    if (q && sentTo !== key) {
      queues.delete(key);
      queues.set(sentTo, q);
    }
    const waiting = queues.get(sentTo);
    if (waiting?.items.length && failed && !again && !scanned && !forNext) queuePause(waiting, `The last answer did not come: ${failed}`);
    drawQueue();
    // The first message names a new chat, and a message moves it to the top of the list. Sent again (agreed, or "send
    // now anyway"): the chat the first try made is taken up first, so the message goes into it, not a second new chat.
    if (again === true || again === 'now' || scanned) {
      await app.afterSend?.(sentTo, chatId, who);
      // Sent again only into the chat it was typed in: another opened meanwhile is not sent to (outside audit I9, 17 Dec 2026).
      if ((app.chatId ?? '') !== sentTo || (!sentTo && hereKey() !== key)) return void app.chatNote(`Your message was not sent again, because another chat was opened meanwhile. Open the chat it was typed in and send it again: "${message.length > 80 ? message.slice(0, 80) + '…' : message}"`);
      send(message, from, again === true, again === 'now', scanned || body.scanOk === true, 0, null, body.picture ?? null);
    } else {
      if (again === 'reload') api(chatUrl(chatId)).then(r => { if (here()) showChat(r); }).catch(() => undefined);
      app.afterSend?.(sentTo, chatId, who);
      // Carry on by itself: never ahead of a message of the person's waiting in this chat's queue (that goes first).
      if (carryBy) carryOnBy(out, carryBy.rounds, carryBy.n, here() && !failed && !queues.get(sentTo)?.items.length, carryBy.why);
      kickQueue(sentTo);
      // A helper's line came into this chat while it answered: read now (after any queued message has started).
      if (helperLater.delete(sentTo)) setTimeout(() => void app.helperPosted?.(sentTo, true), 0);
    }
  }
}

$('#chat-form').addEventListener('submit', e => {
  e.preventDefault();
  // Sent from the Send to card: taken once, so nothing of it is left for the next message typed here.
  const card = { ...sentWith };
  Object.assign(sentWith, { from: '', asked: false });
  // A picture with no words is asked about as a whole.
  const message = input.value.trim() || (pendingPic ? 'What is in this picture?' : '');
  if (!message) return;
  // Sent from here: words left from a deleted chat are this chat's message now, not carried to the next chat opened.
  fromDeleted = null;
  // A Videographer's chat makes a clip of the words as typed (clips.js), with no chat model.
  if (app.isClipChat?.()) return void app.makeClip(message);
  // "find: words" opens Find in this chat with them (chatlog.js), where this chat keeps a log; it is not sent.
  if (/^\s*find\s*:\s*\S/i.test(message) && app.findInChat?.(message.replace(/^\s*find\s*:\s*/i, ''))) {
    input.value = '';
    return;
  }
  // Pictures are drawn in an artist's own chat, from the words as typed: "/image ..." here says who to ask.
  if (/^\/image\b/i.test(message)) {
    input.value = '';
    app.chatNote(app.artistPointer?.() ?? 'Pictures are drawn by an artist: open their chat and type what to draw.');
    return;
  }
  // A hire who lives on another PC answers there: nothing needs to be connected here. "remember: ..." is saved by the
  // app to the notebook, without a model.
  // The person in the chat on screen (the server's chosen "who" is whichever window chose last).
  const who = String(app.chatWho?.() ?? app.models?.settings?.who ?? '');
  // A picture asked for here ("can you draw a lighthouse", "make me a picture of…") needs no model: it is sent as it is,
  // and the server queues it for the artist in the person's own words, or says who draws and where. The same test as
  // the server's (public/lib/pictureask.js): the page's own looser one cleared ordinary messages ("draw a conclusion
  // from these figures", "show me the image dimensions") and never sent them (outside audit C04). With a picture in
  // the box it goes to a model that can look at it, as any message with a picture does.
  const picAsk = !pendingPic && !!pictureAsk(message);
  // The same test as the server's (src/memory.ts rememberCommand): "remember: ...", or "remember that ..." with no question in it.
  const remember = !who.startsWith('node:') && /^\s*remember\s*(for\s+(the\s+)?(whole\s+)?team\s*)?(:|\s-\s|\bthat\b(?![^?]*\?))/i.test(message);
  // The chat is answering (or a speed test holds it): the message waits in the queue above the box, picture and all.
  if (streamingHere() || testBlocks() || hereQueue()?.items.length) {
    const picture = pendingPic?.url ?? null;
    pendingPic = null;
    drawPic();
    enqueue(message, card.from, picture);
    return;
  }
  // A hire answers on their own brain (here or on a linked PC): the server checks it, and says so when it cannot.
  // A picture goes only to a model that can look at it: asked again now (the model may have changed since it was added).
  if (pendingPic) return void sendWithPicture(message, card, who, remember);
  if (app.status?.panes.chat.state !== 'connected' && !who.startsWith('node:') && !who.startsWith('staff:') && !remember && !picAsk) {
    connectThenSend(message, card);
    return;
  }
  input.value = withoutMessage(input.value, message);
  send(message, card.from);
});

/** Send with the picture waiting in the box: only when this chat's model can look at it; else why, and both stay. */
async function sendWithPicture(message, card, who, remember) {
  const pic = /** @type {NonNullable<typeof pendingPic>} */ (pendingPic);
  const typedIn = chatKey();
  const why = await picWhy();
  // Taken off, or another chat was opened meanwhile, which put this chat's box away with the words and the picture.
  if (pendingPic !== pic) {
    if (chatKey() !== typedIn) app.chatNote('Your message was typed in another chat, so it was not sent here: it is back in that chat\'s box.');
    return;
  }
  // The chat's key changed with the picture still in this box (a new chat given its id meanwhile): nothing is sent, and
  // the box is left alone (outside audit I8, 17 Dec 2026).
  if (chatKey() !== typedIn) return app.chatNote(`Your message was typed in another chat, so it was not sent here. Open that chat and send it again: "${message.length > 80 ? message.slice(0, 80) + '…' : message}"`);
  if (why) {
    pic.why = why;
    drawPic();
    return app.chatNote(why);
  }
  pendingPic = null;
  drawPic();
  if (app.status?.panes.chat.state !== 'connected' && !who.startsWith('node:') && !who.startsWith('staff:') && !remember) return void connectThenSend(message, card, pic);
  input.value = withoutMessage(input.value, message);
  send(message, card.from, false, false, false, 0, null, pic.url);
}

/**
 * The host with no model loaded: one press loads the model picked beside Connect and sends the
 * message, as a hire's model loads on Send. Nothing loads by itself: the press is the ask.
 * @param {string} message
 * @param {{ from: string, asked: boolean }} [card]
 * @param {{ url: string, name: string } | null} [pic]
 */
async function connectThenSend(message, card = { from: '', asked: false }, pic = null) {
  const p = panes.chat;
  const state = app.status?.panes.chat.state;
  // The chat it was typed in: a message not sent goes back into that chat's box, whichever chat is open by then.
  const typedIn = chatKey();
  // Not sent after all (still loading, no model, or Not now): the picture goes back in the box with the words, which
  // were never taken out of it (outside audit I15, 17 Dec 2026), in the chat it was typed in (outside audit C01).
  // The message is in its box while the question is up (typed there, or put there by Send to); once Yes takes it out it
  // is not, so a message not sent then goes back first, whatever was typed since (outside audit C01).
  let inBox = true;
  const keep = (note = '') => { backInBox(typedIn, message, pic, inBox); if (note) app.chatNote(note); };
  if (state === 'loading' || state === 'unloading') return keep(`The chat model is ${state === 'loading' ? 'still loading' : 'unloading'}: send again once it says Connected.`);
  const m = (app.models?.chat ?? []).find(x => x.id === p.model.value && x.installed !== false);
  if (!m) return keep('No chat model is on this PC yet, so nobody can answer. Get one under Settings, Models, then press Connect beside it.');
  const tight = m.fit?.level === 'no' ? ` It needs about ${gb(m.fit.need)} and only ${gb(m.fit.free)} is free, so it may make the PC very slow, or fail.` : '';
  // Max on in this chat and it can run: the load asks the linked PCs too, which takes minutes, so that is said and asked.
  const withMax = maxOn() && !maxWhy();
  const maxSaid = withMax ? ` Max is on in this chat, so it loads with the linked PCs lending when Max mode can use them for it (loads over the link took 3 to 16 minutes; else it loads as with Max off).` : '';
  // Send in the Send to card was the ask (it said a model loads first), unless the model does not fit or Max is on: that is asked.
  if (!(card.asked && !tight && !withMax) && !(await askHere($('#chat-ask'), `No model is loaded for this chat yet (nothing loads by itself).${tight}${maxSaid} Load ${m.name} and send your message?`, `Load ${m.name} and send`, 'Not now', !!tight))) return keep();
  // The message leaves the box; anything typed after it while the question was up stays. A box whose start was changed
  // while the question was up is left as it is (it stands for the message), and the message goes as first typed.
  if (chatKey() === typedIn) {
    if (!input.value.trim() || messageAtStart(input.value, message)) {
      input.value = withoutMessage(input.value, message);
      inBox = false;
    } else sentAsTyped(input.value, message);
  }
  await app.chatModelPicked?.(m.id);
  log.querySelector('.empty')?.remove();
  const mine = userBubble(message, /** @type {any} */ (pic?.url));
  const wait = el('div', { class: 'msg system', text: `Loading ${m.name}…` });
  log.append(mine, wait);
  log.scrollTop = log.scrollHeight;
  // Not loaded: the message goes back into its own chat's box. Another chat open by now keeps its own box (outside audit C01).
  const back = why => {
    mine.remove();
    const here = chatKey() === typedIn;
    backInBox(typedIn, message, pic, inBox);
    if (here) wait.textContent = `${why} Your message is back in the box.`;
    else {
      wait.remove();
      app.chatNote(`${why} Your message was typed in another chat: it is back in that chat's box.`);
    }
  };
  try {
    // Max on in this chat: asked for with the load (only a model that fits this PC alone is given Max mode; the server says why not).
    await loadModel(m.id, { device: /** @type {HTMLSelectElement} */ (p.device).value, threads: Number(/** @type {HTMLInputElement} */ (p.threads).value) || 0, ...(withMax ? { max: true } : {}) });
  } catch (err) {
    return back(`${m.name} did not load: ${err.message}`);
  }
  // Waits on the chat pane's own state, however long the load takes (a Max load over the link can pass 15 minutes): the
  // message is sent only once it says Connected, never to a model still loading.
  for (let i = 0; ; i++) {
    await new Promise(r => setTimeout(r, 500));
    await poll();
    const v = app.status?.panes.chat;
    if (v?.state === 'connected') break;
    if (v?.state === 'failed' || (v?.state === 'disconnected' && i > 6)) return back(`${m.name} did not load${v.error ? `: ${v.error}` : ''}.`);
    wait.textContent = `Loading ${m.name}${v?.stage ? `: ${v.stage}` : ''}…`;
  }
  mine.remove();
  wait.remove();
  // Another chat was opened while the model loaded: the message is not sent into it, and goes back into its own chat's box.
  if (chatKey() !== typedIn) {
    backInBox(typedIn, message, pic, inBox);
    return app.chatNote(`${m.name} is loaded, but your message was typed in another chat, so it was not sent here: it is back in that chat's box, to send there.`);
  }
  send(message, card.from, false, false, false, 0, null, pic?.url ?? null);
}
input.addEventListener('keydown', e => {
  // Enter that ends a word typed with an input method (Japanese, Chinese, Korean ...) picks the word, never sends.
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('#chat-form').requestSubmit();
  }
});
// Stop ends the open chat's own answer; one running in another chat carries on.
// A new chat's id comes with the answer's first word from the server: a Stop pressed before that is sent once it comes
// (sent as '' it would stop the blog writer instead).
stopBtn.addEventListener('click', () => {
  const s = streams.get(hereKey());
  const id = s?.liveId || app.chatId || '';
  if (!id) {
    if (s) s.stopAsked = true;
    return;
  }
  // A refused Stop is said: the button would look as if it did nothing while the model works on.
  api('/api/chat/stop', { chatId: id }).catch(error => {
    if ((streams.get(hereKey())?.liveId || app.chatId || '') === id) app.chatNote(`Not stopped: ${error.message}`);
  });
});
// Clear this chat (in its … window): asked on the page first, and a refusal is said, not hidden.
const clearBtn = $('#chat-clear');
clearBtn.addEventListener('click', () => {
  const row = $('#chat-clear-actions');
  const back = () => row.replaceChildren(clearBtn);
  const yes = el('button', { class: 'btn danger', type: 'button', text: 'Clear it for good' });
  yes.addEventListener('click', async () => {
    yes.disabled = true;
    let held = null;
    const heldKey = hereKey();
    try {
      const cleared = app.chatId ?? '';
      // Its queued messages are taken out first: a stopped answer sends the next one when it ends, and that one would
      // land in the chat while it is cleared. They come back if nothing was cleared.
      held = queues.get(heldKey) ?? null;
      queues.delete(heldKey);
      drawQueue();
      streams.get(hereKey())?.ac.abort();
      await api('/api/chat/clear', { chatId: cleared });
      // Drawn again from the server: the chat's documents stay (and are still read), so their bar stays too.
      const again = cleared ? await api(chatUrl(cleared)).catch(() => null) : null;
      if ((app.chatId ?? '') === cleared) again ? showChat(again) : drawChat([]);
      back();
      $('#chat-menu').close();
    } catch (err) {
      if (held && !queues.has(heldKey)) {
        queues.set(heldKey, held);
        drawQueue();
      }
      back();
      $('#chat-menu-fault').textContent = 'Nothing was cleared: ' + err.message;
      $('#chat-menu-fault').hidden = false;
    }
  });
  row.replaceChildren(el('span', { class: 'hint', text: 'Clear this chat for good?' }), yes, el('button', { class: 'btn quiet', type: 'button', text: 'Keep the messages', onclick: back }));
  yes.focus();
});
// The window opens with the plain button, whatever was left showing.
app.resetClear = () => $('#chat-clear-actions').replaceChildren(clearBtn);
$('#chat-menu').addEventListener('close', app.resetClear);

// ---- Help: which model (the Help button, and "Which model?" under each pane) ----
// Each cell carries its column's name, so a phone can show the rows as cards (style.css).
for (const table of document.querySelectorAll('.help-table')) {
  const names = [...table.querySelectorAll('thead th')].map(th => th.textContent);
  for (const row of table.querySelectorAll('tbody tr')) [...row.children].forEach((cell, i) => cell.setAttribute('data-label', names[i] ?? ''));
}
/** Help is a page, like Models (it was a window): it opens at the part asked for, or at the top. */
/** What each newer kind's card says the model wants (src/permits.ts). */
const PERMIT_WORDS = {
  screen: 'wants to look at a window on your list',
  machine: 'wants to read the laptop helper',
  git: 'wants to read git in this chat\'s folder',
  notes: 'wants to keep notes in this chat\'s folder',
  subagent: 'asks',
  focus: 'wants to bring a window to the front',
  input: 'wants to click or type',
  run: 'wants to run a command',
  edit: 'wants to change a file',
  download: 'wants to download a file',
  mcp: 'wants to use an MCP tool',
};

/**
 * A new card's buttons wait a moment before they take a click (TL-17): a double-click on one card, or a click just as a
 * second card takes its place, does not answer a card nobody has read.
 */
const CARD_READ_MS = 700;
function readFirst(card) {
  const buttons = [...card.querySelectorAll('.permit-answers button')];
  for (const b of buttons) b.disabled = true;
  setTimeout(() => { for (const b of buttons) if (!card.dataset.answered) b.disabled = false; }, CARD_READ_MS);
  return card;
}

/** Why a card is shown although the kind is allowed: the answer read text that looked like orders for an AI. */
const heldLine = why => el('p', { class: 'permit-held', text: `Asked again: ${why}. Allow it only if you asked for this yourself.` });

/**
 * The card for a newer kind. Ask each time (`data.each`): this one action, Allow once or Don't allow, nothing kept.
 * Otherwise: once for this answer, always (Allowed in Settings), or no. A click shows the last look at the window
 * with a ring where it would land; a command shows its exact text. A helper's card (`data.helper`) is its own short
 * look: helperAsk. `answerWith(answer, picks)`: picks only when the person changed a helper.
 */
function tierCard(data, answerWith) {
  if (data.kind === 'subagent' && data.helper && typeof data.helper === 'object') return helperAsk(data, answerWith);
  const said = el('span', { class: 'hint', role: 'status' });
  const card = el('div', { class: 'permit' });
  const buttons = () => /** @type {NodeListOf<HTMLButtonElement>} */ (card.querySelectorAll('.permit-answers button'));
  const answered = async (a) => {
    card.dataset.answered = '1';
    // Answered: the floating "Waiting for your OK" note goes at once, not only when the card runs out.
    card.querySelector('.permit-wait')?.remove();
    for (const b of buttons()) b.disabled = true;
    try {
      const r = await answerWith(a);
      said.textContent = r?.followUp ? 'Allowed: a follow-up answer below does it.' : a === 'no' ? 'Not allowed: nothing was done.' : 'Allowed. Working…';
    } catch (err) {
      said.textContent = err.message;
      // Not taken: the answer still waits, so the buttons can be pressed again.
      delete card.dataset.answered;
      for (const b of buttons()) b.disabled = false;
    }
  };
  const answer = (a, words, primary) => el('button', { class: primary ? 'btn primary' : 'btn quiet', type: 'button', text: words, onclick: () => answered(a) });
  card.append(el('p', { text: `${data.who} ${PERMIT_WORDS[data.kind]}: ${data.what}.` }));
  if (data.held) card.append(heldLine(data.held));
  if (data.detail) card.append(el('pre', { class: 'permit-detail', text: String(data.detail) }));
  if (data.image && data.mark) {
    // The picture is the last look at that window; the ring is where the click would land.
    const mark = el('span', { class: 'permit-mark' });
    mark.style.left = `${(100 * data.mark.x / data.mark.w).toFixed(2)}%`;
    mark.style.top = `${(100 * data.mark.y / data.mark.h).toFixed(2)}%`;
    card.append(el('div', { class: 'permit-shot' }, el('img', { src: `data:image/png;base64,${data.image}`, alt: 'The window as it was last looked at, with a ring where the click would land' }), mark));
  }
  card.append(
    el('div', { class: 'row permit-answers' },
      answer('once', data.each ? 'Allow this once' : 'Allow for this answer', true),
      ...(data.each ? [] : [answer('always', 'Always allow')]),
      answer('no', 'Don\'t allow')),
    said,
    // B10: how long the answer waits for it, floating at the foot of the chat while it waits.
    data.note ? el('p', { class: 'permit-wait', role: 'status', text: String(data.note) }) : '',
    el('p', { class: 'hint', text: data.each ? 'Asked for every action of this kind. Change it in Settings, Chat permissions.' : 'Asked once in each answer. Change it in Settings, Chat permissions.' }));
  return readFirst(card);
}

/**
 * A helper's card, short: for each task the helper (face, name, PC, model, whether its model is loaded) and the task's
 * title with its whole task folded under it; Allow, Always allow (not when asked each time), Don't allow, and Change
 * helper when there are others to pick; then one small line: how long it waits for the OK, and where that is set.
 * Several tasks asked at once (`helper.others`) are one line each, opened for the rest. Change helper opens small staff
 * cards for each task (the card's `choices`); a pick changes that task's line, and Allow sends it (`picks`, by the
 * task's place: 0 the first, then the others in order). A pick refused (409) is said on the card, to answer again.
 */
function helperAsk(data, answerWith) {
  const h = data.helper;
  const tasks = [h, ...(Array.isArray(h.others) ? h.others : [])].filter(t => t && typeof t === 'object');
  const many = tasks.length > 1;
  /** The helper shown for each task: the card's own, or the one picked. */
  const shown = tasks.map(t => ({ staff: t.staff ?? { id: '', name: '' }, pc: t.pc, model: t.model, state: t.state, eta: t.eta, web: !!t.web }));
  /** @type {Record<string, string>} */
  const picks = {};
  const said = el('span', { class: 'hint', role: 'status' });
  const card = el('div', { class: 'permit helper-ask' });
  const face = who => {
    const initials = helperInitials(who?.name || who?.id);
    return app.avatar ? app.avatar(`staff:${who?.id ?? ''}`, initials) : el('span', { class: 'rail-avatar', 'aria-hidden': 'true', text: initials });
  };
  const whoLine = i => el('span', { class: 'helper-ask-who' }, face(shown[i].staff),
    el('strong', { text: shown[i].staff.name || shown[i].staff.id || 'Helper' }),
    ...helperAskParts({ ...shown[i], tps: null, busy: '' }).map(p => el('span', { class: 'helper-ask-part', text: ` · ${p}` })));
  const titleOf = t => String(t.title || helperFirstLine(t.task, 60) || 'A task');
  /** Each task's line, drawn again when its helper is changed. */
  const lines = tasks.map(() => el('div', { class: 'helper-ask-task' }));
  const drawLine = i => {
    const t = tasks[i];
    const full = el('pre', { class: 'helper-ask-full', text: String(t.task ?? '') });
    if (many) {
      // One line a task: face, name, PC and title; opened, its model's state and the whole task.
      const pc = shown[i].pc?.name || shown[i].pc?.id || '';
      lines[i].replaceChildren(el('details', { class: 'helper-ask-fold' },
        el('summary', {}, face(shown[i].staff), el('strong', { text: shown[i].staff.name || shown[i].staff.id || 'Helper' }),
          pc ? el('span', { class: 'helper-ask-part', text: ` · ${pc}` }) : '', el('span', { class: 'helper-ask-title', text: ` · ${titleOf(t)}` })),
        el('p', { class: 'helper-ask-line' }, whoLine(i)), full));
    } else {
      lines[i].replaceChildren(el('p', { class: 'helper-ask-line' }, whoLine(i)),
        el('details', { class: 'helper-ask-fold' },
          el('summary', {}, el('span', { class: 'helper-ask-title', text: titleOf(t) }), el('span', { class: 'helper-ask-show', text: ' · Show full task' })),
          full));
    }
  };
  tasks.forEach((_, i) => drawLine(i));
  const choicesOf = t => (Array.isArray(t.choices) ? t.choices : []).filter(c => c && typeof c === 'object' && c.staff?.id);
  const canChange = data.held ? false : tasks.some(t => choicesOf(t).some(c => c.staff.id !== t.staff?.id));
  const picker = el('div', { class: 'helper-pick', hidden: true });
  const drawPicker = () => {
    picker.replaceChildren(...tasks.flatMap((t, i) => {
      const choices = choicesOf(t);
      if (!choices.length) return [];
      return [
        many ? el('p', { class: 'helper-pick-for', text: `For ${titleOf(t)}:` }) : '',
        el('div', { class: 'helper-pick-row', role: 'group', 'aria-label': `Helpers for ${titleOf(t)}` }, ...choices.map(c => {
          const on = c.staff.id === shown[i].staff.id;
          return el('button', {
            class: `helper-choice${on ? ' is-on' : ''}${c.busy ? ' is-busy' : ''}`, type: 'button', 'aria-pressed': String(on),
            title: c.group ? `Tools: ${c.group}` : '',
            onclick: () => {
              shown[i] = { staff: c.staff, pc: c.pc, model: c.model, state: c.state, eta: c.eta, web: !!t.web };
              if (c.staff.id === t.staff?.id) delete picks[String(i)];
              else picks[String(i)] = String(c.staff.id);
              said.textContent = '';
              drawLine(i);
              drawPicker();
            },
          }, face(c.staff),
          el('span', { class: 'helper-choice-text' },
            el('strong', { text: c.staff.name || c.staff.id }),
            el('span', { class: 'helper-choice-sub', text: helperAskParts({ ...c, web: false }).join(' · ') })));
        })),
      ];
    }));
  };
  const buttons = () => /** @type {NodeListOf<HTMLButtonElement>} */ (card.querySelectorAll('.permit-answers button'));
  const answered = async (a) => {
    card.dataset.answered = '1';
    card.querySelector('.permit-wait')?.remove();
    for (const b of buttons()) b.disabled = true;
    try {
      // A pick goes with an Allow only; with Don't allow there is nothing to send it to.
      const r = await answerWith(a, a !== 'no' && Object.keys(picks).length ? { ...picks } : null);
      said.textContent = r?.followUp ? 'Allowed: a follow-up answer below does it.' : a === 'no' ? 'Not allowed: nothing was done.' : 'Allowed. Working…';
      picker.hidden = true;
    } catch (err) {
      // A pick refused (that helper cannot take it now), or no answer from TOMLIN: said here, to answer again.
      said.textContent = err.message;
      delete card.dataset.answered;
      for (const b of buttons()) b.disabled = false;
    }
  };
  const answer = (a, words, primary) => el('button', { class: primary ? 'btn primary' : 'btn quiet', type: 'button', text: words, onclick: () => answered(a) });
  const change = el('button', { class: 'btn quiet', type: 'button', text: 'Change helper', 'aria-expanded': 'false' });
  change.onclick = () => {
    picker.hidden = !picker.hidden;
    change.setAttribute('aria-expanded', String(!picker.hidden));
    if (!picker.hidden) drawPicker();
  };
  const settings = el('button', { class: 'link', type: 'button', text: 'Settings, Chat permissions', onclick: () => app.openPermissions?.() });
  card.append(
    ...lines,
    data.held ? heldLine(data.held) : '',
    el('div', { class: 'row permit-answers' },
      answer('once', 'Allow', true),
      ...(data.each || data.held ? [] : [answer('always', 'Always allow')]),
      answer('no', 'Don\'t allow'),
      canChange ? change : ''),
    picker,
    said,
    // The one small line: how long the answer waits for the OK. It goes once a button is pressed or the card runs out.
    el('p', { class: 'hint permit-wait helper-ask-wait', role: 'status' }, `${helperWaits(Number(data.wait) || 0)} (`, settings, ')'));
  return readFirst(card);
}

/** The files the answer changed: Undo puts one back as it was (the model's version is kept as its .bak). */
function undoCard(chatId, paths) {
  const card = el('div', { class: 'permit undo' }, el('p', { text: 'Files this answer changed:' }));
  for (const path of paths) {
    const said = el('span', { class: 'hint', role: 'status' });
    const btn = el('button', { class: 'btn quiet', type: 'button', text: 'Undo', title: `Puts ${path} back as it was before this answer`, onclick: async () => {
      btn.disabled = true;
      try {
        said.textContent = (await api('/api/chat/undo', { chatId, path })).said;
        app.onFilesSaved?.();
      } catch (err) {
        said.textContent = err.message;
        btn.disabled = false;
      }
    } });
    card.append(el('div', { class: 'row' }, el('span', { text: path }), btn, said));
  }
  return card;
}

/**
 * What changed, under an answer that made a save point in its project (src/savepoints.ts): the files it changed, each
 * line by line (new lines green, gone ones red), against the save point before it. Read only.
 * Also on a project's page, under each of its Recent changes (projectpage.js), with the project in place of the chat.
 * @param {string | { project: string }} where the chat's id, or the project
 * @param {string} id the save point
 * @param {(said: string) => void} [putBackDone] told after a Put back, with what was said (the project's page reads its
 *   Recent changes again: a put back makes save points of its own)
 */
function whatChanged(where, id, putBackDone) {
  const asked = typeof where === 'string' ? { chatId: where } : where;
  const thing = typeof where === 'string' ? 'answer' : 'save point';
  const kindWord = { new: 'new', gone: 'deleted', changed: 'changed', left: 'no longer kept' };
  const lineClass = { '+': 'd-add', '-': 'd-del', '…': 'd-skip', ' ': '' };
  /** @type {any} */
  let loaded = null;
  const load = async () => (loaded ??= await api('/api/savepoints/change', { ...asked, id }));
  const said = el('span', { class: 'hint', role: 'status' });
  const ask = el('div', { hidden: true });
  const revert = el('button', { class: 'link', type: 'button', text: 'Revert files', title: `Puts every file this ${thing} changed back as it was before it (it can be undone)` });
  const see = el('button', { class: 'link', type: 'button', text: 'See file changes', title: `The files this ${thing} changed, line by line` });
  /**
   * Put back: one file, or all this answer changed, as before it. Undoable: TOMLIN makes save points around it. Asks
   * first when putting back takes a file away (one that was new in this save point); what it did is said beside the link.
   * @param {string} path one file; '' for all
   * @param {HTMLButtonElement} b the button pressed
   * @param {HTMLElement} sayIn where it is said
   * @param {HTMLElement} askIn where it is asked
   */
  const putBack = async (path, b, sayIn, askIn) => {
    b.disabled = true;
    sayIn.textContent = '';
    try {
      const c = await load();
      const w = putBackWords(c.files, c.answer !== false, path);
      if (w.ask && !(await askHere(askIn, w.ask, w.yes))) return void (b.disabled = false);
      sayIn.textContent = (await api('/api/savepoints/putback', { ...asked, id, ...(path ? { path } : {}) })).said;
      putBackDone?.(sayIn.textContent);
      app.onFilesSaved?.();
    } catch (err) {
      sayIn.textContent = /** @type {Error} */ (err).message;
      b.disabled = false;
    }
  };
  revert.addEventListener('click', () => putBack('', revert, said, ask));
  see.addEventListener('click', async () => {
    const dlg = /** @type {HTMLDialogElement} */ ($('#filechg-dlg'));
    const body = $('#filechg-body');
    $('#filechg-title').textContent = `File changes — this ${thing}`;
    body.replaceChildren(el('p', { class: 'hint', text: 'Reading the save point…' }));
    if (!dlg.open) dlg.showModal();
    try {
      const c = await load();
      if (c.files.length === 1) revert.textContent = 'Revert file';
      const dSaid = el('span', { class: 'hint', role: 'status' });
      const dAsk = el('div', { hidden: true });
      const all = el('button', { class: 'btn quiet', type: 'button', text: c.files.length === 1 ? 'Revert file' : 'Revert all', title: putBackWords(c.files, c.answer !== false, '').title });
      all.addEventListener('click', () => putBack('', all, dSaid, dAsk));
      // The save point's own note: files changed since the last one that were not this answer's (by hand, another program).
      const also = String(c.message ?? '').split('\n\n').slice(1).join(' ').trim();
      body.replaceChildren(...(c.files.length ? [
        also ? el('p', { class: 'hint', text: `${also} Revert all puts those back too.` }) : '',
        el('div', { class: 'row changes-top' }, all, dSaid), dAsk,
        ...c.files.map(f => {
          const fSaid = el('span', { class: 'hint', role: 'status' });
          const fAsk = el('div', { hidden: true });
          const one = el('button', { class: 'btn quiet', type: 'button', text: 'Revert file', title: putBackWords(c.files, c.answer !== false, f.path).title });
          one.addEventListener('click', () => putBack(f.path, one, fSaid, fAsk));
          return el('section', { class: 'changes-file' },
            el('div', { class: 'row' }, el('strong', { text: `${f.path} (${kindWord[f.kind]})` }), c.files.length > 1 && f.kind !== 'left' ? one : null, fSaid), fAsk,
            // Each line is its own line: it ends with a line break of its own, so copying it keeps them apart too.
            f.lines ? el('pre', { class: 'diff' }, ...f.lines.map(l => el('span', { class: lineClass[l.kind], text: `${l.kind === '…' ? '… ' : `${l.kind} `}${l.text}\n` }))) : el('p', { class: 'hint', text: f.why }));
        }),
      ] : [el('p', { class: 'hint', text: 'No file changes in this save point.' })]));
    } catch (err) {
      body.replaceChildren(el('p', { class: 'hint', text: /** @type {Error} */ (err).message }));
    }
  });
  return el('div', { class: 'what-changed-row' }, el('div', { class: 'what-changed-links' }, see, el('span', { class: 'sep', 'aria-hidden': 'true', text: '|' }), revert, said), ask);
}

/** Findings the answer suggested: each is kept only when its Save is pressed (research/findings.md in the chat's folder). */
function findingsCard(chatId, findings) {
  const card = el('div', { class: 'permit findings' }, el('p', { text: 'Suggested findings (not saved unless you press Save):' }));
  for (const f of findings) {
    const said = el('span', { class: 'hint', role: 'status' });
    const btn = el('button', { class: 'btn quiet', type: 'button', text: 'Save', onclick: async () => {
      btn.disabled = true;
      try {
        const r = await api('/api/chat/finding', { chatId, id: f.id });
        said.textContent = `Saved in ${r.path}.`;
      } catch (err) {
        said.textContent = err.message;
        btn.disabled = false;
      }
    } });
    card.append(el('div', { class: 'row' }, el('span', { text: f.source ? `${f.text} (${f.source})` : f.text }), btn, said));
  }
  return card;
}

function openHelp(part) {
  // A window open over the page would cover it (the ? buttons in windows open Help too).
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) d.close();
  setView('help');
  // Help is a folder of pages (public/help/), shown in a frame: no part keeps the page the person was reading, and an
  // old section name (data-help="help-images") goes to where that section lives now (help/help.js, topics.js aliases).
  const frame = $('#help-frame');
  if (frame) {
    if (part && part !== 'help-title') frame.src = `help/index.html?go=${encodeURIComponent(part)}`;
    else if (!frame.getAttribute('src')) frame.src = 'help/index.html';
  }
}
app.openHelp = openHelp;
document.addEventListener('click', e => {
  const opener = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest?.('[data-help]'));
  if (opener) openHelp(opener.dataset.help);
});

// "Open the log" in Help (PLAN F10 G8): today's log file in Notepad, or the logs folder when today has none.
$('#log-open').addEventListener('click', async () => {
  try {
    $('#log-said').textContent = (await api('/api/keep', { do: 'open-log' })).said;
  } catch (err) {
    $('#log-said').textContent = err.message;
  }
});

// "Report a problem" (src/report.ts): the text is made on this PC and shown whole; nothing is sent. Open on GitHub only
// opens the project's new-issue page in the browser (the person signs in and presses Submit there).
const reportDlg = $('#report-dlg');
let reportTitle = '';
const reportSay = text => { $('#report-said').textContent = text; };
app.openReport = (fault = '', model = '') => {
  reportDlg.dataset.fault = fault;
  reportDlg.dataset.model = model;
  $('#report-text-row').hidden = true;
  $('#report-actions').hidden = true;
  reportSay('');
  reportDlg.showModal();
};
$('#report-open').addEventListener('click', () => app.openReport());

/**
 * Download report (.zip) (src/reportzip.ts): a summary and the last 5 days of logs, made on this PC with names and
 * addresses taken out, saved by the browser as a file. Nothing is sent anywhere. `pc`: a linked PC's id, for that PC
 * alone (its warning-sign window, pcs.js); `say` shows what is happening beside the button.
 * @param {{ note?: string, fault?: string, pc?: string }} ask
 * @param {(text: string) => void} say
 */
app.downloadReport = async (ask, say) => {
  if (app.lockShown) return say('TOMLIN is locked.');
  say('Making the zip: each linked PC is asked for its log, so this can take a minute...');
  let res;
  try {
    res = await fetch(`/api/report/zip${ask.pc ? `?pc=${encodeURIComponent(ask.pc)}` : ''}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: ask.note ?? '', fault: ask.fault ?? '' }) });
  } catch {
    return say('TOMLIN is not answering, so the zip was not made. Try again in a moment.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return say(data.error?.message ?? data.error ?? `The zip was not made: TOMLIN answered ${res.status}.`);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'tomlin-report.zip';
  const a = el('a', { href: URL.createObjectURL(await res.blob()), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  say(`Saved as "${name}" (in Downloads). Open it to check before you share it.`);
};
$('#report-zip').addEventListener('click', async () => {
  const button = $('#report-zip');
  button.disabled = true;
  try {
    await app.downloadReport({ note: $('#report-note').value, fault: reportDlg.dataset.fault || '' }, reportSay);
  } finally {
    button.disabled = false;
  }
});
$('#report-make').addEventListener('click', async () => {
  reportSay('Making the report...');
  try {
    const r = await api('/api/report', { note: $('#report-note').value, fault: reportDlg.dataset.fault || '', model: reportDlg.dataset.model || '' });
    reportTitle = r.title;
    $('#report-text').value = r.body;
    $('#report-text-row').hidden = false;
    $('#report-actions').hidden = false;
    $('#report-github').disabled = !r.repo;
    reportSay(r.repo ? 'Read it, change anything you like, then send it from here.' : 'This copy of TOMLIN does not know the project page, so use Copy.');
  } catch (err) {
    reportSay(err.message);
  }
});
$('#report-github').addEventListener('click', async () => {
  try {
    const r = await api('/api/report', { edited: { title: reportTitle, body: $('#report-text').value } });
    if (!r.url) return reportSay('This copy of TOMLIN does not know the project page, so use Copy.');
    window.open(r.url, '_blank', 'noopener');
    reportSay(r.cut ? 'The page opened with the start of the report. Press Copy and paste the whole report into it.' : 'The page opened in your browser. Press Submit there to send it.');
  } catch (err) {
    reportSay(err.message);
  }
});
$('#report-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#report-text').value);
    reportSay('Copied.');
  } catch {
    $('#report-text').select();
    reportSay('Press Ctrl+C to copy the selected text.');
  }
});

// ---- Profile photo of the open chat's person (faces.js draws it): left of the chat model ----
const avatar = $('#chat-avatar');
// The photo says how to set one: a picture from an artist's chat (the pictures live there now, not beside the chat).
avatar.addEventListener('click', () => {
  app.chatNote('To set a profile photo: open an artist\'s chat, click a picture, then press "Set as profile photo" and pick whose photo it is.');
});

// Every window has its title and an X at the top right in a bar that stays at the top while the window scrolls (the
// Close or Cancel at the bottom stays too, and names the X). Windows that already have the bar (Staff) are left as they are.
for (const h of document.querySelectorAll('dialog > .help-body > h2:first-child')) {
  const dlg = /** @type {HTMLDialogElement} */ (h.closest('dialog'));
  // A centred pop-up (Move, Fire) asks one thing: its own buttons close it, no bar on top.
  if (dlg.classList.contains('ask-pop')) continue;
  const last = dlg.querySelector('.help-body > form[method="dialog"]:last-child button');
  const top = el('div', { class: 'dlg-top' });
  h.replaceWith(top);
  const word = last?.textContent?.trim() || 'Close';
  top.append(h, el('form', { method: 'dialog' }, el('button', { class: 'btn quiet dlg-x', type: 'submit', text: '✕', title: word, 'aria-label': word })));
}
