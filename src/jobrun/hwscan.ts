// Network, "Scan for hardware changes": TOMLIN reads a PC's processor, RAM and graphics cards once, when it starts, so a
// card or RAM added since was not seen until a restart. This reads this PC's again, then asks each linked PC (not one
// this PC is a guest on) to read its own (/worker/hardware-rescan, from 2.1.12) and says, PC by PC, what changed.
// A linked PC on an older TOMLIN is named as such: it reads its hardware only when it starts.
import * as brains from '../brains.ts';
import { d } from './shared.ts';
import { hello, lastSaid } from './links.ts';
import { wireFor } from './copies.ts';
import type { Remote } from '../store.ts';

export interface ScanRow { pc: string; id: string; state: 'here' | 'on' | 'off'; seenAt: string | null; status: string; changed: boolean }

/** When a PC that does not answer now last did: the later of the saved time and what this run of TOMLIN heard. */
export function lastSeenOf(r: Pick<Remote, 'id' | 'seenAt'>, heard = lastSaid.get(r.id)?.at): string | null {
  const saved = r.seenAt && !Number.isNaN(Date.parse(r.seenAt)) ? Date.parse(r.seenAt) : 0;
  const at = Math.max(saved, heard ?? 0);
  return at ? new Date(at).toISOString() : null;
}

/** `only`: one linked PC's id (its own window's Scan): only that PC reads its hardware again, not this one. */
export async function hardwareScan(only = ''): Promise<{ status: number; body: Record<string, unknown> }> {
  const s = await d.store.settings();
  const pcs = s.remotes.filter(r => r.role !== 'guest' && (!only || r.id === only));
  if (only && !pcs.length) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const mine = !only && d.rescanHardware ? await d.rescanHardware() : [];
  const labels = brains.pcLabels(s.remotes);
  // One row a PC, for the results list under the button (Settings, Manage): its name, what became of it, whether it
  // answered (state) and when it last did (seenAt, ISO; null when not known), so Manage can sort it into Connected,
  // Not connected, or Not seen for a week or more.
  const theirs = await Promise.all(pcs.map(async (r): Promise<ScanRow> => {
    const pc = labels[r.id] ?? r.name;
    const h = await hello(r, 10_000).catch(() => null);
    const on = (status: string, changed = false): ScanRow => ({ pc, id: r.id, state: 'on', seenAt: new Date().toISOString(), status, changed });
    if (!h) return { pc, id: r.id, state: 'off', seenAt: lastSeenOf(r), status: 'Not answering now', changed: false };
    if (!h.can.includes('hardware-rescan')) return on('Runs an older TOMLIN, which reads its hardware only when it starts: update it, then scan again');
    try {
      const a = await wireFor(r).ask('/worker/hardware-rescan', {});
      const changes = Array.isArray(a.changes) ? a.changes.map(String) : [];
      // Asked again, so every page shows its new figures at once.
      await hello(r, 10_000).catch(() => undefined);
      return on(changes.length ? changes.join('; ') : 'No change', changes.length > 0);
    } catch (e) {
      return on(String((e as { said?: string }).said ?? (e as Error).message));
    }
  }));
  const rows: ScanRow[] = [...(only ? [] : [{ pc: 'This PC', id: '', state: 'here' as const, seenAt: new Date().toISOString(), status: mine.length ? mine.join('; ') : 'No change', changed: mine.length > 0 }]), ...theirs];
  const said = rows.map(x => `"${x.pc}": ${x.status.charAt(0).toLowerCase()}${x.status.slice(1)}.`).join(' ').replace(/^"This PC": /, 'This PC: ');
  return { status: 200, body: { said, rows, changed: rows.some(x => x.changed) } };
}
