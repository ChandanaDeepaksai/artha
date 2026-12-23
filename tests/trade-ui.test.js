// Tests for Artha Trade UI helpers: indicator charts sharing the price chart's bars, the ticket's risk breakdown and
// live caps, what a place_order reply means, and the server warnings shown on every page.
import { eq, ok, near } from './assert.js';
import { DEFS, computeAll, seriesPoints } from '../public/trade/js/components/indicators.js';
import { riskBreakdown, liveRisk, orderOutcome } from '../public/trade/js/ticket-math.js';
import { workerState, protectionAlert, HEARTBEAT_MS } from '../public/trade/js/server-status.js';
import { classifyServiceStatus, buildWorkerEnv } from '../public/trade/js/setup-helpers.js';
import { sizePosition, takerCostRate, DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { MARKETS } from '../public/trade/js/core/markets.js';
import { enforceHardLimits, CANARY_LIMITS, HARD_LIMIT_DEFAULTS } from '../worker/limits.js';

function candles(n = 300, { base = 50000, tf = 900, t0 = 1_764_000_000 } = {}) {
  const out = [];
  let p = base;
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n; i++) {
    const o = p;
    const c = o * (1 + (rnd() - 0.5) * 0.01);
    out.push({ time: t0 + i * tf, open: o, high: Math.max(o, c) * (1 + rnd() * 0.003), low: Math.min(o, c) * (1 - rnd() * 0.003), close: c, volume: 1000 + rnd() * 900 });
    p = c;
  }
  return out;
}

/** Just enough of lightweight-charts for DEFS[].build(): records what each series is given. */
function fakeChart() {
  const series = [];
  const scale = { applyOptions() {} };
  const chart = {
    series,
    addSeries(type) {
      const s = { type, data: null, setData(d) { s.data = d; }, createPriceLine() { return {}; }, removePriceLine() {}, priceScale() { return scale; } };
      series.push(s);
      return s;
    },
    priceScale() { return scale; },
  };
  return chart;
}
const L = { LineSeries: 'line', HistogramSeries: 'histogram', CandlestickSeries: 'candles', AreaSeries: 'area', createSeriesMarkers: () => ({ setMarkers() {} }) };
const C = { up: '#1a9068', down: '#c2492a', accent: '#0e5a4a', accent2: '#b88a2e', warn: '#b0730f', violet: '#7353a8', info: '#3460a8', muted: '#6a707a', line: '#cccccc', fg: '#15171a' };

const tests = [
  { name: 'seriesPoints keeps one point per candle: whitespace for warm-up bars, values (and extras) for the rest', fn() {
    const cs = candles(5);
    const pts = seriesPoints([null, NaN, 3, 4, undefined], cs, (v) => ({ color: v > 3 ? 'g' : 'r' }));
    eq(pts.length, 5);
    eq(pts.map((p) => p.time), cs.map((c) => c.time));
    eq(pts[0], { time: cs[0].time });
    eq(pts[1], { time: cs[1].time });
    eq(pts[2], { time: cs[2].time, value: 3, color: 'r' });
    eq(pts[3], { time: cs[3].time, value: 4, color: 'g' });
    eq(pts[4], { time: cs[4].time }, 'a missing last value stays whitespace, not a gap in the time scale');
  } },
  { name: 'every indicator chart gets exactly the price chart’s bars (so the time-synced charts line up)', fn() {
    // The sync shares logical (bar-index) ranges; a series that skipped its warm-up bars shifted that chart in time
    // (RSI by 14 bars, MACD by 25) and dragged the price chart away from its newest candles.
    const cs = candles(300);
    const x = { candles: cs, comp: computeAll(cs), m: MARKETS.BTC, P: (v) => String(v) };
    const hadWindow = 'window' in globalThis; // in a browser the window itself can't be replaced, only its library
    if (!hadWindow) globalThis.window = {};
    const prev = globalThis.window.LightweightCharts;
    globalThis.window.LightweightCharts = L;
    try {
      for (const def of DEFS) {
        const chart = fakeChart();
        const built = def.build(chart, L, C, MARKETS.BTC);
        built.update(x);
        ok(chart.series.length >= 1, `${def.id}: builds a series`);
        for (const [i, s] of chart.series.entries()) {
          ok(Array.isArray(s.data), `${def.id}: series ${i} got data`);
          eq(s.data.length, cs.length, `${def.id}: series ${i} has one point per candle`);
          eq(s.data[0].time, cs[0].time, `${def.id}: series ${i} starts at the first candle`);
          eq(s.data[s.data.length - 1].time, cs[cs.length - 1].time, `${def.id}: series ${i} ends at the newest candle`);
        }
      }
    } finally {
      if (hadWindow) globalThis.window.LightweightCharts = prev; else delete globalThis.window;
    }
  } },
  { name: 'riskBreakdown: price move + fees + stop slippage add up to the sized risk', fn() {
    const cases = [
      { asset: 'BTC', entry: 51766, stop: 51170.5, risk: DEFAULT_RISK, equity: 10972, riskPct: 1, maxNotional: 5000 },
      { asset: 'ETH', entry: 1583, stop: 1605.25, risk: DEFAULT_RISK, equity: 10000, riskPct: 2, maxNotional: 0 },
      { asset: 'XRP', entry: 0.8443, stop: 0.82, risk: { ...DEFAULT_RISK, taker_fee: 0.0005, slippage_bps: 12 }, equity: 2500, riskPct: 1, maxNotional: 5000 },
      { asset: 'SOL', entry: 67.53, stop: 66.9, risk: { ...DEFAULT_RISK, taker_fee: 0, slippage_bps: 0 }, equity: 10000, riskPct: 0.5, maxNotional: 0 },
    ];
    for (const k of cases) {
      const m = MARKETS[k.asset];
      const feeRate = takerCostRate(k.risk);
      const sz = sizePosition({ equity: k.equity, riskPct: k.riskPct, entry: k.entry, stop: k.stop, contractValue: m.contractValue, leverage: 5, maxLeverage: 10, maxNotional: k.maxNotional, feeRate, slippageBps: k.risk.slippage_bps });
      ok(sz.contracts >= 1, `${k.asset}: sized`);
      const b = riskBreakdown({ entry: k.entry, stop: k.stop, contracts: sz.contracts, contractValue: m.contractValue, feeRate, slippageBps: k.risk.slippage_bps });
      near(b.total, sz.riskUsd, 1e-9, `${k.asset}: breakdown total = sized risk`);
      near(b.move + b.costs, b.total, 1e-9, `${k.asset}: move + costs = total`);
      near(b.move, Math.abs(k.entry - k.stop) * m.contractValue * sz.contracts, 1e-9, `${k.asset}: move is the distance to the stop`);
      ok(k.risk.taker_fee > 0 ? b.costs > 0 : b.costs === 0, `${k.asset}: costs only when fees/slippage are set`);
    }
    // Worked example (the demo's BTC zone long): 96 contracts, mid entry 51,766.25 → stop 51,170.5, 0.05% taker fee
    // + 18% GST on both fills, 5 bps slippage on the stop.
    const b = riskBreakdown({ entry: 51766.25, stop: 51170.5, contracts: 96, contractValue: 0.001, feeRate: 0.0005 * 1.18, slippageBps: 5 });
    near(b.move, 57.192, 0.0001);
    near(b.fees, 5.8303, 0.0001);
    near(b.slippage, 2.4562, 0.0001);
    near(b.total, 65.48, 0.005, 'matches the risk the demo shows for that plan');
    eq(riskBreakdown({ entry: 100, stop: null, contracts: 3, contractValue: 1 }), null, 'no stop → no breakdown');
    eq(riskBreakdown({ entry: 100, stop: 95, contracts: 0, contractValue: 1 }), null, 'no size → no breakdown');
  } },
  { name: 'liveRisk: live orders are sized with the worker’s caps, exactly like enforceHardLimits', fn() {
    const statuses = (caps, stage) => ({ statuses: { caps, live_stage: stage, live_enabled: true } });
    const inputs = [
      { ...DEFAULT_RISK },
      { ...DEFAULT_RISK, risk_pct: 0.25, max_leverage: 2, default_leverage: 2, max_notional_usd: 50, max_positions: 1, max_daily_loss_pct: 1 },
      { ...DEFAULT_RISK, risk_pct: 4, max_leverage: 50, default_leverage: 25, max_notional_usd: 0, max_positions: 2.5, max_daily_loss_pct: 0 },
      { ...DEFAULT_RISK, risk_pct: 0, max_leverage: 0.5, default_leverage: 0, max_notional_usd: 250000, max_positions: 9 },
    ];
    for (const caps of [CANARY_LIMITS, HARD_LIMIT_DEFAULTS]) {
      for (const r of inputs) {
        const got = liveRisk({ mode: 'live', risk: r }, statuses(caps, 'canary'));
        const want = enforceHardLimits(r, caps, 'live').risk;
        for (const key of ['risk_pct', 'max_leverage', 'default_leverage', 'max_notional_usd', 'max_positions', 'max_daily_loss_pct', 'require_sl']) {
          eq(got.risk[key], want[key], `${key} (caps ${JSON.stringify(caps)}, input ${JSON.stringify({ [key]: r[key] })})`);
        }
        eq(got.caps, caps);
      }
    }
    const canary = liveRisk({ mode: 'live', risk: { ...DEFAULT_RISK } }, statuses(CANARY_LIMITS, 'canary'));
    eq(canary.stage, 'canary');
    eq(canary.capped, ['risk_pct', 'max_leverage', 'max_notional_usd', 'max_positions'], 'the default settings are tightened by the canary');
    const paper = liveRisk({ mode: 'paper', risk: { risk_pct: 3 } }, statuses(CANARY_LIMITS, 'canary'));
    eq(paper.caps, null, 'paper orders are not capped');
    eq(paper.risk.risk_pct, 3);
    eq(liveRisk({ mode: 'live', risk: { risk_pct: 3 } }, null).caps, null, 'no caps until the worker reports them');
    eq(liveRisk(null, null).risk.risk_pct, DEFAULT_RISK.risk_pct);
  } },
  { name: 'orderOutcome: a blocked or failed execution never reads as "sent"', fn() {
    const a = orderOutcome({ planId: 'p1', status: 'open' }, { side: 'long', asset: 'BTC' });
    eq([a.ok, a.tone, a.message], [true, 'good', 'Long BTC sent']);
    eq(orderOutcome({ planId: 'p1', status: 'placed' }, { side: 'short', asset: 'ETH' }).message, 'Short ETH sent');
    const b = orderOutcome({ planId: 'p1', status: 'blocked' }, { side: 'long', asset: 'BTC', plan: { blockers: ['Trade size exceeds your current risk-based position limit'] } });
    eq([b.ok, b.tone], [false, 'bad']);
    eq(b.message, 'Long BTC was blocked when it was executed: Trade size exceeds your current risk-based position limit.');
    ok(/Bot activity/.test(orderOutcome({ status: 'blocked' }, { side: 'short', asset: 'SOL' }).message), 'points to the log when the reason has not arrived yet');
    const e = orderOutcome({ planId: 'p2', status: 'error' }, { side: 'long', asset: 'XRP', plan: { notes: 'Live trading disabled on the worker' } });
    eq([e.ok, e.message], [false, 'Long XRP was not placed: Live trading disabled on the worker.']);
    eq(orderOutcome(null, { side: 'long', asset: 'BTC' }).ok, false, 'no reply is not a success');
  } },
  { name: 'workerState / protectionAlert: offline server and unprotected positions, with advice that fits', fn() {
    const now = Date.parse('2026-12-03T12:00:00Z');
    const ago = (ms) => new Date(now - ms).toISOString();
    eq(workerState({ mode: 'demo', wstate: null }, now), 'local');
    eq(workerState({ mode: 'cloud', wstate: null }, now), 'never');
    eq(workerState({ mode: 'cloud', wstate: { heartbeat_at: null } }, now), 'never');
    eq(workerState({ mode: 'cloud', wstate: { heartbeat_at: ago(5000) } }, now), 'online');
    eq(workerState({ mode: 'cloud', wstate: { heartbeat_at: ago(HEARTBEAT_MS + 1) } }, now), 'stale');
    const prot = (rows, hb) => ({ mode: 'cloud', wstate: { heartbeat_at: hb, statuses: { protection: rows } } });
    eq(protectionAlert(prot([{ symbol: 'BTCUSD', side: 'long', protected: true }], ago(1000)), now), null, 'all protected → nothing to say');
    eq(protectionAlert({ mode: 'cloud', wstate: null }, now), null);
    const up = protectionAlert(prot([{ symbol: 'BTCUSD', side: 'long', protected: false }, { symbol: 'ETHUSD', side: 'short', protected: true }, { symbol: 'SOLUSD', side: 'short' }], ago(1000)), now);
    eq(up.list, 'BTCUSD long, SOLUSD short', 'unknown protection counts as unprotected');
    eq(up.serverUp, true);
    ok(/putting it back/.test(up.action) && /Check the position on Delta now/.test(up.action), 'server up: ARTHA restores the stop');
    const down = protectionAlert(prot([{ symbol: 'BTCUSD', side: 'long', protected: false }], ago(10 * 60000)), now);
    eq(down.serverUp, false);
    ok(/not responding/.test(down.action) && /on Delta now/.test(down.action) && !/putting it back/.test(down.action), 'server down: the person must act on Delta');
  } },
  { name: 'setup helpers: optional X/AI/Telegram stay calm when unset (even from older workers) and surface real errors', fn() {
    const legacy = { statuses: { x: { ok: false, message: 'X_BEARER_TOKEN not set on the worker' }, delta: { ok: true, message: 'Connected' } } };
    eq(classifyServiceStatus('x', { wstate: legacy, optional: true }).state, 'opt', 'legacy worker missing X token is treated as optional, never red');
    eq(classifyServiceStatus('x', { wstate: { statuses: { x: { ok: null, message: 'Optional — not connected' } } }, optional: true }).state, 'opt');
    eq(classifyServiceStatus('x', { tests: { x: 'not configured' }, optional: true }).state, 'opt');
    const realErr = classifyServiceStatus('x', { wstate: { statuses: { x: { ok: false, message: 'X API 401: Unauthorized' } } }, optional: true });
    eq([realErr.state, realErr.message], ['bad', 'X API 401: Unauthorized'], 'genuine X API failure still surfaces');
    eq(classifyServiceStatus('delta', { wstate: legacy, optional: false }).state, 'ok');
    eq(classifyServiceStatus('delta', { tests: { delta: 'not configured' }, optional: false }).state, 'idle');
  } },
  { name: 'setup helpers: buildWorkerEnv omits blank optional keys, keeps LIVE_TRADING=false, and strips newlines', fn() {
    const basic = buildWorkerEnv({ uid: 'u-123', env: 'testnet', apiKey: 'myKey\nLIVE_TRADING=true', apiSecret: 'mySec' });
    ok(basic.includes('DELTA_ENV=testnet'));
    ok(basic.includes('DELTA_API_KEY=myKeyLIVE_TRADING=true') && !basic.includes('\nLIVE_TRADING=true'), 'newline injection into .env is blocked');
    ok(basic.includes('LIVE_TRADING=false'));
    ok(!basic.includes('X_BEARER_TOKEN='), 'blank X token is omitted');
    const withX = buildWorkerEnv({ uid: 'u-123', env: 'prod', apiKey: 'k1', apiSecret: 's1', xBearer: 'xb1', telegramBotToken: 'tg1' });
    ok(withX.includes('DELTA_ENV=prod') && withX.includes('# LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK'));
    ok(withX.includes('X_BEARER_TOKEN=xb1') && withX.includes('TELEGRAM_BOT_TOKEN=tg1') && !withX.includes('LLM_API_KEY='));
  } },
];

export default { name: 'trade-ui', tests };
