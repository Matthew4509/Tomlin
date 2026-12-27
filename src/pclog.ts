// One way to name a PC in the log: the name its card shows, then the mode it was started in, in brackets:
// "Shed tower [USB stick]", "Shed tower [Debian]", "Office PC [Windows]". One box can start Windows, its installed
// Debian or a TOMLIN USB stick, and each is a TOMLIN of its own at the same address (another link, src/jobrun/links.ts
// remember): the mode says which one a line is about. Before this, one box was its card's name in transfer and chat
// lines and "USB node" (the name the stick gave itself) in power and storage lines on the same day. Only log lines use
// it: the card, page and chat words stay as they are.
// The mode is what the PC says of itself (its hello's `boot`, 2.4 on). From an older TOMLIN, what its hello already
// said: the Linux update door is set up on a live stick only, the NVIDIA fix door on a PC with Debian installed only,
// and its clock part says Windows. Nothing else is guessed: "[mode not said]". Tested in test/pclog.test.ts.
import { existsSync } from 'node:fs';
import { pcShown } from './brains.ts';
import { givenModels, givenNames } from './pcnames.ts';

export type BootMode = 'stick' | 'debian' | 'windows' | 'linux' | 'mac';

const WORDS: Record<BootMode, string> = { stick: 'USB stick', debian: 'Debian', windows: 'Windows', linux: 'Linux', mac: 'Mac' };
/** What the log says of a PC that did not say how it started (an older TOMLIN). */
export const NOT_SAID = 'mode not said';

/** The can words of those doors (src/linuxupdate.ts LINUX_CAN, src/nvfix.ts NVFIX_CAN; test/pclog.test.ts holds them equal). */
export const STICK_DOOR_CAN = 'linux-update';
export const DEBIAN_DOOR_CAN = 'nvidia-fix';

/** A mode as a hello or the settings file has it; undefined for anything else. */
export const cleanBoot = (v: unknown): BootMode | undefined => (typeof v === 'string' && Object.hasOwn(WORDS, v) ? (v as BootMode) : undefined);

/** The mode in the log's words ("USB stick"), or "mode not said". */
export const bootWords = (b: unknown): string => WORDS[cleanBoot(b) as BootMode] ?? NOT_SAID;

/** The mode a linked PC's hello says: its own word, else what an older TOMLIN's hello said already; undefined when it did not say. */
export function bootOfHello(h: { boot?: unknown; can?: unknown; usb?: unknown; clock?: { os?: unknown } | null } | null | undefined): BootMode | undefined {
  const said = cleanBoot(h?.boot);
  if (said) return said;
  const can = Array.isArray(h?.can) ? (h.can as unknown[]) : [];
  if (can.includes(STICK_DOOR_CAN)) return 'stick';
  if (can.includes(DEBIAN_DOOR_CAN)) return 'debian';
  if (h?.usb !== true && h?.clock?.os === 'windows') return 'windows';
  return undefined;
}

/**
 * How this PC started: a TOMLIN node config (src/usbnode.ts, TOMLIN_USB_NODE) on a live system is a USB stick (Debian's
 * live boot mounts /run/live/medium, as tools/usbnode/start.sh tells them apart), on an installed one Debian; else the
 * system. Pure, for tests; bootHere() is this PC's.
 */
export function bootFrom(o: { platform: NodeJS.Platform; nodeConfig: boolean; live: boolean }): BootMode {
  if (o.platform === 'win32') return 'windows';
  if (o.platform === 'darwin') return 'mac';
  if (o.platform === 'linux' && o.nodeConfig) return o.live ? 'stick' : 'debian';
  return 'linux';
}

let here: BootMode | null = null;
/** This PC's mode (read once). */
export function bootHere(): BootMode {
  const file = process.env.TOMLIN_USB_NODE;
  here ??= bootFrom({ platform: process.platform, nodeConfig: !!file && existsSync(file), live: existsSync(process.env.TOMLIN_STICK_ROOT || '/run/live/medium') });
  return here;
}

type Pc = { id: string; name: string; url: string; computer?: string; boot?: unknown };

/** The linked PCs the names are told apart among (the settings' remotes): set at start by src/server/core.ts. */
let linked: () => Pc[] = () => [];
export const setLogPcs = (from: () => Pc[]): void => {
  linked = from;
};

/** A linked PC's name as its card shows it: the name given there, else the make and model typed there, else its own (told apart from a twin). */
export function cardName(r: Pc, remotes: Pc[] = linked()): string {
  return pcShown(r, remotes);
}

/** A linked PC in a log line: "HP EliteDesk 800 G1 SFF [USB stick]". `boot`: the mode, when the caller has it fresher than `r`. */
export function pcLog(r: Pc, boot: unknown = r.boot, remotes?: Pc[]): string {
  return `${cardName(r, remotes)} [${bootWords(boot)}]`;
}

/** A PC by id ('here': this PC, as hereLog), as pcLog; `name` (and no mode said) when it is not linked here any more. */
export function pcLogId(id: string, name: string): string {
  if (id === 'here') return hereLog();
  const r = linked().find(x => x.id === id);
  return r ? pcLog(r) : `${name || 'A linked PC'} [${NOT_SAID}]`;
}

/** This PC in a log line, as its card shows it ("My PC" when it has no name there), with its own mode. */
export function hereLog(): string {
  return `${givenNames.get('here') || givenModels.get('here') || 'My PC'} [${bootWords(bootHere())}]`;
}

/** The modes hosts said in their hellos to this node, by link (in memory: said again at every hello). */
const hostBoots = new Map<string, BootMode>();
/** A host's hello said its mode (an older host says none, and an earlier word is then forgotten). */
export function sawHostBoot(key: string, boot: unknown): void {
  const b = cleanBoot(boot);
  if (b) hostBoots.set(key, b);
  else hostBoots.delete(key);
}
/** A host (a PC this node works for) in this node's log: the name it is linked under here, and its mode. */
export function hostLog(who: { hash: string; name: string }): string {
  return `${who.name || 'A linked PC'} [${bootWords(hostBoots.get(who.hash))}]`;
}
