// Recurring payments: bills, subscriptions, SIPs, EMIs + detection from history.
import { html } from '../lib/ui.js';
import { Card, Icon, Button, CatIcon, Empty, Badge } from '../components/common.js';
import { useStore, useDerived, openModal, markBillPaid, skipBill } from '../data/store.js';
import { money, plural } from '../lib/format.js';
import { fmtDue, fmtDayName, diffDays } from '../lib/dates.js';

const MONTHLY_FACTOR = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, yearly: 1 / 12 };

export function Recurring() {
  const s = useStore();
  const D = useDerived();
  const active = s.bills.filter((b) => b.active !== false);
  const monthly = active.reduce((a, b) => a + Number(b.amount) * (MONTHLY_FACTOR[b.frequency] || 1), 0);
  const subsCat = s.categories.find((c) => c.key === 'subscriptions');
  const subs = active.filter((b) => subsCat && b.category_id === subsCat.id);
  const subsYearly = subs.reduce((a, b) => a + Number(b.amount) * (MONTHLY_FACTOR[b.frequency] || 1) * 12, 0);
  const next30 = active.filter((b) => b.next_due && diffDays(D.today, b.next_due) <= 30).sort((a, b) => (a.next_due < b.next_due ? -1 : 1));
  const due30 = next30.reduce((a, b) => a + Number(b.amount), 0);
  const detected = D.recurring.filter((r) => !r.known);

  return html`<div class="page">
    <div class="grid">
      <${Card} class="span-4"><span class="label">Fixed costs / month</span><div class="display num mt-4" style="font-size:32px">${money(monthly)}</div><p class="xs muted mt-4">${plural(active.length, 'active recurring payment')}</p><//>
      <${Card} class="span-4"><span class="label">Due in next 30 days</span><div class="display num mt-4" style="font-size:32px">${money(due30)}</div><p class="xs muted mt-4">${plural(next30.length, 'payment')}${next30.filter((b) => b.autopay).length ? ` · ${next30.filter((b) => b.autopay).length} on autopay` : ''}</p><//>
      <${Card} class="span-4"><span class="label">Subscriptions / year</span><div class="display num mt-4" style="font-size:32px">${money(subsYearly)}</div><p class="xs muted mt-4">${plural(subs.length, 'subscription')} — review the ones you rarely use</p><//>

      <${Card} class="span-7" title="Upcoming" sub="Next 30 days" action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('bill')}>Add<//>`}>
        ${next30.length === 0 ? html`<${Empty} icon="event_available" title="Nothing due in the next 30 days">Add rent, EMIs, SIPs and subscriptions to get reminders before they hit.<//>`
          : html`<div class="list" style="margin:-6px">${next30.map((b) => {
            const days = diffDays(D.today, b.next_due);
            const cat = D.catMap.get(b.category_id);
            const acc = D.accMap.get(b.account_id);
            return html`<div class="list-row" key=${b.id}>
              <${CatIcon} cat=${cat} />
              <div class="grow" style="min-width:0">
                <div class="row gap-8"><b class="truncate">${b.name}</b>${b.autopay && html`<${Badge} tone="brand" icon="autorenew">Autopay<//>`}</div>
                <div class=${`xs ${days < 0 ? 'neg' : days <= 3 ? 'warn-text' : 'muted'}`}>${days < 0 ? 'Overdue · ' : ''}${fmtDayName(b.next_due)} (${fmtDue(b.next_due, D.today)})${acc ? ` · ${acc.name}` : ''}</div>
              </div>
              <b class="num">${money(b.amount)}</b>
              <div class="row gap-4">
                <button class="icon-btn sm" title="Mark as paid" aria-label=${`Mark ${b.name} paid`} onClick=${() => markBillPaid(b)}><${Icon} name="check_circle" /></button>
                <button class="icon-btn sm hide-sm" title="Skip this time" aria-label=${`Skip ${b.name}`} onClick=${() => skipBill(b)}><${Icon} name="skip_next" /></button>
              </div>
            </div>`;
          })}</div>`}
      <//>

      <${Card} class="span-5" title="Detected from your spending" sub="Payments that repeat every month">
        ${detected.length === 0 ? html`<p class="muted small">No new repeating payments spotted. Artha looks for the same merchant and amount in at least 3 of the last 4 months.</p>`
          : html`<div class="list" style="margin:-6px">${detected.slice(0, 8).map((r) => html`<div class="list-row">
            <${CatIcon} cat=${D.catMap.get(r.category_id)} size="sm" />
            <div class="grow"><b>${r.merchant}</b><div class="xs muted">~${money(r.amount)} around day ${r.day} · seen ${r.count}×</div></div>
            <${Button} size="sm" variant="soft" icon="add" onClick=${() => openModal('bill', { preset: { name: r.merchant, amount: r.amount, category_id: r.category_id, account_id: r.account_id, due_day: r.day, next_due: r.next } })}>Track<//>
          </div>`)}</div>`}
      <//>

      <${Card} class="span-12" title="All recurring payments" sub=${plural(s.bills.length, 'item')}>
        ${s.bills.length === 0 ? html`<${Empty} icon="event_repeat" title="No recurring payments yet" action=${html`<${Button} icon="add" onClick=${() => openModal('bill')}>Add recurring payment<//>`} />`
          : html`<div class="table-wrap"><table class="table">
            <thead><tr><th>Name</th><th class="hide-sm">Repeats</th><th class="hide-sm">Next due</th><th class="hide-sm">Account</th><th class="num">Amount</th><th></th></tr></thead>
            <tbody>${[...s.bills].sort((a, b) => String(a.next_due).localeCompare(String(b.next_due))).map((b) => {
              const cat = D.catMap.get(b.category_id);
              const repeats = `${b.frequency}${b.due_day && b.frequency === 'monthly' ? ` · day ${b.due_day}` : ''}`;
              // Phones drop the Repeats / Next due / Account columns (so the amount and Edit stay on screen) and show them here.
              return html`<tr key=${b.id} style=${b.active === false ? 'opacity:.5' : ''}>
                <td><div class="row gap-8"><${CatIcon} cat=${cat} size="sm" /><div style="min-width:0">
                  <div class="row gap-8"><b>${b.name}</b>${b.autopay && html`<${Badge} tone="brand">auto<//>`}</div>
                  <div class="xs muted show-sm"><span style="text-transform:capitalize">${b.frequency}</span>${b.next_due ? html` · next <span style="white-space:nowrap">${fmtDayName(b.next_due)}</span>` : ''}</div>
                </div></div></td>
                <td class="small hide-sm" style="text-transform:capitalize">${repeats}</td>
                <td class="small hide-sm">${b.next_due ? fmtDayName(b.next_due) : '—'}</td>
                <td class="small hide-sm">${D.accMap.get(b.account_id)?.name || '—'}</td>
                <td class="num"><b>${money(b.amount)}</b></td>
                <td class="right"><button class="icon-btn sm" aria-label=${`Edit ${b.name}`} onClick=${() => openModal('bill', { bill: b })}><${Icon} name="edit" /></button></td>
              </tr>`;
            })}</tbody></table></div>`}
      <//>
    </div>
  </div>`;
}
