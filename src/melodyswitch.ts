// "Melody on startup" switched from the admin PC, on a linked Bootable USB stick: no new mint to change Mint's tick.
// The stick's own copy of TOMLIN runs as a plain user and the stick's medium is read-only, so its tomlin-node.json (the
// minted tick) is never changed: the switch is a small file in TOMLIN's home in the stick's persistent part
// (TOMLIN_STATE/home/melody, "on" or "off": TOMLIN_STATE itself is root's, made so by the start script), written here
// and read by the start script (tools/usbnode/start.sh melody_wanted) as root at the next start, before the minted tick;
// a stick minted again drops it. A start script older than the switch reads no such file: the node then says it cannot
// take the switch (its hello's melody.can), and the card says to update the stick.
// One door, for the admin PC the stick was minted for only (the link made with its admin key), with the PIN check of a
// turn-off (src/poweroff.ts); never a guest's (src/guestpass.ts HOST_ONLY_DOORS). The door is in
// src/jobrun/doors/melody.ts, the admin PC's side in src/jobrun/melodyhost.ts; tested in test/melodyswitch.test.ts.
import { randomBytes } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

export const MELODY_DOOR = '/worker/melody-set';
/** In a stick's hello "can" when its start script reads the switch and the switch would be kept. */
export const MELODY_CAN = 'melody-set';
/** The line a start script that reads the switch carries (tools/usbnode/start.sh): looked for in the one that runs. */
export const MELODY_MARK = 'tomlin:melody-switch';
/** The switch's file, in TOMLIN's home in the stick's persistent part (TOMLIN_STATE/home, the plain user's). */
export const MELODY_FILE = 'melody';
/** Why the switch is not taken: the stick's start script is older than the switch. */
export const REMINT = 'Update the stick to switch this from here';
/** Why the switch is not taken: the stick's minted start script is older than the melody, so it hands no tune on to an update's. */
export const NO_TUNE = 'This stick was minted before Melody on startup, so it cannot play it: mint it again to have it';
/** Why the switch is not taken: the stick keeps nothing over a power-off, so the switch would be forgotten. */
export const NOT_KEPT = 'This stick keeps nothing over a power-off, so the switch would be forgotten: mint it again, or make it in Rufus with a persistent partition';
/** The hover text of the switch on the admin PC's card. */
export const MELODY_ABOUT = 'Plays a short tune on successful startup, or an error beep if there is an issue';

/** What a stick says of its melody in its hello: on or off at its next start, and whether it takes the switch (why not, when not). */
export interface MelodyHello {
  on: boolean;
  can: boolean;
  why?: string;
}

/** The switch as its file holds it: "on", "off", or null (no file, or anything else: the minted tick decides). */
export function overrideOf(text: string | null | undefined): 'on' | 'off' | null {
  const w = String(text ?? '').split(/\r?\n/)[0]!.trim();
  return w === 'on' || w === 'off' ? w : null;
}

/**
 * What the stick says: the switch when it is set, else Mint's tick; and whether it takes the switch. `startSh` is the
 * text of the start script that runs at its next start (null: not read); `kept` what its start script found it keeps
 * over a power-off (src/memlog.ts KEPT_AS: live, file, none; '' when not said); `tune` whether the tune itself is there
 * for it (the minted start script carries tune.sh and hands it on to an update's start script: one minted before the
 * melody does neither).
 */
export function melodyNow(d: { minted: boolean; override: 'on' | 'off' | null; startSh: string | null; kept: string; tune: boolean }): MelodyHello {
  const on = d.override ? d.override === 'on' : d.minted;
  if (!d.startSh?.includes(MELODY_MARK)) return { on, can: false, why: REMINT };
  if (!d.tune) return { on, can: false, why: NO_TUNE };
  if (d.kept === 'none') return { on, can: false, why: NOT_KEPT };
  return { on, can: true };
}

/** A stick's melody as its hello said it, made safe; null when it said nothing (another PC, or an older TOMLIN). */
export function cleanMelody(raw: unknown): MelodyHello | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.on !== 'boolean') return null;
  const can = o.can === true;
  const why = typeof o.why === 'string' ? o.why.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) : '';
  return { on: o.on, can, ...(!can ? { why: why || REMINT } : {}) };
}

/**
 * Writes the switch beside its file and renames it over it: a power cut leaves the old switch or the new one, never half
 * of one. Each write has a name of its own beside it, so two quick switches never rename one another's away: the last
 * one kept is the one said last.
 */
export async function writeSwitch(file: string, on: boolean): Promise<void> {
  const part = `${file}.${randomBytes(4).toString('hex')}.new`;
  try {
    await writeFile(part, on ? 'on\n' : 'off\n');
    await rename(part, file);
  } catch (e) {
    await rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

type Pin = { ok: true } | { status: number; error: string };

export interface MelodySideDeps {
  /** This PC was started from a TOMLIN stick. */
  stick: () => boolean;
  pcName: () => string;
  /** The link is the one made with the admin key this stick was minted with. */
  admin: (key: string) => boolean;
  /** The app lock PIN as typed on the host, or that link's host PIN; a stick's admin link passes with none (src/jobrun/node.ts usbAdminCheck). */
  pinCheck: (pin: unknown, who: string, host?: { pin: unknown; link: string | undefined }) => Promise<Pin>;
  /** What it says now. */
  now: () => Promise<MelodyHello>;
  /** Writes the switch (atomically). */
  write: (on: boolean) => Promise<void>;
  /** A line for this PC's log. */
  noted?: (line: string) => void;
}

/** The node's door: the answer for one request from a linked PC. Never throws. */
export function melodySide(d: MelodySideDeps) {
  return async (body: Record<string, unknown>, who: { key: string; name: string; link?: string }): Promise<{ status: number; json: Record<string, unknown> }> => {
    const name = d.pcName();
    if (!d.stick()) return { status: 404, json: { error: `"${name}" is not started from a TOMLIN USB stick: Melody on startup is a stick's only.` } };
    if (typeof body.on !== 'boolean') return { status: 400, json: { error: 'Say on or off.' } };
    if (!d.admin(who.key)) return { status: 403, json: { error: `"${name}" takes this only from the admin PC it was minted for (the link made with its admin key).` } };
    const now = await d.now().catch(() => null);
    if (!now?.can) return { status: 409, json: { error: `"${name}": ${now?.why ?? REMINT}.` } };
    const pin = await d.pinCheck(body.appPin, who.key, body.hostPin !== undefined ? { pin: body.hostPin, link: who.link } : undefined);
    if ('error' in pin) return { status: pin.status, json: { error: `"${name}" ${pin.error}.`, needPin: pin.status === 403 } };
    try {
      await d.write(body.on);
    } catch (e) {
      return { status: 500, json: { error: `"${name}" could not keep the switch (${String((e as Error).message).slice(0, 200)}).` } };
    }
    d.noted?.(`"${who.name}" turned Melody on startup ${body.on ? 'on' : 'off'} for this stick: from its next start.`);
    return { status: 200, json: { said: `Melody on startup is ${body.on ? 'on' : 'off'} for "${name}". Takes effect at its next start.`, on: body.on } };
  };
}
