// The app API's routes (/app/v1/...), in one list: the server answers exactly these (src/server/apps.ts takes each
// route's tick from here and refuses to start with a route that has no handler, or a handler that has no route), and
// the prompt "Build an app that connects to TOMLIN" (the Apps window) is written from the same list, so the two never
// drift apart. An action that is not in this list has no route: no key can do it.
import { ASK_MS, DEFAULT_PER_MINUTE, KEY_PREFIX, PAUSED_WORDS, TICKS, type Tick } from './appkeys.ts';

export const APP_BASE = '/app/v1';

export interface AppRoute {
  method: 'GET' | 'POST';
  /** Under /app/v1. */
  path: string;
  /** The tick the key must have; null: any key that passes its check. */
  tick: Tick | null;
  /** Asked on screen as well: every time, or only for a download over 10 GB. */
  ask?: 'always' | 'over 10 GB';
  what: string;
  /** An example body (POST), as JSON text. */
  request?: string;
  /** An example answer, as JSON text. */
  answer: string;
}

export const APP_ROUTES: readonly AppRoute[] = [
  { method: 'GET', path: '/me', tick: null, what: 'This key: the app\'s name, its ticks, the PCs it may use, when it ends and its call limit.',
    answer: '{"name": "My app", "ticks": ["pcs", "chat"], "pcs": ["here"], "expires": "2027-03-08T10:00:00.000Z", "perMinute": 60}' },
  { method: 'GET', path: '/pcs', tick: 'pcs', what: 'The PCs this key may use: name, on or off, idle or busy, owner away, graphics card, memory and drives. Never addresses, codes or keys.',
    answer: '{"pcs": [{"id": "here", "name": "Desk", "on": true, "busy": false, "ownerAway": false, "graphicsCards": [{"name": "RTX 3060", "memory": 12884901888}], "memory": 34359738368, "drives": [{"drive": "C:", "label": "", "total": 512000000000, "free": 200000000000}]}]}' },
  { method: 'GET', path: '/models', tick: 'models', what: 'The models on those PCs: name, size in bytes, which PC, loaded or not. "ref" is what the staff routes take as "model".',
    answer: '{"models": [{"ref": "Qwen3-4B-Q4_K_M", "id": "Qwen3-4B-Q4_K_M", "name": "Qwen3-4B-Q4_K_M", "kind": "chat", "bytes": 2500000000, "pc": "here", "loaded": false}]}' },
  { method: 'GET', path: '/staff', tick: 'staff', what: 'The staff: id, name, role, and the model each starts on (a "ref" from /models, or null).',
    answer: '{"staff": [{"id": "ab12cd34", "name": "Fern", "role": "writer", "model": "Qwen3-4B-Q4_K_M", "pc": "here"}]}' },
  { method: 'POST', path: '/chat', tick: 'chat', what: 'Asks one member of staff and waits for the whole answer (it can take minutes). It waits its turn like a person\'s message. Leave "chat" out to start a new chat; send the "chat" id from an earlier answer to carry on a chat this key started.',
    request: '{"staff": "ab12cd34", "message": "Write two lines about the sea."}',
    answer: '{"chat": "0123456789ab", "answer": "...", "model": "Qwen3-4B-Q4_K_M on this PC"}' },
  { method: 'POST', path: '/staff', tick: 'staffCreate', what: 'Creates a member of staff. "model" must be a "ref" from /models; "role" is a role id TOMLIN knows (leave it out for the default role).',
    request: '{"name": "Fern", "role": "writer", "model": "Qwen3-4B-Q4_K_M"}',
    answer: '{"ok": true, "id": "ab12cd34"}' },
  { method: 'POST', path: '/staff/change', tick: 'staffChange', what: 'Changes a member of staff: any of name, role, model ("model" must be a "ref" from /models).',
    request: '{"id": "ab12cd34", "name": "Fern B", "model": "Qwen3-4B-Q4_K_M"}',
    answer: '{"ok": true}' },
  { method: 'POST', path: '/staff/delete', tick: 'staffDelete', ask: 'always', what: 'Deletes a member of staff (their chats are kept).',
    request: '{"id": "ab12cd34"}',
    answer: '{"ok": true}' },
  { method: 'POST', path: '/models/download', tick: 'download', ask: 'over 10 GB', what: 'Adds a download from Hugging Face to the downloads list of this PC ("pc" left out or "here") or a linked PC, to the drive TOMLIN picks. "name" is one of the sizes in that repo: leave it out and the answer (400) lists them.',
    request: '{"repo": "owner/Model-GGUF", "name": "Model-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true, "name": "Model-Q4_K_M", "bytes": 2500000000, "pc": "here"}' },
  { method: 'POST', path: '/models/load', tick: 'modelLoad', what: 'Loads a model ("model" is its "id" from /models) on this PC or a linked PC. It answers once the load has started.',
    request: '{"model": "Qwen3-4B-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true, "state": "loading"}' },
  { method: 'POST', path: '/models/free', tick: 'modelLoad', what: 'Frees a loaded model on this PC (refused while it is answering). For a linked PC, leave "model" out: that PC frees the models nobody is using.',
    request: '{"model": "Qwen3-4B-Q4_K_M", "pc": "here"}',
    answer: '{"ok": true}' },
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
  const needs = tick ? `tick "${tick.id}" (${tick.label})${r.ask === 'always' ? ', and Allow on screen every time' : r.ask ? ', and Allow on screen when it is over 10 GB' : ''}` : 'any key';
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
    '- 401 "expired_key": the key has ended; the person gives it more days in the Apps window.',
    `- 403 "paused_key": "${PAUSED_WORDS}" The person switches it on again there.`,
    '- 403 "no_tick": the key has not got the tick this route needs. 403 "pc_not_allowed": the key may not use that PC. 403 "guest_link": a PC linked with a guest pass never carries app calls.',
    `- 429 "too_many_calls": over the key's calls a minute (${DEFAULT_PER_MINUTE} unless the person picked another number); the answer has "wait" in seconds and a Retry-After header.`,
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
    `The key: I make one for this app in TOMLIN (Tools, Apps, Make a key) and it is shown once. Read it from an environment variable or a settings file that is not committed; in examples write ${KEY_PLACEHOLDER}. Never print it, log it or put it in the code.`,
    ...rulesLines(base, KEY_PLACEHOLDER),
    '',
    'Before you write code, tell me which ticks and which PCs the app needs, so I can make its key with only those.',
  ].join('\n');
}
