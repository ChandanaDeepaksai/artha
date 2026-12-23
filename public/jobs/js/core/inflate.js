// Small, tolerant DEFLATE / zlib decoder (RFC 1950 / 1951). Résumé PDFs often carry a stray byte after the compressed
// data, which the browser's DecompressionStream rejects outright; this one returns everything it could read.
// Pure and synchronous, so the same code runs in browsers, Vercel functions and the test runner.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const MAX_BITS = 15;

/** Canonical Huffman table from code lengths: how many codes of each length, and the symbols in code order. */
function huffman(lengths) {
  const count = new Uint16Array(MAX_BITS + 1);
  for (const l of lengths) count[l]++;
  const offs = new Uint16Array(MAX_BITS + 1);
  for (let i = 1; i < MAX_BITS; i++) offs[i + 1] = offs[i] + count[i];
  const symbol = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbol[offs[lengths[s]]++] = s;
  count[0] = 0;
  return { count, symbol };
}

let fixed = null;
function fixedTables() {
  if (fixed) return fixed;
  const lit = new Uint8Array(288);
  lit.fill(8, 0, 144); lit.fill(9, 144, 256); lit.fill(7, 256, 280); lit.fill(8, 280, 288);
  fixed = { lit: huffman(lit), dist: huffman(new Uint8Array(30).fill(5)) };
  return fixed;
}

/**
 * Raw DEFLATE bytes → decoded bytes. Never throws: on damaged or truncated input it returns what was decoded so far.
 * `max` caps the output (a "zip bomb" guard).
 */
export function inflateRaw(input, { max = 48 * 1024 * 1024 } = {}) {
  const src = input instanceof Uint8Array ? input : new Uint8Array(input);
  let out = new Uint8Array(Math.min(max, Math.max(1024, src.length * 4)));
  let n = 0;
  let pos = 0;
  let bitBuf = 0;
  let bitCnt = 0;

  const room = (extra) => {
    if (n + extra <= out.length) return true;
    if (n + extra > max) return false;
    const next = new Uint8Array(Math.min(max, Math.max(out.length * 2, n + extra)));
    next.set(out.subarray(0, n));
    out = next;
    return true;
  };
  const END = -1;
  const bits = (need) => {
    let v = bitBuf;
    while (bitCnt < need) {
      if (pos >= src.length) return END;
      v |= src[pos++] << bitCnt;
      bitCnt += 8;
    }
    bitBuf = v >>> need;
    bitCnt -= need;
    return v & ((1 << need) - 1);
  };
  const decode = (h) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= MAX_BITS; len++) {
      const b = bits(1);
      if (b === END) return END;
      code |= b;
      const c = h.count[len];
      if (code - c < first) return h.symbol[index + (code - first)];
      index += c;
      first = (first + c) << 1;
      code <<= 1;
    }
    return END;
  };
  const block = (lit, dist) => {
    for (;;) {
      const sym = decode(lit);
      if (sym === END) return false;
      if (sym < 256) {
        if (!room(1)) return false;
        out[n++] = sym;
      } else if (sym === 256) return true;
      else {
        const li = sym - 257;
        if (li >= 29) return false;
        const le = bits(LEN_EXTRA[li]);
        const ds = decode(dist);
        if (le === END || ds === END || ds >= 30) return false;
        const de = bits(DIST_EXTRA[ds]);
        if (de === END) return false;
        const len = LEN_BASE[li] + le;
        const back = DIST_BASE[ds] + de;
        if (back > n || !room(len)) return false;
        for (let i = 0; i < len; i++, n++) out[n] = out[n - back];
      }
    }
  };

  for (;;) {
    const last = bits(1);
    const type = bits(2);
    if (last === END || type === END) break;
    let good = false;
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 <= src.length) {
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        const take = Math.min(len, src.length - pos);
        if (room(take)) {
          out.set(src.subarray(pos, pos + take), n);
          n += take;
          pos += take;
          good = take === len;
        }
      }
    } else if (type === 1) {
      const t = fixedTables();
      good = block(t.lit, t.dist);
    } else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      const lengths = new Uint8Array(320);
      let ok = nlen <= 286 && ndist <= 30;
      for (let i = 0; ok && i < ncode; i++) {
        const b = bits(3);
        if (b === END) ok = false;
        else lengths[CODE_ORDER[i]] = b;
      }
      if (ok) {
        const lencode = huffman(lengths.subarray(0, 19));
        const all = new Uint8Array(nlen + ndist);
        let i = 0;
        while (ok && i < nlen + ndist) {
          const sym = decode(lencode);
          if (sym === END) { ok = false; break; }
          if (sym < 16) { all[i++] = sym; continue; }
          const prev = sym === 16 ? all[i - 1] || 0 : 0;
          const rep = sym === 16 ? 3 + bits(2) : sym === 17 ? 3 + bits(3) : 11 + bits(7);
          if (i + rep > nlen + ndist) { ok = false; break; }
          for (let k = 0; k < rep; k++) all[i++] = prev;
        }
        if (ok) good = block(huffman(all.subarray(0, nlen)), huffman(all.subarray(nlen)));
      }
    }
    if (!good || last) break;
  }
  return out.subarray(0, n);
}

/** zlib-wrapped data (PDF FlateDecode) → decoded bytes. A missing or damaged header is tolerated. */
export function inflateZlib(input, opts) {
  const src = input instanceof Uint8Array ? input : new Uint8Array(input);
  let i = 0;
  while (i < 4 && i < src.length && (src[i] === 10 || src[i] === 13)) i++; // stray line breaks before the data
  const header = src.length - i > 2 && (src[i] & 0x0f) === 8 && ((src[i] << 8) | src[i + 1]) % 31 === 0;
  return inflateRaw(src.subarray(header ? i + 2 : i), opts);
}
