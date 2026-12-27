// @ts-check
// The messages waiting to be sent in a chat that is still answering: added, edited in place, cancelled, and handed out
// one at a time in order. A failed answer pauses the queue until Resume. A plain script for the page, which Node can
// import too: its names are put on globalThis at the end.
'use strict';

/**
 * @typedef {{ id: number, message: string, from: string, picture: string | null, draft?: string }} QueuedMessage
 * `draft`: the page's words while the message is open in its Edit box (chatview.js); the queue holds at it until Save or Back.
 * @typedef {{ items: QueuedMessage[], paused: boolean, why: string, next: number }} SendQueue
 */

/** A new, empty queue. */
const newSendQueue = () => /** @type {SendQueue} */ ({ items: [], paused: false, why: '', next: 1 });

/** Adds a message at the end; its picture (a data: URL) and where it came from go with it unchanged. Returns the item. */
function queueAdd(q, message, from = '', picture = null) {
  const item = { id: q.next++, message, from, picture };
  q.items.push(item);
  return item;
}

/** Changes a waiting message's words in place (its place, picture and source stay). False when it is gone or empty. */
function queueEdit(q, id, message) {
  const item = q.items.find(i => i.id === id);
  if (!item || !String(message).trim()) return false;
  item.message = String(message).trim();
  return true;
}

/** Takes a waiting message out. False when it was not there. */
function queueCancel(q, id) {
  const at = q.items.findIndex(i => i.id === id);
  if (at < 0) return false;
  q.items.splice(at, 1);
  return true;
}

/** Moves a waiting message to the front (Send now). */
function queueFront(q, id) {
  const at = q.items.findIndex(i => i.id === id);
  if (at < 0) return false;
  q.items.unshift(...q.items.splice(at, 1));
  return true;
}

/** The next message to send, taken off the queue; null when it is empty or paused (a failed answer, until Resume). */
function queueTake(q) {
  return q.paused ? null : (q.items.shift() ?? null);
}

/** Holds the queue, with why (said beside Resume). */
function queuePause(q, why) {
  q.paused = true;
  q.why = String(why ?? '');
}

/** Lets the queue go on. */
function queueResume(q) {
  q.paused = false;
  q.why = '';
}

/** A waiting message's first line for the list, cut at `max` letters. */
function queueLine(item, max = 80) {
  const line = String(item.message).split(/\r?\n/).find(l => l.trim())?.trim() ?? '';
  const more = String(item.message).trim().includes('\n') || line.length > max;
  return line.length > max ? `${line.slice(0, max - 1)}…` : more ? `${line} …` : line;
}

/**
 * The messages typed for the queue's Add to the queue box: one message per line, each line its own message with its own
 * words, in the order typed; empty lines are left out.
 * @param {string} text
 * @returns {string[]}
 */
function queueLinesOf(text) {
  return String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { newSendQueue, queueAdd, queueEdit, queueCancel, queueFront, queueTake, queuePause, queueResume, queueLine, queueLinesOf });
