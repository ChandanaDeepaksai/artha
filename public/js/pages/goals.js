// Savings goals.
import { html, useEffect, useMediaQuery } from '../lib/ui.js';
import { Card, Icon, Button, Bar, CatIcon, Empty, Badge } from '../components/common.js';
import { Ring } from '../components/charts.js';
import { useStore, useDerived, openModal } from '../data/store.js';
import { useRoute, setQuery } from '../lib/router.js';
import { money, pct, plural } from '../lib/format.js';
import { fmtMonthYear, addMonths } from '../lib/dates.js';
import { goalInfo } from '../core/analytics.js';

export function Goals() {
  const s = useStore();
  const D = useDerived();
  const { query } = useRoute();
  const goals = s.goals.filter((g) => !g.archived);

  useEffect(() => {
    if (query.new === 'emergency') openModal('goal', { preset: { name: 'Emergency fund', target_amount: Math.round((D.avg.spend * 6) / 1000) * 1000 || 300000, icon: 'shield', color: '#0E6B57', target_date: addMonths(D.today, 12) } });
    else if (query.new) openModal('goal');
    if (query.new) setQuery({ new: null });
  }, [query.new]);

  const infos = goals.map((g) => ({ g, i: goalInfo(g, D.today) }));
  const saved = infos.reduce((a, x) => a + x.i.saved, 0);
  const target = infos.reduce((a, x) => a + x.i.target, 0);
  const monthly = infos.reduce((a, x) => a + (x.i.perMonth || 0), 0);
  const surplus = D.avg.income - D.avg.spend;
  // Phones: a smaller ring so the total keeps its own column instead of overflowing the card.
  const phone = useMediaQuery('(max-width: 760px)');

  return html`<div class="page">
    ${goals.length > 0 && html`<div class="grid">
      <${Card} class="span-12">
        <div class="row gap-24 wrap goals-hero">
          <${Ring} value=${target ? saved / target : 0} size=${phone ? 96 : 128} thickness=${phone ? 10 : 12} color="#b88a2e">
            <span class="v num" style=${`font-size:${phone ? 22 : 26}px`}>${pct(target ? saved / target : 0)}</span><span class="l">funded</span>
          <//>
          <div class="grow col gap-8">
            <span class="label">Saved towards goals</span>
            <div class="row wrap gh-total"><span class="display num">${money(saved)}</span><span class="muted">of ${money(target)}</span></div>
            <div class="row gap-8 wrap">
              <${Badge} tone="brand" icon="flag">${plural(goals.length, 'goal')}<//>
              ${monthly > 0 && html`<${Badge} tone="gold" icon="calendar_month">${money(monthly)}/month needed<//>`}
              ${surplus > 0 && html`<${Badge} tone=${surplus >= monthly ? 'pos' : 'warn'} icon=${surplus >= monthly ? 'check_circle' : 'warning'}>You save ~${money(surplus, { compact: true })}/month<//>`}
            </div>
          </div>
          <${Button} icon="add" onClick=${() => openModal('goal')}>New goal<//>
        </div>
      <//>
    </div>`}
    ${goals.length === 0 ? html`<${Card}><${Empty} icon="flag" title="What are you saving for?"
        action=${html`<div class="row gap-8 wrap" style="justify-content:center"><${Button} icon="shield" onClick=${() => setQuery({ new: 'emergency' })}>Emergency fund<//><${Button} variant="secondary" icon="add" onClick=${() => openModal('goal')}>Custom goal<//></div>`}>
        Goals turn saving into progress you can see. Start with an emergency fund worth 6 months of expenses.<//><//>`
      : html`<div class="goals-grid mt-20">
        ${infos.map(({ g, i }) => html`<${Card} class="goal-card" key=${g.id}>
          <div class="g-top">
            <${CatIcon} icon=${g.icon} color=${g.color} size="lg" />
            <div class="grow"><div class="g-name">${g.name}</div><div class="xs muted">${g.target_date ? `Target ${fmtMonthYear(g.target_date)}` : 'No deadline'}</div></div>
            <button class="icon-btn sm" aria-label=${`Edit ${g.name}`} onClick=${() => openModal('goal', { goal: g })}><${Icon} name="more_horiz" /></button>
          </div>
          <div>
            <div class="row between" style="align-items:baseline"><span class="g-amt num">${money(i.saved)}</span><span class="muted small num">of ${money(i.target)}</span></div>
            <div class="mt-8"><${Bar} value=${i.pct} thick state=${i.status === 'overdue' ? 'over' : 'ok'} /></div>
            <div class="row between xs mt-8"><span class="muted">${pct(i.pct)} funded</span><span class="muted num">${money(i.remaining, { compact: true })} to go</span></div>
          </div>
          <div class=${`callout ${i.status === 'done' ? 'pos' : i.status === 'overdue' ? 'neg' : 'brand'}`}>
            <${Icon} name=${i.status === 'done' ? 'celebration' : i.status === 'overdue' ? 'schedule' : 'calendar_month'} />
            <span>${i.status === 'done' ? 'Fully funded — time to celebrate (responsibly).'
              : i.status === 'overdue' ? 'Target date has passed. Pick a new date to get a fresh monthly plan.'
              : i.status === 'active' ? html`Save <b>${money(i.perMonth)}/month</b> for ${Math.max(1, Math.round(i.monthsLeft))} months to get there on time.`
              : 'Add a target date to get a monthly saving plan.'}</span>
          </div>
          <div class="row gap-8">
            <${Button} variant="soft" icon="add" class="grow" onClick=${() => openModal('contribute', { goal: g })}>Add money<//>
            <${Button} variant="secondary" icon="edit" onClick=${() => openModal('goal', { goal: g })}>Edit<//>
          </div>
        <//>`)}
        <button class="card" style="border:1.5px dashed var(--line-2);box-shadow:none;background:transparent;display:grid;place-items:center;min-height:240px;cursor:pointer" onClick=${() => openModal('goal')}>
          <div class="col gap-8" style="align-items:center;color:var(--muted)"><${Icon} name="add_circle" size=${32} /><b>New goal</b></div>
        </button>
      </div>`}
  </div>`;
}
