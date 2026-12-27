// What a PC is, in words a person would call it: its maker and model ("HP EliteDesk 800 G1 SFF"), read once at start,
// and a name suggested from it when a PC is linked ("HP EliteDesk 800 G1 SFF 24 GB"), or from its processor, RAM and
// card when the maker gives none. Linux: /sys/class/dmi/id (readable by every user, so a stick's plain user reads it).
// Windows: Win32_ComputerSystem. The maker's placeholders ("To Be Filled By O.E.M.") count as nothing. Tested in
// test/pcmake.test.ts.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** What may be in a PC's name here (as a link cleans a node's name, src/jobrun/linking.ts). */
const clean = (s: unknown, max = 60) => [...String(s ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}_ .'-]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();

/** A maker's placeholder, or a word that says nothing on its own. */
const EMPTY = /^(to be filled( by o\.?e\.?m\.?)?|system (product name|manufacturer|version)|default string|not applicable|none|n\/?a|o\.?e\.?m\.?|x\.x|0|123456789|unknown|.*\bto be filled\b.*)$/i;

/** The makers whose short name a model often already starts with. */
const SHORT: [RegExp, string][] = [[/^hewlett[- ]packard$/i, 'HP'], [/^hp(inc\.?| inc\.?)?$/i, 'HP'], [/^dell( inc\.?)?$/i, 'Dell'], [/^lenovo$/i, 'Lenovo'], [/^asustek computer inc\.?$/i, 'ASUS'], [/^micro-star international.*$/i, 'MSI'], [/^gigabyte technology.*$/i, 'Gigabyte'], [/^fujitsu.*$/i, 'Fujitsu'], [/^acer$/i, 'Acer']];

/**
 * Maker and model as one phrase: the maker's short name before the model, unless the model already starts with it
 * ("HP" + "HP EliteDesk 800 G1 SFF" = "HP EliteDesk 800 G1 SFF"). '' when neither says anything.
 */
export function makeOf(vendorRaw: unknown, productRaw: unknown): string {
  let vendor = clean(vendorRaw, 40);
  const product = clean(productRaw, 60);
  if (EMPTY.test(vendor)) vendor = '';
  for (const [re, short] of SHORT) if (re.test(vendor)) vendor = short;
  const model = EMPTY.test(product) ? '' : product;
  if (!model) return '';
  return vendor && !model.toLowerCase().startsWith(vendor.toLowerCase()) ? `${vendor} ${model}` : model;
}

let made = '';
let read: Promise<string> | null = null;

/** This PC's maker and model, as last read ('' until read, or when it says nothing). */
export const makeNow = () => made;

/** Reads this PC's maker and model once (later calls give the same answer). */
export function readMake(): Promise<string> {
  read ??= new Promise<string>(resolve => {
    if (process.platform === 'linux') {
      const f = (n: string) => {
        try {
          return readFileSync(`/sys/class/dmi/id/${n}`, 'utf8').trim();
        } catch {
          return '';
        }
      };
      return resolve(makeOf(f('sys_vendor'), f('product_name')));
    }
    if (process.platform !== 'win32') return resolve('');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$c = Get-CimInstance Win32_ComputerSystem; "$($c.Manufacturer)`n$($c.Model)"'], { windowsHide: true, timeout: 20_000 }, (e, out) => {
      const [v, m] = e ? ['', ''] : String(out).split(/\r?\n/);
      resolve(makeOf(v, m));
    });
  }).then(m => (made = m));
  return read;
}

const GB = 2 ** 30;

/** A processor's name, short ("Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz" -> "Core i5-4570"). */
export function shortCpu(name: unknown): string {
  return clean(String(name ?? '').replace(/\((R|TM)\)/gi, '').replace(/\s*@.*$/, '').replace(/\bCPU\b|\bProcessor\b|\d+-Core\b/gi, '').replace(/^(Intel|AMD)\s+/i, ''), 30);
}

/** A card's name, short ("NVIDIA Quadro K1200" -> "Quadro K1200"). */
const shortCard = (name: unknown) => clean(String(name ?? '').replace(/^(NVIDIA|AMD|Intel\(R\)|Intel)\s+/i, '').replace(/\s*\(.*\)$/, ''), 24);

/**
 * The name to offer for a PC just linked, from what its hello says: its maker and model with its RAM ("HP EliteDesk 800
 * G1 SFF 24 GB"), else its processor, RAM and first card ("Core i5-4570 24 GB Quadro K1200"). At most 40 characters (a
 * PC's name); '' when the hello says too little.
 */
export function suggestName(h: { memory?: unknown; cpu?: unknown } | null | undefined): string {
  const m = (h?.memory && typeof h.memory === 'object' ? h.memory : {}) as { make?: unknown; ram?: { total?: unknown }; cards?: { list?: { name?: unknown; total?: unknown }[] }; gpu?: { name?: unknown } | null };
  const ram = Math.round((Number(m.ram?.total) || 0) / GB);
  const ramWords = ram > 0 ? `${ram} GB` : '';
  const fit = (parts: string[]) => {
    let out = '';
    for (const p of parts.filter(Boolean)) {
      const next = out ? `${out} ${p}` : p;
      if (next.length > 40) break;
      out = next;
    }
    return out;
  };
  const make = clean(m.make, 40);
  if (make) return fit([make, ramWords]);
  const cpu = shortCpu((h?.cpu as { name?: unknown } | undefined)?.name);
  const card = m.cards?.list?.[0]?.name ?? m.gpu?.name;
  return cpu || ramWords ? fit([cpu, ramWords, card ? shortCard(card) : '']) : '';
}
