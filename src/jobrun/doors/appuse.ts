// What an app on a linked host says it uses on this PC (src/appuse.ts APP_USE_DOOR, 2.4.2): the host's app holds this PC
// for its own work and reports it, so this PC's lock screen says so under "TOMLIN is using", and this PC's log has it
// too. A host's door only: a guest never gets here (doorRefusal allows only GUEST_DOORS; it is in HOST_ONLY_DOORS).
import { cleanUse } from '../../appreserve.ts';
import { appUseWords, endAppUse, noteAppUse } from '../../appuse.ts';
import { log } from '../../log.ts';
import type { Door } from './door.ts';

export const appUse: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  const { workerJson } = n;
  if (guest) return workerJson(res, 403, { error: 'a guest pass does not allow that.', guest: 'refused' });
  const app = typeof body.app === 'string' ? body.app.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) : '';
  if (!app) return workerJson(res, 400, { error: 'Which app: "app".' });
  const from = who.name || 'The host';
  if (body.ended === true) {
    if (endAppUse(from, app)) log.info('apps', `${app} (from ${from}) stopped saying what it uses here (its hold ended).`);
    return workerJson(res, 200, { ok: true });
  }
  const u = cleanUse(body, Date.now());
  if ('error' in u) return workerJson(res, 400, { error: u.error });
  const line = { ...u, app, from };
  if (noteAppUse(line) !== 'same') log.info('apps', `${appUseWords(line)} on this PC.`);
  return workerJson(res, 200, { ok: true });
};
