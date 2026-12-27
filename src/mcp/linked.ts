// MCP servers on a linked PC (future work AB2, phase 4): the two doors and what travels over the link. The PC that
// runs the server (Blender on the Z820, say) offers only the servers its owner set to "Offer to linked PCs", and only
// their ticked tools; the asking PC's chat calls them through its own kit, with its own cards. Its keys stay where the
// server runs: only tool names, schemas, arguments and results cross. Both doors are a host's (never a guest's or a
// peer's: src/guestpass.ts HOST_ONLY_DOORS).

import { MAX_PICTURE_BYTES, MAX_TOOLS, McpError, readResult, type McpCallResult, type McpPart } from './client.ts';
import type { McpToolSeen } from './servers.ts';
import { MAX_RESULT_CHARS } from '../jobrun/tooltalk.ts';

export const MCP_LIST_DOOR = '/worker/mcp-list';
export const MCP_CALL_DOOR = '/worker/mcp-call';
/**
 * The McpError code for a call the PC that runs the server refused because it needs a card there and was not shown on
 * one here (its owner un-ticked "runs without a card" since this PC read the list): the call door's 409.
 */
export const NEEDS_CARD = 409;
/**
 * The McpError code for a call whose server could not be started on the PC that runs it (src/mcp/pool.ts): the asking
 * PC's answer counts these as it counts its own failed starts, and after two it does not ask again (src/mcp/kit.ts).
 */
export const START_FAILED = 503;

/** The call door's body for a call that failed there: marked when the server could not be started. */
export function wireFault(serverName: string, e: unknown): { error: string; startFailed?: true } {
  const why = e instanceof McpError ? e.message : (e as Error)?.message ?? String(e);
  return { error: `${serverName} here: ${why.slice(0, 800)}`, ...(e instanceof McpError && e.code === START_FAILED ? { startFailed: true as const } : {}) };
}

/** The McpError code for a fault the call door sent: NEEDS_CARD, START_FAILED, or 0 (a PC from before sends no mark). */
export const wireFaultCode = (data: unknown, status: number): number => (status === 409 ? NEEDS_CARD : data && typeof data === 'object' && (data as { startFailed?: unknown }).startFailed === true ? START_FAILED : 0);

/** A server as a linked PC offers it. */
export interface WireServer {
  id: string;
  name: string;
  tools: McpToolSeen[];
}

/** One of those servers as the asking PC keeps it: `ref` is "<pc id>/<server id>", as a staff member's list holds it. */
export interface LinkedServer extends WireServer {
  ref: string;
  pc: string;
  pcName: string;
}

export const linkedRef = (pc: string, id: string): string => `${pc}/${id}`;

/**
 * Each linked server with its PC said as every list says it (`labels`: src/brains.ts pcLabels, the name given on the PC's
 * card first), for the model's tool lines (src/mcp/kit.ts) and Edit staff: not the name that PC gave itself (UI walk
 * round 2). `pcName` is kept when the PC has no label (no longer linked).
 */
export const labelLinked = (servers: LinkedServer[], labels: Record<string, string>): LinkedServer[] => servers.map(s => ({ ...s, pcName: labels[s.pc] ?? s.pcName }));

/** The page's row of a linked server (/api/mcp/linked): with its PC's id, so the page names that PC as Home does. */
export const linkedRow = (s: LinkedServer) => ({ ref: s.ref, name: s.name, pc: s.pc, pcName: s.pcName, tools: s.tools.map(t => ({ name: t.name, readOnly: t.readOnly, destructive: t.destructive })) });
export { isServerRef } from './servers.ts';

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
/** The length of `v` as JSON, or Infinity when it cannot be written (nested too deep). */
const jsonSize = (v: unknown): number => {
  try {
    return JSON.stringify(v).length;
  } catch {
    return Infinity;
  }
};

/** The servers a linked PC said it offers, checked (it is another PC's word: names, sizes and counts capped). */
export function readWireServers(v: unknown): WireServer[] {
  const list = v && typeof v === 'object' && Array.isArray((v as { servers?: unknown }).servers) ? (v as { servers: unknown[] }).servers : [];
  const out: WireServer[] = [];
  for (const item of list.slice(0, 24)) {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof s.id !== 'string' || !/^mcp_[a-f0-9]{6,32}$/.test(s.id) || out.some(x => x.id === s.id)) continue;
    const name = str(s.name, 40).trim();
    if (!name) continue;
    const tools: McpToolSeen[] = [];
    for (const t of Array.isArray(s.tools) ? (s.tools as unknown[]).slice(0, MAX_TOOLS) : []) {
      const x = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
      const tn = str(x.name, 128).trim();
      if (!tn || tools.some(y => y.name === tn)) continue;
      const schema = x.inputSchema && typeof x.inputSchema === 'object' && !Array.isArray(x.inputSchema) && jsonSize(x.inputSchema) <= 20_000 ? x.inputSchema as Record<string, unknown> : { type: 'object' };
      // `changes` as that PC sends it (false only when it is marked so, or its owner let it run without a card); an older
      // PC that sends none: it can change things unless read only. Whether it runs code is judged here again (src/mcp/kit.ts).
      const readOnly = x.readOnly === true;
      tools.push({ name: tn, title: str(x.title, 200), description: str(x.description, 2000), readOnly, destructive: x.destructive === true, changes: !readOnly && x.changes !== false, openWorld: x.openWorld === true, ...(x.local === true && readOnly ? { local: true } : {}), inputSchema: schema });
    }
    out.push({ id: s.id, name, tools });
  }
  return out;
}

/** A result made ready for the link: pictures as base64. */
export function wireResult(r: McpCallResult): Record<string, unknown> {
  return {
    parts: r.parts.map(p => (p.kind === 'picture' ? { kind: 'picture', mimeType: p.mimeType, data: p.data.toString('base64') } : p)),
    isError: r.isError,
    cut: r.cut,
  };
}

/** A result that came over the link, checked as a server's own would be (text and picture caps here too). */
export function readWireResult(v: unknown): McpCallResult {
  const r = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const content: unknown[] = [];
  const notes: McpPart[] = [];
  for (const item of Array.isArray(r.parts) ? (r.parts as unknown[]).slice(0, 200) : []) {
    const p = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (p.kind === 'text' && typeof p.text === 'string') content.push({ type: 'text', text: p.text });
    else if (p.kind === 'picture' && typeof p.data === 'string' && p.data.length <= Math.ceil(MAX_PICTURE_BYTES * 4 / 3) + 8) content.push({ type: 'image', data: p.data, mimeType: p.mimeType });
    else if (p.kind === 'left-out' && typeof p.note === 'string') notes.push({ kind: 'left-out', note: p.note.slice(0, 200) });
  }
  const got = readResult({ content, isError: r.isError === true }, MAX_RESULT_CHARS);
  return { parts: [...got.parts, ...notes], isError: got.isError, cut: got.cut || r.cut === true };
}
