// Server-Sent Events as TOMLIN writes them: one event is "event: <name>\ndata: <JSON>\n\n". `frame` makes one,
// `write` sends one, and `reader` reads them back from a stream's pieces (a piece may end part-way through an event).

/** One event's text. */
export const frame = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/** Writes one event to a stream (a ServerResponse, or anything with write). */
export const write = (res: { write(chunk: string): unknown }, event: string, data: unknown): unknown => res.write(frame(event, data));

/** Feeds pieces of a stream in; calls `on` with each whole event (a comment line such as ": still working" is passed over). */
export function reader(on: (event: string, data: unknown) => void): (piece: string) => void {
  let held = '';
  return piece => {
    held += piece;
    for (let i = held.indexOf('\n\n'); i >= 0; i = held.indexOf('\n\n')) {
      const block = held.slice(0, i);
      held = held.slice(i + 2);
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (data !== undefined) on(/^event: ([\w-]+)/m.exec(block)?.[1] ?? 'message', JSON.parse(data));
    }
  };
}
