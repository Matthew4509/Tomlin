// This PC linking other PCs to it (they are its nodes): add one with its setup code, find TOMLIN on the home network,
// answer a node's "I need to use the pc", start it again, Backups only, remove. This PC's own node side is node.ts.
import { GIVE_SIGNED } from '../stickupdate.ts';
import * as installkey from '../installkey.ts';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import * as share from '../share.ts';
import * as link from '../link.ts';
import * as brains from '../brains.ts';
import * as linkhelp from '../linkhelp.ts';
import * as netfacts from '../netfacts.ts';
import { refsMoved, restored, whenReleased } from '../staff.ts';
import { d } from './shared.ts';
import type { Remote } from '../store.ts';
import { giveKeyAtLink } from './hostpins.ts';
import { answersAt, hello, helloHooks, pullOf, refusedHooks, seen, sendPassAsk, workerPost } from './links.ts';
import { clusterOnLoader } from './peersync.ts';
import * as findagain from '../findagain.ts';
import * as guestpass from '../guestpass.ts';
import { setup } from './sizing.ts';
import { clusterGaps, labelOf, lendersInUse, membersFacts, setBorrow } from './maxhost.ts';
import { addWhy, heldFor, swapMember, withHere, withMembers, withOn, withPlain, without } from '../cluster/members.ts';
import { chooseLoader, loaderWhy } from '../cluster/loader.ts';
import { lanAddresses, lanList, shareState } from './node.ts';
import * as usbadmin from '../usbadmin.ts';
import * as adminkey from '../adminkey.ts';
import { suggestName } from '../pcmake.ts';
import { pcLog } from '../pclog.ts';
import { healTarget, healWords, namedBy, ownStick, sameKind, sharedWords, systemAt, wasStick, whoamiId } from '../stickheal.ts';
import { PcProfileStore, shownName } from '../pcprofile.ts';
import * as wake from '../wake.ts';
import { readArp } from '../findagain.ts';
import { join } from 'node:path';
import { endLinkedThere, removeNote } from '../agentdoor.ts';
import { dropEndLater, END_LATER_EVERY_MS, keepEndLater, tryEndLater } from './endlater.ts';
import { log, notSaved } from '../log.ts';

/** A refused PC is checked for being a stick of this admin's at most this often (a link that fails is not retried in a loop). */
export const STICK_RELINK_GAP_MS = 5 * 60_000;
const stickTried = new Map<string, number>();

/**
 * A linked PC refused this PC's link. When it is a stick of this admin's at the saved address (started again with its
 * links gone, or minted again), it is linked again with the admin key at once, as Repair does: no setup code, nothing to
 * press, and its staff stay on it. Anything else is left for the person (Repair, or its setup code).
 */
export async function relinkOwnStick(r: Remote): Promise<boolean> {
  const usb = usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}).catch(() => ({})));
  if (!usb.key || r.role === 'guest') return false;
  if (await share.homeNetworkWhy(r.url)) return false;
  let who: Record<string, unknown>;
  try {
    who = (await (await fetch(`${r.url}/worker/whoami`, { signal: AbortSignal.timeout(3000) })).json()) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (!ownStick(who, usb)) return false;
  // Still linked as it was (removed meanwhile, or already linked again by Repair): nothing to do.
  const all = (await d.store.settings()).remotes;
  const now = all.find(x => x.id === r.id && x.url === r.url);
  if (!now) return false;
  // Only a link that was a stick's: the box may also start Windows with its own TOMLIN at that address, whose link the
  // stick refuses while it runs, and that link is not the stick's to take. Nor when the stick that answers is another
  // link here already (its own id says so).
  if (!wasStick(now, usb) || systemAt(all.filter(x => x.url === r.url), who, x => wasStick(x, usb), new Set(all.map(x => x.id)))?.id !== r.id) return false;
  // A stick under another id is this card's box only when that is shown: its own record on the stick list names the card,
  // or its network card is the card's. The address alone is not (the router can give two sticks each other's), so that
  // one is left for the person: the scan offers Add, which takes the card over only when they press it.
  const wid = whoamiId(who);
  if (wid !== r.id) {
    const ip = wake.ipOf(r.url);
    const t = healTarget(all, { url: r.url, mac: ip ? await wake.lookupMac(ip) : null, whoId: wid, named: namedBy(usb, adminkey.cleanStickId(who.stick)) }, x => wasStick(x, usb) && sameKind(usb, adminkey.cleanStickId(who.stick), x.id));
    if (!t || t.card.id !== r.id || t.by === 'address') return false;
  }
  const a = await remotes({ action: 'add', url: r.url, adminKey: true });
  if (a.status !== 200) {
    console.log(`${pcLog(r)} is a stick of this PC's that lost its link, but linking it again did not work: ${String((a.body as { error?: unknown }).error ?? a.status)}`);
    return false;
  }
  console.log(`${pcLog(r)} was started again from its stick with its links gone: linked again with this PC's admin key.`);
  return true;
}

/** Each refused hello: a stick of this admin's is linked again by itself (at most once every few minutes for each PC). */
export function startStickRelink(): void {
  refusedHooks.push((r, status) => {
    if (status !== 401) return;
    const last = stickTried.get(r.id) ?? 0;
    if (Date.now() - last < STICK_RELINK_GAP_MS) return;
    stickTried.set(r.id, Date.now());
    void relinkOwnStick(r).catch(() => undefined);
  });
  // Each answer is noted, so a PC silent for a week is marked on the Network page (quietNow).
  helloHooks.push(r => void noteSeen(r.id).catch(() => undefined));
  // Links removed while their PC was off: tried again now and then, so it is told to end this PC's jobs once it is on.
  let trying = false;
  setInterval(() => {
    if (trying) return;
    trying = true;
    void tryEndLater(d.store, async () => (await d.store.settings()).remotes, async (r, body, signal) => {
      const got = await workerPost(r, '/worker/agents', body, signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000));
      return { status: got.status, body: await got.json().catch(() => ({})) };
    }).then(told => { for (const id of Object.keys(told)) log.info('link', `A PC removed while it was off (${id}) was told to end the standing jobs this PC set there.`); }, () => undefined).finally(() => { trying = false; });
  }, END_LATER_EVERY_MS).unref();
}

/** A linked PC not heard from for this long is marked "not seen since" on the Network page, beside Remove. */
export const QUIET_MS = 7 * 24 * 3600_000;
/** When each linked PC last answered (or, not yet, when this PC began watching it), kept over restarts. */
export const SEEN_FILE = 'link-seen.json';
/** An answer is written to the file at most this often for each PC (a hello comes every minute). */
const SEEN_NOTE_MS = 3600_000;

/** The record as read from its file: PC ids to times; anything else is dropped. */
export function cleanSeen(v: unknown): Record<string, string> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, x]) => /^[0-9a-f]{8}$/.test(k) && typeof x === 'string' && !Number.isNaN(Date.parse(x))) as [string, string][]);
}

/** The record for the PCs linked now: one not noted yet starts at `nowIso`; one no longer linked is dropped. */
export function seenFor(ids: readonly string[], rec: Record<string, string>, nowIso: string): Record<string, string> {
  return Object.fromEntries(ids.map(id => [id, rec[id] ?? nowIso]));
}

/** The linked PCs silent for QUIET_MS or more, each with when it was last seen. */
export function quietCards(rec: Record<string, string>, ids: readonly string[], now: number): { id: string; since: string }[] {
  return ids.filter(id => rec[id] && now - Date.parse(rec[id]) >= QUIET_MS).map(id => ({ id, since: rec[id] }));
}

let seenRec: Promise<Record<string, string>> | null = null;
let seenWrite: Promise<unknown> = Promise.resolve();
const seenRead = () => (seenRec ??= d.store.readJson<unknown>(SEEN_FILE, {}).then(cleanSeen, (): Record<string, string> => ({})));
/** Saved one after another, so two writes never cross. */
const seenSave = (rec: Record<string, string>) => (seenWrite = seenWrite.then(() => d.store.writeJson(SEEN_FILE, rec)).catch(notSaved('link', SEEN_FILE)));

/** A linked PC answered: noted (at most once an hour). */
async function noteSeen(id: string): Promise<void> {
  const rec = await seenRead();
  const was = Date.parse(rec[id] ?? '');
  if (was && Date.now() - was < SEEN_NOTE_MS) return;
  rec[id] = new Date().toISOString();
  await seenSave(rec);
}

/** The linked PCs silent for a week or more (the Network page marks them, beside Remove). */
export async function quietNow(ids: readonly string[]): Promise<{ id: string; since: string }[]> {
  const rec = await seenRead();
  const next = seenFor(ids, rec, new Date().toISOString());
  if (Object.keys(next).length !== Object.keys(rec).length || ids.some(id => !rec[id])) {
    for (const k of Object.keys(rec)) delete rec[k];
    Object.assign(rec, next);
    await seenSave(rec);
  }
  return quietCards(rec, ids, Date.now());
}

/**
 * Old cards that may be the PC just linked (`made`) from before its id changed (its data reset, or TOMLIN set up
 * again): the same network card or the same computer name, and the same kind (a stick or not, a guest link or not:
 * Windows and a stick on one box share a network card but are two links).
 */
export function sameMachineCards(cards: readonly Remote[], made: Pick<Remote, 'id' | 'role'>, mac: string | null, computer: string, isStick: (r: Remote) => boolean, newIsStick: boolean): Remote[] {
  // Only the same network card counts: two PCs (two sticks named "debian", say) can share a computer name, and taking
  // over an off PC's card would move its hires. A name alone gets the same-name notice and the Not seen since note.
  void computer;
  const card = wake.cleanMac(mac);
  return cards.filter(r => r.id !== made.id && (r.role === 'guest') === (made.role === 'guest') && isStick(r) === newIsStick
    && !!card && wake.cleanMac(r.mac) === card);
}

/**
 * Old cards of a stick or an installed PC (linked with the admin key) at the address it just linked at, that are its own
 * from before: of its kind, and the same box by what is known of it, its network card when both are known, or this
 * stick's own record naming that card (`named`). Two sticks can swap addresses when the router hands them out again, and
 * the one now at the other's address turns that card's link away (a 401), so the address and a refusal are not enough.
 */
export function sameAddressCards(cards: readonly Remote[], made: Pick<Remote, 'id' | 'role'>, url: string, mac: string | null, named: ReadonlySet<string>, isStick: (r: Remote) => boolean): Remote[] {
  const card = wake.cleanMac(mac);
  return cards.filter(r => r.id !== made.id && r.url === url && (r.role === 'guest') === (made.role === 'guest') && isStick(r)
    && ((!!card && wake.cleanMac(r.mac) === card) || named.has(r.id)));
}

/**
 * The old cards a PC just linked may take over without a word (takeOverSilent, when they do not answer): the same network
 * card (sameMachineCards), and for a stick or an installed PC (`own`, the admin key) its own old cards at this address
 * (sameAddressCards). Never a card of the other kind on this PC's list of sticks (src/stickheal.ts sameKind): a live
 * stick and TOMLIN on that box's own drive are two systems with one network card, and each keeps its own card, so the
 * installed PC's card (off while the stick runs) is not taken by the stick, nor the stick's by the installed PC.
 */
export function takeOverCards(rest: readonly Remote[], made: Pick<Remote, 'id' | 'role'>, at: { url: string; mac: string | null; computer: string; named: ReadonlySet<string> }, isStick: (r: Remote) => boolean, newIsStick: boolean, own: { usb: Pick<usbadmin.UsbRecords, 'sticks'>; stickId: string } | null): Remote[] {
  const kindOk = (r: Remote) => !own || !own.stickId || sameKind(own.usb, own.stickId, r.id);
  const atSame = own ? sameAddressCards(rest, made, at.url, at.mac, at.named, isStick) : [];
  return [...new Map([...sameMachineCards(rest, made, at.mac, at.computer, isStick, newIsStick), ...atSame].filter(kindOk).map(r => [r.id, r])).values()];
}

/** A PC's hires, its name and photo here, and its speed figures, moved to another id. */
async function moveRefs(from: string, to: string): Promise<void> {
  await new PcProfileStore(join(d.store.dir, 'pc-profiles')).moveTo(from, to).catch(() => undefined);
  d.speeds?.movePc(from, to);
  for (const m of d.staff.list()) {
    const moved = refsMoved(m, from, to);
    if (moved) await d.staff.change(m.id, moved);
  }
}

/**
 * Whether a linked PC answers its hello now (a refusal is an answer: something is there). `at`: the address of the PC
 * just linked. A refusal (401) from that address is the new PC turning away the old card's link: the old card's PC is
 * not there any more, so it counts as gone.
 */
export const answersNow = (r: Remote, at = '') => hello(r, 4000).then(() => true, e => {
  const x = e as { answered?: boolean; status?: number };
  return x.answered === true && !(x.status === 401 && !!at && r.url === at);
});

/** The card `to` with what this PC set for the old cards it takes over: Backups only, Don't borrow, and the network card. */
export function carried(gone: readonly Remote[], to: Remote): Remote {
  return {
    ...to,
    ...(gone.some(x => x.backupsOnly) ? { backupsOnly: true } : {}),
    ...(gone.some(x => x.noBorrow) ? { noBorrow: true } : {}),
    ...(!to.mac && gone.find(x => x.mac) ? { mac: gone.find(x => x.mac)!.mac } : {}),
  };
}

/**
 * Old cards `gone` taken over by the card `newId`: dropped, with their settings here (carried), their place in the
 * cluster (the same place among the members; the loader stays the loader), hires, jobs, name, photo and speed figures
 * moved to the new card. One save for the cards and the cluster, so the cluster never loses the place on the way.
 */
async function absorb(newId: string, gone: readonly Remote[]): Promise<void> {
  if (!gone.length) return;
  const ids = new Set(gone.map(r => r.id));
  const s = await d.store.settings();
  const cluster = s.cluster ? gone.reduce((c, r) => swapMember(c, r.id, newId), s.cluster) : undefined;
  await d.store.saveSettings({ remotes: s.remotes.filter(r => !ids.has(r.id)).map(r => (r.id !== newId ? r : carried(gone, r))), ...(cluster ? { cluster } : {}) });
  for (const r of gone) {
    await moveRefs(r.id, newId);
    seen.delete(r.id);
  }
}

/**
 * The PC linked as `newId` (at `at`) may be one whose old card is still here (`found`, sameMachineCards). Each old card
 * that does not answer now (or is refused by the PC now at its address) is taken over (absorb). One that answers is
 * another PC, and both stay. Gives the cards taken over.
 */
export async function takeOverSilent(newId: string, found: readonly Remote[], answers?: (r: Remote) => Promise<boolean>, at = ''): Promise<Remote[]> {
  const ask = answers ?? ((r: Remote) => answersNow(r, at));
  const gone: Remote[] = [];
  for (const r of found) if (!(await ask(r))) gone.push(r);
  await absorb(newId, gone);
  return gone;
}

/** The link request with as many extra proofs as fit: a node reads only 4 KB of it (and an older one cuts the rest). */
function pairBody(ask: Record<string, unknown>, proofs: string[]): string {
  for (let n = proofs.length; n > 0; n--) {
    const text = JSON.stringify({ ...ask, proofs: proofs.slice(0, n) });
    if (text.length <= 3800) return text;
  }
  return JSON.stringify(ask);
}

export async function remotes(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const s = await d.store.settings();
  /** What an action says beside its answer (the page shows it). */
  let note = '';
  if (b.action === 'add') {
    // What was typed, read the way the link helper reads it (2.0.64): 192.178 for 192.168, the router's address, this
    // PC's own. The router is known only from Windows' own list, read when the address could be one of those.
    const typed = String(b.url ?? '');
    const quick = lanList().map(n => ({ alias: n.via, address: n.address, prefix: 24, gateway: null }));
    let advice = linkhelp.addressAdvice(typed, quick);
    if (advice.problem || /\.1(:\d+)?\/?$/.test(typed.trim())) advice = linkhelp.addressAdvice(typed, await ownNow());
    const url = advice.problem ? null : share.cleanWorkerUrl(typed);
    if (!url) return { status: 400, body: { error: advice.problem ?? 'That PC\'s address is not one on your home network. Press "Find PCs on my network" again, or type the address shown on that PC (for example 192.168.1.20:8741).', suggest: advice.suggest } };
    // Linking a node minted by this PC (Bootable USB): signed with the admin key, with no setup code or PIN.
    const usb = b.adminKey === true ? usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {})) : null;
    const own = usb?.key ?? null;
    if (b.adminKey === true && !own) return { status: 400, body: { error: 'This PC has no admin key yet: make one under Settings, Bootable USB.' } };
    const code = own ? '' : share.cleanCode(b.code);
    if (!own && code.length !== 8) return { status: 400, body: { error: 'Type that PC\'s setup code: 8 letters and numbers, shown on that PC, on This PC (for example ABCD-EFGH).' } };
    const pinWhy = linkhelp.pinAdvice(String(b.pin ?? ''));
    if (pinWhy) return { status: 400, body: { error: pinWhy } };
    const pin = own ? '' : String(b.pin ?? '').replace(/\D/g, '');
    // A name (desk.local) must point inside the home network before anything is sent to it (S6).
    const outside = await share.homeNetworkWhy(url);
    if (outside) return { status: 400, body: { error: outside } };
    const unreachable = (e: unknown) => ({ status: 502, body: { error: `Nothing answered at ${url.replace('http://', '')} (${(e as Error).message}).${advice.warn ? ` ${advice.warn}` : ''} The Link helper below tests it from here and says what is in the way.`, help: true } });
    // An older PC cannot make the encrypted link (F7 E1): said plainly, before anything is sent.
    let about: Record<string, unknown>;
    try {
      const r = await fetch(`${url}/worker/whoami`, { signal: AbortSignal.timeout(5000) });
      about = (await r.json()) as Record<string, unknown>;
    } catch (e) {
      // Answered, but not with JSON (a web page or another program): not a TOMLIN node. Any other failure (a timeout or a
      // dropped connection while reading) is "nothing answered", so the Link helper's advice applies.
      if (!(e instanceof SyntaxError)) return unreachable(e);
      about = {};
    }
    // "smart-manager": the app's name on the wire since before TOMLIN; every PC, old and new, answers with it.
    // A TOMLIN PC with node mode off does not listen on the link port at all (and its own screen is on another port),
    // so whatever answers here is not that PC's link part.
    if (about.app !== 'smart-manager') return { status: 400, body: { error: `Something answered at ${url}, but it is not TOMLIN's link part. If TOMLIN is running on that PC, pick Node at the top of This PC there and use the address shown there; the port is usually 8741, not the one in the browser address bar.` } };
    if (Number(about.link) !== link.LINK_VERSION) return { status: 400, body: { error: `That PC runs an older TOMLIN (${String(about.version || 'before 2.0.26').slice(0, 20)}), which cannot make the encrypted link. Update TOMLIN there, then link again.` } };
    // The setup code (and the PIN) never cross the network: both PCs prove they know them (src/link.ts). A stick of this
    // admin's is checked before anything is sent: on the list of sticks minted here, and not marked lost.
    const stickId = own ? adminkey.cleanStickId(about.stick) : '';
    if (own && usb && !usbadmin.stickPubOf(usb, stickId)) return { status: 400, body: { error: about.usb === true && Array.isArray(about.admin) && about.admin.includes(adminkey.keyTag(usb.key?.pub ?? '')) ? findagain.stickGoneWords(usb.sticks.some(x => x.id === stickId)) : usb.sticks.some(x => x.id === stickId) ? 'That stick is marked lost on this PC (Settings, Bootable USB), so it is not linked. Mint a new stick for that PC.' : 'That PC was not started from a stick minted by this PC with its admin key now. Mint the stick here, then link again.' } };
    const key = own ? Buffer.alloc(0) : await link.pairKey(code, pin);
    const myName = shareState.name !== share.DEFAULT_SHARE.name ? shareState.name : 'TOMLIN';
    const { ask, priv } = own ? link.adminHostAsk(own, shareState.id, myName) : link.hostAsk(key, shareState.id, myName, !!pin);
    // Linked before at this address with working keys: proved, so the new link takes over the old one there. One box can
    // hold two links at one address (Windows with its own TOMLIN, and a Bootable USB stick): the one of the system that
    // answers (its own id, else its kind).
    const records = usb ?? usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}).catch(() => ({})));
    const isStick = (r: Remote) => wasStick(r, records) || seen.get(r.id)?.usb === true;
    const there = await systemThere(s.remotes.filter(r => r.url === url), about, isStick, url, new Set(s.remotes.map(r => r.id)));
    const oldKeys = link.keysOf(there?.key);
    const proof = oldKeys ? link.takeOverProof(oldKeys, ask.pub) : undefined;
    // The same PC at a new address (a router that gave it another one): this PC does not know yet which link it is, so
    // it proves each link it holds; the node takes over the one it knows (and keeps its restore points). Each proof
    // opens only with that link's own keys, so the other nodes' links are not given away.
    const proofs = s.remotes.filter(r => r !== there).map(r => link.keysOf(r.key)).filter((k): k is Buffer => !!k).slice(0, 16).map(k => link.takeOverProof(k, ask.pub));
    let res: Response;
    try {
      res = await fetch(`${url}/worker/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: pairBody({ ...ask, ...(proof ? { proof } : {}) }, proofs), signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      return unreachable(e);
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { status: res.status === 429 ? 429 : 400, body: { error: `That PC said: ${String(data.error ?? `no (${res.status})`)}`, needPin: data.needPin === true } };
    let done: ReturnType<typeof link.hostFinish>;
    try {
      done = own && usb ? link.adminHostFinish(own.pub, id => usbadmin.stickPubOf(usb, id), ask as link.AdminAsk, priv, data) : link.hostFinish(key, ask, priv, data);
    } catch (e) {
      return { status: 502, body: { error: `That PC: ${(e as Error).message}` } };
    }
    // The node's own name, as its owner typed it there: this PC cannot rename it.
    const name = share.cleanName(done.name) || 'Worker PC';
    // The node's own id, so linking it again (or at a new address) keeps its chats and staff.
    // The list as it is now (read again after the network work): a PC removed or renamed meanwhile stays so.
    const now = (await d.store.settings()).remotes;
    const id = /^[0-9a-f]{8}$/.test(done.id) ? done.id : randomBytes(4).toString('hex');
    // A card here already has that id: the new link takes it over (its staff and jobs go to the PC answering now) only
    // when that PC proves it held the card's link. Ids are not secret, so another PC answering with it is refused, and
    // the card stays. (An admin's stick proves itself with the stick's key: src/link.ts adminHostFinish.)
    const clash = own && usb ? undefined : now.find(r => r.id === id);
    if (clash && !link.tookOverProven(link.keysOf(clash.key), String(data.pub ?? ''), data.took)) {
      return { status: 409, body: { error: `That PC says it is "${clash.name}" (${clash.url.replace(/^https?:\/\//, '')}), which is already linked here, but it could not prove it holds that link. Not linked. If it is the same PC, remove its old card here first, then link it again.` } };
    }
    // A stick of this admin's minted again on a box this PC knows: that linked PC is taken over, not left as a second
    // card. Known by this stick's own record on the list (`named`: the PC it is linked as, or was minted over), or its
    // network card (its MAC, read from the ARP table now that it has answered), never when it says a linked PC's id.
    // Only a stick's link is taken over that way: Windows on the same box has the same address and network card.
    const ip = own ? wake.ipOf(url) : null;
    const macHere = ip ? await wake.lookupMac(ip) : null;
    const named = namedBy(records, stickId);
    const heal = own ? healTarget(now, { url, mac: macHere, newId: id, whoId: whoamiId(about), named }, r => isStick(r) && sameKind(records, stickId, r.id)) : null;
    // By the address alone only when the person picked that PC: the scan's row said "press Add to put it back as" it,
    // and the page sends its id (two sticks can swap addresses, and then the card there is the other one's).
    const healed = heal && (heal.by !== 'address' || (typeof b.heal === 'string' && b.heal === heal.card.id)) ? heal.card : undefined;
    // The link this system answered as at this address is taken over only when it is this PC's: its own id, or the node
    // proved it held that link (it opened the proof sealed with that link's keys). A stick under another id is not
    // proof: the router can give a stick the address of another one, whose card is kept.
    const thereOwn = there && (there.id === id || link.tookOverProven(link.keysOf(there.key), String(data.pub ?? ''), data.took)) ? there : undefined;
    // Another link at this address goes only when it was this system's (the link it answered as): the other system of
    // a box that starts two (Windows and a Bootable USB stick, one address), or a PC that had this address before the
    // router gave it to this one, keeps its own link.
    const isOther = (r: Remote) => r.id !== done.id && r.id !== healed?.id && r.id !== thereOwn?.id;
    // The same PC (its own id) linked again: only the address and keys are new; what this PC set for it (Backups only)
    // and its last known models stay, as they do for a stick that took over its box. Another PC that took over an address
    // starts fresh.
    const same = now.find(r => r.id === id) ?? healed;
    // The person said it is a guest pass: kept as a guest from the start, whatever that PC says (src/jobrun/links.ts
    // remember never makes a guest link an admin one).
    const asGuest = b.asGuest === true && !own;
    const made: Remote = { ...(asGuest ? { role: 'guest' as const } : {}), ...(same?.backupsOnly ? { backupsOnly: true } : {}), ...(same?.noBorrow ? { noBorrow: true } : {}), ...(same?.mac ? { mac: same.mac } : {}), ...(same?.models ? { models: same.models } : {}), id, name, url, token: done.token, key: link.keysText(done.keys) };
    // The names shown for the linked PCs, read before any card is taken over (its name moves to the new id).
    const profiles = (await new PcProfileStore(join(d.store.dir, 'pc-profiles')).all().catch(() => ({}))) as Record<string, Parameters<typeof shownName>[0]>;
    const shown = (r: Remote) => shownName(profiles[r.id], r.name);
    // The old cards this link replaces under another id: the stick's box taken over (healed), and the link this system
    // proved it held at this address (thereOwn). Each one's place in the cluster goes to the new card in the same save, so
    // the cluster does not lose it when the old card leaves the list.
    const replaced = [...new Map([healed, thereOwn].filter((x): x is Remote => !!x && x.id !== id).map(x => [x.id, x])).values()];
    // Linked again: a record kept to tell it, when it was removed while off, goes first, so it never ends the new link's jobs.
    await dropEndLater(d.store, id, made.url);
    // The list and the cluster read again just before the save (J2-14): a PC linked, removed or renamed during the waits
    // above (the network card's lookup, the names, the record) is kept as it is now, not put back as it was.
    const fresh = await d.store.settings();
    const cluster = replaced.length && fresh.cluster ? replaced.reduce((c, x) => swapMember(c, x.id, id), fresh.cluster) : undefined;
    const others = fresh.remotes.filter(isOther);
    await d.store.saveSettings({ remotes: [...others, replaced.length ? carried(replaced, made) : made], ...(cluster ? { cluster } : {}) });
    // A stick of this admin's minted again: a new PC id for the old one's box. Its hires (and the jobs that named it), its
    // name, photo and speed figures go with it, so Rosa stays on the PC she was on.
    const before = healed;
    for (const x of replaced) {
      await moveRefs(x.id, id);
      seen.delete(x.id);
    }
    // A stick of this admin's: its row on the list says which PC it is now, and when it was last seen.
    if (own && stickId) {
      const r = usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}));
      // Minted again on a box this PC knew: the stick's older key (the record naming that PC) comes off the list.
      const kept = before && before.id !== id ? usbadmin.tookOver(r, stickId, before.id) : r;
      await d.store.writeJson(usbadmin.FILE, usbadmin.withStick(kept, stickId, { pc: id, lastSeen: new Date().toISOString() }));
    }
    // A PC released for now, back: its hires go back on it.
    for (const m of d.staff.list()) {
      const back = restored(m, id);
      if (back) await d.staff.change(m.id, back);
    }
    // Asked at once, so the people who work there show straight away.
    await hello((await d.store.settings()).remotes.find(r => r.id === made.id)!, 4000).catch(() => undefined);
    // Linked as its admin: it takes this PC's admin key now, while it takes one with nothing typed (security audit L-1).
    if (!asGuest && !seen.get(id)?.guest) void giveKeyAtLink(made, b);
    // The page asks what to call it now (its own name, and the computer's, are offered): a name given here shows in
    // every list in place of the one it gives itself, so two PCs never share one again (public/linking.js linkPc).
    const computer = brains.cleanComputer((seen.get(id)?.memory as { computer?: unknown } | null | undefined)?.computer) || same?.computer || '';
    // The same PC under a new id (its data reset, or TOMLIN set up again), maybe at a new address: an old card with its
    // network card (read from the ARP table now it has answered) or its computer name, that does not answer now, is
    // taken over with its staff. One that answers is another PC and stays.
    const rest = others.filter(r => r.id !== healed?.id);
    const ipNow = wake.ipOf(url);
    const macNow = own ? macHere : rest.some(r => r.mac) && ipNow ? await wake.lookupMac(ipNow).catch(() => null) : null;
    // A stick or an installed PC (the admin key): an old card of its kind at this same address is a candidate too (the PC
    // now at that address refuses its link: answersNow), but only one shown to be this box: its network card, or this
    // stick's own record naming it. Another stick that had this address before the router swapped them keeps its card.
    const newIsStick = !!own || about.usb === true;
    const candidates = takeOverCards(rest, made, { url, mac: macNow, computer, named }, isStick, newIsStick, own ? { usb: records, stickId } : null);
    const tookOver = await takeOverSilent(id, candidates, undefined, url);
    // A card of the other kind on the same box (Windows with its own TOMLIN at this address, or with this network card):
    // never removed by itself, for the box may still start Windows. The page offers to remove it, asked first.
    const card = wake.cleanMac(macNow ?? made.mac ?? null);
    const otherKind = own ? (await d.store.settings()).remotes.filter(r => r.id !== id && r.role !== 'guest' && !isStick(r) && (r.url === url || (!!card && wake.cleanMac(r.mac) === card))).map(r => ({ id: r.id, name: shown(r), url: r.url })) : [];
    // Every old card this one took over, by the name shown for it.
    const cards = [...replaced, ...tookOver].map(r => ({ id: r.id, name: shown(r) }));
    // Another PC (another id) already linked under this name: linked all the same, and said, so two cards called
    // "Worker PC" are not read as one PC that is both off and on.
    const twin = others.find(r => r.name.toLowerCase() === name.toLowerCase() && !tookOver.some(x => x.id === r.id));
    // The node told which it was: a setup code links as its admin, a pass code as a guest (its hello says so).
    const h = seen.get(id);
    const role = h?.guest || asGuest ? 'guest' : 'admin';
    // A guest network with a newer TOMLIN: offered at once (never older; over a home network only when chosen). Taken
    // only by the release's signed list (deep audit SEC-01): `signed` when that PC says it carries one.
    const p = h && role === 'guest' ? pullOf(h, name) : null;
    const pull = h && p && p.why === '' && !guestpass.guestPullWhy({ id, role: 'guest' }, (await d.store.settings()).remotes, h.version, d.version, true) ? { version: h.version, mine: d.version, choose: !!guestpass.guestPullWhy({ id, role: 'guest' }, (await d.store.settings()).remotes, h.version, d.version, false), signed: (h.can ?? []).includes(GIVE_SIGNED) } : null;
    // `claimed`: picked as a guest pass here, but that PC said it was its setup code.
    // A name offered from what it is (src/pcmake.ts): its maker and model with its RAM, else its processor, RAM and card.
    const suggest = suggestName(h);
    // Old cards of this PC that were replaced (sameMachineCards): said under the link line.
    const tookOverWords = tookOver.length ? `${tookOver.map(r => `"${r.name}" at ${r.url.replace(/^https?:\/\//, '')}`).join(' and ')} ${tookOver.length === 1 ? 'was an old card' : 'were old cards'} of this PC (the same network card or computer name, not answering): replaced by this one, and any staff on ${tookOver.length === 1 ? 'it' : 'them'} moved here.` : '';
    const linked = { id, name, computer, twin: twin ? twin.name : null, role, expires: h?.guest?.expires ?? null, pull, ...(suggest ? { suggest } : {}), ...(own && healed && healed.id !== id ? { healed: { from: healed.id } } : {}), ...(asGuest && h && !h.guest ? { claimed: true } : {}), ...(tookOverWords ? { tookOver: tookOverWords } : {}), ...(cards.length ? { cards } : {}), ...(otherKind.length ? { otherKind } : {}) };
    if (twin) return { status: 200, body: { ...(await setup()), linked, sameName: `Linked. "${twin.name}" at ${twin.url} has the same name. Give this one a name of its own below, so the two are told apart everywhere.` } };
    return { status: 200, body: { ...(await setup()), linked } };
  } else if (b.action === 'quiet') {
    // The linked PCs not heard from for a week: the Network page marks each "not seen since", beside Remove.
    return { status: 200, body: { quiet: await quietNow(s.remotes.map(r => r.id)) } };
  } else if (b.action === 'diagnose') {
    return { status: 200, body: await diagnose(b) };
  } else if (b.action === 'pass-ask') {
    // A request to the host of a guest pass that ended there (sent now, or kept here until that PC answers).
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    if (r.role !== 'guest' || r.passEnd?.state !== 'expired') return { status: 400, body: { error: `This PC's pass on "${r.name}" has not expired, so there is nothing to ask for.` } };
    const text = guestpass.cleanAskText(b.text);
    if (!text) return { status: 400, body: { error: 'Write a few words for the host first.' } };
    return sendPassAsk(r, text);
  } else if (b.action === 'scan') {
    return { status: 200, body: { found: await scan(Number(b.port) || share.DEFAULT_SHARE.port), own: lanList() } };
  } else if (b.action === 'guest-join') {
    // One guest pass code for a whole guest network (the PCs a scan found under one host: whoami `guests`): each is linked
    // as a guest with it, one after another, as Add with "a guest pass" does. A PC the pass is not for refuses, and only
    // the PCs it lets in are linked, so only they (and their models for this pass) are seen here.
    const code = typeof b.code === 'string' ? b.code.trim() : '';
    if (!code) return { status: 400, body: { error: 'Type the guest pass code you were given.' } };
    const urls = [...new Set((Array.isArray(b.urls) ? b.urls : []).map(u => share.cleanWorkerUrl(String(u ?? ''))).filter((u): u is string => !!u))].slice(0, JOIN_MAX);
    if (!urls.length) return { status: 400, body: { error: 'No PCs of that guest network were named. Press Find guest networks again.' } };
    const linked: { id: string; name: string }[] = [];
    const refused: { url: string; error: string }[] = [];
    for (const url of urls) {
      // The code goes only to PCs on this home network, as every link does.
      const why = await share.homeNetworkWhy(url);
      if (why) {
        refused.push({ url, error: why });
        continue;
      }
      const a = await remotes({ action: 'add', url, code, asGuest: true });
      const l = (a.body as { linked?: { id?: unknown; name?: unknown } }).linked;
      if (a.status === 200 && typeof l?.id === 'string') linked.push({ id: l.id, name: String(l.name ?? '') });
      else refused.push({ url, error: String((a.body as { error?: unknown }).error ?? `no (${a.status})`) });
    }
    if (!linked.length) return { status: 400, body: { error: joinNoneWords(refused), refused } };
    return { status: 200, body: { ...(await setup()), joined: linked, refused } };
  } else if (b.action === 'find-again') {
    // A linked PC that stopped answering, perhaps because the router gave it another address: found on the home network
    // and proved over its own link (src/findagain.ts), then only its address is saved. Named as its card is (labelOf).
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    if (!link.keysOf(r.key)) return { status: 400, body: { error: `"${labelOf(r)}" was linked before links were encrypted, so it cannot be found this way. Link it again: Find PCs on my network, then its setup code.` } };
    // Whether it answered and refused (its link is gone there: a stick minted again, or a PC set up again), or said nothing.
    let refused = false;
    if (await hello(r, 4000).then(() => true, e => { refused = (e as { answered?: boolean }).answered === true; return false; })) return { status: 200, body: { ...(await setup()), note: `"${labelOf(r)}" answers at its address (${r.url.replace(/^https?:\/\//, '')}): nothing to change.` } };
    // Where Find PCs on my network found it by its own id (Repair on that card): tried first, over its own link.
    const hint = b.url === undefined ? null : share.cleanWorkerUrl(String(b.url));
    const moveTo = async (url: string) => {
      const now = (await d.store.settings()).remotes;
      if (!now.some(x => x.id === r.id)) return { status: 404, body: { error: 'That PC is no longer linked.' } };
      await d.store.saveSettings({ remotes: now.map(x => (x.id === r.id ? { ...x, url } : x)) });
      console.log(`${pcLog(r)} moved from ${r.url} to ${url}: its address is saved.`);
      await hello((await d.store.settings()).remotes.find(x => x.id === r.id)!, 4000).catch(() => undefined);
      return { status: 200, body: { ...(await setup()), note: findagain.foundWords(labelOf(r), r.url, url), moved: url } };
    };
    if (hint && hint !== r.url && !(await share.homeNetworkWhy(hint)) && (await answersAt(r, hint))) return moveTo(hint);
    // Its saved port first, then the usual one: a PC whose owner set sharing back to the usual port is found too.
    const found: Awaited<ReturnType<typeof scan>> = [];
    const tried = new Set<string>();
    for (const port of findPorts(r.url)) {
      for (const x of await scan(port)) if (!found.some(y => y.url === x.url)) found.push(x);
      // Repair: a stick of this admin's, minted again on this PC's box (the same address or network card; the scan says
      // which linked PC it takes over). It is on a home network and proves itself with the stick's own key, so it is
      // linked again with the admin key at once: no setup code, and its staff move to it (the add action heals it).
      // Repair was pressed on this card, so it is the person's pick: one known by its address alone is taken over too.
      const stick = found.find(f => f.mine && !f.linked && f.heals?.id === r.id);
      if (stick) {
        const a = await remotes({ action: 'add', url: stick.url, adminKey: true, heal: r.id });
        if (a.status !== 200) return { status: a.status, body: { error: `"${labelOf(r)}" was found as a stick minted again, but linking it again did not work: ${String((a.body as { error?: unknown }).error ?? 'no reason given')}` } };
        return { status: 200, body: { ...(a.body as Record<string, unknown>), note: findagain.repairedWords(stick.heals!.name), repaired: true } };
      }
      // The same stick started again, with its links gone (a stick with no persistent partition keeps none over a
      // power-off): still at its address, still the stick this PC minted, and it refused the saved link. Linked again
      // through the same door, where the stick proves itself with its own key.
      const again = refused ? found.find(f => f.mine && f.linked && f.url === r.url && f.id === r.id) : undefined;
      if (again) {
        const a = await remotes({ action: 'add', url: again.url, adminKey: true });
        if (a.status !== 200) return { status: a.status, body: { error: `"${labelOf(r)}" was started again from its stick and lost its link, but linking it again did not work: ${String((a.body as { error?: unknown }).error ?? 'no reason given')}` } };
        return { status: 200, body: { ...(a.body as Record<string, unknown>), note: findagain.restartedWords(labelOf(r)), repaired: true } };
      }
      // Read after the scan: every PC that answered it is now in the ARP table.
      const order = findagain.rankFound(r, found, findagain.ipForMac(await findagain.readArp(), r.mac));
      for (const url of order) {
        if (tried.has(url)) continue;
        tried.add(url);
        if (await share.homeNetworkWhy(url)) continue;
        if (!(await answersAt(r, url))) continue;
        return moveTo(url);
      }
    }
    if (refused) return { status: 409, body: { error: findagain.cannotRepairWords(labelOf(r)) } };
    return { status: 404, body: { error: findagain.notFoundWords(labelOf(r), found.length, found.filter(f => f.linked && f.id !== r.id).map(f => ({ name: (o => (o ? labelOf(o) : f.name))(s.remotes.find(x => x.id === f.id)), url: f.url }))) } };
  } else if (b.action === 'answer') {
    // "I need to use this PC, halt all use for N hours", from that PC's lock screen: Log out (for those hours) or Not now.
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    let res: Response;
    try {
      res = await workerPost(r, '/worker/ask-answer', { at: String(b.at ?? ''), yes: b.yes === true }, AbortSignal.timeout(15_000));
    } catch (e) {
      return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}), so it was not answered. Try again when it is on.` } };
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    await hello(r, 4000).catch(() => undefined);
    if (!res.ok) return { status: res.status, body: { error: `"${r.name}" said: ${String(data.error ?? `no (${res.status})`)}` } };
    return { status: 200, body: { text: String(data.text ?? 'Answered.') } };
  } else if (b.action === 'back') {
    // F7 E5: start a PC again after someone there pressed "I need to use the pc". Within the hour it asks first.
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    let res: Response;
    try {
      res = await workerPost(r, '/worker/back', { confirm: b.confirm === true }, AbortSignal.timeout(15_000));
    } catch (e) {
      return { status: 502, body: { error: (e as Error).message } };
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { status: res.status, body: { error: `"${r.name}" said: ${String(data.error ?? `no (${res.status})`)}`, needConfirm: data.needConfirm === true } };
    await hello(r, 4000).catch(() => undefined);
    return { status: 200, body: { text: String(data.text ?? 'Started again.') } };
  } else if (b.action === 'away-end') {
    // Change time on the lockout card: a new end for that PC's lockout, never past 12 hours from when it began (that PC
    // checks it). Through its sealed link, as Start it again (action 'back'), a host's link only.
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    let res: Response;
    try {
      res = await workerPost(r, '/worker/away-end', { until: String(b.until ?? '') }, AbortSignal.timeout(15_000));
    } catch (e) {
      return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}), so its time was not changed.` } };
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    // A TOMLIN there from before Change time has no such door: Remove lock still works there.
    if (res.status === 404) return { status: 409, body: { error: `"${r.name}" runs an older TOMLIN that cannot change its lockout time. Update it, or press Remove lock.` } };
    if (!res.ok) return { status: res.status, body: { error: `"${r.name}" said: ${String(data.error ?? `no (${res.status})`)}` } };
    await hello(r, 4000).catch(() => undefined);
    const until = typeof data.until === 'string' ? data.until : String(b.until ?? '');
    return { status: 200, body: { text: `"${r.name}" is locked out until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then starts again by itself.`, until } };
  } else if (b.action === 'backups-only') {
    // "Backups only" on or off for one linked PC. On: its hires (and a job worker set to it) stop using it; asked
    // first when there are any, naming them.
    const r = s.remotes.find(x => x.id === String(b.id ?? ''));
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    const on = b.on === true;
    const id = r.id;
    const onIt = (ref: string | null | undefined) => { const x = brains.parseRef(ref); return x.kind === 'remote' && x.pc === id; };
    const hires = on ? d.staff.list().filter(m => onIt(m.model) || onIt(m.fallback)) : [];
    if (hires.length && b.confirm !== true) {
      const names = hires.map(m => m.name);
      return { status: 409, body: { needConfirm: true, error: `${names.length === 1 ? names[0] + ' works' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ' work'} on "${r.name}". Backups only takes them off it: each one moves to their second model, or has no model until you pick one (Hire staff, Change).` } };
    }
    await d.store.saveSettings({ remotes: (await d.store.settings()).remotes.map(x => (x.id === id ? { ...x, backupsOnly: on || undefined } : x)) });
    // A Backups only PC cannot be in the cluster (the cluster refuses it the other way round): it leaves the set.
    if (on) await d.store.saveSettings({ cluster: without((await d.store.settings()).cluster, id) });
    if (on) {
      for (const m of hires) {
        if (onIt(m.model)) await d.staff.change(m.id, { model: onIt(m.fallback) ? null : m.fallback ?? null, fallback: null });
        else await d.staff.change(m.id, { fallback: null });
      }
    }
    await hello((await d.store.settings()).remotes.find(x => x.id === id)!, 4000).catch(() => undefined);
  } else if (b.action === 'borrow-max') {
    // Max mode: "Don't borrow from it" (on: false) or borrow again (on: true). A linked PC whose owner ticked "Allow to be
    // used as part of a cluster" is borrowed from with no tick here; this is only the way out. Saved on this PC; the
    // environment variable TOMLIN_MAX, when it names PCs, still overrides it.
    const next = setBorrow(s.remotes, String(b.id ?? ''), b.on === true);
    if (!next) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    await d.store.saveSettings({ remotes: next });
  } else if (b.action === 'cluster') {
    // The cluster entry (src/cluster/members.ts): `members` rebuilds the set (ids of linked PCs), `on` switches it on or off;
    // either or both; `plain` is its Encrypted links switch (true: Not encrypted). While it is on its members are held for borrowing: their hires are taken off them (asked first, and
    // put back when it is switched off). `takesPart`: this PC loads the model itself (true, as always before) or stays out
    // and only sends the chat, with the strongest member that can loading it (false; src/cluster/loader.ts). Refused, in
    // plain words, when no member can load it now: never switched on when it could not run a model.
    const was = s.cluster;
    let next = was;
    if (Array.isArray(b.members)) next = withMembers(next, b.members, s.remotes.map(r => r.id));
    // A PC added now must answer now: one that is off, asleep or not answering cannot join (it could not load or lend).
    for (const id of next.members.filter(x => !was.members.includes(x))) {
      const r = s.remotes.find(x => x.id === id);
      if (!r) continue;
      const h = await hello(r, 4000).then(x => ({ ok: true, away: x.away }), () => ({ ok: false, away: undefined }));
      const why = addWhy(labelOf(r), { ...h, seenAt: seen.get(id)?.at ?? null });
      if (why) return { status: 400, body: { error: why } };
    }
    const loose = next.members.map(id => s.remotes.find(r => r.id === id)).filter(r => r?.backupsOnly === true);
    if (loose.length) return { status: 400, body: { error: `${loose.map(r => `"${labelOf(r!)}"`).join(' and ')} ${loose.length === 1 ? 'is' : 'are'} set to Backups only, so ${loose.length === 1 ? 'it' : 'they'} cannot be in the cluster. Untick Backups only on ${loose.length === 1 ? 'its' : 'their'} card first (Network, Linked PCs).` } };
    if (typeof b.on === 'boolean') {
      const set = withOn(next, b.on);
      if (!set) return { status: 400, body: { error: 'The cluster has no PC in it yet. Pick the PCs for it first (Network, Cluster).' } };
      next = set;
    }
    // "Encrypted links": the host's one choice for the whole cluster, from the next load (a running stream keeps its
    // kind). Never a permission on the members; one that cannot run unencrypted keeps the whole load encrypted (rpcFor).
    const plainWas = was.plain === true;
    if (typeof b.plain === 'boolean') next = withPlain(next, b.plain);
    const said: string[] = [];
    if (typeof b.plain === 'boolean' && b.plain !== plainWas) {
      // Said now when a member's last hello shows a TOMLIN that cannot (an older one still needing its own permission).
      const old = b.plain ? next.members.flatMap(id => { const r = s.remotes.find(x => x.id === id); const h = seen.get(id); return r && h && h.plainLinks !== true ? [`"${labelOf(r)}"`] : []; }) : [];
      said.push(b.plain ? `The cluster's links are NOT encrypted from the next load (unload and load the model to change one loaded now).${old.length ? ` But ${old.join(' and ')} ${old.length === 1 ? 'runs' : 'run'} an older TOMLIN that cannot take an unencrypted link, so every load stays encrypted until ${old.length === 1 ? 'it is' : 'they are'} updated.` : ''}` : `The cluster's links are encrypted from the next load (unload and load the model to change one loaded now).`);
    }
    // No PC in the cluster yet: "takes part" is only saved (on) or cleared (off); there is nobody to load the model instead.
    const empty = !next.members.length;
    if (empty && b.takesPart === false) next = withHere(next, true)!;
    const wantOut = !empty && (typeof b.takesPart === 'boolean' ? !b.takesPart : next.out === true);
    // Only the owner's own press makes "takes part" a saved choice; nothing else switches it on.
    if (!wantOut && (next.out || b.takesPart === true)) next = withHere(next, true, '', b.takesPart === true)!;
    if (typeof b.loader === 'string' && !wantOut) return { status: 400, body: { error: 'A node loads the model only while this PC stays out of the cluster ("This PC takes part" off).' } };
    if (wantOut) {
      // Each member asked now, so the choice reads what they say this moment (on, its links, its network).
      await Promise.all(s.remotes.filter(r => next.members.includes(r.id)).map(r => hello(r, 4000).catch(() => undefined)));
      const facts = membersFacts(next, (await d.store.settings()).remotes);
      // A loader already chosen stays while it still can (the set changed around it); switching out picks afresh.
      // `loader`: the owner picked which node loads (the Model host's "Make it the loader"): refused, with why, when it cannot.
      const asked = typeof b.loader === 'string' ? facts.find(f => f.id === b.loader) : undefined;
      if (typeof b.loader === 'string') {
        if (!asked) return { status: 400, body: { error: 'That PC is not in the cluster.' } };
        const no = facts.length < 2 ? ['the cluster needs another PC for it to borrow from'] : loaderWhy(asked, facts);
        if (no.length) return { status: 400, body: { error: `"${asked.name}" cannot load the model for the cluster now: ${no.join('; ')}.` } };
      }
      const kept = asked ?? (typeof b.takesPart !== 'boolean' && facts.length >= 2 ? facts.find(f => f.id === next.loader && !loaderWhy(f, facts).length) : undefined);
      const chosen = kept ? { loader: kept, notes: [] as string[] } : chooseLoader(facts);
      if ('why' in chosen) {
        if (typeof b.takesPart === 'boolean') return { status: 400, body: { error: `This PC cannot stay out of the cluster yet: ${chosen.why.replace(/\.$/, '')}.` } };
        next = withHere(next, true)!;
        said.push(`This PC takes part in the cluster again (it loads the model): ${chosen.why.replace(/\.$/, '')}.`);
      } else {
        next = withHere(next, false, chosen.loader.id)!;
        if (next.loader !== was.loader || !was.out) said.push(`This PC now connects to the cluster and sends the chat. "${chosen.loader.name}" loads the model from its own disk and borrows from the other PCs in the cluster.`, ...chosen.notes);
      }
    }
    const changed = next.on !== was.on || next.members.join() !== was.members.join() || next.loader !== was.loader;
    // A model loaded with Max mode holds the members' cards and RAM through open streams: changing the cluster under it
    // would say "Off" while they are still in use, or hold PCs the model does not use. It is unloaded first.
    const busy = changed ? lendersInUse() : [];
    if (busy.length) return { status: 409, body: { error: `A model loaded here is using ${busy.map(n => `"${n}"`).join(' and ')} through Max mode now. Unload it first, then change the cluster.` } };
    // PCs that become held now: their staff come off them first. PCs let go: their staff go back.
    const taken = next.on ? next.members.filter(id => heldFor(next, id) && !heldFor(was, id)) : [];
    const freed = was.members.filter(id => heldFor(was, id) && !heldFor(next, id));
    const refOn = (pc: string) => (ref: string | null | undefined) => { const x = brains.parseRef(ref); return x.kind === 'remote' && x.pc === pc; };
    const hires = taken.length ? d.staff.list().filter(m => taken.some(pc => refOn(pc)(m.model) || refOn(pc)(m.fallback))) : [];
    if (hires.length && b.confirm !== true) {
      const names = hires.map(m => m.name);
      const where = taken.map(id => `"${labelOf(s.remotes.find(r => r.id === id)!)}"`).join(' and ');
      return { status: 409, body: { needConfirm: true, error: `${names.length === 1 ? names[0] + ' works' : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ' work'} on ${where}. A cluster that is on holds those PCs for big models: each one moves to their second model, or has no model until you pick one (Hire staff, Change). They go back when the cluster is switched off.` } };
    }
    // Staff first, then the set: a chat running on a PC that is about to be held has moved before the hold begins.
    // J2-13: what each moved hire was, so a refusal below puts them back.
    const hiresWas = new Map<string, { model: string | null; fallback: string | null; parked: unknown; active: string | null }>();
    for (const pc of taken) {
      const on = refOn(pc);
      for (const m of d.staff.list()) {
        const change = whenReleased(m, pc, on);
        if (!change) continue;
        if (!hiresWas.has(m.id)) hiresWas.set(m.id, { model: m.model ?? null, fallback: m.fallback ?? null, parked: m.parked ?? [], active: m.active ?? null });
        await d.staff.change(m.id, change);
      }
    }
    // A cluster this PC stays out of runs on its loader, which borrows from the other members over direct links
    // (src/jobrun/peercluster.ts): set up there before the choice is saved, so a refusal leaves everything as it was
    // (the hires moved above are put back).
    const runs = (c: typeof next) => (c.on && c.out && c.loader ? c.loader : '');
    if (runs(next) && seen.get(runs(next))?.cluster?.hosts) {
      const why = await clusterOnLoader(runs(next), next.members, true, next.plain === true);
      if (why) {
        for (const [id, back] of hiresWas) await d.staff.change(id, back);
        return { status: 409, body: { error: `This PC cannot stay out of the cluster yet: ${why.replace(/\.$/, '')}.` } };
      }
    }
    await d.store.saveSettings({ cluster: next });
    // The loader before, no longer running it (switched off, another loader, or this PC takes part again): told now.
    if (runs(was) && runs(was) !== runs(next)) void clusterOnLoader(runs(was), [], false).catch(() => '');
    for (const pc of freed) {
      for (const m of d.staff.list()) {
        const back = restored(m, pc);
        if (back) await d.staff.change(m.id, back);
      }
    }
    // Each PC whose state changed answers again now, so its models show or hide at once.
    const touched = new Set([...was.members, ...next.members]);
    await Promise.all((await d.store.settings()).remotes.filter(r => touched.has(r.id)).map(r => hello(r, 4000).catch(() => undefined)));
    if (next.on && !was.on && !next.out && d.chat?.view.state === 'connected') said.push('The model loaded now keeps running on this PC alone. Load it again to use the cluster.');
    if (next.on) said.push(...clusterGaps());
    if (said.length) note = said.join(' ');
  } else if (b.action === 'on-it' || b.action === 'remove') {
    const id = String(b.id ?? '');
    if (!s.remotes.some(r => r.id === id)) return { status: 404, body: { error: 'That PC is no longer linked.' } };
    const gone = (ref: string | null | undefined) => { const x = brains.parseRef(ref); return x.kind === 'remote' && x.pc === id; };
    if (b.action === 'on-it') return { status: 200, body: { hires: d.staff.list().filter(m => gone(m.model) || gone(m.fallback)).map(m => m.name) } };
    // A hire whose brain was on that PC (what it had loaded, or one of its shared models) no longer points at it. Done
    // first: a removal that fails part-way leaves the PC linked, so pressing Remove again finishes it.
    for (const m of d.staff.list()) {
      const change = whenReleased(m, id, gone, b.forGood === true);
      if (change) await d.staff.change(m.id, change);
    }
    // The standing jobs this PC set there end with the link (AJ3): that PC is told now, if it answers. One that is off
    // is told when it is next seen (src/jobrun/endlater.ts), unless it is linked here again first.
    const there = s.remotes.find(r => r.id === id)!;
    if (there.role !== 'guest') {
      const ended = await endLinkedThere(async (body, signal) => {
        const got = await workerPost(there, '/worker/agents', body, signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000));
        return { status: got.status, body: await got.json().catch(() => ({})) };
      }).catch(() => ({ how: 'none' as const, count: 0, failed: 0 }));
      if (ended.how === 'none') await keepEndLater(d.store, there).catch(e => log.warn('link', `The removed link to ${pcLog(there)} could not be kept to tell it later: ${(e as Error).message}`));
      // An older TOMLIN there cannot tell whose jobs are whose; one that did not answer keeps them: either is said.
      if (removeNote(labelOf(there), ended)) note = removeNote(labelOf(there), ended);
      // In the log, that PC as the log names it (src/pclog.ts); the page's note keeps its card name.
      if (note) log.info('link', removeNote(pcLog(there), ended) || note);
    }
    await d.store.saveSettings({ remotes: (await d.store.settings()).remotes.filter(r => r.id !== id) });
    seen.delete(id);
  } else return { status: 400, body: { error: 'Unknown worker action.' } };
  return { status: 200, body: note ? { ...(await setup()), note } : await setup() };
}

/**
 * The link at `url` of the system answering there now (src/stickheal.ts systemAt). A TOMLIN whose id no link here has,
 * and that is not a stick, may still be one linked before its id was kept: it is its own link when that link's keys work
 * there. undefined: another system at that address, not linked from here yet.
 */
async function systemThere(atUrl: Remote[], who: Record<string, unknown>, isStick: (r: Remote) => boolean, url: string, knownIds: ReadonlySet<string>): Promise<Remote | undefined> {
  const match = systemAt(atUrl, who, isStick, knownIds);
  if (match || who.usb === true) return match;
  for (const x of atUrl.filter(y => !isStick(y))) if (link.keysOf(x.key) && (await answersAt(x, url))) return x;
  return undefined;
}

/** This PC's home connections with their routers (Windows' own list), or its addresses alone when that cannot be read. */
async function ownNow(): Promise<linkhelp.Own[]> {
  const adapters = await netfacts.readAdapters();
  return adapters ? linkhelp.homeOf(adapters) : lanList().map(n => ({ alias: n.via, address: n.address, prefix: 24, gateway: null }));
}

/**
 * The link helper, from this PC (2.0.64): the address and name typed are read, then the other PC is tested from here
 * (a ping, the node port, its hello) and Windows' list of nearby devices is read, and it all becomes one verdict
 * (src/linkhelp.ts diagnoseLink). Only home-network addresses are ever asked; nothing is changed anywhere.
 */
async function diagnose(b: Record<string, unknown>): Promise<linkhelp.Verdict> {
  const port = Number(b.port) >= 1 && Number(b.port) <= 65535 ? Math.trunc(Number(b.port)) : share.DEFAULT_SHARE.port;
  const own = await ownNow();
  const address = String(b.address ?? '').trim().slice(0, 200);
  const name = String(b.name ?? '').trim().slice(0, 63);
  const nodeOn = b.nodeOn === true ? true : b.nodeOn === false ? false : null;
  const advice = address ? linkhelp.addressAdvice(address, own, port) : null;
  const named = name ? { found: await netfacts.lookupName(name) } : null;
  let host: string | null = null;
  let at = port;
  if (advice?.url && !advice.problem) {
    const u = new URL(advice.url);
    host = u.hostname.replace(/^\[|\]$/g, '');
    at = Number(u.port) || port;
    // A name is asked only when every address it gives is on the home network (S6).
    if (!isIP(host) && (await share.homeNetworkWhy(advice.url))) host = null;
  }
  if (!host && named) host = named.found.find(ip => isIP(ip) === 4 && own.some(o => linkhelp.sameNet(o.address, ip, o.prefix))) ?? null;
  let ping: boolean | null = null;
  let probe: linkhelp.Probe | null = null;
  let whoami: linkhelp.LinkFacts['whoami'] = null;
  if (host) {
    [ping, probe] = await Promise.all([isIP(host) ? netfacts.pingHost(host) : Promise.resolve(null), netfacts.probePort(host, at)]);
    if (probe === 'open') {
      try {
        const j = (await (await fetch(`http://${isIP(host) === 6 ? `[${host}]` : host}:${at}/worker/whoami`, { signal: AbortSignal.timeout(4000) })).json()) as Record<string, unknown>;
        whoami = { tomlin: j.app === 'smart-manager', version: String(j.version ?? '').slice(0, 20), linkOk: Number(j.link) === link.LINK_VERSION };
      } catch {
        whoami = { tomlin: false, version: '', linkOk: false };
      }
    }
  }
  const v6Only = linkhelp.countV6Only(await netfacts.readNeighbors(), own);
  return linkhelp.diagnoseLink({ own, nodeOn, address, name, port: at, ping, probe, whoami, named, v6Only });
}

/**
 * The ports "Find it on my network" scans for a linked PC, in turn: its saved port, then the usual port when that is
 * another (a saved address that cannot be read: the usual port only).
 */
/** PCs one guest pass code is tried on at most (a guest network found by the scan). */
export const JOIN_MAX = 12;
/** Why no PC of a guest network took the code: the first PC's own words, said once. */
export const joinNoneWords = (refused: { error: string }[]): string => `None of those PCs took that code. ${refused[0]?.error ?? ''} Check the code with the person who gave it to you.`.replace(/\s+/g, ' ').trim();

export function findPorts(url: string): number[] {
  const usual = share.DEFAULT_SHARE.port;
  let port = usual;
  try {
    port = Number(new URL(url).port) || usual;
  } catch {
    // A saved address that cannot be read: the usual port.
  }
  return port === usual ? [usual] : [port, usual];
}

/**
 * Whether a PC the scan found answering as linked card `match` is new here all the same, to be added, not "already
 * connected" or "no longer accepts this PC's link": a stick of this admin's minted again (its stick names another PC, or
 * none), or a PC installed from one of this PC's install sticks that waits for approval (`pending`: it may keep the id of
 * the stick it was installed from, but holds none of this PC's links yet).
 */
export function newAtCard(o: { mine: boolean; pending: boolean; match: { id: string } | undefined; stickPc: string | undefined }): boolean {
  return !!o.match && ((o.mine && o.stickPc !== o.match.id) || o.pending);
}

/**
 * "Find PCs on my network": asks every address next to this PC's own (the same /24) whether TOMLIN is there with
 * sharing on. Each answers only its name and whether it asks for a PIN; linking still needs its setup code. A PC
 * linked before is "broken" when its saved link cannot work (made before links were encrypted): it needs linking again.
 */
async function scan(port: number): Promise<{ url: string; name: string; pin: boolean; linked: boolean; broken: boolean; version: string; id: string | null; state: string; stateText: string; canAsk: boolean; ask: unknown; usb: boolean; mine: boolean; guests: string[]; self: string | null; heals?: { id: string; name: string; byCard: boolean; text: string }; shares?: { id: string; name: string; text: string }; moves?: { id: string; name: string; text: string }; fix?: string; old?: string; install?: { waiting?: string; why?: string; stick?: string }; from?: string }[]> {
  // This PC's admin key's tag (Bootable USB): a node minted here says so, names its stick, and is added with no setup
  // code when that stick is on this PC's list and not marked lost. A scan that finds one notes when it was last seen.
  const usb = usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}).catch(() => ({})));
  const ownTag = usb.key ? adminkey.keyTag(usb.key.pub) : '';
  const seenSticks: string[] = [];
  const vouchers: { url: string; voucher: unknown }[] = [];
  // The install sticks and the PCs they installed, for naming the stick a PC came from.
  const installs = installkey.cleanInstalls(await d.store.readJson<unknown>(installkey.INSTALLS_FILE, {}).catch(() => ({})));
  const installLabel = (stickId: string) => installs.sticks.find(k => k.id === stickId)?.label ?? '';
  const own = new Set(lanAddresses().map(a => `http://${a}:${shareState.port}`));
  // One box can hold two links at one address (Windows with its own TOMLIN, and a Bootable USB stick, given the same
  // address by the router): the one found there is told by its own id, or its kind (src/stickheal.ts systemAt).
  const all = (await d.store.settings()).remotes;
  // The names given to linked PCs, read with the list above: a stick of this PC's linked again by itself while the scan
  // runs (relinkOwnStick) moves its name to its new id, and read after that, the offer below named the stick, not the PC.
  const profiles = await new PcProfileStore(join(d.store.dir, 'pc-profiles')).all().catch(() => ({}) as Record<string, never>);
  const isStick = (r: Remote) => wasStick(r, usb) || seen.get(r.id)?.usb === true;
  const knownIds = new Set(all.map(r => r.id));
  // The stick each address answered as (a stick of this admin's), for its own record on the list.
  const stickAt = new Map<string, string>();
  const linked = new Set(all.map(r => r.url));
  const saved = new Map<string, Remote>();
  const broken = (url: string) => saved.has(url) && !link.keysOf(saved.get(url)!.key);
  // Every address on the home network beside this PC's, and the PCs this one is linked to wherever they are (another
  // range or port): a network this PC is a guest on always shows what it is there.
  const targets = [...new Set([...share.scanTargets(lanAddresses()).map(ip => `http://${ip}:${port}`), ...linked])];
  const found: Awaited<ReturnType<typeof scan>> = [];
  // What this PC is to each one found: its admin, a guest (and until when), a guest whose pass expired, or nothing yet.
  const standing = (url: string) => {
    const r = saved.get(url);
    const f = guestpass.foundState(r && !broken(url) ? r : undefined);
    return { id: r?.id ?? null, state: f.state, stateText: f.text, canAsk: f.state === 'expired' && r?.passEnd?.canAsk === true && !r?.askOut, ask: r?.askOut ? { state: 'waiting', held: true } : r?.passEnd?.ask ?? null };
  };
  // 64 at a time, a short wait each: a home network of 254 addresses takes a few seconds.
  for (let i = 0; i < targets.length; i += 64) {
    await Promise.all(targets.slice(i, i + 64).map(async url => {
      if (own.has(url)) return;
      // A linked PC saved by name: checked to be on the home network first, as before every request to it.
      if (linked.has(url) && (await share.homeNetworkWhy(url))) return;
      try {
        const r = await fetch(`${url}/worker/whoami`, { signal: AbortSignal.timeout(1500) });
        const j = (await r.json()) as Record<string, unknown>;
        if (!r.ok || j.app !== 'smart-manager') return;
        const stick = adminkey.cleanStickId(j.stick);
        const ours = !!ownTag && Array.isArray(j.admin) && j.admin.includes(ownTag);
        const mine = ours && !!usbadmin.stickPubOf(usb, stick);
        if (mine) {
          seenSticks.push(stick);
          stickAt.set(url, stick);
        }
        // Installed on its own Debian from one of this PC's install sticks and not approved yet: it shows a voucher. It may
        // say the id of the stick it was installed from (an old card here), but it holds none of this PC's links yet.
        const pending = ours && !mine && !!j.voucher;
        const atUrl = all.filter(x => x.url === url);
        const match = await systemThere(atUrl, j, isStick, url, knownIds);
        if (match) saved.set(url, match);
        // A stick minted again (a new identity at the same address): the link saved for that address is the old stick's,
        // which it no longer holds, so it is offered as new (Add, with the admin key), not as "already connected". An
        // installed PC waiting for approval is new the same way: never "no longer accepts this PC's link".
        const remint = newAtCard({ mine, pending, match, stickPc: usb.sticks.find(x => x.id === stick)?.pc });
        // Its saved link tried there (not a guest's, whose host says what became of the pass): one refused needs linking
        // again (a stick of this admin's: Add with the admin key), said plainly, with the code box open.
        const refused = !!match && !remint && match.role !== 'guest' && !!link.keysOf(match.key) && !(await answersAt(match, url));
        // A linked PC at another address, by its own id: moved (its link works here: Repair saves the address), or its
        // link is gone there (Link again with its setup code keeps its chats, staff and settings).
        const wid = whoamiId(j);
        const elsewhere = !match && wid && !pending ? all.find(x => x.id === wid && x.url !== url) : undefined;
        const moved = elsewhere && link.keysOf(elsewhere.key) ? await answersAt(elsewhere, url) : false;
        // Another system at the address of a linked PC: offered as a PC of its own, and said, so neither link is lost.
        const other = !match && !elsewhere && atUrl.length ? atUrl[0] : undefined;
        const older = Number(j.link) !== link.LINK_VERSION;
        // A stick made with this PC's admin key but not on its list (or marked lost): no setup code links it, only Mint.
        const gone = ours && !mine && !pending && j.usb === true;
        const fix = older ? { old: findagain.olderWords(String(j.version ?? '').slice(0, 20)) }
          : gone ? { fix: findagain.stickGoneWords(usb.sticks.some(x => x.id === stick && x.lost)), gone: true }
          : refused ? { fix: mine ? findagain.stickAgainWords(match!.name) : findagain.relinkWords(match!.name, url, url) }
          : elsewhere && moved ? { moves: { id: elsewhere.id, name: elsewhere.name, text: findagain.movedWords(elsewhere.name, elsewhere.url) } }
          : elsewhere ? { fix: findagain.relinkWords(elsewhere.name, elsewhere.url, url) }
          : {};
        // Installed on its own Debian from one of this PC's install sticks (src/installkey.ts): checked after the scan.
        if (pending) vouchers.push({ url, voucher: j.voucher });
        // Which of this PC's sticks it came from, in words (an approved installed PC: the install stick that installed it).
        const rec = mine ? usb.sticks.find(x => x.id === stick) : undefined;
        const appr = rec?.drive === 'installed' ? installs.approved.find(a => a.id === stick) : undefined;
        const from = !rec ? undefined : appr ? `installed from your stick "${installLabel(appr.stick) || 'Install stick'}"` : rec.drive === 'installed' ? 'installed from one of your install sticks' : `started from your stick ${adminkey.showId(stick)}`;
        found.push({ ...(from ? { from } : {}), url, name: share.cleanName(j.name ?? 'Worker PC'), pin: j.pin === true, linked: !!match && !remint, broken: broken(url) || refused, ...fix, version: String(j.version ?? '').slice(0, 20), ...standing(remint ? '' : url), usb: j.usb === true, mine, guests: guestpass.cleanNets(j.guests), self: wid || null, ...(other ? { shares: { id: other.id, name: other.name, text: sharedWords(other.name) } } : {}) });
      } catch {
        // Nothing there.
      }
    }));
  }
  // Each installed PC that showed a voucher: on the waiting list (one save, after the scan), or why not.
  if (vouchers.length) {
    let st = installkey.cleanInstalls(await d.store.readJson<unknown>(installkey.INSTALLS_FILE, {}).catch(() => ({})));
    for (const v of vouchers) {
      const f = found.find(x => x.url === v.url)!;
      const why = installkey.voucherWhy(st, v.voucher);
      const label = installLabel(installkey.cleanVoucher(v.voucher)?.stick ?? '') || 'Install stick';
      if (why) f.install = { why, stick: label };
      else {
        st = installkey.seen(st, v.voucher, v.url.replace('http://', ''));
        f.install = { waiting: installkey.cleanVoucher(v.voucher)!.pc, stick: label };
        f.from = `installed from your stick "${label}"`;
      }
    }
    await d.store.writeJson(installkey.INSTALLS_FILE, st).catch(notSaved('link', installkey.INSTALLS_FILE));
  }
  // A stick of this admin's not linked yet, on a box this PC knows (src/stickheal.ts): its own record on the list, the
  // same network card (the ARP table, read once now that every PC has answered), or the same address. Never when it says
  // the id of a PC linked here (that PC moved: Repair). Add sends the PC's id, so an offer by the address alone is
  // taken only when the person presses it.
  const fresh = found.filter(f => f.mine && !f.linked);
  if (fresh.length) {
    const arp = await readArp();
    for (const f of fresh) {
      // Only a stick's link is taken over: Windows on the same box has the same address and network card.
      const ip = wake.ipOf(f.url);
      const t = healTarget(all, { url: f.url, mac: ip ? wake.macFromArp(arp, ip) : null, whoId: f.self ?? '', named: namedBy(usb, stickAt.get(f.url) ?? '') }, r => isStick(r) && sameKind(usb, stickAt.get(f.url) ?? '', r.id));
      if (!t) continue;
      const name = shownName((profiles as Record<string, Parameters<typeof shownName>[0]>)[t.card.id], t.card.name);
      f.heals = { id: t.card.id, name, byCard: t.by === 'card', text: healWords(name, t.by) };
    }
  }
  if (seenSticks.length) {
    const now = new Date().toISOString();
    const r = usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}).catch(() => ({})));
    await d.store.writeJson(usbadmin.FILE, seenSticks.reduce((x, id) => usbadmin.withStick(x, id, { lastSeen: now }), r)).catch(notSaved('link', usbadmin.FILE));
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}
