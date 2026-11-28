// Tests for the Artha Trade indicator library (public/trade/js/core/indicators.js).
// Reference values come from textbook tables (StockCharts' 10-day EMA and Wilder RSI examples), hand calculations
// spelled out in comments, or independent naive O(n·p) re-implementations defined in this file.
import { eq, ok, near } from './assert.js';
import {
  sma, ema, wma, rsi, macd, bollinger, atr, vwap, supertrend, stochRsi, adx, obv, donchian, pivots, swingLevels,
  wickStats, detectPatterns, volumeSpike, confluence, summarize, _rma, _trueRange, _utcDay, _lastValue, _PATTERN_LABELS,
} from '../public/trade/js/core/indicators.js';

// ------------------------------------------------------------------------------------------------- fixtures

const T0 = Date.UTC(2026, 0, 1) / 1000; // 2026-01-01T00:00:00Z — a UTC midnight
const HOUR = 3600;
const DAY = 86400;

/** mulberry32: deterministic PRNG so random fixtures are reproducible. */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCandles(n, seed = 1, { start = 100, drift = 0, vol = 1, step = HOUR, t0 = T0 } = {}) {
  const r = rng(seed);
  const out = [];
  let prev = start;
  for (let i = 0; i < n; i++) {
    const open = prev;
    const close = Math.max(start * 0.01, open + drift + (r() - 0.5) * 2 * vol);
    const high = Math.max(open, close) + r() * vol;
    const low = Math.min(open, close, Math.max(start * 0.005, Math.min(open, close) - r() * vol));
    out.push({ time: t0 + i * step, open, high, low, close, volume: 100 + Math.floor(r() * 900) });
    prev = close;
  }
  return out;
}

/** Regular trend: each candle opens at the previous close, moves `step`, with `wick` beyond the body on both ends. */
function trendCandles(n, start, step, { wick = 0.2, t0 = T0, volume = 100 } = {}) {
  const out = [];
  let p = start;
  for (let i = 0; i < n; i++) {
    const open = p;
    const close = p + step;
    out.push({ time: t0 + i * HOUR, open, high: Math.max(open, close) + wick, low: Math.min(open, close) - wick, close, volume });
    p = close;
  }
  return out;
}
const downtrend = () => trendCandles(30, 130, -1); // last candle: open 101, close 100, high 101.2, low 99.8 (ATR 1.4)
const uptrend = () => trendCandles(30, 70, 1); // last candle: open 99, close 100, high 100.2, low 98.8 (ATR 1.4)
/** Alternating 100→101 / 101→100 candles, all with range 99.5–101.5 (ATR = 2, no trend); ends with a close of 100. */
const sideways = (n = 30) => Array.from({ length: n }, (_, i) => (i % 2 === 0
  ? { time: T0 + i * HOUR, open: 100, high: 101.5, low: 99.5, close: 101, volume: 100 }
  : { time: T0 + i * HOUR, open: 101, high: 101.5, low: 99.5, close: 100, volume: 100 }));
/** Append bars to a series (hourly timestamps continue). */
const extend = (base, ...bars) => base.concat(bars.map((b, j) => ({ time: base[base.length - 1].time + (j + 1) * HOUR, volume: 100, ...b })));
const typesAt = (cs, index) => detectPatterns(cs).filter((p) => p.index === index).map((p) => p.type);
const seq = (n, f = (i) => i) => Array.from({ length: n }, (_, i) => f(i));
const closesOf = (cs) => cs.map((c) => c.close);
const last = (a) => a[a.length - 1];
const passes = (res) => Object.fromEntries(res.checks.map((c) => [c.key, c.pass]));
const CHECK_KEYS = ['trend', 'ema_stack', 'rsi', 'macd', 'supertrend', 'recent_pattern', 'volume', 'vwap', 'adx'];

function nearArr(actual, expected, eps, msg) {
  eq(actual.length, expected.length, `${msg}: length`);
  for (let i = 0; i < expected.length; i++) {
    if (expected[i] === null) eq(actual[i], null, `${msg}[${i}]`);
    else near(actual[i], expected[i], eps, `${msg}[${i}]`);
  }
}

/** Throws if any number anywhere inside `v` is NaN / ±Infinity, or an array holds `undefined`. */
function assertFinite(v, path) {
  if (typeof v === 'number') {
    ok(Number.isFinite(v), `${path} is ${v}`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => {
      ok(x !== undefined, `${path}[${i}] is undefined`);
      assertFinite(x, `${path}[${i}]`);
    });
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) assertFinite(v[k], `${path}.${k}`);
  }
}

// --------------------------------------------------------------------------- independent naive references

const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const naiveSma = (v, p) => v.map((_, i) => (i < p - 1 ? null : mean(v.slice(i - p + 1, i + 1))));

function naiveEma(v, p) {
  const out = v.map(() => null);
  if (v.length < p) return out;
  const k = 2 / (p + 1);
  let e = mean(v.slice(0, p));
  out[p - 1] = e;
  for (let i = p; i < v.length; i++) {
    e = v[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
}

function naiveWma(v, p) {
  return v.map((_, i) => {
    if (i < p - 1) return null;
    let num = 0;
    for (let j = 1; j <= p; j++) num += j * v[i - p + j];
    return num / ((p * (p + 1)) / 2);
  });
}

function naiveRsi(c, p) {
  const out = c.map(() => null);
  if (c.length <= p) return out;
  let g = 0;
  let l = 0;
  for (let i = 1; i <= p; i++) {
    const d = c[i] - c[i - 1];
    if (d > 0) g += d;
    else l -= d;
  }
  g /= p;
  l /= p;
  const val = () => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
  out[p] = val();
  for (let i = p + 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    g = (g * (p - 1) + Math.max(d, 0)) / p;
    l = (l * (p - 1) + Math.max(-d, 0)) / p;
    out[i] = val();
  }
  return out;
}

function naiveMacd(c, f, s, g) {
  const ef = naiveEma(c, f);
  const es = naiveEma(c, s);
  const line = c.map((_, i) => (ef[i] !== null && es[i] !== null ? ef[i] - es[i] : null));
  const sigTail = naiveEma(line.slice(s - 1), g);
  const signal = line.map((_, i) => (i < s - 1 ? null : sigTail[i - (s - 1)]));
  const hist = line.map((m, i) => (m !== null && signal[i] !== null ? m - signal[i] : null));
  return { macd: line, signal, hist };
}

function naiveBollinger(c, p, m) {
  const mid = [];
  const upper = [];
  const lower = [];
  c.forEach((_, i) => {
    if (i < p - 1) {
      mid.push(null);
      upper.push(null);
      lower.push(null);
      return;
    }
    const w = c.slice(i - p + 1, i + 1);
    const mu = mean(w);
    const sd = Math.sqrt(mean(w.map((x) => (x - mu) ** 2)));
    mid.push(mu);
    upper.push(mu + m * sd);
    lower.push(mu - m * sd);
  });
  return { mid, upper, lower };
}

function naiveAtr(cs, p) {
  const tr = cs.map((c, i) => (i === 0 ? c.high - c.low
    : Math.max(c.high - c.low, Math.abs(c.high - cs[i - 1].close), Math.abs(c.low - cs[i - 1].close))));
  const out = cs.map(() => null);
  if (cs.length < p) return out;
  let a = mean(tr.slice(0, p));
  out[p - 1] = a;
  for (let i = p; i < cs.length; i++) {
    a = (a * (p - 1) + tr[i]) / p;
    out[i] = a;
  }
  return out;
}

/** Wilder's original running-sum formulation (TR14 = TR14 − TR14/14 + TR), deliberately not an RMA. */
function naiveAdx(cs, p) {
  const n = cs.length;
  const adxOut = Array(n).fill(null);
  const pdiOut = Array(n).fill(null);
  const mdiOut = Array(n).fill(null);
  if (n <= p) return { adx: adxOut, pdi: pdiOut, mdi: mdiOut };
  const tr = [];
  const pdm = [];
  const mdm = [];
  for (let i = 1; i < n; i++) {
    const c = cs[i];
    const pr = cs[i - 1];
    const up = c.high - pr.high;
    const dn = pr.low - c.low;
    pdm[i] = up > dn && up > 0 ? up : 0;
    mdm[i] = dn > up && dn > 0 ? dn : 0;
    tr[i] = Math.max(c.high - c.low, Math.abs(c.high - pr.close), Math.abs(c.low - pr.close));
  }
  let str = 0;
  let sp = 0;
  let sm = 0;
  for (let i = 1; i <= p; i++) {
    str += tr[i];
    sp += pdm[i];
    sm += mdm[i];
  }
  const dx = [];
  for (let i = p; i < n; i++) {
    if (i > p) {
      str = str - str / p + tr[i];
      sp = sp - sp / p + pdm[i];
      sm = sm - sm / p + mdm[i];
    }
    const pdi = (100 * sp) / str;
    const mdi = (100 * sm) / str;
    pdiOut[i] = pdi;
    mdiOut[i] = mdi;
    dx[i] = (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
  }
  if (n >= 2 * p) {
    let a = 0;
    for (let i = p; i < 2 * p; i++) a += dx[i];
    a /= p;
    adxOut[2 * p - 1] = a;
    for (let i = 2 * p; i < n; i++) {
      a = (a * (p - 1) + dx[i]) / p;
      adxOut[i] = a;
    }
  }
  return { adx: adxOut, pdi: pdiOut, mdi: mdiOut };
}

function naiveStochRsi(c, rp, sp, kp, dp) {
  const r = naiveRsi(c, rp);
  const raw = r.map(() => null);
  for (let i = rp + sp - 1; i < c.length; i++) {
    const w = r.slice(i - sp + 1, i + 1);
    const hi = Math.max(...w);
    const lo = Math.min(...w);
    raw[i] = hi - lo > 1e-10 ? ((r[i] - lo) / (hi - lo)) * 100 : raw[i - 1] ?? 50;
  }
  const smaN = (v, p) => v.map((_, i) => {
    if (i < p - 1) return null;
    const w = v.slice(i - p + 1, i + 1);
    return w.some((x) => x === null) ? null : mean(w);
  });
  const k = smaN(raw, kp);
  return { k, d: smaN(k, dp) };
}

// StockCharts "Moving Averages" worksheet: 10-day EMA of these closes (rounded to cents) from day 10.
const SC_PRICES = [22.27, 22.19, 22.08, 22.17, 22.18, 22.13, 22.23, 22.43, 22.24, 22.29, 22.15, 22.39, 22.38, 22.61, 23.36,
  24.05, 23.75, 23.83, 23.95, 23.63, 23.82, 23.87, 23.65, 23.19, 23.10, 23.33, 22.68, 23.10, 22.40, 22.17];
// (Day 23 by hand: 23.5076 + (23.65 − 23.5076)·2/11 = 23.5335 → 23.53.)
const SC_EMA10 = [22.22, 22.21, 22.24, 22.27, 22.33, 22.52, 22.80, 22.97, 23.13, 23.28, 23.34, 23.43, 23.51, 23.53, 23.47,
  23.40, 23.39, 23.26, 23.23, 23.08, 22.92];
// Wilder's RSI example data (StockCharts "RSI" worksheet) and its RSI(14) column from index 14.
const WILDER = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328,
  45.6140, 46.2820, 46.2820, 46.0028, 46.0328, 46.4116, 46.2222, 45.6439, 46.2122, 46.2521, 45.7137, 46.4515, 45.7835,
  45.3548, 44.0288, 44.1783, 44.2181, 44.5672, 43.4205, 42.6628, 43.1314];
const SC_RSI14 = [70.53, 66.32, 66.55, 69.41, 66.36, 57.97, 62.93, 63.26, 56.06, 62.38, 54.71, 50.42, 39.99, 41.46, 41.87,
  45.46, 37.30, 33.08, 37.77];

// ------------------------------------------------------------------------------------------------------- tests

const tests = [
  // ------------------------------------------------------------------------------------- moving averages
  { name: 'sma: hand example [1..5], period 3 → [–, –, 2, 3, 4]', fn: () => eq(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]) },
  { name: 'sma: warm-up, empty, bad period and non-array input', fn: () => {
    eq(sma([1, 2], 3), [null, null]);
    eq(sma([], 3), []);
    eq(sma(null, 3), []);
    eq(sma([1, 2, 3], 0), [null, null, null]);
    eq(sma([1, 2, 3], 'abc'), [null, null, null]);
  } },
  { name: 'sma: an invalid value blanks every window containing it, then resumes', fn: () => {
    eq(sma([1, 2, 3, NaN, 5, 6, 7, 8], 3), [null, null, 2, null, null, null, 6, 7]);
    eq(sma([1, null, 3, 4], 2), [null, null, null, 3.5]);
  } },
  { name: 'sma: matches naive window mean on a 2000-bar BTC-scale random walk (no drift)', fn: () => {
    const v = closesOf(randomCandles(2000, 3, { start: 60000, vol: 150 }));
    nearArr(sma(v, 20), naiveSma(v, 20), 1e-6, 'sma20');
    nearArr(sma(v, 7), naiveSma(v, 7), 1e-6, 'sma7');
    nearArr(sma(v, 1), v, 1e-9, 'sma1');
  } },
  { name: 'ema: StockCharts 10-day EMA worksheet (22.22, 22.21 … 22.92)', fn: () => {
    const e = ema(SC_PRICES, 10);
    for (let i = 0; i < 9; i++) eq(e[i], null, `warm-up ${i}`);
    near(e[9], 222.21 / 10, 1e-9, 'seed = SMA of the first 10 closes');
    SC_EMA10.forEach((v, k) => near(e[9 + k], v, 0.0051, `EMA[${9 + k}]`));
  } },
  { name: 'ema: SMA seed; linear series lags by exactly (p−1)/2', fn: () => {
    const v = seq(50);
    const e = ema(v, 10);
    for (let i = 0; i < 9; i++) eq(e[i], null);
    eq(e[9], sma(v, 10)[9]);
    for (let i = 9; i < 50; i++) near(e[i], i - 4.5, 1e-9, `ema[${i}]`);
  } },
  { name: 'ema: matches naive recursion; resets after an invalid value', fn: () => {
    const v = closesOf(randomCandles(400, 5));
    nearArr(ema(v, 21), naiveEma(v, 21), 1e-9, 'ema21');
    // [1,2,3] → seed 1.5, then 1.5 + ⅔·(3 − 1.5) = 2.5; NaN resets; [4,5,6] → 4.5, then 5.5
    nearArr(ema([1, 2, 3, NaN, 4, 5, 6], 2), [null, 1.5, 2.5, null, null, 4.5, 5.5], 1e-12, 'ema2');
    eq(ema([1, 2], 5), [null, null]);
  } },
  { name: 'wma: hand example [1..5], period 3 → 14/6, 20/6, 26/6', fn: () => {
    nearArr(wma([1, 2, 3, 4, 5], 3), [null, null, 14 / 6, 20 / 6, 26 / 6], 1e-12, 'wma3');
    eq(wma([1, 2], 3), [null, null]);
    eq(wma('nope', 3), []);
  } },
  { name: 'wma: matches naive weighted mean over a long BTC-scale run', fn: () => {
    const v = closesOf(randomCandles(3000, 8, { start: 60000, vol: 200 }));
    nearArr(wma(v, 9), naiveWma(v, 9), 1e-6, 'wma9');
    nearArr(wma(v, 50), naiveWma(v, 50), 1e-6, 'wma50');
  } },

  // ----------------------------------------------------------------------------------------------- RSI
  { name: 'rsi: Wilder data set reproduces the StockCharts RSI(14) column (70.53, 66.32 … 37.77)', fn: () => {
    const r = rsi(WILDER, 14);
    for (let i = 0; i < 14; i++) eq(r[i], null, `warm-up ${i}`);
    SC_RSI14.forEach((v, k) => near(r[14 + k], v, 0.0051, `RSI[${14 + k}]`));
  } },
  { name: 'rsi: hand-computed first values on the 2-dp data (gains 3.34/14, losses 1.40/14 → 70.464; then 66.250)', fn: () => {
    const c = WILDER.map((x) => Math.round(x * 100) / 100);
    const r = rsi(c);
    near(r[14], 100 - 100 / (1 + 3.34 / 1.4), 1e-9, 'RSI[14] exact');
    near(r[14], 70.4641, 1e-4, 'RSI[14]');
    // next close 46.00 (−0.28): avgGain = 3.34·13/196, avgLoss = (1.40·13/14 + 0.28)/14
    near(r[15], 100 - 100 / (1 + (3.34 * 13) / 196 / ((1.3 + 0.28) / 14)), 1e-9, 'RSI[15] exact');
    near(r[15], 66.2496, 1e-4, 'RSI[15]');
  } },
  { name: 'rsi: matches naive Wilder implementation on random data (periods 14 and 5)', fn: () => {
    const c = closesOf(randomCandles(500, 21));
    nearArr(rsi(c), naiveRsi(c, 14), 1e-9, 'rsi14');
    nearArr(rsi(c, 5), naiveRsi(c, 5), 1e-9, 'rsi5');
  } },
  { name: 'rsi: all gains 100, all losses 0, flat 50, period-2 hand example, short input nulls', fn: () => {
    eq(rsi(seq(20)).slice(14), [100, 100, 100, 100, 100, 100]);
    eq(rsi(seq(20, (i) => 100 - i)).slice(14), [0, 0, 0, 0, 0, 0]);
    eq(rsi(Array(20).fill(5)).slice(14), [50, 50, 50, 50, 50, 50]);
    // changes +1, −1 → avg 0.5/0.5 → 50; then +1 → gain (0.5+1)/2 = 0.75, loss 0.25 → RS 3 → 75
    eq(rsi([1, 2, 1, 2], 2), [null, null, 50, 75]);
    eq(rsi([1, 2, 3]), [null, null, null]);
    eq(rsi([]), []);
  } },

  // ---------------------------------------------------------------------------------------------- MACD
  { name: 'macd: linear series → MACD 7 = (26−12)/2, signal 7, hist 0, warm-up 25 / 33', fn: () => {
    const m = macd(seq(60));
    for (let i = 0; i < 25; i++) eq(m.macd[i], null, `macd warm-up ${i}`);
    for (let i = 0; i < 33; i++) {
      eq(m.signal[i], null, `signal warm-up ${i}`);
      eq(m.hist[i], null, `hist warm-up ${i}`);
    }
    for (let i = 25; i < 60; i++) near(m.macd[i], 7, 1e-9, `macd[${i}]`);
    for (let i = 33; i < 60; i++) {
      near(m.signal[i], 7, 1e-9, `signal[${i}]`);
      near(m.hist[i], 0, 1e-9, `hist[${i}]`);
    }
  } },
  { name: 'macd: matches naive EMA-difference implementation (12/26/9 and 5/13/4)', fn: () => {
    const c = closesOf(randomCandles(400, 31, { vol: 2 }));
    for (const [f, s, g] of [[12, 26, 9], [5, 13, 4]]) {
      const got = macd(c, f, s, g);
      const want = naiveMacd(c, f, s, g);
      nearArr(got.macd, want.macd, 1e-9, `macd ${f}/${s}`);
      nearArr(got.signal, want.signal, 1e-9, `signal ${f}/${s}/${g}`);
      nearArr(got.hist, want.hist, 1e-9, `hist ${f}/${s}/${g}`);
    }
  } },
  { name: 'macd: short / empty / bad-parameter input → aligned null arrays', fn: () => {
    eq(macd([1, 2, 3]), { macd: [null, null, null], signal: [null, null, null], hist: [null, null, null] });
    eq(macd([]), { macd: [], signal: [], hist: [] });
    eq(macd([1, 2], 0), { macd: [null, null], signal: [null, null], hist: [null, null] });
  } },

  // ----------------------------------------------------------------------------------------- Bollinger
  { name: 'bollinger: closes 1..20 → mid 10.5, population σ = √33.25, width 4σ/10.5', fn: () => {
    const b = bollinger(seq(20, (i) => i + 1));
    for (let i = 0; i < 19; i++) eq(b.mid[i], null);
    const sd = Math.sqrt(33.25); // population variance of 1..20 = (20² − 1)/12
    near(sd, 5.7662813, 1e-7);
    near(b.mid[19], 10.5, 1e-12);
    near(b.upper[19], 10.5 + 2 * sd, 1e-9);
    near(b.lower[19], 10.5 - 2 * sd, 1e-9);
    near(b.width[19], (4 * sd) / 10.5, 1e-9);
  } },
  { name: 'bollinger: flat series → bands collapse onto the mid, width 0 (no NaN)', fn: () => {
    const b = bollinger(Array(30).fill(60000));
    eq(b.mid.slice(19), Array(11).fill(60000));
    eq(b.upper.slice(19), Array(11).fill(60000));
    eq(b.lower.slice(19), Array(11).fill(60000));
    eq(b.width.slice(19), Array(11).fill(0));
  } },
  { name: 'bollinger: matches naive population σ at BTC prices over 1500 bars', fn: () => {
    const c = closesOf(randomCandles(1500, 4, { start: 60000, vol: 80 }));
    const got = bollinger(c, 20, 2);
    const want = naiveBollinger(c, 20, 2);
    nearArr(got.mid, want.mid, 1e-6, 'mid');
    nearArr(got.upper, want.upper, 1e-6, 'upper');
    nearArr(got.lower, want.lower, 1e-6, 'lower');
  } },

  // ----------------------------------------------------------------------------------------------- ATR
  { name: 'atr: hand-computed period-3 example including a gap (2, 8/3, 22/9, 111.5/27)', fn: () => {
    const cs = [
      { time: T0, open: 9, high: 10, low: 8, close: 9 }, // TR 2 (no previous close)
      { time: T0 + HOUR, open: 9, high: 11, low: 9, close: 10.5 }, // TR max(2, 2, 0) = 2
      { time: T0 + 2 * HOUR, open: 10.5, high: 12, low: 10, close: 11 }, // TR max(2, 1.5, 0.5) = 2 → ATR 6/3 = 2
      { time: T0 + 3 * HOUR, open: 11, high: 15, low: 11, close: 14 }, // TR 4 → (2·2 + 4)/3 = 8/3
      { time: T0 + 4 * HOUR, open: 13, high: 13, low: 12, close: 12.5 }, // TR max(1, 1, 2) = 2 → (16/3 + 2)/3 = 22/9
      { time: T0 + 5 * HOUR, open: 19.5, high: 20, low: 19, close: 19.5 }, // gap: TR max(1, 7.5, 6.5) = 7.5 → 111.5/27
    ];
    eq(_trueRange(cs), [2, 2, 2, 4, 2, 7.5]);
    nearArr(atr(cs, 3), [null, null, 2, 8 / 3, 22 / 9, 111.5 / 27], 1e-12, 'atr3');
    near(atr(cs, 3)[5], 4.12963, 1e-5);
  } },
  { name: 'atr: matches naive Wilder ATR; constant-range candles give a constant ATR', fn: () => {
    const cs = randomCandles(500, 41, { vol: 3 });
    nearArr(atr(cs), naiveAtr(cs, 14), 1e-9, 'atr14');
    nearArr(atr(cs, 5), naiveAtr(cs, 5), 1e-9, 'atr5');
    const flat = seq(20, (i) => ({ time: T0 + i * HOUR, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
    eq(atr(flat).slice(13), Array(7).fill(2));
    eq(atr(flat.slice(0, 5)), [null, null, null, null, null]);
  } },
  { name: '_rma: Wilder smoothing hand example [1..5], period 3 → 2, 8/3, 31/9', fn: () => {
    nearArr(_rma([1, 2, 3, 4, 5], 3), [null, null, 2, 8 / 3, 31 / 9], 1e-12, 'rma');
    eq(_rma([1, 2], 0), [null, null]);
  } },

  // ---------------------------------------------------------------------------------------------- VWAP
  { name: 'vwap: typical-price VWAP, resets at UTC midnight (hand example 10, 11.5 | 20, 21.5)', fn: () => {
    const d = T0 + 22 * HOUR; // 22:00 UTC
    const cs = [
      { time: d, open: 10, high: 11, low: 9, close: 10, volume: 100 }, // tp 10
      { time: d + HOUR, open: 11, high: 13, low: 11, close: 12, volume: 300 }, // tp 12 → (1000 + 3600)/400 = 11.5
      { time: d + 2 * HOUR, open: 20, high: 21, low: 19, close: 20, volume: 50 }, // 00:00 → new session, tp 20
      { time: d + 3 * HOUR, open: 21, high: 24, low: 21, close: 21, volume: 150 }, // tp 22 → (1000 + 3300)/200 = 21.5
    ];
    nearArr(vwap(cs), [10, 11.5, 20, 21.5], 1e-12, 'vwap');
  } },
  { name: 'vwap: no session volume → null; millisecond timestamps tolerated', fn: () => {
    const cs = [
      { time: T0 * 1000, open: 1, high: 2, low: 1, close: 1.5, volume: 0 },
      { time: (T0 + HOUR) * 1000, open: 1.5, high: 3, low: 1.5, close: 3, volume: 10 }, // tp 2.5
      { time: (T0 + DAY) * 1000, open: 3, high: 3, low: 3, close: 3, volume: 0 }, // next day, no volume yet
    ];
    eq(vwap(cs), [null, 2.5, null]);
    eq(vwap([]), []);
    eq(vwap([{ time: T0, high: 1, low: 1 }]), [null]);
  } },

  // ---------------------------------------------------------------------------------------- Supertrend
  { name: 'supertrend: steady rise then crash → up, then exactly one flip to down', fn: () => {
    const cs = trendCandles(60, 100, 1).concat(trendCandles(30, 160, -2, { t0: T0 + 60 * HOUR }));
    const { value, dir } = supertrend(cs, 10, 3);
    for (let i = 0; i < 9; i++) {
      eq(dir[i], null, `dir warm-up ${i}`);
      eq(value[i], null, `value warm-up ${i}`);
    }
    eq(dir[9], 1);
    eq(dir[59], 1);
    eq(dir[89], -1);
    let flips = 0;
    for (let i = 10; i < 90; i++) if (dir[i] !== dir[i - 1]) flips++;
    eq(flips, 1);
    ok(value[59] < cs[59].close, 'up: line below price');
    ok(value[89] > cs[89].close, 'down: line above price');
  } },
  { name: 'supertrend: dir ∈ {1, −1} after warm-up and the line sits on the correct side of the close', fn: () => {
    const cs = randomCandles(400, 11, { vol: 2 });
    const { value, dir } = supertrend(cs);
    for (let i = 0; i < 400; i++) {
      if (i < 9) {
        eq(dir[i], null);
        continue;
      }
      ok(dir[i] === 1 || dir[i] === -1, `dir[${i}] = ${dir[i]}`);
      if (dir[i] === 1) ok(cs[i].close >= value[i], `close below up-line at ${i}`);
      else ok(cs[i].close <= value[i], `close above down-line at ${i}`);
    }
    eq(supertrend(cs.slice(0, 5)), { value: [null, null, null, null, null], dir: [null, null, null, null, null] });
  } },
  { name: 'supertrend: band ratchet — line never falls during an up-run, never rises during a down-run', fn: () => {
    const cs = randomCandles(400, 11, { vol: 2 });
    const { value, dir } = supertrend(cs);
    let checked = 0;
    for (let i = 1; i < cs.length; i++) {
      if (dir[i] === null || dir[i] !== dir[i - 1]) continue;
      checked++;
      if (dir[i] === 1) ok(value[i] >= value[i - 1] - 1e-9, `up-run line fell at ${i}`);
      else ok(value[i] <= value[i - 1] + 1e-9, `down-run line rose at ${i}`);
    }
    ok(checked > 300, `only ${checked} bars checked`);
  } },

  // ------------------------------------------------------------------------------------------ StochRSI
  { name: 'stochRsi: %K from index 29, %D from 31, always within 0..100', fn: () => {
    const s = stochRsi(closesOf(randomCandles(200, 5)));
    eq(s.k.length, 200);
    eq(s.k.findIndex((x) => x !== null), 29);
    eq(s.d.findIndex((x) => x !== null), 31);
    for (const arr of [s.k, s.d]) arr.forEach((x, i) => ok(x === null || (x >= 0 && x <= 100), `value ${x} at ${i}`));
    ok(s.k.slice(29).every((x) => x !== null), 'no gaps after warm-up');
  } },
  { name: 'stochRsi: matches naive RSI → stochastic → SMA pipeline; flat input stays at 50', fn: () => {
    const c = closesOf(randomCandles(300, 6));
    const got = stochRsi(c);
    const want = naiveStochRsi(c, 14, 14, 3, 3);
    nearArr(got.k, want.k, 1e-9, 'k');
    nearArr(got.d, want.d, 1e-9, 'd');
    const g2 = stochRsi(c, 7, 10, 2, 4);
    const w2 = naiveStochRsi(c, 7, 10, 2, 4);
    nearArr(g2.k, w2.k, 1e-9, 'k(7,10,2)');
    nearArr(g2.d, w2.d, 1e-9, 'd(7,10,2,4)');
    eq(last(stochRsi(Array(60).fill(10)).k), 50);
  } },

  // ----------------------------------------------------------------------------------------------- ADX
  { name: 'adx: matches naive Wilder running-sum implementation (ADX, +DI, −DI)', fn: () => {
    const cs = randomCandles(400, 51, { vol: 2 });
    const got = adx(cs);
    const want = naiveAdx(cs, 14);
    nearArr(got.adx, want.adx, 1e-8, 'adx');
    nearArr(got.pdi, want.pdi, 1e-8, 'pdi');
    nearArr(got.mdi, want.mdi, 1e-8, 'mdi');
  } },
  { name: 'adx: perfect uptrend → +DI 100/1.4, −DI 0, ADX 100; warm-up 14 / 27', fn: () => {
    const d = adx(trendCandles(80, 100, 1)); // +DM = 1, −DM = 0, TR = 1.4 every bar
    eq(d.pdi[13], null);
    eq(d.adx[26], null);
    near(d.pdi[14], 100 / 1.4, 1e-9);
    near(d.mdi[14], 0, 1e-12);
    near(d.adx[27], 100, 1e-9);
    near(last(d.adx), 100, 1e-9);
  } },
  { name: 'adx: flat candles → zeros instead of NaN', fn: () => {
    const flat = seq(40, (i) => ({ time: T0 + i * HOUR, open: 100, high: 100, low: 100, close: 100, volume: 1 }));
    const d = adx(flat);
    eq(d.adx.slice(27), Array(13).fill(0));
    eq(d.pdi.slice(14), Array(26).fill(0));
    eq(d.mdi.slice(14), Array(26).fill(0));
  } },

  // --------------------------------------------------------------------------------- OBV / Donchian / volume
  { name: 'obv: hand example → 0, +200, −150, unchanged, +300', fn: () => {
    const cs = [[10, 100], [11, 200], [10.5, 150], [10.5, 120], [12, 300]].map(([close, volume], i) => (
      { time: T0 + i * HOUR, open: close, high: close, low: close, close, volume }));
    eq(obv(cs), [0, 200, 50, 50, 350]);
    eq(obv([]), []);
  } },
  { name: 'donchian: hand example, period 3', fn: () => {
    const cs = [[5, 1], [7, 2], [6, 3], [8, 1], [4, 2]].map(([high, low], i) => (
      { time: T0 + i * HOUR, open: (high + low) / 2, high, low, close: (high + low) / 2, volume: 1 }));
    const d = donchian(cs, 3);
    eq(d.upper, [null, null, 7, 8, 8]);
    eq(d.lower, [null, null, 1, 1, 1]);
    eq(d.mid, [null, null, 4, 4.5, 4.5]);
    eq(donchian(cs), { upper: [null, null, null, null, null], lower: [null, null, null, null, null], mid: [null, null, null, null, null] });
  } },
  { name: 'volumeSpike: flags only the spike after warm-up (1000 > 2 × 145)', fn: () => {
    const cs = seq(30, (i) => ({ time: T0 + i * HOUR, open: 1, high: 1, low: 1, close: 1, volume: i === 25 || i === 5 ? 1000 : 100 }));
    const v = volumeSpike(cs);
    eq(v.length, 30);
    eq(v.map((x, i) => (x ? i : -1)).filter((i) => i >= 0), [25]); // index 5 is inside the 20-bar warm-up
    eq(volumeSpike(cs, 20, 10)[25], false); // 1000 < 10 × 145
    eq(volumeSpike([]), []);
  } },

  // -------------------------------------------------------------------------------------------- pivots
  { name: 'pivots: classic floor pivots from the previous UTC day (H 120, L 95, C 110 → P 108.33)', fn: () => {
    const cs = [{ time: T0 - HOUR, open: 100, high: 101, low: 99, close: 100, volume: 1 }]; // 2025-12-31 23:00
    for (let h = 0; h < 24; h++) {
      let c = { time: T0 + h * HOUR, open: 100, high: 105, low: 98, close: 102, volume: 1 };
      if (h === 5) c.high = 120;
      if (h === 17) c.low = 95;
      if (h === 23) c = { ...c, open: 108, high: 111, low: 107, close: 110 };
      cs.push(c);
    }
    for (let h = 0; h < 3; h++) cs.push({ time: T0 + DAY + h * HOUR, open: 110, high: 130, low: 50, close: 111, volume: 1 }); // today
    const pv = pivots(cs);
    const P = (120 + 95 + 110) / 3;
    eq(Object.keys(pv).sort(), ['p', 'r1', 'r2', 'r3', 's1', 's2', 's3']);
    near(pv.p, P, 1e-9);
    near(pv.r1, 2 * P - 95, 1e-9);
    near(pv.s1, 2 * P - 120, 1e-9);
    near(pv.r2, P + 25, 1e-9);
    near(pv.s2, P - 25, 1e-9);
    near(pv.r3, 120 + 2 * (P - 95), 1e-9);
    near(pv.s3, 95 - 2 * (120 - P), 1e-9);
    [[pv.p, 108.3333], [pv.r1, 121.6667], [pv.r2, 133.3333], [pv.r3, 146.6667], [pv.s1, 96.6667], [pv.s2, 83.3333], [pv.s3, 71.6667]]
      .forEach(([got, want]) => near(got, want, 1e-4));
    eq(pivots(cs.slice(1)), pv, 'data starting exactly at 00:00 still covers the whole day');
  } },
  { name: 'pivots: daily candles use the previous candle', fn: () => {
    const daily = [
      { time: T0, open: 7, high: 10, low: 5, close: 8, volume: 1 },
      { time: T0 + DAY, open: 8, high: 12, low: 6, close: 11, volume: 1 },
      { time: T0 + 2 * DAY, open: 11, high: 30, low: 1, close: 20, volume: 1 }, // today, in progress
    ];
    const pv = pivots(daily); // H 12, L 6, C 11 → P = 29/3
    near(pv.p, 29 / 3, 1e-12);
    near(pv.r1, 58 / 3 - 6, 1e-12);
    near(pv.s1, 58 / 3 - 12, 1e-12);
    near(pv.r2, 29 / 3 + 6, 1e-12);
    eq(pivots(daily.slice(1)), pv);
  } },
  { name: 'pivots: null without a complete previous day', fn: () => {
    const hourly = seq(40, (i) => ({ time: T0 + 3 * HOUR + i * HOUR, open: 1, high: 2, low: 0.5, close: 1, volume: 1 }));
    eq(pivots(hourly), null, 'previous day starts at 03:00 → partial');
    eq(pivots(hourly.slice(0, 10)), null, 'single day');
    eq(pivots([]), null);
    eq(pivots(null), null);
    eq(pivots([{ time: 'x', high: 1, low: 1, close: 1 }]), null);
  } },

  // -------------------------------------------------------------------------------------- swing levels
  { name: 'swingLevels: swing highs 110.5/110.7/110.4 merge (0.3%), lows split into 89.55 ×2 and 94.5 ×1', fn: () => {
    const WP = [[0, 100], [5, 110], [11, 90], [17, 110.2], [23, 90.1], [29, 109.9], [35, 95], [41, 100]];
    const mids = [];
    for (let s = 0; s < WP.length - 1; s++) {
      const [i0, v0] = WP[s];
      const [i1, v1] = WP[s + 1];
      for (let i = i0; i < i1; i++) mids.push(v0 + ((v1 - v0) * (i - i0)) / (i1 - i0));
    }
    mids.push(100);
    const cs = mids.map((m, i) => ({ time: T0 + i * HOUR, open: m, high: m + 0.5, low: m - 0.5, close: m, volume: 1 }));
    const lv = swingLevels(cs);
    eq(lv.length, 3);
    eq(lv.map((l) => [l.type, l.touches, l.lastTime]), [
      ['resistance', 3, T0 + 29 * HOUR], ['support', 2, T0 + 23 * HOUR], ['support', 1, T0 + 35 * HOUR]]);
    near(lv[0].price, (110.5 + 110.7 + 110.4) / 3, 1e-9);
    near(lv[1].price, 89.55, 1e-9);
    near(lv[2].price, 94.5, 1e-9);
    eq(swingLevels(cs, 3, 3, 2).length, 2);
    const tight = swingLevels(cs, 3, 3, 6, 0.001); // 0.1%: 110.7 and 89.6 no longer merge
    eq(tight.length, 5);
    eq(tight[0].touches, 2);
    near(tight[0].price, 110.45, 1e-9);
  } },
  { name: 'swingLevels: short or empty input → []', fn: () => {
    eq(swingLevels([]), []);
    eq(swingLevels(null), []);
    eq(swingLevels(randomCandles(6)), []);
    eq(swingLevels(randomCandles(100), 3, 3, 0), []);
    ok(swingLevels(randomCandles(300, 3)).length <= 6);
  } },

  // ----------------------------------------------------------------------------------------- wickStats
  { name: 'wickStats: bullish and bearish hand examples', fn: () => {
    const a = wickStats({ open: 10, high: 12, low: 9, close: 11 });
    eq([a.body, a.range, a.upperWick, a.lowerWick, a.bullish], [1, 3, 1, 1, true]);
    near(a.bodyPct, 100 / 3, 1e-9);
    near(a.upperPct, 100 / 3, 1e-9);
    near(a.lowerPct, 100 / 3, 1e-9);
    const b = wickStats({ open: 11, high: 11.5, low: 8, close: 10 });
    eq([b.body, b.range, b.upperWick, b.lowerWick, b.bullish], [1, 3.5, 0.5, 2, false]);
    near(b.bodyPct, 28.5714, 1e-4);
    near(b.upperPct, 14.2857, 1e-4);
    near(b.lowerPct, 57.1429, 1e-4);
  } },
  { name: 'wickStats: zero range, inconsistent OHLC and invalid input', fn: () => {
    eq(wickStats({ open: 5, high: 5, low: 5, close: 5 }), { body: 0, range: 0, upperWick: 0, lowerWick: 0, bodyPct: 0, upperPct: 0, lowerPct: 0, bullish: false });
    const w = wickStats({ open: 10, high: 9, low: 8, close: 11 }); // high below the body → treated as 11
    eq([w.range, w.upperWick, w.lowerWick], [3, 0, 2]);
    eq(wickStats(null), null);
    eq(wickStats({ open: 1 }), null);
    eq(wickStats({ open: '1', high: 2, low: 0, close: 1 }), null);
  } },

  // ------------------------------------------------------------------------------------------ patterns
  { name: 'patterns: hammer after a downtrend vs hanging man after an uptrend (same candle)', fn: () => {
    const bar = { open: 100, high: 100.5, low: 97.5, close: 100.4 }; // lower wick 83%, body 13%, upper wick 3%
    const down = extend(downtrend(), bar);
    const t1 = typesAt(down, 30);
    ok(t1.includes('hammer') && !t1.includes('hanging_man'), `after downtrend: ${t1}`);
    const p = detectPatterns(down).find((x) => x.index === 30 && x.type === 'hammer');
    eq([p.bias, p.label, p.time], ['bullish', 'Hammer', down[30].time]);
    const t2 = typesAt(extend(uptrend(), bar), 30);
    ok(t2.includes('hanging_man') && !t2.includes('hammer'), `after uptrend: ${t2}`);
  } },
  { name: 'patterns: shooting star after an uptrend vs inverted hammer after a downtrend', fn: () => {
    const bar = { open: 100, high: 102.5, low: 99.5, close: 99.6 }; // upper wick 83%
    const t1 = typesAt(extend(uptrend(), bar), 30);
    ok(t1.includes('shooting_star') && !t1.includes('inverted_hammer'), `after uptrend: ${t1}`);
    const t2 = typesAt(extend(downtrend(), bar), 30);
    ok(t2.includes('inverted_hammer') && !t2.includes('shooting_star'), `after downtrend: ${t2}`);
  } },
  { name: 'patterns: bullish & bearish engulfing (and a non-engulfing control)', fn: () => {
    ok(typesAt(extend(downtrend(), { open: 99.9, high: 101.6, low: 99.8, close: 101.5 }), 30).includes('bullish_engulfing'));
    ok(typesAt(extend(uptrend(), { open: 100.1, high: 100.2, low: 98.4, close: 98.5 }), 30).includes('bearish_engulfing'));
    const t = typesAt(extend(downtrend(), { open: 100, high: 100.8, low: 99.9, close: 100.7 }), 30);
    ok(!t.includes('bullish_engulfing'), `close 100.7 < prior open 101: ${t}`);
  } },
  { name: 'patterns: morning star & evening star', fn: () => {
    const ms = extend(downtrend(),
      { open: 100, high: 100.2, low: 96.8, close: 97 }, // long bearish
      { open: 96.9, high: 97.1, low: 96.4, close: 96.7 }, // small star
      { open: 96.8, high: 99.3, low: 96.7, close: 99.2 }); // bullish close above the first body's midpoint 98.5
    ok(typesAt(ms, 32).includes('morning_star'), `${typesAt(ms, 32)}`);
    const es = extend(uptrend(),
      { open: 100, high: 103.2, low: 99.8, close: 103 },
      { open: 103.1, high: 103.6, low: 102.9, close: 103.3 },
      { open: 103.2, high: 103.3, low: 100.7, close: 100.8 }); // below the midpoint 101.5
    ok(typesAt(es, 32).includes('evening_star'), `${typesAt(es, 32)}`);
    const weak = extend(downtrend(), ms[30], ms[31], { open: 96.8, high: 98.1, low: 96.7, close: 98 }); // below midpoint
    ok(!typesAt(weak, 32).includes('morning_star'));
  } },
  { name: 'patterns: doji and inside bar are neutral', fn: () => {
    const dj = detectPatterns(extend(sideways(), { open: 100, high: 101, low: 99, close: 100.05 })).filter((p) => p.index === 30);
    ok(dj.some((p) => p.type === 'doji' && p.bias === 'neutral'), JSON.stringify(dj));
    const ib = extend(sideways(), { open: 100, high: 103, low: 98, close: 102 }, { open: 101.8, high: 102.5, low: 99, close: 101 });
    ok(typesAt(ib, 31).includes('inside_bar'));
    ok(!typesAt(ib, 30).includes('inside_bar'), 'the mother bar is not inside');
    eq(detectPatterns(ib).find((p) => p.type === 'inside_bar').bias, 'neutral');
  } },
  { name: 'patterns: three white soldiers / three black crows, reported once per run', fn: () => {
    const ws = extend(sideways(),
      { open: 100, high: 101.6, low: 99.9, close: 101.5 },
      { open: 101.5, high: 103.1, low: 101.4, close: 103 },
      { open: 103, high: 104.6, low: 102.9, close: 104.5 },
      { open: 104.5, high: 106.1, low: 104.4, close: 106 });
    ok(typesAt(ws, 32).includes('three_white_soldiers'));
    ok(!typesAt(ws, 33).includes('three_white_soldiers'), 'a 4th soldier does not re-fire');
    // sideways(29) ends on a bullish candle, so the run of crows starts at index 29 and completes at 31.
    const crows = [
      { open: 101, high: 101.1, low: 99.4, close: 99.5 },
      { open: 99.5, high: 99.6, low: 97.9, close: 98 },
      { open: 98, high: 98.1, low: 96.4, close: 96.5 }];
    const bc = extend(sideways(29), ...crows);
    ok(typesAt(bc, 31).includes('three_black_crows'), `${typesAt(bc, 31)}`);
    // A moderately bearish candle before the run (sideways(30) ends 101 → 100) is itself a valid first crow.
    const early = extend(sideways(), ...crows);
    eq(detectPatterns(early).filter((p) => p.type === 'three_black_crows').map((p) => p.index), [31]);
    eq(detectPatterns(downtrend()).filter((p) => p.type === 'three_black_crows').map((p) => p.index), [2]);
  } },
  { name: 'patterns: pin bars need the tail to pierce the previous candle', fn: () => {
    ok(typesAt(extend(downtrend(), { open: 100, high: 100.5, low: 97.5, close: 100.4 }), 30).includes('bullish_pin_bar'));
    ok(typesAt(extend(uptrend(), { open: 100, high: 102.5, low: 99.5, close: 99.6 }), 30).includes('bearish_pin_bar'));
    const t = typesAt(extend(sideways(), { open: 100.9, high: 101.2, low: 99.6, close: 101.1 }), 30); // low 99.6 > prior low 99.5
    ok(!t.includes('bullish_pin_bar'), `${t}`);
  } },
  { name: 'patterns: long wicks only on candles larger than 1.2 × ATR', fn: () => {
    const big = extend(sideways(), { open: 100, high: 100.6, low: 97, close: 100.4 }); // range 3.6 > 2.4, lower wick 83%
    ok(typesAt(big, 30).includes('long_lower_wick'));
    eq(detectPatterns(big).find((p) => p.type === 'long_lower_wick').bias, 'bullish');
    const small = extend(sideways(), { open: 100, high: 100.3, low: 98.6, close: 100.2 }); // range 1.7 < 2.4
    ok(!typesAt(small, 30).includes('long_lower_wick'));
    const up = extend(sideways(), { open: 100.4, high: 103.5, low: 100, close: 100.2 }); // range 3.5, upper wick 89%
    ok(typesAt(up, 30).includes('long_upper_wick'));
    eq(detectPatterns(up).find((p) => p.type === 'long_upper_wick').bias, 'bearish');
  } },
  { name: 'patterns: output shape, ordering, labels/bias mapping and options', fn: () => {
    const BIAS = { doji: 'neutral', inside_bar: 'neutral', hammer: 'bullish', inverted_hammer: 'bullish', bullish_engulfing: 'bullish',
      bullish_pin_bar: 'bullish', morning_star: 'bullish', three_white_soldiers: 'bullish', long_lower_wick: 'bullish',
      shooting_star: 'bearish', hanging_man: 'bearish', bearish_engulfing: 'bearish', bearish_pin_bar: 'bearish',
      evening_star: 'bearish', three_black_crows: 'bearish', long_upper_wick: 'bearish' };
    eq(Object.keys(_PATTERN_LABELS).sort(), Object.keys(BIAS).sort());
    const cs = randomCandles(600, 13, { vol: 1.5 });
    const pats = detectPatterns(cs);
    ok(pats.length > 20, `only ${pats.length} patterns`);
    let prev = -1;
    for (const p of pats) {
      eq(Object.keys(p), ['index', 'time', 'type', 'bias', 'strength', 'label']);
      eq(p.bias, BIAS[p.type], p.type);
      eq(p.label, _PATTERN_LABELS[p.type]);
      eq(p.time, cs[p.index].time);
      ok(p.strength >= 0 && p.strength <= 1, `strength ${p.strength}`);
      ok(p.index >= prev, 'ordered by index');
      prev = p.index;
    }
    eq(detectPatterns(cs, { lookback: 50 }), pats.filter((p) => p.index >= 550));
    eq(detectPatterns(cs, { types: ['doji', 'hammer'] }), pats.filter((p) => p.type === 'doji' || p.type === 'hammer'));
    ok(detectPatterns(cs, { minStrength: 0.6 }).every((p) => p.strength >= 0.6));
    eq(detectPatterns([]), []);
    eq(detectPatterns(undefined), []);
    eq(detectPatterns(cs.slice(0, 1), null).filter((p) => p.type !== 'doji'), []);
  } },

  // ----------------------------------------------------------------------------------- confluence & summary
  { name: 'confluence: noisy uptrend → long beats short; trend/EMA/supertrend agree; score bookkeeping', fn: () => {
    const up = randomCandles(300, 7, { drift: 0.3, vol: 1 });
    const L = confluence(up, 'long');
    const S = confluence(up, 'short');
    eq(L.checks.map((c) => c.key), CHECK_KEYS);
    eq(S.checks.map((c) => c.key), CHECK_KEYS);
    const l = passes(L);
    const s = passes(S);
    eq([l.trend, l.ema_stack, l.supertrend], [true, true, true]);
    eq([s.trend, s.ema_stack, s.supertrend], [false, false, false]);
    ok(L.score > S.score, `${L.score} vs ${S.score}`);
    eq(L.max, 9);
    ok(L.checks[0].label.includes('EMA200'));
    for (const r of [L, S]) {
      eq(r.score, r.checks.filter((c) => c.pass === true).length);
      eq(r.max, r.checks.filter((c) => c.pass !== null).length);
      eq(r.pct, Math.round((100 * r.score) / r.max));
      for (const c of r.checks) {
        ok(c.pass === true || c.pass === false || c.pass === null, `${c.key} pass ${c.pass}`);
        ok(typeof c.label === 'string' && c.label && typeof c.detail === 'string' && c.detail, `${c.key} text`);
      }
    }
  } },
  { name: 'confluence: noisy downtrend → short beats long', fn: () => {
    const down = randomCandles(300, 8, { start: 200, drift: -0.3, vol: 1 });
    const L = confluence(down, 'long');
    const S = confluence(down, 'sell'); // 'sell' is an alias of 'short'
    eq([passes(S).trend, passes(L).trend], [true, false]);
    ok(S.score > L.score, `${S.score} vs ${L.score}`);
  } },
  { name: 'confluence: not-enough-data checks are null and excluded from max; empty input is safe', fn: () => {
    const r = confluence(randomCandles(25, 9), 'long');
    const p = passes(r);
    eq([p.trend, p.ema_stack, p.macd, p.adx], [null, null, null, null]);
    ok([p.rsi, p.supertrend, p.recent_pattern, p.volume, p.vwap].every((x) => x !== null), JSON.stringify(p));
    eq(r.max, 5);
    eq(r.pct, Math.round((100 * r.score) / 5));
    ok(r.checks[0].label.includes('EMA50'));
    const empty = confluence([], 'short');
    eq([empty.score, empty.max, empty.pct, empty.checks.length], [0, 0, 0, 9]);
    ok(empty.checks.every((c) => c.pass === null));
  } },
  { name: 'confluence: custom weights (trend ×3, volume ×0)', fn: () => {
    const up = randomCandles(300, 7, { drift: 0.3, vol: 1 });
    const base = confluence(up, 'long');
    const w = confluence(up, 'long', { weights: { trend: 3, volume: 0 } });
    const volPass = passes(base).volume ? 1 : 0;
    eq(passes(base).trend, true);
    eq(w.max, base.max + 2 - 1);
    eq(w.score, base.score + 2 - volPass);
    eq(w.pct, Math.round((100 * w.score) / w.max));
  } },
  { name: 'summarize: snapshot equals the individual indicators; empty / short input', fn: () => {
    const cs = randomCandles(300, 17);
    const c = closesOf(cs);
    const s = summarize(cs);
    eq(Object.keys(s), ['close', 'ema20', 'ema50', 'ema200', 'rsi', 'macdHist', 'atr', 'atrPct', 'supertrendDir', 'vwap', 'bbUpper', 'bbLower', 'adx', 'pattern']);
    eq([s.close, s.ema20, s.ema50, s.ema200, s.rsi, s.macdHist, s.atr], [last(c), last(ema(c, 20)), last(ema(c, 50)), last(ema(c, 200)), last(rsi(c)), last(macd(c).hist), last(atr(cs))]);
    eq([s.supertrendDir, s.vwap, s.bbUpper, s.bbLower, s.adx], [last(supertrend(cs).dir), last(vwap(cs)), last(bollinger(c).upper), last(bollinger(c).lower), last(adx(cs).adx)]);
    near(s.atrPct, (s.atr / s.close) * 100, 1e-12);
    const pats = detectPatterns(cs);
    eq(s.pattern, pats.length ? pats.find((p) => p.index === last(pats).index) : null);
    const e = summarize([]);
    eq(Object.keys(e).length, 14);
    ok(Object.values(e).every((v) => v === null));
    const few = summarize(randomCandles(30, 2));
    eq([few.ema50, few.ema200, few.adx === null], [null, null, false]);
    ok(few.ema20 !== null && few.rsi !== null && few.atr !== null);
  } },

  // ---------------------------------------------------------------------------------------- robustness
  { name: 'robustness: malformed / short / degenerate input never throws and never yields NaN', fn: () => {
    const corrupt = randomCandles(120, 9);
    corrupt[30] = null;
    corrupt[31] = { ...corrupt[31], close: NaN };
    corrupt[60] = { time: corrupt[60].time };
    corrupt[61] = { ...corrupt[61], high: 'abc' };
    corrupt[90] = { ...corrupt[90], volume: -5 };
    const inputs = [
      [], [null], [undefined], [{}], [{ time: 'x', open: '1', high: '2', low: '0', close: '1', volume: '5' }],
      [{ time: T0, open: NaN, high: Infinity, low: -Infinity, close: NaN, volume: NaN }],
      randomCandles(1), randomCandles(2), randomCandles(5), corrupt,
      randomCandles(60).map((c) => ({ ...c, high: c.low, low: c.high })), // high/low swapped
      seq(40, (i) => ({ time: T0 + i * HOUR, open: 1, high: 1, low: 1, close: 1, volume: 0 })), // flat, no volume
      seq(30, (i) => ({ time: T0 + i * HOUR, open: 0, high: 0, low: 0, close: 0, volume: 1 })), // all zero prices
    ];
    inputs.forEach((cs, k) => {
      const closes = cs.map((c) => (c ? c.close : undefined));
      const series = { sma: sma(closes, 3), ema: ema(closes, 3), wma: wma(closes, 3), rsi: rsi(closes), atr: atr(cs), vwap: vwap(cs), obv: obv(cs), spike: volumeSpike(cs) };
      for (const [name, arr] of Object.entries(series)) eq(arr.length, cs.length, `#${k} ${name} length`);
      const all = [series, macd(closes), bollinger(closes), supertrend(cs), stochRsi(closes), adx(cs), donchian(cs), pivots(cs),
        swingLevels(cs), detectPatterns(cs), confluence(cs, 'long'), confluence(cs, 'short'), summarize(cs), cs.map(wickStats)];
      all.forEach((out, j) => assertFinite(out, `input#${k} output#${j}`));
    });
    for (const x of [null, undefined, 42, 'abc', {}]) {
      assertFinite([sma(x, 3), ema(x, 3), wma(x, 3), rsi(x), macd(x), bollinger(x), atr(x), vwap(x), supertrend(x), stochRsi(x), adx(x),
        obv(x), donchian(x), pivots(x), swingLevels(x), wickStats(x), detectPatterns(x), volumeSpike(x), confluence(x, 'long'), summarize(x)], `non-array ${String(x)}`);
    }
  } },
  { name: 'helpers: _utcDay (incl. ms timestamps) and _lastValue', fn: () => {
    eq(_utcDay(T0), 20454);
    eq(_utcDay(T0 + DAY - 1), 20454);
    eq(_utcDay(T0 + DAY), 20455);
    eq(_utcDay(T0 * 1000), 20454);
    eq(_utcDay('x'), null);
    eq(_utcDay(NaN), null);
    eq(_lastValue([1, 2, null]), 2);
    eq(_lastValue([null, NaN]), null);
    eq(_lastValue(undefined), null);
  } },
  { name: 'performance: 30k candles through every indicator in well under 2 s (O(n))', fn: () => {
    const cs = randomCandles(30000, 21, { start: 60000, vol: 120, step: 60 });
    const c = closesOf(cs);
    const t = Date.now();
    summarize(cs);
    confluence(cs, 'long');
    swingLevels(cs);
    stochRsi(c);
    donchian(cs, 200);
    volumeSpike(cs);
    pivots(cs);
    obv(cs);
    wma(c, 200);
    sma(c, 500);
    bollinger(c, 200);
    const ms = Date.now() - t;
    ok(ms < 2000, `took ${ms} ms`);
  } },
];

export default { name: 'trade-indicators', tests };
