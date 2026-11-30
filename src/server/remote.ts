// Settings, Allow remote connections: the link to the person's own TOMLIN OS (src/remoterun.ts does the work; the
// spec is docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md). This PC only dials out: nothing here opens a port, and the
// home-network guards are not touched. Off unless switched on at this PC.
import { hostname } from 'node:os';
import { log } from '../log.ts';
import { RemoteRunner, RemoteSaid, remoteNameOf } from '../remoterun.ts';
import { PORT, VERSION, type Routes, json, store } from './core.ts';
import { shareState } from '../jobrun/node.ts';

const FILE = 'remote-link.json';

/**
 * Not switched on in a release yet: Settings shows the tile greyed ("Coming soon"), the link never starts and these
 * routes answer that it is not available. Set to true when it ships. TOMLIN_REMOTE_LINK=on turns it on for its own
 * tests only (nothing in the app sets it).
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

export const remoteGet: Routes = {
  '/api/remote': async ({ res }) => (remoteOn() ? json(res, 200, await remote.view()) : json(res, 409, { error: REMOTE_SOON, soon: true })),
};

export const remotePost: Routes = {
  '/api/remote': async ({ res, b }) => {
    if (!remoteOn()) return json(res, 409, { error: REMOTE_SOON, soon: true });
    try {
      if (b.action === 'on') return json(res, 200, await remote.setOn(b.on === true));
      if (b.action === 'link') return json(res, 200, await remote.link(b.address, b.code, b.guard, b.secret));
      if (b.action === 'guard') return json(res, 200, await remote.setGuard(b.guard, b.secret));
      if (b.action === 'newcode') return json(res, 200, await remote.newHomeCode());
      if (b.action === 'allow') return json(res, 200, await remote.allowAgain());
      if (b.action === 'remove') return json(res, 200, await remote.remove());
      return json(res, 400, { error: 'That is not something this page can ask.' });
    } catch (e) {
      if (e instanceof RemoteSaid) return json(res, 409, { error: e.message });
      throw e;
    }
  },
};

/** At the app's start: carries on if it was switched on and linked. */
export const startRemote = (): Promise<void> => (remoteOn() ? remote.start() : Promise.resolve());
