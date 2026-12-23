// Multi-user supervisor (MULTI_USER=true): one isolated bot session per user.
//
// Isolation: every session has its own bot instance, its own Delta client (that user's key, request
// signing and exchange rate limits), a tenant-scoped database facade (lib/scoped-db.js) and its own
// error boundary with back-off. One user's failure, slow exchange call or revoked key cannot stall or
// affect anyone else. Public market data (tickers, candles, option chains, products) is fetched once
// and shared through a short-lived cache.
//
// Credentials: users connect their own Delta key on the Setup page; the website seals it with the
// vault public key (api/_lib/trade-vault.js). This worker opens it with the private key, verifies it
// from its static IP, and keeps the decrypted secret only inside that user's Delta client.
//
// Live orders for a user require ALL of: LIVE_TRADING=true on the worker, the user's id in
// LIVE_USER_ALLOWLIST, a key this worker verified, and the key's environment matching DELTA_ENV.
// Otherwise the session still reconciles the account read-only, but never sends an order.
import { createBot } from './bot.js';
import { createScopedDb } from './lib/scoped-db.js';
import { createX } from './lib/x.js';
import { createLlm } from './lib/llm.js';
import { createNotifier } from './lib/notify.js';

const REFRESH_MS = 15000;

/** Shares public market data across sessions; failed loads are never cached. */
export function createSharedMarket(publicDelta, { now = () => Date.now(), ttl = {} } = {}) {
  const TTL = { tickers: 2000, candles: 10000, chain: 15000, products: 10 * 60000, ...ttl };
  const cache = new Map();
  const cached = (key, ms, load) => {
    const t = now();
    const hit = cache.get(key);
    if (hit && t - hit.at < ms) return hit.promise;
    const promise = Promise.resolve().then(load);
    cache.set(key, { at: t, ms, promise });
    promise.catch(() => { if (cache.get(key) && cache.get(key).promise === promise) cache.delete(key); });
    return promise;
  };
  return {
    tickers: () => cached('tickers', TTL.tickers, () => publicDelta.tickers()),
    candles: (symbol, resolution, count, startSec) => cached(`candles:${symbol}:${resolution}:${count}:${startSec || ''}`, TTL.candles, () => publicDelta.candles(symbol, resolution, count, startSec)),
    optionChain: (asset) => cached(`chain:${asset}`, TTL.chain, () => publicDelta.optionChain(asset)),
    refreshProducts: () => cached('products', TTL.products, () => publicDelta.refreshProducts()),
    prune() {
      const t = now();
      for (const [key, v] of cache) if (t - v.at >= v.ms) cache.delete(key);
    },
    size: () => cache.size,
  };
}

/** A user's Delta facade: authenticated calls with their own key, public data from the shared cache. */
function sessionDelta(authed, shared) {
  return {
    env: authed.env, base: authed.base, authed: !!authed.authed,
    get: authed.get, getPage: authed.getPage, post: authed.post, put: authed.put, del: authed.del, publicGet: authed.publicGet,
    tickers: shared.tickers, candles: shared.candles, optionChain: shared.optionChain, refreshProducts: shared.refreshProducts,
  };
}

export function createSupervisor({
  db, opener, deltaEnv, liveTrading = false, liveAllowlist = [], makeDelta, publicDelta, x = null, llm = null, notify = null,
  makeX = createX, makeLlm = createLlm, makeNotify = createNotifier, llmBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai', llmModel = undefined,
  log = console, now = () => new Date(), pollSeconds = 10, appUrl = '', limits, maxSessions = 25, tickTimeoutMs = 30000,
  publicIp = null, makeBot = createBot, stage = null, research = null, signalDelta = null,
}) {
  if (deltaEnv !== 'testnet' && deltaEnv !== 'prod') throw new Error('DELTA_ENV must be "testnet" or "prod" in multi-user mode');
  const allow = new Set((liveAllowlist || []).map((s) => String(s).trim()).filter(Boolean));
  const shared = createSharedMarket(publicDelta, { now: () => now().getTime() });
  const signals = signalDelta ? createSharedMarket(signalDelta, { now: () => now().getTime() }) : null;
  const sessions = new Map();
  let lastRefresh = -Infinity;
  const iso = () => now().toISOString();
  const short = (id) => String(id).slice(0, 8);
  const userLog = (id) => ({
    info: (...a) => log.info(`[${short(id)}]`, ...a),
    warn: (...a) => log.warn(`[${short(id)}]`, ...a),
    error: (...a) => log.error(`[${short(id)}]`, ...a),
  });
  const say = (userId, kind, message) => db.insert('trade_events', { user_id: userId, kind, message: String(message).slice(0, 1000) })
    .catch((e) => log.warn(`[${short(userId)}] event insert failed: ${e.message}`));

  function verifyError(e) {
    const m = String((e && e.message) || e);
    if (/ip_not_whitelisted|ip not whitelisted/i.test(m)) {
      return `Delta rejected this trading server's IP address${publicIp ? ` (${publicIp})` : ''}. In Delta → API Management, whitelist ${publicIp || 'the trading server’s public IP'} for this key, then reconnect it.`;
    }
    if (/SignatureExpired/i.test(m)) return 'Delta says the request signature expired: the trading server\'s clock is wrong. The operator must enable time sync (NTP) on the server; your key is probably fine.';
    if (/UnauthorizedApiAccess|insufficient.?permission/i.test(m)) return 'This Delta key lacks the permission ARTHA needs. Create a key with Read + Trading permission (no withdrawals) and reconnect it.';
    if (/invalid_api_key|unauthori[sz]ed|signature|\b401\b/i.test(m)) return 'Delta rejected the API key or secret. Copy both exactly from Delta and reconnect.';
    if (e && e.code === 'vault_error') return m;
    return `The Delta check failed: ${m.slice(0, 200)}`;
  }

  /** Verify a newly connected key from this server (its static IP is what Delta whitelists). */
  async function verify(row) {
    const userId = row.user_id;
    let next;
    if (row.env !== deltaEnv) {
      next = { status: 'failed', last_error: `This trading server is connected to Delta ${deltaEnv}. Connect a ${deltaEnv} key (this one is for ${row.env}).` };
    } else {
      try {
        const creds = await opener.open(row.sealed, { userId, env: row.env, keyLast4: row.key_last4 });
        const client = makeDelta({ env: row.env, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
        const wallet = await client.get('/v2/wallet/balances');
        if (!Array.isArray(wallet)) throw new Error('Delta returned no wallet balances');
        next = { status: 'verified', last_error: null, verified_at: iso() };
      } catch (e) {
        next = { status: 'failed', last_error: verifyError(e) };
      }
    }
    // Only update the row we checked: if the user replaced the key meanwhile, the new one is verified next round.
    const updated = await db.update('trade_credentials', { user_id: `eq.${userId}`, updated_at: `eq.${row.updated_at}`, status: 'eq.pending' }, next);
    if (updated && updated.length) {
      await say(userId, next.status === 'verified' ? 'info' : 'error', next.status === 'verified'
        ? `Delta API key ending ${row.key_last4} verified from the trading server ✓`
        : `Delta API key ending ${row.key_last4} could not be verified: ${next.last_error}`);
    }
    return next.status;
  }

  async function buildSession(userId, cred) {
    const usable = !!(cred && cred.status === 'verified' && cred.env === deltaEnv);
    let authed = publicDelta;
    let sessionX = x;
    let sessionLlm = llm;
    let sessionNotify = notify;
    if (usable) {
      const creds = await opener.open(cred.sealed, { userId, env: cred.env, keyLast4: cred.key_last4 });
      authed = makeDelta({ env: cred.env, apiKey: creds.apiKey, apiSecret: creds.apiSecret });
      if (creds.xBearer) sessionX = makeX({ bearer: creds.xBearer });
      if (creds.llmApiKey) sessionLlm = makeLlm({ baseUrl: llmBaseUrl, apiKey: creds.llmApiKey, model: llmModel });
      if (creds.telegramBotToken) sessionNotify = makeNotify({ token: creds.telegramBotToken });
      if (cred.kid !== opener.currentKid) {
        // Key rotation: re-seal with the current vault key so the previous key can be retired.
        try {
          const sealed = await opener.reseal(creds, { userId, env: cred.env });
          await db.update('trade_credentials', { user_id: `eq.${userId}`, updated_at: `eq.${cred.updated_at}` }, { sealed, kid: sealed.kid });
        } catch (e) {
          log.warn(`[${short(userId)}] credential re-seal failed: ${e.message}`);
        }
      }
    }
    const liveAllowed = !!(liveTrading && usable && allow.has(userId));
    const bot = makeBot({
      db: createScopedDb(db, userId), delta: sessionDelta(authed, shared), x: sessionX, llm: sessionLlm, notify: sessionNotify, userId, liveTrading: liveAllowed,
      pollSeconds, log: userLog(userId), now, appUrl, limits, stage, publicIp, research, signals,
    });
    return { userId, bot, key: sessionKey(cred, liveAllowed), liveAllowed, authed: usable, busy: false, started: false, failures: 0, backoffUntil: 0, retire: false };
  }
  const sessionKey = (cred, liveAllowed) => (cred && cred.status === 'verified' ? `${cred.env}|${cred.updated_at}|live:${liveAllowed}` : `none|live:${liveAllowed}`);

  /** Discover credentials and users; verify new keys; build, rebuild or retire sessions. */
  async function refresh() {
    lastRefresh = now().getTime();
    const creds = await db.select('trade_credentials', { status: 'in.(pending,verified)', select: 'user_id,env,key_last4,sealed,kid,status,updated_at' });
    for (const row of creds.filter((c) => c.status === 'pending')) {
      try { row.status = await verify(row); } catch (e) { log.warn(`[${short(row.user_id)}] verification bookkeeping failed: ${e.message}`); }
    }
    const credBy = new Map(creds.filter((c) => c.status === 'verified').map((c) => [c.user_id, c]));
    const users = await db.select('trade_settings', { select: 'user_id,updated_at', order: 'updated_at.desc', limit: String(maxSessions + 1) });
    if (users.length > maxSessions) log.warn(`[supervisor] more than MAX_SESSIONS=${maxSessions} users; only the ${maxSessions} most recently active get a session`);
    const wanted = new Set(users.slice(0, maxSessions).map((u) => u.user_id));
    for (const userId of credBy.keys()) if (wanted.size < maxSessions) wanted.add(userId);
    for (const [userId, s] of sessions) {
      if (!wanted.has(userId)) {
        if (s.busy) s.retire = true;
        else sessions.delete(userId);
      }
    }
    for (const userId of wanted) {
      const cred = credBy.get(userId) || null;
      const liveAllowed = !!(liveTrading && cred && cred.env === deltaEnv && allow.has(userId));
      const existing = sessions.get(userId);
      if (existing && existing.key === sessionKey(cred, liveAllowed)) continue;
      if (existing && existing.busy) { existing.retire = true; continue; } // never run two sessions for one user
      try {
        sessions.set(userId, await buildSession(userId, cred));
        if (existing) log.info(`[${short(userId)}] session rebuilt (credentials or live permission changed)`);
      } catch (e) {
        sessions.delete(userId);
        log.warn(`[${short(userId)}] session could not start: ${e.message}`);
        if (e && e.code === 'vault_error' && cred) {
          await db.update('trade_credentials', { user_id: `eq.${userId}`, updated_at: `eq.${cred.updated_at}` }, { status: 'failed', last_error: e.message.slice(0, 500) }).catch(() => {});
          await say(userId, 'error', `Your Delta API key could not be used: ${e.message}`);
        }
      }
    }
  }

  function timeout(ms) {
    // Not unref()'d on purpose: the loop must be able to await it even when nothing else is pending.
    // It is always cancelled as soon as the session settles.
    let id;
    const promise = new Promise((resolve) => { id = setTimeout(resolve, ms); });
    return { promise, cancel: () => clearTimeout(id) };
  }

  function runSession(s) {
    if (s.busy || now().getTime() < s.backoffUntil) return Promise.resolve();
    s.busy = true;
    const work = (async () => {
      if (!s.started) { await s.bot.start(); s.started = true; }
      await s.bot.tick();
    })().then(() => { s.failures = 0; }, (e) => {
      s.failures++;
      s.backoffUntil = now().getTime() + Math.min(60000, 1000 * 2 ** Math.min(6, s.failures));
      log.warn(`[${short(s.userId)}] tick failed (${s.failures} in a row): ${e && e.message}`);
    }).finally(() => {
      s.busy = false;
      if (s.retire && sessions.get(s.userId) === s) sessions.delete(s.userId);
    });
    // A slow user never holds up the loop; their next tick simply waits until this one settles.
    const t = timeout(tickTimeoutMs);
    return Promise.race([work, t.promise.then(() => { if (s.busy) log.warn(`[${short(s.userId)}] tick still running after ${tickTimeoutMs}ms`); })]).finally(t.cancel);
  }

  async function tick() {
    if (now().getTime() - lastRefresh >= REFRESH_MS) {
      try { await refresh(); } catch (e) { log.error(`[supervisor] refresh failed: ${e.message}`); }
    }
    shared.prune();
    if (signals) signals.prune();
    await Promise.all([...sessions.values()].map(runSession));
  }

  return {
    refresh, tick, verify,
    sessions: () => [...sessions.values()].map((s) => ({ userId: s.userId, liveAllowed: s.liveAllowed, authed: s.authed, failures: s.failures, busy: s.busy })),
    session: (userId) => sessions.get(userId) || null,
    shared,
  };
}
