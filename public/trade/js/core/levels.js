// Key price levels for the Terminal (pure; browser + Node): yesterday's high / low / close, today's, this week's
// and this month's opens, this week's range, classic floor pivots and a volume profile (point of control and the
// 70% value area). Days, weeks and months are UTC like Delta Exchange's daily candles; weeks start Monday 00:00 UTC.
// Candle times may be unix seconds or milliseconds.

export const DAY = 86400;

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const toSec = (t) => (Math.abs(t) > 1e11 ? Math.floor(t / 1000) : t);
const valid = (c) => c && isNum(c.time) && isNum(c.open) && isNum(c.high) && isNum(c.low) && isNum(c.close) && c.high >= c.low;

/** 00:00 UTC of the day containing `t` (unix seconds). */
export const dayStart = (t) => Math.floor(toSec(t) / DAY) * DAY;

/** Monday 00:00 UTC of the week containing `t` (unix seconds). 1970-01-01 was a Thursday. */
export function weekStart(t) {
  const d = Math.floor(toSec(t) / DAY);
  return (d - ((((d + 3) % 7) + 7) % 7)) * DAY;
}

/** The 1st of the month 00:00 UTC containing `t` (unix seconds). */
export function monthStart(t) {
  const dt = new Date(toSec(t) * 1000);
  return Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1) / 1000;
}

/**
 * Classic floor pivots from one completed day: P = (H+L+C)/3, R1 = 2P−L, S1 = 2P−H, R2 = P+(H−L), S2 = P−(H−L),
 * R3 = H+2(P−L), S3 = L−2(H−P). Null for missing or inverted inputs.
 */
export function floorPivots({ high, low, close } = {}) {
  if (!isNum(high) || !isNum(low) || !isNum(close) || high < low) return null;
  const p = (high + low + close) / 3;
  const range = high - low;
  return { p, r1: 2 * p - low, r2: p + range, r3: high + 2 * (p - low), s1: 2 * p - high, s2: p - range, s3: low - 2 * (high - p) };
}

/**
 * Reference levels from daily candles (any order). `now` (ms or s, default the clock) decides which day is "today";
 * the previous day is the last candle that opened before today 00:00 UTC. An optional live `price` stretches this
 * week's high/low when it has already traded beyond them. Missing pieces are null; null when there are no candles.
 */
export function keyLevels(daily, { now = Date.now(), price = null } = {}) {
  const list = (Array.isArray(daily) ? daily : []).filter(valid).map((c) => ({ ...c, time: toSec(c.time) })).sort((a, b) => a.time - b.time);
  if (!list.length) return null;
  const nowS = toSec(now);
  const today0 = dayStart(nowS);
  const end = today0 + DAY;
  let prev = null;
  let today = null;
  for (const c of list) {
    if (c.time < today0) prev = c;
    else if (c.time < end && !today) today = c;
  }
  const ws = weekStart(nowS);
  const ms = monthStart(nowS);
  const week = list.filter((c) => c.time >= ws && c.time < end);
  const month = list.filter((c) => c.time >= ms && c.time < end);
  const live = isNum(price) && price > 0 ? price : null;
  let weekHigh = week.length ? Math.max(...week.map((c) => c.high)) : null;
  let weekLow = week.length ? Math.min(...week.map((c) => c.low)) : null;
  if (live != null && weekHigh != null) {
    weekHigh = Math.max(weekHigh, live);
    weekLow = Math.min(weekLow, live);
  }
  return {
    day: today0,
    weekStart: ws,
    monthStart: ms,
    prevDay: prev ? { time: prev.time, open: prev.open, high: prev.high, low: prev.low, close: prev.close } : null,
    pdh: prev ? prev.high : null,
    pdl: prev ? prev.low : null,
    pdc: prev ? prev.close : null,
    todayOpen: today ? today.open : null,
    weekOpen: week.length ? week[0].open : null,
    weekHigh,
    weekLow,
    monthOpen: month.length ? month[0].open : null,
    pivots: prev ? floorPivots(prev) : null,
  };
}

/**
 * Volume profile: `bins` equal price bins between the lowest low and the highest high; each candle's volume is
 * spread evenly across its high–low range (a candle with no range puts it all in one bin). The point of control
 * (POC) is the busiest bin (the lowest on a tie); the value area grows from it, one bin at a time towards the
 * busier neighbour (up on a tie), until it holds `valueArea` (70%) of the volume. Prices: poc = bin middle,
 * vah / val = top / bottom edge of the value area. Null without usable candles; poc null when no volume traded.
 */
export function volumeProfile(candles, { bins = 24, valueArea = 0.7 } = {}) {
  const list = (Array.isArray(candles) ? candles : []).filter((c) => c && isNum(c.high) && isNum(c.low) && c.high >= c.low && isNum(c.volume) && c.volume >= 0);
  if (!list.length) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of list) { lo = Math.min(lo, c.low); hi = Math.max(hi, c.high); }
  const n = hi > lo ? Math.max(1, Math.floor(bins) || 1) : 1;
  const step = hi > lo ? (hi - lo) / n : 0;
  const edge = (i) => (i >= n ? hi : lo + i * step);
  const at = (p) => (step ? Math.min(n - 1, Math.max(0, Math.floor((p - lo) / step))) : 0);
  const vols = new Array(n).fill(0);
  let total = 0;
  for (const c of list) {
    const v = c.volume;
    if (!(v > 0)) continue;
    total += v;
    if (!step || c.high === c.low) { vols[at(c.high)] += v; continue; }
    const span = c.high - c.low;
    for (let i = at(c.low), last = at(c.high); i <= last; i++) {
      const overlap = Math.min(c.high, edge(i + 1)) - Math.max(c.low, edge(i));
      if (overlap > 0) vols[i] += (v * overlap) / span;
    }
  }
  const out = {
    lo, hi, step, total,
    bins: vols.map((vol, i) => ({ lo: edge(i), hi: edge(i + 1), mid: step ? lo + (i + 0.5) * step : lo, vol })),
    pocIndex: null, poc: null, vaLow: null, vaHigh: null, val: null, vah: null, vaVolume: 0,
  };
  if (!(total > 0)) return out;
  let pi = 0;
  for (let i = 1; i < n; i++) if (vols[i] > vols[pi]) pi = i;
  const target = total * Math.min(1, Math.max(0, Number(valueArea) || 0));
  let a = pi;
  let b = pi;
  let acc = vols[pi];
  while (acc < target - total * 1e-9 && (a > 0 || b < n - 1)) {
    const up = b < n - 1 ? vols[b + 1] : -1;
    const down = a > 0 ? vols[a - 1] : -1;
    if (up >= down) { b += 1; acc += up; } else { a -= 1; acc += down; }
  }
  return { ...out, pocIndex: pi, poc: out.bins[pi].mid, vaLow: a, vaHigh: b, val: edge(a), vah: edge(b + 1), vaVolume: acc };
}

/** Short label and a plain-English description for every level. */
export const LEVEL_INFO = {
  pdh: ['PDH', 'Yesterday\u2019s high'],
  pdl: ['PDL', 'Yesterday\u2019s low'],
  pdc: ['PDC', 'Yesterday\u2019s close'],
  todayOpen: ['D open', 'Today\u2019s open (00:00 UTC)'],
  weekOpen: ['W open', 'This week\u2019s open (Monday 00:00 UTC)'],
  weekHigh: ['W high', 'This week\u2019s high so far'],
  weekLow: ['W low', 'This week\u2019s low so far'],
  monthOpen: ['M open', 'This month\u2019s open'],
  r3: ['R3', 'Third resistance pivot \u2014 rarely reached on a normal day'],
  r2: ['R2', 'Second resistance pivot'],
  r1: ['R1', 'First resistance pivot \u2014 where rallies often stall'],
  p: ['P', 'Pivot \u2014 the balance point of yesterday\u2019s range, (high + low + close) \u00f7 3'],
  s1: ['S1', 'First support pivot \u2014 where dips often find buyers'],
  s2: ['S2', 'Second support pivot'],
  s3: ['S3', 'Third support pivot \u2014 rarely reached on a normal day'],
  poc: ['POC', 'Point of control \u2014 the price that traded the most volume on screen'],
  vah: ['VAH', 'Value area high \u2014 top of the zone holding 70% of the volume on screen'],
  val: ['VAL', 'Value area low \u2014 bottom of that zone'],
};

/** Which group a level belongs to (drives its colour in the list and on the chart). */
export const LEVEL_GROUP = {
  pdh: 'day', pdl: 'day', pdc: 'day',
  todayOpen: 'open', weekOpen: 'open', monthOpen: 'open', weekHigh: 'week', weekLow: 'week',
  r3: 'pivot', r2: 'pivot', r1: 'pivot', p: 'pivot', s1: 'pivot', s2: 'pivot', s3: 'pivot',
  poc: 'volume', vah: 'volume', val: 'volume',
};

/**
 * One list of levels, highest price first, with `dist` = % from `price` (positive = above). Levels within `eps`
 * of each other are merged into one row ("W open · D open"). `above` / `below` are the nearest levels on each
 * side of the price (null without a price or when none).
 */
export function levelList(kl, vp, price, { eps = 0 } = {}) {
  const raw = [];
  const add = (key, v) => { if (isNum(v) && v > 0) raw.push({ key, price: v }); };
  if (kl) {
    for (const k of ['pdh', 'pdl', 'pdc', 'todayOpen', 'weekOpen', 'weekHigh', 'weekLow', 'monthOpen']) add(k, kl[k]);
    if (kl.pivots) for (const k of ['r3', 'r2', 'r1', 'p', 's1', 's2', 's3']) add(k, kl.pivots[k]);
  }
  if (vp && vp.poc != null) { add('poc', vp.poc); add('vah', vp.vah); add('val', vp.val); }
  raw.sort((a, b) => b.price - a.price);
  const list = [];
  for (const l of raw) {
    const last = list[list.length - 1];
    if (last && Math.abs(last.price - l.price) <= eps) { last.keys.push(l.key); continue; }
    list.push({ key: l.key, keys: [l.key], price: l.price });
  }
  const px = isNum(price) && price > 0 ? price : null;
  for (const l of list) {
    l.label = l.keys.map((k) => LEVEL_INFO[k][0]).join(' \u00b7 ');
    l.name = l.keys.map((k) => LEVEL_INFO[k][1]).join(' \u00b7 ');
    l.group = LEVEL_GROUP[l.key];
    l.dist = px ? (l.price / px - 1) * 100 : null;
  }
  let above = null;
  let below = null;
  if (px) {
    for (const l of list) {
      if (l.price > px) above = l;
      else if (l.price < px && !below) below = l;
    }
  }
  return { list, above, below };
}

/** The levels drawn on the chart when "Show on chart" is on. */
export const CHART_KEYS = ['pdh', 'pdl', 'p', 'r1', 's1', 'poc', 'vah', 'val', 'weekOpen'];

/** The chart-worthy subset of a levelList: [{ key, group, title, price }] — merged rows keep only chart labels. */
export function chartLevels(list) {
  const out = [];
  for (const l of Array.isArray(list) ? list : []) {
    const keys = (l.keys || [l.key]).filter((k) => CHART_KEYS.includes(k));
    if (!keys.length) continue;
    out.push({ key: keys[0], group: LEVEL_GROUP[keys[0]], title: keys.map((k) => LEVEL_INFO[k][0]).join(' \u00b7 '), price: l.price });
  }
  return out;
}
