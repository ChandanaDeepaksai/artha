// Tests for Artha Trade core: risk engine, decision engine, paper broker, options, hedges, stats and signing.
import { eq, ok, near } from './assert.js';
import { DEFAULT_RISK, entryRef, sizePosition, liquidationPrice, rewardRisk, checkPlan } from '../public/trade/js/core/risk.js';
import { buildPlan, onTweet, resolveTarget, describeAction, isAutoTradingEnabled, isAutoUpdateEnabled } from '../public/trade/js/core/engine.js';
import { paperExecute, paperStep, paperClose, applyAction, unrealizedPnl } from '../public/trade/js/core/paper.js';
import { parseOptionSymbol, blackScholes, payoffAt, strategyMetrics, suggestHedge, buildStrategy } from '../public/trade/js/core/options.js';
import { chainRows, groupChain, syntheticChain, planHedge, makeHedge, closeHedge, hedgeMark, hedgeNeedsClose, wantsHedge } from '../public/trade/js/core/hedge.js';
import { tradeStats, dailyPnl } from '../public/trade/js/core/stats.js';
import { signRequest, buildQuery } from '../public/trade/js/core/delta-sign.js';
import { roundToTick, fmtPrice, normCandles, normTicker, normCompactTicker, normMarkPrice } from '../public/trade/js/core/markets.js';

const NOW = '2026-11-28T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const settings = (over = {}) => ({
  bot_enabled: true, auto_execute: true, mode: 'paper', kill_switch: false,
  sources: [{ handle: 'alpha', enabled: true, auto: true }, { handle: 'beta', enabled: true, auto: false }],
  risk: { ...DEFAULT_RISK }, ...over,
});
const longBtc = (over = {}) => ({
  kind: 'trade_plan', symbol: 'BTC', side: 'long', entry: { type: 'zone', low: 59000, high: 59200 }, stopLoss: 58500,
  takeProfits: [60500, 60000], leverage: 5, confidence: 0.9, summary: 'Long BTC 59000–59200', issues: [], ...over,
});
const tweet = (author = 'alpha', extra = {}) => ({ tweet_id: 't1', author, ...extra });
const openPlan = (over = {}) => ({
  id: 'p1', status: 'open', author: 'alpha', asset: 'BTC', side: 'long', entry_type: 'zone', entry_low: 59000, entry_high: 59200,
  entry_fill: 59100, stop_loss: 58500, take_profits: [60000], size_contracts: 10, remaining: 10, tp_index: 0, fills: [], realized_pnl: 0, fees: 0,
  created_at: NOW, ...over,
});
const solPlan = (over = {}) => ({
  id: 's1', asset: 'SOL', side: 'long', entry_type: 'market', status: 'open', entry_fill: 100, size_contracts: 10, remaining: 10,
  stop_loss: 95, take_profits: [110, 120], tp_index: 0, fills: [{ type: 'entry', price: 100, contracts: 10, fee: 0 }], realized_pnl: 0, fees: 0, created_at: NOW, ...over,
});

const tests = [
  // ---------------------------------------------------------------- risk
  { name: 'sizePosition sizes by risk and caps by notional', fn() {
    const z = sizePosition({ equity: 10000, riskPct: 1, entry: 60000, stop: 59400, contractValue: 0.001, leverage: 5, maxLeverage: 10, maxNotional: 5000 });
    eq(z.contracts, 83);
    eq(z.capped, 'notional');
    near(z.notional, 4980, 1e-6);
    near(z.margin, 996, 1e-6);
    near(z.riskUsd, 49.8, 1e-6);
    const u = sizePosition({ equity: 10000, riskPct: 1, entry: 60000, stop: 59400, contractValue: 0.001, leverage: 5, maxLeverage: 10, maxNotional: 0 });
    eq(u.contracts, 166);
    eq(u.capped, null);
  } },
  { name: 'sizePosition without a stop sizes by margin and says so', fn() {
    const z = sizePosition({ equity: 10000, riskPct: 2, entry: 100, stop: null, contractValue: 1, leverage: 3, maxLeverage: 10 });
    eq(z.contracts, 6);
    eq(z.riskUsd, null);
    ok(z.issues.some((i) => /No stop loss/.test(i)), 'issue noted');
    eq(sizePosition({ equity: 0, riskPct: 1, entry: 100, stop: 90, contractValue: 1 }).contracts, 0);
  } },
  { name: 'entryRef: market, zone middle and best edge', fn() {
    const z = { entry_type: 'zone', entry_low: 100, entry_high: 110 };
    eq(entryRef({ ...z, side: 'long' }, 105, 'mid'), 105);
    eq(entryRef({ ...z, side: 'long' }, 105, 'edge'), 100);
    eq(entryRef({ ...z, side: 'short' }, 105, 'edge'), 110);
    eq(entryRef({ entry_type: 'market', side: 'long' }, 123), 123);
  } },
  { name: 'liquidation price and reward:risk', fn() {
    near(liquidationPrice('long', 100, 10), 90.5, 1e-9);
    near(liquidationPrice('short', 100, 10), 109.5, 1e-9);
    eq(rewardRisk({ stop_loss: 95, take_profits: [110, 120] }, 100), [2, 4]);
    eq(rewardRisk({ stop_loss: null, take_profits: [110] }, 100), []);
  } },
  { name: 'checkPlan passes a clean plan and blocks bad ones', fn() {
    const plan = { id: 'x', asset: 'BTC', side: 'long', entry_type: 'zone', entry_low: 59000, entry_high: 59200, stop_loss: 58500, take_profits: [60000], leverage: 5 };
    const ctx = { settings: settings(), price: 59100, openPlans: [], equity: 10000, dailyPnl: 0 };
    eq(checkPlan(plan, ctx).ok, true);
    ok(checkPlan({ ...plan, stop_loss: 59500 }, ctx).blockers.some((b) => /not below the entry/.test(b)), 'SL above entry');
    ok(checkPlan(plan, { ...ctx, settings: settings({ kill_switch: true }) }).blockers.includes('Kill switch is on'), 'kill switch');
    ok(checkPlan(plan, { ...ctx, price: 59600 }).blockers.some((b) => /not chasing/.test(b)), 'no chasing');
    ok(checkPlan({ ...plan, stop_loss: null }, ctx).blockers.includes('No stop loss in the plan'), 'needs SL');
    const three = [1, 2, 3].map((i) => ({ id: `o${i}`, status: 'open', asset: 'ETH', side: 'long' }));
    ok(checkPlan(plan, { ...ctx, openPlans: three }).blockers.some((b) => /max 3/.test(b)), 'max positions');
    ok(checkPlan(plan, { ...ctx, dailyPnl: -400 }).blockers.some((b) => /Daily loss limit/.test(b)), 'daily loss');
    ok(checkPlan(plan, { ...ctx, analysis: { confidence: 0.5 }, auto: true }).blockers.some((b) => /confidence/.test(b)), 'confidence when auto');
    eq(checkPlan(plan, { ...ctx, analysis: { confidence: 0.5 }, auto: false }).ok, true, 'manual approval ignores confidence');
    ok(checkPlan({ ...plan, asset: 'DOGE' }, ctx).blockers.some((b) => /not tradable/.test(b)), 'unknown asset');
    const liveOpen = [{ id: 'l1', status: 'open', asset: 'BTC', side: 'long', mode: 'live' }];
    ok(checkPlan(plan, { ...ctx, settings: settings({ mode: 'live' }), openPlans: liveOpen }).blockers.some((b) => /one live plan per asset/.test(b)), 'live: one plan per market');
    eq(checkPlan(plan, { ...ctx, openPlans: liveOpen.map((p) => ({ ...p, mode: 'paper' })) }).ok, true, 'paper may stack');
  } },

  // ---------------------------------------------------------------- engine
  { name: 'buildPlan rounds to tick, sorts targets and sizes', fn() {
    const { plan } = buildPlan(longBtc({ entry: { type: 'limit', low: 59000.3, high: 59000.3 } }), { settings: settings(), price: 59100, equity: 10000, now: NOW });
    eq(plan.entry_low, 59000.5);
    eq(plan.take_profits, [60000, 60500]);
    eq(plan.status, 'pending_approval');
    eq(plan.leverage, 5);
    ok(plan.size_contracts > 0, 'sized');
    const s = buildPlan(longBtc({ side: 'short', stopLoss: 60000, takeProfits: [57000, 58000] }), { settings: settings(), price: 59100, equity: 10000 }).plan;
    eq(s.take_profits, [58000, 57000]);
  } },
  { name: 'onTweet ignores accounts you do not follow', fn() {
    eq(onTweet({ tweet: tweet('stranger'), analysis: longBtc(), settings: settings(), price: 59100, equity: 10000 }).decision, 'ignored');
  } },
  { name: 'automatic trading requires explicit global and source opt-in', fn() {
    const st = settings();
    eq(isAutoTradingEnabled(st, st.sources[0]), true);
    eq(isAutoTradingEnabled(settings({ auto_execute: false }), st.sources[0]), false);
    eq(isAutoTradingEnabled(settings({ bot_enabled: false }), st.sources[0]), false);
    eq(isAutoTradingEnabled(settings({ kill_switch: true }), st.sources[0]), false);
    eq(isAutoTradingEnabled(st, { ...st.sources[0], auto: false }), false);
    eq(isAutoTradingEnabled(st, { handle: 'alpha', enabled: true }), false, 'missing source opt-in defaults off');
    eq(isAutoUpdateEnabled(st, st.sources[0]), true);
    eq(isAutoUpdateEnabled(settings({ risk: { ...DEFAULT_RISK, follow_updates: false } }), st.sources[0]), false);
  } },
  { name: 'onTweet auto-executes a clean plan from an auto source', fn() {
    const r = onTweet({ tweet: tweet(), analysis: longBtc(), settings: settings(), plans: [], price: 59100, equity: 10000, now: NOW });
    eq(r.decision, 'plan_created');
    eq(r.plan.status, 'approved');
    eq(r.actions, [{ type: 'execute', planId: r.plan.id }]);
    eq(r.plan.author, 'alpha');
  } },
  { name: 'onTweet asks for approval from manual sources or when the bot is off', fn() {
    eq(onTweet({ tweet: tweet('beta'), analysis: longBtc(), settings: settings(), price: 59100, equity: 10000 }).decision, 'pending_approval');
    eq(onTweet({ tweet: tweet(), analysis: longBtc(), settings: settings({ bot_enabled: false }), price: 59100, equity: 10000 }).decision, 'pending_approval');
    eq(onTweet({ tweet: tweet(), analysis: longBtc(), settings: settings({ auto_execute: false }), price: 59100, equity: 10000 }).decision, 'pending_approval');
  } },
  { name: 'onTweet blocks plans that break the risk rules', fn() {
    const r = onTweet({ tweet: tweet(), analysis: longBtc({ stopLoss: null }), settings: settings(), price: 59100, equity: 10000 });
    eq(r.decision, 'blocked');
    ok(r.plan.blockers.includes('No stop loss in the plan'));
    eq(r.actions.length, 0);
    eq(onTweet({ tweet: tweet(), analysis: { kind: 'commentary', summary: 'Bullish' }, settings: settings() }).decision, 'commentary');
  } },
  { name: 'cancel cancels a resting order and closes a filled one', fn() {
    const upd = { kind: 'update', symbol: 'BTC', update: { action: 'cancel' } };
    const resting = onTweet({ tweet: tweet(), analysis: upd, settings: settings(), plans: [openPlan({ status: 'placed', entry_fill: null })], price: 59100 });
    eq(resting.decision, 'update_applied');
    eq(resting.actions[0], { type: 'cancel', planId: 'p1', reason: 'Author cancelled' });
    const filled = onTweet({ tweet: tweet(), analysis: upd, settings: settings(), plans: [openPlan()], price: 59100 });
    eq(filled.actions[0], { type: 'close', planId: 'p1', percent: 100, reason: 'Author cancelled' });
  } },
  { name: 'stop moves are guarded and breakeven uses the fill price', fn() {
    const bad = onTweet({ tweet: tweet(), analysis: { kind: 'update', symbol: 'BTC', update: { action: 'move_sl', value: 59500 } }, settings: settings(), plans: [openPlan()], price: 59000 });
    eq(bad.decision, 'ignored');
    eq(bad.events[0].kind, 'risk');
    const be = onTweet({ tweet: tweet(), analysis: { kind: 'update', symbol: 'BTC', update: { action: 'breakeven' } }, settings: settings(), plans: [openPlan()], price: 59400 });
    eq(be.decision, 'update_applied');
    eq(be.actions[0].type, 'move_sl');
    eq(be.actions[0].price, 59100);
    const part = onTweet({ tweet: tweet(), analysis: { kind: 'update', symbol: 'BTC', update: { action: 'partial_close', percent: 50 } }, settings: settings(), plans: [openPlan()], price: 59400 });
    eq(part.actions[0], { type: 'close', planId: 'p1', percent: 50, reason: 'Author took 50% off' });
  } },
  { name: 'with follow-updates off, updates wait for approval', fn() {
    const st = settings({ risk: { ...DEFAULT_RISK, follow_updates: false } });
    const r = onTweet({ tweet: tweet(), analysis: { kind: 'update', symbol: 'BTC', update: { action: 'cancel' } }, settings: st, plans: [openPlan({ status: 'placed' })], price: 59100 });
    eq(r.decision, 'update_pending');
    eq(r.pendingUpdate.type, 'cancel');
    ok(/Cancel long BTC/.test(describeAction(r.pendingUpdate, r.plan)));
  } },
  { name: 'resolveTarget: reply, symbol, ambiguity', fn() {
    const plans = [openPlan({ id: 'b', asset: 'BTC', tweet_id: 'tw-b' }), openPlan({ id: 'e', asset: 'ETH', created_at: '2026-11-28T11:00:00Z' })];
    eq(resolveTarget({ update: { action: 'cancel' } }, plans, { author: 'alpha' }), null, 'ambiguous without a symbol');
    eq(resolveTarget({ symbol: 'ETH', update: { action: 'cancel' } }, plans, { author: 'alpha' }).id, 'e');
    eq(resolveTarget({ update: { action: 'cancel' } }, plans, { author: 'alpha', in_reply_to_id: 'tw-b' }).id, 'b', 'reply wins');
    eq(resolveTarget({ symbol: 'BTC', update: { action: 'cancel' } }, plans, { author: 'beta' }), null, 'other authors are not touched');
  } },

  // ---------------------------------------------------------------- paper broker
  { name: 'paper market entry fills with slippage and taker fee', fn() {
    const r = paperExecute({ asset: 'BTC', side: 'long', entry_type: 'market', size_contracts: 10, fills: [], realized_pnl: 0, fees: 0, created_at: NOW }, 60000, DEFAULT_RISK, NOW);
    eq(r.plan.status, 'open');
    near(r.plan.entry_fill, 60030, 1e-9);
    eq(r.plan.fees, 0.3);
    eq(r.plan.realized_pnl, -0.3);
    eq(r.events[0].kind, 'fill');
  } },
  { name: 'paper limit order rests, then fills at its level with maker fee', fn() {
    const placed = paperExecute({ asset: 'BTC', side: 'long', entry_type: 'limit', entry_low: 59000, entry_high: 59000, size_contracts: 10, fills: [], realized_pnl: 0, fees: 0, created_at: NOW }, 59200, DEFAULT_RISK, NOW).plan;
    eq(placed.status, 'placed');
    eq(paperStep(placed, { high: 59300, low: 59050, close: 59100 }, DEFAULT_RISK, NOW).plan.status, 'placed');
    const filled = paperStep(placed, { high: 59300, low: 58950, close: 59100 }, DEFAULT_RISK, NOW).plan;
    eq(filled.status, 'open');
    eq(filled.entry_fill, 59000);
    eq(filled.fees, 0.12);
  } },
  { name: 'TP1 takes 50%, moves the stop to breakeven, then a breakeven stop closes the rest', fn() {
    let r = paperStep(solPlan(), { high: 111, low: 101, close: 108 }, DEFAULT_RISK, NOW);
    eq(r.plan.remaining, 5);
    eq(r.plan.tp_index, 1);
    eq(r.plan.stop_loss, 100);
    eq(r.plan.realized_pnl, 49.89);
    ok(r.events.some((e) => /TP1/.test(e.message)), 'TP1 event');
    r = paperStep(r.plan, { high: 104, low: 99.5, close: 100 }, DEFAULT_RISK, NOW);
    eq(r.plan.status, 'closed');
    eq(r.plan.close_reason, 'breakeven_stop');
    eq(r.plan.realized_pnl, 49.64);
  } },
  { name: 'a bar touching both stop and target counts as a stop (conservative)', fn() {
    const r = paperStep(solPlan({ take_profits: [110] }), { high: 112, low: 94, close: 100 }, DEFAULT_RISK, NOW);
    eq(r.plan.status, 'closed');
    eq(r.plan.close_reason, 'stop_loss');
    eq(r.plan.exit_price, 95);
  } },
  { name: 'unfilled entries expire; manual closes are partial or full', fn() {
    const old = { asset: 'BTC', side: 'long', entry_type: 'limit', entry_low: 50000, entry_high: 50000, status: 'placed', size_contracts: 10, fills: [], created_at: '2026-11-28T04:00:00Z' };
    eq(paperStep(old, { high: 59300, low: 59000, close: 59100 }, DEFAULT_RISK, NOW).plan.status, 'expired');
    const half = paperClose(solPlan(), 104, 50, 'manual_close', DEFAULT_RISK, NOW).plan;
    eq(half.remaining, 5);
    eq(half.status, 'open');
    const all = applyAction(solPlan(), { type: 'close', percent: 100, reason: 'Author closed' }, 104, DEFAULT_RISK, NOW).plan;
    eq(all.status, 'closed');
    eq(all.close_reason, 'author_closed');
    eq(applyAction(solPlan({ status: 'placed' }), { type: 'cancel', reason: 'manual' }, 104, DEFAULT_RISK, NOW).plan.status, 'cancelled');
  } },
  { name: 'unrealized P&L for longs and shorts', fn() {
    eq(unrealizedPnl(solPlan(), 105), 50);
    eq(unrealizedPnl(solPlan({ side: 'short' }), 105), -50);
    eq(unrealizedPnl(solPlan({ status: 'closed' }), 105), 0);
  } },

  // ---------------------------------------------------------------- options & hedges
  { name: 'parseOptionSymbol reads Delta option symbols', fn() {
    eq(parseOptionSymbol('C-BTC-58200-011226'), { type: 'call', asset: 'BTC', strike: 58200, expiry: '2026-12-01T12:00:00Z' });
    eq(parseOptionSymbol('P-ETH-1650-291126').type, 'put');
    eq(parseOptionSymbol('BTCUSD'), null);
  } },
  { name: 'Black-Scholes satisfies put-call parity and sane deltas', fn() {
    const a = { S: 60000, K: 58000, T: 7 / 365, sigma: 0.6 };
    const c = blackScholes({ type: 'call', ...a });
    const p = blackScholes({ type: 'put', ...a });
    near(c.price - p.price, 2000, 1e-6);
    ok(c.delta > 0.5 && c.delta < 1, 'ITM call delta');
    near(p.delta, c.delta - 1, 1e-12);
    eq(blackScholes({ type: 'put', S: 90, K: 100, T: 0, sigma: 0.5 }).price, 10, 'intrinsic at expiry');
  } },
  { name: 'payoff of futures + protective put has a floor', fn() {
    const legs = [{ kind: 'future', side: 'long', qty: 1, entry: 100 }, { kind: 'put', side: 'long', qty: 1, strike: 95, premium: 2 }];
    eq(payoffAt(legs, 80), -7);
    eq(payoffAt(legs, 60), -7);
    eq(payoffAt(legs, 120), 18);
  } },
  { name: 'long straddle metrics: unlimited upside, premium at risk, two breakevens', fn() {
    const expiry = new Date(Date.now() + 7 * 864e5).toISOString();
    const legs = [{ kind: 'call', side: 'long', qty: 1, strike: 100, premium: 5, iv: 0.5, expiry }, { kind: 'put', side: 'long', qty: 1, strike: 100, premium: 5, iv: 0.5, expiry }];
    const m = strategyMetrics(legs, 100);
    eq(m.maxProfit, Infinity);
    near(m.maxLoss, -10, 1e-9);
    eq(m.breakevens.length, 2);
    near(m.breakevens[0], 90, 0.01);
    near(m.breakevens[1], 110, 0.01);
    near(m.netPremium, -10, 1e-9);
    near(m.netDelta, 0, 0.1);
  } },
  { name: 'buildStrategy presets produce the right legs', fn() {
    const pick = (type, strike) => ({ symbol: `${type}-${Math.round(strike)}`, premium: 10, iv: 0.5, expiry: '2026-12-05T12:00:00Z', strike: Math.round(strike) });
    const col = buildStrategy('collar', { spot: 100, qty: 1, chainPick: pick, futureEntry: 100 });
    eq(col.map((l) => `${l.side} ${l.kind}`), ['long future', 'long put', 'short call']);
    eq(buildStrategy('bear_put_spread', { spot: 100, qty: 1, chainPick: pick }).map((l) => `${l.side} ${l.kind}`), ['long put', 'short put']);
    eq(buildStrategy('nope', { spot: 100, qty: 1, chainPick: pick }), []);
  } },
  { name: 'suggestHedge picks a put near the stop on the nearest expiry ≥ 20h away', fn() {
    const chain = [
      { symbol: 'P-BTC-59000-281126', mark_price: '50' }, // today 12:00 — only 2h away
      { symbol: 'P-BTC-59000-291126', mark_price: '210' },
      { symbol: 'P-BTC-58000-291126', mark_price: '120' },
      { symbol: 'P-BTC-59000-301126', mark_price: '300' },
      { symbol: 'C-BTC-61000-291126', mark_price: '150' },
    ];
    const plan = { asset: 'BTC', side: 'long', entry_fill: 60000, size_contracts: 50, stop_loss: 59000 };
    const h = suggestHedge(plan, chain, { budgetPct: 0.5, equity: 10000, strikeAt: 'stop', nowMs: NOW_MS });
    eq(h.symbol, 'P-BTC-59000-291126');
    eq(h.contracts, 50);
    near(h.cost, 10.5, 1e-9);
    eq(h.withinBudget, true);
    eq(suggestHedge({ ...plan, side: 'short', stop_loss: 61000 }, chain, { nowMs: NOW_MS }).symbol, 'C-BTC-61000-291126');
    eq(suggestHedge({ ...plan, asset: 'SOL' }, chain, { nowMs: NOW_MS }), null, 'no options on SOL');
  } },
  { name: 'synthetic chain looks like Delta and groups by expiry', fn() {
    const raw = syntheticChain('BTC', 60000, { nowMs: NOW_MS });
    const rows = chainRows(raw);
    ok(rows.length > 50, 'many rows');
    ok(rows.every((r) => r.mark > 0 && Date.parse(r.expiry) > NOW_MS), 'priced and in the future');
    const groups = groupChain(rows);
    ok(groups.length >= 4, `expiries: ${groups.length}`);
    const atm = groups[0].rows.find((r) => r.strike === 60000);
    ok(atm.call && atm.put, 'both sides');
    near(atm.call.delta, 0.5, 0.1);
    eq(syntheticChain('SOL', 70, { nowMs: NOW_MS }), []);
  } },
  { name: 'chainRows normalises IV given in percent or fraction', fn() {
    eq(chainRows([{ symbol: 'C-BTC-60000-291126', mark_price: '100', quotes: { mark_iv: '55.5' } }])[0].iv, 0.555);
    eq(chainRows([{ symbol: 'C-BTC-60000-291126', mark_price: '100', quotes: { mark_iv: '0.6' } }])[0].iv, 0.6);
    eq(chainRows([{ symbol: 'BTCUSD', mark_price: '1' }]).length, 0);
  } },
  { name: 'hedge lifecycle: budget, buy, mark, close', fn() {
    const chain = [{ symbol: 'P-BTC-59000-291126', mark_price: '210' }];
    const plan = { id: 'h1', asset: 'BTC', side: 'long', entry_fill: 60000, size_contracts: 50, stop_loss: 59000, status: 'open' };
    ok(/over your/.test(planHedge(plan, chain, { hedgeSettings: { enabled: true, budget_pct: 0.01, strike: 'stop' }, equity: 10000, nowMs: NOW_MS }).skip), 'over budget');
    const { suggestion } = planHedge(plan, chain, { hedgeSettings: { enabled: true, budget_pct: 0.01 }, equity: 10000, nowMs: NOW_MS, force: true });
    const h = makeHedge(suggestion, { asset: 'BTC', mode: 'paper', now: NOW });
    eq(h.status, 'open');
    eq(h.cost, 10.5);
    eq(hedgeMark(h, { chain: [{ symbol: h.symbol, mark_price: '400' }] }), 400);
    const closed = closeHedge(h, 400, { now: NOW });
    eq(closed.pnl, 9.5);
    eq(closed.hedge.status, 'closed');
    eq(hedgeMark({ ...h, expiry: '2026-11-01T12:00:00Z' }, { spot: 58000, nowMs: NOW_MS }), 1000, 'intrinsic after expiry');
    ok(planHedge({ ...plan, asset: 'XRP' }, chain, {}).skip, 'XRP has no options');
  } },
  { name: 'hedge triggers: open on fill, close when the position ends', fn() {
    const on = { enabled: true };
    eq(wantsHedge({ status: 'placed' }, { status: 'open', asset: 'BTC' }, on), true);
    eq(wantsHedge({ status: 'open' }, { status: 'open', asset: 'BTC' }, on), false, 'already open');
    eq(wantsHedge({ status: 'placed' }, { status: 'open', asset: 'XRP' }, on), false, 'no options');
    eq(wantsHedge({ status: 'placed' }, { status: 'open', asset: 'BTC' }, { enabled: false }), false, 'disabled');
    eq(wantsHedge({ status: 'placed' }, { status: 'open', asset: 'BTC', hedge: { status: 'open' } }, on), false, 'already hedged');
    const h = { status: 'open', expiry: '2026-12-01T12:00:00Z' };
    eq(hedgeNeedsClose({ status: 'closed', hedge: h }, NOW_MS), true);
    eq(hedgeNeedsClose({ status: 'open', hedge: h }, NOW_MS), false);
    eq(hedgeNeedsClose({ status: 'open', hedge: { ...h, expiry: '2026-11-27T12:00:00Z' } }, NOW_MS), true, 'expired');
  } },

  // ---------------------------------------------------------------- stats, signing, markets
  { name: 'tradeStats: win rate, profit factor, drawdown, R and groups', fn() {
    const mk = (pnl, author, i) => ({ id: `c${i}`, status: 'closed', realized_pnl: pnl, risk_usd: 50, author, asset: i % 2 ? 'ETH' : 'BTC', side: 'long', closed_at: `2026-11-2${i}T10:00:00Z` });
    const s = tradeStats([mk(100, 'alpha', 1), mk(-50, 'alpha', 2), mk(30, 'beta', 3), mk(-20, null, 4)], { startEquity: 1000 });
    eq(s.trades, 4);
    eq(s.winRate, 0.5);
    eq(s.totalPnl, 60);
    near(s.profitFactor, 130 / 70, 1e-9);
    near(s.maxDrawdown, 50 / 1100, 1e-9);
    near(s.avgR, 0.3, 1e-9);
    eq(s.bySource['@alpha'].trades, 2);
    eq(s.bySource['@beta'].pnl, 30);
    eq(s.best, 100);
    eq(s.worst, -50);
  } },
  { name: 'dailyPnl groups realized fills by day and subtracts entry fees', fn() {
    const d = dailyPnl([{ fills: [{ type: 'entry', fee: 1, at: '2026-11-27T09:00:00Z' }, { type: 'take_profit', pnl: 40, at: '2026-11-27T12:00:00Z' }, { type: 'stop_loss', pnl: -10, at: '2026-11-28T01:00:00Z' }] }]);
    eq(d, { '2026-11-27': 39, '2026-11-28': -10 });
  } },
  { name: 'Delta request signing matches the reference HMAC', async fn() {
    eq(buildQuery({ product_id: 1, state: 'open' }), '?product_id=1&state=open');
    eq(buildQuery({ a: null, b: '' }), '');
    const { signature, timestamp } = await signRequest({ secret: '7b6f39dcf660ec1c7c664f612c60410a2bd0c258416b498bf0311f94228f', method: 'get', path: '/v2/orders', query: '?product_id=1&state=open', timestamp: 1542110948 });
    eq(timestamp, '1542110948');
    eq(signature, '4e38dda3e6477092f360ba70399266d8145630b22bcc34c0ec7f804d5746877a');
  } },
  { name: 'market helpers: ticks, formatting, candles, tickers', fn() {
    eq(roundToTick(59000.3, 0.5), 59000.5);
    eq(roundToTick(0.94567, 0.0001), 0.9457);
    eq(fmtPrice('BTC', 59000.5), '59,000.5');
    eq(fmtPrice('XRP', 0.9405), '0.9405');
    eq(fmtPrice('BTC', null), '—');
    eq(normCandles([{ time: 120, open: '2', high: '3', low: '1', close: '2.5', volume: '7' }, { time: 60, open: '1', high: '2', low: '0.5', close: '2', volume: null }]).map((c) => [c.time, c.close, c.volume]), [[60, 2, 0], [120, 2.5, 7]]);
    const t = normTicker({ symbol: 'BTCUSD', mark_price: '60600', close: '60600', open: '60000', funding_rate: '0.01', quotes: { best_bid: '60599.5', best_ask: '60600' } });
    near(t.change, 0.01, 1e-12);
    eq(t.funding, 0.01);
    eq(t.bid, 60599.5);
  } },
  { name: 'Delta public socket: compact ticker and mark_price messages (the format live in Nov 2026)', fn() {
    // Captured from wss://public-socket.india.delta.exchange (channel "ticker"; "v2/ticker" now answers "subscription forbidden").
    const msg = { type: 'ticker', sy: 'BTCUSD', ts: 1796041498865684, sp: '59300.2', d: [{ s: 'BTCUSD', i: 27, m: '59272.04554872', m24hc: '0.5377',
      ohlc: [58959.5, 60960.0, 58680.0, 59272.0], oi: ['787726', '6340729.1700'], q: ['59272', '6057', '59271.5', '2129', null],
      to: [1060698761.0949991, 1060698761.0949991], g: [null, null, null, null, null] }] };
    const t = normCompactTicker(msg);
    eq(t.symbol, 'BTCUSD');
    near(t.mark, 59272.04554872, 1e-9);
    eq([t.open, t.high, t.low, t.last], [58959.5, 60960, 58680, 59272]);
    near(t.change, 59272 / 58959.5 - 1, 1e-12);
    near(t.volumeUsd, 1060698761.095, 0.01);
    near(t.oiUsd, 787726 * 0.001 * 59272.04554872, 0.01); // contracts × 0.001 BTC × mark
    eq([t.bid, t.ask], [59271.5, 59272]);
    eq(t.funding, undefined, 'funding is not in the compact ticker (REST fills it)');
    eq(normCompactTicker({ type: 'ticker', sy: 'BTCUSD', d: [] }), null);
    eq(normCompactTicker({ type: 'ticker', sy: 'BTCUSD', d: [{ s: 'BTCUSD' }] }), null, 'no price → ignored');
    const sol = normCompactTicker({ type: 'ticker', sy: 'SOLUSD', d: [{ s: 'SOLUSD', m: '71.2', ohlc: [70.286, 72.887, 69.735, 71.205], oi: ['1000'], q: ['71.216', '723', '71.205', '279'] }] });
    near(sol.oiUsd, 1000 * 1 * 71.2, 1e-9);
    eq(normMarkPrice({ type: 'mark_price', sy: 'MARK:BTCUSD', p: '59412.15995496', ts: 1796042074725803 }), { symbol: 'BTCUSD', mark: 59412.15995496 });
    eq(normMarkPrice({ type: 'mark_price', sy: 'MARK:ETHUSD', p: 'oops' }), null);
  } },
];

export default { name: 'trade-core', tests };
