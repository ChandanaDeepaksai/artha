// Tests for live execution (worker/live.js) against a fake Delta Exchange that records every request.
import { eq, ok, near } from './assert.js';
import { createLive } from '../worker/live.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { MARKETS } from '../public/trade/js/core/markets.js';

const BTC = MARKETS.BTC.productId;
const quiet = { info() {}, warn() {}, error() {} };
const now = () => new Date('2026-11-28T10:00:00Z');

function fakeExchange(price = 60000) {
  const calls = [];
  const pos = {};
  const fills = [];
  const clientOrders = {};
  const ordersById = {};
  let oid = 0;
  const symOf = (id) => Object.values(MARKETS).find((m) => String(m.productId) === String(id)).symbol;
  const ex = {
    calls, pos, fills, clientOrders, ordersById, price, failPut: false, failLeverage: false, failOrderTimeout: false, failGetPath: null, env: 'testnet', authed: true,
    async post(path, body) {
      calls.push(['POST', path, body]);
      if (path.includes('/orders/leverage') && ex.failLeverage) throw new Error('simulated leverage failure');
      if (path === '/v2/orders' && ex.failOrderTimeout) { const e = new Error('exchange may have accepted the request'); e.code = 'ETIMEDOUT'; throw e; }
      if (path !== '/v2/orders') return { ok: true };
      const id = ++oid;
      // Limit orders rest; stop orders wait for their trigger (state "pending").
      if (body.order_type !== 'market_order' || body.stop_order_type) { ordersById[id] = { id, size: body.size, unfilled_size: body.size, average_fill_price: null, state: body.stop_order_type ? 'pending' : 'open' }; return { ...ordersById[id] }; }
      const p = ex.price;
      const cur = pos[body.product_id] || { size: 0, entry: 0 };
      const size = cur.size + (body.side === 'buy' ? 1 : -1) * body.size;
      pos[body.product_id] = { size, entry: cur.size === 0 ? p : cur.entry };
      fills.push({ product_id: body.product_id, side: body.side, size: String(body.size), price: String(p), commission: String(p * body.size * MARKETS.BTC.contractValue * 0.0005) });
      ordersById[id] = { id, size: body.size, unfilled_size: 0, average_fill_price: String(p), state: 'closed' };
      return { ...ordersById[id] };
    },
    async put(path, body) { calls.push(['PUT', path, body]); if (ex.failPut) throw new Error('bracket order not found'); return {}; },
    async del(path, body) { calls.push(['DELETE', path, body]); return {}; },
    async get(path, q) {
      calls.push(['GET', path, q]);
      if (ex.failGetPath === path) throw new Error(`simulated ${path} failure`);
      if (path.startsWith('/v2/orders/client_order_id/')) return clientOrders[decodeURIComponent(path.split('/').pop())] || null;
      if (/^\/v2\/orders\/\d+$/.test(path)) { const id = path.split('/').pop(); return ordersById[id] || Object.values(clientOrders).find((o) => String(o.id) === id) || null; }
      if (path === '/v2/positions') { const p = pos[q.product_id]; return p && p.size ? { size: p.size, entry_price: String(p.entry) } : { size: 0 }; }
      if (path === '/v2/positions/margined') return Object.entries(pos).filter(([, p]) => p.size).map(([id, p]) => ({ product_symbol: symOf(id), size: p.size, entry_price: String(p.entry), unrealized_pnl: '12.5' }));
      if (path === '/v2/orders') return [];
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '800' }];
      if (path === '/v2/fills') return fills.slice();
      return null;
    },
  };
  return ex;
}

const plan = (over = {}) => ({
  id: '0f6a2c9e-1b2c-4d5e-8f90-123456789abc', asset: 'BTC', side: 'long', entry_type: 'market', entry_low: null, entry_high: null,
  size_contracts: 100, remaining: 100, stop_loss: 59000, take_profits: [61000, 62000, 63000], leverage: 5, mode: 'live', status: 'approved',
  tp_index: 0, fills: [], realized_pnl: 0, fees: 0, orders: {}, created_at: '2026-11-28T09:59:00Z', ...over,
});
const orders = (ex) => ex.calls.filter((c) => c[0] === 'POST' && c[1] === '/v2/orders').map((c) => c[2]);

const tests = [
  { name: 'market entry carries the exchange-side bracket; partial targets are reduce-only', async fn() {
    const ex = fakeExchange();
    const live = createLive(ex, { log: quiet, now });
    const r = await live.execute(plan(), 60000, DEFAULT_RISK);
    ok(ex.calls.some((c) => c[1] === `/v2/products/${BTC}/orders/leverage` && c[2].leverage === '5'), 'leverage set first');
    const [entry, tp1, tp2] = orders(ex);
    eq([entry.order_type, entry.side, entry.size, entry.product_id], ['market_order', 'buy', 100, BTC]);
    eq([entry.bracket_stop_loss_price, entry.bracket_take_profit_price, entry.bracket_stop_trigger_method], ['59000', '63000', 'mark_price']);
    ok(entry.client_order_id.length <= 32, 'client_order_id within 32 chars');
    eq([tp1.size, tp1.limit_price, tp1.side, tp1.reduce_only], [50, '61000', 'sell', true]);
    eq([tp2.size, tp2.limit_price, tp2.reduce_only], [30, '62000', true]);
    eq(orders(ex).length, 3, 'final target lives in the bracket, not a separate order');
    eq(r.plan.status, 'open');
    eq(r.plan.entry_fill, 60000);
    eq(r.plan.orders.tps.length, 2);
  } },
  { name: 'entry is blocked when Delta does not confirm requested leverage', async fn() {
    const ex = fakeExchange();
    ex.failLeverage = true;
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.execute(plan(), 60000, DEFAULT_RISK); }
    catch (e) { failed = /leverage failure/.test(e.message); }
    ok(failed, 'leverage failure must abort the entry');
    eq(orders(ex).length, 0, 'no order sent after leverage setup failed');
  } },
  { name: 'ambiguous entry timeout stays active for reconciliation and is never blindly retried', async fn() {
    const ex = fakeExchange();
    ex.failOrderTimeout = true;
    const live = createLive(ex, { log: quiet, now });
    const r = await live.execute(plan(), 60000, DEFAULT_RISK);
    eq(r.plan.status, 'placed');
    eq(r.plan.orders.submission_unknown, true);
    ok(r.plan.orders.entry_client_id, 'deterministic client order id retained');
    ok(/outcome is unknown/.test(r.plan.notes), 'plan explains reconciliation requirement');
    eq(orders(ex).length, 1, 'the original timed-out POST is recorded once');
    const sync = await live.sync([r.plan], DEFAULT_RISK);
    eq(sync.plans.length, 0, 'absence from one snapshot does not mark an unknown submission closed');
    eq(orders(ex).length, 1, 'reconciliation does not retry the ambiguous submission');
  } },
  { name: 'ambiguous entry timeout is resolved by stable client order id without resubmitting', async fn() {
    const ex = fakeExchange();
    ex.failOrderTimeout = true;
    const live = createLive(ex, { log: quiet, now });
    const submitted = await live.execute(plan(), 60000, DEFAULT_RISK);
    const clientId = submitted.plan.orders.entry_client_id;
    ex.clientOrders[clientId] = { id: 77, size: 100, unfilled_size: 0, average_fill_price: '60000', state: 'closed' };
    ex.pos[BTC] = { size: 100, entry: 60000 };
    const sync = await live.sync([submitted.plan], DEFAULT_RISK);
    eq(sync.plans[0].status, 'open');
    eq(sync.plans[0].orders.submission_unknown, false);
    eq(sync.plans[0].orders.entry, 77);
    eq(orders(ex).filter((o) => !o.reduce_only).length, 1, 'reconciliation never sends a replacement entry');
  } },
  { name: 'limit entry rests; sync opens it when the position appears and places targets', async fn() {
    const ex = fakeExchange();
    const live = createLive(ex, { log: quiet, now });
    const r = await live.execute(plan({ entry_type: 'zone', entry_low: 59400, entry_high: 59600 }), 60000, DEFAULT_RISK);
    eq(r.plan.status, 'placed');
    eq(orders(ex)[0].limit_price, '59500', 'zone middle, rounded to tick');
    eq(orders(ex)[0].time_in_force, 'gtc');
    ex.pos[BTC] = { size: 100, entry: 59500 };
    Object.assign(ex.ordersById[r.plan.orders.entry], { unfilled_size: 0, average_fill_price: '59500', state: 'closed' }); // Delta's record of the fill
    const s = await live.sync([r.plan], DEFAULT_RISK);
    eq(s.plans[0].status, 'open');
    eq(s.plans[0].entry_fill, 59500);
    eq(s.plans[0].orders.tps.length, 2);
    eq(s.state.equity, 1012.5, 'wallet + unrealized');
    eq(s.state.positions[0].symbol, 'BTCUSD');
  } },
  { name: 'reconciliation aborts on failed or malformed Delta snapshots instead of closing positions', async fn() {
    for (const path of ['/v2/positions/margined', '/v2/orders', '/v2/wallet/balances']) {
      const ex = fakeExchange();
      ex.pos[BTC] = { size: 100, entry: 60000 };
      ex.failGetPath = path;
      const live = createLive(ex, { log: quiet, now });
      let failed = false;
      try { await live.sync([plan({ status: 'open', entry_fill: 60000 })], DEFAULT_RISK); }
      catch (e) { failed = /simulated/.test(e.message); }
      ok(failed, `sync must reject failed ${path} snapshot`);
    }
    const ex = fakeExchange();
    ex.get = async (path, q) => path === '/v2/positions/margined' ? null : fakeExchange().get(path, q);
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.sync([plan({ status: 'open', entry_fill: 60000 })], DEFAULT_RISK); }
    catch (e) { failed = /response is invalid/.test(e.message); }
    ok(failed, 'sync must reject malformed positions response');
  } },
  { name: 'a target fill trims the position and moves the stop to breakeven (by editing the stop leg)', async fn() {
    const ex = fakeExchange();
    const baseGet = ex.get;
    // Once the entry filled, its bracket stop is a separate order leg on the position.
    ex.get = async (path, q) => (path === '/v2/orders' ? [{ id: 41, product_id: BTC, product_symbol: 'BTCUSD', side: 'sell', size: 100, unfilled_size: 100, state: 'open', stop_order_type: 'stop_loss_order', stop_price: '59000' }] : baseGet(path, q));
    const live = createLive(ex, { log: quiet, now });
    ex.pos[BTC] = { size: 50, entry: 60000 };
    ex.ordersById[2] = { id: 2, size: 50, unfilled_size: 0, average_fill_price: '61000', state: 'closed' }; // TP1 filled
    ex.ordersById[3] = { id: 3, size: 30, unfilled_size: 30, average_fill_price: null, state: 'open' };
    const s = await live.sync([plan({ status: 'open', entry_fill: 60000, orders: { entry: 1, tps: [2, 3] } })], DEFAULT_RISK);
    const p = s.plans[0];
    eq([p.remaining, p.tp_index, p.stop_loss], [50, 1, 60000]);
    const put = ex.calls.find((c) => c[0] === 'PUT' && c[1] === '/v2/orders');
    eq([put[2].id, put[2].stop_price, put[2].size], [41, '60000', 100]);
    ok(!ex.calls.some((c) => c[1] === '/v2/orders/bracket'), 'the filled entry\'s bracket is not edited (Delta answers open_order_not_found)');
    ok(s.events.some((e) => /breakeven/.test(e.message)), 'logged');
  } },
  { name: 'exchange-side stop books realized P&L from Delta fills (incl. commissions)', async fn() {
    const ex = fakeExchange();
    let t = now().getTime();
    const live = createLive(ex, { log: quiet, now: () => new Date(t) });
    const opened = (await live.execute(plan(), 60000, DEFAULT_RISK)).plan;
    ex.fills.push({ product_id: BTC, side: 'sell', size: '100', price: '59000', commission: '2.95' });
    ex.pos[BTC] = { size: 0, entry: 0 };
    t += 20000; // past the settle window after opening
    const s = await live.sync([opened], DEFAULT_RISK);
    const p = s.plans[0];
    eq(p.status, 'closed');
    eq(p.close_reason, 'exchange_closed');
    near(p.realized_pnl, -105.95, 1e-9);
    eq(p.exit_price, 59000);
    eq(ex.calls.filter((c) => c[0] === 'DELETE').length, 2, 'leftover target orders cancelled');
  } },
  { name: 'manual 50% then full close use reduce-only market orders', async fn() {
    const ex = fakeExchange();
    const live = createLive(ex, { log: quiet, now });
    let p = (await live.execute(plan({ take_profits: [63000] }), 60000, DEFAULT_RISK)).plan;
    ex.price = 61000;
    p = (await live.apply(p, { type: 'close', percent: 50, reason: 'manual_close' }, 61000, DEFAULT_RISK)).plan;
    const half = orders(ex).slice(-1)[0];
    eq([half.side, half.size, half.reduce_only, half.order_type], ['sell', 50, true, 'market_order']);
    eq(p.remaining, 50);
    near(p.realized_pnl, 48.48, 1e-9);
    p = (await live.apply(p, { type: 'close', percent: 100, reason: 'Author closed' }, 61000, DEFAULT_RISK)).plan;
    eq(p.status, 'closed');
    eq(p.close_reason, 'author_closed');
    near(p.realized_pnl, 93.95, 1e-9);
    eq(ex.pos[BTC].size, 0);
  } },
  { name: 'close refuses to finalize when Delta does not confirm a full fill', async fn() {
    const ex = fakeExchange();
    ex.pos[BTC] = { size: 100, entry: 60000 };
    const originalPost = ex.post.bind(ex);
    ex.post = async (path, body) => {
      if (path === '/v2/orders' && body.reduce_only) return { id: 99, unfilled_size: body.size, average_fill_price: null, state: 'open' };
      return originalPost(path, body);
    };
    const live = createLive(ex, { log: quiet, now });
    const p = plan({ status: 'open', entry_fill: 60000, orders: { entry: 1 } });
    let failed = false;
    try { await live.close(p, 100, 'manual_close', DEFAULT_RISK); }
    catch (e) { failed = /not fully confirmed/.test(e.message); }
    ok(failed, 'unfilled close must require reconciliation');
    eq(ex.pos[BTC].size, 100, 'unconfirmed close leaves the existing position unchanged');
  } },
  { name: 'failed live order cancellation does not mark a plan cancelled', async fn() {
    const ex = fakeExchange();
    ex.del = async (path, body) => { ex.calls.push(['DELETE', path, body]); throw new Error('cancel rejected'); };
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.apply(plan({ status: 'placed', orders: { entry: 7, tps: [8] } }), { type: 'cancel', reason: 'manual' }, 60000, DEFAULT_RISK); }
    catch (e) { failed = /Could not confirm cancellation/.test(e.message); }
    ok(failed, 'cancellation failure must be surfaced');
  } },
  { name: 'malformed position response is not treated as a flat account', async fn() {
    const ex = fakeExchange();
    ex.get = async (path, q) => path === '/v2/positions' ? null : fakeExchange().get(path, q);
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.close(plan({ status: 'open', entry_fill: 60000 }), 100, 'manual_close', DEFAULT_RISK); }
    catch (e) { failed = /response .* is invalid/.test(e.message); }
    ok(failed, 'malformed position snapshot must abort close');
  } },
  { name: 'a stop move with no stop leg on Delta places a reduce-only stop for the plan\'s own contracts; cancels clean up every order', async fn() {
    const ex = fakeExchange();
    ex.failPut = true;
    const live = createLive(ex, { log: quiet, now });
    const r = await live.apply(plan({ status: 'open', entry_fill: 60000, orders: { entry: 1 } }), { type: 'move_sl', price: 59500.3 }, 60000, DEFAULT_RISK);
    eq(r.plan.stop_loss, 59500.5);
    const post = ex.calls.find((c) => c[0] === 'POST' && c[1] === '/v2/orders' && c[2].stop_order_type === 'stop_loss_order');
    eq([post[2].stop_price, post[2].size, post[2].side, post[2].reduce_only, post[2].stop_trigger_method], ['59500.5', 100, 'sell', true, 'mark_price']);
    ok(!ex.calls.some((c) => c[1] === '/v2/orders/bracket' && c[0] === 'POST'), 'never a position-wide bracket (it would close contracts that are not ARTHA\'s)');
    ex.ordersById[7] = { id: 7, size: 100, unfilled_size: 100, average_fill_price: null, state: 'cancelled' }; // Delta's record after the cancel
    const c = await live.apply(plan({ status: 'placed', orders: { entry: 7, tps: [8, 9] } }), { type: 'cancel', reason: 'Author cancelled' }, 60000, DEFAULT_RISK);
    eq(c.plan.status, 'cancelled');
    eq(ex.calls.filter((x) => x[0] === 'DELETE').map((x) => x[2].id), [7, 8, 9]);
  } },
  { name: 'live plan reconciliation locks when multiple ARTHA plans claim the same symbol', async fn() {
    const ex = fakeExchange();
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try {
      await live.sync([
        plan({ status: 'open', entry_fill: 60000 }),
        plan({ id: 'another-plan-id', status: 'open', entry_fill: 60000 }),
      ], DEFAULT_RISK);
    } catch (e) { failed = /position ownership is ambiguous/.test(e.message); }
    ok(failed, 'same-symbol plans cannot silently share one exchange position');
  } },
  { name: 'live plan reconciliation locks when exchange position side conflicts', async fn() {
    const ex = fakeExchange();
    ex.pos[BTC] = { size: -100, entry: 60000 };
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.sync([plan({ status: 'open', entry_fill: 60000 })], DEFAULT_RISK); }
    catch (e) { failed = /position side conflicts/.test(e.message); }
    ok(failed, 'opposite-side position cannot be attributed to the plan');
  } },
  { name: 'live reconciliation rejects missing USD wallet instead of using another asset balance', async fn() {
    const ex = fakeExchange();
    ex.get = async (path, q) => {
      if (path === '/v2/positions/margined') return [];
      if (path === '/v2/orders') return [];
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'BTC', balance: '2', available_balance: '1' }];
      return null;
    };
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.sync([], DEFAULT_RISK); } catch (e) { failed = /USD wallet balance is missing or invalid/.test(e.message); }
    ok(failed, 'non-USD wallet cannot be used as account equity');
  } },
  { name: 'live reconciliation rejects null position sizes instead of interpreting them as flat', async fn() {
    const ex = fakeExchange();
    ex.get = async (path, q) => {
      if (path === '/v2/positions/margined') return [{ product_symbol: 'BTCUSD', size: null }];
      if (path === '/v2/orders') return [];
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '800' }];
      return null;
    };
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.sync([plan({ status: 'open' })], DEFAULT_RISK); } catch (e) { failed = /malformed row/.test(e.message); }
    ok(failed, 'null position size must abort reconciliation');
  } },
  { name: 'direct close rejects a null position size instead of assuming the account is flat', async fn() {
    const ex = fakeExchange();
    ex.get = async (path) => path === '/v2/positions' ? { size: null } : null;
    const live = createLive(ex, { log: quiet, now });
    let failed = false;
    try { await live.close(plan({ status: 'open' }), 100, 'manual_close', DEFAULT_RISK); } catch (e) { failed = /invalid/.test(e.message); }
    ok(failed, 'null position size cannot trigger local close finalization');
    eq(orders(ex).length, 0, 'no close order sent from malformed position data');
  } },
];

export default { name: 'trade-live', tests };
