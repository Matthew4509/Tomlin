/**
 * The names the person gave linked PCs on their PC cards, by PC id, as last read or written (src/pcprofile.ts keeps it
 * filled; read at start by src/server/core.ts). src/brains.ts pcLabels says a PC by it everywhere (the chat's bar, its
 * lines, the log), so one PC is not "Worker PC" in a chat and "Z820" on its card (seen 23 Dec 2026). Its own file, so
 * what reads it does not load the picture code.
 */
export const givenNames = new Map<string, string>();

/**
 * The make and model typed for a PC on its card, by PC id (kept as givenNames is). The card shows it as the PC's name
 * when no name was given (public/home.js pcName), so the log's name for a PC (src/pclog.ts) does too.
 */
export const givenModels = new Map<string, string>();
