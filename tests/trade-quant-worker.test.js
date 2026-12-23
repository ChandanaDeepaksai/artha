// Quant lab on the server: the strategy trader (worker/quant.js) inside the real bot loop, on paper and against the
// simulated exchange, plus the research service and the price-history loader.
import { eq, ok, near } from './assert.js';
import { fakeDb } from './trade-worker.test.js';
import { market } from './trade-quant.test.js';
import { createFakeDelta } from './fake-delta-exchange.js';
import { createBot } from '../worker/bot.js';
import { createResearch } from '../worker/lib/research.js';
import { createScopedDb } from '../worker/lib/scoped-db.js';
import { archiveFiles, deltaHistory, futuresHistory, unzipFirst } from '../worker/lib/history.js';
import { CANARY_LIMITS, HARD_LIMIT_DEFAULTS } from '../worker/limits.js';
import { MARKETS } from '../public/trade/js/core/markets.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { buildPanel, createLab, deltaFunding, fillFunding, STEP, HOUR, DAY } from '../public/trade/js/core/quant/panel.js';
import { familySpec, specKey } from '../public/trade/js/core/quant/strategies.js';
import { simulateBook, bookVotes, BOOK_RULES } from '../public/trade/js/core/quant/book.js';
import { CORE, QUANT_MIGRATION, normalizeQuant } from '../public/trade/js/core/quant/settings.js';

const BAR = STEP * HOUR;
const quiet = { info() {}, warn() {}, error() {} };
const clone = (x) => JSON.parse(JSON.stringify(x));

/**
 * The bot on a made-up market whose 4-hour candles are known in advance. `at` is the bar index the clock starts in
 * (30 seconds after it opened); prices follow the candles' opens unless a test sets them.
 */
function world({ days = 460, seed = 5, trend = 0.002, at = null, quant = LIGHT, settings = {}, live = null, notify = null, research = null, late = null, broken = null, candles = null } = {}) {
  const data = candles || market({ days, seed, trend, start: Date.UTC(2025, 6, 1) / 1000 });
  const start = data.BTC[0].time;
  let bar = at == null ? data.BTC.length - 60 : at;
  const clock = { t: (start + bar * BAR + 30) * 1000 };
  const db = fakeDb();
  if (broken) { const sel = db.select.bind(db); db.select = (t, q) => (t === 'trade_quant' ? Promise.reject(new Error(broken)) : sel(t, q)); }
  db.tables.trade_settings = [{
    user_id: 'u1', bot_enabled: true, mode: 'paper', auto_execute: true, kill_switch: false, sources: [], risk: { ...DEFAULT_RISK, max_positions: 4 },
    hedge: { enabled: true, budget_pct: 1, strike: 'stop' }, paper_equity: 100000, paper_start_equity: 100000, fx_usd_inr: 88, sync_to_artha: false, telegram_chat_id: notify ? '1' : null, quant, ...settings,
  }];
  const px = Object.fromEntries(Object.keys(MARKETS).map((a) => [a, data[a][bar].open]));
  let minute = {}; // asset → { high, low, close } seen by the paper broker since the last check
  const asked = [];
  const readCandles = async (symbol, res, count) => {
    asked.push(`${symbol}:${res}`);
    if (res === '1m') { const a = Object.keys(MARKETS).find((k) => MARKETS[k].symbol === symbol); return minute[a] ? [{ time: Math.floor(clock.t / 1000), open: minute[a].close, ...minute[a], volume: 1 }] : []; }
    if (res !== '4h') return [];
    const fund = symbol.startsWith('FUNDING:');
    const a = Object.keys(MARKETS).find((k) => MARKETS[k].symbol === symbol.replace('FUNDING:', ''));
    const n = Math.floor((clock.t / 1000 - start) / BAR) + 1; // the bar that is still forming is included, as on Delta
    let list = data[a].slice(Math.max(0, n - count), n);
    if (late && late.has(a)) list = list.filter((c) => c.time + BAR < Math.floor(clock.t / 1000 / BAR) * BAR);
    return fund ? list.map((c) => ({ ...c, open: 0.01, high: 0.01, low: 0.01, close: 0.01 })) : list;
  };
  const paperDelta = {
    env: 'prod', authed: false,
    async tickers() { return Object.fromEntries(Object.entries(px).map(([a, p]) => [a, { mark_price: String(p), close: String(p) }])); },
    candles: readCandles, async optionChain() { return []; }, async refreshProducts() { return MARKETS; }, async get() { return null; },
    async post() { throw new Error('no live orders here'); },
  };
  const delta = live ? Object.assign(live, { candles: readCandles }) : paperDelta;
  const bot = createBot({
    db, delta, x: null, llm: null, notify, userId: 'u1', liveTrading: !!live, pollSeconds: 5, log: quiet, now: () => new Date(clock.t), research,
    ...(live ? { limits: settings.canary ? CANARY_LIMITS : HARD_LIMIT_DEFAULTS, stage: settings.canary ? 'canary' : 'testnet' } : {}),
  });
  const plans = () => db.tables.trade_plans || [];
  const h = {
    db, bot, data, px, clock, delta, asked,
    get bar() { return bar; },
    row: () => (db.tables.trade_quant || [])[0],
    view: () => h.row().view,
    plans, strategy: () => plans().filter((p) => p.source === 'strategy'),
    open: (a) => plans().find((p) => p.source === 'strategy' && p.asset === a && p.status === 'open') || null,
    settings: () => db.tables.trade_settings[0],
    events: () => (db.tables.trade_events || []).map((e) => e.message),
    async tick(ms = 6000) { clock.t += ms; if (live) live.step(ms); await bot.tick(); },
    async ticks(n = 3, ms = 6000) { for (let i = 0; i < n; i++) await h.tick(ms); },
    /** Play the rest of this bar (its high and low included), then start the next one. */
    async nextBar() {
      minute = Object.fromEntries(Object.keys(MARKETS).map((a) => [a, { high: data[a][bar].high, low: data[a][bar].low, close: data[a][bar].close }]));
      for (const a of Object.keys(MARKETS)) h.set(a, data[a][bar].close);
      clock.t = (start + (bar + 1) * BAR - 15) * 1000;
      await h.tick(6000);
      minute = {};
      bar += 1;
      for (const a of Object.keys(MARKETS)) h.set(a, data[a][bar].open);
      clock.t = (start + bar * BAR + 24) * 1000;
      await h.ticks(4);
    },
    set(a, price) { px[a] = price; if (live) live.setMark(a, price); },
    async command(type, payload = {}) { const [c] = await Promise.all([db.insert('trade_commands', { user_id: 'u1', type, payload, status: 'pending' })]); await h.tick(); return db.tables.trade_commands.find((x) => x.id === c.id); },
    lab: (n = bar) => createLab(buildPanel(Object.fromEntries(Object.entries(data).map(([a, l]) => [a, l.slice(0, n)])), { funding: Object.fromEntries(Object.keys(data).map((a) => [a, 0.0001])) })),
  };
  return h;
}
const FULL = CORE.map((f) => ({ id: specKey(familySpec(f)), spec: familySpec(f), weight: 1 }));
// Most tests use two quick strategies: the same code path, but with a short memory, so weeks of candles replay fast.
const LIGHT_SPECS = [{ f: 'breakout', band: 'fast', side: 'both', mkt: 0 }, { f: 'burst', band: 'fast', side: 'both', mkt: 0 }];
const LIGHT = { on: true, strategies: LIGHT_SPECS.map((spec) => ({ spec, on: true, from: 'core' })) };
const LIGHT_BOOK = LIGHT_SPECS.map((spec) => ({ id: specKey(spec), spec, weight: 1 }));
/** First bar at or after `from` where a coin's vote is strong. */
const strongBar = (data, from, book) => { const lab = createLab(buildPanel(data, { funding: { BTC: 0.0001, ETH: 0.0001, SOL: 0.0001, XRP: 0.0001 } })); const v = bookVotes(lab, book); for (let k = from; k < lab.panel.n - 30; k++) for (const a of lab.assets) if (Math.abs(v[a][k]) > 0.45) return { bar: k + 1, asset: a, side: v[a][k] > 0 ? 'long' : 'short', vote: v[a][k] }; throw new Error('no strong vote'); };

const DATA = market({ days: 460, seed: 5, trend: 0.002, start: Date.UTC(2025, 6, 1) / 1000 });
const STRONG = strongBar(DATA, 1700, LIGHT_BOOK);
const STRONG_FULL = strongBar(DATA, 1700, FULL);

const tests = [
  { name: 'switched off, the strategies do nothing at all', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar, quant: {} });
    await h.bot.start();
    await h.ticks(5);
    eq(h.strategy(), []);
    eq(h.asked.filter((x) => x.endsWith(':4h')), [], 'not even candles are read');
    eq(h.row(), undefined);
    eq(h.db.tables.trade_state[0].statuses.quant.message, 'Off');
  } },
  { name: 'switched on: opens a paper trade with a stop, the size follows the risk setting, one trade per coin', async fn() {
    const sent = [];
    const h = world({ candles: DATA, at: STRONG_FULL.bar, quant: { on: true }, notify: { configured: true, async send(_, t) { sent.push(t); } } });
    await h.bot.start();
    await h.ticks(6);
    const p = h.open(STRONG_FULL.asset);
    ok(p, 'the strong vote was traded');
    eq([p.side, p.mode, p.entry_type, p.source], [STRONG_FULL.side, 'paper', 'market', 'strategy']);
    const dir = p.side === 'long' ? 1 : -1;
    ok((p.entry_fill - p.stop_loss) * dir > 0, 'stop on the losing side');
    near(Math.abs(h.px[p.asset] - p.stop_loss), BOOK_RULES.stopAtr * h.view().coins[p.asset].range, MARKETS[p.asset].tick * 2, 'three daily ranges away');
    ok(p.risk_usd > 0 && p.risk_usd <= 1000, `at most 1% of $100,000 (${p.risk_usd})`);
    ok(!p.hedge, 'no option hedge for strategy trades, although hedging is switched on');
    eq(new Set(h.strategy().map((x) => x.asset)).size, h.strategy().length, 'one trade per coin');
    eq(h.view().at, DATA.BTC[STRONG_FULL.bar].time, 'decided on the candle that just closed');
    near(h.view().coins[STRONG_FULL.asset].vote, STRONG_FULL.vote, 0.002, 'the vote equals the history test');
    eq(h.view().coins[STRONG_FULL.asset].now.state, 'open');
    ok(h.row().state.since > 0, 'the server wrote down when the trial began');
    eq(Object.keys(h.row().track).length, 7, 'six strategies and the whole book are followed');
    ok(sent.some((t) => /Quant lab · PAPER/.test(t)), 'Telegram message');
    ok(h.events().some((e) => /Strategies switched on/.test(e)));
    const before = h.strategy().length;
    await h.ticks(5);
    eq(h.strategy().length, before, 'nothing more until the next candle');
  } },
  { name: 'what was tested is what trades: weeks of 4-hour candles give the same trades as the history test', async fn() {
    const from = 1500;
    const until = 2100;
    const h = world({ candles: DATA, at: from, settings: { risk: { ...DEFAULT_RISK, max_positions: 4, max_notional_usd: 1e7, max_daily_loss_pct: 50, slippage_bps: 0 }, paper_equity: 1e6 } });
    await h.bot.start();
    await h.ticks(4);
    while (h.bar < until) await h.nextBar();
    const start = DATA.BTC[from].time;
    // The bot sees every candle from its first day, the test the same ones; the last bar is still open for both.
    const test = simulateBook(h.lab(until), LIGHT_BOOK, { from: start, cost: 0.0005 });
    const mine = h.strategy().filter((p) => p.status === 'closed').map((p) => ({ asset: p.asset, side: p.side === 'long' ? 1 : -1, in: Math.floor(Date.parse(p.opened_at) / 1000 / BAR), out: Math.floor(Date.parse(p.closed_at) / 1000 / BAR), why: p.close_reason }));
    const tested = test.trades.map((t) => ({ asset: t.asset, side: t.side, in: Math.floor(t.in / BAR), out: Math.floor(t.out / BAR), why: { stop: 'stop_loss', vote: 'strategy_exit', flip: 'strategy_flip', grow: 'strategy_resize' }[t.why] }));
    ok(tested.length >= 25, `enough trades to compare (${tested.length})`);
    const key = (t) => `${t.asset} ${t.side} ${t.in}-${t.out} ${t.why}`;
    const sort = (l) => l.map(key).sort();
    eq(sort(mine), sort(tested), 'same coins, sides, candles and reasons');
    const got = (Number(h.settings().paper_equity) + h.bot.state().plans.filter((p) => p.status === 'open').reduce((s, p) => s + (h.px[p.asset] - p.entry_fill) * (p.side === 'long' ? 1 : -1) * p.remaining * MARKETS[p.asset].contractValue, 0)) / 1e6 - 1;
    let want = 1;
    for (const r of test.ret) want *= 1 + r;
    near(got, want - 1, 0.012, 'and nearly the same result (funding and whole contracts explain the rest)');
  } },
  { name: 'a stop starts a pause, a manual close too, and switching off only stops new trades', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar });
    await h.bot.start();
    await h.ticks(5);
    const p = h.open(STRONG.asset);
    const dir = p.side === 'long' ? 1 : -1;
    h.set(p.asset, p.stop_loss - dir * p.entry_fill * 0.001);
    await h.ticks(3);
    eq(h.plans().find((x) => x.id === p.id).close_reason, 'stop_loss');
    h.set(p.asset, DATA[p.asset][h.bar].open);
    await h.nextBar();
    eq(h.open(p.asset), null, 'not taken again right after the stop');
    eq(h.view().coins[p.asset].now.state, 'cool');

    const k = world({ candles: DATA, at: STRONG.bar });
    await k.bot.start();
    await k.ticks(5);
    const q = k.open(STRONG.asset);
    eq((await k.command('close_plan', { planId: q.id })).status, 'done');
    await k.nextBar();
    eq(k.open(q.asset), null, 'you closed it, so it stays closed for now');

    const m = world({ candles: DATA, at: STRONG.bar });
    await m.bot.start();
    await m.ticks(5);
    const count = m.strategy().length;
    const held = m.strategy().filter((x) => x.status === 'open').map((x) => x.asset);
    m.settings().quant = { ...LIGHT, on: false };
    let closed = 0;
    for (let i = 0; i < 400 && m.bar < DATA.BTC.length - 3 && closed < held.length; i++) { await m.nextBar(); closed = held.filter((a) => !m.open(a)).length; }
    eq(closed, held.length, 'open trades were still looked after until they ended');
    eq(m.strategy().length, count, 'and nothing new was opened');
  } },
  { name: 'kill switch, your own trades and your rules come first', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar, settings: { kill_switch: true } });
    await h.bot.start();
    await h.ticks(5);
    eq(h.strategy(), []);
    ok(/kill switch/i.test(h.view().coins[STRONG.asset].now.text));

    const own = world({ candles: DATA, at: STRONG.bar, quant: { ...LIGHT, on: false } });
    await own.bot.start();
    const dir = STRONG.side === 'long' ? 1 : -1;
    await own.command('place_order', { asset: STRONG.asset, side: STRONG.side, entry_type: 'market', stop_loss: own.px[STRONG.asset] * (1 - 0.05 * dir), take_profits: [], leverage: 2 });
    own.settings().quant = LIGHT;
    await own.ticks(4);
    eq(own.strategy().filter((p) => p.asset === STRONG.asset), []);
    ok(/You already have/.test(own.view().coins[STRONG.asset].now.text));

    const rule = world({ candles: DATA, at: STRONG.bar, settings: { rules: { autopilot: true, items: [{ id: 'a', type: 'max_trades_day', on: true, params: { n: 1 } }] } } });
    await rule.bot.start();
    await rule.command('place_order', { asset: STRONG.asset === 'BTC' ? 'ETH' : 'BTC', side: 'long', entry_type: 'market', stop_loss: rule.px[STRONG.asset === 'BTC' ? 'ETH' : 'BTC'] * 0.9, take_profits: [], leverage: 2 });
    await rule.ticks(4);
    if (!rule.strategy().length) ok(rule.events().some((e) => /Strategy trade not opened/.test(e)) || /but:/.test(JSON.stringify(rule.view().coins)), 'the reason is shown');
    ok(rule.plans().filter((p) => p.status === 'blocked').length === 0, 'a blocked idea leaves no clutter in the trade list');
  } },
  { name: 'late or missing candles are never guessed: it waits, says so, and catches up', async fn() {
    const late = new Set(['XRP']);
    const h = world({ candles: DATA, at: STRONG.bar, late });
    await h.bot.start();
    await h.ticks(4);
    eq(h.strategy(), []);
    h.clock.t += 11 * 60000;
    await h.ticks(4);
    ok(/Waiting for the latest 4-hour candle of XRP/.test(h.db.tables.trade_state[0].statuses.quant.message));
    late.clear();
    await h.ticks(8);
    ok(h.open(STRONG.asset), 'trades once the candle is there');
  } },
  { name: 'without the database update everything else keeps running, and the reason is shown', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar, broken: "Supabase GET trade_quant 404: Could not find the table 'public.trade_quant' in the schema cache" });
    await h.bot.start();
    await h.ticks(4);
    eq(h.strategy(), []);
    ok(h.db.tables.trade_state[0].statuses.quant.message.includes(QUANT_MIGRATION));
    const c = await h.command('place_order', { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: h.px.BTC * 0.9, take_profits: [], leverage: 2 });
    eq(c.status, 'done', 'manual trading is not affected');
    ok(/one-time database update/.test((await h.command('quant_research')).result.error));
  } },
  { name: 'a restart continues where it stopped', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar });
    await h.bot.start();
    await h.ticks(5);
    const n = h.strategy().length;
    const since = h.row().state.since;
    const again = createBot({ db: h.db, delta: h.delta, x: null, llm: null, notify: null, userId: 'u1', log: quiet, now: () => new Date(h.clock.t) });
    await again.start();
    for (let i = 0; i < 4; i++) { h.clock.t += 6000; await again.tick(); }
    eq(h.strategy().length, n, 'no double trades');
    eq(h.row().state.since, since, 'the trial keeps its start');
    eq(h.row().state.paperBars, 1, 'and counts this candle once');
  } },
  { name: 'the paper trial only counts candles the strategies really ran on paper', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar });
    await h.bot.start();
    await h.ticks(5);
    await h.nextBar();
    eq(h.row().state.paperBars, 2);
    h.settings().quant = { ...LIGHT, on: false };
    for (let i = 0; i < 3; i++) await h.nextBar();
    eq(h.row().state.paperBars, 2, 'switched off');
    h.settings().quant = LIGHT;
    h.settings().bot_enabled = false;
    await h.nextBar();
    eq(h.row().state.paperBars, 2, 'Autopilot paused');
    h.settings().bot_enabled = true; // back on in the middle of a candle: that one counts, then three more
    for (let i = 0; i < 3; i++) await h.nextBar();
    eq([h.row().state.paperBars, h.row().state.trial.days], [6, 1], 'six candles make a day');
  } },
  { name: 'a fall beyond your limit stops new trades until you resume', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar, quant: { ...LIGHT, max_drop_pct: 3 } });
    await h.bot.start();
    await h.ticks(5);
    const loser = h.open(STRONG.asset);
    // Book a loss of 4 % of the account on a strategy trade.
    h.db.tables.trade_plans.push({ ...clone(loser), id: 'lost', status: 'closed', realized_pnl: -4000, closed_at: new Date(h.clock.t).toISOString(), close_reason: 'stop_loss', asset: loser.asset === 'BTC' ? 'ETH' : 'BTC' });
    await h.nextBar();
    ok(h.row().state.paused, 'paused');
    ok(h.events().some((e) => /your limit is 3%/.test(e)));
    eq(h.row().state.trial.ok, false);
    const wants = Object.values(h.view().coins).filter((c) => c.now.state === 'open');
    eq(wants, [], 'opens nothing while paused');
    const r = await h.command('quant_resume');
    eq(r.status, 'done');
    eq(h.row().state.paused, null);
    await h.nextBar();
    eq(h.row().state.paused, null, 'the old loss is not counted again');
  } },

  // ---------------------------------------------------------------- real orders (simulated exchange)
  { name: 'live: no real order without your approval and the finished paper trial, whatever the browser stored', async fn() {
    const make = (quant, state) => {
      const clock = { t: (DATA.BTC[STRONG.bar].time + 30) * 1000 };
      const ex = createFakeDelta({ seed: 3, clock, faults: {}, partialFillProb: 0, jumpPerSec: 0, volScale: 0, prices: Object.fromEntries(Object.keys(MARKETS).map((a) => [a, DATA[a][STRONG.bar].open])) });
      const h = world({ candles: DATA, at: STRONG.bar, live: ex, quant, settings: { mode: 'live' } });
      h.clock.t = clock.t;
      const step = ex.step;
      ex.step = (ms) => { step(ms); clock.t = h.clock.t; };
      if (state) h.db.tables.trade_quant = [{ user_id: 'u1', view: null, track: {}, research: null, state }];
      return { h, ex };
    };
    const orders = (ex) => ex.calls.filter((c) => c.method === 'POST' && c.path === '/v2/orders').length;
    const a = make({ ...LIGHT, live: false });
    await a.h.bot.start();
    await a.h.ticks(6);
    eq(orders(a.ex), 0, 'not approved');
    ok(/Not approved/.test(a.h.view().coins[STRONG.asset].now.text));
    const b = make({ ...LIGHT, live: true, since: 1 });
    await b.h.bot.start();
    await b.h.ticks(6);
    eq(orders(b.ex), 0, 'approved in the browser, but the server has seen no paper trial');
    ok(/paper trial/.test(b.h.view().coins[STRONG.asset].now.text));
  } },
  { name: 'live: after the trial it sends one bracket order with a stop, and closes it when the vote ends', async fn() {
    const clock = { t: (DATA.BTC[STRONG.bar].time + 30) * 1000 };
    const ex = createFakeDelta({ seed: 4, clock, faults: {}, partialFillProb: 0, jumpPerSec: 0, volScale: 0, drift: 0, balance: 100000, prices: Object.fromEntries(Object.keys(MARKETS).map((a) => [a, DATA[a][STRONG.bar].open])) });
    const h = world({ candles: DATA, at: STRONG.bar, live: ex, quant: { ...LIGHT, live: true }, settings: { mode: 'live' } });
    const step = ex.step;
    h.clock.t = clock.t;
    ex.step = (ms) => { clock.t = h.clock.t - ms; step(ms); clock.t = h.clock.t; };
    const since = Math.floor(clock.t / 1000) - 40 * DAY;
    h.db.tables.trade_quant = [{ user_id: 'u1', view: null, track: {}, research: null, state: { since, paperBars: 40 * 6 } }];
    h.db.tables.trade_plans = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}`, user_id: 'u1', source: 'strategy', mode: 'paper', status: 'closed', asset: 'BTC', side: 'long', realized_pnl: 5, close_reason: 'strategy_exit', closed_at: new Date((since + (i + 2) * DAY) * 1000).toISOString(), created_at: new Date((since + (i + 1) * DAY) * 1000).toISOString() }));
    await h.bot.start();
    await h.ticks(6);
    ok(h.row().state.trial.ok, JSON.stringify(h.row().state.trial));
    const p = h.open(STRONG.asset);
    ok(p && p.mode === 'live', JSON.stringify(h.view().coins[STRONG.asset].now));
    const sent = ex.calls.filter((c) => c.method === 'POST' && c.path === '/v2/orders').map((c) => c.body);
    const mine = sent.filter((b) => b.product_symbol === MARKETS[STRONG.asset].symbol);
    eq(mine.length, 1);
    near(Number(mine[0].bracket_stop_loss_price), p.stop_loss, MARKETS[STRONG.asset].tick, 'the stop goes with the order');
    eq(ex.truth.position(STRONG.asset) !== 0, true, 'the exchange holds the position');
    for (let i = 0; i < 300 && h.open(STRONG.asset) && h.bar < DATA.BTC.length - 3; i++) await h.nextBar();
    eq(h.open(STRONG.asset), null);
    const done = h.strategy().find((x) => x.id === p.id);
    ok(['closed'].includes(done.status), done.status);
    ex.selfCheck();
    eq(ex.drainViolations(), []);
  } },
  { name: 'live: the canary limits hold for strategies too', async fn() {
    const clock = { t: (DATA.BTC[STRONG.bar].time + 30) * 1000 };
    const ex = createFakeDelta({ seed: 5, env: 'prod', clock, faults: {}, partialFillProb: 0, jumpPerSec: 0, volScale: 0, drift: 0, balance: 100000, prices: Object.fromEntries(Object.keys(MARKETS).map((a) => [a, DATA[a][STRONG.bar].open])) });
    const h = world({ candles: DATA, at: STRONG.bar, live: ex, quant: { ...LIGHT, live: true, risk_pct: 2 }, settings: { mode: 'live', canary: true, risk: { ...DEFAULT_RISK, risk_pct: 2, max_notional_usd: 1e6, max_positions: 10, max_leverage: 50 } } });
    const step = ex.step;
    h.clock.t = clock.t;
    ex.step = (ms) => { clock.t = h.clock.t - ms; step(ms); clock.t = h.clock.t; };
    const since = Math.floor(clock.t / 1000) - 40 * DAY;
    h.db.tables.trade_quant = [{ user_id: 'u1', view: null, track: {}, research: null, state: { since, paperBars: 40 * 6 } }];
    h.db.tables.trade_plans = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}`, user_id: 'u1', source: 'strategy', mode: 'paper', status: 'closed', asset: 'BTC', side: 'long', realized_pnl: 5, close_reason: 'strategy_exit', closed_at: new Date((since + (i + 2) * DAY) * 1000).toISOString(), created_at: new Date((since + (i + 1) * DAY) * 1000).toISOString() }));
    await h.bot.start();
    await h.ticks(8);
    const live = h.strategy().filter((p) => p.mode === 'live' && p.status === 'open');
    ok(live.length <= 1, `one position at most (${live.length})`);
    for (const p of live) {
      const usd = p.size_contracts * MARKETS[p.asset].contractValue * h.px[p.asset];
      ok(usd <= CANARY_LIMITS.maxNotionalUsd, `at most $${CANARY_LIMITS.maxNotionalUsd} (${usd.toFixed(2)})`);
      ok(p.leverage <= CANARY_LIMITS.maxLeverage, `${p.leverage}x`);
    }
  } },

  // ---------------------------------------------------------------- research
  { name: 'monthly research: runs by itself, new ideas start a trial, failing ones lose their vote', async fn() {
    const { TESTED } = await import('../public/trade/js/core/quant/library-data.js');
    const report = clone(TESTED.report);
    report.passed = ['trend', 'breakout', 'burst', 'squeeze', 'leader', 'spread'];
    for (const f of report.families) if (f.f === 'average') { f.pass = false; f.checks[0].ok = false; f.checks[0].text = 'Loses money when costs are doubled'; }
    let runs = 0;
    let h = null;
    const research = createResearch({ log: quiet, now: () => h.clock.t, run: async ({ onProgress }) => { runs += 1; onProgress({ done: 5, total: 10, text: 'Testing' }); return report; } });
    h = world({ candles: DATA, at: STRONG.bar, research, quant: { on: true } });
    await h.bot.start();
    await h.ticks(2);
    await research.settled();
    await h.ticks(4);
    eq(runs, 1);
    ok(h.events().some((e) => /Research run finished: 436 strategies tested/.test(e)));
    const list = h.settings().quant.strategies;
    eq(list.at(-1).key, specKey(familySpec('spread')), 'the new idea joined the list');
    eq(list.at(-1).from, 'search');
    eq(h.row().track[specKey(familySpec('average'))].state, 'stop');
    ok(/costs are doubled/.test(h.row().track[specKey(familySpec('average'))].why));
    const votes = h.view().coins.BTC.votes;
    eq(votes.find((v) => v.id === specKey(familySpec('average'))).weight, 0, 'no vote any more');
    eq(votes.find((v) => v.id === specKey(familySpec('spread'))).weight, 0, 'only watched during its trial');
    near(votes.find((v) => v.id === specKey(familySpec('trend'))).weight, 0.2, 0.001);
    ok(h.events().some((e) => /lost its vote/.test(e)));
    await h.ticks(5);
    eq(runs, 1, 'once a month, not more');
    const soon = await h.command('quant_research');
    eq([soon.status, soon.result.started, runs], ['done', false, 1], 'the same prices are not tested twice');
    ok(/finished 1 min ago.*try again/.test(soon.result.note), soon.result.note);
    h.clock.t += 2 * 3600e3;
    const c = await h.command('quant_research');
    eq([c.status, c.result.started], ['done', true], 'and whenever you ask');
  } },
  { name: 'research service: one run at a time, errors are kept, newer reports win', async fn() {
    let go;
    const s = createResearch({ log: quiet, now: () => 1000e3, run: () => new Promise((res, rej) => { go = { res, rej }; }) });
    eq([s.start(), s.start()], [true, false]);
    await Promise.resolve();
    eq(s.status().running, true);
    const p = s.settled();
    go.rej(new Error('no network'));
    await p;
    eq([s.status().running, s.status().error, s.latest()], [false, 'no network', null]);
    s.offer({ at: 5, report: { families: [], passed: [] } });
    s.offer({ at: 3, report: { families: [], passed: ['old'] } });
    s.offer({ at: 9, report: 'junk' });
    eq(s.latest().at, 5);
  } },
  { name: 'a failed research run is retried later, not every few seconds', async fn() {
    let runs = 0;
    const research = createResearch({ log: quiet, run: async () => { runs += 1; throw new Error('archive down'); } });
    const h = world({ candles: DATA, at: STRONG.bar, research });
    await h.bot.start();
    for (let i = 0; i < 6; i++) { await h.tick(); await research.settled(); }
    eq(runs, 1);
    ok(h.open(STRONG.asset), 'trading goes on meanwhile');
    h.clock.t += 7 * 3600e3;
    await h.ticks(3);
    eq(runs, 2);
  } },
  { name: 'close all strategy trades on request, nothing else', async fn() {
    const h = world({ candles: DATA, at: STRONG.bar });
    await h.bot.start();
    await h.ticks(5);
    const other = Object.keys(MARKETS).find((a) => !h.open(a));
    if (other) await h.command('place_order', { asset: other, side: 'long', entry_type: 'market', stop_loss: h.px[other] * 0.9, take_profits: [], leverage: 2 });
    const c = await h.command('quant_close');
    eq([c.status, c.result.left], ['done', 0]);
    eq(h.strategy().filter((p) => p.status === 'open'), []);
    if (other) ok(h.plans().some((p) => p.source === 'manual' && p.status === 'open'), 'your own trade is untouched');
  } },
  { name: 'several users: each only ever touches their own strategy row', async fn() {
    const db = fakeDb();
    db.tables.trade_quant = [{ user_id: 'u2', state: { since: 1 } }];
    const mine = createScopedDb(db, 'u1');
    eq(await mine.select('trade_quant', {}), []);
    await mine.insert('trade_quant', { user_id: 'u1', state: {} }, { upsert: true, onConflict: 'user_id' });
    let blocked = 0;
    try { await mine.select('trade_quant', { user_id: 'eq.u2' }); } catch { blocked += 1; }
    try { await mine.insert('trade_quant', { user_id: 'u2', state: {} }); } catch { blocked += 1; }
    eq(blocked, 2);
  } },

  // ---------------------------------------------------------------- price history
  { name: 'price archive: unzips, joins months and days, fills funding that is not published yet', async fn() {
    if (typeof document !== 'undefined') return; // needs Node's zlib; the page test runner has none
    const { deflateRawSync } = await import('node:zlib');
    const zip = (name, text) => {
      const data = deflateRawSync(Buffer.from(text));
      const n = Buffer.from(name);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(n.length, 26); // sizes left 0, as with a data descriptor
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(text.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(0, 42);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(46 + n.length, 12); end.writeUInt32LE(30 + n.length + data.length, 16);
      return Buffer.concat([local, n, data, central, n, end]);
    };
    eq(await unzipFirst(zip('a.csv', 'hello,1\n')), 'hello,1\n');
    let bad = '';
    try { await unzipFirst(Buffer.from('<html>blocked</html> padding padding')); } catch (e) { bad = e.message; }
    ok(/zip/.test(bad));
    const from = Date.UTC(2026, 8, 1) / 1000;
    const now = Date.UTC(2026, 10, 5, 9) / 1000;
    const files = archiveFiles(from, now);
    eq(files.months, ['2026-09', '2026-10']);
    eq([files.days[0], files.days.at(-1)], ['2026-11-01', '2026-11-04']);
    eq(archiveFiles(from, Date.UTC(2026, 10, 2) / 1000).days[0], '2026-10-01', 'early in a month the last one is also read by day');
    const asked = [];
    const line = (t, p) => `${t * 1000},${p},${p * 1.01},${p * 0.99},${p},5,${t * 1000 + 14399999},${p * 5},9,1,1,0`;
    let flaky = 0;
    const fetchImpl = async (url) => {
      asked.push(url);
      const [, coin] = /\/(BTC|ETH)USDT\//.exec(url);
      if (url.includes('2026-11-04')) return { ok: false, status: 404 };
      if (coin === 'ETH' && url.includes('4h-2026-10') && flaky++ < 1) return { ok: false, status: 503 };
      const m = /(\d{4})-(\d{2})(?:-(\d{2}))?\.zip/.exec(url);
      const t0 = Date.UTC(+m[1], +m[2] - 1, +(m[3] || 1)) / 1000;
      const n = m[3] ? 1 : new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
      const rows = url.includes('fundingRate') ? ['calc_time,funding_interval_hours,last_funding_rate', ...Array.from({ length: n * 3 }, (_, i) => `${(t0 + i * 8 * HOUR) * 1000 + 3},8,0.0002`)] : ['open_time,open,high,low,close,volume,close_time,quote_volume,count,a,b,ignore', ...Array.from({ length: n * 6 }, (_, i) => line(t0 + i * BAR, 100 + i))];
      const z = zip('x.csv', rows.join('\n'));
      return { ok: true, status: 200, arrayBuffer: async () => z.buffer.slice(z.byteOffset, z.byteOffset + z.length) };
    };
    const seen = [];
    const run = (o = {}) => futuresHistory({ coins: ['BTC', 'ETH'], from, now, fetchImpl, wait: async () => {}, onProgress: (p) => seen.push(p.done), ...o });
    let msg = '';
    try { await run(); } catch (e) { msg = e.message; }
    ok(/no usable history/.test(msg), 'a stub of a history is refused');
    const h = await futuresHistory({ coins: ['BTC', 'ETH'], from: Date.UTC(2026, 5, 1) / 1000, now, fetchImpl, wait: async () => {} });
    eq(h.candles.BTC.length, (30 + 31 + 31 + 30 + 31 + 3) * 6);
    eq(h.candles.ETH.length, h.candles.BTC.length, 'a hiccup is retried');
    ok(h.candles.BTC.every((c, i, l) => !i || c.time - l[i - 1].time === BAR), 'no holes, no doubles');
    const f = h.funding.BTC;
    eq(f.at(-1), { time: Date.UTC(2026, 10, 4) / 1000, rate: 0.0001 }, 'the usual rate until the archive catches up');
    eq(f[0].rate, 0.0002);
    let dead = '';
    try { await futuresHistory({ coins: ['BTC'], from, now, fetchImpl: async () => { throw new Error('offline'); }, wait: async () => {}, tries: 2 }); } catch (e) { dead = e.message; }
    eq(dead, 'offline', 'no half-read history');
  } },
  { name: 'Delta history: pages backwards, drops the empty start, reads funding when it is due', async fn() {
    const t1 = Date.UTC(2026, 11, 1) / 1000;
    const bars = 5000;
    const all = Array.from({ length: bars }, (_, i) => ({ time: t1 - (bars - i) * BAR, open: '10', high: '11', low: '9', close: '10', volume: i < 50 ? 0 : 3 }));
    const calls = [];
    const delta = { async publicGet(path, q) { calls.push(q); const l = all.filter((c) => c.time >= q.start && c.time <= q.end).slice(-4000).reverse(); return q.symbol.startsWith('FUNDING:') ? l.map((c) => ({ ...c, open: 0.02, high: 0.02, low: 0.02, close: 0.02, volume: null })) : l; } };
    const h = await deltaHistory({ delta, coins: ['BTC'], bars: 8000, now: t1 + 100 });
    eq(h.candles.BTC.length, bars - 50);
    ok(calls.every((c) => (c.end - c.start) / BAR <= 3900), 'never more than Delta allows');
    eq(h.funding.BTC.every((f) => f.time % (8 * HOUR) === 0), true);
    near(h.funding.BTC[5].rate, 0.0002, 1e-12, 'percent becomes a fraction');
    eq(deltaFunding([{ time: 4 * HOUR, open: 1, high: 1, low: 1, close: 0.01 }, { time: 0, open: 1, high: 1, low: 1, close: 0.05 }]), [{ time: 8 * HOUR, rate: 0.0001 }]);
    eq(fillFunding([], []), []);
  } },
];

export default { name: 'trade: strategy trader', tests };
