// The list of GGUF chat models on Hugging Face, kept on this PC (data/hf-list.json), so the Models page searches every
// one with any words and ticks, a page at a time, without asking Hugging Face for each search. "Rescan Hugging Face" reads
// Hugging Face's whole list again: pages of 1,000, most downloaded first, down to the models fewer than 10 people
// downloaded last month (about 200 pages and 70 MB on 5 Oct 2026). The list from before stays until the new one is whole.
// A copy ships with TOMLIN (registry/hf-list.json.gz, made by tools/hf-list.ts), so the first search on a new PC
// already reads a list; Rescan Hugging Face replaces it with this PC's own.
// Plain functions tested in test/hflist.test.ts; the server keeps the file and reads each model's sizes, the page draws it.
import { readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { writeAtomic } from './atomic.ts';
import { paramsFromName } from './download.ts';
import { VISION_TASK } from './capabilities.ts';

/**
 * One model: repo, downloads last month, likes, parameters from its name (null when the name does not say), and a 1 when
 * Hugging Face's task for it is pictures with text (left off otherwise, so a list costs a few bytes more, not one per model).
 * Then its kind of model as its GGUF says (general.architecture, "qwen4exp"), when the scan read it; a model with a kind
 * but no pictures has a 0 before it. Older copies of TOMLIN read the first five and never look at the kind.
 */
export type ListedModel = [repo: string, downloads: number, likes: number, params: number | null, vision?: 1 | 0, arch?: string];
export interface HfListFile { scannedAt: string; floor: number; models: ListedModel[] }

/** Fewer downloads than this last month and a model is left off the list. */
export const FLOOR = 10;
/**
 * A model under FLOOR is still kept when it is this new and this liked: Hugging Face counts a new repo's downloads only
 * after a day or so, so a release everyone is waiting for (Qwen 4's GGUF on 4 Dec 2026: 1,118 likes, 0 downloads said)
 * would otherwise be missing from the list until the next scan after that.
 */
export const NEW_LIKES = 20;
export const NEW_DAYS = 30;
const EXPAND = ['downloads', 'likes', 'gated', 'pipeline_tag', 'private', 'createdAt'].map(e => `expand[]=${e}`).join('&');
/**
 * Each model's GGUF facts, for its kind (gguf.architecture). Hugging Face sends its whole chat template with it too (about
 * 15 KB a model, 70 times the rest: 1.5 MB for 100 models on 20 Dec 2026), so it is asked for only on the first pages of
 * each pass (ARCH_PAGES): the most downloaded and the newest, where a kind of model too new for the runners turns up.
 */
const GGUF = 'expand[]=gguf';
export const ARCH_PAGES = 5;
const FIRST = `https://huggingface.co/api/models?filter=gguf&sort=downloads&direction=-1&limit=1000&${EXPAND}&${GGUF}`;
/** The newest GGUF repos first: the second, short pass of a scan (NEW_LIKES). */
const NEWEST = `https://huggingface.co/api/models?filter=gguf&sort=createdAt&direction=-1&limit=1000&${EXPAND}&${GGUF}`;

/** A list page's address without the GGUF facts (the pages after ARCH_PAGES). */
export function withoutGguf(url: string): string {
  const u = new URL(url);
  const kept = u.searchParams.getAll('expand[]').filter(e => e !== 'gguf');
  u.searchParams.delete('expand[]');
  for (const e of kept) u.searchParams.append('expand[]', e);
  return u.toString();
}

/** A kind of model as GGUF names it ("qwen4exp", "nomic-bert"), or '' when it is not one. */
export const archOf = (gguf: unknown): string => {
  const a = String((gguf as { architecture?: unknown } | null)?.architecture ?? '').toLowerCase();
  return /^[a-z0-9][a-z0-9_.-]{0,39}$/.test(a) ? a : '';
};
/** What Hugging Face says a chat model is for. A model with no task said is kept: most of those are chat models. */
const CHAT_TASKS = new Set(['text-generation', 'image-text-to-text', 'conversational', 'text2text-generation', 'any-to-any']);

/**
 * One page of Hugging Face's list -> the models worth keeping: public, not behind a licence page, chat (or no task said),
 * used. With `liked`, one under the floor is kept too when it has that many likes (the newest pass).
 */
export function listed(page: unknown, floor = FLOOR, liked = 0): ListedModel[] {
  if (!Array.isArray(page)) return [];
  return page.flatMap(x => {
    const r = x as Record<string, unknown>;
    const repo = String(r.id ?? '');
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || r.private === true || (!!r.gated && r.gated !== 'false')) return [];
    if (r.pipeline_tag && !CHAT_TASKS.has(String(r.pipeline_tag))) return [];
    const downloads = Number(r.downloads) || 0;
    if (downloads < floor && !(liked > 0 && (Number(r.likes) || 0) >= liked)) return [];
    const vision = r.pipeline_tag === VISION_TASK;
    const arch = archOf(r.gguf);
    return [[repo, downloads, Number(r.likes) || 0, paramsFromName(repo.split('/')[1]), ...(vision ? [1 as const] : arch ? [0 as const] : []), ...(arch ? [arch] : [])] as ListedModel];
  });
}

/** The next page in Hugging Face's Link header, only ever on Hugging Face's own list. */
export function nextPage(link: string | null): string | null {
  const url = /<([^>]+)>;\s*rel="next"/.exec(link ?? '')?.[1] ?? null;
  return url?.startsWith('https://huggingface.co/api/models?') ? url : null;
}

/** "qwen" finds Huihui-Qwen3.8: a word at the start of a word, or a number straight after letters ("3.5" in Qwen3.5). */
const wordStart = (w: string) => new RegExp(`(?:^|[^a-z0-9]|(?<=[a-z])(?=\\d))${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/**
 * A mixture-of-experts model, known by its name: the active part ("30B-A3B", "A800M"), "8x7B", MoE (OLMoE, Phi-3.5-MoE),
 * Mixtral, gpt-oss, DeepSeek V2 and V3. A name that says none of these is taken as one model all through. The page
 * keeps the same pattern (public/models.js MOE).
 */
export const isMoe = (name: string) => /(?:^|[^a-z0-9])(?:\d+x\d+(?:\.\d+)?b|a\d+(?:\.\d+)?[bm]|[a-z]*moe|mixtral|gpt-oss|deepseek-v[23])(?![a-z])/i.test(name);

/** How a list is ordered: most downloaded (as kept), by size in billions (a name that does not say goes last), or by name. */
export type ListOrder = 'size-asc' | 'size-desc' | 'name-asc' | 'name-desc' | '';
export function ordered(models: ListedModel[], order: string): ListedModel[] {
  const name = (m: ListedModel) => m[0].split('/')[1].toLowerCase();
  const by: Record<string, (a: ListedModel, b: ListedModel) => number> = {
    'size-asc': (a, b) => (a[3] == null ? 1 : 0) - (b[3] == null ? 1 : 0) || (a[3] ?? 0) - (b[3] ?? 0) || b[1] - a[1],
    'size-desc': (a, b) => (a[3] == null ? 1 : 0) - (b[3] == null ? 1 : 0) || (b[3] ?? 0) - (a[3] ?? 0) || b[1] - a[1],
    'name-asc': (a, b) => name(a).localeCompare(name(b)) || b[1] - a[1],
    'name-desc': (a, b) => name(b).localeCompare(name(a)) || b[1] - a[1],
  };
  return by[order] ? [...models].sort(by[order]) : models;
}

const flagged = new WeakMap<ListedModel[], boolean>();
const kinds = new WeakMap<ListedModel[], Set<string>>();
/** Every kind of model a list names (none for a list scanned before the kinds were read). */
export function archsOf(models: ListedModel[]): Set<string> {
  let got = kinds.get(models);
  if (!got) kinds.set(models, (got = new Set(models.map(m => m[5]).filter((a): a is string => !!a))));
  return got;
}

/** Whether a list carries the picture flag at all (a list scanned before it did not: then the task is judged when a repo is opened). */
export function hasVisionFlags(models: ListedModel[]): boolean {
  let got = flagged.get(models);
  if (got === undefined) flagged.set(models, (got = models.some(m => m[4] === 1)));
  return got;
}

/**
 * The listed models matching a search, most downloaded first: every word in the repo's owner/name ("all": every model),
 * any one of the ticked terms (abliterated, uncensored), only mixtures of experts when `moe` is ticked, and the size in
 * billions when the name gives one (a name that does not say is kept; its size is checked when its sizes are read). With
 * `vision`, only the models flagged as taking pictures: the caller asks for it only when the list carries the flag (hasVisionFlags).
 */
export function pick(models: ListedModel[], s: { q: string; terms?: string[]; moe?: boolean; minB?: number | null; maxB?: number | null; vision?: boolean }): ListedModel[] {
  const words = /^all$/i.test(s.q.trim()) ? [] : s.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8).map(wordStart);
  const terms = (s.terms ?? []).map(t => wordStart(t.toLowerCase()));
  const minB = Number(s.minB) > 0 ? Number(s.minB) : null;
  const maxB = Number(s.maxB) > 0 ? Number(s.maxB) : null;
  return models.filter(([repo, , , params, vision]) => {
    if (s.vision && vision !== 1) return false;
    const name = repo.toLowerCase();
    if (!words.every(w => w.test(name))) return false;
    if (terms.length && !terms.some(t => t.test(name))) return false;
    if (s.moe && !isMoe(name)) return false;
    return params == null || ((!minB || params >= minB * 0.95e9) && (!maxB || params <= maxB * 1.05e9));
  });
}

export interface ScanState { read: number; kept: number; startedAt: string }

const usable = (f: unknown): HfListFile | null => {
  const l = f as HfListFile | null;
  return l && Array.isArray(l.models) && typeof l.scannedAt === 'string' ? l : null;
};

export class HfList {
  private file: string;
  private shipped: string | null;
  private list: HfListFile | null | undefined;
  private job: (ScanState & { ac: AbortController }) | null = null;
  private error = '';

  /** `file`: this PC's own scan; `shipped`: the gzipped copy that comes with TOMLIN, read until there is one. */
  constructor(file: string, shipped: string | null = null) {
    this.file = file;
    this.shipped = shipped;
  }

  /** This PC's own scan; else the copy shipped with TOMLIN; else null. */
  async get(): Promise<HfListFile | null> {
    if (this.list === undefined) {
      // A file that is missing, cut short or not a list counts as none.
      this.list = await readFile(this.file, 'utf8').then(t => usable(JSON.parse(t))).catch(() => null);
      if (!this.list && this.shipped) this.list = await readFile(this.shipped).then(z => usable(JSON.parse(gunzipSync(z).toString('utf8')))).catch(() => null);
    }
    return this.list;
  }

  async status(): Promise<{ scannedAt: string | null; count: number; scanning: ScanState | null; error: string }> {
    const l = await this.get();
    const j = this.job;
    return { scannedAt: l?.scannedAt ?? null, count: l?.models.length ?? 0, scanning: j ? { read: j.read, kept: j.kept, startedAt: j.startedAt } : null, error: this.error };
  }

  /** Reads Hugging Face's whole list again in the background; the list from before stays until the new one is saved. */
  scan(fetchPage: typeof fetch = fetch): void {
    if (this.job) return;
    const job = { read: 0, kept: 0, startedAt: new Date().toISOString(), ac: new AbortController() };
    this.job = job;
    this.error = '';
    void (async () => {
      try {
        const seen = new Map<string, ListedModel>();
        let url: string | null = FIRST;
        for (let page = 0; url && page < 500; page++) {
          const r = await fetchPage(url, { signal: AbortSignal.any([job.ac.signal, AbortSignal.timeout(60_000)]) });
          if (!r.ok) throw new Error(`Hugging Face answered ${r.status} on page ${page + 1}`);
          const list = (await r.json()) as { downloads?: number }[];
          if (!Array.isArray(list) || !list.length) break;
          job.read += list.length;
          // Downloads change while the list is read, so a model can come twice: the first (higher) one stays.
          for (const m of listed(list)) if (!seen.has(m[0])) seen.set(m[0], m);
          job.kept = seen.size;
          if ((Number(list.at(-1)?.downloads) || 0) < FLOOR) break;
          url = nextPage(r.headers.get('link'));
          if (url && page + 1 >= ARCH_PAGES) url = withoutGguf(url);
        }
        // The newest repos (NEW_DAYS back, 30 pages at most): a new release liked by many but with its downloads not
        // counted yet is kept (NEW_LIKES), so it can be found the day it comes out.
        const since = Date.now() - NEW_DAYS * 86_400_000;
        url = NEWEST;
        for (let page = 0; url && page < 30; page++) {
          const r = await fetchPage(url, { signal: AbortSignal.any([job.ac.signal, AbortSignal.timeout(60_000)]) });
          if (!r.ok) break;
          const list = (await r.json()) as { createdAt?: string }[];
          if (!Array.isArray(list) || !list.length) break;
          job.read += list.length;
          // A model the first pass kept without its kind (past ARCH_PAGES) gets the kind this pass read.
          for (const m of listed(list, FLOOR, NEW_LIKES)) {
            const had = seen.get(m[0]);
            if (!had) seen.set(m[0], m);
            else if (m[5] && !had[5]) seen.set(m[0], [had[0], had[1], had[2], had[3], had[4] ?? 0, m[5]]);
          }
          job.kept = seen.size;
          if (!(Date.parse(String(list.at(-1)?.createdAt ?? '')) >= since)) break;
          url = nextPage(r.headers.get('link'));
          if (url && page + 1 >= ARCH_PAGES) url = withoutGguf(url);
        }
        const file: HfListFile = { scannedAt: new Date().toISOString(), floor: FLOOR, models: [...seen.values()].sort((a, b) => b[1] - a[1]) };
        await writeAtomic(this.file, JSON.stringify(file));
        this.list = file;
      } catch (e) {
        this.error = job.ac.signal.aborted
          ? 'Scan stopped. The list from before is kept.'
          : `The scan stopped: ${(e as Error).name === 'TimeoutError' ? 'Hugging Face took too long to answer' : (e as Error).message}. The list from before is kept; check the internet connection and scan again in a few minutes.`;
      } finally {
        this.job = null;
      }
    })();
  }

  stop(): void {
    this.job?.ac.abort();
  }
}
