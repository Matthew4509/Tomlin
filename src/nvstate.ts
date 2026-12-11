// L29: a Bootable USB stick's NVIDIA driver, as its start script left it in /run/tomlin-node/nvidia/state (loaded,
// building, secureboot, failed, offline: tools/usbnode/start.sh). It was shown only on the stick's own screen and in its
// setup log, which nobody sees on a PC with no screen plugged in (2 Dec 2026). The stick
// now says it in its hello, and its window on the admin PC says what it means and what to do.
import { readFile } from 'node:fs/promises';

export const NV_STATE_FILE = '/run/tomlin-node/nvidia/state';
// restart: on a PC with Debian installed (tools/usbnode/install.sh), the driver is in but its desktop holds the card
// with nouveau until it starts again.
export const NV_STATES = ['loaded', 'building', 'secureboot', 'failed', 'offline', 'restart'] as const;
export type NvState = (typeof NV_STATES)[number];

/** A state as read or received: one of NV_STATES, else ''. */
export const cleanNvState = (x: unknown): NvState | '' => {
  const s = typeof x === 'string' ? x.trim() : '';
  return (NV_STATES as readonly string[]).includes(s) ? (s as NvState) : '';
};

/** What it means and what to do, in plain words ('' for none). */
export function nvWords(state: unknown): string {
  switch (cleanNvState(state)) {
    case 'loaded': return "NVIDIA's driver is in: the card is used.";
    case 'building': return "NVIDIA's driver is being built on it (10 to 20 minutes, once). TOMLIN there restarts by itself to use the card.";
    case 'secureboot': return "Secure Boot is on, so NVIDIA's driver cannot load and the card is not used. To use it: start that PC, open its firmware settings (the key its first screen shows, often F10, F2 or Del), turn Secure Boot off, save, and start it from the stick again.";
    case 'failed': return "Building NVIDIA's driver failed on it. It is tried again after 7 days, or at once on a stick minted again; its setup log on the stick says why.";
    case 'restart': return "NVIDIA's driver is installed on it, but its desktop still holds the card. Restart that PC once to use the card.";
    case 'offline': return "NVIDIA's driver is not on the stick yet, and there was no network to fetch it. Start that PC once with a network cable plugged in.";
    default: return '';
  }
}

let kept: NvState | '' = '';
let readAt = 0;
let reading = false;

/** The state as last read, read again in the background every 30 s: never waited for (a hello has 3 s). */
export function nvStateNow(file = NV_STATE_FILE): NvState | '' {
  if (!reading && Date.now() - readAt > 30_000) {
    reading = true;
    readFile(file, 'utf8')
      .then(t => (kept = cleanNvState(t)), () => (kept = ''))
      .finally(() => {
        readAt = Date.now();
        reading = false;
      });
  }
  return kept;
}
