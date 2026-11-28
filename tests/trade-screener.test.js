// Tests for the Markets screener maths: correlation, realized volatility, trend labels, ranges, beta, funding APR,
// screener rows, insights and the AI summary.
import { eq, ok, near } from './assert.js';
import {
  pearson, correlationMatrix, logReturns, realizedVol, pctChange, rangeStats, trendOf, blendTrend, fundingApr, betasVs,
  normalizedSeries, completedCandles, screenRow, insights, buildSummary, atrPct, alignedReturns, stdev,
} from '../public/trade/js/core/screener.js';

const DAY = 86400;
const T0 = 1_700_006_400; // 2023-11-15 00:00 UTC
const walk = (n, f) => Array.from({ length: n }, (_, i) => f(i));
function fromCloses(closes, { t0 = T0, tf = DAY, wick = 0.002 } = {}) {
  return closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { time: t0 + i * tf, open: o, high: Math.max(o, c) * (1 + wick), low: Math.min(o, c) * (1 - wick), close: c, volume: 1000 };
  });
}
/** Closes compounding the given log returns from `start`. */
function compound(rets, start = 100, k = 1) {
  const out = [start];
  for (const r of rets) out.push(out[out.length - 1] * Math.exp(k * r));
  return out;
}
const RETS = [0.01, -0.02, 0.015, 0.03, -0.01, 0.005, -0.025, 0.02, 0.01, -0.005, 0.012, -0.018, 0.022, 0, 0.007, -0.013, 0.009, 0.004, -0.006, 0.017];

const tests = [
  { name: 'pearson: identical series = 1, negated = −1, scaled = 1, constant = null', fn() {
    const x = [1, 3, 2, 5, 4, 6, 8, 7];
    near(pearson(x, x), 1, 1e-12);
    near(pearson(x, x.map((v) => -v)), -1, 1e-12);
    near(pearson(x, x.map((v) => 2 * v + 5)), 1, 1e-12);
    eq(pearson(x, x.map(() => 3)), null, 'zero variance');
    eq(pearson([1, 2], [2, 1]), null, 'too short');
    near(pearson([1, 2, 3, 4], [1, 3, 2, 4]), 0.8, 1e-12);
  } },
  { name: 'correlationMatrix: same and mirrored daily returns give ±1, aligned by timestamp', fn() {
    const btc = fromCloses(compound(RETS, 60000));
    const eth = fromCloses(compound(RETS, 1600)).filter((_, i) => i !== 6); // a missing day is aligned away
    const inv = fromCloses(compound(RETS, 1, -1));
    const m = correlationMatrix({ BTC: btc, ETH: eth, INV: inv }, 30, ['BTC', 'ETH', 'INV']);
    near(m.matrix[0][1], 1, 1e-9, 'BTC/ETH');
    near(m.matrix[0][2], -1, 1e-9, 'BTC/INV');
    near(m.matrix[1][2], -1, 1e-9, 'ETH/INV');
    eq(m.matrix[1][1], 1);
    eq(m.matrix[1][0], m.matrix[0][1], 'symmetric');
    eq(`${m.pairs[0].a}/${m.pairs[0].b}`, 'BTC/ETH', 'pairs sorted high → low');
    eq(m.pairs[0].n, RETS.length - 1, 'one return fewer for the gap');
    eq(correlationMatrix({ BTC: btc, ETH: eth }, 5).pairs[0].n, 5, 'window keeps the last N returns');
    const none = correlationMatrix({ BTC: btc, XRP: [] }, 30);
    eq(none.matrix[0][1], null, 'missing data → null');
  } },
  { name: 'realizedVol: annualized sample stdev of log returns', fn() {
    const r = 0.02;
    const closes = compound(walk(10, (i) => (i % 2 ? -r : r)));
    const lr = logReturns(closes);
    eq(lr.length, 10);
    near(lr[0], r, 1e-12);
    near(lr[1], -r, 1e-12);
    const sd = r * Math.sqrt(10 / 9); // mean 0, n − 1 in the denominator
    near(stdev(lr), sd, 1e-12);
    near(realizedVol(closes, 365), sd * Math.sqrt(365), 1e-9);
    near(realizedVol(closes, 8760), sd * Math.sqrt(8760), 1e-9, 'hourly bars');
    eq(realizedVol([100]), null);
    eq(logReturns([100, null, 110, 121]).length, 1, 'gaps break the chain');
  } },
  { name: 'pctChange, rangeStats and ATR%', fn() {
    const c = fromCloses([100, 110, 120, 90, 99], { wick: 0 });
    near(pctChange(c, 1), 0.1, 1e-12);
    near(pctChange(c, 4), -0.01, 1e-12);
    eq(pctChange(c, 5), null, 'not enough bars');
    const g = rangeStats(c, 30);
    eq(g.high, 120);
    eq(g.low, 90);
    near(g.fromHigh, 99 / 120 - 1, 1e-12);
    near(g.fromLow, 0.1, 1e-12);
    near(g.pos, 0.3, 1e-12);
    eq(rangeStats(c, 1).high, 99, 'window of the last candle only');
    eq(rangeStats(c, 1).low, 90);
    const flat = walk(20, (i) => ({ time: T0 + i * DAY, open: 100, high: 101, low: 99, close: 100 }));
    near(atrPct(flat, 14), 0.02, 1e-12, 'ATR 2 on a 100 close');
  } },
  { name: 'trendOf: steady rise = Strong up, steady fall = Strong down, flat = Neutral', fn() {
    const up = trendOf(fromCloses(walk(260, (i) => 100 * 1.004 ** i), { tf: 3600 }));
    eq(up.label, 'Strong up');
    eq(up.level, 2);
    eq(up.max, 5, 'five checks once EMA200 exists');
    const dn = trendOf(fromCloses(walk(260, (i) => 100 * 0.996 ** i)));
    eq(dn.label, 'Strong down');
    eq(dn.tone, 'down');
    eq(trendOf(fromCloses(walk(260, () => 100), { wick: 0.001 })).label, 'Neutral', 'ties do not vote');
    const short = trendOf(fromCloses(walk(60, (i) => 100 + i)));
    eq(short.max, 3, 'without 200 bars only EMA20/50 + Supertrend vote');
    eq(short.label, 'Strong up');
    eq(trendOf(fromCloses([1, 2, 3])), null, 'too short');
  } },
  { name: 'blendTrend weighs higher timeframes more', fn() {
    const b = blendTrend({ '15m': { s: -1 }, '1h': { s: -1 }, '4h': { s: 1 }, '1d': { s: 1 } });
    near(b.s, 0.4, 1e-12); // (−0.5 − 1 + 1.5 + 2) / 5
    eq(b.label, 'Up');
    eq(blendTrend({ '1d': { s: -1 }, '4h': { s: -0.6 } }).label, 'Strong down');
    eq(blendTrend({}), null);
  } },
  { name: 'fundingApr annualizes Delta 8-hour funding (× 3 × 365)', fn() {
    near(fundingApr(0.01), 10.95, 1e-9);
    near(fundingApr(-0.005), -5.475, 1e-9);
    near(fundingApr(0.01, 1), 3.65, 1e-9, 'once-a-day venues');
    eq(fundingApr(null), null);
    eq(fundingApr('abc'), null);
  } },
  { name: 'beta vs BTC: doubled log returns → β 2 and ρ 1; alignment by time', fn() {
    const btc = fromCloses(compound(RETS, 60000));
    const sol = fromCloses(compound(RETS, 150, 2));
    const b = betasVs({ BTC: btc, SOL: sol }, 90);
    near(b.SOL.beta, 2, 1e-9);
    near(b.SOL.rho, 1, 1e-9);
    eq(b.BTC.beta, 1);
    const r = alignedReturns(sol.slice(5), btc, 3);
    eq(r.n, 3);
    near(r.a[2], 2 * r.b[2], 1e-12);
  } },
  { name: 'normalizedSeries starts at 0 %; completedCandles drops the unfinished bar', fn() {
    const c = fromCloses([100, 105, 110, 99]);
    const ns = normalizedSeries(c, c[1].time);
    eq(ns.length, 3);
    eq(ns[0].value, 0);
    near(ns[2].value, (99 / 105 - 1) * 100, 1e-9);
    eq(completedCandles(c, DAY, c[3].time + 3600).length, 3, 'today is still forming');
    eq(completedCandles(c, DAY, c[3].time + DAY).length, 4);
    eq(normalizedSeries([], 0).length, 0);
  } },
  { name: 'screenRow: live ticker first, candles for the rest', fn() {
    const byTf = {
      '15m': fromCloses(walk(300, (i) => 100 * 1.001 ** i), { tf: 900 }),
      '1h': fromCloses(walk(400, (i) => 100 * 1.002 ** i), { tf: 3600 }),
      '4h': fromCloses(walk(300, (i) => 100 * 1.0025 ** i), { tf: 14400 }),
      '1d': fromCloses(walk(400, (i) => 100 * 1.003 ** i), { tf: DAY }),
    };
    const row = screenRow('BTC', byTf, { mark: 123, change: 0.02, funding: 0.01, oiUsd: 5e7, volumeUsd: 7e8 });
    eq(row.price, 123);
    eq(row.chg24h, 0.02);
    near(row.fundingApr, 10.95, 1e-9);
    eq(row.oiUsd, 5e7);
    near(row.chg7d, 1.002 ** 168 - 1, 1e-9, '7d from hourly candles');
    near(row.chg30d, 1.003 ** 30 - 1, 1e-9);
    near(row.vol30d, 0, 1e-9, 'constant growth has no volatility');
    eq(row.rsi['1h'], 100, 'no down closes');
    eq(row.trend['1d'].label, 'Strong up');
    eq(row.trendAll.label, 'Strong up');
    eq(row.spark.length, 168);
    near(row.range30.fromHigh, 0, 0.003);
    const bare = screenRow('BTC', byTf, null);
    near(bare.price, byTf['15m'][299].close, 1e-9, 'falls back to the last close');
    near(bare.chg24h, 1.002 ** 24 - 1, 1e-9);
    eq(bare.funding8h, null);
    eq(bare.fundingApr, null);
    const empty = screenRow('XRP', {}, null);
    eq(empty.price, null);
    eq(empty.trendAll, null);
  } },
  { name: 'insights: size the most volatile smaller, crowded funding, lockstep / decoupled pairs, RSI extremes', fn() {
    const rows = [
      { asset: 'BTC', vol30d: 0.4, funding8h: 0.01, rsi: { '1h': 55, '4h': 60, '1d': 58 }, chg7d: 0.01 },
      { asset: 'ETH', vol30d: 0.55, funding8h: 0.04, rsi: { '1h': 75, '4h': 72, '1d': 66 }, chg7d: 0.03 },
      { asset: 'SOL', vol30d: 0.8, funding8h: -0.01, rsi: { '1h': 40, '4h': 28, '1d': 25 }, chg7d: -0.04 },
    ];
    const corr = { days: 30, pairs: [{ a: 'BTC', b: 'ETH', rho: 0.92, n: 30 }, { a: 'ETH', b: 'SOL', rho: 0.5, n: 30 }, { a: 'BTC', b: 'SOL', rho: 0.2, n: 30 }] };
    const list = insights({ rows, corr }, { max: 12 });
    const text = list.map((i) => i.text).join('\n');
    ok(/SOL is the most volatile .*80% vs 40% for BTC.*smaller.*0\.5× the notional/.test(text), text);
    ok(/ETH funding is \+0\.0400% per 8h \(≈44% a year\): longs are crowded/.test(text), 'crowded longs');
    ok(/SOL funding is negative .*shorts are crowded/.test(text), 'crowded shorts');
    ok(/BTC and ETH move almost in lockstep \(30d correlation 0\.92\)/.test(text), 'lockstep');
    ok(/SOL has decoupled from BTC \(30d correlation 0\.20\) — a BTC hedge barely offsets SOL exposure/.test(text), 'decoupled');
    ok(/ETH is overbought on 1h and 4h \(RSI 75 · 72\)/.test(text), 'overbought');
    ok(/SOL is oversold on 4h and 1d/.test(text), 'oversold');
    ok(/ETH leads over 7 days \(\+3\.0%\) while SOL lags \(\u22124\.0%\)/.test(text), 'leader / laggard');
    eq(list[0].tone, 'warn', 'warnings rank first');
    eq(insights({ rows, corr }, { max: 3 }).length, 3);
    eq(insights({}).length, 0);
    eq(insights({ rows: [{ asset: 'BTC', vol30d: 0.4 }] }).length, 0, 'one asset has nothing to compare');
  } },
  { name: 'insights: trend alignment, daily-vs-intraday conflict, 30-day range proximity, beta', fn() {
    const T = (level) => ({ level, s: level / 2 });
    const rows = [
      { asset: 'BTC', trend: { '15m': T(1), '1h': T(2), '4h': T(1), '1d': T(2) }, range30: { high: 100, low: 80, fromHigh: -0.005, fromLow: 0.24 } },
      { asset: 'XRP', trend: { '15m': T(-1), '1h': T(-2), '4h': T(-1), '1d': T(-1) }, range30: { high: 1, low: 0.8, fromHigh: -0.19, fromLow: 0.01 } },
      { asset: 'ETH', trend: { '15m': T(1), '1h': T(1), '4h': T(0), '1d': T(-1) } },
    ];
    const text = insights({ rows, betas: { BTC: { beta: 1 }, XRP: { beta: 1.6, n: 90 }, ETH: { beta: 1.1, n: 90 } } }, { max: 12 }).map((i) => i.text).join('\n');
    ok(/BTC trends up on all four timeframes/.test(text), text);
    ok(/XRP trends down on all four timeframes/.test(text), 'aligned down');
    ok(/ETH: the daily trend is down but 1h has turned up/.test(text), 'conflict');
    ok(/BTC is 0\.5% below its 30-day high/.test(text), 'near high');
    ok(/XRP is 1\.0% above its 30-day low/.test(text), 'near low');
    ok(/XRP has a beta of 1\.60 to BTC \(90d\)/.test(text), 'beta');
  } },
  { name: 'buildSummary is compact, rounded and JSON-safe', fn() {
    const byTf = { '1d': fromCloses(walk(60, (i) => 100 + i)), '1h': fromCloses(walk(60, (i) => 100 + i), { tf: 3600 }) };
    const row = screenRow('BTC', byTf, { mark: 159.123456789, change: 0.012345678, funding: 0.0123456 });
    const s = buildSummary({ rows: [row], corr30: { pairs: [{ a: 'BTC', b: 'ETH', rho: 0.912345 }] }, insights: [{ text: 'x' }], source: 'live', at: '2026-01-01T00:00:00Z' });
    eq(s.assets.BTC.price, 159.123);
    eq(s.assets.BTC.chg24h, 0.0123);
    eq(s.assets.BTC.funding8hPct, 0.01235);
    eq(s.assets.BTC.trendByTf['1d'], 'Strong up');
    eq(s.correlations30d[0], { pair: 'BTC/ETH', rho: 0.91 });
    eq(s.insights, ['x']);
    eq(s.source, 'live');
    ok(JSON.stringify(s).length < 3000, 'small enough for the assistant context');
  } },
];

export default { name: 'trade-screener', tests };
