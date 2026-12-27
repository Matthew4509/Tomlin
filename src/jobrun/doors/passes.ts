// Doors of the network door for guest passes (src/guestpass.ts): a guest whose pass ended asks for more time, the host
// that made the pass answers, and a host sends its passes for this PC.
import { randomBytes } from 'node:crypto';
import { hostLog } from '../../pclog.ts';
import * as guestpass from '../../guestpass.ts';
import { d } from '../shared.ts';
import { int } from '../../bodyfields.ts';
import type { Door } from './door.ts';

// An expired guest asks its host for more (src/guestpass.ts): only a guest link whose pass expired gets here (the
// check above), one request waiting at a time, 10 minutes apart, 5 a day, plain text of 200 characters at most.
export const passAsk: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  const { workerJson, saveShare } = n;
  const pass = guest ? guestpass.passOf(n.shareState, who) : undefined;
  if (!pass) return workerJson(res, 403, { error: 'only a guest whose pass ended can ask for more time.' });
  const text = guestpass.cleanAskText(body.text);
  if (!text) return workerJson(res, 400, { error: 'write a few words for the owner first.' });
  const why = guestpass.askWhy(n.shareState.passAsks ?? [], who.hash);
  if (why) return workerJson(res, 409, { error: `${why}.` });
  const asked: guestpass.PassAsk = { id: randomBytes(4).toString('hex'), link: who.hash, name: who.name, passId: pass.id, ...(pass.by ? { by: pass.by } : {}), expired: guestpass.linkEnds(who, pass) ?? new Date().toISOString(), text, at: new Date().toISOString() };
  n.shareState.passAsks = guestpass.keepAsks([...(n.shareState.passAsks ?? []), asked]);
  await saveShare();
  if (!pass.by) d.onPassAsk?.('', who.name);
  return workerJson(res, 200, { ok: true, state: 'waiting' });
};

// The host that made a guest's pass answers its request: renew the same link, deny with a reason, or block it.
export const passAnswer: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, saveShare, keepOf } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only the host that made the pass can answer.' });
  const q = (n.shareState.passAsks ?? []).find(a => a.id === body.id);
  if (!q || q.by !== keepOf(who)) return workerJson(res, 404, { error: 'that request is not here, or is not yours to answer.' });
  const done = guestpass.answerAsk(n.shareState.passAsks ?? [], n.shareState.paired, body.id, { answer: body.answer, length: body.length, reason: body.reason });
  if ('error' in done) return workerJson(res, 409, { error: done.error });
  n.shareState.passAsks = done.asks;
  n.shareState.paired = done.paired;
  await saveShare();
  // The host notes the renewed link's new end on its own pass (its list shows it).
  const renewed = done.paired.find(x => x.role === 'guest' && x.hash === done.ask.link);
  return workerJson(res, 200, { ok: true, answer: done.ask.answer, passId: done.ask.passId, name: done.ask.name, until: done.ask.answer === 'renewed' ? renewed?.expires ?? null : undefined });
};

// A host's guest passes for this PC (src/guestpass.ts mergeFrom): only from a link with no role (an admin link; a guest
// was refused above), kept as given by that link, an older set or revision never taken over a newer one. A pass it
// ended takes the links made with it. Taken while someone here uses the PC too: it is a list, not work.
export const passesPut: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, saveShare, keepOf, noted } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only a host linked here can send guest passes.' });
  const gen = int(body.gen);
  if (!Number.isSafeInteger(gen) || gen <= 0) return workerJson(res, 400, { error: 'the guest passes sent were not in the expected form.' });
  const by = keepOf(who);
  const was = n.shareState.passes ?? [];
  const linked = new Set(n.shareState.paired.filter(l => l.role === undefined).map(l => keepOf(l)));
  const got = guestpass.mergeFrom(was, body.passes, { by, gen, lastGen: n.shareState.passGens?.[by], nodeId: n.shareState.id, gone: k => !linked.has(k) });
  if (!got.stale) {
    const ended = new Set(got.passes.filter(x => x.revoked && was.some(w => w.id === x.id && !w.revoked)).map(x => x.id));
    n.shareState.passes = got.passes;
    n.shareState.paired = guestpass.dropEnded(guestpass.stampEnded(n.shareState.paired, ended));
    n.shareState.passGens = { ...n.shareState.passGens, [by]: gen };
    await saveShare();
    if (got.taken) noted(`${hostLog(who)} sent its guest passes for this PC (${got.taken} changed).`);
  }
  return workerJson(res, 200, { ok: true, gen: got.stale ? n.shareState.passGens?.[by] ?? gen : gen, stale: got.stale, held: (n.shareState.passes ?? []).filter(x => x.by === by && !x.revoked).length });
};
