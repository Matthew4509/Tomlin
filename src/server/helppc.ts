// Chat help's look at this PC (src/helppc.ts): the facts gathered from what TOMLIN already keeps for the PC window,
// Model storage and the Models page. Read only: nothing is measured or started for it, except that the drive kinds are
// asked of Windows the way the PC window asks (at most 1.5 s waited).
import { driveOf, driveRatesNow, driveSpeed, drivesKnown, kindOfDrive } from '../modelhome.ts';
import type { HelpDriveKind, HelpPcFacts, HelpPcModel } from '../helppc.ts';
import { chatModels, hardware } from './core.ts';
import { chatList, toolGroupOf } from './panes.ts';
import { diskFacts, refreshDisks } from './slowdisk.ts';
import { memoryNow, modelsHere } from './thispc.ts';

const kindOf = (drive: string): HelpDriveKind => driveSpeed(kindOfDrive(drive), driveRatesNow()[drive]);

/** This PC's facts for Help, as the PC window, Model storage and the Models page have them now. */
export async function helpPcFacts(): Promise<HelpPcFacts> {
  await refreshDisks().catch(() => undefined);
  const mem = memoryNow();
  const runs = new Map(chatList().map(m => [m.id, m.run]));
  const models: HelpPcModel[] = modelsHere()
    .filter(m => m.kind === 'chat')
    .map(m => {
      const disk = diskFacts('chat', m.id, m.bytes);
      const path = chatModels.path(m.id);
      const drive = disk?.drive ?? (path ? driveOf(path) : undefined);
      const run = runs.get(m.id);
      return {
        name: m.name,
        bytes: m.bytes,
        loaded: m.loaded,
        fit: m.fit,
        ...(drive ? { drive, driveKind: kindOf(drive) } : {}),
        loadSeconds: disk?.loadSeconds ?? null,
        speed: m.speed?.expect ?? null,
        tools: toolGroupOf(m.id)?.label ?? null,
        ...(run ? { ctx: run.ctx, place: run.place } : {}),
      };
    });
  return {
    cpu: { name: hardware.cpuName, cores: hardware.cores, threads: hardware.threads },
    ram: { total: mem.ram.total, used: mem.ram.used },
    cards: mem.cards.list,
    drives: drivesKnown().filter(d => !d.removable && d.total > 0).map(d => ({ drive: d.drive, kind: kindOf(d.drive), free: d.free, total: d.total })),
    models,
  };
}
