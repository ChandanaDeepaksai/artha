// Artha — email capture: bank alert emails forwarded to u-<token>@<EMAIL_INGEST_DOMAIN> → the same
// transaction pipeline as SMS (parseSms → buildTransaction).
// Pure ES2020 module: no dependencies except ./sms-parser.js and no DOM / Node APIs (no Buffer, no atob),
// so it runs unchanged in browsers, Node 20+, Vercel functions and Cloudflare Workers.
// Every export is total: garbage in → an empty / failure value out, never an exception.
import { parseSms } from './sms-parser.js';

const MAX_INPUT = 1000000; // chars (or bytes) of raw MIME we look at; the rest is ignored
const MAX_DEPTH = 12; // nested multipart levels
const MAX_PARTS = 200; // MIME parts walked per message
const MAX_ANALYSE = 100000; // chars of body text classified / searched for the alert
const MAX_ALERT = 600; // chars of alert text handed to parseSms
const MAX_SENTENCE = 1500; // longer runs without punctuation are cut into pieces before regex work

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ------------------------------------------------------------ bytes ----
const isBytes = (v) => v != null && typeof v === 'object' && (v instanceof ArrayBuffer || ArrayBuffer.isView(v));

function toU8(v) {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  return new Uint8Array(0);
}

/** Bytes → "binary string" (one char per byte), chunked to stay clear of argument-count limits. */
function bytesToBinary(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
  return s;
}

function binaryToBytes(s) {
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
  return u8;
}

/** Push the UTF-8 bytes of the char at s[i] (surrogate pairs included); returns how many chars were used. */
function pushUtf8(out, s, i) {
  let cp = s.codePointAt(i);
  const used = cp > 0xffff ? 2 : 1;
  if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd; // lone surrogate
  if (cp < 0x80) out.push(cp);
  else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
  else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  return used;
}

// ---------------------------------------------------------- charsets ----
// windows-1252 bytes 0x80–0x9F (the five undefined slots map to the C1 code point, as browsers do).
const CP1252 = [0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178];
// iso-8859-15 differs from latin-1 in eight slots (€ instead of ¤ …).
const LATIN9 = { 0xa4: 0x20ac, 0xa6: 0x0160, 0xa8: 0x0161, 0xb4: 0x017d, 0xb8: 0x017e, 0xbc: 0x0152, 0xbd: 0x0153, 0xbe: 0x0178 };

function decodeSingleByte(u8, latin9) {
  let out = '';
  for (let i = 0; i < u8.length; i += 8192) {
    const end = Math.min(u8.length, i + 8192);
    const codes = new Array(end - i);
    for (let j = i; j < end; j++) {
      const b = u8[j];
      codes[j - i] = b >= 0x80 && b <= 0x9f ? CP1252[b - 0x80] : latin9 && LATIN9[b] ? LATIN9[b] : b;
    }
    out += String.fromCharCode.apply(null, codes);
  }
  return out;
}

/** Strict UTF-8 validity (no overlongs, no surrogates). */
function utf8Valid(u8) {
  const n = u8.length;
  for (let i = 0; i < n;) {
    const b = u8[i];
    if (b < 0x80) { i++; continue; }
    const len = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
    if (!len || i + len > n) return false;
    for (let k = 1; k < len; k++) if ((u8[i + k] & 0xc0) !== 0x80) return false;
    if (len === 3) { const cp = ((b & 0x0f) << 12) | ((u8[i + 1] & 0x3f) << 6); if (cp < 0x800 || (cp >= 0xd800 && cp <= 0xdfff)) return false; }
    if (len === 4) { const cp = ((b & 0x07) << 18) | ((u8[i + 1] & 0x3f) << 12); if (cp < 0x10000 || cp > 0x10ffff) return false; }
    i += len;
  }
  return true;
}

/** True when high bytes are present but none of them starts a UTF-8 sequence (a legacy 8-bit text). */
function noUtf8Sequences(u8) {
  let high = false;
  for (let i = 0; i < u8.length; i++) {
    const b = u8[i];
    if (b < 0x80) continue;
    high = true;
    if (b >= 0xc2 && b <= 0xf4 && i + 1 < u8.length && (u8[i + 1] & 0xc0) === 0x80) return false;
  }
  return high;
}

function manualUtf8(u8) {
  const cont = (c) => c !== undefined && (c & 0xc0) === 0x80;
  let s = '';
  let buf = [];
  for (let i = 0; i < u8.length;) {
    const b = u8[i];
    const c1 = u8[i + 1];
    const c2 = u8[i + 2];
    const c3 = u8[i + 3];
    let cp = 0xfffd;
    let n = 1;
    if (b < 0x80) cp = b;
    else if (b >= 0xc2 && b <= 0xdf && cont(c1)) { cp = ((b & 0x1f) << 6) | (c1 & 0x3f); n = 2; } else if (b >= 0xe0 && b <= 0xef && cont(c1) && cont(c2)) {
      const v = ((b & 0x0f) << 12) | ((c1 & 0x3f) << 6) | (c2 & 0x3f);
      if (v >= 0x800 && (v < 0xd800 || v > 0xdfff)) { cp = v; n = 3; }
    } else if (b >= 0xf0 && b <= 0xf4 && cont(c1) && cont(c2) && cont(c3)) {
      const v = ((b & 0x07) << 18) | ((c1 & 0x3f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f);
      if (v >= 0x10000 && v <= 0x10ffff) { cp = v; n = 4; }
    }
    buf.push(cp);
    i += n;
    if (buf.length >= 4096) { s += String.fromCodePoint.apply(null, buf); buf = []; }
  }
  return s + String.fromCodePoint.apply(null, buf);
}

let utf8Decoder = null;
function decodeUtf8(u8) {
  try {
    if (typeof TextDecoder === 'function') {
      if (!utf8Decoder) utf8Decoder = new TextDecoder('utf-8');
      return utf8Decoder.decode(u8);
    }
  } catch (e) { /* fall back to the manual decoder */ }
  return manualUtf8(u8);
}

function charsetKind(cs) {
  const c = String(cs || '').trim().toLowerCase().replace(/^["']+|["']+$/g, '');
  if (/^(?:us-?ascii|ascii|ansi_x3\.4-1968|iso-ir-6|iso646-us|cp367|ibm367|csascii)$/.test(c)) return 'us-ascii';
  if (/^(?:windows-1252|cp-?1252|x-cp1252|iso-?8859-1|iso_8859-1(?::1987)?|iso8859-1|latin-?1|l1|ibm819|cp819|iso-ir-100|csisolatin1)$/.test(c)) return 'windows-1252';
  if (/^(?:iso-?8859-15|iso_8859-15|iso8859-15|latin-?9|l9|latin0)$/.test(c)) return 'iso-8859-15';
  return 'utf-8'; // utf-8, missing and unknown charsets
}

/**
 * Bytes → text in the declared charset. iso-8859-1 is read as windows-1252 (as browsers do: bank systems
 * label cp1252 text as latin-1). UTF-8 / us-ascii / unknown charsets decode as UTF-8 with U+FFFD
 * replacement, except bytes that contain no UTF-8 sequence at all (a mislabelled legacy 8-bit body),
 * which are read as windows-1252.
 */
function decodeBytes(u8, charset) {
  const kind = charsetKind(charset);
  if (kind === 'windows-1252') return decodeSingleByte(u8, false);
  if (kind === 'iso-8859-15') return decodeSingleByte(u8, true);
  if (utf8Valid(u8)) return decodeUtf8(u8);
  return noUtf8Sequences(u8) ? decodeSingleByte(u8, false) : decodeUtf8(u8);
}

// ------------------------------------------------- transfer encodings ----
const B64 = new Int16Array(256).fill(-1);
'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.split('').forEach((c, i) => { B64[c.charCodeAt(0)] = i; });
B64[45] = 62; // base64url '-' and '_' are tolerated
B64[95] = 63;

/** Base64 → bytes. Ignores whitespace / junk; '=' padding resets (some senders concatenate padded chunks). */
function base64ToBytes(str) {
  const s = String(str || '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4) + 3);
  let buf = 0;
  let bits = 0;
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 61) { buf = 0; bits = 0; continue; }
    const v = c < 256 ? B64[c] : -1;
    if (v < 0) continue;
    buf = ((buf << 6) | v) & 0xffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (buf >> bits) & 0xff; }
  }
  return out.subarray(0, n);
}

function hexVal(c) {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 65 && c <= 70) return c - 55;
  if (c >= 97 && c <= 102) return c - 87;
  return -1;
}

/** Quoted-printable → bytes: '=XX' escapes, '=' soft line breaks, trailing transport whitespace dropped. */
function qpToBytes(str, binary) {
  const out = [];
  const lines = String(str || '').split('\n');
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    let end = line.length;
    while (end > 0 && (line.charCodeAt(end - 1) === 32 || line.charCodeAt(end - 1) === 9)) end--;
    let soft = false;
    if (end > 0 && line.charCodeAt(end - 1) === 61) { soft = true; end--; }
    for (let i = 0; i < end; i++) {
      const c = line.charCodeAt(i);
      if (c === 61) {
        const h = i + 2 < end ? hexVal(line.charCodeAt(i + 1)) : -1;
        const l = i + 2 < end ? hexVal(line.charCodeAt(i + 2)) : -1;
        if (h >= 0 && l >= 0) { out.push(h * 16 + l); i += 2; continue; }
        out.push(61); // a stray '=' is kept literally
        continue;
      }
      if (c < 0x80) out.push(c);
      else if (binary) out.push(c & 0xff);
      else i += pushUtf8(out, line, i) - 1;
    }
    if (!soft && li < lines.length - 1) out.push(10);
  }
  return Uint8Array.from(out);
}

/** RFC 2047 "Q" encoding → bytes ('_' is a space). */
function qWordToBytes(str) {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c === 95) out.push(32);
    else if (c === 61 && i + 2 < str.length && hexVal(str.charCodeAt(i + 1)) >= 0 && hexVal(str.charCodeAt(i + 2)) >= 0) {
      out.push(hexVal(str.charCodeAt(i + 1)) * 16 + hexVal(str.charCodeAt(i + 2)));
      i += 2;
    } else if (c < 0x80) out.push(c);
    else i += pushUtf8(out, str, i) - 1;
  }
  return out;
}

// ----------------------------------------------------------- headers ----
const EW_RE = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;

/** Decode RFC 2047 encoded-words ('=?utf-8?B?…?=', '=?iso-8859-1?Q?…?='); adjacent words join without the gap. */
function decodeEncodedWords(value) {
  const s = String(value || '');
  if (s.indexOf('=?') < 0) return s;
  let out = '';
  let last = 0;
  let prevWasWord = false;
  let pending = null; // bytes of adjacent same-charset words, decoded together (a multi-byte char may be split)
  const flush = () => { if (pending) { out += decodeBytes(Uint8Array.from(pending.bytes), pending.charset); pending = null; } };
  const re = new RegExp(EW_RE.source, 'g');
  let m;
  while ((m = re.exec(s))) {
    const gap = s.slice(last, m.index);
    const charset = m[1].split('*')[0]; // RFC 2231 language suffix: utf-8*en
    const bytes = m[2].toLowerCase() === 'b' ? Array.from(base64ToBytes(m[3])) : qWordToBytes(m[3]);
    const joined = prevWasWord && /^[ \t]*$/.test(gap);
    if (joined && pending && charsetKind(pending.charset) === charsetKind(charset)) {
      for (const b of bytes) pending.bytes.push(b);
    } else {
      flush();
      if (!joined) out += gap;
      pending = { charset, bytes };
    }
    last = m.index + m[0].length;
    prevWasWord = true;
  }
  flush();
  return out + s.slice(last);
}

function decodeHeaderValue(v, binary) {
  let s = String(v || '');
  // Raw 8-bit header text (RFC 6532) when the caller gave us bytes: UTF-8, else windows-1252.
  if (binary && /[\x80-\xff]/.test(s)) s = decodeBytes(binaryToBytes(s), 'utf-8');
  return decodeEncodedWords(s).replace(/\s+/g, ' ').trim();
}

const KNOWN_HEADER_RE = /^(?:from|to|cc|bcc|subject|date|message-id|mime-version|content-type|content-transfer-encoding|content-disposition|received|return-path|delivered-to|reply-to|sender|in-reply-to|references|dkim-signature|authentication-results|list-unsubscribe|thread-topic|thread-index|importance|precedence|feedback-id|x-[a-z0-9-]+|arc-[a-z0-9-]+)$/;

/** Header block → { headers (decoded), raw (unfolded, undecoded), names }. The first occurrence of a field wins. */
function parseHeaderBlock(text, binary) {
  const list = [];
  for (const line of String(text || '').split('\n')) {
    if ((line.charCodeAt(0) === 32 || line.charCodeAt(0) === 9) && list.length) {
      list[list.length - 1][1] += ` ${line.trim()}`; // folded continuation
      continue;
    }
    const m = /^([!-9;-~]+)[ \t]*:(.*)$/.exec(line);
    if (m) list.push([m[1].toLowerCase(), m[2].trim()]);
  }
  const headers = {};
  const raw = {};
  for (const [k, v] of list) {
    if (k === '__proto__' || hasOwn(raw, k)) continue;
    raw[k] = v;
    headers[k] = decodeHeaderValue(v, binary);
  }
  return { headers, raw, names: list.map((x) => x[0]) };
}

/** 'text/html; charset="utf-8"; boundary=x' → { value: 'text/html', params: { charset: 'utf-8', boundary: 'x' } } */
function parseHeaderParams(value) {
  const s = String(value || '');
  const out = { value: '', params: {} };
  const semi = s.indexOf(';');
  out.value = (semi < 0 ? s : s.slice(0, semi)).trim().toLowerCase();
  if (semi < 0) return out;
  const pieces = Object.create(null); // RFC 2231 continuations: name -> [[index, value, extended]]
  const n = s.length;
  let i = semi + 1;
  while (i < n) {
    while (i < n && (s[i] === ' ' || s[i] === '\t' || s[i] === ';')) i++;
    if (i >= n) break;
    let eq = i;
    while (eq < n && s[eq] !== '=' && s[eq] !== ';') eq++;
    const name = s.slice(i, eq).trim().toLowerCase();
    if (eq >= n || s[eq] === ';') { i = eq + 1; continue; }
    i = eq + 1;
    while (i < n && (s[i] === ' ' || s[i] === '\t')) i++;
    let val = '';
    if (s[i] === '"') {
      i++;
      const start = i;
      let esc = false;
      while (i < n && s[i] !== '"') { if (s[i] === '\\') { esc = true; i++; } i++; }
      val = s.slice(start, Math.min(i, n));
      if (esc) val = val.replace(/\\(.)/g, '$1');
      while (i < n && s[i] !== ';') i++;
    } else {
      const start = i;
      while (i < n && s[i] !== ';') i++;
      val = s.slice(start, i).trim();
    }
    if (!name || name === '__proto__') continue;
    const star = name.indexOf('*');
    if (star < 0) { if (!hasOwn(out.params, name)) out.params[name] = val; continue; }
    const base = name.slice(0, star);
    const idx = parseInt(name.slice(star + 1), 10);
    (pieces[base] = pieces[base] || []).push([Number.isFinite(idx) ? idx : 0, val, name.endsWith('*')]);
  }
  for (const base of Object.keys(pieces)) {
    if (base === '__proto__') continue;
    const segs = pieces[base].sort((a, b) => a[0] - b[0]);
    let charset = 'utf-8';
    const bytes = [];
    segs.forEach(([, v, ext], k) => {
      let t = v;
      if (ext && k === 0) { const m = /^([^']*)'[^']*'([\s\S]*)$/.exec(t); if (m) { charset = m[1] || charset; t = m[2]; } }
      for (let j = 0; j < t.length; j++) {
        if (ext && t[j] === '%' && hexVal(t.charCodeAt(j + 1)) >= 0 && hexVal(t.charCodeAt(j + 2)) >= 0) {
          bytes.push(hexVal(t.charCodeAt(j + 1)) * 16 + hexVal(t.charCodeAt(j + 2)));
          j += 2;
        } else j += pushUtf8(bytes, t, j) - 1;
      }
    });
    out.params[base] = decodeBytes(Uint8Array.from(bytes), charset);
  }
  return out;
}

// ------------------------------------------------------------- MIME ----
function splitHeadBody(s) {
  if (s.charCodeAt(0) === 10) return ['', s.slice(1)];
  const i = s.indexOf('\n\n');
  return i < 0 ? [s, ''] : [s.slice(0, i), s.slice(i + 2)];
}

function splitMultipart(body, boundary) {
  const delim = `--${boundary}`;
  const parts = [];
  let cur = null;
  for (const line of body.split('\n')) {
    if (line.startsWith(delim)) {
      const rest = line.slice(delim.length);
      if (/^--[ \t]*$/.test(rest)) { if (cur) parts.push(cur.join('\n')); cur = null; break; } // close delimiter
      if (/^[ \t]*$/.test(rest)) { if (cur) parts.push(cur.join('\n')); cur = []; continue; }
    }
    if (cur) cur.push(line);
  }
  if (cur) parts.push(cur.join('\n')); // unterminated last part (truncated mail)
  return parts;
}

function guessBoundary(body) {
  const m = /^--([^\s]{1,200}?)(?:--)?[ \t]*$/m.exec(body.slice(0, 20000));
  return m ? m[1] : null;
}

/** Body of a 7bit / 8bit / binary part: already characters, unless they are really one char per byte. */
function decodeIdentity(s, charset, binary) {
  if (binary) return decodeBytes(binaryToBytes(s), charset);
  if (!/[\x80-\xff]/.test(s) || /[^\x00-\xff]/.test(s)) return s;
  const kind = charsetKind(charset);
  if (kind === 'windows-1252' || kind === 'iso-8859-15') return s.replace(/[\x80-\x9f]/g, (c) => String.fromCharCode(CP1252[c.charCodeAt(0) - 0x80]));
  const u8 = binaryToBytes(s); // UTF-8 bytes that were read as latin-1 ('â‚¹' → '₹')
  return utf8Valid(u8) ? decodeUtf8(u8) : s;
}

function decodeBody(body, cte, charset, binary) {
  const enc = String(cte || '').trim().toLowerCase();
  if (enc === 'base64') return decodeBytes(base64ToBytes(body), charset);
  if (enc === 'quoted-printable') return decodeBytes(qpToBytes(body, binary), charset);
  return decodeIdentity(body, charset, binary);
}

function walk(entity, ctx, depth) {
  if (depth > MAX_DEPTH || ++ctx.parts > MAX_PARTS || (ctx.text != null && ctx.html != null)) return;
  const ct = parseHeaderParams(entity.headers['content-type']);
  let type = ct.value || entity.defaultType;
  if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(type)) type = 'text/plain'; // RFC 2045: invalid → text/plain
  if (type.startsWith('multipart/')) {
    const boundary = ct.params.boundary || guessBoundary(entity.body);
    if (!boundary) return;
    const childType = type === 'multipart/digest' ? 'message/rfc822' : 'text/plain';
    for (const part of splitMultipart(entity.body, boundary)) {
      if (ctx.text != null && ctx.html != null) return;
      const [head, body] = splitHeadBody(part);
      walk({ headers: parseHeaderBlock(head, ctx.binary).headers, body, defaultType: childType }, ctx, depth + 1);
    }
    return;
  }
  if (type !== 'text/plain' && type !== 'text/html') return; // images, PDFs, calendars, attached messages…
  const disp = parseHeaderParams(entity.headers['content-disposition']);
  if (disp.value === 'attachment' || (disp.params.filename && disp.value !== 'inline')) return;
  const text = decodeBody(entity.body, entity.headers['content-transfer-encoding'], ct.params.charset, ctx.binary);
  if (!text.trim()) return;
  if (type === 'text/plain' && ctx.text == null) ctx.text = text;
  else if (type === 'text/html' && ctx.html == null) ctx.html = text;
}

function parseMimeFull(raw) {
  let binary = false;
  let s;
  if (typeof raw === 'string') s = raw.length > MAX_INPUT ? raw.slice(0, MAX_INPUT) : raw;
  else if (isBytes(raw)) { s = bytesToBinary(toU8(raw).subarray(0, MAX_INPUT)); binary = true; } else return null;
  s = s.replace(/\r\n?/g, '\n');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  s = s.replace(/^[ \t\n]+/, '');
  if (/^From [^\n]*\n/.test(s)) s = s.slice(s.indexOf('\n') + 1); // mbox separator line
  const [head, body] = splitHeadBody(s);
  const block = parseHeaderBlock(head, binary);
  if (!block.names.some((name) => KNOWN_HEADER_RE.test(name))) {
    // Not an RFC 822 message at all: the whole input is a bare body.
    const bare = decodeIdentity(s, 'utf-8', binary).trim();
    const isHtml = /^<(?:!doctype|html|head|body|table|div|p)\b/i.test(bare);
    return { headers: {}, raw: {}, text: isHtml ? '' : bare, html: isHtml ? bare : '' };
  }
  const ctx = { text: null, html: null, parts: 0, binary };
  walk({ headers: block.headers, body, defaultType: 'text/plain' }, ctx, 0);
  return { headers: block.headers, raw: block.raw, text: ctx.text || '', html: ctx.html || '' };
}

/**
 * Raw RFC 822 / MIME message (a string, or bytes: Uint8Array / ArrayBuffer / Node Buffer) →
 * { headers, text, html }. headers: lowercase keys, unfolded, RFC 2047 decoded (first occurrence wins).
 * text / html: the first non-empty text/plain and text/html bodies (nested multiparts walked, transfer
 * encodings and charsets decoded, attachments ignored), '' when absent. Input without headers is a bare body.
 */
export function parseMime(raw) {
  try {
    const r = parseMimeFull(raw);
    return r ? { headers: r.headers, text: r.text, html: r.html } : { headers: {}, text: '', html: '' };
  } catch (e) {
    return { headers: {}, text: '', html: '' };
  }
}

// ------------------------------------------------------------- HTML ----
const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'body', 'br', 'caption', 'center', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'html', 'li', 'main', 'nav', 'ol',
  'option', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'tfoot', 'thead', 'tr', 'ul']);
const SKIP_TAGS = new Set(['head', 'iframe', 'noscript', 'object', 'script', 'style', 'svg', 'template', 'title', 'xml']);
const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9:_-]*)/y;

const ENTITIES = {
  nbsp: '\u00a0', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', sbquo: '‚',
  bdquo: '„', ndash: '–', mdash: '—', minus: '−', bull: '•', middot: '·', hellip: '…', rupee: '₹', inr: '₹', euro: '€', pound: '£',
  yen: '¥', cent: '¢', curren: '¤', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷', plusmn: '±', laquo: '«',
  raquo: '»', lsaquo: '‹', rsaquo: '›', dagger: '†', Dagger: '‡', para: '¶', sect: '§', iexcl: '¡', iquest: '¿', frac12: '½',
  frac14: '¼', frac34: '¾', sup1: '¹', sup2: '²', sup3: '³', micro: 'µ', ordm: 'º', ordf: 'ª', not: '¬', brvbar: '¦', uml: '¨',
  acute: '´', cedil: '¸', macr: '¯', prime: '′', Prime: '″', larr: '←', rarr: '→', uarr: '↑', darr: '↓', check: '✓',
  shy: '', zwj: '', zwnj: '', lrm: '', rlm: '', ensp: ' ', emsp: ' ', thinsp: ' ', hairsp: ' ', numsp: ' ', puncsp: ' ',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç', egrave: 'è', eacute: 'é',
  ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ', ograve: 'ò', oacute: 'ó', ocirc: 'ô',
  otilde: 'õ', ouml: 'ö', oslash: 'ø', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß',
  Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É',
  Ecirc: 'Ê', Euml: 'Ë', Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î', Iuml: 'Ï', Ntilde: 'Ñ', Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô',
  Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý',
};

function codePointText(cp) {
  if (cp >= 0x80 && cp <= 0x9f) return String.fromCharCode(CP1252[cp - 0x80]); // HTML maps C1 references through cp1252
  if (!(cp > 0) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(cp);
}

function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});?/g, (m, e) => {
    if (e[0] === '#') return codePointText(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    const v = hasOwn(ENTITIES, e) ? ENTITIES[e] : hasOwn(ENTITIES, e.toLowerCase()) ? ENTITIES[e.toLowerCase()] : null;
    if (typeof v !== 'string') return m;
    return m.endsWith(';') || /^(?:nbsp|amp|lt|gt|quot|copy|reg)$/i.test(e) ? v : m; // legacy refs without ';'
  });
}

const asciiLower = (s) => s.replace(/[A-Z]+/g, (x) => x.toLowerCase()); // keeps indices aligned (unlike toLowerCase)

/** Two-cell table rows read 'Label: value'; other rows join their cells with spaces. */
function joinCells(cells) {
  if (cells.length === 2) {
    const [a, b] = cells;
    if (a.length <= 40 && /[a-z]{2}/i.test(a) && !/[,;.!?]$/.test(a) && !/^(?:rs\.?|inr|₹|usd|\$)$/i.test(a)) {
      return /[:\-–]$/.test(a) ? `${a} ${b}` : `${a}: ${b}`;
    }
  }
  return cells.join(' ');
}

function cleanLines(s) {
  const out = [];
  for (let line of s.split('\n')) {
    line = line.replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/[ \u00a0\u2000-\u200a\u202f\u205f\u3000\f\v\r]+/g, ' ');
    if (line.indexOf('\t') >= 0) line = joinCells(line.split('\t').map((c) => c.trim()).filter(Boolean));
    line = line.replace(/ {2,}/g, ' ').trim();
    if (line) out.push(line);
  }
  return out.join('\n');
}

/**
 * HTML → readable text: drops head/style/script/comments, block tags and <br> become line breaks, table
 * cells are separated (two-cell rows read 'Label: value'), named + numeric entities are decoded
 * (&#8377; → ₹), whitespace is collapsed. Linear time on any input (no backtracking over the document).
 */
export function htmlToText(html) {
  try {
    let s = typeof html === 'string' ? html : html == null ? '' : String(html);
    if (s.length > MAX_INPUT) s = s.slice(0, MAX_INPUT);
    const low = asciiLower(s);
    const noClose = new Set(); // tags known to have no closing tag further on
    let bodyAt = -2; // cached position of the next '<body' (-1: none left)
    const out = [];
    const n = s.length;
    const text = (t) => { if (t) out.push(t.replace(/\s+/g, ' ')); };
    let i = 0;
    while (i < n) {
      const lt = s.indexOf('<', i);
      if (lt < 0) { text(s.slice(i)); break; }
      text(s.slice(i, lt));
      if (s.startsWith('<!--', lt)) {
        const end = s.indexOf('-->', lt + 4);
        if (end < 0) break;
        i = end + 3;
        continue;
      }
      const c1 = s.charCodeAt(lt + 1);
      if (c1 === 33 || c1 === 63) { // <!DOCTYPE …>, <![if mso]>, <?xml …?>
        const gt = s.indexOf('>', lt + 2);
        if (gt < 0) break;
        i = gt + 1;
        continue;
      }
      TAG_RE.lastIndex = lt;
      const m = TAG_RE.exec(s);
      if (!m) { out.push('<'); i = lt + 1; continue; } // a literal '<' ("a < b")
      const gt = s.indexOf('>', lt + m[0].length);
      if (gt < 0) break; // unterminated tag: nothing readable follows
      const name = m[1].toLowerCase();
      const closing = c1 === 47;
      i = gt + 1;
      if (!closing && SKIP_TAGS.has(name) && s.charCodeAt(gt - 1) !== 47) {
        const close = noClose.has(name) ? -1 : low.indexOf(`</${name}`, i);
        if (close < 0) {
          noClose.add(name);
          if (name === 'head') {
            if (bodyAt !== -1 && bodyAt < i) bodyAt = low.indexOf('<body', i);
            if (bodyAt >= i) i = bodyAt;
            continue;
          }
          if (name === 'title') continue;
          break; // unterminated <script> / <style>: the rest is code
        }
        const gt2 = s.indexOf('>', close);
        i = gt2 < 0 ? n : gt2 + 1;
        out.push('\n');
        continue;
      }
      if (BLOCK_TAGS.has(name)) out.push('\n');
      else if (name === 'td' || name === 'th') out.push('\t');
      else if (name === 'img' && !closing) {
        // Some templates draw the rupee sign as an image: keep a currency alt text.
        const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(s.slice(lt, Math.min(gt, lt + 2000)));
        const a = alt ? (alt[1] || alt[2] || alt[3] || '').trim() : '';
        if (/^(?:₹|rs\.?|inr|rupees?)$/i.test(a)) out.push(` ${a} `);
      }
    }
    return cleanLines(decodeEntities(out.join('')));
  } catch (e) {
    return '';
  }
}

// ---------------------------------------------------------- senders ----
const ADDR_RE = /[^\s<>()",;:@[\]\\]{1,128}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?/i;
const VALID_ADDR_RE = /^[^\s<>()",;:@[\]\\]{1,128}@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function cleanAddr(a) {
  if (!a) return null;
  const x = String(a).trim().replace(/^mailto:/i, '').replace(/^@[^:]*:/, '').toLowerCase().replace(/\.$/, '');
  return x.length <= 320 && VALID_ADDR_RE.test(x) ? x : null;
}

/**
 * Address-list header → lowercased addresses. Quoted display names and (comments) are skipped, so
 * '"alerts@hdfcbank.net" <x@evil.com>' is x@evil.com; within one mailbox the last <angle-addr> wins.
 */
function addressList(value) {
  const s = String(value == null ? '' : value).slice(0, 20000);
  const groups = [];
  let cur = { angle: null, text: '' };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') { // quoted string
      i++;
      while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; i++; }
      cur.text += ' ';
      continue;
    }
    if (c === '(') { // comment (may nest)
      let d = 1;
      i++;
      while (i < s.length && d > 0) { if (s[i] === '\\') i++; else if (s[i] === '(') d++; else if (s[i] === ')') d--; i++; }
      i--;
      cur.text += ' ';
      continue;
    }
    if (c === '<') {
      const end = s.indexOf('>', i + 1);
      if (end < 0) { cur.text += ' '; continue; }
      cur.angle = s.slice(i + 1, end);
      i = end;
      continue;
    }
    if (c === ',') { groups.push(cur); cur = { angle: null, text: '' }; continue; }
    cur.text += c;
  }
  groups.push(cur);
  const out = [];
  for (const g of groups) {
    const a = cleanAddr(g.angle != null ? g.angle : (ADDR_RE.exec(g.text.slice(0, 1000)) || [])[0]);
    if (a) out.push(a);
  }
  return out;
}

/** '"HDFC Bank InstaAlerts" <alerts@hdfcbank.net>' → 'alerts@hdfcbank.net' (lowercased), or null. */
export function senderAddress(fromHeader) {
  try {
    const list = addressList(fromHeader);
    return list.length ? list[0] : null;
  } catch (e) {
    return null;
  }
}

/** Domain of the sender address ('hdfcbank.net'), or null. Needs a real address, never a bare name. */
export function senderDomain(from) {
  const a = senderAddress(from);
  return a ? a.slice(a.lastIndexOf('@') + 1) : null;
}

/**
 * Domains whose mail may carry bank / card / wallet transaction alerts. A sender matches the exact domain
 * or any subdomain of it (alerts.sbi.co.in), never a lookalike (hdfcbank.net.evil.com, myhdfcbank.net).
 * 'bank.in' is RBI's restricted domain for Indian banks (only licensed banks can register under it).
 * amazon.in is accepted only for Amazon Pay emails (see parseEmail).
 */
export const BANK_SENDER_DOMAINS = [
  'hdfcbank.net', 'hdfcbank.com', 'hdfcbank.bank.in', 'icicibank.com', 'icici.bank.in', 'sbi.co.in', 'onlinesbi.sbi', 'sbi.bank.in',
  'sbicard.com', 'axisbank.com', 'axis.bank.in', 'kotak.com', 'kotak.bank.in', 'kotakbank.com', 'idfcfirstbank.com', 'yesbank.in',
  'indusind.com', 'rblbank.com', 'federalbank.co.in', 'aubank.in', 'au.bank.in', 'bankofbaroda.com', 'bankofbaroda.co.in', 'pnb.co.in',
  'canarabank.com', 'unionbankofindia.co.in', 'bankofindia.co.in', 'iob.in', 'indianbank.in', 'centralbankofindia.co.in', 'idbibank.co.in',
  'bandhanbank.com', 'equitasbank.com', 'ujjivansfb.in', 'southindianbank.com', 'karnatakabank.com', 'kvb.co.in', 'dcbbank.com',
  'hsbc.co.in', 'sc.com', 'citi.com', 'citibank.co.in', 'dbs.com', 'americanexpress.com', 'aexp.com', 'onecard.app', 'getonecard.app',
  'slicepay.in', 'jupiter.money', 'fi.money', 'niyo.co', 'paytm.com', 'paytmbank.com', 'phonepe.com', 'cred.club', 'amazonpay.in',
  'amazon.in', 'bank.in',
];

const domainIn = (d, list) => !!d && list.some((b) => d === b || d.endsWith(`.${b}`));

/** Is this From header / address a known bank, card or wallet sender (exact domain or a subdomain)? */
export function isBankSender(from) {
  try {
    return domainIn(senderDomain(from), BANK_SENDER_DOMAINS);
  } catch (e) {
    return false;
  }
}

/**
 * Sender domain → DLT-style SMS header understood by parseSms (bank detection falls back to it when the
 * alert text doesn't name the bank). Every code here is checked against sms-parser's SENDER_BANKS in tests.
 */
export const BANK_SENDER_CODES = {
  'hdfcbank.net': 'VM-HDFCBK', 'hdfcbank.com': 'VM-HDFCBK', 'hdfcbank.bank.in': 'VM-HDFCBK',
  'icicibank.com': 'VM-ICICIT', 'icici.bank.in': 'VM-ICICIT',
  'sbi.co.in': 'VM-SBIINB', 'onlinesbi.sbi': 'VM-SBIINB', 'sbi.bank.in': 'VM-SBIINB', 'sbicard.com': 'VM-SBICRD',
  'axisbank.com': 'VM-AXISBK', 'axis.bank.in': 'VM-AXISBK',
  'kotak.com': 'VM-KOTAKB', 'kotak.bank.in': 'VM-KOTAKB', 'kotakbank.com': 'VM-KOTAKB',
  'idfcfirstbank.com': 'VM-IDFCFB', 'yesbank.in': 'VM-YESBNK', 'indusind.com': 'VM-INDUSB', 'rblbank.com': 'VM-RBLBNK',
  'federalbank.co.in': 'VM-FEDBNK', 'aubank.in': 'VM-AUBANK', 'au.bank.in': 'VM-AUBANK',
  'bankofbaroda.com': 'VM-BOBTXN', 'bankofbaroda.co.in': 'VM-BOBTXN', 'pnb.co.in': 'VM-PNBSMS', 'canarabank.com': 'VM-CANBNK',
  'unionbankofindia.co.in': 'VM-UNIONB', 'bankofindia.co.in': 'VM-BOIIND', 'iob.in': 'VM-IOBBNK', 'indianbank.in': 'VM-INDBNK',
  'idbibank.co.in': 'VM-IDBIBK', 'hsbc.co.in': 'VM-HSBCIN', 'sc.com': 'VM-SCBANK', 'citi.com': 'VM-CITIBK', 'citibank.co.in': 'VM-CITIBK',
  'americanexpress.com': 'VM-AMEXIN', 'aexp.com': 'VM-AMEXIN', 'onecard.app': 'VM-ONECRD', 'getonecard.app': 'VM-ONECRD',
  'slicepay.in': 'VM-SLICEIT', 'jupiter.money': 'VM-JUPITR', 'fi.money': 'VM-FIMONY', 'paytm.com': 'VM-PAYTMB', 'paytmbank.com': 'VM-PAYTMB',
};

/** From header / address → DLT-style sender id for parseSms ('alerts@hdfcbank.net' → 'VM-HDFCBK'), or null. */
export function bankSenderCode(from) {
  const d = senderDomain(from);
  if (!d) return null;
  for (const [dom, code] of Object.entries(BANK_SENDER_CODES)) if (d === dom || d.endsWith(`.${dom}`)) return code;
  return null;
}

// ------------------------------------------------------- alert text ----
const AMOUNT_RE = /(?<![a-z])(?:rs\.?|inr|₹|usd|us\$|eur|gbp|aed|sgd|aud|cad|\$|€|£)\s*[:.]?\s*\d|\d[\d,]*(?:\.\d{1,2})?\s*(?:\/-|(?:rs|inr)\b)/i;
const DONE_RE = /\b(?:debited|credited|spent|sent|paid|withdrawn|received|deducted|transferred|deposited|refunded|reversed|charged|purchased|been used|was used|used (?:for|at)|for using)\b|\b(?:a|the) (?:debit|credit) (?:by|of|transaction)\b|\b(?:debit|credit) by transfer\b|\b(?:txn|transaction) of\b/i;
const NOUN_RE = /\b(?:payment|transaction|txn|debit|credit(?!\s*(?:card|limit|lmt|score))|purchase|withdrawal|transfer|refund|remittance)\b/i;
const MASK_RE = /(?:[x*•#]{2,}|\.{2,})\s?\d{3,6}\b|\bending\s*(?:with|in)?\s*\d{3,6}\b|\b(?:a\/c|acct|account|card)\b\.?\s*(?:no\.?|number)?\s*[:\-]?\s*[x*]*\d{3,6}\b/i;
const REF_HINT_RE = /\b(?:ref(?:erence)?|rrn|utr|txn id|transaction id)\b/i;
const HARD_NEG_RE = /\bwill be (?:debited|deducted|charged|credited|auto[\s-]?debited|processed|presented)\b|\bwould be (?:debited|charged)\b|\bpre[\s-]?debit\b|\bupcoming\b|\bhas requested\b|\brequested (?:rs|inr|₹|money|payment|for|you)\b|\brequesting (?:rs|inr|₹|money|payment)\b|\b(?:collect|payment|money) request\b|\botp\b|\bone[\s-]?time[\s-]?pass(?:word|code)\b|\bverification code\b|\bpre[\s-]?approved\b|\bapply now\b|\bloan of up to\b|\bcashback (?:of )?up to\b|\bget up to\b|\bup to (?:rs\.?|inr|₹)\s*\d/i;
const FAIL_RE = /\b(?:failed|declined|unsuccessful|could not be processed|not processed|rejected|insufficient (?:funds|balance|bal))\b/i;
const SOFT_NEG_RE = /\bis due\b|\bdue (?:on|by|date)\b|\bdue date\b|\b(?:minimum|min\.?|total) (?:amount |amt\.? )?due\b|\bamount due\b|\bscheduled\b|\breminder\b|\boffers?\b|\bexclusive\b|\bvoucher\b|\bt\s?&\s?c\b|\bif you (?:spend|pay|transact|shop)\b|\bwhen you (?:spend|pay|shop)\b|\bearn\b|\beligible\b/i;
// Promotional wording that must never ride along as a "detail" of the alert sentence.
const DETAIL_BAD_RE = /\b(?:cashback|offers?|get|shop|win|rewards?|discount|apply|upgrade|enjoy|explore|exciting|special|bonus|earn|eligible|loan|invest|download|install)\b|%/i;
const NEVER_SHARE_RE = /\b(?:never|do not|don'?t|dont|please do not|pls do not|not to|should not|must not)\s+(?:share|disclose|reveal|tell)\b[^.!?\n]*|\b(?:bank|we|it)\s+(?:will\s+)?(?:never|does not|do not|don'?t)\s+(?:ask|call|request|seek)\b[^.!?\n]*|\b(?:asking|ask|asks)\s+(?:you\s+)?for\s+(?:your\s+)?(?:otp|pin|cvv|password)[^.!?\n]*/gi;
const stripNeverShare = (s) => String(s).replace(NEVER_SHARE_RE, ' ');

// Sentences that are never the alert: greetings, sign-offs, disclaimers, help / fraud boilerplate, addresses.
const BOILER_RE = new RegExp([
  String.raw`^(?:dear|hi|hello|respected|greetings)\b.{0,60}$`, String.raw`^(?:warm(?:est)? |best |kind )?regards\b`,
  String.raw`^(?:yours )?(?:sincerely|truly|faithfully)\b`, String.raw`^thank(?:s| you)(?: for (?:banking|choosing|being)[^.!?]*)?[.!]?$`,
  String.raw`^team [a-z .&]+$`, String.raw`\b(?:system|computer|auto(?:matically)?)[\s-]generated\b`, String.raw`\bdo not (?:reply|respond)\b`,
  String.raw`\bplease don'?t reply\b`, String.raw`\bnot monitored\b`, String.raw`\bunsubscribe\b`, String.raw`\bopt[\s-]?out\b`,
  String.raw`\bprivacy (?:policy|notice)\b`, String.raw`\bterms (?:and|&) conditions\b`, String.raw`\bdisclaimer\b`, String.raw`\bconfidential\b`,
  String.raw`\bintended (?:solely |only )?for\b`, '©', String.raw`\bcopyright\b`, String.raw`\ball rights reserved\b`, String.raw`\bclick here\b`,
  String.raw`\bview (?:it |this (?:e-?mail|mail|message) )?(?:in|on) (?:a |your )?(?:web )?browser\b`, String.raw`\bunable to view\b`,
  String.raw`\bto your (?:address book|contacts|safe senders)\b`, String.raw`\bnever (?:share|ask|call)\b`,
  String.raw`\b(?:do not|don'?t|dont) (?:share|disclose|reveal)\b`, String.raw`\bbeware\b`, String.raw`\bfraud`, String.raw`\bphishing\b`,
  String.raw`\bvishing\b`, String.raw`\bif (?:you |this [a-z ]{0,20})?(?:did not|have not|didn'?t|haven'?t|was not|wasn'?t)\b`,
  String.raw`\bnot (?:initiated|done|authori[sz]ed|made) by you\b`, String.raw`\bnot you\b`,
  String.raw`\bfor (?:any )?(?:queries|query|assistance|help|more (?:details|information))\b`, String.raw`\bcustomer (?:care|service|support)\b`,
  String.raw`\bcall (?:us|our)\b`, String.raw`\bphone ?banking\b`, String.raw`\bhelpline\b`, String.raw`\btoll[\s-]?free\b`,
  String.raw`\bdownload (?:the |our )?app\b`, String.raw`\bfollow us\b`, String.raw`\bwrite to us\b`, String.raw`\bvisit (?:us|our)\b`,
  String.raw`\bsms block\b`, String.raw`\b(?:regd\.?|registered|corporate) office\b`, String.raw`\bcin\s*[:\-]?\s*[lu]\d{5}`, String.raw`\bgreetings from\b`,
  String.raw`\b(?:mumbai|bengaluru|bangalore|chennai|new delhi|delhi|kolkata|hyderabad|pune|gurugram|gurgaon|noida|ahmedabad|thane)\b[^.]{0,40}\b\d{3} ?\d{3}\b`,
].join('|'), 'i');

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'()[\]]+/gi;
const EMAIL_TOKEN_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi; // dotted domain: an email address, never a UPI ID
const LABEL_VALUE_RE = /^[A-Za-z][A-Za-z0-9 &\/().'-]{0,38}[A-Za-z.)]\s*:\s*\S/;
const DETAIL_RE = /\b(?:ref(?:erence)?|rrn|utr|upi|imps|neft|rtgs|txn|transaction (?:id|ref|no)|auth(?:ori[sz]ation)? code|approval code|avl|avbl|available|balance|bal|limit|lmt|info|merchant|payee|beneficiary|remitter|a\/c|account|card|ending|amount|amt|date|time|dated|on \d)\b|[x*]{2,}\d{3,}/i;
const CONT_END_RE = /\b(?:on|to|by|of|for|at|from|with|and|or|the|a|an|is|are|was|has|have|been|your|ur|in|via|towards|debited|credited|avl|avbl|bal|balance|limit|lmt|ref|no\.?|rs\.?|inr)$|₹$/i;
const ABBR = new Set(['rs', 'no', 'nos', 'a/c', 'ac', 'acct', 'ref', 'avl', 'avbl', 'bal', 'dr', 'cr', 'mr', 'mrs', 'ms', 'ltd', 'pvt', 'co', 'inc',
  'st', 'sr', 'jr', 'approx', 'txn', 'trxn', 'trn', 'amt', 'info', 'vs', 'viz', 'dt', 'dtd', 'int', 'min', 'max', 'tel', 'ph', 'mob', 'govt',
  'dept', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'u/s', 'sb']);

function cleanSubject(subject) {
  let s = String(subject == null ? '' : subject).replace(/\s+/g, ' ').trim().slice(0, 500);
  for (let k = 0; k < 4; k++) s = s.replace(/^(?:fwd?|fw|re|aw|wg|tr)\s*:\s*/i, '');
  return s;
}

function stripEmails(t) {
  return t.replace(/\S+/g, (tok) => {
    const at = tok.indexOf('@');
    return tok.length <= 254 && at > 0 && tok.indexOf('.', at) > 0 ? tok.replace(EMAIL_TOKEN_RE, ' ') : tok;
  });
}

/** Join hard-wrapped plain-text lines ("…debited by Rs.1,250.00 on" + "01-12-2026 for UPI…"). */
function unwrap(lines) {
  const out = [];
  for (const line of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.length >= 60 && !/[.!?:;]$/.test(prev) && !LABEL_VALUE_RE.test(line) && (/^[a-z0-9(₹]/.test(line) || CONT_END_RE.test(prev))) {
      out[out.length - 1] = `${prev} ${line}`;
    } else out.push(line);
  }
  return out;
}

function chunk(s) {
  if (s.length <= MAX_SENTENCE) return [s];
  const out = [];
  let rest = s;
  while (rest.length > MAX_SENTENCE) {
    let cut = rest.lastIndexOf(' ', MAX_SENTENCE);
    if (cut < MAX_SENTENCE / 2) cut = MAX_SENTENCE;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut);
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

/** Split one line into sentences without breaking 'Rs.499.00', 'A/c no. XX1234' or 'Ref No. 123'. */
function splitSentences(line) {
  const out = [];
  const re = /[.!?]+(?=\s+["'“‘(]?[A-Z₹])/g;
  let start = 0;
  let m;
  while ((m = re.exec(line))) {
    const before = line.slice(Math.max(start, m.index - 12), m.index);
    const w = (/([A-Za-z][A-Za-z/]*)$/.exec(before) || [])[1] || '';
    if (m[0] === '.' && (w.length === 1 || ABBR.has(w.toLowerCase()))) continue;
    out.push(line.slice(start, m.index + m[0].length).trim());
    start = m.index + m[0].length;
  }
  out.push(line.slice(start).trim());
  return out.filter(Boolean);
}

const looksLikeTxn = (s) => AMOUNT_RE.test(s) && DONE_RE.test(s);
const isBoiler = (s) => BOILER_RE.test(s) && !looksLikeTxn(s);

/** Body text → [{ s, lv }]: sentences in order, boilerplate dropped, URLs / email addresses removed. */
function bodySentences(text) {
  const t = stripEmails(String(text == null ? '' : text).slice(0, MAX_ANALYSE)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\ufffd/g, ' ')
    .replace(URL_RE, ' '))
    .replace(/[ \t\u00a0\u2000-\u200a\u202f\u205f\u3000]+/g, ' ');
  const lines = unwrap(t.split('\n').map((l) => l.trim()).filter(Boolean));
  const out = [];
  for (const line of lines) {
    for (const piece of chunk(line)) {
      for (const s of splitSentences(piece)) {
        if (/^[\W_]+$/.test(s) || isBoiler(s)) continue;
        out.push({ s, lv: LABEL_VALUE_RE.test(s) });
      }
    }
  }
  return out;
}

function sentenceNegative(s, strong) {
  const t = stripNeverShare(s);
  if (HARD_NEG_RE.test(t)) return true;
  if (FAIL_RE.test(t) && !/\brefund|\brevers/i.test(t)) return true;
  return SOFT_NEG_RE.test(t) && !strong;
}

/** How strongly a sentence reads as a completed money movement (0 = not at all). */
function scoreSentence(s) {
  if (!s) return 0;
  const amt = AMOUNT_RE.test(s);
  const done = DONE_RE.test(s);
  const noun = NOUN_RE.test(s);
  const mask = MASK_RE.test(s);
  if (!(done || noun) || !(amt || mask)) return 0;
  const ref = REF_HINT_RE.test(s);
  if (sentenceNegative(s, done && (mask || ref))) return 0;
  return (amt ? 4 : 0) + (done ? 4 : 0) + (noun ? 1 : 0) + (mask ? 1 : 0) + (ref ? 0.5 : 0);
}

/** Label / value rows → wording parseSms reads ("Merchant: AMAZON" → "at AMAZON"). */
function normalizeLabels(s) {
  return s
    .replace(/\b(paid|sent|transferred|received|credited|debited)\s+(to|from)\s*:\s*/gi, '$1 $2 ')
    .replace(/\b(?:merchant(?:\s+name)?|merchant\s+details|outlet|store\s+name)\s*:\s*/gi, 'at ')
    .replace(/\b(?:payee(?:\s+name)?|beneficiary(?:\s+name)?)\s*:\s*/gi, 'to ')
    .replace(/\b(?:remitter(?:\s+name)?|sender(?:\s+name)?|payer(?:\s+name)?)\s*:\s*/gi, 'from ');
}

function finishAlert(parts) {
  let s = parts.map((p, i) => (i < parts.length - 1 && !/[.!?:;]$/.test(p) ? `${p}.` : p)).join(' ');
  s = s.replace(/^(?:dear|hi|hello|respected)\s+[^,:.!?]{1,40}[,:!]\s*/i, '').replace(/^greetings(?:\s+from\s+[^!.,]{1,40})?[!.,]\s*/i, '');
  s = normalizeLabels(s).replace(/\s+/g, ' ').trim();
  if (s.length > MAX_ALERT) {
    // Keep a window around the amount, cut at word boundaries.
    const idx = Math.max(0, s.search(AMOUNT_RE));
    let from = idx > 150 ? s.lastIndexOf(' ', idx - 150) + 1 : 0;
    if (from < 0) from = 0;
    let w = s.slice(from, from + MAX_ALERT);
    const cut = w.lastIndexOf(' ');
    if (w.length === MAX_ALERT && cut > MAX_ALERT * 0.8) w = w.slice(0, cut);
    s = w.trim();
  }
  return s;
}

function findLabelBlock(sents) {
  for (let i = 0; i < sents.length; i++) {
    if (!sents[i].lv) continue;
    let j = i;
    while (j + 1 < sents.length && sents[j + 1].lv && j - i < 7) j++;
    const block = sents.slice(i, j + 1).map((x) => x.s);
    if (block.length >= 2 && block.some((b) => AMOUNT_RE.test(b)) && !block.some((b) => sentenceNegative(b, false))) return block;
    i = j;
  }
  return null;
}

/** Subject + body sentences → { text, fromBody }: the alert text ('' when nothing reads as a money movement). */
function pickAlert(subj, sents) {
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < sents.length; i++) {
    const sc = scoreSentence(sents[i].s);
    if (sc > bestScore) { best = i; bestScore = sc; }
  }
  let parts = [];
  if (best >= 0) {
    if (sents[best].lv) {
      // "Amount Debited: INR 250.00 / Account Number: XX7788 / Date & Time: … / Transaction Info: …": the whole block.
      let a = best;
      let b = best;
      while (a > 0 && sents[a - 1].lv && best - a < 4) a--;
      while (b + 1 < sents.length && sents[b + 1].lv && b - a < 7) b++;
      parts = sents.slice(a, b + 1).map((x) => x.s).filter((p, k) => a + k === best || (!sentenceNegative(p, false) && !DETAIL_BAD_RE.test(p)));
    } else {
      // Up to two supporting sentences from the next three (reference, balance, limit, card…); never promo lines.
      parts = [sents[best].s];
      for (let j = best + 1; j < sents.length && j <= best + 3 && parts.length < 3; j++) {
        const s = sents[j].s;
        if (sentenceNegative(s, false) || (looksLikeTxn(s) && scoreSentence(s) === 0)) break;
        if (DETAIL_RE.test(s) && !DETAIL_BAD_RE.test(s)) parts.push(s);
      }
    }
  } else {
    parts = findLabelBlock(sents) || [];
  }
  const fromBody = parts.length > 0;
  // The subject often carries the amount ("Rs.499.00 debited from your A/c XX1234") when the body doesn't.
  if (subj && !parts.some((p) => AMOUNT_RE.test(p)) && AMOUNT_RE.test(subj) && (DONE_RE.test(subj) || NOUN_RE.test(subj)) &&
      !sentenceNegative(subj, false)) parts.unshift(subj);
  if (!parts.length) return { text: '', fromBody: false };
  let total = 0;
  const kept = [];
  for (const p of parts) {
    if (kept.length && total + p.length + 1 > MAX_ALERT) break;
    kept.push(p);
    total += p.length + 1;
  }
  return { text: finishAlert(kept), fromBody };
}

/**
 * The one-to-three sentences (or one compact label/value block), ≤ 600 chars, that describe the money
 * movement — greetings, disclaimers, help / unsubscribe footers, addresses and URLs stripped. Uses the
 * subject when it carries the amount and the body sentence doesn't. '' when there is none.
 */
export function extractAlertText(input) {
  try {
    const { subject = '', text = '' } = input && typeof input === 'object' ? input : {};
    return pickAlert(cleanSubject(subject), bodySentences(text)).text;
  } catch (e) {
    return '';
  }
}

// ---------------------------------------------------- classification ----
const OTP_RE = /\botp\b|\bone[\s-]?time[\s-]?pass(?:word|code)\b|\bverification code\b|\bsecure code\b|\bauthentication code\b/i;
const OTP_CODE_RE = /\b\d{4,8}\b\s*(?:is|as)\s*(?:your|the)\s*(?:otp|one[\s-]?time[\s-]?pass(?:word|code)|verification code|secure code)|(?:\botp\b|one[\s-]?time[\s-]?pass(?:word|code)|verification code|secure code)[^\n]{0,80}?(?:\bis\b|:)\s*\d{4,8}\b/i;
const STATEMENT_RE = /\be[\s-]?statements?\b|\bstatement (?:for|of) (?:your|the|a\/c|account|card|[a-z]+ \d{4})\b|\b(?:account|card|bank|credit card|a\/c) statement\b|\bstatement (?:is|has been) (?:ready|generated|available|sent|attached)\b|\b(?:monthly|quarterly|annual|consolidated) statement\b|\bstatement period\b/i;
const REQUEST_RE = /\b(?:collect|payment|money) request\b|\bhas requested\b|\brequested (?:rs|inr|₹|money|payment|for|you)\b|\brequesting (?:rs|inr|₹|money|payment)\b|\bapprove (?:the |this )?(?:request|payment|mandate)\b|\b(?:mandate|autopay|auto[\s-]pay|e-?mandate|e-?nach|standing instruction)\b[^\n]{0,80}?\b(?:created|registered|set ?up|activated|approved|registration|successful(?:ly)?)\b|\b(?:set ?up|create|register|registration of|creation of)\b[^\n]{0,30}?\b(?:mandate|autopay|auto[\s-]pay|e-?mandate|standing instruction)\b/i;
const REMINDER_RE = /\bpayment (?:is )?due\b|\bdue (?:date|on|by)\b|\bis due\b|\boverdue\b|\b(?:minimum|min\.?|total) (?:amount |amt\.? )?due\b|\bamount due\b|\bbill (?:is |has been )?generated\b|\bwill be (?:debited|deducted|charged|auto[\s-]?debited|presented)\b|\bpre[\s-]?debit\b|\bupcoming\b|\breminder\b|\bpay (?:your|the) (?:bill|dues)\b|\bavoid late (?:payment )?(?:fee|charges)\b/i;
const PROMO_RE = /\boffers?\b|\bpre[\s-]?approved\b|\bapply now\b|\bexclusive\b|\bdeals?\b|\bupgrade your card\b|\bcashback (?:of )?up to\b|\bup to \d+\s?%|\b\d+\s?% (?:off|cashback|discount)\b|\blimited[\s-]period\b|\bavail (?:now|the offer)\b|\bclick (?:here )?to (?:apply|avail|claim)\b|\bshop now\b|\bbook now\b|\bhurry\b|\bloan of up to\b|\binstant (?:loan|discount)\b|\bcongratulations\b|\blifetime free\b|\bunsubscribe\b/i;

function analyse(subject, text) {
  const subj = cleanSubject(subject);
  const body = String(text == null ? '' : text).slice(0, MAX_ANALYSE);
  const sents = bodySentences(body);
  const { text: alert, fromBody } = pickAlert(subj, sents);
  let txn = false;
  try { txn = !!alert && parseSms(alert) !== null; } catch (e) { txn = false; }
  return { subj, body, sents, alert, fromBody, txn };
}

function classifyAnalysed({ subj, body, sents, txn }) {
  if (!subj && !body.trim()) return null;
  const ls = stripNeverShare(subj);
  const main = stripNeverShare([subj, ...sents.slice(0, 60).map((x) => x.s)].join('\n'));
  if (OTP_RE.test(ls) || (!txn && (OTP_RE.test(main) || OTP_CODE_RE.test(stripNeverShare(body))))) return 'otp';
  if (STATEMENT_RE.test(ls)) return 'statement';
  if (!txn && REQUEST_RE.test(main)) return 'request';
  if (txn) return 'alert';
  if (STATEMENT_RE.test(main)) return 'statement';
  if (REMINDER_RE.test(main)) return 'reminder';
  if (PROMO_RE.test(main) || /\bunsubscribe\b/i.test(body)) return 'promo';
  return null;
}

/**
 * What a bank email is: 'otp' | 'statement' | 'promo' | 'reminder' | 'request' | 'alert' | null.
 * Decided on the subject and the main sentences, not on footer boilerplate: a real transaction alert with
 * an "unsubscribe" / offers footer is still 'alert'.
 */
export function classifyEmail(input) {
  try {
    const { subject = '', text = '' } = input && typeof input === 'object' ? input : {};
    return classifyAnalysed(analyse(subject, text));
  } catch (e) {
    return null;
  }
}

// --------------------------------------------------------- parseEmail ----
function toMillis(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof v === 'number' || /^\d{9,13}$/.test(String(v).trim())) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e12 ? n * 1000 : n;
  }
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

function headerDate(v) {
  const s = String(v || '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const y = new Date(t).getUTCFullYear();
  return y >= 2000 && y <= 2100 ? t : null;
}

function cleanMessageId(v) {
  const s = String(v || '').trim().replace(/^<|>$/g, '').trim().slice(0, 300);
  return s || null;
}

function bodyCandidates(mime) {
  const out = [];
  let t = (mime.text || '').trim();
  if (t && /^<(?:!doctype|html|head|body|table|div|p)\b/i.test(t)) t = htmlToText(t); // HTML mislabelled as text/plain
  if (t) out.push(t);
  if (mime.html && mime.html.trim()) {
    const h = htmlToText(mime.html);
    if (h && h !== t) out.push(h);
  }
  return out;
}

const isAmazonRetail = (from) => domainIn(senderDomain(from), ['amazon.in']);

/**
 * Raw forwarded email (string or bytes) → { ok: true, parsed, alertText, from, subject, messageId, date,
 * kind: 'alert' } or { ok: false, reason, from, subject, messageId } with reason 'unreadable' |
 * 'not_bank_sender' | 'otp' | 'statement' | 'promo' | 'reminder' | 'request' | 'no_transaction'.
 * parsed = parseSms(alertText, { receivedAt: Date header (else opts.receivedAt), timeZone, sender: bankSenderCode(from) }).
 * from = lowercased sender address (null when missing); date = the Date header as an ISO string (or null).
 * Order: unreadable → not_bank_sender → classify → parseSms. Only the first 1,000,000 chars are read. Never throws.
 */
export function parseEmail(raw, opts) {
  let from = null;
  let subject = '';
  let messageId = null;
  const fail = (reason) => ({ ok: false, reason, from, subject, messageId });
  try {
    const { receivedAt, timeZone } = opts && typeof opts === 'object' ? opts : {};
    if (raw == null || (typeof raw !== 'string' && !isBytes(raw))) return fail('unreadable');
    const mime = parseMimeFull(raw);
    if (!mime) return fail('unreadable');
    const h = mime.headers;
    subject = String(h.subject || '').slice(0, 500);
    messageId = cleanMessageId(h['message-id']);
    from = senderAddress(mime.raw.from); // the undecoded header: encoded-words can't smuggle in an address
    const bodies = bodyCandidates(mime);
    if (!Object.keys(h).length || (!bodies.length && !subject)) return fail('unreadable');
    if (!from || !isBankSender(from)) return fail('not_bank_sender');
    if (isAmazonRetail(from) && !/amazon\s*pay/i.test(`${subject}\n${bodies.join('\n').slice(0, MAX_ANALYSE)}`)) return fail('not_bank_sender');

    // Use the body that actually carries the alert (text/plain first, then the HTML part); a body whose
    // only money sentence is the subject (a "view this in HTML" stub) loses to one that has its own.
    const all = (bodies.length ? bodies : ['']).map((b) => analyse(subject, b));
    const a = all.find((x) => x.fromBody) || all.find((x) => x.alert) || null;
    let kind = a ? classifyAnalysed(a) : null;
    for (let k = 0; !a && !kind && k < all.length; k++) kind = classifyAnalysed(all[k]);
    if (kind && kind !== 'alert') return fail(kind);
    if (!a) return fail('no_transaction');

    const dateMs = headerDate(h.date);
    const recvMs = toMillis(receivedAt);
    const refMs = dateMs != null && (recvMs == null || Math.abs(dateMs - recvMs) <= 7 * 864e5) ? dateMs : recvMs;
    const smsOpts = { timeZone, sender: bankSenderCode(from) || undefined };
    if (refMs != null) smsOpts.receivedAt = refMs;
    const parsed = parseSms(a.alert, smsOpts);
    if (!parsed) return fail('no_transaction');
    return { ok: true, parsed, alertText: a.alert, from, subject, messageId, date: dateMs != null ? new Date(dateMs).toISOString() : null, kind: 'alert' };
  } catch (e) {
    return fail('unreadable');
  }
}

// ------------------------------------------------------------ helpers ----
const GMAIL_VERIFY_URL_RE = /https:\/\/mail(?:-settings)?\.google\.com\/mail\/(?:u\/\d+\/)?vf(?:-|\?)[^\s<>"'()[\]]+/i;

/**
 * Gmail's "Gmail Forwarding Confirmation" email (from forwarding-noreply@google.com) → { code, url }: the
 * numeric confirmation code and the https://mail-settings.google.com/mail/vf-… verification link (only that
 * host and path are ever returned; url is null when absent). null for anything else.
 */
export function gmailForwardingConfirmation(raw) {
  try {
    const mime = parseMimeFull(raw);
    if (!mime || senderAddress(mime.raw.from) !== 'forwarding-noreply@google.com') return null;
    const subject = cleanSubject(mime.headers.subject);
    const body = [mime.text, mime.html ? htmlToText(mime.html) : ''].join('\n').slice(0, MAX_ANALYSE);
    if (!/forwarding confirmation/i.test(subject) && !/confirmation code/i.test(body)) return null;
    const cm = /confirmation code\s*[:#-]?\s*(\d{5,12})\b/i.exec(body) || /\(#(\d{5,12})\)/.exec(subject);
    const um = GMAIL_VERIFY_URL_RE.exec(body);
    const code = cm ? cm[1] : null;
    const url = um ? um[0].replace(/[.,;:!?]+$/, '') : null;
    return code || url ? { code, url } : null;
  } catch (e) {
    return null;
  }
}

const TOKEN_LOCAL_RE = /^u-([a-z0-9]{16,64})(?:\+[^@]*)?$/;

/**
 * Recipient(s) → the capture token of the first 'u-<token>@…' address, lowercased, or null. Accepts header
 * style values ('"Me" <u-3f9a…@in.example.com>', comma-separated lists, 'u-TOKEN+tag@…'); the token must be
 * 16–64 chars of [a-z0-9]. Display names and other local parts are never read.
 * opts.domain: only accept addresses at exactly that domain.
 */
export function emailTokenFromRecipient(to, opts = {}) {
  try {
    const want = opts && opts.domain ? String(opts.domain).trim().toLowerCase().replace(/^@/, '').replace(/\.$/, '') : null;
    const value = Array.isArray(to) ? to.map((x) => String(x)).join(', ') : to;
    for (const addr of addressList(value)) {
      const at = addr.lastIndexOf('@');
      if (want && addr.slice(at + 1) !== want) continue;
      const m = TOKEN_LOCAL_RE.exec(addr.slice(0, at));
      if (m) return m[1];
    }
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * Parsed transaction (parseSms result) → normalised { amount, last4, date, time, direction } for spotting
 * the same payment arriving by SMS and by email. last4 keeps up to the last 4 digits ('XX917' → '917'), so
 * compare account digits with endsWith (fingerprintsMatch does).
 */
export function fingerprintForDedupe(parsed) {
  const p = parsed && typeof parsed === 'object' ? parsed : {};
  const amt = Number(p.amount);
  const digits = String(p.accountLast4 == null ? '' : p.accountLast4).replace(/\D/g, '');
  const tm = /^(\d{1,2}):(\d{2})$/.exec(String(p.time == null ? '' : p.time).trim());
  const date = String(p.date == null ? '' : p.date).trim();
  return {
    amount: Number.isFinite(amt) && amt > 0 ? Math.round((amt + Number.EPSILON) * 100) / 100 : null,
    last4: digits ? digits.slice(-4) : null,
    date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    time: tm && +tm[1] < 24 ? `${tm[1].padStart(2, '0')}:${tm[2]}` : null,
    direction: p.direction === 'debit' || p.direction === 'credit' ? p.direction : null,
  };
}

/**
 * Do two fingerprints (or parsed transactions) describe the same payment? Same amount and direction,
 * compatible account digits, and the same day — or, when both carry a time, within maxMinutes (an email
 * alert can arrive well after the SMS, and a time taken from the received time drifts with it).
 */
export function fingerprintsMatch(a, b, opts) {
  const maxMinutes = opts && Number.isFinite(Number(opts.maxMinutes)) ? Number(opts.maxMinutes) : 180;
  const norm = (v) => {
    const o = v && typeof v === 'object' ? v : {};
    return 'accountLast4' in o ? fingerprintForDedupe(o) : fingerprintForDedupe({ ...o, accountLast4: o.last4 });
  };
  const x = norm(a);
  const y = norm(b);
  if (x.amount == null || y.amount == null || Math.abs(x.amount - y.amount) > 0.005) return false;
  if (x.direction && y.direction && x.direction !== y.direction) return false;
  if (x.last4 && y.last4 && !x.last4.endsWith(y.last4) && !y.last4.endsWith(x.last4)) return false;
  if (!x.date || !y.date) return false;
  if (x.time && y.time) {
    const mins = (f) => Math.floor(Date.parse(`${f.date}T00:00:00Z`) / 60000) + Number(f.time.slice(0, 2)) * 60 + Number(f.time.slice(3));
    return Math.abs(mins(x) - mins(y)) <= maxMinutes;
  }
  return x.date === y.date;
}
