// Portfolio: net worth, allocation, cards, every account.
import { html, useState, useEffect } from '../lib/ui.js';
import { Card, Icon, Button, Bar, CatIcon, Badge, Empty, Segmented } from '../components/common.js';
import { AreaChart, Donut } from '../components/charts.js';
import { useStore, useDerived, openModal, tradingSource } from '../data/store.js';
import { loadTradingSummary, usd } from '../data/trading.js';
import { money, moneyParts, pct, plural } from '../lib/format.js';
import { fmtDue, fmtMonthYear, fmtDayMonth, addMonths } from '../lib/dates.js';
import { ACCOUNT_TYPES } from '../core/defaults.js';

const GROUPS = [
  { key: 'cash', title: 'Cash & bank', types: ['bank', 'cash', 'wallet'] },
  { key: 'invest', title: 'Investments', types: ['investment'] },
  { key: 'asset', title: 'Other assets', types: ['asset'] },
  { key: 'credit', title: 'Credit cards', types: ['credit_card'] },
  { key: 'loan', title: 'Loans', types: ['loan'] },
];
const CARD_GRADIENTS = [
  'linear-gradient(135deg,#1c2127,#36414d)', 'linear-gradient(135deg,#0b3d33,#17806a)', 'linear-gradient(135deg,#3a2a14,#8a6516)',
  'linear-gradient(135deg,#2a2346,#5b4fa0)', 'linear-gradient(135deg,#43201a,#a8452b)',
];
/** What a balance adds to net worth: cards and loans count against you (a card in credit, below zero, counts for you). */
const owedSign = (balance, liability) => (liability ? -(Number(balance) || 0) : Number(balance) || 0);

function TradingCard() {
  const s = useStore();
  const [t, setT] = useState(undefined);
  useEffect(() => {
    let alive = true;
    loadTradingSummary(tradingSource()).then((x) => { if (alive) setT(x); }).catch(() => { if (alive) setT(null); });
    return () => { alive = false; };
  }, [s.mode]);
  if (t === undefined) return null;
  const href = s.mode === 'demo' ? 'trade/?demo' : 'trade/';
  const open = html`<a class="btn tc-btn" href=${href}><${Icon} name="candlestick_chart" />Open terminal</a>`;
  if (!t || !t.connected) {
    return html`<section class="card trade-card">
      <div class="row between start wrap gap-12">
        <div><span class="label">Trading · Delta Exchange</span><div class="tc-title">Your crypto futures desk</div>
        <p class="xs tc-sub">Live charts, X signal analysis, an autopilot with hard risk limits and options hedging — synced into your net worth.</p></div>
        ${open}
      </div>
      ${t === null ? html`<p class="xs tc-note">Trading isn't switched on for this account yet — you can still explore the terminal with live prices.</p>` : ''}
    </section>`;
  }
  const tone = (v) => (v > 0 ? 'tc-pos' : v < 0 ? 'tc-neg' : '');
  return html`<section class="card trade-card">
    <div class="row between start wrap gap-12">
      <div>
        <span class="label">Trading · Delta Exchange ${t.mode === 'live' ? html`<span class="tc-pill live">LIVE</span>` : html`<span class="tc-pill">PAPER</span>`}</span>
        <div class="tc-eq num">${usd(t.equity)}</div>
        <div class="xs tc-sub">≈ ${money(t.equity * t.fx, { compact: true })}${t.demo ? ' · demo account' : t.online ? ' · autopilot online' : ' · autopilot offline'}</div>
      </div>
      ${open}
    </div>
    <div class="tc-stats">
      <div><span>Today</span><b class=${`num ${tone(t.today)}`}>${usd(t.today, { sign: true })}</b></div>
      <div><span>This month</span><b class=${`num ${tone(t.mtd)}`}>${usd(t.mtd, { sign: true })}</b></div>
      <div><span>Win rate</span><b class="num">${t.winRate != null ? pct(t.winRate) : '—'}</b></div>
      <div><span>Open positions</span><b class="num">${t.open}</b></div>
    </div>
    <p class="xs tc-note">${t.mode === 'live' ? 'Live equity is part of your net worth as the “Delta Exchange (trading)” account.' : 'Paper trading — not counted in your net worth until you go live.'}</p>
  </section>`;
}

export function Portfolio() {
  const s = useStore();
  const D = useDerived();
  const [range, setRange] = useState('1y');
  const [hover, setHover] = useState(null);
  const snaps = [...s.snapshots].sort((a, b) => (a.date < b.date ? -1 : 1));
  const from = range === '6m' ? addMonths(D.today, -6) : range === '1y' ? addMonths(D.today, -12) : '0000';
  const shown = snaps.filter((x) => x.date >= from);
  const p = moneyParts(D.nw.net);
  const first = shown[0];
  const change = first ? D.nw.net - Number(first.net_worth) : 0;
  const alloc = D.allocation;
  const active = s.accounts.filter((a) => !a.archived);
  const efMonths = D.avg.spend > 0 ? D.nw.liquid / D.avg.spend : null;

  return html`<div class="page">
    <div class="grid">
      <section class="card hero span-12">
        <div class="row between start wrap gap-16">
          <div>
            <span class="label">Total net worth</span>
            <div class="hero-amount num">${p.sign}<span class="sym">${p.symbol}</span>${p.int}</div>
            <div class="row gap-8 mt-12 wrap">
              ${first && first.date < D.today && html`<span class="chip-glass"><${Icon} name=${change >= 0 ? 'trending_up' : 'trending_down'} />${money(change, { sign: true, compact: true })} since ${fmtMonthYear(first.date)}</span>`}
              <span class="chip-glass"><${Icon} name="account_balance" />${money(D.nw.assets, { compact: true })} assets</span>
              <span class="chip-glass"><${Icon} name="credit_card" />${money(D.nw.liabilities, { compact: true })} liabilities</span>
            </div>
          </div>
          <div class="seg" style="background:rgba(255,255,255,.1)">
            ${[['6m', '6M'], ['1y', '1Y'], ['all', 'All']].map(([v, l]) => html`<button class=${range === v ? 'on' : ''} style=${range === v ? '' : 'color:rgba(255,255,255,.75)'} onClick=${() => setRange(v)}>${l}</button>`)}
          </div>
        </div>
        ${shown.length > 1 ? html`<div class="mt-20 hero-chart">
          <${AreaChart} height=${200} autoMin labels=${shown.map((x) => fmtDayMonth(x.date))} xTicks=${6}
            series=${[{ name: 'Net worth', color: '#E9CF8F', values: shown.map((x) => Number(x.net_worth)), area: true }]}
            tipTitle=${(i) => fmtMonthYear(shown[i].date)} />
        </div>` : html`<p class="mt-16" style="color:rgba(255,255,255,.7)">Your net-worth history builds automatically — Artha records a snapshot every day you open the app.</p>`}
      </section>

      <${Card} class="span-5" title="Asset allocation" sub="Where your wealth sits">
        ${alloc.length ? html`<div class="col gap-16" style="align-items:center">
          <${Donut} data=${alloc} size=${190} thickness=${22} active=${hover} onHover=${setHover}
            center=${hover != null && alloc[hover] ? { label: alloc[hover].label, value: money(alloc[hover].value, { compact: true }), sub: pct(alloc[hover].share) } : { label: 'Assets', value: money(D.nw.assets, { compact: true }) }} />
          <div class="legend-list" style="width:100%">${alloc.map((a, i) => html`<div class=${hover === i ? 'legend-row on' : 'legend-row'} onMouseEnter=${() => setHover(i)} onMouseLeave=${() => setHover(null)}>
            <i style=${`background:${a.color}`}></i><span class="truncate">${a.label}</span><span class="p">${pct(a.share)}</span><b>${money(a.value, { compact: true })}</b></div>`)}</div>
        </div>` : html`<${Empty} icon="pie_chart" title="No assets yet" action=${html`<${Button} icon="add" onClick=${() => openModal('account')}>Add account<//>`}>Add bank accounts and investments to see your allocation.<//>`}
      <//>

      <div class="span-7 stack">
        <${Card} title="Safety net" sub="Liquid cash vs your monthly spending">
          <div class="row gap-24 wrap">
            <div><span class="label">Emergency fund</span><div class="display num mt-4" style="font-size:30px">${efMonths != null ? `${efMonths.toFixed(1)} mo` : '—'}</div><div class="xs muted">of expenses covered</div></div>
            <div><span class="label">Liquid cash</span><div class="display num mt-4" style="font-size:30px">${money(D.nw.liquid, { compact: true })}</div><div class="xs muted">bank, cash & wallets</div></div>
            <div><span class="label">Debt ratio</span><div class="display num mt-4" style="font-size:30px">${D.nw.assets ? pct(D.nw.liabilities / D.nw.assets) : '—'}</div><div class="xs muted">liabilities / assets</div></div>
          </div>
          ${efMonths != null && html`<div class="mt-16"><${Bar} value=${Math.min(1, efMonths / 6)} state=${efMonths >= 6 ? 'ok' : efMonths >= 3 ? 'pace' : 'over'} thick />
            <div class="row between xs muted mt-4"><span>0</span><span>Goal: 6 months (${money(D.avg.spend * 6, { compact: true })})</span></div></div>`}
        <//>
        <${TradingCard} />
        ${D.cards.length > 0 && html`<${Card} title="Credit cards" sub=${`${money(D.nw.groups.credit)} outstanding across ${plural(D.cards.length, 'card')}`}>
          <div class="cards-strip">${D.cards.map((c, i) => html`<div class="card-visual" style=${`background:${CARD_GRADIENTS[i % CARD_GRADIENTS.length]}`} onClick=${() => openModal('account', { account: c.account })} role="button">
            <div class="row between"><b style="font-size:14px">${c.account.name}</b><${Icon} name="contactless" /></div>
            <div>
              <div class="xs" style="opacity:.7">Outstanding</div>
              <div class="cv-bal num">${money(c.balance)}</div>
            </div>
            <div class="col gap-8">
              ${c.util != null && html`<div style="height:5px;border-radius:5px;background:rgba(255,255,255,.18);overflow:hidden"><div style=${`height:100%;width:${Math.min(100, c.util * 100)}%;background:${c.util > 0.3 ? '#ffb199' : '#9fe0c4'}`}></div></div>`}
              <div class="row between xs" style="opacity:.85"><span class="cv-num">•••• ${c.account.last4 || '----'}</span><span>${c.util != null ? `${pct(c.util)} used` : ''}${c.due ? ` · due ${fmtDue(c.due, D.today)}` : ''}</span></div>
            </div>
          </div>`)}</div>
        <//>`}
      </div>

      <${Card} class="span-12" title="All accounts" sub=${`${plural(active.length, 'account')} · tap an account to edit it, or its balance to update it`}
        action=${html`<${Button} icon="add" size="sm" onClick=${() => openModal('account')}>Add account<//>`}>
        ${active.length === 0 ? html`<${Empty} icon="account_balance" title="Add your first account">Banks, cards, investments, gold, property, loans — everything you own and owe.<//>`
          : GROUPS.map((g) => {
            const list = active.filter((a) => g.types.includes(a.type));
            if (!list.length) return null;
            const total = list.reduce((a, x) => a + (Number(x.balance) || 0), 0);
            const liab = g.key === 'credit' || g.key === 'loan';
            const groupValue = owedSign(total, liab);
            return html`<div class="acct-group" key=${g.key}>
              <div class="group-head"><span class="label">${g.title}</span><span class=${`num small ${groupValue < 0 ? 'neg' : ''}`} style="font-weight:650">${money(groupValue)}</span></div>
              ${list.map((a) => {
                const m = ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.bank;
                const meta = [a.institution, a.subtype, a.last4 ? `••${a.last4}` : null, a.interest_rate ? `${a.interest_rate}% p.a.` : null].filter(Boolean).join(' · ');
                const value = owedSign(a.balance, liab);
                return html`<div class="acct-row" key=${a.id}>
                  <${CatIcon} icon=${m.icon} color=${m.color} />
                  <button type="button" class="a-main" title="Edit account" onClick=${() => openModal('account', { account: a })}>
                    <span class="a-name truncate">${a.name}${a.include_in_networth === false ? html` <${Badge}>excluded<//>` : ''}</span>
                    <span class="a-meta truncate">${meta || m.label}</span>
                  </button>
                  <button class="a-bal" style="background:none;border:0;cursor:pointer" onClick=${() => openModal('balance', { account: a })} title="Update balance">
                    <span class=${value < 0 ? 'neg' : ''}>${money(value)}</span>
                    ${a.type === 'credit_card' && a.credit_limit ? html`<small>of ${money(a.credit_limit, { compact: true })} limit</small>` : html`<small>${m.label}</small>`}
                  </button>
                  <div class="a-actions"><button class="icon-btn sm" aria-label=${`Edit ${a.name}`} onClick=${() => openModal('account', { account: a })}><${Icon} name="edit" /></button></div>
                </div>`;
              })}
            </div>`;
          })}
      <//>
    </div>
  </div>`;
}
