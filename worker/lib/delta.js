// Delta Exchange India REST client. Trading keys require a whitelisted static IP —
// run the worker on a server with a fixed public IP and whitelist it in Delta → API Management.
import { DELTA_ENV, MARKETS, normCandles } from '../../public/trade/js/core/markets.js';
import { signRequest, buildQuery } from '../../public/trade/js/core/delta-sign.js';
import { fetchWithTimeout } from './http.js';

export function createDelta({ env = 'prod', apiKey, apiSecret, fetchImpl = (...a) => fetch(...a), userAgent = 'artha-trade-worker/1.0', timeoutMs = 12000 } = {}) {
  const cfg = DELTA_ENV[env] || DELTA_ENV.prod;
  const base = cfg.rest;
  const authed = !!(apiKey && apiSecret);

  async function call(method, path, { query, body, auth = false } = {}) {
    const q = buildQuery(query);
    const payload = body ? JSON.stringify(body) : '';
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgent };
    if (auth) {
      if (!authed) throw new Error('Delta API key/secret not configured');
      const { signature, timestamp } = await signRequest({ secret: apiSecret, method, path, query: q, body: payload });
      Object.assign(headers, { 'api-key': apiKey, signature, timestamp });
    }
    const write = method !== 'GET';
    const timeoutMessage = `Delta ${method} ${path} timed out after ${timeoutMs}ms${write ? '; the exchange may have accepted the request, so reconcile orders before retrying' : ''}`;
    const r = await fetchWithTimeout(fetchImpl, `${base}${path}${q}`, { method, headers, body: payload || undefined }, { timeoutMs, message: timeoutMessage });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!r.ok || (json && json.success === false)) {
      const err = json && json.error ? (json.error.code || JSON.stringify(json.error)) : `${r.status} ${text.slice(0, 160)}`;
      const e = new Error(`Delta ${method} ${path}: ${err}`);
      e.code = json && json.error && json.error.code;
      e.context = json && json.error && json.error.context;
      throw e;
    }
    return json ? json.result : null;
  }

  return {
    env, base, authed,
    publicGet: (path, query) => call('GET', path, { query }),
    get: (path, query) => call('GET', path, { query, auth: true }),
    post: (path, body) => call('POST', path, { body, auth: true }),
    put: (path, body) => call('PUT', path, { body, auth: true }),
    del: (path, body) => call('DELETE', path, { body, auth: true }),

    async tickers() {
      const res = await call('GET', '/v2/tickers', { query: { contract_types: 'perpetual_futures' } });
      const bySymbol = Object.fromEntries((res || []).map((t) => [t.symbol, t]));
      const out = {};
      for (const m of Object.values(MARKETS)) if (bySymbol[m.symbol]) out[m.asset] = bySymbol[m.symbol];
      return out;
    },
    async candles(symbol, resolution = '15m', count = 200, startSec) {
      const secs = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 }[resolution] || 900;
      const end = Math.floor(Date.now() / 1000);
      const start = startSec || end - secs * count;
      return normCandles(await call('GET', '/v2/history/candles', { query: { resolution, symbol, start, end } }));
    },
    async optionChain(asset) {
      return call('GET', '/v2/tickers', { query: { contract_types: 'call_options,put_options', underlying_asset_symbols: asset } });
    },
    async refreshProducts() {
      const res = await call('GET', '/v2/products', { query: { contract_types: 'perpetual_futures', page_size: 500 } });
      for (const p of res || []) {
        const m = Object.values(MARKETS).find((x) => x.symbol === p.symbol);
        if (m) Object.assign(m, { productId: p.id, contractValue: Number(p.contract_value) || m.contractValue, tick: Number(p.tick_size) || m.tick });
      }
      return MARKETS;
    },
  };
}
