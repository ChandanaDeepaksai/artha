// Artha Trade — strategy backtester: indicator strategies on OHLC candles with fees, slippage, ATR stops/targets,
// risk-based sizing and a parameter sweep.
//
// Pure ES module (no DOM, no network) — runs in the browser and in Node.
//
// Execution model (deliberately conservative)
//   • Signals are evaluated on a bar's CLOSE; the order fills at the NEXT bar's OPEN — never on data not yet seen.
//   • Stops and targets are checked inside each bar against its high / low. If one bar touches both, the STOP is
//     assumed to have filled first. A stop that price gapped through fills at the bar's open; targets fill at the
//     target price.
//   • Every fill (entry and exit, stops and targets included) pays the taker fee on its notional and `slippageBps`
//     against you. Funding payments are not modelled.
//   • One position at a time. An opposite signal can close it (exitOnOpposite) and, when both directions are allowed,
//     reverse into the new side at the same open. A position still open on the last bar is closed at its close.
//   • Size = riskPct of current equity ÷ stop distance (stop = slAtr × ATR at the signal bar); without a stop a fixed
//     notional is used. Notional is capped at equity × leverage; an optional lot size rounds the quantity down.
import { ema, rsi, macd, bollinger, atr, supertrend, donchian } from './indicators.js';

// ------------------------------------------------------------------------------------------------ helpers

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const bools = (n) => new Array(n).fill(false);
const closesOf = (c) => c.map((x) => x.close);
const crossUp = (a, b, i) => i > 0 && isNum(a[i]) && isNum(b[i]) && isNum(a[i - 1]) && isNum(b[i - 1]) && a[i - 1] <= b[i - 1] && a[i] > b[i];
const crossDown = (a, b, i) => i > 0 && isNum(a[i]) && isNum(b[i]) && isNum(a[i - 1]) && isNum(b[i - 1]) && a[i - 1] >= b[i - 1] && a[i] < b[i];
const shift1 = (arr) => [null, ...arr.slice(0, -1)];
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** Bars in a year for a 24/7 market. */
export const barsPerYear = (secs) => (isNum(secs) && secs > 0 ? (365 * 86400) / secs : 365);

/** Typical bar length in seconds (median of the first gaps). */
export function inferBarSeconds(candles) {
  const d = [];
  for (let i = 1; i < Math.min(candles.length, 60); i++) {
    const g = candles[i].time - candles[i - 1].time;
    if (g > 0) d.push(g);
  }
  if (!d.length) return 86400;
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}

// ------------------------------------------------------------------------------------------------ strategies

/**
 * Strategy definitions. params: [{ key, label, type: 'int' | 'num' | 'choice' | 'bool', def, min, max, step, options }].
 * signals(candles, p) → { long[], short[], exitLong?[], exitShort?[], oppLong?[], oppShort?[], overlays? } where every
 * array is aligned with the candles and entry i means "signal on the close of bar i".
 * oppLong / oppShort are the events that count as an opposite signal for exitOnOpposite (default: the other side's
 * entries); they let a filtered strategy still exit on the raw opposite event.
 */
export const STRATEGIES = [
  {
    id: 'ema_cross', name: 'EMA cross', icon: 'show_chart',
    params: [
      { key: 'fast', label: 'Fast EMA', type: 'int', def: 20, min: 2, max: 200, step: 1 },
      { key: 'slow', label: 'Slow EMA', type: 'int', def: 50, min: 3, max: 400, step: 1 },
    ],
    valid: (p) => p.fast < p.slow,
    invalid: 'The fast EMA must be shorter than the slow EMA',
    warmup: (p) => p.slow * 3,
    label: (p) => `EMA ${p.fast}/${p.slow}`,
    describe: (p) => `Long when EMA ${p.fast} crosses above EMA ${p.slow}; short when it crosses below.`,
    sweep: [{ key: 'fast', label: 'Fast EMA', values: [5, 10, 15, 20, 30, 40] }, { key: 'slow', label: 'Slow EMA', values: [30, 50, 75, 100, 150, 200] }],
    signals(c, p) {
      const cl = closesOf(c);
      const f = ema(cl, p.fast);
      const s = ema(cl, p.slow);
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      for (let i = 1; i < n; i++) { long[i] = crossUp(f, s, i); short[i] = crossDown(f, s, i); }
      return { long, short, overlays: [{ label: `EMA ${p.fast}`, values: f, tone: 'accent' }, { label: `EMA ${p.slow}`, values: s, tone: 'warn' }] };
    },
  },
  {
    id: 'rsi_reversion', name: 'RSI mean reversion', icon: 'monitoring',
    params: [
      { key: 'period', label: 'RSI period', type: 'int', def: 14, min: 2, max: 100, step: 1 },
      { key: 'lower', label: 'Oversold below', type: 'num', def: 30, min: 1, max: 49, step: 1 },
      { key: 'upper', label: 'Overbought above', type: 'num', def: 70, min: 51, max: 99, step: 1 },
    ],
    valid: (p) => p.lower < p.upper,
    invalid: 'The oversold level must be below the overbought level',
    warmup: (p) => p.period * 6,
    label: (p) => `RSI ${p.period} · ${p.lower}/${p.upper}`,
    describe: (p) => `Long when RSI ${p.period} drops below ${p.lower}, short when it rises above ${p.upper}; exit when it gets back to ${(p.lower + p.upper) / 2}.`,
    sweep: [{ key: 'lower', label: 'Oversold', values: [15, 20, 25, 30, 35, 40] }, { key: 'upper', label: 'Overbought', values: [60, 65, 70, 75, 80, 85] }],
    signals(c, p) {
      const r = rsi(closesOf(c), p.period);
      const mid = (p.lower + p.upper) / 2;
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      const exitLong = bools(n);
      const exitShort = bools(n);
      for (let i = 1; i < n; i++) {
        if (!isNum(r[i])) continue;
        if (isNum(r[i - 1])) {
          long[i] = r[i - 1] >= p.lower && r[i] < p.lower;
          short[i] = r[i - 1] <= p.upper && r[i] > p.upper;
        }
        exitLong[i] = r[i] >= mid;
        exitShort[i] = r[i] <= mid;
      }
      return { long, short, exitLong, exitShort, overlays: [] };
    },
  },
  {
    id: 'supertrend', name: 'Supertrend flip', icon: 'ssid_chart',
    params: [
      { key: 'period', label: 'ATR period', type: 'int', def: 10, min: 2, max: 100, step: 1 },
      { key: 'mult', label: 'Multiplier', type: 'num', def: 3, min: 0.5, max: 10, step: 0.5 },
    ],
    warmup: (p) => p.period * 6,
    label: (p) => `Supertrend ${p.period} · ${p.mult}`,
    describe: (p) => `Long when Supertrend (${p.period}, ${p.mult}) flips up, short when it flips down.`,
    sweep: [{ key: 'period', label: 'ATR period', values: [7, 10, 14, 20, 30] }, { key: 'mult', label: 'Multiplier', values: [1.5, 2, 2.5, 3, 3.5, 4] }],
    signals(c, p) {
      const st = supertrend(c, p.period, p.mult);
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      for (let i = 1; i < n; i++) {
        long[i] = st.dir[i - 1] === -1 && st.dir[i] === 1;
        short[i] = st.dir[i - 1] === 1 && st.dir[i] === -1;
      }
      return { long, short, overlays: [{ label: 'Supertrend', values: st.value, dirs: st.dir, tone: 'up' }] };
    },
  },
  {
    id: 'bollinger', name: 'Bollinger bands', icon: 'stacked_line_chart',
    params: [
      { key: 'period', label: 'Period', type: 'int', def: 20, min: 2, max: 200, step: 1 },
      { key: 'mult', label: 'Width (σ)', type: 'num', def: 2, min: 0.5, max: 5, step: 0.25 },
      { key: 'mode', label: 'Style', type: 'choice', def: 'reversion', options: [['reversion', 'Mean reversion'], ['breakout', 'Breakout']] },
    ],
    warmup: (p) => p.period * 2,
    label: (p) => `BB ${p.period} · ${p.mult}σ ${p.mode === 'breakout' ? 'breakout' : 'reversion'}`,
    describe: (p) => (p.mode === 'breakout'
      ? `Long when price closes above the upper band (${p.period}, ${p.mult}σ), short below the lower band; exit back through the middle band.`
      : `Long when price closes below the lower band (${p.period}, ${p.mult}σ), short above the upper band; exit at the middle band.`),
    sweep: [{ key: 'period', label: 'Period', values: [10, 15, 20, 30, 40, 50] }, { key: 'mult', label: 'Width σ', values: [1.5, 2, 2.5, 3] }],
    signals(c, p) {
      const cl = closesOf(c);
      const bb = bollinger(cl, p.period, p.mult);
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      const exitLong = bools(n);
      const exitShort = bools(n);
      const brk = p.mode === 'breakout';
      for (let i = 1; i < n; i++) {
        const u = bb.upper[i]; const l = bb.lower[i]; const m = bb.mid[i];
        const pu = bb.upper[i - 1]; const pl = bb.lower[i - 1];
        if (!isNum(u) || !isNum(l) || !isNum(m)) continue;
        if (isNum(pu) && isNum(pl)) {
          if (brk) { long[i] = cl[i] > u && cl[i - 1] <= pu; short[i] = cl[i] < l && cl[i - 1] >= pl; }
          else { long[i] = cl[i] < l && cl[i - 1] >= pl; short[i] = cl[i] > u && cl[i - 1] <= pu; }
        }
        if (brk) { exitLong[i] = cl[i] < m; exitShort[i] = cl[i] > m; }
        else { exitLong[i] = cl[i] >= m; exitShort[i] = cl[i] <= m; }
      }
      return { long, short, exitLong, exitShort, overlays: [{ label: 'Upper', values: bb.upper, tone: 'violet' }, { label: 'Middle', values: bb.mid, tone: 'muted', dashed: true }, { label: 'Lower', values: bb.lower, tone: 'violet' }] };
    },
  },
  {
    id: 'macd', name: 'MACD cross', icon: 'bar_chart',
    params: [
      { key: 'fast', label: 'Fast', type: 'int', def: 12, min: 2, max: 100, step: 1 },
      { key: 'slow', label: 'Slow', type: 'int', def: 26, min: 3, max: 200, step: 1 },
      { key: 'signal', label: 'Signal', type: 'int', def: 9, min: 2, max: 50, step: 1 },
      { key: 'filter', label: 'Trade only with the EMA 200 trend', type: 'bool', def: true },
    ],
    valid: (p) => p.fast < p.slow,
    invalid: 'The fast period must be shorter than the slow period',
    warmup: (p) => Math.max(p.slow * 3 + p.signal, p.filter ? 400 : 0),
    label: (p) => `MACD ${p.fast}/${p.slow}/${p.signal}${p.filter ? ' + EMA200' : ''}`,
    describe: (p) => `Long when MACD (${p.fast}, ${p.slow}, ${p.signal}) crosses above its signal line, short on the cross below${p.filter ? ' — longs only above the 200 EMA, shorts only below it' : ''}.`,
    sweep: [{ key: 'fast', label: 'Fast', values: [6, 8, 12, 16, 20] }, { key: 'slow', label: 'Slow', values: [21, 26, 35, 50, 70] }],
    signals(c, p) {
      const cl = closesOf(c);
      const m = macd(cl, p.fast, p.slow, p.signal);
      const e200 = p.filter ? ema(cl, 200) : null;
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      const bull = bools(n);
      const bear = bools(n);
      for (let i = 1; i < n; i++) {
        const h = m.hist[i]; const hp = m.hist[i - 1];
        if (!isNum(h) || !isNum(hp)) continue;
        bull[i] = hp <= 0 && h > 0;
        bear[i] = hp >= 0 && h < 0;
        const okL = !p.filter || (isNum(e200[i]) && cl[i] > e200[i]);
        const okS = !p.filter || (isNum(e200[i]) && cl[i] < e200[i]);
        long[i] = bull[i] && okL;
        short[i] = bear[i] && okS;
      }
      return { long, short, oppLong: bear, oppShort: bull, overlays: p.filter ? [{ label: 'EMA 200', values: e200, tone: 'warn' }] : [] };
    },
  },
  {
    id: 'donchian', name: 'Donchian breakout', icon: 'straighten',
    params: [
      { key: 'entry', label: 'Breakout bars', type: 'int', def: 20, min: 2, max: 300, step: 1 },
      { key: 'exit', label: 'Exit bars', type: 'int', def: 10, min: 2, max: 300, step: 1 },
    ],
    warmup: (p) => Math.max(p.entry, p.exit) + 2,
    label: (p) => `Donchian ${p.entry}/${p.exit}`,
    describe: (p) => `Long when price closes above the previous ${p.entry}-bar high, short below the ${p.entry}-bar low; exit on a close through the opposite ${p.exit}-bar extreme.`,
    sweep: [{ key: 'entry', label: 'Breakout bars', values: [10, 20, 30, 40, 55] }, { key: 'exit', label: 'Exit bars', values: [5, 10, 15, 20, 30] }],
    signals(c, p) {
      const cl = closesOf(c);
      const de = donchian(c, p.entry);
      const dx = donchian(c, p.exit);
      const up = shift1(de.upper); const lo = shift1(de.lower);
      const xu = shift1(dx.upper); const xl = shift1(dx.lower);
      const n = c.length;
      const long = bools(n);
      const short = bools(n);
      const exitLong = bools(n);
      const exitShort = bools(n);
      for (let i = 1; i < n; i++) {
        long[i] = isNum(up[i]) && cl[i] > up[i];
        short[i] = isNum(lo[i]) && cl[i] < lo[i];
        exitLong[i] = isNum(xl[i]) && cl[i] < xl[i];
        exitShort[i] = isNum(xu[i]) && cl[i] > xu[i];
      }
      return { long, short, exitLong, exitShort, overlays: [{ label: `${p.entry}-bar high`, values: up, tone: 'up' }, { label: `${p.entry}-bar low`, values: lo, tone: 'down' }] };
    },
  },
];

/** Generic sweep axes over the exits (ATR multiples). */
export const EXIT_AXES = [
  { key: 'slAtr', scope: 'opts', label: 'Stop (ATR ×)', values: [1, 1.5, 2, 3, 4] },
  { key: 'tpAtr', scope: 'opts', label: 'Target (ATR ×)', values: [0, 2, 3, 4, 6] },
];

export const strategyById = (id) => STRATEGIES.find((s) => s.id === id) || null;

/** Coerce params to the definition's types and bounds (missing → defaults). */
export function normalizeParams(def, params = {}) {
  const out = {};
  for (const p of (def && def.params) || []) {
    let v = params ? params[p.key] : undefined;
    if (p.type === 'bool') v = v == null ? p.def : !!v;
    else if (p.type === 'choice') v = p.options.some(([k]) => k === v) ? v : p.def;
    else {
      v = Number(v);
      if (params == null || params[p.key] == null || params[p.key] === '' || !Number.isFinite(v)) v = p.def;
      v = Math.min(p.max, Math.max(p.min, v));
      if (p.type === 'int') v = Math.round(v);
    }
    out[p.key] = v;
  }
  return out;
}

export const defaultParams = (id) => normalizeParams(strategyById(id), {});

/** Bars of history the strategy needs before its signals are trustworthy (EMA convergence etc.). */
export function warmupBars(strategy, atrPeriod = 14) {
  const def = strategyById(strategy && strategy.id);
  if (!def) return atrPeriod * 3;
  const p = normalizeParams(def, strategy.params);
  return Math.ceil(Math.max(def.warmup ? def.warmup(p) : 0, atrPeriod * 3));
}

function resolve(strategy) {
  if (strategy && typeof strategy.signals === 'function') {
    return { def: { id: strategy.id || 'custom', name: strategy.name || 'Custom', params: [], label: () => strategy.name || 'Custom', signals: strategy.signals }, params: strategy.params || {} };
  }
  const def = strategyById(strategy && strategy.id);
  return def ? { def, params: normalizeParams(def, strategy.params) } : null;
}

// ------------------------------------------------------------------------------------------------ statistics

/** Largest peak-to-trough fall of a value series, as a fraction (0.25 = −25 %). */
export function maxDrawdown(values, start = null) {
  let peak = isNum(start) ? start : -Infinity;
  let dd = 0;
  for (const v of values || []) {
    if (!isNum(v)) continue;
    if (v > peak) peak = v;
    if (peak > 0) dd = Math.max(dd, (peak - v) / peak);
  }
  return dd;
}

/** Annualized Sharpe ratio (risk-free 0) from per-period returns: mean / sample stdev × √periodsPerYear. */
export function sharpeRatio(returns, periodsPerYear) {
  const r = (returns || []).filter(isNum);
  if (r.length < 2) return null;
  const m = sum(r) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  return sd > 1e-15 ? (m / sd) * Math.sqrt(periodsPerYear) : null;
}

/** Calendar-month (UTC) returns of an equity series [{ time, value }] that started at `initial`. */
export function monthlyReturns(equity, initial) {
  const out = [];
  let prevEnd = initial;
  let cur = null;
  for (const p of equity || []) {
    const d = new Date(p.time * 1000);
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    if (!cur || cur.key !== key) {
      if (cur) { cur.ret = prevEnd > 0 ? cur.end / prevEnd - 1 : 0; prevEnd = cur.end; out.push(cur); }
      cur = { key, year: d.getUTCFullYear(), month: d.getUTCMonth(), end: p.value };
    } else cur.end = p.value;
  }
  if (cur) { cur.ret = prevEnd > 0 ? cur.end / prevEnd - 1 : 0; out.push(cur); }
  return out;
}

/** Compound monthly returns into calendar years → [{ year, ret }]. */
export function yearlyReturns(monthly) {
  const by = new Map();
  for (const m of monthly || []) by.set(m.year, (by.get(m.year) ?? 1) * (1 + m.ret));
  return [...by.entries()].map(([year, g]) => ({ year, ret: g - 1 }));
}

// ------------------------------------------------------------------------------------------------ engine

export const BT_DEFAULTS = {
  direction: 'both', equity: 10000, riskPct: 1, leverage: 5, fixedNotional: null,
  feeRate: 0.0005, slippageBps: 5, slAtr: 2, tpAtr: 0, atrPeriod: 14, exitOnOpposite: true,
  lotSize: 0, from: null, barSeconds: null,
};

function normOpts(o) {
  const x = { ...BT_DEFAULTS, ...(o || {}) };
  const num = (v, d, lo = 0) => (v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= lo ? Number(v) : d);
  return {
    direction: ['long', 'short', 'both'].includes(x.direction) ? x.direction : 'both',
    equity: num(x.equity, 10000, 1e-9),
    riskPct: num(x.riskPct, 1),
    leverage: Math.max(0.01, num(x.leverage, 5)),
    fixedNotional: x.fixedNotional == null ? null : num(x.fixedNotional, null),
    feeRate: num(x.feeRate, 0.0005),
    slippageBps: num(x.slippageBps, 5),
    slAtr: num(x.slAtr, 0),
    tpAtr: num(x.tpAtr, 0),
    atrPeriod: Math.max(1, Math.round(num(x.atrPeriod, 14, 1))),
    exitOnOpposite: x.exitOnOpposite !== false,
    lotSize: num(x.lotSize, 0),
    from: x.from == null || x.from === '' || !Number.isFinite(Number(x.from)) ? null : Number(x.from),
    barSeconds: num(x.barSeconds, null, 1),
  };
}

/**
 * Run a strategy over candles (oldest → newest).
 * strategy: { id, params } from STRATEGIES, or a custom { signals(candles, params) → { long, short, … } }.
 * opts (all optional, see BT_DEFAULTS):
 *   direction 'long' | 'short' | 'both'; equity; riskPct (% of equity lost at the stop); leverage (notional cap);
 *   fixedNotional (USD per trade when there is no stop; default = starting equity); feeRate (taker, e.g. 0.0005);
 *   slippageBps; slAtr / tpAtr (ATR multiples, 0 = off); atrPeriod; exitOnOpposite; lotSize (quantity step);
 *   from (unix s — earlier bars only warm indicators up: no trades, not in equity / stats); barSeconds (Sharpe).
 * → { ok, strategy, start, trades, equity, drawdown, buyHold, overlays, stats, monthly, yearly, opts }
 *   trades: [{ side, entryTime, entryPrice, exitTime, exitPrice, reason: 'sl'|'tp'|'signal'|'opposite'|'end', qty, pnl,
 *              pnlPct (of equity at entry), R (pnl ÷ initial risk; null without a stop), bars, fees, movePct, stop, target }]
 */
export function runBacktest(candles, strategy, opts = {}) {
  const list = (candles || []).filter((c) => c && isNum(c.time) && isNum(c.open) && isNum(c.high) && isNum(c.low) && isNum(c.close));
  const n = list.length;
  if (n < 3) return { ok: false, error: 'Not enough candles to backtest' };
  const r = resolve(strategy);
  if (!r) return { ok: false, error: `Unknown strategy “${strategy && strategy.id}”` };
  const { def, params } = r;
  if (def.valid && !def.valid(params)) return { ok: false, error: def.invalid || 'Invalid parameters' };
  const o = normOpts(opts);
  let s = 0;
  if (o.from !== null) {
    s = list.findIndex((c) => c.time >= o.from);
    if (s < 0) return { ok: false, error: 'No candles after the start date' };
  }
  const sig = def.signals(list, params) || {};
  const L = sig.long || bools(n);
  const S = sig.short || bools(n);
  const XL = sig.exitLong || null;
  const XS = sig.exitShort || null;
  const OL = sig.oppLong || S; // what counts as "opposite" while long
  const OS = sig.oppShort || L;
  const A = atr(list, o.atrPeriod);
  const allowLong = o.direction !== 'short';
  const allowShort = o.direction !== 'long';
  const slip = o.slippageBps / 1e4;
  const barSecs = o.barSeconds || inferBarSeconds(list);

  let cash = o.equity;
  let pos = null;
  let pending = null;
  let skipped = 0;
  let exposed = 0;
  const trades = [];
  const equity = [];

  const enter = (side, c, i, si) => {
    if (!(cash > 0)) { skipped += 1; return; }
    const fill = c.open * (1 + side * slip);
    const a = A[si];
    const sl = o.slAtr > 0 && isNum(a) && a > 0 ? fill - side * o.slAtr * a : null;
    const tp = o.tpAtr > 0 && isNum(a) && a > 0 ? fill + side * o.tpAtr * a : null;
    let qty = sl !== null ? (cash * (o.riskPct / 100)) / Math.abs(fill - sl) : (o.fixedNotional ?? o.equity) / fill;
    const cap = (cash * o.leverage) / fill;
    let capped = false;
    if (qty > cap) { qty = cap; capped = true; }
    if (o.lotSize > 0) qty = Math.floor(qty / o.lotSize + 1e-9) * o.lotSize;
    if (!(qty > 0)) { skipped += 1; return; }
    const fee = qty * fill * o.feeRate;
    const before = cash;
    cash -= fee;
    pos = { side, qty, entryPrice: fill, entryTime: c.time, entryIndex: i, signalTime: list[si].time, sl, tp, risk: sl !== null ? qty * Math.abs(fill - sl) : null, fee, equityAtEntry: before, capped };
  };

  const exit = (raw, reason, i, held) => {
    const p = pos;
    const fill = raw * (1 - p.side * slip);
    const fee = p.qty * fill * o.feeRate;
    const gross = p.side * p.qty * (fill - p.entryPrice);
    cash += gross - fee;
    const pnl = gross - fee - p.fee;
    trades.push({
      side: p.side > 0 ? 'long' : 'short', entryTime: p.entryTime, entryPrice: p.entryPrice, exitTime: list[i].time, exitPrice: fill,
      reason, qty: p.qty, pnl, pnlPct: p.equityAtEntry > 0 ? pnl / p.equityAtEntry : null, R: p.risk ? pnl / p.risk : null, bars: held,
      fees: fee + p.fee, movePct: p.side * (fill / p.entryPrice - 1), stop: p.sl, target: p.tp, capped: p.capped,
      signalTime: p.signalTime, entryIndex: p.entryIndex, exitIndex: i,
    });
    pos = null;
  };

  for (let i = 0; i < n; i++) {
    const c = list[i];
    // 1. Orders decided on the previous close fill at this open.
    if (pending) {
      const pd = pending;
      pending = null;
      if (pd.exit && pos) exit(c.open, pd.exit, i, i - pos.entryIndex);
      if (pd.enter && !pos) enter(pd.enter, c, i, pd.si);
    }
    // 2. Stops and targets inside the bar — stop first when both are touched.
    if (pos) {
      if (i >= s) exposed += 1;
      const long = pos.side > 0;
      const hitSL = pos.sl !== null && (long ? c.low <= pos.sl : c.high >= pos.sl);
      const hitTP = pos.tp !== null && (long ? c.high >= pos.tp : c.low <= pos.tp);
      if (hitSL) exit(long ? Math.min(pos.sl, c.open) : Math.max(pos.sl, c.open), 'sl', i, i - pos.entryIndex + 1);
      else if (hitTP) exit(pos.tp, 'tp', i, i - pos.entryIndex + 1);
    }
    // 3. Signals on this close → orders for the next open.
    if (i < n - 1) {
      let ex = null;
      if (pos) {
        const long = pos.side > 0;
        if (long ? XL && XL[i] : XS && XS[i]) ex = 'signal';
        else if (o.exitOnOpposite && (long ? OL[i] : OS[i])) ex = 'opposite';
      }
      let en = 0;
      if (i + 1 >= s) {
        const wl = allowLong && !!L[i];
        const ws = allowShort && !!S[i];
        const side = wl && !ws ? 1 : ws && !wl ? -1 : 0;
        if (side && (!pos || (ex && pos.side !== side))) en = side;
      }
      if (ex || en) pending = { exit: ex, enter: en, si: i };
    }
    // 4. Mark to market on the close.
    if (i >= s) equity.push({ time: c.time, value: cash + (pos ? pos.side * pos.qty * (c.close - pos.entryPrice) : 0) });
  }
  if (pos) {
    exit(list[n - 1].close, 'end', n - 1, n - pos.entryIndex);
    equity[equity.length - 1] = { time: list[n - 1].time, value: cash };
  }

  // Series derived from the equity curve.
  const base = list[s].open;
  const drawdown = [];
  const buyHold = [];
  const rets = [];
  let peak = o.equity;
  let prev = o.equity;
  let maxDd = 0;
  for (let k = 0; k < equity.length; k++) {
    const v = equity[k].value;
    if (v > peak) peak = v;
    const dd = peak > 0 ? v / peak - 1 : 0;
    if (-dd > maxDd) maxDd = -dd;
    drawdown.push({ time: equity[k].time, value: dd });
    buyHold.push({ time: equity[k].time, value: (o.equity * list[s + k].close) / base });
    rets.push(prev > 0 ? v / prev - 1 : 0);
    prev = v;
  }

  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const grossProfit = sum(wins.map((t) => t.pnl));
  const grossLoss = -sum(losses.map((t) => t.pnl));
  const withR = trades.filter((t) => isNum(t.R));
  const final = equity.length ? equity[equity.length - 1].value : o.equity;
  const stats = {
    initial: o.equity,
    final,
    netPnl: final - o.equity,
    returnPct: final / o.equity - 1,
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    avgWin: wins.length ? grossProfit / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    expectancy: trades.length ? (grossProfit - grossLoss) / trades.length : 0,
    expectancyR: withR.length ? sum(withR.map((t) => t.R)) / withR.length : null,
    maxDrawdown: maxDd,
    sharpe: sharpeRatio(rets, barsPerYear(barSecs)),
    exposure: equity.length ? exposed / equity.length : 0,
    buyHold: list[n - 1].close / base - 1,
    fees: sum(trades.map((t) => t.fees)),
    best: trades.length ? Math.max(...trades.map((t) => t.pnl)) : 0,
    worst: trades.length ? Math.min(...trades.map((t) => t.pnl)) : 0,
    avgBars: trades.length ? sum(trades.map((t) => t.bars)) / trades.length : 0,
    longs: trades.filter((t) => t.side === 'long').length,
    shorts: trades.filter((t) => t.side === 'short').length,
    skipped,
    bars: equity.length,
    barSeconds: barSecs,
    start: list[s].time,
    end: list[n - 1].time,
  };
  const monthly = monthlyReturns(equity, o.equity);
  return {
    ok: true,
    strategy: { id: def.id, name: def.name, params, label: def.label ? def.label(params) : def.name },
    start: s, candles: list, trades, equity, drawdown, buyHold, overlays: sig.overlays || [], stats, monthly, yearly: yearlyReturns(monthly), opts: o,
  };
}

// ------------------------------------------------------------------------------------------------ sweep

/** Default 2-D sweep axes for a strategy id (its two main parameters). */
export function sweepAxes(id) {
  const def = strategyById(id);
  return def && def.sweep ? def.sweep.map((a) => ({ scope: 'params', ...a })) : EXIT_AXES;
}

/**
 * Run the backtest over a grid of two parameters (axis.scope 'params' = strategy param, 'opts' = backtest option),
 * yielding to the event loop every `chunk` runs so a page stays responsive.
 * → { a, b, cells: (cell | null)[][], best } — cell: { a, b, ret, sharpe, trades, maxDrawdown, profitFactor, winRate };
 *   null where the combination is invalid (e.g. fast ≥ slow).
 */
export async function sweep(candles, strategy, axisA, axisB, opts = {}, { onProgress, chunk = 3, yieldFn } = {}) {
  const A = (axisA && axisA.values) || [];
  const B = (axisB && axisB.values) || [];
  const cells = A.map(() => B.map(() => null));
  const total = A.length * B.length;
  const pause = yieldFn || (() => new Promise((res) => setTimeout(res, 0)));
  let done = 0;
  let best = null;
  for (let i = 0; i < A.length; i++) {
    for (let j = 0; j < B.length; j++) {
      const params = { ...((strategy && strategy.params) || {}) };
      const o = { ...opts };
      (axisA.scope === 'opts' ? o : params)[axisA.key] = A[i];
      (axisB.scope === 'opts' ? o : params)[axisB.key] = B[j];
      const r = runBacktest(candles, { ...strategy, params }, o);
      if (r.ok) {
        const st = r.stats;
        cells[i][j] = { a: A[i], b: B[j], ret: st.returnPct, sharpe: st.sharpe, trades: st.trades, maxDrawdown: st.maxDrawdown, profitFactor: st.profitFactor, winRate: st.winRate };
        if (!best || st.returnPct > best.ret) best = { ...cells[i][j], i, j };
      }
      done += 1;
      if (done % chunk === 0 || done === total) {
        if (onProgress) onProgress(done / total);
        if (done < total) await pause();
      }
    }
  }
  return { a: axisA, b: axisB, cells, best };
}
