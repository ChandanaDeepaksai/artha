// /api/trade-keys — connect, check or disconnect the signed-in user's OWN Delta Exchange API key.
//
//   GET                 → { connected, env, key_last4, status, last_error, verified_at, updated_at }
//   GET ?public_key=1   → { kid, public_key }   (the vault public key the browser seals with)
//   POST { action: 'connect', env: 'testnet'|'prod', key_last4, sealed, acknowledge: true }
//   POST { action: 'disconnect' }
// Auth: "Authorization: Bearer <Supabase access token>" (verified with Supabase Auth).
//
// Security model
//  * The browser seals the key + secret with the vault public key (public/trade/js/core/trade-vault.js)
//    before sending it. This function never receives, logs or stores plaintext credentials, and it has
//    no way to decrypt the box: only the trading worker holds the private key. It checks the box's
//    structure and key id; the worker checks its contents, its user binding and the key itself.
//  * The key is verified by the worker, from its static IP (the one whitelisted on the key), not here.
//  * Persistent per-user and per-IP rate limits (Postgres rate_limit_hit), so limits survive cold starts.
//  * Users must confirm the key has trading permission only (no withdrawals) and an IP whitelist.
// Errors: 400 invalid · 401 auth · 405 method · 413 too large · 429 rate limited · 503 not configured.
import { importPublicKey, keyIdOf, validateSealedBox } from '../public/trade/js/core/trade-vault.js';

const MAX_BODY_BYTES = 4096;
const LIMITS = {
  write: { window: 3600, max: 20 }, // connect/disconnect per user per hour
  ip: { window: 3600, max: 60 }, // connect/disconnect per client IP per hour
  read: { window: 60, max: 30 }, // status checks per user per minute
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const clean = (v) => String(v == null ? '' : v).trim();
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
function header(req, name) {
  const h = (req && req.headers) || {};
  const v = typeof h.get === 'function' ? h.get(name) : h[name] ?? h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : clean(v);
}
function bearerToken(req) {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header(req, 'authorization'));
  return m && m[1].length <= 4096 ? m[1] : '';
}
function clientIp(req) {
  const fwd = header(req, 'x-forwarded-for').split(',')[0].trim();
  return fwd || header(req, 'x-real-ip') || (req && req.socket && req.socket.remoteAddress) || 'unknown';
}
function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let b;
  try { b = req.body; } catch { throw new HttpError(400, 'Send a JSON body.'); }
  if (isObj(b) && typeof b.pipe !== 'function' && typeof b.getReader !== 'function' && !(b instanceof Uint8Array)) {
    if (JSON.stringify(b).length > MAX_BODY_BYTES) throw new HttpError(413, 'That request is too large.');
    return b;
  }
  let raw = '';
  if (typeof b === 'string') raw = b;
  else if (b instanceof Uint8Array) raw = new TextDecoder().decode(b);
  else if (req && typeof req[Symbol.asyncIterator] === 'function') {
    const decoder = new TextDecoder();
    for await (const chunk of req) {
      raw += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, 'That request is too large.');
    }
  }
  if (raw.length > MAX_BODY_BYTES) throw new HttpError(413, 'That request is too large.');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'Send a JSON body.'); }
}

async function fetchJson(fetchImpl, url, init, timeoutMs = 8000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { ...init, signal: ctrl.signal });
    const text = await r.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json };
  } finally {
    clearTimeout(timer);
  }
}

function config(env) {
  const url = clean(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/+$/, '');
  const anonKey = clean(env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY || env.SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
  const serviceKey = clean(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY);
  const publicKey = String(env.TRADE_KEYS_PUBLIC_KEY || '');
  const rawIp = clean(env.TRADE_WORKER_IP);
  const workerIp = /^([0-9]{1,3}\.){3}[0-9]{1,3}$|^[0-9a-fA-F:]{3,45}$/.test(rawIp) ? rawIp : '';
  return { url, anonKey, serviceKey, publicKey, workerIp };
}

export function createTradeKeysHandler({ fetchImpl, env, now = Date.now } = {}) {
  let kidCache = null; // { pem, kid }
  const currentKid = async (pem) => {
    if (!kidCache || kidCache.pem !== pem) kidCache = { pem, kid: await keyIdOf(await importPublicKey(pem)) };
    return kidCache.kid;
  };
  return async function tradeKeysHandler(req, res) {
    const E = env || (typeof process !== 'undefined' ? process.env : {});
    const doFetch = fetchImpl || globalThis.fetch;
    const method = String((req && req.method) || 'GET').toUpperCase();
    const cfg = config(E);

    const admin = async (path, { method: m = 'GET', body, prefer } = {}) => {
      const headers = { apikey: cfg.serviceKey, 'Content-Type': 'application/json', Accept: 'application/json' };
      if (cfg.serviceKey.startsWith('eyJ')) headers.Authorization = `Bearer ${cfg.serviceKey}`; // legacy JWT keys
      if (prefer) headers.Prefer = prefer;
      let r;
      try {
        r = await fetchJson(doFetch, `${cfg.url}/rest/v1/${path}`, { method: m, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      } catch {
        throw new HttpError(503, 'Couldn’t reach the database. Please try again.');
      }
      if (!r.ok) {
        // Log only the route and status: never request bodies (they can contain sealed credentials).
        console.error('[trade-keys] database', m, path.split('?')[0], r.status);
        if (r.status === 404) throw new HttpError(503, 'Exchange keys aren’t set up yet: run the files in supabase/migrations/ in Supabase.');
        throw new HttpError(502, 'The database rejected the request. Please try again.');
      }
      return r.json;
    };
    const limit = async (key, { window, max }) => {
      const ok = await admin('rpc/rate_limit_hit', { method: 'POST', body: { p_key: key, p_window_seconds: window, p_max: max } });
      if (ok !== true) throw new HttpError(429, 'Too many requests — please wait a while and try again.', { retryAfter: window });
    };

    try {
      if (method !== 'GET' && method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        return send(res, 405, { error: 'Use GET or POST.' });
      }
      if (!cfg.url || !cfg.anonKey || !cfg.serviceKey || !/BEGIN PUBLIC KEY/.test(cfg.publicKey.replace(/\\n/g, '\n'))) {
        return send(res, 503, { error: 'Connecting exchange keys isn’t set up on this site yet (needs SUPABASE_SERVICE_ROLE_KEY and TRADE_KEYS_PUBLIC_KEY).' });
      }
      const token = bearerToken(req);
      if (!token) return send(res, 401, { error: 'Please sign in first.' });
      let who;
      try {
        who = await fetchJson(doFetch, `${cfg.url}/auth/v1/user`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, apikey: cfg.anonKey } });
      } catch {
        return send(res, 503, { error: 'Couldn’t check your sign-in right now. Please try again.' });
      }
      if (who.status >= 500) return send(res, 503, { error: 'Couldn’t check your sign-in right now. Please try again.' });
      const userId = who.ok && who.json && typeof who.json.id === 'string' ? who.json.id : '';
      if (!/^[0-9a-f-]{36}$/i.test(userId)) return send(res, 401, { error: 'Please sign in again.' });

      if (method === 'GET') {
        await limit(`trade-keys:read:${userId}`, LIMITS.read);
        const q = (req && req.query) || {};
        const wantsKey = q.public_key != null || /[?&]public_key=/.test(String((req && req.url) || ''));
        if (wantsKey) return send(res, 200, { kid: await currentKid(cfg.publicKey), public_key: cfg.publicKey.replace(/\\n/g, '\n'), ...(cfg.workerIp ? { worker_ip: cfg.workerIp } : {}) });
        const rows = await admin(`trade_credentials?user_id=eq.${userId}&select=env,key_last4,status,last_error,verified_at,updated_at`);
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row) return send(res, 200, { connected: false });
        return send(res, 200, { connected: row.status !== 'revoked', env: row.env, key_last4: row.key_last4, status: row.status, last_error: row.last_error || null, verified_at: row.verified_at || null, updated_at: row.updated_at || null });
      }

      const body = await readBody(req);
      if (!isObj(body)) return send(res, 400, { error: 'Send a JSON body with an action.' });
      const action = clean(body.action);
      if (action !== 'connect' && action !== 'disconnect') return send(res, 400, { error: 'Unknown action.' });
      await limit(`trade-keys:write:${userId}`, LIMITS.write);
      await limit(`trade-keys:ip:${clientIp(req)}`, LIMITS.ip);
      const at = new Date(now()).toISOString();

      if (action === 'connect') {
        if (body.api_key != null || body.api_secret != null || body.x_bearer != null || body.llm_api_key != null || body.telegram_bot_token != null) {
          return send(res, 400, { error: 'Send the key sealed by the Setup page, never in plain text. Reload the page and try again.' });
        }
        const exEnv = body.env;
        if (exEnv !== 'testnet' && exEnv !== 'prod') return send(res, 400, { error: 'Choose the Delta environment: testnet (demo) or prod (real money).' });
        const last4 = typeof body.key_last4 === 'string' ? body.key_last4 : '';
        if (!/^[\x21-\x7e]{1,4}$/.test(last4)) return send(res, 400, { error: 'The key fingerprint is missing; reload the page and try again.' });
        const problem = validateSealedBox(body.sealed, await currentKid(cfg.publicKey));
        if (problem) return send(res, 400, { error: problem });
        if (body.acknowledge !== true) {
          return send(res, 400, { error: 'Confirm that this key has trading permission only (no withdrawals) and is restricted to the server’s IP address.' });
        }
        const sealed = body.sealed;
        await admin('trade_credentials?on_conflict=user_id', {
          method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
          body: { user_id: userId, env: exEnv, key_last4: last4, sealed, kid: sealed.kid, status: 'pending', last_error: null, verified_at: null, revoked_at: null, updated_at: at },
        });
        await admin('trade_events', {
          method: 'POST', prefer: 'return=minimal',
          body: { user_id: userId, kind: 'info', message: `Delta ${exEnv === 'prod' ? 'live (real money)' : 'demo (testnet)'} API key ending ${last4} saved encrypted. The trading server will verify it shortly.` },
        }).catch(() => {});
        return send(res, 200, { ok: true, connected: true, status: 'pending', env: exEnv, key_last4: last4 });
      }

      // disconnect: wipe our sealed copy. (Revoking the key itself happens on Delta.)
      const rows = await admin(`trade_credentials?user_id=eq.${userId}`, {
        method: 'PATCH', prefer: 'return=representation',
        body: { status: 'revoked', sealed: {}, revoked_at: at, last_error: null, updated_at: at },
      });
      const liveOpen = await admin(`trade_plans?user_id=eq.${userId}&mode=eq.live&status=in.(placed,open)&select=id`).catch(() => []);
      const n = Array.isArray(liveOpen) ? liveOpen.length : 0;
      await admin('trade_events', {
        method: 'POST', prefer: 'return=minimal',
        body: { user_id: userId, kind: 'risk', message: `Delta API key disconnected and its encrypted copy deleted.${n ? ` ARTHA can no longer manage ${n} open live trade(s); their exchange-side stops stay on Delta — manage them there.` : ''} Also delete the key in Delta → API Management.` },
      }).catch(() => {});
      return send(res, 200, {
        ok: true, connected: false, was_connected: Array.isArray(rows) && rows.length > 0,
        warning: n ? `ARTHA can no longer manage ${n} open live trade(s). Their exchange-side stops remain on Delta; manage them on Delta.` : null,
      });
    } catch (e) {
      if (e instanceof HttpError) {
        if (e.extra && e.extra.retryAfter) res.setHeader('Retry-After', String(e.extra.retryAfter));
        return send(res, e.status, { error: e.message });
      }
      if (e && e.code === 'vault_error') {
        console.error('[trade-keys] vault configuration error');
        return send(res, 503, { error: 'Exchange key encryption is misconfigured on this site (check TRADE_KEYS_PUBLIC_KEY).' });
      }
      console.error('[trade-keys] unexpected error', e && e.name);
      return send(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  };
}

const defaultHandler = createTradeKeysHandler();
export default function handler(req, res) {
  return defaultHandler(req, res);
}
