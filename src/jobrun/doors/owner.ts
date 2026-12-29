// Doors of the network door about this PC's owner and what a host may do to the PC itself: giving way to the owner
// and coming back, the backup name and a new PC's claim on backups, turning the PC off, its permissions, its host PIN.
import { askAnswered, comeBack } from '../giveway.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';

// The main PC's answer to "I need to use this PC, halt all use for N hours": yes logs out here for those hours.
export const askAnswer: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson } = n;
  const r = await askAnswered(body, who.name);
  return workerJson(res, r.status, r.body);
};

export const back: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson } = n;
  const r = await comeBack(body.confirm === true, who.name);
  return workerJson(res, r.status, r.body);
};

// Change time on an admin PC's lockout card: a new end for the lockout here, never past 12 hours from when it began
// (share.awayEndAsked). A host's door only, as /worker/back is: a guest is refused it (doorRefusal allows GUEST_DOORS only).
export const awayEnd: Door = async (c, n) => {
  const { res, body, who } = c;
  const r = await n.setAwayEnd(body.until, `"${String(who.name).slice(0, 40)}"`);
  return n.workerJson(res, 'error' in r ? 409 : 200, r);
};

// A3 + A4: a backup name and PIN kept here; a new PC asking for the backups kept under one.
export const ownerSetDoor: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, ownerSet } = n;
  const a = await ownerSet(body, who);
  return workerJson(res, a.status, a.json);
};

export const claim: Door = async (c, n) => {
  const { res, ip, body, who } = c;
  const { workerJson, claimAsk } = n;
  const a = await claimAsk(body, who, ip);
  return workerJson(res, a.status, a.json);
};

export const claimState: Door = async (c, n) => {
  const { res, who } = c;
  const { workerJson, claimView } = n;
  const made = n.claims.findLast(x => x.newHash === who.hash);
  return made ? workerJson(res, 200, claimView(made)) : workerJson(res, 404, { error: 'no request from this PC was made there.' });
};

// A linked PC turns this PC off: only with its owner's tick (on unless unticked), nobody using it, and this PC's app lock
// PIN typed there. A guest never gets here (doorRefusal above allows only GUEST_DOORS).
export const powerOff: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf } = n;
  const a = await n.powerOffNode(body, { key: keepOf(who), name: who.name, link: who.hash });
  return workerJson(res, a.status, a.json);
};

// A linked PC changes this PC's permissions: only with its owner's tick "Allow host to test and change model run
// settings", and this PC's app lock PIN (or the host PIN) typed there. Never that tick itself; never a guest.
export const permSet: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf } = n;
  const a = await n.permNode(body, { key: keepOf(who), name: who.name, link: who.hash });
  return workerJson(res, a.status, a.json);
};

// A host gives this PC its host PIN (with this PC's own PIN, in this one sealed request) or takes it away (src/hostpin.ts).
export const hostPin: Door = async (c, n) => {
  const { res, p, body, who } = c;
  const { workerJson, keepOf } = n;
  // When the link was made (and whether with the minted admin key): the key is free only just after (security audit L-1).
  const a = await d.hostPinDoor(p, body, { key: keepOf(who), link: who.hash, name: who.name, guest: who.role !== undefined, at: who.at, ...(who.byKey ? { byKey: true } : {}) }, () => n.shareState.name);
  return workerJson(res, a.status, a.json);
};
