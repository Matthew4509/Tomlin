// How well a chat model uses tools, as one honest group per model FILE (the number type matters: a Q2 can fail where a Q4
// passes). Four groups: No tools (its chat format has no place for them, certain from the file), Basic (uses one tool when
// asked plainly), Full (chains steps, edits, runs commands and says when a tool failed), Not tested (it can call tools and
// nobody has checked). Basic and Full come only from a test run here or a published function-calling score; a file's chat
// format alone never gives more than Not tested. Pictures are a separate mark. Plan: docs/PLAN-2026-11-30-MODEL-TOOL-GROUPS.md.
import { join } from 'node:path';
import { inFileTurn, readData, writeAtomic } from './atomic.ts';
import type { Caps } from './capabilities.ts';

export type ToolGroup = 'none' | 'basic' | 'full' | 'untested';
export const TOOL_GROUPS: readonly ToolGroup[] = ['none', 'basic', 'full', 'untested'];
/** Where the group comes from: a test run on this PC, a published score (for the full-size model), or the file's chat format. */
export type GroupSource = 'tested' | 'published' | 'file';

/** The words on the page. */
export const GROUP_NAME: Record<ToolGroup, string> = { none: 'No tools', basic: 'Basic tools', full: 'Full tools', untested: 'Tools not tested' };
export const SOURCE_WORDS: Record<GroupSource, string> = { tested: 'tested here', published: 'published, for the full-size model', file: 'from its file' };
export const GROUP_TIP: Record<ToolGroup, string> = {
  none: 'Its chat format has no place for tools, so it cannot call them (read from the model file)',
  basic: 'Uses one tool when asked plainly. It may still lose its way over several steps',
  full: 'Chains several tool steps, edits files, runs commands and says when a tool failed',
  untested: 'Its chat format allows tools, but nobody has checked how well it uses them',
};

/** The tool test's eight parts (phase 2); a group is judged from them, not from any one. The helper part is apart from them. */
export const TEST_PARTS = ['files', 'editing', 'web', 'commands', 'screen', 'choosing', 'steps', 'honesty'] as const;

/** The helper part of a test: a task handed over by a lead model, done just as asked (plain words, no tool, not too long). */
export interface HelperResult { passed: boolean; note: string }
/** Tool calls counted over a whole test (src/engine.ts ToolBox stats): made, written again after a broken one, still broken. */
export interface CallCounts { calls: number; retried: number; failed: number }
/** A recorded result for one model file (a test run here, or a published score). */
export interface GroupRecord {
  group: 'basic' | 'full' | 'none'; source: 'tested' | 'published'; at?: string; note?: string; /** The file's size when tested: a file that changed is not judged by an old test. */ bytes?: number;
  /** The helper part; unset for a test from before it, or a published score. */
  helper?: HelperResult;
  /** The MCP part (src/mcp/tooltestpart.ts); unset for a test from before it. Like the helper part, apart from the group. */
  mcp?: HelperResult;
  /** The calls counted in the test; unset when none was counted (not known). */
  calls?: CallCounts;
}
/** What the page is given for one model: its group, and from a test the helper part and the broken calls, in words. */
export interface GroupInfo { group: ToolGroup; source: GroupSource; sees: boolean; label: string; tip: string; helper?: HelperResult & { label: string; tip: string }; broken?: { label: string; tip: string } }

/**
 * Whether a model may be named as a helper: Basic or Full, or not tested (nobody knows yet); not No tools, nor a model that
 * failed the helper part. Takes a kept record or what the page is given (GroupInfo); none at all is not tested.
 */
export function helperReady(rec: GroupRecord | GroupInfo | { group: ToolGroup } | null | undefined): boolean {
  if (!rec) return true;
  if ('helper' in rec && rec.helper && !rec.helper.passed) return false;
  return rec.group === 'basic' || rec.group === 'full' || rec.group === 'untested';
}

/** The calls that broke (each broken call is written again once) out of all made; null when no call was counted. */
export function brokenRate(c: CallCounts | null | undefined): { broken: number; failed: number; calls: number } | null {
  if (!c || !(c.calls > 0)) return null;
  return { broken: Math.min(c.calls, Math.max(c.retried, c.failed)), failed: Math.min(c.calls, c.failed), calls: c.calls };
}
/** The broken calls in words, for the mark beside a model's name. */
export function brokenWords(c: CallCounts | null | undefined): { label: string; tip: string } {
  const r = brokenRate(c);
  if (!r) return { label: 'Broken calls not known', tip: 'No tool call was counted in its test, so how often its calls break is not known.' };
  const pc = Math.round((r.broken / r.calls) * 100);
  const label = r.broken ? `${pc}% of calls broken` : 'No broken calls';
  const fixed = r.broken - r.failed;
  const tip = r.broken
    ? `In its tool test ${r.broken} of ${r.calls} tool calls could not be read${fixed ? `, ${fixed} put right when it wrote them again` : ''}${r.failed ? `, ${r.failed} still broken after that` : ''}.`
    : `In its tool test all ${r.calls} tool calls could be read.`;
  return { label, tip };
}

/** The least a model must be in the filter: any, Basic or better, Full. */
export type ToolLevel = 'any' | 'basic' | 'full';
export const cleanLevel = (v: unknown): ToolLevel => (v === 'basic' || v === 'full' ? v : 'any');
const RANK: Record<ToolGroup, number> = { none: 0, untested: 0, basic: 1, full: 2 };
/** Whether a model is in the group the filter asks for. A model whose group is not known passes only Any. */
export const levelPass = (g: ToolGroup | null | undefined, level: ToolLevel): boolean => level === 'any' || (!!g && RANK[g] >= (level === 'full' ? 2 : 1));

/** The file name a record is kept under: the model file without its folder, lower case (a Q2 and a Q4 are two files). */
export const recordKey = (file: string): string => (file.split(/[\\/]/).pop() ?? file).toLowerCase();

/**
 * A published function-calling score, only where one was read from the publisher's own page. Each entry is for the FULL-SIZE
 * model of a family; a small or squeezed file of it is said so by its source word, and a test run here always wins.
 * Empty on purpose: no score was verified for phase 1, and a guess is never put here.
 */
export const PUBLISHED: readonly { match: RegExp; group: 'basic' | 'full'; source: string }[] = [];

/** The published record for a model file's name, or null. */
export function publishedFor(file: string): GroupRecord | null {
  const hit = PUBLISHED.find(p => p.match.test(recordKey(file)));
  return hit ? { group: hit.group, source: 'published', note: hit.source } : null;
}

/**
 * One model's group. A test run here wins, then a published score, then the file: no place for tools = No tools, a place for
 * them = Not tested. Without capabilities (the header could not be read) a model is Not tested, never No tools.
 */
export function toolGroup(file: string, caps: Caps | null | undefined, tested?: GroupRecord | null): GroupInfo {
  const rec = tested ?? publishedFor(file);
  let group: ToolGroup;
  let source: GroupSource;
  if (rec) {
    group = rec.group;
    source = rec.source;
  } else if (caps && !caps.tools) {
    group = 'none';
    source = 'file';
  } else {
    group = 'untested';
    source = 'file';
  }
  const sees = caps?.images === true;
  // No tools from a test run: its format may have a place for them, but it did not use one to get a plain task right.
  const tip = group === 'none' && source === 'tested' ? 'It did not use a tool to get a plain file, web or command task right' : GROUP_TIP[group];
  const info: GroupInfo = { group, source, sees, label: GROUP_NAME[group], tip: `${tip} (${SOURCE_WORDS[source]}${rec?.note ? `: ${rec.note}` : ''}).` };
  if (rec?.source === 'tested') {
    if (rec.helper) {
      info.helper = { ...rec.helper, label: rec.helper.passed ? 'Good helper' : 'Not a helper',
        tip: rec.helper.passed ? 'Given a task by a lead model, it answered just that, in plain words and short (tested here).' : `Given a task by a lead model, it did not answer just that: ${rec.helper.note} (tested here).` };
    }
    info.broken = brokenWords(rec.calls);
  }
  return info;
}

const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
/** A kept helper part, read back; left out when it is not one. */
const helperOf = (v: unknown): { helper?: HelperResult } => {
  const h = v as Partial<HelperResult> | null;
  return h && typeof h === 'object' && typeof h.passed === 'boolean' ? { helper: { passed: h.passed, note: typeof h.note === 'string' ? h.note.slice(0, 120) : '' } } : {};
};
/** Kept call counts, read back; left out when no call was counted (not known). */
const callsOf = (v: unknown): { calls?: CallCounts } => {
  const c = v as Partial<CallCounts> | null;
  if (!c || typeof c !== 'object' || !(count(c.calls) > 0)) return {};
  return { calls: { calls: count(c.calls), retried: count(c.retried), failed: count(c.failed) } };
};

/** Results kept in data/tool-groups.json by file name; phase 2's tool test writes them. Never guessed. */
export class ToolGroups {
  private recs = new Map<string, GroupRecord>();
  private file: string;
  private constructor(file: string) {
    this.file = file;
  }
  static async load(dir: string): Promise<ToolGroups> {
    const t = new ToolGroups(join(dir, 'tool-groups.json'));
    const raw = await readData<unknown>(t.file, {});
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        const r = v as Partial<GroupRecord> | null;
        if (r && (r.group === 'basic' || r.group === 'full' || r.group === 'none') && r.source === 'tested') t.recs.set(k.toLowerCase(), { group: r.group, source: 'tested', ...(typeof r.at === 'string' ? { at: r.at } : {}), ...(typeof r.note === 'string' ? { note: r.note.slice(0, 80) } : {}), ...(Number.isSafeInteger(r.bytes) ? { bytes: r.bytes } : {}), ...helperOf(r.helper), ...((m => (m.helper ? { mcp: m.helper } : {}))(helperOf(r.mcp))), ...callsOf(r.calls) });
      }
    }
    return t;
  }
  /** The test kept for a file; none when the file has another size now (it changed since, so it is tested again). */
  get(file: string, bytes?: number): GroupRecord | null {
    const r = this.recs.get(recordKey(file)) ?? null;
    return r && bytes !== undefined && r.bytes !== undefined && r.bytes !== bytes ? null : r;
  }
  /** Keeps one file's test. One at a time, so a save that fails puts back only its own record, never over another's. */
  set(file: string, rec: GroupRecord): Promise<void> {
    return inFileTurn(this.file, async () => {
      const key = recordKey(file);
      const was = this.recs.get(key);
      this.recs.set(key, rec);
      try {
        await writeAtomic(this.file, JSON.stringify(Object.fromEntries(this.recs), null, 2));
      } catch (e) {
        // Not saved, so not tested: the record as it was is put back (third audit R05).
        if (was) this.recs.set(key, was);
        else this.recs.delete(key);
        throw e;
      }
    });
  }
}
