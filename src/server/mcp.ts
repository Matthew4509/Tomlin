// Settings, MCP servers (future work AB2, phase 2): add, change, remove and Test the MCP servers a chat's model may
// later use (phase 3), and tick which of their tools it is offered. Adding, changing or removing one needs the app lock
// PIN when there is a lock: it decides what program starts on this PC. Test, On/Off and tool ticks do not (they start
// only what was already allowed). An app's key cannot reach any of it, and none of it is offered over a link.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { updateData, readData } from '../atomic.ts';
import { McpClient, McpError, START_TIMEOUT_MS } from '../mcp/client.ts';
import { MAX_SERVERS, MCP_FILE, blenderOf, cleanFile, cleanServer, emptyFile, offeredServers, publicServer, runsCode, sameTool, seenOf, specOf, type McpFile, type McpServerSaved } from '../mcp/servers.ts';
import { log } from '../log.ts';
import { HOME, type Routes, json } from './core.ts';
import { appLockOn, appPinCheck } from './locks.ts';
import type { IncomingMessage } from 'node:http';
import type { McpCallResult } from '../mcp/client.ts';
import { MCP_CALL_DOOR, MCP_LIST_DOOR, labelLinked, linkedRef, linkedRow, readWireResult, readWireServers, wireFaultCode, type LinkedServer } from '../mcp/linked.ts';
import { pcLabels } from '../brains.ts';
import type { Remote } from '../store.ts';
import { store } from './core.ts';

const file = () => join(HOME.data, MCP_FILE);

/** An app's key on the call (as src/server/apps.ts carriesAppKey; not imported from there: chat.ts loads this file first). */
const carriesAppKey = (req: IncomingMessage): boolean => /^Bearer\s+tml_/i.test(String(req.headers.authorization ?? ''));

/** The servers as saved (an unreadable file is set aside and none come back). */
export async function mcpServers(): Promise<McpServerSaved[]> {
  return cleanFile(await readData<McpFile>(file(), emptyFile())).servers;
}

const change = (fn: (servers: McpServerSaved[]) => McpServerSaved[] | undefined) =>
  updateData<McpFile>(file(), emptyFile(), now => {
    const next = fn(cleanFile(now).servers);
    return next ? { servers: next } : undefined;
  });

const view = async () => ({ servers: (await mcpServers()).map(publicServer), lockOn: appLockOn() });

/** The PIN, when there is an app lock; null when it may go ahead. */
async function pinRefusal(v: unknown, forWhat: string): Promise<{ status: number; error: string; needPin?: true } | null> {
  if (!appLockOn()) return null;
  const ok = await appPinCheck(v, forWhat);
  if ('ok' in ok) return null;
  return { ...ok, ...(ok.status === 403 || ok.status === 429 ? { needPin: true as const } : {}) };
}

// ---- Servers on linked PCs (src/mcp/linked.ts) ----

/** How long a linked PC's list is kept, and how long it is waited for (a chat does not wait on a slow PC). */
export const LINKED_KEEP_MS = 60_000;
export const LINKED_WAIT_MS = 5000;
const linkedCache = new Map<string, { at: number; servers: LinkedServer[]; error: string }>();

/** A linked PC's wire (loaded when first used: src/jobrun/copies.ts loads much of the app). */
const wireOf = async (r: Remote, o: { once?: boolean } = {}) => (await import('../jobrun/copies.ts')).wireFor(r, o);

/** The PCs this one is linked to as a host (a guest pass there may not use MCP), not kept for backups only. */
const hostLinks = async (): Promise<Remote[]> => (await store.settings()).remotes.filter(r => r.role !== 'guest' && !r.backupsOnly);

/** What each linked PC offers now (kept LINKED_KEEP_MS; `fresh` asks again). A PC that is off, older or slow offers none. */
export async function linkedServers(o: { fresh?: boolean } = {}): Promise<{ servers: LinkedServer[]; pcs: { id: string; name: string; error: string; count: number }[] }> {
  const remotes = await hostLinks();
  const got = await Promise.all(remotes.map(async r => {
    const kept = linkedCache.get(r.id);
    if (kept && !o.fresh && Date.now() - kept.at < LINKED_KEEP_MS) return { r, ...kept };
    let servers: LinkedServer[] = [];
    let error = '';
    try {
      const wire = await wireOf(r);
      const v = await Promise.race([wire.ask(MCP_LIST_DOOR, {}), new Promise<never>((_, no) => setTimeout(() => no(new Error(`no answer in ${LINKED_WAIT_MS / 1000} s`)), LINKED_WAIT_MS).unref())]);
      servers = readWireServers(v).map(w => ({ ...w, ref: linkedRef(r.id, w.id), pc: r.id, pcName: r.name }));
    } catch (e) {
      const st = (e as { status?: number }).status;
      // An older TOMLIN there has no such door: it simply offers none.
      error = st === 404 ? '' : String((e as { said?: string }).said || (e as Error).message).slice(0, 300);
    }
    const kept2 = { at: Date.now(), servers, error };
    linkedCache.set(r.id, kept2);
    return { r, ...kept2 };
  }));
  // Each PC said as every list says it, read now (a name given on its card since the list was kept counts at once).
  return { servers: labelLinked(got.flatMap(g => g.servers), pcLabels(remotes)), pcs: got.map(g => ({ id: g.r.id, name: g.r.name, error: g.error, count: g.servers.length })) };
}

/**
 * Calls a tool of a server on a linked PC: run there, its result checked here. Throws McpError with that PC's words.
 * `carded`: the person allowed this call on its own card here; that PC refuses one that needs a card and was not
 * (NEEDS_CARD), and its list is read again.
 */
export async function linkedCall(server: LinkedServer, tool: string, args: Record<string, unknown>, signal: AbortSignal, carded = false): Promise<McpCallResult> {
  const r = (await hostLinks()).find(x => x.id === server.pc);
  if (!r) throw new McpError(`"${server.pcName}" is no longer linked.`);
  // Sent once (a call whose answer was lost may have run there), and Stop ends the request itself (src/carry.ts
  // transferStop, which the wire's fetch follows), so that PC stops the call too.
  const wire = await wireOf(r, { once: true });
  if (signal.aborted) throw new McpError('Stopped.');
  const { transferStop } = await import('../carry.ts');
  try {
    return readWireResult(await transferStop.run(signal, () => wire.ask(MCP_CALL_DOOR, { server: server.id, tool, args, carded })));
  } catch (e) {
    if (signal.aborted) throw new McpError('Stopped.');
    if (e instanceof McpError) throw e;
    const status = (e as { status?: number }).status;
    // Not offered there any more, or it needs a card now: its list is read again next time.
    if (status === 404 || status === 409) linkedCache.delete(server.pc);
    // NEEDS_CARD, or START_FAILED (the server could not be started there: counted for this answer's two tries).
    throw new McpError(String((e as { said?: string }).said || (e as Error).message).slice(0, 800), wireFaultCode((e as { data?: unknown }).data, status ?? 0));
  }
}

/**
 * TOMLIN's own folder for the pictures MCP tools sent, one folder a chat. Kept, as the person's files are: nothing
 * clears it on its own, not after a time and not when its chat is deleted (Q6: the work stays). The person empties it
 * from the folder Settings opens.
 */
const picturesDir = () => join(HOME.data, 'mcp-pictures');

/** Tests running now, by server id: one at a time each. */
const testing = new Set<string>();

/** Starts the server, reads its tools and stops it. What it found is kept (the tools only when it worked). */
export async function testServer(id: string, startTimeoutMs = START_TIMEOUT_MS): Promise<{ status: number; body: Record<string, unknown> }> {
  const s = (await mcpServers()).find(x => x.id === id);
  if (!s) return { status: 404, body: { error: 'That server is not there (removed in another window?).' } };
  if (testing.has(id)) return { status: 409, body: { error: 'A test of this server is running already.' } };
  testing.add(id);
  const t0 = Date.now();
  let client: McpClient | null = null;
  let tested: McpServerSaved['tested'];
  let tools: McpServerSaved['tools'] | null = null;
  try {
    client = await McpClient.start(specOf(s), { startTimeoutMs });
    tools = seenOf(await client.tools());
    tested = { at: Date.now(), ok: true, server: client.info.name, version: client.info.version, protocol: client.info.protocolVersion, seconds: Math.round((Date.now() - t0) / 100) / 10 };
    // Which Blender it reached, when it says (mcp-for-blender), for the model's Blender line (src/mcp/kit.ts blenderLine).
    const blender = blenderOf(client.stderr);
    if (blender) tested.blender = blender;
    log.info('mcp', `Test of ${s.name}: ${tools.length} tools, MCP ${client.info.protocolVersion}, ${tested.seconds} s`);
  } catch (e) {
    const why = e instanceof McpError ? e.message : `It failed: ${(e as Error).message}`;
    tested = { at: Date.now(), ok: false, error: why.slice(0, 1500), seconds: Math.round((Date.now() - t0) / 100) / 10 };
    log.warn('mcp', `Test of ${s.name} failed: ${why}`);
  } finally {
    await client?.close().catch(() => {});
    testing.delete(id);
  }
  await change(list => {
    const at = list.findIndex(x => x.id === id);
    if (at < 0) return undefined;
    // Changed while it ran: what it found is about the old setup, so it is not kept.
    if (JSON.stringify(specOf(list[at])) !== JSON.stringify(specOf(s))) return undefined;
    // A tool that is not what it was: a tick to run it without a card no longer holds.
    const noCard = tools ? Object.fromEntries(Object.entries(list[at].noCard).filter(([name]) => {
      const was = list[at].tools.find(t => t.name === name);
      const now = tools!.find(t => t.name === name);
      return !!was && !!now && sameTool(was, now) && !runsCode(now);
    })) : list[at].noCard;
    list[at] = { ...list[at], tested, noCard, ...(tools ? { tools } : {}) };
    return list;
  });
  return { status: 200, body: { ...(await view()), tested } };
}

/** A copy running for a linked PC whose server is no longer offered as it was (removed, Off, changed) stops now. */
async function stopUnoffered(): Promise<void> {
  const still = offeredServers(await mcpServers());
  await import('../jobrun/doors/mcp.ts').then(m => m.linkedPool.keepOnly(still)).catch(() => undefined);
}

export const mcpGet: Routes = {
  '/api/mcp': async ({ req, res }) => {
    if (carriesAppKey(req)) return json(res, 403, { error: 'MCP servers are set only in TOMLIN, Settings, MCP servers.' });
    return json(res, 200, await view());
  },
  // What the linked PCs offer (asked afresh: the page shows it under This PC's own).
  '/api/mcp/linked': async ({ req, res }) => {
    if (carriesAppKey(req)) return json(res, 403, { error: 'MCP servers are set only in TOMLIN, Settings, MCP servers.' });
    const l = await linkedServers({ fresh: true });
    return json(res, 200, { servers: l.servers.map(linkedRow), pcs: l.pcs });
  },
};

export const mcpPost: Routes = {
  '/api/mcp': async ({ req, res, b }) => {
    if (carriesAppKey(req)) return json(res, 403, { error: 'MCP servers are set only in TOMLIN, Settings, MCP servers.' });
    const id = typeof b.id === 'string' ? b.id : '';
    if (b.action === 'save') {
      const refused = await pinRefusal(b.appPin, id ? 'to change an MCP server (it decides what program starts on this PC)' : 'to add an MCP server (it starts a program on this PC)');
      if (refused) return json(res, refused.status, refused);
      let error = '';
      let notThere = false;
      await change(list => {
        const old = id ? list.find(x => x.id === id) ?? null : null;
        if (id && !old) { notThere = true; return undefined; }
        if (!old && list.length >= MAX_SERVERS) { error = `At most ${MAX_SERVERS} servers.`; return undefined; }
        const c = cleanServer(b.server, old);
        if ('error' in c) { error = c.error; return undefined; }
        if (list.some(x => x.id !== c.id && x.name.toLowerCase() === c.name.toLowerCase())) { error = `There is a server called ${c.name} already.`; return undefined; }
        return old ? list.map(x => (x.id === c.id ? c : x)) : [...list, c];
      });
      if (notThere) return json(res, 404, { error: 'That server is not there (removed in another window?).' });
      if (error) return json(res, 400, { error });
      await stopUnoffered();
      return json(res, 200, await view());
    }
    if (b.action === 'remove') {
      const refused = await pinRefusal(b.appPin, 'to remove an MCP server');
      if (refused) return json(res, refused.status, refused);
      await change(list => (list.some(x => x.id === id) ? list.filter(x => x.id !== id) : undefined));
      await stopUnoffered();
      return json(res, 200, await view());
    }
    if (b.action === 'on') {
      await change(list => (list.some(x => x.id === id) ? list.map(x => (x.id === id ? { ...x, on: b.on === true } : x)) : undefined));
      await stopUnoffered();
      return json(res, 200, await view());
    }
    if (b.action === 'linked') {
      // Offering a server lets the linked PCs' chats start its program here: the PIN, as for adding one.
      if (b.on === true) {
        const refused = await pinRefusal(b.appPin, 'to offer an MCP server to your linked PCs (their chats could then start its program on this PC)');
        if (refused) return json(res, refused.status, refused);
      }
      await change(list => (list.some(x => x.id === id) ? list.map(x => (x.id === id ? { ...x, linked: b.on === true } : x)) : undefined));
      // No longer offered: a copy running for a linked PC stops now, not at its idle time.
      if (b.on !== true) await stopUnoffered();
      return json(res, 200, await view());
    }
    if (b.action === 'nocard') {
      // A tool that changes things, let run without a card at Allowed: never one that runs code, and the PIN to tick it.
      const tool = typeof b.tool === 'string' ? b.tool : '';
      const s = (await mcpServers()).find(x => x.id === id);
      const t = s?.tools.find(x => x.name === tool);
      if (!s || !t) return json(res, 404, { error: 'That tool is not there (Test the server again?).' });
      if (b.on === true) {
        if (runsCode(t)) return json(res, 400, { error: `${tool} runs code, so it is asked on a card every time, whatever is ticked.` });
        const refused = await pinRefusal(b.appPin, 'to let a tool run without a card');
        if (refused) return json(res, refused.status, refused);
      }
      // A copy running for a linked PC needs no restart: the door reads the ticks afresh at each list and call.
      await change(list => list.map(x => (x.id === id ? { ...x, noCard: Object.fromEntries(Object.entries({ ...x.noCard, [tool]: b.on === true }).filter(([, v]) => v)) } : x)));
      return json(res, 200, await view());
    }
    if (b.action === 'tool') {
      const tool = typeof b.tool === 'string' ? b.tool : '';
      await change(list => {
        const s = list.find(x => x.id === id);
        if (!s || !s.tools.some(t => t.name === tool)) return undefined;
        return list.map(x => (x.id === id ? { ...x, shown: { ...x.shown, [tool]: b.shown === true } } : x));
      });
      return json(res, 200, await view());
    }
    if (b.action === 'test') {
      const r = await testServer(id);
      return json(res, r.status, r.body);
    }
    if (b.action === 'pictures') {
      // TOMLIN's own folder for the pictures MCP tools sent (one folder a chat, by its id) in File Explorer. No path is
      // taken from the page.
      const dir = picturesDir();
      if (!(await stat(dir).then(st => st.isDirectory(), () => false))) return json(res, 404, { error: 'No MCP tool has sent a picture that TOMLIN kept yet.' });
      const { folderOpener } = await import('./places.ts');
      if (!(await folderOpener.open(dir))) return json(res, 500, { error: `File Explorer could not be opened. The folder is ${dir}.` });
      return json(res, 200, { ok: true, dir });
    }
    return json(res, 400, { error: 'Unknown action.' });
  },
};
