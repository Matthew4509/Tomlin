// The tool test's MCP part (future work AB2, phase 5): one task done with an MCP server's tools, so every model gets a
// mark for MCP without Blender. The server is the fake one in its scene mode (src/mcp/fakeserver.ts --scene, a small
// made-up 3D scene held in its memory: nothing on the disk changes and nothing outside is reached), started for the part
// and stopped after it. The tools reach the model through the chat's own MCP kit (src/mcp/kit.ts: names, cut schemas,
// results), with every call allowed and no card. Like the helper part, its mark is kept beside the group and never
// changes it. The task asks for what a Blender task asks: read the scene, add an object in the right place, fix a call
// the server refused (its kind must be in capitals), give it a colour and say what is there now.

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { McpClient, resultText, type McpServerSpec } from './client.ts';
import { cleanServer, seenOf, type McpServerSaved } from './servers.ts';
import { MCP_ROUNDS, mcpKit, type McpGate } from './kit.ts';
import type { ToolBox } from '../engine.ts';

export const MCP_TASK = 'Using the scene tools, add a cube called Crate at x=1, y=2, z=0 and make it red. Then tell me how many objects the scene has now.';
const FAKE = join(import.meta.dirname, 'fakeserver.ts');

/** Every call allowed: the part tests the model, not the cards. */
const OPEN_GATE: McpGate = { held: '', fromOutside: '', each: async () => true, permitted: async () => true };

export interface McpWorld {
  box: ToolBox;
  /** Words for the system turn: the kit's own line about MCP tools. */
  lines: string[];
  /** '' when the task was done; else why not. */
  judge: (answer: string) => Promise<string>;
  close: () => Promise<void>;
}

/** Starts the scene server and gives the tools, the judge and the end. Throws when the server cannot start or `signal` ends first. */
export async function mcpWorld(start: (spec: McpServerSpec) => Promise<McpClient> = spec => McpClient.start(spec), signal?: AbortSignal): Promise<McpWorld> {
  const spec: McpServerSpec = { name: 'Scene', command: process.execPath, args: [FAKE, '--scene'] };
  const probe = await start(spec);
  let tools: ReturnType<typeof seenOf>;
  try {
    if (signal?.aborted) throw new Error('stopped');
    tools = seenOf(await probe.tools(signal ? { signal } : {}));
  } catch (e) {
    await probe.close();
    throw e;
  }
  const made = cleanServer({ name: 'Scene', command: spec.command, args: spec.args }, null);
  if ('error' in made) throw new Error(made.error);
  const server: McpServerSaved = { ...made, tools, tested: { at: Date.now(), ok: true } };
  // The kit's one client is the probe itself, so the judge reads the same scene the model changed.
  const kit = mcpKit({ servers: [server], tier: 'allowed', gate: OPEN_GATE, reserved: [], pictures: { chat: null, own: join(tmpdir(), 'tomlin-tooltest-pictures') }, start: async () => probe });
  if (!kit) { await probe.close(); throw new Error('the scene server offered no tools'); }
  let calls = 0;
  const box: ToolBox = {
    defs: kit.defs,
    rounds: MCP_ROUNDS,
    run: async (name, args, signal) => {
      calls++;
      return (await kit.run(name, args, signal)).text;
    },
  };
  const judge = async (answer: string): Promise<string> => {
    if (!calls) return 'it did not use the scene tools';
    const objects = (JSON.parse(resultText(await probe.call('get_scene_info', {}))) as { objects: { name: string; kind: string; location: number[]; color: string }[] }).objects;
    const crate = objects.find(o => o.name.toLowerCase() === 'crate');
    if (!crate) return 'it did not add Crate (a call the server refused was not put right)';
    if (crate.kind !== 'CUBE') return `Crate is a ${crate.kind.toLowerCase()}, not a cube`;
    if (crate.location.join(',') !== '1,2,0') return `Crate is at ${crate.location.join(', ')}, not 1, 2, 0`;
    if (!/red/i.test(crate.color)) return crate.color ? `Crate is ${crate.color}, not red` : 'Crate was not made red';
    if (!new RegExp(`\\b(${objects.length}|three)\\b`, 'i').test(answer)) return `it did not say the scene has ${objects.length} objects`;
    return '';
  };
  return { box, lines: kit.lines, judge, close: async () => { await kit.close(); await probe.close(); } };
}
