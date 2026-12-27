// The /v1 pass-through (src/server/panes.ts openAiChat) names the model that really answered: a program that asked for a
// name TOMLIN does not have ("gpt-3.5-turbo", the default of many OpenAI clients) is answered by the main chat model, and
// the answer's `model` field, in its one JSON body or in each streamed chunk, says which one. Tested in
// test/p2g2-picks.test.ts.

/**
 * A model on a linked PC, by the ref TOMLIN names it with (src/brains.ts: "remote:<PC id>" or "remote:<PC id>:<model>", as
 * GET /api/staff shows it). /v1 reaches only the models loaded on this PC, so such a name is refused, not answered here by
 * another model.
 */
export const linkedModel = (name: string): boolean => name.startsWith('remote:');

/** One JSON object's text with its `model` set to `id`; anything that is not an object with a `model` is left as it is. */
function named(json: string, id: string): string {
  try {
    const o = JSON.parse(json) as unknown;
    if (!o || typeof o !== 'object' || Array.isArray(o) || !('model' in o)) return json;
    return JSON.stringify({ ...(o as Record<string, unknown>), model: id });
  } catch {
    return json;
  }
}

/**
 * Rewrites the runner's answer as it streams. `stream` (text/event-stream): each whole `data: {...}` line is rewritten as
 * it comes, and a part line waits for the rest of it. Otherwise (one JSON body) the body is held and rewritten at end().
 */
export function modelNamer(id: string, stream: boolean): { push: (text: string) => string; end: () => string } {
  let held = '';
  const line = (l: string) => {
    const m = /^(data:\s?)(\{.*\})(\r?)$/.exec(l);
    return m ? `${m[1]}${named(m[2], id)}${m[3]}` : l;
  };
  return {
    push(text) {
      held += text;
      if (!stream) return '';
      const cut = held.lastIndexOf('\n');
      if (cut < 0) return '';
      const done = held.slice(0, cut + 1);
      held = held.slice(cut + 1);
      return done.split('\n').map(line).join('\n');
    },
    end() {
      const rest = held;
      held = '';
      return stream ? line(rest) : named(rest, id);
    },
  };
}
