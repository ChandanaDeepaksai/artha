// POST /api/broker — read-only broker connections for the Stocks page.
//   { action: 'login', broker, state }            → { url }  (send the user to the broker's own login page)
//   { action: 'holdings', broker, code }          → { holdings }  (OAuth brokers: one-time code from /connect/)
//   { action: 'holdings', broker, token, clientId } → { holdings }  (token brokers: Dhan, Groww)
// Auth: "Authorization: Bearer <Supabase access token>" — signed-in users only.
// Nothing is stored: the broker access token is used once to read holdings (and logged out where supported).
//
// Site-owner settings (all optional; brokers without keys fall back to file import):
//   KITE_API_KEY + KITE_API_SECRET       Zerodha Kite Connect (the free "Personal" plan includes holdings)
//   UPSTOX_API_KEY + UPSTOX_API_SECRET   Upstox
//   FYERS_APP_ID + FYERS_SECRET_KEY      Fyers (App ID looks like XXXX-100)
//   ANGEL_API_KEY                        Angel One SmartAPI (publisher login)
// Register this redirect URL in each broker's developer console:  https://<your-site>/connect/
// Note: Zerodha and Fyers "individual" apps only accept the account that created them; other users see a
// friendly error and can upload their holdings file instead.

const env = (k) => String(process.env[k] || '').trim();
const TIMEOUT = 12000;

/** Brokers whose live connection is switched on for this deployment. */
export function enabledBrokers(e = process.env) {
  const has = (...keys) => keys.every((k) => String(e[k] || '').trim());
  const list = [];
  if (has('KITE_API_KEY', 'KITE_API_SECRET')) list.push('zerodha');
  if (has('UPSTOX_API_KEY', 'UPSTOX_API_SECRET')) list.push('upstox');
  if (has('FYERS_APP_ID', 'FYERS_SECRET_KEY')) list.push('fyers');
  if (has('ANGEL_API_KEY')) list.push('angelone');
  list.push('dhan', 'groww'); // token pasted by the user — no site keys needed
  return list;
}

/** Hex SHA-256 (Web Crypto, so it also runs in the browser test suite). */
export async function sha256(s) {
  const data = new TextEncoder().encode(String(s));
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (subtle) return [...new Uint8Array(await subtle.digest('SHA-256', data))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(String(s)).digest('hex');
}

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !(b instanceof Uint8Array) && typeof b.pipe !== 'function') return b;
  let raw = typeof b === 'string' ? b : b instanceof Uint8Array ? new TextDecoder().decode(b) : '';
  if (!raw && req && typeof req[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let size = 0;
    for await (const c of req) { size += c.length; if (size > 20000) break; chunks.push(c); }
    raw = Buffer.concat(chunks).toString('utf8');
  }
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

async function call(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const r = await fetch(url, { ...opts, signal: ctrl.signal });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { ok: r.ok, status: r.status, json, text };
  } catch (e) {
    return { ok: false, status: 0, json: null, text: String((e && e.message) || e) };
  } finally {
    clearTimeout(t);
  }
}

const form = (o) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Supabase user id for the bearer token, or null. */
async function verifyUser(req) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(String(req.headers.authorization || ''));
  const url = (env('SUPABASE_URL') || env('NEXT_PUBLIC_SUPABASE_URL')).replace(/\/+$/, '');
  const key = env('SUPABASE_ANON_KEY') || env('NEXT_PUBLIC_SUPABASE_ANON_KEY') || env('SUPABASE_PUBLISHABLE_KEY') || env('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
  if (!m || !url || !key) return null;
  const r = await call(`${url}/auth/v1/user`, { headers: { Authorization: `Bearer ${m[1]}`, apikey: key } });
  return r.ok && r.json && r.json.id ? r.json.id : null;
}

function siteOrigin(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const proto = String(req.headers['x-forwarded-proto'] || (/^(localhost|127\.)/.test(host) ? 'http' : 'https')).split(',')[0].trim();
  return `${proto}://${host}`;
}

// ------------------------------------------------------------------ normalisers (exported for tests)
const clean = (s) => String(s || '').trim().toUpperCase().replace(/^(NSE|BSE)\s*:\s*/, '').replace(/-(EQ|BE|BZ|SM|ST)$/, '');
const exch = (v) => (/BSE/i.test(String(v || '')) ? 'BSE' : 'NSE');
const kindOf = (symbol, isin) => (/BEES|ETF/i.test(symbol || '') ? 'etf' : isin && /^INF/.test(isin) ? (symbol ? 'etf' : 'mf') : 'equity');
const row = ({ symbol, exchange, isin, name, qty, avg, ltp, prev, kind }) => {
  const sym = symbol ? clean(symbol) : null;
  const is = isin && /^IN[A-Z0-9]{9}\d$/.test(String(isin).toUpperCase()) ? String(isin).toUpperCase() : null;
  return { symbol: sym || null, exchange: exch(exchange), isin: is, name: name || null, qty: Math.round(num(qty) * 10000) / 10000, avg: num(avg), ltp: num(ltp) || null, prev: num(prev) || null, kind: kind || kindOf(sym, is) };
};
const keep = (list) => list.filter((h) => h.qty > 0 && (h.symbol || h.isin || h.name));

export function normalizeKite(holdings = [], mf = []) {
  const eq = holdings.map((h) => row({ symbol: h.tradingsymbol, exchange: h.exchange, isin: h.isin, qty: num(h.quantity) + num(h.t1_quantity), avg: h.average_price, ltp: h.last_price, prev: h.close_price }));
  const funds = mf.map((h) => row({ symbol: null, isin: h.tradingsymbol, name: h.fund, qty: h.quantity, avg: h.average_price, ltp: h.last_price, kind: 'mf' }));
  return keep([...eq, ...funds]);
}
export function normalizeUpstox(holdings = [], mf = []) {
  const eq = holdings.map((h) => row({ symbol: h.trading_symbol || h.tradingsymbol, exchange: h.exchange, isin: h.isin, name: h.company_name, qty: num(h.quantity) + num(h.t1_quantity), avg: h.average_price, ltp: h.last_price, prev: h.close_price }));
  const funds = mf.map((h) => row({ symbol: null, isin: h.instrument_key, name: h.fund, qty: h.quantity, avg: h.average_price, ltp: h.last_price, kind: 'mf' }));
  return keep([...eq, ...funds]);
}
export function normalizeFyers(holdings = []) {
  return keep(holdings.map((h) => {
    const sym = String(h.symbol || '');
    const isMf = /-MF$|:MF/i.test(sym);
    const qty = h.remainingQuantity != null ? num(h.remainingQuantity) + (h.holdingType === 'T1' ? 0 : num(h.qty_t1)) : num(h.quantity);
    return row({ symbol: isMf ? null : sym, exchange: sym.startsWith('BSE:') ? 'BSE' : 'NSE', isin: h.isin, name: isMf ? sym.replace(/^\w+:/, '') : null, qty, avg: h.costPrice, ltp: h.ltp, kind: isMf ? 'mf' : undefined });
  }));
}
export function normalizeAngel(holdings = []) {
  return keep(holdings.map((h) => row({ symbol: h.tradingsymbol, exchange: h.exchange, isin: h.isin, qty: num(h.quantity) || num(h.realisedquantity) + num(h.t1quantity), avg: h.averageprice, ltp: h.ltp, prev: h.close })));
}
export function normalizeDhan(holdings = []) {
  return keep(holdings.map((h) => row({ symbol: h.tradingSymbol, exchange: h.exchange === 'BSE' ? 'BSE' : 'NSE', isin: h.isin, qty: num(h.totalQty) || num(h.dpQty) + num(h.t1Qty), avg: h.avgCostPrice })));
}
export function normalizeGroww(holdings = []) {
  return keep(holdings.map((h) => row({ symbol: h.trading_symbol, exchange: 'NSE', isin: h.isin, qty: num(h.quantity), avg: h.average_price })));
}

// ------------------------------------------------------------------ broker adapters
const NOT_YOURS = 'This site’s connection to that broker is linked to a different account. Upload your holdings file instead — it works for every account.';

function brokerError(name, r, fallback) {
  const msg = (r.json && (r.json.message || r.json.error || (r.json.errors && r.json.errors[0] && r.json.errors[0].message) || r.json.errorMessage || r.json.emsg)) || '';
  if (/not enabled for the app|only the creator|not authori[sz]ed for this app/i.test(msg)) return NOT_YOURS;
  if (r.status === 401 || r.status === 403 || /token|session|expired|invalid/i.test(msg)) return `${name} didn’t accept the login (${msg || r.status}). Please try again${fallback ? ` — ${fallback}` : ''}.`;
  if (!r.status) return `Couldn’t reach ${name}. Please try again in a minute.`;
  return `${name} returned an error${msg ? `: ${msg}` : ` (${r.status})`}.`;
}

const ADAPTERS = {
  zerodha: {
    name: 'Zerodha',
    login({ state }) {
      return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(env('KITE_API_KEY'))}&redirect_params=${encodeURIComponent(`state=${state}`)}`;
    },
    async holdings({ code }) {
      const key = env('KITE_API_KEY');
      const s = await call('https://api.kite.trade/session/token', {
        method: 'POST', headers: { 'X-Kite-Version': '3', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ api_key: key, request_token: code, checksum: await sha256(key + code + env('KITE_API_SECRET')) }),
      });
      const token = s.ok && s.json && s.json.data && s.json.data.access_token;
      if (!token) throw new Error(brokerError('Zerodha', s));
      const auth = { 'X-Kite-Version': '3', Authorization: `token ${key}:${token}` };
      const [h, mf] = await Promise.all([call('https://api.kite.trade/portfolio/holdings', { headers: auth }), call('https://api.kite.trade/mf/holdings', { headers: auth })]);
      call(`https://api.kite.trade/session/token?api_key=${encodeURIComponent(key)}&access_token=${encodeURIComponent(token)}`, { method: 'DELETE', headers: { 'X-Kite-Version': '3' } }).catch(() => {});
      if (!h.ok) throw new Error(brokerError('Zerodha', h));
      return normalizeKite((h.json && h.json.data) || [], (mf.ok && mf.json && mf.json.data) || []);
    },
  },
  upstox: {
    name: 'Upstox',
    login({ state, redirect }) {
      return `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(env('UPSTOX_API_KEY'))}&redirect_uri=${encodeURIComponent(redirect)}&state=${encodeURIComponent(state)}`;
    },
    async holdings({ code, redirect }) {
      const t = await call('https://api.upstox.com/v2/login/authorization/token', {
        method: 'POST', headers: { accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form({ code, client_id: env('UPSTOX_API_KEY'), client_secret: env('UPSTOX_API_SECRET'), redirect_uri: redirect, grant_type: 'authorization_code' }),
      });
      const token = t.ok && t.json && (t.json.access_token || (t.json.data && t.json.data.access_token));
      if (!token) throw new Error(brokerError('Upstox', t));
      const auth = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
      const [h, mf] = await Promise.all([call('https://api.upstox.com/v2/portfolio/long-term-holdings', { headers: auth }), call('https://api.upstox.com/v2/mf/holdings', { headers: auth })]);
      call('https://api.upstox.com/v2/logout', { method: 'DELETE', headers: auth }).catch(() => {});
      if (!h.ok) throw new Error(brokerError('Upstox', h));
      return normalizeUpstox((h.json && h.json.data) || [], (mf.ok && mf.json && mf.json.data) || []);
    },
  },
  fyers: {
    name: 'Fyers',
    login({ state, redirect }) {
      return `https://api-t1.fyers.in/api/v3/generate-authcode?client_id=${encodeURIComponent(env('FYERS_APP_ID'))}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&state=${encodeURIComponent(state)}`;
    },
    async holdings({ code }) {
      const appId = env('FYERS_APP_ID');
      const v = await call('https://api-t1.fyers.in/api/v3/validate-authcode', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ grant_type: 'authorization_code', appIdHash: await sha256(`${appId}:${env('FYERS_SECRET_KEY')}`), code }),
      });
      const token = v.ok && v.json && v.json.access_token;
      if (!token) throw new Error(brokerError('Fyers', v));
      const h = await call('https://api-t1.fyers.in/api/v3/holdings', { headers: { Authorization: `${appId}:${token}` } });
      if (!h.ok || (h.json && h.json.s && h.json.s !== 'ok')) throw new Error(brokerError('Fyers', h));
      return normalizeFyers((h.json && h.json.holdings) || []);
    },
  },
  angelone: {
    name: 'Angel One',
    login({ state }) {
      return `https://smartapi.angelone.in/publisher-login?api_key=${encodeURIComponent(env('ANGEL_API_KEY'))}&state=${encodeURIComponent(state)}`;
    },
    async holdings({ code }) {
      const h = await call('https://apiconnect.angelone.in/rest/secure/angelbroking/portfolio/v1/getAllHolding', {
        headers: {
          Authorization: `Bearer ${code}`, 'Content-Type': 'application/json', Accept: 'application/json', 'X-UserType': 'USER', 'X-SourceID': 'WEB',
          'X-ClientLocalIP': '127.0.0.1', 'X-ClientPublicIP': '127.0.0.1', 'X-MACAddress': '00:00:00:00:00:00', 'X-PrivateKey': env('ANGEL_API_KEY'),
        },
      });
      if (!h.ok || (h.json && h.json.status === false)) throw new Error(brokerError('Angel One', h));
      const d = (h.json && h.json.data) || {};
      return normalizeAngel(Array.isArray(d) ? d : d.holdings || []);
    },
  },
  dhan: {
    name: 'Dhan',
    async holdings({ token, clientId }) {
      if (!token || !clientId) throw new Error('Enter your Dhan client ID and access token');
      const h = await call('https://api.dhan.co/v2/holdings', { headers: { 'access-token': token, 'client-id': clientId, Accept: 'application/json', 'Content-Type': 'application/json' } });
      if (!h.ok) throw new Error(brokerError('Dhan', h, 'generate a new access token on web.dhan.co'));
      return normalizeDhan(Array.isArray(h.json) ? h.json : (h.json && h.json.data) || []);
    },
  },
  groww: {
    name: 'Groww',
    async holdings({ token }) {
      if (!token) throw new Error('Paste your Groww access token');
      const h = await call('https://api.groww.in/v1/holdings/user', { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-API-VERSION': '1.0' } });
      if (!h.ok || (h.json && h.json.status && h.json.status !== 'SUCCESS')) throw new Error(brokerError('Groww', h, 'generate a new access token in Groww → Profile → Settings → Trading APIs'));
      return normalizeGroww((h.json && h.json.payload && h.json.payload.holdings) || []);
    },
  },
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
  const body = await readBody(req);
  const broker = String(body.broker || '').toLowerCase();
  const adapter = ADAPTERS[broker];
  if (!adapter) return send(res, 400, { error: 'Unknown broker' });
  if (!enabledBrokers().includes(broker)) return send(res, 400, { error: `Live ${adapter.name} connection isn’t switched on for this site — upload your holdings file instead.` });
  const user = await verifyUser(req);
  if (!user) return send(res, 401, { error: 'Please sign in again to connect your broker' });
  const redirect = `${siteOrigin(req)}/connect/`;
  try {
    if (body.action === 'login') {
      if (!adapter.login) return send(res, 400, { error: `${adapter.name} uses an access token instead of a login page` });
      const state = String(body.state || '');
      if (!/^[a-z0-9]{2,20}\.[a-f0-9]{8,64}$/.test(state)) return send(res, 400, { error: 'Bad request' });
      return send(res, 200, { url: adapter.login({ state, redirect }) });
    }
    if (body.action === 'holdings') {
      const code = String(body.code || '').slice(0, 4096);
      const token = String(body.token || '').trim().slice(0, 4096);
      const clientId = String(body.clientId || '').trim().slice(0, 64);
      if (adapter.login && !code) return send(res, 400, { error: 'The broker login didn’t return a code — please try again' });
      const holdings = await adapter.holdings({ code, token, clientId, redirect });
      return send(res, 200, { holdings, at: new Date().toISOString() });
    }
    return send(res, 400, { error: 'Unknown action' });
  } catch (e) {
    console.warn('[broker]', broker, e && e.message);
    return send(res, 502, { error: (e && e.message) || 'The broker connection failed' });
  }
}
