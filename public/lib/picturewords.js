// @ts-check
// Words and small answers about pictures: where a picture in progress shows (images.js), the line for styles with
// no sample (stylepick.js), what a list put in the queue says (queue.js), what a picture being drawn is doing and a
// linked artist's model (images.js), and the pictures pane's head (chats.js).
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

/**
 * What the picture being drawn is doing now, in words. `timeOf` is images.js's secondsText and `modeNames` its
 * MODE_NAME, read by name when not given.
 * @param {any} j
 * @param {(seconds: number) => string} [timeOf]
 * @param {Record<string, string>} [modeNames]
 */
function jobStateText(j, timeOf, modeNames) {
  const pic = j.count > 1 ? `picture ${Math.max(1, j.image)} of ${j.count}` : 'the picture';
  // Decoding past its usual time (0 left): said so, in place of a time that no longer moves.
  const late = j.state === 'decoding' && j.etaSeconds === 0;
  const eta = late ? ' · taking longer than usual (the graphics card may be shared with another model)' : j.etaSeconds != null ? ` · about ${(timeOf ?? secondsText)(j.etaSeconds)} left` : '';
  switch (j.state) {
    case 'queued': return `Waiting for the picture before it${j.queued ? ` (${j.queued} waiting)` : ''}`;
    case 'starting': return j.note ?? 'Starting';
    case 'drawing': return `Drawing ${pic} · step ${j.step} of ${j.steps}${j.perStep ? ` (${j.perStep.toFixed(1)} s a step)` : ''}${eta}`;
    case 'decoding': return `Turning ${j.count > 1 ? 'the drafts' : 'it'} into pixels${eta}`;
    case 'finishing': return (modeNames ?? MODE_NAME)[j.mode] === 'Icon' ? 'Cutting out the background and centring' : 'Resizing and saving';
    default: return '';
  }
}

/**
 * The box for an artist whose first choice is on a linked PC, in words: `local` is the artist's row (GET /api/staff),
 * `choice` that PC's model among the hire choices (none: the model is no longer lent, or the PC is backups only).
 * @param {{ name: string; pcName?: string; model: string }} local
 * @param {{ name?: string } | null | undefined} choice
 * @returns {{ label: string; model: string; line: string }}
 */
function nodeArtistWords(local, choice) {
  // Named in words, as a chat names its model and PC: it was a list that could not be opened (one fixed choice).
  const modelName = String(choice?.name ?? 'the picture model loaded there');
  const where = `${local.name} draws on ${local.pcName ?? 'a linked PC'}`;
  // The PC is named in the label, so it is cut from the model's name and the state in the last brackets is kept:
  // 'DreamShaper 8 on "Worker PC" (loaded there)' reads "DreamShaper 8 (loaded there)". An older PC's name has the
  // other shape, 'On "Worker PC": the model it has loaded (now DreamShaper 8)': its words after the PC are kept whole.
  const older = /^On\s+".*":\s+(.+)$/.exec(modelName)?.[1];
  const state = /\(([^)]*)\)\s*$/.exec(modelName)?.[1];
  return {
    label: `${where}:`,
    model: older ?? `${modelName.replace(/\s+on\s+".*$/, '')}${state ? ` (${state})` : ''}`,
    line: `Pictures are drawn there and come back here.${/:[^:]+:/.test(local.model) ? ' The model loads there when asked; while it draws for someone else, yours waits.' : " If it has no picture model loaded, this PC's is used."}`,
  };
}

/**
 * The pictures pane's head for the open chat (null: none) and who it is with (none: they left, or nobody is picked).
 * An artist's chat is the pictures pane; anyone else's is the chat. The heading is who the chat is with, as in a chat
 * with anyone else (it was the prompt's first words, with the name only in the small line under it); the chat's own
 * title follows in the line under it.
 * @param {{ title?: string } | null | undefined} chat
 * @param {{ kind?: string; name: string; role: string; model: string; pc: string } | null | undefined} person
 * @returns {{ artist: boolean; title: string; under: string; promptLabel: string }}
 */
function picturesHead(chat, person) {
  const artist = person?.kind === 'image';
  return {
    artist,
    title: artist ? person.name : chat?.title ?? 'Pictures',
    under: artist ? `${chat?.title ? `${chat.title} · ` : ''}${person.role.replace(/ · draws what you ask$/, '')} · ${person.model} on ${person.pc} · draws your words just as you type them` : '',
    promptLabel: artist ? `What should ${person.name.split(/\s+/)[0]} draw?` : 'What to draw',
  };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { progressHere, missingLine, listAdded, jobStateText, nodeArtistWords, picturesHead });
