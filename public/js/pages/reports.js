// Reports: month in review (print / CSV), the year at a glance and spending habits.
import { html, useMemo, useState, cx } from '../lib/ui.js';
import { Card, Icon, Button, IconButton, Badge, Bar, CatIcon, Empty, Delta } from '../components/common.js';
import { BarChart } from '../components/charts.js';
import { useStore, useDerived, openModal, toast } from '../data/store.js';
import { money, pct, plural } from '../lib/format.js';
import { shiftPeriod, periodFor, periodLabel, addDays, fmtDayMonth, fmtFull, monthShort } from '../lib/dates.js';
import { monthReport, yearOverview, spendingHabits, monthReportCsv } from '../core/reports.js';
import { recurringMatcher } from '../core/planner.js';
import { SectionHead } from './planner.js';
import { dealSavings } from '../data/deals.js';

const DAY_NAMES = { Mon: 'Mondays', Tue: 'Tuesdays', Wed: 'Wednesdays', Thu: 'Thursdays', Fri: 'Fridays', Sat: 'Saturdays', Sun: 'Sundays' };
const midMonth = (p) => monthShort(addDays(p.start, Math.floor(p.days / 2)));

function download(name, text) {
  const blob = new Blob([`\ufeff${text}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

function printMonth() {
  const done = () => {
    document.body.classList.remove('print-month');
    window.removeEventListener('afterprint', done);
  };
  document.body.classList.add('print-month');
  window.addEventListener('afterprint', done);
  window.print();
}

function MoneyDelta({ value }) {
  if (value == null || !Number.isFinite(value)) return null;
  if (Math.abs(value) < 0.5) return html`<span class="delta flat">±${money(0)}</span>`;
  return html`<span class=${cx('delta', value > 0 ? 'good' : 'bad')}>${money(value, { sign: true, compact: Math.abs(value) >= 100000 })}</span>`;
}
function PointsDelta({ value }) {
  if (value == null || !Number.isFinite(value)) return null;
  const pts = value * 100;
  if (Math.abs(pts) < 0.05) return html`<span class="delta flat">0 pts</span>`;
  return html`<span class=${cx('delta', pts > 0 ? 'good' : 'bad')}>${pts > 0 ? '+' : '−'}${Math.abs(pts).toFixed(1)} pts</span>`;
}

function Kpi({ label, value, rows, icon, tint, color }) {
  return html`<div class="card rep-kpi">
    <div class="row between"><span class="label">${label}</span><span class="stat-icon" style=${`background:${tint};color:${color}`}><${Icon} name=${icon} fill /></span></div>
    <div class="rk-value num">${value}</div>
    <div class="rk-deltas">${rows.filter((r) => r[0]).map(([el, text]) => html`<div class="rk-d">${el}<span>${text}</span></div>`)}</div>
  </div>`;
}

// ---------------------------------------------------------------- month in review

function MonthInReview({ s, D, r, offset, setOffset, minOffset }) {
  const [allCats, setAllCats] = useState(false);
  const d = r.deltas;
  const prevShort = midMonth(r.prev.period);
  const vsPrev = r.partial ? `vs ${prevShort}, same point` : `vs ${prevShort}`;
  const vsAvg = r.avg.months ? (r.partial ? 'vs usual pace' : `vs ${r.avg.months}-period avg`) : '';
  const cats = allCats ? r.categories : r.categories.slice(0, 8);
  const unusualIds = new Set(r.unusual.map((u) => u.tx.id));
  // Deals: what comparing before ordering saved (picks matched with payments in this period).
  const deals = useMemo(() => dealSavings({ from: r.period.start, to: r.period.end }).summary, [s.dataVersion, r.period.start]);
  const wins = deals.total > 0 ? [...r.wins, `Deals saved you ${money(deals.total)} on ${plural(deals.matched, 'order')}${deals.saved > 0 ? ` (${money(deals.saved)} off with coupons and card offers)` : ''}${deals.vsNextBest > 0 ? ` — ${money(deals.vsNextBest)} less than the next cheapest app` : ''}.`] : r.wins;
  const watch = deals.overpaid > 0 ? [...r.watch, `${money(deals.overpaid)} paid above the cheapest option Deals found${deals.overpaidOrders ? ` on ${plural(deals.overpaidOrders, 'order')}` : ''}.`] : r.watch;
  const exportCsv = () => {
    download(`artha-report-${r.period.start}.csv`, monthReportCsv(r));
    toast('Report exported as CSV', { tone: 'success', icon: 'download' });
  };
  return html`<section class="plan-section rep-month" id="rep-month">
    <div class="print-only print-head">Artha · Month in review · ${r.label}${r.partial ? ' (so far)' : ''}<span>Generated ${fmtFull(D.today)}</span></div>
    <${SectionHead} icon="calendar_month" title="Month in review" sub=${r.partial ? `${r.label} so far — day ${r.elapsed} of ${r.period.days}` : `${r.label} — income, spending and what stood out`}>
      <div class="period-switch" role="group" aria-label="Report period">
        <${IconButton} icon="chevron_left" label="Previous period" disabled=${offset <= minOffset} onClick=${() => setOffset(offset - 1)} />
        <span class="p-label">${r.label}</span>
        <${IconButton} icon="chevron_right" label="Next period" disabled=${offset >= 0} onClick=${() => setOffset(offset + 1)} />
      </div>
      <${Button} variant="secondary" size="sm" icon="download" onClick=${exportCsv}>CSV<//>
      <${Button} variant="secondary" size="sm" icon="print" onClick=${printMonth}>Print / PDF<//>
    <//>
    <div class="rep-kpis">
      <${Kpi} label="Income" icon="south_west" tint="#e4f2eb" color="#13795b" value=${money(r.income)}
        rows=${[[d.incomeVsPrev != null && html`<${Delta} value=${d.incomeVsPrev} />`, vsPrev], [d.incomeVsAvg != null && html`<${Delta} value=${d.incomeVsAvg} />`, vsAvg]]} />
      <${Kpi} label=${r.partial ? 'Spent so far' : 'Spent'} icon="shopping_bag" tint="#fbe9e3" color="#c2492a" value=${money(r.spend)}
        rows=${[[d.spendVsPrev != null && html`<${Delta} value=${d.spendVsPrev} inverse />`, vsPrev], [d.spendVsAvg != null && html`<${Delta} value=${d.spendVsAvg} inverse />`, vsAvg]]} />
      <${Kpi} label="Saved" icon="savings" tint="#f7efdc" color="#a37a22" value=${money(r.saved)}
        rows=${[[d.savedVsPrev != null && html`<${MoneyDelta} value=${d.savedVsPrev} />`, vsPrev], [d.savedVsAvg != null && html`<${MoneyDelta} value=${d.savedVsAvg} />`, vsAvg], [r.partial && html`<span class="delta flat">so far</span>`, 'final once the period ends']]} />
      <${Kpi} label="Savings rate" icon="percent" tint="#e6f1ec" color="#0e5a4a" value=${r.rate == null ? '—' : pct(Math.max(r.rate, -9.99))}
        rows=${[[d.rateVsAvg != null && html`<${PointsDelta} value=${d.rateVsAvg} />`, vsAvg], [r.rate == null && html`<span class="delta flat">no income</span>`, 'add income to see it']]} />
    </div>
    <div class="grid mt-16">
      <${Card} class="span-7" title="Where the money went" sub=${r.avg.months ? `Compared with your average of the ${plural(r.avg.months, 'period')} before${r.partial ? ', scaled to today' : ''}` : 'No earlier periods to compare with yet'}>
        ${r.categories.length ? html`<div class="table-wrap"><table class="table rep-table">
          <thead><tr><th>Category</th><th class="num">${r.partial ? 'So far' : 'This period'}</th><th class="num hide-sm">Usual</th><th class="num">Change</th><th class="num hide-sm">Share</th></tr></thead>
          <tbody>${cats.map((c) => html`<tr>
            <td><div class="row gap-8"><${CatIcon} cat=${c.cat} icon=${c.cat ? undefined : 'help'} size="sm" /><span class="truncate rep-cat">${c.name}</span></div></td>
            <td class="num"><b>${money(c.value)}</b></td>
            <td class="num muted hide-sm">${r.avg.months ? money(c.avg * r.frac) : '—'}</td>
            <td class=${cx('num', c.change > 0.5 && 'neg', c.change < -0.5 && 'pos')}>${c.change == null ? '—' : Math.abs(c.change) < 0.5 ? '—' : money(c.change, { sign: true })}</td>
            <td class="num hide-sm"><div class="share-bar"><span class="muted">${pct(c.share)}</span><div class="bar thin"><i style=${`width:${Math.min(100, c.share * 100)}%;background:${c.color}`}></i></div></div></td>
          </tr>`)}</tbody></table></div>
          ${r.categories.length > 8 && html`<button class="link-btn small mt-8 no-print" onClick=${() => setAllCats(!allCats)}>${allCats ? 'Show fewer' : `Show all ${r.categories.length} categories`}</button>`}`
          : html`<${Empty} icon="receipt_long" title="No spending in this period">Pick another period, or add transactions.<//>`}
      <//>
      <${Card} class="span-5" title="Wins & watch-outs" sub="What stood out, in plain words">
        ${wins.length || watch.length ? html`<div class="ww">
          ${wins.length > 0 && html`<div class="ww-col pos"><div class="ww-h"><${Icon} name="check_circle" fill />Wins</div><ul>${wins.map((w) => html`<li>${w}</li>`)}</ul></div>`}
          ${watch.length > 0 && html`<div class="ww-col warn"><div class="ww-h"><${Icon} name="warning" fill />Watch-outs</div><ul>${watch.map((w) => html`<li>${w}</li>`)}</ul></div>`}
        </div>` : html`<p class="muted small">A quiet period — nothing stood out.</p>`}
      <//>
      <${Card} class="span-4" title="Budgets" sub=${r.budgets.rows.length ? `${r.budgets.within.length} of ${r.budgets.rows.length} within limit` : 'No budgets set'}>
        ${r.budgets.rows.length ? html`<div class="col gap-12">${r.budgets.rows.slice(0, 7).map((b) => html`<div class="rep-budget">
          <div class="row between small"><span class="row gap-8 truncate"><${CatIcon} cat=${b.cat} size="sm" /><span class="truncate">${b.name}</span></span>
            <span class=${cx('num', b.status === 'over' ? 'neg' : 'muted')}>${money(b.spent, { compact: true })} / ${money(b.limit, { compact: true })}</span></div>
          <${Bar} value=${b.pct} thin state=${b.status === 'over' ? 'over' : b.status === 'pace' ? 'pace' : 'ok'} />
        </div>`)}
          ${r.budgets.rows.length > 7 && html`<span class="xs muted">+${r.budgets.rows.length - 7} more within limit</span>`}</div>`
          : html`<p class="muted small">Set limits in <a href="#/budgets">Budgets</a> to see which ones you hit.</p>`}
      <//>
      <${Card} class="span-4" title="Top merchants" sub=${`${plural(r.count, 'payment')} this period`}>
        ${r.merchants.length ? html`<div class="list rep-list">${r.merchants.slice(0, 6).map((m) => html`<div class="list-row">
          <${CatIcon} cat=${D.catMap.get(m.category_id)} size="sm" />
          <div class="grow"><div class="truncate"><b>${m.merchant}</b></div><div class="xs muted">${plural(m.count, 'payment')} · avg ${money(m.avg)}</div></div>
          <b class="num">${money(m.total)}</b>
        </div>`)}</div>` : html`<p class="muted small">No merchants yet.</p>`}
      <//>
      <${Card} class="span-4" title="Largest & unusual" sub=${r.unusual.length ? `${plural(r.unusual.length, 'unusual payment')} against your own history` : 'Nothing unusual against your history'}>
        <div class="list rep-list">
          ${r.unusual.slice(0, 3).map((u) => html`<div class="list-row clickable" onClick=${() => openModal('tx', { tx: u.tx })}>
            <${CatIcon} cat=${D.catMap.get(u.tx.category_id)} icon="priority" color="#b0730f" size="sm" />
            <div class="grow"><div class="truncate"><b>${u.tx.merchant || 'Unknown'}</b></div><div class="xs warn-text">${u.reason}</div></div>
            <b class="num">${money(u.tx.amount)}</b>
          </div>`)}
          ${r.largest.filter((t) => !unusualIds.has(t.id)).slice(0, Math.max(2, 5 - Math.min(3, r.unusual.length))).map((t) => html`<div class="list-row clickable" onClick=${() => openModal('tx', { tx: t })}>
            <${CatIcon} cat=${D.catMap.get(t.category_id)} size="sm" />
            <div class="grow"><div class="truncate"><b>${t.merchant || 'Unknown'}</b></div><div class="xs muted">${fmtDayMonth(t.date)}${D.catMap.get(t.category_id) ? ` · ${D.catMap.get(t.category_id).name}` : ''}</div></div>
            <b class="num">${money(t.amount)}</b>
          </div>`)}
          ${!r.largest.length && html`<p class="muted small">No payments in this period.</p>`}
        </div>
      <//>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- year at a glance

function YearAtAGlance({ y }) {
  const rows = y.rows;
  const groups = rows.map((r) => ({
    label: midMonth(r.period), title: r.longLabel,
    values: [{ name: 'Income', value: r.income, color: '#2f9b7c' }, { name: 'Spent', value: r.spend, color: '#e2734f' }],
    extra: ['Saved', r.income ? `${money(r.saved)} (${pct(Math.max(0, r.rate || 0))})` : money(r.saved)],
  }));
  const m = y.matrix;
  const shade = (v) => (m.max > 0 && v > 0 ? 0.08 + 0.82 * Math.sqrt(v / m.max) : 0);
  const withData = rows.filter((r) => r.hasData).length;
  return html`<section class="plan-section rep-year" id="rep-year">
    <${SectionHead} icon="table_chart" title="Year at a glance" sub=${`The last ${rows.length} periods — what came in, what went out and what you kept`} />
    <div class="grid">
      <${Card} class="span-8" title="Income vs spending" sub=${withData < rows.length ? `${plural(withData, 'period')} with data so far` : 'Hover a month for details'}
        action=${html`<div class="legend"><span><i style="background:#2f9b7c"></i>Income</span><span><i style="background:#e2734f"></i>Spent</span></div>`}>
        <${BarChart} groups=${groups} height=${300} highlight=${groups.length - 1} />
      <//>
      <${Card} class="span-4" title="The year in numbers" sub=${y.average.months ? `Averages use ${plural(y.average.months, 'complete period')}` : 'Complete periods appear here'}>
        <div class="yr-stats">
          <div><span class="label">Income</span><b class="num">${money(y.totals.income, { compact: true })}</b></div>
          <div><span class="label">Spent</span><b class="num">${money(y.totals.spend, { compact: true })}</b></div>
          <div><span class="label">Kept</span><b class=${cx('num', y.totals.saved >= 0 ? 'pos' : 'neg')}>${money(y.totals.saved, { compact: true })}</b></div>
          <div><span class="label">Savings rate</span><b class="num">${y.totals.rate == null ? '—' : pct(Math.max(y.totals.rate, -9.99))}</b></div>
        </div>
        <div class="list mt-12 yr-hl">
          ${y.best && html`<div class="list-row"><${CatIcon} icon="star" color="#13795b" size="sm" /><div class="grow"><b>Best period</b><div class="xs muted">${y.best.longLabel}</div></div><span class="num pos">${money(y.best.saved, { compact: true })} kept</span></div>`}
          ${y.worst && y.worst !== y.best && html`<div class="list-row"><${CatIcon} icon="trending_down" color="#c2492a" size="sm" /><div class="grow"><b>Toughest period</b><div class="xs muted">${y.worst.longLabel}</div></div><span class=${cx('num', y.worst.saved < 0 ? 'neg' : 'muted')}>${money(y.worst.saved, { compact: true })} kept</span></div>`}
          ${y.peakSpend && html`<div class="list-row"><${CatIcon} icon="shopping_bag" color="#e2734f" size="sm" /><div class="grow"><b>Biggest spend</b><div class="xs muted">${y.peakSpend.longLabel}</div></div><span class="num muted">${money(y.peakSpend.spend, { compact: true })}</span></div>`}
          ${y.average.months > 0 && html`<div class="list-row"><${CatIcon} icon="event" color="#5B6CDB" size="sm" /><div class="grow"><b>Typical period</b><div class="xs muted">${money(y.average.income, { compact: true })} in · ${money(y.average.spend, { compact: true })} out</div></div><span class="num muted">${money(y.average.saved, { compact: true })} kept</span></div>`}
        </div>
      <//>
      <${Card} class="span-5" title="Period by period">
        <div class="table-wrap"><table class="table rep-table yr-table">
          <thead><tr><th>Period</th><th class="num">Income</th><th class="num">Spent</th><th class="num">Kept</th><th class="num hide-sm">Rate</th></tr></thead>
          <tbody>${[...rows].reverse().map((r) => html`<tr class=${r.hasData ? '' : 'muted'}>
            <td><span class="row gap-6">${midMonth(r.period)} ${r.period.start.slice(2, 4)}${r.isCurrent && html`<${Badge}>so far<//>`}${y.best === r && html`<${Badge} tone="pos">best<//>`}</span></td>
            <td class="num">${r.hasData ? money(r.income, { compact: true }) : '—'}</td>
            <td class="num">${r.hasData ? money(r.spend, { compact: true }) : '—'}</td>
            <td class=${cx('num', r.hasData && (r.saved >= 0 ? 'pos' : 'neg'))}>${r.hasData ? money(r.saved, { compact: true }) : '—'}</td>
            <td class="num hide-sm muted">${r.rate == null ? '—' : pct(Math.max(r.rate, -9.99))}</td>
          </tr>`)}</tbody>
        </table></div>
      <//>
      <${Card} class="span-7" title="Category heatmap" sub="Spending by category and period — darker is more">
        ${m.cats.length ? html`<div class="heatgrid-wrap"><div class="heatgrid" style=${`grid-template-columns:minmax(132px,1.7fr) repeat(${rows.length}, minmax(0,1fr))`}>
          <span></span>${rows.map((r) => html`<span class="hg-head">${midMonth(r.period)}</span>`)}
          ${m.cats.map((c, ci) => html`
            <span class="hg-cat"><i style=${`background:${c.color}`}></i><span class="truncate">${c.name}</span></span>
            ${m.values[ci].map((v, pi) => {
              const a = shade(v);
              return html`<span class="hg-cell" title=${`${c.name} · ${rows[pi].longLabel}: ${money(v)}`}
                style=${a ? `background:rgba(26,122,99,${a.toFixed(3)});color:${a > 0.5 ? '#fff' : 'var(--ink-2)'}` : undefined}>${v > 0 ? money(v, { compact: true, symbol: false }) : ''}</span>`;
            })}`)}
        </div></div>` : html`<p class="muted small">Categorise a few transactions to see the pattern.</p>`}
      <//>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- spending habits

function SpendingHabits({ h }) {
  const maxDay = Math.max(1, ...h.weekdays.map((w) => w.perDay));
  const avgDay = h.days ? h.total / h.days : 0;
  const late = h.times ? h.times.find((t) => t.key === 'late') : null;
  return html`<section class="plan-section rep-habits" id="rep-habits">
    <${SectionHead} icon="schedule" title="Spending habits" sub="When your everyday spending happens — last 90 days, with rent, EMIs and other fixed payments left out" />
    <div class="grid">
      <${Card} class="span-6" title="By day of the week" sub=${h.peakDay && h.peakDay.perDay > 0 ? `${DAY_NAMES[h.peakDay.label]} are your biggest day — about ${money(h.peakDay.perDay)} vs ${money(avgDay)} on an average day` : 'Average spent on each weekday'}>
        ${h.count ? html`<div class="wk-bars" role="img" aria-label="Average spending by weekday">${h.weekdays.map((w) => html`<div class=${cx('wk-col', h.peakDay === w && 'peak', (w.weekday === 0 || w.weekday === 6) && 'weekend')}>
            <span class="wk-val">${money(w.perDay, { compact: true })}</span>
            <div class="wk-bar" style=${`height:${Math.max(3, (w.perDay / maxDay) * 100)}%`} title=${`${w.label}: ${money(w.total)} over ${plural(w.count, 'payment')}`}></div>
            <span class="wk-lab">${w.label}</span>
          </div>`)}</div>
          <p class="xs muted mt-12">${h.weekendRatio != null ? (h.weekendRatio >= 1.15 ? `Weekends run ${h.weekendRatio.toFixed(1)}× your weekday spending.` : h.weekendRatio <= 0.87 ? `You spend less on weekends — ${pct(1 - h.weekendRatio)} below weekdays.` : 'Weekends and weekdays look about the same.') : ''} ${plural(h.count, 'payment')}, ${money(h.avgTicket)} on average.</p>`
          : html`<p class="muted small">No everyday spending in the last 90 days.</p>`}
      <//>
      <${Card} class="span-6" title="By time of day" sub=${h.peakTime ? `Most of it happens in the ${h.peakTime.label.toLowerCase()} (${pct(h.peakTime.share)} of spending)` : 'Needs transaction times'}>
        ${h.times ? html`<div class="tod">${h.times.map((t) => html`<div class="tod-row">
            <div><b class="small">${t.label}</b><div class="xs faint">${t.range}</div></div>
            <div><${Bar} value=${h.peakTime && h.peakTime.total > 0 ? t.total / h.peakTime.total : 0} thick state=${t.key === 'late' ? 'pace' : 'ok'} />
              <div class="xs muted mt-4">${money(t.total, { compact: true })} · ${plural(t.count, 'payment')}</div></div>
            <b class="num small right">${pct(t.share)}</b>
          </div>`)}</div>
          ${late && late.count > 0 && html`<p class="xs muted mt-12">${pct(late.countShare)} of payments happen late at night (after 10 pm)${late.countShare >= 0.15 ? ' — a common time for impulse orders.' : '.'}</p>`}`
          : html`<p class="muted small">Transactions captured from bank SMS carry a time automatically. Once enough of them do, you'll see when your spending happens.</p>`}
      <//>
    </div>
  </section>`;
}

// ---------------------------------------------------------------- page

export function Reports() {
  const s = useStore();
  const D = useDerived();
  const txs = s.transactions || [];
  const firstDate = useMemo(() => txs.reduce((m, t) => (t.date && (!m || t.date < m) ? t.date : m), null), [s.dataVersion]);
  const minOffset = useMemo(() => {
    if (!firstDate) return 0;
    const first = periodFor(firstDate, D.startDay).start;
    let k = 0;
    while (k > -120 && shiftPeriod(D.curPeriod, k).start > first) k -= 1;
    return k;
  }, [firstDate, D.curPeriod.start]);
  const [offset, setOffset] = useState(() => {
    const prev = shiftPeriod(D.curPeriod, -1);
    return txs.some((t) => t.date >= prev.start && t.date <= prev.end) ? -1 : 0;
  });
  const period = useMemo(() => shiftPeriod(D.curPeriod, offset), [D.curPeriod.start, offset]);
  const report = useMemo(() => monthReport(s, period, D.today), [s.dataVersion, period.start, D.today]);
  const year = useMemo(() => yearOverview(s, D.today, 12), [s.dataVersion, D.today]);
  const habits = useMemo(() => spendingHabits(txs, { from: addDays(D.today, -89), to: D.today, exclude: recurringMatcher(txs, s.bills, D.today) }), [s.dataVersion, D.today]);
  if (!txs.length) {
    return html`<div class="page"><${Card}><${Empty} icon="insights" title="Reports appear once you have transactions"
      action=${html`<${Button} icon="download" onClick=${() => openModal('import')}>Import transactions<//>`}>
      Import a bank statement or SMS backup, or turn on SMS capture — your month in review, year at a glance and habits build themselves.<//><//></div>`;
  }
  return html`<div class="page rep">
    <${MonthInReview} s=${s} D=${D} r=${report} offset=${offset} setOffset=${setOffset} minOffset=${minOffset} />
    <${YearAtAGlance} y=${year} />
    <${SpendingHabits} h=${habits} />
    <p class="plan-disclaimer no-print"><${Icon} name="info" />Reports use the same rules as the rest of Artha: transfers, card bill payments and investments aren't spending, and refunds reduce the category they belong to. Periods follow your month start day (${periodLabel(D.curPeriod)} now).</p>
  </div>`;
}
