// The transport the app hands to the door client (src/door.ts). React Native's fetch gives a reply only when it has
// all come, so a chat would show nothing until the whole answer was written; its XMLHttpRequest fires progress with
// the reply's text so far, so each new piece is handed on as it arrives. No Origin header is sent (the door refuses
// any ask that carries one: only web pages send it).
import type { Transport } from './door';

export const xhrTransport: Transport = ask =>
  new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    let seen = 0;
    let settled = false;
    const stop = () => x.abort();
    const finish = (f: () => void) => {
      if (settled) return;
      settled = true;
      ask.signal?.removeEventListener('abort', stop);
      f();
    };
    /** Hands on the text that came since the last time. */
    const flush = () => {
      const text = x.responseText ?? '';
      if (text.length <= seen) return;
      const piece = text.slice(seen);
      seen = text.length;
      ask.onText?.(piece);
    };
    x.open('POST', ask.url);
    x.setRequestHeader('content-type', 'application/json');
    x.responseType = 'text';
    if (ask.timeoutMs) x.timeout = ask.timeoutMs;
    if (ask.onText) x.onprogress = flush;
    x.onload = () => finish(() => {
      if (ask.onText) flush();
      resolve({ status: x.status, text: x.responseText ?? '' });
    });
    x.onerror = () => finish(() => reject(new Error('The network failed.')));
    x.ontimeout = () => finish(() => reject(new Error('No answer in time.')));
    x.onabort = () => finish(() => {
      const e = new Error('Stopped.');
      e.name = 'AbortError';
      reject(e);
    });
    if (ask.signal?.aborted) return finish(() => {
      const e = new Error('Stopped.');
      e.name = 'AbortError';
      reject(e);
    });
    ask.signal?.addEventListener('abort', stop);
    x.send(ask.body);
  });
