// The MCP doors (src/mcp/linked.ts): a linked PC lists the MCP servers this PC offers it, and calls their ticked tools,
// which run here. Only the servers this PC's owner set to "Offer to linked PCs" (Settings, MCP servers). The asking
// PC's chat puts every call that can change things or runs code on a card there (and this PC refuses one that, by its
// own ticks now, needed a card and was not shown on one); this PC keeps a line in its log for each call. A host's
// doors: a guest never gets here (doorRefusal allows only GUEST_DOORS; both are in HOST_ONLY_DOORS), nor a peer
// (src/peerlink.ts PEER_DOORS names neither); refused here again.
import { CALL_CEILING_MS } from '../../mcp/client.ts';
import { wireFault, wireResult } from '../../mcp/linked.ts';
import { McpPool } from '../../mcp/pool.ts';
import { isShown, offeredServers, readServersAt, runsCode } from '../../mcp/servers.ts';
import { MAX_ARGS_CHARS } from '../tooltalk.ts';
import { log } from '../../log.ts';
import { hostLog } from '../../pclog.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';

/** The servers run for linked PCs, kept between their calls. */
export const linkedPool = new McpPool();

const offered = async () => offeredServers(await readServersAt(d.store.dir));

export const mcpList: Door = async (c, n) => {
  if (c.guest) return n.workerJson(c.res, 403, { error: 'a guest pass does not allow that.', guest: 'refused' });
  const list = await offered();
  linkedPool.keepOnly(list);
  // A tool its owner let run without a card here goes as not changing things; the asking PC still cards one that runs code.
  return n.workerJson(c.res, 200, { servers: list.map(s => ({ id: s.id, name: s.name, tools: s.tools.filter(t => isShown(s, t.name)).map(t => ({ ...t, changes: t.changes && (s.noCard[t.name] !== true || runsCode(t)) })) })) });
};

export const mcpCall: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  if (guest) return n.workerJson(res, 403, { error: 'a guest pass does not allow that.', guest: 'refused' });
  const list = await offered();
  linkedPool.keepOnly(list);
  const s = list.find(x => x.id === body.server);
  if (!s) return n.workerJson(res, 404, { error: 'that MCP server is not offered here (any more): its owner can offer it in Settings, MCP servers.' });
  const tool = typeof body.tool === 'string' ? body.tool : '';
  if (!s.tools.some(t => t.name === tool) || !isShown(s, tool)) return n.workerJson(res, 404, { error: `${s.name} does not offer a tool called ${tool.slice(0, 80)} here.` });
  const args = body.args && typeof body.args === 'object' && !Array.isArray(body.args) ? body.args as Record<string, unknown> : null;
  if (!args || JSON.stringify(args).length > MAX_ARGS_CHARS) return n.workerJson(res, 400, { error: 'the arguments must be one JSON object of at most 20,000 letters.' });
  // A call that needs a card by this PC's ticks now (it runs code, or it can change things and was not let run without
  // one: src/mcp/kit.ts strongTool) and was not allowed on its own card there: refused, so an un-ticked "runs without a
  // card" holds at once, not when the asking PC next reads the list. That PC then cards it (NEEDS_CARD).
  const t = s.tools.find(x => x.name === tool)!;
  if ((runsCode(t) || (t.changes && s.noCard[tool] !== true)) && body.carded !== true) {
    return n.workerJson(res, 409, { error: `${tool} on ${s.name} now asks on a card for each call (its owner changed that here), so it was not run. Call it again: it will be asked on a card.` });
  }
  // The asking PC gave up waiting (its Stop, or the link dropped): the call is cancelled here too. The reply's close,
  // as the compute and work doors do: the request's own close has come and gone once its body was read.
  const stop = new AbortController();
  res.once('close', () => { if (!res.writableEnded) stop.abort(); });
  // The client holds each call to its own limits (CALL_TIMEOUT_MS, longer while it reports progress, up to CALL_CEILING_MS).
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(CALL_CEILING_MS + 10_000)]);
  log.info('mcp', `${hostLog(who)} used ${tool} on ${s.name}`);
  try {
    const r = await linkedPool.call(s, tool, args, signal);
    return n.workerJson(res, 200, wireResult(r));
  } catch (e) {
    // A server that could not be started is marked so: the asking PC tries it twice in an answer, then no more.
    return n.workerJson(res, 502, wireFault(s.name, e));
  }
};
