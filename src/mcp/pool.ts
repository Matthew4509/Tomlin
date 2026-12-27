// The servers this PC runs for its linked PCs (src/jobrun/doors/mcp.ts): there is no answer here to end them, so each
// is kept running between calls and stopped after IDLE_MS with none, or at once when its setup changes, it is turned
// off or no longer offered. One start at a time per server.

import { McpClient, McpError, type McpCallResult, type McpServerSpec } from './client.ts';
import { START_FAILED } from './linked.ts';
import { sameTool, seenOf, specOf, type McpServerSaved, type McpToolSeen } from './servers.ts';

export const IDLE_MS = 2 * 60_000;

interface Held {
  spec: string;
  client: Promise<McpClient>;
  /** Its own tool list as it started, held against the last Test. */
  tools: McpToolSeen[];
  timer: NodeJS.Timeout | null;
  busy: number;
}

/**
 * `p`, or "Stopped." as soon as `signal` aborts: a Stop is not held up by a server still starting (the start goes on
 * for any other call waiting on it, and the server is stopped when idle as usual).
 */
export function untilStopped<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new McpError('Stopped.'));
  return new Promise<T>((ok, no) => {
    const off = () => no(new McpError('Stopped.'));
    signal.addEventListener('abort', off, { once: true });
    p.finally(() => signal.removeEventListener('abort', off)).then(ok, no);
  });
}

export class McpPool {
  private readonly held = new Map<string, Held>();
  private readonly start: (spec: McpServerSpec) => Promise<McpClient>;
  private readonly idleMs: number;

  constructor(o: { start?: (spec: McpServerSpec) => Promise<McpClient>; idleMs?: number } = {}) {
    this.start = o.start ?? (spec => McpClient.start(spec));
    this.idleMs = o.idleMs ?? IDLE_MS;
  }

  /** How many servers are held running (for the tests). */
  get size(): number {
    return this.held.size;
  }

  private stop(id: string): void {
    const h = this.held.get(id);
    if (!h) return;
    this.held.delete(id);
    if (h.timer) clearTimeout(h.timer);
    void h.client.then(c => c.close(), () => undefined);
  }

  private idle(id: string, h: Held): void {
    if (h.timer) clearTimeout(h.timer);
    h.timer = h.busy ? null : setTimeout(() => { if (this.held.get(id) === h) this.stop(id); }, this.idleMs);
    h.timer?.unref();
  }

  /** Calls `tool` on server `s`, starting it if it is not running (or was set up differently). */
  async call(s: McpServerSaved, tool: string, args: Record<string, unknown>, signal: AbortSignal, again = true): Promise<McpCallResult> {
    const spec = JSON.stringify(specOf(s));
    let h = this.held.get(s.id);
    if (h && h.spec !== spec) { this.stop(s.id); h = undefined; }
    if (!h) {
      const made: Held = { spec, client: Promise.resolve(null as unknown as McpClient), tools: [], timer: null, busy: 0 };
      const client = this.start(specOf(s)).then(async c => {
        try {
          made.tools = seenOf(await c.tools());
        } catch (e) {
          // Started but could not list its tools: stopped, not left running.
          await c.close();
          throw e;
        }
        return c;
      });
      made.client = client;
      this.held.set(s.id, made);
      client.then(c => {
        // Gone by itself (it stopped or crashed): the next call starts it afresh.
        if (!c.running && this.held.get(s.id) === made) this.stop(s.id);
      }, () => { if (this.held.get(s.id) === made) this.held.delete(s.id); });
      h = made;
    }
    h.busy++;
    if (h.timer) { clearTimeout(h.timer); h.timer = null; }
    try {
      // A start that failed (not Stop) is marked so, for the asking PC's two tries in an answer (src/mcp/kit.ts).
      const c = await untilStopped(h.client, signal).catch((e: unknown) => {
        throw signal.aborted ? e : new McpError(e instanceof Error ? e.message : String(e), START_FAILED);
      });
      if (!c.running) {
        this.stop(s.id);
        // Started again once; one that stops as soon as it starts is said to, not started over and over.
        if (!again) throw new McpError(`${s.name} stopped as soon as it started.`);
        return await this.call(s, tool, args, signal, false);
      }
      const saved = s.tools.find(t => t.name === tool);
      // Its list as it is now: the client keeps it until the server says it changed, then it is read again here, so a
      // server kept running between calls is held against its Test after a change too, not only as it started (T16).
      if (saved) h.tools = seenOf(await c.tools({ signal }));
      const now = h.tools.find(t => t.name === tool);
      if (saved && (!now || !sameTool(saved, now))) throw new McpError(`${tool} is not what it was when it was tested here (its description, arguments or hints changed, or it is gone). Nothing was run. Its owner can Test it again in Settings, MCP servers.`);
      return await c.call(tool, args, { signal });
    } finally {
      h.busy--;
      if (this.held.get(s.id) === h) this.idle(s.id, h);
    }
  }

  /** Stops those no longer in `keep` (removed, off or not offered), and every one when `keep` is empty. */
  keepOnly(keep: McpServerSaved[]): void {
    for (const id of [...this.held.keys()]) {
      const s = keep.find(x => x.id === id);
      if (!s || this.held.get(id)!.spec !== JSON.stringify(specOf(s))) this.stop(id);
    }
  }

  closeAll(): void {
    for (const id of [...this.held.keys()]) this.stop(id);
  }
}
