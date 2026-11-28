// Performance: equity curve, daily P&L, calendar, edge by source / asset / side, and a journal with CSV export.
import { html, useState, useMemo } from '../../../js/lib/ui.js';
import { useT } from '../store.js';
import { Panel, Seg, Icon, Badge, Button, Empty, Pnl, Coin } from '../kit.js';
import { MiniChart } from '../components/chart.js';
import { tradeStats, dailyPnl, timingStats } from '../core/stats.js';
import { fmtUsd, fmtPrice } from '../core/markets.js';
import { fmtR } from '../components/tables.js';
import { chartColors, alpha } from '../theme.js';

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
          <td class="small text2">${p.author ? `@${p.author}` : p.source}</td>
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
      <div class="s8"><${Panel} title="Equity curve" icon="show_chart" action=${html`<${Badge} tone=${mode === 'live' ? 'down' : 'gold'}>${mode}<//>`}>
        <div class="panel-body">${curve.length >= 2 ? html`<${MiniChart} points=${curve} kind="area" height=${260} />` : html`<${Empty} icon="show_chart" title="Not enough history yet">The curve appears after your first closed trades.<//>`}</div>
      <//></div>
      <div class="s4"><${Panel} title="P&L calendar" icon="calendar_month" action=${html`<span class="xs muted">last 5 weeks</span>`}>
        <div class="panel-body"><${Calendar} daily=${daily} /></div>
      <//></div>
      <div class="s12"><${Panel} title="Daily P&L" icon="bar_chart">
        <div class="panel-body">${bars.length ? html`<${MiniChart} points=${bars} kind="histogram" height=${180} />` : html`<${Empty} icon="bar_chart" title="No realized P&L yet" />`}</div>
      <//></div>
      <div class="s4"><${Breakdown} title="By source" icon="group" groups=${stats.bySource} /></div>
      <div class="s4"><${Breakdown} title="By market" icon="currency_bitcoin" groups=${stats.byAsset} label=${(k) => html`<span class="row gap-8"><${Coin} asset=${k} size=${18} />${k}</span>`} /></div>
      <div class="s4"><${Breakdown} title="By direction" icon="swap_vert" groups=${stats.bySide} label=${(k) => html`<${Badge} tone=${k === 'long' ? 'up' : 'down'}>${k}<//>`} /></div>
      <div class="s12"><${Timing} plans=${plans} /></div>
      <div class="s12"><${Journal} plans=${plans} mode=${mode} /></div>
    </div>
    <div class="callout gold mt-14"><${Icon} name="account_balance_wallet" /><span>${mode === 'live' ? 'Live' : 'When you trade live, your'} Delta equity is synced to <a href="../#/portfolio">Artha → Portfolio</a> as “Delta Exchange (trading)” (USD × ₹${fx}) every minute while the worker runs, so your net worth always includes it.</span></div>
  </div>`;
}
