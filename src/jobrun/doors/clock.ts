// The network clock's door (src/clocksync.ts CLOCK_DOOR, answered by src/jobrun/clocknode.ts).
import type { Door } from './door.ts';

// The admin PC sets this PC's clock to its own time (src/clocksync.ts, K2): only as this PC's owner chose for "clock
// outdate sync [auto]", only a strictly checked time. A host's door: a guest never gets here (doorRefusal allows only
// GUEST_DOORS; it is in HOST_ONLY_DOORS), nor a peer (src/peerlink.ts PEER_DOORS does not name it); refused here again.
export const clockSet: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  const { workerJson } = n;
  if (guest) return workerJson(res, 403, { error: 'a guest pass does not allow that.', guest: 'refused' });
  const a = await n.clockHere.door(body, { name: who.name });
  return workerJson(res, a.status, a.json);
};
