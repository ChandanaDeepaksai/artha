// Backtest: run an indicator strategy over Delta history — next-open fills, ATR stops and targets, taker fees,
// slippage and risk-based sizing — then read the equity curve, drawdown, trades, monthly returns and a parameter sweep.
import { html, useState, useEffect, useMemo, useRef } from '../../../js/lib/ui.js';
import { useT } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Field, Toggle, Coin, Empty, Pnl } from '../kit.js';
import { syntheticCandles } from '../market.js';
import { MARKETS, ASSETS, DELTA_ENV, normCandles, fmtPrice, fmtUsd, fmtPct } from '../core/markets.js';
import { DEFAULT_RISK } from '../core/risk.js';
import { STRATEGIES, strategyById, normalizeParams, runBacktest, sweep, sweepAxes, EXIT_AXES, warmupBars } from '../core/backtest.js';
import { chartColors, alpha } from '../theme.js';
import { LC, baseOptions, createSync } from '../components/chart.js';
import { fmtR } from '../components/tables.js';

const TF_SECS = { '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const HISTORY = {
  '15m': [[30, '30 days'], [60, '60 days'], [90, '90 days'], [180, '180 days']],
  '1h': [[90, '90 days'], [180, '180 days'], [365, '1 year'], [730, '2 years']],
  '4h': [[180, '180 days'], [365, '1 year'], [730, '2 years'], [1200, 'All history']],
  '1d': [[365, '1 year'], [730, '2 years'], [1200, 'All history']],
};
const DEFAULT_DAYS = { '15m': 60, '1h': 365, '4h': 730, '1d': 1200 };
const PAGE = 2000; // Delta serves at most 4,000 candles per request (newest first); 2,000 per page leaves headroom
const MAX_PAGES = 40;
const HISTORY_TTL = 10 * 60e3;
const KEY = 'artha.trade.backtest.v1';
const REASON = { sl: 'Stop', tp: 'Target', signal: 'Exit rule', opposite: 'Opposite signal', end: 'End of test' };
const REASON_SHORT = { sl: 'SL', tp: 'TP', signal: 'X', opposite: 'Rev', end: 'End' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const num = (v, d) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : d);
const tick = () => new Promise((r) => setTimeout(r, 0));

let LAST = null; // the latest result, kept for the session
const HCACHE = new Map(); // `${symbol}:${tf}:${bars}` → { at, candles }

// ------------------------------------------------------------------------------------------------ history

async function candlePage(symbol, resolution, start, end, timeoutMs = 12000) {
  const qs = new URLSearchParams({ resolution, symbol, start: String(start), end: String(end) }).toString();
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${DELTA_ENV.prod.rest}/v2/history/candles?${qs}`, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`Delta ${r.status}`);
    const j = await r.json();
    return normCandles(j.result);
  } finally {
    clearTimeout(t);
  }
}

/**
 * The most recent `bars` candles, paging backwards (Delta returns ≤ 4,000 per call, newest first). Stops early at the
 * market's listing date. onProgress(0…1). The array gets `partial = true` if a later page failed.
 */
export async function fetchHistory(symbol, resolution, bars, onProgress) {
  const secs = TF_SECS[resolution] || 3600;
  const byTime = new Map();
  let partial = false;
  let end = Math.floor(Date.now() / 1000);
  for (let page = 0; page < MAX_PAGES && byTime.size < bars; page++) {
    const want = Math.min(PAGE, bars - byTime.size + 1);
    let got;
    try {
      got = await candlePage(symbol, resolution, end - secs * want, end);
    } catch (e) {
      if (!byTime.size) throw e;
      partial = true; // keep what we have; the page notes when history starts later than asked
      break;
    }
    if (!got.length) break; // before the listing date
    let added = 0;
    for (const c of got) if (!byTime.has(c.time)) { byTime.set(c.time, c); added += 1; }
    if (!added || got[0].time >= end) break;
    end = got[0].time - 1;
    if (onProgress) onProgress(Math.min(1, byTime.size / bars));
  }
  const out = [...byTime.values()].sort((a, b) => a.time - b.time).slice(-bars);
  out.partial = partial;
  return out;
}

/** History per market × timeframe, reused for 10 minutes (a longer cached series serves shorter requests). */
async function historyCached(symbol, tf, bars, onProgress) {
  const key = `${symbol}:${tf}`;
  const hit = HCACHE.get(key);
  if (hit && Date.now() - hit.at < HISTORY_TTL && (hit.candles.length >= bars || hit.exhausted)) return hit.candles.slice(-bars);
  const candles = await fetchHistory(symbol, tf, bars, onProgress);
  if (candles.length && !candles.partial) HCACHE.set(key, { at: Date.now(), candles, exhausted: candles.length < bars });
  return candles;
}

// ------------------------------------------------------------------------------------------------ form

function defaults(risk) {
  return {
    asset: 'BTC', tf: '1h', days: 365, strategy: 'ema_cross',
    params: Object.fromEntries(STRATEGIES.map((d) => [d.id, normalizeParams(d, {})])),
    direction: 'both', slAtr: 2, tpAtr: 4, exitOnOpposite: true,
    equity: 10000, riskPct: num(risk.risk_pct, 1), leverage: num(risk.default_leverage, 5),
    feePct: Number((num(risk.taker_fee, 0.0005) * 100).toFixed(4)), slippageBps: num(risk.slippage_bps, 5),
  };
}
function loadForm(risk) {
  const d = defaults(risk);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (saved && typeof saved === 'object') {
      const { feePct, slippageBps, ...rest } = saved; // costs always start from the risk settings
      const f = { ...d, ...rest, params: { ...d.params, ...(rest.params || {}) } };
      if (!ASSETS.includes(f.asset)) f.asset = d.asset;
      if (!HISTORY[f.tf]) f.tf = d.tf;
      if (!HISTORY[f.tf].some(([v]) => v === Number(f.days))) f.days = DEFAULT_DAYS[f.tf];
      if (!strategyById(f.strategy)) f.strategy = d.strategy;
      return f;
    }
  } catch { /* private mode / bad JSON */ }
  return d;
}
function saveForm(f) {
  try { localStorage.setItem(KEY, JSON.stringify(f)); } catch { /* quota */ }
}

// ------------------------------------------------------------------------------------------------ formatting

const dayUtc = (t) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const stampUtc = (t, daily) => new Date(t * 1000).toLocaleString('en-GB', daily
  ? { day: '2-digit', month: 'short', year: '2-digit', timeZone: 'UTC' }
  : { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
const P = (v, dp = 1) => (isNum(v) ? fmtPct(v, dp) : '—');
const tone = (v) => (!isNum(v) ? '' : v > 0 ? 'up' : v < 0 ? 'down' : '');
function holdTime(bars, secs) {
  const h = (bars * secs) / 3600;
  if (!isNum(h) || h <= 0) return '—';
  return h < 48 ? `${h < 10 ? h.toFixed(1) : h.toFixed(0)} h` : `${(h / 24).toFixed(1)} days`;
}
const qtyFmt = (asset, q) => {
  const cv = MARKETS[asset].contractValue;
  const dp = Math.max(0, (String(cv).split('.')[1] || '').length);
  return `${q.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })} ${asset}`;
};

// ------------------------------------------------------------------------------------------------ charts

/** Shared lightweight-charts lifecycle: build(chart, L, c) → { primary, valueAt } on mount / theme change. */
function useLc(box, build, deps, sync) {
  const { themeKey } = useT();
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const base = baseOptions(L, c);
    const chart = L.createChart(box.current, { ...base, timeScale: { ...base.timeScale, minBarSpacing: 0.02, rightOffset: 3 } });
    const built = build(chart, L, c);
    const un = sync && built ? sync.add(chart, built.primary, built.valueAt) : null;
    chart.timeScale().fitContent();
    return () => { if (un) un(); chart.remove(); };
  }, [...deps, themeKey]);
}

function BtPriceChart({ res, asset, sync }) {
  const box = useRef(null);
  useLc(box, (chart, L, c) => {
    const m = MARKETS[asset];
    const pf = { type: 'price', precision: m.dp, minMove: m.tick };
    const bars = res.candles.slice(res.start);
    const k = chart.addSeries(L.CandlestickSeries, { upColor: c.up, downColor: c.down, wickUpColor: c.up, wickDownColor: c.down, borderVisible: false, priceFormat: pf, priceLineVisible: false });
    k.setData(bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    for (const ov of res.overlays || []) {
      const col = c[ov.tone] || c.accent;
      const s = chart.addSeries(L.LineSeries, { color: col, lineWidth: 1.5, lineStyle: ov.dashed ? 2 : 0, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, priceFormat: pf });
      const vals = ov.values.slice(res.start);
      s.setData(vals.map((v, i) => (isNum(v) ? { time: bars[i].time, value: v, ...(ov.dirs ? { color: ov.dirs[res.start + i] === 1 ? c.up : c.down } : {}) } : null)).filter(Boolean));
    }
    if (L.createSeriesMarkers) {
      const n = res.trades.length;
      const few = n <= 40;
      const size = few ? 1 : n <= 150 ? 0.7 : 0.5;
      const mk = [];
      for (const t of res.trades) {
        const long = t.side === 'long';
        mk.push({ time: t.entryTime, position: long ? 'belowBar' : 'aboveBar', color: long ? c.up : c.down, shape: long ? 'arrowUp' : 'arrowDown', size, text: few ? (long ? 'Long' : 'Short') : '' });
        mk.push({ time: t.exitTime, position: long ? 'aboveBar' : 'belowBar', color: t.pnl >= 0 ? c.accent : c.warn, shape: 'circle', size, text: few ? REASON_SHORT[t.reason] : '' });
      }
      mk.sort((a, b) => a.time - b.time);
      L.createSeriesMarkers(k, mk);
    }
    const by = new Map(bars.map((b) => [b.time, b.close]));
    return { primary: k, valueAt: (t) => by.get(t) };
  }, [res, asset], sync);
  return html`<div class="bt-chart price" ref=${box}></div>`;
}

function BtEquityChart({ res, sync }) {
  const box = useRef(null);
  useLc(box, (chart, L, c) => {
    const usd = { type: 'custom', minMove: 0.01, formatter: (v) => fmtUsd(v, { dp: 0 }) };
    const bh = chart.addSeries(L.LineSeries, { color: c.muted, lineWidth: 1.5, lineStyle: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false, priceFormat: usd, title: 'Buy & hold' });
    bh.setData(res.buyHold);
    const eq = chart.addSeries(L.AreaSeries, { lineColor: c.accent, topColor: alpha(c.accent, 0.22), bottomColor: alpha(c.accent, 0), lineWidth: 2, priceLineVisible: false, priceFormat: usd, title: 'Strategy' });
    eq.setData(res.equity);
    eq.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.08 } });
    eq.createPriceLine({ price: res.stats.initial, color: c.line, lineWidth: 1, lineStyle: 3, axisLabelVisible: false });
    const by = new Map(res.equity.map((p) => [p.time, p.value]));
    return { primary: eq, valueAt: (t) => by.get(t) };
  }, [res], sync);
  return html`<div class="bt-chart equity" ref=${box}></div>`;
}

function BtDrawdownChart({ res, sync }) {
  const box = useRef(null);
  useLc(box, (chart, L, c) => {
    const pct = { type: 'custom', minMove: 0.01, formatter: (v) => `${v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(1)}%` };
    const dd = chart.addSeries(L.AreaSeries, { lineColor: c.down, topColor: alpha(c.down, 0.05), bottomColor: alpha(c.down, 0.32), lineWidth: 1.5, priceLineVisible: false, priceFormat: pct, invertFilledArea: true });
    const pts = res.drawdown.map((p) => ({ time: p.time, value: p.value * 100 }));
    dd.setData(pts);
    dd.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0.06 } });
    const by = new Map(pts.map((p) => [p.time, p.value]));
    return { primary: dd, valueAt: (t) => by.get(t) };
  }, [res], sync);
  return html`<div class="bt-chart dd" ref=${box}></div>`;
}

// ------------------------------------------------------------------------------------------------ result pieces

function Kpi({ label, value, foot, cls, title }) {
  return html`<div class="panel kpi" title=${title}><span class="label">${label}</span><div class=${`v ${cls || ''}`}>${value}</div>${foot && html`<div class="f">${foot}</div>`}</div>`;
}

function Kpis({ st, secs }) {
  const pf = st.profitFactor === Infinity ? '∞' : st.trades ? st.profitFactor.toFixed(2) : '—';
  const edge = st.returnPct - st.buyHold;
  return html`<div class="bt-kpis">
    <${Kpi} label="Net P&L" value=${html`<${Pnl} value=${st.netPnl} dp=${0} />`} foot=${`${P(st.returnPct)} · ${fmtUsd(st.initial, { dp: 0 })} → ${fmtUsd(st.final, { dp: 0 })}`} />
    <${Kpi} label="vs buy & hold" value=${P(edge)} cls=${tone(edge)} foot=${`Buy & hold ${P(st.buyHold)} (no fees)`} title="Strategy return minus holding the coin over the same window" />
    <${Kpi} label="Win rate" value=${st.trades ? `${Math.round(st.winRate * 100)}%` : '—'} foot=${`${st.wins} wins · ${st.losses} losses`} />
    <${Kpi} label="Profit factor" value=${pf} cls=${st.trades ? (st.profitFactor >= 1.5 ? 'up' : st.profitFactor < 1 ? 'down' : '') : ''} foot=${`avg win ${fmtUsd(st.avgWin, { dp: 0 })} · avg loss ${fmtUsd(st.avgLoss, { dp: 0 })}`} title="Gross profit ÷ gross loss" />
    <${Kpi} label="Expectancy" value=${st.expectancyR != null ? fmtR(st.expectancyR) : fmtUsd(st.expectancy, { sign: true })} cls=${tone(st.expectancyR ?? st.expectancy)} foot=${st.expectancyR != null ? `${fmtUsd(st.expectancy, { sign: true })} per trade` : 'per trade · no stop, so no R multiple'} title="Average result per trade in R (risk units) — positive means the edge paid for its losers" />
    <${Kpi} label="Max drawdown" value=${st.maxDrawdown ? `\u2212${(st.maxDrawdown * 100).toFixed(1)}%` : '0%'} cls=${st.maxDrawdown > 0.25 ? 'down' : ''} foot="Peak to trough, marked at closes" />
    <${Kpi} label="Sharpe" value=${isNum(st.sharpe) ? st.sharpe.toFixed(2) : '—'} cls=${isNum(st.sharpe) ? (st.sharpe >= 1 ? 'up' : st.sharpe < 0 ? 'down' : '') : ''} foot="Annualized from per-bar returns" />
    <${Kpi} label="Trades" value=${String(st.trades)} foot=${`in market ${Math.round(st.exposure * 100)}% · avg hold ${holdTime(st.avgBars, secs)}`} />
  </div>`;
}

function Breakdown({ trades }) {
  const group = (key, order, label) => order.map((k) => {
    const g = trades.filter((t) => t[key] === k);
    const pnl = g.reduce((a, t) => a + t.pnl, 0);
    return g.length ? { k, label: label(k), n: g.length, win: g.filter((t) => t.pnl > 0).length / g.length, pnl } : null;
  }).filter(Boolean);
  const rows = [...group('side', ['long', 'short'], (k) => html`<${Badge} tone=${k === 'long' ? 'up' : 'down'}>${k}<//>`), ...group('reason', ['tp', 'sl', 'signal', 'opposite', 'end'], (k) => html`<span class="text2">${REASON[k]}</span>`)];
  if (!rows.length) return html`<${Empty} icon="receipt_long" title="No trades" />`;
  return html`<table class="tbl compact"><thead><tr><th></th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">P&L</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr key=${r.k}><td>${r.label}</td><td class="r num">${r.n}</td><td class="r num">${Math.round(r.win * 100)}%</td><td class="r"><${Pnl} value=${r.pnl} dp=${0} /></td></tr>`)}</tbody></table>`;
}

function Monthly({ monthly, yearly }) {
  if (!monthly.length) return html`<${Empty} icon="calendar_month" title="Not enough history" />`;
  const years = [...new Set(monthly.map((m) => m.year))];
  const max = Math.max(0.005, ...monthly.map((m) => Math.abs(m.ret)));
  const cell = (r, key, year) => {
    if (r == null) return html`<td class="bt-m na" key=${key}></td>`;
    const k = Math.round(8 + Math.min(1, Math.abs(r) / max) * 52);
    return html`<td class=${`bt-m ${r > 0 ? 'pos' : r < 0 ? 'neg' : ''}${year ? ' yr' : ''}`} key=${key} style=${`--k:${k}%`}>${fmtPct(r, 1)}</td>`;
  };
  return html`<div class="tbl-wrap"><table class="bt-month">
    <thead><tr><th></th>${MONTHS.map((m) => html`<th key=${m}>${m}</th>`)}<th>Year</th></tr></thead>
    <tbody>${years.map((y) => html`<tr key=${y}><th>${y}</th>
      ${MONTHS.map((_, i) => { const m = monthly.find((x) => x.year === y && x.month === i); return cell(m ? m.ret : null, i); })}
      ${cell((yearly.find((x) => x.year === y) || {}).ret, 'y', true)}
    </tr>`)}</tbody>
  </table></div>`;
}

function Trades({ res, asset, tf }) {
  const [all, setAll] = useState(false);
  const list = res.trades.slice().reverse();
  const shown = all ? list : list.slice(0, 50);
  const daily = tf === '1d';
  function csv() {
    const head = ['side', 'entry_time_utc', 'entry_price', 'exit_time_utc', 'exit_price', 'exit_reason', 'qty', 'bars', 'fees_usd', 'pnl_usd', 'pnl_pct_of_equity', 'r_multiple'];
    const iso = (t) => new Date(t * 1000).toISOString();
    const lines = res.trades.map((t) => [t.side, iso(t.entryTime), t.entryPrice, iso(t.exitTime), t.exitPrice, t.reason, t.qty, t.bars, t.fees.toFixed(4), t.pnl.toFixed(4), t.pnlPct != null ? t.pnlPct.toFixed(6) : '', t.R != null ? t.R.toFixed(4) : ''].join(','));
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `artha-backtest-${asset}-${tf}-${res.strategy.id}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return html`<${Panel} title=${`Trades (${res.trades.length})`} icon="receipt_long" action=${html`<${Button} size="xs" icon="download" disabled=${!res.trades.length} onClick=${csv}>CSV<//>`}>
    ${res.trades.length ? html`<div class="tbl-wrap bt-trades"><table class="tbl compact">
      <thead><tr><th class="r">#</th><th>Side</th><th>Entry (UTC)</th><th class="r">Entry</th><th>Exit (UTC)</th><th class="r">Exit</th><th>Reason</th><th class="r">Bars</th><th class="r">Size</th><th class="r">P&L</th><th class="r">% equity</th><th class="r">R</th></tr></thead>
      <tbody>${shown.map((t, i) => html`<tr key=${t.entryTime}>
        <td class="r num faint">${res.trades.length - i}</td>
        <td><${Badge} tone=${t.side === 'long' ? 'up' : 'down'} icon=${t.side === 'long' ? 'north_east' : 'south_east'}>${t.side}<//></td>
        <td class="small text2 num">${stampUtc(t.entryTime, daily)}</td>
        <td class="r num">${fmtPrice(asset, t.entryPrice)}</td>
        <td class="small text2 num">${stampUtc(t.exitTime, daily)}</td>
        <td class="r num">${fmtPrice(asset, t.exitPrice)}</td>
        <td class="small text2">${REASON[t.reason]}</td>
        <td class="r num">${t.bars}</td>
        <td class="r num small">${qtyFmt(asset, t.qty)}</td>
        <td class="r"><${Pnl} value=${t.pnl} /></td>
        <td class=${`r num ${tone(t.pnlPct)}`}>${P(t.pnlPct, 2)}</td>
        <td class=${`r num ${tone(t.R)}`}>${fmtR(t.R)}</td>
      </tr>`)}</tbody>
    </table></div>
    ${list.length > 50 && html`<div class="bt-more"><button class="btn btn-ghost btn-xs" onClick=${() => setAll(!all)}>${all ? 'Show the latest 50' : `Show all ${list.length} trades`}</button></div>`}`
    : html`<${Empty} icon="receipt_long" title="No trades in this window">The entry rule never fired — try a longer history, another timeframe or looser parameters.<//>`}
  <//>`;
}

/** Everything a sweep grid depends on except the two swept settings — a grid stays valid while this is unchanged. */
function sweepSig(last, which) {
  const r = last.res;
  const { from, ...o } = r.opts;
  const p = { ...r.strategy.params };
  for (const ax of which === 'exits' ? EXIT_AXES : sweepAxes(r.strategy.id)) {
    if (ax.scope === 'opts') delete o[ax.key];
    else delete p[ax.key];
  }
  return JSON.stringify([last.asset, last.tf, r.strategy.id, r.candles.length, r.candles[0].time, o, p]);
}

function SweepPanel({ last, onApply }) {
  const def = strategyById(last.res.strategy.id);
  const choices = [
    { value: 'params', label: sweepAxes(def.id).map((a) => a.label).join(' × '), axes: sweepAxes(def.id) },
    { value: 'exits', label: 'Stop × target (ATR)', axes: EXIT_AXES },
  ];
  const [which, setWhich] = useState('params');
  const [metric, setMetric] = useState('ret');
  const [st, setSt] = useState(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const axes = (choices.find((c) => c.value === which) || choices[0]).axes;
  async function go() {
    const sig = sweepSig(last, which);
    setSt({ running: true, pct: 0, res: null, which, sig });
    const res = await sweep(last.res.candles, { id: def.id, params: last.res.strategy.params }, axes[0], axes[1], last.res.opts, { chunk: 2, onProgress: (p) => { if (alive.current) setSt((s) => ({ ...s, pct: p })); } });
    if (alive.current) setSt({ running: false, pct: 1, res, which, sig });
  }
  const res = st && st.res && st.which === which && st.sig === sweepSig(last, which) ? st.res : null;
  const val = (cell) => (cell ? (metric === 'ret' ? cell.ret : cell.sharpe) : null);
  const vals = res ? res.cells.flat().map(val).filter(isNum) : [];
  const max = Math.max(1e-9, ...vals.map(Math.abs));
  const best = vals.length ? Math.max(...vals) : null;
  const current = (a, b) => {
    const cur = (axis) => (axis.scope === 'opts' ? last.res.opts[axis.key] : last.res.strategy.params[axis.key]);
    return cur(res.a) === a && cur(res.b) === b;
  };
  return html`<${Panel} title="Parameter sweep" icon="tune" action=${html`<${Seg} options=${[{ value: 'ret', label: 'Return' }, { value: 'sharpe', label: 'Sharpe' }]} value=${metric} onChange=${setMetric} />`}>
    <div class="panel-body">
      <div class="row wrap gap-8">
        <select class="select bt-sw-sel" value=${which} onChange=${(e) => setWhich(e.currentTarget.value)} aria-label="Parameters to sweep">${choices.map((c) => html`<option value=${c.value}>${c.label}</option>`)}</select>
        <${Button} variant="line" size="sm" icon="play_arrow" loading=${st && st.running} onClick=${go}>${res ? 'Run again' : `Run ${axes[0].values.length * axes[1].values.length} backtests`}<//>
        ${st && st.running && html`<span class="xs muted num">${Math.round(st.pct * 100)}%</span>`}
        <span class="grow"></span>
        <span class="xs muted">Same market, window, costs and sizing as above.</span>
      </div>
      ${res ? html`<div class="tbl-wrap mt-12"><table class="bt-sweep">
        <thead><tr><th class="corner">${res.a.label} ↓ · ${res.b.label} →</th>${res.b.values.map((b) => html`<th key=${b}>${b}</th>`)}</tr></thead>
        <tbody>${res.a.values.map((a, i) => html`<tr key=${a}><th>${a}</th>${res.b.values.map((b, j) => {
          const cell = res.cells[i][j];
          const v = val(cell);
          if (!cell) return html`<td class="sw-na" key=${b} title="Not a valid combination">·</td>`;
          const k = isNum(v) ? Math.round(8 + Math.min(1, Math.abs(v) / max) * 50) : 0;
          const isBest = isNum(v) && v === best;
          return html`<td key=${b} class=${`sw ${isNum(v) ? (v >= 0 ? 'pos' : 'neg') : ''}${current(a, b) ? ' cur' : ''}`} style=${`--k:${k}%`}
            title=${`${res.a.label} ${a} · ${res.b.label} ${b}\nReturn ${P(cell.ret)} · Sharpe ${isNum(cell.sharpe) ? cell.sharpe.toFixed(2) : '—'} · ${cell.trades} trades · max DD ${(cell.maxDrawdown * 100).toFixed(1)}%\nClick to load these settings`}
            onClick=${() => onApply(res.a, a, res.b, b)}>
            <b class="num">${metric === 'ret' ? P(v) : isNum(v) ? v.toFixed(2) : '—'}</b><span>${cell.trades} tr${isBest ? html` <${Icon} name="star" fill size=${11} />` : ''}</span>
          </td>`;
        })}</tr>`)}</tbody>
      </table></div>
      <p class="mk-note">Outlined: your current settings. A lone bright cell is usually luck — prefer settings whose neighbours also hold up. Click a cell to load it.</p>`
      : html`<p class="mk-note mt-12">Re-runs the backtest across a grid of settings to show how sensitive the result is. Runs in your browser on the history already loaded.</p>`}
    </div>
  <//>`;
}

const CAVEATS = html`<div class="callout bt-caveat"><${Icon} name="info" /><span><b>Read this before trusting a backtest.</b> Past results don’t predict future returns. Funding payments (charged or paid every 8 hours on Delta) are <b>not included</b> — on multi-day holds they add up. Signals act at the next bar’s open; if a bar touches both your stop and your target, the stop is assumed to fill first; every fill pays the taker fee and slippage; sizes round down to whole Delta contracts. Not financial advice.</span></div>`;

function Results({ last, onApply }) {
  const { res, asset, tf } = last;
  const sync = useMemo(() => createSync(), [res]);
  const st = res.stats;
  const secs = TF_SECS[tf];
  const m = MARKETS[asset];
  const short = Number(last.form.days) < 1200 && st.start - last.requestedFrom > 3 * 86400;
  return html`<div class="stack">
    <div class="panel bt-head">
      <div class="row wrap gap-10">
        <${Coin} asset=${asset} size=${30} />
        <div class="grow">
          <div class="row wrap gap-8"><b class="bt-title">${res.strategy.label}</b><span class="muted">·</span><b>${m.symbol} ${tf}</b>
            <${Badge} tone=${last.form.direction === 'both' ? 'blue' : last.form.direction === 'long' ? 'up' : 'down'}>${last.form.direction === 'both' ? 'long & short' : `${last.form.direction} only`}<//>
            ${last.source === 'simulated' ? html`<${Badge} tone="amber" icon="cloud_off">Simulated data<//>` : html`<${Badge} tone="up" icon="check">Delta history<//>`}</div>
          <div class="xs muted mt-4">${dayUtc(st.start)} → ${dayUtc(st.end)} · ${st.bars.toLocaleString('en-US')} bars · stop ${last.form.slAtr > 0 ? `${last.form.slAtr}× ATR` : 'off'} · target ${last.form.tpAtr > 0 ? `${last.form.tpAtr}× ATR` : 'off'} · risk ${last.form.riskPct}% · fee ${last.form.feePct}% · slippage ${last.form.slippageBps} bps</div>
        </div>
      </div>
      <p class="small text2 mt-8">${strategyById(res.strategy.id).describe(res.strategy.params)}</p>
      ${last.source === 'simulated' && html`<div class="callout warn mt-8"><${Icon} name="cloud_off" /><span>Delta history couldn’t be loaded, so this ran on <b>simulated candles</b>. The mechanics are real; the numbers mean nothing.</span></div>`}
      ${short && last.source !== 'simulated' && html`<div class="callout mt-8"><${Icon} name="history" /><span>Delta’s ${m.symbol} history starts later than the window you picked — tested from ${dayUtc(st.start)}.</span></div>`}
    </div>
    <${Kpis} st=${st} secs=${secs} />
    <${Panel} title="Price & trades" icon="candlestick_chart" action=${html`<span class="bt-legend xs"><span><i class="up"></i>long entry</span><span><i class="down"></i>short entry</span><span><i class="win"></i>winning exit</span><span><i class="loss"></i>losing exit</span></span>`}>
      <${BtPriceChart} res=${res} asset=${asset} sync=${sync} />
    <//>
    <${Panel} title="Equity vs buy & hold" icon="show_chart" action=${html`<span class="bt-legend xs"><span><i class="eq"></i>strategy</span><span><i class="bh"></i>buy & hold</span></span>`}>
      <${BtEquityChart} res=${res} sync=${sync} />
      <div class="bt-sub-h"><span>Drawdown</span><b class="down num">${st.maxDrawdown ? `max \u2212${(st.maxDrawdown * 100).toFixed(1)}%` : 'none'}</b></div>
      <${BtDrawdownChart} res=${res} sync=${sync} />
    <//>
    <div class="grid">
      <div class="s8"><${Panel} title="Monthly returns" icon="calendar_month" class="mk-fill"><div class="panel-body"><${Monthly} monthly=${res.monthly} yearly=${res.yearly} /></div><//></div>
      <div class="s4"><${Panel} title="Breakdown" icon="leaderboard" class="mk-fill"><${Breakdown} trades=${res.trades} /><//></div>
    </div>
    <${Trades} res=${res} asset=${asset} tf=${tf} />
    <${SweepPanel} last=${last} onApply=${onApply} />
    ${CAVEATS}
  </div>`;
}

// ------------------------------------------------------------------------------------------------ page

function NumField({ label, value, onInput, step = 1, min, max, suffix, hint }) {
  return html`<${Field} label=${label} hint=${hint}><div class="ig">
    <input class="input num" type="number" inputmode="decimal" step=${step} min=${min} max=${max} value=${value} onInput=${(e) => onInput(e.currentTarget.value)} />
    ${suffix && html`<span class="suffix">${suffix}</span>`}
  </div><//>`;
}

export default function Backtest() {
  const s = useT();
  const risk = { ...DEFAULT_RISK, ...((s.settings && s.settings.risk) || {}) };
  const [form, setForm] = useState(() => loadForm(risk));
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [last, setLast] = useState(LAST);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  useEffect(() => { saveForm(form); }, [form]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const def = strategyById(form.strategy) || STRATEGIES[0];
  const params = normalizeParams(def, form.params[def.id]);
  const setParam = (k, v) => setForm((f) => ({ ...f, params: { ...f.params, [def.id]: { ...(f.params[def.id] || {}), [k]: v } } }));
  const secs = TF_SECS[form.tf];
  const evalBars = Math.ceil((Number(form.days) * 86400) / secs);
  const warm = warmupBars({ id: def.id, params }, 14);
  const pages = Math.ceil((evalBars + warm) / PAGE);

  async function run(f = form, reuse = null) {
    const d = strategyById(f.strategy) || STRATEGIES[0];
    const p = normalizeParams(d, f.params[d.id]);
    if (d.valid && !d.valid(p)) { setError(d.invalid); return; }
    const sx = TF_SECS[f.tf];
    const days = Number(f.days);
    const w = warmupBars({ id: d.id, params: p }, 14);
    const want = Math.ceil((days * 86400) / sx) + w;
    const m = MARKETS[f.asset];
    setBusy(true);
    setError(null);
    try {
      let candles;
      let source = 'live';
      let requestedFrom;
      if (reuse) {
        ({ candles, source, requestedFrom } = reuse); // same candles as the sweep → same numbers as its grid
      } else {
        setProgress({ label: 'Loading history from Delta…', pct: 0.03 });
        try {
          candles = await historyCached(m.symbol, f.tf, want, (x) => { if (alive.current) setProgress({ label: `Loading history… ${Math.round(x * 100)}%`, pct: 0.05 + x * 0.8 }); });
        } catch { candles = []; }
        if (candles.length < 60) { candles = syntheticCandles(f.asset, f.tf, want); source = 'simulated'; }
        requestedFrom = Math.floor(Date.now() / 1000) - days * 86400;
      }
      if (alive.current) setProgress({ label: 'Simulating trades…', pct: 0.92 });
      await tick();
      const from = reuse ? reuse.from : Math.max(candles[Math.min(w, candles.length - 2)].time, requestedFrom);
      const res = runBacktest(candles, { id: d.id, params: p }, {
        direction: f.direction, equity: num(f.equity, 10000), riskPct: num(f.riskPct, 1), leverage: num(f.leverage, 5),
        feeRate: num(f.feePct, 0.05) / 100, slippageBps: num(f.slippageBps, 5), slAtr: num(f.slAtr, 0), tpAtr: num(f.tpAtr, 0),
        exitOnOpposite: !!f.exitOnOpposite, lotSize: m.contractValue, from, barSeconds: sx,
      });
      if (!res.ok) { if (alive.current) setError(res.error); return; }
      LAST = { res, asset: f.asset, tf: f.tf, source, requestedFrom, form: { ...f, params: { ...f.params } }, at: Date.now() };
      if (alive.current) setLast(LAST); // kept for the session even if you navigated away meanwhile
    } catch (e) {
      if (alive.current) setError((e && e.message) || String(e));
    } finally {
      if (alive.current) { setBusy(false); setProgress(null); }
    }
  }

  function applySweep(axA, a, axB, b) {
    // Load exactly the settings (and candles) the grid was computed with, plus the clicked cell.
    const id = last.res.strategy.id;
    const f = { ...form, ...last.form, strategy: id, asset: last.asset, tf: last.tf, params: { ...form.params, [id]: { ...last.res.strategy.params } } };
    for (const [ax, v] of [[axA, a], [axB, b]]) {
      if (ax.scope === 'opts') f[ax.key] = v;
      else f.params[id][ax.key] = v;
    }
    setForm(f);
    run(f, { candles: last.res.candles, source: last.source, requestedFrom: last.requestedFrom, from: last.res.opts.from });
    if (typeof window !== 'undefined' && window.scrollTo) window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const paramInput = (pd) => {
    const v = (form.params[def.id] || {})[pd.key] ?? pd.def;
    if (pd.type === 'bool') return html`<div class="bt-span2" key=${pd.key}><${Toggle} id=${`bt-${pd.key}`} checked=${!!v} onChange=${(x) => setParam(pd.key, x)} label=${pd.label} /></div>`;
    if (pd.type === 'choice') return html`<div class="bt-span2" key=${pd.key}><${Field} label=${pd.label}><${Seg} block options=${pd.options.map(([value, label]) => ({ value, label }))} value=${v} onChange=${(x) => setParam(pd.key, x)} /><//></div>`;
    return html`<${NumField} key=${pd.key} label=${pd.label} value=${v} step=${pd.step} min=${pd.min} max=${pd.max} onInput=${(x) => setParam(pd.key, x)} />`;
  };

  return html`<div class="bt">
    <div class="page-head">
      <div><h1 class="page-title">Backtest</h1><p class="page-sub">Test an indicator strategy on real Delta history — with fees, slippage and honest fills.</p></div>
    </div>
    <div class="bt-layout">
      <aside class="panel bt-form" aria-label="Backtest settings">
        <div class="bt-sec"><h4><${Icon} name="candlestick_chart" />Market</h4>
          <${Seg} block options=${ASSETS.map((a) => ({ value: a, label: a }))} value=${form.asset} onChange=${(v) => set({ asset: v })} />
          <${Seg} block class="mt-8" options=${Object.keys(TF_SECS).map((t) => ({ value: t, label: t }))} value=${form.tf} onChange=${(v) => set({ tf: v, days: HISTORY[v].some(([x]) => x === Number(form.days)) ? form.days : DEFAULT_DAYS[v] })} />
          <${Field} class="mt-8" label="History" hint=${`≈ ${evalBars.toLocaleString('en-US')} bars + ${warm} warm-up · ${pages} request${pages > 1 ? 's' : ''}`}>
            <select class="select" value=${String(form.days)} onChange=${(e) => set({ days: Number(e.currentTarget.value) })}>${HISTORY[form.tf].map(([v, l]) => html`<option value=${String(v)}>${l}</option>`)}</select>
          <//>
        </div>
        <div class="bt-sec"><h4><${Icon} name=${def.icon || 'tune'} />Strategy</h4>
          <select class="select" value=${form.strategy} onChange=${(e) => set({ strategy: e.currentTarget.value })} aria-label="Strategy">${STRATEGIES.map((d) => html`<option value=${d.id}>${d.name}</option>`)}</select>
          <p class="bt-desc">${def.describe(params)}</p>
          <div class="bt-grid2">${def.params.map(paramInput)}</div>
          ${def.valid && !def.valid(params) && html`<div class="callout bad mt-8"><${Icon} name="error" /><span>${def.invalid}</span></div>`}
        </div>
        <div class="bt-sec"><h4><${Icon} name="swap_vert" />Direction & exits</h4>
          <${Seg} block options=${[{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }, { value: 'both', label: 'Both' }]} value=${form.direction} onChange=${(v) => set({ direction: v })} />
          <div class="bt-grid2 mt-8">
            <${NumField} label="Stop" suffix="× ATR" step=${0.5} min=${0} value=${form.slAtr} onInput=${(v) => set({ slAtr: v })} hint="0 = no stop" />
            <${NumField} label="Target" suffix="× ATR" step=${0.5} min=${0} value=${form.tpAtr} onInput=${(v) => set({ tpAtr: v })} hint="0 = no target" />
          </div>
          <div class="mt-8"><${Toggle} id="bt-opp" checked=${form.exitOnOpposite} onChange=${(v) => set({ exitOnOpposite: v })} label="Exit on the opposite signal" /></div>
          ${num(form.slAtr, 0) <= 0 && num(form.tpAtr, 0) <= 0 && !form.exitOnOpposite && !['rsi_reversion', 'bollinger', 'donchian'].includes(def.id) && html`<div class="callout warn mt-8"><${Icon} name="warning" /><span>No exit is switched on — trades will run to the end of the test.</span></div>`}
        </div>
        <div class="bt-sec"><h4><${Icon} name="shield" />Sizing</h4>
          <div class="bt-grid3">
            <${NumField} label="Equity" suffix="$" step=${500} min=${100} value=${form.equity} onInput=${(v) => set({ equity: v })} />
            <${NumField} label="Risk" suffix="%" step=${0.25} min=${0.05} value=${form.riskPct} onInput=${(v) => set({ riskPct: v })} />
            <${NumField} label="Max lev." suffix="×" step=${1} min=${1} value=${form.leverage} onInput=${(v) => set({ leverage: v })} />
          </div>
          <p class="bt-desc">Risk % of equity is lost if the stop is hit (size = risk ÷ stop distance). Without a stop each trade uses a notional equal to your starting equity. Notional never exceeds equity × max leverage.</p>
        </div>
        <div class="bt-sec"><h4><${Icon} name="percent" />Costs</h4>
          <div class="bt-grid2">
            <${NumField} label="Taker fee" suffix="%" step=${0.01} min=${0} value=${form.feePct} onInput=${(v) => set({ feePct: v })} />
            <${NumField} label="Slippage" suffix="bps" step=${1} min=${0} value=${form.slippageBps} onInput=${(v) => set({ slippageBps: v })} />
          </div>
          <p class="bt-desc">Defaults come from your risk settings. Charged on every entry and exit.</p>
        </div>
        <div class="bt-sec bt-run">
          <${Button} variant="primary" size="lg" block icon="play_arrow" class="bt-run-btn" loading=${busy} disabled=${def.valid && !def.valid(params)} onClick=${() => run()}>${busy ? 'Running…' : 'Run backtest'}<//>
          ${progress && html`<div class="bt-progress"><div class="meter gold"><i style=${`width:${Math.round(progress.pct * 100)}%`}></i></div><span class="xs muted">${progress.label}</span></div>`}
          ${error && html`<div class="callout bad"><${Icon} name="error" /><span>${error}</span></div>`}
        </div>
      </aside>
      <section class="bt-main">
        ${last ? html`<${Results} last=${last} onApply=${applySweep} />` : html`<div class="stack">
          <div class="panel"><${Empty} icon="science" title="Test a strategy on real Delta history" action=${html`<${Button} variant="primary" icon="play_arrow" loading=${busy} onClick=${() => run()}>Run with these settings<//>`}>
            Pick a market, timeframe and strategy on the left, then run. You’ll get the equity curve against buy & hold, drawdown, every trade, monthly returns and a parameter sweep.
          <//></div>
          ${CAVEATS}
        </div>`}
      </section>
    </div>
  </div>`;
}
