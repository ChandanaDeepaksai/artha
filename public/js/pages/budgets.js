// Budgets, user-selected cut-back watchlists and budget suggestions.
import { html, useState } from '../lib/ui.js';
import { Card, Icon, Button, Bar, CatIcon, Badge, Empty } from '../components/common.js';
import { useStore, useDerived, openModal, saveCategory, confirmDialog, toast, updateSettings } from '../data/store.js';
import { money, pct, plural } from '../lib/format.js';
import { fmtDayMonth, dayShort } from '../lib/dates.js';
import { summarize, inRange } from '../core/analytics.js';
import { shiftPeriod } from '../lib/dates.js';

function stateText(b, cur) {
  if (b.state === 'over') return html`<span class="neg">${money(b.spent - b.limit)} over budget</span>`;
  if (!cur) return html`<span>${money(b.remaining)} under budget</span>`;
  if (b.state === 'pace') return html`<span class="warn-text">On pace for ${money(b.projected)}</span>`;
  if (b.state === 'warn') return html`<span class="warn-text">${money(b.remaining)} left · ${money(b.perDay)}/day</span>`;
  return html`<span>${money(b.remaining)} left · ${money(b.perDay)}/day</span>`;
}

function WatchlistCard({ cat, stats, budget, D }) {
  const wl = stats.weekLimit || 0;
  const tips = [];
  if (stats.late > 0) tips.push(`${stats.late} late-night payment${stats.late > 1 ? 's' : ''} — try a cool-off rule after 10 pm.`);
  if (stats.monthCount > 0) tips.push(`Average payment ${money(stats.avgOrder)} — trimming impulse spends here keeps your target safe.`);
  if (stats.weekend > stats.monthCount / 2 && stats.monthCount > 2) tips.push('Most spends here happen on weekends — try planning weekend limits ahead.');
  return html`<${Card} class="diet-card span-6" title=${cat.name} sub="Cut-back watchlist · streaks & weekly cap"
    action=${html`<${Button} variant="ghost" size="sm" icon="tune" onClick=${() => openModal('category', { cat })}>Limits<//>`}>
    <div class="row gap-24 wrap" style="align-items:flex-end">
      <div>
        <span class="label">Current streak</span>
        <div class="flame num mt-4"><${Icon} name="local_fire_department" />${stats.streak ?? 0}<span class="small muted" style="font-family:var(--font-sans);letter-spacing:0;font-weight:500">${stats.streak === 1 ? 'day' : 'days'}</span></div>
      </div>
      <div><span class="label">Best streak</span><div class="stat"><div class="value num" style="font-size:24px">${stats.bestStreak}d</div></div></div>
      <div><span class="label">This period</span><div class="stat"><div class="value num" style="font-size:24px">${stats.monthCount}<span class="small muted" style="font-family:var(--font-sans)"> txns</span></div></div></div>
      <div><span class="label">Spent</span><div class="stat"><div class=${`value num ${budget && budget.state === 'over' ? 'neg' : ''}`} style="font-size:24px">${money(stats.monthSpend, { compact: true })}</div></div></div>
    </div>
    ${wl > 0 && html`<div class="mt-20">
      <div class="row between small mb-8"><span class="muted">This week (Mon–Sun)</span><b class=${stats.weekCount > wl ? 'neg' : 'pos'}>${stats.weekCount} of ${wl} allowed${stats.weekCount > wl ? ' — over limit' : ''}</b></div>
      <div class="meter">${Array.from({ length: Math.max(wl, stats.weekCount) }).map((_, i) => html`<i class=${i < stats.weekCount ? (i >= wl ? 'on over' : 'on') : ''}></i>`)}</div>
    </div>`}
    ${budget && html`<div class="mt-16">
      <div class="row between small mb-8"><span class="muted">Budget</span><span><b class="num">${money(budget.spent)}</b><span class="muted"> / ${money(budget.limit)}</span></span></div>
      <${Bar} value=${budget.pct} state=${budget.state} marker=${D.progress.isCurrent ? budget.expectedPct : null} thick />
    </div>`}
    <div class="mt-16">
      <div class="row between xs muted mb-8"><span>Zero-spend days this period: <b class="ink">${stats.cleanDays}/${stats.days.length}</b></span><span class="row gap-8"><span class="row gap-4"><i style="width:10px;height:10px;border-radius:3px;background:#e4f2eb;display:inline-block"></i>clean</span><span class="row gap-4"><i style="width:10px;height:10px;border-radius:3px;background:#e0734f;display:inline-block"></i>spent</span></span></div>
      <div class="dots">${stats.days.map((d) => html`<i class=${`${d.count >= 2 ? 'hit2' : d.count ? 'hit' : ''} ${d.date === D.today ? 'today' : ''}`} title=${`${dayShort(d.date)} ${fmtDayMonth(d.date)}: ${d.count ? plural(d.count, 'payment') : 'clean'}`}></i>`)}</div>
    </div>
    ${tips.length > 0 && html`<div class="callout brand mt-16"><${Icon} name="tips_and_updates" /><span>${tips[0]}</span></div>`}
  <//>`;
}

export function Budgets() {
  const s = useStore();
  const D = useDerived();
  const cur = D.progress.isCurrent;
  const t = D.totals;
  const budgeted = new Set(D.budgets.map((b) => b.cat.id));
  const unbudgeted = D.breakdown.filter((r) => r.cat && r.cat.type === 'expense' && !budgeted.has(r.cat.id));
  const watchable = s.categories.filter((c) => c.type === 'expense' && !c.archived && !c.is_restricted);
  // Suggest the user's own biggest discretionary ("want") spend this period — different for everyone.
  const suggested = D.breakdown.find((r) => r.cat && r.cat.bucket === 'wants' && watchable.some((c) => c.id === r.cat.id));
  const [pickWatch, setPickWatch] = useState((suggested && suggested.cat.id) || (watchable[0] && watchable[0].id) || '');

  // 3-period average per category for suggestions
  const avgFor = (catId) => {
    let total = 0;
    let n = 0;
    for (let i = 1; i <= 3; i++) {
      const p = shiftPeriod(D.curPeriod, -i);
      const sm = summarize(inRange(s.transactions, p.start, p.end), D.catMap);
      if (sm.spend > 0) { total += Math.max(0, sm.byCat.get(catId) || 0); n++; }
    }
    return n ? total / n : 0;
  };
  const roundUp = (v) => Math.max(500, Math.ceil(v / 500) * 500);

  async function suggest() {
    const cats = s.categories.filter((c) => c.type === 'expense' && !c.archived);
    const plan = cats.map((c) => {
      const avg = avgFor(c.id);
      if (avg < 300) return null;
      const target = roundUp(avg * (c.bucket === 'wants' ? (c.is_restricted ? 0.75 : 0.9) : 1));
      return { c, avg, target };
    }).filter(Boolean);
    if (!plan.length) { toast('Track a month of spending first — then Artha can suggest budgets', { icon: 'info' }); return; }
    const ok = await confirmDialog({
      title: 'Apply smart budgets?',
      body: `Based on your last 3 months: essentials at your average, discretionary spends trimmed 10%, cut-back categories trimmed 25%. ${plan.length} categories will be updated.`,
      confirmLabel: 'Apply budgets',
    });
    if (!ok) return;
    for (const p of plan) await saveCategory({ ...p.c, monthly_limit: p.target });
    updateSettings({ budgets_reviewed: true });
    toast(`Budgets set for ${plan.length} categories`, { tone: 'success', icon: 'auto_awesome' });
  }

  return html`<div class="page">
    <div class="grid">
      <${Card} class="span-8">
        <div class="row between wrap gap-16">
          <div>
            <span class="label">${cur ? 'Spent against budgets' : 'Budget result'}</span>
            <div class="row gap-12 mt-4" style="align-items:baseline">
              <span class="display num" style="font-size:38px">${money(t.spent)}</span>
              <span class="muted">of ${money(t.limit)}</span>
            </div>
          </div>
          <div class="row gap-8">
            <${Button} variant="secondary" icon="auto_awesome" onClick=${suggest}>Suggest budgets<//>
            <${Button} variant="soft" icon="add" onClick=${() => openModal('category')}>Category<//>
          </div>
        </div>
        <div class="mt-16"><${Bar} value=${t.pct} thick state=${t.pct >= 1 ? 'over' : t.pct >= 0.85 ? 'warn' : 'ok'} marker=${cur ? D.progress.frac : null} /></div>
        <div class="row between wrap mt-12 small">
          <span class="muted">${cur ? `${plural(D.progress.daysLeft, 'day')} left · marker shows where you should be today` : 'Period closed'}</span>
          <span>${t.over.length ? html`<${Badge} tone="neg" icon="error">${t.over.length} over<//>` : html`<${Badge} tone="pos" icon="check_circle">No budgets over<//>`} ${t.warn.length > 0 && html`<${Badge} tone="warn" icon="warning">${t.warn.length} close<//>`}</span>
        </div>
      <//>
      <${Card} class="span-4">
        <span class="label">${cur ? 'Safe to spend' : 'Left unspent'}</span>
        <div class="display num mt-4" style="font-size:38px">${cur ? money(t.perDay) : money(t.left)}<span class="muted small" style="font-family:var(--font-sans);letter-spacing:0"> ${cur ? '/ day' : ''}</span></div>
        <p class="muted small mt-8">${cur ? `${money(t.left)} remains across your budgets for the next ${plural(t.daysLeft, 'day')}. Stay under this daily number and every budget lands on target.` : 'Money you did not spend from your budgets in that period.'}</p>
      <//>

      ${D.restricted.map(({ cat, stats }) => html`<${WatchlistCard} cat=${cat} stats=${stats} budget=${D.budgets.find((b) => b.cat.id === cat.id)} D=${D} />`)}
      ${D.restricted.length === 0 && html`<${Card} class="span-6 diet-card" title="Cut-back watchlist" sub="Pick any category to limit and track streaks">
        <p class="muted small">Choose any habit you want to curb — such as Shopping, Dining Out, Subscriptions, or Ride-hailing — to get weekly transaction caps, clean-day streaks and smart alerts.${suggested ? html` <b>${suggested.cat.name}</b> is your biggest discretionary spend this month.` : ''}</p>
        ${watchable.length > 0 && html`<div class="row gap-8 mt-12">
          <select class="select" style="flex:1;min-width:0" aria-label="Category to watch" value=${pickWatch} onChange=${(e) => setPickWatch(e.currentTarget.value)}>
            ${watchable.map((c) => html`<option value=${c.id}>${c.name}</option>`)}
          </select>
          <${Button} variant="soft" icon="track_changes" onClick=${() => { const c = watchable.find((x) => x.id === pickWatch) || watchable[0]; if (c) openModal('category', { cat: { ...c, is_restricted: true } }); }}>Watch category<//>
        </div>`}
      <//>`}
      ${(D.restricted.length % 2 === 1 || D.restricted.length === 0) && html`<${Card} class="span-6" title="How cut-back watchlists help">
        <div class="col gap-12 small">
          <div class="row start gap-12"><${CatIcon} icon="local_fire_department" color="#E2734F" size="sm" /><span><b>Streaks</b> count the days since your last spend in this category — helping build steadier habits.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="event_repeat" color="#5B6CDB" size="sm" /><span><b>Weekly caps</b> limit how many payments you allow per week, with an instant alert if crossed.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="bedtime" color="#3B5BA5" size="sm" /><span><b>Time patterns</b> highlight late-night or weekend spikes so you can catch impulse buys early.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="tune" color="#3F9B68" size="sm" /><span><b>Tailored to you</b> — turn it on or off for any expense category whenever your priorities shift.</span></div>
        </div>
      <//>`}

      <${Card} class="span-12" title="Category budgets" sub=${cur ? 'Bars fill as you spend; the tick marks where you should be today' : 'How each budget ended'}>
        ${D.budgets.length === 0 ? html`<${Empty} icon="donut_large" title="No budgets yet" action=${html`<${Button} icon="auto_awesome" onClick=${suggest}>Suggest budgets<//>`}>Set monthly limits per category and Artha will warn you before you overspend.<//>`
          : html`<div class="list" style="margin:-8px">${D.budgets.map((b) => html`<div class="budget-row" key=${b.cat.id}>
            <${CatIcon} cat=${b.cat} />
            <div style="min-width:0">
              <div class="b-top">
                <span class="b-name"><span class="truncate">${b.cat.name}</span>${b.cat.is_restricted && html`<${Badge} tone="gold" icon="track_changes">Watchlist<//>`}</span>
                <span class="b-amt num"><b>${money(b.spent)}</b> / ${money(b.limit)}</span>
              </div>
              <${Bar} value=${b.pct} state=${b.state} marker=${cur ? b.expectedPct : null} />
              <div class="b-foot">${stateText(b, cur)}<span>${pct(b.pct)} · ${plural(b.count, 'payment')}</span></div>
            </div>
            <button class="icon-btn sm" aria-label=${`Edit ${b.cat.name} budget`} onClick=${() => openModal('category', { cat: b.cat })}><${Icon} name="edit" /></button>
          </div>`)}</div>`}
      <//>

      ${unbudgeted.length > 0 && html`<${Card} class="span-12" title="Spending without a budget" sub="Give these a limit to keep them in check">
        <div class="list" style="margin:-8px">${unbudgeted.map((r) => {
          const sug = roundUp(Math.max(avgFor(r.cat.id), r.value));
          return html`<div class="list-row">
            <${CatIcon} cat=${r.cat} size="sm" />
            <div class="grow"><b>${r.cat.name}</b><div class="xs muted">${money(r.value)} this period · ${plural(r.count, 'payment')}</div></div>
            <${Button} size="sm" variant="secondary" onClick=${() => saveCategory({ ...r.cat, monthly_limit: sug })}>Set ${money(sug, { compact: true })}<//>
            <button class="icon-btn sm" aria-label="Custom budget" onClick=${() => openModal('category', { cat: r.cat })}><${Icon} name="edit" /></button>
          </div>`;
        })}</div>
      <//>`}
    </div>
  </div>`;
}
