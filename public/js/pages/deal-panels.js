// Deals UI panels & modals: SavingsCard, CardAdvisorCard, MembershipCard, CouponsCard,
// AlertsCard, UsualsCard, DealsSummaryStrip, DealsOverviewCard, DealWatchModal, DealCouponModal.
import { html, useState } from '../lib/ui.js';
import { Card, Icon, Button, Badge, Field, Empty } from '../components/common.js';
import { money } from '../lib/format.js';
import { navigate } from '../lib/router.js';
import { parseCouponText, setMembershipPrice, checkUsual } from '../data/deals.js';

export function DealsSummaryStrip({ savings, couponsCount, alertsCount }) {
  return html`<div class="row wrap gap-12 mb-16">
    <span class="chip"><${Icon} name="savings" size=${16} />Saved ${money(savings.saved)} (${savings.count} orders)</span>
    <span class="chip"><${Icon} name="confirmation_number" size=${16} />${couponsCount} coupons</span>
    <span class="chip"><${Icon} name="notifications" size=${16} />${alertsCount} alerts</span>
  </div>`;
}

export function SavingsCard({ savings }) {
  return html`<${Card} title="Deals saved you" sub="Verified against your bank & UPI payments">
    <div class="row between" style="align-items:baseline">
      <div class="hero-amount num" style="font-size:2rem">${money(savings.saved)}</div>
      <${Badge} tone="good">${savings.count} matched<//>
    </div>
    <p class="muted small mt-8">${money(savings.vsNextBest)} saved vs runner-up apps${savings.overpaidCount ? ` · ${savings.overpaidCount} order(s) paid more than quoted` : ''}.</p>
  <//>`;
}

export function CardAdvisorCard({ advice }) {
  return html`<${Card} title="Best card for each app" sub="Based on your last 6 months of transactions">
    ${advice.perApp.length ? html`<div class="col gap-8">
      ${advice.perApp.slice(0, 5).map((r) => html`<div class="row between">
        <span><b>${r.app}</b> <span class="muted small">(${money(r.monthlySpend)}/mo)</span></span>
        <span>${r.bestOwned ? r.bestOwned.name : 'No reward card'}</span>
      </div>`)}
    </div>` : html`<${Empty} title="No app spend yet" body="Import SMS or add transactions to see your best card per app." />`}
    ${advice.missingCards.length > 0 && html`<div class="mt-16">
      <div class="label mb-8">Cards you don't own</div>
      ${advice.missingCards.slice(0, 3).map((m) => html`<div class="row between small mb-4">
        <span>${m.card.name}</span>
        <span class="pos">+${money(m.extraAnnual)}/yr est.</span>
      </div>`)}
    </div>`}
  <//>`;
}

export function MembershipCard({ memberships, onUpdate }) {
  const [editing, setEditing] = useState(null);
  const [val, setVal] = useState('');
  return html`<${Card} title="Memberships worth it?" sub="Estimated from your last 3 months of orders">
    <div class="col gap-8">
      ${memberships.map((m) => html`<div class="row between">
        <div>
          <b>${m.name}</b> <span class="muted small">(${money(m.price)})</span>
          <div class="xs muted">${m.orderCount} qualifying orders</div>
        </div>
        <div class="row gap-8">
          <${Badge} tone=${m.worthIt ? 'good' : 'neutral'}>${m.verdict}<//>
          ${editing === m.id ? html`<input class="input" style="width:76px" type="number" value=${val} onInput=${(e) => setVal(e.currentTarget.value)} />
            <${Button} size="sm" onClick=${() => { setMembershipPrice(m.id, val); setEditing(null); onUpdate && onUpdate(); }}>Save<//>`
            : html`<${Button} size="sm" variant="ghost" onClick=${() => { setEditing(m.id); setVal(String(m.price)); }}>change<//>`}
        </div>
      </div>`)}
    </div>
  <//>`;
}

export function CouponsCard({ coupons, onAdd }) {
  return html`<${Card} title="Your coupons" sub="Saved from brand SMS or pasted manually" action=${onAdd && html`<${Button} size="sm" icon="add" onClick=${onAdd}>Add a coupon<//>`}>
    ${coupons.length ? html`<div class="col gap-8">
      ${coupons.map((c) => html`<div class="row between">
        <div><b>${c.code}</b> <span class="muted small">on ${c.app}</span></div>
        <div class="row gap-8">
          <${Badge}>${c.type === 'percent' ? `${c.value}% off` : `₹${c.value} off`}<//>
          ${c.validUntil && html`<span class="xs muted">till ${c.validUntil}</span>`}
        </div>
      </div>`)}
    </div>` : html`<${Empty} title="No saved coupons" body="Paste a promo SMS or enable brand-SMS capture in Settings." />`}
  <//>`;
}

export function AlertsCard({ watches, alerts, onNewWatch }) {
  return html`<${Card} title="Price & offer alerts" sub="Watches checked daily at 03:00 IST" action=${onNewWatch && html`<${Button} size="sm" icon="add_alert" onClick=${onNewWatch}>New alert<//>`}>
    ${alerts.length > 0 && html`<div class="col gap-8 mb-12">
      ${alerts.map((a) => html`<div class="callout info"><span>${a.message}</span></div>`)}
    </div>`}
    ${watches.length ? html`<div class="col gap-8">
      ${watches.map((w) => html`<div class="row between">
        <span><b>${w.item || w.app}</b></span>
        <span class="muted small">${w.targetPrice ? `Target ≤ ${money(w.targetPrice)}` : 'New offers'}</span>
      </div>`)}
    </div>` : html`<${Empty} title="No active watches" body="Tap the bell on any deal to watch its price." />`}
  <//>`;
}

export function UsualsCard({ usuals, ctx, onImport }) {
  const [checked, setChecked] = useState(null);
  return html`<${Card} title="Usual orders" sub="Checked every Friday for cheaper alternatives" action=${onImport && html`<${Button} size="sm" variant="secondary" onClick=${onImport}>Add from Swiggy<//>`}>
    ${usuals.length ? html`<div class="col gap-8">
      ${usuals.map((u) => html`<div class="row between">
        <span><b>${u.title}</b> <span class="muted small">(${u.app})</span></span>
        <span class="num">${money(u.price)}</span>
      </div>`)}
      <${Button} size="sm" variant="secondary" onClick=${() => setChecked(usuals.map((u) => checkUsual(u, ctx)))}>Check all<//>
      ${checked && checked.map((c) => html`<div class="xs muted">${c.title}: best on <b>${c.bestApp}</b> at ${money(c.bestPrice)}</div>`)}
    </div>` : html`<${Empty} title="No usual orders saved" body="Bookmark any deal to track it here." />`}
  <//>`;
}

export function DealsOverviewCard({ savings, budgets = [] }) {
  const over = budgets.find((b) => b.ratio >= 0.8);
  return html`<${Card} class="span-4" title="Deals & savings" sub="Payment-verified savings this month" action=${html`<${Button} size="sm" variant="ghost" onClick=${() => navigate('/deals')}>Open Deals<//>`}>
    <div class="hero-amount num" style="font-size:1.75rem">${money(savings.saved)}</div>
    <p class="muted small mt-8">Saved across ${savings.count} orders (${money(savings.vsNextBest)} vs runner-up).</p>
    ${over && html`<div class="callout warn mt-12"><span>${over.name} is at ${Math.round(over.ratio * 100)}% — compare prices in Deals before ordering.</span></div>`}
  <//>`;
}

export function DealWatchModal({ onSave, onClose }) {
  const [item, setItem] = useState('');
  const [targetPrice, setTargetPrice] = useState('');
  const [err, setErr] = useState('');
  const submit = () => {
    if (!item.trim()) { setErr('Enter an item or app name'); return; }
    onSave({ item: item.trim(), targetPrice: targetPrice ? Number(targetPrice) : null });
    onClose && onClose();
  };
  return html`<div class="col gap-12">
    <${Field} label="Item or app"><input class="input" value=${item} onInput=${(e) => { setItem(e.currentTarget.value); setErr(''); }} placeholder="e.g. Mushroom Biryani" /><//>
    <${Field} label="Target price (₹)"><input class="input" type="number" value=${targetPrice} onInput=${(e) => setTargetPrice(e.currentTarget.value)} placeholder="e.g. 250" /><//>
    ${err && html`<div class="small" style="color:var(--bad)">${err}</div>`}
    <div class="row gap-8" style="justify-content:flex-end">
      <${Button} variant="secondary" onClick=${onClose}>Cancel<//>
      <${Button} onClick=${submit}>Save watch<//>
    </div>
  </div>`;
}

export function DealCouponModal({ onSave, onClose }) {
  const [raw, setRaw] = useState('');
  const parsed = parseCouponText(raw);
  const submit = () => {
    if (!parsed) return;
    onSave(parsed);
    onClose && onClose();
  };
  return html`<div class="col gap-12">
    <${Field} label="Paste promo SMS or coupon text">
      <textarea class="input" rows="3" value=${raw} onInput=${(e) => setRaw(e.currentTarget.value)} placeholder="Use code ZOMSAVE for ₹75 off on Zomato above ₹249 valid till 30 Nov"></textarea>
    <//>
    ${parsed && html`<div class="callout info small">
      <span>Detected: <b>${parsed.code}</b> on <b>${parsed.app}</b> (${parsed.type === 'percent' ? `${parsed.value}% off` : `₹${parsed.value} off`})${parsed.validUntil ? ` · valid till ${parsed.validUntil}` : ''}</span>
    </div>`}
    <div class="row gap-8" style="justify-content:flex-end">
      <${Button} variant="secondary" onClick=${onClose}>Cancel<//>
      <${Button} disabled=${!parsed} onClick=${submit}>Save coupon<//>
    </div>
  </div>`;
}
