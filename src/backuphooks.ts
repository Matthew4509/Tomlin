// The ties between backup drives (src/server/backups.ts) and the rest of TOMLIN, in a file of their own so neither
// side imports the other: which model is being backed up now (a Move of it is refused meanwhile, and the other way
// round), and the backups marked on Model storage's map. Backups are never deleted to make room for a model: a
// full drive is said, and the person decides what to delete. Set by src/server/backups.ts when it loads; unset (a test, a node without it), nothing happens.

/** The model being backed up from this PC now. */
export interface BackingUp { kind: 'chat' | 'image'; id: string; name: string; to: string }

let now: BackingUp | null = null;
export const backingUp = (): BackingUp | null => now;
export const setBackingUp = (b: BackingUp | null): void => {
  now = b;
};

/** A backup marked on Model storage's map, in the box of the drive it is on (never loaded from: not a model there). */
export interface MapBackup {
  kind: 'chat' | 'image';
  /** As a model's id there would end (a chat model's first file name; a picture model's registry id): the page matches copies by it. */
  id: string;
  name: string;
  bytes: number;
  /** The backup drive it is on. */
  driveId: string;
  driveName: string;
  /** Other backups of the same model, on any drive. */
  others: number;
  /** The words of the move warning, the delete question, and the line once it is the only copy left. */
  moveAsk: string;
  delAsk: string;
  onlyCopy: string;
}

/** A model in a backup drive's models folder that the drive's list names: it can be copied, never deleted or moved off. */
export interface MapLock { driveId: string; driveName: string; /** The question before its backup is deleted, and the line once it is the only copy left. */ delAsk?: string; onlyCopy?: string }

/** A PC of the map, as the marks need it. */
export interface MarkPc { id: string; name: string; here: boolean; drives: { drive: string; models?: { kind: string; id: string; name: string; bytes: number; locked?: MapLock }[]; backups?: MapBackup[]; backupDrive?: { id: string; name: string } }[] }

export const hooks: {
  /** Adds the backups on each PC's drives to Model storage's map (its PCs, changed in place). */
  mapMarks?: (pcs: MarkPc[]) => Promise<void>;
  /** The name of the backup drive whose list names any of these files (full paths), '' for none. */
  lockedBy?: (paths: string[]) => string;
  /** Reads the backup drives again for the locks (lockedNow). */
  freshLocks?: () => Promise<void>;
} = {};

/**
 * Why files cannot be deleted or moved off their drive ('' when they can): a backup drive's list names one of them, so it
 * is a backup there. It can still be copied. Unset (a test, a node without backups), nothing is locked.
 */
/**
 * lockedWhy with the backup drives read again first (at most every 15 s, src/server/backups.ts freshLocks): a delete or a
 * move just after TOMLIN starts, or after a drive is swapped, is checked against the drives as they are now.
 */
export async function lockedNow(paths: string[]): Promise<string> {
  await hooks.freshLocks?.().catch(() => undefined);
  return lockedWhy(paths);
}

export function lockedWhy(paths: string[]): string {
  const drive = hooks.lockedBy?.(paths) ?? '';
  return drive ? `Unable to remove files from a marked backup drive (${drive}). Remove it as a backup drive on the Backups tab (Stop using this drive), then try again. It can still be copied.` : '';
}

/**
 * The lock between a Move and a backup, in plain words ('' when it may go on). A Move of a model is refused while that
 * model is being backed up; a backup is refused while a move runs on this PC (`moving`: the move now, '' for none:
 * a move reads and then deletes the files the backup reads). Pure.
 */
export function lockWhy(o: { doing: 'move' | 'backup'; model: { kind: string; id: string; name: string }; backup?: BackingUp | null; moving?: string }): string {
  if (o.doing === 'move') {
    const b = o.backup;
    if (b && b.kind === o.model.kind && b.id === o.model.id) return `${o.model.name} is being backed up now (to ${b.to}). Move it when the backup is done, or stop the backup on the Backups tab.`;
    return '';
  }
  if (o.moving) return `Models are being moved on this PC now (${o.moving}). ${o.model.name} can be backed up when the move is done.`;
  return '';
}
