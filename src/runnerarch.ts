// Which kinds of model (GGUF general.architecture, "qwen4exp") a llama.cpp runner reads: each name llama.cpp knows is
// kept in its library (llama.dll, libllama.so) as a plain string ending in a zero byte, so a name not found there is a
// kind that runner cannot load ("unknown model architecture"). The Hugging Face download page marks such a model.
// Plain: the library's bytes and the names to look for are handed in (src/server/runnerlatest.ts reads the files).

const printable = (c: number) => c >= 0x20 && c <= 0x7e;

/**
 * The names of `candidates` found in a library's bytes, each as a whole string: the name, then a zero byte, with no
 * letter or other printable character just before it (so "bert" is not found inside "nomic-bert" or "roberta").
 */
export function archsIn(bytes: Uint8Array, candidates: Iterable<string>): Set<string> {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found = new Set<string>();
  for (const name of new Set(candidates)) {
    if (!name || !/^[\x21-\x7e]+$/.test(name)) continue;
    const want = Buffer.from(`${name}\0`, 'latin1');
    for (let at = buf.indexOf(want); at >= 0; at = buf.indexOf(want, at + 1)) {
      if (at === 0 || !printable(buf[at - 1])) {
        found.add(name);
        break;
      }
    }
  }
  return found;
}

/**
 * Whether no runner here reads a model of kind `arch`: false when the kind is not known, or when no runner's library
 * could be read (nothing is said then, rather than something wrong).
 */
export function noRunnerReads(arch: string | undefined, read: Set<string>[]): boolean {
  if (!arch || !read.length) return false;
  return !read.some(s => s.has(arch));
}
