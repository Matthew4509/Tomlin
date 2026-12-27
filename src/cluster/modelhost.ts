// The Cluster page's "Model host": where a chat model's file is on your PCs, and the PC and drive the cluster should load
// it from. The PC that loads the model reads it from its own drive (this PC while it takes part; the loader node while it
// stays out, src/cluster/loader.ts), so the file must be there, on its fastest drive. The pick, best first:
//   1. a PC that can load for the cluster and already holds it (its fastest drive with it; the loader now ahead by half a speed step);
//   2. a copy to a faster drive of such a PC, with room, when that is a whole speed step faster than any copy it has
//      (a hard disk to an SSD, an SSD to NVMe);
//   3. with this PC out of the cluster and no node that can load for it holding the file or with room for it (a set of
//      USB sticks, say): this PC takes part again and loads it from its own drive.
// Built from Model storage's map (src/jobrun/modelmap.ts modelMap): drives, their speed, their room, the models on each.
// Pure: tested in test/modelhost.test.ts; src/jobrun.ts serves it at /api/cluster/model-host.

/** Room Model storage keeps free on a drive for the system (public/modelstore.js RESERVE): never planned into. */
export const HOST_RESERVE = 5 * 2 ** 30;

type Speed = 'nvme' | 'ssd' | 'hdd' | 'very slow';

/** A drive as Model storage's map has it (only what the pick reads). */
export interface HostDriveIn {
  drive: string;
  label: string;
  free: number;
  speed?: Speed;
  read?: number;
  /** Bytes on their way to it or queued for it. */
  reserved?: number;
  models: { kind: string; id: string; name: string; bytes: number }[];
  /** A backup drive (Model storage, Backups): never copied to for loading. */
  backupDrive?: unknown;
}

/** A PC as Model storage's map has it. */
export interface HostPcIn {
  id: string;
  name: string;
  here: boolean;
  ok: boolean;
  drives: HostDriveIn[];
}

export interface HostModel {
  key: string;
  name: string;
  bytes: number;
}

/** One copy of the model: on which PC and drive, and how fast that drive is. */
export interface HostPlace {
  pc: string;
  pcName: string;
  here: boolean;
  drive: string;
  speed: Speed | null;
  read: number;
  /** That PC's own id for the model. */
  model: string;
}

export interface HostPick {
  pc: string;
  pcName: string;
  here: boolean;
  drive: string;
  speed: Speed | null;
  /** ready: it is there; copy: copy it there first (from `from`); takePart: this PC takes part again and loads it. */
  state: 'ready' | 'copy' | 'takePart';
  /** Where a copy comes from (copy, or takePart when this PC has no copy). */
  from?: HostPlace;
  /** It is the PC that loads for the cluster now (this PC while it takes part; the loader while it stays out). */
  loaderNow: boolean;
  why: string;
}

export interface HostAnswer {
  /** Every chat model on your PCs (by name), for the choice. */
  models: HostModel[];
  model: HostModel | null;
  /** Its copies, fastest drive first. */
  where: HostPlace[];
  pick: HostPick | null;
  /** Why there is no pick ('' with one). */
  why: string;
  /** PCs left out of the pick, each with why. */
  notes: string[];
}

/**
 * The model's key across PCs: its file name and size (the same file has one name and one size on every PC). Two files
 * of one name and another size (one repo's Q4_K_M and another's) are two models, not copies of each other (third audit BC07).
 */
export const hostKey = (id: string, bytes: number): string => `chat:${String(id).replace(/\\/g, '/').split('/').pop()!.toLowerCase()}:${Math.max(0, Math.round(Number(bytes) || 0))}`;

const STEP = 1e10;
const steps: Record<Speed, number> = { nvme: 4, ssd: 3, hdd: 2, 'very slow': 1 };
/** Higher is faster: the drive's kind first, then its measured load speed among drives of one kind. */
const rankOf = (d: { speed?: Speed | null; read?: number }) => (d.speed ? steps[d.speed] : 0) * STEP + Math.min(Math.max(d.read ?? 0, 0), 9e9);
const roomOf = (d: HostDriveIn) => d.free - (d.reserved ?? 0) - HOST_RESERVE;
const GB = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
const WORDS: Record<Speed, string> = { nvme: 'NVMe SSD', ssd: 'SSD', hdd: 'hard disk', 'very slow': 'very slow hard disk' };
export const speedWords = (s: Speed | null | undefined): string => (s ? WORDS[s] : 'speed not known yet');

/**
 * The answer for model `want` (a key from `models`; the first model when not given or not found).
 * `out`: this PC stays out of the cluster; `loader`: the node that loads now (out only); `canLoad`: the nodes that could
 * load for the cluster now (out only: src/cluster/loader.ts loaderWhy finds nothing against them).
 */
export function modelHost(pcs: HostPcIn[], o: { want?: string; out: boolean; loader?: string; canLoad: string[] }): HostAnswer {
  const live = pcs.filter(p => p.ok);
  const chats = live.flatMap(p => p.drives.flatMap(d => d.models.filter(m => m.kind === 'chat')));
  // A copy whose size is not known (0) is taken for the first sized model of its file name, as before.
  const sized = new Map<string, string>();
  for (const m of chats) if (m.bytes > 0) { const k = hostKey(m.id, m.bytes); const name = k.slice(0, k.lastIndexOf(':')); if (!sized.has(name)) sized.set(name, k); }
  const keyOf = (m: { id: string; bytes: number }) => { const k = hostKey(m.id, m.bytes); return m.bytes > 0 ? k : sized.get(k.slice(0, k.lastIndexOf(':'))) ?? k; };
  const all = new Map<string, HostModel>();
  for (const m of chats) {
    const key = keyOf(m);
    const was = all.get(key);
    all.set(key, { key, name: was?.name || String(m.name).split(' · ')[0]!, bytes: Math.max(was?.bytes ?? 0, m.bytes || 0) });
  }
  const models = [...all.values()].sort((a, b) => a.name.localeCompare(b.name));
  const model = (o.want ? all.get(o.want) : undefined) ?? models[0] ?? null;
  const none: HostAnswer = { models, model, where: [], pick: null, why: models.length ? '' : 'No chat model is on any of your PCs yet: add one under Models.', notes: [] };
  if (!model) return none;

  const placeOf = (p: HostPcIn, d: HostDriveIn): HostPlace | null => {
    const m = d.models.find(x => x.kind === 'chat' && keyOf(x) === model.key);
    return m ? { pc: p.id, pcName: p.name, here: p.here, drive: d.drive, speed: d.speed ?? null, read: d.read ?? 0, model: m.id } : null;
  };
  const where = live.flatMap(p => p.drives.map(d => placeOf(p, d)).filter((x): x is HostPlace => !!x)).sort((a, b) => rankOf(b) - rankOf(a));

  // Who loads the model for the cluster: this PC while it takes part; the nodes that could while it stays out.
  const loaders = o.out ? live.filter(p => !p.here && o.canLoad.includes(p.id)) : live.filter(p => p.here);
  const nowId = o.out ? o.loader : live.find(p => p.here)?.id;
  const notes: string[] = [];
  for (const p of loaders) if (!p.drives.length) notes.push(`"${p.name}" lists no drives, so it is left out of the pick.`);

  /** The best copy to fill drive `d` of PC `p` from: one on that PC first (no network), then this PC's, then the fastest. */
  const sourceFor = (p: HostPcIn, d: HostDriveIn) => where.filter(w => !(w.pc === p.id && w.drive === d.drive)).sort((a, b) => Number(b.pc === p.id) - Number(a.pc === p.id) || Number(b.here) - Number(a.here) || rankOf(b) - rankOf(a))[0];
  type Opt = { p: HostPcIn; d: HostDriveIn; state: 'ready' | 'copy'; score: number; from?: HostPlace };
  const opts: Opt[] = [];
  for (const p of loaders) for (const d of p.drives) {
    // The loader now counts as half a speed step faster: changing who loads is a change of its own, but a hard disk there
    // still loses to an NVMe drive on another node.
    const bonus = p.id === nowId ? STEP / 2 : 0;
    if (placeOf(p, d)) opts.push({ p, d, state: 'ready', score: rankOf(d) + bonus + 0.5 });
    else if (!d.backupDrive && roomOf(d) >= model.bytes) {
      const from = sourceFor(p, d);
      // A copy costs one whole speed step: it is picked over a copy in place only when that much faster.
      if (from) opts.push({ p, d, state: 'copy', from, score: rankOf(d) + bonus - STEP });
    }
  }
  opts.sort((a, b) => b.score - a.score);
  const best = opts[0];
  const at = (p: HostPcIn, d: HostDriveIn) => `"${p.name}" ${d.drive} (${speedWords(d.speed)})`;
  if (best) {
    const loaderNow = best.p.id === nowId;
    const who = o.out ? (loaderNow ? 'It loads the model for the cluster now.' : `Make it the loader, so the cluster loads the model from there.`) : 'This PC loads the model for the cluster.';
    const why = best.state === 'ready'
      ? `${at(best.p, best.d)} has it. ${who}`
      : `Copy it to ${at(best.p, best.d)} from "${best.from!.pcName}" ${best.from!.drive}: ${GB(model.bytes)}, with ${GB(roomOf(best.d) - model.bytes)} left there after the 5 GB kept for the system. ${loaderNow ? who : o.out ? 'Then make it the loader.' : who}`;
    return { models, model, where, notes, why: '', pick: { pc: best.p.id, pcName: best.p.name, here: best.p.here, drive: best.d.drive, speed: best.d.speed ?? null, state: best.state, ...(best.from ? { from: best.from } : {}), loaderNow, why } };
  }

  // Out of the cluster with no node to load from: this PC takes part again and loads it from its own fastest drive.
  const here = live.find(p => p.here);
  if (o.out && here) {
    const has = here.drives.map(d => ({ d, w: placeOf(here, d) })).filter(x => x.w).sort((a, b) => rankOf(b.d) - rankOf(a.d))[0];
    const room = here.drives.filter(d => !d.backupDrive && roomOf(d) >= model.bytes).sort((a, b) => rankOf(b) - rankOf(a))[0];
    const d = has && (!room || rankOf(has.d) + STEP >= rankOf(room)) ? has.d : room;
    if (d) {
      const from = has?.d === d ? undefined : sourceFor(here, d);
      if (has?.d === d || from) {
        const why = `No node that can load for the cluster holds it or has room for it (${GB(model.bytes)}). Let this PC take part again: it loads the model from ${at(here, d)}${from ? `, copied there from "${from.pcName}" ${from.drive} first` : ''}, and borrows from the nodes.`;
        return { models, model, where, notes, why: '', pick: { pc: here.id, pcName: here.name, here: true, drive: d.drive, speed: d.speed ?? null, state: 'takePart', ...(from ? { from } : {}), loaderNow: false, why } };
      }
    }
  }
  const need = `${model.name} (${GB(model.bytes)} and the 5 GB kept for the system)`;
  return { ...none, where, notes, why: `${o.out ? 'No node that can load for the cluster, and not this PC either,' : 'No drive of this PC'} has room for ${need}: free up space on a drive, or add a PC with a bigger drive.` };
}
