// Artha Trade — Quant lab: market history for several coins on one common grid.
//
// Everything the lab does (testing, searching, paper trials, live decisions) starts from finished 4-hour candles laid
// out on a common clock, so "what was known at that moment" is the same question for every coin. Pure, no network.

export const HOUR = 3600;
export const DAY = 86400;
/** Hours per bar, and between decisions. */
export const STEP = 4;
const BAR = STEP * HOUR;

const fin = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * candles: { BTC: [{ time, open, high, low, close, volume }], … } 4-hour, oldest first, `time` = the bar's open (unix s).
 * funding: { BTC: [{ time, rate }], … } — rate as a fraction per payment (0.0001 = 0.01 %), `time` = when it was paid.
 *          A number instead of a list means that flat rate every 8 hours.
 * Missing bars inside a coin's history are filled flat at the last close (no trade could have happened there).
 * Bars that haven't finished by `now` (unix s) are dropped, so a half-formed candle can never be used for a decision.
 */
export function buildPanel(candles, { funding = {}, now = null, from = null } = {}) {
  let t0 = Infinity;
  let t1 = -Infinity;
  const clean = {};
  for (const a of Object.keys(candles || {})) {
    const rows = (candles[a] || []).filter((c) => c && fin(c.time) && c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0 && c.time % BAR === 0
      && (now == null || c.time + BAR <= now) && (from == null || c.time >= from));
    if (!rows.length) continue;
    clean[a] = rows;
    for (const c of rows) { if (c.time < t0) t0 = c.time; if (c.time > t1) t1 = c.time; }
  }
  const assets = Object.keys(clean);
  if (!assets.length) return { t0: 0, n: 0, assets: [], by: {} };
  t0 = Math.floor(t0 / DAY) * DAY; // start on a UTC midnight so daily bars line up for every coin
  const n = Math.round((t1 - t0) / BAR) + 1;
  const by = {};
  for (const a of assets) {
    const o = new Float64Array(n).fill(NaN);
    const h = new Float64Array(n).fill(NaN);
    const l = new Float64Array(n).fill(NaN);
    const c = new Float64Array(n).fill(NaN);
    const v = new Float64Array(n);
    const f = new Float64Array(n);
    let first = n;
    for (const x of clean[a]) {
      const i = Math.round((x.time - t0) / BAR);
      o[i] = x.open;
      h[i] = Math.max(x.high, x.open, x.close);
      l[i] = Math.min(x.low, x.open, x.close);
      c[i] = x.close;
      v[i] = x.volume > 0 ? x.volume : 0;
      if (i < first) first = i;
    }
    let filled = 0;
    for (let i = first + 1; i < n; i++) if (c[i] !== c[i]) { o[i] = c[i - 1]; h[i] = c[i - 1]; l[i] = c[i - 1]; c[i] = c[i - 1]; filled += 1; }
    // A payment at time T is charged to whoever held the position during the bar that ends at T.
    const fund = funding ? funding[a] : null;
    if (fin(fund)) { for (let i = first; i < n; i++) if ((t0 + (i + 1) * BAR) % (8 * HOUR) === 0) f[i] = fund; } else {
      for (const p of fund || []) {
        const i = Math.ceil((p.time - t0) / BAR) - 1;
        if (i >= first && i < n && fin(p.rate)) f[i] += p.rate;
      }
    }
    by[a] = { o, h, l, c, v, f, first, filled };
  }
  return { t0, n, assets, by };
}

/** Both exchanges' usual funding: 0.01 % every 8 hours. Used where a payment isn't known (yet). */
export const USUAL_FUNDING = 0.0001;

/**
 * Delta's FUNDING:<symbol> candles hold the running 8-hour rate in percent. What is paid is its value when the payment
 * is due (00:00, 08:00 and 16:00 UTC). → [{ time, rate }]
 */
export const deltaFunding = (rows) => (rows || []).map((c) => ({ time: Number(c.time) + BAR, rate: Number(c.close) / 100 })).filter((f) => f.time % (8 * HOUR) === 0 && Number.isFinite(f.rate)).sort((a, b) => a.time - b.time);

/** Adds the usual rate for every payment after the last published one, up to the last candle. */
export function fillFunding(list, candles) {
  const out = list.filter((f) => Number.isFinite(f.rate)).sort((a, b) => a.time - b.time);
  const pay = 8 * HOUR;
  const end = candles.length ? candles[candles.length - 1].time + BAR : 0;
  const start = out.length ? out[out.length - 1].time + pay : candles.length ? candles[0].time : end + 1;
  for (let t = Math.ceil(start / pay) * pay; t <= end; t += pay) out.push({ time: t, rate: USUAL_FUNDING });
  return out;
}

/** Bars of `hours` length on UTC boundaries. Only complete bars are included. */
export function resample(panel, hours) {
  if (hours === STEP) return { t0: panel.t0, hours, n: panel.n, assets: panel.assets, by: panel.by };
  const w = hours / STEP;
  const m = Math.floor(panel.n / w);
  const by = {};
  for (const a of panel.assets) {
    const s = panel.by[a];
    const o = new Float64Array(m).fill(NaN);
    const h = new Float64Array(m).fill(NaN);
    const l = new Float64Array(m).fill(NaN);
    const c = new Float64Array(m).fill(NaN);
    const v = new Float64Array(m);
    const f = new Float64Array(m);
    let first = m;
    for (let k = 0; k < m; k++) {
      const i0 = k * w;
      if (i0 < s.first) continue; // the coin wasn't listed for the whole bar
      if (k < first) first = k;
      let hi = -Infinity;
      let lo = Infinity;
      for (let i = i0; i < i0 + w; i++) {
        if (s.h[i] > hi) hi = s.h[i];
        if (s.l[i] < lo) lo = s.l[i];
        v[k] += s.v[i];
        f[k] += s.f[i];
      }
      o[k] = s.o[i0];
      h[k] = hi;
      l[k] = lo;
      c[k] = s.c[i0 + w - 1];
    }
    by[a] = { o, h, l, c, v, f, first };
  }
  return { t0: panel.t0, hours, n: m, assets: panel.assets, by };
}

/**
 * A panel plus caches: bars per timeframe and computed indicators, shared by every strategy tested on it.
 * `feat(key, fn)` computes once and remembers.
 */
export function createLab(panel) {
  const bars = new Map();
  const cache = new Map();
  return {
    panel,
    assets: panel.assets,
    perDay: 24 / STEP,
    days: Math.ceil(panel.n / (24 / STEP)),
    day0: panel.t0 / DAY,
    /** When the last bar closed (unix s). */
    end: panel.t0 + panel.n * BAR,
    bars(hours) {
      if (!bars.has(hours)) bars.set(hours, resample(panel, hours));
      return bars.get(hours);
    },
    feat(key, fn) {
      let v = cache.get(key);
      if (v === undefined) { v = fn(); cache.set(key, v); }
      return v;
    },
    /** Forget everything computed so far (a research run does this between families to stay small). */
    clear() { cache.clear(); },
    size: () => cache.size,
  };
}

/** Day index of a unix time inside the lab's daily results. */
export const dayIndex = (lab, t) => Math.max(0, Math.min(lab.days, Math.round((t - lab.panel.t0) / DAY)));
