// Settings, Allow remote connections: the link to the person's own TOMLIN OS (src/remoterun.ts does the work; the
// spec is docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md). This PC only dials out: nothing here opens a port, and the
// home-network guards are not touched. Off unless switched on at this PC.
// The remote door (src/remotedoor.ts) is the Tailscale tab's: 127.0.0.1:8743, open only while that tab is switched on,
// with the same PIN as the link.
import { hostname } from 'node:os';
import { log } from '../log.ts';
import { RemoteRunner, RemoteSaid, remoteNameOf } from '../remoterun.ts';
import { REMOTE_DOOR_PORT, RemoteDoor } from '../remotedoor.ts';
import { PORT, VERSION, type Routes, chats, json, store } from './core.ts';
import { shareState } from '../jobrun/node.ts';
import { Tailscale, type TailscaleView, TAILSCALE_DOWNLOAD, runTailscale } from '../tailscale.ts';
import { qrSvg } from '../qr.ts';

const FILE = 'remote-link.json';
/** Whether the Tailscale tab is switched on: {on}. */
const DOOR_FILE = 'remote-door.json';
/** The door's port: 8743 (TOMLIN_REMOTE_DOOR_PORT moves it for the tests, like TOMLIN_PORT). */
const DOOR_PORT = Number(process.env.TOMLIN_REMOTE_DOOR_PORT) || REMOTE_DOOR_PORT;

/**
 * Not switched on in a release yet: Settings shows the tile greyed ("Coming soon"), the link and the door never start
 * and these routes answer that it is not available. Set to true when it ships. TOMLIN_REMOTE_LINK=on turns it on for
 * its own tests (nothing in the app sets it).
 */
export const REMOTE_READY = false;
export const remoteOn = (): boolean => REMOTE_READY || process.env.TOMLIN_REMOTE_LINK === 'on';
export const REMOTE_SOON = 'Allow remote connections is coming in a later version: it cannot be switched on yet.';

export const remote = new RemoteRunner({
  read: () => store.readJson<unknown>(FILE, {}),
  write: state => store.writeJson(FILE, state),
  fetch: (url, init) => fetch(url, init),
  // As any program on this PC: by TOMLIN's own address, so the app lock and every other guard answer as they always do.
  local: (path, init) => fetch(`http://127.0.0.1:${PORT}${path}`, init),
  name: () => remoteNameOf(shareState.name, hostname()),
  version: VERSION,
  fault: (where, error) => log.error(where, error),
});

export const door = new RemoteDoor({
  guard: remote,
  chats: {
    list: () => chats.list(),
    get: id => chats.get(id),
    create: who => chats.create(who),
    lines: id => chats.lines(id),
    change: (id, f) => store.changeChat(chats.file(id), f),
  },
  local: (path, init) => fetch(`http://127.0.0.1:${PORT}${path}`, init),
  name: () => remoteNameOf(shareState.name, hostname()),
  version: VERSION,
  fault: (where, error) => log.error(where, error),
});

const doorWanted = async (): Promise<boolean> => (await store.readJson<{ on?: unknown }>(DOOR_FILE, {}))?.on === true;

/** The person's own Tailscale app, through its command line (src/tailscale.ts). */
export const tailscale = new Tailscale(runTailscale, DOOR_PORT);
/** Tailscale is asked at most every few seconds (the page asks every 3), and at once after a change. */
let tsSeen: { at: number; v: TailscaleView } | null = null;
async function tailscaleNow(fresh = false): Promise<TailscaleView> {
  if (fresh || !tsSeen || Date.now() - tsSeen.at > 5000) tsSeen = { at: Date.now(), v: await tailscale.view() };
  return tsSeen.v;
}

/**
 * Opens or shuts the door to match: open only while remote is available, the Tailscale tab is on, Tailscale is
 * connected, and nothing on this PC is shared publicly with Funnel. Gives why it is shut when the tab is on ('' else).
 */
async function syncDoor(fresh = false): Promise<string> {
  if (!remoteOn() || !(await doorWanted())) {
    await door.close();
    return '';
  }
  // "Allow remote connections" off: nothing outside the home reaches this PC, the door included.
  if (!(await remote.view()).on) {
    await door.close();
    return 'Allow remote connections is off.';
  }
  const t = await tailscaleNow(fresh);
  if (!t.running || t.funnel) {
    await door.close();
    return t.said;
  }
  await door.open(DOOR_PORT).catch(() => undefined);
  return '';
}

/** While the door is open, Funnel is looked for every minute: switched on, the door shuts at once. */
const funnelWatch = setInterval(() => {
  if (door.view().open) void syncDoor(true).catch(e => log.error('remote door', e));
}, 60_000);
funnelWatch.unref();

const remoteView = async () => {
  const shut = await syncDoor();
  const t = await tailscaleNow();
  return {
    ...(await remote.view()),
    door: { on: await doorWanted(), ...door.view(), shut },
    tailscale: { ...t, download: TAILSCALE_DOWNLOAD, qr: t.serving && t.address ? qrSvg(t.address, { label: `QR code of ${t.address}` }) : '' },
  };
};

export const remoteGet: Routes = {
  '/api/remote': async ({ res }) => (remoteOn() ? json(res, 200, await remoteView()) : json(res, 409, { error: REMOTE_SOON, soon: true })),
};

/** Each change answers with the whole page's view: the link, the door and Tailscale. */
const full = async (change: Promise<unknown>) => {
  await change;
  return remoteView();
};

export const remotePost: Routes = {
  '/api/remote': async ({ res, b }) => {
    if (!remoteOn()) return json(res, 409, { error: REMOTE_SOON, soon: true });
    try {
      if (b.action === 'on') return json(res, 200, await full(remote.setOn(b.on === true)));
      if (b.action === 'link') return json(res, 200, await full(remote.link(b.address, b.code, b.guard, b.secret)));
      if (b.action === 'guard') return json(res, 200, await full(remote.setGuard(b.guard, b.secret)));
      if (b.action === 'newcode') return json(res, 200, await full(remote.newHomeCode()));
      if (b.action === 'allow') return json(res, 200, await full(remote.allowAgain()));
      if (b.action === 'remove') return json(res, 200, await full(remote.remove()));
      if (b.action === 'test') return json(res, 200, await full(remote.test(b.address)));
      if (b.action === 'door') {
        // The Tailscale tab, on or off. Off: the door, its opened apps and its chats shut at once, and Tailscale stops
        // sharing it. On: the door opens, then Tailscale shares it on the person's own network (never publicly).
        if (b.on !== true) {
          await door.close();
          await store.writeJson(DOOR_FILE, { on: false });
          await tailscale.unshare().catch(e => log.error('tailscale', e));
          tsSeen = null;
          return json(res, 200, await remoteView());
        }
        if (!(await remote.view()).pinSet) throw new RemoteSaid('Set a PIN or password first: a phone must type it each time it opens TOMLIN.');
        await store.writeJson(DOOR_FILE, { on: true });
        const shut = await syncDoor(true);
        try {
          if (shut) throw new Error(shut);
          await tailscale.share();
        } catch (e) {
          await door.close();
          await store.writeJson(DOOR_FILE, { on: false });
          tsSeen = null;
          throw new RemoteSaid((e as Error).message);
        }
        tsSeen = null;
        return json(res, 200, await remoteView());
      }
      return json(res, 400, { error: 'That is not something this page can ask.' });
    } catch (e) {
      if (e instanceof RemoteSaid) return json(res, 409, { error: e.message });
      throw e;
    }
  },
};

/** At the app's start: the link carries on if it was switched on and linked; the door opens if its tab was on. */
export const startRemote = async (): Promise<void> => {
  if (!remoteOn()) return;
  await syncDoor(true).catch(e => log.error('remote door', e));
  await remote.start();
};
