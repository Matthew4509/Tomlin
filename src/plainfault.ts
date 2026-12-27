// A fault from the file system or the network, in plain words: what a model, a downloads list or a chat line shows
// instead of the bare code and the full path (EBUSY: resource busy or locked, open 'C:\...'; "terminated"; "fetch
// failed"). Found by the stress tests of 5 Dec 2026 (FILES-S2, S7, S10, DL-S12, CHAT-S7b). The code is kept in brackets
// at the end, for whoever reads a log.

const WORDS: Record<string, string> = {
  EBUSY: 'another program has the file open; try again once it lets go',
  EPERM: 'Windows does not allow it (the file may be read-only, or held by another program)',
  EACCES: 'Windows does not allow it (the file may be read-only, or held by another program)',
  ENOENT: 'it is not there, or its name is not one Windows allows',
  EEXIST: 'a file of that name was being made at the same moment; try again',
  ENOSPC: 'the disk is full: free up some space, then try again',
  ENAMETOOLONG: 'the name or its path is too long for Windows',
  EMFILE: 'too many files are open at once; try again in a moment',
  ENOTDIR: 'a part of that path is a file, not a folder',
  EISDIR: 'that is a folder, not a file',
  ENOTEMPTY: 'that folder is not empty',
  EINVAL: 'that name is not one Windows allows',
  ECONNRESET: 'the connection was cut part way',
  ECONNREFUSED: 'nothing answered there',
  ETIMEDOUT: 'it did not answer in time',
  EPIPE: 'the connection was cut part way',
  UND_ERR_SOCKET: 'the connection was cut part way',
  UND_ERR_CONNECT_TIMEOUT: 'it did not answer in time',
};

/** Bare network words Node gives with no code: what they mean. */
const BARE: [RegExp, string][] = [
  [/^terminated$/i, 'the connection was cut part way'],
  [/^fetch failed$/i, 'the connection could not be made or was cut'],
  [/^other side closed$/i, 'the connection was cut part way'],
  [/^(This operation was aborted|The operation was aborted\.?)$/i, 'it was stopped'],
];

/** The code of a fault: its own, or its cause's (fetch wraps the network's). */
function codeOf(e: unknown): string {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const c = typeof x?.code === 'string' ? x.code : typeof x?.cause?.code === 'string' ? x.cause.code : '';
  return c;
}

/**
 * The fault in plain words: a known code or bare network word becomes a sentence (with the code kept in brackets);
 * anything else is its own message, with any full Windows or Linux path in it cut to the file's name.
 */
export function plainFault(e: unknown): string {
  const message = String((e as Error)?.message ?? e ?? '').trim();
  const code = codeOf(e) || (/^(E[A-Z]{3,}|UND_ERR_[A-Z_]+)\b/.exec(message)?.[1] ?? '');
  if (code && WORDS[code]) return `${WORDS[code]} (${code})`;
  for (const [re, words] of BARE) if (re.test(message)) return words;
  return withoutPaths(message) || 'it did not work, and said nothing about why';
}

/**
 * A message with every full path in it cut to its last part ('C:\Users\x\TOMLIN\a.txt' -> 'a.txt'). A Windows path
 * may hold spaces (D:\My Notes\notes.txt): a quoted one runs to its closing quote, an unquoted one to a
 * quote, the line's end or ": ", and its last part then ends at its file type ("notes.txt is missing" keeps "is
 * missing" as words).
 */
export function withoutPaths(text: string): string {
  return text
    .replace(/(['"]?)([A-Za-z]:\\(?:(?!: )[^'"\n])*)\1/g, (_all, quote: string, path: string) => {
      const last = path.slice(path.lastIndexOf('\\') + 1);
      if (quote) return `"${last.trim()}"`;
      const named = /^(.*?\.[A-Za-z0-9]{1,8})(?=[,;:)]?(?:\s|$)|\.(?:\s|$))/.exec(last)?.[1];
      const name = (named ?? last).replace(/[\s,.;)]+$/, '');
      return `"${name}"${last.slice(name.length)}`;
    })
    .replace(/'?\/(?:[^/'"\s]+\/)+([^/'"\s]+)'?/g, '"$1"');
}
