// Settings, Bootable USB: run TOMLIN on a diskless node. The admin key, the parts a stick carries (downloaded once and
// checked), the Debian ISO, the sticks plugged in, Mint and Remove, and the kinds of hardware the linked PCs have with
// the best run settings found for each (src/usbadmin.ts). Long steps (downloads, Mint) run here in the background; the
// page asks for their lines.
import * as installkey from '../installkey.ts';
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { plainFault } from '../plainfault.ts';
import { exists } from './disk.ts';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import * as adminkey from '../adminkey.ts';
import * as usbadmin from '../usbadmin.ts';
import { copyModelsToStick, fetchPin, INSTALL_LINES, INSTALL_ROOT_LINE, INSTALL_ROOT_LINE_SU, inspect, mintStick, partsHere, readPins, removeFromStick, sha256File, stickModelFiles, stickModelRows, wanted, type StickLook, type StickModelIn } from '../usbmint.ts';
import { partsOf } from '../gguf.ts';
import { visionPathFor } from '../capabilities.ts';
import { STICK_ALLOW } from '../usbnode.ts';
import { cleanAllow } from '../carry.ts';
import { cleanName } from '../share.ts';
import { pcKey, hereKey } from '../speed.ts';
import { HOME, VERSION, type Routes, chatModels, json, speeds, store } from './core.ts';
import { jobRoutes } from './jobs.ts';
import { cpuHere, memoryNow } from './thispc.ts';
import { chatList } from './panes.ts';
import { runSetOn } from '../jobrun/copies.ts';
import { shareState } from '../jobrun/node.ts';
import { workerPost } from '../jobrun/links.ts';
import { endLinkedThere } from '../agentdoor.ts';
import { keepEndLater } from '../jobrun/endlater.ts';
import type { Remote } from '../store.ts';

/** A stick's link about to be taken off this PC: the standing jobs this PC set there end with it, if it answers; else when it is next seen. */
async function endJobsOn(there: Remote): Promise<void> {
  const ended = await endLinkedThere(async (body, signal) => {
    const got = await workerPost(there, '/worker/agents', body, signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000));
    return { status: got.status, body: await got.json().catch(() => ({})) };
  }).catch(() => ({ how: 'none' as const }));
  if (ended.how === 'none') await keepEndLater(store, there).catch(() => undefined);
}

/** Where the stick's parts are kept once downloaded (not runtime/_downloads, which is swept of unpinned files). */
export const PARTS_DIR = join(HOME.home, 'usb-parts');
/** The ISO goes to the Downloads folder, where Rufus's file picker opens. */
export const ISO_DIR = join(homedir(), 'Downloads');

/**
 * A read fault (the file held past a wait, no access) is said, never taken as empty: kindsView saves after every read, and
 * empty records saved over this file lose the USB admin key pair and every minted stick (S1-44). Only "not there" is
 * empty (store.readJson), and a damaged file is set aside before anything is saved (src/atomic.ts readData).
 */
const unreadable = (what: string) => (e: unknown): never => {
  throw new Error(`${what} could not be read (${plainFault(e)}), so nothing was saved over it. Try again in a moment.`);
};
async function records(): Promise<usbadmin.UsbRecords> {
  return usbadmin.cleanRecords(await store.readJson<unknown>(usbadmin.FILE, {}).catch(unreadable('The Bootable USB records file (the USB admin key and the minted sticks)')));
}
async function saveRecords(r: usbadmin.UsbRecords): Promise<void> {
  await store.writeJson(usbadmin.FILE, r);
}
/** Install sticks and the PCs they installed (src/installkey.ts). */
async function installs(): Promise<installkey.InstallState> {
  return installkey.cleanInstalls(await store.readJson<unknown>(installkey.INSTALLS_FILE, {}).catch(unreadable('The list of install sticks and the PCs they installed')));
}

/**
 * The owner's word on a PC installed from an install stick: approve (one PC: it goes on this PC's list of sticks by its
 * own key, so Add links it with no code), turn away, or remove; or deactivate an install stick.
 */
export async function installAction(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const s = await installs();
  const pc = typeof b.pc === 'string' ? b.pc : '';
  if (b.action === 'install-approve') {
    const got = installkey.approve(s, pc);
    if ('error' in got) return { status: 409, body: { error: `${got.error.charAt(0).toUpperCase()}${got.error.slice(1)}.` } };
    const a = got.approved.find(x => x.pc === pc)!;
    const r = await records();
    await saveRecords({ ...r, sticks: [...r.sticks.filter(k => k.id !== a.id), installkey.approvedRecord(a)] });
    await store.writeJson(installkey.INSTALLS_FILE, got);
    return { status: 200, body: { said: `"${a.name}" is approved: press Add beside it to link it (no code).`, installs: got } };
  }
  if (b.action === 'install-away') {
    await store.writeJson(installkey.INSTALLS_FILE, installkey.turnAway(s, pc));
    return { status: 200, body: { said: 'Turned away. It is listed again if it shows its voucher again.' } };
  }
  if (b.action === 'install-stick-off') {
    const id = typeof b.stick === 'string' ? b.stick : '';
    if (!s.sticks.some(k => k.id === id)) return { status: 404, body: { error: 'That install stick is not on this PC\'s list.' } };
    await store.writeJson(installkey.INSTALLS_FILE, installkey.deactivate(s, id));
    return { status: 200, body: { said: 'Deactivated: no new PC from that stick is listed. The PCs it installed and you approved keep working.' } };
  }
  return { status: 400, body: { error: 'That is not something this PC does with installed PCs.' } };
}

/** This PC's name as the stick's screen shows it ("Waiting for ..."). */
const adminName = () => cleanName(shareState.name && shareState.name !== 'Worker PC' ? shareState.name : hostname()) || 'the admin PC';

// ---- The long steps (a download or Mint): each its lines and how far along ----
// Three lanes: the ISO and the parts download side by side (each its own button and bar); Mint or Remove on the stick
// is one at a time, and waits for the parts, which it copies.

/** `step` of `steps` and `stepName`: where Mint is (0 when the task has no steps); `got` of `of` are that step's bytes. */
interface Task { kind: 'parts' | 'iso' | 'mint' | 'remove' | 'models'; lines: string[]; got: number; of: number; done: boolean; error: string; at: number; step: number; steps: number; stepName: string }
type Lane = 'iso' | 'parts' | 'stick';
const laneOf = (k: Task['kind']): Lane => (k === 'iso' ? 'iso' : k === 'parts' ? 'parts' : 'stick');
const tasks: Record<Lane, Task | null> = { iso: null, parts: null, stick: null };
const running = (l: Lane) => !!tasks[l] && !tasks[l]!.done;
function begin(kind: Task['kind'], run: (t: Task) => Promise<void>): { status: number; body: unknown } {
  const lane = laneOf(kind);
  if (running(lane)) return { status: 409, body: { error: `Wait for "${taskWords(tasks[lane]!.kind)}" to finish first.` } };
  // Mint copies the parts: not while they are downloading, and they are not downloaded again under a Mint.
  if (kind === 'mint' && running('parts')) return { status: 409, body: { error: 'Wait for "Get the parts" to finish first: Mint copies them onto the stick.' } };
  if (kind === 'parts' && running('stick') && tasks.stick!.kind === 'mint') return { status: 409, body: { error: 'Wait for "Mint" to finish first: it is copying the parts onto the stick.' } };
  const t: Task = { kind, lines: [], got: 0, of: 0, done: false, error: '', at: Date.now(), step: 0, steps: 0, stepName: '' };
  tasks[lane] = t;
  void run(t).catch(e => {
    t.error = (e as Error).message;
  }).finally(() => {
    t.done = true;
  });
  return { status: 200, body: { started: kind } };
}
const taskView = (t: Task | null) => (t ? { kind: t.kind, what: taskWords(t.kind), lines: t.lines.slice(-40), got: t.got, of: t.of, done: t.done, error: t.error, step: t.step, steps: t.steps, stepName: t.stepName } : null);
const taskWords = (k: Task['kind']) => (k === 'parts' ? 'Get the parts' : k === 'iso' ? 'Get the ISO' : k === 'mint' ? 'Mint' : k === 'models' ? 'Copy model to USB' : 'Take TOMLIN off the stick');

// ---- The sticks plugged in ----

/** Windows' removable drives (a stick made by Rufus is one), each looked at. */
function removable(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise(ok => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2" | % { $_.DeviceID }'], { windowsHide: true, timeout: 15_000 }, (e, out) => ok(e ? [] : String(out).split(/\r?\n/).map(l => l.trim()).filter(l => /^[D-Z]:$/i.test(l)).map(l => `${l.toUpperCase()}\\`))));
}

/** A drive as the page may use it: only one Windows lists as removable now (a typed path is never written to). */
async function stickRoot(raw: unknown): Promise<string | null> {
  const want = String(raw ?? '').toUpperCase().replace(/[\\/]*$/, '');
  return (await removable()).find(r => r.replace(/\\$/, '') === want) ?? null;
}

// ---- Hardware kinds: every PC here, by kind, with the best speed per model and its run settings ----

interface PcFacts { id: string; name: string; facts: usbadmin.KindFacts; models: { id: string; name: string; settings: Record<string, unknown> }[]; usb: boolean }

/** The facts a kind is made of, from a hello's processor and memory (or this PC's own). */
function factsOf(cpu: unknown, memory: unknown): usbadmin.KindFacts {
  const c = (cpu && typeof cpu === 'object' ? cpu : {}) as { name?: string; cores?: number; sockets?: number };
  const m = (memory && typeof memory === 'object' ? memory : {}) as { ram?: { total?: number }; gpu?: { name?: string; total?: number } | null; cards?: { list?: { name?: string; total?: number }[] } };
  const list = m.cards?.list?.length ? m.cards.list : m.gpu?.name ? [m.gpu] : [];
  return { cpu: { name: c.name, cores: c.cores, sockets: c.sockets }, ramBytes: Number(m.ram?.total) || 0, cards: list.map(g => ({ name: g.name, vram: Number(g.total) || 0 })) };
}

async function pcsNow(): Promise<PcFacts[]> {
  const here: PcFacts = {
    id: 'here', name: 'This PC', usb: false, facts: factsOf(cpuHere(), memoryNow()),
    models: chatList().map(m => ({ id: m.id, name: m.name, settings: {} })),
  };
  const others = (await jobRoutes.remoteStatus({ known: true })).filter(r => r.ok && 'memory' in r).map(r => {
    const x = r as { id: string; name: string; cpu?: unknown; memory?: unknown; models?: { id: string; name: string; kind?: string; ctx?: number; draft?: string; cache?: string; kvRam?: boolean }[] };
    return {
      id: x.id, name: x.name, usb: jobRoutes.lastHello(x.id)?.usb === true, facts: factsOf(x.cpu, x.memory),
      models: (x.models ?? []).filter(m => m.kind !== 'image').map(m => ({ id: m.id, name: m.name, settings: { ...(m.cache ? { cache: m.cache } : {}), ...(typeof m.kvRam === 'boolean' ? { kvRam: m.kvRam } : {}), ...(m.draft ? { draft: m.draft } : {}), ...(m.ctx ? { ctx: m.ctx } : {}) } })),
    };
  });
  return [here, ...others];
}

/**
 * The kinds now: each PC counted under its kind, and each model's speed there (TOMLIN's own speed record: real answers,
 * else the last speed test) kept as that kind's best when it beats it. Saved, so a best found once is kept when its PC
 * is off. Each PC's own speed is shown beside the best, a twin under 85% of it flagged.
 */
async function kindsView() {
  const pcs = await pcsNow();
  const rows: { pc: string; name: string; kind: string; model: string; tps: number; settings: Record<string, unknown> }[] = [];
  // Changed in the file's own turn from a fresh read, after the PCs answered: a Mint or a Remove saved while they were
  // asked is kept, and a read fault saves nothing (store.updateJson: only "not there" is empty).
  const r = await store.updateJson<unknown>(usbadmin.FILE, {}, now => {
    let r = usbadmin.cleanRecords(now);
    rows.length = 0;
    for (const pc of pcs) {
      r = usbadmin.notePc(r, pc.id, pc.facts);
      for (const m of pc.models) {
        const s = speeds.get(pc.id === 'here' ? hereKey(m.id) : pcKey(pc.id, m.id)) ?? speeds.get(pc.id === 'here' ? hereKey(m.name) : pcKey(pc.id, m.name));
        const tps = s?.expect ?? 0;
        if (!tps) continue;
        rows.push({ pc: pc.id, name: pc.name, kind: usbadmin.hardwareKind(pc.facts).kind, model: m.name, tps, settings: m.settings });
        r = usbadmin.noteBest(r, pc.facts, m.name, { pc: pc.id, at: new Date().toISOString(), tps, settings: m.settings }).records;
      }
    }
    return r;
  }).then(v => v as usbadmin.UsbRecords, e => {
    throw new Error(`The Bootable USB records file (the USB admin key and the minted sticks) could not be read or saved (${plainFault(e)}), so nothing was saved over it. Try again in a moment.`);
  });
  const names = new Map(pcs.map(p => [p.id, p.name]));
  return r.kinds.map(k => ({
    kind: k.kind, label: k.label,
    pcs: k.pcs.map(id => ({ id, name: names.get(id) ?? 'a PC not answering now', on: names.has(id), usb: pcs.find(p => p.id === id)?.usb === true })),
    models: Object.entries(k.best).map(([model, b]) => ({
      model, best: { ...b, pcName: names.get(b.pc) ?? 'a PC not answering now' },
      each: rows.filter(x => x.kind === k.kind && x.model === model).map(x => ({ pc: x.pc, name: x.name, tps: x.tps, slow: usbadmin.twinSlow(b.tps, x.tps) })),
    })),
  }));
}

/** The best settings of a kind's model put on each of its twins that has the model and lets this PC change it. */
async function useOnTwins(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const r = await records();
  const k = r.kinds.find(x => x.kind === b.kind);
  const best = k?.best[String(b.model ?? '')];
  if (!k || !best) return { status: 404, body: { error: 'No best settings are kept for that model on that kind of PC yet: run a speed test on one of them first.' } };
  const pcs = await pcsNow();
  const said: string[] = [];
  for (const id of k.pcs.filter(p => p !== best.pc && p !== 'here')) {
    const pc = pcs.find(p => p.id === id);
    const m = pc?.models.find(x => x.name === b.model);
    if (!pc || !m) {
      said.push(`${pc?.name ?? 'A PC'}: ${pc ? 'does not have that model' : 'not answering now'}.`);
      continue;
    }
    const set = best.settings;
    if (set.cache || typeof set.kvRam === 'boolean') {
      const a = await runSetOn({ pc: id, model: m.id, ...(set.cache ? { cache: set.cache } : {}), ...(typeof set.kvRam === 'boolean' ? { kvRam: set.kvRam } : {}) });
      said.push(`${pc.name}: ${a.status === 200 ? String((a.body as { said?: string }).said ?? 'set.') : String((a.body as { error?: string }).error ?? 'refused.')}`);
    }
    if (typeof set.draft === 'string') {
      const a = await runSetOn({ pc: id, model: m.id, draft: set.draft });
      said.push(`${pc.name} (guessing model): ${a.status === 200 ? String((a.body as { said?: string }).said ?? 'set.') : String((a.body as { error?: string }).error ?? 'refused.')}`);
    }
    if (!set.cache && typeof set.kvRam !== 'boolean' && typeof set.draft !== 'string') said.push(`${pc.name}: the best was measured with the usual settings, so nothing needed changing.`);
  }
  return { status: 200, body: { said: said.length ? said : ['There is no other PC of this kind yet.'] } };
}

// ---- The page ----

/**
 * The minted sticks for the page: each linked one that answers now is seen now (kept as its last seen); the PC's name
 * and whether it answers come from the linked PCs' list.
 */
async function sticksView(): Promise<unknown[]> {
  let r = await records();
  const status = await jobRoutes.remoteStatus({ known: true }).catch(() => []);
  const now = new Date().toISOString();
  let changed = false;
  for (const s of r.sticks) {
    const pc = s.pc ? status.find(x => x.id === s.pc) : undefined;
    const at = s.pc ? Number(jobRoutes.lastHello(s.pc)?.at) : NaN;
    const heard = Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : undefined;
    const seen = pc?.ok ? now : heard && (!s.lastSeen || heard > s.lastSeen) ? heard : '';
    if (seen && seen !== s.lastSeen) {
      r = usbadmin.withStick(r, s.id, { lastSeen: seen });
      changed = true;
    }
  }
  if (changed) await saveRecords(r);
  return r.sticks.slice().reverse().map(s => {
    const pc = s.pc ? status.find(x => x.id === s.pc) : undefined;
    return { id: s.id, shown: adminkey.showId(s.id), at: s.at, drive: s.drive, name: s.name, pc: s.pc ?? null, pcName: pc?.name ?? null, on: pc?.ok === true, lastSeen: s.lastSeen ?? null, lost: s.lost === true };
  });
}

async function view() {
  const r = await records();
  const pins = readPins();
  const iso = join(ISO_DIR, pins.debianIso.file);
  const drives: StickLook[] = (await removable()).map(d => inspect(d));
  const isoHere = await stat(iso).then(s => s.size === pins.debianIso.bytes, () => false);
  return {
    key: !!r.key, tag: r.key ? adminkey.keyTag(r.key.pub) : '', made: r.made, pcsPerKey: adminkey.KEY_PCS, installReady: installkey.INSTALL_STICKS_READY, installNotReady: installkey.NOT_READY_WORDS,
    admin: adminName(), version: VERSION,
    parts: partsHere(PARTS_DIR, false, pins), cudaParts: partsHere(PARTS_DIR, true, pins).filter(p => p.optional),
    iso: { file: pins.debianIso.file, url: pins.debianIso.url, bytes: pins.debianIso.bytes, sha256: pins.debianIso.sha256, path: iso, here: isoHere },
    drives, sticks: await sticksView(),
    // Each lane's step (running, or the last one): the ISO's and the parts' under step 2, Mint's under step 4.
    tasks: Object.fromEntries((Object.keys(tasks) as Lane[]).map(l => [l, taskView(tasks[l])])),
    allow: STICK_ALLOW,
  };
}

export const usbGet: Routes = {
  '/api/usb': async ({ res }) => json(res, 200, await view()),
  '/api/usb/kinds': async ({ res }) => json(res, 200, { kinds: await kindsView() }),
};

export const usbPost: Routes = {
  '/api/usb': async ({ res, b }) => {
    const out = typeof b.action === 'string' && b.action.startsWith('install-') ? await installAction(b) : await usbAction(b);
    return json(res, out.status, out.body);
  },
};

export async function usbAction(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const r = await records();
  if (b.action === 'key-make') {
    // A new key ends the old one: every stick minted with it must be minted again, so the list starts empty.
    if (r.key && b.again !== true) return { status: 409, body: { error: 'This PC already has an admin key. A new one cannot link the sticks minted with this one: each would have to be minted again.' } };
    await saveRecords({ ...r, key: adminkey.newAdminKey(), made: new Date().toISOString(), sticks: [] });
    return { status: 200, body: await view() };
  }
  if (b.action === 'stick-lost' || b.action === 'stick-found') {
    // Lost: never linked again, and its link here removed, so a copy of it reaches nothing. Found: it may link again.
    const id = adminkey.cleanStickId(b.id);
    const s = r.sticks.find(x => x.id === id);
    if (!s) return { status: 404, body: { error: 'That stick is not on this PC\'s list.' } };
    const lost = b.action === 'stick-lost';
    await saveRecords(usbadmin.withStick(r, id, { lost, ...(lost ? { pc: undefined } : {}) }));
    if (lost && s.pc) {
      const remotes = (await store.settings()).remotes;
      const there = remotes.find(x => x.id === s.pc);
      if (there) await endJobsOn(there);
      if (there) await store.saveSettings({ remotes: remotes.filter(x => x.id !== s.pc) });
    }
    return { status: 200, body: await view() };
  }
  if (b.action === 'stick-delete') {
    // The bin on a stick's row: off the list for good (so it never links again), with the PC it was linked as.
    const id = adminkey.cleanStickId(b.id);
    const s = r.sticks.find(x => x.id === id);
    if (!s) return { status: 404, body: { error: 'That stick is not on this PC\'s list.' } };
    await saveRecords({ ...r, sticks: r.sticks.filter(x => x.id !== id) });
    if (s.pc) {
      const remotes = (await store.settings()).remotes;
      const there = remotes.find(x => x.id === s.pc);
      // The standing jobs this PC set on the stick end with its link (AJ3), if it answers now.
      if (there) await endJobsOn(there);
      if (there) await store.saveSettings({ remotes: remotes.filter(x => x.id !== s.pc) });
    }
    return { status: 200, body: await view() };
  }
  if (b.action === 'parts') {
    const cuda = b.cuda === true;
    return begin('parts', async t => {
      const list = wanted(readPins(), cuda);
      t.of = list.reduce((s, p) => s + p.bytes, 0);
      let before = 0;
      for (const p of list) {
        await fetchPin(p, PARTS_DIR, { say: l => t.lines.push(l), progress: got => (t.got = before + got) });
        before += p.bytes;
        t.got = before;
      }
      t.lines.push('Every part is here and checked.');
    });
  }
  if (b.action === 'iso') {
    return begin('iso', async t => {
      const pin = readPins().debianIso;
      t.of = pin.bytes;
      const path = await fetchPin(pin, ISO_DIR, { say: l => t.lines.push(l), progress: got => (t.got = got) });
      t.got = pin.bytes;
      t.lines.push(`Saved and checked: ${path}. In Rufus, press SELECT and pick it.`);
    });
  }
  if (b.action === 'iso-check') {
    // An ISO already downloaded by hand: checked against its SHA-256 before Rufus writes it.
    const pin = readPins().debianIso;
    const path = join(ISO_DIR, pin.file);
    if (!(await exists(path))) return { status: 404, body: { error: `${pin.file} is not in your Downloads folder.` } };
    return begin('iso', async t => {
      t.of = (await stat(path)).size;
      const sum = await sha256File(path, n => (t.got += n));
      if (sum !== pin.sha256) throw new Error(`${pin.file} is not the right file (its SHA-256 differs). Delete it and press "Get the ISO".`);
      t.lines.push(`${pin.file} is the right file (SHA-256 checked).`);
    });
  }
  if (b.action === 'mint') {
    if (b.install === true && !installkey.INSTALL_STICKS_READY) return { status: 409, body: { error: `An install stick is ${installkey.NOT_READY_WORDS}. Mint it as a live stick (untick Also an install stick).` } };
    if (!r.key) return { status: 409, body: { error: 'Make the admin key first (above Mint).' } };
    const root = await stickRoot(b.drive);
    if (!root) return { status: 400, body: { error: 'Pick a stick from the list: only a drive Windows shows as removable now can be minted.' } };
    const look = inspect(root);
    if (look.why) return { status: 400, body: { error: look.why } };
    const key = r.key;
    if (look.minted && look.tag && look.tag !== adminkey.keyTag(key.pub) && b.takeOver !== true) return { status: 409, body: { error: `${root} was minted by another admin (tag ${look.tag}). Tick "Mint over another admin's stick" to make it yours.`, other: true } };
    // Minted again by this admin: the key it carried comes off the list once the new one is written (never another
    // admin's: a stick taken over was never on this list).
    const oldId = look.minted && look.tag === adminkey.keyTag(key.pub) ? look.stickId : '';
    if (r.sticks.filter(x => x.id !== oldId).length >= adminkey.KEY_PCS) return { status: 409, body: { error: `This PC has minted ${adminkey.KEY_PCS} sticks, the most one admin keeps on its list.` } };
    const name = cleanName(b.name) || 'USB node';
    // Every stick may be part of a cluster from the start: its admin changes that later over the admin key's link
    // (Sharing permissions), not at Mint. Unencrypted cluster links are the admin's own choice (its Cluster page).
    const allow = cleanAllow({ ...STICK_ALLOW });
    // Every Mint gives the stick a new identity of its own, even minting the same stick again.
    const stick = adminkey.newStick();
    // An install stick (src/installkey.ts): an install key beside the config, on this PC's list of install sticks
    // until deactivated; each PC it installs on its own Debian then waits here for the owner's approval.
    const install = b.install === true ? installkey.newInstallStick(String(b.installLabel ?? '') || `Install stick ${name}`) : null;
    return begin('mint', async t => {
      await mintStick(root, { adminPub: key.pub, stick, ...(install ? { install: install.identity } : {}), admin: adminName(), name, allow, version: VERSION, cuda: b.cuda === true, cache: PARTS_DIR, say: l => t.lines.push(l),
        step: (n, of, name) => Object.assign(t, { step: n, steps: of, stepName: name, got: 0, of: 0 }),
        progress: (got, of) => Object.assign(t, { got, of }) });
      const { records: next, replaced } = usbadmin.replaceStick(await records(), oldId, { id: stick.id, pub: stick.pub, at: new Date().toISOString(), drive: root, name });
      await saveRecords(next);
      if (replaced) t.lines.push(`Its old key (${adminkey.showId(replaced.id)}) is off this PC's list: a copy of the stick as it was links nothing.${next.sticks.at(-1)?.was ? ' Add my new sticks (Settings, Manage) links the PC it started as before, with its name and staff, under the new key.' : ''}`);
      if (install) {
        const s = await installs();
        await store.writeJson(installkey.INSTALLS_FILE, { ...s, sticks: [...s.sticks, install.record] });
        // Linux runs nothing from a stick by itself: the steps are said here and written on the stick (INSTALL-ON-DEBIAN.txt).
        t.lines.push(`It is also an install stick ("${install.record.label}"). To install TOMLIN on a PC with Debian installed: start that PC from its own drive, plug the stick in, log in, and type ${INSTALL_ROOT_LINE} with your password (if it says command not found, or not in the sudoers file, type ${INSTALL_ROOT_LINE_SU} and give the root password instead). Then type these three lines, each followed by Enter:`);
        for (const l of INSTALL_LINES) t.lines.push(`    ${l}`);
        t.lines.push('The same steps are on the stick, in tomlin\\INSTALL-ON-DEBIAN.txt (open it here before you take the stick out). Each such PC then waits for your approval in Settings, Add another PC, Find PCs on my network. To put TOMLIN on an empty drive instead, start that PC from the stick and use Install onto a drive in its window here, which wipes the drive you pick.');
      }
    });
  }
  if (b.action === 'remove') {
    const root = await stickRoot(b.drive);
    if (!root) return { status: 400, body: { error: 'Pick a stick from the list.' } };
    return begin('remove', async t => {
      for (const l of removeFromStick(root)) t.lines.push(l);
    });
  }
  if (b.action === 'stick-models' || b.action === 'stick-models-copy') {
    // Copy model to USB: this PC's chat models, each said to fit on the minted stick or not (and why), and the copy.
    const root = await stickRoot(b.drive);
    if (!root) return { status: 400, body: { error: 'Pick a stick from the list.' } };
    const look = inspect(root);
    if (!look.minted) return { status: 409, body: { error: 'Mint the stick first: its models go in the TOMLIN folder Mint makes.' } };
    const models = stickModelsHere();
    if (b.action === 'stick-models') return { status: 200, body: { drive: root, free: look.free, rows: stickModelRows(models, await stickModelFiles(root), look.free) } };
    const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : [];
    const picked = models.filter(m => ids.includes(m.id));
    if (!picked.length) return { status: 400, body: { error: 'Tick the models to copy first.' } };
    return begin('models', async t => {
      await copyModelsToStick(root, picked, { say: l => t.lines.push(l), progress: (got, of) => Object.assign(t, { got, of }) });
    });
  }
  if (b.action === 'twins') return useOnTwins(b);
  return { status: 400, body: { error: 'Unknown action.' } };
}

/**
 * This PC's chat models as Copy model to USB offers them: whole ones in its own folders (not Ollama's, not one held in
 * memory, not a split model with a part missing), with every file of a split model.
 */
function stickModelsHere(): StickModelIn[] {
  const out: StickModelIn[] = [];
  for (const m of chatModels.list()) {
    if (m.where === 'ollama' || m.memory || m.missing?.length) continue;
    const first = chatModels.path(m.id);
    if (!first) continue;
    const paths = partsOf(first);
    const files = paths.map(path => ({ path, bytes: statSize(path) }));
    if (files.some(f => f.bytes < 0)) continue;
    out.push({ id: m.id, name: basename(m.file).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, ''), files, ...(visionPathFor(first) ? { vision: true } : {}) });
  }
  return out;
}
const statSize = (path: string): number => {
  try {
    return statSync(path).size;
  } catch {
    return -1;
  }
};

/** For tests: forget the tasks. */
export const resetTask = () => {
  tasks.iso = tasks.parts = tasks.stick = null;
};
