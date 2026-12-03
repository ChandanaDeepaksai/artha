// End-to-end tests for the trading worker (worker/bot.js) with in-memory fakes for Supabase, Delta and X.
import { eq, ok, near } from './assert.js';
import { createBot } from '../worker/bot.js';
import { syntheticChain } from '../public/trade/js/core/hedge.js';
import { MARKETS } from '../public/trade/js/core/markets.js';

const T0 = Date.parse('2026-11-28T10:00:00Z');
const quiet = { info() {}, warn() {}, error() {} };
const clone = (x) => JSON.parse(JSON.stringify(x));

/** Just enough PostgREST semantics for bot.js: eq / gte / in / not.in filters, json ->> paths, order, limit, upsert. */
export function fakeDb() {
  const tables = {};
  let seq = 0;
  const t = (n) => (tables[n] ||= []);
  const field = (row, key) => {
    if (key.includes('->>')) { const [a, b] = key.split('->>'); return row[a] && row[a][b] != null ? String(row[a][b]) : null; }
    return row[key];
  };
  const match = (row, q) => Object.entries(q).every(([k, v]) => {
    if (['select', 'order', 'limit'].includes(k)) return true;
    const val = field(row, k);
    const s = String(v);
    if (s.startsWith('eq.')) return String(val) === s.slice(3);
    if (s.startsWith('gte.')) return val != null && String(val) >= s.slice(4);
    if (s.startsWith('in.(')) return s.slice(4, -1).split(',').includes(String(val));
    if (s.startsWith('not.in.(')) return !s.slice(8, -1).split(',').includes(String(val));
    throw new Error(`fakeDb: unsupported filter ${k}=${s}`);
  });
  return {
    tables,
    async select(table, q = {}) {
      let rows = t(table).filter((r) => match(r, q));
      if (q.order) { const [col, dir] = q.order.split('.'); rows = rows.slice().sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === 'desc' ? -1 : 1)); }
      if (q.limit) rows = rows.slice(0, Number(q.limit));
      return clone(rows);
    },
    async insert(table, rows, { upsert = false, onConflict } = {}) {
      const out = [];
      for (const r0 of Array.isArray(rows) ? rows : [rows]) {
        const r = { created_at: new Date(T0).toISOString(), ...clone(r0) };
        if (!r.id && table !== 'trade_settings' && table !== 'trade_state') r.id = `${table}-${++seq}`;
        const keys = (onConflict || 'id').split(',');
        const i = upsert ? t(table).findIndex((x) => keys.every((k) => x[k] === r[k])) : -1;
        if (i >= 0) t(table)[i] = { ...t(table)[i], ...r }; else t(table).push(r);
        out.push(clone(i >= 0 ? t(table)[i] : r));
      }
      return Array.isArray(rows) ? out : out[0];
    },
    async update(table, q, patch) {
      const rows = t(table).filter((r) => match(r, q));
      for (const r of rows) Object.assign(r, clone(patch));
      return clone(rows);
    },
  };
}

export function harness({ settings = {}, prices = { BTC: 59100, ETH: 1650, XRP: 0.94, SOL: 70.6 }, chain = [], liveTrading = false, deltaAuthed = false, postOrder = async () => { throw new Error('live orders are not allowed in tests'); }, getOrder = async () => null, notify = { configured: false }, candles = async () => [] } = {}) {
  const db = fakeDb();
  db.tables.trade_settings = [{
    user_id: 'u1', bot_enabled: true, mode: 'paper', auto_execute: true, kill_switch: false,
    sources: [{ handle: 'alpha', enabled: true, auto: true }, { handle: 'beta', enabled: true, auto: false }],
    risk: {}, hedge: { enabled: false, budget_pct: 0.5, strike: 'stop' }, paper_equity: 10000, paper_start_equity: 10000,
    fx_usd_inr: 88, sync_to_artha: true, ...settings,
  }];
  const px = { ...prices };
  const sent = [];
  const delta = {
    env: 'testnet', authed: deltaAuthed,
    async tickers() { return Object.fromEntries(Object.entries(px).map(([a, p]) => [a, { mark_price: String(p), close: String(p) }])); },
    async candles(...args) { return candles(...args); },
    async optionChain() { return chain; },
    async refreshProducts() { if (h.productsFail) throw new Error('products unavailable'); for (const m of Object.values(MARKETS)) m.verifiedEnv = 'testnet'; return MARKETS; },
    async get(path, q) { return getOrder(path, q); },
    async post(path, body) { sent.push({ path, body }); return postOrder(path, body); },
  };
  const queue = [];
  const x = { configured: true, async recentFromUsers() { const tweets = queue.splice(0); return { tweets, newestId: tweets.length ? tweets[tweets.length - 1].id : null }; } };
  let clock = T0;
  let id = 1000;
  const bot = createBot({ db, delta, x, llm: null, notify, userId: 'u1', liveTrading, pollSeconds: 5, log: quiet, now: () => new Date(clock) });
  const h = {
    db, bot, px, sent, delta,
    post(author, text, extra = {}) { queue.push({ id: String(++id), author, text, created_at: new Date(clock).toISOString(), url: null, in_reply_to_id: null, ...extra }); },
    async tick(ms = 6000) { clock += ms; await bot.tick(); },
    async command(type, payload = {}) {
      const row = await db.insert('trade_commands', { user_id: 'u1', type, payload, status: 'pending', created_at: new Date(clock).toISOString() });
      await h.tick();
      return db.tables.trade_commands.find((c) => c.id === row.id);
    },
    plans: () => db.tables.trade_plans || [],
    plan: (asset) => (db.tables.trade_plans || []).filter((p) => p.asset === asset).slice(-1)[0],
    tweets: () => db.tables.trade_tweets || [],
    events: () => (db.tables.trade_events || []).map((e) => e.message),
    settings: () => db.tables.trade_settings[0],
    clock: () => clock,
  };
  return h;
}

const PLAN = 'Long $BTC 59,000 - 59,200\nSL 58,500\nTP1 60,000 / TP2 60,500\n5x';

const tests = [
  { name: 'post → plan → fill → “SL to entry” → “cancel” closes it (paper)', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    eq(h.tweets()[0].decision, 'plan_created');
    let p = h.plan('BTC');
    eq(p.status, 'open', 'zone entry fills when price trades inside it');
    eq(p.entry_fill, 59100);
    eq(p.size_contracts, 84, 'risk-sized, capped by max notional');
    h.px.BTC = 59400;
    await h.tick();
    h.post('alpha', 'Move SL to entry on the $BTC long, risk off.');
    await h.tick();
    p = h.plan('BTC');
    eq(h.tweets()[1].decision, 'update_applied');
    eq(p.stop_loss, 59100, 'stop moved to the fill price');
    h.post('alpha', 'Cancel the BTC trade, closing it here.');
    await h.tick();
    p = h.plan('BTC');
    eq(p.status, 'closed');
    eq(p.close_reason, 'author_cancelled');
    ok(p.realized_pnl > 20 && p.realized_pnl < 23, `realized ${p.realized_pnl}`);
    near(Number(h.settings().paper_equity), 10000 + p.realized_pnl, 0.011, 'paper equity follows realized P&L');
    ok(h.db.tables.trade_state[0].heartbeat_at, 'heartbeat written');
  } },
  { name: 'manual-approval source waits; approve command executes; limit fills later', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('beta', 'Shorting ETH 1,652-1,655, stop 1,676, targets 1,625 / 1,600');
    await h.tick();
    let p = h.plan('ETH');
    eq(h.tweets()[0].decision, 'pending_approval');
    eq(p.status, 'pending_approval');
    const c = await h.command('approve_plan', { planId: p.id });
    eq(c.status, 'done');
    eq(h.plan('ETH').status, 'placed', 'short limit rests above the market');
    h.px.ETH = 1654;
    await h.tick();
    p = h.plan('ETH');
    eq(p.status, 'open');
    eq(p.entry_fill, 1653.5);
  } },
  { name: 'automation disabled means signal trades and updates wait for explicit approval', async fn() {
    const h = harness({ settings: { auto_execute: false } });
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    let p = h.plan('BTC');
    eq(p.status, 'pending_approval');
    eq(h.tweets()[0].decision, 'pending_approval');

    // Even an action queued as automatic must be rejected if permission is off at execution time.
    await h.bot.runAction({ type: 'execute', planId: p.id, automatic: true });
    eq(h.plan('BTC').status, 'pending_approval');
    eq(h.sent.length, 0);

    const approval = await h.command('approve_plan', { planId: p.id });
    eq(approval.status, 'done');
    p = h.plan('BTC');
    eq(p.status, 'open', 'manual approval still executes after risk checks');

    h.px.BTC = 59400;
    await h.tick();
    h.post('alpha', 'Move SL to entry on the $BTC long, risk off.');
    await h.tick();
    p = h.plan('BTC');
    eq(h.tweets()[1].decision, 'update_pending');
    eq(p.stop_loss, 58500, 'unapproved update did not change the stop');
    ok(p.pending_update && p.pending_update.type === 'move_sl', 'update is queued for review');

    const apply = await h.command('apply_update', { planId: p.id });
    eq(apply.status, 'done');
    eq(h.plan('BTC').stop_loss, h.plan('BTC').entry_fill, 'explicitly approved update is applied');
  } },
  { name: 'manual order size cannot bypass the current notional and risk limits', async fn() {
    const h = harness();
    await h.bot.start();
    const c = await h.command('place_order', {
      asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58000,
      take_profits: [61000], leverage: 5, size_contracts: 1000,
    });
    eq(c.status, 'done');
    eq(c.result.status, 'blocked');
    eq(h.plan('BTC').status, 'blocked');
    ok(h.plan('BTC').blockers.some((x) => /risk-based position limit|maximum/.test(x)), 'oversized quantity is blocked');
  } },
  { name: 'manual approval rechecks risk limits changed after the signal arrived', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('beta', 'Long $BTC 59,000 - 59,200\nSL 58,500\nTP1 60,000 / TP2 60,500\n5x');
    await h.tick();
    const p = h.plan('BTC');
    eq(p.status, 'pending_approval');
    h.settings().risk.max_notional_usd = 1000;
    const c = await h.command('approve_plan', { planId: p.id });
    eq(c.status, 'done');
    eq(c.result.status, 'blocked');
    eq(h.plan('BTC').status, 'blocked');
  } },
  { name: 'stale posts and unknown accounts are never traded', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('alpha', PLAN, { created_at: new Date(T0 - 20 * 60000).toISOString() });
    h.post('stranger', PLAN);
    await h.tick();
    eq(h.tweets().map((t) => t.decision), ['stale', 'ignored']);
    eq(h.plans().length, 0);
  } },
  { name: 'manual order, then the kill switch closes it and blocks new plans', async fn() {
    const h = harness();
    await h.bot.start();
    const c = await h.command('place_order', { asset: 'SOL', side: 'long', entry_type: 'market', stop_loss: 68, take_profits: [74], leverage: 5 });
    eq(c.status, 'done');
    eq(h.plan('SOL').status, 'open');
    const k = await h.command('kill_switch', { on: true });
    eq(k.status, 'done');
    eq(h.plan('SOL').status, 'closed');
    eq(h.plan('SOL').close_reason, 'kill_switch');
    eq(h.settings().kill_switch, true);
    h.post('alpha', PLAN);
    await h.tick();
    eq(h.tweets()[0].decision, 'blocked');
    ok(h.plan('BTC').blockers.includes('Kill switch is on'));
    const bad = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58000 });
    eq(bad.status, 'error');
  } },
  { name: 'options hedge is bought on fill and sold when the position closes', async fn() {
    const h = harness({ settings: { hedge: { enabled: true, budget_pct: 1, strike: 'stop' } }, chain: syntheticChain('BTC', 59100, { nowMs: T0 }) });
    await h.bot.start();
    await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [61000], leverage: 5 });
    let p = h.plan('BTC');
    eq(p.status, 'open');
    ok(p.hedge && p.hedge.status === 'open', 'hedge opened');
    ok(/^P-BTC-58500-/.test(p.hedge.symbol), `put at the stop: ${p.hedge.symbol}`);
    eq(p.hedge.contracts, p.size_contracts);
    ok(p.hedge.cost > 0 && p.hedge.cost <= 100, `within the 1% budget: ${p.hedge.cost}`);
    await h.command('close_plan', { planId: p.id, percent: 100 });
    p = h.plan('BTC');
    eq(p.status, 'closed');
    eq(p.hedge.status, 'closed');
    ok(p.fills.some((f) => f.type === 'hedge'), 'hedge fill booked');
    ok(h.events().some((m) => /Hedge bought/.test(m)) && h.events().some((m) => /Hedge .* sold/.test(m)), 'hedge events logged');
  } },
  { name: 'live hedge is recorded only after Delta confirms a complete fill', async fn() {
    const chain = syntheticChain('BTC', 59100, { nowMs: T0 });
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain, liveTrading: true, deltaAuthed: true,
      postOrder: async (_path, body) => ({ id: 701, size: body.size, unfilled_size: 0, state: 'closed', average_fill_price: '12.5' }),
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-buy-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    const saved = await h.bot.attachHedge(plan);
    eq(saved.hedge.status, 'open');
    eq(saved.hedge.entry_premium, 12.5);
    eq(saved.hedge.order_id, '701');
    eq(h.sent.length, 1);
    ok(h.sent[0].body.client_order_id, 'stable client order id supplied');
  } },
  { name: 'ambiguous live hedge buy is persisted and never blindly resubmitted', async fn() {
    const chain = syntheticChain('BTC', 59100, { nowMs: T0 });
    let submissions = 0;
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain, liveTrading: true, deltaAuthed: true,
      postOrder: async () => { submissions++; throw new Error('network timeout'); },
      getOrder: async () => null,
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-unknown-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    let saved = await h.bot.attachHedge(plan);
    eq(saved.hedge.status, 'submission_unknown');
    saved = await h.bot.attachHedge(saved);
    eq(saved.hedge.status, 'submission_unknown');
    eq(submissions, 1, 'only one buy request is sent');
  } },
  { name: 'live hedge buy is reconciled by client order id after an ambiguous timeout', async fn() {
    const chain = syntheticChain('BTC', 59100, { nowMs: T0 });
    let submissions = 0;
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain, liveTrading: true, deltaAuthed: true,
      postOrder: async () => { submissions++; throw new Error('network timeout'); },
      getOrder: async () => ({ id: 704, size: 1, unfilled_size: 0, state: 'closed', average_fill_price: '13.25' }),
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-reconcile-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    let saved = await h.bot.attachHedge(plan);
    eq(saved.hedge.status, 'submission_unknown');
    saved = await h.bot.attachHedge(saved);
    eq(saved.hedge.status, 'open');
    eq(saved.hedge.entry_premium, 13.25);
    eq(submissions, 1, 'reconciliation does not submit another buy');
  } },
  { name: 'live hedge response with missing unfilled_size is not treated as a fill', async fn() {
    const chain = syntheticChain('BTC', 59100, { nowMs: T0 });
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain, liveTrading: true, deltaAuthed: true,
      postOrder: async (_path, body) => ({ id: 705, size: body.size, unfilled_size: null, state: 'closed', average_fill_price: '13' }),
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-malformed-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    const saved = await h.bot.attachHedge(plan);
    eq(saved.hedge.status, 'submission_unknown');
  } },
  { name: 'live hedge sale is not booked until Delta confirms a complete fill', async fn() {
    const chain = syntheticChain('BTC', 59100, { nowMs: T0 });
    let calls = 0;
    const h = harness({
      settings: { mode: 'live', hedge: { enabled: true, budget_pct: 1, strike: 'stop' } },
      chain, liveTrading: true, deltaAuthed: true,
      postOrder: async (_path, body) => {
        calls++;
        if (body.side === 'buy') return { id: 702, size: body.size, unfilled_size: 0, state: 'closed', average_fill_price: '12.5' };
        return { id: 703, size: body.size, unfilled_size: 1, state: 'cancelled', average_fill_price: '14' };
      },
      getOrder: async () => null,
    });
    await h.bot.start();
    const plan = { id: 'live-hedge-sell-1', asset: 'BTC', side: 'long', mode: 'live', status: 'open', size_contracts: 1, remaining: 1, entry_fill: 59100, stop_loss: 58500, leverage: 2, created_at: new Date(T0).toISOString() };
    const opened = await h.bot.attachHedge(plan);
    const closing = await h.bot.settleHedge(opened, 'test_close');
    eq(closing.hedge.status, 'closing_unknown');
    eq(closing.realized_pnl || 0, 0, 'no estimated hedge P&L is booked');
    eq(calls, 2);
    const stillPending = await h.bot.settleHedge(closing, 'test_close');
    eq(stillPending.hedge.status, 'closing_unknown');
    eq(calls, 2, 'no duplicate sell request');
  } },
  { name: 'hedges over budget are skipped (and logged), explicit “Protect” overrides', async fn() {
    const h = harness({ settings: { hedge: { enabled: true, budget_pct: 0.01, strike: 'stop' } }, chain: syntheticChain('BTC', 59100, { nowMs: T0 }) });
    await h.bot.start();
    await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, leverage: 5 });
    const p = h.plan('BTC');
    eq(p.hedge || null, null);
    ok(h.events().some((m) => /Hedge skipped/.test(m)), 'skip logged');
    const q = await h.command('hedge_quote', { planId: p.id });
    eq(q.status, 'done');
    ok(q.result.suggestion.symbol.startsWith('P-BTC-'), 'quote returned');
    await h.command('add_hedge', { planId: p.id });
    eq(h.plan('BTC').hedge.status, 'open');
  } },
  { name: 'simulated posts run the pipeline in paper and are refused in live mode', async fn() {
    const h = harness();
    await h.bot.start();
    const c = await h.command('simulate_post', { author: 'alpha', text: PLAN });
    eq(c.status, 'done');
    eq(c.result.decision, 'plan_created');
    ok(h.tweets()[0].tweet_id.startsWith('sim-'), 'marked as simulated');
    h.settings().mode = 'live';
    const r = await h.command('simulate_post', { author: 'alpha', text: PLAN });
    eq(r.status, 'error');
  } },
  { name: 'live mode refuses execution when the account snapshot is missing or malformed', async fn() {
    const h = harness({ settings: { mode: 'live' }, liveTrading: true, deltaAuthed: true, getOrder: async () => null });
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    eq(h.sent.length, 0, 'no order sent without a valid reconciled account snapshot');
    ok(h.plan('BTC').blockers.some((m) => /equity|account/i.test(m)), 'missing live equity blocks the plan before execution');
    eq(h.db.tables.trade_state[0].equity, 0, 'paper equity is never substituted for live equity');
  } },
  { name: 'trade execution is blocked when the last exchange quote is stale', async fn() {
    const h = harness();
    await h.bot.start();
    h.delta.tickers = async () => { throw new Error('market data unavailable'); };
    await h.tick(20000);
    h.post('alpha', PLAN);
    await h.tick(6000);
    const p = h.plan('BTC');
    eq(p.status, 'blocked');
    ok(p.blockers.some((b) => /Market quote is missing or stale/.test(b)), 'stale quote is an execution blocker');
    eq(h.sent.length, 0, 'no exchange mutation is sent');
  } },
  { name: 'live mode without LIVE_TRADING never sends an order', async fn() {
    const h = harness({ settings: { mode: 'live' } });
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    const p = h.plan('BTC');
    eq(p.mode, 'live');
    eq(p.status, 'blocked');
    eq(h.sent.length, 0, 'nothing reached Delta');
    ok(p.blockers.some((m) => /equity|account/i.test(m)), 'missing live account equity fails closed');
  } },
  { name: 'alerts: a sudden move and a big candle reach the event log and Telegram', async fn() {
    const telegram = [];
    const notify = { configured: true, async send(chat, text) { telegram.push({ chat, text }); } };
    let bigAt = null;
    const candles = async (symbol, tf) => {
      if (symbol !== 'ETHUSD' || tf !== '5m' || bigAt == null) return [];
      const out = [];
      for (let i = 30; i >= 1; i--) out.push({ time: bigAt - i * 300, open: 1650, high: 1652, low: 1648, close: 1650.5 });
      out.push({ time: bigAt, open: 1650, high: 1651, low: 1610, close: 1615 });
      return out;
    };
    const h = harness({ settings: { telegram_chat_id: '42', alerts: { move_pct: 1, move_window_min: 5, timeframes: ['5m'], cooldown_min: 15 } }, notify, candles });
    await h.bot.start();
    await h.tick();
    h.px.BTC = 58300; // −1.35% within seconds
    await h.tick();
    await h.bot.alertsTick();
    bigAt = Math.floor(h.clock() / 1000) - 310; // closed ~10 s ago
    await h.bot.alertsTick();
    const evs = h.db.tables.trade_events.filter((e) => e.kind === 'alert');
    ok(evs.some((e) => e.data.kind === 'move' && e.data.asset === 'BTC' && e.data.direction === 'down'), 'move alert logged');
    ok(evs.some((e) => e.data.kind === 'candle' && e.data.asset === 'ETH' && /Big red 5m candle on ETH/.test(e.message)), 'big candle logged');
    ok(telegram.some((m) => m.chat === '42' && /🔻 BTC −1\.\d+% in/.test(m.text)), 'Telegram got the move');
    ok(telegram.some((m) => /🕯️ Big red 5m candle on ETH/.test(m.text)), 'Telegram got the candle');
    const n = telegram.length;
    await h.bot.alertsTick();
    eq(telegram.length, n, 'no repeats inside the cooldown / for the same candle');
  } },
  { name: 'price alerts: the worker fires a level once, records it and tells Telegram', async fn() {
    const telegram = [];
    const notify = { configured: true, async send(chat, text) { telegram.push(text); } };
    const level = { id: 'lv1', asset: 'BTC', price: 59500, dir: 'above', note: 'range high', ref: 59100, created_at: new Date(T0).toISOString(), active: true, triggered_at: null };
    const h = harness({ settings: { telegram_chat_id: '42', alerts: { levels: [level] } }, notify });
    await h.bot.start();
    await h.tick();
    eq(telegram.length, 0, 'not reached yet');
    h.px.BTC = 59620;
    await h.tick();
    ok(telegram.some((m) => m === '🔔 BTC rose to 59,620 — your alert at 59,500 · range high'), `Telegram got it: ${JSON.stringify(telegram)}`);
    const saved = h.settings().alerts.levels[0];
    eq(saved.active, false, 'recorded as fired');
    ok(saved.triggered_at, 'with the time it fired');
    ok(h.db.tables.trade_events.some((e) => e.kind === 'alert' && e.data.kind === 'level' && e.data.title === 'level:lv1'), 'event logged for the app');
    const n = telegram.length;
    h.px.BTC = 59700;
    await h.tick();
    eq(telegram.length, n, 'fires only once');
  } },
  { name: 'paper reset and analyse commands', async fn() {
    const h = harness();
    await h.bot.start();
    const a = await h.command('analyze_text', { text: PLAN, author: 'alpha' });
    eq(a.result.analysis.kind, 'trade_plan');
    eq(a.result.analysis.symbol, 'BTC');
    await h.command('place_order', { asset: 'SOL', side: 'long', entry_type: 'market', stop_loss: 68, leverage: 5 });
    const r = await h.command('reset_paper', { equity: 5000 });
    eq(r.status, 'done');
    eq(Number(h.settings().paper_equity), 5000);
    eq(h.plan('SOL').status, 'cancelled');
    eq((await h.command('nope')).status, 'error');
  } },
];

export default { name: 'trade-worker', tests };
