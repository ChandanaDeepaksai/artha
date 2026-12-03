// Overview / dashboard.
import { html, useState } from '../lib/ui.js';
import { Card, CardLink, Icon, Button, Money, Delta, Bar, CatIcon, CategoryChip, Empty, Badge } from '../components/common.js';
import { AreaChart, Donut, Sparkline, Ring } from '../components/charts.js';
import { useDerived, useStore, openModal, markBillPaid, updateSettings, today, importFromPhone, toast } from '../data/store.js';
import { isAndroidApp } from '../lib/android.js';
import { navigate } from '../lib/router.js';
import { money, moneyParts, pct, plural } from '../lib/format.js';
import { fmtDayMonth, fmtDue, fmtRelative, fmtRelativeShort, greeting, nowParts, addDays } from '../lib/dates.js';
import { goalInfo, incomeValue } from '../core/analytics.js';
import { methodLabel } from '../core/defaults.js';
import { ForecastCard } from './planner.js';
import { DealsOverviewCard } from './deal-panels.js';

/** dated: show the day (Today, Yesterday, Wed, 30 Nov) instead of the time — for lists without day headings. */
export function TxRow({ tx, D, compact, dated, onCategory }) {
  const cat = tx.category_id ? D.catMap.get(tx.category_id) : null;
  const acc = tx.account_id ? D.accMap.get(tx.account_id) : tx.to_account_id ? D.accMap.get(tx.to_account_id) : null;
  const sign = tx.type === 'income' ? '+' : tx.type === 'transfer' ? '' : '−';
  const meta = [
    acc ? acc.name : null,
    tx.app || (tx.method && tx.method !== 'other' ? methodLabel(tx.method) : null),
  ].filter(Boolean);
  // The time / day never shrinks; a long account or method name is shortened instead.
  const when = compact ? fmtRelative(tx.date, D.today) : dated ? fmtRelativeShort(tx.date, D.today) : tx.time;
  return html`<div class=${compact ? 'tx-row compact' : 'tx-row'} onClick=${() => openModal('tx', { tx })} role="button" tabindex="0"
      onKeyDown=${(e) => { if (e.key === 'Enter') openModal('tx', { tx }); }}>
    <${CatIcon} cat=${cat} icon=${!cat ? (tx.type === 'income' ? 'south_west' : tx.type === 'transfer' ? 'swap_horiz' : 'help') : undefined} />
    <div class="t-main">
      <div class="t-name">${tx.merchant || 'Untitled'}</div>
      <div class="t-meta">
        ${tx.source === 'sms' && html`<span class="sms-badge" title="Captured from SMS"><${Icon} name="bolt" fill />Auto</span>`}
        ${meta.map((m, i) => html`${(i > 0 || tx.source === 'sms') && html`<span class="dot"></span>`}<span class="truncate">${m}</span>`)}
        ${when && html`${(meta.length > 0 || tx.source === 'sms') && html`<span class="dot"></span>`}<span class="t-when">${when}</span>`}
        ${compact && cat && html`<span class="dot"></span><span class="truncate">${cat.name}</span>`}
      </div>
    </div>
    ${!compact && html`<div class="t-cat" onClick=${(e) => { e.stopPropagation(); }}>
      <${CategoryChip} cat=${cat} onClick=${() => (onCategory ? onCategory(tx) : openModal('pickCategory', { tx }))} />
    </div>`}
    <div class=${`t-amt ${tx.type}`}>${sign}${money(tx.amount, { decimals: tx.amount % 1 ? 2 : 0 })}
      ${tx.type === 'transfer' && html`<small>transfer</small>`}
    </div>
  </div>`;
}

function HeroNetWorth({ D, state }) {
  const p = moneyParts(D.nw.net);
  const snaps = [...state.snapshots].sort((a, b) => (a.date < b.date ? -1 : 1));
  const monthAgo = addDays(D.today, -30);
  const candidate = [...snaps].reverse().find((s) => s.date <= monthAgo) || snaps[0];
  const base = candidate && candidate.date <= addDays(D.today, -7) ? candidate : null;
  const change = base ? D.nw.net - Number(base.net_worth) : null;
  const ratio = base && Number(base.net_worth) ? change / Math.abs(Number(base.net_worth)) : null;
  const series = snaps.slice(-12).map((s) => Number(s.net_worth));
  const g = D.nw.groups;
  return html`<section class="card hero span-8">
    <div class="row between start">
      <div>
        <span class="label">Net worth</span>
        <div class="hero-amount num">${p.sign}<span class="sym">${p.symbol}</span>${p.int}</div>
        <div class="row gap-8 mt-12 wrap">
          ${change != null && html`<span class="chip-glass"><${Icon} name=${change >= 0 ? 'trending_up' : 'trending_down'} />${money(change, { sign: true })} ${ratio != null ? `(${pct(Math.abs(ratio), 1)})` : ''} in 30 days</span>`}
          <span class="chip-glass"><${Icon} name="account_balance_wallet" />${money(D.nw.liquid, { compact: true })} liquid</span>
        </div>
      </div>
      <div class="row gap-8 hero-actions">
        <button class="btn btn-sm btn-glass" onClick=${() => openModal('account')} title="Add a bank account, card, wallet, loan or investment" aria-label="Add account"><${Icon} name="add_card" /><span class="hide-sm">Add account</span></button>
        <button class="btn btn-sm btn-glass" onClick=${() => navigate('/portfolio')} title="Accounts" aria-label="Accounts"><${Icon} name="account_balance" /><span class="hide-sm">Accounts</span></button>
      </div>
    </div>
    ${series.length > 2 && html`<div class="mt-16" style="margin-left:-4px;margin-right:-4px"><${Sparkline} values=${series} color="#E9CF8F" height=${64} strokeWidth=${2.2} /></div>`}
    <div class="hero-split">
      <div><span class="k"><i style="background:#8fd3b8"></i>Cash & bank</span><div class="v num">${money(g.cash, { compact: true })}</div></div>
      <div><span class="k"><i style="background:#E9CF8F"></i>Investments</span><div class="v num">${money(g.invest + g.asset, { compact: true })}</div></div>
      <div><span class="k"><i style="background:#f3a78f"></i>Card dues</span><div class="v num">${money(g.credit, { compact: true })}</div></div>
      <div><span class="k"><i style="background:#c9cfd6"></i>Loans</span><div class="v num">${money(g.loan, { compact: true })}</div></div>
    </div>
  </section>`;
}

function HealthCard({ D, state }) {
  const h = D.health;
  const color = h.score >= 80 ? '#13795b' : h.score >= 65 ? '#1a7a63' : h.score >= 45 ? '#c9952d' : '#c2492a';
  if (D.avg.months === 0 && state.transactions.length < 15) {
    return html`<${Card} class="span-4" title="Financial health" sub="Your score appears after a few weeks of data">
      <div class="row gap-20" style="align-items:center">
        <${Ring} value=${0} size=${124} thickness=${11}><span class="v num faint">—</span><span class="l">Learning</span><//>
        <p class="muted small grow">Artha scores five habits — savings rate, budget discipline, emergency fund, credit utilisation and debt — once it has enough history. Import past SMS or a statement to get it instantly.</p>
      </div>
    <//>`;
  }
  return html`<${Card} class="span-4" title="Financial health" sub="Based on your last 3 months" action=${html`<${CardLink} href="/insights">Details<//>`}>
    <div class="row gap-20" style="align-items:center">
      <${Ring} value=${h.score / 100} size=${124} thickness=${11} color=${color}>
        <span class="v num">${h.score}</span><span class="l">${h.grade}</span>
      <//>
      <div class="col gap-8 grow">
        ${h.factors.slice(0, 4).map((f) => html`<div>
          <div class="row between xs" style="margin-bottom:4px"><span class="muted">${f.label}</span><b class="num">${Math.round(f.score)}/${f.max}</b></div>
          <${Bar} value=${f.score / f.max} thin state=${f.score / f.max >= 0.7 ? 'ok' : f.score / f.max >= 0.4 ? 'pace' : 'over'} />
        </div>`)}
      </div>
    </div>
  <//>`;
}

function Stat({ label, icon, tint, color, value, delta, inverse, foot, spark, sparkColor }) {
  return html`<${Card} class="span-3 kpi">
    <div class="stat">
      <div class="row between">
        <span class="label">${label}</span>
        <span class="stat-icon" style=${`background:${tint};color:${color}`}><${Icon} name=${icon} fill /></span>
      </div>
      <div class="value num">${value}</div>
      <div class="foot">${delta != null && html`<${Delta} value=${delta} inverse=${inverse} />`}<span class="foot-text">${foot}</span></div>
      ${spark && html`<div class="mt-4"><${Sparkline} values=${spark} color=${sparkColor || color} height=${34} /></div>`}
    </div>
  <//>`;
}

function Checklist({ state, D }) {
  const settings = (state.profile && state.profile.settings) || {};
  if (settings.onboarding_dismissed) return null;
  const inApp = isAndroidApp();
  const brokers = Object.keys(((settings.portfolio || {}).brokers) || {});
  const items = [
    { done: state.accounts.length > 1, icon: 'account_balance', title: 'Add your accounts', sub: 'Banks, cards & wallets', go: () => openModal('account') },
    { done: state.transactions.some((t) => t.source === 'sms'), icon: 'sms', title: 'Auto-capture bank SMS', sub: inApp ? 'Allow SMS access — one tap' : 'Every UPI & card spend, hands-free', go: () => navigate('/settings?section=capture') },
    { done: state.transactions.some((t) => t.source === 'import'), icon: 'upload_file', title: 'Import history', sub: inApp ? 'Past bank SMS on this phone' : 'SMS backup or bank CSV', go: () => (inApp ? importFromPhone(90) : openModal('import', { tab: 'backup' })) },
    { done: brokers.length > 0, icon: 'monitoring', title: 'Connect your broker', sub: 'Stocks from Zerodha, Groww…', go: () => navigate('/stocks') },
    { done: settings.budgets_reviewed, icon: 'donut_large', title: 'Tune your budgets', sub: 'Limits for every category', go: () => { updateSettings({ budgets_reviewed: true }); navigate('/budgets'); } },
    { done: state.goals.length > 0, icon: 'flag', title: 'Create a savings goal', sub: 'Emergency fund, trip, home…', go: () => openModal('goal') },
  ];
  if (items.every((i) => i.done)) return null;
  return html`<${Card} class="span-12" title="Get set up" sub=${`${items.filter((i) => i.done).length} of ${items.length} done — Artha gets smarter with every step`}
    action=${html`<button class="link-btn small" title="You can bring this back from Settings → Profile & preferences" onClick=${() => { updateSettings({ onboarding_dismissed: true }); toast('Setup guide hidden — bring it back anytime from Settings → Profile & preferences', { icon: 'checklist', duration: 6000 }); }}>Hide</button>`}>
    <div class="checklist">
      ${items.map((i) => html`<button type="button" class=${i.done ? 'check-item done' : 'check-item'} onClick=${i.go}>
        <${Icon} name=${i.done ? 'check_circle' : i.icon} />
        <div><b>${i.title}</b><span>${i.sub}</span></div>
      </button>`)}
    </div>
  <//>`;
}

function WatchlistMini({ D }) {
  const r = D.restricted[0];
  if (!r) return null;
  const { cat, stats } = r;
  const b = D.budgets.find((x) => x.cat.id === cat.id);
  const wl = stats.weekLimit || 0;
  return html`<${Card} class="diet-card" title="Cut-back watchlist" sub=${cat.name} action=${html`<${CardLink} href="/budgets">Open<//>`}>
    <div class="row between">
      <div>
        <div class="flame num"><${Icon} name="local_fire_department" />${stats.streak ?? 0}<span class="small muted" style="font-family:var(--font-sans);letter-spacing:0;font-weight:500">day${stats.streak === 1 ? '' : 's'} clean</span></div>
        <div class="xs muted mt-4">Best: ${stats.bestStreak} days · ${stats.late} late-night spends this period</div>
      </div>
    </div>
    ${wl > 0 && html`<div class="mt-16">
      <div class="row between xs mb-8"><span class="muted">This week</span><b class=${stats.weekCount > wl ? 'neg' : ''}>${stats.weekCount} / ${wl} payments</b></div>
      <div class="meter">${Array.from({ length: Math.max(wl, stats.weekCount) }).map((_, i) => html`<i class=${i < stats.weekCount ? (i >= wl ? 'on over' : 'on') : ''}></i>`)}</div>
    </div>`}
    ${b && html`<div class="mt-16">
      <div class="row between xs mb-8"><span class="muted">This period</span><b class=${b.state === 'over' ? 'neg' : ''}>${money(b.spent)} / ${money(b.limit)}</b></div>
      <${Bar} value=${b.pct} state=${b.state} marker=${D.progress.isCurrent ? b.expectedPct : null} />
    </div>`}
  <//>`;
}

export function Dashboard() {
  const state = useStore();
  const D = useDerived();
  const [hoverCat, setHoverCat] = useState(null);
  const name = (state.profile && state.profile.name) || '';
  const cur = D.progress.isCurrent;

  const dailyCur = D.daily.map((d) => d.cum);
  const dailyPrev = D.dailyPrev.map((d) => d.cum);
  const n = Math.max(dailyCur.length, dailyPrev.length);
  const labels = Array.from({ length: n }, (_, i) => String(i + 1));
  const spendDelta = D.sumPrevToDate.spend > 0 ? D.sum.spend / D.sumPrevToDate.spend - 1 : null;
  const incomeDelta = D.sumPrev.income > 0 && !cur ? D.sum.income / D.sumPrev.income - 1 : null;

  const top = D.breakdown.slice(0, 6);
  const rest = D.breakdown.slice(6);
  const donut = rest.length ? [...top, { id: 'other', name: 'Other', color: '#cfd3d8', value: rest.reduce((a, r) => a + r.value, 0), share: rest.reduce((a, r) => a + r.share, 0) }] : top;
  const recent = state.transactions.slice(0, 7);
  const over = cur ? D.totals.over : [];
  const goals = state.goals.filter((g) => !g.archived).slice(0, 3);

  return html`<div class="page">
    ${over.length > 0 && html`<div class="alert-strip" role="alert">
      <${Icon} name="error" />
      <span class="grow">You've gone over <b>${plural(over.length, 'budget')}</b>: ${over.map((b) => `${b.cat.name} (${money(b.spent)} of ${money(b.limit)})`).join(', ')}.</span>
      <${Button} variant="secondary" size="sm" onClick=${() => navigate('/budgets')}>Review<//>
    </div>`}
    ${D.reviewCount > 0 && html`<div class="triage-strip" data-test="triage-strip">
      <${Icon} name="auto_awesome" />
      <span class="t-text">${[
        D.cardBillChecks.length > 0 ? `${plural(D.cardBillChecks.length, 'possible credit card bill')} counted as spending` : '',
        D.uncategorized > 0 ? `${plural(D.uncategorized, 'transaction')} ${D.uncategorized === 1 ? 'needs' : 'need'} a category` : '',
        D.unlinkedAccounts > 0 ? `${plural(D.unlinkedAccounts, 'transaction')} missing an account` : '',
      ].filter(Boolean).join(' · ')} — review ${D.reviewCount === 1 ? 'it' : 'them'} in seconds so Artha learns those merchants.</span>
      <div class="t-actions"><${Button} variant="secondary" size="sm" icon="bolt" onClick=${() => openModal('review')}>Quick review<//></div>
    </div>`}

    <div class="grid">
      <${Checklist} state=${state} D=${D} />
      <${HeroNetWorth} D=${D} state=${state} />
      <${HealthCard} D=${D} state=${state} />

      <${Stat} label=${cur ? 'Spent so far' : 'Spent'} icon="shopping_bag" tint="#fbe9e3" color="#c2492a" value=${money(D.sum.spend)}
        delta=${spendDelta} inverse foot=${`vs ${money(D.sumPrevToDate.spend, { compact: true })} ${cur ? 'same time last month' : 'previous period'}`}
        spark=${dailyCur.filter((v) => v != null)} sparkColor="#d4673f" />
      <${Stat} label="Income" icon="south_west" tint="#e4f2eb" color="#13795b" value=${money(D.sum.income)}
        delta=${incomeDelta} foot=${D.sum.income ? `${plural(D.txPeriod.filter((t) => incomeValue(t, D.catMap) > 0).length, 'credit')} this period` : 'No income recorded yet'} />
      <${Stat} label="Saved" icon="savings" tint="#f7efdc" color="#a37a22" value=${money(D.sum.net)}
        foot=${D.sum.savingsRate == null ? 'Add income to see your savings rate' : D.sum.savingsRate < 0 ? `${money(-D.sum.net, { compact: true })} more spent than earned` : `${pct(D.sum.savingsRate)} of income saved`} />
      <${Stat} label="Safe to spend" icon="verified_user" tint="#e6f1ec" color="#0e5a4a" value=${cur ? `${money(D.totals.perDay)}/day` : money(D.totals.left)}
        foot=${cur ? `${money(D.totals.left, { compact: true })} left in budgets · ${plural(D.totals.daysLeft, 'day')}` : 'Unspent budget that period'} />

      <${Card} class="span-8" title="Spending pace" sub=${cur ? 'Cumulative spend this period vs last period' : 'Cumulative spend vs the period before'}
        action=${html`<div class="legend"><span><i style="background:#1a7a63"></i>This period</span><span><i class="dash"></i>Last period</span></div>`}>
        ${D.sum.spend > 0 || D.sumPrev.spend > 0
          ? html`<${AreaChart} height=${300} labels=${labels}
              series=${[{ name: 'Last period', color: '#9ca1a9', values: dailyPrev, dashed: true }, { name: 'This period', color: '#1a7a63', values: dailyCur, area: true }]}
              refLine=${D.avg.spend > 0 ? { value: D.avg.spend, label: `Avg month ${money(D.avg.spend, { compact: true })}` } : null}
              tipTitle=${(i) => `Day ${i + 1}${D.daily[i] ? ` · ${fmtDayMonth(D.daily[i].date)}` : ''}`} />`
          : html`<${Empty} icon="show_chart" title="No spending yet">Add a transaction or connect SMS capture to see your pace.<//>`}
      <//>

      <${Card} class="span-4" title="Where it went" sub=${`${plural(D.sum.count, 'payment')} this period`} action=${html`<${CardLink} href="/insights">Insights<//>`}>
        ${donut.length ? html`<div class="col gap-16" style="align-items:center">
          <${Donut} data=${donut} size=${178} thickness=${20} active=${hoverCat} onHover=${setHoverCat}
            center=${hoverCat != null && donut[hoverCat] ? { label: donut[hoverCat].name.split(' ')[0], value: money(donut[hoverCat].value, { compact: true }), sub: pct(donut[hoverCat].share) } : { label: 'Spent', value: money(D.sum.spend, { compact: true }) }} />
          <div class="legend-list" style="width:100%">
            ${donut.map((r, i) => html`<div class=${hoverCat === i ? 'legend-row on' : 'legend-row'} onMouseEnter=${() => setHoverCat(i)} onMouseLeave=${() => setHoverCat(null)}
                onClick=${() => r.id !== 'other' && navigate(`/transactions?category=${r.id}`)}>
              <i style=${`background:${r.color}`}></i><span class="truncate">${r.name}</span><span class="p">${pct(r.share)}</span><b>${money(r.value, { compact: true })}</b>
            </div>`)}
          </div>
        </div>` : html`<${Empty} icon="donut_large" title="Nothing to show">Your category split appears after your first expense.<//>`}
      <//>

      <${Card} class="span-6" title="Budgets" sub=${D.totals.limit ? `${money(D.totals.spent)} of ${money(D.totals.limit)} · ${pct(D.totals.pct)}` : 'No budgets yet'} action=${html`<${CardLink} href="/budgets">All budgets<//>`}>
        ${D.budgets.length ? html`<div class="list">${D.budgets.slice(0, 6).map((b) => html`<div class="budget-mini">
          <${CatIcon} cat=${b.cat} size="sm" />
          <div>
            <div class="b-top"><span class="truncate">${b.cat.name}</span><span class="num ${b.state === 'over' ? 'neg' : 'muted'}">${money(b.spent, { compact: true })} / ${money(b.limit, { compact: true })}</span></div>
            <${Bar} value=${b.pct} state=${b.state} marker=${cur ? b.expectedPct : null} />
          </div>
        </div>`)}</div>` : html`<${Empty} icon="donut_large" title="Set your first budget" action=${html`<${Button} variant="soft" onClick=${() => navigate('/budgets')}>Set budgets<//>`}>Budgets warn you before you overspend.<//>`}
      <//>

      <${Card} class="span-6" title="Insights for you" sub="Personalised, updated in real time" action=${html`<${CardLink} href="/insights">See all<//>`}>
        ${D.insights.length ? html`<div class="col gap-4" style="margin:-6px">${D.insights.slice(0, 4).map((x) => html`<${InsightItem} x=${x} />`)}</div>`
          : html`<${Empty} icon="lightbulb" title="Insights will appear here">As you track spending, Artha spots patterns and savings for you.<//>`}
      <//>

      <${Card} class="span-8" title="Recent activity" action=${html`<${CardLink} href="/transactions">All transactions<//>`}>
        ${recent.length ? html`<div class="list" style="margin:-6px">${recent.map((t) => html`<${TxRow} tx=${t} D=${D} key=${t.id} dated />`)}</div>`
          : html`<${Empty} icon="receipt_long" title="No transactions yet" action=${html`<${Button} icon="add" onClick=${() => openModal('tx')}>Add transaction<//>`}>Add one manually, paste a bank SMS, or import your history.<//>`}
      <//>

      <div class="span-4 stack">
        <${DealsOverviewCard} D=${D} />
        <${WatchlistMini} D=${D} />
        <${ForecastCard} state=${state} D=${D} />
        <${Card} title="Coming up" sub="Bills & card dues in the next 2 weeks" action=${html`<${CardLink} href="/recurring">Recurring<//>`}>
          ${D.upcoming.length || D.cards.some((c) => c.balance > 0 && c.daysToDue != null && c.daysToDue <= 14) ? html`<div class="list" style="margin:-4px">
            ${D.cards.filter((c) => c.balance > 0 && c.daysToDue != null && c.daysToDue <= 14).map((c) => html`<div class="list-row">
              <${CatIcon} icon="credit_card" color="#D4507F" size="sm" />
              <div class="grow"><div class="truncate" style="font-weight:600">${c.account.name}</div><div class="xs muted">Card bill · due ${fmtDue(c.due, D.today)}</div></div>
              <b class="num">${money(c.balance, { compact: true })}</b>
            </div>`)}
            ${D.upcoming.slice(0, 5).map(({ bill, days }) => html`<div class="list-row">
              <${CatIcon} cat=${D.catMap.get(bill.category_id)} size="sm" />
              <div class="grow"><div class="truncate" style="font-weight:600">${bill.name}</div>
                <div class=${days < 0 ? 'xs neg' : 'xs muted'}>${days < 0 ? 'Overdue' : 'Due'} ${fmtDue(bill.next_due, D.today)}${bill.autopay ? ' · autopay' : ''}</div></div>
              <div class="col gap-4" style="align-items:flex-end"><b class="num">${money(bill.amount, { compact: true })}</b>
                ${!bill.autopay && days <= 3 && html`<button class="link-btn xs" onClick=${() => markBillPaid(bill)}>Mark paid</button>`}</div>
            </div>`)}
          </div>` : html`<p class="muted small">Nothing due soon. Add rent, SIPs and subscriptions in Recurring to get reminders.</p>`}
        <//>
        <${Card} title="Goals" action=${html`<${CardLink} href="/goals">All goals<//>`}>
          ${goals.length ? html`<div class="col gap-16">${goals.map((g) => {
            const gi = goalInfo(g, D.today);
            return html`<div>
              <div class="row between small mb-8"><span class="row gap-8" style="font-weight:600"><${CatIcon} icon=${g.icon} color=${g.color} size="sm" />${g.name}</span><span class="muted num">${pct(gi.pct)}</span></div>
              <${Bar} value=${gi.pct} state="ok" />
              <div class="row between xs muted mt-4"><span class="num">${money(gi.saved, { compact: true })} of ${money(gi.target, { compact: true })}</span><span>${gi.perMonth ? `${money(gi.perMonth, { compact: true })}/mo needed` : gi.status === 'done' ? 'Funded 🎉' : ''}</span></div>
            </div>`;
          })}</div>` : html`<p class="muted small">Set a goal — an emergency fund is a great first one.</p><div class="mt-12"><${Button} variant="soft" size="sm" icon="flag" onClick=${() => openModal('goal')}>New goal<//></div>`}
        <//>
      </div>
    </div>
  </div>`;
}

export function InsightItem({ x }) {
  return html`<div class=${`insight ${x.tone}`}>
    <span class="i-icon"><${Icon} name=${x.icon} /></span>
    <div class="grow">
      <div class="i-title">${x.title}</div>
      <div class="i-body">${x.body}</div>
      ${x.action && html`<a class="i-action" href=${'#' + x.action.href}>${x.action.label}<${Icon} name="chevron_right" /></a>`}
    </div>
  </div>`;
}

export function dashboardMeta(state) {
  const name = ((state.profile && state.profile.name) || '').split(' ')[0];
  return { title: `${greeting(nowParts().time)}${name ? `, ${name}` : ''}`, sub: "Here's where your money stands today." };
}
