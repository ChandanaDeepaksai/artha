// Price alerts: sudden moves and unusually big candles. Pure — shared by the browser and the worker.
export const DEFAULT_ALERTS = {
  enabled: true,
  move_pct: 1,            // alert when price moves this % …
  move_window_min: 5,     // … within this many minutes
  big_candle_atr: 2.5,    // a candle whose range is ≥ this × ATR(14) …
  big_candle_min_pct: 0.6, // … and ≥ this % of price
  timeframes: ['5m', '1h'],
  cooldown_min: 15,       // per asset / kind / direction
  browser: false,         // system notifications (asks permission)
  sound: true,
  telegram: true,         // worker → Telegram (needs TELEGRAM_BOT_TOKEN + chat id)
  news: true,             // high-impact news alerts
  levels: [],             // your price alerts: [{ id, asset, price, dir: 'above'|'below', note, ref, created_at, active, triggered_at }]
};
export const mergeAlerts = (a) => ({ ...DEFAULT_ALERTS, ...(a || {}), levels: Array.isArray(a && a.levels) ? a.levels : [] });
export const TF_SECONDS = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

/**
 * Largest move of the latest price versus the window's high/low.
 * samples: [{ t (ms), p }] oldest → newest. Returns null when below the threshold.
 */
export function priceMove(samples, { windowMin = 5, pct = 1, now = Date.now() } = {}) {
  const cut = now - windowMin * 60000;
  let lo = null;
  let hi = null;
  let last = null;
  for (const s of samples || []) {
    if (!s || s.t < cut || !(s.p > 0)) continue;
    if (!lo || s.p < lo.p) lo = s;
    if (!hi || s.p > hi.p) hi = s;
    last = s;
  }
  if (!last || !lo || !hi || last === lo && last === hi) return null;
  const up = last.p / lo.p - 1;
  const down = last.p / hi.p - 1;
  const best = Math.abs(down) > up ? { pct: down * 100, from: hi } : { pct: up * 100, from: lo };
  if (!(Math.abs(best.pct) >= pct)) return null;
  return {
    pct: Math.round(best.pct * 100) / 100, from: best.from.p, to: last.p, direction: best.pct > 0 ? 'up' : 'down',
    minutes: Math.max(1, Math.round((last.t - best.from.t) / 60000)),
  };
}

/**
 * Is the latest CLOSED candle unusually big? Range ≥ atrMult × ATR of the 14 candles before it and ≥ minPct of price.
 * candles: [{ time (s), open, high, low, close }] oldest → newest. Pass tfSec + nowSec to skip a still-forming candle.
 */
export function bigCandle(candles, { atrMult = 2.5, minPct = 0.6, tfSec = 0, nowSec = 0 } = {}) {
  const list = (candles || []).filter((c) => c && c.high > 0 && c.low > 0 && c.open > 0 && c.close > 0);
  let i = list.length - 1;
  if (i < 15) return null;
  if (tfSec && nowSec && list[i].time + tfSec > nowSec) i -= 1;
  const k = list[i];
  const prior = list.slice(Math.max(0, i - 14), i);
  if (prior.length < 10) return null;
  let sum = 0;
  prior.forEach((c, j) => {
    const pc = j ? prior[j - 1].close : c.open;
    sum += Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
  });
  const atrv = sum / prior.length;
  const range = k.high - k.low;
  const rangePct = (range / k.open) * 100;
  if (!(atrv > 0) || range < atrMult * atrv || rangePct < minPct) return null;
  const body = k.close - k.open;
  const upper = k.high - Math.max(k.open, k.close);
  const lower = Math.min(k.open, k.close) - k.low;
  const wick = upper > range * 0.55 ? 'upper' : lower > range * 0.55 ? 'lower' : null;
  return {
    time: k.time, direction: body >= 0 ? 'up' : 'down', open: k.open, close: k.close, high: k.high, low: k.low,
    rangePct: Math.round(rangePct * 100) / 100, bodyPct: Math.round((body / k.open) * 10000) / 100,
    atrMult: Math.round((range / atrv) * 10) / 10, wick,
  };
}

const fmt = (p) => (p >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 1 }) : p >= 1 ? p.toFixed(2) : p.toFixed(4));

export function moveMessage(asset, mv) {
  return `${asset} ${mv.pct > 0 ? '+' : '−'}${Math.abs(mv.pct).toFixed(2)}% in ${mv.minutes} min (${fmt(mv.from)} → ${fmt(mv.to)})`;
}

export function candleMessage(asset, tf, bc) {
  const wick = bc.wick === 'upper' ? ' · long upper wick (selling pressure)' : bc.wick === 'lower' ? ' · long lower wick (buyers stepped in)' : '';
  return `Big ${bc.direction === 'up' ? 'green' : 'red'} ${tf} candle on ${asset}: ${bc.bodyPct > 0 ? '+' : ''}${bc.bodyPct.toFixed(2)}% · range ${bc.rangePct.toFixed(2)}% (${bc.atrMult}× normal)${wick}`;
}

/** Returns allow(key, nowMs) → true at most once per `minutes` per key. */
export function createCooldown(minutes) {
  const last = new Map();
  return (key, now = Date.now()) => {
    const t = last.get(key);
    if (t != null && now - t < minutes * 60000) return false;
    last.set(key, now);
    return true;
  };
}

/** Drop samples older than `keepMin` minutes (mutates and returns the array). */
export function trimSamples(samples, now = Date.now(), keepMin = 70) {
  const cut = now - keepMin * 60000;
  let i = 0;
  while (i < samples.length && samples[i].t < cut) i += 1;
  if (i) samples.splice(0, i);
  return samples;
}

// ------------------------------------------------------------------ your own price alerts (one-shot levels)
export const MAX_LEVELS = 30;
const isActive = (l) => !!l && l.active !== false && !l.triggered_at;
export const activeLevels = (levels) => (levels || []).filter(isActive);

/** A new price alert. Its direction comes from where the price is now (`ref`): set above it → fires on the way up. */
export function newLevel({ asset, price, ref, note = '', now = Date.now(), id } = {}) {
  const p = Number(price);
  return {
    id: id || `l${Math.floor(now).toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    asset, price: p, dir: ref > 0 && p < ref ? 'below' : 'above', ref: ref > 0 ? ref : null,
    note: String(note || '').trim().slice(0, 80), created_at: new Date(now).toISOString(), active: true, triggered_at: null,
  };
}

/** Active alerts whose level the latest prices have reached → [{ level, price }]. */
export function levelHits(levels, prices) {
  const out = [];
  for (const l of levels || []) {
    if (!isActive(l) || !(l.price > 0)) continue;
    const p = prices ? Number(prices[l.asset]) : NaN;
    if (!(p > 0)) continue;
    if (l.dir === 'below' ? p <= l.price : p >= l.price) out.push({ level: l, price: p });
  }
  return out;
}

export function levelMessage(level, price) {
  return `${level.asset} ${level.dir === 'below' ? 'fell to' : 'rose to'} ${fmt(price)} — your alert at ${fmt(level.price)}${level.note ? ` · ${level.note}` : ''}`;
}

/** Alerts fire once: mark them as done. */
export function markTriggered(levels, ids, at = new Date().toISOString()) {
  const set = new Set(ids);
  return (levels || []).map((l) => (l && set.has(l.id) && isActive(l) ? { ...l, active: false, triggered_at: at } : l));
}

/** Every active alert plus the latest `keepFired` that already fired (newest first). */
export function pruneLevels(levels, keepFired = 10) {
  const list = (levels || []).filter(Boolean);
  const fired = list.filter((l) => !isActive(l)).sort((a, b) => String(b.triggered_at || '').localeCompare(String(a.triggered_at || ''))).slice(0, keepFired);
  return [...list.filter(isActive), ...fired];
}
