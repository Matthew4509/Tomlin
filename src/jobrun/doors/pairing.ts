// The pair door of the network door: linking a PC to this one with the setup code (and the PIN when this PC asks for
// one), a guest pass, or the admin key of a Bootable USB stick. workerRoute calls it before the seal: no link exists yet.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import * as share from '../../share.ts';
import { int } from '../../bodyfields.ts';
import * as link from '../../link.ts';
import * as guestpass from '../../guestpass.ts';
import { log } from '../../log.ts';
import { hostLog } from '../../pclog.ts';
import { d } from '../shared.ts';
import type { NodeSide } from '../node.ts';

/** The pair door: a PC asks to be linked. Answered before any link is known, so it has its own checks, all here. */
export async function pair(req: IncomingMessage, res: ServerResponse, ip: string, n: NodeSide): Promise<unknown> {
  const { workerJson, saveShare, keepOf, lockOf, guard, nodePairKey, usePairNonce } = n;
  const tooMany = () => {
    const locked = guard.lockedFor(ip);
    if (locked) return workerJson(res, 429, { error: `Too many wrong PINs from this PC. Try again in ${locked} minute${locked > 1 ? 's' : ''}.` }), true;
    const paused = guard.pausedFor();
    if (paused) return workerJson(res, 429, { error: `linking to this PC is paused for ${paused} minute${paused > 1 ? 's' : ''}: too many wrong setup codes were typed from your home network. Wait, then link again; if nobody here typed them, make a new setup code on that PC (This PC).` }), true;
    return false;
  };
  if (tooMany()) return;
  const b = await d.body(req, 4096);
  // F7 E1: only the encrypted link. A main PC from before it is told to update.
  if (int(b.v) !== link.LINK_VERSION || typeof b.pub !== 'string') return workerJson(res, 426, { error: 'this PC now uses an encrypted link. Update TOMLIN on this main PC, then link again.' });
  // A guest pass (src/guestpass.ts) needs no PIN: while a live pass is here, a PC that typed none may be a guest, so
  // its code is tried (and a wrong one counted) before it is told about the PIN. With no pass here, as before.
  const passHere = () => (n.shareState.passes ?? []).filter(x => guestpass.passUsable(n.shareState, x));
  // A request signed with an admin key (Bootable USB): checked only against the admin this stick was minted by.
  const adminAsk = typeof b.adminSig === 'string';
  if (!adminAsk && n.shareState.pinOn && b.pinGiven !== true && !passHere().length) return workerJson(res, 403, { error: 'this PC also asks for its 6-digit link PIN, shown on This PC there. Type it and link again.', needPin: true });
  // A PIN typed when this PC asks for none (often its app lock PIN) would change the key and read as a wrong setup
  // code: said plainly, and not counted as a wrong try.
  if (!adminAsk && !n.shareState.pinOn && b.pinGiven === true) return workerJson(res, 400, { error: 'this PC does not ask for a link PIN: leave the PIN box empty and link again. (Its app lock PIN is never typed here.)', noPin: true });
  // Looked at again now the body is here, and the try counted before the check, so tries sent side by side (each
  // holding its body back until all are in) cannot all slip under the wrong-try limit; a right one takes back only its own try.
  if (tooMany()) return;
  guard.wrong(ip);
  const token = share.newToken();
  const me = { id: n.shareState.id, name: n.shareState.name };
  // The setup code (with the PIN when this PC asks for one), then each live guest pass (no PIN): each a cheap check
  // of the key already made, so trying them all costs no more than one.
  let got: { keys: Buffer; answer: unknown } | null = null;
  let pass: guestpass.GuestPass | undefined;
  // The admin this stick was minted by (Bootable USB): its PC links with no setup code or PIN, proven by a signature
  // only its private key can make. Nothing on the stick can make it, so a copied stick links to nobody.
  let byAdminKey = false;
  if (adminAsk) {
    got = n.usbStick ? link.adminNodeAnswer(n.usbStick.adminPub, n.usbStick.stick, b, me, token) : null;
    if (!got) return workerJson(res, 403, { error: n.usbStick ? 'this PC was minted by another admin PC (or the request is too old: check both clocks). Only that admin can link it; mint the stick again to make it yours.' : 'this PC was not started from a Bootable USB stick, so an admin key does not link it. Use its setup code.' });
    byAdminKey = true;
  } else {
    got = n.shareState.pinOn && b.pinGiven !== true ? null : link.nodeAnswer(await nodePairKey(), b, me, token);
  }
  if (!got && b.pinGiven !== true) {
    for (const x of passHere()) {
      got = link.nodeAnswer(Buffer.from(x.key, 'base64url'), b, me, token);
      if (got) {
        pass = x;
        break;
      }
    }
  }
  if (!got) {
    if (n.shareState.pinOn && b.pinGiven !== true) return workerJson(res, 403, { error: 'that is not a guest pass of this PC, and it also asks for its 6-digit link PIN, shown on This PC there. Type the setup code and the PIN and link again.', needPin: true });
    return workerJson(res, 403, { error: n.shareState.pinOn ? 'wrong setup code or PIN. Type the code and the PIN shown on that PC, on This PC.' : 'wrong setup code. Type the code shown on that PC, on This PC (8 letters and numbers).' });
  }
  // Each link request carries a fresh random nonce: one seen before is a recording sent again, which would push a
  // working link off the end of the list. A real retry from the main PC makes a new one. Checked before the wrong-try
  // count is cleared, so a recording cannot clear it either.
  if (!(await usePairNonce(String(b.nonce)))) return workerJson(res, 409, { error: 'this link request was already used. Press Link again on the main PC.' });
  guard.rightOnce(ip);
  // Linking again from the same PC replaces its old link and keeps its restore points, only when it proves it holds
  // that link's keys. Without the proof (a PC that knows only the setup code and an id) it gets a link of its own.
  const from = typeof b.from === 'string' && /^[0-9a-f]{8}$/.test(b.from) ? b.from : undefined;
  // The link whose keys made the proof (two can claim one id: the real one and one made with only the code).
  // A guest takes over only a guest link of its own: never a full one.
  const old = from ? n.shareState.paired.find(x => {
    const k = x.from === from && (!pass || x.role === 'guest') ? link.keysOf(x.key) : null;
    return !!k && [b.proof, ...(Array.isArray(b.proofs) ? b.proofs.slice(0, 16) : [])].some(pr => link.takeOverProven(k, String(b.pub), pr));
  }) : undefined;
  const proven = !!old;
  const kept = proven ? n.shareState.paired.filter(x => x !== old) : n.shareState.paired;
  const keep = proven ? keepOf(old!) : randomBytes(8).toString('hex');
  const name = share.cleanName(b.name) || 'A manager PC';
  // Ten links at most: the oldest goes, and the owner is told which. A guest's link never pushes one out (three per
  // pass at most, its own oldest goes: src/guestpass.ts addLink).
  const added = guestpass.addLink(kept, { ...(from ? { from } : {}), keep, name, hash: share.hashToken(token), key: link.keysText(got.keys), at: new Date().toISOString(), ...(pass ? { role: 'guest' as const, passId: pass.id, expires: pass.expires } : {}), ...(byAdminKey ? { byKey: true } : {}) });
  const dropped = added.dropped;
  n.shareState.paired = added.paired;
  if (byAdminKey) {
    // The admin key is not used up: the setup code shown here stays as it was.
    n.shareState.lastLinked = { name, at: new Date().toISOString(), ...(dropped ? { dropped } : {}) };
  } else if (pass) {
    // A pass is not used up: its owner made it for this PC, and its end date (or Remove) ends it.
    pass.uses += 1;
    pass.lastSeen = new Date().toISOString();
  } else {
    // The code is used up (audit X4): someone who once saw it cannot link later, unseen. The owner sees who linked.
    n.shareState.code = share.newCode();
    n.shareState.lastLinked = { name, at: new Date().toISOString(), ...(dropped ? { dropped } : {}) };
  }
  await saveShare();
  // The same PC linked again (it proved the old keys): the answers kept for it move to the new keys, so it still collects them.
  const oldKeys = proven ? link.keysOf(old!.key) : null;
  if (oldKeys && n.box) await n.box.reseal(keep, lockOf(oldKeys), lockOf(got.keys)).catch(() => 0);
  log.info('link', `${hostLog({ hash: share.hashToken(token), name })} linked to this PC${pass ? ` with the guest pass "${pass.label}"` : byAdminKey ? ' with its admin key' : ''}.${dropped ? ` The oldest link, "${dropped}", was removed.` : ''}`);
  d.onLinked?.(name, dropped, pass?.label);
  // The host keeps its card for this PC (its staff, its jobs) only when this PC proves it held that link.
  const took = oldKeys ? { took: link.tookOverProof(oldKeys, String((got.answer as { pub?: unknown }).pub ?? '')) } : {};
  return workerJson(res, 200, { ...(got.answer as object), ...took });
}
