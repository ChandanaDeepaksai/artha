// Budgets, diet / cut-back tracker and budget suggestions.
import { html } from '../lib/ui.js';
import { Card, Icon, Button, Bar, CatIcon, Badge, Empty, CardLink } from '../components/common.js';
import { useStore, useDerived, openModal, saveCategory, confirmDialog, toast, updateSettings } from '../data/store.js';
import { navigate } from '../lib/router.js';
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

function DietCard({ cat, stats, budget, D }) {
  const wl = stats.weekLimit || 0;
  const tips = [];
  if (stats.late > 0) tips.push(`${stats.late} late-night order${stats.late > 1 ? 's' : ''} — set a "kitchen closes at 10" rule.`);
  if (stats.monthCount > 0) tips.push(`Average order ${money(stats.avgOrder)} — a home-cooked meal costs about a third.`);
  if (stats.weekend > stats.monthCount / 2 && stats.monthCount > 2) tips.push('Most orders happen on weekends — try meal-prep on Friday.');
  return html`<${Card} class="diet-card span-6" title=${cat.name} sub="Cut-back mode · diet tracker"
    action=${html`<${Button} variant="ghost" size="sm" icon="tune" onClick=${() => openModal('category', { cat })}>Limits<//>`}>
    <div class="row gap-24 wrap" style="align-items:flex-end">
      <div>
        <span class="label">Current streak</span>
        <div class="flame num mt-4"><${Icon} name="local_fire_department" />${stats.streak ?? 0}<span class="small muted" style="font-family:var(--font-sans);letter-spacing:0;font-weight:500">${stats.streak === 1 ? 'day' : 'days'}</span></div>
      </div>
      <div><span class="label">Best streak</span><div class="stat"><div class="value num" style="font-size:24px">${stats.bestStreak}d</div></div></div>
      <div><span class="label">This period</span><div class="stat"><div class="value num" style="font-size:24px">${stats.monthCount}<span class="small muted" style="font-family:var(--font-sans)"> orders</span></div></div></div>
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
      <div class="row between xs muted mb-8"><span>Clean days this period: <b class="ink">${stats.cleanDays}/${stats.days.length}</b></span><span class="row gap-8"><span class="row gap-4"><i style="width:10px;height:10px;border-radius:3px;background:#e4f2eb;display:inline-block"></i>clean</span><span class="row gap-4"><i style="width:10px;height:10px;border-radius:3px;background:#e0734f;display:inline-block"></i>ordered</span></span></div>
      <div class="dots">${stats.days.map((d) => html`<i class=${`${d.count >= 2 ? 'hit2' : d.count ? 'hit' : ''} ${d.date === D.today ? 'today' : ''}`} title=${`${dayShort(d.date)} ${fmtDayMonth(d.date)}: ${d.count ? plural(d.count, 'order') : 'clean'}`}></i>`)}</div>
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

      ${D.restricted.map(({ cat, stats }) => html`<${DietCard} cat=${cat} stats=${stats} budget=${D.budgets.find((b) => b.cat.id === cat.id)} D=${D} />`)}
      ${D.restricted.length === 0 && html`<${Card} class="span-6 diet-card" title="Diet & cut-back mode" sub="Restrict a habit, track streaks">
        <p class="muted small">Turn on cut-back mode for any category — like food delivery while you're on a diet — to get weekly order limits, clean-day streaks, late-night alerts and stricter warnings.</p>
        <div class="mt-12"><${Button} variant="soft" icon="no_food" onClick=${() => { const c = s.categories.find((x) => x.key === 'eating_out') || s.categories.find((x) => x.type === 'expense'); if (c) openModal('category', { cat: { ...c, is_restricted: true } }); }}>Enable for Eating Out<//></div>
      <//>`}
      ${D.restricted.length % 2 === 1 && html`<${Card} class="span-6" title="How cut-back mode helps">
        <div class="col gap-12 small">
          <div class="row start gap-12"><${CatIcon} icon="local_fire_department" color="#E2734F" size="sm" /><span><b>Streaks</b> count the days since your last order — the longer the chain, the stronger the habit.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="event_repeat" color="#5B6CDB" size="sm" /><span><b>Weekly limits</b> cap how many orders you allow yourself. Artha warns the moment you cross it — even from an SMS.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="bedtime" color="#3B5BA5" size="sm" /><span><b>Late-night & weekend patterns</b> show exactly when the cravings hit, so you can plan around them.</span></div>
          <div class="row start gap-12"><${CatIcon} icon="nutrition" color="#3F9B68" size="sm" /><span><b>Food mix</b> compares groceries vs eating out — cooking at home is cheaper and healthier.</span></div>
        </div>
      <//>`}

      <${Card} class="span-12" title="Category budgets" sub=${cur ? 'Bars fill as you spend; the tick marks where you should be today' : 'How each budget ended'}>
        ${D.budgets.length === 0 ? html`<${Empty} icon="donut_large" title="No budgets yet" action=${html`<${Button} icon="auto_awesome" onClick=${suggest}>Suggest budgets<//>`}>Set monthly limits per category and Artha will warn you before you overspend.<//>`
          : html`<div class="list" style="margin:-8px">${D.budgets.map((b) => html`<div class="budget-row" key=${b.cat.id}>
            <${CatIcon} cat=${b.cat} />
            <div style="min-width:0">
              <div class="b-top">
                <span class="b-name"><span class="truncate">${b.cat.name}</span>${b.cat.is_restricted && html`<${Badge} tone="gold" icon="no_food">Cut-back<//>`}</span>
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
