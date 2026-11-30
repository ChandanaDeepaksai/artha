// Minimal .xlsx reader: every worksheet → rows of strings. Uses the browser's built-in
// DecompressionStream, so no library is needed. It understands what broker holdings exports
// contain (shared strings, inline strings, numbers); it is not a general spreadsheet engine.

const td = new TextDecoder();
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** True when the bytes start like a zip archive (xlsx files are zips). */
export function isZip(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

function zipEntries(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('That file is not a valid Excel (.xlsx) file');
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const entries = {};
  for (let n = 0; n < count && p + 46 <= b.length; n++) {
    if (u32(b, p) !== 0x02014b50) break;
    const method = u16(b, p + 10);
    const csize = u32(b, p + 20);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = td.decode(b.subarray(p + 46, p + 46 + nameLen));
    entries[name] = { method, csize, local };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { b, entries };
}

async function inflateRaw(data) {
  if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot open Excel files — save the file as CSV and upload that instead');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(zip, name) {
  const e = zip.entries[name];
  if (!e) return null;
  const { b } = zip;
  const p = e.local;
  if (u32(b, p) !== 0x04034b50) throw new Error('That Excel file looks damaged');
  const start = p + 30 + u16(b, p + 26) + u16(b, p + 28);
  const data = b.subarray(start, start + e.csize);
  if (e.method === 0) return td.decode(data);
  if (e.method === 8) return td.decode(await inflateRaw(data));
  throw new Error('That Excel file uses an unsupported format — save it as CSV and try again');
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function xmlText(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** Concatenated text of every <t> inside an XML fragment (rich-text runs included). */
const allT = (frag) => [...String(frag).matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');

export function parseSharedStrings(xml) {
  if (!xml) return [];
  return [...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => allT(m[1]));
}

function colIndex(ref) {
  const letters = /^[A-Z]+/i.exec(ref || '');
  if (!letters) return -1;
  let n = 0;
  for (const ch of letters[0].toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Worksheet XML → rows (arrays of trimmed strings, empty rows dropped). */
export function parseSheet(xml, shared = []) {
  const rows = [];
  for (const rm of String(xml || '').matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    const row = [];
    let next = 0;
    for (const cm of rm[1].matchAll(/<c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] || '';
      const body = cm[2] || '';
      const r = /\br="([A-Z]+\d+)"/i.exec(attrs);
      const t = (/\bt="(\w+)"/.exec(attrs) || [])[1] || '';
      const idx = r ? colIndex(r[1]) : next;
      next = idx + 1;
      const v = (/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body) || [])[1];
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = allT(body);
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else val = v != null ? xmlText(v) : '';
      row[idx] = String(val).trim();
    }
    for (let i = 0; i < row.length; i++) if (row[i] == null) row[i] = '';
    if (row.some((x) => x !== '')) rows.push(row);
  }
  return rows;
}

/** Reads an .xlsx ArrayBuffer → [{ name, rows }] in workbook order. */
export async function readXlsx(buf) {
  const zip = zipEntries(buf);
  const shared = parseSharedStrings(await readEntry(zip, 'xl/sharedStrings.xml'));
  const wb = (await readEntry(zip, 'xl/workbook.xml')) || '';
  const rels = (await readEntry(zip, 'xl/_rels/workbook.xml.rels')) || '';
  const relMap = {};
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = (/\bId="([^"]+)"/.exec(m[1]) || [])[1];
    const target = (/\bTarget="([^"]+)"/.exec(m[1]) || [])[1];
    if (id && target) relMap[id] = target.replace(/^\/?xl\//, '').replace(/^\//, '');
  }
  const sheets = [];
  for (const m of wb.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const name = xmlText((/\bname="([^"]*)"/.exec(m[1]) || [])[1] || `Sheet${sheets.length + 1}`);
    const rid = (/\br:id="([^"]+)"/.exec(m[1]) || /\bid="([^"]+)"/.exec(m[1]) || [])[1];
    const target = relMap[rid];
    if (!target) continue;
    const xml = await readEntry(zip, `xl/${target}`);
    if (xml) sheets.push({ name, rows: parseSheet(xml, shared) });
  }
  if (!sheets.length) {
    // Fallback for unusual files: read every worksheet part in name order.
    for (const name of Object.keys(zip.entries).filter((n) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort()) {
      sheets.push({ name: name.replace(/^.*\/|\.xml$/g, ''), rows: parseSheet(await readEntry(zip, name), shared) });
    }
  }
  return sheets;
}
