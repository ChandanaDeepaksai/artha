// Delta Exchange India REST client. Trading keys require a whitelisted static IP —
// run the worker on a server with a fixed public IP and whitelist it in Delta → API Management.
//
// Errors carry `status` (HTTP status, 0 for transport failures), `code` (Delta error code) and
// `ambiguous` (true when a write may have been executed even though no confirmed response
// arrived: timeouts, resets, 5xx, or an empty/non-JSON success body). Callers reconcile
// ambiguous writes by client order id and never blindly retry them.
import { DELTA_ENV, MARKETS, normCandles } from '../../public/trade/js/core/markets.js';
import { signRequest, buildQuery } from '../../public/trade/js/core/delta-sign.js';
import { fetchWithTimeout } from './http.js';

export function createDelta({ env = 'prod', apiKey, apiSecret, fetchImpl = (...a) => fetch(...a), userAgent = 'artha-trade-worker/1.0', timeoutMs = 12000 } = {}) {
  const cfg = DELTA_ENV[env] || DELTA_ENV.prod;
  const base = cfg.rest;
  const authed = !!(apiKey && apiSecret);

  async function request(method, path, { query, body, auth = false } = {}) {
    const q = buildQuery(query);
    const payload = body ? JSON.stringify(body) : '';
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgent };
    if (auth) {
      if (!authed) throw Object.assign(new Error('Delta API key/secret not configured'), { status: 0, ambiguous: false });
      const { signature, timestamp } = await signRequest({ secret: apiSecret, method, path, query: q, body: payload });
      Object.assign(headers, { 'api-key': apiKey, signature, timestamp });
    }
    const write = method !== 'GET';
    const timeoutMessage = `Delta ${method} ${path} timed out after ${timeoutMs}ms${write ? '; the exchange may have accepted the request, so reconcile orders before retrying' : ''}`;
    let r;
    try {
      r = await fetchWithTimeout(fetchImpl, `${base}${path}${q}`, { method, headers, body: payload || undefined }, { timeoutMs, message: timeoutMessage });
    } catch (e) {
      if (e && e.code === 'ETIMEDOUT') throw Object.assign(e, { status: 0, ambiguous: write });
      const cause = e && e.cause && (e.cause.code || e.cause.message);
      throw Object.assign(new Error(`Delta ${method} ${path}: network error (${(e && e.message) || e}${cause ? `: ${cause}` : ''})`), {
        status: 0, code: (e && e.cause && e.cause.code) || (e && e.code) || 'ENETWORK', ambiguous: write,
      });
    }
    let text = '';
    try {
      text = await r.text();
    } catch (e) {
      throw Object.assign(new Error(`Delta ${method} ${path}: response body could not be read (${e.message})`), { status: r.status, ambiguous: write });
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!r.ok || (json && json.success === false)) {
      const err = json && json.error ? (json.error.code || JSON.stringify(json.error)) : `${r.status} ${text.slice(0, 160)}`;
      const e = new Error(`Delta ${method} ${path}: ${err}`);
      e.status = r.status;
      e.code = json && json.error && json.error.code;
      e.context = json && json.error && json.error.context;
      // 5xx/408 responses come from gateways that may already have forwarded a write.
      e.ambiguous = write && (r.status >= 500 || r.status === 408);
      throw e;
    }
    if (write && (!json || typeof json !== 'object')) {
      throw Object.assign(new Error(`Delta ${method} ${path}: empty or non-JSON success response (${r.status}); outcome unknown`), { status: r.status, ambiguous: true });
    }
    return json;
  }

  async function call(method, path, opts) {
    const json = await request(method, path, opts);
    return json ? json.result : null;
  }

  return {
    env, base, authed,
    publicGet: (path, query) => call('GET', path, { query }),
    get: (path, query) => call('GET', path, { query, auth: true }),
    /** Authenticated GET that keeps Delta's pagination cursor: { result, meta: { after, before } }. */
    getPage: async (path, query) => {
      const json = await request('GET', path, { query, auth: true });
      return { result: json ? json.result : null, meta: (json && json.meta) || {} };
    },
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
    /**
     * Load product ids, contract sizes and ticks for THIS environment (they differ between prod and
     * testnet: e.g. BTCUSD is product 27 on prod and 84 on testnet). Each market loaded is stamped with
     * `verifiedEnv`; the worker refuses live trading on markets that are not verified for its environment.
     */
    async refreshProducts() {
      const res = await call('GET', '/v2/products', { query: { contract_types: 'perpetual_futures', page_size: 500 } });
      if (!Array.isArray(res)) throw new Error('Delta products response is invalid');
      for (const m of Object.values(MARKETS)) {
        const p = res.find((x) => x && x.symbol === m.symbol);
        if (p && p.id != null) Object.assign(m, { productId: p.id, contractValue: Number(p.contract_value) || m.contractValue, tick: Number(p.tick_size) || m.tick, verifiedEnv: env });
        else if (m.verifiedEnv === env) delete m.verifiedEnv;
      }
      return MARKETS;
    },
  };
}
