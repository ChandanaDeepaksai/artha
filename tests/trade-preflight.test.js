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
    async get(path) {
      if (over.get) { const r = await over.get(path); if (r !== undefined) return r; }
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '900' }];
      if (path === '/v2/positions/margined') return [];
      if (path === '/v2/orders') return [];
      if (path === '/v2/positions') return { size: 0 };
      if (path.startsWith('/v2/orders/client_order_id/')) throw Object.assign(new Error('Delta GET: open_order_not_found'), { status: 404, code: 'open_order_not_found' });
      return null;
    },
    async getPage() { return { result: [], meta: {} }; },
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
