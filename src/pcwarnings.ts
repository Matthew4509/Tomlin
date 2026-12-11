// A PC's recent warnings, for the warning sign at the top right of its window: the WARN and ERROR lines of its log,
// newest first (at most 10), and each kind once with what it means in plain words and what to try. A PC that stops
// for a few seconds every half hour (another program holding the disk, often antivirus) showed nothing anywhere but
// in its log; this puts it where the person looks. Pure: the server reads the log and passes the lines.

/** One kind of warning: its name, what it means, and what to try. */
export interface WarningKind {
  kind: string;
  title: string;
  means: string;
  count: number;
}

export interface PcWarnings {
  /** The newest warnings first, at most `most`. */
  lines: { at: string; level: 'WARN' | 'ERROR'; text: string; kind: string }[];
  /** Each kind found, most frequent first. */
  kinds: WarningKind[];
  /** How many warning lines there were in what was read (the list shows the newest only). */
  total: number;
}

/** "14:11:06 WARN [slow] text": the time, level, category and text of a log line; null for any other line. */
const LINE = /^(\d{2}:\d{2}:\d{2}) (WARN|ERROR) \[([^\]]+)\] (.*)$/;

const KINDS: { kind: string; test: (cat: string, text: string) => boolean; title: string; means: string }[] = [
  {
    kind: 'freeze',
    test: cat => cat === 'slow',
    title: 'TOMLIN stopped answering for a while',
    means: 'For those seconds TOMLIN on this PC answered nobody: not its page, not linked PCs. When it says it was waiting (no processor time), another program was holding the disk, most often antivirus scanning or updating. Coming back on a rhythm (every half hour, say) points to a scheduled scan or update. Try: exclude TOMLIN\'s folders (its data folder, its models folder and its program folder) from the antivirus, or move its scans to a quiet time.',
  },
  {
    kind: 'card',
    // Only a real lost device (src/faults.ts faultWords: 'lost the graphics chip ... (Vulkan "device lost")', or the
    // runner's own vk::DeviceLostError): a Vulkan load fault names "the graphics chip" too, and is a model fault.
    test: (_cat, text) => /lost the graphics chip|device ?lost|DEVICE_LOST|\bTDR\b/i.test(text),
    title: 'The graphics card driver reset',
    means: 'The model runner lost the graphics card while a model was loaded (the driver reset, "device lost"). It often means the model and its context did not fit the card, or this card and driver cannot run that model. Try: a smaller context, a smaller model, fewer layers on the card (the model\'s gear), or a newer card driver.',
  },
  {
    kind: 'model',
    test: cat => cat === 'chat model' || cat === 'runner fault' || cat === 'runner',
    title: 'A model stopped or did not load',
    means: 'A model runner stopped on its own or a model would not start. The line says what the runner said. Try: load it again; if it keeps happening, a smaller context or another runner (Models, Model runners).',
  },
  {
    kind: 'disk',
    test: cat => cat === 'disk',
    title: 'A drive is low on space',
    means: 'A drive TOMLIN keeps data or models on is nearly full. Windows and programs start to fail when a drive is full. Try: delete models you do not use (Models), or move them to another drive.',
  },
  {
    kind: 'link',
    test: (cat, text) => /serving a linked PC|link|node/i.test(cat) || /linked PC/i.test(text),
    title: 'Work for a linked PC went wrong',
    means: 'An answer or a request for another PC did not finish. The line says why. Usually the other PC stopped asking, or the model stopped part-way.',
  },
];
const OTHER = { kind: 'other', title: 'Other warnings', means: 'Something TOMLIN noted as not right. The line says what happened.' };

/** The kind of one warning line by its category and words. */
export function kindOf(cat: string, text: string): string {
  return KINDS.find(k => k.test(cat, text))?.kind ?? OTHER.kind;
}

/**
 * The warnings in `lines` (oldest first, as a log is read): newest first, at most `most`, with each kind explained once.
 * `day` is put before each time when given ("2026-12-07 14:11:06"), so lines from two days read apart.
 */
export function pcWarnings(lines: string[], o: { most?: number; day?: string } = {}): PcWarnings {
  const most = o.most ?? 10;
  const found: PcWarnings['lines'] = [];
  for (const l of lines) {
    const m = LINE.exec(l);
    if (!m) continue;
    found.push({ at: o.day ? `${o.day} ${m[1]}` : m[1], level: m[2] as 'WARN' | 'ERROR', text: m[4].trim(), kind: kindOf(m[3], m[4]) });
  }
  const counts = new Map<string, number>();
  for (const f of found) counts.set(f.kind, (counts.get(f.kind) ?? 0) + 1);
  const kinds = [...counts].sort((a, b) => b[1] - a[1]).map(([kind, count]) => {
    const k = KINDS.find(x => x.kind === kind) ?? OTHER;
    return { kind, title: k.title, means: k.means, count };
  });
  return { lines: found.reverse().slice(0, most), kinds, total: found.length };
}
