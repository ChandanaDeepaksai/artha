// Tests for the backtester: next-open fills (no look-ahead), stop-first intrabar rule, fee / slippage arithmetic,
// sizing, position handling, each built-in strategy on crafted data, statistics and the parameter sweep.
import { eq, ok, near } from './assert.js';
import {
  runBacktest, sweep, STRATEGIES, strategyById, normalizeParams, maxDrawdown, sharpeRatio, monthlyReturns, yearlyReturns, barsPerYear,
  warmupBars, sweepAxes, inferBarSeconds,
} from '../public/trade/js/core/backtest.js';
import { ema, rsi, supertrend, bollinger, macd } from '../public/trade/js/core/indicators.js';

const H = 3600;
const T0 = 1_700_006_400;
const walk = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const bar = (i, o, h, l, c) => ({ time: T0 + i * H, open: o, high: h, low: l, close: c, volume: 1 });
/** n bars at price p with a ±1 range → true range 2, ATR 2. */
const flat = (n, p = 100, from = 0) => walk(n, (k) => bar(from + k, p, p + 1, p - 1, p));
function fromCloses(closes, pad = 0.5) {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return bar(i, o, Math.max(o, c) + pad, Math.min(o, c) - pad, c);
  });
}
function wave(n) {
  const out = [];
  let prev = 100;
  for (let i = 0; i < n; i++) {
    const c = 100 * (1 + 0.12 * Math.sin(i / 18) + 0.0004 * i) + 1.5 * Math.sin(i / 2.7);
    out.push(bar(i, prev, Math.max(prev, c) + 0.5, Math.min(prev, c) - 0.5, c));
    prev = c;
  }
  return out;
}
const mark = (n, idx = []) => { const a = new Array(n).fill(false); for (const i of idx) a[i] = true; return a; };
const custom = (spec) => ({
  id: 'custom', name: 'test',
  signals: (c) => ({ long: mark(c.length, spec.long), short: mark(c.length, spec.short), exitLong: mark(c.length, spec.exitLong), exitShort: mark(c.length, spec.exitShort) }),
});
const NOCOST = { equity: 10000, feeRate: 0, slippageBps: 0, slAtr: 0, tpAtr: 0, fixedNotional: 1000, leverage: 100 };
const firstIndex = (n, pred, from = 1) => { for (let i = from; i < n; i++) if (pred(i)) return i; return -1; };

const tests = [
  { name: 'entries and exits fill at the NEXT bar open, never on the signal bar', fn() {
    const c = walk(12, (i) => bar(i, 100 + i, 101.5 + i, 99 + i, 100.5 + i));
    const r = runBacktest(c, custom({ long: [3], exitLong: [7] }), NOCOST);
    eq(r.ok, true);
    eq(r.trades.length, 1);
    const t = r.trades[0];
    eq(t.entryTime, c[4].time, 'entry on the bar after the signal');
    eq(t.entryPrice, c[4].open);
    eq(t.signalTime, c[3].time);
    eq(t.exitTime, c[8].time);
    eq(t.exitPrice, c[8].open);
    eq(t.reason, 'signal');
    eq(t.bars, 4);
    eq(runBacktest(c, custom({ long: [11] }), NOCOST).trades.length, 0, 'a signal on the final close has no next bar to trade');
  } },
  { name: 'no look-ahead: signals and closed trades on a prefix match the full history', fn() {
    const c = wave(420);
    const cut = 260;
    for (const def of STRATEGIES) {
      const p = normalizeParams(def, def.id === 'macd' ? { filter: false } : {});
      const full = def.signals(c, p);
      const pre = def.signals(c.slice(0, cut), p);
      for (const k of ['long', 'short', 'exitLong', 'exitShort']) {
        if (!full[k]) continue;
        for (let i = 0; i < cut; i++) if (full[k][i] !== pre[k][i]) throw new Error(`${def.id}.${k}[${i}] changed when future bars were added`);
      }
    }
    const strat = { id: 'ema_cross', params: { fast: 5, slow: 20 } };
    const opts = { slAtr: 1.5, tpAtr: 3, feeRate: 0.0005, slippageBps: 5 };
    const a = runBacktest(c, strat, opts);
    const b = runBacktest(c.slice(0, cut), strat, opts);
    const closed = b.trades.filter((t) => t.reason !== 'end');
    ok(closed.length >= 3, `enough trades to compare (${closed.length})`);
    eq(JSON.stringify(a.trades.slice(0, closed.length)), JSON.stringify(closed));
  } },
  { name: 'stop first when one bar touches both the stop and the target', fn() {
    const c = flat(20);
    c[16] = bar(16, 100, 103, 97, 100.5); // entry bar: both 98 (stop) and 102 (target) are inside its range
    const r = runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1, tpAtr: 1, riskPct: 1 });
    const t = r.trades[0];
    eq(t.reason, 'sl');
    near(t.exitPrice, 98, 1e-9);
    eq(t.exitTime, c[16].time, 'stopped on the entry bar itself');
    eq(t.bars, 1);
    near(t.qty, 50, 1e-9, '1% of 10,000 over a 2-point stop');
    near(t.R, -1, 1e-9, 'a clean stop-out is −1R without costs');
    const s = flat(20);
    s[16] = bar(16, 100, 103, 97, 99);
    const sr = runBacktest(s, custom({ short: [15] }), { ...NOCOST, slAtr: 1, tpAtr: 1 });
    eq(sr.trades[0].reason, 'sl', 'shorts too');
    near(sr.trades[0].exitPrice, 102, 1e-9);
  } },
  { name: 'targets fill at the target; a stop gapped through fills at the open', fn() {
    const c = flat(20);
    c[16] = bar(16, 100, 102.5, 99.5, 102);
    const t = runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1, tpAtr: 1 }).trades[0];
    eq(t.reason, 'tp');
    near(t.exitPrice, 102, 1e-9);
    near(t.R, 1, 1e-9);
    const g = flat(20);
    g[17] = bar(17, 95, 96, 94, 95.5);
    const gt = runBacktest(g, custom({ long: [15] }), { ...NOCOST, slAtr: 1 }).trades[0];
    eq(gt.reason, 'sl');
    near(gt.exitPrice, 95, 1e-9, 'worse than the 98 stop — the market opened through it');
    eq(gt.bars, 2);
  } },
  { name: 'fees and slippage on a hand-computed long and short', fn() {
    const opts = { equity: 10000, fixedNotional: 10000, leverage: 1, feeRate: 0.0005, slippageBps: 10, slAtr: 0, tpAtr: 0 };
    const c = flat(10);
    c[6] = bar(6, 110, 111, 109, 110);
    const r = runBacktest(c, custom({ long: [2], exitLong: [5] }), opts);
    const t = r.trades[0];
    const entry = 100 * 1.001;
    const exit = 110 * 0.999;
    const qty = 10000 / entry;
    near(t.entryPrice, 100.1, 1e-9);
    near(t.exitPrice, 109.89, 1e-9);
    near(t.qty, qty, 1e-9);
    const fees = 0.0005 * qty * entry + 0.0005 * qty * exit;
    near(t.fees, fees, 1e-9);
    near(t.fees, 10.48901, 1e-4); // $5.00 in + $5.49 out
    near(t.pnl, qty * (exit - entry) - fees, 1e-9);
    near(t.pnl, 967.533, 1e-3);
    near(t.pnlPct, t.pnl / 10000, 1e-12);
    near(r.stats.final, 10000 + t.pnl, 1e-9);
    near(r.stats.fees, fees, 1e-9);
    const d = flat(10);
    d[6] = bar(6, 90, 91, 89, 90);
    const st = runBacktest(d, custom({ short: [2], exitShort: [5] }), opts).trades[0];
    near(st.entryPrice, 99.9, 1e-9, 'short entry fills lower');
    near(st.exitPrice, 90.09, 1e-9, 'short exit fills higher');
    near(st.pnl, 972.473, 1e-3);
  } },
  { name: 'sizing: risk ÷ stop distance, capped by leverage, rounded to lots', fn() {
    const c = flat(30);
    near(runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1.5, riskPct: 1, leverage: 5 }).trades[0].qty, 100 / 3, 1e-9);
    const big = runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1.5, riskPct: 50, leverage: 5 }).trades[0];
    near(big.qty, 500, 1e-9, '10,000 × 5 ÷ 100');
    eq(big.capped, true);
    eq(runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1.5, riskPct: 1, lotSize: 1 }).trades[0].qty, 33);
    near(runBacktest(c, custom({ long: [15] }), { ...NOCOST, fixedNotional: 2500 }).trades[0].qty, 25, 1e-9, 'no stop → fixed notional');
    const tiny = runBacktest(c, custom({ long: [15] }), { ...NOCOST, slAtr: 1.5, riskPct: 0.001, lotSize: 1 });
    eq(tiny.trades.length, 0, 'rounds to zero → skipped');
    eq(tiny.stats.skipped, 1);
  } },
  { name: 'one position at a time, stop-and-reverse, direction filter, close at the end', fn() {
    const c = flat(20);
    const spec = custom({ long: [3, 5], short: [8] });
    const both = runBacktest(c, spec, NOCOST);
    eq(both.trades.map((t) => `${t.side}:${t.reason}`), ['long:opposite', 'short:end']);
    eq(both.trades[0].exitTime, c[9].time);
    eq(both.trades[1].entryTime, c[9].time, 'reversed at the same open');
    eq(both.trades[1].exitTime, c[19].time);
    eq(both.trades[1].bars, 11);
    eq(runBacktest(c, spec, { ...NOCOST, direction: 'long' }).trades.map((t) => `${t.side}:${t.reason}`), ['long:opposite'], 'a short signal still exits the long');
    eq(runBacktest(c, spec, { ...NOCOST, exitOnOpposite: false }).trades.map((t) => `${t.side}:${t.reason}`), ['long:end']);
    eq(runBacktest(c, spec, { ...NOCOST, direction: 'short' }).trades.map((t) => `${t.side}:${t.reason}`), ['short:end']);
  } },
  { name: 'EMA cross enters on the bar after the crossover', fn() {
    const closes = [...walk(40, (i) => 120 - i * 0.5), ...walk(40, (i) => 100 + i * 1.5)];
    const c = fromCloses(closes);
    const f = ema(closes, 5);
    const s = ema(closes, 15);
    const k = firstIndex(closes.length, (i) => f[i - 1] != null && s[i - 1] != null && f[i - 1] <= s[i - 1] && f[i] > s[i]);
    ok(k > 40, `cross in the rally (${k})`);
    const r = runBacktest(c, { id: 'ema_cross', params: { fast: 5, slow: 15 } }, { ...NOCOST, direction: 'long' });
    eq(r.trades[0].side, 'long');
    eq(r.trades[0].entryTime, c[k + 1].time);
    eq(r.trades[0].entryPrice, c[k + 1].open);
  } },
  { name: 'RSI mean reversion buys the washout and exits back at the midline', fn() {
    const closes = [...walk(30, (i) => 100 + (i % 2 ? 0.5 : -0.5)), ...walk(6, (i) => 99.4 - i * 0.6), ...walk(12, (i) => 99.4 + i * 3)];
    const c = fromCloses(closes);
    const p = { period: 5, lower: 30, upper: 70 };
    const r5 = rsi(closes, 5);
    const k = firstIndex(closes.length, (i) => r5[i - 1] != null && r5[i] != null && r5[i - 1] >= 30 && r5[i] < 30);
    ok(k >= 30 && k < 36, `oversold during the slide (${k})`);
    const m = firstIndex(closes.length, (i) => r5[i] >= 50, k + 1);
    const t = runBacktest(c, { id: 'rsi_reversion', params: p }, { ...NOCOST, direction: 'long' }).trades[0];
    eq(t.side, 'long');
    eq(t.entryTime, c[k + 1].time);
    eq(t.reason, 'signal');
    eq(t.exitTime, c[m + 1].time, 'exit the bar after RSI regains 50');
    ok(t.pnl > 0, 'the bounce paid');
  } },
  { name: 'Supertrend flip goes long when the trend turns up', fn() {
    const closes = [...walk(40, (i) => 150 - i * 1.2), ...walk(40, (i) => 102 + i * 2)];
    const c = fromCloses(closes);
    const st = supertrend(c, 5, 2);
    const k = firstIndex(closes.length, (i) => st.dir[i - 1] === -1 && st.dir[i] === 1);
    ok(k > 40, `flip in the rally (${k})`);
    const t = runBacktest(c, { id: 'supertrend', params: { period: 5, mult: 2 } }, { ...NOCOST, direction: 'long' }).trades[0];
    eq(t.entryTime, c[k + 1].time);
    eq(t.side, 'long');
  } },
  { name: 'Bollinger: a close above the upper band is a breakout long or a reversion short', fn() {
    const closes = [...walk(30, (i) => 100 + (i % 2 ? 0.3 : -0.3)), 104, 104.5, 105, 104.8];
    const c = fromCloses(closes, 0.2);
    const bb = bollinger(closes, 10, 2);
    ok(closes[30] > bb.upper[30] && closes[29] <= bb.upper[29], 'bar 30 closes through the band');
    const brk = runBacktest(c, { id: 'bollinger', params: { period: 10, mult: 2, mode: 'breakout' } }, NOCOST).trades[0];
    eq(brk.side, 'long');
    eq(brk.entryTime, c[31].time);
    const rev = runBacktest(c, { id: 'bollinger', params: { period: 10, mult: 2, mode: 'reversion' } }, NOCOST).trades[0];
    eq(rev.side, 'short');
    eq(rev.entryTime, c[31].time);
  } },
  { name: 'MACD cross respects the EMA 200 trend filter', fn() {
    const closes = [...walk(260, (i) => 200 - i * 0.3), ...walk(25, (i) => 122 + i * 0.8)];
    const c = fromCloses(closes);
    const h = macd(closes, 12, 26, 9).hist;
    const k = firstIndex(closes.length, (i) => h[i - 1] != null && h[i] != null && h[i - 1] <= 0 && h[i] > 0, 255);
    ok(k > 255, `bullish cross on the bounce (${k})`);
    const e200 = ema(closes, 200);
    ok(closes[k] < e200[k], 'still under the 200 EMA');
    const filtered = runBacktest(c, { id: 'macd', params: { filter: true } }, { ...NOCOST, direction: 'long' });
    eq(filtered.trades.length, 0, 'no longs below the 200 EMA');
    const raw = runBacktest(c, { id: 'macd', params: { filter: false } }, { ...NOCOST, direction: 'long' });
    ok(raw.trades.some((t) => t.entryTime === c[k + 1].time), 'unfiltered MACD takes the cross');
  } },
  { name: 'Donchian breaks out above the prior high and exits under the short channel', fn() {
    const c = [...flat(30), bar(30, 100, 105.5, 99.5, 105), ...walk(4, (k) => bar(31 + k, 105, 106, 104, 105)), bar(35, 105, 105.5, 97.5, 98), ...walk(4, (k) => bar(36 + k, 98, 99, 97, 98))];
    const t = runBacktest(c, { id: 'donchian', params: { entry: 20, exit: 5 } }, { ...NOCOST, direction: 'long' }).trades[0];
    eq(t.entryTime, c[31].time);
    eq(t.entryPrice, 105);
    eq(t.reason, 'signal');
    eq(t.exitTime, c[36].time);
    eq(t.exitPrice, 98);
  } },
  { name: 'stats: win rate, profit factor, expectancy ($ and R), max drawdown', fn() {
    const O = [100, 100, 100, 105, 110, 110, 105, 99, 99, 104, 108.9, 108.9];
    const c = O.map((o, i) => bar(i, o, o + 1, o - 1, O[i + 1] ?? o));
    const r = runBacktest(c, custom({ long: [1, 4, 7], exitLong: [3, 6, 9] }), NOCOST);
    eq(r.trades.map((t) => Math.round(t.pnl)), [100, -100, 100]);
    const s = r.stats;
    eq(s.trades, 3);
    eq(s.wins, 2);
    eq(s.losses, 1);
    near(s.winRate, 2 / 3, 1e-12);
    near(s.grossProfit, 200, 1e-9);
    near(s.grossLoss, 100, 1e-9);
    near(s.profitFactor, 2, 1e-9);
    near(s.avgWin, 100, 1e-9);
    near(s.avgLoss, 100, 1e-9);
    near(s.expectancy, 100 / 3, 1e-9);
    eq(s.expectancyR, null, 'no stop → no R');
    near(s.netPnl, 100, 1e-9);
    near(s.maxDrawdown, 100 / 10100, 1e-9, 'from the 10,100 peak back to 10,000');
    // R expectancy: one +2R target, one −1R stop.
    const k = flat(40);
    k[16] = bar(16, 100, 104.5, 99.5, 104);
    k[31] = bar(31, 100, 100.5, 95, 99);
    const rr = runBacktest(k, custom({ long: [15, 30] }), { ...NOCOST, slAtr: 1, tpAtr: 2 });
    eq(rr.trades.map((t) => t.reason), ['tp', 'sl']);
    near(rr.trades[0].R, 2, 1e-9);
    near(rr.trades[1].R, -1, 1e-9);
    near(rr.stats.expectancyR, 0.5, 1e-9);
  } },
  { name: 'helpers: max drawdown, Sharpe, monthly / yearly returns, bars per year', fn() {
    near(maxDrawdown([100, 120, 90, 130, 104]), 0.25, 1e-12);
    eq(maxDrawdown([1, 2, 3]), 0);
    near(sharpeRatio([0.02, 0.01, 0.03], 365), 2 * Math.sqrt(365), 1e-9);
    eq(sharpeRatio([0.01, 0.01, 0.01], 365), null, 'no variance');
    const t = (y, m, d) => Date.UTC(y, m, d) / 1000;
    const eqs = [{ time: t(2026, 0, 5), value: 10500 }, { time: t(2026, 0, 31), value: 11000 }, { time: t(2026, 1, 10), value: 10000 }, { time: t(2026, 1, 28), value: 9900 }, { time: t(2026, 2, 15), value: 10890 }];
    const m = monthlyReturns(eqs, 10000);
    eq(m.map((x) => x.key), ['2026-01', '2026-02', '2026-03']);
    near(m[0].ret, 0.1, 1e-12);
    near(m[1].ret, -0.1, 1e-12);
    near(m[2].ret, 0.1, 1e-12);
    near(yearlyReturns(m)[0].ret, 1.1 * 0.9 * 1.1 - 1, 1e-12);
    eq(barsPerYear(3600), 8760);
    eq(barsPerYear(86400), 365);
    eq(inferBarSeconds(flat(10)), 3600);
  } },
  { name: 'equity, drawdown and buy & hold cover only the evaluation window', fn() {
    const c = wave(300);
    const from = c[120].time;
    const r = runBacktest(c, { id: 'ema_cross', params: { fast: 5, slow: 20 } }, { from, slAtr: 2 });
    eq(r.start, 120);
    eq(r.equity.length, 180);
    eq(r.drawdown.length, 180);
    eq(r.buyHold.length, 180);
    eq(r.equity[0].time, from);
    ok(r.trades.length > 0 && r.trades.every((t) => t.entryTime >= from), 'no trades in the warm-up');
    near(r.stats.buyHold, c[299].close / c[120].open - 1, 1e-12);
    near(r.buyHold[179].value, (10000 * c[299].close) / c[120].open, 1e-6);
    ok(r.drawdown.every((d) => d.value <= 0), 'drawdown ≤ 0');
    near(r.stats.maxDrawdown, -Math.min(...r.drawdown.map((d) => d.value)), 1e-12);
    ok(r.stats.exposure > 0 && r.stats.exposure <= 1, `exposure ${r.stats.exposure}`);
    ok(Number.isFinite(r.stats.sharpe), 'sharpe');
    eq(r.monthly.length >= 1, true);
    const idle = runBacktest(flat(40), custom({}), NOCOST);
    eq(idle.stats.sharpe, null, 'flat equity has no Sharpe');
    eq(idle.stats.profitFactor, 0);
  } },
  { name: 'sweep runs every combination in chunks and skips invalid ones', async fn() {
    const c = wave(300);
    const strat = { id: 'ema_cross', params: { fast: 5, slow: 20 } };
    const progress = [];
    let pauses = 0;
    const res = await sweep(c, strat, { key: 'fast', values: [5, 10, 30] }, { key: 'slow', values: [10, 20] }, { slAtr: 2 }, { chunk: 2, onProgress: (p) => progress.push(p), yieldFn: async () => { pauses += 1; } });
    eq(res.cells.length, 3);
    eq(res.cells[0].length, 2);
    eq(res.cells[1][0], null, 'fast 10 is not shorter than slow 10');
    eq(res.cells[2][1], null, 'fast 30 ≥ slow 20');
    near(res.cells[0][1].ret, runBacktest(c, strat, { slAtr: 2 }).stats.returnPct, 1e-12);
    eq(progress[progress.length - 1], 1);
    eq(pauses, 2, 'yields between chunks (6 runs, chunk 2)');
    ok(res.best && res.cells[res.best.i][res.best.j].ret === res.best.ret, 'best cell');
    const ex = await sweep(c, strat, { key: 'slAtr', scope: 'opts', values: [1, 2] }, { key: 'tpAtr', scope: 'opts', values: [0, 3] }, {}, { yieldFn: async () => {} });
    near(ex.cells[1][0].ret, runBacktest(c, strat, { slAtr: 2, tpAtr: 0 }).stats.returnPct, 1e-12, 'option axes');
    eq(sweepAxes('ema_cross')[0].key, 'fast');
    eq(sweepAxes('nope')[0].key, 'slAtr');
  } },
  { name: 'every built-in strategy runs end to end; bad input never throws', fn() {
    const c = wave(700);
    eq(STRATEGIES.map((s) => s.id), ['ema_cross', 'rsi_reversion', 'supertrend', 'bollinger', 'macd', 'donchian']);
    for (const def of STRATEGIES) {
      const r = runBacktest(c, { id: def.id, params: {} }, { slAtr: 2, tpAtr: 3 });
      ok(r.ok, `${def.id}: ${r.error}`);
      ok(Number.isFinite(r.stats.returnPct) && Number.isFinite(r.stats.maxDrawdown), `${def.id} stats`);
      ok(warmupBars({ id: def.id, params: {} }) >= 42, `${def.id} warm-up`);
      ok(def.describe(normalizeParams(def, {})).length > 20, `${def.id} describe`);
    }
    eq(runBacktest([], { id: 'ema_cross' }).ok, false);
    eq(runBacktest(c, { id: 'nope' }).ok, false);
    const bad = runBacktest(c, { id: 'ema_cross', params: { fast: 50, slow: 20 } });
    eq(bad.ok, false);
    ok(/shorter/.test(bad.error), bad.error);
    eq(normalizeParams(strategyById('ema_cross'), { fast: '7', slow: 9999 }), { fast: 7, slow: 400 });
    eq(normalizeParams(strategyById('bollinger'), { mode: 'nope' }).mode, 'reversion');
  } },
];

export default { name: 'trade-backtest', tests };
