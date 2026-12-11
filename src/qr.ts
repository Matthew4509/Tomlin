// A small QR code encoder, written from the QR code standard (ISO/IEC 18004), with no dependencies.
// It makes byte-mode (UTF-8) codes at error correction level M, versions 1 to 10, which is plenty
// for an https address that a phone scans off the Settings page.

// Error correction blocks at level M for versions 1 to 10, from the standard's table:
// [EC codewords per block, blocks in group 1, data codewords per group 1 block, blocks in group 2, data codewords per group 2 block].
const BLOCKS_M: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
];

// Centre rows/columns of the alignment patterns for versions 1 to 10 (version 1 has none).
const ALIGN: ReadonlyArray<readonly number[]> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

const MAX_VERSION = 10;
const EC_LEVEL_M = 0b00; // the two error correction level bits the format info uses for M

// ---- Galois field GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D) ----

const EXP = new Uint8Array(512); // EXP[i] = 2^i, doubled in length so products need no modulo
const LOG = new Uint8Array(256); // LOG[EXP[i]] = i
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

// The Reed-Solomon generator polynomial (x - 2^0)(x - 2^1)...(x - 2^(n-1)), highest power first,
// as plain field values. The leading coefficient is always 1.
export function rsGenerator(n: number): number[] {
  let poly = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j]; // times x
      next[j + 1] ^= gfMul(poly[j], EXP[i]); // times 2^i (minus is plus in this field)
    }
    poly = next;
  }
  return poly;
}

// The n error correction codewords for a block of data codewords: the remainder of
// data * x^n divided by the generator polynomial.
export function rsEncode(data: readonly number[], n: number): number[] {
  const gen = rsGenerator(n);
  const rem = new Array<number>(n).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let i = 0; i < n; i++) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

// ---- Format and version information (BCH codes) ----

// Remainder of value (already shifted up) divided by the BCH generator, bit by bit.
function bchRemainder(value: number, generator: number): number {
  const genBits = generator.toString(2).length;
  let v = value;
  while (v.toString(2).length >= genBits) {
    v ^= generator << (v.toString(2).length - genBits);
  }
  return v;
}

// The 15 format bits for error correction level M and a mask (0 to 7): 5 data bits, 10 BCH bits,
// then XORed with 101010000010010 so the result is never all zeros.
export function formatBits(mask: number): number {
  const data = (EC_LEVEL_M << 3) | mask;
  return ((data << 10) | bchRemainder(data << 10, 0b10100110111)) ^ 0b101010000010010;
}

// The 18 version bits for versions 7 and up: 6 bits of version number and 12 BCH bits.
export function versionBits(version: number): number {
  return (version << 12) | bchRemainder(version << 12, 0b1111100100101);
}

// ---- Choosing a version and building the codewords ----

function dataCapacity(version: number): number {
  const [, g1, d1, g2, d2] = BLOCKS_M[version - 1];
  return g1 * d1 + g2 * d2;
}

// The bits a byte-mode segment needs: 4 mode bits, the count (8 bits up to version 9, 16 from 10), the bytes.
function segmentBits(version: number, byteCount: number): number {
  return 4 + (version <= 9 ? 8 : 16) + 8 * byteCount;
}

// The smallest version (1 to 10) whose level-M data capacity holds the text as UTF-8.
export function qrVersion(text: string): number {
  const bytes = new TextEncoder().encode(text).length;
  for (let v = 1; v <= MAX_VERSION; v++) {
    if (segmentBits(v, bytes) <= dataCapacity(v) * 8) return v;
  }
  throw new Error('That is too long for a QR code.');
}

// The data codewords: mode, count, bytes, up to 4 zero terminator bits, zero bits to a byte
// boundary, then the pad bytes 11101100 and 00010001 in turn until the capacity is full.
function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const capacityBits = dataCapacity(version) * 8;
  const bits: number[] = [];
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacityBits - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) put(pad, 8);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
    out.push(byte);
  }
  return out;
}

// Splits the data into its blocks, adds each block's EC codewords, and interleaves them
// column by column: all blocks' first data codewords, then their second, ..., then the EC codewords the same way.
function finalCodewords(data: number[], version: number): number[] {
  const [ecLen, g1, d1, g2, d2] = BLOCKS_M[version - 1];
  const blocks: number[][] = [];
  let at = 0;
  for (let i = 0; i < g1 + g2; i++) {
    const len = i < g1 ? d1 : d2;
    blocks.push(data.slice(at, at + len));
    at += len;
  }
  const ecBlocks = blocks.map((b) => rsEncode(b, ecLen));
  const out: number[] = [];
  const longest = Math.max(d1, d2);
  for (let i = 0; i < longest; i++) {
    for (const b of blocks) if (i < b.length) out.push(b[i]);
  }
  for (let i = 0; i < ecLen; i++) {
    for (const b of ecBlocks) out.push(b[i]);
  }
  return out;
}

// ---- The matrix ----

type Grid = { size: number; dark: boolean[][]; reserved: boolean[][] };

function newGrid(size: number): Grid {
  const make = (): boolean[][] => Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  return { size, dark: make(), reserved: make() };
}

// Sets a function module (one that is not data), so data placement and masking leave it alone.
function setFn(g: Grid, row: number, col: number, isDark: boolean): void {
  g.dark[row][col] = isDark;
  g.reserved[row][col] = true;
}

// A 7x7 finder pattern with its top-left at (row, col), plus the white separator round it.
function drawFinder(g: Grid, row: number, col: number): void {
  for (let r = -1; r <= 7; r++) {
    for (let c = -1; c <= 7; c++) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || cc < 0 || rr >= g.size || cc >= g.size) continue;
      const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const ring = r === 0 || r === 6 || c === 0 || c === 6;
      const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
      setFn(g, rr, cc, inside && (ring || core));
    }
  }
}

// A 5x5 alignment pattern centred on (row, col).
function drawAlignment(g: Grid, row: number, col: number): void {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      setFn(g, row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
    }
  }
}

// Places the 15 format bits twice: round the top-left finder, and split between the
// bottom-left and top-right finders. Bit 0 is the least significant.
function drawFormat(g: Grid, mask: number): void {
  const bits = formatBits(mask);
  const bit = (i: number): boolean => ((bits >>> i) & 1) === 1;
  const n = g.size;
  // First copy: column 8 going down from the top (skipping the timing row), then row 8 going left.
  for (let i = 0; i <= 5; i++) setFn(g, i, 8, bit(i));
  setFn(g, 7, 8, bit(6));
  setFn(g, 8, 8, bit(7));
  setFn(g, 8, 7, bit(8));
  for (let i = 9; i <= 14; i++) setFn(g, 8, 14 - i, bit(i));
  // Second copy: row 8 from the right edge going left, then column 8 at the bottom going down.
  for (let i = 0; i <= 7; i++) setFn(g, 8, n - 1 - i, bit(i));
  for (let i = 8; i <= 14; i++) setFn(g, n - 15 + i, 8, bit(i));
  // The dark module, always dark, beside the bottom-left finder.
  setFn(g, n - 8, 8, true);
}

// Places the 18 version bits (versions 7 and up) in the two 6x3 blocks by the top-right and bottom-left finders.
function drawVersion(g: Grid, version: number): void {
  if (version < 7) return;
  const bits = versionBits(version);
  for (let i = 0; i < 18; i++) {
    const isDark = ((bits >>> i) & 1) === 1;
    const a = g.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    setFn(g, b, a, isDark); // top-right block
    setFn(g, a, b, isDark); // bottom-left block
  }
}

// Every pattern that is not data: finders, timing lines, alignment patterns, and space for format/version info.
function drawFunctionPatterns(g: Grid, version: number): void {
  const n = g.size;
  for (let i = 0; i < n; i++) {
    setFn(g, 6, i, i % 2 === 0);
    setFn(g, i, 6, i % 2 === 0);
  }
  drawFinder(g, 0, 0);
  drawFinder(g, 0, n - 7);
  drawFinder(g, n - 7, 0);
  const centres = ALIGN[version - 1];
  for (const r of centres) {
    for (const c of centres) {
      // Skip the three that would sit on a finder pattern.
      const onFinder = (r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6);
      if (!onFinder) drawAlignment(g, r, c);
    }
  }
  drawFormat(g, 0); // reserves the format areas; the real bits go in once the mask is chosen
  drawVersion(g, version);
}

// Lays the codeword bits in the zigzag the standard sets: two columns at a time from the right edge,
// going up then down, skipping the vertical timing column. Left-over modules (remainder bits) stay light.
function placeData(g: Grid, codewords: number[]): void {
  const n = g.size;
  let bitIndex = 0;
  const total = codewords.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < n; step++) {
      const row = upward ? n - 1 - step : step;
      for (let k = 0; k < 2; k++) {
        const col = right - k;
        if (g.reserved[row][col]) continue;
        if (bitIndex < total) {
          g.dark[row][col] = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex++;
        }
      }
    }
    upward = !upward;
  }
}

// The eight mask conditions; where one is true the data module is flipped.
function maskHits(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: return (row + col) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return col % 3 === 0;
    case 3: return (row + col) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5: return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6: return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    default: return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
  }
}

function applyMask(g: Grid, mask: number): void {
  for (let r = 0; r < g.size; r++) {
    for (let c = 0; c < g.size; c++) {
      if (!g.reserved[r][c] && maskHits(mask, r, c)) g.dark[r][c] = !g.dark[r][c];
    }
  }
}

// The standard's four penalty rules; the mask with the lowest total is used.
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const at = (horizontal: boolean, line: number, i: number): boolean => (horizontal ? m[line][i] : m[i][line]);
  for (const horizontal of [true, false]) {
    for (let line = 0; line < n; line++) {
      // Rule 1: five or more of the same colour in a row scores 3, plus 1 for each one past five.
      let run = 1;
      for (let i = 1; i <= n; i++) {
        if (i < n && at(horizontal, line, i) === at(horizontal, line, i - 1)) {
          run++;
        } else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      // Rule 3: dark-light-dark-dark-dark-light-dark with four light modules on either side scores 40.
      for (let i = 0; i + 11 <= n; i++) {
        const s = Array.from({ length: 11 }, (_, k) => at(horizontal, line, i + k));
        const core = [true, false, true, true, true, false, true];
        const before = s.slice(0, 4).every((x) => !x) && core.every((x, k) => s[4 + k] === x);
        const after = core.every((x, k) => s[k] === x) && s.slice(7).every((x) => !x);
        if (before) score += 40;
        if (after) score += 40;
      }
    }
  }
  // Rule 2: each 2x2 block of one colour scores 3.
  for (let r = 0; r + 1 < n; r++) {
    for (let c = 0; c + 1 < n; c++) {
      const v = m[r][c];
      if (m[r][c + 1] === v && m[r + 1][c] === v && m[r + 1][c + 1] === v) score += 3;
    }
  }
  // Rule 4: 10 for each full 5% step the dark share is away from 50%.
  let dark = 0;
  for (const row of m) for (const x of row) if (x) dark++;
  const percent = (dark * 100) / (n * n);
  const below = Math.floor(percent / 5) * 5;
  score += Math.min(Math.abs(below - 50), Math.abs(below + 5 - 50)) / 5 * 10;
  return score;
}

// The full encode: the chosen version and mask, and the finished matrix (true = dark), indexed [row][column].
export function qrEncode(text: string): { version: number; mask: number; matrix: boolean[][] } {
  const version = qrVersion(text);
  const bytes = new TextEncoder().encode(text);
  const codewords = finalCodewords(dataCodewords(bytes, version), version);
  const base = newGrid(17 + 4 * version);
  drawFunctionPatterns(base, version);
  placeData(base, codewords);
  let best: { mask: number; matrix: boolean[][]; score: number } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const g: Grid = { size: base.size, dark: base.dark.map((r) => r.slice()), reserved: base.reserved };
    applyMask(g, mask);
    drawFormat(g, mask);
    const score = penalty(g.dark);
    if (best === null || score < best.score) best = { mask, matrix: g.dark, score };
  }
  const chosen = best as { mask: number; matrix: boolean[][] };
  return { version, mask: chosen.mask, matrix: chosen.matrix };
}

// The QR matrix for the text, true = dark, indexed [row][column], without the quiet zone.
export function qrMatrix(text: string): boolean[][] {
  return qrEncode(text).matrix;
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// A self-contained SVG of the code: white background, the dark modules as one black path,
// a quiet zone of `margin` modules (4 by default) and `module` pixels per module (4 by default).
export function qrSvg(text: string, opts: { module?: number; margin?: number; label?: string } = {}): string {
  const matrix = qrMatrix(text);
  const unit = opts.module !== undefined && opts.module > 0 ? opts.module : 4;
  const margin = opts.margin !== undefined && opts.margin >= 0 ? Math.floor(opts.margin) : 4;
  const span = matrix.length + 2 * margin;
  const px = span * unit;
  const label = escapeXml(opts.label ?? 'QR code');
  // One horizontal run of dark modules becomes one rectangle in the path, in module units.
  let d = '';
  matrix.forEach((row, r) => {
    let c = 0;
    while (c < row.length) {
      if (!row[c]) { c++; continue; }
      const start = c;
      while (c < row.length && row[c]) c++;
      d += `M${start + margin} ${r + margin}h${c - start}v1h${start - c}z`;
    }
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${span} ${span}" ` +
    `role="img" aria-label="${label}" shape-rendering="crispEdges">` +
    `<rect width="${span}" height="${span}" fill="#ffffff"/>` +
    `<path d="${d}" fill="#000000"/></svg>`
  );
}
