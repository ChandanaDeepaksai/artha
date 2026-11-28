// Terminal: live chart with indicators, order ticket, technical read and positions.
import { html, useState, useMemo, useCallback, useRef, useEffect } from '../../../js/lib/ui.js';
import { useT, setResolution, prices, equityNow, openPriceAlert } from '../store.js';
import { Panel, Seg, Icon, Badge, Coin, Pnl, Flash, Empty } from '../kit.js';
import { PriceChart, RES_OPTIONS, createSync } from '../components/chart.js';
import { IndicatorDeck } from '../components/indicators.js';
import { chartColors, alpha } from '../theme.js';
import { setAssistantChart } from '../assistant-context.js';
import { NewsMini } from './news.js';
import { Ticket } from '../components/ticket.js';
import { PositionsTable, PlansTable, EventsFeed } from '../components/tables.js';
import { confluence, summarize, swingLevels } from '../core/indicators.js';
import { MARKETS, fmtPrice, fmtUsd, fmtPct } from '../core/markets.js';
import { liquidationPrice } from '../core/risk.js';
import { ACTIVE_STATUSES } from '../core/engine.js';

const WORKING = ['pending_approval', 'approved', 'placed'];

export function AccountStrip() {
  const s = useT();
  const w = s.wstate || {};
  const st = s.settings || {};
  const px = prices();
  const open = s.plans.filter((p) => p.status === 'open');
  const exposure = open.reduce((a, p) => a + (Number(p.remaining) || 0) * MARKETS[p.asset].contractValue * (px[p.asset] || Number(p.entry_fill) || 0), 0);
  const eq = equityNow();
  const fx = Number(st.fx_usd_inr) || 88;
  const live = st.mode === 'live';
  const start = Number(st.paper_start_equity) || 0;
  const sources = (st.sources || []).filter((x) => x.enabled !== false).length;
  return html`<div class="acct panel">
    <div class="acct-eq">
      <span class="label">${live ? 'Live equity · Delta' : 'Paper equity'}</span>
      <b class="num">${fmtUsd(eq)}</b>
      <span class="xs muted">≈ ₹${Math.round(eq * fx).toLocaleString('en-IN')}${!live && start ? html` · <${Pnl} value=${eq - start} pct=${(eq - start) / start} /> all time` : ''}</span>
    </div>
    <div><span class="label">Unrealized</span><${Pnl} value=${w.unrealized} /><span class="xs muted">${open.length} open position${open.length === 1 ? '' : 's'}</span></div>
    <div><span class="label">Realized today</span><${Pnl} value=${w.realized_today} /><span class="xs muted">daily stop at −${(st.risk && st.risk.max_daily_loss_pct) || 3}%</span></div>
    <div><span class="label">Exposure</span><b class="num">${fmtUsd(exposure, { dp: 0 })}</b><span class="xs muted">${eq > 0 ? (exposure / eq).toFixed(2) : '0.00'}× equity</span></div>
    <a class="acct-bot" href="#/bot">
      <span class="label">Autopilot</span>
      <b class=${st.kill_switch ? 'down' : st.bot_enabled ? 'up' : 'muted'}>${st.kill_switch ? 'Halted' : st.bot_enabled ? 'Watching' : 'Paused'}</b>
      <span class="xs muted">${st.auto_execute ? 'auto-execute' : 'asks first'} · ${sources} source${sources === 1 ? '' : 's'}</span>
    </a>
  </div>`;
}

function MarketHead({ asset }) {
  const s = useT();
  const t = s.tickers[asset] || {};
  const m = MARKETS[asset];
  const chg = t.change;
  return html`<div class="mkt-head">
    <div class="row gap-10">
      <${Coin} asset=${asset} size=${32} />
      <div><div class="row gap-6"><b class="mkt-sym">${m.symbol}</b><${Badge}>Perpetual<//></div><div class="xs muted">${m.name} · Delta Exchange India · up to ${m.maxLeverage}x</div></div>
    </div>
    <div class="mkt-px">
      <${Flash} value=${t.mark} text=${fmtPrice(asset, t.mark)} class="num" />
      <span class=${`num small ${chg >= 0 ? 'up' : 'down'}`}>${chg != null ? fmtPct(chg) : ''}</span>
    </div>
    <div class="mkt-stats">
      <div><span>24h high</span><b>${fmtPrice(asset, t.high)}</b></div>
      <div><span>24h low</span><b>${fmtPrice(asset, t.low)}</b></div>
      <div><span>Funding / 8h</span><b class=${t.funding > 0 ? 'up' : t.funding < 0 ? 'down' : ''}>${t.funding != null ? `${t.funding.toFixed(4)}%` : '—'}</b></div>
      <div><span>Open interest</span><b>${t.oiUsd ? fmtUsd(t.oiUsd, { compact: true, dp: 0 }) : '—'}</b></div>
      <div><span>24h volume</span><b>${t.volumeUsd ? fmtUsd(t.volumeUsd, { compact: true, dp: 0 }) : '—'}</b></div>
    </div>
  </div>`;
}

function planLevels(active) {
  const out = [];
  const c = chartColors();
  for (const p of active) {
    if (p.status === 'open' && p.entry_fill) {
      out.push({ price: Number(p.entry_fill), color: c.accent, title: `Entry ${p.side}`, style: 0 });
      const liq = liquidationPrice(p.side, Number(p.entry_fill), Number(p.leverage));
      if (liq) out.push({ price: liq, color: alpha(c.warn, 0.6), title: 'Liq', style: 1 });
    } else {
      const zone = p.entry_high != null && p.entry_low != null && Number(p.entry_high) !== Number(p.entry_low);
      if (p.entry_low != null) out.push({ price: Number(p.entry_low), color: alpha(c.accent, 0.85), title: zone ? 'Zone' : 'Entry' });
      if (zone) out.push({ price: Number(p.entry_high), color: alpha(c.accent, 0.85), title: 'Zone' });
    }
    if (p.stop_loss) out.push({ price: Number(p.stop_loss), color: c.down, title: 'SL', width: 2 });
    (p.take_profits || []).forEach((t, i) => { if (i >= (Number(p.tp_index) || 0)) out.push({ price: Number(t), color: c.up, title: `TP${i + 1}` }); });
    if (p.hedge && p.hedge.status === 'open') out.push({ price: Number(p.hedge.strike), color: c.violet, title: `${p.hedge.type === 'put' ? 'Put' : 'Call'} hedge`, style: 3 });
  }
  return out;
}

function TechRead({ candles, sum, resolution, asset }) {
  const data = useMemo(() => {
    if (!candles || candles.length < 30) return null;
    return { L: confluence(candles, 'long'), S: confluence(candles, 'short'), lv: swingLevels(candles, 3, 3, 8) };
  }, [candles]);
  if (!data || !sum) return html`<${Panel} title="Technical read" icon="insights"><${Empty} icon="hourglass_top" title="Reading the chart…" /><//>`;
  const { L, S, lv } = data;
  const bias = L.pct - S.pct;
  const tone = bias > 15 ? 'up' : bias < -15 ? 'down' : 'gold';
  const lean = bias > 15 ? 'Bullish lean' : bias < -15 ? 'Bearish lean' : 'Mixed — no clear edge';
  const lead = bias >= 0 ? L : S;
  const P = (v) => fmtPrice(asset, v);
  const close = sum.close;
  const sup = lv.filter((l) => l.price < close).sort((a, b) => b.price - a.price).slice(0, 3);
  const res = lv.filter((l) => l.price > close).sort((a, b) => a.price - b.price).slice(0, 3);
  const pat = sum.pattern;
  return html`<${Panel} title="Technical read" icon="insights" action=${html`<${Badge}>${resolution}<//>`}>
    <div class="panel-body">
      <div class="row between"><b class=${tone} style="font-size:15px">${lean}</b><span class="xs muted num">long ${L.score}/${L.max} · short ${S.score}/${S.max}</span></div>
      <div class="bias-bar mt-8" title="Share of checks favouring each side"><i class="l" style=${`width:${L.pct / 2}%`}></i><span></span><i class="s" style=${`width:${S.pct / 2}%`}></i></div>
      <div class="label mt-12">Checks for a ${bias >= 0 ? 'long' : 'short'}</div>
      <div class="mt-4">${lead.checks.map((c) => html`<div class="conf-row" title=${c.detail} key=${c.key}>
        <${Icon} name=${c.pass === null ? 'remove' : c.pass ? 'check_circle' : 'cancel'} class=${c.pass === null ? 'faint' : c.pass ? 'up' : 'down'} fill=${c.pass !== null} />
        <span class="truncate">${c.label}</span>
        <span class="xs muted truncate" style="max-width:150px;text-align:right">${c.detail}</span>
      </div>`)}</div>
      <div class="kv mt-12">
        <div><span>RSI 14</span><b class=${sum.rsi >= 70 ? 'down' : sum.rsi <= 30 ? 'up' : ''}>${sum.rsi != null ? sum.rsi.toFixed(1) : '—'}</b></div>
        <div><span>ATR 14</span><b>${sum.atr != null ? P(sum.atr) : '—'}<em>${sum.atrPct != null ? ` ${sum.atrPct.toFixed(2)}%` : ''}</em></b></div>
        <div><span>ADX</span><b>${sum.adx != null ? sum.adx.toFixed(1) : '—'}</b></div>
        <div><span>Supertrend</span><b class=${sum.supertrendDir === 1 ? 'up' : sum.supertrendDir === -1 ? 'down' : ''}>${sum.supertrendDir === 1 ? 'Up' : sum.supertrendDir === -1 ? 'Down' : '—'}</b></div>
        <div><span>VWAP</span><b>${sum.vwap != null ? P(sum.vwap) : '—'}</b></div>
        <div><span>EMA 200</span><b>${sum.ema200 != null ? P(sum.ema200) : '—'}</b></div>
      </div>
      ${pat && html`<div class=${`callout ${pat.bias === 'bullish' ? 'good' : pat.bias === 'bearish' ? 'bad' : ''} mt-12`}><${Icon} name="candlestick_chart" /><span><b>${pat.label}</b> · ${pat.bias} · strength ${Math.round(pat.strength * 100)}%</span></div>`}
      <div class="sr mt-12">
        <div><span class="label">Resistance</span>${res.length ? res.map((l) => html`<span class="lvl sl" title=${`${l.touches} touches`}>${P(l.price)}</span>`) : html`<span class="xs faint">none nearby</span>`}</div>
        <div><span class="label">Support</span>${sup.length ? sup.map((l) => html`<span class="lvl tp" title=${`${l.touches} touches`}>${P(l.price)}</span>`) : html`<span class="xs faint">none nearby</span>`}</div>
      </div>
      <p class="xs faint mt-12">Indicators are context, not signals — your risk rules decide every order.</p>
    </div>
  <//>`;
}

function BottomTabs() {
  const s = useT();
  const [tab, setTab] = useState('positions');
  const open = s.plans.filter((p) => p.status === 'open');
  const working = s.plans.filter((p) => WORKING.includes(p.status));
  const history = s.plans.filter((p) => !ACTIVE_STATUSES.includes(p.status));
  const T = (id, label, n, icon) => html`<button class=${tab === id ? 'on' : ''} onClick=${() => setTab(id)}><${Icon} name=${icon} />${label}${n != null ? html`<span class="n">${n}</span>` : ''}</button>`;
  return html`<div class="panel">
    <div class="tabs">
      ${T('positions', 'Positions', open.length, 'stacked_line_chart')}
      ${T('orders', 'Orders & approvals', working.length, 'pending_actions')}
      ${T('history', 'History', null, 'history')}
      ${T('activity', 'Bot activity', null, 'terminal')}
    </div>
    ${tab === 'positions' && html`<${PositionsTable} plans=${s.plans} />`}
    ${tab === 'orders' && html`<${PlansTable} plans=${working} />`}
    ${tab === 'history' && html`<${PlansTable} plans=${history} limit=${40} />`}
    ${tab === 'activity' && html`<div class="feed-scroll"><${EventsFeed} events=${s.events} limit=${80} /></div>`}
  </div>`;
}

export default function Terminal() {
  const s = useT();
  const asset = s.selected;
  const [candles, setCandles] = useState(null);
  const seen = useRef({ at: 0, len: 0, time: 0 });
  useEffect(() => { setCandles(null); seen.current = { at: 0, len: 0, time: 0 }; }, [asset, s.resolution]);
  const onData = useCallback((c) => {
    if (!c || !c.length) return;
    const k = seen.current;
    const t = c[c.length - 1].time;
    const n = Date.now();
    if (c.length !== k.len || t !== k.time || n - k.at > 5000) {
      seen.current = { at: n, len: c.length, time: t };
      setCandles(c);
    }
  }, []);
  const sum = useMemo(() => (candles && candles.length >= 30 ? summarize(candles) : null), [candles]);
  useEffect(() => { if (candles) setAssistantChart(asset, s.resolution, candles); }, [candles]);
  const active = s.plans.filter((p) => p.asset === asset && ACTIVE_STATUSES.includes(p.status));
  const key = JSON.stringify(active.map((p) => [p.id, p.status, p.entry_fill, p.entry_low, p.entry_high, p.stop_loss, p.take_profits, p.tp_index, p.hedge && p.hedge.status]));
  const alertKey = JSON.stringify(((s.settings && s.settings.alerts && s.settings.alerts.levels) || []).filter((l) => l.asset === asset && l.active !== false && !l.triggered_at).map((l) => l.price));
  const levels = useMemo(() => {
    const c = chartColors();
    return [...planLevels(active), ...JSON.parse(alertKey).map((price) => ({ price, color: c.warn, title: 'Alert', style: 1 }))];
  }, [key, alertKey, s.themeKey]);
  const sync = useMemo(() => createSync(), []);
  return html`<div>
    <${AccountStrip} />
    <div class="term mt-14">
      <div class="panel t-chart">
        <${MarketHead} asset=${asset} />
        <div class="chart-top">
          <div class="row gap-8"><${Seg} options=${RES_OPTIONS} value=${s.resolution} onChange=${setResolution} /><button class="btn btn-line btn-xs" onClick=${() => openPriceAlert(asset, prices()[asset])} title="Get notified when the price reaches a level"><${Icon} name="add_alert" />Set alert</button></div>
          <span class="xs muted">${active.length ? `${active.length} active plan${active.length > 1 ? 's' : ''} drawn on the chart` : 'Entries, stops and targets of active plans are drawn here'}</span>
        </div>
        <${PriceChart} asset=${asset} resolution=${s.resolution} levels=${levels} onData=${onData} sync=${sync} />
        <${IndicatorDeck} candles=${candles} asset=${asset} resolution=${s.resolution} sync=${sync} />
      </div>
      <div class="stack t-side">
        <${Ticket} asset=${asset} atr=${sum && sum.atr} />
        <${TechRead} candles=${candles} sum=${sum} resolution=${s.resolution} asset=${asset} />
        <${NewsMini} asset=${asset} />
      </div>
      <div class="t-bottom"><${BottomTabs} /></div>
    </div>
  </div>`;
}
