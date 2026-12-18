// Chat help's look at this PC: when a question is about speed, memory, drives, what fits or tools, Help is given a few
// facts TOMLIN already shows (the PC window, Model storage, the Models page), so it can say "your model is on D:, a
// hard disk" instead of only where to look. Pure: the facts are gathered by src/server/helppc.ts. Only what those pages
// show: no computer name, no user name, no folder paths, nothing of the person's files. The facts go to the help model
// on this PC and nowhere else, and are not kept in Help's chat.

/** A drive's kind as Model storage's lights show it; null when Windows did not say. */
export type HelpDriveKind = 'nvme' | 'ssd' | 'hdd' | 'very slow' | null;

export interface HelpPcModel {
  name: string;
  bytes: number;
  /** Loaded now (a chat model's runner is connected). */
  loaded: boolean;
  /** Whether it fits this PC, as the Models page marks it. */
  fit: 'ok' | 'tight' | 'no' | string;
  /** The drive its file is on ("D:"), and that drive's kind. */
  drive?: string;
  driveKind?: HelpDriveKind;
  /** About how long it takes to load, in seconds, from its own timed loads or others on its drive. */
  loadSeconds?: number | null;
  /** Its usual speed, tokens a second. */
  speed?: number | null;
  /** Its tool mark: No tools, Basic tools, Full tools or Tools not tested. */
  tools?: string | null;
  /** Its context (tokens) and where it runs (auto, gpu, cpu), from its gear. */
  ctx?: number;
  place?: string;
}

export interface HelpPcFacts {
  cpu: { name: string; cores: number; threads: number };
  ram: { total: number; used: number };
  /** Graphics cards with memory of their own. */
  cards: { name: string; total: number }[];
  drives: { drive: string; kind: HelpDriveKind; free: number; total: number }[];
  models: HelpPcModel[];
}

/** At most this many models are named: the loaded ones first, then those with a speed known, then the biggest. */
export const HELP_PC_MODELS = 6;

/**
 * Whether a question is about this PC: speed, memory, drives, what fits or runs, loading, or tools. Questions about
 * anything else get no facts (they would only crowd the passages a small model reads).
 */
export function asksAboutPc(question: string): boolean {
  const q = ` ${String(question ?? '').toLowerCase()} `;
  return /\b(?:slow\w*|fast\w*|speed\w*|quick\w*|laggy|lag|crawl\w*|ages|tok\w*|tps|ram|memory|vram|gpu|graphics|card|cpu|processor|drive|disk|hdd|ssd|nvme|sata|storage|space|load\w*|fit\w*|enough|run\w*|spec\w*|hardware|freez\w*|hot|fans?|tools?)\b|\bmy (?:pc|computer|machine|laptop)\b|\bthis (?:pc|computer|machine)\b/.test(q);
}

const gb = (n: number): string => `${Math.round((n / 2 ** 30) * 10) / 10} GB`;
const KIND_WORDS: Record<Exclude<HelpDriveKind, null>, string> = { nvme: 'NVMe SSD', ssd: 'SSD', hdd: 'hard disk', 'very slow': 'very slow hard disk' };
const kindWords = (k: HelpDriveKind | undefined): string => (k ? KIND_WORDS[k] : 'kind not known');
const FIT_WORDS: Record<string, string> = { ok: 'fits', tight: 'tight fit', no: 'too big for this PC' };

/** The models to name, best first (see HELP_PC_MODELS). */
export function pickModels(models: HelpPcModel[], most = HELP_PC_MODELS): HelpPcModel[] {
  const rank = (m: HelpPcModel) => (m.loaded ? 2 : 0) + (m.speed ? 1 : 0);
  return [...models].sort((a, b) => rank(b) - rank(a) || b.bytes - a.bytes).slice(0, most);
}

/** The facts as a short block for the help model's instructions. */
export function pcFactsText(f: HelpPcFacts): string {
  const lines: string[] = [];
  lines.push(`Processor: ${f.cpu.name || 'not known'}, ${f.cpu.cores} cores, ${f.cpu.threads} threads.`);
  lines.push(`RAM: ${gb(f.ram.total)}, ${gb(Math.max(0, f.ram.total - f.ram.used))} free now.`);
  lines.push(f.cards.length ? `Graphics card: ${f.cards.map(c => `${c.name} with ${gb(c.total)} of its own memory`).join('; ')}.` : 'Graphics card: none with memory of its own, so models run on the processor.');
  const cardRoom = f.cards.reduce((n, c) => n + c.total, 0);
  lines.push(`Room for a model: about ${gb(f.ram.total + cardRoom)} in all (RAM ${gb(f.ram.total)}${cardRoom ? ` plus graphics memory ${gb(cardRoom)}` : ''}), less what Windows and other programs use; a model needs its file size plus its context.`);
  if (f.drives.length) lines.push(`Drives: ${f.drives.map(d => `${d.drive} ${kindWords(d.kind)}, ${gb(d.free)} free`).join('; ')}.`);
  const models = pickModels(f.models);
  if (models.length) {
    lines.push('Chat models:');
    for (const m of models) {
      const parts = [`${m.name}, ${gb(m.bytes)}`, m.loaded ? 'loaded now' : 'not loaded', FIT_WORDS[m.fit] ?? m.fit];
      if (m.drive) parts.push(`on ${m.drive} (${kindWords(m.driveKind)})`);
      if (m.loadSeconds) parts.push(`loads in about ${m.loadSeconds} s`);
      if (m.speed) parts.push(`about ${Math.round(m.speed * 10) / 10} tokens a second`);
      if (m.tools) parts.push(m.tools);
      if (m.loaded && m.ctx) parts.push(`context ${Math.round(m.ctx / 1024)}k`);
      if (m.loaded && m.place && m.place !== 'auto') parts.push(`runs on ${m.place.toUpperCase()}`);
      lines.push(`- ${parts.join(', ')}.`);
    }
  } else lines.push('Chat models: none on this PC yet.');
  return [
    'This PC, as TOMLIN reads it now (use these facts only when the question is about this PC; never guess others):',
    ...lines,
    'With these, say what fits the question: a model on a hard disk loads slowly (Move to SSD in the My PC window); a model too big for the graphics card runs partly on the processor; a model with No tools or Tools not tested may be poor at tools.',
    'A model too big for this PC: suggest a smaller Q of it (Q4 or Q3; not Q2 or IQ1, which lose a lot), a smaller Context, or a smaller mixture of experts model (an A3B) that fits the room above.',
  ].join('\n');
}
