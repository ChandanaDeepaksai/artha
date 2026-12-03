// Go-live safety tests: real-money interlocks (prod confirmation phrase, canary caps, stages), the
// single-worker lease, exchange-stop protection (detect → re-place → close if breached), the software
// stop, live-entry liquidity guards (spread, reduce-only mode, order-book depth) and paginated open orders.
import { eq, ok } from './assert.js';
import { harness } from './trade-worker.test.js';
import { liveConfigFromEnv, enforceHardLimits, CANARY_LIMITS, HARD_LIMIT_DEFAULTS, PROD_CONFIRM_PHRASE } from '../worker/limits.js';
import { createLive, isProtectiveStop, POSITION_SETTLE_MS, PNL_PENDING_MAX_MS, FILL_WINDOW_MARGIN_MS } from '../worker/live.js';
import { createLease } from '../worker/lib/lease.js';
import { SOFT_STOP_BUFFER, SOFT_STOP_DELAY_MS } from '../worker/bot.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { MARKETS, roundToTick } from '../public/trade/js/core/markets.js';

const quiet = { info() {}, warn() {}, error() {} };
const T0 = Date.parse('2026-11-28T10:00:00Z');
const BTC = () => MARKETS.BTC.productId;

/** Delta account endpoints for the bot harness (GET by path). */
const account = ({ positions = [], orders = [], balance = '1000' } = {}) => async (path) => {
  if (path === '/v2/positions/margined') return positions;
  if (path === '/v2/orders') return orders;
  if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance, available_balance: balance }];
  if (path === '/v2/positions') return positions[0] ? { size: positions[0].size, entry_price: positions[0].entry_price } : { size: 0 };
  return null;
};
const quotes = (bid, ask, extra = {}) => ({ best_bid: String(bid), best_ask: String(ask), ...extra });
/** Healthy two-sided BTC market around `px`, with an order book deep enough for small orders. */
function market(h, { px = 59100, bid = px - 0.5, ask = px + 0.5, status = 'operational', reduceOnly = false, book = null } = {}) {
  h.delta.tickers = async () => ({
    BTC: { mark_price: String(px), close: String(px), quotes: quotes(bid, ask), product_trading_status: status, oi_reduce_only_mode: reduceOnly },
    ETH: { mark_price: '1650', close: '1650', quotes: quotes(1649.95, 1650.05), product_trading_status: 'operational', oi_reduce_only_mode: false },
  });
  h.delta.publicGet = async (path) => {
    if (path.startsWith('/v2/l2orderbook/')) return book || { buy: [{ price: String(bid), size: 50000 }], sell: [{ price: String(ask), size: 50000 }] };
    return null;
  };
}
const livePlan = (over = {}) => ({
  id: 'live-open-1', user_id: 'u1', author: 'manual', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 10, remaining: 10,
  entry_fill: 59000, stop_loss: 58000, take_profits: [61000], orders: { entry: 1 }, fills: [], created_at: new Date(T0).toISOString(), ...over,
});
/** Minimal Delta account for createLive: real-time vs (possibly lagging) margined positions, history, orders by id. */
function deltaFake({ realtime = 0, margined = realtime, entry = 59000, orders = [], history = [], byId = {}, clientOrders = {}, fills = [], historyError = null, leverage = null } = {}) {
  const calls = [];
  const notFound = () => Object.assign(new Error('Delta GET: order_not_found'), { status: 404, code: 'order_not_found' });
  const f = {
    env: 'testnet', authed: true, calls, state: { realtime, margined, orders, history, byId, clientOrders, fills },
    async get(path, q) {
      calls.push(['GET', path, q]);
      const st = f.state;
      if (path === '/v2/positions') return st.realtime ? { size: st.realtime, entry_price: String(entry) } : { size: 0 };
      if (path === '/v2/positions/margined') return st.margined ? [{ product_symbol: 'BTCUSD', product_id: BTC(), size: st.margined, entry_price: String(entry), unrealized_pnl: '0' }] : [];
      if (path === '/v2/orders') return st.orders;
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '1000' }];
      if (path.startsWith('/v2/orders/client_order_id/')) { const o = st.clientOrders[decodeURIComponent(path.split('/').pop())]; if (o) return o; throw notFound(); }
      const m = /^\/v2\/orders\/(\d+)$/.exec(path);
      if (m) { const o = st.byId[m[1]]; if (o) return o; throw notFound(); }
      if (path === '/v2/fills') return st.fills;
      return null;
    },
    async getPage(path, q) {
      calls.push(['PAGE', path, q]);
      if (path === '/v2/orders/history') { if (historyError) throw historyError; return { result: f.state.history, meta: {} }; }
      if (path === '/v2/fills') return { result: f.state.fills, meta: {} };
      if (path === '/v2/orders') return { result: f.state.orders, meta: {} };
      return { result: [], meta: {} };
    },
    async post(path, body) {
      calls.push(['POST', path, body]);
      if (path.includes('/orders/leverage')) return leverage != null ? { leverage: String(leverage) } : {};
      return path === '/v2/orders' ? { id: 500 + calls.length, unfilled_size: 0, average_fill_price: '59100', state: 'closed' } : {};
    },
    async put(path, body) { calls.push(['PUT', path, body]); return {}; },
    async del(path, body) { calls.push(['DELETE', path, body]); return {}; },
  };
  return f;
}
const slOrder = (over = {}) => ({ id: 901, product_id: BTC(), product_symbol: 'BTCUSD', side: 'sell', size: 10, unfilled_size: 10, state: 'open', stop_order_type: 'stop_loss_order', stop_price: '58000', reduce_only: true, ...over });

const tests = [
  // ---------------------------------------------------------------- real-money interlocks
  { name: 'testnet: LIVE_TRADING=true is enough (test money), with the platform caps', async fn() {
    const c = liveConfigFromEnv({ LIVE_TRADING: 'true' }, 'testnet');
    eq([c.liveTrading, c.stage], [true, 'testnet']);
    eq(c.limits.maxNotionalUsd, HARD_LIMIT_DEFAULTS.maxNotionalUsd);
  } },
  { name: 'prod: LIVE_TRADING=true alone never sends real-money orders — the confirmation phrase is required', async fn() {
    const c = liveConfigFromEnv({ LIVE_TRADING: 'true' }, 'prod');
    eq(c.liveTrading, false);
    ok(c.problems.some((p) => p.includes(PROD_CONFIRM_PHRASE)), c.problems.join('; '));
    eq(liveConfigFromEnv({ LIVE_TRADING: 'true', LIVE_TRADING_CONFIRM: 'yes' }, 'prod').liveTrading, false, 'near-miss phrases do not count');
    eq(liveConfigFromEnv({ LIVE_TRADING: 'false', LIVE_TRADING_CONFIRM: PROD_CONFIRM_PHRASE }, 'prod').liveTrading, false);
  } },
  { name: 'prod starts in the canary stage with tiny caps; CANARY_MAX_* can only lower them; LIVE_STAGE=full uses the hard caps', async fn() {
    const env = { LIVE_TRADING: 'true', LIVE_TRADING_CONFIRM: PROD_CONFIRM_PHRASE };
    const c = liveConfigFromEnv(env, 'prod');
    eq([c.liveTrading, c.stage], [true, 'canary']);
    eq(c.limits, { ...CANARY_LIMITS });
    eq(liveConfigFromEnv({ ...env, CANARY_MAX_NOTIONAL_USD: '40' }, 'prod').limits.maxNotionalUsd, 40);
    eq(liveConfigFromEnv({ ...env, CANARY_MAX_NOTIONAL_USD: '5000', CANARY_MAX_LEVERAGE: '50' }, 'prod').limits.maxNotionalUsd, CANARY_LIMITS.maxNotionalUsd, 'cannot raise the canary');
    eq(liveConfigFromEnv({ ...env, HARD_MAX_NOTIONAL_USD: '60' }, 'prod').limits.maxNotionalUsd, 60, 'never above the hard cap');
    const full = liveConfigFromEnv({ ...env, LIVE_STAGE: 'full' }, 'prod');
    eq([full.stage, full.limits.maxNotionalUsd, full.limits.maxPositions], ['full', HARD_LIMIT_DEFAULTS.maxNotionalUsd, HARD_LIMIT_DEFAULTS.maxPositions]);
    const odd = liveConfigFromEnv({ ...env, LIVE_STAGE: 'yolo' }, 'prod');
    eq(odd.stage, 'canary', 'an unknown stage falls back to canary');
  } },
  { name: 'canary caps clamp whatever the app stored (risk, leverage, notional, positions, daily loss)', async fn() {
    const { risk } = enforceHardLimits({ ...DEFAULT_RISK, risk_pct: 2, max_leverage: 20, default_leverage: 10, max_notional_usd: 10000, max_positions: 5, max_daily_loss_pct: 10 }, CANARY_LIMITS, 'live');
    eq([risk.risk_pct, risk.max_leverage, risk.default_leverage, risk.max_notional_usd, risk.max_positions, risk.max_daily_loss_pct], [0.5, 3, 3, 100, 1, 3]);
  } },

  { name: 'no live options hedge is bought during the real-money canary stage', async fn() {
    const { createBot } = await import('../worker/bot.js');
    const { fakeDb } = await import('./trade-worker.test.js');
    const { syntheticChain } = await import('../public/trade/js/core/hedge.js');
    const db = fakeDb();
    db.tables.trade_settings = [{ user_id: 'u1', mode: 'live', bot_enabled: false, kill_switch: false, sources: [], risk: {}, hedge: { enabled: true, budget_pct: 1, strike: 'stop' }, paper_equity: 1000 }];
    const posts = [];
    const delta = {
      env: 'prod', authed: true,
      async tickers() { return { BTC: { mark_price: '59100', close: '59100', quotes: quotes(59099.5, 59100.5) } }; },
      async optionChain() { return syntheticChain('BTC', 59100, T0); },
      async refreshProducts() { return MARKETS; },
      async get() { return null; },
      async post(path, body) { posts.push([path, body]); return {}; },
    };
    const bot = createBot({ db, delta, x: null, llm: null, notify: null, userId: 'u1', liveTrading: true, log: quiet, now: () => new Date(T0), stage: 'canary', limits: CANARY_LIMITS });
    await bot.start();
    const plan = { id: 'canary-hedge-1', user_id: 'u1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    const out = await bot.attachHedge(plan);
    eq(out.hedge, undefined, 'no hedge attached');
    eq(posts.length, 0, 'nothing sent to Delta');
    ok((db.tables.trade_events || []).some((e) => /off during the real-money canary/.test(e.message)));
  } },

  // ---------------------------------------------------------------- single-worker lease
  { name: 'lease: held while the database grants it; lost when another worker takes over; errors mean no trading', async fn() {
    let answer = true;
    const calls = [];
    const db = { async rpc(fn, args) { calls.push([fn, args]); if (answer instanceof Error) throw answer; return answer; } };
    const errors = [];
    const lease = createLease({ db, holder: 'host:1:abcd', host: 'host', log: { info() {}, warn() {}, error: (m) => errors.push(m) } });
    eq(await lease.renew(), true);
    eq(calls[0][0], 'claim_trade_worker_lease');
    eq(calls[0][1].p_holder, 'host:1:abcd');
    answer = false;
    eq(await lease.renew(), false, 'someone else holds it now');
    ok(errors.some((m) => /LOST the trading lease/.test(m)), errors.join('|'));
    answer = new Error('relation "trade_worker_lease" does not exist');
    eq(await lease.renew(), false, 'a database error is never treated as holding the lease');
    ok(/does not exist/.test(lease.lastError));
    answer = true;
    await lease.renew();
    await lease.release();
    eq(calls[calls.length - 1][0], 'release_trade_worker_lease');
  } },

  // ---------------------------------------------------------------- protective stop detection
  { name: 'isProtectiveStop: bracket stop-loss on the closing side counts; targets, wrong side and dead orders do not', async fn() {
    ok(isProtectiveStop(slOrder(), 'long'));
    ok(isProtectiveStop(slOrder({ side: 'buy' }), 'short'));
    ok(!isProtectiveStop(slOrder({ side: 'buy' }), 'long'), 'a buy stop does not protect a long');
    ok(!isProtectiveStop(slOrder({ stop_order_type: 'take_profit_order' }), 'long'));
    ok(!isProtectiveStop(slOrder({ state: 'cancelled' }), 'long'));
    ok(isProtectiveStop({ side: 'sell', state: 'open', stop_price: '58000', reduce_only: true, order_type: 'market_order' }, 'long'), 'plain reduce-only stop');
    ok(!isProtectiveStop({ side: 'sell', state: 'open', order_type: 'limit_order', limit_price: '61000', reduce_only: true }, 'long'), 'a reduce-only limit (target) is not a stop');
  } },
  { name: 'live.sync reports whether every open ARTHA position has a stop-loss resting on Delta', async fn() {
    const pos = [{ product_symbol: 'BTCUSD', product_id: BTC(), size: 10, entry_price: '59000', unrealized_pnl: '0' }];
    const mk = (orders) => ({
      env: 'testnet', authed: true,
      async get(path) { return account({ positions: pos, orders })(path); },
      async post() { throw new Error('unexpected'); },
    });
    const a = await createLive(mk([slOrder()]), { log: quiet }).sync([livePlan()], DEFAULT_RISK);
    eq(a.protection, [{ planId: 'live-open-1', asset: 'BTC', symbol: 'BTCUSD', side: 'long', protected: true, stops: 1, contracts: 10, stop: 58000 }]);
    const b = await createLive(mk([]), { log: quiet }).sync([livePlan()], DEFAULT_RISK);
    eq(b.protection[0].protected, false);
  } },
  { name: 'live.protect puts back a reduce-only stop for the plan\'s own contracts (rounded to tick); refuses when the price is already through it', async fn() {
    const posts = [];
    const delta = { env: 'testnet', authed: true, async post(path, body) { posts.push([path, body]); return {}; } };
    const live = createLive(delta, { log: quiet });
    const r = await live.protect(livePlan({ stop_loss: 58000.3 }), 59100);
    eq(r, { breached: false, placed: true });
    eq(posts[0][0], '/v2/orders');
    const sent = posts[0][1];
    eq([sent.order_type, sent.stop_order_type, sent.stop_price, sent.stop_trigger_method, sent.reduce_only, sent.size, sent.side], ['market_order', 'stop_loss_order', '58000.5', 'mark_price', true, 10, 'sell']);
    ok(sent.client_order_id && sent.client_order_id.length <= 32, sent.client_order_id);
    const b = await live.protect(livePlan(), 57900);
    eq(b.breached, true);
    eq(posts.length, 1, 'nothing sent when the market is through the stop');
  } },
  { name: 'open orders are read across every page; more than 10 pages fails closed', async fn() {
    const pos = [{ product_symbol: 'BTCUSD', product_id: BTC(), size: 10, entry_price: '59000', unrealized_pnl: '0' }];
    let pages = 2;
    const delta = {
      env: 'testnet', authed: true,
      async get(path) { return account({ positions: pos })(path); },
      async getPage(path, q) {
        ok(path === '/v2/orders', path);
        ok(String(q.product_ids).split(',').includes(String(BTC())), 'filtered to ARTHA markets');
        const n = q.after ? Number(q.after) : 0;
        return { result: n === pages - 1 ? [slOrder()] : [{ id: 100 + n, product_symbol: 'ETHUSD', side: 'buy', state: 'open' }], meta: { after: n + 1 < pages ? String(n + 1) : null } };
      },
    };
    const r = await createLive(delta, { log: quiet }).sync([livePlan()], DEFAULT_RISK);
    eq(r.protection[0].protected, true, 'the stop on page 2 was found');
    pages = 50;
    let failed = '';
    try { await createLive(delta, { log: quiet }).sync([livePlan()], DEFAULT_RISK); } catch (e) { failed = e.message; }
    ok(/more than 10 pages of open orders/.test(failed), failed);
  } },

  // ---------------------------------------------------------------- bot: protection, software stop
  { name: 'an open live position without an exchange stop gets one re-placed, the user is told, and entries pause', async fn() {
    const posts = [];
    let orders = [];
    const pos = [{ product_symbol: 'BTCUSD', product_id: BTC(), size: 10, entry_price: '59000', unrealized_pnl: '0' }];
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true,
      getOrder: async (path) => account({ positions: pos, orders })(path),
      postOrder: async (path, body) => { posts.push([path, body]); return {}; },
    });
    market(h);
    h.db.tables.trade_plans = [livePlan()];
    await h.bot.start();
    await h.tick();
    ok(posts.some(([p, b]) => p === '/v2/orders' && b.stop_order_type === 'stop_loss_order' && b.stop_price === '58000' && b.reduce_only && b.size === 10), JSON.stringify(posts));
    ok(h.events().some((m) => /had no stop-loss on Delta — a stop at 58000 was placed again/.test(m)), h.events().join('\n'));
    eq(h.db.tables.trade_state[0].statuses.protection, [{ symbol: 'BTCUSD', side: 'long', protected: false }]);
    // New entries wait while a position is unprotected.
    const c = await h.command('place_order', { asset: 'ETH', side: 'long', entry_type: 'market', stop_loss: 1600, take_profits: [1700], leverage: 2 });
    ok(h.plan('ETH') && h.plan('ETH').blockers.some((b) => /have no stop-loss on Delta/.test(b)), JSON.stringify(c && c.result));
    // Delta now shows the stop: protection restored.
    orders = [slOrder()];
    await h.tick();
    ok(h.events().some((m) => /stop-loss is resting on Delta again/.test(m)), 'restored');
  } },
  { name: 'unprotected and already through the stop: ARTHA closes the position (reduce-only market)', async fn() {
    const posts = [];
    let size = 10;
    const pos = () => (size ? [{ product_symbol: 'BTCUSD', product_id: BTC(), size, entry_price: '59000', unrealized_pnl: '-10' }] : []);
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, prices: { BTC: 57900, ETH: 1650, XRP: 0.94, SOL: 70.6 },
      getOrder: async (path) => account({ positions: pos(), orders: [] })(path),
      postOrder: async (path, body) => {
        posts.push([path, body]);
        if (path === '/v2/orders' && body.reduce_only) { size = 0; return { id: 55, unfilled_size: 0, average_fill_price: '57900', state: 'closed' }; }
        return {};
      },
    });
    market(h, { px: 57900 });
    h.db.tables.trade_plans = [livePlan()];
    await h.bot.start();
    await h.tick();
    const close = posts.find(([p, b]) => p === '/v2/orders' && b.reduce_only);
    ok(close, JSON.stringify(posts));
    eq([close[1].side, close[1].order_type, close[1].size], ['sell', 'market_order', 10]);
    ok(!posts.some(([p]) => p === '/v2/orders/bracket'), 'no stop placed below a market that is already through it');
  } },
  { name: 'software stop: price through the stop (beyond the buffer, for longer than the delay) with the position still open → close', async fn() {
    const posts = [];
    let size = 10;
    let px = 59100;
    const pos = () => (size ? [{ product_symbol: 'BTCUSD', product_id: BTC(), size, entry_price: '59000', unrealized_pnl: '0' }] : []);
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true,
      getOrder: async (path) => account({ positions: pos(), orders: [slOrder()] })(path),
      postOrder: async (path, body) => {
        posts.push([path, body]);
        if (path === '/v2/orders' && body.reduce_only) { size = 0; return { id: 56, unfilled_size: 0, average_fill_price: String(px), state: 'closed' }; }
        return {};
      },
    });
    const setPx = (v) => { px = v; market(h, { px: v }); };
    setPx(59100);
    h.db.tables.trade_plans = [livePlan()];
    await h.bot.start();
    await h.tick();
    setPx(58000 * (1 - SOFT_STOP_BUFFER / 2)); // through the stop, but inside the buffer: the exchange stop's job
    await h.tick();
    await h.tick();
    eq(posts.filter(([p, b]) => p === '/v2/orders' && b.reduce_only).length, 0, 'inside the buffer: no software stop');
    setPx(58000 * (1 - SOFT_STOP_BUFFER * 2)); // well through the stop and Delta still shows the position
    await h.tick();
    eq(posts.filter(([p, b]) => p === '/v2/orders' && b.reduce_only).length, 0, 'first sighting only starts the timer');
    await h.tick(SOFT_STOP_DELAY_MS + 1000);
    const closes = posts.filter(([p, b]) => p === '/v2/orders' && b.reduce_only);
    eq(closes.length, 1, JSON.stringify(posts));
    ok(h.events().some((m) => /software stop/.test(m)));
  } },
  { name: 'live positions keep being reconciled and protected after switching the account to paper mode', async fn() {
    const posts = [];
    const pos = [{ product_symbol: 'BTCUSD', product_id: BTC(), size: 10, entry_price: '59000', unrealized_pnl: '0' }];
    const h = harness({
      settings: { mode: 'paper' }, liveTrading: true, deltaAuthed: true,
      getOrder: async (path) => account({ positions: pos, orders: [] })(path),
      postOrder: async (path, body) => { posts.push([path, body]); return {}; },
    });
    market(h);
    h.db.tables.trade_plans = [livePlan()];
    await h.bot.start();
    await h.tick();
    ok(h.bot.state().liveState, 'live snapshot taken although the account is in paper mode');
    ok(posts.some(([p, b]) => p === '/v2/orders' && b.stop_order_type === 'stop_loss_order'), 'missing stop re-placed');
  } },

  // ---------------------------------------------------------------- live entry guards
  ...[
    ['spread too wide', { bid: 58900, ask: 59300 }, /spread is .* bps/],
    ['market in reduce-only mode', { reduceOnly: true }, /reduce-only mode/],
    ['product not operational', { status: 'disrupted' }, /not trading normally/],
    ['thin order book', { book: { buy: [{ price: '59099.5', size: 2 }], sell: [{ price: '59100.5', size: 2 }] } }, /Not enough visible liquidity/],
    ['deep slippage', { book: { buy: [{ price: '59099.5', size: 50000 }], sell: [{ price: '59100.5', size: 1 }, { price: '59400', size: 50000 }] } }, /Estimated slippage/],
  ].map(([label, opts, re]) => ({ name: `live market entry is blocked: ${label}`, async fn() {
    const posts = [];
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(),
      postOrder: async (path, body) => { posts.push([path, body]); return {}; },
    });
    market(h, opts);
    await h.bot.start();
    await h.tick();
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    eq(c.result.status, 'blocked');
    ok(h.plan('BTC').blockers.some((b) => re.test(b)), JSON.stringify(h.plan('BTC').blockers));
    eq(posts.filter(([p]) => p === '/v2/orders').length, 0, 'nothing reached Delta');
  } })),
  { name: 'a healthy, liquid market lets a live market entry through (with its exchange-side stop)', async fn() {
    const posts = [];
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(),
      postOrder: async (path, body) => {
        posts.push([path, body]);
        if (path === '/v2/orders') return { id: 77, unfilled_size: 0, average_fill_price: '59100.5', state: 'closed' };
        return {};
      },
    });
    market(h);
    await h.bot.start();
    await h.tick();
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    ok(c.result && c.result.status !== 'blocked', JSON.stringify(h.plan('BTC').blockers));
    const entry = posts.find(([p]) => p === '/v2/orders');
    ok(entry, JSON.stringify(posts));
    eq(entry[1].bracket_stop_loss_price, '58500');
  } },


  // ---------------------------------------------------------------- Delta API conformance (audit fixes)
  { name: 'real-time positions decide: a fill the lagging margined list has not caught up with is never finalized as closed', async fn() {
    const f = deltaFake({ realtime: 10, margined: 0, orders: [slOrder()] });
    let t = T0;
    const live = createLive(f, { log: quiet, now: () => new Date(t) });
    const plan = livePlan({ opened_at: new Date(T0 - 3000).toISOString() });
    const r = await live.sync([plan], DEFAULT_RISK);
    eq(r.plans.length, 0, 'nothing changed');
    ok(!f.calls.some(([m]) => m === 'DELETE'), 'targets were not cancelled');
    eq([r.protection[0].protected, r.protection[0].contracts], [true, 10], 'protection uses the real-time size');
    // The stop fired on Delta: real-time is flat while margined still shows the old position.
    Object.assign(f.state, { realtime: 0, margined: 10, orders: [], fills: [{ product_id: BTC(), side: 'sell', size: '10', price: '58000', commission: '0.3', order_id: 902 }] });
    t = T0 + 60000;
    const r2 = await live.sync([plan], DEFAULT_RISK);
    eq([r2.plans[0].status, r2.plans[0].close_reason], ['closed', 'exchange_closed']);
    eq(r2.protection.length, 0, 'no false "no stop-loss" alarm for a position that is gone');
  } },
  { name: 'a reduction seen within the settle window after opening is re-checked before ARTHA acts on it', async fn() {
    const f = deltaFake({ realtime: 0, fills: [{ product_id: BTC(), side: 'sell', size: '10', price: '58000', commission: '0.3', order_id: 902 }] });
    let t = T0;
    const live = createLive(f, { log: quiet, now: () => new Date(t) });
    const plan = livePlan({ opened_at: new Date(T0 - 5000).toISOString() });
    eq((await live.sync([plan], DEFAULT_RISK)).plans.length, 0, 'held');
    t = T0 + POSITION_SETTLE_MS;
    eq((await live.sync([plan], DEFAULT_RISK)).plans[0].status, 'closed');
  } },
  { name: 'moving the stop of an open position edits its stop leg (PUT /v2/orders); a resting entry edits its bracket; two stops refuse', async fn() {
    const f = deltaFake({ realtime: 10, orders: [slOrder({ id: 77 })] });
    const r = await createLive(f, { log: quiet }).moveStop(livePlan(), 58600);
    const put = f.calls.find(([m]) => m === 'PUT');
    eq([put[1], put[2].id, put[2].stop_price, put[2].size], ['/v2/orders', 77, '58600', 10]);
    ok(!f.calls.some(([, p]) => p === '/v2/orders/bracket'), 'the filled entry\'s bracket is not touched');
    eq(r.plan.stop_loss, 58600);
    const f2 = deltaFake();
    await createLive(f2, { log: quiet }).moveStop(livePlan({ status: 'placed', orders: { entry: 9 } }), 58700);
    const put2 = f2.calls.find(([m]) => m === 'PUT');
    eq([put2[1], put2[2].id, put2[2].bracket_stop_loss_price], ['/v2/orders/bracket', 9, '58700']);
    const f3 = deltaFake({ realtime: 10, orders: [slOrder({ id: 1 }), slOrder({ id: 2 })] });
    let msg = '';
    try { await createLive(f3, { log: quiet }).moveStop(livePlan(), 58600); } catch (e) { msg = e.message; }
    ok(/will not guess/.test(msg), msg);
    ok(!f3.calls.some(([m]) => m === 'PUT' || m === 'POST'), 'nothing sent');
  } },
  { name: 'take-profits on the wrong side of the entry are never sent to Delta', async fn() {
    const f = deltaFake();
    const plan = livePlan({ status: 'approved', entry_type: 'market', entry_fill: null, take_profits: [58800, 60000, 61000], orders: {}, opened_at: null });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).execute(plan, 59100, DEFAULT_RISK);
    const entry = f.calls.find(([m, p, b]) => m === 'POST' && p === '/v2/orders' && !b.reduce_only)[2];
    eq(entry.bracket_take_profit_price, '61000');
    eq(f.calls.filter(([m, p, b]) => m === 'POST' && p === '/v2/orders' && b.reduce_only).map(([, , b]) => b.limit_price), ['60000'], 'TP1 below the long entry was skipped');
    ok(r.events.some((e) => /wrong side/.test(e.message)), JSON.stringify(r.events));
  } },
  { name: 'a close whose order only shows in Delta\'s order history is reconciled, never reported "safe to retry"', async fn() {
    const intent = { client_order_id: 'arliveopen1c', reason: 'manual_close', requested_at: new Date(T0 - 90000).toISOString() };
    const closed = { id: 321, client_order_id: 'arliveopen1c', product_id: BTC(), size: 10, unfilled_size: 0, average_fill_price: '59200', state: 'closed' };
    const plan = livePlan({ orders: { entry: 1, close_intent: intent } });
    const f = deltaFake({ realtime: 0, history: [closed], fills: [{ product_id: BTC(), side: 'sell', size: '10', price: '59200', commission: '0.3', order_id: 321 }] });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    ok(r.events.some((e) => /close order arliveopen1c reconciled: 10 BTCUSD contract\(s\) closed at 59200/.test(e.message)), JSON.stringify(r.events));
    ok(!r.events.some((e) => /safe to retry/.test(e.message)));
    eq(r.plans[0].status, 'closed');
    const hist = f.calls.find(([m, p]) => m === 'PAGE' && p === '/v2/orders/history');
    eq(hist[2].product_ids, String(BTC()));
    eq(hist[2].start_time, String((T0 - 90000 - 120000) * 1000), 'searched from the request time (µs)');
    // Not in the history either → only then is it safe to retry; a failing history lookup holds.
    const r2 = await createLive(deltaFake({ realtime: 10 }), { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    ok(r2.events.some((e) => /safe to retry/.test(e.message)), JSON.stringify(r2.events));
    const r3 = await createLive(deltaFake({ realtime: 10, historyError: new Error('HTTP 502') }), { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    ok(r3.events.some((e) => /could not be looked up/.test(e.message)) && !r3.events.some((e) => /safe to retry/.test(e.message)), JSON.stringify(r3.events));
  } },
  { name: 'an unknown entry that filled and was stopped out between checks is booked from Delta\'s records (the daily loss sees it)', async fn() {
    const order = { id: 654, client_order_id: 'arxentry', product_id: BTC(), size: 10, unfilled_size: 0, average_fill_price: '59100', state: 'closed' };
    const fills = [
      { product_id: BTC(), side: 'buy', size: '10', price: '59100', commission: '0.35' },
      { product_id: BTC(), side: 'sell', size: '10', price: '58000', commission: '0.35' },
    ];
    const f = deltaFake({ realtime: 0, history: [order], byId: { 654: order }, fills });
    const plan = livePlan({ status: 'placed', remaining: 10, entry_fill: null, opened_at: null, orders: { entry_client_id: 'arxentry', submission_unknown: true, entry_submitted_at: new Date(T0 - 200000).toISOString() } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    const p = r.plans[0];
    eq([p.status, p.close_reason, p.entry_fill], ['closed', 'exchange_closed', 59100]);
    ok(Math.abs(p.realized_pnl - -11.7) < 1e-9, `realized ${p.realized_pnl}`);
    ok(!r.events.some((e) => /Nothing was executed/.test(e.message)), 'never declared "not received"');
  } },
  { name: 'a resting entry cancelled on Delta is marked cancelled instead of staying "placed" forever', async fn() {
    const f = deltaFake({ realtime: 0, byId: { 88: { id: 88, product_id: BTC(), size: 10, unfilled_size: 10, state: 'cancelled', cancellation_reason: 'cancelled_by_user' } } });
    const plan = livePlan({ status: 'placed', remaining: 10, entry_fill: null, opened_at: null, orders: { entry: 88 } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    eq([r.plans[0].status, r.plans[0].close_reason], ['cancelled', 'exchange_entry_cancelled']);
    ok(r.events.some((e) => /cancelled on Delta \(cancelled_by_user\)/.test(e.message)));
    // Still resting (listed as open): nothing is looked up or changed.
    const f2 = deltaFake({ realtime: 0, orders: [{ id: 88, product_id: BTC(), product_symbol: 'BTCUSD', side: 'buy', size: 10, unfilled_size: 10, state: 'open' }] });
    const r2 = await createLive(f2, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    eq(r2.plans.length, 0);
    ok(!f2.calls.some(([, p]) => p === '/v2/orders/88'));
  } },
  { name: 'entries are refused when Delta does not confirm the leverage or already holds contracts ARTHA does not manage', async fn() {
    const plan = livePlan({ status: 'approved', entry_type: 'market', entry_fill: null, orders: {}, opened_at: null, leverage: 5 });
    const f = deltaFake({ leverage: 3 });
    let msg = '';
    try { await createLive(f, { log: quiet }).execute(plan, 59100, DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/leverage to 3x instead of the requested 5x/.test(msg), msg);
    ok(!f.calls.some(([m, p]) => m === 'POST' && p === '/v2/orders'), 'no entry sent');
    const f2 = deltaFake({ realtime: 4 });
    msg = '';
    try { await createLive(f2, { log: quiet }).execute(plan, 59100, DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/already holds 4 BTCUSD contract/.test(msg), msg);
    ok(!f2.calls.some(([m]) => m === 'POST'), 'nothing sent');
  } },
  { name: 'Delta client: string-form error codes keep their message; after a 429 nothing is sent until X-RATE-LIMIT-RESET', async fn() {
    const { createDelta } = await import('../worker/lib/delta.js');
    let n = 0;
    const fetchImpl = async (url) => {
      n++;
      if (/\/v2\/tickers/.test(url)) return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ success: true, result: [] }) };
      if (n === 1) return { ok: false, status: 401, headers: { get: () => null }, text: async () => JSON.stringify({ success: false, error: 'SignatureExpired', message: 'signature is older than 5 seconds' }) };
      return { ok: false, status: 429, headers: { get: (k) => (k.toLowerCase() === 'x-rate-limit-reset' ? '30000' : null) }, text: async () => JSON.stringify({ success: false, error: { code: 'rate_limit_exceeded' } }) };
    };
    const d = createDelta({ env: 'testnet', apiKey: 'k', apiSecret: 's', fetchImpl });
    let e1; try { await d.get('/v2/wallet/balances'); } catch (e) { e1 = e; }
    eq(e1.code, 'SignatureExpired');
    ok(/older than 5 seconds/.test(e1.message), e1.message);
    let e2; try { await d.get('/v2/orders'); } catch (e) { e2 = e; }
    eq([e2.status, e2.retryAfterMs], [429, 30000]);
    let e3; try { await d.post('/v2/orders', { size: 1 }); } catch (e) { e3 = e; }
    ok(/rate limited — waiting 30s/.test(e3.message), e3.message);
    eq([e3.ambiguous, n], [false, 2], 'nothing reached Delta; the refusal is definite, not ambiguous');
    await d.publicGet('/v2/tickers');
    eq(n, 3, 'public requests have their own budget');
  } },
  { name: 'roundToTick handles exponent-form ticks and numeric strings', async fn() {
    eq(roundToTick(0.12345678, 1e-7), 0.1234568);
    eq(roundToTick('56110.917', 0.5), 56111);
    eq(roundToTick(59100.26, 0.5), 59100.5);
    eq(roundToTick(0.905594, 0.0001), 0.9056);
    eq(roundToTick('abc', 0.5), 'abc');
  } },
  { name: 'product refresh only verifies live, USD-linear contracts with positive size and tick (and reads max leverage)', async fn() {
    const { createDelta } = await import('../worker/lib/delta.js');
    const saved = Object.fromEntries(Object.entries(MARKETS).map(([k, m]) => [k, { ...m }]));
    try {
      const rows = [
        { id: 84, symbol: 'BTCUSD', contract_value: '0.001', tick_size: '0.1', state: 'live', contract_unit_currency: 'BTC', notional_type: 'vanilla', initial_margin: '0.5' },
        { id: 1699, symbol: 'ETHUSD', contract_value: '0', tick_size: '0.05', state: 'live' },
        { id: 92572, symbol: 'SOLUSD', contract_value: '1', tick_size: '0.0001', state: 'expired' },
        { id: 93723, symbol: 'XRPUSD', contract_value: '1', tick_size: '0.0001', notional_type: 'inverse' },
      ];
      const d = createDelta({ env: 'testnet', fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ success: true, result: rows }) }) });
      for (const m of Object.values(MARKETS)) delete m.verifiedEnv;
      await d.refreshProducts();
      eq([MARKETS.BTC.productId, MARKETS.BTC.tick, MARKETS.BTC.maxLeverage, MARKETS.BTC.verifiedEnv], [84, 0.1, 200, 'testnet']);
      eq([MARKETS.ETH.verifiedEnv, MARKETS.SOL.verifiedEnv, MARKETS.XRP.verifiedEnv], [undefined, undefined, undefined], 'unusable rows never verify a market');
    } finally {
      for (const [k, m] of Object.entries(saved)) { for (const key of Object.keys(MARKETS[k])) delete MARKETS[k][key]; Object.assign(MARKETS[k], m); }
    }
  } },

  { name: 'closing a plan also cancels its still-resting (partly filled) limit entry, so a later fill cannot orphan contracts', async fn() {
    const fills = [{ product_id: BTC(), side: 'sell', size: '4', price: '58000', commission: '0.1', order_id: 950 }];
    const f = deltaFake({ realtime: 0, fills, byId: { 31: { id: 31, product_id: BTC(), size: 10, unfilled_size: 6, state: 'open' } } });
    const plan = livePlan({ entry_type: 'limit', entry_low: 59000, remaining: 4, size_contracts: 10, orders: { entry: 31, tps: [] } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    eq(r.plans[0].status, 'closed');
    eq(f.calls.filter(([m]) => m === 'DELETE').map(([, , b]) => b.id), [31], 'the resting remainder of the entry was cancelled');
    // A market entry never rests: no lookup, no cancel.
    const f2 = deltaFake({ realtime: 0, fills });
    await createLive(f2, { log: quiet, now: () => new Date(T0) }).sync([livePlan({ entry_type: 'market', orders: { entry: 31 } })], DEFAULT_RISK);
    ok(!f2.calls.some(([m, path]) => m === 'DELETE' || path === '/v2/orders/31'));
  } },
  { name: 'when a trade ends, every leftover order with the plan\'s client id prefix (e.g. a protection stop) is cancelled — never anyone else\'s', async fn() {
    const { clientOrderId } = await import('../worker/live.js');
    const mine = { id: 61, product_id: BTC(), product_symbol: 'BTCUSD', side: 'sell', size: 10, unfilled_size: 10, state: 'pending', stop_order_type: 'stop_loss_order', stop_price: '58000', reduce_only: true, client_order_id: clientOrderId('live-open-1', 's', 7) };
    const theirs = { id: 62, product_id: BTC(), product_symbol: 'BTCUSD', side: 'sell', size: 3, unfilled_size: 3, state: 'open', limit_price: '65000', client_order_id: 'manual-tp' };
    const fills = [{ product_id: BTC(), side: 'sell', size: '10', price: '61000', commission: '0.3', order_id: 960 }];
    const f = deltaFake({ realtime: 0, orders: [mine, theirs], fills });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([livePlan({ orders: { entry: 1, tps: [] } })], DEFAULT_RISK);
    eq(r.plans[0].status, 'closed');
    eq(f.calls.filter(([m]) => m === 'DELETE').map(([, , b]) => b.id), [61], 'only ARTHA\'s own leftover stop');
  } },
  { name: 'a resting entry never adopts a manual position on its market: only what the entry order filled is ARTHA\'s', async fn() {
    const placed = livePlan({ status: 'placed', entry_type: 'limit', entry_low: 58900, remaining: 10, entry_fill: null, opened_at: null, orders: { entry: 32 } });
    const resting = { id: 32, product_id: BTC(), product_symbol: 'BTCUSD', side: 'buy', size: 10, unfilled_size: 10, state: 'open' };
    const f = deltaFake({ realtime: 1, orders: [resting], byId: { 32: resting } });
    let msg = '';
    try { await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([placed], DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/larger than what ARTHA's entry order has filled \(0\)/.test(msg), msg || 'adopted the user\'s contract');
    const part = { ...resting, unfilled_size: 6 };
    const f2 = deltaFake({ realtime: 4, orders: [part], byId: { 32: part } });
    const r = await createLive(f2, { log: quiet, now: () => new Date(T0) }).sync([placed], DEFAULT_RISK);
    eq([r.plans[0].status, r.plans[0].remaining], ['open', 4]);
  } },
  { name: 'realized P&L only counts this trade\'s fills: the window starts at its entry and older orders are skipped', async fn() {
    const submitted = new Date(T0 - 60000).toISOString();
    const fills = [
      { product_id: BTC(), side: 'sell', size: '10', price: '57000', commission: '0.3', order_id: 5 }, // the previous trade's stop, seconds earlier
      { product_id: BTC(), side: 'buy', size: '10', price: '59000', commission: '0.3', order_id: 40 }, // this entry
      { product_id: BTC(), side: 'sell', size: '10', price: '60000', commission: '0.3', order_id: 41 }, // this exit
    ];
    const f = deltaFake({ realtime: 0, fills });
    const plan = livePlan({ orders: { entry: 40, entry_submitted_at: submitted } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    ok(Math.abs(r.plans[0].realized_pnl - 9.4) < 1e-9, `realized ${r.plans[0].realized_pnl} (expected (60000−59000)×10×0.001 − 0.6 fees)`);
    eq(r.plans[0].exit_price, 60000);
    const q = f.calls.find(([m, path]) => m === 'PAGE' && path === '/v2/fills')[2];
    eq(q.start_time, String((T0 - 60000 - FILL_WINDOW_MARGIN_MS) * 1000));
  } },
  { name: 'a closed position whose fills cannot be read stays pending, then books the real result — or a conservative estimate', async fn() {
    let t = T0;
    const f = deltaFake({ realtime: 0 });
    const live = createLive(f, { log: quiet, now: () => new Date(t) });
    const page = f.getPage;
    f.getPage = async (path, q) => { if (path === '/v2/fills') throw new Error('HTTP 503'); return page(path, q); };
    const r1 = await live.sync([livePlan()], DEFAULT_RISK);
    eq(r1.plans[0].status, 'open', 'not closed with a made-up result');
    ok(r1.plans[0].orders.pnl_pending_since, 'pending marker');
    ok(r1.events.some((e) => /fills could not be read yet \(HTTP 503\)/.test(e.message)), JSON.stringify(r1.events));
    // Delta answers again: the real result is booked.
    f.getPage = page;
    f.state.fills = [{ product_id: BTC(), side: 'sell', size: '10', price: '58000', commission: '0.3', order_id: 990 }];
    t += 30000;
    const r2 = await live.sync([r1.plans[0]], DEFAULT_RISK);
    eq(r2.plans[0].status, 'closed');
    ok(Math.abs(r2.plans[0].realized_pnl - -10.3) < 1e-9, `realized ${r2.plans[0].realized_pnl}`);
    // Never readable: after the deadline a conservative estimate (exit at the stop) is booked and the user told.
    f.getPage = async (path, q) => { if (path === '/v2/fills') throw new Error('HTTP 503'); return page(path, q); };
    const stuck = r1.plans[0];
    t = Date.parse(stuck.orders.pnl_pending_since) + PNL_PENDING_MAX_MS + 1000;
    const r3 = await live.sync([stuck], DEFAULT_RISK);
    eq(r3.plans[0].status, 'closed');
    ok(r3.plans[0].realized_pnl < -10, `estimate at the stop: ${r3.plans[0].realized_pnl}`);
    ok(r3.plans[0].fills.some((x) => x.estimated), 'marked as an estimate');
    ok(r3.events.some((e) => /closed with an estimate \(a conservative exit at the stop/.test(e.message)), JSON.stringify(r3.events));
  } },
  { name: 'moving a stop refuses cleanly when Delta\'s orders response is invalid', async fn() {
    const f = deltaFake({ realtime: 10 });
    f.getPage = async () => ({ result: null, meta: {} });
    let msg = '';
    try { await createLive(f, { log: quiet }).moveStop(livePlan(), 58600); } catch (e) { msg = e.message; }
    ok(/orders response is invalid; the BTCUSD stop was not moved/.test(msg), msg);
    ok(!f.calls.some(([m]) => m === 'PUT' || m === 'POST'), 'nothing sent');
  } },

  { name: 'a position already flat on Delta whose result is still being read is not closed again, and the kill switch does not report it as exposure', async fn() {
    const posts = [];
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account({ positions: [] }), postOrder: async (path, body) => { posts.push([path, body]); return {}; } });
    market(h, { px: 57000 }); // through the plan's 58000 stop
    h.db.tables.trade_plans = [livePlan()];
    await h.bot.start();
    await h.tick();
    ok(h.plan('BTC').orders.pnl_pending_since, 'result pending: no closing fill visible yet');
    eq(h.plan('BTC').status, 'open');
    await h.tick(6000);
    await h.tick(6000);
    eq(posts.filter(([q, b]) => q === '/v2/orders' && b.reduce_only).length, 0, 'no close sent for a flat position');
    ok(!h.events().some((m) => /software stop/.test(m)), h.events().join('\n'));
    const c = await h.command('kill_switch', {});
    ok(c.result && c.result.ok, JSON.stringify(c.result));
    ok(h.events().some((m) => /All ARTHA plans are closed or cancelled.*already closed on Delta/.test(m)), h.events().join('\n'));
  } },
  { name: 'after a target fill, the user\'s extra contracts never become ARTHA\'s: target fills are read from ARTHA\'s own orders', async fn() {
    const tp1 = { id: 71, product_id: BTC(), size: 5, unfilled_size: 0, average_fill_price: '60500', state: 'closed' };
    const tp2 = { id: 72, product_id: BTC(), size: 3, unfilled_size: 3, average_fill_price: null, state: 'open' };
    const plan = livePlan({ entry_type: 'market', orders: { entry: 1, tps: [71, 72] }, take_profits: [60500, 61000, 61500] });
    // TP1 filled 5 (ARTHA now holds 5) while the user holds 2 contracts of their own: the net position is 7.
    let msg = '';
    try { await createLive(deltaFake({ realtime: 7, orders: [slOrder()], byId: { 71: tp1, 72: tp2 } }), { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/larger than what ARTHA still holds after its exits \(5\)/.test(msg), msg || 'adopted the user\'s contracts');
    // A shrink no target explains (a manual trim on Delta) is booked as such: no target index, no breakeven.
    const f = deltaFake({ realtime: 7, orders: [slOrder()], byId: { 71: { ...tp1, unfilled_size: 5, state: 'open', average_fill_price: null }, 72: tp2 } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], { ...DEFAULT_RISK, breakeven_after_tp1: true });
    eq([r.plans[0].remaining, r.plans[0].tp_index], [7, 0]);
    ok(r.plans[0].fills.some((x) => x.type === 'exchange_reduce' && x.contracts === 3), JSON.stringify(r.plans[0].fills));
    ok(!f.calls.some(([m]) => m === 'PUT' || m === 'POST'), 'no breakeven move without a target fill');
    // A real TP1 fill: booked at its own average price, per order, then breakeven (a sync-placed stop counts as protection).
    const g = deltaFake({ realtime: 5, orders: [], byId: { 71: tp1, 72: tp2 } });
    const r2 = await createLive(g, { log: quiet, now: () => new Date(T0) }).sync([plan], { ...DEFAULT_RISK, breakeven_after_tp1: true });
    const tpFill = r2.plans[0].fills.find((x) => x.type === 'take_profit');
    eq([tpFill.contracts, tpFill.price, tpFill.order, r2.plans[0].orders.tp_filled[71]], [5, 60500, 71, 5]);
    eq(g.calls.filter(([m, path, b]) => m === 'POST' && path === '/v2/orders' && b.stop_order_type === 'stop_loss_order').map(([, , b]) => [b.stop_price, b.size]), [['59000', 5]]);
    eq(r2.protection[0].protected, true, 'the breakeven stop this sync placed is not reported missing (no duplicate stop)');
  } },
  { name: 'closing never touches the user\'s contracts on the same market (only what ARTHA tracks)', async fn() {
    // A limit plan planned for 10 that holds 6 (its entry may still fill) while the user holds 2 of their own.
    const f = deltaFake({ realtime: 8 });
    const post = f.post;
    f.post = async (path, body) => { const o = await post(path, body); if (path === '/v2/orders' && body.reduce_only && !body.stop_order_type) f.state.realtime -= body.size; return o; };
    const plan = livePlan({ entry_type: 'limit', entry_low: 58900, size_contracts: 10, remaining: 6, fills: [{ type: 'entry', price: 59000, contracts: 6, at: new Date(T0 - 60000).toISOString() }] });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).close(plan, 100, 'manual_close', DEFAULT_RISK);
    const close = f.calls.find(([m, path, b]) => m === 'POST' && path === '/v2/orders' && b.reduce_only)[2];
    eq(close.size, 6);
    ok(r.events.some((e) => /2 contract\(s\) on Delta are not ARTHA's and were left untouched/.test(e.message)), JSON.stringify(r.events));
    eq(f.state.realtime, 2, 'the user\'s 2 contracts are still there');
    eq(r.plan.close_reason, 'manual_close', 'a close that is still settling keeps its reason');
  } },
  { name: 'exit legs seen at the last sync attribute a shrink: own legs filling never hand ARTHA the user\'s contracts', async fn() {
    let t = T0;
    const leg = slOrder({ id: 81 });
    const f = deltaFake({ realtime: 10, orders: [leg] });
    const live = createLive(f, { log: quiet, now: () => new Date(t) });
    const plan = livePlan({ entry_type: 'market' });
    await live.sync([plan], DEFAULT_RISK); // records leg 81
    // The user adds 2 contracts, then ARTHA's stop leg (sized 10) fires: 2 remain, and they are the user's.
    Object.assign(f.state, { realtime: 2, orders: [] });
    f.state.byId[81] = { ...leg, unfilled_size: 0, state: 'closed', average_fill_price: '57990' };
    t += 30000;
    let msg = '';
    try { await live.sync([plan], DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/larger than what ARTHA still holds after its exits \(0\)/.test(msg), msg || 'adopted the user\'s 2 contracts');
    // Without extra contracts the same fill is booked as an exchange exit.
    const g = deltaFake({ realtime: 10, orders: [leg] });
    const live2 = createLive(g, { log: quiet, now: () => new Date(t) });
    await live2.sync([plan], DEFAULT_RISK);
    Object.assign(g.state, { realtime: 4, orders: [] });
    g.state.byId[81] = { ...leg, size: 6, unfilled_size: 0, state: 'closed', average_fill_price: '57990' };
    const r = await live2.sync([plan], DEFAULT_RISK);
    eq(r.plans[0].remaining, 4);
    ok(r.plans[0].fills.some((x) => x.type === 'exchange_exit' && x.contracts === 6 && x.order === '81'), JSON.stringify(r.plans[0].fills));
  } },
  { name: 'a resting entry that kept filling is counted when its stop fires in the same interval (no false lock)', async fn() {
    let t = T0;
    const entry = { id: 31, product_id: BTC(), product_symbol: 'BTCUSD', side: 'buy', size: 18, unfilled_size: 6, state: 'open', average_fill_price: '59000' };
    const stop = slOrder({ id: 82, size: 12, unfilled_size: 12 });
    const f = deltaFake({ realtime: 12, orders: [entry, stop], byId: { 31: entry } });
    const live = createLive(f, { log: quiet, now: () => new Date(t) });
    const plan = livePlan({ entry_type: 'limit', entry_low: 59000, size_contracts: 18, remaining: 12, orders: { entry: 31 }, fills: [{ type: 'entry', price: 59000, contracts: 12, at: new Date(T0 - 60000).toISOString() }] });
    await live.sync([plan], DEFAULT_RISK);
    // The entry fills its last 6 and the 12-contract stop fires before the next sync: ARTHA holds 6.
    f.state.byId[31] = { ...entry, unfilled_size: 0, state: 'closed' };
    f.state.byId[82] = { ...stop, unfilled_size: 0, state: 'closed', average_fill_price: '57990' };
    Object.assign(f.state, { realtime: 6, orders: [] });
    t += 30000;
    const r = await live.sync([plan], DEFAULT_RISK);
    eq(r.plans[0].remaining, 6);
    ok(r.plans[0].fills.some((x) => x.type === 'entry' && x.contracts === 6), 'growth booked');
    ok(r.plans[0].fills.some((x) => x.type === 'exchange_exit' && x.contracts === 12), 'stop exit booked');
  } },
  { name: 'before locking on a conflicting position, ARTHA cancels its own resting entry so it cannot fill against the user', async fn() {
    const resting = { id: 33, product_id: BTC(), product_symbol: 'BTCUSD', side: 'buy', size: 10, unfilled_size: 10, state: 'open', client_order_id: 'arliveopen1e' };
    const f = deltaFake({ realtime: -3, orders: [resting] }); // the user is short 3 on ARTHA's market
    const placed = livePlan({ status: 'placed', entry_type: 'limit', entry_low: 58900, remaining: 10, entry_fill: null, opened_at: null, orders: { entry: 33 } });
    let msg = '';
    try { await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([placed], DEFAULT_RISK); } catch (e) { msg = e.message; }
    ok(/side conflicts .*reconciliation is locked; ARTHA cancelled its resting BTCUSD entry/.test(msg), msg);
    eq(f.calls.filter(([m]) => m === 'DELETE').map(([, , b]) => b.id), [33]);
  } },
  { name: 'cancelling a partly filled entry keeps only what the entry filled, never the user\'s extra contracts', async fn() {
    const rec = { id: 34, product_id: BTC(), product_symbol: 'BTCUSD', side: 'buy', size: 10, unfilled_size: 6, state: 'cancelled', average_fill_price: '58950' };
    const f = deltaFake({ realtime: 6, byId: { 34: rec } }); // 4 from ARTHA's entry + 2 of the user's
    const placed = livePlan({ status: 'placed', entry_type: 'limit', entry_low: 58950, remaining: 10, entry_fill: null, opened_at: null, orders: { entry: 34 } });
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).apply(placed, { type: 'cancel', reason: 'manual' }, 59100, DEFAULT_RISK);
    eq([r.plan.status, r.plan.remaining, r.plan.entry_fill], ['open', 4, 58950]);
    ok(/2 more contract\(s\) on Delta are not ARTHA's/.test(r.events[0].message), r.events[0].message);
  } },

  { name: 'an entry Delta never received is released after the grace period even with someone else\'s contracts on that market', async fn() {
    const plan = livePlan({ status: 'placed', remaining: 10, entry_fill: null, opened_at: null, orders: { entry_client_id: 'arunknownentry', submission_unknown: true, entry_submitted_at: new Date(T0 - 300000).toISOString() } });
    const f = deltaFake({ realtime: 3 }); // the user's 3 contracts; neither the lookup nor the order history knows ARTHA's entry
    const r = await createLive(f, { log: quiet, now: () => new Date(T0) }).sync([plan], DEFAULT_RISK);
    eq([r.plans[0].status, r.plans[0].close_reason], ['cancelled', 'entry_not_received']);
    ok(r.events.some((e) => /order history has it\); the 3 BTCUSD contract\(s\) on Delta are not ARTHA's/.test(e.message)), JSON.stringify(r.events));
    const young = { ...plan, orders: { ...plan.orders, entry_submitted_at: new Date(T0 - 30000).toISOString() } };
    eq((await createLive(deltaFake({ realtime: 3 }), { log: quiet, now: () => new Date(T0) }).sync([young], DEFAULT_RISK)).plans.length, 0, 'inside the grace period nothing changes');
    // Cancelling it: nothing is adopted or closed.
    const g = deltaFake({ realtime: 3 });
    const c = await createLive(g, { log: quiet, now: () => new Date(T0) }).apply(plan, { type: 'cancel', reason: 'manual' }, 59100, DEFAULT_RISK);
    eq(c.plan.status, 'cancelled');
    ok(/3 BTCUSD contract\(s\) on Delta are not ARTHA's/.test(c.events[0].message), c.events[0].message);
    ok(!g.calls.some(([m]) => m === 'POST'), 'nothing was closed');
  } },
  // ---------------------------------------------------------------- testnet conformance runner
  { name: 'testnet conformance run: passes on an exchange that behaves as ARTHA expects and leaves the account flat', async fn() {
    const { createFakeDelta } = await import('./fake-delta-exchange.js');
    const { runConformance } = await import('../worker/lib/conformance.js');
    for (const clientLookup of ['all', 'open']) {
      const fake = createFakeDelta({ seed: 11, clientLookup });
      const r = await runConformance({ delta: fake, now: () => fake.clock.t, sleep: async (ms) => fake.step(ms), randomId: () => 'tst001' });
      ok(r.ok, `${clientLookup}: ${JSON.stringify(r.checks.filter((c) => c.status === 'fail'))}`);
      ok(r.checks.some((c) => c.name === 'stop-loss leg recognised by the protection monitor' && c.status === 'pass'));
      if (clientLookup === 'open') ok(r.checks.some((c) => c.name === 'finding a filled close again' && /order history/.test(c.detail)), 'the history fallback was exercised');
      eq(Number((await fake.get('/v2/positions', { product_id: MARKETS.BTC.productId })).size), 0, 'flat afterwards');
      eq((await fake.get('/v2/orders', { states: 'open,pending' })).length, 0, 'no orders left');
    }
  } },
  { name: 'testnet conformance run: flags a stop leg ARTHA would not recognise, refuses prod and dirty accounts', async fn() {
    const { createFakeDelta } = await import('./fake-delta-exchange.js');
    const { runConformance } = await import('../worker/lib/conformance.js');
    const fake = createFakeDelta({ seed: 12 });
    const get = fake.get;
    // An exchange that reports bracket legs without stop_order_type / reduce_only.
    fake.get = async (path, q) => { const r = await get(path, q); return path === '/v2/orders' && Array.isArray(r) ? r.map(({ stop_order_type, reduce_only, ...o }) => o) : r; };
    const r = await runConformance({ delta: fake, now: () => fake.clock.t, sleep: async (ms) => fake.step(ms), randomId: () => 'tst002' });
    eq(r.ok, false);
    ok(r.checks.some((c) => c.name === 'stop-loss leg recognised by the protection monitor' && c.status === 'fail' && /isProtectiveStop/.test(c.detail)));
    eq(Number((await get('/v2/positions', { product_id: MARKETS.BTC.productId })).size), 0, 'still cleaned up');
    let msg = '';
    try { await runConformance({ delta: { ...createFakeDelta({ seed: 13 }), env: 'prod' } }); } catch (e) { msg = e.message; }
    ok(/only runs against Delta testnet/.test(msg), msg);
    const dirty = createFakeDelta({ seed: 14 });
    await dirty.post('/v2/orders', { product_id: MARKETS.BTC.productId, size: 1, side: 'buy', order_type: 'market_order', client_order_id: 'manualbuy1' });
    const before = dirty.calls.length;
    msg = '';
    try { await runConformance({ delta: dirty, now: () => dirty.clock.t, sleep: async (ms) => dirty.step(ms) }); } catch (e) { msg = e.message; }
    ok(/already has a BTCUSD position/.test(msg), msg);
    ok(!dirty.calls.slice(before).some((c) => c && (c.method === 'POST' || c[0] === 'POST')), 'nothing was sent to a dirty account');
  } },

  // ---------------------------------------------------------------- data freshness (Delta's CDN caches tickers)
  ...[[20000, true], [3000, false]].map(([ageMs, blocked]) => ({ name: `a ticker is dated by its own snapshot timestamp, not its arrival: ${ageMs / 1000}s old ${blocked ? 'blocks' : 'allows'} a live entry`, async fn() {
    const posts = [];
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(),
      postOrder: async (path, body) => { posts.push([path, body]); return path === '/v2/orders' ? { id: 80, unfilled_size: 0, average_fill_price: '59100.5', state: 'closed' } : {}; },
    });
    market(h);
    const base = h.delta.tickers;
    h.delta.tickers = async () => {
      const t = await base();
      const ts = (h.clock() - ageMs) * 1000; // µs on Delta's clock, as a CDN-cached copy would carry
      return Object.fromEntries(Object.entries(t).map(([a, r]) => [a, { ...r, timestamp: ts }]));
    };
    await h.bot.start();
    await h.tick();
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    if (blocked) {
      eq(c.result.status, 'blocked');
      ok(h.plan('BTC').blockers.some((b) => /stale \(20s old/.test(b)), JSON.stringify(h.plan('BTC').blockers));
      eq(posts.filter(([q]) => q === '/v2/orders').length, 0, 'nothing reached Delta');
    } else {
      ok(c.result && c.result.status !== 'blocked', JSON.stringify(h.plan('BTC').blockers));
    }
  } })),
  { name: 'live entries need a current order book: stale, crossed or missing books block (limit entries too)', async fn() {
    const cases = [
      [(t) => ({ buy: [{ price: '59099.5', size: 50000 }], sell: [{ price: '59100.5', size: 50000 }], last_updated_at: (t - 10000) * 1000 }), /order book is 10s old/],
      [() => ({ buy: [{ price: '59101', size: 50000 }], sell: [{ price: '59100.5', size: 50000 }] }), /one-sided or crossed/],
      [() => ({ buy: [], sell: [{ price: '59100.5', size: 50000 }] }), /one-sided or crossed/],
      [() => { throw new Error('HTTP 503'); }, /order book is unavailable \(HTTP 503\)/],
      [() => ({ buy: [{ price: '59000', size: 50000 }], sell: [{ price: '59300', size: 50000 }] }), /spread is .* bps/],
    ];
    for (const [book, re] of cases) {
      const posts = [];
      const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(), postOrder: async (path, body) => { posts.push([path, body]); return {}; } });
      market(h);
      h.delta.publicGet = async (path) => (path.startsWith('/v2/l2orderbook/') ? book(h.clock()) : null);
      await h.bot.start();
      await h.tick();
      const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'limit', entry_low: 59000, stop_loss: 58500, take_profits: [61000], leverage: 5 });
      eq(c.result.status, 'blocked', String(re));
      ok(h.plan('BTC').blockers.some((b) => re.test(b)), `${re}: ${JSON.stringify(h.plan('BTC').blockers)}`);
      eq(posts.filter(([q]) => q === '/v2/orders').length, 0, 'nothing reached Delta');
    }
  } },
  { name: 'the clock check refuses a CDN-cached response (it carries the original request time)', async fn() {
    const { createDelta } = await import('../worker/lib/delta.js');
    const urls = [];
    const d = createDelta({ env: 'testnet', fetchImpl: async (url) => { urls.push(url); return { ok: true, status: 200, headers: { get: (k) => ({ 'x-cache': 'Hit from cloudfront', age: '4', 'request-in-time': String((Date.now() - 4000) * 1000) })[k.toLowerCase()] ?? null }, text: async () => '{}' }; } });
    let msg = '';
    try { await d.clockSkew(); } catch (e) { msg = e.message; }
    ok(/cached response/.test(msg), msg);
    ok(/\/v2\/l2orderbook\//.test(urls[0]), `uses the uncached order book endpoint: ${urls[0]}`);
  } },

  // ---------------------------------------------------------------- server clock
  { name: 'the Delta client measures clock skew from request-in-time (µs) and falls back to the Date header', async fn() {
    const { createDelta } = await import('../worker/lib/delta.js');
    const mk = (headers) => createDelta({ env: 'testnet', fetchImpl: async () => ({ ok: true, status: 200, headers: { get: (k) => headers()[k.toLowerCase()] ?? null }, text: async () => '{}' }) });
    const a = await mk(() => ({ 'request-in-time': String((Date.now() - 3000) * 1000), 'request-out-time': String((Date.now() - 3000) * 1000 + 200) })).clockSkew();
    eq(a.source, 'request-in-time');
    ok(Math.abs(a.skewMs - 3000) < 250, `local clock 3s ahead: ${a.skewMs}`);
    const b = await mk(() => ({ date: new Date(Date.now() + 10000).toUTCString() })).clockSkew();
    eq(b.source, 'date');
    ok(b.skewMs <= -9400 && b.skewMs >= -10600, `local clock 10s behind: ${b.skewMs}`);
    ok(b.uncertaintyMs >= 500, 'the Date header only has 1s resolution');
    let msg = '';
    try { await mk(() => ({})).clockSkew(); } catch (e) { msg = e.message; }
    ok(/no server time/.test(msg), msg);
  } },
  { name: 'a server clock more than 2s off Delta pauses live entries and alerts; entries resume once NTP fixes it', async fn() {
    const posts = [];
    let skew = 3500;
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(),
      postOrder: async (path, body) => { posts.push([path, body]); if (path === '/v2/orders') return { id: 78, unfilled_size: 0, average_fill_price: '59100.5', state: 'closed' }; return {}; },
    });
    market(h);
    h.delta.clockSkew = async () => ({ skewMs: skew, uncertaintyMs: 60, source: 'request-in-time' });
    await h.bot.start();
    await h.tick();
    ok(h.events().some((m) => /clock is 3\.5s off Delta's/.test(m)), h.events().join('\n'));
    eq(h.db.tables.trade_state[0].statuses.clock.ok, false);
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    eq(c.result.status, 'blocked');
    ok(h.plan('BTC').blockers.some((b) => /clock is 3\.5s off/.test(b)), JSON.stringify(h.plan('BTC').blockers));
    eq(posts.filter(([p]) => p === '/v2/orders').length, 0, 'nothing reached Delta');
    skew = 150; // NTP fixed it; while off, the clock is re-checked every minute
    await h.tick(61000);
    ok(h.events().some((m) => /back in sync with Delta/.test(m)), h.events().join('\n'));
    eq(h.db.tables.trade_state[0].statuses.clock.ok, true);
    const again = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    ok(again.result && again.result.status !== 'blocked', JSON.stringify(h.plan('BTC').blockers));
  } },
  { name: 'a failed clock measurement is retried and never blocks entries by itself', async fn() {
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account(), postOrder: async () => ({ id: 79, unfilled_size: 0, average_fill_price: '59100.5', state: 'closed' }) });
    market(h);
    let calls = 0;
    h.delta.clockSkew = async () => { calls++; throw new Error('timeout'); };
    await h.bot.start();
    await h.tick();
    eq(h.db.tables.trade_state[0].statuses.clock.ok, false);
    await h.tick(10000);
    eq(calls, 1, 'not hammered every tick');
    await h.tick(61000);
    eq(calls, 2, 'retried after a minute');
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    ok(c.result && c.result.status !== 'blocked', JSON.stringify(h.plan('BTC').blockers));
  } },
];

export default { name: 'trade-golive', tests };
