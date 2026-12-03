// Deals panels: what Deals saved you, the best card for each app, membership value, your coupons, price alerts and
// usual orders — plus the "New alert" and "Add a coupon" dialogs. Pure maths lives in core/deal-insights.js.
import { html, useState, useMemo, cx } from '../lib/ui.js';
import { Card, Icon, Button, IconButton, Empty, Modal, Field, Toggle, Segmented } from '../components/common.js';
import { useStore, openModal, closeModal, toast, today } from '../data/store.js';
import { navigate } from '../lib/router.js';
import { moneyExact, money, plural } from '../lib/format.js';
import { fmtDayMonth, diffDays } from '../lib/dates.js';
import { isAndroidApp, useAndroid } from '../lib/android.js';
import { DEAL_CATEGORIES, DEAL_PLATFORMS, categoryById, platformById, CARD_REWARDS, BANKS } from '../core/deal-catalog.js';
import { cardAdvice, membershipValue, MEMBERSHIP_PLANS } from '../core/deal-insights.js';
import { describeOffer } from '../core/deals.js';
import {
  getDeals, allCards, addCard, useDealsData, addWatch, removeWatch, toggleWatch, checkWatchesNow, markAlertsRead, removeAlert, addCoupon, removeCoupon,
  parseCouponText, setOfferSms, removePick, removeUsual, importUsualsFromSwiggy, usualsLast, checkUsual, setMembershipPrice, cachedDealsStatus, dealSavings,
} from '../data/deals.js';
import { AppLogo } from './deals.js';
import { timeAgo } from './settings.js';

const appName = (id) => { const p = platformById(id); return p.short || p.name; };
const appList = (ids) => ids.map(appName).join(', ');
const liveConnected = (id) => { const st = cachedDealsStatus(); return !!(st && st.platforms && st.platforms[id] && st.platforms[id].connected); };

// ------------------------------------------------------------------ savings
/** "Deals saved you ₹X this month": deals you opened, matched with the payment that followed. */
export function SavingsCard() {
  const s = useStore();
  const { picks, summary } = useMemo(() => dealSavings(), [s.dataVersion]);
  const recent = picks.slice(0, 8);
  const byId = new Map((summary.list || []).map((x) => [x.id, x]));
  const title = summary.total > 0 ? `Deals saved you ${moneyExact(summary.total)}` : 'What Deals saved you';
  const sub = summary.orders ? `This month · ${summary.matched} of ${plural(summary.orders, 'deal')} matched to a payment` : 'This month';
  return html`<${Card} class="deal-savings" title=${title} sub=${sub}>
    ${!picks.length ? html`<${Empty} icon="savings" title="Your savings will show up here">
        Pick a deal and tap <b>Open in app</b>. When the payment message arrives, Artha matches it and adds up what you saved.<//>`
    : html`
      <div class="sv-stats">
        <div><b class="num">${moneyExact(summary.saved)}</b><small>off with coupons and cards</small></div>
        <div><b class="num">${moneyExact(summary.vsNextBest)}</b><small>less than the next cheapest app</small></div>
        <div><b class="num">${summary.matched}</b><small>${summary.matched === 1 ? 'order' : 'orders'} paid this month</small></div>
      </div>
      ${summary.overpaid > 0 && html`<div class="callout warn mt-12"><${Icon} name="info" /><span>On ${plural(summary.overpaidOrders || 1, 'order')} you paid <b>${moneyExact(summary.overpaid)}</b> more than Deals showed — a coupon may not have applied, or fees changed.</span></div>`}
      <div class="col gap-8 mt-12">${recent.map((p) => html`<${PickRow} key=${p.id} p=${p} info=${byId.get(p.id) || null} />`)}</div>`}
  <//>`;
}

function PickRow({ p, info = null }) {
  const matched = p.status === 'matched';
  const waiting = p.status === 'pending';
  const saved = Number(info ? info.saved : p.saved != null ? p.saved : (p.bill || 0) - (p.final || 0)) || 0;
  const vsNext = Number(info && info.vsNextBest) || 0;
  const over = Number(info && info.overpaid) || 0;
  return html`<div class="pick-row">
    <${AppLogo} id=${p.platform} size=${28} />
    <div class="grow min0">
      <b class="small truncate">${p.title || p.query}</b>
      <div class="xs muted truncate">${[appName(p.platform), p.store, p.at ? fmtDayMonth(String(p.at).slice(0, 10)) : null].filter(Boolean).join(' · ')}</div>
    </div>
    <div class="pick-right">
      ${matched ? html`<b class="num small">Paid ${moneyExact(p.paid)}</b>${over > 0 ? html`<small class="warn-text">${moneyExact(over)} more than shown</small>`
          : saved >= vsNext && saved > 0 ? html`<small class="pos">saved ${moneyExact(saved)}</small>` : vsNext > 0 ? html`<small class="pos">${moneyExact(vsNext)} below the next app</small>` : ''}`
        : waiting ? html`<span class="badge info">Waiting for payment</span>`
          : html`<span class="xs faint">No payment found</span>`}
    </div>
    ${!matched && html`<${IconButton} icon="close" size="sm" label="Forget this pick" onClick=${() => removePick(p.id)} />`}
  </div>`;
}

// ------------------------------------------------------------------ best card per app
export function CardAdvisorCard() {
  const s = useStore();
  const advice = useMemo(() => {
    try { return cardAdvice({ cards: allCards(), accounts: s.accounts || [], transactions: s.transactions || [], rewards: CARD_REWARDS, today: today(), months: 6, memberships: getDeals().memberships }); } catch (e) { console.warn('[deals] card advice', e); return { perApp: [], missing: [] }; }
  }, [s.dataVersion]);
  const perApp = (advice.perApp || []).slice(0, 6);
  const missing = (advice.missing || []).slice(0, 3);
  const comparing = new Set(allCards().map((c) => `${c.bank}|${String(c.name).toLowerCase()}`));
  return html`<${Card} title="Best card for each app" sub=${advice.months ? `From your last ${advice.months >= 6 ? '6 months' : plural(advice.months, 'month')} of app orders` : 'From your app orders'}>
    ${!perApp.length ? html`<${Empty} icon="credit_card" title="No app orders yet">Once payments to Swiggy, Zomato, Amazon and others come in, you’ll see which card earns the most on each.<//>`
    : html`<div class="col gap-10">${perApp.map((a) => {
      const best = a.best && a.best.card ? a.best : null;
      const switchGain = Math.round(a.gainPerYear || 0);
      return html`<div class="adv-row">
        <${AppLogo} id=${a.platform} size=${32} />
        <div class="grow min0">
          <div class="small"><b>${appName(a.platform)}</b> <span class="muted">· ${money(a.monthlySpend)} a month · ${plural(a.orders, 'order')}</span></div>
          ${best ? html`<div class="xs">Use <b>${best.card.name}</b> — about ${rateText(best.rate)} back${best.nominal && Math.abs(best.nominal - best.rate) >= 0.5 ? ` (${rateText(best.nominal)} up to its cap)` : ''}</div>` : html`<div class="xs muted">None of your cards has an offer here.</div>`}
          ${best && switchGain >= 100 && html`<div class="xs pos">${a.used && a.used.card ? `You mostly pay with ${a.used.card.name}${a.used.rate ? ` (${rateText(a.used.rate)})` : ''}. ` : ''}Switching earns about ${money(switchGain)} more a year.</div>`}
        </div>
      </div>`;
    })}</div>`}
    ${missing.length > 0 && html`<div class="mt-16">
      <div class="xs muted mb-8">Cards you don’t have that would earn more</div>
      <div class="col gap-8">${missing.map((m) => {
        const added = comparing.has(`${m.card.bank}|${String(m.card.name).toLowerCase()}`);
        return html`<div class="adv-row">
          <span class="dc-chip" aria-hidden="true"><${Icon} name="credit_card" size=${18} /></span>
          <div class="grow min0"><div class="small"><b>${cardTitle(m.card)}</b> would earn about <b>${money(m.yearly)}</b> a year</div><div class="xs muted">On ${appList((m.apps || []).slice(0, 5))}${(m.apps || []).length > 5 ? ` and ${(m.apps || []).length - 5} more` : ''}</div></div>
          ${added ? html`<span class="badge gold">Comparing</span>`
            : html`<${Button} size="sm" variant="ghost" icon="add" onClick=${async () => { await addCard({ bank: m.card.bank, name: m.card.name, owned: false }); }}>Compare<//>`}
        </div>`;
      })}</div>
      <p class="xs faint mt-8">${advice.note || 'Estimates from your spending and the banks’ published reward rates and caps.'} Not financial advice.</p>
    </div>`}
  <//>`;
}

/** "Live+" → "HSBC Live+", "SBI Cashback" stays: the bank's short name unless the card name already has it. */
function cardTitle(card) {
  const name = String((card && card.name) || '').trim();
  const bank = String((card && card.bank) || '').trim().split(/\s+/)[0] || '';
  return bank && !name.toLowerCase().includes(bank.toLowerCase()) ? `${bank} ${name}` : name;
}

/** Insights rates are percentages (10 = 10%), already net of caps. */
function rateText(rate) {
  return `${Math.round((Number(rate) || 0) * 10) / 10}%`;
}

// ------------------------------------------------------------------ memberships
const VERDICT = { worth: ['Worth it', 'pos'], 'not-worth': ['Not worth it', 'neg'], close: ['Close call', 'gold'], 'no-data': ['No orders yet', ''] };

export function MembershipCard() {
  const s = useStore();
  const d = getDeals();
  const [editing, setEditing] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const rows = useMemo(() => {
    try { return membershipValue({ transactions: s.transactions || [], today: today(), months: 3, owned: d.memberships, prices: d.membershipPrices, cards: allCards(), accounts: s.accounts || [] }) || []; } catch (e) { console.warn('[deals] membership value', e); return []; }
  }, [s.dataVersion]);
  const planOf = (id) => MEMBERSHIP_PLANS.find((p) => p.id === id) || {};
  const relevant = rows.filter((m) => m.verdict !== 'no-data' || m.owned);
  const idle = rows.filter((m) => !(m.verdict !== 'no-data' || m.owned));
  const shown = showAll ? rows : relevant;
  const termText = (m) => (m.months === 12 ? 'a year' : m.months === 1 ? 'a month' : `for ${m.months} months`);
  return html`<${Card} title="Are memberships worth it?" sub="From your orders in the last 3 months">
    ${!relevant.length && !showAll && html`<p class="small muted">No Swiggy, Zomato or Amazon orders in the last 3 months yet. Once there are, you’ll see whether a membership would pay for itself.</p>`}
    <div class="col gap-12">${shown.map((m) => {
      const [label, tone] = VERDICT[m.verdict] || VERDICT['no-data'];
      const plan = planOf(m.id);
      return html`<div class="mem-row">
        <div class="row gap-8">
          <${AppLogo} id=${(plan.platforms || [])[0]} size=${28} />
          <b class="small grow">${m.name}${m.owned ? html` <span class="xs muted">(you have it)</span>` : ''}</b>
          <span class=${cx('badge', tone)}>${label}</span>
        </div>
        <div class="xs mt-4">${m.note}</div>
        ${editing === m.id ? html`<${PriceEdit} m=${m} hint=${plan.priceNote} onDone=${() => setEditing(null)} />`
          : html`<button type="button" class="link-btn mem-price mt-4" onClick=${() => setEditing(m.id)}>${money(m.price)} ${termText(m)}${d.membershipPrices[m.id] ? ' (your price)' : ''} · change</button>`}
      </div>`;
    })}</div>
    ${idle.length > 0 && html`<button type="button" class="link-btn xs mt-12" onClick=${() => setShowAll(!showAll)}>${showAll ? 'Show only the ones you use' : `Show ${plural(idle.length, 'other plan')}`}</button>`}
    <p class="xs faint mt-12">Published prices, checked Nov 2026${relevant.some((m) => m.sourceUrl) ? html` (${relevant.filter((m) => m.sourceUrl).slice(0, 3).map((m, i) => html`${i ? ', ' : ''}<a href=${m.sourceUrl} target="_blank" rel="noopener">${m.name}</a>`)})` : ''}. Apps often show members a different price — change it to what you pay.</p>
  <//>`;
}

function PriceEdit({ m, hint = '', onDone }) {
  const [v, setV] = useState(String(m.price || ''));
  const [err, setErr] = useState('');
  async function save(e) {
    if (e) e.preventDefault();
    const n = Number(v);
    if (v !== '' && !(n > 0)) { setErr('Enter what you pay, e.g. 1499'); return; }
    await setMembershipPrice(m.id, v === '' ? null : n);
    onDone();
  }
  return html`<form class="row gap-8 mt-8 start" noValidate onSubmit=${save}>
    <div class="grow col gap-4"><div class="input-group"><span class="prefix">₹</span><input class="input num" inputmode="numeric" aria-label=${`${m.name} price`} aria-invalid=${!!err} value=${v} onInput=${(e) => { setV(e.currentTarget.value.replace(/[^\d]/g, '')); setErr(''); }} /></div>
      ${err ? html`<span class="field-error" role="alert">${err}</span>` : html`<span class="xs faint">${hint || 'Leave empty for the published price'}</span>`}</div>
    <${Button} size="sm" type="submit">Save<//><${Button} size="sm" variant="ghost" onClick=${onDone}>Cancel<//>
  </form>`;
}

// ------------------------------------------------------------------ coupons
function expiryBadge(until) {
  if (!until) return null;
  const days = diffDays(today(), String(until).slice(0, 10));
  if (days < 0) return html`<span class="badge">Expired</span>`;
  if (days === 0) return html`<span class="badge neg">Ends today</span>`;
  if (days <= 2) return html`<span class="badge warn">${plural(days, 'day')} left</span>`;
  return html`<span class="badge">Till ${fmtDayMonth(String(until).slice(0, 10))}</span>`;
}

export function CouponsCard() {
  const dd = useDealsData();
  const android = isAndroidApp();
  const info = useAndroid();
  const supportsSms = !!(info && Object.prototype.hasOwnProperty.call(info, 'offerSms'));
  const t = today();
  const list = [...dd.coupons].filter((c) => c && c.offer).sort((a, b) => String(a.valid_until || '9999').localeCompare(String(b.valid_until || '9999')));
  const live = list.filter((c) => !c.valid_until || String(c.valid_until).slice(0, 10) >= t);
  return html`<${Card} title="Your coupons" sub="Applied automatically when they’re the best deal" action=${html`<${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('deal-coupon', {})}>Add<//>`}>
    ${live.length === 0 && html`<p class="small muted">Got a promo message like “Use code TREAT125 for ₹125 off”? Add it here and Artha uses it in your comparisons.</p>`}
    <div class="col gap-8">${live.slice(0, 8).map((c) => html`<div class="coupon-row">
      <${AppLogo} id=${c.offer.platform === 'any' ? null : c.offer.platform} size=${26} />
      <div class="grow min0">
        <div class="small">${c.offer.code && html`<code class="coupon-code">${c.offer.code}</code> `}${c.offer.type ? describeOffer(c.offer) : String(c.offer.title || 'Coupon').slice(0, 90)}</div>
        <div class="xs muted truncate">${c.source === 'sms' ? `From SMS${c.sender ? ` · ${c.sender}` : ''}` : 'Added by you'}${c.offer.platform && c.offer.platform !== 'any' ? ` · ${appName(c.offer.platform)}` : ''}</div>
      </div>
      ${expiryBadge(c.valid_until)}
      <${IconButton} icon="close" size="sm" label="Remove coupon" onClick=${() => removeCoupon(c.id).catch((e) => toast(e.message, { tone: 'error' }))} />
    </div>`)}</div>
    ${android && supportsSms && info.connected && html`<div class="mt-12">
      <${Toggle} id="offer-sms" checked=${!!info.offerSms} onChange=${async (v) => {
        const on = await setOfferSms(v);
        if (v && !on) toast('Couldn’t turn it on — allow SMS access for Artha and try again', { tone: 'warn', icon: 'sms_failed' });
        else toast(on ? 'Coupons from brand SMS will be saved here' : 'Stopped saving coupons from SMS', { icon: 'sms' });
      }} label="Save coupons from brand SMS" />
      <p class="xs faint mt-4">Only promo messages from brands like Swiggy, Zomato and Amazon. Personal messages, OTPs and receipts are never sent.</p>
    </div>`}
    ${android && supportsSms && !info.connected && html`<p class="xs faint mt-12">Turn on automatic capture in <a href="#/settings">Settings</a> to also save coupons from brand SMS.</p>`}
    ${android && !supportsSms && html`<p class="xs faint mt-12">Update the Artha app to save coupons from SMS automatically.</p>`}
    ${!android && html`<p class="xs faint mt-12">With the Artha Android app, coupons from brand SMS are saved for you.</p>`}
  <//>`;
}

export function DealCouponModal() {
  const [text, setText] = useState('');
  const [platform, setPlatform] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = text.trim() ? parseCouponText(text, platform || null) : null;
  // An already-expired coupon is never used in comparisons (or listed), so say so instead of “saved”.
  const until = parsed && parsed.validUntil ? String(parsed.validUntil).slice(0, 10) : '';
  const expired = !!until && until < today();
  async function save(e) {
    if (e) e.preventDefault();
    if (!text.trim()) { setErr('Paste the promo message'); return; }
    if (!parsed) { setErr('Couldn’t find an offer in that. It needs an amount, like “₹100 off” or “20% off”.'); return; }
    if (expired) { setErr(`This coupon ended on ${fmtDayMonth(until)}, so it can’t be used any more.`); return; }
    setBusy(true);
    try {
      await addCoupon({ text, platform: platform || null });
      toast('Coupon saved — it’s used in your comparisons', { tone: 'success', icon: 'confirmation_number' });
      closeModal();
    } catch (ex) { setErr(ex.message || 'Couldn’t save the coupon'); }
    setBusy(false);
  }
  const platforms = Object.entries(DEAL_PLATFORMS).sort((a, b) => a[1].name.localeCompare(b[1].name));
  return html`<${Modal} title="Add a coupon" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save}>Save coupon<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <${Field} label="Promo message" htmlFor="cp-text" error=${err} hint="Paste the SMS or email, e.g. “Get ₹125 off above ₹399. Use code TREAT125. Valid till 30 Nov – Swiggy”">
        <textarea id="cp-text" class="textarea" rows="4" aria-invalid=${!!err} value=${text} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}></textarea>
      <//>
      <${Field} label="App" htmlFor="cp-app" hint=${parsed && !platform ? `Detected: ${parsed.platform === 'any' ? 'any app' : platformById(parsed.platform).name}` : ''}>
        <select id="cp-app" class="select" value=${platform} onChange=${(e) => setPlatform(e.currentTarget.value)}>
          <option value="">Detect from the message</option>${platforms.map(([id, p]) => html`<option value=${id}>${p.name}</option>`)}
        </select>
      <//>
      ${parsed && html`<div class=${cx('callout', expired ? 'warn' : 'info')}><${Icon} name=${expired ? 'warning' : 'check_circle'} /><span>Understood: <b>${describeOffer(parsed.offer)}</b>${parsed.code ? html` · code <b>${parsed.code}</b>` : ''}${until ? (expired ? html` · <b>ended ${fmtDayMonth(until)}</b>` : ` · valid till ${fmtDayMonth(until)}`) : ''}</span></div>`}
    </form>
  <//>`;
}

// ------------------------------------------------------------------ alerts
const ALERT_ICON = { price: 'trending_down', offer: 'local_offer', coupon: 'confirmation_number', usual: 'restaurant' };

/** Tapping a message: the app's page for links like #/deals?…, the offer's page for web links, else the watched search. */
function openAlert(a, watches) {
  const link = String(a.link || '');
  if (/^#\//.test(link)) { location.hash = link.slice(1); return; }
  if (/^https:\/\//.test(link)) { window.open(link, '_blank', 'noopener'); return; }
  const w = a.watch_id && watches.find((x) => x.id === a.watch_id);
  if (w && w.category && w.query) navigate(`/deals?c=${w.category}&q=${encodeURIComponent(w.query)}`);
  else if (a.kind === 'coupon') navigate('/deals?tab=alerts');
}

export function AlertsCard() {
  const s = useStore();
  const dd = useDealsData();
  const [busy, setBusy] = useState(false);
  const cloud = s.mode === 'cloud';
  const unread = dd.alerts.filter((a) => !a.read_at).length;
  const priceWatches = dd.watches.filter((w) => w.kind === 'price' && w.active !== false);
  async function checkNow() {
    setBusy(true);
    try {
      const res = await checkWatchesNow();
      const hits = res.filter((r) => r.hit);
      if (!res.length) toast('No active price alerts to check', { icon: 'info' });
      else if (hits.length) toast(`${hits.map((h) => `${h.watch.query}: ${moneyExact(h.best.pricing.final)} on ${appName(h.best.quote.platform)}`).join(' · ')} — at or below your target`, { tone: 'success', icon: 'trending_down', duration: 7000 });
      else toast(`Checked ${plural(res.length, 'alert')} — nothing at your target yet`, { icon: 'schedule' });
    } catch (e) { toast(e.message || 'Couldn’t check prices', { tone: 'error', icon: 'error' }); }
    setBusy(false);
  }
  const telegram = !!(s.config && s.config.telegram && s.profile && s.profile.telegram_chat_id);
  return html`<${Card} title="Price alerts" sub=${cloud ? `Checked every morning${telegram ? ' · also sent to Telegram' : ''}` : priceWatches.length ? 'In the demo, tap Check now to test them' : 'Hear when a price drops or a new offer appears'}
      action=${html`<${Button} size="sm" variant="secondary" icon="add_alert" onClick=${() => openModal('deal-watch', {})}>New alert<//>`}>
    ${dd.missing && cloud && html`<div class="callout info mb-12"><${Icon} name="info" /><span>Alerts aren’t set up on this site yet.</span></div>`}
    ${dd.alerts.length > 0 && html`<div class="mb-16">
      <div class="row between mb-8"><span class="xs muted">Messages${unread ? ` · ${unread} new` : ''}</span>${unread > 0 && html`<button type="button" class="link-btn xs" onClick=${() => markAlertsRead()}>Mark all read</button>`}</div>
      <div class="col gap-6">${dd.alerts.slice(0, 6).map((a) => html`<div class=${cx('alert-row', !a.read_at && 'unread')}>
        <span class="ar-icon"><${Icon} name=${ALERT_ICON[a.kind] || 'notifications'} size=${18} /></span>
        <button type="button" class="grow min0 ar-body" onClick=${() => { markAlertsRead([a.id]); openAlert(a, dd.watches); }}>
          <b class="small">${a.title}</b>${a.body && html`<span class="xs muted">${a.body}</span>`}<span class="xs faint">${timeAgo(a.created_at)}</span>
        </button>
        <${IconButton} icon="close" size="sm" label="Delete message" onClick=${() => removeAlert(a.id).catch(() => {})} />
      </div>`)}</div>
    </div>`}
    ${dd.watches.length === 0 ? html`<${Empty} icon="notifications" title="No alerts yet">Set a target price for something you buy often, or hear about new card offers on an app. You can also tap the bell on any deal.<//>`
    : html`<div class="col gap-8">${dd.watches.map((w) => html`<div class="watch-row">
        <span class="ar-icon"><${Icon} name=${w.kind === 'offer' ? 'local_offer' : w.kind === 'usual' ? 'restaurant' : 'trending_down'} size=${18} /></span>
        <div class="grow min0">
          <div class="small truncate">${w.kind === 'offer' ? html`New offers on <b>${w.platform ? appName(w.platform) : 'any app'}</b>${w.bank ? ` for ${w.bank} cards` : ''}`
            : html`<b>${w.query}</b>${w.target ? ` at ${moneyExact(w.target)} or less` : ''}`}</div>
          <div class="xs muted truncate">${[w.kind === 'price' ? (w.platform ? appName(w.platform) : 'Any app') : null, w.last_value != null ? `now ${moneyExact(w.last_value)}` : null, w.last_checked ? `checked ${timeAgo(w.last_checked)}` : null].filter(Boolean).join(' · ') || 'Not checked yet'}</div>
        </div>
        <${Toggle} id=${`watch-${w.id}`} checked=${w.active !== false} onChange=${(v) => toggleWatch(w.id, v).catch((e) => toast(e.message, { tone: 'error' }))} />
        <${IconButton} icon="delete" size="sm" label="Delete alert" onClick=${() => removeWatch(w.id).catch((e) => toast(e.message, { tone: 'error' }))} />
      </div>`)}</div>`}
    ${priceWatches.length > 0 && html`<div class="row wrap gap-8 mt-12"><${Button} size="sm" variant="ghost" icon="refresh" loading=${busy} onClick=${checkNow}>Check now<//></div>`}
    ${cloud && !telegram && dd.watches.length > 0 && s.config && s.config.telegram && html`<p class="xs faint mt-8">Want these on your phone? Turn on Telegram alerts in <a href="#/settings">Settings</a>.</p>`}
  <//>`;
}

export function DealWatchModal({ initial }) {
  const init = initial || {};
  const [kind, setKind] = useState(init.kind || 'price');
  const [category, setCategory] = useState(init.category || 'food');
  const [query, setQuery] = useState(init.query || '');
  const [platform, setPlatform] = useState(init.platform || '');
  const [target, setTarget] = useState(init.target ? String(Math.round(init.target)) : '');
  const [bank, setBank] = useState(init.bank || '');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const cat = categoryById(category) || DEAL_CATEGORIES[0];
  const cloud = useStore().mode === 'cloud';
  async function save(e) {
    if (e) e.preventDefault();
    const next = {};
    if (kind === 'price') {
      if (!query.trim()) next.query = `Type what to watch, e.g. ${cat.examples[0]}`;
      if (!(Number(target) > 0)) next.target = 'Enter a price, e.g. 250';
    } else if (!platform) next.platform = 'Pick an app';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await addWatch(kind === 'price' ? { kind, category, query, platform: platform || null, store: init.store || null, target: Number(target) } : { kind, platform, bank: bank || null });
      toast(cloud ? 'Alert created — we’ll check every morning' : 'Alert created — tap Check now to test it', { tone: 'success', icon: 'notifications_active' });
      closeModal();
    } catch (ex) { setErrors({ form: ex.message || 'Couldn’t create the alert' }); }
    setBusy(false);
  }
  const allPlatforms = Object.entries(DEAL_PLATFORMS).sort((a, b) => a[1].name.localeCompare(b[1].name));
  return html`<${Modal} title="New alert" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save}>Create alert<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <${Segmented} label="Alert type" value=${kind} onChange=${(v) => { setKind(v); setErrors({}); }} options=${[{ value: 'price', label: 'Price drop', icon: 'trending_down' }, { value: 'offer', label: 'New offers', icon: 'local_offer' }]} />
      ${kind === 'price' ? html`
        <div class="form-grid">
          <${Field} label="Category" htmlFor="dw-cat"><select id="dw-cat" class="select" value=${category} onChange=${(e) => { setCategory(e.currentTarget.value); setPlatform(''); }}>${DEAL_CATEGORIES.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select><//>
          <${Field} label="App" htmlFor="dw-app"><select id="dw-app" class="select" value=${platform} onChange=${(e) => setPlatform(e.currentTarget.value)}><option value="">Any app</option>${cat.platforms.map((p) => html`<option value=${p}>${platformById(p).name}</option>`)}</select><//>
        </div>
        <${Field} label="What to watch" htmlFor="dw-q" error=${errors.query}>
          <input id="dw-q" class="input" aria-invalid=${!!errors.query} placeholder=${cat.placeholder} value=${query} onInput=${(e) => { setQuery(e.currentTarget.value); setErrors((x) => ({ ...x, query: '' })); }} />
        <//>
        <${Field} label="Alert me at or below" htmlFor="dw-target" error=${errors.target} hint=${init.now ? `Best price now: ${moneyExact(init.now)}` : 'The final price after coupons and card offers'}>
          <div class="input-group"><span class="prefix">₹</span><input id="dw-target" class="input num" inputmode="numeric" aria-invalid=${!!errors.target} value=${target} onInput=${(e) => { setTarget(e.currentTarget.value.replace(/[^\d]/g, '')); setErrors((x) => ({ ...x, target: '' })); }} placeholder="250" /></div>
        <//>`
      : html`
        <${Field} label="App" htmlFor="dw-app2" error=${errors.platform}>
          <select id="dw-app2" class="select" aria-invalid=${!!errors.platform} value=${platform} onChange=${(e) => { setPlatform(e.currentTarget.value); setErrors((x) => ({ ...x, platform: '' })); }}><option value="">Choose…</option>${allPlatforms.map(([id, p]) => html`<option value=${id}>${p.name}</option>`)}</select>
        <//>
        <${Field} label="Bank (optional)" htmlFor="dw-bank" hint="Only offers for this bank’s cards">
          <select id="dw-bank" class="select" value=${bank} onChange=${(e) => setBank(e.currentTarget.value)}><option value="">Any bank or coupon</option>${BANKS.map((b) => html`<option value=${b}>${b}</option>`)}</select>
        <//>`}
      ${errors.form && html`<span class="field-error" role="alert">${errors.form}</span>`}
    </form>
  <//>`;
}

// ------------------------------------------------------------------ usual orders
export function UsualsCard() {
  const s = useStore();
  const d = getDeals();
  const [busy, setBusy] = useState('');
  const [last, setLast] = useState(usualsLast());
  const swiggy = s.mode === 'cloud' && liveConnected('swiggy');
  async function checkAll() {
    setBusy('all');
    let cheaper = 0;
    for (const u of d.usuals) {
      try { const r = await checkUsual(u); if (r.saving >= 10) cheaper += 1; } catch { /* skip */ }
      setLast(usualsLast());
    }
    toast(cheaper ? `${plural(cheaper, 'usual order')} cheaper elsewhere right now` : 'Your usual orders are already at the best price', { icon: cheaper ? 'savings' : 'check_circle', tone: cheaper ? 'success' : undefined });
    setBusy('');
  }
  async function importSwiggy() {
    setBusy('import');
    try { const n = await importUsualsFromSwiggy(); toast(n ? `${plural(n, 'dish', 'dishes')} added from your Swiggy orders` : 'No new dishes found in your Swiggy orders', { icon: 'restaurant' }); }
    catch (e) { toast(e.message || 'Couldn’t read your Swiggy orders', { tone: 'error', icon: 'error' }); }
    setBusy('');
  }
  return html`<${Card} title="Your usual orders" sub=${swiggy ? 'Re-priced every Friday — we’ll tell you when another app is cheaper' : 'Check what they cost on every app before you order'}
      action=${d.usuals.length > 0 && html`<${Button} size="sm" variant="ghost" icon="refresh" loading=${busy === 'all'} disabled=${!!busy} onClick=${checkAll}>Check all<//>`}>
    ${d.usuals.length === 0 && html`<p class="small muted">Tap the bookmark on any deal to save a dish or item you order often.${swiggy ? ' Or add your most-ordered dishes from Swiggy.' : ''}</p>`}
    <div class="col gap-8">${d.usuals.map((u) => {
      const r = last[u.id];
      return html`<div class="usual-row">
        <${AppLogo} id=${u.platform || (r && r.best && r.best.platform) || (categoryById(u.category) || { platforms: [] }).platforms[0]} size=${28} />
        <div class="grow min0">
          <b class="small truncate">${u.title || u.query}</b>
          <div class="xs muted truncate">${[u.store, u.platform ? appName(u.platform) : null, u.count ? `ordered ${u.count}×` : null].filter(Boolean).join(' · ') || (categoryById(u.category) || {}).name}</div>
          ${r && r.best && html`<div class="xs mt-2">${r.saving >= 10 ? html`<span class="pos">Cheapest now <b>${moneyExact(r.best.final)}</b> on ${appName(r.best.platform)}${r.best.store ? ` (${r.best.store})` : ''} — ${moneyExact(r.saving)} less than your usual</span>`
            : html`<span class="muted">Best now ${moneyExact(r.best.final)} on ${appName(r.best.platform)} · checked ${timeAgo(r.at)}</span>`}</div>`}
        </div>
        <${Button} size="sm" variant="ghost" onClick=${() => navigate(`/deals?c=${u.category}&q=${encodeURIComponent(u.query)}`)}>Compare<//>
        <${IconButton} icon="close" size="sm" label=${`Remove ${u.title || u.query}`} onClick=${() => removeUsual(u.id)} />
      </div>`;
    })}</div>
    ${swiggy && html`<div class="mt-12"><${Button} size="sm" variant="secondary" icon="download" loading=${busy === 'import'} disabled=${!!busy && busy !== 'import'} onClick=${importSwiggy}>Add from my Swiggy orders<//></div>`}
  <//>`;
}

// ------------------------------------------------------------------ summary strip (Deals home)
export function DealsSummaryStrip({ onTab }) {
  const s = useStore();
  const dd = useDealsData();
  const { summary } = useMemo(() => dealSavings(), [s.dataVersion]);
  const d = getDeals();
  const t = today();
  const expiring = dd.coupons.filter((c) => c.valid_until && String(c.valid_until).slice(0, 10) >= t && diffDays(t, String(c.valid_until).slice(0, 10)) <= 2).length;
  const coupons = dd.coupons.filter((c) => !c.valid_until || String(c.valid_until).slice(0, 10) >= t).length;
  const unread = dd.alerts.filter((a) => !a.read_at).length;
  const chips = [];
  if (summary.total > 0) chips.push({ tab: 'savings', icon: 'savings', text: `Saved ${moneyExact(summary.total)} this month`, tone: 'pos' });
  if (unread) chips.push({ tab: 'alerts', icon: 'notifications_active', text: plural(unread, 'new alert'), tone: 'info' });
  if (coupons) chips.push({ tab: 'alerts', icon: 'confirmation_number', text: expiring ? `${plural(coupons, 'coupon')} · ${expiring} ending soon` : plural(coupons, 'coupon'), tone: expiring ? 'warn' : '' });
  if (d.usuals.length) chips.push({ tab: 'alerts', icon: 'restaurant', text: plural(d.usuals.length, 'usual order'), tone: '' });
  if (!chips.length) return null;
  return html`<div class="deal-strip span-12">${chips.map((c) => html`<button type="button" class=${cx('deal-strip-chip', c.tone)} onClick=${() => onTab(c.tab)}><${Icon} name=${c.icon} size=${16} />${c.text}</button>`)}</div>`;
}

// ------------------------------------------------------------------ Overview: savings + budget-aware nudge
const BUDGET_TO_DEALS = [
  [/eat|deliver|restaurant|takeaway|zomato|swiggy/i, 'restaurant', 'food'], [/grocer/i, 'local_grocery_store', 'groceries'], [/shopping|cloth|fashion/i, 'shopping_bag', 'shopping'],
  [/entertain|movie|cinema|event/i, 'movie', 'events'], [/transport|cab|taxi|ride|commute/i, 'directions_car', 'rides'], [/medic|pharma|health/i, 'favorite', 'medicines'],
];
/** Which Deals category helps with a budget category (by name or icon), or null. */
export function dealsCategoryFor(cat) {
  if (!cat) return null;
  const hit = BUDGET_TO_DEALS.find(([re, icon]) => re.test(cat.name || '') || cat.icon === icon);
  return hit ? hit[2] : null;
}

/** A budget at 80%+ (or a cut-back category) that Deals can help with, plus your cheapest usual order there. */
export function budgetNudge(D) {
  if (!D || !D.progress || !D.progress.isCurrent) return null;
  const restricted = new Set((D.restricted || []).map((r) => r.cat.id));
  const list = (D.budgets || []).filter((b) => b.limit > 0 && dealsCategoryFor(b.cat) && (b.pct >= 0.8 || (restricted.has(b.cat.id) && b.pct >= 0.5)))
    .sort((a, b) => b.pct - a.pct);
  const b = list[0];
  if (!b) return null;
  const category = dealsCategoryFor(b.cat);
  const last = usualsLast();
  const usual = getDeals().usuals.filter((u) => u.category === category).map((u) => ({ u, r: last[u.id] }))
    .filter((x) => x.r && x.r.best && Date.now() - x.r.at < 7 * 86400000)
    .sort((x, y) => (y.r.saving || 0) - (x.r.saving || 0) || x.r.best.final - y.r.best.final)[0] || null;
  return { budget: b, category, usual, over: b.pct >= 1 };
}

export function DealsOverviewCard({ D }) {
  const s = useStore();
  const { summary, picks } = useMemo(() => dealSavings(), [s.dataVersion]);
  const nudge = budgetNudge(D);
  if (!nudge && !(summary.total > 0) && !picks.length) return null;
  const b = nudge && nudge.budget;
  const cat = nudge && categoryById(nudge.category);
  return html`<${Card} class="deals-overview" title=${summary.total > 0 ? `Deals saved you ${money(summary.total)}` : 'Deals'} sub=${summary.matched ? `This month · ${plural(summary.matched, 'order')}` : 'Lowest price across your apps'}
      action=${html`<a class="card-link" href="#/deals?tab=savings">Savings<${Icon} name="chevron_right" /></a>`}>
    ${summary.vsNextBest > 0 && html`<p class="xs muted">${money(summary.vsNextBest)} less than the next cheapest app${summary.overpaid > 0 ? ` · ${money(summary.overpaid)} paid above the cheapest` : ''}.</p>`}
    ${nudge && html`<div class=${cx('deal-nudge', nudge.over ? 'over' : '')}>
      <${Icon} name="lightbulb" />
      <div class="grow">
        <div class="small">${nudge.over ? html`You’re over your <b>${b.cat.name}</b> budget (${money(b.spent)} of ${money(b.limit)}).` : html`<b>${b.cat.name}</b> is ${Math.round(b.pct * 100)}% used${D.totals && D.totals.daysLeft ? ` with ${plural(D.totals.daysLeft, 'day')} to go` : ''}.`}</div>
        <div class="xs mt-4">${nudge.usual ? html`If you order, your usual <b>${nudge.usual.u.title || nudge.usual.u.query}</b> is ${money(nudge.usual.r.best.final)} on ${appName(nudge.usual.r.best.platform)}${nudge.usual.r.saving >= 10 ? ` — ${money(nudge.usual.r.saving)} less than usual` : ''}.`
          : `Before you order, compare ${cat ? cat.name.toLowerCase() : 'prices'} — Artha applies every coupon and card offer and shows the lowest final price.`}</div>
        <a class="btn btn-sm btn-secondary mt-8" href=${nudge.usual ? `#/deals?c=${nudge.category}&q=${encodeURIComponent(nudge.usual.u.query)}` : `#/deals?c=${nudge.category}`}><${Icon} name="sell" />${nudge.usual ? 'Compare now' : 'Open Deals'}</a>
      </div>
    </div>`}
  <//>`;
}
