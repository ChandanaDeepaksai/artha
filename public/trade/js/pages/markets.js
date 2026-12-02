// Markets: a screener for the four perps, multi-timeframe trend, correlation & beta, relative performance, short
// plain-English insights and "when the market moves" (average hourly range by weekday × hour in IST). Candles come from
// Delta in one parallel burst (4 assets × 4 timeframes) and are cached in memory for 5 minutes; the hour-of-week heatmap
// loads 30 days of 1h candles for the asset you pick. Live price, 24h change, funding, OI and volume come from the ticker feed.
import { html, useState, useEffect, useMemo, useRef, cx } from '../../../js/lib/ui.js';
import { useT, getT, selectAsset } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Coin, Empty } from '../kit.js';
import { fetchCandles, syntheticCandles } from '../market.js';
import { MARKETS, ASSETS, fmtPrice, fmtPct } from '../core/markets.js';
import {
  SCREEN_TFS, INSIGHT_RULES, screenRow, correlationMatrix, betasVs, normalizedSeries, completedCandles, fundingApr,
  insights as makeInsights, buildSummary,
} from '../core/screener.js';
import { hourlyRanges, seasonalityNotes, heatScale, rangePct, hhmm, WEEKDAYS } from '../core/seasonality.js';
import { chartColors, cssVar } from '../theme.js';
import { LC, baseOptions } from '../components/chart.js';

const LOAD = { '15m': 300, '1h': 400, '4h': 300, '1d': 400 }; // bars per request — enough for EMA 200 everywhere
const TTL = 5 * 60e3;
const TTL_DEGRADED = 60e3;
const PERF = { 7: '1h', 30: '4h', 90: '1d' };
const TREND_ICON = { su: 'trending_up', u: 'trending_up', n: 'trending_flat', d: 'trending_down', sd: 'trending_down', na: 'remove' };
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);

let CACHE = null; // { at, candles: { [asset]: { [tf]: candles | null } }, failed: ['SOL 4h'], source: 'live' | 'partial' | 'simulated' }
let INFLIGHT = null;
let SUMMARY = null;
const ANALYSIS = new WeakMap();
const HOURS_BARS = 720; // 30 days of 1h candles for the hour-of-week heatmap
const HOURS_TTL = 15 * 60e3;
const HOURLY = {}; // asset → { at, asset, candles, source: 'live' | 'short' | 'simulated' }
const HOURLY_INFLIGHT = {};
const SEASON = new WeakMap();

// ------------------------------------------------------------------------------------------------ data

async function fetchAll() {
  const jobs = [];
  for (const a of ASSETS) {
    for (const tf of SCREEN_TFS) {
      jobs.push(fetchCandles(MARKETS[a].symbol, tf, LOAD[tf]).then((c) => ({ a, tf, c: c && c.length ? c : null }), () => ({ a, tf, c: null })));
    }
  }
  const res = await Promise.all(jobs);
  const candles = Object.fromEntries(ASSETS.map((a) => [a, {}]));
  const failed = [];
  for (const r of res) {
    candles[r.a][r.tf] = r.c;
    if (!r.c) failed.push(`${r.a} ${r.tf}`);
  }
  const source = !failed.length ? 'live' : failed.length < res.length ? 'partial' : 'simulated';
  if (source === 'simulated') {
    for (const a of ASSETS) for (const tf of SCREEN_TFS) candles[a][tf] = syntheticCandles(a, tf, LOAD[tf]);
  }
  return { at: Date.now(), candles, failed, source };
}

/** Candles for every asset × timeframe (cached 5 min; 1 min when degraded). Concurrent callers share one fetch. */
export function loadMarkets(force = false) {
  const fresh = CACHE && Date.now() - CACHE.at < (CACHE.source === 'live' ? TTL : TTL_DEGRADED);
  if (!force && fresh) return Promise.resolve(CACHE);
  if (!INFLIGHT) INFLIGHT = fetchAll().then((d) => { CACHE = d; return d; }).finally(() => { INFLIGHT = null; });
  return INFLIGHT;
}

/**
 * 30 days of 1h candles for one asset (the screener only keeps ~17 days of 1h). Falls back to the screener's shorter 1h
 * history, then to simulated candles. → { at, asset, candles, source: 'live' | 'short' | 'simulated' }
 */
async function fetchHourly(asset) {
  const at = Date.now();
  try {
    const c = await fetchCandles(MARKETS[asset].symbol, '1h', HOURS_BARS);
    if (c && c.length >= 7 * 24) return { at, asset, candles: c, source: 'live' };
  } catch { /* fall through */ }
  const short = CACHE && CACHE.source !== 'simulated' && CACHE.candles[asset] ? CACHE.candles[asset]['1h'] : null;
  if (short && short.length >= 7 * 24) return { at, asset, candles: short, source: 'short' };
  return { at, asset, candles: syntheticCandles(asset, '1h', HOURS_BARS), source: 'simulated' };
}

/** Cached per asset for 15 min (1 min when degraded); concurrent callers share one fetch. */
function loadHourly(asset, force = false) {
  const c = HOURLY[asset];
  const fresh = c && Date.now() - c.at < (c.source === 'live' ? HOURS_TTL : TTL_DEGRADED);
  if (!force && fresh) return Promise.resolve(c);
  if (!HOURLY_INFLIGHT[asset]) {
    HOURLY_INFLIGHT[asset] = fetchHourly(asset).then((d) => { HOURLY[asset] = d; return d; }).finally(() => { delete HOURLY_INFLIGHT[asset]; });
  }
  return HOURLY_INFLIGHT[asset];
}

/** Average hourly range by weekday × hour (IST) over the last 30 days of completed candles — memoized per data set. */
function seasonOf(data) {
  if (!data) return null;
  if (SEASON.has(data)) return SEASON.get(data);
  const st = hourlyRanges(completedCandles(data.candles, 3600, Math.floor(data.at / 1000)), { days: 30 });
  SEASON.set(data, st);
  return st;
}

function analyze(data) {
  if (ANALYSIS.has(data)) return ANALYSIS.get(data);
  const nowSec = Math.floor(data.at / 1000);
  const daily = {};
  for (const a of ASSETS) {
    const c = completedCandles(data.candles[a]['1d'] || [], 86400, nowSec);
    if (c.length) daily[a] = c;
  }
  const out = {
    baseRows: ASSETS.map((a) => screenRow(a, Object.fromEntries(SCREEN_TFS.map((tf) => [tf, data.candles[a][tf] || []])), null, { nowSec })),
    corr30: correlationMatrix(daily, 30, ASSETS),
    corr90: correlationMatrix(daily, 90, ASSETS),
    betas30: betasVs(daily, 30),
    betas90: betasVs(daily, 90),
  };
  ANALYSIS.set(data, out);
  return out;
}

/** Overlay live ticker fields (price, 24h change, funding, OI, volume) on the candle-based rows. */
function liveRows(baseRows, tickers) {
  return baseRows.map((r) => {
    const t = (tickers || {})[r.asset] || {};
    const f = isNum(t.funding) && !t.synthetic ? t.funding : null;
    return {
      ...r,
      price: isNum(t.mark) ? t.mark : r.price,
      chg24h: isNum(t.change) ? t.change : r.chg24h,
      funding8h: f,
      fundingApr: fundingApr(f),
      oiUsd: isNum(t.oiUsd) ? t.oiUsd : null,
      volumeUsd: isNum(t.volumeUsd) ? t.volumeUsd : null,
    };
  });
}

function summarize(data, an, rows, notes) {
  return buildSummary({ rows, corr30: an.corr30, corr90: an.corr90, betas: an.betas90, insights: notes, source: data.source, at: new Date(data.at).toISOString() });
}

/**
 * Compact Markets snapshot for the AI assistant — per-asset price / changes / trend by timeframe / RSI / vol / ATR /
 * funding / 30-day range / beta, the correlation pairs and the insight sentences — or null until market data has been
 * loaded once (by the Markets page or ensureMarketSummary()). Live ticker fields are refreshed on every call.
 */
export function latestMarketSummary() {
  if (!CACHE) return SUMMARY;
  try {
    const an = analyze(CACHE);
    const rows = liveRows(an.baseRows, getT().tickers);
    SUMMARY = summarize(CACHE, an, rows, makeInsights({ rows, corr: an.corr30, betas: an.betas90 }));
  } catch { /* keep the last good snapshot */ }
  return SUMMARY;
}

/** Load (or reuse) the market data and return a fresh summary — for callers outside the page (e.g. the AI assistant). */
export async function ensureMarketSummary({ force = false } = {}) {
  const data = await loadMarkets(force);
  const an = analyze(data);
  const rows = liveRows(an.baseRows, getT().tickers);
  SUMMARY = summarize(data, an, rows, makeInsights({ rows, corr: an.corr30, betas: an.betas90 }));
  return SUMMARY;
}

function perfSeries(data, days) {
  const tf = PERF[days];
  const last = Math.max(0, ...ASSETS.map((a) => { const c = data.candles[a][tf]; return c && c.length ? c[c.length - 1].time : 0; }));
  const since = last - days * 86400;
  return Object.fromEntries(ASSETS.map((a) => [a, normalizedSeries(data.candles[a][tf] || [], since)]));
}

// ------------------------------------------------------------------------------------------------ formatting

const pctCls = (v) => (!isNum(v) ? 'faint' : v > 0 ? 'up' : v < 0 ? 'down' : 'muted');
const P = (v, dp = 2) => (isNum(v) ? fmtPct(v, dp) : '—');
const rsiCls = (v) => (!isNum(v) ? 'faint' : v >= INSIGHT_RULES.rsiHigh ? 'hot' : v <= INSIGHT_RULES.rsiLow ? 'cold' : '');
const fundCls = (apr) => (!isNum(apr) ? 'faint' : apr >= INSIGHT_RULES.fundingHotApr || apr <= INSIGHT_RULES.fundingColdApr ? 'amber' : '');
function usdShort(v) {
  if (!isNum(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(0)}`;
}
const fund8 = (f) => (isNum(f) ? `${f > 0 ? '+' : f < 0 ? '\u2212' : ''}${Math.abs(f).toFixed(4)}%` : '—');
const signedPct = (v, dp = 2) => (isNum(v) ? `${v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(dp)}%` : '—');
const ago = (ms) => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 50 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const assetVar = (a) => `var(--a-${a.toLowerCase()})`;
const assetColor = (a) => cssVar(`--a-${a.toLowerCase()}`) || (MARKETS[a] && MARKETS[a].color) || chartColors().accent;

// ------------------------------------------------------------------------------------------------ pieces

function Spark({ values, tone }) {
  const vals = (values || []).filter(isNum);
  if (vals.length < 2) return html`<svg class="mk-spark" viewBox="0 0 120 30" aria-hidden="true"></svg>`;
  const step = Math.max(1, Math.floor(vals.length / 84));
  const v = vals.filter((_, i) => i % step === 0 || i === vals.length - 1);
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const span = hi - lo || 1;
  const W = 120;
  const H = 30;
  const d = v.map((x, i) => `${i ? 'L' : 'M'}${((i / (v.length - 1)) * W).toFixed(1)},${(H - 3 - ((x - lo) / span) * (H - 6)).toFixed(1)}`).join('');
  return html`<svg class=${`mk-spark ${tone}`} viewBox=${`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
    <path class="a" d=${`${d}L${W},${H}L0,${H}Z`} /><path class="l" d=${d} />
  </svg>`;
}

function TrendPill({ t }) {
  if (!t) return html`<span class="faint">—</span>`;
  return html`<span class=${`trend-pill t-${t.key}`} title=${`Trend score ${t.s >= 0 ? '+' : ''}${t.s.toFixed(2)} on a −1…+1 scale`}><${Icon} name=${TREND_ICON[t.key]} />${t.label}</span>`;
}

function RsiTrio({ rsi }) {
  return html`<span class="rsi-trio">${['1h', '4h', '1d'].map((tf) => {
    const v = rsi && rsi[tf];
    return html`<b class=${rsiCls(v)} key=${tf} title=${`RSI 14 on ${tf}${isNum(v) ? `: ${v.toFixed(1)}` : ''}`}>${isNum(v) ? v.toFixed(0) : '—'}</b>`;
  })}</span>`;
}

function RangeBar({ g, asset }) {
  if (!g) return html`<span class="faint">—</span>`;
  return html`<div class="rng" title=${`30-day range ${fmtPrice(asset, g.low)} – ${fmtPrice(asset, g.high)}`}>
    <div class="rng-track"><i style=${`left:${(Math.max(0, Math.min(1, g.pos)) * 100).toFixed(1)}%`}></i></div>
    <div class="rng-txt"><span title="From the 30-day high">${P(g.fromHigh, 1)}</span><span title="From the 30-day low">${P(g.fromLow, 1)}</span></div>
  </div>`;
}

function Market({ asset, size = 26 }) {
  const m = MARKETS[asset];
  return html`<div class="mk-mkt"><${Coin} asset=${asset} size=${size} /><div><b>${m.symbol}</b><span>${m.name}</span></div></div>`;
}

function ScreenerTable({ rows, pick }) {
  return html`<div class="tbl-wrap scr-wrap"><table class="tbl scr">
    <thead><tr>
      <th>Market</th><th class="r">Price</th><th class="r">24h</th><th class="r">7d</th><th class="r">30d</th>
      <th class="r" title="Delta funding per 8 hours, and the same rate as a simple yearly figure (× 3 × 365)">Funding 8h · APR</th>
      <th class="r" title="Open interest (USD)">Open int.</th><th class="r" title="24-hour turnover (USD)">Volume 24h</th>
      <th class="r" title="Annualized standard deviation of daily log returns over the last 30 completed days">Vol 30d</th>
      <th class="r" title="14-day average true range as a % of price — a typical day's range">ATR 1d</th>
      <th class="c" title="RSI 14 on the 1h, 4h and 1d charts">RSI 1h · 4h · 1d</th>
      <th title="EMA 20/50/200 alignment + Supertrend, blended across 15m–1d (higher timeframes weigh more)">Trend</th>
      <th title="Where price sits in its 30-day range: distance from the high and from the low">30d range</th>
      <th class="r">7 days</th>
    </tr></thead>
    <tbody>${rows.map((r) => html`<tr key=${r.asset} class="scr-row" tabindex="0" title=${`Open ${MARKETS[r.asset].symbol} in the terminal`}
        onClick=${() => pick(r.asset)} onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(r.asset); } }}>
      <td><${Market} asset=${r.asset} /></td>
      <td class="r num"><b class="scr-px">${fmtPrice(r.asset, r.price)}</b></td>
      <td class=${`r num ${pctCls(r.chg24h)}`}>${P(r.chg24h)}</td>
      <td class=${`r num ${pctCls(r.chg7d)}`}>${P(r.chg7d)}</td>
      <td class=${`r num ${pctCls(r.chg30d)}`}>${P(r.chg30d)}</td>
      <td class="r num"><div class="scr-2"><b class=${fundCls(r.fundingApr)}>${fund8(r.funding8h)}</b><span>${isNum(r.fundingApr) ? `${r.fundingApr.toFixed(1)}% APR` : 'APR —'}</span></div></td>
      <td class="r num">${usdShort(r.oiUsd)}</td>
      <td class="r num">${usdShort(r.volumeUsd)}</td>
      <td class="r num">${isNum(r.vol30d) ? `${(r.vol30d * 100).toFixed(0)}%` : '—'}</td>
      <td class="r num">${isNum(r.atrPct) ? `${(r.atrPct * 100).toFixed(2)}%` : '—'}</td>
      <td class="c"><${RsiTrio} rsi=${r.rsi} /></td>
      <td><${TrendPill} t=${r.trendAll} /></td>
      <td><${RangeBar} g=${r.range30} asset=${r.asset} /></td>
      <td class="r"><${Spark} values=${r.spark} tone=${pctCls(r.chg7d)} /></td>
    </tr>`)}</tbody>
  </table></div>`;
}

function ScreenerCards({ rows, pick }) {
  const kv = (label, value, cls = '') => html`<div><span>${label}</span><b class=${`num ${cls}`}>${value}</b></div>`;
  return html`<div class="scr-cards">${rows.map((r) => html`<button class="scr-card" key=${r.asset} onClick=${() => pick(r.asset)} aria-label=${`Open ${MARKETS[r.asset].symbol} in the terminal`}>
    <div class="scr-card-head">
      <${Market} asset=${r.asset} size=${28} />
      <div class="scr-card-px"><b class="num">${fmtPrice(r.asset, r.price)}</b><span class=${`num ${pctCls(r.chg24h)}`}>${P(r.chg24h)} · 24h</span></div>
    </div>
    <div class="scr-card-grid">
      ${kv('7d', P(r.chg7d), pctCls(r.chg7d))}${kv('30d', P(r.chg30d), pctCls(r.chg30d))}${kv('Funding APR', isNum(r.fundingApr) ? `${r.fundingApr.toFixed(1)}%` : '—', fundCls(r.fundingApr))}
      ${kv('Vol 30d', isNum(r.vol30d) ? `${(r.vol30d * 100).toFixed(0)}%` : '—')}${kv('ATR 1d', isNum(r.atrPct) ? `${(r.atrPct * 100).toFixed(2)}%` : '—')}${kv('Open int.', usdShort(r.oiUsd))}
    </div>
    <div class="scr-card-foot">
      <span class="scr-card-rsi"><span class="xs muted">RSI 1h·4h·1d</span><${RsiTrio} rsi=${r.rsi} /></span>
      <${TrendPill} t=${r.trendAll} />
    </div>
    <div class="scr-card-foot"><${RangeBar} g=${r.range30} asset=${r.asset} /><${Spark} values=${r.spark} tone=${pctCls(r.chg7d)} /></div>
  </button>`)}</div>`;
}

function MtfCell({ t, v, blend }) {
  const tip = t ? `${t.label} · score ${t.s >= 0 ? '+' : ''}${t.s.toFixed(2)}${isNum(v) ? ` · RSI ${v.toFixed(1)}` : ''}` : 'No data';
  return html`<div class=${`mtf-cell t-${t ? t.key : 'na'}${blend ? ' blend' : ''}`} title=${tip} role="cell">
    <span class="mtf-top"><${Icon} name=${TREND_ICON[t ? t.key : 'na']} /><span class="mtf-lbl">${t ? t.label : '—'}</span></span>
    <span class=${`mtf-rsi ${blend ? '' : rsiCls(v)}`}>${blend ? 'weighted' : `RSI ${isNum(v) ? v.toFixed(0) : '—'}`}</span>
  </div>`;
}

function MtfMatrix({ rows }) {
  return html`<div class="mtf" role="table" aria-label="Trend and RSI by timeframe">
    <div class="mtf-row mtf-head" role="row"><span></span>${SCREEN_TFS.map((tf) => html`<span key=${tf} role="columnheader">${tf}</span>`)}<span role="columnheader">Blend</span></div>
    ${rows.map((r) => html`<div class="mtf-row" role="row" key=${r.asset}>
      <span class="mtf-asset" role="rowheader"><${Coin} asset=${r.asset} size=${20} /><b>${r.asset}</b></span>
      ${SCREEN_TFS.map((tf) => html`<${MtfCell} key=${tf} t=${r.trend[tf]} v=${r.rsi[tf]} />`)}
      <${MtfCell} t=${r.trendAll} blend />
    </div>`)}
  </div>`;
}

function CorrHeat({ corr, betas }) {
  const A = corr.assets;
  const head = (a, side) => html`<span class=${`corr-h${side ? ' side' : ''}`} key=${a}><i style=${`background:${assetVar(a)}`}></i>${a}</span>`;
  return html`<div class="corr" role="table" aria-label="Correlation matrix">
    <div class="corr-row" role="row"><span></span>${A.map((a) => head(a))}</div>
    ${A.map((a, i) => html`<div class="corr-row" role="row" key=${a}>
      ${head(a, true)}
      ${A.map((b, j) => {
        const v = corr.matrix[i][j];
        if (i === j) return html`<span class="corr-c diag" key=${b}>${v == null ? '—' : '1'}</span>`;
        if (v == null) return html`<span class="corr-c na" key=${b}>—</span>`;
        return html`<span class=${`corr-c ${v >= 0 ? 'pos' : 'neg'}`} key=${b} style=${`--k:${Math.round(8 + Math.abs(v) * 50)}%`} title=${`${a} vs ${b}: ${v.toFixed(3)} over ${corr.days} daily returns`}>${v.toFixed(2)}</span>`;
      })}
    </div>`)}
    <div class="corr-row beta" role="row">
      <span class="corr-h side" title="Beta of daily returns vs BTC: 1.5 means a 1% BTC move has typically come with 1.5%">β vs BTC</span>
      ${A.map((a) => { const b = betas && betas[a]; return html`<span class="corr-b num" key=${a}>${b && isNum(b.beta) ? b.beta.toFixed(2) : '—'}</span>`; })}
    </div>
  </div>`;
}

function PerfChart({ series }) {
  const box = useRef(null);
  const ref = useRef({});
  const { themeKey } = useT();
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const fmt = (v) => signedPct(v, 1);
    const chart = L.createChart(box.current, { ...baseOptions(L, c), localization: { priceFormatter: fmt }, timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 2 } });
    const lines = {};
    for (const a of ASSETS) {
      lines[a] = chart.addSeries(L.LineSeries, { color: assetColor(a), lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerRadius: 3, priceFormat: { type: 'custom', formatter: fmt, minMove: 0.01 } });
    }
    lines[ASSETS[0]].createPriceLine({ price: 0, color: c.line, lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    chart.subscribeCrosshairMove((p) => {
      if (!p || p.time == null || !p.seriesData) { setHover(null); return; }
      const v = {};
      for (const a of ASSETS) { const d = p.seriesData.get(lines[a]); if (d && isNum(d.value)) v[a] = d.value; }
      setHover(Object.keys(v).length ? v : null);
    });
    ref.current = { chart, lines };
    return () => { chart.remove(); ref.current = {}; };
  }, [themeKey]);
  useEffect(() => {
    const r = ref.current;
    if (!r.chart) return;
    for (const a of ASSETS) r.lines[a].setData(series[a] || []);
    r.chart.timeScale().fitContent();
  }, [series, themeKey]);
  const last = (a) => { const s = series[a] || []; return s.length ? s[s.length - 1].value : null; };
  const order = ASSETS.slice().sort((a, b) => (last(b) ?? -1e9) - (last(a) ?? -1e9));
  return html`<div>
    <div class="perf-legend">${order.map((a) => {
      const v = hover ? hover[a] : last(a);
      return html`<span key=${a}><i style=${`background:${assetVar(a)}`}></i>${a}<b class=${`num ${pctCls(v)}`}>${signedPct(v)}</b></span>`;
    })}</div>
    <div class="mk-perf" ref=${box}></div>
  </div>`;
}

function Insights({ list }) {
  if (!list.length) return html`<${Empty} icon="insights" title="Nothing stands out">No crowded funding, stretched RSI or unusual correlation right now.<//>`;
  return html`<div class="mk-ins-list">${list.map((n) => html`<div class=${`mk-ins ${n.tone}`} key=${n.id}>
    <span class="mk-ins-ic"><${Icon} name=${n.icon} /></span><p>${n.text}</p>
  </div>`)}</div>`;
}

/** 7 × 24 heatmap of the average hourly range (weekday × IST hour) with take-aways. */
function MarketHours({ data, asset, stale }) {
  const st = useMemo(() => seasonOf(data), [data]);
  const notes = useMemo(() => (st ? seasonalityNotes(st) : []), [st]);
  if (!st || !st.count) return html`<${Empty} icon="schedule" title="No hourly history">Delta returned no 1-hour candles for ${MARKETS[asset].symbol}. Try Refresh.<//>`;
  const m = st.minute;
  const sc = heatScale(st);
  const k = (v) => Math.round(7 + sc.level(v) * 85);
  const hot = new Set(st.busiest);
  const cool = new Set(st.quietest);
  const sym = MARKETS[data.asset].symbol;
  const tip = (c) => `${WEEKDAYS[c.day][1]} ${hhmm(c.hour, m)}–${hhmm(c.hour + 1, m)} IST · average range ${rangePct(c.avg)} · ${c.n} candle${c.n === 1 ? '' : 's'}`;
  const main = notes.filter((n) => n.id !== 'meaning');
  const meaning = notes.find((n) => n.id === 'meaning');
  return html`<div class=${cx('mh-body', stale && 'stale')} aria-busy=${stale ? 'true' : 'false'}>
    <div class="mh-left">
      <div class="mh-scroll">
        <div class="mh-grid" role="table" aria-label=${`Average hourly range of ${sym} by weekday and hour, India time`} data-asset=${data.asset}>
          <div class="mh-row mh-head" role="row"><span class="mh-corner" role="columnheader">IST</span>${st.byHour.map((h) => html`<span key=${h.hour} role="columnheader" class=${cx('mh-h', hot.has(h.hour) && 'hot', cool.has(h.hour) && 'cool')} title=${`${hhmm(h.hour, m)}–${hhmm(h.hour + 1, m)} IST · average ${rangePct(h.avg)}`}>${String(h.hour).padStart(2, '0')}</span>`)}</div>
          ${st.cells.map((row, d) => html`<div class="mh-row" role="row" key=${d}>
            <span class=${cx('mh-day', d >= 5 && 'we')} role="rowheader">${WEEKDAYS[d][0]}</span>
            ${row.map((c) => (c.n
              ? html`<span key=${c.hour} role="cell" class="mh-cell" style=${`--k:${k(c.avg)}%`} title=${tip(c)} aria-label=${tip(c)}></span>`
              : html`<span key=${c.hour} role="cell" class="mh-cell na" title="No candles in this slot" aria-label="No data"></span>`))}
          </div>`)}
        </div>
      </div>
      <div class="mh-swipe" aria-hidden="true">Swipe the grid for all 24 hours →</div>
      <div class="mh-legend">
        <span>Quiet</span><i class="mh-ramp" aria-hidden="true"></i><span>Busy</span>
        <span class="mh-scale num" title=${`Colour scale from the quietest slot to the 92nd percentile; the single busiest slot averaged ${rangePct(sc.max)}`}>${rangePct(sc.lo)} → ${rangePct(sc.hi)}${sc.clipped ? '+' : ''} per hour</span>
        <span class="mh-key"><i class="hot"></i>busiest hours</span><span class="mh-key"><i class="cool"></i>quietest</span>
      </div>
      <p class="mk-note">Average high–low range of each 1-hour candle as a % of its open — last ${Math.round(st.days)} days of ${sym} (${st.count} candles), by weekday and hour in India time (IST, UTC+5:30).${m ? ` Delta’s hourly candles open at :${String(m).padStart(2, '0')} IST, so column “19” is 19:${String(m).padStart(2, '0')}–20:${String(m).padStart(2, '0')}.` : ''}</p>
    </div>
    <div class="mh-right">
      <div class="mk-ins-list">${main.map((n) => html`<div class=${`mk-ins ${n.tone}`} key=${n.id}><span class="mk-ins-ic"><${Icon} name=${n.icon} /></span><p>${n.text}</p></div>`)}</div>
      ${meaning && html`<p class="mk-note mh-mean">${meaning.text}</p>`}
    </div>
  </div>`;
}

// ------------------------------------------------------------------------------------------------ page

export default function Markets() {
  const s = useT();
  const [data, setData] = useState(CACHE);
  const [busy, setBusy] = useState(!CACHE);
  const [corrWin, setCorrWin] = useState(30);
  const [perfWin, setPerfWin] = useState(30);
  const [hourAsset, setHourAsset] = useState(() => (MARKETS[s.selected] ? s.selected : ASSETS[0]));
  const [hourly, setHourly] = useState(() => HOURLY[hourAsset] || null);
  const [hourBusy, setHourBusy] = useState(false);
  const alive = useRef(true);
  const wantHour = useRef(hourAsset);

  async function refreshHours(asset, force) {
    wantHour.current = asset;
    setHourBusy(true);
    try {
      const d = await loadHourly(asset, force);
      if (alive.current && wantHour.current === asset) setHourly(d);
    } finally {
      if (alive.current && wantHour.current === asset) setHourBusy(false);
    }
  }
  async function refresh(force) {
    setBusy(true);
    if (force) refreshHours(hourAsset, true);
    try {
      const d = await loadMarkets(force);
      if (alive.current) setData(d);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  useEffect(() => { alive.current = true; refresh(false); return () => { alive.current = false; }; }, []);
  useEffect(() => { refreshHours(hourAsset, false); }, [hourAsset]);

  const an = useMemo(() => (data ? analyze(data) : null), [data]);
  const rows = an ? liveRows(an.baseRows, s.tickers) : null;
  const fundKey = ASSETS.map((a) => { const t = s.tickers[a]; return t && isNum(t.funding) ? t.funding.toFixed(5) : '-'; }).join('|');
  const notes = useMemo(() => (an ? makeInsights({ rows, corr: an.corr30, betas: an.betas90 }) : []), [an, fundKey]);
  const perf = useMemo(() => (data ? perfSeries(data, perfWin) : null), [data, perfWin]);
  const pick = (a) => { selectAsset(a); location.hash = '#/'; };
  const corr = an ? (corrWin === 30 ? an.corr30 : an.corr90) : null;
  const betas = an ? (corrWin === 30 ? an.betas30 : an.betas90) : null;
  const loading = html`<${Empty} icon="hourglass_top" title="Loading market history…">Fetching 16 candle sets from Delta.<//>`;

  return html`<div class="mk">
    <div class="page-head">
      <div><h1 class="page-title">Markets</h1><p class="page-sub">Trend, volatility and correlation across the four perps — at a glance.</p></div>
      <div class="row gap-8 wrap">
        ${data && html`<span class="xs muted">Candles ${ago(data.at)} · prices live</span>`}
        ${data && data.source === 'simulated' && html`<${Badge} tone="amber" icon="cloud_off">Simulated<//>`}
        ${data && data.source === 'partial' && html`<${Badge} tone="amber" icon="warning">Partial data<//>`}
        <${Button} size="sm" icon="refresh" loading=${busy} onClick=${() => refresh(true)}>Refresh<//>
      </div>
    </div>
    ${data && data.source === 'simulated' && html`<div class="callout warn mk-gap"><${Icon} name="cloud_off" /><span>Delta’s market data is unreachable, so this page is showing <b>simulated candles</b> — the layout works, the numbers are not real. Refresh when you are back online.</span></div>`}
    ${data && data.source === 'partial' && html`<div class="callout warn mk-gap"><${Icon} name="warning" /><span>Some history didn’t load (${data.failed.join(', ')}) — those cells show “—”. <button class="btn btn-xs btn-line" onClick=${() => refresh(true)}>Retry</button></span></div>`}

    <${Panel} title="Screener" icon="table_rows" class="mk-gap" action=${html`<span class="xs muted hide-sm">Click a market to open it in the terminal</span>`}>
      ${rows ? html`<${ScreenerTable} rows=${rows} pick=${pick} /><${ScreenerCards} rows=${rows} pick=${pick} />` : loading}
    <//>

    <div class="grid">
      <div class="s5"><${Panel} title="Insights" icon="insights" class="mk-fill">
        <div class="panel-body">${an ? html`<${Insights} list=${notes} />` : loading}</div>
      <//></div>
      <div class="s7"><${Panel} title="Relative performance" icon="show_chart" class="mk-fill" action=${html`<${Seg} options=${[{ value: 7, label: '7D' }, { value: 30, label: '30D' }, { value: 90, label: '90D' }]} value=${perfWin} onChange=${setPerfWin} />`}>
        <div class="panel-body">${perf ? html`<${PerfChart} series=${perf} />` : loading}
          <p class="mk-note">% change since the start of the window, on ${PERF[perfWin]} closes — who led and who lagged.</p></div>
      <//></div>
      <div class="s7"><${Panel} title="Trend by timeframe" icon="stacked_line_chart" class="mk-fill">
        <div class="panel-body">${rows ? html`<${MtfMatrix} rows=${rows} />` : loading}
          <p class="mk-note">Each cell: EMA 20/50/200 alignment + Supertrend (10, 3) on that timeframe, with RSI 14 (amber at ≥ 70 or ≤ 30). Blend weighs 1d most.</p></div>
      <//></div>
      <div class="s5"><${Panel} title="Correlation & beta" icon="link" class="mk-fill" action=${html`<${Seg} options=${[{ value: 30, label: '30D' }, { value: 90, label: '90D' }]} value=${corrWin} onChange=${setCorrWin} />`}>
        <div class="panel-body">${corr ? html`<${CorrHeat} corr=${corr} betas=${betas} />` : loading}
          <p class="mk-note">Correlation of daily log returns over ${corrWin} completed days. Near 1: they move together, so long both is one bet. Near 0: independent. Negative: they offset.</p></div>
      <//></div>
      <div class="s12"><${Panel} title="When the market moves" icon="schedule" class="mh" action=${html`<div class="row gap-8 mh-act">
          ${hourly && hourly.asset === hourAsset && hourly.source === 'simulated' && html`<${Badge} tone="amber" icon="cloud_off">Simulated<//>`}
          ${hourly && hourly.asset === hourAsset && hourly.source === 'short' && html`<${Badge} tone="amber" icon="warning">Shorter history<//>`}
          <${Seg} options=${ASSETS.map((a) => ({ value: a, label: a }))} value=${hourAsset} onChange=${setHourAsset} />
        </div>`}>
        <div class="panel-body">${hourly
          ? html`<${MarketHours} data=${hourly} asset=${hourAsset} stale=${hourBusy || hourly.asset !== hourAsset} />`
          : html`<${Empty} icon="hourglass_top" title="Loading 30 days of hourly candles…">Average range by weekday and hour, in India time.<//>`}</div>
      <//></div>
    </div>
    <p class="mk-foot">Vol = annualized standard deviation of daily log returns. ATR = 14-day average true range ÷ price. Funding APR = 8-hour rate × 3 × 365 (simple, not compounded). Research only — not financial advice.</p>
  </div>`;
}
