// Chat help's topic pick: before the word search, the help model reads the question and the list of Help topics and
// names the one or two the question is about. Word matching alone found the right topic for 67% of questions written
// blind (benchmarks/help-audit/paraphrase-third.json): "sleepy grandma typing" is slow, "bin an AI" is delete, which no
// list of words covers. The pick only puts those topics' passages first (src/helpsearch.ts findPassages); the word
// search still fills the rest, so a wrong or empty pick costs nothing but the moment it took. Pure: the asking is done
// by the server (src/server/help.ts) and by tools/help-try.ts.

/** At most this many topics are taken from a pick. */
export const PICK_MAX = 2;
/** The words a pick may come back with: a few numbers. */
export const PICK_TOKENS = 40;

/** A topic offered: its name, and what it covers (a card's opening words). */
export type PickOffer = string | { name: string; hint?: string };
const nameOf = (t: PickOffer): string => (typeof t === 'string' ? t : t.name);

/** The messages that ask for a pick: the topics, then the question. Names, not numbers: a 4B model mixed up 79 numbers. */
export function pickTurns(question: string, topics: PickOffer[]): Array<{ role: 'system' | 'user'; content: string }> {
  const list = topics.map(t => (typeof t === 'string' || !t.hint ? `- ${nameOf(t)}` : `- ${t.name} — ${t.hint}`)).join('\n');
  return [
    {
      role: 'system',
      content: `You sort questions about TOMLIN, an app that runs AI models on your own PCs, into its Help topics. Read the question, work out what the person means even when they use other words or slang, and reply with the names of the ${PICK_MAX} topics that best answer it, best first, one per line, copied exactly from the list (the name only, before the dash). Reply NONE when no topic fits. Names only.\n\nTopics:\n${list}`,
    },
    { role: 'user', content: String(question ?? '').slice(0, 2000) },
  ];
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The topics a pick names: one per line, matched to the list (exactly, or the longest topic the line holds), at most PICK_MAX, no repeats. */
export function parsePick(text: string, offered: PickOffer[]): string[] {
  const topics = offered.map(nameOf);
  const out: string[] = [];
  const byName = new Map(topics.map(t => [plain(t), t]));
  const longestFirst = [...topics].sort((a, b) => b.length - a.length);
  for (const line of String(text ?? '').split(/\n|;/)) {
    const l = plain(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').split(/\s[—–]\s|\s-\s/)[0]);
    if (!l || l === 'none') continue;
    // Exact; else the longest topic the line holds; else the one topic whose name starts with it ("Voice" for "Voice: read lines aloud").
    const starts = l.length >= 4 ? topics.filter(x => plain(x).startsWith(`${l} `)) : [];
    const t = byName.get(l) ?? longestFirst.find(x => l.includes(plain(x))) ?? (starts.length === 1 ? starts[0] : undefined);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= PICK_MAX) break;
  }
  return out;
}
