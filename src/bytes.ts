// Sizes in words, one set of rules for every page and log line: GB means 2^30 bytes (as Windows shows sizes), a size
// below 0 shows as 0. No imports, so any file can use it without starting a home (src/server/core.ts re-exports
// gbText for the files that already take it from there). Tests: test/bytes.test.ts.

export const GB = 2 ** 30;
export const MB = 2 ** 20;

/** One decimal: "0.4 GB", "12.3 GB". */
export const gbText = (n: number) => `${(Math.max(0, n) / GB).toFixed(1)} GB`;

/** Whole from 10 GB, one decimal under: "9.5 GB", "13 GB". The short form for lists of models and drives. */
export const gbShort = (n: number) => {
  const b = Math.max(0, n);
  return `${(b / GB).toFixed(b >= 10 * GB ? 0 : 1)} GB`;
};

/** GB with one decimal from 1 GB, whole MB under it (at least 1 MB): "1.5 GB", "240 MB". */
export const gbOrMb = (n: number) => (n >= GB ? gbText(n) : `${Math.max(1, Math.round(n / MB))} MB`);
