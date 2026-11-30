// Deals page: 3-tab shell (Compare | My savings | Alerts & coupons),
// Groceries One item | Basket switch, price-memory badges, pick recording, and modals.
import { html, useState, useMemo } from '../lib/ui.js';
import { Card, Button, Badge, Segmented } from '../components/common.js';
import { money } from '../lib/format.js';
import { getDemoDeals } from '../core/deal-demo.js';
import { useDealsData, addPick, addUsual, importUsualsFromSwiggy } from '../data/deals.js';
import {
  DealsSummaryStrip, SavingsCard, CardAdvisorCard, MembershipCard,
  CouponsCard, AlertsCard, UsualsCard, DealWatchModal, DealCouponModal,
} from './deal-panels.js';
import { BasketView } from './deal-basket.js';

export const dealsMeta = {
  title: 'Deals',
  subtitle: 'Compare final prices after fees, coupons and card cashback',
  icon: 'local_offer',
};

const TABS = [
  { id: 'compare', label: 'Compare' },
  { id: 'savings', label: 'My savings' },
  { id: 'alerts', label: 'Alerts & coupons' },
];

const CATEGORIES = [
  { id: 'food', label: 'Food' },
  { id: 'groceries', label: 'Groceries' },
  { id: 'movies', label: 'Movies' },
];

export function Deals() {
  const [tab, setTab] = useState('compare');
  const [cat, setCat] = useState('food');
  const [grocMode, setGrocMode] = useState('one');
  const [modal, setModal] = useState(null);
  const d = useDealsData();

  const quotes = useMemo(() => getDemoDeals(cat, d.ctx), [cat, d.ctx]);
  const runnerUp = quotes[1] ? quotes[1].effectivePrice : null;

  const onOpenApp = (q) => {
    addPick({
      app: q.app,
      title: q.title,
      payNow: q.payNow,
      effectivePrice: q.effectivePrice,
      saved: q.savings,
      vsNextBest: runnerUp != null ? Math.max(0, runnerUp - q.effectivePrice) : 0,
    });
    d.refresh();
  };

  return html`<div class="col gap-20">
    <div class="row between wrap gap-12">
      <${Segmented} value=${tab} onChange=${setTab} options=${TABS} />
      <${DealsSummaryStrip} savings=${d.savings} couponsCount=${d.coupons.length} alertsCount=${d.alerts.length} />
    </div>

    ${tab === 'compare' && html`<div class="col gap-16">
      <div class="row between wrap gap-12">
        <${Segmented} value=${cat} onChange=${setCat} options=${CATEGORIES} />
        ${cat === 'groceries' && html`<${Segmented} value=${grocMode} onChange=${setGrocMode} options=${[{ id: 'one', label: 'One item' }, { id: 'basket', label: 'Basket' }]} />`}
      </div>

      ${cat === 'groceries' && grocMode === 'basket' ? html`<${BasketView} ctx=${d.ctx} />` : html`<div class="col gap-12">
        ${quotes.map((q, idx) => {
          const stats = d.priceStatsFor(q.title, q.effectivePrice);
          return html`<${Card}>
            <div class="row between wrap gap-12">
              <div>
                <div class="row gap-8">
                  <b>${q.app}</b>
                  ${idx === 0 && html`<${Badge} tone="good">Cheapest<//>`}
                  ${stats.badge && html`<${Badge} tone="info">${stats.badge}<//>`}
                </div>
                <div class="small muted mt-4">${q.title} · Subtotal ${money(q.subtotal)} + Fees ${money(q.fees)}${q.couponDiscount ? ` − Coupon ${money(q.couponDiscount)}` : ''}${q.cardDiscount ? ` − Card ${money(q.cardDiscount)}` : ''}${q.cashback ? ` − Cashback ${money(q.cashback)}` : ''}</div>
                ${q.capNote && html`<div class="xs mt-4" style="color:var(--warn)">${q.capNote}</div>`}
              </div>
              <div class="row gap-12">
                <div class="num" style="text-align:right">
                  <div style="font-size:1.25rem;font-weight:700">${money(q.effectivePrice)}</div>
                  ${q.cashback > 0 && html`<div class="xs muted">Pay ${money(q.payNow)} now</div>`}
                </div>
                <${Button} size="sm" variant="ghost" icon="notifications" onClick=${() => setModal('watch')} aria-label="Watch price" />
                <${Button} size="sm" variant="ghost" icon="bookmark" onClick=${() => { addUsual({ title: q.title, app: q.app, price: q.effectivePrice, category: q.category }); d.refresh(); }} aria-label="Save usual" />
                <${Button} size="sm" onClick=${() => onOpenApp(q)}>Open in ${q.app}<//>
              </div>
            </div>
          <//>`;
        })}
      </div>`}
    </div>`}

    ${tab === 'savings' && html`<div class="grid">
      <div class="span-4"><${SavingsCard} savings=${d.savings} /></div>
      <div class="span-8"><${CardAdvisorCard} advice=${d.advice} /></div>
      <div class="span-12"><${MembershipCard} memberships=${d.memberships} onUpdate=${d.refresh} /></div>
    </div>`}

    ${tab === 'alerts' && html`<div class="grid">
      <div class="span-6"><${AlertsCard} watches=${d.watches} alerts=${d.alerts} onNewWatch=${() => setModal('watch')} /></div>
      <div class="span-6"><${CouponsCard} coupons=${d.coupons} onAdd=${() => setModal('coupon')} /></div>
      <div class="span-12"><${UsualsCard} usuals=${d.usuals} ctx=${d.ctx} onImport=${async () => { await importUsualsFromSwiggy(); d.refresh(); }} /></div>
    </div>`}

    ${modal === 'watch' && html`<${Card} title="New price or offer alert"><${DealWatchModal} onSave=${d.addWatch} onClose=${() => setModal(null)} /><//>`}
    ${modal === 'coupon' && html`<${Card} title="Add a coupon"><${DealCouponModal} onSave=${d.addCoupon} onClose=${() => setModal(null)} /><//>`}
  </div>`;
}
