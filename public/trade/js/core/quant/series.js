// Artha Trade — Quant lab: fast indicator maths on typed arrays.
//
// The strategy search runs thousands of tests, so these work on Float64Array instead of candle objects. Every value at
// index i uses data up to and including bar i only (nothing later), NaN means "not enough history yet", and a NaN in the
// input restarts the warm-up. Definitions match core/indicators.js (tests/trade-quant.test.js compares the two).

const out = (n) => new Float64Array(n).fill(NaN);

/** Simple moving average of the last n values. The rolling sum is re-anchored regularly so it doesn't drift. */
export function sma(x, n) {
  const r = out(x.length);
  let run = 0;
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v !== v) { run = 0; sum = 0; continue; }
    run += 1;
    sum += v;
    if (run > n) {
      sum -= x[i - n];
      if (run % 512 === 0) { sum = 0; for (let j = i - n + 1; j <= i; j++) sum += x[j]; }
    }
    if (run >= n) r[i] = sum / n;
  }
  return r;
}

/** Exponential smoothing with factor k, seeded with the mean of the first n values. */
function smooth(x, n, k) {
  const r = out(x.length);
  let run = 0;
  let acc = 0;
  let prev = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v !== v) { run = 0; acc = 0; continue; }
    run += 1;
    if (run < n) { acc += v; continue; }
    prev = run === n ? (acc + v) / n : prev + k * (v - prev);
    r[i] = prev;
  }
  return r;
}
export const ema = (x, n) => smooth(x, n, 2 / (n + 1));
/** Wilder's smoothing, used by ATR and RSI. */
export const rma = (x, n) => smooth(x, n, 1 / n);

/** Highest (or lowest) of the last n values, O(length) with a monotonic queue. */
function extreme(x, n, sign) {
  const r = out(x.length);
  const q = new Int32Array(x.length);
  let head = 0;
  let tail = 0;
  let run = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v !== v) { run = 0; head = tail = 0; continue; }
    run += 1;
    while (tail > head && sign * x[q[tail - 1]] <= sign * v) tail -= 1;
    q[tail++] = i;
    while (q[head] <= i - n) head += 1;
    if (run >= n) r[i] = x[q[head]];
  }
  return r;
}
export const highest = (x, n) => extreme(x, n, 1);
export const lowest = (x, n) => extreme(x, n, -1);

/** Standard deviation (population) of the last n values. */
export function stdev(x, n) {
  const r = out(x.length);
  let run = 0;
  let s1 = 0;
  let s2 = 0;
  let ref = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i];
    if (v !== v) { run = 0; continue; }
    if (run === 0) { ref = v; s1 = 0; s2 = 0; }
    run += 1;
    const y = v - ref;
    s1 += y;
    s2 += y * y;
    if (run > n) {
      const z = x[i - n] - ref;
      s1 -= z;
      s2 -= z * z;
      if (run % 256 === 0) {
        ref = x[i - n + 1];
        s1 = 0;
        s2 = 0;
        for (let j = i - n + 1; j <= i; j++) { const w = x[j] - ref; s1 += w; s2 += w * w; }
      }
    }
    if (run >= n) { const m = s1 / n; r[i] = Math.sqrt(Math.max(0, s2 / n - m * m)); }
  }
  return r;
}

/** Change over n bars as a fraction: x[i] / x[i − n] − 1. */
export function change(x, n) {
  const r = out(x.length);
  for (let i = n; i < x.length; i++) r[i] = x[i] / x[i - n] - 1;
  return r;
}

/** Average true range (Wilder). */
export function atr(h, l, c, n) {
  const tr = out(c.length);
  for (let i = 0; i < c.length; i++) {
    if (c[i] !== c[i]) continue;
    const p = i > 0 ? c[i - 1] : NaN;
    tr[i] = p === p ? Math.max(h[i] - l[i], Math.abs(h[i] - p), Math.abs(l[i] - p)) : h[i] - l[i];
  }
  return rma(tr, n);
}

/** Wilder's RSI, 0…100. */
export function rsi(c, n) {
  const up = out(c.length);
  const dn = out(c.length);
  for (let i = 1; i < c.length; i++) {
    const d = c[i] - c[i - 1];
    if (d !== d) continue;
    up[i] = d > 0 ? d : 0;
    dn[i] = d < 0 ? -d : 0;
  }
  const u = rma(up, n);
  const w = rma(dn, n);
  const r = out(c.length);
  for (let i = 0; i < c.length; i++) if (u[i] === u[i]) r[i] = w[i] === 0 ? (u[i] === 0 ? 50 : 100) : 100 - 100 / (1 + u[i] / w[i]);
  return r;
}

/**
 * Yearly volatility from bar-to-bar returns, exponentially weighted (half the weight on the last `half` bars).
 * Needs `half` returns before it reports anything.
 */
export function volatility(c, half, barsPerYear) {
  const r = out(c.length);
  const k = 1 - Math.exp(Math.log(0.5) / half);
  let v = 0;
  let seen = 0;
  for (let i = 1; i < c.length; i++) {
    const x = Math.log(c[i] / c[i - 1]);
    if (x !== x) { seen = 0; v = 0; continue; }
    seen += 1;
    // The running mean is used until there is enough history, so the first values aren't dominated by one bar.
    v += (x * x - v) * Math.max(k, 1 / seen);
    if (seen >= half) r[i] = Math.sqrt(v * barsPerYear);
  }
  return r;
}

/** Share of the last n values that are at or below the current one, 0…1. */
export function rank(x, n) {
  const r = out(x.length);
  let run = 0;
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== x[i]) { run = 0; continue; }
    run += 1;
    if (run < n) continue;
    let k = 0;
    for (let j = i - n + 1; j <= i; j++) if (x[j] <= x[i]) k += 1;
    r[i] = k / n;
  }
  return r;
}

/** Efficiency ratio: net move ÷ total path over n bars. Near 1 = clean trend, near 0 = going nowhere. */
export function efficiency(c, n) {
  const step = out(c.length);
  for (let i = 1; i < c.length; i++) step[i] = Math.abs(c[i] - c[i - 1]);
  const path = sma(step, n);
  const r = out(c.length);
  for (let i = n; i < c.length; i++) if (path[i] > 0) r[i] = Math.abs(c[i] - c[i - n]) / (path[i] * n);
  return r;
}
