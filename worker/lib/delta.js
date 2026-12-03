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
  // Rate limits are per user (signed requests) and per IP (public); after a 429 the client waits for
  // X-RATE-LIMIT-RESET (milliseconds) instead of hammering the exchange. Nothing is sent meanwhile.
  const pausedUntil = { auth: 0, public: 0 };

  async function request(method, path, { query, body, auth = false } = {}) {
    const lane = auth ? 'auth' : 'public';
    const wait = pausedUntil[lane] - Date.now();
    if (wait > 0) throw Object.assign(new Error(`Delta ${method} ${path}: rate limited — waiting ${Math.ceil(wait / 1000)}s before the next request (nothing was sent)`), { status: 429, code: 'rate_limited', ambiguous: false });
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
      // Delta reports errors as {error: {code, context}} or, for some auth errors, {error: "Code", message}.
      const errObj = json ? json.error : null;
      const code = errObj && typeof errObj === 'object' ? errObj.code : (typeof errObj === 'string' ? errObj : undefined);
      const detail = json && typeof json.message === 'string' ? json.message : '';
      const err = code ? `${code}${detail ? ` (${detail.slice(0, 160)})` : ''}` : errObj ? JSON.stringify(errObj).slice(0, 200) : `${r.status} ${text.slice(0, 160)}`;
      const e = new Error(`Delta ${method} ${path}: ${err}`);
      e.status = r.status;
      e.code = code;
      e.context = errObj && typeof errObj === 'object' ? errObj.context : undefined;
      // 5xx/408 responses come from gateways that may already have forwarded a write.
      e.ambiguous = write && (r.status >= 500 || r.status === 408);
      if (r.status === 429) {
        const reset = Number(r.headers && typeof r.headers.get === 'function' ? r.headers.get('x-rate-limit-reset') : NaN);
        const ms = Number.isFinite(reset) && reset > 0 ? Math.min(reset, 5 * 60000) : 5000;
        pausedUntil[lane] = Date.now() + ms;
        e.retryAfterMs = ms;
      }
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

    /**
     * Local clock vs Delta's clock (Delta rejects signatures older than 5 s). Uses Delta's
     * request-in-time/request-out-time headers (microseconds) when present, else the HTTP Date header
     * (1 s resolution). skewMs > 0 means this server's clock is ahead of Delta's; uncertaintyMs bounds
     * the measurement error (half the round trip plus the header's resolution). The order book endpoint
     * is used because Delta serves it uncached; a CDN-cached response (tickers are cached for 5-10 s)
     * carries the original request time and is refused.
     */
    async clockSkew(path = '/v2/l2orderbook/BTCUSD?depth=1') {
      const t0 = Date.now();
      const r = await fetchWithTimeout(fetchImpl, `${base}${path}`, { method: 'GET', headers: { Accept: 'application/json', 'User-Agent': userAgent } }, { timeoutMs, message: `Delta clock check timed out after ${timeoutMs}ms` });
      const t1 = Date.now();
      try { await r.text(); } catch { /* the body is not needed */ }
      const header = (k) => (r && r.headers && typeof r.headers.get === 'function' ? r.headers.get(k) : null);
      if (/hit/i.test(header('x-cache') || '') || Number(header('age')) > 0) throw Object.assign(new Error('Delta served a cached response; the clock cannot be measured from it'), { status: r.status });
      const inUs = Number(header('request-in-time'));
      const outUs = Number(header('request-out-time'));
      let serverMs = null;
      let source = null;
      let resolutionMs = 0;
      if (Number.isFinite(inUs) && inUs > 1e15) {
        serverMs = (Number.isFinite(outUs) && outUs >= inUs ? (inUs + outUs) / 2 : inUs) / 1000;
        source = 'request-in-time';
      } else {
        const d = Date.parse(header('date') || '');
        if (Number.isFinite(d)) { serverMs = d + 500; source = 'date'; resolutionMs = 1000; }
      }
      if (serverMs == null) throw Object.assign(new Error('Delta response carried no server time'), { status: r ? r.status : 0 });
      const rttMs = Math.max(0, t1 - t0);
      return { skewMs: Math.round((t0 + t1) / 2 - serverMs), rttMs, uncertaintyMs: Math.round(rttMs / 2 + resolutionMs / 2), source };
    },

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
        // Only a live, USD-settled linear contract on this asset with positive size and tick is usable.
        const usable = p && p.id != null && Number(p.contract_value) > 0 && Number(p.tick_size) > 0
          && (!p.state || p.state === 'live')
          && (!p.contract_unit_currency || String(p.contract_unit_currency).toUpperCase() === m.asset)
          && (!p.notional_type || p.notional_type === 'vanilla');
        if (usable) {
          const im = Number(p.initial_margin);
          Object.assign(m, { productId: p.id, contractValue: Number(p.contract_value), tick: Number(p.tick_size), verifiedEnv: env, ...(im > 0 ? { maxLeverage: Math.floor(100 / im) } : {}) });
        } else if (m.verifiedEnv === env) delete m.verifiedEnv;
      }
      return MARKETS;
    },
  };
}
