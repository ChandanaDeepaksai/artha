// Artha Travel — trips, auto-matched spending from Money, Indian credit-card lounge & forex optimiser,
// itinerary/PNRs, packing checklist and multi-currency converter.
import { html, useState, useMemo, cx } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Modal, Bar, Empty } from '../../js/components/common.js';
import { money } from '../../js/lib/format.js';
import { todayStr, addDays } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { useL, updateData, openModal, closeModal, confirmL } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { FX_TO_INR, optimiseTravelCards, tripSpendSummary, convertFx } from '../core/travel.js';

function seedTravel(bridge, { empty } = {}) {
  const t0 = todayStr();
  if (empty) return { foreignBudgetInr: 100000, trips: [] };
  return {
    foreignBudgetInr: 120000,
    trips: [
      {
        id: 'tr1', name: 'Vietnam — Hanoi & Da Nang', destination: 'Vietnam', currency: 'VND', startDate: addDays(t0, 22), endDate: addDays(t0, 29), budget: 115000,
        bookings: [
          { id: 'b1', kind: 'Flight', title: 'BLR → HAN (VietJet VJ 896)', ref: 'PNR: X7K29P', date: addDays(t0, 22), amountInr: 24800 },
          { id: 'b2', kind: 'Hotel', title: 'Peridot Grand Boutique, Hanoi (3 nights)', ref: 'AGD-992104', date: addDays(t0, 22), amountInr: 22400 },
        ],
        expenses: [{ id: 'te1', title: 'e-Visa fee ($25)', category: 'Visa', amountInr: 2200 }],
        packing: [
          { id: 'pk1', item: 'Passport (6+ mo validity) & e-Visa print', done: true },
          { id: 'pk2', item: 'Zero-forex / low-forex credit card + international toggle ON', done: false },
          { id: 'pk3', item: 'Universal adapter + power bank', done: false },
          { id: 'pk4', item: 'Travel insurance PDF (saved in Artha Vault)', done: false },
        ],
      },
      {
        id: 'tr2', name: 'Goa Weekend', destination: 'Goa, India', currency: 'INR', startDate: addDays(t0, -10), endDate: addDays(t0, -7), budget: 25000,
        bookings: [{ id: 'b3', kind: 'Stay', title: 'Assagao Villa (shared on Artha Split)', ref: 'ABNB-4412', date: addDays(t0, -10), amountInr: 4500 }],
        expenses: [{ id: 'te2', title: 'Your share of villa + food + scooters', category: 'Group trip', amountInr: 6800 }],
        packing: [],
      },
    ],
  };
}

function AddTripModal() {
  const t0 = todayStr();
  const [f, setF] = useState({ name: '', destination: '', currency: 'INR', startDate: addDays(t0, 14), endDate: addDays(t0, 18), budget: '40000' });
  const [err, setErr] = useState('');
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function save(e) {
    e.preventDefault();
    if (!f.name.trim()) { setErr('Name your trip'); return; }
    await updateData((d) => {
      d.trips = [{
        id: uuid(), name: f.name.trim(), destination: f.destination.trim() || f.name.trim(), currency: f.currency,
        startDate: f.startDate, endDate: f.endDate, budget: Number(f.budget) || 0, bookings: [], expenses: [],
        packing: [{ id: uuid(), item: 'ID / Passport & boarding pass', done: false }, { id: uuid(), item: 'Chargers & power bank', done: false }],
      }, ...(d.trips || [])];
      return d;
    }, `Trip "${f.name.trim()}" created`);
    closeModal();
  }
  return html`<${Modal} title="Plan a new trip" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="flight" onClick=${save}>Create trip<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <div class="form-grid">
        <${Field} label="Trip name" error=${err}><input class="input" placeholder="e.g. Coorg Long Weekend, Japan" value=${f.name} onInput=${(e) => { set({ name: e.currentTarget.value }); setErr(''); }} /><//>
        <${Field} label="Destination"><input class="input" placeholder="City / Country" value=${f.destination} onInput=${(e) => set({ destination: e.currentTarget.value })} /><//>
        <${Field} label="Start date"><input class="input" type="date" value=${f.startDate} onInput=${(e) => set({ startDate: e.currentTarget.value })} /><//>
        <${Field} label="End date"><input class="input" type="date" value=${f.endDate} onInput=${(e) => set({ endDate: e.currentTarget.value })} /><//>
        <${Field} label="Budget (₹)"><input class="input" type="number" value=${f.budget} onInput=${(e) => set({ budget: e.currentTarget.value })} /><//>
        <${Field} label="Local currency"><select class="select" value=${f.currency} onChange=${(e) => set({ currency: e.currentTarget.value })}>
          ${Object.keys(FX_TO_INR).map((c) => html`<option value=${c}>${c}</option>`)}
        </select><//>
      </div>
    </form>
  <//>`;
}

function TripsPage() {
  const s = useL();
  const trips = s.data.trips || [];
  const [selId, setSelId] = useState(trips[0] ? trips[0].id : null);
  const trip = trips.find((t) => t.id === selId) || trips[0] || null;
  const [newPack, setNewPack] = useState('');
  const [newBook, setNewBook] = useState({ title: '', ref: '', amount: '' });

  const sum = useMemo(() => (trip ? tripSpendSummary(trip, s.bridge.money.transactions) : null), [trip, s.bridge.money.transactions]);
  const bookingsCost = (trip && trip.bookings ? trip.bookings : []).reduce((a, b) => a + (Number(b.amountInr) || 0), 0);
  const totalSpent = (sum ? sum.spent : 0) + bookingsCost;

  const togglePack = (itemId) => updateData((d) => {
    d.trips = d.trips.map((t) => (t.id !== trip.id ? t : { ...t, packing: (t.packing || []).map((p) => (p.id === itemId ? { ...p, done: !p.done } : p)) }));
    return d;
  });
  const addPack = async (e) => {
    e.preventDefault();
    if (!newPack.trim() || !trip) return;
    await updateData((d) => { d.trips = d.trips.map((t) => (t.id !== trip.id ? t : { ...t, packing: [...(t.packing || []), { id: uuid(), item: newPack.trim(), done: false }] })); return d; });
    setNewPack('');
  };
  const addBooking = async (e) => {
    e.preventDefault();
    if (!newBook.title.trim() || !trip) return;
    await updateData((d) => {
      d.trips = d.trips.map((t) => (t.id !== trip.id ? t : { ...t, bookings: [...(t.bookings || []), { id: uuid(), kind: 'Booking', title: newBook.title.trim(), ref: newBook.ref.trim(), date: t.startDate, amountInr: Number(newBook.amount) || 0 }] }));
      return d;
    }, 'Booking saved');
    setNewBook({ title: '', ref: '', amount: '' });
  };
  const delTrip = async (id) => {
    if (!(await confirmL({ title: 'Delete this trip?', body: 'Bookings and packing items for this trip will be removed.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    await updateData((d) => { d.trips = d.trips.filter((t) => t.id !== id); return d; }, 'Trip deleted');
  };

  if (!trip) return html`<${Empty} icon="flight" title="No trips planned yet" action=${html`<${Button} icon="add" onClick=${() => openModal('add-trip')}>Plan a trip<//>`}>Track bookings, budgets, card lounges and packing lists in one place.<//>`;

  return html`<div class="stack">
    <div class="l-chips">${trips.map((t) => html`<button class=${cx('l-chip-btn', t.id === trip.id && 'on')} key=${t.id} onClick=${() => setSelId(t.id)}>
      <${Icon} name="flight" size=${15} />${t.name}
    </button>`)}</div>

    <div class="l-kpis">
      <${Kpi} label="Trip budget" value=${money(trip.budget)} sub=${`${trip.startDate} → ${trip.endDate}`} icon="savings" />
      <${Kpi} label="Booked + spent" value=${money(totalSpent)} sub=${`${sum.matchedTx.length} card/UPI spends auto-matched`} icon="receipt_long" tone=${totalSpent > trip.budget ? 'neg' : 'pos'} />
      <${Kpi} label="Remaining" value=${money(trip.budget - totalSpent)} sub=${trip.currency !== 'INR' ? (() => { const fx = convertFx(Math.max(0, trip.budget - totalSpent), 'INR', trip.currency); return `≈ ${(fx >= 1000 ? Math.round(fx) : fx).toLocaleString('en-US')} ${trip.currency}`; })() : 'Local currency: INR'} icon="account_balance_wallet" />
      <${Kpi} label="Packing ready" value=${`${(trip.packing || []).filter((x) => x.done).length}/${(trip.packing || []).length}`} sub="Checklist progress" icon="luggage" />
    </div>

    <div class="grid">
      <${Card} class="span-7" title=${`${trip.name} — bookings & itinerary`} sub="PNRs, hotels and pre-paid costs"
        action=${html`<div class="row gap-8"><a class="btn btn-secondary btn-sm" href=${`../split/${s.mode === 'demo' ? '?demo' : ''}`}><${Icon} name="call_split" />Split trip</a><button class="icon-btn sm" aria-label="Delete trip" onClick=${() => delTrip(trip.id)}><${Icon} name="delete" /></button></div>`}>
        <div class="mb-12"><${Bar} value=${trip.budget ? totalSpent / trip.budget : 0} state=${totalSpent > trip.budget ? 'over' : 'ok'} /></div>
        <div class="list mb-12">${(trip.bookings || []).map((b) => html`<div class="list-row" key=${b.id}>
          <${Icon} name="confirmation_number" />
          <div class="grow"><b>${b.title}</b><div class="xs muted">${[b.kind, b.ref, b.date].filter(Boolean).join(' · ')}</div></div>
          <b class="num">${money(b.amountInr)}</b>
        </div>`)}</div>
        <form class="form-grid" onSubmit=${addBooking}>
          <input class="input" placeholder="Flight / hotel / train…" value=${newBook.title} onInput=${(e) => setNewBook((x) => ({ ...x, title: e.currentTarget.value }))} />
          <div class="row gap-8">
            <input class="input grow" placeholder="PNR / Ref" value=${newBook.ref} onInput=${(e) => setNewBook((x) => ({ ...x, ref: e.currentTarget.value }))} />
            <input class="input" style="width:105px" type="number" placeholder="₹ Cost" value=${newBook.amount} onInput=${(e) => setNewBook((x) => ({ ...x, amount: e.currentTarget.value }))} />
            <${Button} type="submit" size="sm" icon="add">Add<//>
          </div>
        </form>
      <//>

      <${Card} class="span-5" title="Packing checklist" sub="Tick off as you pack">
        <form class="row gap-8 mb-12" onSubmit=${addPack}>
          <input class="input grow" placeholder="Add packing item…" value=${newPack} onInput=${(e) => setNewPack(e.currentTarget.value)} />
          <${Button} type="submit" size="sm" icon="add">Add<//>
        </form>
        <div class="col gap-8">${(trip.packing || []).map((p) => html`<div class=${cx('l-habit-row', p.done && 'done')} key=${p.id}>
          <button type="button" class=${cx('l-habit-chk', p.done && 'on')} aria-label=${`${p.done ? 'Uncheck' : 'Check'} ${p.item}`} aria-pressed=${!!p.done} onClick=${() => togglePack(p.id)}>${p.done && html`<${Icon} name="check" size=${16} />`}</button>
          <span class="grow" style=${p.done ? 'text-decoration:line-through;color:var(--muted)' : ''}>${p.item}</span>
        </div>`)}</div>
      <//>
    </div>
  </div>`;
}

function CardPerksModal({ card }) {
  const s = useL();
  const cur = (s.data.cardOverrides || {})[card.accountId] || card;
  const [dom, setDom] = useState(String(cur.domesticLoungesYr ?? 0));
  const [intl, setIntl] = useState(String(cur.intlLoungesYr ?? 0));
  const [req, setReq] = useState(String(cur.spendReqQtr ?? 0));
  const [fx, setFx] = useState(String(cur.forexPct ?? 3.5));
  const [note, setNote] = useState(cur.portalNote && !cur.unrecognised ? cur.portalNote : '');
  async function save(e) {
    e.preventDefault();
    await updateData((d) => {
      d.cardOverrides = {
        ...(d.cardOverrides || {}),
        [card.accountId]: {
          domesticLoungesYr: Math.max(0, Number(dom) || 0),
          intlLoungesYr: Math.max(0, Number(intl) || 0),
          spendReqQtr: Math.max(0, Number(req) || 0),
          forexPct: Math.max(0, Number(fx) || 0),
          portalNote: note.trim() || 'Custom card perks saved by you',
        },
      };
      return d;
    }, `Saved travel perks for ${card.accountName}`);
    closeModal();
  }
  return html`<${Modal} title=${`Travel perks — ${card.accountName}`} size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" onClick=${save}>Save perks<//>`}>
    <form class="col gap-12" onSubmit=${save}>
      <div class="form-grid">
        <${Field} label="Domestic lounges / yr" hint="Use 999 for unlimited"><input class="input" type="number" min="0" value=${dom} onInput=${(e) => setDom(e.currentTarget.value)} /><//>
        <${Field} label="Intl lounges / yr"><input class="input" type="number" min="0" value=${intl} onInput=${(e) => setIntl(e.currentTarget.value)} /><//>
        <${Field} label="Quarterly spend cap (₹)" hint="0 if no spend condition"><input class="input" type="number" min="0" step="5000" value=${req} onInput=${(e) => setReq(e.currentTarget.value)} /><//>
        <${Field} label="Forex markup (%)" hint="0 for zero-forex cards"><input class="input" type="number" min="0" max="10" step="0.1" value=${fx} onInput=${(e) => setFx(e.currentTarget.value)} /><//>
      </div>
      <${Field} label="Portal / reward note (optional)"><input class="input" placeholder="e.g. 5× rewards on flights via bank portal" value=${note} onInput=${(e) => setNote(e.currentTarget.value)} /><//>
    </form>
  <//>`;
}

function CardsAndFxPage() {
  const s = useL();
  const [fxBudget, setFxBudget] = useState(Number(s.data.foreignBudgetInr) || 100000);
  const [fxAmt, setFxAmt] = useState('100');
  const [fxCur, setFxCur] = useState('USD');
  const opt = useMemo(() => optimiseTravelCards({
    accounts: s.bridge.money.accounts, transactions: s.bridge.money.transactions,
    foreignBudgetInr: fxBudget, overrides: s.data.cardOverrides, todayIso: todayStr(),
  }), [s.bridge.money, s.data.cardOverrides, fxBudget]);

  return html`<div class="stack">
    <div class="l-kpis c3">
      <${Kpi} label="Best lounge card" value=${opt.bestLounge ? opt.bestLounge.name : 'None detected'} sub=${opt.bestLounge ? `${opt.bestLounge.domesticLoungesYr === 999 ? 'Unlimited' : opt.bestLounge.domesticLoungesYr} domestic · ${opt.bestLounge.intlLoungesYr} intl / yr` : 'Add credit cards in Artha Accounts'} icon="airline_seat_recline_extra" tone=${opt.bestLounge ? 'pos' : ''} />
      <${Kpi} label="Lowest forex card" value=${opt.bestForex ? `${opt.bestForex.forexPct}%` : '—'} sub=${opt.bestForex ? `${opt.bestForex.name} (~${money(opt.bestForex.forexFeeInr)} on ${money(fxBudget, { compact: true })})` : 'Add cards in Accounts'} icon="currency_exchange" />
      <${Kpi} label="Zero-forex savings" value=${opt.cards.length ? money(opt.zeroForexSavings) : '—'} sub=${opt.cards.length ? `vs a 0% forex card on ${money(fxBudget, { compact: true })} abroad` : 'Compare once you add a credit card'} icon="savings" tone=${opt.cards.length && opt.zeroForexSavings > 0 ? 'warn' : ''} />
    </div>

    <${Card} title="Your credit cards for travel" sub="Matched automatically from your Artha Accounts & last 90 days of card spends"
      action=${html`<div class="row gap-8"><span class="xs muted">Foreign spend (₹)</span><input class="input" style="width:120px;height:34px" type="number" step="10000" value=${fxBudget} onInput=${(e) => setFxBudget(Number(e.currentTarget.value) || 0)} /></div>`}>
      ${opt.cards.length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th>Card</th><th class="hide-sm">Domestic / Intl lounges</th><th class="hide-sm">90d spend check</th><th class="r hide-sm">Forex markup</th><th class="r">Fee on ${money(fxBudget, { compact: true })}</th><th></th></tr></thead>
        <tbody>${opt.cards.map((c, i) => {
          const lounges = c.domesticLoungesYr === 999 ? 'Unlimited' : `${c.domesticLoungesYr} dom · ${c.intlLoungesYr} intl`;
          const spendNote = c.spendReqQtr === 0 ? 'No spend cap' : c.loungeUnlocked ? 'Unlocked' : `Need ${money(c.spendShortfall, { compact: true })} more`;
          return html`<tr class=${i === 0 ? 'win' : ''} key=${c.accountId}>
            <td>
              <div class="row gap-6 wrap"><b>${c.accountName}</b>${c.unrecognised && html`<${Badge} tone="warn">Unknown card<//>`}${c.customized && html`<${Badge} tone="brand">Custom<//>`}</div>
              <div class="xs muted hide-sm">${c.portalNote}</div>
              <div class="xs muted show-sm">${lounges} · ${c.forexPct}% forex · ${spendNote}</div>
            </td>
            <td class="hide-sm">${lounges}</td>
            <td class="hide-sm">${c.spendReqQtr === 0 ? html`<${Badge} tone="pos">No spend cap<//>` : c.loungeUnlocked ? html`<${Badge} tone="pos">Unlocked (${money(c.qtrSpend, { compact: true })})<//>` : html`<${Badge} tone="warn">Need ${money(c.spendShortfall, { compact: true })} more<//>`}</td>
            <td class="r hide-sm"><b>${c.forexPct}%</b> <span class="xs muted">+ GST</span></td>
            <td class="r"><b>${money(c.forexFeeInr)}</b></td>
            <td class="r"><${Button} size="sm" variant=${c.unrecognised ? 'secondary' : 'ghost'} onClick=${() => openModal('card-perks', { card: c })}>${c.unrecognised ? 'Set perks' : 'Edit'}<//></td>
          </tr>`;
        })}</tbody>
      </table></div>` : html`<${Empty} icon="credit_card" title="No credit cards found in Accounts">Add your credit cards in Artha Accounts to see lounge eligibility and forex fees automatically.<//>`}
    <//>

    <${Card} title="Quick currency converter" sub="Handy while booking hotels or spending abroad">
      <div class="form-grid">
        <${Field} label="Amount"><input class="input" type="number" value=${fxAmt} onInput=${(e) => setFxAmt(e.currentTarget.value)} /><//>
        <${Field} label="Currency"><select class="select" value=${fxCur} onChange=${(e) => setFxCur(e.currentTarget.value)}>
          ${Object.keys(FX_TO_INR).filter((k) => k !== 'INR').map((k) => html`<option value=${k}>${k} (1 ${k} ≈ ₹${FX_TO_INR[k]})</option>`)}
        </select><//>
      </div>
      <div class="l-note pos mt-12"><${Icon} name="currency_exchange" /><span><b>${fxAmt || 0} ${fxCur}</b> ≈ <b>${money(convertFx(Number(fxAmt) || 0, fxCur, 'INR'))}</b> (plus card forex markup if not using a 0% card).</span></div>
    <//>
  </div>`;
}

mountLifeApp({
  id: 'travel',
  name: 'Travel',
  seed: seedTravel,
  primaryAction: { label: 'New trip', icon: 'flight', run: () => openModal('add-trip') },
  routes: [
    { path: '/', label: 'Trips', short: 'Trips', icon: 'flight', title: 'Your trips & itineraries', sub: 'Budgets auto-linked to your Artha Money spends, PNRs and packing lists', page: TripsPage },
    { path: '/cards', label: 'Lounges & Forex', short: 'Cards', icon: 'credit_card', title: 'Card lounges & forex optimiser', sub: 'Uses the exact credit cards in your Artha Accounts to save on lounges and foreign fees', page: CardsAndFxPage },
  ],
  modals: { 'add-trip': AddTripModal, 'card-perks': CardPerksModal },
  ai: {
    prompts: ['Which card should I carry abroad?', 'How much of my trip budget is left?', 'What is left to pack?'],
    intro: 'Ask about your trip budget, best card for airport lounges or forex, or packing list.',
    context: (s) => ({ today: todayStr(), trips: s.data.trips, cardOpt: optimiseTravelCards({ accounts: s.bridge.money.accounts, transactions: s.bridge.money.transactions, foreignBudgetInr: s.data.foreignBudgetInr || 100000 }) }),
    suggestions: (s) => {
      const opt = optimiseTravelCards({ accounts: s.bridge.money.accounts, transactions: s.bridge.money.transactions });
      return opt.bestForex ? [{ title: `Best forex card: ${opt.bestForex.name} (${opt.bestForex.forexPct}%)`, body: `Saves vs standard 3.5% markup cards`, prompt: 'Which card should I carry abroad?' }] : [];
    },
    answer: (q, ctx) => {
      const opt = ctx.cardOpt || {};
      if (/card|lounge|forex|abroad/i.test(q)) {
        return `${opt.bestLounge ? `**Best lounge card:** ${opt.bestLounge.name} (${opt.bestLounge.domesticLoungesYr} domestic / ${opt.bestLounge.intlLoungesYr} intl).\n` : ''}${opt.bestForex ? `**Lowest forex markup:** ${opt.bestForex.name} (${opt.bestForex.forexPct}% + GST, ~${money(opt.bestForex.forexFeeInr)} on your trip budget).` : 'Add your credit cards in Artha Accounts to compare perks.'}`;
      }
      const tr = (ctx.trips || [])[0];
      return tr ? `Next trip: **${tr.name}** (${tr.startDate} → ${tr.endDate}), budget **${money(tr.budget)}**, ${(tr.packing || []).filter((x) => !x.done).length} packing items left.` : 'No trips saved yet — click New trip to plan one.';
    },
  },
});
