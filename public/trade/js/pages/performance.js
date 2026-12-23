// Performance: equity curve with its underwater (drawdown) chart, daily P&L, calendar, a Monte Carlo "risk lab" (what your
// next trades could look like, Kelly sizing, SQN), edge by source / asset / side, and a journal with CSV export.
import { html, useState, useMemo, useEffect, useRef, useWidth } from '../../../js/lib/ui.js';
import { useT } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Empty, Pnl, Coin } from '../kit.js';
import { MiniChart, LC, baseOptions } from '../components/chart.js';
import { tradeStats, dailyPnl, timingStats, sourceLabel } from '../core/stats.js';
import { fmtUsd, fmtPrice } from '../core/markets.js';
import { fmtR } from '../components/tables.js';
import { chartColors, alpha } from '../theme.js';
import { riskLab, riskMeaning, drawdownSeries, drawdownMeaning, closedTrades, pctText, probText, riskText } from '../core/risklab.js';
import { MistakesPanel } from '../components/coach-panel.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function equityPoints(rows, mode, stats, startEq) {
  let out = (rows || []).filter((r) => (r.mode || 'paper') === mode).map((r) => ({ time: String(r.date).slice(0, 10), value: Number(r.equity) }));
  if (out.length < 2 && stats.curve.length) {
    const by = {};
    for (const c of stats.curve) by[String(c.time).slice(0, 10)] = c.equity;
    out = Object.entries(by).map(([time, value]) => ({ time, value }));
    if (startEq) out.unshift({ time: day(Date.parse(out[0].time) - 864e5), value: startEq });
  }
  const m = new Map();
  for (const p of out) if (Number.isFinite(p.value) && /^\d{4}-\d{2}-\d{2}$/.test(p.time)) m.set(p.time, r2(p.value));
  return [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([time, value]) => ({ time, value }));
}

function Kpi({ label, value, foot, tone }) {
  return html`<div class="panel kpi"><span class="label">${label}</span><div class=${`v ${tone || ''}`}>${value}</div>${foot && html`<div class="f">${foot}</div>`}</div>`;
}

function Calendar({ daily }) {
  const today = new Date();
  const dow = (today.getUTCDay() + 6) % 7;
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()) - (dow + 28) * 864e5;
  const cells = [];
  const vals = [];
  for (let i = 0; i < 35; i++) {
    const t = start + i * 864e5;
    const d = day(t);
    const future = t > Date.now();
    const v = daily[d] || 0;
    if (!future) vals.push(Math.abs(v));
    cells.push({ d, v, future, n: new Date(t).getUTCDate() });
  }
  const max = Math.max(1, ...vals);
  const c = chartColors();
  return html`<div>
    <div class="heat heat-head">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((x, i) => html`<span key=${i}>${x}</span>`)}</div>
    <div class="heat">${cells.map((cell) => {
      const a = cell.v ? 0.18 + 0.62 * Math.min(1, Math.abs(cell.v) / max) : 0;
      const bg = cell.future ? 'transparent' : cell.v > 0 ? alpha(c.up, a) : cell.v < 0 ? alpha(c.down, a) : '';
      return html`<div key=${cell.d} style=${bg ? `background:${bg}` : ''} title=${cell.future ? '' : `${cell.d}: ${fmtUsd(cell.v, { sign: true })}`}>${cell.future ? '' : cell.n}</div>`;
    })}</div>
  </div>`;
}

function Breakdown({ title, icon, groups, label = (k) => k }) {
  const rows = Object.entries(groups).sort((a, b) => b[1].pnl - a[1].pnl);
  const max = Math.max(1, ...rows.map(([, g]) => Math.abs(g.pnl)));
  return html`<${Panel} title=${title} icon=${icon}>
    ${rows.length ? html`<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th></th><th class="r">Trades</th><th class="r">Win rate</th><th class="r">P&L</th><th style="width:28%"></th></tr></thead>
      <tbody>${rows.map(([k, g]) => html`<tr key=${k}>
        <td>${label(k)}</td><td class="r num">${g.trades}</td><td class="r num">${Math.round(g.winRate * 100)}%</td>
        <td class="r"><${Pnl} value=${g.pnl} /></td>
        <td><div class=${`bar-mini ${g.pnl >= 0 ? 'up' : 'down'}`}><i style=${`width:${(Math.abs(g.pnl) / max) * 100}%`}></i></div></td>
      </tr>`)}</tbody>
    </table></div>` : html`<${Empty} icon="leaderboard" title="No closed trades yet" />`}
  <//>`;
}

function TimeBars({ groups }) {
  const max = Math.max(1, ...groups.map((g) => Math.abs(g.pnl)));
  return html`<div class="tbars">${groups.map((g) => html`<div class="tbar" key=${g.label} title=${`${g.name}: ${fmtUsd(g.pnl, { sign: true })} · ${g.trades} trade${g.trades === 1 ? '' : 's'} · ${Math.round(g.winRate * 100)}% winners`}>
    <div class="tbar-col"><i class=${g.pnl >= 0 ? 'up' : 'down'} style=${`height:${g.trades ? Math.max(3, (Math.abs(g.pnl) / max) * 100) : 0}%`}></i></div>
    <span>${g.label}</span><b class=${`num ${g.pnl > 0 ? 'up' : g.pnl < 0 ? 'down' : 'faint'}`}>${g.trades ? fmtUsd(g.pnl, { dp: 0, sign: true }) : '—'}</b>
  </div>`)}</div>`;
}

function Timing({ plans }) {
  const t = useMemo(() => timingStats(plans), [plans]);
  const st = t.streaks;
  return html`<${Panel} title="When you trade best" icon="schedule" action=${html`<span class="xs muted">by entry time · your local timezone</span>`}>
    ${t.trades ? html`<div class="panel-body timing">
      <div><div class="label">By weekday</div><${TimeBars} groups=${t.byDay} /></div>
      <div><div class="label">By time of day</div><${TimeBars} groups=${t.bySession} /></div>
      <div><div class="label">By holding time</div><${TimeBars} groups=${t.byHold} /></div>
      <div class="timing-notes">
        <div class="streaks">
          ${st.current && html`<${Badge} tone=${st.current.kind === 'win' ? 'up' : 'down'}>${st.current.count} ${st.current.kind === 'win' ? 'win' : 'loss'}${st.current.count === 1 ? '' : st.current.kind === 'win' ? 's' : 'es'} in a row<//>`}
          <${Badge}>Best streak ${st.longestWin}<//><${Badge}>Worst streak ${st.longestLoss}<//>
        </div>
        ${t.notes.length ? html`<ul>${t.notes.map((n) => html`<li key=${n}>${n}</li>`)}</ul>` : html`<p class="small muted mt-8">Take-aways appear once each bucket has at least three trades.</p>`}
      </div>
    </div>` : html`<${Empty} icon="schedule" title="No closed trades yet">See which days, hours and holding times make (or lose) you money.<//>`}
  <//>`;
}

// ------------------------------------------------------------------------------------------------ drawdown & risk lab

const MINUS = '\u2212';
const fmtDay = (t) => (t == null ? '—' : new Date(typeof t === 'number' ? (t < 1e11 ? t * 1000 : t) : Date.parse(t)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }));
const daysText = (d) => (!(d >= 1) ? 'under a day' : `${Math.round(d)} day${Math.round(d) === 1 ? '' : 's'}`);
const ddText = (dd) => (dd > 0 ? `${MINUS}${pctText(dd)}` : '0%');
const signedPct = (x) => `${x > 0 ? '+' : x < 0 ? MINUS : ''}${pctText(Math.abs(x))}`;
const HORIZONS = [{ value: 50, label: '50' }, { value: 100, label: '100' }, { value: 250, label: '250' }];

/**
 * Equity points for the underwater chart, as unix seconds: rebuilt trade by trade from the paper start (so it matches
 * the Max drawdown card), otherwise the daily equity curve.
 */
function ddPointsFor(stats, startEq, curve) {
  const byTrade = startEq > 0 && stats.curve.length > 0;
  const raw = byTrade
    ? [{ time: Date.parse(stats.curve[0].time) / 1000 - 86400, value: startEq }, ...stats.curve.map((c) => ({ time: Date.parse(c.time) / 1000, value: c.equity }))]
    : curve.map((p) => ({ time: Date.parse(p.time) / 1000, value: p.value }));
  const m = new Map();
  for (const p of raw) if (Number.isFinite(p.time) && Number.isFinite(p.value)) m.set(Math.floor(p.time), r2(p.value));
  return { basis: byTrade ? 'trades' : 'daily', points: [...m.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value })) };
}

/** Lightweight-charts area of the drawdown (% below the running peak), with the deepest point marked. */
function UnderwaterChart({ dd, height = 140 }) {
  const box = useRef(null);
  const ref = useRef({});
  const { themeKey } = useT();
  const key = JSON.stringify(dd.series);
  useEffect(() => {
    const L = LC();
    if (!L || !box.current) return undefined;
    const c = chartColors();
    const fmt = (v) => `${v < -0.004 ? MINUS : ''}${Math.abs(v).toFixed(1)}%`;
    const chart = L.createChart(box.current, { ...baseOptions(L, c), height, autoSize: true, handleScroll: false, handleScale: false, localization: { priceFormatter: fmt }, timeScale: { borderVisible: false, timeVisible: false, rightOffset: 2, fixLeftEdge: true, fixRightEdge: true } });
    const s = chart.addSeries(L.AreaSeries, { lineColor: c.down, topColor: alpha(c.down, 0.04), bottomColor: alpha(c.down, 0.3), lineWidth: 1.5, priceLineVisible: false, lastValueVisible: true, invertFilledArea: true, priceFormat: { type: 'custom', minMove: 0.01, formatter: fmt } });
    s.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.14 } });
    ref.current = { chart, s, c, L, markers: null, line: null };
    return () => { chart.remove(); ref.current = {}; };
  }, [themeKey]);
  useEffect(() => {
    const r = ref.current;
    if (!r.chart) return;
    r.s.setData(dd.series.map((p) => ({ time: p.time, value: Math.round(p.value * 1e5) / 1e3 })));
    if (r.line) { try { r.s.removePriceLine(r.line); } catch { /* disposed */ } r.line = null; }
    const deep = dd.max.dd > 0 && dd.max.at != null;
    if (deep) r.line = r.s.createPriceLine({ price: -dd.max.dd * 100, color: alpha(r.c.down, 0.55), lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    if (r.L.createSeriesMarkers) {
      const mk = deep ? [{ time: dd.max.at, position: 'belowBar', color: r.c.down, shape: 'circle', size: 0.7, text: `Max ${ddText(dd.max.dd)}` }] : [];
      if (r.markers) r.markers.setMarkers(mk); else r.markers = r.L.createSeriesMarkers(r.s, mk);
    }
    r.chart.timeScale().fitContent();
  }, [key, themeKey]);
  return html`<div class="dd-chart" ref=${box} style=${`height:${height}px`}></div>`;
}

function DrawdownPanel({ dd, basis }) {
  const has = dd.points >= 2;
  const m = dd.max;
  const cur = dd.current;
  const stat = (label, value, foot, tone = '') => html`<div class="dd-stat"><span class="label">${label}</span><b class=${`num ${tone}`}>${value}</b><small>${foot}</small></div>`;
  return html`<${Panel} title="Drawdown" icon="trending_down" class="mk-fill dd" action=${html`<span class="xs muted">${basis === 'trades' ? 'below the peak · closed trades' : 'below the peak · daily equity'}</span>`}>
    ${has ? html`<div class="panel-body dd-body">
      <${UnderwaterChart} dd=${dd} />
      <div class="dd-stats">
        ${stat('Max drawdown', ddText(m.dd), m.dd > 0 ? `${fmtDay(m.peakAt)} → ${fmtDay(m.at)} · ${m.recovered ? `back in ${daysText(m.recoveryDays)}` : 'not recovered yet'}` : 'never below a peak', m.dd > 0 ? 'down' : '')}
        ${stat('Now', ddText(cur.dd), cur.dd > 0 ? `needs +${pctText(cur.toRecover)} to get back` : 'at a new high', cur.dd > 0 ? 'down' : 'up')}
        ${stat('Days since peak', cur.underwater ? String(Math.floor(cur.daysSincePeak)) : '0', cur.underwater ? `peak ${fmtUsd(cur.peak, { dp: 0 })} on ${fmtDay(cur.peakAt)}` : 'you’re at the peak')}
        ${stat('Longest dip', dd.longest.days > 0 ? daysText(dd.longest.days) : '—', dd.longest.days > 0 ? `${fmtDay(dd.longest.from)} → ${dd.longest.ongoing ? 'still below' : fmtDay(dd.longest.to)}` : 'no dips yet')}
      </div>
      <p class="mk-note dd-note">${drawdownMeaning(dd)}</p>
    </div>` : html`<${Empty} icon="trending_down" title="No drawdowns to chart yet">The underwater chart — how far you are below your best equity — appears after your first closed trades.<//>`}
  <//>`;
}

/** Round axis steps (1, 2, 5 × 10ⁿ) covering lo…hi with about `count` ticks. */
function niceTicks(lo, hi, count = 4) {
  const span = hi - lo;
  if (!(span > 0)) return { ticks: [lo], step: 1 };
  const mag = 10 ** Math.floor(Math.log10(span / count));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => span / s <= count + 0.5) || 10 * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
  return { ticks: out, step };
}
function usdAxis(step) {
  return (v) => {
    const a = Math.abs(v);
    const body = a >= 1e6 ? `${(a / 1e6).toFixed(step >= 1e5 ? 1 : 2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(step >= 1000 ? 0 : step >= 100 ? 1 : 2)}K` : a.toFixed(0);
    return `${v < 0 ? MINUS : ''}$${body}`;
  };
}

/** SVG fan chart of the Monte Carlo percentile bands (values are multiples of today's equity). */
function FanChart({ mc, start }) {
  const [ref, w] = useWidth(640);
  const [hover, setHover] = useState(null);
  const W = Math.max(260, w);
  const H = W < 520 ? 210 : 250;
  const M = { l: W < 520 ? 48 : 56, r: 10, t: 12, b: 24 };
  const N = mc.trades;
  const money = start > 0;
  let lo = 1;
  let hi = 1;
  for (const b of mc.bands) { lo = Math.min(lo, b.p5); hi = Math.max(hi, b.p95); }
  const pad = (hi - lo) * 0.06 || 0.02;
  lo = Math.max(0, lo - pad);
  hi += pad;
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const x = (t) => M.l + (t / N) * iw;
  const y = (v) => M.t + (1 - (v - lo) / (hi - lo)) * ih;
  const f1 = (n) => n.toFixed(1);
  const line = (k) => mc.bands.map((b, i) => `${i ? 'L' : 'M'}${f1(x(b.t))},${f1(y(b[k]))}`).join('');
  const area = (a, b) => `${line(a)}${mc.bands.slice().reverse().map((p) => `L${f1(x(p.t))},${f1(y(p[b]))}`).join('')}Z`;
  const ax = money ? niceTicks(lo * start, hi * start, 4) : niceTicks((lo - 1) * 100, (hi - 1) * 100, 4);
  const ticks = ax.ticks.map((v) => ({ v: money ? v / start : 1 + v / 100, label: money ? usdAxis(ax.step)(v) : `${v > 0 ? '+' : v < 0 ? MINUS : ''}${Math.abs(v).toFixed(ax.step >= 1 ? 0 : 1)}%` }));
  const xt = (W < 520 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1]).map((k) => Math.round(k * N));
  const val = (v) => (money ? fmtUsd(v * start, { dp: 0 }) : signedPct(v - 1));
  const hb = hover != null ? mc.bands[hover] : null;
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = Math.round(((e.clientX - r.left - M.l) / iw) * N);
    setHover(t >= 0 && t <= N ? t : null);
  };
  const ruinY = 1 - mc.ruinAt;
  return html`<div class="rl-fan" ref=${ref}>
    <svg width=${W} height=${H} viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${`Fan chart: ${mc.paths} simulated equity paths over your next ${N} trades`} onPointerMove=${onMove} onPointerLeave=${() => setHover(null)}>
      ${ticks.map((t) => html`<g key=${`y${t.v}`}><line class="rl-grid" x1=${M.l} x2=${W - M.r} y1=${f1(y(t.v))} y2=${f1(y(t.v))} /><text x=${M.l - 8} y=${f1(y(t.v) + 4)} text-anchor="end">${t.label}</text></g>`)}
      ${xt.map((t) => html`<text key=${`x${t}`} x=${f1(x(t))} y=${H - 6} text-anchor=${t === 0 ? 'start' : t === N ? 'end' : 'middle'}>${t === 0 ? 'now' : t === N ? `${t} trades` : t}</text>`)}
      <path class="rl-b90" d=${area('p95', 'p5')} />
      <path class="rl-b50" d=${area('p75', 'p25')} />
      ${ruinY >= lo && html`<g><line class="rl-ruin" x1=${M.l} x2=${W - M.r} y1=${f1(y(ruinY))} y2=${f1(y(ruinY))} /><text class="rl-ruin-t" x=${W - M.r - 4} y=${f1(y(ruinY) - 5)} text-anchor="end">equity halved</text></g>`}
      <line class="rl-start" x1=${M.l} x2=${W - M.r} y1=${f1(y(1))} y2=${f1(y(1))} />
      <path class="rl-med" d=${line('p50')} />
      ${hb && html`<g><line class="rl-hover" x1=${f1(x(hb.t))} x2=${f1(x(hb.t))} y1=${M.t} y2=${H - M.b} /><circle class="rl-dot" cx=${f1(x(hb.t))} cy=${f1(y(hb.p50))} r="3.5" /></g>`}
    </svg>
    ${hb && html`<div class="rl-tip" style=${x(hb.t) > W / 2 ? `right:${Math.round(W - x(hb.t) + 12)}px` : `left:${Math.round(x(hb.t) + 12)}px`}>
      <b>${hb.t ? `After ${hb.t} trade${hb.t === 1 ? '' : 's'}` : 'Today'}</b>
      <span>Median <b class="num">${val(hb.p50)}</b></span>
      <span>Middle half <b class="num">${val(hb.p25)} – ${val(hb.p75)}</b></span>
      <span>9 in 10 runs <b class="num">${val(hb.p5)} – ${val(hb.p95)}</b></span>
    </div>`}
  </div>`;
}

/** ¼ / ½ / full Kelly on one scale, with a pin for your risk per trade. */
function KellyScale({ k, riskPct }) {
  if (!k || !k.edge || k.noLosses) return null;
  const you = (Number(riskPct) || 0) / 100;
  const max = Math.max(k.full, you) * 1.18 || 0.01;
  const at = (v) => Math.min(100, (v / max) * 100);
  const p = (v) => `${at(v).toFixed(2)}%`;
  const gapQH = at(k.half) - at(k.quarter);
  const gapHF = at(k.full) - at(k.half);
  return html`<div class="rl-ks" aria-hidden="true">
    <div class=${`rl-ks-you${at(you) < 7 ? ' l' : at(you) > 93 ? ' r' : ''}`} style=${`left:${p(you)}`}>You ${riskText(riskPct)}</div>
    <div class="rl-ks-track">
      <i class="z1" style=${`left:0;width:${p(k.quarter)}`}></i>
      <i class="z2" style=${`left:${p(k.quarter)};width:${(gapQH).toFixed(2)}%`}></i>
      <i class="z3" style=${`left:${p(k.half)};width:${(gapHF).toFixed(2)}%`}></i>
      <i class="z4" style=${`left:${p(k.full)};right:0`}></i>
      <b style=${`left:${p(you)}`}></b>
    </div>
    <div class="rl-ks-lab">
      <span style=${`left:${p(k.quarter)}`}>¼${gapQH >= 16 ? ` · ${pctText(k.quarter)}` : ''}</span>
      ${gapQH >= 9 && gapHF >= 9 && html`<span style=${`left:${p(k.half)}`}>½</span>`}
      <span class="end" style=${`left:${p(k.full)}`}>Full · ${pctText(k.full)}</span>
    </div>
  </div>`;
}

function RiskLab({ lab, horizon, setHorizon, start }) {
  const action = html`<div class="row gap-6 rl-act"><span class="xs muted">Next</span><${Seg} options=${HORIZONS} value=${horizon} onChange=${setHorizon} /><span class="xs muted">trades</span></div>`;
  if (!lab.enough) {
    const unsized = lab.reason === 'unsized';
    return html`<${Panel} title="Risk lab" icon="science" class="rl" action=${action}>
      <${Empty} icon="science" title=${unsized ? 'Risk lab needs trade sizes' : `Risk lab unlocks at ${lab.minTrades} closed trades`}>
        ${unsized
          ? 'These trades have no planned risk ($) or equity history, so their results can’t be turned into a share of your account yet.'
          : `You have ${lab.n} so far — ${lab.need} more to go. With fewer trades a simulation would mostly echo luck. Paper trades count too.`}
      <//>
      ${!unsized && html`<div class="rl-progress"><div class="meter"><i style=${`width:${Math.round((lab.n / lab.minTrades) * 100)}%`}></i></div><span class="xs muted num">${lab.n} / ${lab.minTrades}</span></div>`}
    <//>`;
  }
  const mc = lab.mc;
  const f = mc.final;
  const money = start > 0;
  const val = (v) => (money ? fmtUsd(v * start, { dp: 0 }) : signedPct(v - 1));
  const band = lab.sqnBand;
  const src = lab.source === 'equity' ? 'each as a % of your equity at the time'
    : lab.source === 'r' ? `each as its R-multiple × your ${riskText(lab.riskPct)} risk (no equity history)` : `as % of equity where known, otherwise R × your ${riskText(lab.riskPct)} risk`;
  const stat = (label, value, foot, tone = '') => html`<div class="rl-stat"><span class="label">${label}</span><b class=${`num ${tone}`}>${value}</b><small>${foot}</small></div>`;
  const toneOf = (p, warn, bad) => (p >= bad ? 'down' : p >= warn ? 'amber' : '');
  return html`<${Panel} title="Risk lab" icon="science" class="rl" action=${action}>
    <div class="panel-body rl-body">
      <div class="rl-main">
        <div class="rl-legend">
          <span><i class="sw med"></i>Median</span><span><i class="sw b50"></i>Middle half of runs</span><span><i class="sw b90"></i>9 in 10 runs</span><span><i class="sw start"></i>Today</span>
        </div>
        <${FanChart} mc=${mc} start=${start} />
        <div class="rl-stats">
          ${stat(`Median after ${mc.trades}`, val(f.p50), money ? `${signedPct(f.p50 - 1)} · 9 in 10: ${val(f.p5)} – ${val(f.p95)}` : `9 in 10: ${val(f.p5)} to ${val(f.p95)}`, f.p50 >= 1 ? 'up' : 'down')}
          ${stat('A 20% drawdown', probText(mc.pDrawdown), `of runs · typical worst dip ${ddText(mc.maxDd.p50)}`, toneOf(mc.pDrawdown, 0.2, 0.5))}
          ${stat('Ending below today', probText(mc.pBelowStart), `of runs, after ${mc.trades} trades`, toneOf(mc.pBelowStart, 0.25, 0.5))}
          ${stat('Risk of ruin', probText(mc.riskOfRuin), 'equity halves at some point', toneOf(mc.riskOfRuin, 0.01, 0.05))}
        </div>
      </div>
      <div class="rl-side">
        <div class=${`rl-card t-${lab.advice.tone}`}>
          <div class="rl-card-h"><${Icon} name="percent" /><b>Position size · Kelly</b>
            <span class="xs muted num">${lab.winRate != null ? `${Math.round(lab.winRate * 100)}% winners` : ''}${Number.isFinite(lab.payoff) ? ` · payoff ${lab.payoff.toFixed(2)}${lab.payoffUnit === 'R' ? '' : ' ($)'}` : ''}</span></div>
          <p>${lab.advice.text}</p>
          <${KellyScale} k=${lab.kelly} riskPct=${lab.riskPct} />
        </div>
        <div class="rl-card">
          <div class="rl-card-h"><${Icon} name="speed" /><b>System quality (SQN)</b>
            ${band && html`<${Badge} tone=${band.tone}>${band.label}<//>`}</div>
          <div class="rl-sqn"><b class="num">${lab.sqn != null ? lab.sqn.toFixed(2) : '—'}</b>
            <p>${band ? band.text : 'Needs trades with a planned risk ($) to score.'} <span class="muted">SQN = √trades × average R ÷ its spread (up to 100 trades).</span></p></div>
          <div class="rl-mini">
            <span>Avg win <b class="num up">${fmtR(lab.avgWinR)}</b></span>
            <span>Avg loss <b class="num down">${fmtR(lab.avgLossR)}</b></span>
            <span>Longest losing streak <b class="num">${lab.streaks.longestLoss}</b></span>
          </div>
        </div>
        <div class="callout info rl-mean"><${Icon} name="info" /><span><b>What this means:</b> ${riskMeaning(lab)}</span></div>
      </div>
    </div>
    <p class="rl-foot">${mc.paths.toLocaleString('en-US')} runs of your next ${mc.trades} trades, each drawn at random from your ${lab.samples} closed trades (${src}). Same trades, same picture. It assumes the future looks like your past — markets don’t promise that. Not investment advice.</p>
  <//>`;
}

function Journal({ plans, mode }) {
  const rows = plans.filter((p) => p.status === 'closed' || (p.status === 'cancelled' && Number(p.realized_pnl)))
    .sort((a, b) => String(b.closed_at).localeCompare(String(a.closed_at)));
  function csv() {
    const head = ['closed_at', 'opened_at', 'asset', 'side', 'source', 'author', 'entry', 'exit', 'contracts', 'leverage', 'risk_usd', 'r_multiple', 'realized_pnl_usd', 'fees_usd', 'hedge_pnl_usd', 'close_reason', 'mode'];
    const q = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = rows.map((p) => [p.closed_at, p.opened_at, p.asset, p.side, p.source, p.author, p.entry_fill, p.exit_price, p.size_contracts, p.leverage, p.risk_usd,
      p.risk_usd > 0 ? r2((Number(p.realized_pnl) || 0) / p.risk_usd) : '', p.realized_pnl, p.fees, p.hedge && p.hedge.pnl != null ? p.hedge.pnl : '', p.close_reason, p.mode].map(q).join(','));
    const blob = new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `artha-trade-journal-${mode}-${day(Date.now())}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  return html`<${Panel} title="Trade journal" icon="menu_book" action=${html`<${Button} size="xs" icon="download" disabled=${!rows.length} onClick=${csv}>Export CSV<//>`}>
    ${rows.length ? html`<div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>Closed</th><th>Market</th><th>Side</th><th>Source</th><th class="r">Entry</th><th class="r">Exit</th><th class="r">R</th><th class="r">P&L</th><th>Outcome</th></tr></thead>
      <tbody>${rows.slice(0, 120).map((p) => {
        const R = p.risk_usd > 0 ? (Number(p.realized_pnl) || 0) / p.risk_usd : null;
        return html`<tr key=${p.id}>
          <td class="small text2">${new Date(p.closed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
          <td><div class="row gap-8"><${Coin} asset=${p.asset} size=${20} /><b>${p.asset}</b></div></td>
          <td><${Badge} tone=${p.side === 'long' ? 'up' : 'down'}>${p.side}<//></td>
          <td class="small text2">${p.author ? `@${p.author}` : sourceLabel(p.source)}</td>
          <td class="r num">${fmtPrice(p.asset, p.entry_fill)}</td>
          <td class="r num">${fmtPrice(p.asset, p.exit_price)}</td>
          <td class=${`r num ${R > 0 ? 'up' : R < 0 ? 'down' : ''}`}>${fmtR(R)}</td>
          <td class="r"><${Pnl} value=${p.realized_pnl} />${p.hedge && p.hedge.pnl != null ? html`<div class="xs muted">hedge ${fmtUsd(p.hedge.pnl, { sign: true })}</div>` : ''}</td>
          <td class="small text2">${String(p.close_reason || p.status).replace(/_/g, ' ')}</td>
        </tr>`;
      })}</tbody>
    </table></div>` : html`<${Empty} icon="menu_book" title="Your journal is empty">Closed trades land here with their R-multiple and outcome.<//>`}
  <//>`;
}

export default function Performance() {
  const s = useT();
  const st = s.settings || {};
  const [mode, setMode] = useState(st.mode === 'live' ? 'live' : 'paper');
  const plans = useMemo(() => s.plans.filter((p) => (p.mode || 'paper') === mode), [s.plans, mode]);
  const startEq = mode === 'paper' ? Number(st.paper_start_equity) || 0 : 0;
  const stats = useMemo(() => tradeStats(plans, { startEquity: startEq }), [plans, startEq]);
  const daily = useMemo(() => dailyPnl(plans), [plans]);
  const curve = useMemo(() => equityPoints(s.equity, mode, stats, startEq), [s.equity, mode, stats]);
  const bars = Object.entries(daily).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-45)
    .map(([time, v]) => ({ time, value: r2(v) }));
  const pf = stats.profitFactor === Infinity ? '∞' : stats.profitFactor.toFixed(2);
  const fx = Number(st.fx_usd_inr) || 88;
  // Risk lab + drawdown: recomputed only when the closed trades (or the inputs) change, not on every price tick.
  const riskPct = Number((st.risk || {}).risk_pct) || 1;
  const [horizon, setHorizon] = useState(100);
  const sig = closedTrades(plans).map((p) => `${p.id}:${p.realized_pnl}:${p.risk_usd}:${p.closed_at}`).join('|');
  const liveRows = mode === 'live' ? (s.equity || []).filter((r) => (r.mode || 'paper') === 'live') : null;
  const liveKey = liveRows ? liveRows.map((r) => `${r.date}:${r.equity}`).join('|') : '';
  const lab = useMemo(() => riskLab(plans, { startEquity: startEq, equityHistory: liveRows, riskPct, trades: horizon }), [sig, startEq, riskPct, horizon, liveKey]);
  const labStart = startEq > 0 ? startEq + stats.totalPnl : liveRows && liveRows.length ? Number(liveRows[liveRows.length - 1].equity) || 0 : 0;
  const ddIn = startEq > 0 && stats.curve.length ? '' : JSON.stringify(curve);
  const dd = useMemo(() => { const d = ddPointsFor(stats, startEq, curve); return { basis: d.basis, ...drawdownSeries(d.points, { now: Date.now() }) }; }, [sig, startEq, ddIn]);
  return html`<div>
    <div class="page-head">
      <div><h1 class="page-title">Performance</h1><p class="page-sub">Is the edge real? Every closed trade, measured.</p></div>
      <${Seg} options=${[{ value: 'paper', label: 'Paper' }, { value: 'live', label: 'Live' }]} value=${mode} onChange=${setMode} />
    </div>
    <div class="kpis">
      <${Kpi} label="Net P&L" value=${html`<${Pnl} value=${stats.totalPnl} />`} foot=${`≈ ₹${Math.round(stats.totalPnl * fx).toLocaleString('en-IN')} · ${stats.trades} trades`} />
      <${Kpi} label="Win rate" value=${`${Math.round(stats.winRate * 100)}%`} foot=${`${stats.wins} wins · ${stats.losses} losses`} />
      <${Kpi} label="Profit factor" value=${pf} tone=${stats.profitFactor >= 1.5 ? 'up' : stats.profitFactor < 1 && stats.trades ? 'down' : ''} foot="Gross profit ÷ gross loss" />
      <${Kpi} label="Expectancy" value=${fmtUsd(stats.expectancy, { sign: true })} foot=${`avg ${fmtR(stats.avgR)} per trade`} />
      <${Kpi} label="Max drawdown" value=${`${(stats.maxDrawdown * 100).toFixed(1)}%`} tone=${stats.maxDrawdown > 0.15 ? 'down' : ''} foot="Peak-to-trough, closed trades" />
      <${Kpi} label="Best / worst" value=${html`<span class="up">${fmtUsd(stats.best, { dp: 0 })}</span> <span class="faint">/</span> <span class="down">${fmtUsd(stats.worst, { dp: 0 })}</span>`} foot=${`avg win ${fmtUsd(stats.avgWin, { dp: 0 })} · avg loss ${fmtUsd(stats.avgLoss, { dp: 0 })}`} />
    </div>
    <div class="grid mt-14">
      <div class="s12"><${MistakesPanel} plans=${plans} /></div>
      <div class="s8"><${Panel} title="Equity curve" icon="show_chart" class="mk-fill" action=${html`<${Badge} tone=${mode === 'live' ? 'down' : 'gold'}>${mode}<//>`}>
        <div class="panel-body">${curve.length >= 2 ? html`<${MiniChart} points=${curve} kind="area" height=${336} />` : html`<${Empty} icon="show_chart" title="Not enough history yet">The curve appears after your first closed trades.<//>`}</div>
      <//></div>
      <div class="s4"><${DrawdownPanel} dd=${dd} basis=${dd.basis} /></div>
      <div class="s8"><${Panel} title="Daily P&L" icon="bar_chart" class="mk-fill">
        <div class="panel-body">${bars.length ? html`<${MiniChart} points=${bars} kind="histogram" height=${210} />` : html`<${Empty} icon="bar_chart" title="No realized P&L yet" />`}</div>
      <//></div>
      <div class="s4"><${Panel} title="P&L calendar" icon="calendar_month" class="mk-fill" action=${html`<span class="xs muted">last 5 weeks</span>`}>
        <div class="panel-body"><${Calendar} daily=${daily} /></div>
      <//></div>
      <div class="s12"><${RiskLab} lab=${lab} horizon=${horizon} setHorizon=${setHorizon} start=${labStart} /></div>
      <div class="s4"><${Breakdown} title="By source" icon="group" groups=${stats.bySource} /></div>
      <div class="s4"><${Breakdown} title="By market" icon="currency_bitcoin" groups=${stats.byAsset} label=${(k) => html`<span class="row gap-8"><${Coin} asset=${k} size=${18} />${k}</span>`} /></div>
      <div class="s4"><${Breakdown} title="By direction" icon="swap_vert" groups=${stats.bySide} label=${(k) => html`<${Badge} tone=${k === 'long' ? 'up' : 'down'}>${k}<//>`} /></div>
      <div class="s12"><${Timing} plans=${plans} /></div>
      <div class="s12"><${Journal} plans=${plans} mode=${mode} /></div>
    </div>
    <div class="callout gold mt-14"><${Icon} name="account_balance_wallet" /><span>${mode === 'live' ? 'Live' : 'When you trade live, your'} Delta equity is synced to <a href="../#/portfolio">Artha → Accounts</a> as “Delta Exchange (trading)” (USD × ₹${fx}) every minute while the autopilot runs, so your net worth always includes it.</span></div>
  </div>`;
}
