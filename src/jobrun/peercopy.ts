// A model copied straight from one PC to another (src/peerlink.ts, scope "copy"), with no host in the middle: the host
// only orders it, and follows it. This PC (the target) pulls the model from its peer (the source) with the same carry
// code a copy from a linked PC uses (src/carry.ts pull), over a peer's wire (src/jobrun/peerwire.ts): in pieces, each
// sealed, written to a .part file here, carried on from where it stopped. The source answers the read doors only, and
// only for a model it shares (its "Sharing of models" tick). When the last byte is in, both PCs hash the file in ranges
// and it is used only when every range matches. The copy lives here: if the host goes away, it goes on.
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import * as carry from '../carry.ts';
import * as peerlink from '../peerlink.ts';
import { shippedHashes } from '../hfhashes.ts';
import { cleanSums, destFor, sumsRisk } from './copies.ts';
import { peerWire } from './peerwire.ts';
import { shareState } from './node.ts';
import { d } from './shared.ts';
import { cleanName } from '../share.ts';

const transfers = new carry.Transfers();
const GBs = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);

type Done = { status: number; body: Record<string, unknown> };

/** Which host (its keep, as the door names it) started each transfer (this run's id). */
const hostOf = new Map<string, string>();
/**
 * The copy asked for this peer, running or the last, by the host asking (J2-29): one host never reads or stops a copy
 * another host started from the same peer.
 */
const latest = (pc: string, by = '') => transfers.view().find(t => t.pc === pc && (hostOf.get(t.id) ?? '') === by) ?? null;

/**
 * A copy that came in whole and was checked against the source's file, kept on disk: a host moving a model between two
 * linked PCs deletes it from the first PC only when this PC says so for that copy (`copy`, an id that outlives a restart).
 * `risk`: why the first PC's file must stay although every range matched (its whole SHA-256 as read here does not match
 * the source's download record, or any published version of it, or a read was not steady): such a copy is never said
 * checked, so no host deletes the first PC's file on it, an older host included.
 */
interface Checked { copy: string; pc: string; kind: 'chat' | 'image'; model: string; files: { path: string; bytes: number }[]; at: number; risk?: string }
const CHECKED_FILE = 'peer-checked.json';
const KEEP_CHECKED = 50;
/** Which transfer (this run's id) carries which copy id. */
const copyOf = new Map<string, string>();

async function readChecked(): Promise<Checked[]> {
  const kept = await d.store.readJson<unknown>(CHECKED_FILE, []).catch(() => []);
  return Array.isArray(kept) ? (kept as Checked[]).filter(x => x && typeof x.copy === 'string' && Array.isArray(x.files)) : [];
}

/** One write at a time: copies run side by side, and each adds its line to the same file. */
let writing: Promise<void> = Promise.resolve();
function keepChecked(c: Checked): Promise<void> {
  const next = writing.then(async () => {
    const list = [c, ...(await readChecked()).filter(x => x.copy !== c.copy)].slice(0, KEEP_CHECKED);
    await d.store.writeJson(CHECKED_FILE, list);
  });
  writing = next.catch(() => undefined);
  return next;
}

/** The checked record of copy `copy`, only while every file it names is still here at its checked size. */
async function checkedNow(copy: string): Promise<Checked | null> {
  const c = (await readChecked()).find(x => x.copy === copy);
  if (!c || !c.files.length) return null;
  for (const f of c.files) if ((await carry.sizeOf(f.path)) !== f.bytes) return null;
  return c;
}

/** `state` for one copy: its transfer while this run knows it, and whether it came in checked (kept across a restart). */
async function stateOf(copy: string): Promise<Done> {
  const t = transfers.view().find(x => copyOf.get(x.id) === copy) ?? null;
  const c = await checkedNow(copy);
  // `files`: the names of the files that came in and were checked: a host moving the model deletes only those on the first PC.
  // `hashed`: each file's whole SHA-256 was held against the source's download record and the published files before
  // it was said checked (a host deletes the first PC's file only then). `kept`: matched, but the first PC's file must stay.
  return { status: 200, body: { transfer: t && { ...t, copy }, checked: c && !c.risk ? { copy: c.copy, kind: c.kind, model: c.model, at: c.at, files: c.files.map(f => basename(f.path)), hashed: true } : null, kept: c?.risk ? { copy: c.copy, risk: c.risk } : null } };
}

/** The host's order at /worker/peer-copy: `start` a copy of model `model` from the peer `pc`, or ask its `state`, or `stop` it. */
export async function peerCopy(b: Record<string, unknown>, away: boolean, by?: string): Promise<Done> {
  const pc = String(b.pc ?? '');
  // The way in the asking host gave, else the newest: an older entry for the same PC may hold a key it no longer knows.
  const out = peerlink.outFor(shareState.peers ?? peerlink.NO_PEERS, pc, by);
  if (b.action === 'state') {
    if (typeof b.copy === 'string' && b.copy) return stateOf(b.copy.slice(0, 40));
    return { status: 200, body: { transfer: latest(pc, by) } };
  }
  if (b.action === 'stop') {
    const t = latest(pc, by);
    return { status: 200, body: { stopped: !!t && t.state === 'working' && transfers.stop(t.id) } };
  }
  if (b.action !== undefined && b.action !== 'start') return { status: 400, body: { error: 'that order is not one this PC knows.' } };
  if (!out) return { status: 404, body: { error: 'this PC has not been introduced to that PC.' } };
  if (!out.scopes.includes('copy')) return { status: 403, body: { error: `this PC is not allowed to copy models from "${out.name}" directly (the host did not give that pair "copy").` } };
  if (!carry.cleanAllow(shareState.allow).receive) return { status: 403, body: { error: `${carry.receiveRefused(shareState.name)}.` } };
  if (away) return { status: 503, body: { error: `${shareState.name} is being used by its owner for now. Try again later.` } };
  const kind = b.kind === 'image' ? 'image' : 'chat';
  const model = typeof b.model === 'string' ? b.model.slice(0, 300) : '';
  if (!model) return { status: 400, body: { error: 'no model was named.' } };
  const what = cleanName(b.name ?? model, 120, true) || 'a model';
  const w = peerWire(out);
  const copy = randomBytes(8).toString('hex');
  const t = transfers.start({ kind: 'copy', what, pc: out.pc, pcName: out.name }, async (progress, signal) => {
    const got = await carry.pull(w, { kind, model, dest: destFor(kind, model, out.name), progress, signal });
    // Proved against the source's own file before it is used: both PCs hash the same ranges. Each file's whole SHA-256
    // as read here comes with the check (no second read).
    const sums: { name: string; bytes: number; sha256: string }[] = [];
    const onWhole = (k: number, name: string, sha256: string) => void sums.push({ name: basename(got.files[k] ?? name), bytes: 0, sha256 });
    let diff: carry.RangeDiff | null = null;
    const why = await carry.verifyPulled(w, { kind, model, paths: got.files, wrote: got.wrote, progress, signal, onWhole, onDiff: x => void (diff = x) });
    if (why) throw Object.assign(new Error(carry.withDiff(`the copy from "${out.name}" did not check out (${why}). ${(await carry.dropPulled(got)) ? 'It was deleted here: copy it again.' : 'Delete it here and copy it again.'}`, diff, out.name)), { diff });
    const sizes = await Promise.all(got.files.map(f => carry.sizeOf(f)));
    for (const [k, s] of sums.entries()) s.bytes = sizes[got.files.findIndex(f => basename(f) === s.name)] ?? sizes[k] ?? 0;
    // L6: the ranges matched, but both reads on the source may have come from the same memory there, so a slip there
    // gives a wrong copy that still matches. Before a move may delete the source's file, the whole SHA-256 here is held
    // against what the source wrote down at download (an older TOMLIN there says nothing) and against the published files.
    const recorded = cleanSums(await w.ask('/worker/carry-files', { kind, model, sums: true }).then(a => a.sums).catch(() => null));
    const risk = sumsRisk(got.files.length, sums, recorded, shippedHashes(), 'here');
    // Kept before it is said done: a host deletes the first PC's copy only on this record (and never when it has a risk).
    await keepChecked({ copy, pc: out.pc, kind, model, files: got.files.map((path, k) => ({ path, bytes: sizes[k] })), at: Date.now(), ...(risk ? { risk } : {}) });
    d.carry.onInstalled();
    const bytes = sizes.reduce((n, x) => n + x, 0);
    if (risk) return `${what} is on this PC now (${GBs(bytes)}), copied straight from "${out.name}" and matched its file range by range, but ${risk}: a move keeps the file on "${out.name}". Check both before you delete either.`;
    return `${what} is on this PC now (${GBs(bytes)}), copied straight from "${out.name}" and checked against its file.`;
  });
  if ('error' in t) return { status: 409, body: t };
  copyOf.set(t.id, copy);
  hostOf.set(t.id, by ?? '');
  return { status: 200, body: { transfer: { ...t, copy } } };
}
