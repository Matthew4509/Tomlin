// The app API's routes (/app/v1/...), in one list: the server answers exactly these (src/server/apps.ts takes each
// route's tick from here and refuses to start with a route that has no handler, or a handler that has no route), and
// the prompt "Build an app that connects to TOMLIN" (Settings, API) is written from the same list, so the two never
// drift apart. An action that is not in this list has no route: no key can do it.
import { ASK_MS, DEFAULT_PER_MINUTE, KEY_PREFIX, PAUSED_WORDS, TICKS, type Tick } from './appkeys.ts';

export const APP_BASE = '/app/v1';

export interface AppRoute {
  method: 'GET' | 'POST';
  /** Under /app/v1. */
  path: string;
  /** The tick the key must have; null: any key that passes its check. */
  tick: Tick | null;
  /** Another tick that also opens the route (the compute routes: "compute" or "gpu"); the handler checks which. */
  orTick?: Tick;
  /** A third tick that also opens it (the hold routes: "outside", for the app's own work). */
  alsoTick?: Tick;
  /** Asked on screen as well: every time, only for a download over 10 GB, or only when a hire's own "prompt" changes. */
  ask?: 'always' | 'over 10 GB' | 'new prompt';
  what: string;
  /** An example body (POST), as JSON text. */
  request?: string;
  /** An example answer, as JSON text. */
  answer: string;
  /** Not counted against the key's calls a minute (compute: one job at a time on a PC holds it back by itself). */
  uncounted?: true;
}

export const APP_ROUTES: readonly AppRoute[] = [
  { method: 'GET', path: '/me', tick: null, what: 'This key, and "tomlin": the version of TOMLIN on this PC. The key: the app\'s name, its ticks, the PCs it may use, when it ends ("expires": a date, or "never"; "expiresInDays": whole days left, null for never), its call limit, and "warning" when it ends within 14 days or never ends. Every answer also carries the headers X-Tomlin-Key-Expires-In-Days and, with such a warning, X-Tomlin-Key-Warning: show it to the person.',
    answer: '{"tomlin": "2.2.88", "name": "My app", "ticks": ["pcs", "chat"], "pcs": ["here"], "expires": "2027-03-08T10:00:00.000Z", "expiresInDays": 87, "perMinute": 60, "idleMinutes": 10}' },
  { method: 'GET', path: '/pcs', tick: 'pcs', what: 'The PCs this key may use: name, the computer\'s own name, the TOMLIN version it runs ("version"; null before a linked PC has said), its processor ("cpu") and "computeThreads" (the most threads a compute job there may use: one fewer than its logical processors, so TOMLIN keeps one; null before a linked PC has said), on or off, busy (a model answering or loading, or another program keeping its graphics card busy), owner away, graphics card, memory and drives, and live load as that PC said last (within a minute): CPU and graphics-card use in percent, free RAM and free card memory in bytes (null when not known). "computing": an app\'s compute job runs there. "freeForWork": on, not busy, owner not away, no model loaded, compute allowed there, not computing and not reserved by another app. "paused": this PC\'s owner pressed Pause on the API row of its top bar (only ever "here"): new compute jobs there answer 409 "paused", one running is stopped a minute later, and "freeForWork" and "freeForGpu" are false until Resume. "reserved", "reservedByMe" and "reservedUntil": see /pcs/reserve. "gpu": its graphics card as TOMLIN\'s GPU check found it ({"ok": true, "adapter", "vendor", "architecture", "driver", "backend": "d3d12" or "vulkan"}, or {"ok": false, "reason"}; null before that PC has said, or from a TOMLIN before 2.2.88); "gpuAllowed": its owner ticked "Run GPU compute for apps" (always true for this PC); "gpuComputing": an app\'s GPU job runs there; "freeForGpu": on, owner not away, a card that passed the check, GPU compute allowed, no model loaded or answering, no GPU job and not reserved by another app. Never addresses, codes or keys.',
    answer: '{"pcs": [{"id": "here", "name": "Desk", "computer": "DESK-PC", "version": "2.2.88", "cpu": "Intel Xeon E5-2680 v2", "computeThreads": 20, "on": true, "busy": false, "ownerAway": false, "paused": false, "graphicsCards": [{"name": "RTX 3060", "memory": 12884901888}], "memory": 34359738368, "drives": [{"drive": "C:", "label": "", "total": 512000000000, "free": 200000000000}], "cpuPercent": 7, "memoryFree": 20000000000, "gpuPercent": 0, "gpuMemoryFree": 12000000000, "computing": false, "reserved": false, "reservedByMe": false, "reservedUntil": null, "freeForWork": true, "gpu": {"ok": true, "adapter": "NVIDIA Geforce RTX 3060", "vendor": "nvidia", "architecture": "ampere", "driver": "D3D12 driver version 32.0.15.8299", "backend": "d3d12", "at": "2026-12-11T10:00:00.000Z"}, "gpuAllowed": true, "gpuComputing": false, "freeForGpu": true}]}' },
  { method: 'GET', path: '/models', tick: 'models', what: 'The chat and picture models on those PCs: name, size in bytes, which PC, loaded or not. "ref" is what the staff routes take as "model". For a PC that is off, the list it gave last, all "loaded": false. A model split into parts with a part missing (or not beside the first part) cannot load, and is left out.',
    answer: '{"models": [{"ref": "Qwen3-4B-Q4_K_M", "id": "Qwen3-4B-Q4_K_M", "name": "Qwen3-4B-Q4_K_M", "kind": "chat", "bytes": 2500000000, "pc": "here", "loaded": false}]}' },
  { method: 'GET', path: '/staff', tick: 'staff', what: 'The staff: id, name, role, their own "prompt" and "useRoleDefault", and the model each starts on (a "ref" from /models, or null). "modelListed" is false when that model is not in GET /models for this key (gone, a video model, or on a PC the key may not use).',
    answer: '{"staff": [{"id": "ab12cd34", "name": "Fern", "role": "writer", "prompt": "", "useRoleDefault": true, "model": "Qwen3-4B-Q4_K_M", "pc": "here", "modelListed": true}]}' },
  { method: 'POST', path: '/chat', tick: 'chat', what: 'Asks one member of staff and waits for the whole answer (it can take minutes). It waits its turn like a person\'s message. TOMLIN keeps no chat for an app, as a node keeps none for its host: the app keeps the conversation and sends the earlier turns, oldest first, as "history" (at most 400; with "message", at most 1,000,000 characters, else 400 "too_long"; turns start on a "user" turn, take turns and end on an "assistant" turn, else 400 "bad_history"; a message or turn that looks like it holds a password, key or token is refused, 400 "looks_secret"), and the chat TOMLIN makes for the answer is deleted once it is done. "stream": true sends the answer as it is written, as server-sent events: "text" (the whole answer so far, each time), then "done" (the answer as below) or "error" ({"status", "code", "error"}). While nothing else comes (a big model can take minutes to load), a comment line ": keep-alive" is sent every 20 seconds so the connection is not ended as idle: skip lines that start with ":". Without "stream", nothing is sent until the whole answer is ready, so an HTTP client that gives up on a quiet connection (Node\'s fetch after 300 s, many others sooner) can end the call while a big model still loads: use "stream": true for big models, or give the client a longer wait. A tool the model asks for that needs the person\'s say in TOMLIN (reading files, a web page) is refused for an app: the model answers without it, and "toolsRefused" names them. "remember ..." and a model\'s REMEMBER: line only suggest a line in the Inbox, and only with tick "memoryAdd"; without it "remember ..." is refused (403 "no_tick").',
    request: '{"staff": "ab12cd34", "message": "Make it rhyme.", "history": [{"role": "user", "content": "Write two lines about the sea."}, {"role": "assistant", "content": "..."}]}',
    answer: '{"answer": "...", "model": "Qwen3-4B-Q4_K_M on this PC", "toolsRefused": ["files"]}' },
  { method: 'POST', path: '/staff', tick: 'staffCreate', ask: 'new prompt', what: 'Creates a member of staff. "model" must be a "ref" from /models; "role" is a role id from GET /roles (leave it out for the default role; "agent" for an agent; any other is refused, 400 "no_role" with "roles"). "prompt": their own instructions, sent after the role\'s default, or in its place when "useRoleDefault" is false. A prompt that reads like orders to take a model over is refused (422 "looks_unsafe").',
    request: '{"name": "Fern", "role": "writer", "model": "Qwen3-4B-Q4_K_M"}',
    answer: '{"ok": true, "id": "ab12cd34"}' },
  { method: 'POST', path: '/staff/change', tick: 'staffChange', ask: 'new prompt', what: 'Changes a member of staff: any of name, role, model ("model" must be a "ref" from /models), "prompt" (their own instructions; "" takes them away) and "useRoleDefault". With tick "modelLoad", the model they left is freed when no one else uses it, it is on a PC this key may use and it sat unused for the key\'s "idleMinutes" ("freed" says what).',
    request: '{"id": "ab12cd34", "name": "Fern B", "model": "Qwen3-4B-Q4_K_M"}',
    answer: '{"ok": true}' },
  { method: 'POST', path: '/staff/delete', tick: 'staffDelete', ask: 'always', what: 'Deletes a member of staff (their chats are kept).',
    request: '{"id": "ab12cd34"}',
    answer: '{"ok": true}' },
  { method: 'GET', path: '/agents', tick: 'agents', what: 'The agents (hires whose role works alone, from GET /staff) and their standing jobs, on this PC and on each linked PC this key may use ("pc"; a job is kept and runs on its PC): name, agent, when, tools, approved, paused, next run, running now, the last run, and the job as recipe text; and the last 30 runs. A job runs only while the person has approved it as it is.',
    answer: '{"agents": [{"id": "ab12cd34", "name": "Robin"}], "jobs": [{"id": "9f2c41aa07de", "name": "Price check", "agent": "ab12cd34", "agentName": "Robin", "pc": "here", "when": ["Every day at 07:00"], "tools": ["pages", "notes"], "approved": true, "paused": false, "next": "Tomorrow 07:00", "running": null, "last": {"state": "done", "line": "...", "run": "1a2b3c4d5e6f"}, "recipe": "Name: Price check\\nAgent: Robin\\n..."}], "runs": [{"id": "1a2b3c4d5e6f", "job": "9f2c41aa07de", "state": "done", "line": "...", "hasReport": true, "pc": "here"}]}' },
  { method: 'POST', path: '/agents/report', tick: 'agents', what: 'One run\'s report (Markdown), from the PC the run was on.',
    request: '{"run": "1a2b3c4d5e6f", "pc": "here"}',
    answer: '{"run": "1a2b3c4d5e6f", "job": "9f2c41aa07de", "state": "done", "line": "...", "report": "# Price check\\n..."}' },
  { method: 'POST', path: '/agents/run', tick: 'agents', what: 'Puts an approved job in the queue now ("Run now"). It answers at once; GET /agents shows it waiting, running, then its last run. 409 when it is running or waiting already, or not approved; 403 "pc_not_allowed" when its agent works on a PC this key may not use.',
    request: '{"job": "9f2c41aa07de", "pc": "here"}', answer: '{"ok": true, "pc": "here", "job": "9f2c41aa07de"}' },
  { method: 'POST', path: '/agents/stop', tick: 'agents', what: 'Stops a job\'s run that is waiting or running.',
    request: '{"job": "9f2c41aa07de", "pc": "here"}', answer: '{"ok": true, "pc": "here", "job": "9f2c41aa07de"}' },
  { method: 'POST', path: '/agents/pause', tick: 'agents', what: 'Pauses a job ("paused": true, the default) or lets it run by its triggers again ("paused": false).',
    request: '{"job": "9f2c41aa07de", "pc": "here", "paused": true}', answer: '{"ok": true, "pc": "here", "job": "9f2c41aa07de"}' },
  { method: 'POST', path: '/agents/save', tick: 'agentsChange', ask: 'always', what: 'Makes a job on this PC or a linked PC ("pc"; the key must have it), or changes one ("job": its id), from a recipe as text, one field a line: Name; Agent (a hire whose role is Agent; on a linked PC, a new name is hired there); When (one or more of: Every day at 07:00; Every weekday at 07:00; Every Monday and Thursday at 09:00; Every 6 hours; Once on 2026-12-01 at 08:00; When a file lands in inbox; When a page changes); Task; Pages; Tools (web pages, web search, read files, save files, working notes, calculate, read reports, calendar); Results (folder "x"; keep 10 runs); Stop after (15 rounds, 10 minutes, 40,000 words read); Memory (yes or no). Leave "Runs on" out. TOMLIN checks it, then shows the person the job, its tools and its PC: only their Allow approves it. 400 "bad_recipe" with "problems" when it does not read.',
    request: '{"pc": "here", "recipe": "Name: Price check\\nAgent: Robin\\nWhen: Every day at 07:00\\nTask: Read the pages and list any price under $50.\\nPages: https://example.com/deals\\nTools: web pages, working notes\\nResults: folder \\"price-check\\"; keep 10 runs\\nMemory: no"}',
    answer: '{"ok": true, "pc": "here", "job": "9f2c41aa07de"}' },
  { method: 'POST', path: '/agents/delete', tick: 'agentsChange', ask: 'always', what: 'Deletes a job (its past reports stay).',
    request: '{"job": "9f2c41aa07de", "pc": "here"}', answer: '{"ok": true, "pc": "here", "job": "9f2c41aa07de"}' },
  { method: 'GET', path: '/memory', tick: 'memory', what: 'The memory notebooks: the team\'s (read by everyone) and each hire\'s (read only by them), each line with its group. Lines in "Inbox" are suggestions not yet kept, and are not sent to a model.',
    answer: '{"books": [{"scope": "team", "name": "Team", "lines": [{"id": "k3j2h1", "text": "Prices are in AUD.", "group": "General"}]}, {"scope": "staff:ab12cd34", "name": "Fern", "lines": []}]}' },
  { method: 'POST', path: '/memory/add', tick: 'memoryAdd', what: 'Suggests one memory line ("text") for a hire ("staff": an id from /staff) or the whole team ("staff": "team"); "staff" is needed (400 "no_staff" without it). It waits in that notebook\'s Inbox until the person keeps it on the Memory page; until then no model reads it. Refused: a line that looks like a password or key (400 "looks_secret"), or like orders for a model (422 "looks_unsafe").',
    request: '{"staff": "ab12cd34", "text": "The client prefers short answers."}',
    answer: '{"ok": true, "id": "k3j2h1", "scope": "staff:ab12cd34", "group": "Inbox"}' },
  { method: 'GET', path: '/roles', tick: 'staff', what: 'The roles with text (Coder, Writer, Agent, ...): each one\'s default instructions and example lines as every hire on it gets them, and whether the person changed them.',
    answer: '{"roles": [{"id": "writer", "name": "Writer", "hint": "...", "edited": false, "prompt": "...", "examples": ["..."]}], "max": 4000}' },
  { method: 'POST', path: '/roles/change', tick: 'roles', ask: 'always', what: 'Changes a role\'s default instructions (and "examples", when sent) for every hire on it. A "prompt" over GET /roles "max" characters is refused (400 "too_long") before the person is asked.',
    request: '{"role": "writer", "prompt": "Write in plain Australian English.", "examples": ["..."]}', answer: '{"ok": true}' },
  { method: 'POST', path: '/roles/reset', tick: 'roles', ask: 'always', what: 'Puts back TOMLIN\'s own default text for a role.',
    request: '{"role": "writer"}', answer: '{"ok": true}' },
  { method: 'POST', path: '/models/download', tick: 'download', ask: 'over 10 GB', what: 'Adds a download from Hugging Face to the downloads list of this PC ("pc" left out or "here") or a linked PC, to the drive TOMLIN picks. "name" is one of the sizes in that repo: leave it out and the answer (400) lists them.',
    request: '{"repo": "owner/Model-GGUF", "name": "Model-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true, "name": "Model-Q4_K_M", "bytes": 2500000000, "pc": "here"}' },
  { method: 'POST', path: '/models/load', tick: 'modelLoad', what: 'Loads a model ("model" is its "id" from /models) on this PC or a linked PC. It answers once the load has started: 202 on this PC, 200 on a linked PC. 409 "reserved": another app holds that PC (POST /pcs/reserve).',
    request: '{"model": "Qwen3-4B-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true, "state": "loading"}' },
  { method: 'POST', path: '/models/free', tick: 'modelLoad', what: 'Frees a loaded model on this PC (refused while it is answering). It frees only a model that sat unused for the key\'s "idleMinutes" (GET /me; 10 unless the person picked another number): before that, 409 "used_recently" with "wait" in seconds. A key with tick "forceFree" frees at once. For a linked PC, leave "model" out: that PC frees the models nobody is using, and the answer waits up to 10 seconds for it to say so ("state": "free"; "freeing" when it has not said so yet). 409 "reserved": another app holds that PC (POST /pcs/reserve).',
    request: '{"model": "Qwen3-4B-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true, "state": "free"}' },
  { method: 'POST', path: '/compute', tick: 'compute', orTick: 'gpu', uncounted: true, what: 'Runs a WebAssembly module on the CPU and memory of this PC ("pc" left out or "here") or a linked PC that allows compute, with no model, and waits for its answer (up to 280 seconds). The module imports env.memory (TOMLIN makes it, at most "memoryMb"), may import env.abort and crypto.sha256, sha512, ripemd160, hmac_sha512, pbkdf2_sha512, secp256k1_pub, secp256k1_tweak_add, and nothing else: no files, network, clock or random. It exports input(len) -> ptr and run(ptr, len, thread, threads) -> ptr of [u32 length][bytes]. One copy runs on each thread (at most the PC\'s cores), each told its thread number, so it picks its own slice; "outputs" has each thread\'s answer as base64, in thread order. Module at most 2 MB, input at most 1 MB (as base64 they may be a third bigger: this call takes up to 8 MB), answer at most 1 MB a thread. One job at a time on a PC; a chat that arrives there meanwhile waits for it. Closing the call stops the job. Refusals: 409 "busy", "owner_away", "in_use" (a person is using that PC), "computing", "reserved", "pc_off", "old_version", "stopped"; 403 "compute_off" (that PC\'s owner has not ticked "Run compute for apps"); 408 "too_long"; 507 "memory". Needs tick "compute". With "kind": "wgsl" (needs tick "gpu" instead): runs a WebGPU compute shader on that PC\'s graphics card (Dawn: Direct3D 12 on Windows, Vulkan on Linux), with no model. "wgsl": the shader (at most 256 KB); "entry": its @compute function (default "main"); "workgroups": how many workgroups the whole job runs. TOMLIN splits them into dispatches of about 150 ms each (so none nears the Windows card reset at about 2 s) and puts at @group(0) @binding(0) a uniform the shader must declare: struct Tomlin { first: u32, count: u32, dispatch: u32, total: u32 }; @group(0) @binding(0) var<uniform> tomlin: Tomlin; a workgroup\'s item is tomlin.first + workgroup_id.x. "buffers": at most 8, bindings 1 to 15 of group 0, each {"binding", "type": "storage" (read and write, the default), "read" (read only) or "uniform", "size" in bytes and/or "data" as base64 (at most 1 MB of data in all), "out": true for a storage buffer to send back}. "outputs" has each "out" buffer as base64, in the order given (at most 1 MB in all). Each job starts its own GPU program (about half a second), so send work of a second or more a call. Refusals as above, and: 409 "gpu_busy" (a model is loaded on that card or answering, or another GPU job runs there), 409 or 503 "no_gpu" (no graphics card Dawn can use there, or the card was lost; GET /pcs "gpu" says why), 403 "gpu_off" (that PC\'s owner has not ticked "Run GPU compute for apps"), 400 "bad_wgsl" (the words say where), 408 "too_long" (one dispatch took over 1.5 s: give each workgroup less work).',
    request: '{"pc": "here", "wasm": "<base64>", "input": "<base64>", "threads": 8, "seconds": 120, "memoryMb": 256}',
    answer: '{"ok": true, "pc": "here", "job": "5d1e0a9c3b7f", "outputs": ["<base64>", "..."], "ms": 812, "threads": 8, "module": "3fa9c0d1e2b4"}' },
  { method: 'GET', path: '/compute', tick: 'compute', orTick: 'gpu', what: 'This key\'s compute jobs running now, on any PC, each with its "job" id for /compute/stop.',
    answer: '{"jobs": [{"job": "5d1e0a9c3b7f", "pc": "7c9e1f20", "threads": 8, "startedAt": "2026-12-11T10:00:00.000Z"}]}' },
  { method: 'POST', path: '/compute/stop', tick: 'compute', orTick: 'gpu', uncounted: true, what: 'Stops one of this key\'s compute jobs; its own call then answers 409 "stopped".',
    request: '{"job": "5d1e0a9c3b7f"}',
    answer: '{"ok": true, "job": "5d1e0a9c3b7f", "pc": "7c9e1f20"}' },
  { method: 'POST', path: '/pcs/reserve', tick: 'compute', orTick: 'gpu', alsoTick: 'outside', what: 'Holds a PC for this key\'s compute for "minutes" (1 to 1440, default 60; ask again to make it longer): with tick "modelLoad", its models that are not answering and sat unused for the key\'s "idleMinutes" are freed (at once with tick "forceFree"; a linked PC frees what nobody is using there), and another app\'s compute job, model load or free is refused there. It ends by itself after the minutes, when the key is paused or removed, or when that PC\'s owner wants it. TOMLIN\'s own chats may still use it: for AI during a job, release, chat, then reserve again. 409 "reserved": another app holds it. With "outside": true (needs tick "outside" instead): holds it for work the app runs itself, outside TOMLIN (a miner, a render, a program of its own). TOMLIN cannot stop that work, so the app must: when the PC is wanted back (its owner pressed Send now on its lock screen, or a chat, agent or job step of TOMLIN\'s needs that PC), GET /events sends "wanted" with "saveBy" (55 seconds) and "stopAt" (60 seconds); stop the work, then POST /pcs/release. At "stopAt" the hold ends whatever the app did ("ended", "why": "wanted" or "owner") and TOMLIN goes ahead. A hold that is wanted is not made longer. TOMLIN\'s own work that needs the PC waits for that minute at most, and the chat says so.',
    request: '{"pc": "7c9e1f20", "minutes": 120, "outside": true}',
    answer: '{"ok": true, "pc": "7c9e1f20", "until": "2026-12-11T12:00:00.000Z", "outside": true}' },
  { method: 'POST', path: '/pcs/release', tick: 'compute', orTick: 'gpu', alsoTick: 'outside', what: 'Lets a PC this key reserved go.',
    request: '{"pc": "7c9e1f20"}',
    answer: '{"ok": true, "pc": "7c9e1f20"}' },
  { method: 'POST', path: '/pcs/using', tick: 'compute', orTick: 'gpu', alsoTick: 'outside', what: 'Says what this app uses on a PC it holds (POST /pcs/reserve), so TOMLIN tells the truth about that PC: "cpu" and "gpu" in percent (0 to 100), "vramMb" (graphics-card memory, whole megabytes), each or null, at least one given, and "what" (a short line, at most 60 characters, such as "frames 1-200"). Shown on that PC\'s lock screen under "TOMLIN is using", and logged on this PC and on that PC when it starts, when "what" changes and when it ends. Send it every 10 seconds or so while the work runs: a report older than 30 seconds is no longer shown. 404 "not_reserved": this key does not hold that PC.',
    request: '{"pc": "7c9e1f20", "cpu": 35, "gpu": 92, "vramMb": 6144, "what": "frames 1-200"}',
    answer: '{"ok": true, "pc": "7c9e1f20"}' },
  { method: 'GET', path: '/events', tick: null, what: 'An event stream (server-sent events) for this key, open as long as the app runs, so it need not poll. It starts with "holds" (this key\'s holds: [{"pc", "until", "outside", "wanted"}]). Then: "wanted" ({"pc", "reason": "owner" or "chat", "why", "saveBy", "stopAt"}): give that PC back; "unwanted" ({"pc"}): the chat that wanted it was stopped, the hold goes on; "ended" ({"pc", "why": "released", "time", "key", "owner" or "wanted", "outside"}); and with tick "pcs", "pc" each time a PC\'s state changes ({"id", "on", "busy", "ownerAway", "freeForWork", "freeForGpu", "reserved", "reservedByMe"}, looked at every 10 seconds). A comment line ": keep-alive" comes every 20 seconds: skip lines that start with ":". At most 4 open at once for a key (429 "too_many_streams"). If it drops, open it again: the "holds" it starts with says what you hold. Each event comes as two lines, "event: <name>" and "data: <JSON>", then a blank line; the answer below is one event, as its name and its data.',
    answer: '{"event": "wanted", "data": {"pc": "7c9e1f20", "reason": "chat", "why": "Fern\'s work needs it", "saveBy": "2026-12-11T10:00:55.000Z", "stopAt": "2026-12-11T10:01:00.000Z"}}' },
  { method: 'POST', path: '/models/delete', tick: 'modelDelete', ask: 'always', what: 'Deletes a model\'s files from this PC or a linked PC. A linked PC may also want its own PIN, which only a person can type in TOMLIN.',
    request: '{"model": "Qwen3-4B-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true}' },
  { method: 'POST', path: '/chats/delete', tick: 'chatsDelete', ask: 'always', what: 'Deletes one chat by its id.',
    request: '{"chat": "0123456789ab"}',
    answer: '{"ok": true}' },
];

/** The route for a method and a path under /app/v1, if there is one. */
export const appRoute = (method: string | undefined, path: string): AppRoute | undefined => APP_ROUTES.find(r => r.method === method && r.path === path);

/** The key a prompt shows: a placeholder, never a real key. */
export const KEY_PLACEHOLDER = `${KEY_PREFIX}YOUR_KEY`;

/** One route as the prompts list it. */
export function routeLines(r: AppRoute): string[] {
  const tick = r.tick ? TICKS.find(t => t.id === r.tick)! : null;
  const or = r.orTick ? TICKS.find(t => t.id === r.orTick)! : null;
  const also = r.alsoTick ? TICKS.find(t => t.id === r.alsoTick)! : null;
  const needs = tick ? `tick "${tick.id}" (${tick.label})${or ? ` or tick "${or.id}" (${or.label})` : ''}${also ? ` or tick "${also.id}" (${also.label})` : ''}${r.ask === 'always' ? ', and Allow on screen every time' : r.ask === 'new prompt' ? ', and Allow on screen when "prompt" is new words' : r.ask ? ', and Allow on screen when it is over 10 GB' : ''}` : 'any key';
  return [
    `- ${r.method} ${APP_BASE}${r.path}: ${r.what} Needs: ${needs}.`,
    ...(r.request ? [`  Send: ${r.request}`] : []),
    `  Answer: ${r.answer}`,
  ];
}

/** How every call is sent and what the refusals look like: shared by both prompts. */
export function rulesLines(base: string, key: string): string[] {
  const minutes = Math.round(ASK_MS / 60_000);
  return [
    `Every call carries the key in a header: "Authorization: Bearer ${key}". JSON in, JSON out. It answers only on this PC (127.0.0.1), so the app must run on the same PC as TOMLIN.`,
    `Base address: ${base}`,
    '',
    'Routes (v1: a route keeps its meaning; a change would get a v2):',
    ...APP_ROUTES.flatMap(routeLines),
    '',
    'Asked on screen:',
    `- Where a route says "Allow on screen", TOMLIN shows the person at this PC the app's name and exactly what it wants. The call stays open and waits for the answer: there is nothing to poll. Use a timeout of more than ${minutes} minutes on those calls.`,
    `- Allow: the call carries on and answers as usual. Don't allow: 403 with "code": "not_allowed". Nobody answers in ${minutes} minutes: 403 with "code": "no_answer", which means no. Do not ask again at once: wait for the person.`,
    '',
    'Refusals (every one is JSON: {"error": "<plain words>", "code": "<code>"}):',
    '- 401 "no_key": no Authorization header. 401 "wrong_key": not one of this PC\'s keys (it may have been removed).',
    '- 401 "expired_key": the key has ended; the person gives it more days in Settings, API.',
    `- 403 "paused_key": "${PAUSED_WORDS}" The person switches it on again there.`,
    '- 403 "no_tick": the key has not got the tick this route needs. 403 "pc_not_allowed": the key may not use that PC. 403 "guest_link": a PC linked with a guest pass never carries app calls.',
    `- 429 "too_many_calls": over the key's calls a minute (${DEFAULT_PER_MINUTE} unless the person picked another number; POST /compute and /compute/stop are not counted); the answer has "wait" in seconds and a Retry-After header.`,
    '- 423: TOMLIN is locked on this PC and nobody has it open; the person unlocks it.',
    '- 404 "no_route": there is no such route. 400, 404 and 409 with other codes: the words say what was wrong (a busy PC, a model that is not there).',
    '',
    'What does not exist:',
    '- Linking or unlinking PCs, guest passes, pairing codes; permissions, owner ticks, PINs, admin keys; the app lock and recovery codes; installing, updating or switching version; turning a PC off or on; settings, backups, the firewall, sharing; reading or saving project files; making or changing app keys. There is no route for any of these, with any key: the person does them in TOMLIN.',
    '',
    'Good manners:',
    '- Stay well under the call limit. Ask GET /me once at the start to learn the key\'s ticks, PCs and limit, and do only what they cover.',
    '- Poll no more than once every 5 seconds (PCs, models, staff); a chat answer comes in the same call, so there is nothing to poll for it.',
    '- On 429, wait the seconds it says. On 423 or "no_answer", stop and tell the person; do not retry in a loop.',
    '- One chat at a time for each member of staff: a second message waits its turn behind the first.',
    '- Compute: POST /compute and /compute/stop do not count against the calls a minute (GET /compute does), and each PC runs one job at a time. Send chunks of a second or more each, to PCs whose "freeForWork" is true, and give a PC its next chunk when its last one answers. Release a PC you reserved as soon as the work is done.',
    '- Your own work on a PC (a hold with "outside": true): keep GET /events open the whole time. On "wanted", stop and save at once (by "saveBy" at the latest), POST /pcs/release, and do not reserve that PC again until GET /pcs says it is "freeForWork". While the work runs, POST /pcs/using every 10 seconds or so. Local AI always comes first: at "stopAt" TOMLIN goes ahead whether the work stopped or not.',
    '- A compute module in AssemblyScript (build with: asc mod.ts --importMemory --runtime stub -O3 -o mod.wasm):',
    '    export function input(len: i32): usize { return heap.alloc(len); }',
    '    export function run(ptr: usize, len: i32, thread: i32, threads: i32): usize {',
    '      // read this thread\'s slice of the input at ptr, do the work, then write [u32 length][bytes] and return where',
    '      const out = heap.alloc(4 + 8); store<u32>(out, 8); store<u64>(out + 4, <u64>thread); return out;',
    '    }',
    '- A GPU job ("kind": "wgsl"): each workgroup does a fixed piece of work, named by tomlin.first + workgroup_id.x; TOMLIN picks how many go in each dispatch. Sum into an "out" buffer with atomicAdd, keeping each u32 under 2^32 (spread the sums over several slots). Send to PCs whose "freeForGpu" is true. For example:',
    '    struct Tomlin { first: u32, count: u32, dispatch: u32, total: u32 };',
    '    @group(0) @binding(0) var<uniform> tomlin: Tomlin;',
    '    @group(0) @binding(1) var<storage, read_write> sums: array<atomic<u32>>;',
    '    @compute @workgroup_size(256) fn main(@builtin(workgroup_id) w: vec3<u32>, @builtin(local_invocation_index) i: u32) {',
    '      let item = tomlin.first + w.x;  // do this item\'s work here, then:',
    '      atomicAdd(&sums[item & 1023u], 1u);',
    '    }',
    '  sent as {"kind": "wgsl", "pc": "here", "wgsl": "...", "workgroups": 100000, "buffers": [{"binding": 1, "size": 4096, "out": true}]}.',
  ];
}

/**
 * The prompt for Claude on how to build an app against the app API, written from APP_ROUTES. It holds a placeholder
 * for the key, never a real one.
 */
export function appBuildPrompt(port: number): string {
  const base = `http://127.0.0.1:${port}${APP_BASE}`;
  return [
    'Build me an app that connects to TOMLIN, a local AI app on my PC (chat, staff, models, linked PCs). TOMLIN has a small app API for other programs. Use only that API, exactly as described here.',
    '',
    `The key: I make one for this app in TOMLIN (Settings, API, Make a key) and it is shown once. Read it from an environment variable or a settings file that is not committed; in examples write ${KEY_PLACEHOLDER}. Never print it, log it or put it in the code.`,
    ...rulesLines(base, KEY_PLACEHOLDER),
    '',
    'Before you write code, tell me which ticks and which PCs the app needs, so I can make its key with only those.',
  ].join('\n');
}
