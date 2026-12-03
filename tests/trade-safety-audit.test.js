// Independent safety audit of the live trading worker (worker/live.js, worker/bot.js).
// Each test reproduces a failure mode found while verifying PR #1, against a fake Delta exchange
// that behaves like the real one in the ways that matter (reduce-only orders disappear when a
// position goes flat, gateways return 5xx, positions can contain manual contracts, …).
import { eq, ok } from './assert.js';
import { createLive, isAmbiguousError, isNotFoundError, clientOrderId } from '../worker/live.js';
import { createDelta } from '../worker/lib/delta.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { MARKETS } from '../public/trade/js/core/markets.js';

const BTC = MARKETS.BTC.productId;
const quiet = { info() {}, warn() {}, error() {} };
const NOW = Date.parse('2026-11-28T10:00:00Z');
const now = () => new Date(NOW);

function exchange() {
  const calls = [];
  const pos = {};
  const clientOrders = {};
  const ordersById = {};
  let oid = 500;
  const ex = {
    calls, pos, clientOrders, ordersById, fills: [], env: 'testnet', authed: true,
    postError: null, postResult: undefined, delError: null, extraPositionRows: [],
    async post(path, body) {
      calls.push(['POST', path, body]);
      if (path !== '/v2/orders') return { ok: true };
      if (ex.postError) throw ex.postError;
      if (ex.postResult !== undefined) return ex.postResult;
      const id = ++oid;
      if (body.order_type !== 'market_order') return { id, size: body.size, unfilled_size: body.size, average_fill_price: null, state: 'open' };
      const cur = pos[body.product_id] || { size: 0, entry: 60000 };
      pos[body.product_id] = { size: cur.size + (body.side === 'buy' ? 1 : -1) * body.size, entry: cur.entry };
      return { id, size: body.size, unfilled_size: 0, average_fill_price: '60000', state: 'closed' };
    },
    async put(path, body) { calls.push(['PUT', path, body]); return {}; },
    async del(path, body) {
      calls.push(['DELETE', path, body]);
      if (ex.delError) throw ex.delError;
      return {};
    },
    async get(path, q) {
      calls.push(['GET', path, q]);
      if (path.startsWith('/v2/orders/client_order_id/')) return clientOrders[decodeURIComponent(path.split('/').pop())] || null;
      if (/^\/v2\/orders\/\d+$/.test(path)) return ordersById[path.split('/').pop()] || null;
      if (path === '/v2/positions') { const p = pos[q.product_id]; return p && p.size ? { size: p.size, entry_price: String(p.entry) } : { size: 0 }; }
      if (path === '/v2/positions/margined') {
        return [
          ...Object.entries(pos).filter(([, p]) => p.size).map(([, p]) => ({ product_id: BTC, product_symbol: 'BTCUSD', size: p.size, entry_price: String(p.entry), unrealized_pnl: '0' })),
          ...ex.extraPositionRows,
        ];
      }
      if (path === '/v2/orders') return [];
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '800' }];
      if (path === '/v2/fills') return ex.fills.slice();
      return null;
    },
  };
  return ex;
}

const PLAN_ID = '0f6a2c9e-1b2c-4d5e-8f90-123456789abc';
const plan = (over = {}) => ({
  id: PLAN_ID, asset: 'BTC', side: 'long', entry_type: 'market', entry_low: null, entry_high: null,
  size_contracts: 100, remaining: 100, stop_loss: 59000, take_profits: [61000, 62000, 63000], leverage: 5, mode: 'live', status: 'open',
  entry_fill: 60000, tp_index: 0, fills: [], realized_pnl: 0, fees: 0, orders: { entry: 9, tps: [11, 12] },
  opened_at: '2026-11-28T09:00:00Z', created_at: '2026-11-28T08:59:00Z', ...over,
});
const posts = (ex) => ex.calls.filter((c) => c[0] === 'POST' && c[1] === '/v2/orders').map((c) => c[2]);
const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });

const tests = [
  // ---------------------------------------------------------------- liveness: no permanent lock
  { name: 'flat position with already-gone reduce-only targets finalizes instead of locking live trading forever', async fn() {
    const ex = exchange();
    ex.delError = httpError(400, 'Delta DELETE /v2/orders: open_order_not_found', 'open_order_not_found');
    ex.fills.push({ product_id: BTC, side: 'sell', size: '100', price: '59000', commission: '2.95', order_id: 700 }); // the exchange stop's fill
    const live = createLive(ex, { log: quiet, now });
    const res = await live.sync([plan()], DEFAULT_RISK); // must not throw
    eq(res.plans.length, 1);
    eq(res.plans[0].status, 'closed', 'stop/target closed the position on Delta; plan is finalized');
    ok(res.state.equity > 0, 'account snapshot remains valid, so live trading is not locked');
  } },
  { name: 'flat position with an ambiguous target cancellation keeps the plan for retry without locking every other plan', async fn() {
    const ex = exchange();
    ex.delError = httpError(0, 'Delta DELETE /v2/orders timed out after 12000ms', 'ETIMEDOUT');
    const live = createLive(ex, { log: quiet, now });
    const res = await live.sync([plan()], DEFAULT_RISK);
    eq(res.plans[0].status, 'open', 'not finalized while a target order may still be resting');
    ok(Array.isArray(res.plans[0].orders.pending_cancel) && res.plans[0].orders.pending_cancel.length === 2, 'unresolved order ids recorded for retry');
    ok(res.state.equity > 0, 'snapshot still produced (no global lock)');
  } },

  // ---------------------------------------------------------------- manual contracts are never touched
  { name: 'closing a plan never closes manual contracts the user holds on the same product', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 150, entry: 60000 }; // 100 ARTHA + 50 manual
    const live = createLive(ex, { log: quiet, now });
    try { await live.close(plan(), 100, 'manual_close', DEFAULT_RISK, 'arclosecid1'); } catch { /* post-close verification may refuse; size is what matters */ }
    const closeOrder = posts(ex).find((o) => o.reduce_only);
    ok(closeOrder, 'a reduce-only close was sent');
    eq(closeOrder.size, 100, 'close size is limited to the plan’s own contracts');
  } },
  { name: 'reconciliation locks when the exchange position is larger than the ARTHA plan (manual trade on the same market)', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 150, entry: 60000 };
    const live = createLive(ex, { log: quiet, now });
    let locked = '';
    try { await live.sync([plan()], DEFAULT_RISK); } catch (e) { locked = e.message; }
    ok(/larger than|manual/i.test(locked), `expected an attribution lock, got: ${locked || 'no error'}`);
  } },
  { name: 'duplicate exchange position rows for one product lock reconciliation instead of silently overwriting', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 100, entry: 60000 };
    ex.extraPositionRows = [{ product_id: BTC, product_symbol: 'BTCUSD', size: 100, entry_price: '60000', unrealized_pnl: '0' }];
    const live = createLive(ex, { log: quiet, now });
    let locked = '';
    try { await live.sync([plan()], DEFAULT_RISK); } catch (e) { locked = e.message; }
    ok(/duplicate|ambiguous/i.test(locked), `expected a duplicate-row lock, got: ${locked || 'no error'}`);
  } },

  // ---------------------------------------------------------------- ambiguous entry outcomes
  { name: 'HTTP 5xx from the order gateway is treated as an unknown outcome, never as a definite rejection', async fn() {
    const ex = exchange();
    ex.postError = httpError(502, 'Delta POST /v2/orders: 502 <html>Bad Gateway</html>');
    const live = createLive(ex, { log: quiet, now });
    const res = await live.execute(plan({ status: 'approved', orders: {}, entry_fill: null, opened_at: null }), 60000, DEFAULT_RISK);
    eq(res.plan.status, 'placed');
    eq(res.plan.orders.submission_unknown, true, 'reconcile by client order id before doing anything else');
    eq(posts(ex).length, 1, 'no blind retry');
  } },
  { name: 'an empty or non-JSON success response to an entry is treated as an unknown outcome', async fn() {
    const ex = exchange();
    ex.postResult = null;
    const live = createLive(ex, { log: quiet, now });
    const res = await live.execute(plan({ status: 'approved', orders: {}, entry_fill: null, opened_at: null }), 60000, DEFAULT_RISK);
    eq(res.plan.status, 'placed');
    eq(res.plan.orders.submission_unknown, true);
  } },
  { name: 'error classifier: timeouts, resets and 5xx are ambiguous; definite exchange rejections are not', async fn() {
    ok(isAmbiguousError(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })));
    ok(isAmbiguousError(new Error('TypeError: fetch failed')));
    ok(isAmbiguousError(new Error('read ECONNRESET')));
    ok(isAmbiguousError(httpError(503, 'Service Unavailable')));
    ok(!isAmbiguousError(httpError(400, 'Delta POST /v2/orders: insufficient_margin', 'insufficient_margin')));
    ok(!isAmbiguousError(httpError(429, 'Delta POST /v2/orders: 429 rate limited')));
  } },

  // ---------------------------------------------------------------- close-intent recovery
  { name: 'a partially filled ambiguous close is attributed to the close (not a take-profit) and never moves the stop', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 40, entry: 60000 };
    const cid = 'arclosecid1';
    ex.clientOrders[cid] = { id: 801, size: 100, unfilled_size: 40, average_fill_price: '60100', state: 'cancelled' }; // 60 filled, then cancelled
    const live = createLive(ex, { log: quiet, now });
    const p = plan({ orders: { entry: 9, tps: [], close_intent: { client_order_id: cid, percent: 100, requested_at: '2026-11-28T09:59:30Z', reason: 'manual_close' } } });
    const res = await live.sync([p], { ...DEFAULT_RISK, breakeven_after_tp1: true });
    const next = res.plans[0];
    eq(next.remaining, 40);
    eq(next.tp_index, 0, 'a close fill is not a take-profit');
    ok(!ex.calls.some((c) => c[0] === 'PUT'), 'no breakeven stop move');
    eq(next.orders.close_intent, null, 'resolved close order clears the intent so the user can close the rest');
    ok(next.fills.some((f) => f.type === 'manual_close' && f.contracts === 60), 'close fill recorded with its size');
  } },
  { name: 'a close intent with no exchange order is cleared after the grace period so a retry is possible', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 100, entry: 60000 };
    const live = createLive(ex, { log: quiet, now });
    const stale = plan({ orders: { entry: 9, tps: [], close_intent: { client_order_id: 'arclosegone', percent: 100, requested_at: '2026-11-28T09:57:00Z', reason: 'manual_close' } } });
    const res = await live.sync([stale], DEFAULT_RISK);
    eq(res.plans[0].orders.close_intent, null);
    ok(res.events.some((e) => /safe to retry/i.test(e.message)), 'the user is told why the lock was released');
    const fresh = plan({ orders: { entry: 9, tps: [], close_intent: { client_order_id: 'arclosegone', percent: 100, requested_at: '2026-11-28T09:59:50Z', reason: 'manual_close' } } });
    const res2 = await live.sync([fresh], DEFAULT_RISK);
    const kept = res2.plans.find((x) => x.id === PLAN_ID) || fresh;
    ok(kept.orders.close_intent, 'a just-submitted close is never released early');
  } },

  // ---------------------------------------------------------------- entry cancellation with partial fill
  { name: 'cancelling a resting entry that already partly filled keeps the filled contracts tracked as an open position', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 30, entry: 59500 };
    ex.ordersById['9'] = { id: 9, size: 100, unfilled_size: 70, average_fill_price: '59500', state: 'cancelled' }; // 30 filled before the cancel
    const live = createLive(ex, { log: quiet, now });
    const res = await live.apply(plan({ status: 'placed', entry_type: 'zone', entry_low: 59400, entry_high: 59600, entry_fill: null, opened_at: null, orders: { entry: 9, tps: [] } }), { type: 'cancel', reason: 'manual' }, 60000, DEFAULT_RISK);
    eq(res.plan.status, 'open', 'never mark a plan cancelled while it still owns contracts on Delta');
    eq(res.plan.remaining, 30);
  } },

  // ---------------------------------------------------------------- idempotency keys
  { name: 'client order ids are unique per intent: new take-profit and hedge cycles never reuse an old id', async fn() {
    const a = clientOrderId(PLAN_ID, 't1');
    const b = clientOrderId(PLAN_ID, 't1', 2);
    ok(a !== b, 'versioned id differs from the original');
    ok(a.length <= 32 && b.length <= 32, 'Delta 32-character limit');
    const ex = exchange();
    ex.pos[BTC] = { size: 100, entry: 60000 };
    const live = createLive(ex, { log: quiet, now });
    const first = await live.apply(plan({ orders: { entry: 9, tps: [] } }), { type: 'set_tps', prices: [61000, 62000, 63000] }, 60000, DEFAULT_RISK);
    const firstIds = posts(ex).map((o) => o.client_order_id);
    await live.apply(first.plan, { type: 'set_tps', prices: [61500, 62500, 63500] }, 60000, DEFAULT_RISK);
    const secondIds = posts(ex).map((o) => o.client_order_id).slice(firstIds.length);
    ok(secondIds.length > 0 && secondIds.every((id) => !firstIds.includes(id)), `replacement targets need fresh ids: ${firstIds} vs ${secondIds}`);
  } },

  // ---------------------------------------------------------------- input validation
  { name: 'stop moves with invalid prices are rejected before anything is sent to Delta', async fn() {
    const ex = exchange();
    const live = createLive(ex, { log: quiet, now });
    for (const bad of [NaN, 0, -5, Infinity]) {
      let threw = false;
      try { await live.moveStop(plan(), bad); } catch { threw = true; }
      ok(threw, `rejects ${bad}`);
    }
    eq(ex.calls.filter((c) => c[0] === 'PUT' || c[0] === 'POST').length, 0, 'nothing sent');
  } },

  // ---------------------------------------------------------------- error classification
  { name: 'transport failures (DNS, timeouts, 5xx) are never mistaken for "order not found"', async fn() {
    ok(!isNotFoundError(Object.assign(new Error('Delta GET /v2/orders/client_order_id/x: network error (fetch failed: ENOTFOUND)'), { status: 0, code: 'ENOTFOUND' })));
    ok(!isNotFoundError(Object.assign(new Error('Delta GET /v2/orders/client_order_id/x timed out'), { code: 'ETIMEDOUT' })));
    ok(!isNotFoundError(httpError(503, 'Delta GET /v2/orders/client_order_id/x: 503 not found upstream')));
    ok(!isNotFoundError(Object.assign(new Error('Delta GET /v2/orders/client_order_id/x: getaddrinfo: host not found'), { status: 0 })), 'status 0 means Delta never answered');
    ok(!isNotFoundError(httpError(404, 'Delta GET /v2/orders/client_order_id/x: 404 <html>Not Found</html>')), 'a bare 404 (CDN, proxy, wrong path) proves nothing about an order');
    ok(isNotFoundError(httpError(404, 'Delta GET /v2/orders/client_order_id/x: order_not_found', 'order_not_found')));
    ok(isNotFoundError(httpError(400, 'Delta DELETE /v2/orders: open_order_not_found', 'open_order_not_found')));
  } },
  { name: 'Delta client: gateway errors and empty write bodies are ambiguous, rejections are definite, pagination keeps the cursor', async fn() {
    const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, async text() { return typeof body === 'string' ? body : JSON.stringify(body); } });
    const catchErr = async (fn) => { try { await fn(); } catch (e) { return e; } throw new Error('expected a rejection'); };
    let next;
    const delta = createDelta({ apiKey: 'k', apiSecret: 's', fetchImpl: async () => next });
    next = resp(502, '<html>Bad Gateway</html>');
    let e = await catchErr(() => delta.post('/v2/orders', { size: 1 }));
    eq([e.status, e.ambiguous, isAmbiguousError(e)], [502, true, true]);
    next = resp(200, '');
    e = await catchErr(() => delta.post('/v2/orders', { size: 1 }));
    eq([e.ambiguous, isAmbiguousError(e)], [true, true]);
    next = resp(400, { success: false, error: { code: 'insufficient_margin' } });
    e = await catchErr(() => delta.post('/v2/orders', { size: 1 }));
    eq([e.status, e.code, isAmbiguousError(e)], [400, 'insufficient_margin', false]);
    next = resp(200, { success: true, result: [{ id: 1 }], meta: { after: 'cursor-2' } });
    const page = await delta.getPage('/v2/fills', {});
    eq([page.result.length, page.meta.after], [1, 'cursor-2']);
    const offline = createDelta({ apiKey: 'k', apiSecret: 's', fetchImpl: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); } });
    e = await catchErr(() => offline.post('/v2/orders', {}));
    eq([e.status, e.ambiguous, e.code], [0, true, 'ECONNRESET']);
    e = await catchErr(() => offline.get('/v2/orders/client_order_id/x'));
    eq(isNotFoundError(e), false, 'an unreachable exchange is not proof that an order is missing');
  } },

  // ---------------------------------------------------------------- entry reconciliation
  { name: 'an entry Delta never received is released after the grace period only when the market is flat with no orders', async fn() {
    const p = plan({ status: 'placed', entry_fill: null, opened_at: null, orders: { entry_client_id: 'arentrygone', submission_unknown: true, entry_submitted_at: '2026-11-28T09:57:00Z' } });
    const ex = exchange();
    const res = await createLive(ex, { log: quiet, now }).sync([p], DEFAULT_RISK);
    eq([res.plans[0].status, res.plans[0].close_reason], ['cancelled', 'entry_not_received']);
    ok(res.events.some((e) => /safe to place the trade again/.test(e.message)));
    const ex2 = exchange();
    ex2.pos[BTC] = { size: 100, entry: 60000 };
    const res2 = await createLive(ex2, { log: quiet, now }).sync([p], DEFAULT_RISK);
    eq(res2.plans.length, 0, 'a position on the market is never discarded — nor adopted before ARTHA\'s entry is identified');
    ok(res2.events.some((e) => /not identified yet/.test(e.message)), JSON.stringify(res2.events));
    // Once Delta's record of the entry is found, exactly what it filled is adopted.
    ex2.clientOrders.arentrygone = { id: 77, size: 100, unfilled_size: 0, state: 'closed', average_fill_price: '60000' };
    ex2.ordersById['77'] = ex2.clientOrders.arentrygone;
    const res2b = await createLive(ex2, { log: quiet, now }).sync([p], DEFAULT_RISK);
    eq([res2b.plans[0].status, res2b.plans[0].remaining], ['open', 100]);
    const young = plan({ ...p, orders: { ...p.orders, entry_submitted_at: '2026-11-28T09:59:30Z' } });
    const res3 = await createLive(exchange(), { log: quiet, now }).sync([young], DEFAULT_RISK);
    eq(res3.plans.length, 0, 'inside the grace period nothing changes');
  } },
  { name: 'cancelling an entry whose outcome is still unknown waits for reconciliation instead of declaring it cancelled', async fn() {
    const ex = exchange();
    let msg = '';
    try {
      await createLive(ex, { log: quiet, now }).apply(plan({ status: 'placed', orders: { entry_client_id: 'arpending', submission_unknown: true, entry_submitted_at: '2026-11-28T09:59:30Z' } }), { type: 'cancel' }, 60000, DEFAULT_RISK);
    } catch (e) { msg = e.message; }
    ok(/still being reconciled/.test(msg), msg || 'no error');
    eq(ex.calls.filter((c) => c[0] === 'DELETE').length, 0);
  } },
  { name: 'an entry that keeps filling after the plan opened is tracked; growth beyond the plan locks', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 60, entry: 60000 };
    ex.ordersById['9'] = { id: 9, size: 100, unfilled_size: 40, state: 'open', average_fill_price: '60000' }; // the entry has filled 60
    const live = createLive(ex, { log: quiet, now });
    const growing = plan({ entry_type: 'limit', remaining: 30, fills: [{ type: 'entry', price: 60000, contracts: 30, at: '2026-11-28T09:00:00Z' }] });
    const res = await live.sync([growing], DEFAULT_RISK);
    eq([res.plans[0].remaining, res.plans[0].tp_index], [60, 0], 'growth is not a target fill');
    ex.pos[BTC] = { size: 130, entry: 60000 };
    let locked = '';
    try { await live.sync([res.plans[0]], DEFAULT_RISK); } catch (e) { locked = e.message; }
    ok(/larger than/.test(locked), locked || 'no lock');
    // Within the plan's size but beyond what the entry order filled: someone else's contracts → lock.
    ex.pos[BTC] = { size: 80, entry: 60000 };
    locked = '';
    try { await live.sync([res.plans[0]], DEFAULT_RISK); } catch (e) { locked = e.message; }
    ok(/larger than ARTHA's entry has filled net of exits \(60\)/.test(locked), locked || 'no lock');
  } },

  // ---------------------------------------------------------------- targets, cancels, closes
  { name: 'a target fill books a dated, estimated take-profit fill so daily P&L sees it the same day', async fn() {
    const ex = exchange();
    ex.pos[BTC] = { size: 50, entry: 60000 };
    ex.ordersById['11'] = { id: 11, size: 50, unfilled_size: 0, average_fill_price: '61000', state: 'closed' }; // TP1 filled
    ex.ordersById['12'] = { id: 12, size: 30, unfilled_size: 30, average_fill_price: null, state: 'open' };
    const res = await createLive(ex, { log: quiet, now }).sync([plan()], { ...DEFAULT_RISK, breakeven_after_tp1: false });
    const f = res.plans[0].fills.find((x) => x.type === 'take_profit');
    eq([f.contracts, f.price, f.at], [50, 61000, new Date(NOW).toISOString()]);
    eq(f.pnl, 49.39, '(61000-60000)×50×0.001 minus maker fee');
    eq(res.plans[0].realized_pnl, 49.39);
  } },
  { name: 'unconfirmed target cancellations are retried on the next sync, then the plan finalizes', async fn() {
    const ex = exchange();
    ex.delError = httpError(0, 'Delta DELETE /v2/orders timed out', 'ETIMEDOUT');
    ex.fills.push({ product_id: BTC, side: 'sell', size: '100', price: '59000', commission: '2.95', order_id: 700 });
    const live = createLive(ex, { log: quiet, now });
    const first = await live.sync([plan()], DEFAULT_RISK);
    eq(first.plans[0].status, 'open');
    ex.delError = null;
    const second = await live.sync([first.plans[0]], DEFAULT_RISK);
    eq(second.plans[0].status, 'closed');
    eq(second.plans[0].orders.pending_cancel, []);
  } },
  { name: 'closing with no position left clears the close intent and keeps unconfirmed cancels for retry', async fn() {
    const ex = exchange();
    ex.delError = httpError(0, 'Delta DELETE /v2/orders timed out', 'ETIMEDOUT');
    const res = await createLive(ex, { log: quiet, now }).close(plan({ orders: { entry: 9, tps: [11], close_intent: { client_order_id: 'arc1', requested_at: '2026-11-28T09:59:59Z' } } }), 100, 'kill_switch', DEFAULT_RISK, 'arc1');
    eq(res.plan.orders.close_intent, null);
    eq(res.plan.orders.pending_cancel, [11]);
    eq(posts(ex).length, 0, 'nothing to close, nothing sent');
  } },
  { name: 'close intents: a working order holds, an unfilled cancellation releases, a failed lookup holds', async fn() {
    const withIntent = (id) => plan({ orders: { entry: 9, tps: [], close_intent: { client_order_id: id, percent: 100, requested_at: '2026-11-28T09:50:00Z', reason: 'manual_close' } } });
    const ex = exchange();
    ex.pos[BTC] = { size: 100, entry: 60000 };
    ex.clientOrders.arcw = { id: 1, size: 100, unfilled_size: 100, state: 'open', average_fill_price: null };
    ex.clientOrders.arcu = { id: 2, size: 100, unfilled_size: 100, state: 'cancelled', average_fill_price: null };
    let res = await createLive(ex, { log: quiet, now }).sync([withIntent('arcw')], DEFAULT_RISK);
    eq(res.plans.length, 0, 'still working: nothing changes');
    res = await createLive(ex, { log: quiet, now }).sync([withIntent('arcu')], DEFAULT_RISK);
    eq(res.plans[0].orders.close_intent, null);
    ok(res.events.some((e) => /without executing/.test(e.message)));
    const bad = exchange();
    bad.pos[BTC] = { size: 100, entry: 60000 };
    const get = bad.get;
    bad.get = async (path, q) => {
      if (path.startsWith('/v2/orders/client_order_id/')) throw httpError(503, 'Delta GET /v2/orders/client_order_id: 503');
      return get(path, q);
    };
    res = await createLive(bad, { log: quiet, now }).sync([withIntent('arcz')], DEFAULT_RISK);
    eq(res.plans.length, 0, 'a failed lookup keeps the intent');
    ok(res.events.some((e) => /could not be looked up/.test(e.message)));
  } },
  { name: 'realized P&L reads every page of fills', async fn() {
    const ex = exchange();
    const pages = {
      '': { result: [{ product_id: BTC, side: 'sell', size: '50', price: '61000', commission: '1' }], meta: { after: 'p2' } },
      p2: { result: [{ product_id: BTC, side: 'sell', size: '50', price: '62000', commission: '1' }], meta: {} },
    };
    ex.getPage = async (_path, q) => pages[q.after || ''];
    const rz = await createLive(ex, { log: quiet, now }).realizedFromFills(plan());
    eq(rz.closed, 100);
    eq(rz.pnl, 148, '(1000×50 + 2000×50)×0.001 − 2 commission');
  } },
];

export default { name: 'trade-safety-audit', tests };
