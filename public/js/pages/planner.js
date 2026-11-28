// Planner: cash-flow forecast, debt payoff and financial freedom — built from your real numbers.
import { html, useMemo, useState, useWidth, cx } from '../lib/ui.js';
import { Card, CardLink, Icon, Button, Segmented, Badge, Bar, CatIcon, Empty } from '../components/common.js';
import { AreaChart, Sparkline } from '../components/charts.js';
import { useStore, useDerived, openModal } from '../data/store.js';
import { money, pct, plural, parseMoneyInput, currencySymbol } from '../lib/format.js';
import { addMonths, fmtDayMonth, fmtDayName, fmtMonthYear, monthShort } from '../lib/dates.js';
import { forecastCashflow, debtsFromAccounts, compareDebtStrategies, freedomInputs, freedomPlan } from '../core/planner.js';
import { loadPlanPrefs, savePlanPrefs, forecastPrefs, freedomPrefs, FREEDOM_KEYS } from '../data/plan-prefs.js';

const KIND = {
  income: { icon: 'south_west', color: '#13795b', label: 'Income' },
  card: { icon: 'credit_card', color: '#D4507F', label: 'Card bill · paid in full' },
  sip: { icon: 'trending_up', color: '#0E6B57', label: 'Investment' },
  emi: { icon: 'account_balance', color: '#66758A', label: 'EMI' },
  subscription: { icon: 'subscriptions', color: '#5B6CDB', label: 'Subscription' },
  rent: { icon: 'home', color: '#8D6A55', label: 'Rent' },
  insurance: { icon: 'shield', color: '#4E8F7F', label: 'Insurance' },
  detected: { icon: 'event_repeat', color: '#7B8794', label: 'Repeats monthly · spotted in your history' },
  bill: { icon: 'receipt_long', color: '#D99A29', label: 'Bill' },
};

const fmtMonths = (m) => {
  if (m == null) return 'never';
  if (m < 12) return plural(m, 'month');
  const y = Math.floor(m / 12);
  const r = m % 12;
  return `${y} yr${y === 1 ? '' : 's'}${r ? ` ${r} mo` : ''}`;
};
const yearsText = (y) => (y == null ? '—' : y === 0 ? 'now' : `${y.toFixed(y < 10 ? 1 : 0).replace(/\.0$/, '')} year${y === 1 ? '' : 's'}`);

function usePlanPrefs() {
  const [prefs, setPrefs] = useState(() => loadPlanPrefs());
  return [prefs, (patch) => setPrefs(savePlanPrefs(patch))];
}

export function SectionHead({ icon, title, sub, children }) {
  return html`<div class="plan-head">
    <span class="plan-head-icon"><${Icon} name=${icon} /></span>
    <div class="grow"><h2 class="plan-title">${title}</h2><p class="plan-sub">${sub}</p></div>
    ${children && html`<div class="plan-head-actions">${children}</div>`}
  </div>`;
}

function PlanStat({ label, value, unit, sub, tone, icon }) {
  return html`<div class=${cx('card plan-stat', tone && `tone-${tone}`)}>
    <span class="label">${icon && html`<${Icon} name=${icon} />`}${label}</span>
    <div class="ps-value num">${value}${unit && html`<small>${unit}</small>`}</div>
    ${sub && html`<div class="ps-sub">${sub}</div>`}
  </div>`;
}

// ---------------------------------------------------------------- forecast chart

let chartSeq = 0;
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

function ForecastChart({ fc, height = 280 }) {
  const [ref, width] = useWidth(720);
  const [hover, setHover] = useState(null);
  const gid = useMemo(() => `fcg${++chartSeq}`, []);
  const pts = fc.series;
  const n = pts.length;
  const padL = 56;
  const padR = 14;
  const padT = 24;
  const padB = 28;
  const w = Math.max(width, 260);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const vals = pts.map((p) => p.balance);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (fc.buffer > 0) {
    lo = Math.min(lo, fc.buffer);
    hi = Math.max(hi, fc.buffer);
  }
  const pad = (hi - lo || Math.abs(hi) || 1000) * 0.14;
  const step = niceStep((hi - lo + 2 * pad) / 4);
  let minY = Math.floor((lo - pad) / step) * step;
  if (lo >= 0 && minY < 0) minY = 0;
  const maxY = Math.max(minY + step, Math.ceil((hi + pad * 0.6) / step) * step);
  const ticks = [];
  for (let v = minY; v <= maxY + step / 1000; v += step) ticks.push(v);
  const x = (i) => padL + (n <= 1 ? innerW / 2 : (i * innerW) / (n - 1));
  const y = (v) => padT + innerH - ((v - minY) / (maxY - minY)) * innerH;
  const bottom = padT + innerH;
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.balance).toFixed(1)}`).join('');
  const area = `${line}L${x(n - 1).toFixed(1)},${bottom}L${x(0).toFixed(1)},${bottom}Z`;
  const lowIdx = Math.max(0, pts.findIndex((p) => p.date === fc.lowest.date));
  const lowBad = fc.lowest.balance < fc.buffer || fc.lowest.balance < 0;
  const markers = pts.map((p, i) => ({ p, i, net: p.events.reduce((a, e) => a + e.amount, 0) }))
    .filter((m) => m.p.events.length && Math.abs(m.net) >= Math.max(500, (maxY - minY) * 0.012));
  const maxAbs = Math.max(1, ...markers.map((m) => Math.abs(m.net)));
  const paydays = pts.map((p, i) => ({ p, i })).filter(({ p }) => p.events.some((e) => e.kind === 'income'));
  const labelEvery = Math.max(1, Math.ceil((n - 1) / Math.max(2, Math.floor(innerW / 86))));
  const onMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * w;
    setHover(Math.max(0, Math.min(n - 1, Math.round(((mx - padL) / innerW) * (n - 1)))));
  };
  const hp = hover != null ? pts[hover] : null;
  const lx = x(lowIdx);
  const lowAnchor = lx > w - 90 ? 'end' : lx < padL + 50 ? 'start' : 'middle';
  const lowY = y(fc.lowest.balance);
  const lowTextY = lowY + 22 > bottom - 2 ? lowY - 13 : lowY + 22;
  return html`<div class="chart fc-chart" ref=${ref}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img"
      aria-label=${`Projected balance: ${money(fc.startBalance)} today, lowest ${money(fc.lowest.balance)} on ${fmtDayMonth(fc.lowest.date)}, ${money(fc.endBalance)} after ${fc.days} days`}>
      <defs><linearGradient id=${gid} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#1a7a63" stop-opacity="0.22" /><stop offset="100%" stop-color="#1a7a63" stop-opacity="0.01" />
      </linearGradient></defs>
      ${minY < 0 && html`<rect x=${padL} y=${y(0)} width=${innerW} height=${bottom - y(0)} fill="#c2492a" opacity="0.06" />`}
      ${ticks.map((t) => html`<g>
        <line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(t)} y2=${y(t)} />
        <text class="axis" x=${padL - 10} y=${y(t) + 4} text-anchor="end">${money(t, { compact: true })}</text>
      </g>`)}
      ${minY < 0 && html`<line x1=${padL} x2=${w - padR} y1=${y(0)} y2=${y(0)} stroke="#c2492a" stroke-width="1.2" opacity="0.55" />`}
      ${paydays.map(({ i }) => html`<g>
        <line class="fc-vline" x1=${x(i)} x2=${x(i)} y1=${padT - 4} y2=${bottom} />
        <text class="fc-vlabel" x=${x(i)} y=${padT - 9} text-anchor=${x(i) > w - 40 ? 'end' : 'middle'}>Payday</text>
      </g>`)}
      ${fc.buffer > 0 && html`<g>
        <line x1=${padL} x2=${w - padR} y1=${y(fc.buffer)} y2=${y(fc.buffer)} stroke="#b0730f" stroke-width="1.25" stroke-dasharray="5 5" opacity="0.85" />
        <text x=${w - padR} y=${y(fc.buffer) - 6} text-anchor="end" class="fc-buffer-label">Buffer ${money(fc.buffer, { compact: true })}</text>
      </g>`}
      <path d=${area} fill=${`url(#${gid})`} />
      <path d=${line} fill="none" stroke="#1a7a63" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
      ${markers.map((m) => html`<circle cx=${x(m.i)} cy=${y(m.p.balance)} r=${(3 + 2.6 * Math.sqrt(Math.abs(m.net) / maxAbs)).toFixed(1)}
        fill=${m.net > 0 ? '#13795b' : '#d4673f'} stroke="#fff" stroke-width="1.5" />`)}
      <g>
        <circle cx=${lx} cy=${lowY} r="8" fill="none" stroke=${lowBad ? '#c2492a' : '#3a3f47'} stroke-width="1.4" opacity="0.8" />
        <text x=${lx} y=${lowTextY} text-anchor=${lowAnchor} class=${cx('fc-low-label', lowBad && 'bad')}>Lowest ${money(fc.lowest.balance, { compact: true })}</text>
      </g>
      ${pts.map((p, i) => i % labelEvery === 0 && (i === 0 || n - 1 - i >= labelEvery / 2 || i === n - 1) && html`<text class="axis" x=${x(i)} y=${height - 6}
        text-anchor=${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>${i === 0 ? 'Today' : fmtDayMonth(p.date)}</text>`)}
      ${hp && html`<g>
        <line class="hover-line" x1=${x(hover)} x2=${x(hover)} y1=${padT} y2=${bottom} />
        <circle cx=${x(hover)} cy=${y(hp.balance)} r="4.5" fill="#fff" stroke="#1a7a63" stroke-width="2" />
      </g>`}
      <rect x=${padL} y="0" width=${innerW} height=${height} fill="transparent" style="cursor:crosshair"
        onPointerMove=${onMove} onPointerDown=${onMove} onPointerLeave=${() => setHover(null)} />
    </svg>
    ${hp && html`<div class="chart-tip fc-tip" style=${`left:${Math.min(84, Math.max(16, (x(hover) / w) * 100))}%;top:${Math.max(10, y(hp.balance))}px`}>
      <div class="tt">${hover === 0 ? 'Today' : fmtDayName(hp.date)}</div>
      <div class="tr"><span>Projected balance</span><b>${money(hp.balance)}</b></div>
      ${hp.events.slice(0, 4).map((e) => html`<div class="tr"><span class="truncate fc-tip-l">${e.label}</span><b class=${e.amount > 0 ? 'pos' : ''}>${money(e.amount, { sign: true })}</b></div>`)}
      ${hp.events.length > 4 && html`<div class="tr faint"><span>+${hp.events.length - 4} more</span></div>`}
      ${hp.burn > 0 && html`<div class="tr faint"><span>Everyday spending</span><b>${money(-hp.burn)}</b></div>`}
    </div>`}
  </div>`;
}

// ---------------------------------------------------------------- forecast section

function EventRow({ e, D, after }) {
  const k = KIND[e.kind] || KIND.bill;
  const cat = e.category_id ? D.catMap.get(e.category_id) : null;
  const own = e.kind === 'income' || e.kind === 'card' || !cat;
  return html`<div class="fc-event">
    <div class="fc-date"><b>${Number(e.date.slice(8, 10))}</b><span>${monthShort(e.date)}</span></div>
    <${CatIcon} cat=${own ? null : cat} icon=${own ? k.icon : undefined} color=${own ? k.color : undefined} size="sm" />
    <div class="grow"><div class="truncate fc-ev-name">${e.label}</div><div class="xs muted truncate">${e.kind === 'income' ? 'Expected pay · from your history' : k.label}</div></div>
    <div class="right"><b class=${cx('num', e.amount > 0 && 'pos')}>${money(e.amount, { sign: e.amount > 0 })}</b>${after != null && html`<div class="xs faint num">→ ${money(after, { compact: true })}</div>`}</div>
  </div>`;
}

function ForecastSection({ s, D, prefs, setPrefs }) {
  const { days, buffer } = forecastPrefs(prefs);
  const [bufText, setBufText] = useState(buffer ? String(buffer) : '');
  const [all, setAll] = useState(false);
  const fc = useMemo(() => forecastCashflow(s, D.today, { days, buffer }), [s.dataVersion, D.today, days, buffer]);
  const a = fc.assumptions;
  const head = html`<${SectionHead} icon="show_chart" title="Cash-flow forecast" sub="Where your bank balance is heading — bills, paydays and everyday spending, day by day.">
    <${Segmented} options=${[30, 60, 90].map((d) => ({ value: d, label: `${d} days` }))} value=${days} onChange=${(v) => setPrefs({ days: v })} label="Forecast length" />
    <label class="plan-buffer" title="Warn me if my balance is projected to fall below this">
      <span>Keep at least</span>
      <span class="input-group"><span class="prefix">${currencySymbol()}</span>
        <input class="input" inputmode="numeric" placeholder="0" value=${bufText} aria-label="Minimum balance to keep"
          onInput=${(e) => { const t = e.currentTarget.value; setBufText(t); const v = parseMoneyInput(t); setPrefs({ buffer: Number.isFinite(v) && v > 0 ? Math.round(v) : 0 }); }} />
      </span>
    </label>
  <//>`;
  if (!fc.hasData) {
    return html`<section class="plan-section" id="plan-forecast">${head}
      <${Card}><${Empty} icon="account_balance_wallet" title="Add your bank accounts to see a forecast"
        action=${html`<${Button} icon="add" onClick=${() => openModal('account')}>Add account<//>`}>
        The forecast starts from your bank, cash and wallet balances, then adds your bills, paydays and usual spending.<//><//>
    </section>`;
  }
  const below = fc.firstBelow;
  const tight = !below && fc.lowest.balance < buffer + a.burnPerDay * 7;
  const end = fc.monthEnd || { date: fc.series[fc.series.length - 1].date, balance: fc.endBalance };
  const endDelta = end.balance - fc.startBalance;
  const balAfter = new Map(fc.series.map((p) => [p.date, p.balance]));
  const shown = all ? fc.events : fc.events.slice(0, 7);
  const floor = buffer > 0 ? `your ${money(buffer)} buffer` : 'zero';
  const salary = a.income[0];
  const busiest = a.weekdayWeighted ? a.weekdayFactors.reduce((b, f, i) => (f > a.weekdayFactors[b] ? i : b), 0) : null;
  const DAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  return html`<section class="plan-section" id="plan-forecast">
    ${head}
    <div class="plan-stats">
      <${PlanStat} icon="account_balance_wallet" label="Today" value=${money(fc.startBalance)} sub=${`${plural(a.accounts.length, 'account')} · bank, cash & wallets`} />
      <${PlanStat} icon="trending_down" label="Lowest point" tone=${below ? 'neg' : tight ? 'warn' : null} value=${money(fc.lowest.balance)}
        sub=${fc.lowest.inDays === 0 ? 'Today' : `${fmtDayName(fc.lowest.date)} · in ${plural(fc.lowest.inDays, 'day')}`} />
      <${PlanStat} icon="verified_user" label=${fc.safeBasis === 'payday' ? (fc.safeDays < 7 ? 'Spendable before payday' : 'Spendable until payday') : 'Spendable per day'}
        value=${fc.safeBasis === 'payday' && fc.safeDays < 7 ? money(Math.max(0, fc.safePerDay) * fc.safeDays, { compact: fc.safePerDay * fc.safeDays >= 100000 }) : money(fc.safePerDay, { compact: fc.safePerDay >= 100000 })}
        unit=${fc.safeBasis === 'payday' && fc.safeDays < 7 ? '' : '/day'}
        tone=${fc.safePerDay <= 0 ? 'neg' : null}
        sub=${`${fc.safeBasis === 'payday' ? `${plural(fc.safeDays, 'day')} to ${fmtDayMonth(fc.safeUntil)}` : `next ${plural(fc.safeDays, 'day')}`}, after bills${a.burnEnough ? ` · you usually spend ${money(a.burnPerDay)}` : ''}`} />
      <${PlanStat} icon="flag" label=${fc.monthEnd ? 'End of this period' : `In ${days} days`} value=${money(end.balance)}
        sub=${html`${fmtDayMonth(end.date)} · <span class=${endDelta >= 0 ? 'pos' : 'neg'}>${money(endDelta, { sign: true, compact: true })}</span> vs today`} />
    </div>
    ${below ? html`<div class="callout neg plan-callout"><${Icon} name="warning" /><span>Your balance could fall below ${floor} on <b>${fmtDayName(below)}</b>.
        The lowest point is ${money(fc.lowest.balance)} on ${fmtDayMonth(fc.lowest.date)} — ${fc.nextPayday ? 'moving money in, or shifting a payment until after payday, would keep you clear.' : 'moving money in or trimming spending before then would keep you clear.'}</span></div>`
      : html`<div class=${cx('callout plan-callout', tight ? 'warn' : 'pos')}><${Icon} name=${tight ? 'info' : 'check_circle'} /><span>${tight
        ? html`You stay above ${floor}, but only just — the low point is ${money(fc.lowest.balance)} on ${fmtDayMonth(fc.lowest.date)}.`
        : html`You stay above ${floor} for the next ${days} days. The low point is ${money(fc.lowest.balance)} on ${fmtDayMonth(fc.lowest.date)}${fc.nextPayday && fc.lowest.date < fc.nextPayday.date ? ', just before payday' : ''}.`}</span></div>`}
    <div class="grid mt-16">
      <${Card} class="span-8" title="Projected balance" sub=${`Next ${days} days · a projection, not a promise`}
        action=${html`<div class="legend hide-sm"><span><i style="background:#1a7a63"></i>Balance</span><span><i class="dot" style="background:#13795b"></i>Money in</span><span><i class="dot" style="background:#d4673f"></i>Money out</span>${buffer > 0 && html`<span><i class="dash buffer"></i>Buffer</span>`}</div>`}>
        <${ForecastChart} fc=${fc} height=${336} />
      <//>
      <${Card} class="span-4 fc-upcoming" title="Coming up" sub=${`${money(fc.totals.inflow, { compact: true })} in · ${money(fc.totals.outflow, { compact: true })} out · ${money(fc.totals.burn, { compact: true })} everyday`}>
        ${fc.events.length ? html`<div class="fc-events">${shown.map((e, i) => html`<${EventRow} e=${e} D=${D} key=${i}
            after=${i === shown.length - 1 || shown[i + 1].date !== e.date ? balAfter.get(e.date) : null} />`)}</div>
          ${fc.events.length > 7 && html`<button class="link-btn small mt-8" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${fc.events.length}`}</button>`}`
          : html`<p class="muted small">Nothing scheduled. Add rent, EMIs, SIPs and subscriptions in <a href="#/recurring">Recurring</a> so they show up here.</p>`}
      <//>
      <${Card} class="span-12" title="How this forecast works" sub="Plain assumptions from your own data — change your accounts, bills or the buffer and it updates instantly">
        <div class="fc-how">
          <div><${Icon} name="account_balance_wallet" /><p><b>Starts at ${money(fc.startBalance)}</b> — ${a.accounts.length ? a.accounts.map((x) => `${x.name} ${money(x.balance, { compact: true })}`).join(' · ') : 'no bank, cash or wallet accounts yet'}.</p></div>
          <div><${Icon} name="work" /><p>${salary ? html`<b>Pay of about ${money(salary.amount)}</b> around day ${salary.day} each month, spotted in ${plural(salary.count, 'credit')}${a.income.length > 1 ? ` (+${a.income.length - 1} more regular income)` : ''}.` : html`<b>No regular income spotted</b> yet, so no paydays are projected.`}</p></div>
          <div><${Icon} name="event_repeat" /><p>${a.bills ? html`<b>${plural(a.bills, 'recurring payment')}</b> from Recurring` : html`<b>No recurring payments</b> set up in <a href="#/recurring">Recurring</a>`}${a.detected ? html`, <b>${a.detected}</b> more spotted in your history` : ''}${a.cards ? html`, and <b>${plural(a.cards, 'card balance')}</b> paid in full on the due date` : ''}.</p></div>
          <div><${Icon} name="shopping_bag" /><p>${a.burnEnough ? html`<b>Everyday spending of about ${money(a.burnPerDay)}/day</b> — a typical day over the last ${a.burnDays} days, leaving out fixed bills and transfers and capping the biggest 10% of days.${busiest != null && a.weekdayFactors[busiest] > 1.1 ? ` ${DAYS[busiest]} run higher (×${a.weekdayFactors[busiest].toFixed(2)}).` : ''}` : html`<b>Not enough history</b> for everyday spending yet — only scheduled items are counted.`}</p></div>
          <div><${Icon} name="info" /><p>Card spends count on the day you make them. One-off purchases, bonuses and price changes aren't included.${a.notes.length ? ` ${a.notes.join(' ')}` : ''}</p></div>
        </div>
      <//>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- debt payoff

const MIN_NOTE = { rule: '5% of balance or ₹500', bill: 'EMI from Recurring', estimate: 'estimated 5-year EMI', custom: 'your number' };
function aprNote(d) {
  if (d.aprSource === 'custom') return 'your rate';
  if (d.aprSource === 'account') return 'from Portfolio';
  return d.kind === 'card' ? '≈3.5% a month, typical' : 'assumed — edit if you know it';
}

function DebtRow({ d, o, onChange }) {
  return html`<div class=${cx('debt-row', !d.include && 'off')}>
    <div class="dr-name">
      <${CatIcon} icon=${d.kind === 'card' ? 'credit_card' : 'real_estate_agent'} color=${d.kind === 'card' ? '#D4507F' : '#66758A'} size="sm" />
      <div class="grow">
        <div class="truncate"><b>${d.name}</b></div>
        <div class="xs muted">${d.kind === 'card' ? 'Credit card' : 'Loan'} · <span class="num">${money(d.balance)}</span></div>
        ${d.paysMonthly && html`<div class="xs dr-hint"><${Icon} name="info" />Paid every month — if you clear it in full, it costs no interest.</div>`}
      </div>
    </div>
    <label class="dr-field"><span class="xs muted">Interest / year</span>
      <span class="input-group suffix"><input class="input" inputmode="decimal" value=${o.apr != null ? o.apr : String(d.apr)} aria-label=${`${d.name} interest rate`}
        onInput=${(e) => onChange({ apr: e.currentTarget.value })} /><span class="suffix-text">%</span></span>
      <span class="xs faint">${aprNote(d)}</span></label>
    <label class="dr-field"><span class="xs muted">Minimum / month</span>
      <span class="input-group"><span class="prefix">${currencySymbol()}</span><input class="input" inputmode="numeric" value=${o.min != null ? o.min : String(Math.round(d.minPayment))} aria-label=${`${d.name} minimum payment`}
        onInput=${(e) => onChange({ min: e.currentTarget.value })} /></span>
      <span class="xs faint">${MIN_NOTE[d.minSource] || ''}</span></label>
    <label class="dr-incl" title="Include in the plan"><input type="checkbox" checked=${d.include} onChange=${(e) => onChange({ include: e.currentTarget.checked })} /><span class="xs">Include</span></label>
  </div>`;
}

function StrategyTile({ title, sub, plan, best, active, onPick }) {
  const never = plan.neverPaysOff;
  return html`<button type="button" class=${cx('card strat', active && 'on', never && 'never', !onPick && 'static')} onClick=${onPick || undefined} aria-pressed=${onPick ? !!active : undefined}>
    <div class="row between"><b>${title}</b>${best && html`<${Badge} tone="pos" icon="savings">Least interest<//>`}${never && html`<${Badge} tone="neg">Never clears<//>`}${active && !best && html`<${Badge} tone="brand">Selected<//>`}</div>
    <div class="xs muted">${sub}</div>
    <div class="strat-date num">${never ? '—' : plan.months === 0 ? 'Now' : fmtMonthYear(plan.debtFreeDate)}</div>
    <div class="xs muted">${never ? 'Payments don’t outpace interest' : `Debt-free in ${fmtMonths(plan.months)}`}</div>
    <div class="strat-int"><span class="xs muted">Total interest</span><b class="num">${never ? 'Keeps growing' : money(plan.totalInterest)}</b></div>
  </button>`;
}

function DebtSection({ s, D, prefs, setPrefs }) {
  const overrides = prefs.debts && typeof prefs.debts === 'object' ? prefs.debts : {};
  const extra = Math.max(0, Number(prefs.extra) || 0);
  const strategy = prefs.strategy === 'snowball' ? 'snowball' : 'avalanche';
  const debts = useMemo(() => debtsFromAccounts(s.accounts, overrides, { bills: s.bills, transactions: s.transactions, today: D.today }),
    [s.dataVersion, JSON.stringify(overrides), D.today]);
  const cmp = useMemo(() => compareDebtStrategies(debts, { extra, start: D.today }), [debts, extra, D.today]);
  // With no extra payment yet, show what a modest one would do (computed, not assumed).
  const nudge = useMemo(() => (extra === 0 ? compareDebtStrategies(debts, { extra: 5000, start: D.today }) : null), [debts, extra, D.today]);
  const head = html`<${SectionHead} icon="credit_score" title="Debt payoff" sub="The fastest, cheapest way out of card balances and loans — and what an extra payment is worth." />`;
  if (!debts.length) {
    return html`<section class="plan-section" id="plan-debt">${head}<${Card}>
      <${Empty} icon="celebration" title="No debts to plan" action=${html`<${Button} variant="soft" icon="add" onClick=${() => openModal('account', { preset: { type: 'loan' } })}>Add a loan or card<//>`}>
        There are no card balances or loans in your Portfolio. If you have any, add them to see a payoff plan.<//>
    <//></section>`;
  }
  const setDebt = (id, patch) => setPrefs({ debts: { ...overrides, [id]: { ...(overrides[id] || {}), ...patch } } });
  const plan = cmp[strategy];
  const included = debts.filter((d) => d.include);
  const surplus = Math.max(0, D.avg.income - D.avg.spend);
  const maxExtra = Math.min(200000, Math.max(20000, Math.ceil(surplus / 5000) * 5000));
  const same = !cmp.avalanche.neverPaysOff && cmp.avalanche.order.join() === cmp.snowball.order.join();
  const firstClear = (p) => p.debts.reduce((m, d) => (d.payoffMonth != null && (m == null || d.payoffMonth < m) ? d.payoffMonth : m), null);
  const byId = new Map(plan.debts.map((d) => [d.id, d]));
  const finite = ['avalanche', 'snowball', 'minimum'].map((k) => cmp[k]).filter((p) => !p.neverPaysOff).map((p) => p.months);
  const len = Math.max(2, Math.min(121, (finite.length ? Math.max(...finite) : 36) + 1));
  const other = strategy === 'avalanche' ? 'snowball' : 'avalanche';
  const seriesOf = (p) => Array.from({ length: len }, (_, i) => (p.series[i] ? p.series[i].total : 0));
  const labels = Array.from({ length: len }, (_, i) => { const d = addMonths(D.today, i); return `${monthShort(d)} ${d.slice(2, 4)}`; });
  const stuck = plan.stuck.map((id) => debts.find((d) => d.id === id)).filter(Boolean);
  const paysMonthly = included.filter((d) => d.paysMonthly);
  const name = (k) => (k === 'avalanche' ? 'Avalanche' : 'Snowball');
  return html`<section class="plan-section" id="plan-debt">
    ${head}
    <div class="grid">
      <${Card} class="span-7" title="Your debts" sub=${included.length ? `${money(cmp.total)} across ${plural(included.length, 'balance')} · rates and minimums are editable` : 'Nothing included — tick a debt to plan it'}
        action=${Object.keys(overrides).length ? html`<button class="link-btn small" onClick=${() => setPrefs({ debts: {} })}>Reset</button>` : null}>
        <div class="debt-list">${debts.map((d) => html`<${DebtRow} key=${d.id} d=${d} o=${overrides[d.id] || {}} onChange=${(p) => setDebt(d.id, p)} />`)}</div>
        ${paysMonthly.length > 0 && html`<button class="link-btn xs mt-12" onClick=${() => setPrefs({ debts: { ...overrides, ...Object.fromEntries(paysMonthly.map((d) => [d.id, { ...(overrides[d.id] || {}), include: false }])) } })}>Leave out the cards I pay in full every month</button>`}
      <//>
      <${Card} class="span-5 debt-plan" title="Your plan" sub="Pay every minimum, then put everything extra on one debt at a time">
        <${Segmented} block options=${[{ value: 'avalanche', label: 'Avalanche' }, { value: 'snowball', label: 'Snowball' }]} value=${strategy} onChange=${(v) => setPrefs({ strategy: v })} label="Payoff method" />
        <p class="xs muted mt-8">${strategy === 'avalanche' ? 'Highest interest rate first — the least interest overall.' : 'Smallest balance first — quick wins that keep you going.'}</p>
        <div class="mt-16">
          <div class="row between small"><span class="muted">Extra each month</span><b class="num">${money(extra)}</b></div>
          <input type="range" class="plan-range" min="0" max=${maxExtra} step="500" value=${Math.min(extra, maxExtra)} aria-label="Extra payment each month"
            onInput=${(e) => setPrefs({ extra: Number(e.currentTarget.value) })} />
          <div class="row between xs faint"><span>${money(0)}</span><span>${money(maxExtra, { compact: true })}</span></div>
        </div>
        ${!included.length ? html`<p class="muted small mt-16">Tick at least one debt to see a plan.</p>`
          : plan.neverPaysOff ? html`<div class="callout neg mt-16"><${Icon} name="error" /><span><b>These payments never clear the debt.</b> Interest adds about ${money(plan.interestPerMonth)} a month${stuck.length ? ` — ${stuck.map((d) => d.name).join(', ')} ${stuck.length === 1 ? 'has a minimum' : 'have minimums'} below the interest` : ''}. Raise a minimum or add an extra payment.</span></div>`
          : html`<div class="debt-headline mt-16">
            <span class="label">Debt-free by</span>
            <div class="display num">${plan.months === 0 ? 'Now' : fmtMonthYear(plan.debtFreeDate)}</div>
            <div class="small muted">${fmtMonths(plan.months)} · ${money(plan.monthlyPayment)}/month · ${money(plan.totalInterest)} interest</div>
          </div>
          <div class="callout brand mt-12"><${Icon} name="savings" /><span>${cmp.minimum.neverPaysOff
            ? html`Paying only the minimums would <b>never</b> clear your debts — this plan does.`
            : cmp.interestSaved > 0.5 ? html`<b>${money(cmp.interestSaved)} less interest</b>${cmp.monthsSaved > 0 ? html` and debt-free <b>${fmtMonths(cmp.monthsSaved)} sooner</b>` : ''} than paying only the minimums.`
              : html`Paying a little more than the minimums is what cuts the interest.`}
            ${nudge && !nudge[strategy].neverPaysOff && plan.months - nudge[strategy].months > 0 && html`<span class="debt-nudge">An extra ${money(5000)} a month would make it <b>${fmtMonthYear(nudge[strategy].debtFreeDate)}</b> — ${fmtMonths(plan.months - nudge[strategy].months)} sooner, with ${money(plan.totalInterest - nudge[strategy].totalInterest)} less interest.</span>`}</span></div>`}
      <//>
      ${included.length > 0 && html`<div class="span-12 strat-row">
        <${StrategyTile} title="Avalanche" sub="Highest interest first" plan=${cmp.avalanche} active=${strategy === 'avalanche'} best=${!cmp.avalanche.neverPaysOff && (cmp.snowballExtraInterest || 0) > 0.5} onPick=${() => setPrefs({ strategy: 'avalanche' })} />
        <${StrategyTile} title="Snowball" sub="Smallest balance first" plan=${cmp.snowball} active=${strategy === 'snowball'} onPick=${() => setPrefs({ strategy: 'snowball' })} />
        <${StrategyTile} title="Minimums only" sub="No extra, nothing rolled over" plan=${cmp.minimum} />
      </div>
      <${Card} class="span-8" title="Balance over time" sub=${same ? 'Avalanche and snowball match here — your highest-rate debts are also your smallest' : cmp.snowballExtraInterest != null ? `Snowball costs ${money(cmp.snowballExtraInterest)} more interest, but clears its first debt in month ${firstClear(cmp.snowball)} (avalanche: month ${firstClear(cmp.avalanche)})` : 'Total owed each month'}
        action=${html`<div class="legend hide-sm"><span><i style="background:#1a7a63"></i>${name(strategy)}</span>${!same && html`<span><i style="background:#c9952d"></i>${name(other)}</span>`}<span><i class="dash"></i>Minimums</span></div>`}>
        <${AreaChart} height=${250} labels=${labels} xTicks=${6}
          series=${[
            { name: 'Minimums only', color: '#9ca1a9', values: seriesOf(cmp.minimum), dashed: true },
            ...(same ? [] : [{ name: name(other), color: '#c9952d', values: seriesOf(cmp[other]) }]),
            { name: name(strategy), color: '#1a7a63', values: seriesOf(plan), area: true },
          ]}
          tipTitle=${(i) => (i === 0 ? 'Today' : `Month ${i} · ${fmtMonthYear(addMonths(D.today, i))}`)} />
      <//>
      <${Card} class="span-4" title="Payoff order" sub=${strategy === 'avalanche' ? 'Highest rate first' : 'Smallest balance first'}>
        <ol class="payoff">${[...plan.order, ...plan.debts.filter((d) => d.payoffMonth == null).map((d) => d.id)].map((id, i) => {
          const d = byId.get(id);
          return d && html`<li><span class="po-n">${i + 1}</span><div class="grow"><b class="truncate">${d.name}</b>
            <div class="xs muted">${d.payoffMonth != null ? `Paid off ${fmtMonthYear(d.payoffDate)} · month ${d.payoffMonth}` : 'Not cleared at these payments'}</div></div>
            <div class="right xs"><span class="muted">interest</span><div class="num"><b>${money(d.interest)}</b></div></div></li>`;
        })}</ol>
      <//>`}
    </div>
  </section>`;
}

// ---------------------------------------------------------------- financial freedom

function SliderRow({ label, value, min, max, step, onChange, format, hint }) {
  return html`<div class="fi-input">
    <div class="row between"><label class="small">${label}</label><b class="num">${format(value)}</b></div>
    <input type="range" class="plan-range" min=${min} max=${max} step=${step} value=${Math.min(max, Math.max(min, value))} aria-label=${label}
      onInput=${(e) => onChange(Number(e.currentTarget.value))} />
    ${hint && html`<div class="xs faint">${hint}</div>`}
  </div>`;
}

function FreedomSection({ s, D, prefs, setPrefs }) {
  const base = useMemo(() => freedomInputs(s, D.today), [s.dataVersion, D.today]);
  const saved = prefs.freedom && typeof prefs.freedom === 'object' ? prefs.freedom : {};
  const inputs = freedomPrefs(base, prefs);
  const plan = useMemo(() => freedomPlan({ ...inputs, start: D.today }), [JSON.stringify(inputs), D.today]);
  const set = (k) => (v) => setPrefs({ freedom: { ...saved, [k]: v } });
  const edited = FREEDOM_KEYS.some((k) => saved[k] != null);
  const roundUp = (v, stepv) => Math.ceil(v / stepv) * stepv;
  const expMax = roundUp(Math.max(2400000, base.annualExpenses * 2.5, inputs.annualExpenses), 100000);
  const invMax = roundUp(Math.max(10000000, base.invested * 3, inputs.invested), 500000);
  const savMax = roundUp(Math.max(200000, base.monthlySavings * 2.5, inputs.monthlySavings), 5000);
  const year0 = Number(D.today.slice(0, 4));
  const sens = plan.sensitivity;
  return html`<section class="plan-section" id="plan-freedom">
    <${SectionHead} icon="beach_access" title="Financial freedom" sub="When your investments could pay for your lifestyle — in today's rupees.">
      ${edited && html`<button class="link-btn small row gap-4" onClick=${() => setPrefs({ freedom: {} })}><${Icon} name="restore" size=${16} />Use my numbers</button>`}
    <//>
    <div class="grid">
      <${Card} class="span-5" title="Your numbers" sub=${base.months ? `Prefilled from ${plural(base.months, 'month')} of your data — slide to explore` : 'Not enough history yet — set your numbers to explore'}>
        <div class="col gap-16">
          <${SliderRow} label="Yearly expenses" value=${inputs.annualExpenses} min=${0} max=${expMax} step=${10000} onChange=${set('annualExpenses')} format=${(v) => money(v)}
            hint=${base.months ? `≈ ${money(base.monthlySpend)}/month on average — transfers and investments aren't spending` : 'What you spend in a year, today'} />
          <${SliderRow} label="Invested today" value=${inputs.invested} min=${0} max=${invMax} step=${50000} onChange=${set('invested')} format=${(v) => money(v)}
            hint=${base.investments.length ? `${plural(base.investments.length, 'investment account')} in Portfolio (cash and property not counted)` : 'Stocks, mutual funds, PF, PPF, NPS, deposits'} />
          <${SliderRow} label="Invested each month" value=${inputs.monthlySavings} min=${0} max=${savMax} step=${1000} onChange=${set('monthlySavings')} format=${(v) => money(v)}
            hint=${base.months ? `Your income minus spending averaged ${money(base.monthlySavings)}/month` : 'How much you can put away monthly'} />
          <div class="fi-grid">
            <${SliderRow} label="Return / year" value=${inputs.returnPct} min=${4} max=${15} step=${0.5} onChange=${set('returnPct')} format=${(v) => `${v}%`} />
            <${SliderRow} label="Inflation" value=${inputs.inflationPct} min=${2} max=${10} step=${0.5} onChange=${set('inflationPct')} format=${(v) => `${v}%`} />
            <${SliderRow} label="Safe withdrawal" value=${inputs.swrPct} min=${2.5} max=${5} step=${0.25} onChange=${set('swrPct')} format=${(v) => `${v}%`} />
            <div class="fi-input"><label class="small" for="fi-age">Your age <span class="faint">(optional)</span></label>
              <input id="fi-age" class="input" inputmode="numeric" placeholder="e.g. 32" value=${inputs.age != null ? String(inputs.age) : ''}
                onInput=${(e) => { const v = parseInt(e.currentTarget.value, 10); setPrefs({ freedom: { ...saved, age: v > 0 && v < 100 ? v : null } }); }} /></div>
          </div>
        </div>
      <//>
      <${Card} class="span-7 fi-result">
        ${!(inputs.annualExpenses > 0) ? html`<${Empty} icon="beach_access" title="Add your yearly expenses">Track a month or two of spending (or set the slider) and Artha works out your number.<//>` : html`
        <div class="fi-top">
          <div>
            <span class="label">Your FI number</span>
            <div class="fi-number display num">${money(plan.fiNumber, { compact: true })}</div>
            <div class="small muted">${money(plan.monthlyExpenses)}/month of spending ÷ ${plan.swrPct}% safe withdrawal</div>
          </div>
          <div class="fi-when">
            <span class="label">${plan.alreadyFI ? 'Status' : 'Financially free in'}</span>
            <div class="fi-years display num">${plan.alreadyFI ? 'Already there' : plan.reachable ? yearsText(plan.years) : '60+ years'}</div>
            <div class="small muted">${plan.alreadyFI ? 'Your investments could fund your current lifestyle' : plan.reachable ? `around ${fmtMonthYear(plan.date)}${plan.fiAge != null ? ` · age ${Math.floor(plan.fiAge)}` : ''}` : 'Not within 60 years at this pace'}</div>
          </div>
        </div>
        <div class="mt-16">
          <div class="row between xs mb-8"><span class="muted"><b class="ink num">${money(plan.invested, { compact: true })}</b> invested</span><span class="muted"><b class="ink">${pct(plan.progress, plan.progress < 0.1 ? 1 : 0)}</b> of the way</span></div>
          <${Bar} value=${plan.progress} state="ok" thick />
        </div>
        <div class="mt-16">
          <${AreaChart} height=${210} labels=${plan.series.map((p) => (p.year === 0 ? 'Now' : String(year0 + p.year)))} xTicks=${6}
            series=${[{ name: 'Invested (today’s ₹)', color: '#1a7a63', values: plan.series.map((p) => p.balance), area: true }]}
            refLine=${{ value: plan.fiNumber, label: `FI ${money(plan.fiNumber, { compact: true })}`, color: '#b0730f' }}
            tipTitle=${(i) => { const p = plan.series[i]; return p.year === 0 ? 'Today' : `${year0 + p.year}${p.age != null ? ` · age ${Math.floor(p.age)}` : ''}`; }} />
        </div>
        <div class="callout brand mt-12"><${Icon} name="lightbulb" /><span>${sens.yearsSaved != null && sens.yearsSaved > 0
          ? html`Investing <b>${money(sens.step)} more a month</b> gets you there about <b>${yearsText(sens.yearsSaved)} sooner</b>.`
          : sens.unlocks ? html`Investing <b>${money(sens.step)} more a month</b> would bring it within reach — about ${yearsText(sens.years)}.`
            : plan.alreadyFI ? html`Anything you invest from here is a safety margin.` : html`Spending less helps twice: you save more <i>and</i> need a smaller number.`}</span></div>
        <p class="xs muted mt-12">Everything is in today's rupees: money grows at the real return (${plan.returnPct}% − ${plan.inflationPct}% inflation ≈ ${plan.realReturnPct}% a year) and monthly investing rises with inflation. Expenses include EMIs — clearing loans lowers your number. A rule of thumb, not advice.</p>`}
      <//>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- page

export function Planner() {
  const s = useStore();
  const D = useDerived();
  const [prefs, setPrefs] = usePlanPrefs();
  const jump = (id) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return html`<div class="page plan">
    <div class="plan-jump" role="navigation" aria-label="Planner sections">
      ${[['plan-forecast', 'show_chart', 'Cash-flow forecast'], ['plan-debt', 'credit_score', 'Debt payoff'], ['plan-freedom', 'beach_access', 'Financial freedom']]
        .map(([id, icon, label]) => html`<button type="button" class="plan-pill" onClick=${() => jump(id)}><${Icon} name=${icon} />${label}</button>`)}
    </div>
    <${ForecastSection} s=${s} D=${D} prefs=${prefs} setPrefs=${setPrefs} />
    <${DebtSection} s=${s} D=${D} prefs=${prefs} setPrefs=${setPrefs} />
    <${FreedomSection} s=${s} D=${D} prefs=${prefs} setPrefs=${setPrefs} />
    <p class="plan-disclaimer"><${Icon} name="info" />Projections use your own numbers and the simple assumptions shown. They're estimates to help you plan — not promises, and not financial advice.</p>
  </div>`;
}

// ---------------------------------------------------------------- dashboard card

/** Compact forecast for the Overview: lowest point, where the balance ends up, and a sparkline. */
export function ForecastCard({ state, D }) {
  const opts = forecastPrefs();
  const fc = useMemo(() => {
    try { return forecastCashflow(state, D.today, opts); } catch { return null; }
  }, [state.dataVersion, D.today, opts.days, opts.buffer]);
  if (!fc || !fc.hasData || !fc.assumptions.accounts.length) return null;
  const bad = !!fc.firstBelow;
  return html`<${Card} class="fc-card" title="Cash-flow forecast" sub=${`Next ${fc.days} days · a projection`} action=${html`<${CardLink} href="/planner">Planner<//>`}>
    <div class="fc-mini">
      <div><span class="label">Lowest point</span><div class=${cx('fc-mini-v num', bad && 'neg')}>${money(fc.lowest.balance, { compact: true })}</div>
        <div class="xs muted">${fc.lowest.inDays === 0 ? 'today' : fmtDayName(fc.lowest.date)}</div></div>
      <div><span class="label">${`In ${fc.days} days`}</span><div class="fc-mini-v num">${money(fc.endBalance, { compact: true })}</div>
        <div class=${cx('xs', fc.endBalance >= fc.startBalance ? 'pos' : 'neg')}>${fc.endBalance >= fc.startBalance ? '+' : '−'}${money(Math.abs(fc.endBalance - fc.startBalance), { compact: true })} vs today</div></div>
    </div>
    <div class="mt-12"><${Sparkline} values=${fc.series.map((p) => p.balance)} color=${bad ? '#c2492a' : '#1a7a63'} height=${46} /></div>
    <div class=${cx('xs mt-8', bad ? 'neg' : 'muted')}>${bad ? `May dip below ${fc.buffer > 0 ? money(fc.buffer) : 'zero'} on ${fmtDayMonth(fc.firstBelow)}` : `Stays above ${fc.buffer > 0 ? money(fc.buffer, { compact: true }) : 'zero'}${fc.nextPayday ? ` · next payday ${fmtDayMonth(fc.nextPayday.date)}` : ''}`}</div>
  <//>`;
}
