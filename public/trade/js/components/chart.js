// TradingView Lightweight Charts wrappers: the main price chart (candles, volume, trade levels — no
// indicator clutter) and small area/histogram charts. Colours and font come from the active theme.
import { html, useEffect, useRef, useState } from '../../../js/lib/ui.js';
import { fetchCandles, syntheticCandles } from '../market.js';
import { onCandle, watchCandles, useT } from '../store.js';
import { MARKETS, RESOLUTIONS } from '../core/markets.js';
import { Icon } from '../kit.js';
import { chartColors, alpha } from '../theme.js';

export const LC = () => window.LightweightCharts;

export function baseOptions(L, c = chartColors()) {
  return {
    autoSize: true,
    layout: {
      background: { type: L.ColorType.Solid, color: 'rgba(0,0,0,0)' },
      textColor: c.text, fontFamily: c.font, fontSize: 11, attributionLogo: true,
    },
    grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
    crosshair: {
      mode: L.CrosshairMode.Normal,
      vertLine: { color: c.cross, labelBackgroundColor: c.crossLabel },
      horzLine: { color: c.cross, labelBackgroundColor: c.crossLabel },
    },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 6 },
  };
}

/**
 * Keeps several charts in step: scrolling/zooming one moves the others, and the crosshair is mirrored.
 * add(chart, series, valueAt) registers a chart; it returns an unsubscribe function.
 */
export function createSync() {
  const members = new Set();
  let busy = false;
  let last = null;
  return {
    add(chart, series, valueAt) {
      const me = { chart, series, valueAt };
      members.add(me);
      const ts = chart.timeScale();
      const onRange = (range) => {
        if (busy || !range) return;
        last = range;
        busy = true;
        for (const o of members) if (o !== me) { try { o.chart.timeScale().setVisibleLogicalRange(range); } catch { /* disposed */ } }
        busy = false;
      };
      const onCross = (p) => {
        if (busy) return;
        busy = true;
        for (const o of members) {
          if (o === me) continue;
          try {
            if (!p || p.time == null) o.chart.clearCrosshairPosition();
            else {
              const v = o.valueAt ? o.valueAt(p.time) : null;
              if (v != null && Number.isFinite(v)) o.chart.setCrosshairPosition(v, p.time, o.series);
              else o.chart.clearCrosshairPosition();
            }
          } catch { /* older API / disposed */ }
        }
        busy = false;
      };
      ts.subscribeVisibleLogicalRangeChange(onRange);
      chart.subscribeCrosshairMove(onCross);
      return () => {
        members.delete(me);
        try { ts.unsubscribeVisibleLogicalRangeChange(onRange); chart.unsubscribeCrosshairMove(onCross); } catch { /* disposed */ }
      };
    },
    /** Align a freshly loaded chart with the others. */
    align(chart) { if (last) { try { chart.timeScale().setVisibleLogicalRange(last); } catch { /* */ } } },
    reset() { last = null; },
  };
}

export function PriceChart({ asset, resolution, levels = [], onData, sync }) {
  const box = useRef(null);
  const ref = useRef({});
  const { themeKey } = useT();
  const [candles, setCandles] = useState([]);
  const [legend, setLegend] = useState(null);
  const [source, setSource] = useState('live');
  const m = MARKETS[asset];

  // Load history whenever the market or timeframe changes
  useEffect(() => {
    let alive = true;
    setCandles([]);
    if (sync) sync.reset();
    fetchCandles(m.symbol, resolution, 500)
      .then((c) => { if (alive) { setCandles(c.length ? c : syntheticCandles(asset, resolution)); setSource(c.length ? 'live' : 'synthetic'); } })
      .catch(() => { if (alive) { setCandles(syntheticCandles(asset, resolution)); setSource('synthetic'); } });
    watchCandles(m.symbol, resolution);
    return () => { alive = false; };
  }, [asset, resolution]);

  // Live candle updates
  useEffect(() => onCandle((u) => {
    if (u.symbol !== m.symbol) return;
    setCandles((list) => {
      if (!list.length) return list;
      const last = list[list.length - 1];
      if (u.candle && u.resolution === resolution) {
        if (u.candle.time === last.time) return [...list.slice(0, -1), u.candle];
        if (u.candle.time > last.time) return [...list, u.candle].slice(-600);
        return list;
      }
      if (u.price) {
        const p = u.price;
        return [...list.slice(0, -1), { ...last, close: p, high: Math.max(last.high, p), low: Math.min(last.low, p) }];
      }
      return list;
    });
  }), [asset, resolution]);

  // (Re)build the chart for the market and theme
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const chart = L.createChart(box.current, baseOptions(L, c));
    const candleS = chart.addSeries(L.CandlestickSeries, {
      upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false,
      priceFormat: { type: 'price', precision: m.dp, minMove: m.tick },
    });
    candleS.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: 0.2 } });
    const volS = chart.addSeries(L.HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    chart.subscribeCrosshairMove((p) => {
      const d = p && p.seriesData ? p.seriesData.get(candleS) : null;
      setLegend(d && d.open != null ? d : null);
    });
    const byTime = new Map();
    const unsync = sync ? sync.add(chart, candleS, (t) => byTime.get(t)) : null;
    ref.current = { chart, candleS, volS, lines: [], fitted: false, c, byTime };
    return () => { if (unsync) unsync(); chart.remove(); ref.current = {}; };
  }, [asset, themeKey]);

  // Push data
  useEffect(() => {
    const r = ref.current;
    if (!r.chart || !candles.length) return;
    r.candleS.setData(candles);
    r.volS.setData(candles.map((k) => ({ time: k.time, value: k.volume, color: alpha(k.close >= k.open ? r.c.up : r.c.down, 0.3) })));
    r.byTime.clear();
    for (const k of candles) r.byTime.set(k.time, k.close);
    if (!r.fitted) { r.chart.timeScale().scrollToRealTime(); r.fitted = true; }
    if (onData) onData(candles);
  }, [candles, themeKey]);

  // Trade levels (entry / stop / targets / liquidation / hedge strike)
  useEffect(() => {
    const r = ref.current;
    if (!r.candleS) return;
    for (const l of r.lines || []) try { r.candleS.removePriceLine(l); } catch { /* */ }
    r.lines = levels.filter((l) => l.price > 0).map((l) => r.candleS.createPriceLine({ price: l.price, color: l.color, lineWidth: l.width || 1, lineStyle: l.style ?? 2, axisLabelVisible: true, title: l.title }));
  }, [levels, themeKey, asset, candles.length > 0]);

  const last = candles[candles.length - 1];
  const lg = legend || last;
  const chg = lg ? (lg.close / lg.open - 1) * 100 : 0;
  return html`<div class="chart-box">
    ${lg && html`<div class="chart-legend"><span>${m.symbol} · ${resolution}</span><span>O <b>${lg.open.toFixed(m.dp)}</b></span><span>H <b>${lg.high.toFixed(m.dp)}</b></span><span>L <b>${lg.low.toFixed(m.dp)}</b></span><span>C <b>${lg.close.toFixed(m.dp)}</b></span><span class=${chg >= 0 ? 'up' : 'down'}>${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>${source === 'synthetic' ? html`<span class="badge amber"><${Icon} name="cloud_off" />Simulated</span>` : ''}</div>`}
    <div ref=${box} style="position:absolute;inset:0"></div>
  </div>`;
}

/** Simple area (equity) or histogram (daily P&L) chart. points: [{ time: 'YYYY-MM-DD' | unix, value, color? }] */
export function MiniChart({ points, kind = 'area', height = 220 }) {
  const box = useRef(null);
  const { themeKey } = useT();
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const chart = L.createChart(box.current, { ...baseOptions(L, c), height, autoSize: true, timeScale: { borderVisible: false, timeVisible: false } });
    const s = kind === 'area'
      ? chart.addSeries(L.AreaSeries, { lineColor: c.accent, topColor: alpha(c.accent, 0.28), bottomColor: alpha(c.accent, 0), lineWidth: 2, priceLineVisible: false })
      : chart.addSeries(L.HistogramSeries, { priceLineVisible: false });
    s.setData(kind === 'area' ? points : points.map((p) => ({ ...p, color: p.value >= 0 ? alpha(c.up, 0.8) : alpha(c.down, 0.8) })));
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [JSON.stringify(points), kind, themeKey]);
  return html`<div ref=${box} style=${`height:${height}px;position:relative`}></div>`;
}

export const RES_OPTIONS = RESOLUTIONS.map((r) => ({ value: r.id, label: r.id }));
