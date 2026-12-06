// What was sent: for the last few answers, the parts of the request the person never typed, exactly as the runner got
// them: the system text (role, memory, rules, the date line), the tool definitions and the settings. Kept in memory
// only, on the PC that asked: never written to the log or to disk, and gone when TOMLIN stops. A linked PC that wrote
// the answer sends its record back with the answer's figures (src/jobrun/links.ts), since its own rules and tools were
// added there. Tested in test/sentlast.test.ts.

/** One answer's request, without the person's own messages (those are counted, not kept). */
export interface SentRecord {
  at: string;
  model: string;
  /** The PC that built the request ('' for this one). */
  where: string;
  /** The system turn as sent ('' when there was none). */
  system: string;
  /** Each turn's role and length, in order. */
  turns: { role: string; chars: number }[];
  /** The tool definitions as sent, as JSON text ('' when none were offered). */
  tools: string;
  /** Everything else in the request (sampling, thinking switch, length limit), as JSON text. */
  settings: string;
}

export const SENT_KEPT = 8;
const TEXT_MAX = 60_000;

let kept: SentRecord[] = [];

const cut = (s: unknown, max = TEXT_MAX): string => {
  const t = typeof s === 'string' ? s : '';
  return t.length > max ? `${t.slice(0, max)}\n… (${(t.length - max).toLocaleString('en-GB')} more characters not shown)` : t;
};

/** The record of a request body as it goes to the runner. */
export function sentOf(model: string, body: Record<string, unknown>, at = new Date().toISOString()): SentRecord {
  const { messages, tools, tool_choice, chat_template_kwargs, ...rest } = body;
  const list = Array.isArray(messages) ? (messages as { role?: unknown; content?: unknown }[]) : [];
  const text = (c: unknown) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(p => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : '')).join('') : '');
  const kw = chat_template_kwargs && typeof chat_template_kwargs === 'object' ? (chat_template_kwargs as Record<string, unknown>) : {};
  // Tools a template takes ride in its settings (src/engine.ts toolsInTemplate): shown as tools either way.
  const { tools: inTemplate, ...kwRest } = kw;
  const defs = tools ?? inTemplate;
  const settings = { ...rest, ...(tool_choice !== undefined ? { tool_choice } : {}), ...(Object.keys(kwRest).length ? { chat_template_kwargs: kwRest } : {}) };
  return {
    at,
    model,
    where: '',
    system: cut(list.filter(m => m.role === 'system').map(m => text(m.content)).join('\n\n')),
    turns: list.slice(0, 400).map(m => ({ role: String(m.role ?? ''), chars: text(m.content).length })),
    tools: defs ? cut(JSON.stringify(defs, null, 2)) : '',
    settings: cut(JSON.stringify(settings, null, 2), 4000),
  };
}

/** A record as it arrives from a linked PC (null when it is not one); every text capped, `where` set here. */
export function cleanSent(x: unknown, where: string): SentRecord | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  if (typeof o.system !== 'string' || !Array.isArray(o.turns)) return null;
  const turns = o.turns.slice(0, 400).flatMap(t => (t && typeof t === 'object' ? [{ role: String((t as { role?: unknown }).role ?? '').slice(0, 20), chars: Math.max(0, Math.round(Number((t as { chars?: unknown }).chars) || 0)) }] : []));
  return { at: cut(o.at, 40), model: cut(o.model, 200), where: where.slice(0, 80), system: cut(o.system), turns, tools: cut(o.tools), settings: cut(o.settings, 4000) };
}

/** Keeps a record, newest first. */
export function noteSent(r: SentRecord): void {
  kept = [r, ...kept].slice(0, SENT_KEPT);
}

export const lastSent = (): SentRecord[] => kept;

/** For tests. */
export const forgetSent = (): void => void (kept = []);
