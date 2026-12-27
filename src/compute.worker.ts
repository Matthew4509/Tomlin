// One thread of a compute job (src/compute.ts runs one per thread, with its memory limits and a time limit). It is
// given the module's bytes and its input, and nothing else. `limits`: the PBKDF2 and answer limits src/compute.ts sets.
import { parentPort, workerData } from 'node:worker_threads';
import * as c from 'node:crypto';

const { wasm, input, thread, threads, initial, maximum, limits } = workerData as {
  // The module compiled once in the main thread (src/compute.ts compiled), so instantiate gives an Instance.
  wasm: WebAssembly.Module;
  input: Uint8Array;
  thread: number;
  threads: number;
  // In 64 KB pages, worked out by src/compute.ts memoryPages.
  initial: number;
  maximum: number;
  limits: { native: number; max: number; output: number };
};
const post = (m: unknown) => parentPort?.postMessage(m);
const memory = new WebAssembly.Memory({ initial, maximum });
const mem = () => Buffer.from(memory.buffer);
const at = (p: number, n: number) => mem().subarray(p >>> 0, (p >>> 0) + (n >>> 0));
const put = (p: number, b: Buffer) => { b.copy(mem(), p >>> 0); };
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const big = (b: Buffer) => BigInt('0x' + b.toString('hex'));
const ecdh = c.createECDH('secp256k1');
// PBKDF2: up to limits.native HMAC rounds (iterations x 64-byte blocks) in one native call, which terminate() cannot
// break; past that one HMAC at a time, so a thread stopped at its time limit ends between two of them.
const pbkdf2 = (pw: Buffer, salt: Buffer, iter: number, len: number) => {
  if (!len) return Buffer.alloc(0);
  const blocks = Math.ceil(len / 64);
  if (iter * blocks <= limits.native) return c.pbkdf2Sync(pw, salt, iter, len, 'sha512');
  const key = c.createSecretKey(pw);
  const out = Buffer.alloc(blocks * 64);
  const n = Buffer.alloc(4);
  for (let b = 1; b <= blocks; b++) {
    n.writeUInt32BE(b);
    let u = c.createHmac('sha512', key).update(salt).update(n).digest();
    const t = out.subarray((b - 1) * 64, b * 64);
    u.copy(t);
    for (let i = 1; i < iter; i++) {
      u = c.createHmac('sha512', key).update(u).digest();
      for (let k = 0; k < 64; k++) t[k] ^= u[k];
    }
  }
  return out.subarray(0, len);
};
const crypto = {
  sha256: (p: number, n: number, o: number) => put(o, c.createHash('sha256').update(at(p, n)).digest()),
  sha512: (p: number, n: number, o: number) => put(o, c.createHash('sha512').update(at(p, n)).digest()),
  ripemd160: (p: number, n: number, o: number) => put(o, c.createHash('ripemd160').update(at(p, n)).digest()),
  hmac_sha512: (kp: number, kn: number, dp: number, dn: number, o: number) => put(o, c.createHmac('sha512', Buffer.from(at(kp, kn))).update(at(dp, dn)).digest()),
  pbkdf2_sha512: (pp: number, pn: number, sp: number, sn: number, iter: number, o: number, on: number) => {
    // The output must land inside the module's own memory: refused at once, never worked out first and cut short.
    if ((o >>> 0) + (on >>> 0) > memory.buffer.byteLength) throw new Error('pbkdf2_sha512: its output (' + (on >>> 0) + ' bytes at ' + (o >>> 0) + ') runs past the end of the module\'s ' + memory.buffer.byteLength + ' bytes');
    put(o, pbkdf2(Buffer.from(at(pp, pn)), Buffer.from(at(sp, sn)), Math.max(1, Math.min(iter >>> 0, limits.max)), on >>> 0));
  },
  secp256k1_pub: (k: number, o: number) => { try { ecdh.setPrivateKey(Buffer.from(at(k, 32))); put(o, ecdh.getPublicKey(null, 'compressed')); return 1; } catch { return 0; } },
  secp256k1_tweak_add: (k: number, t: number, o: number) => { const a = big(Buffer.from(at(t, 32))); if (a >= N) return 0; const s = (a + big(Buffer.from(at(k, 32)))) % N; if (s === 0n) return 0; put(o, Buffer.from(s.toString(16).padStart(64, '0'), 'hex')); return 1; },
};
const env = { memory, abort: () => { throw new Error('the module stopped itself (abort)'); } };
WebAssembly.instantiate(wasm, { env, crypto }).then(instance => {
  const x = instance.exports as { input: (n: number) => number; run: (p: number, n: number, thread: number, threads: number) => number };
  const p = x.input(input.length) >>> 0;
  put(p, Buffer.from(input));
  const o = x.run(p, input.length, thread, threads) >>> 0;
  const n = mem().readUInt32LE(o);
  if (n > limits.output) throw new Error('its answer is over 1 MB');
  post({ out: Buffer.from(at(o + 4, n)).toString('base64') });
}).catch((e: unknown) => post({ error: String((e && (e as Error).message) || e).slice(0, 300), link: e instanceof WebAssembly.LinkError }));
