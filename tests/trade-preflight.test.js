// Read-only preflight (worker/lib/preflight-checks.js): the checks that must pass on Delta testnet and
// prod before live trading, run here against fake exchanges. It must never send a write.
import { eq, ok } from './assert.js';
import { runPreflight, readOnly } from '../worker/lib/preflight-checks.js';
import { MARKETS } from '../public/trade/js/core/markets.js';

function fakeDelta(over = {}) {
  const writes = [];
  const products = Object.values(MARKETS).map((m) => ({ id: m.productId, symbol: m.symbol, contract_value: String(m.contractValue), tick_size: String(m.tick) }));
  const d = {
    writes,
    async publicGet(path) { return path === '/v2/products' ? products : null; },
    async get(path, q) {
      if (over.get) { const r = await over.get(path, q); if (r !== undefined) return r; }
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '900' }];
      if (path === '/v2/positions/margined') return [];
      if (path === '/v2/orders') return [];
      if (path === '/v2/positions') return { size: 0 };
      if (path.startsWith('/v2/orders/client_order_id/')) throw Object.assign(new Error('Delta GET: open_order_not_found'), { status: 404, code: 'open_order_not_found' });
      return null;
    },
    async getPage() { return { result: [], meta: {} }; },
    async clockSkew() { return over.clockSkew ? over.clockSkew() : { skewMs: 120, uncertaintyMs: 40, source: 'request-in-time' }; },
    async post(path) { writes.push(path); return {}; },
    async put(path) { writes.push(path); return {}; },
    async del(path) { writes.push(path); return {}; },
  };
  return d;
}

const tests = [
  { name: 'preflight passes on an exchange that behaves as the safety logic expects', async fn() {
    const d = fakeDelta();
    const r = await runPreflight({ delta: d, ip: '198.51.100.7' });
    ok(r.ok, JSON.stringify(r.checks.filter((c) => c.status === 'fail')));
    ok(r.checks.some((c) => c.name === 'client order id "not found"' && c.status === 'pass'));
    eq(d.writes, [], 'nothing was written');
  } },
  { name: 'preflight fails when there is no USD wallet row or "not found" cannot be recognised', async fn() {
    const d = fakeDelta({
      get: async (path) => {
        if (path === '/v2/wallet/balances') return [{ asset_symbol: 'INR', balance: '90000', available_balance: '90000' }];
        if (path.startsWith('/v2/orders/client_order_id/')) throw Object.assign(new Error('Delta GET: 500 oops'), { status: 500 });
        return undefined;
      },
    });
    const r = await runPreflight({ delta: d, ip: null });
    eq(r.ok, false);
    const byName = Object.fromEntries(r.checks.map((c) => [c.name, c]));
    eq(byName['USD wallet row'].status, 'fail');
    ok(/INR/.test(byName['USD wallet row'].detail));
    eq(byName['client order id "not found"'].status, 'fail');
  } },
  { name: 'preflight explains an IP whitelist failure and stops before other account checks', async fn() {
    const d = fakeDelta({ get: async () => { throw Object.assign(new Error('Delta GET /v2/wallet/balances: ip_not_whitelisted'), { status: 401 }); } });
    const r = await runPreflight({ delta: d, ip: '198.51.100.7' });
    eq(r.ok, false);
    ok(r.checks.some((c) => c.name === 'authenticated access' && /198\.51\.100\.7.*not whitelisted/.test(c.detail)));
    ok(!r.checks.some((c) => c.name === 'open orders'), 'later checks are skipped');
  } },
  { name: 'preflight compares the server clock with Delta before any signed request (NTP drift fails)', async fn() {
    const at = (skewMs, uncertaintyMs = 50) => fakeDelta({ clockSkew: async () => ({ skewMs, uncertaintyMs, source: 'request-in-time' }) });
    const clockCheck = async (d) => (await runPreflight({ delta: d, ip: '198.51.100.7' })).checks.find((c) => c.name === 'server clock');
    eq((await clockCheck(at(150))).status, 'pass');
    eq((await clockCheck(at(-1500))).status, 'warn');
    eq((await clockCheck(fakeDelta({ clockSkew: async () => { throw new Error('offline'); } }))).status, 'warn', 'unmeasurable is a warning, not a pass');
    const bad = await runPreflight({ delta: at(-6200), ip: '198.51.100.7' });
    eq(bad.ok, false);
    ok(/behind Delta.*NTP/.test(bad.checks.find((c) => c.name === 'server clock').detail));
    // A signature Delta rejects for age is explained as a clock problem.
    const d = fakeDelta({ get: async () => { throw Object.assign(new Error('Delta GET /v2/wallet/balances: SignatureExpired'), { status: 401, code: 'SignatureExpired' }); } });
    const r = await runPreflight({ delta: d, ip: '198.51.100.7' });
    ok(r.checks.some((c) => c.name === 'authenticated access' && /clock is probably wrong/.test(c.detail)), JSON.stringify(r.checks));
  } },
  { name: 'preflight reads positions with this environment\'s product id (testnet ids differ from prod)', async fn() {
    const seen = [];
    const d = fakeDelta({ get: async (path, q) => { if (path === '/v2/positions') { seen.push(q); return { size: 0 }; } return undefined; } });
    const base = d.publicGet;
    d.publicGet = async (path, q) => { const rows = await base(path, q); return Array.isArray(rows) ? rows.map((r) => (r.symbol === 'BTCUSD' ? { ...r, id: 84 } : r)) : rows; };
    await runPreflight({ delta: d, ip: '198.51.100.7' });
    eq(seen[0] && seen[0].product_id, 84);
  } },
  { name: 'the preflight client refuses every write before it reaches the exchange', async fn() {
    const d = fakeDelta();
    const ro = readOnly(d);
    for (const m of ['post', 'put', 'del']) {
      let msg = '';
      try { await ro[m]('/v2/orders', {}); } catch (e) { msg = e.message; }
      ok(/read-only/.test(msg), `${m} refused`);
    }
    eq(d.writes, []);
  } },
];

export default { name: 'trade-preflight', tests };
