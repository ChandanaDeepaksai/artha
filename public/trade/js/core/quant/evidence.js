// Artha Trade — Quant lab: the statistics that separate an edge from luck.
//
// Testing thousands of ideas always turns up something that looks great by chance, so a good-looking backtest proves
// nothing on its own. These are the standard corrections:
//   • Deflated Sharpe ratio (Bailey & López de Prado, 2014): how likely the result is real once you account for how many
//     ideas were tried, how long the test is, and how lopsided the returns are.
//   • Probability of backtest overfitting (Bailey, Borwein, López de Prado & Zhu, 2015): how often the best idea on one
//     half of the data ends up below average on the other half.
// All functions take daily returns as fractions. Pure.
import { mulberry32, quantile } from '../risklab.js';

export const YEAR = 365;
const EULER = 0.5772156649015329;

export function mean(x) { let s = 0; for (const v of x) s += v; return x.length ? s / x.length : 0; }

export function moments(x) {
  const n = x.length;
  const m = mean(x);
  let s2 = 0;
  let s3 = 0;
  let s4 = 0;
  for (const v of x) { const d = v - m; const q = d * d; s2 += q; s3 += q * d; s4 += q * q; }
  const varN = n ? s2 / n : 0;
  const sd = n > 1 ? Math.sqrt(s2 / (n - 1)) : 0;
  return { n, mean: m, sd, skew: varN > 0 ? s3 / n / varN ** 1.5 : 0, kurt: varN > 0 ? s4 / n / varN ** 2 : 3 };
}

/** Yearly Sharpe ratio of daily returns (no risk-free rate). 0 when there is nothing to measure. */
export function sharpe(x) {
  const { n, mean: m, sd } = moments(x);
  return n > 1 && sd > 1e-12 ? (m / sd) * Math.sqrt(YEAR) : 0;
}

/** Standard normal cumulative probability (accurate to about 1e-7). */
export function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

/** Inverse of normCdf (Acklam's approximation, relative error below 1.2e-9). */
export function normInv(p) {
  if (!(p > 0)) return -Infinity;
  if (!(p < 1)) return Infinity;
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Probability that the true Sharpe ratio is above `ref` (both yearly), given the length and shape of the returns.
 */
export function probabilisticSharpe(x, ref = 0) {
  const { n, mean: m, sd, skew, kurt } = moments(x);
  if (n < 3 || !(sd > 1e-12)) return 0;
  const sr = m / sd;
  const r0 = ref / Math.sqrt(YEAR);
  const v = 1 - skew * sr + ((kurt - 1) / 4) * sr * sr;
  return normCdf(((sr - r0) * Math.sqrt(n - 1)) / Math.sqrt(Math.max(1e-9, v)));
}

/** The best yearly Sharpe ratio you'd expect from `trials` worthless ideas whose Sharpes vary with sd `spread`. */
export function luckySharpe(trials, spread) {
  const n = Math.max(1, trials);
  if (n < 2 || !(spread > 0)) return 0;
  return spread * ((1 - EULER) * normInv(1 - 1 / n) + EULER * normInv(1 - 1 / (n * Math.E)));
}

/** Deflated Sharpe ratio: probability that the edge is real after trying `trials` ideas (0…1; 0.95 is the usual bar). */
export const deflatedSharpe = (x, trials, spread) => probabilisticSharpe(x, luckySharpe(trials, spread));

/**
 * Probability of backtest overfitting by combinatorially symmetric cross-validation.
 * series: daily returns of every candidate (same days). The days are cut into `parts` blocks; for every way of using
 * half of them to pick the best candidate, see where that pick ranks on the other half. → { pbo, splits, decay }
 */
export function overfitProbability(series, parts = 10) {
  const m = series.length;
  if (m < 2) return { pbo: null, splits: 0, medianRank: null };
  const n = series[0].length;
  const size = Math.floor(n / parts);
  if (size < 10) return { pbo: null, splits: 0, medianRank: null };
  // Sums per block, so each split is a handful of additions.
  const s1 = series.map((x) => { const r = new Float64Array(parts); for (let b = 0; b < parts; b++) for (let i = b * size; i < (b + 1) * size; i++) r[b] += x[i]; return r; });
  const s2 = series.map((x) => { const r = new Float64Array(parts); for (let b = 0; b < parts; b++) for (let i = b * size; i < (b + 1) * size; i++) r[b] += x[i] * x[i]; return r; });
  const half = parts / 2;
  const cnt = half * size;
  const score = (k, mask, want) => {
    let a = 0;
    let q = 0;
    for (let b = 0; b < parts; b++) if (((mask >> b) & 1) === want) { a += s1[k][b]; q += s2[k][b]; }
    const mu = a / cnt;
    const v = q / cnt - mu * mu;
    return v > 1e-18 ? mu / Math.sqrt(v) : 0;
  };
  let bad = 0;
  let splits = 0;
  const ranks = [];
  for (let mask = 0; mask < 1 << parts; mask++) {
    let bits = 0;
    for (let b = 0; b < parts; b++) bits += (mask >> b) & 1;
    if (bits !== half) continue;
    let best = -1;
    let bestScore = -Infinity;
    for (let k = 0; k < m; k++) { const v = score(k, mask, 1); if (v > bestScore) { bestScore = v; best = k; } }
    const own = score(best, mask, 0);
    let below = 0;
    for (let k = 0; k < m; k++) if (k !== best && score(k, mask, 0) < own) below += 1;
    const rank = (below + 0.5) / m; // 0 = worst, 1 = best on the half it wasn't chosen on
    ranks.push(rank);
    if (rank <= 0.5) bad += 1;
    splits += 1;
  }
  ranks.sort((x, y) => x - y);
  return { pbo: splits ? bad / splits : null, splits, medianRank: quantile(ranks, 0.5) };
}

/** Growth of 1 after each day. */
export function growth(x) {
  const r = new Float64Array(x.length);
  let v = 1;
  for (let i = 0; i < x.length; i++) { v *= Math.max(0, 1 + x[i]); r[i] = v; }
  return r;
}

/** Largest peak-to-trough fall as a positive fraction, and the longest time spent below a previous high (days). */
export function drawdown(x) {
  let v = 1;
  let peak = 1;
  let max = 0;
  let under = 0;
  let longest = 0;
  for (const r of x) {
    v *= Math.max(0, 1 + r);
    if (v >= peak) { peak = v; under = 0; } else { under += 1; if (under > longest) longest = under; }
    const d = 1 - v / peak;
    if (d > max) max = d;
  }
  return { max, longest, now: 1 - v / peak };
}

export function correlation(x, y) {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) { a += x[i]; b += y[i]; }
  a /= n;
  b /= n;
  let sxy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) { const u = x[i] - a; const v = y[i] - b; sxy += u * v; sx += u * u; sy += v * v; }
  return sx > 0 && sy > 0 ? sxy / Math.sqrt(sx * sy) : 0;
}

/**
 * Resample the returns in blocks (keeps streaks together) to see what other orderings could have looked like.
 * → { sharpe: [5 %, 50 %, 95 %], drawdown: [50 %, 95 %], loss: chance of losing money over `days` }
 */
export function bootstrap(x, { days = x.length, block = 20, runs = 1000, seed = 1 } = {}) {
  const n = x.length;
  if (n < block * 2) return null;
  const rnd = mulberry32(seed);
  const sh = [];
  const dd = [];
  const end = [];
  const buf = new Float64Array(days);
  for (let k = 0; k < runs; k++) {
    let i = 0;
    while (i < days) { let j = Math.floor(rnd() * n); for (let b = 0; b < block && i < days; b++) { buf[i++] = x[j]; j = (j + 1) % n; } }
    sh.push(sharpe(buf));
    dd.push(drawdown(buf).max);
    let v = 1;
    for (const r of buf) v *= Math.max(0, 1 + r);
    end.push(v - 1);
  }
  const by = (a) => a.slice().sort((p, q) => p - q);
  const S = by(sh);
  const D = by(dd);
  const E = by(end);
  return { sharpe: [quantile(S, 0.05), quantile(S, 0.5), quantile(S, 0.95)], drawdown: [quantile(D, 0.5), quantile(D, 0.95)], result: [quantile(E, 0.05), quantile(E, 0.5), quantile(E, 0.95)], loss: end.filter((v) => v <= 0).length / runs };
}

/** Calendar buckets of daily returns. day0 = days since 1970 of x[0]; by 'month' or 'year' → [{ key, ret }]. */
export function buckets(x, day0, by = 'month') {
  const list = [];
  let cur = null;
  for (let i = 0; i < x.length; i++) {
    const key = new Date((day0 + i) * 864e5).toISOString().slice(0, by === 'year' ? 4 : 7);
    if (!cur || cur.key !== key) { cur = { key, ret: 1 }; list.push(cur); }
    cur.ret *= Math.max(0, 1 + x[i]);
  }
  for (const b of list) b.ret -= 1;
  return list;
}

/** The headline numbers for a stretch of daily returns. */
export function summary(x, day0 = 0) {
  const g = growth(x);
  const total = x.length ? g[g.length - 1] - 1 : 0;
  const years = x.length / YEAR;
  const dd = drawdown(x);
  const months = buckets(x, day0, 'month');
  const m = moments(x);
  return {
    days: x.length, total, yearly: years > 0 && total > -1 ? (1 + total) ** (1 / years) - 1 : 0,
    vol: m.sd * Math.sqrt(YEAR), sharpe: sharpe(x), maxDrawdown: dd.max, longestUnder: dd.longest, drawdownNow: dd.now,
    monthsUp: months.length ? months.filter((b) => b.ret > 0).length / months.length : 0, months: months.length,
    worstMonth: months.length ? Math.min(...months.map((b) => b.ret)) : 0, bestMonth: months.length ? Math.max(...months.map((b) => b.ret)) : 0,
    worstDay: x.length ? Math.min(...x) : 0,
  };
}
