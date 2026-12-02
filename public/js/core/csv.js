// CSV statement import: tolerant parser + column mapping + row conversion.
import { merchantFromNarration } from './sms-parser.js';
import { classifyPayment } from './categorize.js';
import { hashString, round2 } from '../lib/util.js';
import { pad } from '../lib/dates.js';

/** RFC-4180-ish CSV parser with delimiter auto-detection (comma, semicolon, tab). */
export function parseCSV(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const firstLines = src.split(/\r?\n/).slice(0, 15).join('\n');
  const counts = { ',': 0, ';': 0, '\t': 0 };
  for (const ch of firstLines) if (ch in counts) counts[ch]++;
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim()));
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((x) => x.trim() !== '')) rows.push(row.map((x) => x.trim()));
  return rows;
}

const H = {
  date: /^(txn|transaction|tran|posting|value)?\s*\.?\s*date$|^date$|^txn\s*dt$/i,
  desc: /narration|description|particulars|details|remarks|merchant|payee|transaction\s*details/i,
  debit: /debit|withdrawal|\bdr\b|paid\s*out|money\s*out/i,
  credit: /credit|deposit|\bcr\b|paid\s*in|money\s*in/i,
  amount: /^amount|txn\s*amount|transaction\s*amount|amount\s*\(/i,
  type: /^type$|dr\s*\/\s*cr|cr\s*\/\s*dr|debit\s*\/\s*credit|txn\s*type/i,
  ref: /ref|chq|cheque|utr/i,
};

/** Locate the header row (bank exports often have preamble lines). */
export function detectHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i].map((x) => x.toLowerCase());
    const hasDate = r.some((x) => /date/.test(x));
    const hasMoney = r.some((x) => /amount|debit|credit|withdrawal|deposit/.test(x));
    if (hasDate && hasMoney) return i;
  }
  return 0;
}

export function guessMapping(headers) {
  const find = (re, exclude = []) => headers.findIndex((h, i) => re.test(h) && !exclude.includes(i));
  let date = headers.findIndex((h) => /^(txn|transaction|tran)\s*\.?\s*date$/i.test(h));
  if (date < 0) date = find(H.date);
  if (date < 0) date = headers.findIndex((h) => /date/i.test(h));
  const desc = find(H.desc);
  const debit = find(H.debit, [date, desc]);
  const credit = find(H.credit, [date, desc, debit]);
  const amount = debit < 0 || credit < 0 ? find(H.amount, [date, desc]) : -1;
  const type = find(H.type, [date, desc, debit, credit, amount]);
  const ref = find(H.ref, [date, desc, debit, credit, amount, type]);
  return { date, desc, debit, credit, amount, type, ref };
}

const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** Detect day/month order from sample date strings. */
export function detectDateOrder(samples) {
  let dmy = 0;
  let mdy = 0;
  for (const s of samples) {
    const m = String(s).match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
    if (!m) continue;
    if (Number(m[1]) > 12) dmy++;
    if (Number(m[2]) > 12) mdy++;
  }
  return mdy > dmy ? 'mdy' : 'dmy';
}

export function parseDateFlexible(s, order = 'dmy') {
  const str = String(s || '').trim();
  let m = str.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return ymd(m[1], m[2], m[3]);
  m = str.match(/^(\d{1,2})[-/.\s]([A-Za-z]{3,9})[-/.\s,]*(\d{2,4})/);
  if (m && MON[m[2].toLowerCase().slice(0, 4)] || (m && MON[m[2].toLowerCase().slice(0, 3)])) {
    return ymd(m[3], MON[m[2].toLowerCase().slice(0, 4)] || MON[m[2].toLowerCase().slice(0, 3)], m[1]);
  }
  m = str.match(/^([A-Za-z]{3,9})[-/.\s](\d{1,2}),?[-/.\s](\d{2,4})/);
  if (m && MON[m[1].toLowerCase().slice(0, 3)]) return ymd(m[3], MON[m[1].toLowerCase().slice(0, 3)], m[2]);
  m = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return order === 'mdy' ? ymd(m[3], m[1], m[2]) : ymd(m[3], m[2], m[1]);
  return null;
}

function ymd(y, mo, d) {
  let yy = Number(y);
  if (yy < 100) yy += 2000;
  const mm = Number(mo);
  const dd = Number(d);
  if (!(mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31)) return null;
  return `${yy}-${pad(mm)}-${pad(dd)}`;
}

export function parseCsvAmount(s) {
  if (s == null) return null;
  const str = String(s).trim();
  if (!str || str === '-') return null;
  const neg = /^\(.*\)$/.test(str) || /^-/.test(str) || /\bdr\.?$/i.test(str);
  const n = parseFloat(str.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(n)) return null;
  return neg ? -n : n;
}

/**
 * Convert CSV rows (after the header) into transaction drafts.
 * opts: { mapping, order, accountId, accounts, rules, categories, affectsBalance }
 */
export function rowsToTransactions(rows, opts) {
  const { mapping: mp, order = 'dmy', accountId = null, accounts = [], rules = [], categories = [], affectsBalance = false } = opts;
  const account = accountId ? (accounts || []).find((a) => a.id === accountId) || null : null;
  const out = [];
  for (const r of rows) {
    const date = parseDateFlexible(r[mp.date], order);
    if (!date) continue;
    const desc = mp.desc >= 0 ? r[mp.desc] || '' : '';
    let amount = null;
    let direction = 'debit';
    if (mp.debit >= 0 || mp.credit >= 0) {
      const d = mp.debit >= 0 ? parseCsvAmount(r[mp.debit]) : null;
      const c = mp.credit >= 0 ? parseCsvAmount(r[mp.credit]) : null;
      if (d && Math.abs(d) > 0) { amount = Math.abs(d); direction = 'debit'; }
      else if (c && Math.abs(c) > 0) { amount = Math.abs(c); direction = 'credit'; }
    } else if (mp.amount >= 0) {
      const a = parseCsvAmount(r[mp.amount]);
      if (a != null && a !== 0) {
        amount = Math.abs(a);
        direction = a < 0 ? 'debit' : 'credit';
        if (mp.type >= 0) {
          const t = String(r[mp.type] || '').toLowerCase();
          if (/^d|debit|dr/.test(t)) direction = 'debit';
          else if (/^c|credit|cr/.test(t)) direction = 'credit';
        }
      }
    }
    if (!amount) continue;
    const info = merchantFromNarration(desc) || {};
    const fromCard = !!((account && account.type === 'credit_card') || info.method === 'card');
    const c = classifyPayment({ merchant: info.merchant || desc.slice(0, 60) || 'Unknown', merchantRaw: desc, vpa: info.vpa, text: desc, direction, fromCard }, { rules, categories });
    const merchant = c.merchant || 'Unknown';
    const cat = c.category;
    let type = direction === 'credit' ? 'income' : 'expense';
    if (cat && cat.type === 'transfer') type = 'transfer';
    const refRaw = (mp.ref >= 0 && r[mp.ref]) || info.ref || null;
    out.push({
      date, time: null, amount: round2(amount), type,
      category_id: cat ? cat.id : null,
      account_id: type === 'transfer' && direction === 'credit' ? null : accountId,
      to_account_id: type === 'transfer' && direction === 'credit' ? accountId : null,
      merchant, note: '', method: info.method || 'other', app: null, source: 'import',
      ref: refRaw && String(refRaw).replace(/^0+$/, '') ? `csv:${refRaw}:${direction[0]}` : `c${hashString(`${date}|${amount}|${desc}|${direction}`)}`,
      raw: desc || null, affects_balance: !!affectsBalance, tags: [],
    });
  }
  return out;
}
