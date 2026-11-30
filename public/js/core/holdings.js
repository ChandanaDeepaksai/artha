// Stock holdings: broker catalogue, holdings-file parsing (CSV / Excel rows), normalisation,
// live valuation and portfolio summaries. Pure functions — shared by the browser and tests.

/**
 * Brokers Artha knows. `api`: how a live connection works when the site owner has enabled it
 * ('oauth' = log in at the broker, 'token' = paste an access token), or null (file import only).
 * `file`: where the user downloads a holdings file in that broker's app/website.
 */
export const BROKERS = [
  { id: 'zerodha', name: 'Zerodha', color: '#387ED1', api: 'oauth', file: 'Console (console.zerodha.com) → Portfolio → Holdings → XLSX. Or in Kite web: Holdings → Download (CSV).' },
  { id: 'groww', name: 'Groww', color: '#00B386', api: 'token', file: 'Groww → Profile → Reports → Holdings → Stocks → Holdings statement → Download (Excel).',
    token: { label: 'Access token', help: 'Only if you subscribe to Groww’s Trading API: Groww → Profile → Settings → Trading APIs → Generate API keys → Access Token.' } },
  { id: 'upstox', name: 'Upstox', color: '#5A298B', api: 'oauth', file: 'Upstox app → My account → Reports → Holdings report → Get report → Download (Excel).' },
  { id: 'angelone', name: 'Angel One', color: '#F57C00', api: 'oauth', file: 'Angel One → Portfolio → Equity → download icon (top right) → full download (Excel).' },
  { id: 'dhan', name: 'Dhan', color: '#1D4ED8', api: 'token', file: 'web.dhan.co → Profile → Statements & Reports → Holding Summary → CSV or Excel.',
    token: { label: 'Access token', clientId: true, help: 'web.dhan.co → My Profile → Access DhanHQ APIs → Generate access token (valid 24 hours). Your client ID is shown on the same page.' } },
  { id: 'fyers', name: 'Fyers', color: '#253C6E', api: 'oauth', file: 'Fyers web → Portfolio → Holdings → Download / Export (CSV).' },
  { id: 'icicidirect', name: 'ICICI Direct', color: '#AE282E', api: null, file: 'icicidirect.com → Stocks → Portfolio → Download icon → Excel or CSV.' },
  { id: 'hdfcsky', name: 'HDFC Sky / Securities', color: '#004C8F', api: null, file: 'Profile → Reports → Holdings (or Demat holdings) → Download / Export (Excel).' },
  { id: 'kotak', name: 'Kotak Neo / Securities', color: '#E4202E', api: null, file: 'Profile → Reports → Holdings → Download / Export (Excel).' },
  { id: '5paisa', name: '5paisa', color: '#5B3FA0', api: null, file: 'Profile → Reports → Holdings → Download (Excel).' },
  { id: 'paytmmoney', name: 'Paytm Money', color: '#00B9F1', api: null, file: 'Stocks → Holdings → Download, or Profile → Reports → Holdings statement (Excel).' },
  { id: 'motilal', name: 'Motilal Oswal', color: '#D8A229', api: null, file: 'Portfolio → Holdings → Download / Export (Excel).' },
  { id: 'sharekhan', name: 'Sharekhan', color: '#DE3A30', api: null, file: 'Portfolio → Holdings → Download / Export (Excel).' },
  { id: 'other', name: 'Other broker', color: '#66758A', api: null, file: 'In your broker’s app or website, open Portfolio → Holdings and look for Download / Export (CSV or Excel).' },
];
export const brokerById = (id) => BROKERS.find((b) => b.id === id) || { id, name: id, color: '#66758A', api: null, file: '' };
export const brokerInitials = (b) => (b.name || '?').replace(/[^A-Za-z0-9 ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

// ------------------------------------------------------------------ parsing helpers
/** '₹1,23,456.70', '(1,200)', '-12.5%' → number (NaN when not a number). */
export function toNumber(v) {
  if (typeof v === 'number') return v;
  let s = String(v == null ? '' : v).trim();
  if (!s || s === '-' || s === '--' || /^n\/?a$/i.test(s)) return NaN;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  s = s.replace(/[₹$,\s%]|rs\.?|inr/gi, '');
  if (/^[-−]/.test(s)) { neg = !neg; s = s.slice(1); }
  if (!/^\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return NaN;
  const n = Number(s);
  return neg ? -n : n;
}

/** 'NSE:RELIANCE-EQ' → 'RELIANCE'; keeps BSE numeric codes like '500325'. */
export function cleanSymbol(v) {
  let s = String(v || '').trim().toUpperCase();
  s = s.replace(/^(NSE|BSE|NFO|BFO)\s*[:\-]\s*/, '').replace(/\s+/g, '');
  s = s.replace(/[-_.](EQ|BE|BZ|BL|SM|ST|IL|N\d|E\d)$/, '').replace(/[*#]+$/, '');
  return /^[A-Z0-9&\-.]{1,24}$/.test(s) ? s : '';
}

const isIsin = (v) => /^IN[A-Z0-9]{9}\d$/.test(String(v || '').trim().toUpperCase());

const COLS = {
  symbol: [/^(instrument|symbol|trading\s*symbol|tradingsymbol|ticker|scrip(\s*code)?|nse\s*symbol|bse\s*code|stock\s*symbol|security\s*id|script)$/i, /symbol|instrument/i],
  name: [/^(stock(\s*name)?|company(\s*name)?|security(\s*name)?|scrip\s*name|name|share\s*name|instrument\s*name|description)$/i, /stock\s*name|company|security\s*name|scrip\s*name/i],
  isin: [/^isin(\s*(code|no\.?|number))?$/i, /\bisin\b/i],
  exchange: [/^(exch(ange)?|exchange\s*segment|segment)$/i],
  qty: [/^(qty\.?|quantity|net\s*qty\.?|total\s*qty\.?|qty\s*available|available\s*qty\.?|holding\s*qty\.?|holdings?\s*quantity|shares|units|no\.?\s*of\s*shares|quantity\s*available|free\s*qty\.?|balance\s*qty\.?|total\s*quantity|dp\s*qty)$/i, /\bqty\b|quantity|\bshares\b|\bunits\b/i],
  avg: [/^(avg\.?\s*cost|average\s*cost|avg\.?\s*price|average\s*price|avg\.?\s*buy\s*price|average\s*buy\s*price|buy\s*avg\.?(\s*price)?|cost\s*price|purchase\s*price|avg\.?\s*rate|buy\s*price|average\s*rate|avg\.?\s*cost\s*price|wap)$/i, /avg|average|cost\s*price|buy\s*price|purchase\s*price/i],
  ltp: [/^(ltp|last\s*(traded\s*)?price|current\s*price|market\s*price|cmp|close(\s*price)?|closing\s*price|price|current\s*market\s*price|last\s*close)$/i, /\bltp\b|last\s*price|market\s*price|closing\s*price|current\s*price/i],
  value: [/^(cur\.?\s*val\.?|current\s*value|market\s*value|present\s*value|closing\s*value|value|valuation|holding\s*value|current\s*val)$/i, /cur\.?\s*val|current\s*value|market\s*value|closing\s*value|present\s*value/i],
  invested: [/^(invested|invested\s*value|investment|buy\s*value|cost\s*value|purchase\s*value|total\s*cost|amount\s*invested|invested\s*amount)$/i, /invested|buy\s*value|cost\s*value|purchase\s*value/i],
  prev: [/^(prev\.?\s*close(\s*price)?|previous\s*clos(e|ing)(\s*price)?|close\s*price\s*\(prev\)|yesterday'?s?\s*close)$/i],
  dayPct: [/^(day\s*chg\.?|day\s*change\s*%?|day'?s?\s*change\s*\(%\)|today'?s?\s*change\s*%?)$/i],
  itype: [/^(instrument\s*type|asset\s*(class|type)|holding\s*type|security\s*type|product\s*type)$/i],
};

function findCol(headers, role, used) {
  for (const re of COLS[role]) {
    const i = headers.findIndex((h, j) => !used.has(j) && re.test(h));
    if (i >= 0) return i;
  }
  return -1;
}

/** Map a header row to column indexes for each role (or -1). */
export function mapColumns(headerRow) {
  const headers = headerRow.map((h) => String(h || '').replace(/\s+/g, ' ').trim());
  const used = new Set();
  const map = {};
  // Order matters: specific roles first so generic patterns don't steal their columns.
  for (const role of ['isin', 'exchange', 'itype', 'invested', 'value', 'prev', 'dayPct', 'avg', 'ltp', 'qty', 'symbol', 'name']) {
    const i = findCol(headers, role, used);
    map[role] = i;
    if (i >= 0) used.add(i);
  }
  // Pledged shares are still yours (e.g. Zerodha Console's "Quantity Pledged (Margin)" / "(Loan)").
  map.extraQty = headers.map((h, i) => (i !== map.qty && /quantity\s*pledged|pledged\s*(qty|quantity)/i.test(h) ? i : -1)).filter((i) => i >= 0);
  return map;
}

/** Finds the header row (exports often start with title rows) → { index, map } or null. */
export function detectHoldingsHeader(rows) {
  let best = null;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const map = mapColumns(rows[i] || []);
    const ident = map.symbol >= 0 || map.name >= 0 || map.isin >= 0;
    if (!ident || map.qty < 0) continue;
    const score = Object.values(map).filter((x) => x >= 0).length;
    if (!best || score > best.score) best = { index: i, map, score };
  }
  return best;
}

const TOTAL_ROW = /^(total|grand\s*total|sub\s*-?\s*total|net\s*total|overall)\b/i;

/**
 * Rows (arrays of strings from CSV or Excel) → normalised holdings
 * [{ symbol, exchange, isin, name, qty, avg, ltp, prev, kind }]. Returns { holdings, skipped, header }.
 */
export function parseHoldingsRows(rows) {
  const head = detectHoldingsHeader(rows || []);
  if (!head) return { holdings: [], skipped: (rows || []).length, header: null };
  const m = head.map;
  const cell = (r, k) => (m[k] >= 0 ? String(r[m[k]] ?? '').trim() : '');
  const out = [];
  let skipped = 0;
  for (const r of rows.slice(head.index + 1)) {
    const rawSym = cell(r, 'symbol');
    const name = cell(r, 'name');
    if (TOTAL_ROW.test(rawSym) || TOTAL_ROW.test(name) || TOTAL_ROW.test(String(r[0] || ''))) { skipped++; continue; }
    const extra = (m.extraQty || []).reduce((a, i) => a + (toNumber(r[i]) || 0), 0);
    const qty = (toNumber(cell(r, 'qty')) || 0) + extra;
    if (!(qty > 0)) { skipped++; continue; }
    let isin = cell(r, 'isin').toUpperCase();
    if (!isIsin(isin)) isin = '';
    const itype = cell(r, 'itype');
    const fund = /mutual|\bmf\b|fund/i.test(itype) && !/etf/i.test(itype);
    // Fund rows often put the scheme name in the "Symbol" column — keep it as a name, not a ticker.
    const looksLikeName = /\s/.test(rawSym) && rawSym.length > 14;
    let symbol = fund || looksLikeName ? '' : cleanSymbol(rawSym);
    if (!symbol && !isin && isIsin(rawSym)) isin = rawSym.toUpperCase();
    // Some exports put the ticker in a "Scrip name" / "Stock" column: treat ALL-CAPS single words as tickers.
    let nameCell = name;
    if (!symbol && !fund && /^[A-Z0-9&\-]{2,20}$/.test(name)) { symbol = cleanSymbol(name); if (symbol) nameCell = ''; }
    if (!symbol && !isin && !nameCell && !looksLikeName) { skipped++; continue; }
    const exRaw = cell(r, 'exchange').toUpperCase();
    let exchange = /BSE/.test(exRaw) ? 'BSE' : 'NSE';
    if (/^\d{6}$/.test(symbol)) exchange = 'BSE';
    let avg = toNumber(cell(r, 'avg'));
    const invested = toNumber(cell(r, 'invested'));
    if (!(avg > 0) && invested > 0) avg = invested / qty;
    let ltp = toNumber(cell(r, 'ltp'));
    const value = toNumber(cell(r, 'value'));
    if (!(ltp > 0) && value > 0) ltp = value / qty;
    let prev = toNumber(cell(r, 'prev'));
    const dayPct = toNumber(cell(r, 'dayPct'));
    if (!(prev > 0) && ltp > 0 && Number.isFinite(dayPct) && dayPct > -100) prev = ltp / (1 + dayPct / 100);
    const label = nameCell || (symbol ? '' : rawSym);
    const kind = fund ? 'mf' : /etf/i.test(itype) ? 'etf' : holdingKind({ symbol, isin, name: label });
    out.push({
      symbol: symbol || null, exchange, isin: isin || null, name: label || null,
      qty: round(qty, 4), avg: avg > 0 ? round(avg, 4) : 0, ltp: ltp > 0 ? round(ltp, 4) : null, prev: prev > 0 ? round(prev, 4) : null,
      kind,
    });
  }
  return { holdings: mergeHoldings(out), skipped, header: rows[head.index] };
}

/** Picks the best sheet(s) of an Excel workbook: every sheet with a recognisable header contributes. */
export function parseHoldingsSheets(sheets) {
  const parsed = (sheets || []).map((sh) => ({ name: sh.name, ...parseHoldingsRows(sh.rows) })).filter((x) => x.header && x.holdings.length);
  // Workbooks like Zerodha Console's have Equity, Mutual Funds and Combined sheets — Combined already has both.
  const combined = parsed.find((x) => /combined|consolidated|all\s*holdings/i.test(x.name));
  const use = combined ? [combined] : parsed;
  return { holdings: mergeHoldings(use.flatMap((x) => x.holdings)), skipped: use.reduce((a, x) => a + x.skipped, 0) };
}

export function holdingKind({ symbol, isin, name }) {
  const n = `${symbol || ''} ${name || ''}`;
  if (/\bETF\b|BEES\b|IETF|NIFTYBEES|GOLDBEES|LIQUIDBEES/i.test(n)) return 'etf';
  if (isin && /^INF/.test(isin)) return symbol ? 'etf' : 'mf';
  return 'equity';
}

const round = (n, d = 2) => Math.round(Number(n) * 10 ** d) / 10 ** d;

/** Identity used to merge rows: symbol+exchange, else ISIN, else name. */
export const holdingKey = (h) => (h.symbol ? `${h.symbol}@${h.exchange || 'NSE'}` : h.isin ? `ISIN:${h.isin}` : `NAME:${String(h.name || '').toUpperCase()}`);

/** Combines duplicate rows of the same stock (quantity-weighted average price). */
export function mergeHoldings(list) {
  const map = new Map();
  for (const h of list) {
    const k = holdingKey(h);
    const prev = map.get(k);
    if (!prev) { map.set(k, { ...h }); continue; }
    const qty = prev.qty + h.qty;
    prev.avg = qty > 0 ? round((prev.avg * prev.qty + h.avg * h.qty) / qty, 4) : 0;
    prev.qty = round(qty, 4);
    prev.ltp = prev.ltp || h.ltp;
    prev.prev = prev.prev || h.prev;
    prev.isin = prev.isin || h.isin;
    prev.name = prev.name || h.name;
  }
  return [...map.values()];
}

/** Yahoo Finance ticker for a holding ('RELIANCE.NS', '500325.BO'), or null. */
export function quoteSymbol(h) {
  if (!h || !h.symbol) return null;
  return `${h.symbol}.${h.exchange === 'BSE' ? 'BO' : 'NS'}`;
}

// ------------------------------------------------------------------ valuation
/**
 * Values every holding with the freshest price available: live quote → price saved at sync → average cost.
 * quotes: { 'RELIANCE.NS': { price, prevClose, name } } and resolved ISINs: { INE…: 'RELIANCE.NS' }.
 */
export function valueHoldings(holdings, quotes = {}, resolved = {}) {
  return (holdings || []).map((h) => {
    const sym = quoteSymbol(h) || (h.isin && resolved[h.isin]) || null;
    const q = (sym && quotes[sym]) || (h.isin && quotes[`ISIN:${h.isin}`]) || null;
    const ltp = num(q && q.price) || num(h.ltp) || num(h.prev) || num(h.avg) || 0;
    const prev = num(q && q.prevClose) || num(h.prev) || null;
    const invested = (num(h.avg) || 0) * h.qty;
    const value = ltp * h.qty;
    const day = prev ? (ltp - prev) * h.qty : 0;
    return {
      ...h, quoteSymbol: sym, live: !!q, name: h.name || (q && q.name) || h.symbol || h.isin,
      ltp, prevClose: prev, invested, value, pnl: value - invested, pnlPct: invested > 0 ? value / invested - 1 : null,
      day, dayPct: prev ? ltp / prev - 1 : null,
    };
  });
}
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };

/** Portfolio across brokers → totals, per-broker rows and holdings (optionally combined across brokers). */
export function portfolioSummary(brokers, quotes = {}, resolved = {}) {
  const byBroker = [];
  const rows = [];
  for (const [id, b] of Object.entries(brokers || {})) {
    const valued = valueHoldings(b.holdings || [], quotes, resolved).map((r) => ({ ...r, broker: id }));
    rows.push(...valued);
    const t = totals(valued);
    byBroker.push({ id, broker: brokerById(id), meta: b, ...t, count: valued.length });
  }
  const t = totals(rows);
  const combined = combine(rows);
  for (const r of combined) r.weight = t.value > 0 ? r.value / t.value : 0;
  return { ...t, count: combined.length, rows, combined: combined.sort((a, b) => b.value - a.value), byBroker: byBroker.sort((a, b) => b.value - a.value) };
}

function totals(list) {
  const value = list.reduce((a, r) => a + r.value, 0);
  const invested = list.reduce((a, r) => a + r.invested, 0);
  const day = list.reduce((a, r) => a + r.day, 0);
  const prevValue = value - day;
  return { value, invested, pnl: value - invested, pnlPct: invested > 0 ? value / invested - 1 : null, day, dayPct: prevValue > 0 && day ? day / prevValue : null };
}

function combine(rows) {
  const map = new Map();
  for (const r of rows) {
    const k = r.quoteSymbol ? `T:${r.quoteSymbol}` : holdingKey(r);
    const p = map.get(k);
    if (!p) { map.set(k, { ...r, brokers: [r.broker] }); continue; }
    p.qty += r.qty;
    p.invested += r.invested;
    p.value += r.value;
    p.day += r.day;
    p.avg = p.qty > 0 ? p.invested / p.qty : 0;
    p.pnl = p.value - p.invested;
    p.pnlPct = p.invested > 0 ? p.value / p.invested - 1 : null;
    if (!p.brokers.includes(r.broker)) p.brokers.push(r.broker);
  }
  return [...map.values()];
}
