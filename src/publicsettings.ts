// Settings as the page may see them (T3), apart from src/server/core.ts so a test can load it. An allow-list: a field
// added to Settings reaches the page only once it is listed here, so a new key or token never goes out by default.
import type { Remote, Settings } from './store.ts';
import type { SearchSetting } from './webtools.ts';
import { preloadOn } from './preload.ts';

/** The fields the page is sent as they are. `remotes` and `webSearch` go out cut down (below); anything else stays here. */
export const PAGE_SETTINGS = [
  'chat', 'image', 'loadSeconds', 'ctxKept', 'timings', 'draftDays', 'projectBackupMinutes', 'who', 'tone', 'imageAs',
  'workspace', 'run', 'foldWait', 'permissions', 'cluster', 'chatId', 'managerName', 'hostModel',
  'helpModel', 'maxPlain',
] as const satisfies readonly (keyof Settings)[];

export type PublicSettings = Pick<Settings, (typeof PAGE_SETTINGS)[number]> & {
  /** The worker PCs by id, name and address: their keys stay on the server. */
  remotes: Pick<Remote, 'id' | 'name' | 'url'>[];
  /** The search engine; a Brave Search key stays on this PC, the page is told only that one is saved. */
  webSearch: Omit<SearchSetting, 'key'> & { hasKey: boolean };
};

export function publicSettings(s: Settings): PublicSettings {
  const out: Record<string, unknown> = {};
  for (const k of PAGE_SETTINGS) if (k in s) out[k] = s[k];
  const { key, ...web } = s.webSearch ?? { provider: 'duckduckgo' as const };
  // The chat gear's Load early tick as it works here: an unset one shows this PC's own default (src/preload.ts preloadOn).
  if (s.chat) out.chat = { ...s.chat, preload: preloadOn(s.chat.preload) };
  return { ...(out as Pick<Settings, (typeof PAGE_SETTINGS)[number]>), remotes: s.remotes.map(({ id, name, url }) => ({ id, name, url })), webSearch: { ...web, hasKey: !!key } };
}
