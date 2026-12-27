// The room for one round's tool results in an answer that uses MCP tools (Q5). With 24 rounds a long build could fill
// the context in one round of big reads before the fold (src/workfold.ts) can help: each round's results together get
// at most ROUND_ROOM_SHARE of the room the context has left after the chat, and never more than ROUND_ROOM_MAX letters
// (the advice of 25 Dec 2026, T13). Every call still runs: a call that changed something (a Blender script, a save)
// has done it, so only what comes back is cut, with a note saying so. Plain parts, tested in test/roundroom.test.ts.

/** The share of the context's room left after the chat that one round's results may take. */
export const ROUND_ROOM_SHARE = 0.7;
/** The most letters one round's results may take, however big the context. */
export const ROUND_ROOM_MAX = 60_000;
/** The least, however full the chat: a round always gets the start of what came back. */
export const ROUND_ROOM_MIN = 2000;
/** What a result is cut to when the round's room is used up already: enough to say whether it worked. */
export const ROUND_ROOM_LEAST = 400;

/** The room for one round's results, from the letters the context has left after the chat. */
export const roundRoom = (left: number): number => Math.max(ROUND_ROOM_MIN, Math.min(ROUND_ROOM_MAX, Math.floor(Math.max(0, left) * ROUND_ROOM_SHARE)));

/** Put after a result cut to fit its round. */
export const roundCutNote = (size: number): string =>
  `\n\n[TOMLIN: cut here. This round's tool results came to more than the room for them (${size.toLocaleString('en-GB')} letters a round), so the rest of this one is not shown. The call itself ran. If you need the rest, ask for a smaller part of it in the next round.]`;

/** Counts the letters of each round's results and cuts the one that goes past the room, and any after it. */
export class RoundRoom {
  readonly size: number;
  private round = -1;
  private used = 0;
  constructor(size: number) {
    this.size = size;
  }

  /** `text` as it may go back in round `round` (0 the first): whole while the round has room, else cut with a note. */
  fit(round: number, text: string): string {
    if (round !== this.round) {
      this.round = round;
      this.used = 0;
    }
    const left = this.size - this.used;
    if (text.length <= left) {
      this.used += text.length;
      return text;
    }
    const note = roundCutNote(this.size);
    const keep = Math.max(ROUND_ROOM_LEAST, left - note.length);
    // A short result goes whole even past the room: cutting it would save nothing.
    if (keep + note.length >= text.length) {
      this.used += text.length;
      return text;
    }
    const out = `${text.slice(0, keep).trimEnd()}${note}`;
    this.used += out.length;
    return out;
  }
}
