// Worker-level safety tests (worker/bot.js, worker/limits.js, worker/lib/day.js): platform risk caps,
// the local trading day, "one product, one owner" entry blockers, stop/target validation, alerts when
// live reconciliation is lost, an honest kill-switch summary and per-cycle hedge order ids.
import { eq, ok } from './assert.js';
import { harness } from './trade-worker.test.js';
import { enforceHardLimits, hardLimitsFromEnv, HARD_LIMIT_DEFAULTS } from '../worker/limits.js';
import { startOfDayIso } from '../worker/lib/day.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { syntheticChain } from '../public/trade/js/core/hedge.js';
import { MARKETS } from '../public/trade/js/core/markets.js';

const T0 = Date.parse('2026-11-28T10:00:00Z');
const PLAN = 'Long $BTC 59,000 - 59,200\nSL 58,500\nTP1 60,000 / TP2 60,500\n5x';

/** Answers the harness's authenticated GETs the way Delta's account endpoints do. */
const account = ({ positions = [], orders = [], balance = '1000' } = {}) => async (path, q) => {
  if (path === '/v2/positions/margined') return positions;
  if (path === '/v2/positions') {
    const m = Object.values(MARKETS).find((x) => q && String(x.productId) === String(q.product_id));
    const p = positions.find((r) => r && Number(r.size) && (!m || r.product_symbol === m.symbol));
    return p ? { size: p.size, entry_price: p.entry_price } : { size: 0 };
  }
  if (path === '/v2/orders') return orders;
  if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance, available_balance: balance }];
  return null;
};
const liveBtcPlan = (over = {}) => ({
  id: 'live-open-1', user_id: 'u1', author: 'manual', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 10, remaining: 10,
  entry_fill: 59000, stop_loss: 58000, take_profits: [61000], orders: { entry: 1 }, fills: [], created_at: new Date(T0).toISOString(), ...over,
});

const tests = [
  // ---------------------------------------------------------------- product metadata per environment
  { name: 'live trading stays locked until product ids for this Delta environment are loaded', async fn() {
    for (const m of Object.values(MARKETS)) delete m.verifiedEnv; // built-in defaults are prod ids
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: account() });
    h.productsFail = true;
    await h.bot.start();
    await h.tick();
    eq(h.bot.state().liveState, null, 'no live snapshot on unverified product ids');
    ok(/product metadata .* not loaded/.test(h.bot.state().statuses.delta.message), h.bot.state().statuses.delta.message);
    h.productsFail = false;
    await h.tick(31000);
    ok(h.bot.state().liveState, 'unlocked once this environment’s products load');
  } },

  // ---------------------------------------------------------------- platform caps
  { name: 'live risk settings are clamped to platform caps on the worker, whatever the browser stored', async fn() {
    const h = harness({
      settings: { mode: 'live', risk: { risk_pct: 25, max_leverage: 125, default_leverage: 100, max_notional_usd: 0, max_daily_loss_pct: 80, max_positions: 50, require_sl: false } },
      liveTrading: true, deltaAuthed: true, getOrder: account(),
    });
    await h.bot.start();
    const r = h.bot.state().settings.risk;
    eq([r.risk_pct, r.max_leverage, r.default_leverage, r.max_notional_usd, r.max_daily_loss_pct, r.max_positions, r.require_sl], [2, 20, 20, 10000, 10, 5, true]);
    const logged = () => h.events().filter((m) => /Safety limits applied/.test(m)).length;
    eq(logged(), 1, 'the clamp is logged');
    await h.tick();
    eq(logged(), 1, 'logged once per change, not on every tick');
  } },
  { name: 'paper settings keep user choices, invalid values fall back to defaults, env caps are validated', async fn() {
    const { risk, clamped } = enforceHardLimits({ ...DEFAULT_RISK, risk_pct: 25, max_leverage: 'abc', tp_split: [80, 40], allowed_assets: ['BTC', 'DOGE'] }, HARD_LIMIT_DEFAULTS, 'paper');
    eq(risk.risk_pct, 25, 'paper mode keeps the user risk');
    eq(risk.max_leverage, DEFAULT_RISK.max_leverage);
    eq(risk.tp_split, DEFAULT_RISK.tp_split, 'targets can never close more than 100%');
    eq(risk.allowed_assets, ['BTC']);
    eq(clamped.length, 3);
    const env = hardLimitsFromEnv({ HARD_MAX_RISK_PCT: '1', HARD_MAX_LEVERAGE: 'nope', HARD_MAX_NOTIONAL_USD: '-5' });
    eq([env.maxRiskPct, env.maxLeverage, env.maxNotionalUsd], [1, 20, 10000]);
  } },
  { name: 'operators can lower the live caps per deployment (HARD_MAX_* on the worker)', async fn() {
    const { risk } = enforceHardLimits({ ...DEFAULT_RISK, max_notional_usd: 50000 }, { ...HARD_LIMIT_DEFAULTS, maxNotionalUsd: 2500 }, 'live');
    eq(risk.max_notional_usd, 2500);
  } },

  // ---------------------------------------------------------------- trading day
  { name: 'the trading day starts at local midnight (IST by default), not UTC midnight', async fn() {
    eq(startOfDayIso(new Date('2026-11-28T10:00:00Z'), 'Asia/Kolkata'), '2026-11-27T18:30:00.000Z');
    eq(startOfDayIso(new Date('2026-11-28T19:00:00Z'), 'Asia/Kolkata'), '2026-11-28T18:30:00.000Z');
    eq(startOfDayIso(new Date('2026-11-28T10:00:00Z'), 'UTC'), '2026-11-28T00:00:00.000Z');
    eq(startOfDayIso(new Date('2026-11-28T10:00:00Z'), 'Not/AZone'), '2026-11-28T00:00:00.000Z', 'an invalid zone falls back to UTC');
  } },
  { name: 'daily loss counts only exits dated today; a plan closed today does not re-count older partial exits', async fn() {
    const h = harness();
    await h.bot.start();
    h.db.tables.trade_plans = [{
      id: 'old-1', user_id: 'u1', asset: 'ETH', side: 'long', mode: 'paper', status: 'closed', realized_pnl: -480,
      closed_at: '2026-11-28T09:00:00.000Z', created_at: '2026-11-26T09:00:00.000Z',
      fills: [
        { type: 'entry', price: 1600, contracts: 10, at: '2026-11-26T09:00:00.000Z' },
        { type: 'take_profit', price: 1550, contracts: 5, pnl: -500, at: '2026-11-26T12:00:00.000Z' },
        { type: 'manual_close', price: 1610, contracts: 5, pnl: 20, at: '2026-11-28T09:00:00.000Z' },
      ],
    }];
    await h.tick();
    eq(h.db.tables.trade_state[0].realized_today, 20);
    eq(h.settings().kill_switch, false, 'yesterday’s loss no longer trips today’s daily-loss kill switch');
  } },

  // ---------------------------------------------------------------- one product, one owner
  { name: 'a live entry is blocked when Delta already holds a position ARTHA does not manage', async fn() {
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true,
      getOrder: account({ positions: [{ product_symbol: 'BTCUSD', size: 5, entry_price: '58000', unrealized_pnl: '0' }] }),
    });
    await h.bot.start();
    await h.tick();
    ok(h.bot.state().liveState, 'live snapshot available');
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    eq(c.result.status, 'blocked');
    ok(h.plan('BTC').blockers.some((b) => /already has a BTCUSD position .*does not manage/.test(b)), JSON.stringify(h.plan('BTC').blockers));
    eq(h.sent.filter((s) => s.path === '/v2/orders').length, 0, 'nothing reached Delta');
  } },
  { name: 'a live entry is blocked while Delta has resting orders on that market that ARTHA does not manage', async fn() {
    const h = harness({
      settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true,
      getOrder: account({ orders: [{ id: 91, product_symbol: 'BTCUSD', side: 'sell', size: 50, order_type: 'limit_order', state: 'open', reduce_only: true }] }),
    });
    await h.bot.start();
    await h.tick();
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    eq(c.result.status, 'blocked');
    ok(h.plan('BTC').blockers.some((b) => /1 open BTCUSD order/.test(b)));
  } },

  // ---------------------------------------------------------------- stop / target validation
  { name: 'stop moves are checked against a fresh price, and automatic updates may only tighten the stop', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    const p = h.plan('BTC');
    eq(p.status, 'open');
    await h.bot.runAction({ type: 'move_sl', planId: p.id, price: 58000, automatic: true });
    eq(h.plan('BTC').stop_loss, 58500, 'automatic widening refused');
    ok(h.events().some((m) => /may only tighten the stop/.test(m)));
    await h.command('move_sl', { planId: p.id, price: 59500 });
    eq(h.plan('BTC').stop_loss, 58500, 'a long stop above the market is refused');
    ok(h.events().some((m) => /would trigger immediately/.test(m)));
    await h.command('move_sl', { planId: p.id, price: 58800 });
    eq(h.plan('BTC').stop_loss, 58800, 'a valid manual move is applied');
  } },
  { name: 'targets already passed by the market are refused', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    const p = h.plan('BTC');
    await h.command('set_tps', { planId: p.id, prices: [59000, 61000] });
    eq(h.plan('BTC').take_profits, p.take_profits, 'unchanged');
    ok(h.events().some((m) => /wrong side of the current price/.test(m)));
  } },

  // ---------------------------------------------------------------- kill switch
  { name: 'the kill switch reports plans it could not close instead of claiming everything closed', async fn() {
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: async () => null });
    h.db.tables.trade_plans = [liveBtcPlan()];
    await h.bot.start();
    const k = await h.command('kill_switch', { on: true });
    eq(k.status, 'done');
    eq(k.result.ok, false);
    eq(k.result.unresolved.length, 1);
    ok(/snapshot is unavailable/.test(k.result.unresolved[0].reason), k.result.unresolved[0].reason);
    ok(h.events().some((m) => /could NOT close 1 plan/.test(m) && /outside ARTHA were not touched/.test(m)));
    eq(h.sent.length, 0, 'no order was sent without a reconciled snapshot');
  } },
  { name: 'the kill switch confirms when every ARTHA plan was resolved (paper)', async fn() {
    const h = harness();
    await h.bot.start();
    await h.command('place_order', { asset: 'SOL', side: 'long', entry_type: 'market', stop_loss: 68, take_profits: [74], leverage: 5 });
    const k = await h.command('kill_switch', { on: true });
    eq([k.result.ok, k.result.unresolved.length], [true, 0]);
    ok(h.events().some((m) => /All ARTHA plans are closed or cancelled/.test(m)));
  } },
  { name: 'the kill switch closes contracts revealed when cancelling a partly filled live entry (second pass)', async fn() {
    const pos = { size: 0 };
    const fills = [];
    let cancelled = false;
    const entryOrder = () => ({ id: 5, product_id: MARKETS.BTC.productId, product_symbol: 'BTCUSD', side: 'buy', size: 10, unfilled_size: 10 - pos.size, average_fill_price: pos.size ? '59000' : null, state: cancelled ? 'cancelled' : 'open', client_order_id: 'arliveplaced1e' });
    const getOrder = async (path) => {
      if (path === '/v2/positions/margined') return pos.size ? [{ product_symbol: 'BTCUSD', size: pos.size, entry_price: '59000', unrealized_pnl: '0' }] : [];
      if (path === '/v2/orders') return cancelled ? [] : [entryOrder()];
      if (path === '/v2/wallet/balances') return [{ asset_symbol: 'USD', balance: '1000', available_balance: '1000' }];
      if (path === '/v2/positions') return { size: pos.size, entry_price: '59000' };
      if (path === '/v2/fills') return fills.slice();
      if (path === '/v2/orders/5') return entryOrder();
      return null;
    };
    const postOrder = async (_path, body) => {
      if (!body.reduce_only) throw new Error('only the reduce-only close is expected');
      pos.size -= body.size;
      fills.push({ product_id: MARKETS.BTC.productId, side: 'sell', size: String(body.size), price: '59100', commission: '0.12', order_id: 77 });
      return { id: 77, size: body.size, unfilled_size: 0, average_fill_price: '59100', state: 'closed' };
    };
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder, postOrder });
    // The resting entry fills 4 contracts just before the cancel lands.
    h.delta.del = async () => { pos.size = 4; cancelled = true; return {}; };
    h.db.tables.trade_plans = [liveBtcPlan({ id: 'live-placed-1', status: 'placed', entry_type: 'limit', entry_low: 58900, entry_high: 58900, entry_fill: null, orders: { entry: 5 } })];
    await h.bot.start();
    const k = await h.command('kill_switch', { on: true });
    eq([k.result.ok, k.result.unresolved.length], [true, 0], JSON.stringify(k.result));
    eq(h.plan('BTC').status, 'closed');
    eq(pos.size, 0, 'the partial fill was closed on the exchange');
    const close = h.sent.find((s) => s.body.reduce_only);
    eq(close.body.size, 4, 'only ARTHA’s own contracts were closed');
  } },

  // ---------------------------------------------------------------- reconciliation-loss alerts
  { name: 'losing live reconciliation with live exposure alerts the user once per outage, and on recovery', async fn() {
    const telegram = [];
    const notify = { configured: true, async send(_chat, text) { telegram.push(text); } };
    let healthy = false;
    const healthyAccount = account({ positions: [{ product_symbol: 'BTCUSD', size: 10, entry_price: '59000', unrealized_pnl: '0' }] });
    const getOrder = async (path) => {
      if (!healthy) throw Object.assign(new Error('Delta GET /v2/positions/margined: 503 Service Unavailable'), { status: 503 });
      return healthyAccount(path);
    };
    const h = harness({ settings: { mode: 'live', telegram_chat_id: '42' }, liveTrading: true, deltaAuthed: true, notify, getOrder });
    h.db.tables.trade_plans = [liveBtcPlan()];
    await h.bot.start();
    for (let i = 0; i < 14; i++) await h.tick(6000);
    eq(telegram.filter((t) => /cannot reconcile/.test(t)).length, 1, 'one alert per outage');
    ok(h.events().some((m) => /Live reconciliation has failed/.test(m)));
    healthy = true;
    await h.tick(6000);
    ok(telegram.some((t) => /reconciliation restored/.test(t)), 'recovery is announced');
    eq(h.plan('BTC').status, 'open', 'the plan itself was never touched');
  } },

  // ---------------------------------------------------------------- hedge ids
  { name: 'a second live hedge on the same plan never reuses the first hedge’s client order ids', async fn() {
    let oid = 900;
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain: syntheticChain('BTC', 59100, { nowMs: T0 }), liveTrading: true, deltaAuthed: true,
      postOrder: async (_path, body) => ({ id: ++oid, size: body.size, unfilled_size: 0, state: 'closed', average_fill_price: '12.5' }),
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-cycle-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    const first = await h.bot.attachHedge(plan, { force: true });
    eq(first.hedge.status, 'open');
    const sold = await h.bot.settleHedge(first, 'manual');
    eq(sold.hedge.status, 'closed');
    const second = await h.bot.attachHedge(sold, { force: true });
    eq(second.hedge.status, 'open');
    const ids = h.sent.map((s) => s.body.client_order_id);
    eq(ids.length, 3);
    eq(new Set(ids).size, ids.length, `hedge client ids must be unique: ${ids.join(', ')}`);
    ok(ids.every((id) => id.length <= 32), 'Delta 32-character limit');
  } },
];

export default { name: 'trade-safety-worker', tests };
