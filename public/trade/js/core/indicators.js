// Artha Trade — technical indicators, candlestick patterns, key levels and trade confluence.
//
// Pure ES2020 module: zero dependencies and no top-level window/document/process access, so the same file runs in
// the browser chart and in Node 18+ serverless functions.
//
// Conventions
//   • candles: array ordered oldest → newest of { time /* unix seconds */, open, high, low, close, volume }.
//   • Series outputs are arrays aligned 1:1 with the input. `null` = warm-up (not enough data yet). A non-finite
//     input also yields null and the indicator re-warms after it, so NaN never leaks into an output.
//   • Nothing throws: empty / short / malformed input gives nulls, empty arrays or a null object.
//   • Every function is O(n) (swingLevels additionally sorts its — few — swing points).
//   • Scales: RSI, StochRSI, ADX/±DI, wickStats `*Pct` and confluence `pct` are 0..100; pattern `strength` is 0..1.

/** @typedef {{ time: number, open: number, high: number, low: number, close: number, volume: number }} Candle */

// ------------------------------------------------------------------------------------------------ internals

const DAY_SECONDS = 86400;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const len = (a) => (Array.isArray(a) ? a.length : 0);
const nulls = (n) => new Array(n).fill(null);
const clamp01 = (x) => (x > 1 ? 1 : x > 0 ? x : 0); // also maps NaN → 0
const round2 = (x) => Math.round(x * 100) / 100;
const hasHLC = (c) => c != null && isNum(c.high) && isNum(c.low) && isNum(c.close);
const hasOHLC = (c) => hasHLC(c) && isNum(c.open);
const toSeconds = (t) => (Math.abs(t) > 1e11 ? t / 1000 : t); // tolerate millisecond timestamps
const timeKey = (t) => (isNum(t) ? t : -Infinity);
const atIdx = (arr, i) => (i >= 0 && i < arr.length && arr[i] != null ? arr[i] : null);

function toPeriod(p) {
  const v = Math.floor(Number(p));
  return Number.isFinite(v) && v >= 1 ? v : 0;
}

function toCount(x, fallback) {
  if (x == null) return fallback;
  const v = Math.floor(Number(x));
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

/** One numeric candle field as an array (null where missing / non-finite). */
function field(candles, key) {
  const n = len(candles);
  const out = nulls(n);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (c != null && isNum(c[key])) out[i] = c[key];
  }
  return out;
}

/** Trailing-window max/min via a monotonic deque, O(n). null until `period` consecutive valid values. */
function rollingExtreme(values, period, wantMax) {
  const n = len(values);
  const out = nulls(n);
  if (!period) return out;
  const dq = new Array(n);
  let head = 0;
  let tail = 0;
  let lastBad = -1;
  for (let i = 0; i < n; i++) {
    const x = values[i];
    if (!isNum(x)) {
      lastBad = i;
      head = tail = 0;
      continue;
    }
    while (tail > head && (wantMax ? values[dq[tail - 1]] <= x : values[dq[tail - 1]] >= x)) tail--;
    dq[tail++] = i;
    while (dq[head] <= i - period) head++;
    if (i - lastBad >= period) out[i] = values[dq[head]];
  }
  return out;
}

/** Exponential smoothing (factor `alpha`) seeded with the SMA of the first `p` values of each valid run. */
function seededSmooth(values, p, alpha) {
  const n = len(values);
  const out = nulls(n);
  if (!p) return out;
  let run = 0;
  let acc = 0;
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const x = values[i];
    if (!isNum(x)) {
      run = 0;
      acc = 0;
      continue;
    }
    run++;
    if (run < p) {
      acc += x;
      continue;
    }
    prev = run === p ? (acc + x) / p : prev + alpha * (x - prev);
    out[i] = prev;
  }
  return out;
}

function fmt(x) {
  if (!isNum(x)) return '—';
  const a = Math.abs(x);
  if (a >= 100) return x.toFixed(2);
  if (a >= 1) return x.toFixed(4);
  return a === 0 ? '0' : x.toPrecision(4);
}

function fmtVol(x) {
  if (!isNum(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(2)}K`;
  return x.toFixed(2);
}

// ------------------------------------------------------------------------------------------- exported helpers

/** UTC day number (floor(seconds / 86400)) of a unix timestamp; millisecond timestamps are detected. null if invalid. */
export function _utcDay(time) {
  return isNum(time) ? Math.floor(toSeconds(time) / DAY_SECONDS) : null;
}

/** Last finite number in a series, or null. */
export function _lastValue(series) {
  for (let i = len(series) - 1; i >= 0; i--) if (isNum(series[i])) return series[i];
  return null;
}

/** Wilder's smoothing (RMA): seeded with the SMA of the first `period` values, then (prev·(p−1) + x) / p. */
export function _rma(values, period) {
  const p = toPeriod(period);
  return seededSmooth(values, p, p ? 1 / p : 0);
}

/** True range per candle: max(high−low, |high−prevClose|, |low−prevClose|); the first candle uses high−low. */
export function _trueRange(candles) {
  const n = len(candles);
  const out = nulls(n);
  let prevClose = null;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!hasHLC(c)) {
      prevClose = null;
      continue;
    }
    const hi = Math.max(c.high, c.low);
    const lo = Math.min(c.high, c.low);
    out[i] = prevClose === null ? hi - lo : Math.max(hi - lo, Math.abs(hi - prevClose), Math.abs(lo - prevClose));
    prevClose = c.close;
  }
  return out;
}

// --------------------------------------------------------------------------------------------- moving averages

/** Simple moving average. Rolling sum, re-anchored every `period` steps so long series do not drift. */
export function sma(values, period) {
  const n = len(values);
  const out = nulls(n);
  const p = toPeriod(period);
  if (!p) return out;
  let run = 0;
  let sum = 0;
  let ref = 0;
  for (let i = 0; i < n; i++) {
    const x = values[i];
    if (!isNum(x)) {
      run = 0;
      continue;
    }
    if (run === 0) {
      ref = x;
      sum = 0;
    }
    run++;
    if (run > p && (run - p) % p === 0) {
      ref = values[i - p + 1];
      sum = 0;
      for (let j = i - p + 1; j <= i; j++) sum += values[j] - ref;
    } else {
      sum += x - ref;
      if (run > p) sum -= values[i - p] - ref;
    }
    if (run >= p) out[i] = ref + sum / p;
  }
  return out;
}

/** Exponential moving average, k = 2/(period+1), seeded with the SMA of the first `period` values. */
export function ema(values, period) {
  const p = toPeriod(period);
  return seededSmooth(values, p, 2 / (p + 1));
}

/** Linearly weighted moving average (weights 1..period, newest heaviest). O(n) rolling form. */
export function wma(values, period) {
  const n = len(values);
  const out = nulls(n);
  const p = toPeriod(period);
  if (!p) return out;
  const denom = (p * (p + 1)) / 2;
  let run = 0;
  let sum = 0; // Σ (x − ref) over the window
  let num = 0; // Σ w·(x − ref) over the window
  let ref = 0;
  for (let i = 0; i < n; i++) {
    const x = values[i];
    if (!isNum(x)) {
      run = 0;
      continue;
    }
    if (run === 0) {
      ref = x;
      sum = 0;
      num = 0;
    }
    run++;
    const y = x - ref;
    if (run <= p) {
      num += run * y;
      sum += y;
    } else if ((run - p) % p === 0) {
      ref = values[i - p + 1];
      sum = 0;
      num = 0;
      for (let j = 0; j < p; j++) {
        const z = values[i - p + 1 + j] - ref;
        sum += z;
        num += (j + 1) * z;
      }
    } else {
      num += p * y - sum;
      sum += y - (values[i - p] - ref);
    }
    if (run >= p) out[i] = ref + num / denom;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ oscillators

/**
 * Wilder's RSI. First value at index `period` (simple average of the first `period` gains / losses), then Wilder
 * smoothing. No losses → 100, no gains → 0, perfectly flat → 50.
 */
export function rsi(closes, period = 14) {
  const n = len(closes);
  const out = nulls(n);
  const p = toPeriod(period);
  if (!p) return out;
  let prev = null;
  let run = 0;
  let gainSum = 0;
  let lossSum = 0;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 0; i < n; i++) {
    const x = closes[i];
    if (!isNum(x)) {
      prev = null;
      run = 0;
      gainSum = lossSum = 0;
      continue;
    }
    if (prev === null) {
      prev = x;
      continue;
    }
    const change = x - prev;
    prev = x;
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    run++;
    if (run < p) {
      gainSum += gain;
      lossSum += loss;
      continue;
    }
    if (run === p) {
      avgGain = (gainSum + gain) / p;
      avgLoss = (lossSum + loss) / p;
    } else {
      avgGain = (avgGain * (p - 1) + gain) / p;
      avgLoss = (avgLoss * (p - 1) + loss) / p;
    }
    out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** MACD line = EMA(fast) − EMA(slow); signal = EMA(signal) of the MACD line; hist = macd − signal. */
export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const n = len(closes);
  const line = nulls(n);
  const hist = nulls(n);
  const f = toPeriod(fast);
  const s = toPeriod(slow);
  const g = toPeriod(signal);
  if (!f || !s || !g) return { macd: line, signal: nulls(n), hist };
  const ef = ema(closes, f);
  const es = ema(closes, s);
  for (let i = 0; i < n; i++) if (ef[i] !== null && es[i] !== null) line[i] = ef[i] - es[i];
  const sig = ema(line, g);
  for (let i = 0; i < n; i++) if (line[i] !== null && sig[i] !== null) hist[i] = line[i] - sig[i];
  return { macd: line, signal: sig, hist };
}

/**
 * Bollinger Bands with the population standard deviation. width = (upper − lower) / |mid| (BandWidth as a ratio;
 * null if mid is 0).
 */
export function bollinger(closes, period = 20, mult = 2) {
  const n = len(closes);
  const mid = nulls(n);
  const upper = nulls(n);
  const lower = nulls(n);
  const width = nulls(n);
  const p = toPeriod(period);
  const k = Number(mult);
  if (!p || !Number.isFinite(k)) return { mid, upper, lower, width };
  let run = 0;
  let s1 = 0;
  let s2 = 0;
  let ref = 0;
  for (let i = 0; i < n; i++) {
    const x = closes[i];
    if (!isNum(x)) {
      run = 0;
      continue;
    }
    if (run === 0) {
      ref = x;
      s1 = s2 = 0;
    }
    run++;
    if (run > p && (run - p) % p === 0) {
      ref = closes[i - p + 1];
      s1 = s2 = 0;
      for (let j = i - p + 1; j <= i; j++) {
        const y = closes[j] - ref;
        s1 += y;
        s2 += y * y;
      }
    } else {
      const y = x - ref;
      s1 += y;
      s2 += y * y;
      if (run > p) {
        const z = closes[i - p] - ref;
        s1 -= z;
        s2 -= z * z;
      }
    }
    if (run >= p) {
      const mean = s1 / p;
      const sd = Math.sqrt(Math.max(0, s2 / p - mean * mean));
      const m = ref + mean;
      mid[i] = m;
      upper[i] = m + k * sd;
      lower[i] = m - k * sd;
      width[i] = m !== 0 ? (upper[i] - lower[i]) / Math.abs(m) : null;
    }
  }
  return { mid, upper, lower, width };
}

/**
 * Average True Range, Wilder smoothing. First value at index period−1 = mean of the first `period` true ranges
 * (TR of the first candle = high − low), matching TradingView / StockCharts.
 */
export function atr(candles, period = 14) {
  return _rma(_trueRange(candles), period);
}

/** Session VWAP of the typical price (h+l+c)/3, reset whenever the UTC day changes. null until the session has volume. */
export function vwap(candles) {
  const n = len(candles);
  const out = nulls(n);
  let day = null;
  let pv = 0;
  let vol = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!hasHLC(c) || !isNum(c.time)) continue;
    const d = _utcDay(c.time);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    const v = isNum(c.volume) && c.volume > 0 ? c.volume : 0;
    pv += ((c.high + c.low + c.close) / 3) * v;
    vol += v;
    if (vol > 0) out[i] = pv / vol;
  }
  return out;
}

/**
 * Supertrend on hl2 ± mult·ATR(period) with TradingView's band ratchet. dir: 1 = up (value is the lower band),
 * −1 = down (value is the upper band). On the first ATR bar the direction is up if the close is ≥ the close
 * period−1 bars earlier (TradingView always starts "down"; the two agree after the first flip).
 */
export function supertrend(candles, period = 10, mult = 3) {
  const n = len(candles);
  const value = nulls(n);
  const dir = nulls(n);
  const p = toPeriod(period);
  const m = Number(mult);
  if (!p || !Number.isFinite(m)) return { value, dir };
  const a = atr(candles, p);
  let upBand = null;
  let lowBand = null;
  let d = 1;
  let prevClose = 0;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (a[i] === null || !hasHLC(c)) {
      upBand = lowBand = null;
      continue;
    }
    const mid = (c.high + c.low) / 2;
    const basicUp = mid + m * a[i];
    const basicLow = mid - m * a[i];
    if (upBand === null) {
      upBand = basicUp;
      lowBand = basicLow;
      const first = candles[i - p + 1];
      d = c.close >= (hasHLC(first) ? first.close : mid) ? 1 : -1;
    } else {
      upBand = basicUp < upBand || prevClose > upBand ? basicUp : upBand;
      lowBand = basicLow > lowBand || prevClose < lowBand ? basicLow : lowBand;
      d = d === 1 ? (c.close < lowBand ? -1 : 1) : c.close > upBand ? 1 : -1;
    }
    value[i] = d === 1 ? lowBand : upBand;
    dir[i] = d;
    prevClose = c.close;
  }
  return { value, dir };
}

/**
 * Stochastic RSI (0..100): (RSI − min RSI) / (max RSI − min RSI) over `stochPeriod`; %K = SMA(k), %D = SMA(%K, d).
 * When the RSI range is zero the previous raw value is repeated (50 at the start of a run).
 */
export function stochRsi(closes, rsiPeriod = 14, stochPeriod = 14, k = 3, d = 3) {
  const n = len(closes);
  const rp = toPeriod(rsiPeriod);
  const sp = toPeriod(stochPeriod);
  const kp = toPeriod(k);
  const dp = toPeriod(d);
  if (!rp || !sp || !kp || !dp) return { k: nulls(n), d: nulls(n) };
  const r = rsi(closes, rp);
  const hi = rollingExtreme(r, sp, true);
  const lo = rollingExtreme(r, sp, false);
  const raw = nulls(n);
  let last = null;
  for (let i = 0; i < n; i++) {
    if (r[i] === null || hi[i] === null) {
      last = null;
      continue;
    }
    const range = hi[i] - lo[i];
    const v = range > 1e-10 ? ((r[i] - lo[i]) / range) * 100 : last === null ? 50 : last;
    raw[i] = v;
    last = v;
  }
  const clamp = (x) => (x === null ? null : Math.min(100, Math.max(0, x)));
  const kLine = sma(raw, kp);
  const dLine = sma(kLine, dp);
  return { k: kLine.map(clamp), d: dLine.map(clamp) };
}

/** Wilder's ADX / +DI / −DI. ±DI from index `period`, ADX from index 2·period − 1. */
export function adx(candles, period = 14) {
  const n = len(candles);
  const pdi = nulls(n);
  const mdi = nulls(n);
  const p = toPeriod(period);
  if (!p) return { adx: nulls(n), pdi, mdi };
  const tr = nulls(n);
  const plusDm = nulls(n);
  const minusDm = nulls(n);
  let prev = null;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!hasHLC(c)) {
      prev = null;
      continue;
    }
    if (prev) {
      const up = c.high - prev.high;
      const down = prev.low - c.low;
      plusDm[i] = up > down && up > 0 ? up : 0;
      minusDm[i] = down > up && down > 0 ? down : 0;
      tr[i] = Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close));
    }
    prev = c;
  }
  const sTr = _rma(tr, p);
  const sPlus = _rma(plusDm, p);
  const sMinus = _rma(minusDm, p);
  const dx = nulls(n);
  for (let i = 0; i < n; i++) {
    if (sTr[i] === null) continue;
    const pv = sTr[i] > 0 ? (100 * sPlus[i]) / sTr[i] : 0;
    const mv = sTr[i] > 0 ? (100 * sMinus[i]) / sTr[i] : 0;
    pdi[i] = pv;
    mdi[i] = mv;
    dx[i] = pv + mv > 0 ? (100 * Math.abs(pv - mv)) / (pv + mv) : 0;
  }
  return { adx: _rma(dx, p), pdi, mdi };
}

/** On-balance volume, starting at 0 on the first candle. */
export function obv(candles) {
  const n = len(candles);
  const out = nulls(n);
  let acc = 0;
  let prev = null;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (c == null || !isNum(c.close)) continue;
    const v = isNum(c.volume) && c.volume > 0 ? c.volume : 0;
    if (prev !== null) acc += c.close > prev ? v : c.close < prev ? -v : 0;
    prev = c.close;
    out[i] = acc;
  }
  return out;
}

/** Donchian channel: highest high / lowest low of the last `period` candles (current included). */
export function donchian(candles, period = 20) {
  const n = len(candles);
  const p = toPeriod(period);
  const upper = rollingExtreme(field(candles, 'high'), p, true);
  const lower = rollingExtreme(field(candles, 'low'), p, false);
  const mid = nulls(n);
  for (let i = 0; i < n; i++) if (upper[i] !== null && lower[i] !== null) mid[i] = (upper[i] + lower[i]) / 2;
  return { upper, lower, mid };
}

/** volume > mult × SMA(volume, period) (the SMA includes the current candle); false during warm-up. */
export function volumeSpike(candles, period = 20, mult = 2) {
  const n = len(candles);
  const out = new Array(n).fill(false);
  const p = toPeriod(period);
  const m = Number(mult);
  if (!p || !Number.isFinite(m)) return out;
  const vol = field(candles, 'volume');
  const avg = sma(vol, p);
  for (let i = 0; i < n; i++) out[i] = avg[i] !== null && vol[i] !== null && vol[i] > m * avg[i];
  return out;
}

// ------------------------------------------------------------------------------------------------------ levels

/**
 * Classic floor pivots from the most recent UTC day before the last candle's day:
 * P = (H+L+C)/3, R1 = 2P−L, S1 = 2P−H, R2 = P+(H−L), S2 = P−(H−L), R3 = H+2(P−L), S3 = L−2(H−P).
 * Returns null unless that day is fully covered by the data (older candles exist, or its first candle opens at
 * 00:00 UTC) — so on intraday timeframes pass at least ~2 days of candles.
 */
export function pivots(candles) {
  const n = len(candles);
  const usable = (c) => hasHLC(c) && isNum(c.time);
  let i = n - 1;
  while (i >= 0 && !usable(candles[i])) i--;
  if (i < 0) return null;
  const today = _utcDay(candles[i].time);
  while (i >= 0 && (!usable(candles[i]) || _utcDay(candles[i].time) >= today)) i--;
  if (i < 0) return null;
  const day = _utcDay(candles[i].time);
  const close = candles[i].close;
  let high = -Infinity;
  let low = Infinity;
  let first = i;
  for (; i >= 0; i--) {
    const c = candles[i];
    if (!usable(c)) continue;
    if (_utcDay(c.time) !== day) break;
    high = Math.max(high, c.high, c.low);
    low = Math.min(low, c.low, c.high);
    first = i;
  }
  if (i < 0 && toSeconds(candles[first].time) > day * DAY_SECONDS) return null; // partial day at the start of data
  const p = (high + low + close) / 3;
  const range = high - low;
  return {
    p,
    r1: 2 * p - low,
    r2: p + range,
    r3: high + 2 * (p - low),
    s1: 2 * p - high,
    s2: p - range,
    s3: low - 2 * (high - p),
  };
}

/**
 * Support / resistance from fractal swings. A swing high has a high > the `left` previous highs and ≥ the `right`
 * following highs (swing lows mirror this). Swing points whose prices lie within `tolerance` (default 0.3%) of a
 * cluster's lowest price are merged. Each level: price = mean of its swing points, touches = number of swing points,
 * lastTime = time of the most recent one, type = 'resistance' if price ≥ last close else 'support' (broken levels
 * flip role). Sorted by touches desc, then most recent, then nearest to price; at most `maxLevels`.
 */
export function swingLevels(candles, left = 3, right = 3, maxLevels = 6, tolerance = 0.003) {
  const n = len(candles);
  const lb = toCount(left, 3);
  const rb = toCount(right, 3);
  const max = toCount(maxLevels, 6);
  const tol = isNum(tolerance) && tolerance >= 0 ? tolerance : 0.003;
  if (!n || !max) return [];
  const H = field(candles, 'high');
  const L = field(candles, 'low');
  const hiLeft = rollingExtreme(H, lb, true);
  const hiRight = rollingExtreme(H, rb, true);
  const loLeft = rollingExtreme(L, lb, false);
  const loRight = rollingExtreme(L, rb, false);
  const points = [];
  for (let i = lb; i < n - rb; i++) {
    const h = H[i];
    const l = L[i];
    const time = candles[i] != null ? candles[i].time : undefined;
    if (h !== null && (!lb || (hiLeft[i - 1] !== null && h > hiLeft[i - 1])) && (!rb || (hiRight[i + rb] !== null && h >= hiRight[i + rb]))) {
      points.push({ price: h, time, kind: 1 });
    }
    if (l !== null && (!lb || (loLeft[i - 1] !== null && l < loLeft[i - 1])) && (!rb || (loRight[i + rb] !== null && l <= loRight[i + rb]))) {
      points.push({ price: l, time, kind: -1 });
    }
  }
  if (!points.length) return [];
  points.sort((a, b) => a.price - b.price);
  const clusters = [];
  let cur = null;
  for (const pt of points) {
    if (cur && pt.price - cur.min <= Math.abs(cur.min) * tol) {
      cur.sum += pt.price;
      cur.count++;
      cur.kind += pt.kind;
      if (timeKey(pt.time) > timeKey(cur.lastTime)) cur.lastTime = pt.time;
    } else {
      cur = { min: pt.price, sum: pt.price, count: 1, kind: pt.kind, lastTime: pt.time };
      clusters.push(cur);
    }
  }
  const lastClose = _lastValue(field(candles, 'close'));
  const levels = clusters.map((c) => {
    const price = c.sum / c.count;
    const resistance = lastClose !== null ? price >= lastClose : c.kind > 0;
    return { price, type: resistance ? 'resistance' : 'support', touches: c.count, lastTime: c.lastTime };
  });
  const dist = (lv) => (lastClose === null ? 0 : Math.abs(lv.price - lastClose));
  levels.sort((a, b) => {
    if (b.touches !== a.touches) return b.touches - a.touches;
    const ta = timeKey(a.lastTime);
    const tb = timeKey(b.lastTime);
    if (ta !== tb) return tb > ta ? 1 : -1;
    return dist(a) - dist(b);
  });
  return levels.slice(0, max);
}

// ---------------------------------------------------------------------------------------------------- candles

/**
 * Anatomy of one candle. `*Pct` are percentages (0..100) of the high−low range (0 when the range is 0).
 * Returns null for an invalid candle.
 */
export function wickStats(candle) {
  if (!hasOHLC(candle)) return null;
  const o = candle.open;
  const c = candle.close;
  const hi = Math.max(candle.high, candle.low, o, c);
  const lo = Math.min(candle.high, candle.low, o, c);
  const range = hi - lo;
  const body = Math.abs(c - o);
  const upperWick = hi - Math.max(o, c);
  const lowerWick = Math.min(o, c) - lo;
  const pct = (x) => (range > 0 ? (x / range) * 100 : 0);
  return { body, range, upperWick, lowerWick, bodyPct: pct(body), upperPct: pct(upperWick), lowerPct: pct(lowerWick), bullish: c > o };
}

// [label, bias, base reliability used to scale `strength`]
const PATTERNS = {
  doji: ['Doji', 'neutral', 0.4],
  hammer: ['Hammer', 'bullish', 0.7],
  inverted_hammer: ['Inverted hammer', 'bullish', 0.55],
  shooting_star: ['Shooting star', 'bearish', 0.7],
  hanging_man: ['Hanging man', 'bearish', 0.55],
  bullish_engulfing: ['Bullish engulfing', 'bullish', 0.8],
  bearish_engulfing: ['Bearish engulfing', 'bearish', 0.8],
  bullish_pin_bar: ['Bullish pin bar', 'bullish', 0.75],
  bearish_pin_bar: ['Bearish pin bar', 'bearish', 0.75],
  morning_star: ['Morning star', 'bullish', 0.85],
  evening_star: ['Evening star', 'bearish', 0.85],
  inside_bar: ['Inside bar', 'neutral', 0.4],
  three_white_soldiers: ['Three white soldiers', 'bullish', 0.8],
  three_black_crows: ['Three black crows', 'bearish', 0.8],
  long_upper_wick: ['Long upper wick', 'bearish', 0.6],
  long_lower_wick: ['Long lower wick', 'bullish', 0.6],
};

/** Human-readable label for every pattern type returned by detectPatterns (e.g. for legends / filters). */
export const _PATTERN_LABELS = Object.freeze(Object.fromEntries(Object.keys(PATTERNS).map((k) => [k, PATTERNS[k][0]])));

/**
 * Candlestick pattern scan → [{ index, time, type, bias, strength, label }] ordered by index (strongest first within
 * a candle). Ratios below are of the candle's high−low range; "ATR" = ATR(14) of the previous candle.
 *   doji                 body ≤ 10%
 *   hammer / hanging_man lower wick ≥ 60% and ≥ 2× body, upper wick ≤ 15%; prior trend down → hammer, up → hanging man
 *   inverted_hammer / shooting_star  mirror (long upper wick); prior trend down → inverted hammer, up → shooting star
 *   bullish/bearish_pin_bar  tail ≥ 2/3 of range that pierces the previous candle's low/high while the body stays inside
 *   bullish/bearish_engulfing  opposite-colour candle whose body engulfs (and is larger than) the previous body
 *   morning/evening_star  long candle → small "star" (body ≤ 35%) → opposite candle closing beyond the first's midpoint
 *   inside_bar           high/low inside the previous candle's range
 *   three_white_soldiers / three_black_crows  three strong same-colour candles, each opening inside the previous body
 *                        and closing further on (reported once per run, on the third candle)
 *   long_upper/lower_wick  wick > 60% of a candle whose range > 1.2× ATR (wick rejection)
 * Prior trend = close vs EMA(20) on the candle before the pattern (5-bar momentum while the EMA warms up).
 * Single-candle shapes are ignored on candles smaller than 0.3× ATR. Strength blends the type's reliability, how
 * cleanly the shape is formed, candle size vs ATR and (for reversals) whether the prior trend makes sense.
 * opts: { types?: string[], minStrength?: number, lookback?: number (scan only the last N candles),
 *         atrPeriod?: 14, emaPeriod?: 20 }
 */
export function detectPatterns(candles, opts = {}) {
  const n = len(candles);
  const out = [];
  if (!n) return out;
  const o = opts && typeof opts === 'object' ? opts : {};
  const only = Array.isArray(o.types) ? new Set(o.types) : null;
  const minStrength = isNum(o.minStrength) ? o.minStrength : 0;
  const lookback = toPeriod(o.lookback);
  const start = lookback ? Math.max(0, n - lookback) : 0;

  const O = nulls(n);
  const H = nulls(n);
  const L = nulls(n);
  const C = nulls(n);
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (!hasOHLC(c)) continue;
    O[i] = c.open;
    C[i] = c.close;
    H[i] = Math.max(c.high, c.low, c.open, c.close);
    L[i] = Math.min(c.high, c.low, c.open, c.close);
  }
  const a = atr(candles, toPeriod(o.atrPeriod) || 14);
  const e = ema(C, toPeriod(o.emaPeriod) || 20);
  // Volatility yardstick: ATR of the previous candle (so the candle itself does not inflate it), else the current
  // ATR, else the mean range of the candles seen so far.
  const scale = new Array(n).fill(0);
  let rangeSum = 0;
  let rangeCount = 0;
  for (let i = 0; i < n; i++) {
    const prevAtr = i > 0 ? a[i - 1] : null;
    scale[i] = prevAtr > 0 ? prevAtr : a[i] > 0 ? a[i] : rangeCount ? rangeSum / rangeCount : 0;
    if (C[i] !== null) {
      rangeSum += H[i] - L[i];
      rangeCount++;
    }
  }
  // Prevailing trend before candle k: sign(close − EMA) on candle k−1, 5-bar momentum while the EMA warms up.
  const trendBefore = (k) => {
    const j = k - 1;
    if (j < 0 || C[j] === null) return 0;
    if (e[j] !== null) return Math.sign(C[j] - e[j]);
    const m = Math.max(0, j - 5);
    return m < j && C[m] !== null ? Math.sign(C[j] - C[m]) : 0;
  };
  // Reversal context: boost a reversal against the prior trend, damp one that agrees with it.
  const context = (bias, t) => (t === 0 ? 1 : t === bias ? 0.85 : 1.1);
  // Three soldiers (dir 1) / crows (dir −1) ending at candle k → quality 0..1, or −1 when absent.
  const trio = (k, dir) => {
    if (k < 2) return -1;
    let q = 1;
    for (let j = k - 2; j <= k; j++) {
      if (C[j] === null) return -1;
      const r = H[j] - L[j];
      const body = (C[j] - O[j]) * dir;
      const against = dir > 0 ? H[j] - C[j] : C[j] - L[j];
      const s = scale[j] > 0 ? scale[j] : r;
      if (!(r > 0 && body > 0 && body >= 0.5 * r && against <= 0.3 * r && body >= 0.3 * s)) return -1;
      if (j > k - 2) {
        const pc = C[j - 1];
        const po = O[j - 1];
        const opensInBody = dir > 0 ? O[j] >= po && O[j] <= pc : O[j] <= po && O[j] >= pc;
        if (!((C[j] - pc) * dir > 0 && opensInBody)) return -1;
      }
      q = Math.min(q, (body / r - 0.5) / 0.4);
    }
    return clamp01(q);
  };

  for (let i = start; i < n; i++) {
    if (C[i] === null) continue;
    const o0 = O[i];
    const h0 = H[i];
    const l0 = L[i];
    const c0 = C[i];
    const r = h0 - l0;
    if (!(r > 0)) continue;
    const found = [];
    const add = (type, quality, size, factor = 1) => {
      if (only && !only.has(type)) return;
      const [label, bias, base] = PATTERNS[type];
      const strength = round2(clamp01(base * (0.7 + 0.3 * clamp01(quality)) * (0.8 + 0.4 * clamp01(size)) * factor));
      if (strength >= minStrength) found.push({ index: i, time: candles[i].time, type, bias, strength, label });
    };
    const body = Math.abs(c0 - o0);
    const upper = h0 - Math.max(o0, c0);
    const lower = Math.min(o0, c0) - l0;
    const bodyR = body / r;
    const upR = upper / r;
    const lowR = lower / r;
    const s = scale[i] > 0 ? scale[i] : r;
    const size = (r / s - 0.5) / 1.5; // 0 at half an ATR … 1 at two ATRs
    const big = r >= 0.3 * s;
    const t = trendBefore(i);
    const hasPrev = i > 0 && C[i - 1] !== null;

    // Single-candle shapes.
    if (big && bodyR <= 0.1) add('doji', 1 - bodyR / 0.1, size);
    if (big && lowR >= 0.6 && lower >= 2 * body && upR <= 0.15) {
      if (t < 0) add('hammer', (lowR - 0.6) / 0.3, size);
      else if (t > 0) add('hanging_man', (lowR - 0.6) / 0.3, size);
    }
    if (big && upR >= 0.6 && upper >= 2 * body && lowR <= 0.15) {
      if (t > 0) add('shooting_star', (upR - 0.6) / 0.3, size);
      else if (t < 0) add('inverted_hammer', (upR - 0.6) / 0.3, size);
    }
    if (big && hasPrev) {
      if (lowR >= 2 / 3 && l0 < L[i - 1] && Math.min(o0, c0) > L[i - 1]) add('bullish_pin_bar', (lowR - 2 / 3) / 0.25, size, context(1, t));
      if (upR >= 2 / 3 && h0 > H[i - 1] && Math.max(o0, c0) < H[i - 1]) add('bearish_pin_bar', (upR - 2 / 3) / 0.25, size, context(-1, t));
    }
    // Wick rejections on outsized candles.
    const refAtr = i > 0 && a[i - 1] > 0 ? a[i - 1] : a[i];
    if (refAtr > 0 && r > 1.2 * refAtr) {
      const sz = (r / refAtr - 1.2) / 1.3;
      if (upR > 0.6) add('long_upper_wick', (upR - 0.6) / 0.3, sz);
      if (lowR > 0.6) add('long_lower_wick', (lowR - 0.6) / 0.3, sz);
    }
    // Two-candle patterns.
    if (hasPrev) {
      const o1 = O[i - 1];
      const c1 = C[i - 1];
      const h1 = H[i - 1];
      const l1 = L[i - 1];
      const body1 = Math.abs(c1 - o1);
      const r1 = h1 - l1;
      const t1 = trendBefore(i - 1);
      if (body > body1 && body >= 0.25 * s) {
        if (c1 < o1 && c0 > o0 && o0 <= c1 && c0 >= o1) add('bullish_engulfing', (body / body1 - 1) / 1.5, size, context(1, t1));
        if (c1 > o1 && c0 < o0 && o0 >= c1 && c0 <= o1) add('bearish_engulfing', (body / body1 - 1) / 1.5, size, context(-1, t1));
      }
      if (r1 > 0 && h0 <= h1 && l0 >= l1 && (h0 < h1 || l0 > l1)) add('inside_bar', 1 - r / r1, (r1 / s - 0.5) / 1.5);
    }
    // Three-candle patterns.
    if (hasPrev && i > 1 && C[i - 2] !== null) {
      const oa = O[i - 2];
      const ca = C[i - 2];
      const ra = H[i - 2] - L[i - 2];
      const ob = O[i - 1];
      const cb = C[i - 1];
      const bodyA = Math.abs(ca - oa);
      const bodyB = Math.abs(cb - ob);
      const sa = scale[i - 2] > 0 ? scale[i - 2] : ra;
      const midA = (oa + ca) / 2;
      const ta = trendBefore(i - 2);
      if (ra > 0 && bodyA >= 0.5 * ra && bodyA >= 0.5 * sa && bodyB <= 0.35 * bodyA && body > bodyB) {
        if (ca < oa && Math.max(ob, cb) <= ca + 0.3 * bodyA && c0 > o0 && c0 >= midA) add('morning_star', (c0 - midA) / (oa - midA), size, context(1, ta));
        if (ca > oa && Math.min(ob, cb) >= ca - 0.3 * bodyA && c0 < o0 && c0 <= midA) add('evening_star', (midA - c0) / (midA - oa), size, context(-1, ta));
      }
    }
    const qSoldiers = trio(i, 1);
    if (qSoldiers >= 0 && trio(i - 1, 1) < 0) add('three_white_soldiers', qSoldiers, size);
    const qCrows = trio(i, -1);
    if (qCrows >= 0 && trio(i - 1, -1) < 0) add('three_black_crows', qCrows, size);

    found.sort((x, y) => y.strength - x.strength);
    for (const f of found) out.push(f);
  }
  return out;
}

// ------------------------------------------------------------------------------------------ confluence & summary

/**
 * Trade-setup confluence for `side` ('long' | 'short'; 'buy'/'sell' accepted). Nine checks, each weighted 1 unless
 * opts.weights = { [key]: number } overrides it:
 *   trend          close vs EMA200 (EMA50 when fewer than 200 candles)
 *   ema_stack      EMA20 vs EMA50
 *   rsi            long: RSI < 70 and (rising or > 50); short: RSI > 30 and (falling or < 50)
 *   macd           histogram on the trade's side of zero and moving its way (long: hist > 0 and ≥ previous)
 *   supertrend     direction agrees
 *   recent_pattern the strongest pattern on the last 3 candles has the trade's bias
 *   volume         last candle volume ≥ SMA20(volume)
 *   vwap           close vs session VWAP
 *   adx            ADX > 20 (trending) and the dominant DI agrees
 * `pass` is null when there is not enough data; such checks are excluded from `max`. pct = round(100·score/max).
 */
export function confluence(candles, side, opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const weights = o.weights && typeof o.weights === 'object' ? o.weights : {};
  const short = side === 'short' || side === 'sell';
  const n = len(candles);
  const i = n - 1;
  const closes = field(candles, 'close');
  const close = atIdx(closes, i);
  const checks = [];
  const add = (key, label, pass, detail) => checks.push({ key, label, pass, detail });
  const rel = (x, y) => (x > y ? 'above' : x < y ? 'below' : 'at');
  const NA = 'Not enough data';

  // 1. Trend vs EMA200 (EMA50 on short histories).
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e200 = n >= 200 ? atIdx(ema(closes, 200), i) : null;
  const trendLen = e200 !== null ? 200 : 50;
  const trendEma = e200 !== null ? e200 : atIdx(e50, i);
  if (close !== null && trendEma !== null) {
    add('trend', `Trend (EMA${trendLen})`, short ? close < trendEma : close > trendEma, `Close ${fmt(close)} ${rel(close, trendEma)} EMA${trendLen} ${fmt(trendEma)}`);
  } else add('trend', `Trend (EMA${trendLen})`, null, `${NA} (needs 50+ candles)`);

  // 2. EMA stack.
  const v20 = atIdx(e20, i);
  const v50 = atIdx(e50, i);
  if (v20 !== null && v50 !== null) {
    add('ema_stack', 'EMA20 vs EMA50', short ? v20 < v50 : v20 > v50, `EMA20 ${fmt(v20)} ${rel(v20, v50)} EMA50 ${fmt(v50)}`);
  } else add('ema_stack', 'EMA20 vs EMA50', null, `${NA} (needs 50+ candles)`);

  // 3. RSI.
  const r = rsi(closes, 14);
  const rv = atIdx(r, i);
  const rp = atIdx(r, i - 1);
  if (rv !== null) {
    const rising = rp !== null && rv > rp;
    const falling = rp !== null && rv < rp;
    const pass = short ? rv > 30 && (falling || rv < 50) : rv < 70 && (rising || rv > 50);
    const slope = rising ? 'rising' : falling ? 'falling' : 'flat';
    const zone = rv >= 70 ? ', overbought' : rv <= 30 ? ', oversold' : rv > 50 ? ', above 50' : rv < 50 ? ', below 50' : '';
    add('rsi', 'RSI (14)', pass, `RSI ${rv.toFixed(1)} ${slope}${zone}`);
  } else add('rsi', 'RSI (14)', null, `${NA} (needs 15+ candles)`);

  // 4. MACD histogram sign & slope.
  const hist = macd(closes).hist;
  const hv = atIdx(hist, i);
  const hp = atIdx(hist, i - 1);
  if (hv !== null && hp !== null) {
    const pass = short ? hv < 0 && hv <= hp : hv > 0 && hv >= hp;
    add('macd', 'MACD histogram', pass, `Histogram ${fmt(hv)} ${hv > hp ? 'rising' : hv < hp ? 'falling' : 'flat'} (prev ${fmt(hp)})`);
  } else add('macd', 'MACD histogram', null, `${NA} (needs 35+ candles)`);

  // 5. Supertrend.
  const st = supertrend(candles, 10, 3);
  const sd = atIdx(st.dir, i);
  if (sd !== null) {
    add('supertrend', 'Supertrend (10, 3)', short ? sd === -1 : sd === 1, `Supertrend ${sd === 1 ? 'up' : 'down'} at ${fmt(atIdx(st.value, i))}`);
  } else add('supertrend', 'Supertrend (10, 3)', null, `${NA} (needs 10+ candles)`);

  // 6. Strongest pattern of the last three candles.
  if (n >= 3) {
    let best = null;
    for (const p of detectPatterns(candles, { lookback: 3 })) {
      if (!best || p.strength > best.strength || (p.strength === best.strength && p.index > best.index)) best = p;
    }
    if (best) {
      const ago = i - best.index;
      add('recent_pattern', 'Recent candle pattern', best.bias === (short ? 'bearish' : 'bullish'),
        `${best.label} (${best.bias}, strength ${best.strength.toFixed(2)}) ${ago ? `${ago} bar${ago > 1 ? 's' : ''} ago` : 'on the last candle'}`);
    } else add('recent_pattern', 'Recent candle pattern', false, 'No pattern on the last 3 candles');
  } else add('recent_pattern', 'Recent candle pattern', null, `${NA} (needs 3+ candles)`);

  // 7. Volume vs its 20-candle average.
  const vols = field(candles, 'volume');
  const vv = atIdx(vols, i);
  const va = atIdx(sma(vols, 20), i);
  if (vv !== null && va !== null) {
    add('volume', 'Volume ≥ 20-bar average', vv >= va, `Volume ${fmtVol(vv)} vs avg ${fmtVol(va)}${va > 0 ? ` (${(vv / va).toFixed(2)}×)` : ''}`);
  } else add('volume', 'Volume ≥ 20-bar average', null, `${NA} (needs 20+ candles with volume)`);

  // 8. VWAP.
  const vw = atIdx(vwap(candles), i);
  if (close !== null && vw !== null) {
    add('vwap', 'Price vs VWAP', short ? close < vw : close > vw, `Close ${fmt(close)} ${rel(close, vw)} VWAP ${fmt(vw)}`);
  } else add('vwap', 'Price vs VWAP', null, `${NA} (needs volume in the current UTC session)`);

  // 9. ADX trend strength + direction.
  const dmi = adx(candles, 14);
  const av = atIdx(dmi.adx, i);
  const pv = atIdx(dmi.pdi, i);
  const mv = atIdx(dmi.mdi, i);
  if (av !== null && pv !== null && mv !== null) {
    const trending = av > 20;
    add('adx', 'ADX trend strength', trending && (short ? mv > pv : pv > mv),
      `ADX ${av.toFixed(1)} ${trending ? 'trending' : 'no clear trend'}, +DI ${pv.toFixed(1)} vs −DI ${mv.toFixed(1)}`);
  } else add('adx', 'ADX trend strength', null, `${NA} (needs 28+ candles)`);

  let score = 0;
  let max = 0;
  for (const c of checks) {
    const w = isNum(weights[c.key]) && weights[c.key] >= 0 ? weights[c.key] : 1;
    if (c.pass === null) continue;
    max += w;
    if (c.pass) score += w;
  }
  return { score, max, pct: max > 0 ? Math.round((score / max) * 100) : 0, checks };
}

/**
 * Snapshot of the latest values (last candle; null where unavailable). `pattern` is the strongest pattern on the
 * most recent candle that has one (or null).
 */
export function summarize(candles) {
  const n = len(candles);
  const closes = field(candles, 'close');
  const last = (arr) => atIdx(arr, n - 1);
  const close = last(closes);
  const atrNow = last(atr(candles, 14));
  const bb = bollinger(closes, 20, 2);
  const patterns = detectPatterns(candles);
  let pattern = null;
  if (patterns.length) {
    let k = patterns.length - 1;
    const idx = patterns[k].index;
    while (k > 0 && patterns[k - 1].index === idx) k--;
    pattern = patterns[k];
  }
  return {
    close,
    ema20: last(ema(closes, 20)),
    ema50: last(ema(closes, 50)),
    ema200: last(ema(closes, 200)),
    rsi: last(rsi(closes, 14)),
    macdHist: last(macd(closes).hist),
    atr: atrNow,
    atrPct: atrNow !== null && close ? (atrNow / close) * 100 : null,
    supertrendDir: last(supertrend(candles, 10, 3).dir),
    vwap: last(vwap(candles)),
    bbUpper: last(bb.upper),
    bbLower: last(bb.lower),
    adx: last(adx(candles, 14).adx),
    pattern,
  };
}
