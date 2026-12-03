// Insights: health score, trends, calendar, merchants, what-if simulator.
import { html, useState, useMemo, useEffect, useRef } from '../lib/ui.js';
import { Card, Icon, Bar, CatIcon, Empty, Badge, Segmented } from '../components/common.js';
import { BarChart, Heatmap, Ring } from '../components/charts.js';
import { InsightItem } from './dashboard.js';
import { useStore, useDerived } from '../data/store.js';
import { useRoute, setQuery, navigate } from '../lib/router.js';
import { money, pct, plural } from '../lib/format.js';
import { fmtDayMonth, periodLabel } from '../lib/dates.js';
import { dailyTotals, goalInfo } from '../core/analytics.js';

function fmtFactor(f) {
  if (f.key === 'savings') return f.value == null ? 'No income yet' : pct(Math.max(0, f.value));
  if (f.key === 'budgets') return pct(f.value);
  if (f.key === 'emergency') return `${f.value.toFixed(1)} months`;
  if (f.key === 'credit') return pct(f.value);
  return pct(f.value);
}

export function Insights() {
  const s = useStore();
  const D = useDerived();
  const { query } = useRoute();
  const [filter, setFilter] = useState('all');
  const wants = D.breakdown.filter((r) => r.cat && r.cat.type === 'expense');
  const [simCat, setSimCat] = useState(null);
  const [cut, setCut] = useState(50);
  const [trendCat, setTrendCat] = useState('');
  const simRef = useRef(null);
  const h = D.health;

  useEffect(() => {
    if (!query.sim) return;
    setSimCat(query.sim);
    setQuery({ sim: '' });
    requestAnimationFrame(() => simRef.current && simRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [query.sim]);

  const months = D.monthly.slice(-6);
  const groups = months.map((m, i) => ({
    label: m.label, title: periodLabel(m.period),
    values: [{ name: 'Income', value: m.income, color: '#2f9b7c' }, { name: 'Spent', value: m.spend, color: '#e2734f' }],
    extra: ['Saved', m.income ? `${money(m.net)} (${pct(Math.max(0, m.rate || 0))})` : money(m.net)],
  }));
  const trend = trendCat ? D.monthly.slice(-6).map((m) => ({ label: m.label, title: periodLabel(m.period), values: [{ name: D.catMap.get(trendCat)?.name || 'Spent', value: Math.max(0, m.byCat.get(trendCat) || 0), color: D.catMap.get(trendCat)?.color || '#1a7a63' }] })) : null;

  const heat = useMemo(() => dailyTotals(s.transactions, D.period.start, D.period.end, D.catMap), [s.dataVersion, D.period.start]);
  const sim = (simCat && wants.find((w) => w.id === simCat)) || wants.find((w) => w.cat.bucket === 'wants') || wants[0];
  const monthlyRun = sim ? sim.value / Math.max(D.progress.frac, 0.25) : 0;
  const saveMonthly = (monthlyRun * cut) / 100;
  const goals = s.goals.filter((g) => !g.archived).map((g) => ({ g, i: goalInfo(g, D.today) })).filter((x) => x.i.remaining > 0)
    .sort((a, b) => a.i.remaining - b.i.remaining);

  const needsWants = useMemo(() => {
    let needs = 0;
    let want = 0;
    for (const r of D.breakdown) {
      if (!r.cat) { want += r.value; continue; }
      if (r.cat.bucket === 'needs') needs += r.value; else want += r.value;
    }
    const usingAvg = !D.sum.income && D.avg.income > 0;
    const income = D.sum.income || D.avg.income;
    return { needs, wants: want, savings: Math.max(0, income - needs - want), income, usingAvg };
  }, [D]);

  const list = D.insights.filter((x) => filter === 'all' || (filter === 'action' ? x.tone === 'alert' || x.tone === 'warn' : filter === 'tips' ? x.tone === 'tip' : x.tone === 'win'));

  return html`<div class="page">
    <div class="grid">
      <${Card} class="span-5" title="Financial health score" sub="Five habits that build wealth">
        <div class="row gap-20 wrap">
          <${Ring} value=${h.score / 100} size=${140} thickness=${12} color=${h.score >= 65 ? '#1a7a63' : h.score >= 45 ? '#c9952d' : '#c2492a'}>
            <span class="v num">${h.score}</span><span class="l">${h.grade}</span>
          <//>
          <div class="grow col gap-12" style="min-width:200px">
            ${h.factors.map((f) => html`<div>
              <div class="row between small"><span style="font-weight:600">${f.label}</span><span class="muted num">${fmtFactor(f)} · <b class="ink">${Math.round(f.score)}/${f.max}</b></span></div>
              <div class="mt-4"><${Bar} value=${f.score / f.max} thin state=${f.score / f.max >= 0.7 ? 'ok' : f.score / f.max >= 0.4 ? 'pace' : 'over'} /></div>
              <div class="xs faint mt-4">${f.hint}</div>
            </div>`)}
          </div>
        </div>
      <//>

      <${Card} class="span-7" title="Income vs spending" sub="Last 6 periods" action=${html`<div class="legend"><span><i style="background:#2f9b7c"></i>Income</span><span><i style="background:#e2734f"></i>Spent</span></div>`}>
        <${BarChart} groups=${groups} height=${250} highlight=${groups.length - 1} />
        <div class="row gap-24 wrap mt-12 small">
          <span class="muted">Avg income <b class="ink num">${money(D.avg.income, { compact: true })}</b></span>
          <span class="muted">Avg spend <b class="ink num">${money(D.avg.spend, { compact: true })}</b></span>
          <span class="muted">Avg saved <b class=${`num ${D.avg.income - D.avg.spend >= 0 ? 'pos' : 'neg'}`}>${money(D.avg.income - D.avg.spend, { compact: true })}</b></span>
        </div>
      <//>

      <${Card} class="span-7" title="Your insights" sub=${`${plural(D.insights.length, 'insight')} from your data`}
        action=${html`<${Segmented} label="Filter insights" options=${[{ value: 'all', label: 'All' }, { value: 'action', label: 'Act now' }, { value: 'tips', label: 'Tips' }, { value: 'wins', label: 'Wins' }]} value=${filter} onChange=${setFilter} />`}>
        ${list.length ? html`<div class="col gap-4" style="margin:-6px">${list.map((x) => html`<${InsightItem} x=${x} key=${x.id} />`)}</div>`
          : html`<${Empty} icon="lightbulb" title="Nothing here right now">Keep tracking — new insights appear as patterns emerge.<//>`}
      <//>

      <div class="span-5 stack">
        <div id="what-if" ref=${simRef} class="scroll-anchor"><${Card} title="What-if simulator" sub="See what a small cut-back is worth">
          ${sim ? html`<div class="col gap-16">
            <select class="select" value=${sim.id} onChange=${(e) => setSimCat(e.currentTarget.value)} aria-label="Category to cut">
              ${wants.map((w) => html`<option value=${w.id}>${w.name} · ${money(w.value / Math.max(D.progress.frac, 0.25), { compact: true })}/mo</option>`)}
            </select>
            <div>
              <div class="row between small mb-8"><span class="muted">Cut back by</span><b>${cut}%</b></div>
              <input type="range" min="10" max="100" step="5" value=${cut} onInput=${(e) => setCut(Number(e.currentTarget.value))} style="width:100%;accent-color:#0e5a4a" aria-label="Cut-back percentage" />
            </div>
            <div class="row gap-24">
              <div><span class="label">Per month</span><div class="display num" style="font-size:28px">${money(saveMonthly)}</div></div>
              <div><span class="label">Per year</span><div class="display num pos" style="font-size:28px">${money(saveMonthly * 12, { compact: true })}</div></div>
            </div>
            <div class="callout brand"><${Icon} name="auto_awesome" /><span>${goals.length
              ? (() => {
                const g = goals[0];
                const months = saveMonthly > 0 ? Math.ceil(g.i.remaining / saveMonthly) : null;
                return html`Redirected to <b>${g.g.name}</b>, this alone would fund it in <b>${months ? plural(months, 'month') : '—'}</b>.`;
              })()
              : html`Invested at 12% a year, that becomes about <b>${money(saveMonthly * 12 * ((1.12 ** 10 - 1) / 0.12), { compact: true })}</b> in 10 years.`}</span></div>
          </div>` : html`<p class="muted small">Add some spending to try the simulator.</p>`}
        <//></div>
        <${Card} title="Needs · Wants · Savings" sub=${needsWants.usingAvg ? 'The 50/30/20 check (vs avg income)' : 'The 50/30/20 check'}>
          ${needsWants.income > 0 ? html`<div class="col gap-12">
            ${[['Needs', needsWants.needs, 0.5, '#2E86C1'], ['Wants', needsWants.wants, 0.3, '#E2734F'], ['Savings', needsWants.savings, 0.2, '#1a7a63']].map(([label, v, target, color]) => html`<div>
              <div class="row between small"><span style="font-weight:600">${label}</span><span class="muted num">${money(v, { compact: true })} · <b class="ink">${pct(v / needsWants.income)}</b> <span class="faint">/ ${pct(target)} ideal</span></span></div>
              <div class="mt-4 bar thin"><i style=${`width:${Math.min(100, (v / needsWants.income) * 100)}%;background:${color}`}></i><span class="marker" style=${`left:${target * 100}%`}></span></div>
            </div>`)}
          </div>` : html`<p class="muted small">Record income to compare your split with the 50/30/20 guideline.</p>`}
        <//>
      </div>

      <${Card} class="span-6" title="Spending calendar" sub=${`${periodLabel(D.period)} · darker = more spent`}>
        <${Heatmap} start=${D.period.start} end=${D.period.end} values=${heat} today=${D.today} />
        <div class="row gap-8 xs muted mt-12" style="justify-content:flex-end">Less ${['', 'l1', 'l2', 'l3', 'l4'].map((l) => html`<span class=${`cell ${l}`} style=${`width:12px;height:12px;border-radius:4px;display:inline-block;background:${{ '': '#efede7', l1: '#d7ebe2', l2: '#a9d4c1', l3: '#5fae8f', l4: '#1d7a5f' }[l]}`}></span>`)} More</div>
      <//>

      <${Card} class="span-6" title="Top merchants" sub=${periodLabel(D.period)}>
        ${D.merchants.length ? html`<div class="table-wrap"><table class="table">
          <thead><tr><th>Merchant</th><th class="num">Payments</th><th class="num hide-sm">Avg</th><th class="num">Total</th></tr></thead>
          <tbody>${D.merchants.slice(0, 8).map((m) => {
            const cat = D.catMap.get(m.category_id);
            const open = () => navigate(`/transactions?q=${encodeURIComponent(m.merchant)}`);
            return html`<tr style="cursor:pointer" role="button" tabindex="0" onClick=${open}
              onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}>
              <td><div class="row gap-8"><${CatIcon} cat=${cat} size="sm" /><span class="truncate" style="max-width:180px;font-weight:600">${m.merchant}</span></div></td>
              <td class="num">${m.count}</td><td class="num hide-sm">${money(m.avg)}</td><td class="num"><b>${money(m.total)}</b></td>
            </tr>`;
          })}</tbody></table></div>` : html`<${Empty} icon="storefront" title="No merchants yet" />`}
      <//>

      <${Card} class="span-12" title="Category trend" sub="Pick a category to see its last 6 periods"
        action=${html`<select class="select" style="width:auto;min-width:200px" value=${trendCat} onChange=${(e) => setTrendCat(e.currentTarget.value)} aria-label="Category">
          <option value="">Choose a category…</option>${s.categories.filter((c) => c.type === 'expense' && !c.archived).map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select>`}>
        ${trend ? html`<${BarChart} groups=${trend} height=${220} highlight=${trend.length - 1} />`
          : html`<div class="row wrap gap-8">${D.breakdown.slice(0, 8).filter((r) => r.cat).map((r) => html`<button class="chip" style=${`--c:${r.color}`} onClick=${() => setTrendCat(r.id)}><${Icon} name=${r.icon} />${r.name}</button>`)}</div>`}
      <//>
    </div>
  </div>`;
}
