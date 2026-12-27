// Doors of the network door for what this PC keeps for a linked PC: where an answer asked with a request id is,
// "taken" and Stop (src/outbox.ts), its tally of the work done for that PC, its agents, and its log.
import { cleanRid } from '../../outbox.ts';
import { askLog } from '../../log.ts';
import { agentDoor } from '../../agentdoor.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';

// The outbox (src/outbox.ts): where an answer asked with a request id is (still working, finished, or not here),
// "taken" once that PC has it, and Stop pressed there. Open while this PC's owner uses it ("away"): only collecting.
export const result: Door = async (c, n) => {
  const { res, body, who, keys } = c;
  const { workerJson, keepOf, lockOf } = n;
  const rid = cleanRid(body.rid);
  if (!rid) return workerJson(res, 400, { error: 'no request id was sent.' });
  const w = await n.box.where(keepOf(who), rid, lockOf(keys));
  return w ? workerJson(res, 200, w) : workerJson(res, 404, { gone: true, error: `"${n.shareState.name}" does not have that answer: it was restarted before the answer was finished, or the answer waited more than three days.` });
};

// This PC's own log of the work it did for that PC, per project (2.0.40 on): that PC's final tally (src/meter.ts).
export const usage: Door = async (c, n) => {
  const { res, who } = c;
  const { workerJson, keepOf } = n;
  return workerJson(res, 200, { rows: d.ledgerRows(`for-${keepOf(who)}`) });
};

// This PC's agents (src/server/agents.ts): only the admin PC sets them on a node (D6), and collects their reports.
export const agents: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf } = n;
  // The link it came on: a job saved over it ends with it (AJ3).
  const got = await agentDoor.handle(body, { keep: keepOf(who), hosts: agentDoor.hostLinks() ?? [] });
  return workerJson(res, got.status, got.body);
};

// This PC's log, its last lines: today's, or one of the days kept (day), only those with a word in them (find). A test
// across PCs is checked from the main PC (3 Nov: Max mode's refusals were only on this PC). The log holds no chat's
// words, prompts or file text (src/log.ts).
export const logDoor: Door = async (c, n) => {
  const { res, body } = c;
  const { workerJson } = n;
  const got = askLog({ lines: body.lines, day: body.day, find: body.find });
  return workerJson(res, 'error' in got ? 400 : 200, got);
};

export const taken: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf } = n;
  for (const rid of (Array.isArray(body.rids) ? body.rids : []).slice(0, 100).map(cleanRid)) if (rid) await n.box.take(keepOf(who), rid);
  return workerJson(res, 200, { ok: true });
};

export const stop: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf } = n;
  const rid = cleanRid(body.rid);
  // Stopped while it waited in the line and its connection dropped: the place kept for it is let go now (N6).
  if (rid && n.line.letGo(keepOf(who), rid)) n.lineKick();
  return workerJson(res, 200, { stopped: rid ? await n.box.stop(keepOf(who), rid) : false });
};
