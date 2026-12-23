// Reads the text of a résumé PDF in the browser (nothing is uploaded to a converter, no library). Understands what word
// processors, Google Docs, Canva, Chrome and LaTeX produce: compressed and object streams, ToUnicode maps, named
// glyphs, form XObjects, two-column layouts and hidden links. Scanned (image-only) PDFs have no text to read; callers
// are told so. Password-protected PDFs are reported, never cracked.
import { inflateZlib } from './inflate.js';

const latin = (b, from = 0, to = b.length) => {
  let s = '';
  for (let i = from; i < to; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, Math.min(to, i + 8192)));
  return s;
};

export class PdfError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

// ------------------------------------------------------------------ objects
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
class Name { constructor(n) { this.name = n; } }
class Ref { constructor(num) { this.num = num; } }
class Op { constructor(op) { this.op = op; } }
const isName = (v, n) => v instanceof Name && (n === undefined || v.name === n);
const isDict = (v) => v != null && typeof v === 'object' && v.constructor === Object;

/** Tokenises PDF syntax from `b` starting at `pos`. */
class Lexer {
  constructor(b, pos = 0, end = b.length) { this.b = b; this.p = pos; this.end = end; }

  skip() {
    const { b, end } = this;
    while (this.p < end) {
      const c = b[this.p];
      if (WS.has(c)) this.p++;
      else if (c === 37) { while (this.p < end && b[this.p] !== 10 && b[this.p] !== 13) this.p++; } else break;
    }
  }

  /** Next object, an Op, or undefined at the end. `refs`: read "12 0 R" as a reference (not inside content streams). */
  next(refs = true) {
    this.skip();
    const { b, end } = this;
    if (this.p >= end) return undefined;
    const c = b[this.p];
    if (c === 47) return this.name();
    if (c === 40) return this.literal();
    if (c === 60) {
      if (b[this.p + 1] === 60) { this.p += 2; return this.dict(refs); }
      return this.hex();
    }
    if (c === 91) {
      this.p++;
      const out = [];
      for (;;) {
        this.skip();
        if (this.p >= end) return out;
        if (b[this.p] === 93) { this.p++; return out; }
        const before = this.p;
        const v = this.next(refs);
        if (v === undefined) return out;
        out.push(v);
        if (this.p === before) this.p++;
      }
    }
    if (c === 93 || c === 41 || c === 123 || c === 125 || c === 62) { this.p += c === 62 && b[this.p + 1] === 62 ? 2 : 1; return new Op(String.fromCharCode(c)); }
    const start = this.p;
    while (this.p < end && !WS.has(b[this.p]) && !DELIM.has(b[this.p])) this.p++;
    if (this.p === start) { this.p++; return null; }
    const w = latin(b, start, this.p);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(w)) {
      if (refs && /^\d+$/.test(w)) {
        const save = this.p;
        const m = /^\s+(\d+)\s+R(?![A-Za-z0-9])/.exec(latin(b, this.p, Math.min(end, this.p + 24)));
        if (m) { this.p = save + m[0].length; return new Ref(Number(w)); }
      }
      return Number(w);
    }
    if (/^[+-]*\d/.test(w)) { const n = parseFloat(w.replace(/^[+-]*-/, '-')); if (Number.isFinite(n)) return n; }
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    return new Op(w);
  }

  name() {
    const { b, end } = this;
    let s = '';
    this.p++;
    while (this.p < end && !WS.has(b[this.p]) && !DELIM.has(b[this.p])) {
      let c = b[this.p++];
      if (c === 35) {
        const h = parseInt(latin(b, this.p, this.p + 2), 16);
        if (Number.isFinite(h)) { c = h; this.p += 2; }
      }
      s += String.fromCharCode(c);
    }
    return new Name(s);
  }

  literal() {
    const { b, end } = this;
    const out = [];
    let depth = 1;
    this.p++;
    while (this.p < end) {
      let c = b[this.p++];
      if (c === 40) depth++;
      else if (c === 41) { if (--depth === 0) break; } else if (c === 92) {
        c = b[this.p++];
        if (c === 110) c = 10;
        else if (c === 114) c = 13;
        else if (c === 116) c = 9;
        else if (c === 98) c = 8;
        else if (c === 102) c = 12;
        else if (c === 13) { if (b[this.p] === 10) this.p++; continue; } else if (c === 10) continue;
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let i = 0; i < 2 && b[this.p] >= 48 && b[this.p] <= 55; i++) v = v * 8 + b[this.p++] - 48;
          c = v & 255;
        }
      }
      out.push(c);
    }
    return Uint8Array.from(out);
  }

  hex() {
    const { b, end } = this;
    let s = '';
    this.p++;
    while (this.p < end && b[this.p] !== 62) { const c = String.fromCharCode(b[this.p++]); if (/[0-9a-f]/i.test(c)) s += c; }
    this.p++;
    if (s.length % 2) s += '0';
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }

  dict(refs) {
    const { b, end } = this;
    const out = {};
    for (;;) {
      this.skip();
      if (this.p >= end) return out;
      if (b[this.p] === 62) { this.p += b[this.p + 1] === 62 ? 2 : 1; return out; }
      if (b[this.p] !== 47) { const before = this.p; this.next(refs); if (this.p === before) this.p++; continue; }
      const key = this.name().name;
      const v = this.next(refs);
      if (v === undefined) return out;
      out[key] = v;
    }
  }
}

function indexOfSeq(b, word, from) {
  const w = Uint8Array.from(word, (c) => c.charCodeAt(0));
  for (let i = b.indexOf(w[0], from); i >= 0; i = b.indexOf(w[0], i + 1)) {
    let k = 1;
    while (k < w.length && b[i + k] === w[k]) k++;
    if (k === w.length) return i;
  }
  return -1;
}

const ascii85 = (d) => {
  const out = [];
  let t = [];
  for (const c of d) {
    if (c === 126) break;
    if (WS.has(c)) continue;
    if (c === 122 && !t.length) { out.push(0, 0, 0, 0); continue; }
    if (c < 33 || c > 117) continue;
    t.push(c - 33);
    if (t.length === 5) { const v = t.reduce((a, x) => a * 85 + x, 0); out.push((v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255); t = []; }
  }
  if (t.length > 1) {
    const n = t.length;
    while (t.length < 5) t.push(84);
    const v = t.reduce((a, x) => a * 85 + x, 0);
    out.push(...[(v / 16777216) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255].slice(0, n - 1));
  }
  return Uint8Array.from(out);
};

function unpredict(d, parms) {
  const pred = Number(parms.Predictor) || 1;
  if (pred < 10) return d;
  const bpp = Math.max(1, Math.ceil(((Number(parms.Colors) || 1) * (Number(parms.BitsPerComponent) || 8)) / 8));
  const cols = Math.ceil(((Number(parms.Columns) || 1) * (Number(parms.Colors) || 1) * (Number(parms.BitsPerComponent) || 8)) / 8);
  const rows = Math.floor(d.length / (cols + 1));
  const out = new Uint8Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    const type = d[r * (cols + 1)];
    for (let i = 0; i < cols; i++) {
      const raw = d[r * (cols + 1) + 1 + i];
      const a = i >= bpp ? out[r * cols + i - bpp] : 0;
      const up = r ? out[(r - 1) * cols + i] : 0;
      const c = r && i >= bpp ? out[(r - 1) * cols + i - bpp] : 0;
      let add = 0;
      if (type === 1) add = a;
      else if (type === 2) add = up;
      else if (type === 3) add = (a + up) >> 1;
      else if (type === 4) { const p = a + up - c; const pa = Math.abs(p - a); const pb = Math.abs(p - up); const pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[r * cols + i] = (raw + add) & 255;
    }
  }
  return out;
}

/** The document: every object by number (the newest copy wins), read by scanning, so damaged tables don't matter. */
class Doc {
  constructor(b) {
    this.b = b;
    this.objs = new Map();
    this.trailers = [];
    this.scan();
    for (const s of [...this.objs.values()].filter((o) => o && o.stream && isName(o.dict.Type, 'XRef'))) this.trailers.push(s.dict);
    if (!this.trailers.some((t) => t.Encrypt)) this.expandObjectStreams();
  }

  scan() {
    const { b } = this;
    const re = /(?:^|[\s>])(\d{1,7})\s+(\d{1,5})\s+obj\b|\btrailer\b/g;
    const text = latin(b);
    let m;
    while ((m = re.exec(text))) {
      const lx = new Lexer(b, re.lastIndex);
      if (m[1] === undefined) { const t = lx.next(); if (isDict(t)) this.trailers.push(t); continue; }
      let v;
      try { v = lx.next(); } catch { v = null; }
      if (isDict(v)) {
        lx.skip();
        if (latin(b, lx.p, lx.p + 6) === 'stream') {
          let start = lx.p + 6;
          if (b[start] === 13) start++;
          if (b[start] === 10) start++;
          let end = typeof v.Length === 'number' ? start + v.Length : -1;
          if (end < 0 || end > b.length || !/^\s*endstream/.test(latin(b, end, end + 14))) {
            end = indexOfSeq(b, 'endstream', start);
            if (end < 0) end = b.length;
          }
          v = { stream: true, dict: v, start, end };
          re.lastIndex = end;
        } else re.lastIndex = Math.max(re.lastIndex, lx.p - 1);
      }
      this.objs.set(Number(m[1]), v);
    }
  }

  expandObjectStreams() {
    for (const o of [...this.objs.values()]) {
      if (!o || !o.stream || !isName(o.dict.Type, 'ObjStm')) continue;
      const d = this.data(o);
      const first = Number(this.get(o.dict.First)) || 0;
      const head = new Lexer(d, 0, first);
      const pairs = [];
      for (;;) { const num = head.next(false); const off = head.next(false); if (typeof num !== 'number' || typeof off !== 'number') break; pairs.push([num, off]); }
      for (const [num, off] of pairs) {
        const v = new Lexer(d, first + off).next();
        const had = this.objs.get(num);
        if (had === undefined || (had && had.fromStream)) { if (isDict(v)) Object.defineProperty(v, 'fromStream', { value: true, enumerable: false }); this.objs.set(num, v); }
      }
    }
  }

  get(v, depth = 0) { return v instanceof Ref && depth < 12 ? this.get(this.objs.get(v.num), depth + 1) : v; }

  dict(v) { const o = this.get(v); return o && o.stream ? o.dict : isDict(o) ? o : {}; }

  /** Decoded bytes of a stream object. */
  data(s) {
    if (s.decoded) return s.decoded;
    let d = this.b.subarray(s.start, s.end);
    const filters = [].concat(this.get(s.dict.Filter) ?? []).map((f) => this.get(f));
    const parms = [].concat(this.get(s.dict.DecodeParms) ?? []).map((p) => this.dict(p));
    filters.forEach((f, i) => {
      const n = f && f.name;
      if (n === 'FlateDecode' || n === 'Fl') d = unpredict(inflateZlib(d), Object.fromEntries(Object.entries(parms[i] || {}).map(([k, v]) => [k, this.get(v)])));
      else if (n === 'ASCII85Decode' || n === 'A85') d = ascii85(d);
      else if (n === 'ASCIIHexDecode' || n === 'AHx') d = new Lexer(Uint8Array.from([60, ...d, 62])).hex();
      else d = new Uint8Array(0); // images and rarely used filters: no text in there
    });
    s.decoded = d;
    return d;
  }
}

// ------------------------------------------------------------------ fonts
const WIN = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const MAC = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u00a0ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';
const GLYPHS = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '’', quoteleft: '‘',
  parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', minus: '-', period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=',
  greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|',
  braceright: '}', asciitilde: '~', similar: '~', endash: '–', emdash: '—', bullet: '•', textbullet: '•', openbullet: '◦', periodcentered: '·', middot: '·', ellipsis: '…',
  quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', f_i: 'fi', f_l: 'fl', f_f: 'ff', t_t: 'tt',
  t_i: 'ti', f_f_i: 'ffi', f_t: 'ft', copyright: '©', registered: '®', trademark: '™', degree: '°', section: '§', Euro: '€', sterling: '£', yen: '¥', cent: '¢', rupee: '₹',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', nbspace: ' ', sfthyphen: '-', multiply: '×', divide: '÷',
  plusminus: '±', approxequal: '≈', lessequal: '≤', greaterequal: '≥', arrowright: '→', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', dotlessi: 'ı',
  onesuperior: '¹', twosuperior: '²', threesuperior: '³', onehalf: '½', onequarter: '¼', visiblespace: ' ', square: '▪', blacksquare: '▪', check: '✓', checkmark: '✓',
};
const ACCENTS = { grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308', ring: '\u030a', caron: '\u030c', cedilla: '\u0327', macron: '\u0304', ogonek: '\u0328', breve: '\u0306', dotaccent: '\u0307' };

function glyphText(name) {
  if (!name || name === '.notdef') return '';
  if (Object.prototype.hasOwnProperty.call(GLYPHS, name)) return GLYPHS[name];
  if (/^[A-Za-z]$/.test(name)) return name;
  let m = /^uni([0-9A-F]{4})/i.exec(name) || /^u([0-9A-F]{4,6})$/i.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  m = /^([A-Za-z])(grave|acute|circumflex|tilde|dieresis|ring|caron|cedilla|macron|ogonek|breve|dotaccent)$/.exec(name);
  if (m) return (m[1] + ACCENTS[m[2]]).normalize('NFC');
  const base = name.split('.')[0]; // "a.sc", "one.oldstyle"
  return base && base !== name ? glyphText(base) : '';
}

const beText = (b) => { let s = ''; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); return b.length === 1 ? String.fromCharCode(b[0]) : s; };
const beNum = (b) => { let n = 0; for (const x of b) n = n * 256 + x; return n; };

/** ToUnicode CMap → { map: code → text, bytes: how many bytes one code uses }. */
function parseCMap(d) {
  const map = new Map();
  let bytes = 0;
  const lx = new Lexer(d);
  let stack = [];
  for (let guard = 0; guard < 400000; guard++) {
    const t = lx.next(false);
    if (t === undefined) break;
    if (!(t instanceof Op)) { stack.push(t); continue; }
    if (t.op === 'endcodespacerange') { for (const x of stack) if (x instanceof Uint8Array) bytes = Math.max(bytes, x.length); } else if (t.op === 'endbfchar') {
      for (let i = 0; i + 1 < stack.length; i += 2) if (stack[i] instanceof Uint8Array && stack[i + 1] instanceof Uint8Array) { map.set(beNum(stack[i]), beText(stack[i + 1])); bytes = bytes || stack[i].length; }
    } else if (t.op === 'endbfrange') {
      for (let i = 0; i + 2 < stack.length; i += 3) {
        const [lo, hi, to] = [stack[i], stack[i + 1], stack[i + 2]];
        if (!(lo instanceof Uint8Array) || !(hi instanceof Uint8Array)) continue;
        bytes = bytes || lo.length;
        const a = beNum(lo);
        const z = Math.min(beNum(hi), a + 65535);
        for (let c = a; c <= z; c++) {
          if (Array.isArray(to)) { if (to[c - a] instanceof Uint8Array) map.set(c, beText(to[c - a])); } else if (to instanceof Uint8Array && to.length) {
            const u = beText(to);
            const last = u.charCodeAt(u.length - 1) + (c - a);
            map.set(c, u.slice(0, -1) + String.fromCharCode(last));
          }
        }
      }
    }
    if (/^(?:begin|end)/.test(t.op)) stack = [];
  }
  return { map, bytes: bytes || 1 };
}

function loadFont(doc, ref) {
  const f = doc.dict(ref);
  const type = (doc.get(f.Subtype) || {}).name;
  const uni = doc.get(f.ToUnicode);
  const cmap = uni && uni.stream ? parseCMap(doc.data(uni)) : null;
  if (type === 'Type0') {
    const df = doc.dict([].concat(doc.get(f.DescendantFonts) || [])[0]);
    const widths = new Map();
    const W = [].concat(doc.get(df.W) || []).map((x) => doc.get(x));
    for (let i = 0; i < W.length;) {
      if (Array.isArray(W[i + 1])) { W[i + 1].forEach((w, k) => widths.set(W[i] + k, Number(doc.get(w)) || 0)); i += 2; } else {
        for (let c = W[i]; c <= Math.min(W[i + 1], W[i] + 20000); c++) widths.set(c, Number(W[i + 2]) || 0);
        i += 3;
      }
    }
    const dw = Number(doc.get(df.DW) ?? 1000);
    const enc = doc.get(f.Encoding);
    const direct = enc instanceof Name && /^Uni.*(?:UCS2|UTF16)/.test(enc.name);
    return {
      bytes: 2, scale: 0.001, unreadable: !cmap && !direct,
      text: (c) => (cmap ? cmap.map.get(c) ?? '' : direct ? String.fromCharCode(c) : ''),
      width: (c) => widths.get(c) ?? dw,
    };
  }
  const enc = doc.get(f.Encoding);
  const base = enc instanceof Name ? enc.name : isDict(enc) && doc.get(enc.BaseEncoding) instanceof Name ? doc.get(enc.BaseEncoding).name : '';
  const table = new Array(256);
  for (let c = 0; c < 256; c++) table[c] = c < 32 ? '' : c < 127 ? String.fromCharCode(c) : base === 'MacRomanEncoding' ? MAC[c - 128] || '' : c < 160 ? WIN[c - 128] || '' : String.fromCharCode(c);
  let named = 0;
  if (isDict(enc)) {
    let code = 0;
    for (const x of [].concat(doc.get(enc.Differences) || [])) {
      const v = doc.get(x);
      if (typeof v === 'number') code = v;
      else if (v instanceof Name) { const g = glyphText(v.name); if (g) named++; table[code] = g; code++; }
    }
  }
  const first = Number(doc.get(f.FirstChar)) || 0;
  const widths = [].concat(doc.get(f.Widths) || []).map((w) => Number(doc.get(w)) || 0);
  const desc = doc.dict(f.FontDescriptor);
  const missing = Number(doc.get(desc.MissingWidth)) || 500;
  const matrix = [].concat(doc.get(f.FontMatrix) || []).map((x) => Number(doc.get(x)));
  const symbolic = !!(Number(doc.get(desc.Flags)) & 4) && !enc && !cmap && !!(desc.FontFile2 || desc.FontFile3 || desc.FontFile);
  return {
    bytes: 1, scale: type === 'Type3' && matrix[0] ? matrix[0] : 0.001, unreadable: symbolic || (type === 'Type3' && !cmap && !named),
    text: (c) => (cmap && cmap.map.has(c) ? cmap.map.get(c) : table[c] || ''),
    width: (c) => widths[c - first] ?? missing,
  };
}

// ------------------------------------------------------------------ page content → positioned text
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];

function readContent(doc, bytes, resources, base, sink, stats, depth = 0) {
  const lx = new Lexer(bytes);
  const fonts = doc.dict(resources.Font);
  const xobjects = doc.dict(resources.XObject);
  const cache = stats.fonts;
  let g = { ctm: base, font: null, size: 0, tc: 0, tw: 0, tz: 1, tl: 0, rise: 0 };
  const saved = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let lm = tm;
  let args = [];
  const marked = []; // ActualText replacements: the readable text of a run of glyphs

  const show = (str) => {
    if (!(str instanceof Uint8Array) || !g.font) return;
    const { font } = g;
    let text = '';
    const start = mul([g.size * g.tz, 0, 0, g.size, 0, g.rise], mul(tm, g.ctm));
    let adv = 0;
    for (let i = 0; i + font.bytes <= str.length; i += font.bytes) {
      const c = font.bytes === 2 ? (str[i] << 8) | str[i + 1] : str[i];
      text += font.text(c);
      adv += (font.width(c) * font.scale * g.size + g.tc + (font.bytes === 1 && c === 32 ? g.tw : 0)) * g.tz;
    }
    if (font.unreadable) stats.unreadable += str.length / font.bytes;
    stats.chars += text.length;
    tm = mul([1, 0, 0, 1, adv, 0], tm);
    const end = mul(tm, g.ctm);
    const act = marked.find((m) => m && m.text != null);
    if (act) { if (act.used) return; act.used = true; text = act.text; }
    if (!text) return;
    sink.push({ x: start[4], y: start[5], end: end[4], size: Math.hypot(start[2], start[3]) || 1, text, tilt: Math.abs(start[1]) > Math.abs(start[0]) });
  };
  const newline = (x, y) => { lm = mul([1, 0, 0, 1, x, y], lm); tm = lm; };

  for (let guard = 0; guard < 2000000; guard++) {
    const t = lx.next(false);
    if (t === undefined) break;
    if (!(t instanceof Op)) { args.push(t); if (args.length > 64) args.shift(); continue; }
    const n = (i) => (typeof args[i] === 'number' ? args[i] : 0);
    switch (t.op) {
      case 'q': saved.push(g); g = { ...g }; break;
      case 'Q': if (saved.length) g = saved.pop(); break;
      case 'cm': g.ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], g.ctm); break;
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; lm = tm; break;
      case 'Tf': {
        const key = args[0] instanceof Name ? args[0].name : '';
        const ref = fonts[key];
        const id = ref instanceof Ref ? ref.num : ref;
        if (ref !== undefined) { if (!cache.has(id)) cache.set(id, loadFont(doc, ref)); g.font = cache.get(id); }
        g.size = n(1);
        break;
      }
      case 'Tc': g.tc = n(0); break;
      case 'Tw': g.tw = n(0); break;
      case 'Tz': g.tz = n(0) / 100 || 1; break;
      case 'TL': g.tl = n(0); break;
      case 'Ts': g.rise = n(0); break;
      case 'Td': newline(n(0), n(1)); break;
      case 'TD': g.tl = -n(1); newline(n(0), n(1)); break;
      case 'Tm': lm = [n(0), n(1), n(2), n(3), n(4), n(5)]; tm = lm; break;
      case 'T*': newline(0, -g.tl); break;
      case 'Tj': show(args[0]); break;
      case "'": newline(0, -g.tl); show(args[0]); break;
      case '"': g.tw = n(0); g.tc = n(1); newline(0, -g.tl); show(args[2]); break;
      case 'TJ':
        for (const x of Array.isArray(args[0]) ? args[0] : []) {
          if (typeof x === 'number') tm = mul([1, 0, 0, 1, (-x / 1000) * g.size * g.tz, 0], tm);
          else show(x);
        }
        break;
      case 'BMC': marked.push(null); break;
      case 'BDC': {
        const p = isDict(args[1]) ? args[1] : args[1] instanceof Name ? doc.dict(doc.dict(resources.Properties)[args[1].name]) : {};
        const a = doc.get(p.ActualText);
        marked.push(a instanceof Uint8Array ? { text: a[0] === 254 && a[1] === 255 ? beText(a.subarray(2)) : latin(a), used: false } : null);
        break;
      }
      case 'EMC': marked.pop(); break;
      case 'Do': {
        const x = args[0] instanceof Name ? doc.get(xobjects[args[0].name]) : null;
        if (x && x.stream && isName(doc.get(x.dict.Subtype), 'Form') && depth < 8) {
          const m = [].concat(doc.get(x.dict.Matrix) || [1, 0, 0, 1, 0, 0]).map((v) => Number(doc.get(v)) || 0);
          readContent(doc, doc.data(x), x.dict.Resources ? doc.dict(x.dict.Resources) : resources, mul(m, g.ctm), sink, stats, depth + 1);
        } else if (x && x.stream) stats.images++;
        break;
      }
      case 'BI': { const at = indexOfSeq(bytes, 'EI', lx.p); lx.p = at < 0 ? bytes.length : at + 2; stats.images++; break; }
      default: break;
    }
    args = [];
  }
}

// ------------------------------------------------------------------ positioned text → lines in reading order
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** Runs that sit on the same baseline → one line of segments; a wide gap starts a new segment (a right-aligned date). */
function toLines(runs) {
  const rows = [];
  for (const r of [...runs].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const row = rows.find((l) => Math.abs(l.y - r.y) <= Math.max(1.2, Math.min(l.size, r.size) * 0.38) && !(rows.length > 40 && l.y - r.y > 40));
    if (row) { row.runs.push(r); if (r.size > row.size) row.size = r.size; } else rows.push({ y: r.y, size: r.size, runs: [r] });
  }
  return rows.map((row) => {
    const segs = [];
    let cur = null;
    for (const r of row.runs.sort((a, b) => a.x - b.x)) {
      const gap = cur ? r.x - cur.end : 0;
      const em = Math.min(row.size, r.size);
      if (!cur || gap > em * 1.9) { cur = { x: r.x, end: r.end, text: r.text }; segs.push(cur); continue; }
      const spaced = /\s$/.test(cur.text) || /^\s/.test(r.text);
      if (gap < -em * 0.45 && cur.text.endsWith(r.text) && r.end - cur.end < em * 0.3) continue; // fake bold: the same text drawn twice
      cur.text += (!spaced && gap > em * 0.17 ? ' ' : '') + r.text;
      cur.end = Math.max(cur.end, r.end);
    }
    return { y: row.y, size: row.size, segs: segs.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() })).filter((s) => s.text) };
  }).filter((l) => l.segs.length);
}

/** The x position between two columns, or null for an ordinary single-column page. */
function findGutter(lines, width) {
  if (lines.length < 14) return null;
  const body = median(lines.map((l) => l.size));
  let best = null;
  for (let x = width * 0.22; x <= width * 0.78; x += 4) {
    let left = 0; let right = 0; let crossing = 0; let leftText = 0; let rightText = 0;
    for (const l of lines) {
      let a = false; let b = false; let c = false;
      for (const s of l.segs) {
        if (s.end <= x + 1) { a = true; leftText += s.text.length; } else if (s.x >= x - 1) { b = true; rightText += s.text.length; } else c = true;
      }
      if (c) crossing++;
      if (a) left++;
      if (b) right++;
    }
    const n = lines.length;
    // Right-aligned dates touch few lines and carry little text; a real second column does neither.
    if (crossing <= n * 0.16 && left >= n * 0.3 && right >= n * 0.3 && Math.min(leftText, rightText) >= Math.max(180, (leftText + rightText) * 0.16)) {
      const clear = Math.min(...lines.flatMap((l) => l.segs.map((s) => (s.x >= x - 1 ? s.x - x : s.end <= x + 1 ? x - s.end : Infinity))));
      const score = clear + (n - crossing) / n + (body ? 0 : 0);
      if (!best || crossing < best.crossing || (crossing === best.crossing && score > best.score)) best = { x, crossing, score };
    }
  }
  return best ? best.x : null;
}

function layout(runs, width) {
  const lines = toLines(runs.filter((r) => !r.tilt));
  const join = (segs) => segs.map((s) => s.text).join('\t');
  const gutter = findGutter(lines, width);
  if (gutter == null) return lines.map((l) => ({ text: join(l.segs), size: l.size, y: l.y, x: l.segs[0].x }));
  const out = [];
  let left = [];
  let right = [];
  const flush = () => { out.push(...left, ...right); left = []; right = []; };
  for (const l of lines) {
    if (l.segs.some((s) => s.x < gutter - 1 && s.end > gutter + 1)) { flush(); out.push({ text: join(l.segs), size: l.size, y: l.y, x: l.segs[0].x }); continue; }
    const a = l.segs.filter((s) => s.end <= gutter + 1);
    const b = l.segs.filter((s) => s.end > gutter + 1);
    if (a.length) left.push({ text: join(a), size: l.size, y: l.y, x: a[0].x });
    if (b.length) right.push({ text: join(b), size: l.size, y: l.y, x: b[0].x });
  }
  flush();
  out.columns = 2;
  return out;
}

function pagesOf(doc) {
  const root = doc.trailers.map((t) => doc.dict(t.Root)).find((r) => r && r.Pages) || [...doc.objs.values()].find((o) => isDict(o) && isName(o.Type, 'Catalog')) || {};
  const out = [];
  const seen = new Set();
  const walk = (ref, inherited, depth) => {
    const node = doc.dict(ref);
    if (seen.has(node) || depth > 40 || out.length >= 40) return;
    seen.add(node);
    const own = { Resources: node.Resources ?? inherited.Resources, MediaBox: node.MediaBox ?? inherited.MediaBox };
    const kids = doc.get(node.Kids);
    if (Array.isArray(kids)) kids.forEach((k) => walk(k, own, depth + 1));
    else if (node.Contents !== undefined || isName(doc.get(node.Type), 'Page')) out.push({ node, ...own });
  };
  walk(root.Pages, {}, 0);
  if (!out.length) for (const o of doc.objs.values()) if (isDict(o) && isName(o.Type, 'Page')) out.push({ node: o, Resources: o.Resources, MediaBox: o.MediaBox });
  return out;
}

/**
 * PDF bytes → { text, lines: [{ text, size, page }], pages, links: [url], columns, unreadable (0–1), images }.
 * Segments of one line are separated by a tab. Throws PdfError with code 'not-pdf' | 'locked' | 'empty'.
 */
export function readPdf(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!/%PDF-/.test(latin(b, 0, Math.min(1024, b.length)))) throw new PdfError('That file isn’t a PDF.', 'not-pdf');
  const doc = new Doc(b);
  if (doc.trailers.some((t) => t.Encrypt)) throw new PdfError('This PDF is locked with a password or restrictions. Export it again without protection, or upload the Word file.', 'locked');
  const stats = { chars: 0, unreadable: 0, images: 0, fonts: new Map() };
  const lines = [];
  const links = [];
  let columns = 1;
  const pages = pagesOf(doc);
  pages.forEach((p, i) => {
    const runs = [];
    const chunks = [].concat(doc.get(p.node.Contents) ?? []).map((c) => doc.get(c)).filter((c) => c && c.stream).map((c) => doc.data(c));
    const all = new Uint8Array(chunks.reduce((a, c) => a + c.length + 1, 0));
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; all[o++] = 10; }
    readContent(doc, all, doc.dict(p.Resources), [1, 0, 0, 1, 0, 0], runs, stats);
    const box = [].concat(doc.get(p.MediaBox) || [0, 0, 612, 792]).map((v) => Number(doc.get(v)) || 0);
    const laid = layout(runs.map((r) => ({ ...r, x: r.x - box[0], end: r.end - box[0] })), Math.max(200, box[2] - box[0]));
    if (laid.columns) columns = 2;
    for (const l of laid) lines.push({ text: l.text, size: Math.round(l.size * 10) / 10, page: i + 1, x: Math.round(l.x), y: Math.round(l.y * 10) / 10 });
    for (const a of [].concat(doc.get(p.node.Annots) || [])) {
      const uri = doc.get(doc.dict(doc.dict(a).A).URI);
      if (uri instanceof Uint8Array) { const u = latin(uri).trim(); if (u && !links.includes(u)) links.push(u); }
    }
  });
  if (!lines.length) {
    throw new PdfError(stats.images || pages.length ? 'This PDF has no readable text — it looks like a scan or picture. Export your résumé as a PDF from Word, Google Docs or Overleaf instead.' : 'This PDF looks empty or damaged.', 'empty');
  }
  const total = stats.chars + stats.unreadable;
  return { text: lines.map((l) => l.text).join('\n'), lines, pages: pages.length, links, columns, unreadable: total ? stats.unreadable / total : 0, images: stats.images };
}
