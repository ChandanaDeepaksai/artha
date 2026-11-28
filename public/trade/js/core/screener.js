// Artha Trade — market screener maths: changes, realized volatility, ATR%, trend scores, ranges, correlation,
// beta, normalized performance, funding annualization and plain-English insights.
//
// Pure ES module (no DOM, no network, no clock unless you pass one) — runs in the browser and in Node.
// Conventions
//   • candles: oldest → newest { time /* unix seconds */, open, high, low, close, volume }.
//   • Ratios are fractions (0.05 = 5 %) unless a name ends in Pct / Apr. Funding follows Delta: % per 8 hours.
//   • Nothing throws on short or malformed input: you get null (or an empty structure) instead.
import { ema, rsi, atr, supertrend } from './indicators.js';

export const SCREEN_TFS = ['15m', '1h', '4h', '1d'];
export const TF_SECONDS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

/** Trend levels from −2 (strong down) to +2 (strong up). */
export const TREND_LEVELS = {
  '-2': { key: 'sd', label: 'Strong down', tone: 'down' },
  '-1': { key: 'd', label: 'Down', tone: 'down' },
  0: { key: 'n', label: 'Neutral', tone: '' },
  1: { key: 'u', label: 'Up', tone: 'up' },
  2: { key: 'su', label: 'Strong up', tone: 'up' },
};

/** Thresholds used by insights() — exported so the UI can explain them. */
export const INSIGHT_RULES = {
  fundingHotApr: 30, // % a year (≈0.0274 % per 8h) — longs crowded
  fundingColdApr: -5, // % a year — shorts paying longs
  highCorr: 0.85,
  lowCorr: 0.3,
  rsiHigh: 70,
  rsiLow: 30,
  nearRange: 0.015, // within 1.5 % of the 30-day high / low
  highBeta: 1.3,
  leaderSpread: 0.05, // 5 percentage points between the 7-day leader and laggard
};

// ------------------------------------------------------------------------------------------------ internals

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const len = (a) => (Array.isArray(a) ? a.length : 0);
const lastNum = (arr) => {
  for (let i = len(arr) - 1; i >= 0; i--) if (isNum(arr[i])) return arr[i];
  return null;
};
const cmp = (a, b) => (a > b ? 1 : a < b ? -1 : 0);
const MINUS = '\u2212';
const signed = (v, dp = 1) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(dp)}`;
const pctTxt = (ratio, dp = 1, sign = true) => (sign ? `${signed(ratio * 100, dp)}%` : `${(ratio * 100).toFixed(dp)}%`);
const andList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const round = (v, dp) => (isNum(v) ? Math.round(v * 10 ** dp) / 10 ** dp : null);

// ------------------------------------------------------------------------------------------------ basics

/** Closes as an array (null where missing). */
export function closesOf(candles) {
  return (candles || []).map((c) => (c && isNum(c.close) ? c.close : null));
}

/** Change of the last close vs the close `bars` bars earlier (ratio), or null. */
export function pctChange(candles, bars) {
  const n = len(candles);
  const b = Math.floor(Number(bars));
  if (!(b >= 1) || n < b + 1) return null;
  const a = candles[n - 1 - b] && candles[n - 1 - b].close;
  const z = candles[n - 1] && candles[n - 1].close;
  return isNum(a) && isNum(z) && a > 0 ? z / a - 1 : null;
}

/** Natural-log returns between consecutive valid positive closes. */
export function logReturns(closes) {
  const out = [];
  let prev = null;
  for (const x of closes || []) {
    if (!isNum(x) || x <= 0) { prev = null; continue; }
    if (prev !== null) out.push(Math.log(x / prev));
    prev = x;
  }
  return out;
}

export function mean(xs) {
  const v = (xs || []).filter(isNum);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** Sample standard deviation (n − 1). null for fewer than 2 values. */
export function stdev(xs) {
  const v = (xs || []).filter(isNum);
  if (v.length < 2) return null;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

/**
 * Annualized realized volatility of the given closes: sample stdev of log returns × √periodsPerYear.
 * Crypto trades every day, so daily closes use 365 (hourly: 8760). Ratio (0.6 = 60 %).
 */
export function realizedVol(closes, periodsPerYear = 365) {
  const sd = stdev(logReturns(closes));
  return sd === null ? null : sd * Math.sqrt(periodsPerYear);
}

/** Last ATR(period) as a fraction of the last close. */
export function atrPct(candles, period = 14) {
  const a = lastNum(atr(candles, period));
  const c = candles && candles.length ? candles[candles.length - 1].close : null;
  return isNum(a) && isNum(c) && c > 0 ? a / c : null;
}

/** Last RSI(period) of the closes. */
export function rsiLast(candles, period = 14) {
  return lastNum(rsi(closesOf(candles), period));
}

/** Drop the last candle if it has not closed yet at `nowSec` (needs the bar length in seconds). */
export function completedCandles(candles, secs, nowSec) {
  const list = candles || [];
  if (!list.length || !isNum(secs) || !isNum(nowSec)) return list;
  const last = list[list.length - 1];
  return last && last.time + secs > nowSec ? list.slice(0, -1) : list;
}

/** Delta funding (% per 8h) → simple annual rate in % (× 3 payments a day × 365). */
export function fundingApr(rate8hPct, perDay = 3) {
  const r = Number(rate8hPct);
  return rate8hPct == null || !Number.isFinite(r) ? null : r * perDay * 365;
}

// ------------------------------------------------------------------------------------------------ trend

const levelOf = (s) => (s >= 0.8 ? 2 : s >= 0.3 ? 1 : s <= -0.8 ? -2 : s <= -0.3 ? -1 : 0);

/**
 * Trend score from EMA20/50/200 alignment + Supertrend(10, 3). Each available check votes +1 / −1 (0 on a tie):
 * close vs EMA20, EMA20 vs EMA50, EMA50 vs EMA200, close vs EMA200, Supertrend direction.
 * s = score / checks ∈ [−1, 1]; level: s ≥ 0.8 strong up, ≥ 0.3 up, ≤ −0.3 down, ≤ −0.8 strong down, else neutral.
 * (With all five checks: all agree → strong, 4 of 5 → up/down, 3 vs 2 → neutral.)
 */
export function trendOf(candles) {
  const n = len(candles);
  if (n < 20) return null;
  const closes = closesOf(candles);
  const close = lastNum(closes);
  const e20 = n >= 20 ? lastNum(ema(closes, 20)) : null;
  const e50 = n >= 50 ? lastNum(ema(closes, 50)) : null;
  const e200 = n >= 200 ? lastNum(ema(closes, 200)) : null;
  const st = lastNum(supertrend(candles, 10, 3).dir);
  const votes = [];
  if (isNum(close) && isNum(e20)) votes.push(cmp(close, e20));
  if (isNum(e20) && isNum(e50)) votes.push(cmp(e20, e50));
  if (isNum(e50) && isNum(e200)) votes.push(cmp(e50, e200));
  if (isNum(close) && isNum(e200)) votes.push(cmp(close, e200));
  if (isNum(st)) votes.push(st > 0 ? 1 : -1);
  if (!votes.length) return null;
  const score = votes.reduce((a, b) => a + b, 0);
  const s = score / votes.length;
  const level = levelOf(s);
  return { score, max: votes.length, s, level, ...TREND_LEVELS[level], close, ema20: e20, ema50: e50, ema200: e200, supertrend: st };
}

export const TREND_WEIGHTS = { '15m': 0.5, '1h': 1, '4h': 1.5, '1d': 2 };

/** Weighted blend of per-timeframe trends (higher timeframes weigh more). */
export function blendTrend(byTf, weights = TREND_WEIGHTS) {
  let acc = 0;
  let w = 0;
  for (const [tf, t] of Object.entries(byTf || {})) {
    const k = weights[tf] || 0;
    if (!t || !isNum(t.s) || !k) continue;
    acc += t.s * k;
    w += k;
  }
  if (!w) return null;
  const s = acc / w;
  const level = levelOf(s);
  return { s, level, ...TREND_LEVELS[level] };
}

// ------------------------------------------------------------------------------------------------ ranges

/** Position of the last close inside the high/low of the last `bars` candles (current one included). */
export function rangeStats(candles, bars = 30) {
  const list = (candles || []).slice(-Math.max(1, Math.floor(bars)));
  const valid = list.filter((c) => c && isNum(c.high) && isNum(c.low));
  if (!valid.length) return null;
  const close = list[list.length - 1] && list[list.length - 1].close;
  if (!isNum(close)) return null;
  const high = Math.max(...valid.map((c) => c.high));
  const low = Math.min(...valid.map((c) => c.low));
  return {
    high, low, close,
    fromHigh: high > 0 ? close / high - 1 : null, // ≤ 0
    fromLow: low > 0 ? close / low - 1 : null, // ≥ 0
    pos: high > low ? (close - low) / (high - low) : 0.5, // 0 = at the low, 1 = at the high
  };
}

// ------------------------------------------------------------------------------------------------ correlation & beta

/** Pearson correlation of two equal-length series (pairs with a non-finite side are skipped). */
export function pearson(a, b) {
  const xs = [];
  const ys = [];
  const n = Math.min(len(a), len(b));
  for (let i = 0; i < n; i++) if (isNum(a[i]) && isNum(b[i])) { xs.push(a[i]); ys.push(b[i]); }
  if (xs.length < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx <= 1e-18 || syy <= 1e-18) return null;
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
}

/** Beta of series a against b: cov(a, b) / var(b). */
export function beta(a, b) {
  const xs = [];
  const ys = [];
  const n = Math.min(len(a), len(b));
  for (let i = 0; i < n; i++) if (isNum(a[i]) && isNum(b[i])) { xs.push(a[i]); ys.push(b[i]); }
  if (xs.length < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let cov = 0;
  let vb = 0;
  for (let i = 0; i < xs.length; i++) {
    cov += (xs[i] - mx) * (ys[i] - my);
    vb += (ys[i] - my) ** 2;
  }
  return vb > 1e-18 ? cov / vb : null;
}

/**
 * Log returns of two candle series on their common timestamps (pairwise alignment), keeping the last `maxReturns`.
 * A day missing from either series simply makes that return span two days for both.
 */
export function alignedReturns(ca, cb, maxReturns = Infinity) {
  const mb = new Map();
  for (const c of cb || []) if (c && isNum(c.close) && c.close > 0) mb.set(c.time, c.close);
  const pa = [];
  const pb = [];
  for (const c of ca || []) {
    if (!c || !isNum(c.close) || c.close <= 0 || !mb.has(c.time)) continue;
    pa.push(c.close);
    pb.push(mb.get(c.time));
  }
  let a = logReturns(pa);
  let b = logReturns(pb);
  if (Number.isFinite(maxReturns) && a.length > maxReturns) {
    a = a.slice(-maxReturns);
    b = b.slice(-maxReturns);
  }
  return { a, b, n: a.length };
}

/**
 * Correlation matrix of daily log returns over the last `days` returns, pairwise aligned.
 * → { assets, matrix: number|null[][], pairs: [{ a, b, rho, n }] } (pairs sorted by rho, highest first).
 */
export function correlationMatrix(candlesByAsset, days = 30, assets = Object.keys(candlesByAsset || {})) {
  const list = assets.filter((a) => len((candlesByAsset || {})[a]) > 2);
  const matrix = assets.map(() => assets.map(() => null));
  const pairs = [];
  assets.forEach((a, i) => {
    if (list.includes(a)) matrix[i][i] = 1;
    for (let j = i + 1; j < assets.length; j++) {
      const b = assets[j];
      if (!list.includes(a) || !list.includes(b)) continue;
      const r = alignedReturns(candlesByAsset[a], candlesByAsset[b], days);
      const rho = r.n >= 5 ? pearson(r.a, r.b) : null;
      matrix[i][j] = matrix[j][i] = rho;
      if (rho !== null) pairs.push({ a, b, rho, n: r.n });
    }
  });
  pairs.sort((x, y) => y.rho - x.rho);
  return { assets, matrix, pairs, days };
}

/** Beta (and correlation) of each asset's daily log returns vs the benchmark (BTC) over the last `days` returns. */
export function betasVs(candlesByAsset, days = 90, bench = 'BTC') {
  const out = {};
  const base = (candlesByAsset || {})[bench];
  for (const [asset, candles] of Object.entries(candlesByAsset || {})) {
    if (asset === bench) { out[asset] = len(base) > 2 ? { beta: 1, rho: 1, n: null } : null; continue; }
    if (len(base) <= 2 || len(candles) <= 2) { out[asset] = null; continue; }
    const r = alignedReturns(candles, base, days);
    out[asset] = r.n >= 5 ? { beta: beta(r.a, r.b), rho: pearson(r.a, r.b), n: r.n } : null;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ performance

/** % change of each close vs the first close at or after `sinceSec` → [{ time, value }] starting at 0. */
export function normalizedSeries(candles, sinceSec = -Infinity) {
  const list = (candles || []).filter((c) => c && isNum(c.close) && c.time >= sinceSec);
  if (!list.length || !(list[0].close > 0)) return [];
  const base = list[0].close;
  return list.map((c) => ({ time: c.time, value: (c.close / base - 1) * 100 }));
}

// ------------------------------------------------------------------------------------------------ rows

/**
 * One screener row from per-timeframe candles ({ '15m', '1h', '4h', '1d' }) and an optional normalized Delta
 * ticker (normTicker: mark, change, funding (% / 8h), oiUsd, volumeUsd). opts.nowSec drops unfinished daily bars from
 * the return-based statistics.
 */
export function screenRow(asset, byTf = {}, ticker = null, { nowSec = null } = {}) {
  const c15 = byTf['15m'] || [];
  const c1h = byTf['1h'] || [];
  const c4h = byTf['4h'] || [];
  const c1d = byTf['1d'] || [];
  const t = ticker || {};
  const lastClose = [c15, c1h, c4h, c1d].map((l) => (l.length ? l[l.length - 1].close : null)).find(isNum) ?? null;
  const daily = completedCandles(c1d, 86400, nowSec);
  const trend = {};
  const rsiBy = {};
  for (const tf of SCREEN_TFS) {
    const l = byTf[tf] || [];
    trend[tf] = l.length ? trendOf(l) : null;
    rsiBy[tf] = l.length ? rsiLast(l, 14) : null;
  }
  const funding8h = isNum(t.funding) ? t.funding : null;
  const spark = closesOf(c1h.slice(-168)).filter(isNum);
  return {
    asset,
    price: isNum(t.mark) ? t.mark : isNum(t.last) ? t.last : lastClose,
    chg24h: isNum(t.change) ? t.change : pctChange(c1h, 24),
    chg7d: c1h.length > 168 ? pctChange(c1h, 168) : pctChange(c1d, 7),
    chg30d: pctChange(c1d, 30),
    funding8h,
    fundingApr: fundingApr(funding8h),
    oiUsd: isNum(t.oiUsd) ? t.oiUsd : null,
    volumeUsd: isNum(t.volumeUsd) ? t.volumeUsd : null,
    vol30d: daily.length >= 21 ? realizedVol(closesOf(daily.slice(-31)), 365) : null,
    vol7d: c1h.length >= 100 ? realizedVol(closesOf(c1h.slice(-169)), 8760) : null,
    atrPct: c1d.length >= 15 ? atrPct(c1d, 14) : null,
    rsi: rsiBy,
    trend,
    trendAll: blendTrend(trend),
    range30: c1d.length ? rangeStats(c1d, 30) : null,
    spark,
    have: Object.fromEntries(SCREEN_TFS.map((tf) => [tf, len(byTf[tf]) > 0])),
  };
}

// ------------------------------------------------------------------------------------------------ insights

/**
 * Short plain-English callouts from the screener rows, correlation matrix and betas.
 * input: { rows, corr (30d correlationMatrix), betas (betasVs) } → [{ id, tone, icon, text, assets, priority }]
 * sorted by priority, at most `max`. Tones: warn | info | good | bad.
 */
export function insights({ rows = [], corr = null, betas = null } = {}, { max = 6, rules = INSIGHT_RULES } = {}) {
  const R = (rows || []).filter(Boolean);
  const out = [];
  const add = (id, priority, tone, icon, text, assets) => out.push({ id, priority, tone, icon, text, assets });
  const f8 = (v) => `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(4)}%`;

  // 1. Crowded funding.
  for (const r of R) {
    if (!isNum(r.funding8h)) continue;
    const apr = fundingApr(r.funding8h);
    if (apr >= rules.fundingHotApr) {
      add(`funding-${r.asset}`, 90 + Math.min(9, apr / 20), 'warn', 'local_fire_department',
        `${r.asset} funding is ${f8(r.funding8h)} per 8h (≈${apr.toFixed(0)}% a year): longs are crowded and pay about ${(r.funding8h * 3).toFixed(3)}% a day to hold. Crowded longs make sharp flushes lower more likely.`, [r.asset]);
    } else if (apr <= rules.fundingColdApr) {
      add(`funding-${r.asset}`, 88 + Math.min(9, -apr / 20), 'warn', 'local_fire_department',
        `${r.asset} funding is negative (${f8(r.funding8h)} per 8h, ≈${MINUS}${Math.abs(apr).toFixed(0)}% a year): shorts are crowded and paying longs — squeezes higher get more likely.`, [r.asset]);
    }
  }

  // 2. RSI extremes on two or more of 1h / 4h / 1d.
  for (const r of R) {
    const tfs = ['1h', '4h', '1d'].filter((tf) => r.rsi && isNum(r.rsi[tf]));
    const ob = tfs.filter((tf) => r.rsi[tf] >= rules.rsiHigh);
    const os = tfs.filter((tf) => r.rsi[tf] <= rules.rsiLow);
    const vals = (list) => list.map((tf) => r.rsi[tf].toFixed(0)).join(' · ');
    if (ob.length >= 2) add(`rsi-${r.asset}`, 80 + ob.length, 'warn', 'monitoring', `${r.asset} is overbought on ${andList(ob)} (RSI ${vals(ob)}) — stretched; fresh longs here are chasing the move.`, [r.asset]);
    else if (os.length >= 2) add(`rsi-${r.asset}`, 80 + os.length, 'warn', 'monitoring', `${r.asset} is oversold on ${andList(os)} (RSI ${vals(os)}) — washed out; fresh shorts risk a sharp bounce.`, [r.asset]);
  }

  // 3. Highest volatility → size smaller.
  const withVol = R.filter((r) => isNum(r.vol30d) && r.vol30d > 0);
  if (withVol.length >= 2) {
    const hi = withVol.reduce((a, b) => (b.vol30d > a.vol30d ? b : a));
    const btc = withVol.find((r) => r.asset === 'BTC');
    const ref = hi.asset !== 'BTC' && btc ? btc : withVol.reduce((a, b) => (b.vol30d < a.vol30d ? b : a));
    if (ref !== hi) {
      const k = ref.vol30d / hi.vol30d;
      add('vol', 70, 'info', 'speed',
        `${hi.asset} is the most volatile (30-day realized vol ${pctTxt(hi.vol30d, 0, false)} vs ${pctTxt(ref.vol30d, 0, false)} for ${ref.asset}). Size it smaller: for the same risk, about ${k.toFixed(1)}× the notional you would use on ${ref.asset}.`, [hi.asset, ref.asset]);
    }
  }

  // 4. Correlation: lockstep pairs (one bet, not two) and decoupled alts (a BTC hedge barely helps).
  if (corr && corr.pairs && corr.pairs.length) {
    const top = corr.pairs[0];
    if (top.rho >= rules.highCorr) {
      add('corr-high', 62, 'info', 'link',
        `${top.a} and ${top.b} move almost in lockstep (${corr.days}d correlation ${top.rho.toFixed(2)}). Long both is one bet, not two — and long one / short the other mostly cancels out, leaving only the spread.`, [top.a, top.b]);
    }
    const vsBtc = corr.pairs.filter((p) => p.a === 'BTC' || p.b === 'BTC');
    const low = vsBtc.length ? vsBtc[vsBtc.length - 1] : null;
    if (low && low.rho <= rules.lowCorr) {
      const alt = low.a === 'BTC' ? low.b : low.a;
      add('corr-low', 60, 'info', 'link', `${alt} has decoupled from BTC (${corr.days}d correlation ${low.rho.toFixed(2)}) — a BTC hedge barely offsets ${alt} exposure; it is trading on its own drivers.`, [alt, 'BTC']);
    }
  }

  // 5. Trend alignment across all four timeframes, or daily vs intraday conflict.
  const allIn = (r, sign) => SCREEN_TFS.every((tf) => r.trend && r.trend[tf] && r.trend[tf].level * sign > 0);
  const ups = R.filter((r) => allIn(r, 1)).map((r) => r.asset);
  const downs = R.filter((r) => allIn(r, -1)).map((r) => r.asset);
  if (ups.length) add('trend-up', 52, 'good', 'trending_up', `${andList(ups)} ${ups.length > 1 ? 'trend' : 'trends'} up on all four timeframes (15m → 1d) — momentum is aligned; shorts there are counter-trend.`, ups);
  if (downs.length) add('trend-down', 52, 'bad', 'trending_down', `${andList(downs)} ${downs.length > 1 ? 'trend' : 'trends'} down on all four timeframes (15m → 1d) — momentum is aligned lower; longs there are counter-trend.`, downs);
  for (const r of R) {
    if (ups.includes(r.asset) || downs.includes(r.asset) || !r.trend) continue;
    const d = r.trend['1d'];
    const h = r.trend['1h'];
    if (!d || !h) continue;
    if (d.level <= -1 && h.level >= 1) add(`trend-mix-${r.asset}`, 45, 'info', 'trending_flat', `${r.asset}: the daily trend is down but 1h has turned up — likely a counter-trend bounce until the daily turns.`, [r.asset]);
    else if (d.level >= 1 && h.level <= -1) add(`trend-mix-${r.asset}`, 45, 'info', 'trending_flat', `${r.asset}: the daily trend is up but 1h has turned down — a pullback inside an uptrend so far.`, [r.asset]);
  }

  // 6. Near the 30-day high / low.
  for (const r of R) {
    const g = r.range30;
    if (!g || !isNum(g.fromHigh) || !isNum(g.fromLow) || g.high <= g.low) continue;
    if (-g.fromHigh <= rules.nearRange) add(`range-${r.asset}`, 40, 'info', 'straighten', `${r.asset} is ${pctTxt(-g.fromHigh, 1, false)} below its 30-day high — a breakout-or-rejection zone.`, [r.asset]);
    else if (g.fromLow <= rules.nearRange) add(`range-${r.asset}`, 40, 'info', 'straighten', `${r.asset} is ${pctTxt(g.fromLow, 1, false)} above its 30-day low — testing support.`, [r.asset]);
  }

  // 7. High beta to BTC.
  if (betas) {
    const alts = Object.entries(betas).filter(([a, b]) => a !== 'BTC' && b && isNum(b.beta));
    if (alts.length) {
      const [a, b] = alts.reduce((x, y) => (y[1].beta > x[1].beta ? y : x));
      if (b.beta >= rules.highBeta) add('beta', 35, 'info', 'ssid_chart', `${a} has a beta of ${b.beta.toFixed(2)} to BTC (${b.n}d) — a 1% BTC move has typically come with about ${b.beta.toFixed(1)}% in ${a}.`, [a]);
    }
  }

  // 8. 7-day leader vs laggard.
  const perf = R.filter((r) => isNum(r.chg7d));
  if (perf.length >= 2) {
    const lead = perf.reduce((a, b) => (b.chg7d > a.chg7d ? b : a));
    const lag = perf.reduce((a, b) => (b.chg7d < a.chg7d ? b : a));
    if (lead !== lag && lead.chg7d - lag.chg7d >= rules.leaderSpread) add('leader', 30, 'info', 'leaderboard', `${lead.asset} leads over 7 days (${pctTxt(lead.chg7d)}) while ${lag.asset} lags (${pctTxt(lag.chg7d)}).`, [lead.asset, lag.asset]);
  }

  out.sort((a, b) => b.priority - a.priority);
  return out.slice(0, max);
}

// ------------------------------------------------------------------------------------------------ summary

/**
 * Compact, JSON-friendly snapshot for the AI assistant. Units: changes / vol / ATR / distances are ratios,
 * funding8hPct is % per 8h, fundingAprPct is % a year, RSI is 0–100.
 */
export function buildSummary({ rows = [], corr30 = null, corr90 = null, betas = null, insights: notes = [], source = 'live', at = null } = {}) {
  const pairs = (c) => (c && c.pairs ? c.pairs.map((p) => ({ pair: `${p.a}/${p.b}`, rho: round(p.rho, 2) })) : []);
  return {
    at, source,
    units: { change: 'ratio', vol30d: 'annualized ratio (daily log returns)', atrPct: 'ratio of price (1d ATR 14)', funding8hPct: '% per 8h', fundingAprPct: '% per year', range: 'ratio from 30d high/low' },
    assets: Object.fromEntries((rows || []).filter(Boolean).map((r) => [r.asset, {
      price: isNum(r.price) ? Number(r.price.toPrecision(6)) : null,
      chg24h: round(r.chg24h, 4), chg7d: round(r.chg7d, 4), chg30d: round(r.chg30d, 4),
      trend: r.trendAll ? r.trendAll.label : null,
      trendByTf: Object.fromEntries(SCREEN_TFS.map((tf) => [tf, r.trend && r.trend[tf] ? r.trend[tf].label : null])),
      rsi: Object.fromEntries(SCREEN_TFS.map((tf) => [tf, round(r.rsi && r.rsi[tf], 1)])),
      vol30d: round(r.vol30d, 3), atrPct: round(r.atrPct, 4),
      funding8hPct: isNum(r.funding8h) ? round(r.funding8h, 5) : null, fundingAprPct: round(r.fundingApr, 1),
      fromHigh30d: round(r.range30 && r.range30.fromHigh, 4), fromLow30d: round(r.range30 && r.range30.fromLow, 4),
      betaBtc90d: betas && betas[r.asset] ? round(betas[r.asset].beta, 2) : null,
    }])),
    correlations30d: pairs(corr30),
    correlations90d: pairs(corr90),
    insights: (notes || []).map((n) => n.text),
  };
}
