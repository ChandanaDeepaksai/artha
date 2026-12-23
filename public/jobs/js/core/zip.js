// Reading and writing .zip containers without a library: Word résumés (.docx is a zip), LinkedIn's data export, and the
// autofill helper Artha builds for your browser. Pure (no DOM), so it also runs on the server and in tests.
import { inflateRaw } from './inflate.js';

const td = new TextDecoder();
const te = new TextEncoder();
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const toBytes = (v) => (typeof v === 'string' ? te.encode(v) : v instanceof Uint8Array ? v : new Uint8Array(v));

/** True when the bytes start like a zip archive. */
export function isZip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

/** Opens a zip: { names, bytes(name) → Uint8Array|null, text(name) → string|null }. Throws when it isn't one. */
export function openZip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('That file isn’t a valid zip archive');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count && p + 46 <= b.length && u32(b, p) === 0x02014b50; n++) {
    const nameLen = u16(b, p + 28);
    const name = td.decode(b.subarray(p + 46, p + 46 + nameLen));
    entries.set(name, { method: u16(b, p + 10), csize: u32(b, p + 20), local: u32(b, p + 42) });
    p += 46 + nameLen + u16(b, p + 30) + u16(b, p + 32);
  }
  const bytes = (name) => {
    const e = entries.get(name);
    if (!e || e.local + 30 > b.length || u32(b, e.local) !== 0x04034b50) return null;
    const start = e.local + 30 + u16(b, e.local + 26) + u16(b, e.local + 28);
    const data = b.subarray(start, start + e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return inflateRaw(data);
    return null;
  };
  return { names: [...entries.keys()], bytes, text: (name) => { const d = bytes(name); return d ? td.decode(d) : null; } };
}

let crcTable = null;
/** CRC-32 of the bytes (the checksum zip needs). */
export function crc32(data) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** [{ name, data }] (strings or bytes) → a .zip as Uint8Array. Entries are stored uncompressed. */
export function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const num = (v, size) => { const a = new Uint8Array(size); for (let i = 0; i < size; i++) a[i] = Math.floor(v / 256 ** i) & 0xff; return a; };
  const push = (list, ...arrays) => { let n = 0; for (const a of arrays) { list.push(a); n += a.length; } return n; };
  const DATE = 0x5b8c; // a fixed, valid DOS date (2025-12-12), so the same input always gives the same file
  for (const f of files) {
    const name = te.encode(f.name);
    const data = toBytes(f.data);
    const crc = crc32(data);
    const common = [num(20, 2), num(0x0800, 2), num(0, 2), num(0, 2), num(DATE, 2), num(crc, 4), num(data.length, 4), num(data.length, 4), num(name.length, 2), num(0, 2)];
    const size = push(parts, num(0x04034b50, 4), ...common, name, data);
    push(central, num(0x02014b50, 4), num(20, 2), ...common, num(0, 2), num(0, 2), num(0, 2), num(0, 4), num(offset, 4), name);
    offset += size;
  }
  const dirSize = central.reduce((a, x) => a + x.length, 0);
  const tail = [num(0x06054b50, 4), num(0, 2), num(0, 2), num(files.length, 2), num(files.length, 2), num(dirSize, 4), num(offset, 4), num(0, 2)];
  const all = [...parts, ...central, ...tail];
  const out = new Uint8Array(all.reduce((a, x) => a + x.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
