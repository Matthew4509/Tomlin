// Project backups to linked PCs start off. An install that had them on before that change has them turned off once,
// at its first start after the update, and Home asks once whether to turn them back on; with no answer they stay off.
import type { Store } from './store.ts';

const FILE = 'backup-ask.json';
/** `was`: how often they ran before (minutes, 0: they were off and nothing is asked); `answered`: asked and answered. */
export interface BackupAsk {
  was: number;
  answered: boolean;
}

let once: Promise<BackupAsk> | null = null;

/** The ask, made the first time it is read (turning backups off then); the same answer for every caller after. */
export function backupAsk(store: Store): Promise<BackupAsk> {
  once ??= (async () => {
    const kept = await store.readJson<BackupAsk | null>(FILE, null);
    if (kept && typeof kept.was === 'number' && typeof kept.answered === 'boolean') return kept;
    const was = (await store.settings()).projectBackupMinutes;
    const ask: BackupAsk = was > 0 ? { was, answered: false } : { was: 0, answered: true };
    if (!ask.answered) await store.saveSettings({ projectBackupMinutes: 0 });
    await store.writeJson(FILE, ask);
    return ask;
  })().catch(e => {
    once = null;
    throw e;
  });
  return once;
}

/** How often they ran, in the words of the Data and lock choice. */
export const everyWords = (minutes: number): string => (minutes === 10 ? 'every 10 minutes' : minutes === 1440 ? 'once a day' : 'every hour');

/** The answer: on puts back how often they ran before; off keeps them off. Either way it is not asked again. */
export async function answerBackupAsk(store: Store, on: boolean): Promise<{ text: string }> {
  const ask = await backupAsk(store);
  if (on && ask.was > 0) await store.saveSettings({ projectBackupMinutes: ask.was });
  const done: BackupAsk = { was: ask.was, answered: true };
  await store.writeJson(FILE, done);
  once = Promise.resolve(done);
  return { text: on && ask.was > 0 ? `Project backups are on again, ${everyWords(ask.was)}.` : 'Project backups stay off. Turn them on any time in Settings, Data and lock.' };
}
