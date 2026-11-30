// GET /api/quotes — latest available reference prices for the Stocks page (no API key needed).
//   ?symbols=RELIANCE.NS,TCS.NS,500325.BO   Yahoo Finance tickers (NSE = .NS, BSE = .BO)
//   ?isins=INE002A01018,INF879O01027         ISINs from broker files without a ticker (stocks, ETFs, mutual funds)
// Reply: { quotes: { 'RELIANCE.NS': { price, prevClose, currency, name, time } , 'ISIN:INF…': {…} },
//          resolved: { 'INE002A01018': 'RELIANCE.NS' }, at }
// Prices come from Yahoo Finance's public chart endpoint; mutual-fund NAVs from AMFI's daily NAV file.
// Responses are cached at the edge for a minute. Prices can be delayed — they are for tracking, not trading.

const UA = 'Mozilla/5.0 (compatible; ArthaQuotes/1.0; +https://vercel.com)';
const SYMBOL_RE = /^[A-Z0-9&^\-]{1,24}\.(NS|BO)$/;
const ISIN_RE = /^IN[A-Z0-9]{9}\d$/;
const MAX = 80;
const cache = new Map(); // key → { at, value }
const TTL = 60 * 1000;
let amfi = { at: 0, map: null };

function send(res, status, obj, cacheable = false) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', cacheable ? 'public, max-age=30, s-maxage=60, stale-while-revalidate=300' : 'no-store');
  res.end(JSON.stringify(obj));
}

async function getJSON(url, ms = 6000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

/** Yahoo chart JSON → { price, prevClose, currency, name, time } or null. */
export function parseChart(json) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.meta) return null;
  const m = r.meta;
  const price = Number(m.regularMarketPrice);
  if (!(price > 0)) return null;
  const ts = Array.isArray(r.timestamp) ? r.timestamp : [];
  const closes = (((r.indicators || {}).quote || [])[0] || {}).close || [];
  const bars = ts.map((t, i) => ({ t, c: Number(closes[i]) })).filter((b) => b.c > 0);
  let prevClose = null;
  if (bars.length >= 2) {
    // The last daily bar is the latest session; the one before it is the previous close.
    const last = bars[bars.length - 1];
    const lastDay = new Date((last.t + (m.gmtoffset || 19800)) * 1000).toISOString().slice(0, 10);
    const mktDay = new Date(((m.regularMarketTime || last.t) + (m.gmtoffset || 19800)) * 1000).toISOString().slice(0, 10);
    prevClose = lastDay === mktDay ? bars[bars.length - 2].c : last.c;
  } else if (Number(m.previousClose) > 0) prevClose = Number(m.previousClose);
  else if (Number(m.chartPreviousClose) > 0) prevClose = Number(m.chartPreviousClose);
  return {
    price: round(price), prevClose: prevClose ? round(prevClose) : null, currency: m.currency || 'INR',
    name: m.longName || m.shortName || null, time: m.regularMarketTime ? m.regularMarketTime * 1000 : null,
  };
}

/** AMFI NAVAll.txt → Map(ISIN → { price, name, date }). Handles the old 6-column and new 8-column layouts. */
export function parseAmfi(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const p = line.split(';');
    if (p.length < 6 || !/^\d+$/.test(p[0].trim())) continue;
    const nav = Number(p[p.length - 2]);
    if (!(nav > 0)) continue;
    const date = p[p.length - 1].trim();
    const name = [p[3], p.length >= 8 ? p[4] : '', p.length >= 8 ? p[5] : ''].map((x) => (x || '').trim()).filter(Boolean).join(' · ');
    for (const isin of [p[1], p[2]].map((x) => (x || '').trim().toUpperCase())) if (ISIN_RE.test(isin)) map.set(isin, { price: nav, name, date });
  }
  return map;
}

async function amfiMap() {
  if (amfi.map && Date.now() - amfi.at < 30 * 60 * 1000) return amfi.map;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch('https://portal.amfiindia.com/spages/NAVAll.txt', { headers: { 'User-Agent': UA }, signal: ctrl.signal });
    if (!r.ok) throw new Error(`AMFI ${r.status}`);
    amfi = { at: Date.now(), map: parseAmfi(await r.text()) };
  } finally {
    clearTimeout(t);
  }
  return amfi.map;
}

async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  return value;
}

function chart(sym) {
  return cached(`c:${sym}`, async () => {
    for (const host of ['query1', 'query2']) {
      try {
        const q = parseChart(await getJSON(`https://${host}.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=5d&interval=1d`));
        if (q) return q;
      } catch { /* try the other host */ }
    }
    return null;
  });
}

function searchIsin(isin) {
  return cached(`s:${isin}`, async () => {
    try {
      const d = await getJSON(`https://query2.finance.yahoo.com/v1/finance/search?q=${isin}&quotesCount=5&newsCount=0`);
      const quotes = (d && d.quotes) || [];
      const pick = quotes.find((x) => /\.NS$/.test(x.symbol || '') && x.quoteType !== 'MUTUALFUND')
        || quotes.find((x) => /\.BO$/.test(x.symbol || '') && x.quoteType !== 'MUTUALFUND');
      return pick ? pick.symbol : null;
    } catch {
      return null;
    }
  });
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

const round = (n) => Math.round(Number(n) * 10000) / 10000;
const list = (v, re) => [...new Set(String(v || '').split(',').map((x) => x.trim().toUpperCase()).filter((x) => re.test(x)))].slice(0, MAX);

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method !== 'GET') return send(res, 405, { error: 'Use GET' });
  const query = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
  const symbols = list(query.symbols, SYMBOL_RE);
  const isins = list(query.isins, ISIN_RE);
  if (!symbols.length && !isins.length) return send(res, 400, { error: 'Pass symbols=RELIANCE.NS,… and/or isins=INE…' });

  const quotes = {};
  const resolved = {};
  try {
    // ISINs: listed stocks/ETFs resolve to a ticker; the rest are valued from AMFI NAVs.
    const found = await pool(isins, 6, searchIsin);
    const needNav = [];
    isins.forEach((isin, k) => {
      if (found[k]) { resolved[isin] = found[k]; if (!symbols.includes(found[k])) symbols.push(found[k]); } else needNav.push(isin);
    });
    const prices = await pool(symbols, 6, chart);
    symbols.forEach((s, k) => { if (prices[k]) quotes[s] = prices[k]; });
    if (needNav.length) {
      try {
        const nav = await amfiMap();
        for (const isin of needNav) {
          const x = nav.get(isin);
          if (x) quotes[`ISIN:${isin}`] = { price: x.price, prevClose: null, currency: 'INR', name: x.name, time: Date.parse(x.date) || null, nav: true };
        }
      } catch (e) { console.warn('[quotes] AMFI unavailable', e.message); }
    }
    return send(res, 200, { quotes, resolved, at: new Date().toISOString() }, true);
  } catch (e) {
    console.error('[quotes]', e);
    return send(res, 502, { error: 'Prices are unavailable right now', quotes, resolved });
  }
}
