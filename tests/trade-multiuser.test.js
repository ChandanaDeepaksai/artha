// Multi-user trading safety: the credential vault (api/_lib/trade-vault.js), the key-connection API
// (api/trade-keys.js), tenant-scoped database access (worker/lib/scoped-db.js) and the per-user
// supervisor (worker/supervisor.js). In-memory fakes only; no network.
import { eq, ok } from './assert.js';
import { generateVaultKeys, sealCredentials, createOpener, validateCredentialInput, credentialAad, keyLast4 } from '../public/trade/js/core/trade-vault.js';
import { createTradeKeysHandler } from '../api/trade-keys.js';
import { createScopedDb } from '../worker/lib/scoped-db.js';
import { createSupervisor, createSharedMarket } from '../worker/supervisor.js';
import { createBot } from '../worker/bot.js';
import { createX } from '../worker/lib/x.js';
import { fakeDb } from './trade-worker.test.js';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const U3 = '33333333-3333-4333-8333-333333333333';
const U4 = '44444444-4444-4444-8444-444444444444';
const KEY1 = 'dlt1KeyAAAAbbbbCCCC1111';
const SECRET1 = 'sEcReT-one-0123456789abcdefghijKLMNOP';
const KEY2 = 'dlt2KeyDDDDeeeeFFFF2222';
const SECRET2 = 'sEcReT-two-9876543210zyxwvutsrqPONMLK';
const T0 = Date.parse('2026-11-28T10:00:00Z');
const quiet = { info() {}, warn() {}, error() {} };

let keysPromise = null;
/** Two vault key pairs (2048-bit to keep the test fast; production uses 3072). */
const vaultKeys = () => (keysPromise ||= Promise.all([generateVaultKeys({ modulusLength: 2048 }), generateVaultKeys({ modulusLength: 2048 })]));

// ---------------------------------------------------------------- fakes
function fakeSupabase(users = { 'tok-u1': U1, 'tok-u2': U2 }) {
  const tables = { trade_credentials: [], trade_events: [], trade_plans: [] };
  const hits = new Map();
  const bodies = [];
  const reply = (status, body) => ({ status, ok: status >= 200 && status < 300, async text() { return body === undefined ? '' : JSON.stringify(body); } });
  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    if (init.body) bodies.push(String(init.body));
    if (u.pathname === '/auth/v1/user') {
      const tok = String((init.headers && init.headers.Authorization) || '').replace(/^Bearer /, '');
      return users[tok] ? reply(200, { id: users[tok] }) : reply(401, { msg: 'invalid JWT' });
    }
    if (u.pathname === '/rest/v1/rpc/rate_limit_hit') {
      const b = JSON.parse(init.body);
      const n = (hits.get(b.p_key) || 0) + 1;
      hits.set(b.p_key, n);
      return reply(200, n <= b.p_max);
    }
    const m = /^\/rest\/v1\/(\w+)$/.exec(u.pathname);
    if (!m) return reply(404, { message: 'not found' });
    const rows = (tables[m[1]] ||= []);
    const filters = [...u.searchParams.entries()].filter(([k]) => k !== 'select' && k !== 'on_conflict');
    const match = (r) => filters.every(([k, v]) => (v.startsWith('eq.') ? String(r[k]) === v.slice(3) : v.startsWith('in.(') ? v.slice(4, -1).split(',').includes(String(r[k])) : true));
    if (method === 'GET') return reply(200, rows.filter(match));
    if (method === 'POST') {
      const b = JSON.parse(init.body);
      for (const r of Array.isArray(b) ? b : [b]) {
        const i = u.searchParams.get('on_conflict') ? rows.findIndex((x) => x.user_id === r.user_id) : -1;
        if (i >= 0) rows[i] = { ...rows[i], ...r }; else rows.push({ ...r });
      }
      return reply(201);
    }
    if (method === 'PATCH') {
      const b = JSON.parse(init.body);
      const hit = rows.filter(match);
      for (const r of hit) Object.assign(r, b);
      return reply(200, hit);
    }
    return reply(405, {});
  }
  return { tables, hits, bodies, fetchImpl };
}
const request = ({ method = 'GET', token, body, ip = '203.0.113.9', query = {} } = {}) => ({ method, query, url: `/api/trade-keys${query.public_key ? '?public_key=1' : ''}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-forwarded-for': ip }, body });
function response() {
  const r = { statusCode: 200, headers: {}, raw: '', json: null, setHeader(k, v) { r.headers[k.toLowerCase()] = v; }, end(b) { r.raw = b || ''; r.json = b ? JSON.parse(b) : null; } };
  return r;
}
async function call(handler, opts) {
  const res = response();
  await handler(request(opts), res);
  return res;
}
const apiEnv = (publicKeyPem) => ({ SUPABASE_URL: 'https://unit.supabase.co', SUPABASE_ANON_KEY: 'anon', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.service.role', TRADE_KEYS_PUBLIC_KEY: publicKeyPem });
/** What the Setup page sends: the box is sealed in the browser, so no plaintext ever leaves it. */
async function connectBody(publicKeyPem, over = {}, { userId = U1, env = 'testnet', apiKey = KEY1, apiSecret = SECRET1 } = {}) {
  const sealed = await sealCredentials({ apiKey, apiSecret }, publicKeyPem, { userId, env });
  return { action: 'connect', env, key_last4: keyLast4(apiKey), sealed, acknowledge: true, ...over };
}

/** A fake Delta client factory that records which key each client was built with. */
function fakeDeltaFactory({ rejectIp = [], rejectKey = [] } = {}) {
  const built = [];
  const make = ({ env, apiKey, apiSecret }) => {
    built.push({ env, apiKey, apiSecret });
    return {
      env, base: 'fake', authed: true,
      async get(path) {
        if (path !== '/v2/wallet/balances') return [];
        if (rejectIp.includes(apiKey)) throw Object.assign(new Error('Delta GET /v2/wallet/balances: ip_not_whitelisted'), { status: 401, code: 'ip_not_whitelisted' });
        if (rejectKey.includes(apiKey)) throw Object.assign(new Error('Delta GET /v2/wallet/balances: invalid_api_key'), { status: 401, code: 'invalid_api_key' });
        return [{ asset_symbol: 'USD', balance: '100', available_balance: '100' }];
      },
      async getPage() { return { result: [], meta: {} }; },
      async post() { throw new Error('no orders in tests'); },
      async put() { throw new Error('no orders in tests'); },
      async del() { throw new Error('no orders in tests'); },
    };
  };
  return { built, make };
}
const publicDeltaFake = () => {
  const counts = { tickers: 0 };
  return {
    counts, env: 'testnet', base: 'fake', authed: false,
    async get() { throw new Error('Delta API key/secret not configured'); },
    async getPage() { throw new Error('Delta API key/secret not configured'); },
    async post() { throw new Error('Delta API key/secret not configured'); },
    async put() { throw new Error('Delta API key/secret not configured'); },
    async del() { throw new Error('Delta API key/secret not configured'); },
    async tickers() { counts.tickers++; return { BTC: { mark_price: '59100' }, ETH: { mark_price: '1650' }, XRP: { mark_price: '0.94' }, SOL: { mark_price: '70.6' } }; },
    async candles() { return []; },
    async optionChain() { return []; },
    async refreshProducts() { return null; },
  };
};

/** Recording bot stand-in for supervisor tests. */
function fakeBots({ failFor = [], hangFor = [] } = {}) {
  const made = [];
  const make = (opts) => {
    const rec = { userId: opts.userId, liveTrading: opts.liveTrading, authed: opts.delta.authed, delta: opts.delta, ticks: 0, starts: 0 };
    made.push(rec);
    return {
      async start() { rec.starts++; },
      async tick() {
        rec.ticks++;
        await opts.delta.tickers();
        if (failFor.includes(opts.userId)) throw new Error(`boom for ${opts.userId}`);
        if (hangFor.includes(opts.userId)) await new Promise(() => {});
      },
    };
  };
  return { made, make, latest: (userId) => made.filter((m) => m.userId === userId).slice(-1)[0] };
}

async function supervisorFixture({ liveTrading = false, allow = [], bots = fakeBots(), deltas = fakeDeltaFactory(), credentials, tickTimeoutMs = 30000 } = {}) {
  const [k1] = await vaultKeys();
  const opener = await createOpener([k1.privateKeyPem]);
  const db = fakeDb();
  db.tables.trade_settings = [U1, U2, U3].map((user_id, i) => ({ user_id, mode: 'paper', updated_at: `2026-11-2${i}T00:00:00Z` }));
  db.tables.trade_credentials = credentials || [
    { user_id: U1, env: 'testnet', key_last4: KEY1.slice(-4), sealed: await sealCredentials({ apiKey: KEY1, apiSecret: SECRET1 }, k1.publicKeyPem, { userId: U1, env: 'testnet' }), kid: k1.kid, status: 'verified', updated_at: '2026-11-27T00:00:00Z' },
    { user_id: U2, env: 'testnet', key_last4: KEY2.slice(-4), sealed: await sealCredentials({ apiKey: KEY2, apiSecret: SECRET2 }, k1.publicKeyPem, { userId: U2, env: 'testnet' }), kid: k1.kid, status: 'pending', updated_at: '2026-11-27T01:00:00Z' },
  ];
  let clock = T0;
  const pub = publicDeltaFake();
  const sup = createSupervisor({
    db, opener, deltaEnv: 'testnet', liveTrading, liveAllowlist: allow, makeDelta: deltas.make, publicDelta: pub,
    log: quiet, now: () => new Date(clock), makeBot: bots.make, publicIp: '198.51.100.7', tickTimeoutMs,
  });
  return { db, sup, bots, deltas, pub, k1, opener, advance: (ms) => { clock += ms; } };
}
const cred = (db, userId) => db.tables.trade_credentials.find((c) => c.user_id === userId);

const tests = [
  // ---------------------------------------------------------------- vault
  { name: 'vault: sealed credentials open only with the private key, for the same user and environment', async fn() {
    const [k1, k2] = await vaultKeys();
    const sealed = await sealCredentials({ apiKey: KEY1, apiSecret: SECRET1 }, k1.publicKeyPem, { userId: U1, env: 'prod' });
    const text = JSON.stringify(sealed);
    ok(!text.includes(SECRET1) && !text.includes(KEY1), 'no plaintext in the sealed box');
    eq(sealed.kid, k1.kid);
    const opener = await createOpener([k1.privateKeyPem]);
    eq(await opener.open(sealed, { userId: U1, env: 'prod' }), { apiKey: KEY1, apiSecret: SECRET1 });
    for (const [binding, why] of [[{ userId: U2, env: 'prod' }, 'another user'], [{ userId: U1, env: 'testnet' }, 'another environment']]) {
      let err = '';
      try { await opener.open(sealed, binding); } catch (e) { err = e.message; }
      ok(/could not be decrypted/.test(err), `copying the box to ${why} must fail: ${err}`);
    }
    const tampered = { ...sealed, ct: sealed.ct.slice(0, -4) + (sealed.ct.endsWith('AAAA') ? 'BBBB' : 'AAAA') };
    let err = '';
    try { await opener.open(tampered, { userId: U1, env: 'prod' }); } catch (e) { err = e.message; }
    ok(/could not be decrypted/.test(err), 'tampering is detected');
    const other = await createOpener([k2.privateKeyPem]);
    err = '';
    try { await other.open(sealed, { userId: U1, env: 'prod' }); } catch (e) { err = e.message; }
    ok(/no private key for credential key id/.test(err), 'a different vault key cannot open it');
    eq(credentialAad(U1, 'prod'), `artha-trade-credentials:v1:${U1}:prod`);
  } },
  { name: 'vault: rotation opens boxes sealed with the previous key and re-seals with the new one', async fn() {
    const [k1, k2] = await vaultKeys();
    const old = await sealCredentials({ apiKey: KEY2, apiSecret: SECRET2 }, k1.publicKeyPem.replace(/\n/g, '\\n'), { userId: U2, env: 'testnet' });
    const opener = await createOpener([k2.privateKeyPem, k1.privateKeyPem]);
    eq(opener.currentKid, k2.kid);
    const creds = await opener.open(old, { userId: U2, env: 'testnet' });
    const fresh = await opener.reseal(creds, { userId: U2, env: 'testnet' });
    eq(fresh.kid, k2.kid);
    eq(await (await createOpener([k2.privateKeyPem])).open(fresh, { userId: U2, env: 'testnet' }), { apiKey: KEY2, apiSecret: SECRET2 });
  } },
  { name: 'vault: credential input validation never echoes the secret', async fn() {
    const bad = [
      [{ env: 'staging', api_key: KEY1, api_secret: SECRET1 }, /testnet .* or prod/],
      [{ env: 'prod', api_key: 'short', api_secret: SECRET1 }, /API key looks wrong/],
      [{ env: 'prod', api_key: KEY1, api_secret: 'tiny' }, /API secret looks wrong/],
      [{ env: 'prod', api_key: SECRET1, api_secret: SECRET1 }, /must be different/],
    ];
    for (const [input, pattern] of bad) {
      const r = validateCredentialInput(input);
      ok(!r.ok && pattern.test(r.error) && !r.error.includes(SECRET1), r.error);
    }
    eq(validateCredentialInput({ env: 'prod', api_key: `  ${KEY1} `, api_secret: SECRET1 }).value, { env: 'prod', apiKey: KEY1, apiSecret: SECRET1 });
  } },

  // ---------------------------------------------------------------- /api/trade-keys
  { name: 'keys API: requires configuration and a signed-in user', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    eq((await call(createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: { ...apiEnv(''), TRADE_KEYS_PUBLIC_KEY: '' } }), { token: 'tok-u1' })).statusCode, 503);
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: apiEnv(k1.publicKeyPem) });
    eq((await call(h, {})).statusCode, 401);
    eq((await call(h, { token: 'forged' })).statusCode, 401);
    eq((await call(h, { method: 'PUT', token: 'tok-u1' })).statusCode, 405);
  } },
  { name: 'keys API: the browser seals the key; the server only stores a box the worker can open', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: apiEnv(k1.publicKeyPem), now: () => T0 });
    const pk = await call(h, { token: 'tok-u1', query: { public_key: '1' } });
    eq([pk.statusCode, pk.json.kid], [200, k1.kid]);
    ok(/BEGIN PUBLIC KEY/.test(pk.json.public_key) && !/PRIVATE/.test(pk.raw), 'only the public key is served');
    const r = await call(h, { method: 'POST', token: 'tok-u1', body: await connectBody(pk.json.public_key) });
    eq(r.statusCode, 200, r.raw);
    eq([r.json.status, r.json.env, r.json.key_last4], ['pending', 'testnet', KEY1.slice(-4)]);
    const row = sb.tables.trade_credentials[0];
    eq([row.user_id, row.status, row.key_last4, row.kid], [U1, 'pending', KEY1.slice(-4), k1.kid]);
    const everything = JSON.stringify(sb.tables) + sb.bodies.join('') + r.raw;
    ok(!everything.includes(SECRET1), 'the secret never appears in storage, requests or the response');
    ok(!everything.includes(KEY1), 'the full key never appears either');
    const opener = await createOpener([k1.privateKeyPem]);
    eq(await opener.open(row.sealed, { userId: U1, env: 'testnet' }), { apiKey: KEY1, apiSecret: SECRET1 });
    ok(sb.tables.trade_events.some((e) => e.user_id === U1 && /saved encrypted/.test(e.message)));
    const status = await call(h, { token: 'tok-u1' });
    eq(status.json, { connected: true, env: 'testnet', key_last4: KEY1.slice(-4), status: 'pending', last_error: null, verified_at: null, updated_at: new Date(T0).toISOString() });
    eq((await call(h, { token: 'tok-u2' })).json, { connected: false }, 'another user sees nothing');
  } },
  { name: 'keys API: refuses plaintext keys, stale or malformed boxes, missing acknowledgement and oversized bodies', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: apiEnv(k1.publicKeyPem) });
    const [, k2] = await vaultKeys();
    const good = await connectBody(k1.publicKeyPem);
    const cases = [
      [{ ...good, env: 'mainnet' }, 400],
      [{ action: 'connect', env: 'testnet', api_key: KEY1, api_secret: SECRET1, acknowledge: true }, 400], // plaintext is refused
      [{ ...good, acknowledge: false }, 400],
      [{ ...good, key_last4: '' }, 400],
      [await connectBody(k2.publicKeyPem), 400], // sealed with another key (stale page)
      [{ ...good, sealed: { ...good.sealed, ct: 'not base64!' } }, 400],
      [{ ...good, sealed: { ...good.sealed, extra: 'x' } }, 400],
      [{ action: 'explode' }, 400],
      ['{not json', 400],
      [JSON.stringify({ ...good, padding: 'y'.repeat(5000) }), 413],
    ];
    for (const [body, status] of cases) {
      const r = await call(h, { method: 'POST', token: 'tok-u1', body });
      eq(r.statusCode, status, `${String(JSON.stringify(body)).slice(0, 60)} → ${r.raw}`);
      ok(!r.raw.includes(SECRET1), 'errors never echo the secret');
    }
    eq(sb.tables.trade_credentials.length, 0, 'nothing stored');
  } },
  { name: 'keys API: persistent rate limit per user', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: apiEnv(k1.publicKeyPem) });
    for (let i = 0; i < 20; i++) await call(h, { method: 'POST', token: 'tok-u1', body: { action: 'disconnect' }, ip: `198.51.100.${i}` });
    const r = await call(h, { method: 'POST', token: 'tok-u1', body: { action: 'disconnect' }, ip: '198.51.100.99' });
    eq(r.statusCode, 429);
    eq(r.headers['retry-after'], '3600');
  } },
  { name: 'keys API: disconnect wipes the sealed box and warns about live trades ARTHA can no longer manage', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: apiEnv(k1.publicKeyPem), now: () => T0 });
    await call(h, { method: 'POST', token: 'tok-u1', body: await connectBody(k1.publicKeyPem) });
    sb.tables.trade_plans.push({ id: 'p1', user_id: U1, mode: 'live', status: 'open' });
    const r = await call(h, { method: 'POST', token: 'tok-u1', body: { action: 'disconnect' } });
    eq(r.statusCode, 200);
    eq([r.json.connected, r.json.was_connected], [false, true]);
    ok(/1 open live trade/.test(r.json.warning), r.json.warning);
    const row = sb.tables.trade_credentials[0];
    eq([row.status, JSON.stringify(row.sealed)], ['revoked', '{}']);
    eq((await call(h, { token: 'tok-u1' })).json.connected, false);
  } },

  // ---------------------------------------------------------------- tenant scoping
  { name: 'scoped db: every query and row is forced onto one user; cross-tenant access throws', async fn() {
    const db = fakeDb();
    db.tables.trade_plans = [{ id: 'a', user_id: U1 }, { id: 'b', user_id: U2 }];
    const s = createScopedDb(db, U1);
    eq((await s.select('trade_plans', {})).map((r) => r.id), ['a']);
    const blocked = async (fn) => { try { await fn(); } catch (e) { return /blocked|not available/.test(e.message); } return false; };
    ok(await blocked(() => s.select('trade_plans', { user_id: `eq.${U2}` })), 'cross-tenant select');
    ok(await blocked(() => s.insert('trade_events', { user_id: U2, kind: 'x', message: 'y' })), 'cross-tenant insert');
    ok(await blocked(() => s.update('trade_plans', { id: 'eq.b' }, { user_id: U2 })), 'moving a row to another tenant');
    ok(await blocked(() => s.select('trade_credentials', {})), 'credentials are not reachable from a user session');
    const row = await s.insert('trade_events', { kind: 'info', message: 'hi' });
    eq(row.user_id, U1, 'rows are stamped with the session user');
    await s.update('trade_plans', { id: 'eq.b' }, { status: 'closed' });
    eq(db.tables.trade_plans.find((r) => r.id === 'b').status, undefined, 'an update can never touch another user’s row');
  } },
  { name: 'scoped db: a full bot session (ticks, commands, kill switch) runs entirely inside its tenant', async fn() {
    const raw = fakeDb();
    const seen = [];
    const recording = {
      tables: raw.tables,
      select: (t, q) => { seen.push([t, q && q.user_id]); return raw.select(t, q); },
      insert: (t, rows, o) => { for (const r of Array.isArray(rows) ? rows : [rows]) seen.push([t, `eq.${r.user_id}`]); return raw.insert(t, rows, o); },
      update: (t, q, p) => { seen.push([t, q && q.user_id]); return raw.update(t, q, p); },
      remove: (t, q) => { seen.push([t, q && q.user_id]); return raw.remove(t, q); },
    };
    raw.tables.trade_settings = [{ user_id: U1, bot_enabled: false, mode: 'paper', auto_execute: false, kill_switch: false, sources: [], risk: {}, hedge: { enabled: false }, paper_equity: 10000, paper_start_equity: 10000 }];
    let clock = T0;
    const bot = createBot({ db: createScopedDb(recording, U1), delta: publicDeltaFake(), x: null, llm: null, notify: null, userId: U1, log: quiet, now: () => new Date(clock) });
    await bot.start();
    raw.tables.trade_commands = [
      { id: 'c1', user_id: U1, type: 'place_order', status: 'pending', created_at: new Date(T0).toISOString(), payload: { asset: 'SOL', side: 'long', entry_type: 'market', stop_loss: 68, take_profits: [74], leverage: 5 } },
      { id: 'c2', user_id: U1, type: 'kill_switch', status: 'pending', created_at: new Date(T0 + 1).toISOString(), payload: { on: true } },
    ];
    for (let i = 0; i < 3; i++) { clock += 6000; await bot.tick(); }
    eq(raw.tables.trade_commands.map((c) => c.status), ['done', 'done']);
    ok(seen.length > 20, `exercised ${seen.length} queries`);
    const outside = seen.filter(([, scope]) => scope !== `eq.${U1}`);
    eq(outside, [], 'every query carried this user’s scope');
  } },

  // ---------------------------------------------------------------- supervisor
  { name: 'supervisor: verifies new keys from the worker and gives each user a session with their own key', async fn() {
    const f = await supervisorFixture();
    await f.sup.refresh();
    eq(cred(f.db, U2).status, 'verified');
    ok(cred(f.db, U2).verified_at, 'verification time recorded');
    ok(f.db.tables.trade_events.some((e) => e.user_id === U2 && /verified from the trading server/.test(e.message)));
    const byUser = Object.fromEntries(f.sup.sessions().map((s) => [s.userId, s]));
    eq(Object.keys(byUser).sort(), [U1, U2, U3]);
    eq([byUser[U1].authed, byUser[U2].authed, byUser[U3].authed], [true, true, false], 'users without a key run unauthenticated (paper)');
    const keys = f.deltas.built.map((b) => b.apiKey);
    ok(keys.includes(KEY1) && keys.includes(KEY2), 'each session signs with its own user’s key');
    eq([f.bots.latest(U1).liveTrading, f.bots.latest(U2).liveTrading], [false, false], 'LIVE_TRADING is off by default');
  } },
  { name: 'supervisor: live orders need LIVE_TRADING, the allow-list and a verified key for this environment', async fn() {
    const f = await supervisorFixture({ liveTrading: true, allow: [U1, U3] });
    await f.sup.refresh();
    eq([f.bots.latest(U1).liveTrading, f.bots.latest(U2).liveTrading, f.bots.latest(U3).liveTrading], [true, false, false]);
  } },
  { name: 'supervisor: one user’s failing or hanging session never stops the others', async fn() {
    const bots = fakeBots({ failFor: [U2], hangFor: [U3] });
    const f = await supervisorFixture({ bots, tickTimeoutMs: 20 });
    await f.sup.tick();
    for (let i = 0; i < 3; i++) { f.advance(70000); await f.sup.tick(); }
    ok(bots.latest(U1).ticks >= 4, `healthy user kept ticking (${bots.latest(U1).ticks})`);
    eq(bots.latest(U3).ticks, 1, 'a hung session is never run twice at the same time');
    ok(bots.latest(U2).ticks >= 2, 'a failing session retries after back-off');
    eq(f.pub.counts.tickers, 4, 'public market data is fetched once per round and shared');
  } },
  { name: 'supervisor: revoking a key tears the authenticated session down', async fn() {
    const f = await supervisorFixture({ liveTrading: true, allow: [U1] });
    await f.sup.refresh();
    eq(f.bots.latest(U1).liveTrading, true);
    Object.assign(cred(f.db, U1), { status: 'revoked', sealed: {}, updated_at: '2026-11-28T09:00:00Z' });
    await f.sup.refresh();
    const s = f.sup.sessions().find((x) => x.userId === U1);
    eq([s.authed, s.liveAllowed], [false, false]);
    eq(f.bots.latest(U1).liveTrading, false);
  } },
  { name: 'supervisor: verification failures are explained (IP whitelist, copied box, wrong environment, fingerprint mismatch)', async fn() {
    const [k1] = await vaultKeys();
    const sealedFor = (userId, env) => sealCredentials({ apiKey: KEY2, apiSecret: SECRET2 }, k1.publicKeyPem, { userId, env });
    const deltas = fakeDeltaFactory({ rejectIp: [KEY2] });
    const f = await supervisorFixture({
      deltas,
      credentials: [
        { user_id: U1, env: 'testnet', key_last4: '2222', sealed: await sealedFor(U1, 'testnet'), kid: k1.kid, status: 'pending', updated_at: 'a' },
        { user_id: U2, env: 'testnet', key_last4: '2222', sealed: await sealedFor(U1, 'testnet'), kid: k1.kid, status: 'pending', updated_at: 'b' },
        { user_id: U3, env: 'prod', key_last4: '2222', sealed: await sealedFor(U3, 'prod'), kid: k1.kid, status: 'pending', updated_at: 'c' },
        { user_id: U4, env: 'testnet', key_last4: 'zzzz', sealed: await sealedFor(U4, 'testnet'), kid: k1.kid, status: 'pending', updated_at: 'd' },
      ],
    });
    await f.sup.refresh();
    ok(/whitelist 198\.51\.100\.7/.test(cred(f.db, U1).last_error), cred(f.db, U1).last_error);
    ok(/could not be decrypted/.test(cred(f.db, U2).last_error), 'a box copied from another user is refused');
    ok(/connected to Delta testnet/.test(cred(f.db, U3).last_error), cred(f.db, U3).last_error);
    ok(/does not match its recorded last four/.test(cred(f.db, U4).last_error), 'a box whose contents do not match its fingerprint is refused');
    eq([U1, U2, U3, U4].map((u) => cred(f.db, u).status), ['failed', 'failed', 'failed', 'failed']);
    ok(!JSON.stringify(f.db.tables.trade_events).includes(SECRET2), 'no secret in user-visible events');
    ok(f.sup.sessions().every((s) => !s.authed), 'no session uses an unverified key');
  } },
  { name: 'shared market cache: concurrent sessions share one request; failures are not cached', async fn() {
    let t = 0;
    let calls = 0;
    let fail = true;
    const shared = createSharedMarket({ async tickers() { calls++; if (fail) throw new Error('down'); return { BTC: 1 }; } }, { now: () => t });
    let err = '';
    try { await shared.tickers(); } catch (e) { err = e.message; }
    eq(err, 'down');
    fail = false;
    const [a, b] = await Promise.all([shared.tickers(), shared.tickers()]);
    eq([a, b, calls], [{ BTC: 1 }, { BTC: 1 }, 2]);
    t += 2500;
    await shared.tickers();
    eq(calls, 3, 'refreshed after the TTL');
  } },
  { name: 'supervisor + real bots: paper sessions for several users each write only their own state', async fn() {
    const f = await supervisorFixture({ bots: { make: createBot, made: [], latest() {} } });
    for (let i = 0; i < 3; i++) { f.advance(6000); await f.sup.tick(); }
    const states = f.db.tables.trade_state || [];
    eq(states.map((s) => s.user_id).sort(), [U1, U2, U3]);
    ok(states.every((s) => s.heartbeat_at), 'each user has a heartbeat');
  } },

  // ---------------------------------------------------------------- optional X / AI / Telegram APIs
  { name: 'vault: optional X, AI and Telegram keys round-trip inside the sealed box and stay omitted when blank', async fn() {
    const [k1] = await vaultKeys();
    const opener = await createOpener([k1.privateKeyPem]);
    const XTOK = 'AAAA-optional-x-bearer-token-123456';
    const LTOK = 'AIzaSy-optional-llm-key-987654';
    const TTOK = '123456:ABC-optional-telegram-token';
    const vBlank = validateCredentialInput({ env: 'testnet', api_key: KEY1, api_secret: SECRET1, x_bearer: '   ', llm_api_key: '', telegram_bot_token: '' });
    eq(vBlank, { ok: true, value: { env: 'testnet', apiKey: KEY1, apiSecret: SECRET1 } }, 'blank optional tokens are cleanly omitted');
    const vBad = validateCredentialInput({ env: 'testnet', api_key: KEY1, api_secret: SECRET1, x_bearer: 'bad token with spaces' });
    eq(vBad.ok, false);
    ok(!vBad.error.includes('bad token'), 'validation error never echoes optional token');
    const vFull = validateCredentialInput({ env: 'testnet', api_key: KEY1, api_secret: SECRET1, x_bearer: XTOK, llm_api_key: LTOK, telegram_bot_token: TTOK });
    eq(vFull, { ok: true, value: { env: 'testnet', apiKey: KEY1, apiSecret: SECRET1, xBearer: XTOK, llmApiKey: LTOK, telegramBotToken: TTOK } });
    const box = await sealCredentials(vFull.value, k1.publicKeyPem, { userId: U1, env: 'testnet' });
    eq(await opener.open(box, { userId: U1, env: 'testnet' }), { apiKey: KEY1, apiSecret: SECRET1, xBearer: XTOK, llmApiKey: LTOK, telegramBotToken: TTOK });
  } },
  { name: 'keys API: rejects plaintext optional API tokens and exposes configured worker_ip on ?public_key=1', async fn() {
    const [k1] = await vaultKeys();
    const sb = fakeSupabase();
    const h = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: { ...apiEnv(k1.publicKeyPem), TRADE_WORKER_IP: '203.0.113.42' } });
    const pk = await call(h, { token: 'tok-u1', query: { public_key: '1' } });
    eq(pk.statusCode, 200);
    eq(pk.json.worker_ip, '203.0.113.42');
    const good = await connectBody(k1.publicKeyPem);
    for (const badField of [{ x_bearer: 'AAAA-plain-x' }, { llm_api_key: 'AIza-plain-llm' }, { telegram_bot_token: '123:plain-tg' }]) {
      const r = await call(h, { method: 'POST', token: 'tok-u1', body: { ...good, ...badField } });
      eq(r.statusCode, 400, `plaintext ${Object.keys(badField)[0]} refused`);
    }
    const hBadIp = createTradeKeysHandler({ fetchImpl: sb.fetchImpl, env: { ...apiEnv(k1.publicKeyPem), TRADE_WORKER_IP: 'not an ip; rm -rf' } });
    eq((await call(hBadIp, { token: 'tok-u1', query: { public_key: '1' } })).json.worker_ip, undefined, 'invalid worker IP is ignored');
  } },
  { name: 'supervisor: uses per-user sealed optional X/AI/Telegram keys when provided and falls back cleanly when omitted', async fn() {
    const [k1] = await vaultKeys();
    const opener = await createOpener([k1.privateKeyPem]);
    const db = fakeDb();
    db.tables.trade_settings = [U1, U2].map((user_id) => ({ user_id, mode: 'paper', updated_at: '2026-11-28T00:00:00Z' }));
    db.tables.trade_credentials = [
      { user_id: U1, env: 'testnet', key_last4: KEY1.slice(-4), sealed: await sealCredentials({ apiKey: KEY1, apiSecret: SECRET1, xBearer: 'X-USER-1-TOKEN', llmApiKey: 'LLM-USER-1-KEY', telegramBotToken: 'TG-USER-1-TOKEN' }, k1.publicKeyPem, { userId: U1, env: 'testnet' }), kid: k1.kid, status: 'verified', updated_at: 'a' },
      { user_id: U2, env: 'testnet', key_last4: KEY2.slice(-4), sealed: await sealCredentials({ apiKey: KEY2, apiSecret: SECRET2 }, k1.publicKeyPem, { userId: U2, env: 'testnet' }), kid: k1.kid, status: 'verified', updated_at: 'b' },
    ];
    const madeBots = [];
    const defaultX = { tag: 'default-x', configured: false };
    const defaultLlm = { tag: 'default-llm', configured: false };
    const defaultNotify = { tag: 'default-tg', configured: false };
    const sup = createSupervisor({
      db, opener, deltaEnv: 'testnet', makeDelta: fakeDeltaFactory().make, publicDelta: publicDeltaFake(),
      x: defaultX, llm: defaultLlm, notify: defaultNotify,
      makeX: ({ bearer }) => ({ tag: `x:${bearer}`, configured: !!bearer }),
      makeLlm: ({ apiKey }) => ({ tag: `llm:${apiKey}`, configured: !!apiKey }),
      makeNotify: ({ token }) => ({ tag: `tg:${token}`, configured: !!token }),
      publicIp: '198.51.100.7', log: quiet, now: () => new Date(T0),
      makeBot: (opts) => { madeBots.push(opts); return { async start() {}, async tick() {} }; },
    });
    await sup.refresh();
    const b1 = madeBots.find((b) => b.userId === U1);
    const b2 = madeBots.find((b) => b.userId === U2);
    eq([b1.x.tag, b1.llm.tag, b1.notify.tag, b1.publicIp], ['x:X-USER-1-TOKEN', 'llm:LLM-USER-1-KEY', 'tg:TG-USER-1-TOKEN', '198.51.100.7']);
    eq([b2.x.tag, b2.llm.tag, b2.notify.tag, b2.publicIp], ['default-x', 'default-llm', 'default-tg', '198.51.100.7']);
  } },
  { name: 'bot without X API: runs normally with bot_enabled=true, never marks X as a red error, and executes trades cleanly', async fn() {
    for (const xClient of [null, createX({ bearer: '' })]) {
      const db = fakeDb();
      db.tables.trade_settings = [{
        user_id: U1, bot_enabled: true, mode: 'paper', auto_execute: false, kill_switch: false,
        sources: [{ handle: 'some_trader', enabled: true, auto: false }],
        risk: {}, hedge: { enabled: false }, paper_equity: 10000, paper_start_equity: 10000,
      }];
      let clock = T0;
      const bot = createBot({
        db: createScopedDb(db, U1), delta: publicDeltaFake(), x: xClient, llm: null, notify: null,
        userId: U1, publicIp: '198.51.100.7', log: quiet, now: () => new Date(clock),
      });
      await bot.start();
      db.tables.trade_commands = [
        { id: 'c1', user_id: U1, type: 'place_order', status: 'pending', created_at: new Date(T0).toISOString(), payload: { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58000, take_profits: [61000], leverage: 5 } },
        { id: 'c2', user_id: U1, type: 'test_connections', status: 'pending', created_at: new Date(T0 + 1).toISOString(), payload: {} },
      ];
      for (let i = 0; i < 3; i++) { clock += 6000; await bot.tick(); }
      const st = db.tables.trade_state[0].statuses;
      eq(st.x.ok, null, 'missing X token stays neutral (null), never false');
      ok(/Optional/i.test(st.x.message), st.x.message);
      eq(st.worker_ip, '198.51.100.7', 'worker reports static IP in status');
      eq(db.tables.trade_commands.map((c) => c.status), ['done', 'done'], 'manual order + connection test succeed without X');
      eq(db.tables.trade_commands[1].result.x, 'not configured');
      eq(db.tables.trade_plans.length, 1, 'manual order created a plan without X');
    }
  } },
];

export default { name: 'trade-multiuser', tests };
