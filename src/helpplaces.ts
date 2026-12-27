// Chat help (docs/PLAN-2026-12-17-CHAT-HELP.md): the places show_me can point at, and the tool itself. show_me never
// clicks: the page opens, scrolls to the spot and it glows (public/showme.js). The map is public/help/places.json, the
// one list: this file reads it, and the page fetches the same file.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The tool the help model gets (OpenAI function shape, as the other tools). */
export const SHOW_ME_TOOL = {
  type: 'function',
  function: {
    name: 'show_me',
    description: 'Show the person a place in TOMLIN: the page opens, scrolls to it and it glows. Nothing is clicked or changed. Give the place exactly as the passages name it, like "Settings > Network".',
    parameters: { type: 'object', properties: { place: { type: 'string', description: 'The place, as the passages name it.' } }, required: ['place'] },
  },
} as const;

/** One place of the map (public/help/places.json). */
export interface Place {
  /** Its name, "Area > Page > Part". */
  place: string;
  /** How the page opens (public/showme.js SHOW_ME_OPEN); '' when always on screen. */
  open: string;
  /** The CSS selector of the spot. */
  spot: string;
  /** A closed part opened first: 'options' (the chat's Options menu). */
  panel?: string;
  /** Other names a person may use for it. */
  also?: string[];
  /** The page script that makes the spot when it is not in index.html. */
  builtBy?: string;
}

/** Where the map is. */
export const PLACES_FILE = join(import.meta.dirname, '..', 'public', 'help', 'places.json');

let cache: Place[] | null = null;

/** Every place of the map, read once. */
export function places(): Place[] {
  if (!cache) {
    const map = JSON.parse(readFileSync(PLACES_FILE, 'utf8')) as { places?: Place[] };
    cache = Array.isArray(map.places) ? map.places : [];
  }
  return cache;
}

/** Words a person may use for a part, as the map spells it. */
const SAME: Record<string, string> = {
  colors: 'colours', color: 'colour', setting: 'settings', 'set up': 'settings', options: 'options', option: 'options',
  gear: 'model settings', cog: 'model settings', 'model setting': 'model settings', 'my pc': 'this pc', pin: 'app lock',
  'topbar': 'top bar', 'top menu': 'top bar', 'left menu': 'left panel', sidebar: 'left panel', 'side panel': 'left panel',
  'update': 'manage updates', updates: 'manage updates', 'api keys': 'api', 'storage': 'network storage',
  'model store': 'model storage', 'guest pass': 'guest passes', 'linked pc': 'linked pcs', 'nodes': 'network',
  'permissions': 'chat permissions', 'theme': 'theme', 'help page': 'help',
};

/** A name as compared: small letters, '&' as 'and', the parts split on > , / or ›, one space, each part's synonym. */
export function placeKey(s: string): string {
  return String(s ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/["'“”‘’.:]/g, '')
    .split(/\s*(?:>|›|»|,|\/|\|)\s*/)
    .map(p => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map(p => SAME[p] ?? p)
    .join(' > ');
}

/** A place name the map knows, in its own spelling, or null. Loose: case, spaces, ">" "," or "/" between parts, a
 * missing first part when only one place ends that way, other names (also) and a few same words. */
export function placeOf(asked: string): string | null {
  const key = placeKey(asked);
  if (!key) return null;
  const all = places();
  const exact = all.find(p => placeKey(p.place) === key) ?? all.find(p => (p.also ?? []).some(a => placeKey(a) === key));
  if (exact) return exact.place;
  // A missing first part ("Network" for "Settings > Network"): only when exactly one place ends that way, the shortest
  // name winning over its own parts ("Network" is "Settings > Network", not each "Settings > Network > ...").
  const ends = all.filter(p => {
    const k = placeKey(p.place);
    return k.endsWith(` > ${key}`) || (p.also ?? []).some(a => placeKey(a).endsWith(` > ${key}`));
  });
  if (ends.length === 1) return ends[0].place;
  // "Settings > Settings > Network" or "TOMLIN > Settings > Network": a first part too many.
  const parts = key.split(' > ');
  if (parts.length > 1) return placeOf(parts.slice(1).join(' > '));
  return null;
}

/** Every place name the map knows. */
export function knownPlaces(): string[] {
  return places().map(p => p.place);
}

/**
 * A small model may write its show_me call as words in the answer ("show_me Chat > Model settings",
 * `show_me("Settings > Network")`, "show_me: Settings > Theme") instead of calling the tool. Each such line is taken as
 * the call: the places it names, and the answer without those lines.
 */
export function writtenShowMe(answer: string): { places: string[]; text: string } {
  const places: string[] = [];
  const kept: string[] = [];
  // Qwen's own call form, when the runner leaves it in the words: <tool_call><function=show_me><parameter=place>X</parameter>…
  const plain = answer.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, block => {
    const place = /<parameter=place>\s*([\s\S]*?)\s*(?:<\/parameter>|$)/.exec(block)?.[1]?.trim();
    return /<function=show_me>/.test(block) && place ? `\nshow_me ${place.split('\n')[0]}\n` : '\n';
  });
  for (const line of plain.split('\n')) {
    // A list mark before it ("1. show_me …", "- show_me …") is not part of the call.
    const m = /^\s*(?:(?:\d+[.)]|[-*•])\s+)?[`*_]*show_me[`*_]*\s*(?:\(\s*(?:place\s*[:=]\s*)?["'`]?(.+?)["'`]?\s*\)|[:\-–]?\s*["'`]?(.+?)["'`]?)\s*[`*_.]*\s*$/i.exec(line);
    const asked = (m?.[1] ?? m?.[2] ?? '').replace(/^\{?\s*"?place"?\s*:\s*"?|"?\s*\}?$/g, '').trim();
    if (m && asked) places.push(asked);
    else kept.push(line);
  }
  return { places, text: kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

/** Asked when an answer was only a show_me: the place is on screen now, so the words are wanted. */
export const WORDS_PLEASE = 'That place is shown on the screen now. Answer the question in words: a few numbered steps, from the passages.';

/** Asked when an answer came back empty (Qwen3.5-4B did this 10 times in 375): the words are wanted, from the passages. */
export const WORDS_AGAIN = 'Your answer came back empty. Answer the question in words now: a few numbered steps, from the passages.';

/** The places the last answer showed, from its "Showed you: A, B" note (Help's kept chat). */
export function shownBefore(lines: ReadonlyArray<{ role: string; note?: string }>): Set<string> {
  const out = new Set<string>();
  const last = [...lines].reverse().find(l => l.role === 'assistant');
  const m = /^Showed you: (.+)$/.exec(last?.note ?? '');
  if (m) for (const p of m[1].split(', ')) if (p.trim()) out.add(p.trim());
  return out;
}

/**
 * True when `place` is one the last answer showed and none of this question's passages is at it: a small model copies
 * the last place from the chat so far (an off-topic question then said "Showed you: Settings > Network" again), so it
 * is not shown.
 */
export function staleShow(place: string, before: ReadonlySet<string>, passages: ReadonlyArray<{ place: string }>): boolean {
  return before.has(place) && !passages.some(p => p.place === place);
}
