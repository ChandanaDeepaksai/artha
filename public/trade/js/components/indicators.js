// Indicator cards under the main chart. Each card shows the live reading; clicking a card opens that
// indicator in its own chart below — kept separate from the price chart but time-synced with it.
import { html, useEffect, useMemo, useRef, useState } from '../../../js/lib/ui.js';
import { useT } from '../store.js';
import { Icon } from '../kit.js';
import { ema, bollinger, vwap, supertrend, rsi, macd, stochRsi, adx, atr, obv, sma, detectPatterns, swingLevels } from '../core/indicators.js';
import { MARKETS, fmtPrice } from '../core/markets.js';
import { chartColors, alpha } from '../theme.js';
import { LC, baseOptions } from './chart.js';

const KEY = 'artha.trade.cards.v1';
const DEFAULT_OPEN = ['rsi', 'macd'];

const fin = (v) => v != null && Number.isFinite(v);
const lastOf = (arr, back = 0) => {
  let seen = 0;
  for (let i = (arr || []).length - 1; i >= 0; i--) {
    if (fin(arr[i])) { if (seen === back) return arr[i]; seen += 1; }
  }
  return null;
};
const tail = (arr, n = 60) => (arr || []).filter(fin).slice(-n);
/**
 * One point per candle — whitespace ({ time } only) where the indicator has no value yet (warm-up bars). Every
 * indicator chart then has exactly the price chart's bars, so the logical-range sync lines them up in time; dropping
 * the warm-up bars shifted RSI by 14 bars and MACD by 25, and dragged the price chart off its newest candles.
 */
export const seriesPoints = (vals, candles, extra) => candles.map((k, i) => (fin(vals[i]) ? { time: k.time, value: vals[i], ...(extra ? extra(vals[i], i) : null) } : { time: k.time }));
const pts = (vals, candles) => seriesPoints(vals, candles);
const pf = (m, extra = 0) => ({ type: 'price', precision: Math.min(8, m.dp + extra), minMove: Math.pow(10, -Math.min(8, m.dp + extra)) });
const OSC = { type: 'price', precision: 1, minMove: 0.1 };
const LINE = { lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: true };
const fmtSmall = (v, dp = 2) => (fin(v) ? (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : v.toFixed(Math.abs(v) < 1 ? Math.max(dp, 4) : dp)) : '—');
const signed = (v, dp = 2) => (fin(v) ? `${v >= 0 ? '+' : ''}${fmtSmall(v, dp)}` : '—');

export function computeAll(candles) {
  const closes = candles.map((c) => c.close);
  const vols = candles.map((c) => c.volume);
  const at = atr(candles, 14);
  return {
    closes, vols,
    ema20: ema(closes, 20), ema50: ema(closes, 50), ema200: ema(closes, 200),
    bb: bollinger(closes, 20, 2), vwap: vwap(candles), st: supertrend(candles, 10, 3),
    rsi: rsi(closes, 14), macd: macd(closes), stoch: stochRsi(closes), dmi: adx(candles, 14),
    atr: at, atrAvg: sma(at, 50), obv: obv(candles), volAvg: sma(vols, 20),
    patterns: detectPatterns(candles), levels: swingLevels(candles, 3, 3, 8),
  };
}

const addLine = (chart, L, color, extra = {}) => chart.addSeries(L.LineSeries, { ...LINE, color, ...extra });
const addCandles = (chart, L, c, m) => chart.addSeries(L.CandlestickSeries, {
  upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false,
  priceFormat: pf(m), lastValueVisible: true, priceLineVisible: false,
});
const guides = (series, c, levels) => levels.map(([price, color, style = 2]) => series.createPriceLine({ price, color: color || c.line, lineWidth: 1, lineStyle: style, axisLabelVisible: false }));

/**
 * Each definition: card(x) → { value, note, tone }, spark(x) → numbers, build(chart, L, c, m) → { primary, update(x) },
 * legend(x, c) → [{ label, color, value }], explain.
 */
export const DEFS = [
  {
    id: 'trend', name: 'Moving averages', params: 'EMA 20 · 50 · 200',
    explain: 'Price above rising averages = uptrend. The 200 EMA is the long-term line in the sand.',
    card(x) {
      const p = lastOf(x.comp.closes); const e20 = lastOf(x.comp.ema20); const e50 = lastOf(x.comp.ema50); const e200 = lastOf(x.comp.ema200);
      const bull = fin(e20) && fin(e50) && p > e20 && e20 > e50;
      const bear = fin(e20) && fin(e50) && p < e20 && e20 < e50;
      return { value: bull ? 'Bullish stack' : bear ? 'Bearish stack' : 'Mixed', tone: bull ? 'up' : bear ? 'down' : '', note: fin(e200) ? `${p > e200 ? 'Above' : 'Below'} EMA200 ${x.P(e200)}` : `EMA20 ${x.P(e20)}` };
    },
    spark: (x) => tail(x.comp.closes),
    legend: (x, c) => [{ label: 'Price', color: c.fg, value: x.P(lastOf(x.comp.closes)) }, { label: 'EMA 20', color: c.accent, value: x.P(lastOf(x.comp.ema20)) }, { label: 'EMA 50', color: c.violet, value: x.P(lastOf(x.comp.ema50)) }, { label: 'EMA 200', color: c.warn, value: x.P(lastOf(x.comp.ema200)) }],
    build(chart, L, c, m) {
      const price = addLine(chart, L, c.fg, { lineWidth: 1.5, priceFormat: pf(m) });
      const s = [addLine(chart, L, c.accent, { priceFormat: pf(m), lastValueVisible: false }), addLine(chart, L, c.violet, { priceFormat: pf(m), lastValueVisible: false }), addLine(chart, L, c.warn, { priceFormat: pf(m), lastValueVisible: false })];
      return { primary: price, update(x) { price.setData(pts(x.comp.closes, x.candles)); s[0].setData(pts(x.comp.ema20, x.candles)); s[1].setData(pts(x.comp.ema50, x.candles)); s[2].setData(pts(x.comp.ema200, x.candles)); }, value: (x) => x.comp.closes };
    },
  },
  {
    id: 'bb', name: 'Bollinger Bands', params: '20 · 2σ',
    explain: '%B shows where price sits inside the bands (0 = lower, 1 = upper). Narrow bands often come before big moves.',
    card(x) {
      const p = lastOf(x.comp.closes); const u = lastOf(x.comp.bb.upper); const l = lastOf(x.comp.bb.lower); const w = lastOf(x.comp.bb.width);
      if (!fin(u) || !fin(l) || u === l) return { value: '—', note: 'Not enough data', tone: '' };
      const b = (p - l) / (u - l);
      const state = b > 1 ? 'Above upper band' : b < 0 ? 'Below lower band' : b > 0.8 ? 'Near upper band' : b < 0.2 ? 'Near lower band' : 'Inside the bands';
      return { value: `%B ${b.toFixed(2)}`, note: `${state} · width ${(w * 100).toFixed(2)}%`, tone: b > 1 || b < 0 ? 'warn' : '' };
    },
    spark: (x) => tail(x.comp.closes.map((p, i) => { const u = x.comp.bb.upper[i]; const l = x.comp.bb.lower[i]; return fin(u) && fin(l) && u !== l ? (p - l) / (u - l) : null; })),
    legend: (x, c) => [{ label: 'Upper', color: c.violet, value: x.P(lastOf(x.comp.bb.upper)) }, { label: 'Middle', color: c.muted, value: x.P(lastOf(x.comp.bb.mid)) }, { label: 'Lower', color: c.violet, value: x.P(lastOf(x.comp.bb.lower)) }],
    build(chart, L, c, m) {
      const k = addCandles(chart, L, c, m);
      const u = addLine(chart, L, alpha(c.violet, 0.9) || c.violet, { lineWidth: 1.4, priceFormat: pf(m), lastValueVisible: false });
      const mid = addLine(chart, L, c.muted, { lineWidth: 1, lineStyle: 2, priceFormat: pf(m), lastValueVisible: false });
      const lo = addLine(chart, L, c.violet, { lineWidth: 1.4, priceFormat: pf(m), lastValueVisible: false });
      return { primary: k, update(x) { k.setData(x.candles); u.setData(pts(x.comp.bb.upper, x.candles)); mid.setData(pts(x.comp.bb.mid, x.candles)); lo.setData(pts(x.comp.bb.lower, x.candles)); }, value: (x) => x.comp.closes };
    },
  },
  {
    id: 'vwap', name: 'VWAP', params: 'session (UTC)',
    explain: 'Volume-weighted average price of the day. Above VWAP buyers are in control; below, sellers.',
    card(x) {
      const p = lastOf(x.comp.closes); const v = lastOf(x.comp.vwap);
      if (!fin(v)) return { value: '—', note: 'Needs volume data', tone: '' };
      const pct = (p / v - 1) * 100;
      return { value: `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`, note: `${pct >= 0 ? 'Above' : 'Below'} VWAP ${x.P(v)}`, tone: pct >= 0 ? 'up' : 'down' };
    },
    spark: (x) => tail(x.comp.closes.map((p, i) => (fin(x.comp.vwap[i]) ? p - x.comp.vwap[i] : null))),
    legend: (x, c) => [{ label: 'Price', color: c.fg, value: x.P(lastOf(x.comp.closes)) }, { label: 'VWAP', color: c.warn, value: x.P(lastOf(x.comp.vwap)) }],
    build(chart, L, c, m) {
      const price = addLine(chart, L, c.fg, { lineWidth: 1.5, priceFormat: pf(m) });
      const v = addLine(chart, L, c.warn, { priceFormat: pf(m) });
      return { primary: price, update(x) { price.setData(pts(x.comp.closes, x.candles)); v.setData(pts(x.comp.vwap, x.candles)); }, value: (x) => x.comp.closes };
    },
  },
  {
    id: 'st', name: 'Supertrend', params: '10 · 3',
    explain: 'ATR-based trailing line. It flips when price closes through it — a common trailing-stop guide.',
    card(x) {
      const d = lastOf(x.comp.st.dir); const v = lastOf(x.comp.st.value);
      if (!fin(d)) return { value: '—', note: 'Not enough data', tone: '' };
      return { value: d === 1 ? 'Uptrend' : 'Downtrend', note: `Flip level ${x.P(v)}`, tone: d === 1 ? 'up' : 'down' };
    },
    spark: (x) => tail(x.comp.closes),
    legend: (x, c) => [{ label: 'Supertrend', color: lastOf(x.comp.st.dir) === 1 ? c.up : c.down, value: x.P(lastOf(x.comp.st.value)) }],
    build(chart, L, c, m) {
      const k = addCandles(chart, L, c, m);
      const s = addLine(chart, L, c.up, { lineWidth: 2, priceFormat: pf(m) });
      return { primary: k, update(x) { k.setData(x.candles); s.setData(seriesPoints(x.comp.st.value, x.candles, (v, i) => ({ color: x.comp.st.dir[i] === 1 ? c.up : c.down }))); }, value: (x) => x.comp.closes };
    },
  },
  {
    id: 'rsi', name: 'RSI', params: '14',
    explain: 'Momentum from 0 to 100. Above 70 is stretched (overbought), below 30 is washed out (oversold).',
    card(x) {
      const r = lastOf(x.comp.rsi); const p = lastOf(x.comp.rsi, 1);
      if (!fin(r)) return { value: '—', note: 'Not enough data', tone: '' };
      const state = r >= 70 ? 'Overbought' : r <= 30 ? 'Oversold' : r > 50 ? 'Bullish momentum' : 'Bearish momentum';
      return { value: r.toFixed(1), note: `${state}${fin(p) ? ` · ${r >= p ? 'rising' : 'falling'}` : ''}`, tone: r >= 70 ? 'warn' : r <= 30 ? 'warn' : r > 50 ? 'up' : 'down' };
    },
    spark: (x) => tail(x.comp.rsi),
    legend: (x, c) => [{ label: 'RSI 14', color: c.accent, value: fmtSmall(lastOf(x.comp.rsi), 1) }],
    build(chart, L, c) {
      const s = addLine(chart, L, c.accent, { priceFormat: OSC });
      guides(s, c, [[70, alpha(c.down, 0.6)], [50, c.line, 3], [30, alpha(c.up, 0.6)]]);
      return { primary: s, update(x) { s.setData(pts(x.comp.rsi, x.candles)); }, value: (x) => x.comp.rsi };
    },
  },
  {
    id: 'macd', name: 'MACD', params: '12 · 26 · 9',
    explain: 'Trend momentum. Histogram above zero and growing = strengthening upside; a signal-line cross often marks a turn.',
    card(x) {
      const h = lastOf(x.comp.macd.hist); const hp = lastOf(x.comp.macd.hist, 1);
      if (!fin(h)) return { value: '—', note: 'Not enough data', tone: '' };
      let cross = '';
      for (let k = 0; k < 3; k++) { const a = lastOf(x.comp.macd.hist, k); const b = lastOf(x.comp.macd.hist, k + 1); if (fin(a) && fin(b) && Math.sign(a) !== Math.sign(b)) { cross = a > 0 ? 'Bullish cross' : 'Bearish cross'; break; } }
      return { value: signed(h, x.m.dp > 2 ? 4 : 2), note: cross || `${h >= 0 ? 'Bullish' : 'Bearish'} · ${fin(hp) && Math.abs(h) >= Math.abs(hp) ? 'strengthening' : 'fading'}`, tone: h >= 0 ? 'up' : 'down' };
    },
    spark: (x) => tail(x.comp.macd.hist),
    legend: (x, c) => [{ label: 'MACD', color: c.accent, value: fmtSmall(lastOf(x.comp.macd.macd)) }, { label: 'Signal', color: c.warn, value: fmtSmall(lastOf(x.comp.macd.signal)) }, { label: 'Histogram', color: c.muted, value: fmtSmall(lastOf(x.comp.macd.hist)) }],
    build(chart, L, c, m) {
      const fmt = pf(m, 1);
      const h = chart.addSeries(L.HistogramSeries, { priceLineVisible: false, lastValueVisible: false, priceFormat: fmt });
      const a = addLine(chart, L, c.accent, { lineWidth: 1.6, priceFormat: fmt });
      const s = addLine(chart, L, c.warn, { lineWidth: 1.4, priceFormat: fmt, lastValueVisible: false });
      return {
        primary: a,
        update(x) {
          h.setData(seriesPoints(x.comp.macd.hist, x.candles, (v) => ({ color: alpha(v >= 0 ? c.up : c.down, 0.6) })));
          a.setData(pts(x.comp.macd.macd, x.candles));
          s.setData(pts(x.comp.macd.signal, x.candles));
        },
        value: (x) => x.comp.macd.macd,
      };
    },
  },
  {
    id: 'stoch', name: 'Stochastic RSI', params: '14 · 14 · 3 · 3',
    explain: 'A faster momentum gauge. %K crossing %D below 20 or above 80 flags short-term turns.',
    card(x) {
      const k = lastOf(x.comp.stoch.k); const d = lastOf(x.comp.stoch.d); const kp = lastOf(x.comp.stoch.k, 1); const dp = lastOf(x.comp.stoch.d, 1);
      if (!fin(k) || !fin(d)) return { value: '—', note: 'Not enough data', tone: '' };
      const cross = fin(kp) && fin(dp) && Math.sign(k - d) !== Math.sign(kp - dp) ? (k > d ? 'Bullish cross' : 'Bearish cross') : '';
      const zone = k >= 80 ? 'Overbought' : k <= 20 ? 'Oversold' : 'Mid-range';
      return { value: `${k.toFixed(0)} / ${d.toFixed(0)}`, note: cross ? `${cross} · ${zone}` : zone, tone: cross ? (k > d ? 'up' : 'down') : k >= 80 || k <= 20 ? 'warn' : '' };
    },
    spark: (x) => tail(x.comp.stoch.k),
    legend: (x, c) => [{ label: '%K', color: c.accent, value: fmtSmall(lastOf(x.comp.stoch.k), 1) }, { label: '%D', color: c.warn, value: fmtSmall(lastOf(x.comp.stoch.d), 1) }],
    build(chart, L, c) {
      const k = addLine(chart, L, c.accent, { lineWidth: 1.6, priceFormat: OSC });
      const d = addLine(chart, L, c.warn, { lineWidth: 1.4, priceFormat: OSC, lastValueVisible: false });
      guides(k, c, [[80, alpha(c.down, 0.6)], [20, alpha(c.up, 0.6)]]);
      return { primary: k, update(x) { k.setData(pts(x.comp.stoch.k, x.candles)); d.setData(pts(x.comp.stoch.d, x.candles)); }, value: (x) => x.comp.stoch.k };
    },
  },
  {
    id: 'adx', name: 'ADX · DMI', params: '14',
    explain: 'ADX measures trend strength (above 25 = trending, below 20 = ranging). +DI vs −DI tells the direction.',
    card(x) {
      const a = lastOf(x.comp.dmi.adx); const p = lastOf(x.comp.dmi.pdi); const n = lastOf(x.comp.dmi.mdi);
      if (!fin(a)) return { value: '—', note: 'Not enough data', tone: '' };
      const dir = fin(p) && fin(n) ? (p > n ? 'up' : 'down') : '';
      return { value: a.toFixed(1), note: a >= 25 ? `Strong ${dir === 'up' ? 'uptrend' : 'downtrend'}` : a < 20 ? 'No clear trend (range)' : `Trend building ${dir === 'up' ? '↑' : '↓'}`, tone: a >= 25 ? dir : '' };
    },
    spark: (x) => tail(x.comp.dmi.adx),
    legend: (x, c) => [{ label: 'ADX', color: c.fg, value: fmtSmall(lastOf(x.comp.dmi.adx), 1) }, { label: '+DI', color: c.up, value: fmtSmall(lastOf(x.comp.dmi.pdi), 1) }, { label: '−DI', color: c.down, value: fmtSmall(lastOf(x.comp.dmi.mdi), 1) }],
    build(chart, L, c) {
      const a = addLine(chart, L, c.fg, { lineWidth: 2, priceFormat: OSC });
      const p = addLine(chart, L, c.up, { lineWidth: 1.3, priceFormat: OSC, lastValueVisible: false });
      const n = addLine(chart, L, c.down, { lineWidth: 1.3, priceFormat: OSC, lastValueVisible: false });
      guides(a, c, [[25, c.line, 3]]);
      return { primary: a, update(x) { a.setData(pts(x.comp.dmi.adx, x.candles)); p.setData(pts(x.comp.dmi.pdi, x.candles)); n.setData(pts(x.comp.dmi.mdi, x.candles)); }, value: (x) => x.comp.dmi.adx };
    },
  },
  {
    id: 'atr', name: 'ATR · volatility', params: '14',
    explain: 'Average true range: how far price typically moves per candle. Use it to size stops (e.g. 1.5× ATR).',
    card(x) {
      const a = lastOf(x.comp.atr); const avg = lastOf(x.comp.atrAvg); const p = lastOf(x.comp.closes);
      if (!fin(a)) return { value: '—', note: 'Not enough data', tone: '' };
      const ratio = fin(avg) && avg > 0 ? a / avg : 1;
      return { value: x.P(a), note: `${((a / p) * 100).toFixed(2)}% of price · ${ratio > 1.3 ? 'volatility rising' : ratio < 0.8 ? 'quiet market' : 'normal'}`, tone: ratio > 1.3 ? 'warn' : '' };
    },
    spark: (x) => tail(x.comp.atr),
    legend: (x, c) => [{ label: 'ATR 14', color: c.info, value: x.P(lastOf(x.comp.atr)) }, { label: '50-bar avg', color: c.muted, value: x.P(lastOf(x.comp.atrAvg)) }],
    build(chart, L, c, m) {
      const a = chart.addSeries(L.AreaSeries, { lineColor: c.info, topColor: alpha(c.info, 0.25), bottomColor: alpha(c.info, 0), lineWidth: 2, priceLineVisible: false, priceFormat: pf(m, 1) });
      const avg = addLine(chart, L, c.muted, { lineWidth: 1, lineStyle: 2, priceFormat: pf(m, 1), lastValueVisible: false });
      return { primary: a, update(x) { a.setData(pts(x.comp.atr, x.candles)); avg.setData(pts(x.comp.atrAvg, x.candles)); }, value: (x) => x.comp.atr };
    },
  },
  {
    id: 'vol', name: 'Volume · OBV', params: '20-bar average',
    explain: 'Big moves on high volume are more trustworthy. On-balance volume rising with price confirms buying.',
    card(x) {
      const v = lastOf(x.comp.vols); const avg = lastOf(x.comp.volAvg);
      if (!fin(v) || !fin(avg) || avg <= 0) return { value: '—', note: 'No volume data', tone: '' };
      const r = v / avg;
      const o = lastOf(x.comp.obv); const o10 = lastOf(x.comp.obv, 10);
      return { value: `${r.toFixed(1)}× avg`, note: `${r >= 2 ? 'Volume spike' : r < 0.6 ? 'Thin volume' : 'Normal volume'} · OBV ${fin(o) && fin(o10) ? (o >= o10 ? 'rising' : 'falling') : '—'}`, tone: r >= 2 ? 'warn' : '' };
    },
    spark: (x) => tail(x.comp.obv),
    legend: (x, c) => [{ label: 'Volume', color: c.muted, value: fmtSmall(lastOf(x.comp.vols), 0) }, { label: 'OBV', color: c.accent, value: fmtSmall(lastOf(x.comp.obv), 0) }],
    build(chart, L, c) {
      const v = chart.addSeries(L.HistogramSeries, { priceScaleId: 'vol', priceLineVisible: false, lastValueVisible: false, priceFormat: { type: 'volume' } });
      chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.55, bottom: 0 } });
      const o = addLine(chart, L, c.accent, { lineWidth: 1.8, priceFormat: { type: 'volume' } });
      return {
        primary: o,
        update(x) {
          v.setData(x.candles.map((k) => ({ time: k.time, value: k.volume, color: alpha(k.close >= k.open ? c.up : c.down, 0.45) })));
          o.setData(pts(x.comp.obv, x.candles));
        },
        value: (x) => x.comp.obv,
      };
    },
  },
  {
    id: 'patterns', name: 'Wicks & patterns', params: 'candlestick signals',
    explain: 'Pin bars, engulfings, stars and long wicks mark rejection or exhaustion — strongest at key levels.',
    card(x) {
      const recent = x.comp.patterns.filter((p) => p.index >= x.candles.length - 50 && p.bias !== 'neutral');
      const bull = recent.filter((p) => p.bias === 'bullish').length;
      const bear = recent.filter((p) => p.bias === 'bearish').length;
      const lastP = recent[recent.length - 1];
      return { value: lastP ? lastP.label : 'None lately', note: `${bull} bullish · ${bear} bearish (50 bars)`, tone: lastP ? (lastP.bias === 'bullish' ? 'up' : 'down') : '' };
    },
    spark: (x) => tail(x.comp.closes),
    legend: () => [],
    build(chart, L, c, m) {
      const k = addCandles(chart, L, c, m);
      const L2 = LC();
      const markers = L2.createSeriesMarkers ? L2.createSeriesMarkers(k, []) : null;
      return {
        primary: k,
        update(x) {
          k.setData(x.candles);
          if (!markers) return;
          const best = new Map();
          for (const p of x.comp.patterns) {
            if (p.index < x.candles.length - 150 || p.bias === 'neutral' || p.strength < 0.55) continue;
            const b = best.get(p.index);
            if (!b || p.strength > b.strength) best.set(p.index, p);
          }
          markers.setMarkers([...best.values()].sort((a, b) => a.time - b.time).map((p) => ({
            time: p.time, position: p.bias === 'bullish' ? 'belowBar' : 'aboveBar', color: p.bias === 'bullish' ? c.up : c.down,
            shape: p.bias === 'bullish' ? 'arrowUp' : 'arrowDown', text: p.strength >= 0.75 ? p.label : '',
          })));
        },
        value: (x) => x.comp.closes,
      };
    },
    extra(x) {
      const recent = x.comp.patterns.filter((p) => p.bias !== 'neutral').slice(-10).reverse();
      if (!recent.length) return null;
      return html`<div class="pat-list">${recent.map((p) => html`<span class=${`badge ${p.bias === 'bullish' ? 'up' : 'down'}`} title=${new Date(p.time * 1000).toLocaleString()}>${p.label} · ${Math.round(p.strength * 100)}%</span>`)}</div>`;
    },
  },
  {
    id: 'levels', name: 'Support & resistance', params: 'swing levels',
    explain: 'Prices where the market turned before. Breaks with volume tend to run; rejections offer tight-stop entries.',
    card(x) {
      const p = lastOf(x.comp.closes);
      const sup = x.comp.levels.filter((l) => l.price < p).sort((a, b) => b.price - a.price)[0];
      const res = x.comp.levels.filter((l) => l.price > p).sort((a, b) => a.price - b.price)[0];
      if (!sup && !res) return { value: '—', note: 'No clear levels', tone: '' };
      const near = !sup ? res : !res ? sup : (res.price - p < p - sup.price ? res : sup);
      return { value: `${near === res ? 'R' : 'S'} ${x.P(near.price)}`, note: `${(Math.abs(near.price / p - 1) * 100).toFixed(2)}% away · ${near.touches} touches`, tone: near === res ? 'down' : 'up' };
    },
    spark: (x) => tail(x.comp.closes),
    legend: (x, c) => [{ label: 'Resistance', color: c.down, value: '' }, { label: 'Support', color: c.up, value: '' }],
    build(chart, L, c, m) {
      const k = addCandles(chart, L, c, m);
      let lines = [];
      return {
        primary: k,
        update(x) {
          k.setData(x.candles);
          for (const l of lines) try { k.removePriceLine(l); } catch { /* */ }
          const p = lastOf(x.comp.closes);
          lines = x.comp.levels.map((l) => k.createPriceLine({ price: l.price, color: l.price > p ? c.down : c.up, lineWidth: Math.min(3, 1 + Math.floor(l.touches / 2)), lineStyle: 2, axisLabelVisible: true, title: `${l.price > p ? 'R' : 'S'} ×${l.touches}` }));
        },
        value: (x) => x.comp.closes,
      };
    },
  },
];

function Spark({ values, tone }) {
  const vals = values.filter(fin);
  if (vals.length < 2) return html`<svg class="spark" viewBox="0 0 160 26"></svg>`;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const W = 160;
  const H = 26;
  const d = vals.map((v, i) => `${i ? 'L' : 'M'}${((i / (vals.length - 1)) * W).toFixed(1)},${(H - 2 - ((v - lo) / span) * (H - 5)).toFixed(1)}`).join('');
  const color = tone === 'up' ? 'var(--up)' : tone === 'down' ? 'var(--down)' : tone === 'warn' ? 'var(--warn)' : 'var(--accent)';
  return html`<svg class="spark" viewBox=${`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
    <path class="a" d=${`${d}L${W},${H}L0,${H}Z`} style=${`fill:color-mix(in srgb, ${color} 14%, transparent)`} />
    <path class="l" d=${d} style=${`stroke:${color}`} />
  </svg>`;
}

function IndicatorChart({ def, x, sync, onClose }) {
  const box = useRef(null);
  const ref = useRef({});
  const { themeKey } = useT();
  const c = chartColors();
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const cc = chartColors();
    const chart = L.createChart(box.current, baseOptions(L, cc));
    const built = def.build(chart, L, cc, x.m);
    const byTime = new Map();
    const unsync = sync ? sync.add(chart, built.primary, (t) => byTime.get(t)) : null;
    ref.current = { chart, built, byTime, aligned: false };
    return () => { if (unsync) unsync(); chart.remove(); ref.current = {}; };
  }, [def.id, themeKey, x.m.symbol]);
  useEffect(() => {
    const r = ref.current;
    if (!r.chart || !x.candles.length) return;
    r.built.update(x);
    const vals = r.built.value(x);
    r.byTime.clear();
    x.candles.forEach((k, i) => { if (fin(vals[i])) r.byTime.set(k.time, vals[i]); });
    if (!r.aligned) { r.aligned = true; if (sync) sync.align(r.chart); else r.chart.timeScale().scrollToRealTime(); }
  }, [x, themeKey]);
  const legend = def.legend(x, c);
  return html`<div class="ind-chart">
    <div class="ind-chart-head">
      <b>${def.name}</b><span class="xs muted">${def.params}</span>
      <div class="ind-legend">${legend.map((l) => html`<span key=${l.label}><i style=${`background:${l.color}`}></i>${l.label}${l.value ? html` <b>${l.value}</b>` : ''}</span>`)}</div>
      <span class="grow"></span>
      <button class="icon-btn" title="Close chart" aria-label=${`Close ${def.name} chart`} onClick=${onClose}><${Icon} name="close" /></button>
    </div>
    <div class="ind-chart-body" ref=${box}></div>
    ${def.extra ? def.extra(x) : ''}
    <div class="ind-explain">${def.explain}</div>
  </div>`;
}

export function IndicatorDeck({ candles, asset, resolution, sync }) {
  const m = MARKETS[asset];
  const [open, setOpen] = useState(() => { try { return JSON.parse(localStorage.getItem(KEY)) || DEFAULT_OPEN; } catch { return DEFAULT_OPEN; } });
  const comp = useMemo(() => (candles && candles.length >= 30 ? computeAll(candles) : null), [candles]);
  const x = useMemo(() => (comp ? { candles, comp, m, P: (v) => fmtPrice(asset, v) } : null), [comp, asset]);
  const toggle = (id) => setOpen((o) => {
    const next = o.includes(id) ? o.filter((k) => k !== id) : [...o, id];
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* */ }
    return next;
  });
  return html`<div class="ind-deck">
    <div class="ind-deck-head">
      <h4><${Icon} name="insights" />Indicators <span class="xs muted" style="font-weight:600">${m.symbol} · ${resolution} · tap a card to open its chart</span></h4>
      ${open.length > 0 && html`<button class="btn btn-ghost btn-xs" onClick=${() => { setOpen([]); try { localStorage.setItem(KEY, '[]'); } catch { /* */ } }}><${Icon} name="close_fullscreen" />Close all</button>`}
    </div>
    <div class="ind-grid">${DEFS.map((d) => {
      const card = x ? d.card(x) : { value: '…', note: 'Loading candles', tone: '' };
      const on = open.includes(d.id);
      return html`<button class=${`ind-card ${on ? 'on' : ''}`} key=${d.id} onClick=${() => toggle(d.id)} aria-pressed=${on} title=${d.explain}>
        <span class="ic-top"><span class="ic-name">${d.name}</span><${Icon} name=${on ? 'expand_less' : 'expand_more'} class="ic-open" /></span>
        <span class="ic-row"><span class=${`ic-val ${card.tone === 'up' ? 'up' : card.tone === 'down' ? 'down' : card.tone === 'warn' ? 'amber' : ''}`}>${card.value}</span></span>
        <span class="ic-note">${card.note}</span>
        ${x ? html`<${Spark} values=${d.spark(x)} tone=${card.tone} />` : html`<svg class="spark"></svg>`}
      </button>`;
    })}</div>
    ${x && open.length > 0 && html`<div class="ind-charts">${DEFS.filter((d) => open.includes(d.id)).map((d) => html`<${IndicatorChart} key=${`${d.id}-${asset}`} def=${d} x=${x} sync=${sync} onClose=${() => toggle(d.id)} />`)}</div>`}
  </div>`;
}
