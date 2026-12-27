// The Tailscale tab (PLAN-TAILSCALE.md, phase 2): TOMLIN uses the person's own Tailscale app as it is, through its
// command line. It reads whether Tailscale is installed and signed in, and this PC's private address on their
// Tailscale network; it shares the remote door (127.0.0.1:8743) there with Tailscale Serve, and takes it off again.
// Nothing is ever shared publicly: while Tailscale Funnel (public sharing) is on for anything on this PC, the door is
// refused. Everything it runs is handed in, so the tests run with a stand-in for the command line.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Runs the Tailscale command line with these arguments: what it printed, and its exit code. */
export type TailscaleRun = (args: string[]) => Promise<{ code: number; out: string }>;

export const TAILSCALE_DOWNLOAD = 'https://tailscale.com/download';

export interface TailscaleView {
  /** The Tailscale app was found on this PC. */
  installed: boolean;
  /** Signed in and connected to the person's Tailscale network. */
  running: boolean;
  /** This PC's name on their Tailscale network (z240.tailnet-name.ts.net), '' when not known. */
  host: string;
  /** The address a phone opens: https://<host>, '' when not known. */
  address: string;
  /** Tailscale Serve passes that address to the remote door now. */
  serving: boolean;
  /** Something on this PC is shared publicly with Funnel: the door is refused while it is. */
  funnel: boolean;
  /** Serve already passes the https address to something that is not the door: it is not taken over. */
  other: boolean;
  /** One plain line on how it stands. */
  said: string;
}

/** Where the Tailscale command line is: TOMLIN_TAILSCALE (the tests' stand-in), Program Files, or the PATH. */
export function tailscaleCommand(env: NodeJS.ProcessEnv = process.env): { file: string; pre: string[] } {
  const set = env.TOMLIN_TAILSCALE;
  // A stand-in written in JavaScript is run by this Node.
  if (set) return /\.m?js$/i.test(set) ? { file: process.execPath, pre: [set] } : { file: set, pre: [] };
  for (const root of [env.ProgramFiles, env['ProgramFiles(x86)']]) {
    const exe = root ? join(root, 'Tailscale', 'tailscale.exe') : '';
    if (exe && existsSync(exe)) return { file: exe, pre: [] };
  }
  return { file: process.platform === 'win32' ? 'tailscale.exe' : 'tailscale', pre: [] };
}

/** The real command line, with no shell, at most 15 seconds a call. "Not found" is exit code 127. */
export const runTailscale: TailscaleRun = args => new Promise(done => {
  const { file, pre } = tailscaleCommand();
  execFile(file, [...pre, ...args], { timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20 }, (e, stdout, stderr) => {
    const err = e as (NodeJS.ErrnoException & { code?: number | string }) | null;
    if (err?.code === 'ENOENT') return done({ code: 127, out: '' });
    done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${err ? stderr : ''}` });
  });
});

const parse = (s: string): Record<string, any> | null => {
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null;
  } catch {
    return null;
  }
};

/** A ts.net name as Tailscale gives it ("z240.tail1234.ts.net."), checked: letters, digits, dots and dashes only. */
export const cleanTsHost = (v: unknown): string => {
  const s = typeof v === 'string' ? v.trim().replace(/\.$/, '').toLowerCase() : '';
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 253 ? s : '';
};

/** What `tailscale serve status --json` says: whether 443 goes to `target`, to something else, and whether Funnel is on. */
export function readServe(raw: Record<string, any> | null, target: string): { serving: boolean; other: boolean; funnel: boolean } {
  const web = raw?.Web && typeof raw.Web === 'object' ? (raw.Web as Record<string, any>) : {};
  let serving = false;
  let other = false;
  for (const [hostPort, site] of Object.entries(web)) {
    if (!/:443$/.test(hostPort)) continue;
    const handlers = site?.Handlers && typeof site.Handlers === 'object' ? (site.Handlers as Record<string, any>) : {};
    for (const [path, h] of Object.entries(handlers)) {
      if (path === '/' && h?.Proxy === target) serving = true;
      else other = true;
    }
  }
  const allow = raw?.AllowFunnel && typeof raw.AllowFunnel === 'object' ? Object.values(raw.AllowFunnel as Record<string, unknown>) : [];
  return { serving, other, funnel: allow.some(v => v === true) };
}

export class Tailscale {
  private run: TailscaleRun;
  /** What Serve passes the address to: the remote door. */
  private target: string;

  constructor(run: TailscaleRun, doorPort: number) {
    this.run = run;
    this.target = `http://127.0.0.1:${doorPort}`;
  }

  async view(): Promise<TailscaleView> {
    const none = { installed: false, running: false, host: '', address: '', serving: false, funnel: false, other: false };
    const st = await this.run(['status', '--json']);
    if (st.code === 127) return { ...none, said: 'Tailscale is not installed on this PC.' };
    const s = parse(st.out);
    if (!s) return { ...none, installed: true, said: 'Tailscale is installed, but did not say how it is. Open the Tailscale app on this PC.' };
    const running = s.BackendState === 'Running';
    const host = cleanTsHost(s.Self?.DNSName);
    const sv = readServe(parse((await this.run(['serve', 'status', '--json'])).out), this.target);
    const said = !running ? (s.BackendState === 'NeedsLogin' ? 'Tailscale is installed, but not signed in. Sign in with the Tailscale app on this PC.' : 'Tailscale is installed, but not connected. Open the Tailscale app on this PC and connect.')
      : sv.funnel ? 'Something on this PC is shared publicly with Tailscale Funnel. TOMLIN is never shared while Funnel is on: switch Funnel off first.'
      : sv.serving ? `Shared on your Tailscale network at https://${host}.`
      : sv.other ? 'Tailscale Serve already shares something else at this PC\'s address. TOMLIN does not take it over.'
      : 'Connected to your Tailscale network. TOMLIN is not shared there.';
    return { installed: true, running, host, address: host ? `https://${host}` : '', said, ...sv };
  }

  /** Serve passes this PC's Tailscale address to the door. Refused while Funnel is on, or the address shares something else. */
  async share(): Promise<TailscaleView> {
    const v = await this.view();
    if (!v.installed || !v.running || v.funnel || v.other || !v.host) throw new Error(v.said);
    if (!v.serving) {
      const r = await this.run(['serve', '--bg', '--https=443', this.target]);
      if (r.code !== 0) throw new Error(`Tailscale did not share TOMLIN: ${r.out.trim().split('\n')[0].slice(0, 200) || `it stopped with code ${r.code}`}.`);
    }
    const after = await this.view();
    // Funnel switched on between the two looks: taken off again at once.
    if (after.funnel) {
      await this.unshare();
      throw new Error(after.said);
    }
    return after;
  }

  /**
   * Serve stops passing the address to the door (only when it is the door's: anything else is left alone). With other
   * handlers on 443 too (the person's own), only the door's "/" is taken off: "serve --https=443 off" drops them all
   * (S7-18).
   */
  async unshare(): Promise<TailscaleView> {
    const v = await this.view();
    if (v.serving) await this.run(v.other ? ['serve', '--https=443', '--set-path=/', 'off'] : ['serve', '--https=443', 'off']);
    return this.view();
  }
}
