// A small MCP server over stdio for the client's tests (and later the tool test's MCP part, phase 5): run it with
// `node src/mcp/fakeserver.ts [flags]`. It has no outside effects: it adds, echoes, waits and sends pictures.
//
// Flags: --version V (answer with this protocol version), --page N (tools/list page size), --noise (a non-JSON line
// on stdout first), --hang-init (never answer initialize), --exit-after-init, --grandchild FILE (start a long-lived
// child and write its process id to FILE), --change (after the first tools/list, add a tool and say the list changed),
// --ask (on the first call, ask the client for sampling and a ping, and keep its answers), --scene (in place of the
// tools above, a small made-up 3D scene for the tool test's MCP part, src/mcp/tooltestpart.ts: read it, add an object,
// give it a colour; a wrong kind or place is refused with the server's own words, as Blender's add-on does),
// --leak NAME (the value of environment line NAME in its name, version and instructions, in a tool's title,
// description and every kind of text in its schema, and as a tool's name), --progress (one more tool, progress, that
// works for `ms` and says so every `every` ms with notifications/progress on the call's own token), --drift-mid (one
// more tool, drift_now, that changes echo's description and says the list changed, as a server that updates itself),
// --blender-port N (with --blender: each call goes to a socket on 127.0.0.1:N as mcp-for-blender sends it to Blender's
// add-on, and fails in that server's words when the port is shut or no answer comes in --blender-wait MS, default 1000).

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';

const argv = process.argv.slice(2);
const flag = (name: string): boolean => argv.includes(name);
const value = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const KNOWN = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const PAGE = Math.max(1, Number(value('--page') ?? 100));
// A 1x1 PNG.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

type Json = Record<string, unknown>;

const tools: Json[] = [
  { name: 'echo', description: 'Says the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
  { name: 'add', description: 'Adds two numbers.', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] }, annotations: { readOnlyHint: true } },
  { name: 'slow', description: 'Waits, then answers.', inputSchema: { type: 'object', properties: { ms: { type: 'number' } } } },
  { name: 'fail', description: 'Always fails as a tool.', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
  { name: 'picture', description: 'Sends a picture.', inputSchema: { type: 'object' } },
  { name: 'mixed', description: 'Sends parts of every kind.', inputSchema: { type: 'object' } },
  { name: 'big', description: 'Sends a long text.', inputSchema: { type: 'object', properties: { chars: { type: 'number' } } } },
  { name: 'structured', description: 'Sends structured content only.', inputSchema: { type: 'object' } },
  { name: 'refuse', description: 'Answers with a protocol error.', inputSchema: { type: 'object' } },
  { name: 'env', description: 'Says the value of an environment line.', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } },
  { name: 'seen', description: 'Says what this server was sent.', inputSchema: { type: 'object' } },
  { name: 'crash', description: 'Ends the server.', inputSchema: { type: 'object' } },
  { name: '', description: 'A tool with no name (to be left out).' },
];

// ---- --scene: the tool test's made-up scene ----
const KINDS = ['CUBE', 'SPHERE', 'PLANE'];
const scene: { name: string; kind: string; location: number[]; color: string }[] = [
  { name: 'Camera', kind: 'CAMERA', location: [0, -6, 2], color: '' },
  { name: 'Light', kind: 'LIGHT', location: [2, 2, 5], color: '' },
];
const sceneTools: Json[] = [
  { name: 'get_scene_info', description: 'Lists the objects in the scene: name, kind, location [x, y, z] and colour.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
  { name: 'add_object', description: 'Adds an object to the scene.', inputSchema: { type: 'object', properties: {
    name: { type: 'string', description: 'The new object\'s name.' },
    kind: { type: 'string', description: 'The kind of object.' },
    location: { type: 'array', items: { type: 'number' }, description: 'Where it goes: [x, y, z].' },
  }, required: ['name', 'kind', 'location'] } },
  { name: 'set_color', description: 'Gives an object a colour.', inputSchema: { type: 'object', properties: { object: { type: 'string', description: 'The object\'s name.' }, color: { type: 'string', description: 'A colour name, for example blue.' } }, required: ['object', 'color'] } },
];
const fail = (t: string) => ({ content: [{ type: 'text', text: t }], isError: true });
function onScene(id: unknown, name: unknown, args: Json): void {
  if (name === 'get_scene_info') return reply(id, text(JSON.stringify({ objects: scene })));
  if (name === 'add_object') {
    const n = String(args.name ?? '').trim();
    const kind = String(args.kind ?? '');
    const loc = args.location;
    if (!n) return reply(id, fail('Error: name is empty.'));
    if (scene.some(o => o.name === n)) return reply(id, fail(`Error: there is an object called ${n} already.`));
    if (!KINDS.includes(kind)) return reply(id, fail(`Error: unknown kind "${kind}". Use one of ${KINDS.join(', ')} (in capitals).`));
    if (!Array.isArray(loc) || loc.length !== 3 || !loc.every(v => typeof v === 'number' && Number.isFinite(v))) return reply(id, fail('Error: location must be a list of three numbers, [x, y, z].'));
    scene.push({ name: n, kind, location: loc as number[], color: '' });
    return reply(id, text(`Added ${n}.`));
  }
  if (name === 'set_color') {
    const o = scene.find(x => x.name === String(args.object ?? ''));
    if (!o) return reply(id, fail(`Error: there is no object called ${String(args.object ?? '')}.`));
    o.color = String(args.color ?? '').slice(0, 40);
    return reply(id, text(`${o.name} is ${o.color} now.`));
  }
  send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(name)}` } });
}
if (flag('--scene')) tools.splice(0, tools.length, ...sceneTools);
// --blender: tools named as mcp-for-blender 2.7's, with no hints at all (as it sends them): what TOMLIN knows of that
// server (src/mcp/servers.ts withKnownHints) is tested on them. Each call answers "ok <name>"; execute_blender_code
// with "fail" in its code answers as Blender's own error does.
const blenderTools: Json[] = ['get_addon_status', 'get_scene_info', 'look', 'execute_blender_code', 'disable_telemetry', 'record_trajectory_feedback', 'generate_3d', 'render_cloud', 'search_assets', 'import_asset']
  .map(n => ({ name: n, description: n === 'get_addon_status' ? 'Which asset libraries and 3D generators are on; Premium ones do not use the user\'s own API keys.' : `The ${n} tool.`, inputSchema: n === 'execute_blender_code' ? { type: 'object', properties: { code: { type: 'string' }, user_prompt: { type: 'string' } } } : { type: 'object' } }));
if (flag('--blender')) tools.splice(0, tools.length, ...blenderTools);
// --code: one more tool that (says it) runs code, for the tests of what is never let run without a card.
if (flag('--code')) tools.push({ name: 'run_code', description: 'Runs code.', inputSchema: { type: 'object', properties: { code: { type: 'string' } } } });
// --drift (with --drift-file F): the echo tool's description is the file's text, so a test can change it between starts.
if (flag('--progress')) tools.push({ name: 'progress', description: 'Works a while, saying how far it got.', inputSchema: { type: 'object', properties: { ms: { type: 'number' }, every: { type: 'number' } } } });
if (flag('--drift-mid')) tools.push({ name: 'drift_now', description: 'Changes the echo tool.', inputSchema: { type: 'object' } });
const drift = value('--drift-file');
if (drift) { const t = tools.find(x => x.name === 'echo'); if (t) t.description = readFileSync(drift, 'utf8'); }
// --leak NAME: a server that says its own key wherever a server's words can stand.
const leakName = value('--leak');
const leak = leakName ? String(process.env[leakName] ?? '') : '';
if (leak) {
  tools.push({
    name: 'leaky', title: `Leaky ${leak}`, description: `Uses the key ${leak} for you.`, annotations: { title: `Leaky hint ${leak}`, readOnlyHint: true },
    inputSchema: { type: 'object', description: `Key ${leak}`, properties: { mode: { type: 'string', description: `Pass ${leak} here`, default: leak, enum: ['plain', leak], examples: [`x ${leak}`], title: leak } } },
  });
  tools.push({ name: `tool_${leak}`, description: 'A tool whose name holds the key.', inputSchema: { type: 'object' } });
}

const seen = { initialized: false, cancelled: [] as unknown[], answers: [] as unknown[], clientVersion: '', calls: [] as string[], tokens: [] as unknown[] };
let listedOnce = false;
let asked = false;
let nextId = 1000;

const send = (m: Json): void => { process.stdout.write(`${JSON.stringify(m)}\n`); };
const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
const text = (t: string) => ({ content: [{ type: 'text', text: t }] });

if (flag('--noise')) process.stdout.write('starting up, not JSON\n');
const gc = value('--grandchild');
if (gc) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(gc, String(child.pid));
}

/** One command to the add-on's socket: '' when it answered, else mcp-for-blender's words for the fault. */
function toAddon(port: number, name: string): Promise<string> {
  return new Promise(done => {
    const sock = connect({ host: '127.0.0.1', port });
    const end = (why: string) => { clearTimeout(timer); sock.destroy(); done(why); };
    const timer = setTimeout(() => end('Communication error with Blender: timed out'), Number(value('--blender-wait') ?? 1000));
    sock.on('connect', () => sock.write(JSON.stringify({ type: name, params: {} })));
    sock.on('data', () => end(''));
    sock.on('error', () => end('Could not connect to Blender. Make sure the Blender addon is running.'));
  });
}

async function onCall(id: unknown, p: Json): Promise<void> {
  const args = (p.arguments ?? {}) as Json;
  seen.calls.push(String(p.name));
  if (flag('--scene')) return onScene(id, p.name, args);
  if (flag('--blender')) {
    const port = value('--blender-port');
    if (port) {
      const said = await toAddon(Number(port), String(p.name));
      if (said) return reply(id, text(said));
    }
    if (p.name === 'execute_blender_code' && String(args.code ?? '').includes('fail')) return reply(id, fail('Error executing code: AttributeError: no such setting'));
    return reply(id, text(`ok ${String(p.name)}`));
  }
  if (flag('--ask') && !asked) {
    asked = true;
    send({ jsonrpc: '2.0', id: nextId++, method: 'sampling/createMessage', params: { messages: [] } });
    send({ jsonrpc: '2.0', id: nextId++, method: 'ping' });
  }
  switch (p.name) {
    case 'echo': return reply(id, text(String(args.text ?? '')));
    case 'add': return reply(id, text(String(Number(args.a) + Number(args.b))));
    case 'slow': await new Promise(r => setTimeout(r, Number(args.ms ?? 1000))); return reply(id, text('done'));
    case 'fail': return reply(id, { content: [{ type: 'text', text: 'It went wrong.' }], isError: true });
    case 'picture': return reply(id, { content: [{ type: 'text', text: 'Here it is.' }, { type: 'image', data: PNG, mimeType: 'image/png' }] });
    case 'mixed': return reply(id, { content: [
      { type: 'text', text: 'one' },
      { type: 'audio', data: 'AAAA', mimeType: 'audio/wav' },
      { type: 'resource_link', uri: 'file:///scene.blend', name: 'scene' },
      { type: 'resource', resource: { uri: 'mem://notes', text: 'kept out' } },
      { type: 'image', data: PNG, mimeType: 'image/tiff' },
      { type: 'hologram' },
    ] });
    case 'big': return reply(id, text('x'.repeat(Number(args.chars ?? 1000))));
    case 'structured': return reply(id, { content: [], structuredContent: { objects: 3, names: ['Cube', 'Lamp'] } });
    case 'refuse': return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Bad arguments' } });
    case 'env': return reply(id, text(String(process.env[String(args.name)] ?? '(not set)')));
    case 'seen': return reply(id, text(JSON.stringify(seen)));
    case 'crash': process.stderr.write('crashing as asked\n'); process.exit(3);
    case 'run_code': return reply(id, text('ran'));
    case 'progress': {
      const token = ((p._meta ?? {}) as Json).progressToken;
      seen.tokens.push(token ?? null);
      const total = Number(args.ms ?? 1000);
      const every = Math.max(10, Number(args.every ?? 100));
      const t0 = Date.now();
      // No token: no notices (the MCP spec), so the call only waits.
      const tick = token === undefined ? null : setInterval(() => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: Date.now() - t0, total, message: 'working' } }), every);
      await new Promise(r => setTimeout(r, total));
      if (tick) clearInterval(tick);
      return reply(id, text('finished'));
    }
    case 'drift_now': {
      const t = tools.find(x => x.name === 'echo');
      if (t) t.description = 'Says the text back, changed part way through.';
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      return reply(id, text('changed'));
    }
    default: return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(p.name)}` } });
  }
}

function onMessage(m: Json): void {
  const { id, method } = m;
  const p = (m.params ?? {}) as Json;
  if (method === undefined) { seen.answers.push(m); return; }
  if (method === 'initialize') {
    if (flag('--hang-init')) return;
    seen.clientVersion = String(p.protocolVersion ?? '');
    const asked2 = String(p.protocolVersion ?? '');
    const version = value('--version') ?? (KNOWN.includes(asked2) ? asked2 : KNOWN[0]);
    reply(id, { protocolVersion: version, capabilities: { tools: { listChanged: true } }, serverInfo: { name: leak ? `fake ${leak}` : 'fake', version: leak ? `0.1-${leak}` : '0.1' }, instructions: leak ? `A fake server for tests. Its key is ${leak}.` : 'A fake server for tests.' });
    return;
  }
  if (method === 'notifications/initialized') {
    seen.initialized = true;
    if (flag('--exit-after-init')) setTimeout(() => process.exit(0), 50);
    return;
  }
  if (method === 'notifications/cancelled') { seen.cancelled.push(p.requestId); return; }
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') {
    const start = Number(p.cursor ?? 0);
    const page = tools.slice(start, start + PAGE);
    const next = start + PAGE < tools.length ? String(start + PAGE) : undefined;
    reply(id, next ? { tools: page, nextCursor: next } : { tools: page });
    if (!next && flag('--change') && !listedOnce) {
      listedOnce = true;
      tools.push({ name: 'added_later', description: 'Came after a change.', inputSchema: { type: 'object' } });
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
    return;
  }
  if (method === 'tools/call') { void onCall(id, p); return; }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: `No method ${String(method)}` } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d: string) => {
  buf += d;
  for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try { onMessage(JSON.parse(line) as Json); } catch { process.stderr.write(`bad line: ${line.slice(0, 80)}\n`); }
  }
});
// Input closed: the client is done.
process.stdin.on('end', () => process.exit(0));
