// Deals: search once, compare the final price across apps after the best coupon and card offer — low to high.
// Live prices come only from official app connections (Swiggy, Zomato); every other app is one tap away, and a
// shared screenshot of its price (or cart) is read by AI and added to the comparison. Nothing is scraped.
import { html, useState, useEffect, useRef, useMemo, cx } from '../lib/ui.js';
import { Card, Icon, Button, IconButton, Badge, Empty, Modal, Field, Toggle, Segmented } from '../components/common.js';
import { useStore, openModal, closeModal, toast, confirmDialog, today } from '../data/store.js';
import { useRoute, setQuery, navigate } from '../lib/router.js';
import { moneyExact, plural } from '../lib/format.js';
import { fmtDayMonth } from '../lib/dates.js';
import { isAndroidApp, takeShared } from '../lib/android.js';
import {
  DEAL_CATEGORIES, categoryById, platformById, platformInitials, platformLink, POPULAR_CARDS, BANKS, NETWORKS, MEMBERSHIPS, CARD_REWARDS,
} from '../core/deal-catalog.js';
import { rankQuotes, manualQuote, normalizeOffer, matchesQuery, etaMinutes, describeOffer, priceGap, MAX_ADDON_LIMIT } from '../core/deals.js';
import { itemKey, priceStats } from '../core/deal-insights.js';
import {
  getDeals, allCards, addCard, removeCard, setCardOwned, restoreHiddenCards, setMaxAddOn, setMembership, setNewUser, addCustomOffer, removeCustomOffer,
  saveQuote, removeSavedQuote, dealsStatus, cachedDealsStatus, searchDeals, exactQuote, startDealConnect, finishDealConnect, disconnectDeal,
  readShare, imageToDataUrl, refreshOffers, aiOffers, pricingContext, useDealsData, recordPrices, addPick, addUsual, rememberSearch, couponOffers,
} from '../data/deals.js';
import { SavingsCard, CardAdvisorCard, MembershipCard, CouponsCard, AlertsCard, UsualsCard, DealsSummaryStrip } from './deal-panels.js';
import { BasketView, loadBasket } from './deal-basket.js';
import { timeAgo } from './settings.js';

const LIVE_APPS = [
  { id: 'swiggy', name: 'Swiggy', covers: 'Food, Instamart, Dineout & Scenes', note: 'Official Swiggy connection (MCP). You log in with your phone number on Swiggy’s page.' },
  { id: 'zomato', name: 'Zomato', covers: 'Food delivery', note: 'Official Zomato connection (MCP). Zomato allows it for personal use only.' },
];

export function AppLogo({ id, size = 36 }) {
  const p = platformById(id);
  return html`<span class="app-logo" style=${`--c:${p.color};--fg:${p.ink || '#fff'};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.34)}px`} aria-hidden="true">${platformInitials(id)}</span>`;
}

const offerLabel = (o) => `${o.code ? `${o.code} · ` : ''}${o.title}`;
const WALLET_NAMES = { 'wallet:amazonpay': 'Amazon Pay', 'wallet:paytm': 'Paytm', 'wallet:mobikwik': 'MobiKwik', 'wallet:freecharge': 'Freecharge', 'wallet:phonepe': 'PhonePe', 'wallet:cred': 'CRED', 'wallet:simpl': 'Simpl', 'wallet:lazypay': 'LazyPay', upi: 'UPI' };
/** Short chip text: the code, the card ("HDFC Bank card") or the wallet, else the first words of the offer. */
function shortLabel(o) {
  if (o.code) return o.code;
  if (o.type === 'bogo') return `Buy 1 Get 1${o.card ? ` · ${o.card.cardName || o.card.bank || 'card'}` : ''}`;
  if (o.type === 'percent_nth') return `${o.value}% off ${o.nth === 3 ? '3rd' : '2nd'} ticket${o.card ? ` · ${o.card.cardName || o.card.bank || 'card'}` : ''}`;
  if (o.card) return o.card.cardName ? `${o.card.cardName} card` : `${o.card.bank || o.card.network || 'Bank'} card`;
  if (o.payment) return WALLET_NAMES[o.payment] || 'Wallet';
  return o.title.length > 34 ? `${o.title.slice(0, 33)}…` : o.title;
}
const appName = (id) => { const p = platformById(id); return p.short || p.name; };
const liveConnected = (status, id) => !!(status && status.platforms && status.platforms[id] && status.platforms[id].connected);
/** Can the user connect this official app right now? Not when the site has no live deals, they aren't set up for the
 * app, or the status check failed (offline, server error). */
const canConnect = (status, id) => {
  const st = (status && status.platforms && status.platforms[id]) || {};
  return !!status && !status.unavailable && !status.error && st.reason !== 'not-configured' && st.enabled !== false;
};
/** Why live prices can't be checked right now (signed in), or ''. */
const liveProblem = (status) => (!status ? '' : status.unavailable ? 'Live prices aren’t available on this site yet.'
  : status.error ? `Live prices couldn’t be checked: ${String(status.error).replace(/[.\s]+$/, '')}.` : '');
/** Why a shared screenshot can't be read right now (status.ai is false), for the share panel and dialog. */
function readProblem(status, cloud) {
  if (!cloud) return 'Reading screenshots works once you sign in to your own Artha.';
  if (status && status.unavailable) return 'Reading screenshots isn’t available on this site yet.';
  if (status && status.error) return `Screenshots can’t be read right now: ${String(status.error).replace(/[.\s]+$/, '')}.`;
  return 'Screenshot reading needs the site’s AI key.';
}

/** Saved prices (shares and typed ones) for this search. */
function savedFor(category, query) {
  if (!query) return [];
  return getDeals().saved.filter((q) => q.category === category && matchesQuery(q, query));
}
const optionName = (q) => `${appName(q.platform)}${q.store ? ` (${q.store})` : ''}`;
/** "₹135.60 less than magicpin (Meghana Foods), mainly a ₹172 lower item price" from a priceGap() result. */
function gapText(g, other) {
  if (!(g.gap >= 0.5)) return `the same final price as ${optionName(other)}`;
  const why = g.main === 'items' ? `, mainly a ${moneyExact(g.items)} lower item price`
    : g.main === 'fees' ? `, mainly ${moneyExact(g.fees)} lower fees`
      : g.main === 'offers' ? `, mainly ${moneyExact(g.offers)} more off from offers` : '';
  return `${moneyExact(g.gap)} less than ${optionName(other)}${why}`;
}
/** Opened from the grocery basket: stay there when the new price fills one of its items (same rule as the basket's
 * table), else show it in a one-item search as usual. */
function fillsBasket(quotes) {
  const b = loadBasket();
  return (quotes || []).some((q) => q && q.category === 'groceries' && b.apps.includes(q.platform) && b.lines.some((l) => matchesQuery(q, l.name)));
}

// ------------------------------------------------------------------ page
export function Deals() {
  const s = useStore();
  const route = useRoute();
  const q = route.query || {};
  const category = categoryById(q.c) ? q.c : null;
  const [status, setStatus] = useState(cachedDealsStatus() || { ai: false, grounding: false, platforms: {}, demo: s.mode !== 'cloud' });
  const reload = (force = false) => dealsStatus({ force }).then(setStatus);
  useEffect(() => { reload(); }, [s.mode]);

  useEffect(() => {
    if (!q.connect) return;
    finishDealConnect(q).then((ok) => {
      setQuery({ connect: null, code: null, state: null, error: null });
      if (ok) reload(true);
    });
  }, [q.connect]);

  useEffect(() => {
    if (!q.shared) return;
    const kind = q.shared;
    setQuery({ shared: null });
    takeIncomingShare(kind).then((payload) => { if (payload) openModal('deal-share', { payload, category }); });
  }, [q.shared]);

  const tab = ['savings', 'alerts'].includes(q.tab) ? q.tab : 'compare';
  return html`<div class="page">${category
    ? html`<${CategoryView} key=${category} category=${category} query=${q.q || ''} view=${category === 'groceries' && q.view === 'basket' ? 'basket' : 'item'} status=${status} reload=${reload} />`
    : html`<${DealsHome} status=${status} reload=${reload} tab=${tab} />`}</div>`;
}

function DealsTabs({ tab }) {
  const dd = useDealsData();
  const unread = dd.alerts.filter((a) => !a.read_at).length;
  return html`<div class="span-12 deal-tabs"><${Segmented} label="Deals sections" value=${tab} onChange=${(v) => setQuery({ tab: v === 'compare' ? null : v })} options=${[
    { value: 'compare', label: 'Compare', icon: 'search' },
    { value: 'savings', label: 'My savings', icon: 'savings' },
    { value: 'alerts', label: html`Alerts & coupons${unread ? html`<span class="seg-count" aria-label=${`${unread} new`}>${unread}</span>` : ''}`, icon: 'notifications' },
  ]} /></div>`;
}

const APP_HINTS = [['instamart', 'instamart'], ['swiggy', 'swiggy'], ['zomato', 'zomato'], ['blinkit', 'blinkit'], ['zepto', 'zepto'], ['bigbasket', 'bigbasket'],
  ['flipkart', 'flipkart'], ['amazon', 'amazon'], ['bookmyshow', 'bookmyshow'], ['district', 'district'], ['myntra', 'myntra'], ['ajio', 'ajio'], ['meesho', 'meesho'],
  ['uber', 'uber'], ['olacabs', 'ola'], ['rapido', 'rapido'], ['1mg', 'tata1mg'], ['pharmeasy', 'pharmeasy'], ['apollo', 'apollo247'], ['netmeds', 'netmeds'], ['magicpin', 'magicpin'], ['eatsure', 'eatsure']];
/** Screenshot file names often carry the app ("Screenshot_20261129-101500_Swiggy.jpg"): a hint for the reader. */
function platformFromName(name) {
  const n = String(name || '').toLowerCase();
  const hit = APP_HINTS.find(([k]) => n.includes(k));
  return hit ? hit[1] : null;
}

/** A screenshot/text shared from another app: from the Android app's bridge or the PWA share target. */
async function takeIncomingShare(kind) {
  try {
    if (isAndroidApp()) {
      const data = takeShared();
      if (data && (data.dataUrl || data.text)) return { ...data, platform: platformFromName(data.name || data.subject || data.text) };
      // A screenshot can still be getting ready (cold start); the app sends a "shared" event when it is.
      return null;
    }
    if ('caches' in window) {
      const cache = await caches.open('artha-share');
      const file = await cache.match('/share-target/file');
      const text = await cache.match('/share-target/text');
      await cache.delete('/share-target/file');
      await cache.delete('/share-target/text');
      if (file) {
        const blob = await file.blob();
        return { kind: 'image', dataUrl: await imageToDataUrl(new File([blob], 'shared', { type: blob.type || 'image/png' })) };
      }
      if (text) {
        const t = await text.json();
        const body = [t.title, t.text, t.url].filter(Boolean).join('\n');
        if (body) return { kind: 'text', text: body };
      }
    }
  } catch { /* nothing usable */ }
  if (kind) toast('Nothing to read — share a screenshot again', { icon: 'info' });
  return null;
}

// ------------------------------------------------------------------ home
function DealsHome({ status, reload, tab = 'compare' }) {
  if (tab === 'savings') {
    return html`<div class="grid">
      <${DealsTabs} tab=${tab} />
      <div class="span-8 col gap-16"><${SavingsCard} /><${CardAdvisorCard} /></div>
      <div class="span-4 col gap-16"><${MembershipCard} /><${CardsPanel} /></div>
    </div>`;
  }
  if (tab === 'alerts') {
    return html`<div class="grid">
      <${DealsTabs} tab=${tab} />
      <div class="span-8 col gap-16"><${AlertsCard} /><${UsualsCard} /></div>
      <div class="span-4 col gap-16"><${CouponsCard} /></div>
    </div>`;
  }
  return html`<${CompareHome} status=${status} reload=${reload} />`;
}

function CompareHome({ status, reload }) {
  const [cat, setCat] = useState('food');
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const c = categoryById(cat);
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) { setErr(`Type a ${c.noun} to compare`); return; }
    navigate(`/deals?c=${cat}&q=${encodeURIComponent(t)}`);
  };
  return html`<div class="grid">
    <${DealsTabs} tab="compare" />
    <section class="card span-12 deals-hero">
      <div class="dh-copy">
        <h2>Pay the lowest price, every time</h2>
        <p>Search once. Artha checks your apps, applies their coupons and your card offers, and sorts the final prices from low to high, including tips like “add ₹20 to unlock ₹50 off”.</p>
      </div>
      <form class="deals-search" noValidate onSubmit=${submit}>
        <select class="select ds-cat" aria-label="Category" value=${cat} onChange=${(e) => { setCat(e.currentTarget.value); setErr(''); }}>
          ${DEAL_CATEGORIES.map((x) => html`<option value=${x.id}>${x.name}</option>`)}
        </select>
        <div class="ds-input col gap-4">
          <input class="input" aria-label="What are you buying?" aria-invalid=${!!err} placeholder=${c.placeholder} value=${text} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }} />
          ${err && html`<span class="field-error" role="alert">${err}</span>`}
        </div>
        <${Button} type="submit" icon="search">Compare<//>
      </form>
    </section>
    <${DealsSummaryStrip} onTab=${(t) => setQuery({ tab: t })} />
    <div class="span-8 col gap-16">
      <div class="deal-cats">${DEAL_CATEGORIES.map((x) => html`<a class="deal-cat" href=${`#/deals?c=${x.id}`} style=${`--c:${x.color}`}>
        <span class="dc-icon"><${Icon} name=${x.icon} /></span>
        <span class="dc-text"><b>${x.name}</b><small>${x.platforms.map(appName).join(' · ')}</small></span>
        ${x.platforms.some((p) => liveConnected(status, p)) && html`<span class="badge pos dc-live">Live</span>`}
      </a>`)}</div>
      <${HowItWorks} />
    </div>
    <div class="span-4 col gap-16">
      <${CardsPanel} />
      <${ConnectPanel} status=${status} reload=${reload} />
      <${SharePanel} status=${status} />
    </div>
  </div>`;
}

function HowItWorks() {
  return html`<${Card} title="How the final price is worked out" sub="Same rules the apps use at checkout">
    <ul class="deal-how">
      <li><${Icon} name="local_offer" /><span><b>Best coupon per app</b>: one coupon per order on food and grocery apps; on Amazon or Flipkart, bank discounts add on top.</span></li>
      <li><${Icon} name="credit_card" /><span><b>Your cards</b>: card cashback (Swiggy HDFC, Millennia, Amazon Pay ICICI, SBI Cashback…) counts too — until its monthly limit is used up, which Artha tracks from your card payments. Add cards you don’t have to see what you’d save.</span></li>
      <li><${Icon} name="theaters" /><span><b>Movie offers</b>: “buy 1 get 1” and “50% off the 2nd ticket” are counted when you book 2 or more tickets.</span></li>
      <li><${Icon} name="lightbulb" /><span><b>Smart top-ups</b>: when a small add-on unlocks a bigger discount, you’ll see “add ₹20 → pay ₹10 less”. The limit is yours to set (₹50 to start).</span></li>
      <li><${Icon} name="history" /><span><b>Price memory</b>: Artha remembers what you’ve seen, so you know when something is “₹40 below your usual”.</span></li>
      <li><${Icon} name="verified" /><span><b>Honest numbers</b>: fees marked “est.” are typical amounts until the app or your screenshot shows the real bill. Always check at checkout.</span></li>
    </ul>
  <//>`;
}

// ------------------------------------------------------------------ category + results
function CategoryView({ category, query, view = 'item', status, reload }) {
  const s = useStore();
  const dd = useDealsData();
  const cat = categoryById(category);
  const [text, setText] = useState(query);
  const [err, setErr] = useState('');
  const [sort, setSort] = useState('price');
  const [res, setRes] = useState({ loading: false, quotes: [], offers: [], errors: {}, live: [], sample: false, query: '', at: 0 });
  const runRef = useRef(null);

  async function run(qText) {
    const token = {};
    runRef.current = token;
    setRes((r) => ({ ...r, loading: true, query: qText }));
    const r = await searchDeals(category, qText);
    if (runRef.current !== token) return;
    setRes({ ...r, loading: false, query: qText, at: Date.now() });
  }
  useEffect(() => {
    setText(query);
    if (query) run(query);
    else setRes({ loading: false, quotes: [], offers: [], errors: {}, live: [], sample: false, query: '', at: 0 });
  }, [query, category, s.mode, Object.keys(status.platforms || {}).filter((p) => liveConnected(status, p)).join()]);

  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) { setErr(`Type a ${cat.noun} to search`); return; }
    setErr('');
    if (t === query) run(t); else setQuery({ q: t });
  };
  const replaceQuote = (next) => setRes((r) => ({ ...r, quotes: r.quotes.map((x) => (x.id === next.id ? next : x)) }));

  const ids = new Set();
  const quotes = [...res.quotes, ...savedFor(category, res.query)].filter((x) => x && !ids.has(x.id) && ids.add(x.id));
  const ctx = pricingContext(res.offers);
  const ranked = rankQuotes(quotes, ctx);
  let rows = ranked;
  if (sort === 'fast') rows = [...rows].sort((a, b) => etaMinutes(a.quote.eta) - etaMinutes(b.quote.eta));
  if (sort === 'rating') rows = [...rows].sort((a, b) => (Number(b.quote.rating) || 0) - (Number(a.quote.rating) || 0));
  const shown = new Set(quotes.map((x) => x.platform));
  const others = cat.platforms.filter((p) => !shown.has(p));
  const errors = Object.entries(res.errors || {});
  const priced = ranked.filter((r) => r.pricing.available);
  const cheapest = priced[0];
  const savedCount = quotes.filter((x) => x.source === 'shared' || x.source === 'manual').length;

  // Price memory: compare with what you've seen before (not counting today).
  const t = today();
  const history = dd.prices.filter((x) => x.seen_on < t);
  const statsFor = (r) => {
    if (!r.pricing.available || !history.length) return null;
    const st = priceStats(history, itemKey(category, r.quote.title), { today: t });
    return st && st.count >= 3 && st.usual > 0 ? st : null;
  };
  const memoFor = (r) => {
    const st = statsFor(r);
    if (!st) return null;
    const delta = Math.round(r.pricing.final - st.usual);
    return Math.abs(delta) >= Math.max(10, st.usual * 0.04) ? { usual: st.usual, delta } : null;
  };
  // Below your usual → on any option; above your usual → only on the cheapest (prices are up today).
  const memoShown = (r) => { const m = memoFor(r); return m && (m.delta < 0 || r === cheapest) ? m : null; };
  // In Details: what the usual price is based on (the badge's tooltip doesn't show on phones).
  const usualFor = (r) => { const st = statsFor(r); return st ? { usual: st.usual, count: st.count, since: st.firstSeen } : null; };
  // Why the cheapest option is cheapest: the gap to the next one, split into item price, fees and offers.
  const runnerUp = priced[1] || null;
  const why = cheapest && runnerUp ? priceGap(cheapest.pricing, runnerUp.pricing) : null;
  const brief = (r) => (r ? { platform: r.quote.platform, store: r.quote.store || null, final: r.pricing.final } : null);
  const basketCtx = useMemo(() => ({ capFor: ctx.capFor, today: ctx.today }), [s.dataVersion, ctx.today]);
  useEffect(() => {
    if (!res.at || !res.query) return;
    const cloud = s.mode === 'cloud';
    const obs = priced.filter((r) => (cloud ? r.quote.source === 'live' || ((r.quote.source === 'shared' || r.quote.source === 'manual') && String(r.quote.capturedAt || '').slice(0, 10) === t) : true))
      .map((r) => ({ item_key: itemKey(category, r.quote.title), category, platform: r.quote.platform, store: r.quote.store || '', title: r.quote.title, price: r.pricing.items, final: r.pricing.final, source: r.quote.source }));
    if (obs.length) recordPrices(obs);
    rememberSearch(category, res.query, ranked);
  }, [res.at, savedCount]);

  // Card cashback caps already used up this cycle / month.
  const capNotes = [];
  const capSeen = new Set();
  for (const r of ranked) {
    for (const c of r.pricing.capped || []) {
      const base = String(c.offer.id || '').split(':').slice(0, 2).join(':');
      const k = `${c.card.id || c.card.name}|${base}`;
      if (capSeen.has(k)) continue;
      capSeen.add(k);
      const u = ctx.usage && ctx.usage[`${c.card.id}|${base}`];
      capNotes.push({ ...c, period: u && u.period && u.period.label ? u.period.label : null, cap: (u && u.cap) || c.offer.max || null });
    }
  }

  const subParts = [];
  if (res.sample) subParts.push('Sample prices in the demo. Sign in and connect your apps for real ones.');
  if (res.live.length) subParts.push(`Live from ${res.live.map(appName).join(', ')}`);
  if (savedCount) subParts.push(`${plural(savedCount, 'price')} you added`);
  const problem = s.mode === 'cloud' ? liveProblem(status) : '';
  const connectHint = s.mode === 'cloud' && LIVE_APPS.some((a) => !liveConnected(status, a.id) && canConnect(status, a.id) && cat.platforms.some((p) => platformById(p).live === a.id));

  return html`<div class="grid">
    <section class="card span-12 deals-bar">
      <div class="deal-chips" role="tablist" aria-label="Categories">
        <a class="deal-chip back" href="#/deals" aria-label="All categories"><${Icon} name="arrow_back" /></a>
        ${DEAL_CATEGORIES.map((x) => html`<a role="tab" aria-selected=${x.id === category} class=${cx('deal-chip', x.id === category && 'on')} style=${`--c:${x.color}`} href=${`#/deals?c=${x.id}`}><${Icon} name=${x.icon} />${x.name}</a>`)}
      </div>
      ${category === 'groceries' && html`<div class="mt-12"><${Segmented} label="Compare one item or a basket" value=${view} onChange=${(v) => setQuery({ view: v === 'basket' ? 'basket' : null })}
        options=${[{ value: 'item', label: 'One item', icon: 'search' }, { value: 'basket', label: 'Basket', icon: 'shopping_basket' }]} /></div>`}
      ${view !== 'basket' && html`<form class="deals-search mt-12" noValidate onSubmit=${submit}>
        <div class="ds-input col gap-4">
          <input class="input" aria-label=${`Search ${cat.name}`} aria-invalid=${!!err} placeholder=${cat.placeholder} value=${text} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }} />
          ${err && html`<span class="field-error" role="alert">${err}</span>`}
        </div>
        <${Button} type="submit" icon="search" loading=${res.loading}>Compare<//>
      </form>`}
      ${view !== 'basket' && !res.query && html`<div class="row wrap gap-6 mt-8"><span class="xs muted">Try:</span>${cat.examples.map((ex) => html`<button type="button" class="chip" onClick=${() => setQuery({ q: ex })}>${ex}</button>`)}</div>`}
    </section>

    <div class="span-8 col gap-16">
      ${view === 'basket' ? html`<${BasketView} status=${status} ctx=${basketCtx} />` : res.query ? html`<${Card} title=${res.loading && !rows.length ? `Checking apps for “${res.query}”…` : `${plural(rows.length, 'option')} for “${res.query}”`}
          sub=${subParts.join(' · ') || 'Lowest final price first'}
          action=${rows.length > 1 && html`<select class="select select-sm" aria-label="Sort" value=${sort} onChange=${(e) => setSort(e.currentTarget.value)}>
            <option value="price">Lowest final price</option><option value="fast">Fastest</option><option value="rating">Top rated</option></select>`}>
          ${cheapest && (why || cheapest.pricing.saved > 0) && html`<div class="deal-best-note"><${Icon} name="savings" /><span>Best deal: <b>${moneyExact(cheapest.pricing.final)}</b> on ${optionName(cheapest.quote)} — ${why ? gapText(why, runnerUp.quote) : `${moneyExact(cheapest.pricing.saved)} off the bill`}.</span></div>`}
          ${res.loading && !rows.length && html`<div class="deal-skeleton"><div></div><div></div><div></div></div>`}
          ${!res.loading && !rows.length && html`<${Empty} icon="travel_explore" title="No prices yet">
            ${s.mode !== 'cloud' ? 'Try another search.' : problem ? `${problem} Open the apps below and share a screenshot of the price, or type it in.`
              : connectHint ? 'Connect Swiggy or Zomato for live prices, or open the apps below and share a screenshot of the price.' : 'Open the apps below and share a screenshot of the price, or type it in.'}<//>`}
          <div class="deal-list">${rows.map((row, i) => html`<${DealRow} key=${row.quote.id} row=${row} first=${i === 0 && sort === 'price'} query=${res.query} category=${category} onReplace=${replaceQuote}
            memo=${memoShown(row)} usual=${usualFor(row)} nextBest=${brief(priced.find((x) => x !== row))} cheapest=${cheapest && cheapest !== row ? brief(cheapest) : null} />`)}</div>
          ${capNotes.map((c) => html`<div class="callout info mt-12 cap-note"><${Icon} name="credit_card" /><span>Your <b>${c.card.name}</b> cashback${c.cap ? ` (up to ${moneyExact(c.cap)})` : ''} is used up ${c.period ? `for ${c.period}` : 'for this period'}, so it isn’t counted here.</span></div>`)}
          ${errors.length > 0 && html`<div class="callout warn mt-12"><${Icon} name="info" /><span>${errors.map(([p, m]) => `${appName(p)}: ${m}`).join(' · ')}</span></div>`}
          ${problem && rows.length > 0 && html`<div class="callout warn mt-12"><${Icon} name="info" /><span>${problem} Only prices you added are shown.</span></div>`}
          ${connectHint && html`<p class="xs muted mt-12">
            <${Icon} name="bolt" size=${14} /> Live prices need a one-time connection: <a href="#/deals" onClick=${(e) => { e.preventDefault(); document.getElementById('deal-connect') && document.getElementById('deal-connect').scrollIntoView({ behavior: 'smooth' }); }}>connect your apps</a>.</p>`}
        <//>
        <${OtherApps} platforms=${others} query=${res.query} category=${category} status=${status} />`
      : html`<${Card}><${Empty} icon=${cat.icon} title=${`Compare ${cat.name.toLowerCase()}`}>${`Search a ${cat.noun} above. We’ll show the final price on ${cat.platforms.slice(0, 4).map(appName).join(', ')} with every coupon and card offer applied.`}<//><//>`}
    </div>

    <div class="span-4 col gap-16">
      <${PreferencesPanel} category=${category} />
      <${CardsPanel} />
      <${OffersPanel} category=${category} status=${status} />
      <${ConnectPanel} status=${status} reload=${reload} />
    </div>
  </div>`;
}

function sourceBadge(q) {
  if (q.source === 'demo') return html`<span class="badge">Sample</span>`;
  if (q.source === 'shared') return html`<span class="badge info" title=${q.capturedAt}>From your screenshot${q.capturedAt ? ` · ${timeAgo(q.capturedAt)}` : ''}</span>`;
  if (q.source === 'manual') return html`<span class="badge" title=${q.capturedAt}>Added by you${q.capturedAt ? ` · ${timeAgo(q.capturedAt)}` : ''}</span>`;
  if (q.source === 'live') return html`<span class="badge pos">Live</span>`;
  return null;
}
const BADGE_TEXT = { cheapest: ['Lowest price', 'pos'], fastest: ['Fastest', 'info'], 'top-rated': ['Top rated', 'gold'] };

function DealRow({ row, first, query, category, onReplace, memo = null, usual = null, nextBest = null, cheapest = null }) {
  const { quote: q, pricing: p, suggestions, badges } = row;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const plat = platformById(q.platform);
  const link = q.link ? { url: q.link, copy: false } : platformLink(q.platform, query);
  // Rating, delivery time and pack size never break inside (“★ 4.3”, “25–30 min”); names may wrap.
  const meta = [[plat.name], [q.store], [q.rating ? `★ ${q.rating}` : null, true], [q.eta, true], [q.unit, true]].filter(([t]) => t);

  async function onOpen(e) {
    // Remember what you picked; when the payment SMS arrives it's matched to count what Deals saved you.
    if (p.available) {
      addPick({ platform: q.platform, category: p.category || category, query, title: q.title, store: q.store || null, payNow: p.payNow, final: p.final, bill: p.bill, saved: p.saved,
        card: p.card ? p.card.name : null, nextBest, cheapest }).catch(() => {});
    }
    if (!link.copy) return;
    e.preventDefault();
    try { await navigator.clipboard.writeText(query); } catch { /* clipboard blocked */ }
    toast(`“${query}” copied — paste it in ${plat.name}`, { icon: 'content_copy' });
    window.open(link.url, '_blank', 'noopener');
  }
  async function exact(replaceCart = false) {
    setBusy(true);
    try {
      const next = await exactQuote(q, { replaceCart });
      if (next) { onReplace({ ...q, ...next, id: q.id }); toast(`Exact ${plat.name} bill loaded — it’s in your ${plat.name} cart now`, { tone: 'success', icon: 'receipt_long' }); }
    } catch (e) {
      if (e.data && e.data.needsConfirm) {
        const ok = await confirmDialog({ title: `Replace your ${plat.name} cart?`, body: `Your ${plat.name} cart already has items. To get the exact bill we add this item to a fresh cart.`, confirmLabel: 'Replace cart' });
        if (ok) { setBusy(false); return exact(true); }
      } else toast(e.message || 'Couldn’t get the exact price', { tone: 'error', icon: 'error' });
    }
    setBusy(false);
    return null;
  }

  return html`<article class=${cx('deal-row', first && p.available && 'best')}>
    <div class="dr-main">
      <${AppLogo} id=${q.platform} />
      <div class="grow min0">
        <div class="dr-title"><b>${q.title}</b>${badges.map((b) => html`<span class=${cx('badge', BADGE_TEXT[b][1])}>${BADGE_TEXT[b][0]}</span>`)}${sourceBadge(q)}
          ${memo && html`<span class=${cx('badge', memo.delta < 0 ? 'pos' : '', 'memo')} title=${`You usually pay about ${moneyExact(memo.usual)}`}>${moneyExact(Math.abs(memo.delta))} ${memo.delta < 0 ? 'below' : 'above'} your usual</span>`}</div>
        <div class="xs muted dr-meta">${meta.map(([t, keep], i) => html`${i ? ' · ' : ''}${keep ? html`<span class="nowrap">${t}</span>` : t}`)}</div>
        ${p.available && p.applied.length > 0 && html`<div class="dr-applied">${p.applied.map((a) => html`<span class="dr-offer" title=${a.offer.title}>
          <${Icon} name=${a.cashback ? 'savings' : a.offer.card ? 'credit_card' : 'local_offer'} size=${14} /><span class="t">${shortLabel(a.offer)}</span>
          <b>${a.instant ? `−${moneyExact(a.instant)}` : `${moneyExact(a.cashback)} back`}</b></span>`)}</div>`}
      </div>
      <div class="dr-price">
        ${p.available ? html`
          <b class="num">${moneyExact(p.final)}</b>
          <small>${p.cashback ? `pay ${moneyExact(p.payNow)} · ${moneyExact(p.cashback)} back` : p.saved > 0 ? `${moneyExact(p.saved)} off` : 'no offer'}</small>
          <small class="faint">${moneyExact(p.items)} + ${moneyExact(p.feesTotal)} fees${p.exact ? '' : ' est.'}</small>`
        : html`<span class="small muted">Price on the menu</span>`}
      </div>
    </div>
    ${suggestions.map((sg) => html`<div class="dr-tip"><${Icon} name="lightbulb" size=${16} /><span>
      Add ${sg.item ? html`<b>${sg.item.name}</b> (${moneyExact(sg.add)})` : html`<b>${moneyExact(sg.add)}</b> more`} to unlock <b>${sg.offer.code || sg.offer.title}</b>:
      pay <b>${moneyExact(sg.finalAfter)}</b> ${sg.extra < 0 ? `— ${moneyExact(-sg.extra)} less than now, and you get more` : sg.free ? '— the same as now, and you get more' : `— only ${moneyExact(sg.extra)} more for ${moneyExact(sg.add)} of extra ${p.category === 'food' ? 'food' : 'items'}`}.</span></div>`)}
    ${p.whatIf && html`<div class="dr-tip card"><${Icon} name="credit_card" size=${16} /><span>With <b>${p.whatIf.card.name}</b> you’d pay <b>${moneyExact(p.whatIf.final)}</b> (save ${moneyExact(p.whatIf.saving)} more).</span></div>`}
    <div class="dr-actions">
      ${link.url && html`<a class="btn btn-sm btn-secondary" href=${link.url} target="_blank" rel="noopener" onClick=${onOpen}><${Icon} name="open_in_new" />Open in ${appName(q.platform)}</a>`}
      ${q.source === 'live' && !p.exact && html`<${Button} size="sm" variant="ghost" icon="receipt_long" loading=${busy} onClick=${() => exact(false)}>Exact bill<//>`}
      <${Button} size="sm" variant="ghost" icon=${open ? 'expand_less' : 'expand_more'} onClick=${() => setOpen(!open)} aria-expanded=${open}>Details<//>
      ${p.available && html`<${IconButton} icon="notifications" size="sm" label="Alert me when the price drops" onClick=${() => openModal('deal-watch', { initial: { kind: 'price', category: p.category || category, query, target: Math.max(1, Math.floor(p.final * 0.9)), now: p.final } })} />`}
      <${IconButton} icon="bookmark_add" size="sm" label="Save as a usual order" onClick=${async () => {
        const u = await addUsual({ category: p.category || category, query, title: q.title, store: q.store || null, platform: q.platform, price: p.available ? p.final : null });
        if (u) toast('Saved to your usual orders — find them under Alerts & coupons', { tone: 'success', icon: 'bookmark_added' });
      }} />
      ${(q.source === 'shared' || q.source === 'manual') && html`<${IconButton} icon="delete" size="sm" label="Remove this price" onClick=${() => removeSavedQuote(q.id)} />`}
      ${plat.live === 'swiggy' && q.source === 'live' && html`<span class="xs faint dr-powered">Powered by Swiggy</span>`}
    </div>
    ${open && html`<${Breakdown} q=${q} p=${p} usual=${usual} />`}
  </article>`;
}

function Breakdown({ q, p, usual = null }) {
  if (!p.available) return html`<div class="dr-break xs muted">${appName(q.platform)} didn’t share a price for this item. Open the app to see the menu, or share a screenshot of the price.</div>`;
  const lines = [['Item total', p.items], ['Delivery', p.fees.delivery], ['Packaging', p.fees.packaging], ['Platform fee', p.fees.platform], ['Taxes & charges', p.fees.taxes], ['Other fees', p.fees.other]]
    .filter(([, v], i) => i === 0 || v > 0);
  const instant = p.applied.filter((a) => a.instant > 0);
  const back = p.applied.filter((a) => a.cashback > 0);
  return html`<div class="dr-break">
    <div class="kv">
      ${lines.map(([k, v]) => html`<div><span>${k}</span><b class="num">${moneyExact(v)}</b></div>`)}
      ${instant.map((a) => html`<div class="pos"><span>${offerLabel(a.offer)}</span><b class="num">−${moneyExact(a.instant)}</b></div>`)}
      <div class="total"><span>You pay</span><b class="num">${moneyExact(p.payNow)}</b></div>
      ${back.map((a) => html`<div class="pos"><span>${offerLabel(a.offer)} (credited later)</span><b class="num">−${moneyExact(a.cashback)}</b></div>`)}
      ${p.cashback > 0 && html`<div class="total"><span>Final cost</span><b class="num">${moneyExact(p.final)}</b></div>`}
    </div>
    ${p.card && html`<p class="xs mt-8">Pay with <b>${p.card.name}</b>${p.card.owned ? '' : ' (a card you’re comparing)'}.</p>`}
    ${usual && html`<p class="xs mt-8">You usually pay about <b>${moneyExact(usual.usual)}</b> for this (from ${plural(usual.count, 'price')} you’ve seen${usual.since ? ` since ${fmtDayMonth(usual.since)}` : ''}).</p>`}
    ${q.bill && Number(q.bill.total) > 0 && html`<p class="xs mt-8">${appName(q.platform)}’s own cart shows <b>${moneyExact(q.bill.total)}</b>${q.bill.couponApplied ? ` with ${q.bill.couponApplied} applied` : ''}, before card offers.</p>`}
    ${!p.exact && html`<p class="xs muted mt-8">Fees are typical for ${appName(q.platform)} (marked est.). They’re exact when the price comes from your cart or a cart screenshot.</p>`}
    ${p.locked.length > 0 && html`<div class="xs mt-8"><b>Just out of reach</b><ul class="dr-locked">${p.locked.slice(0, 4).map((l) => html`<li>${offerLabel(l.offer)}: add ${moneyExact(l.gap)} more</li>`)}</ul></div>`}
    ${p.applied.some((a) => a.offer.sourceUrl) && html`<p class="xs mt-8">Sources: ${p.applied.filter((a) => a.offer.sourceUrl).map((a, i) => html`${i ? ' · ' : ''}<a href=${a.offer.sourceUrl} target="_blank" rel="noopener">${a.offer.card ? a.offer.card.cardName || a.offer.card.bank : appName(q.platform)}</a>`)}</p>`}
    <p class="xs faint mt-8">Offers can change at checkout. Check the final amount in the app before paying.</p>
  </div>`;
}

function OtherApps({ platforms, query, category, status }) {
  if (!query) return null;
  return html`<${Card} title=${platforms.length ? 'Check the other apps' : 'Add another price'} sub="Open the same search in the app, then share a screenshot of the price or your cart. Artha reads it and adds it here with every offer applied.">
    ${platforms.length > 0 && html`<div class="other-apps">${platforms.map((id) => {
      const p = platformById(id);
      const link = platformLink(id, query);
      const needsLive = p.live && !liveConnected(status, p.live === 'swiggy' ? id : 'zomato') && canConnect(status, p.live);
      return html`<div class="other-app">
        <${AppLogo} id=${id} size=${30} />
        <span class="grow min0"><b class="small">${p.name}</b>${needsLive && html`<small class="xs faint">Live once connected</small>`}</span>
        ${link.url && html`<a class="btn btn-sm btn-ghost" href=${link.url} target="_blank" rel="noopener" onClick=${async (e) => {
          if (!link.copy) return;
          e.preventDefault();
          try { await navigator.clipboard.writeText(query); } catch { /* blocked */ }
          toast(`“${query}” copied — paste it in ${p.name}`, { icon: 'content_copy' });
          window.open(link.url, '_blank', 'noopener');
        }}><${Icon} name="open_in_new" />${link.copy ? 'Open' : 'Search'}</a>`}
      </div>`;
    })}</div>`}
    <div class="row wrap gap-8 mt-12">
      <${Button} variant="secondary" icon="add_photo_alternate" onClick=${() => openModal('deal-share', { category })}>Share a screenshot<//>
      <${Button} variant="ghost" icon="edit" onClick=${() => openModal('deal-price', { category, query })}>Type a price<//>
    </div>
  <//>`;
}

// ------------------------------------------------------------------ side panels
function PreferencesPanel({ category }) {
  const d = getDeals();
  const [cap, setCap] = useState(String(d.maxAddOn));
  const [err, setErr] = useState('');
  useEffect(() => { setCap(String(d.maxAddOn)); }, [d.maxAddOn]);
  const commit = async () => {
    const n = Number(cap);
    if (cap === '' || !Number.isFinite(n) || n < 0) { setErr('Enter an amount like 50'); return; }
    if (n > MAX_ADDON_LIMIT) { setErr(`Keep it at ₹${MAX_ADDON_LIMIT} or less`); return; }
    setErr('');
    if (Math.round(n) !== d.maxAddOn) { await setMaxAddOn(n); toast(`Top-up tips up to ${moneyExact(Math.round(n))}`, { icon: 'lightbulb' }); }
  };
  const members = MEMBERSHIPS.filter((m) => !category || m.platforms.some((p) => (categoryById(category) || { platforms: [] }).platforms.includes(p)));
  return html`<${Card} title="Your preferences" sub="Used for every comparison">
    <${Field} label="Top-up tips up to" htmlFor="deal-cap" error=${err} hint="Suggest adding items when it unlocks a bigger discount">
      <div class="row gap-8">
        <div class="input-group grow"><span class="prefix">₹</span><input id="deal-cap" class="input num" inputmode="numeric" aria-invalid=${!!err} value=${cap} onInput=${(e) => { setCap(e.currentTarget.value.replace(/[^\d]/g, '')); setErr(''); }} onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} /></div>
        ${[25, 50, 100].map((v) => html`<button type="button" class=${cx('chip', d.maxAddOn === v && 'sel')} onClick=${async () => { setCap(String(v)); setErr(''); await setMaxAddOn(v); }}>₹${v}</button>`)}
      </div>
    <//>
    <div class="col gap-10 mt-12 deal-toggles">
      ${members.map((m) => html`<${Toggle} id=${`mem-${m.id}`} checked=${!!d.memberships[m.id]} onChange=${(v) => setMembership(m.id, v)} label=${`I have ${m.name}`} />`)}
      <${Toggle} id="deal-newuser" checked=${d.newUser} onChange=${(v) => setNewUser(v)} label="I’m new to these apps (first-order coupons)" />
    </div>
  <//>`;
}

function CardsPanel() {
  const cards = allCards();
  const hidden = getDeals().hiddenCards.length;
  return html`<${Card} title="Your cards" sub="Offers for these cards are applied automatically" action=${html`<${Button} size="sm" variant="secondary" icon="add_card" onClick=${() => openModal('deal-card')}>Add<//>`}>
    ${cards.length === 0 && html`<p class="small muted">Add the credit cards you use. You can also add cards you don’t have, to see what you’d save with them.</p>`}
    <div class="col gap-8">${cards.map((c) => html`<div class="deal-card-row">
      <span class="dc-chip" aria-hidden="true"><${Icon} name="credit_card" size=${18} /></span>
      <div class="grow min0"><b class="small truncate">${c.name}</b><div class="xs muted truncate">${[c.bank, c.network, c.last4 ? `•• ${c.last4}` : null].filter(Boolean).join(' · ')}</div></div>
      ${c.accountId ? html`<span class="badge pos" title="From your accounts">Yours</span>`
        : html`<button type="button" class=${cx('badge', c.owned ? 'pos' : 'gold', 'as-btn')} title="Tap to switch" onClick=${() => setCardOwned(c, !c.owned)}>${c.owned ? 'Yours' : 'Comparing'}</button>`}
      <${IconButton} icon="close" size="sm" label=${`Remove ${c.name}`} onClick=${() => removeCard(c)} />
    </div>`)}</div>
    ${hidden > 0 && html`<button type="button" class="link-btn xs mt-8" onClick=${restoreHiddenCards}>Show ${plural(hidden, 'hidden card')} from your accounts</button>`}
  <//>`;
}

function OffersPanel({ category, status }) {
  const d = getDeals();
  const ai = aiOffers();
  const [busy, setBusy] = useState(false);
  const cat = categoryById(category);
  const custom = d.offers.filter((o) => o.platform === 'any' || cat.platforms.includes(o.platform));
  const rewards = CARD_REWARDS.filter((r) => r.platforms.includes('any') || r.platforms.some((p) => cat.platforms.includes(p))).length;
  const aiHere = ai.offers.filter((o) => o.platform === 'any' || cat.platforms.includes(o.platform)).length;
  const couponsHere = couponOffers().filter((o) => o.platform === 'any' || cat.platforms.includes(o.platform)).length;
  const canRefresh = status && status.grounding;
  async function refresh() {
    setBusy(true);
    try { const r = await refreshOffers(cat.platforms); toast(`${plural(r.offers.length, 'offer')} found on public offer pages`, { tone: 'success', icon: 'local_offer' }); }
    catch (e) { toast(e.message || 'Couldn’t refresh offers', { tone: 'error', icon: 'error' }); }
    setBusy(false);
  }
  return html`<${Card} title="Offers" sub=${`${plural(rewards, 'card reward')} · ${plural(custom.length, 'offer')} you added${couponsHere ? ` · ${plural(couponsHere, 'coupon')}` : ''}${aiHere ? ` · ${aiHere} from offer pages` : ''}`}>
    ${custom.length > 0 && html`<div class="col gap-6">${custom.slice(0, 6).map((o) => html`<div class="row gap-8 deal-offer-row">
      <${AppLogo} id=${o.platform === 'any' ? null : o.platform} size=${22} /><span class="grow xs">${offerLabel(o)}</span>
      <${IconButton} icon="close" size="sm" label="Remove offer" onClick=${() => removeCustomOffer(o.id)} />
    </div>`)}</div>`}
    <div class="row wrap gap-8 mt-8">
      <${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('deal-offer', { category })}>Add an offer you saw<//>
      ${canRefresh && html`<${Button} size="sm" variant="ghost" icon="sync" loading=${busy} onClick=${refresh}>Refresh card offers<//>`}
    </div>
    <p class="xs faint mt-8">${canRefresh ? `Card offers are refreshed from banks’ public pages${ai.at ? ` (last ${timeAgo(ai.at)})` : ''}, with sources.` : 'Card rewards come from the banks’ published terms (checked Nov 2026).'}</p>
    ${ai.offers.length > 0 && ai.suggestions && html`<iframe class="search-suggestions" title="Google Search suggestions" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc=${ai.suggestions}></iframe>`}
  <//>`;
}

function ConnectPanel({ status, reload }) {
  const s = useStore();
  const [busy, setBusy] = useState('');
  const cloud = s.mode === 'cloud';
  async function connect(id) {
    setBusy(id);
    try { await startDealConnect(id); } catch (e) { toast(e.message || 'Couldn’t start the connection', { tone: 'error', icon: 'error', duration: 7000 }); setBusy(''); }
  }
  async function disconnect(id) {
    const ok = await confirmDialog({ title: `Disconnect ${platformById(id).name}?`, body: 'Live prices from this app stop. You can connect again anytime.', confirmLabel: 'Disconnect' });
    if (!ok) return;
    try { await disconnectDeal(id); reload(true); } catch (e) { toast(e.message, { tone: 'error' }); }
  }
  return html`<${Card} id="deal-connect" title="Live prices" sub="Official connections only — nothing is scraped">
    <div class="col gap-12">${LIVE_APPS.map((a) => {
      const st = (status.platforms || {})[a.id] || {};
      const connected = !!st.connected;
      const enabled = st.enabled !== false;
      return html`<div class="deal-live-row">
        <${AppLogo} id=${a.id} size=${32} />
        <div class="grow min0">
          <b class="small">${a.name}</b> ${connected && html`<span class="badge pos">Connected</span>`}
          <div class="xs muted">${a.covers}</div>
          ${!connected && html`<div class="xs faint">${!cloud ? 'Sign in to connect.' : status.unavailable || st.reason === 'not-configured' ? 'Live deals aren’t set up on this site yet.' : !enabled ? `${a.name} hasn’t approved this site yet. Until then, share screenshots from the app.` : a.note}</div>`}
        </div>
        ${connected ? html`<${Button} size="sm" variant="ghost" onClick=${() => disconnect(a.id)}>Disconnect<//>`
          : html`<${Button} size="sm" variant="secondary" icon="link" loading=${busy === a.id} disabled=${!cloud || status.unavailable || st.reason === 'not-configured' || !enabled} onClick=${() => connect(a.id)}>Connect<//>`}
      </div>`;
    })}</div>
  <//>`;
}

function SharePanel({ status }) {
  const android = isAndroidApp();
  return html`<${Card} title="Any other app" sub="Amazon Now, Flipkart Minutes, Blinkit, Zepto, BookMyShow and more">
    <ol class="deal-steps xs">
      <li>Open the app and find the item (or open your cart).</li>
      <li>${android ? html`Take a screenshot and tap <b>Share → Artha</b>.` : html`Take a screenshot and upload it here${'share' in navigator ? ', or share it to Artha' : ''}.`}</li>
      <li>Artha reads the price, fees and offers and adds it to your comparison.</li>
    </ol>
    <${Button} variant="secondary" icon="add_photo_alternate" block onClick=${() => openModal('deal-share', {})}>Upload a screenshot<//>
    ${status && !status.ai && html`<p class="xs faint mt-8">${status.demo ? 'Reading screenshots works once you sign in.' : `${readProblem(status, true)} You can still type prices in.`}</p>`}
  <//>`;
}

// ------------------------------------------------------------------ modals
export function DealCardModal() {
  const [bank, setBank] = useState('');
  const [name, setName] = useState('');
  const [network, setNetwork] = useState('');
  const [owned, setOwned] = useState(true);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  async function save(e) {
    if (e) e.preventDefault();
    const next = {};
    if (!bank) next.bank = 'Pick the bank';
    if (!name.trim()) next.name = 'Type the card’s name, e.g. Millennia';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    await addCard({ bank, name: name.trim(), network: network || null, owned });
    setBusy(false);
    closeModal();
  }
  return html`<${Modal} title="Add a card" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save}>Add card<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <div><span class="xs muted">Popular</span><div class="row wrap gap-6 mt-4">${POPULAR_CARDS.map((c) => html`<button type="button" class=${cx('chip', bank === c.bank && name === c.name && 'sel')} onClick=${() => { setBank(c.bank); setName(c.name); setErrors({}); }}>${c.name}</button>`)}</div></div>
      <div class="form-grid">
        <${Field} label="Bank" htmlFor="dc-bank" error=${errors.bank}>
          <select id="dc-bank" class="select" aria-invalid=${!!errors.bank} value=${bank} onChange=${(e) => { setBank(e.currentTarget.value); setErrors((x) => ({ ...x, bank: '' })); }}>
            <option value="">Choose…</option>${BANKS.map((b) => html`<option value=${b}>${b}</option>`)}
          </select>
        <//>
        <${Field} label="Card name" htmlFor="dc-name" error=${errors.name}>
          <input id="dc-name" class="input" aria-invalid=${!!errors.name} placeholder="e.g. Millennia" value=${name} onInput=${(e) => { setName(e.currentTarget.value); setErrors((x) => ({ ...x, name: '' })); }} />
        <//>
      </div>
      <${Field} label="Network (optional)" htmlFor="dc-net">
        <select id="dc-net" class="select" value=${network} onChange=${(e) => setNetwork(e.currentTarget.value)}><option value="">Not sure</option>${NETWORKS.map((n) => html`<option value=${n}>${n}</option>`)}</select>
      <//>
      <${Toggle} id="dc-owned" checked=${owned} onChange=${setOwned} label=${owned ? 'I have this card' : 'Just comparing — I don’t have it'} />
      <p class="xs muted">We never ask for card numbers. Credit cards in your accounts are included automatically.</p>
    </form>
  <//>`;
}

export function DealOfferModal({ category }) {
  const cat = categoryById(category) || DEAL_CATEGORIES[0];
  const [platform, setPlatform] = useState(cat.platforms[0]);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const parsed = text.trim() ? normalizeOffer({ title: text.trim(), platform }) : null;
  async function save(e) {
    if (e) e.preventDefault();
    if (!text.trim()) { setErr('Type the offer as the app shows it'); return; }
    const o = await addCustomOffer({ platform, text });
    if (!o) { setErr('Couldn’t read a price offer from that. Try e.g. “Flat ₹100 off above ₹399”.'); return; }
    toast('Offer saved — it’s used in your comparisons', { tone: 'success', icon: 'local_offer' });
    closeModal();
  }
  return html`<${Modal} title="Add an offer you saw" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" onClick=${save}>Save offer<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <${Field} label="App" htmlFor="do-app"><select id="do-app" class="select" value=${platform} onChange=${(e) => setPlatform(e.currentTarget.value)}>${cat.platforms.map((p) => html`<option value=${p}>${platformById(p).name}</option>`)}</select><//>
      <${Field} label="Offer" htmlFor="do-text" error=${err} hint="Copy it as written, e.g. “60% off up to ₹120 on orders above ₹159” or “10% off up to ₹100 on HDFC Bank credit cards”">
        <textarea id="do-text" class="textarea" rows="3" aria-invalid=${!!err} value=${text} onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}></textarea>
      <//>
      ${parsed && html`<div class="callout info"><${Icon} name="check_circle" /><span>Understood: <b>${describeOffer(parsed)}</b></span></div>`}
    </form>
  <//>`;
}

export function DealPriceModal({ category, query, initial, basket = false }) {
  const cat = categoryById((initial && initial.category) || category) || DEAL_CATEGORIES[0];
  const init = initial || {};
  // Prefill what was read, keeping ₹0 fees (a free delivery is exact, not unknown); handling / small-cart fees ('other')
  // have no box of their own, so they go into “Taxes & charges” instead of being dropped.
  const fee = (k) => (init.fees && init.fees[k] != null && init.fees[k] !== '' && Number.isFinite(Number(init.fees[k])) ? String(Number(init.fees[k])) : '');
  const charges = init.fees && (fee('taxes') || fee('other')) ? String(Math.round(((Number(init.fees.taxes) || 0) + (Number(init.fees.other) || 0)) * 100) / 100) : '';
  const [f, setF] = useState({
    platform: init.platform && platformById(init.platform).category === cat.id ? init.platform : cat.platforms.find((p) => !platformById(p).live) || cat.platforms[0],
    title: init.title || (query ? query.replace(/\b\w/g, (m) => m.toUpperCase()) : ''), store: init.store || '', price: init.price != null ? String(init.price) : '',
    delivery: fee('delivery'), packaging: fee('packaging'), platformFee: fee('platform'), taxes: charges, offersText: (init.offers || []).map((o) => o.title).join('\n'),
  });
  const [errors, setErrors] = useState({});
  const set = (k) => (e) => { const v = e.currentTarget.value; setF((x) => ({ ...x, [k]: v })); setErrors((x) => ({ ...x, [k]: '' })); };
  async function save(e) {
    if (e) e.preventDefault();
    const next = {};
    if (!f.title.trim()) next.title = 'What did you look at?';
    if (!(Number(f.price) > 0)) next.price = 'Enter the price, e.g. 249';
    for (const k of ['delivery', 'packaging', 'platformFee', 'taxes']) if (f[k] !== '' && !(Number(f[k]) >= 0)) next[k] = 'Numbers only';
    setErrors(next);
    if (Object.keys(next).length) return;
    const q = manualQuote({ ...f, category: cat.id });
    if (init.source === 'shared') { q.source = 'shared'; q.feesExact = !!init.feesExact; }
    await saveQuote(q);
    toast(`${platformById(q.platform).name} price added to your comparison`, { tone: 'success', icon: 'check' });
    closeModal();
    if (!(basket && fillsBasket([q]))) navigate(`/deals?c=${cat.id}&q=${encodeURIComponent(query || q.title)}`);
  }
  const money = (k, label) => html`<${Field} label=${label} htmlFor=${`dp-${k}`} error=${errors[k]}><div class="input-group"><span class="prefix">₹</span><input id=${`dp-${k}`} class="input num" inputmode="decimal" aria-invalid=${!!errors[k]} value=${f[k]} onInput=${set(k)} placeholder="0" /></div><//>`;
  return html`<${Modal} title=${init.source === 'shared' ? 'Check what we read' : 'Type a price'} size="wide" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" onClick=${save}>Add to comparison<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <div class="form-grid">
        <${Field} label="App" htmlFor="dp-app"><select id="dp-app" class="select" value=${f.platform} onChange=${set('platform')}>${cat.platforms.map((p) => html`<option value=${p}>${platformById(p).name}</option>`)}</select><//>
        <${Field} label=${cat.id === 'food' ? 'Restaurant (optional)' : 'Store / seller (optional)'} htmlFor="dp-store"><input id="dp-store" class="input" value=${f.store} onInput=${set('store')} /><//>
      </div>
      <div class="form-grid">
        <${Field} label="Item" htmlFor="dp-title" error=${errors.title}><input id="dp-title" class="input" aria-invalid=${!!errors.title} value=${f.title} onInput=${set('title')} /><//>
        ${money('price', 'Item price')}
      </div>
      <div class="form-grid four">${money('delivery', 'Delivery')}${money('packaging', 'Packaging')}${money('platformFee', 'Platform fee')}${money('taxes', 'Taxes & charges')}</div>
      <p class="xs muted">Leave fees empty if you don’t know them. We’ll use typical amounts and mark them “est.”.</p>
      <${Field} label="Offers shown in the app (one per line)" htmlFor="dp-offers" hint="e.g. Flat ₹75 off above ₹299">
        <textarea id="dp-offers" class="textarea" rows="3" value=${f.offersText} onInput=${set('offersText')}></textarea>
      <//>
    </form>
  <//>`;
}

export function DealShareModal({ payload: initialPayload, category, basket = false }) {
  const s = useStore();
  const [payload, setPayload] = useState(initialPayload || null);
  const [state, setState] = useState({ busy: false, err: '', result: null });
  const fileRef = useRef(null);
  const status = cachedDealsStatus() || {};
  const canRead = s.mode === 'cloud' && status.ai !== false;

  useEffect(() => {
    const onPaste = (e) => {
      const item = [...(e.clipboardData ? e.clipboardData.items : [])].find((i) => /^image\//.test(i.type));
      if (item) pick(item.getAsFile());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);
  useEffect(() => { if (initialPayload && canRead) read(initialPayload); }, []);

  async function pick(file) {
    try { const dataUrl = await imageToDataUrl(file); const p = { kind: 'image', dataUrl }; setPayload(p); if (canRead) read(p); }
    catch (e) { setState({ busy: false, err: e.message, result: null }); }
  }
  async function read(p) {
    setState({ busy: true, err: '', result: null });
    try {
      const r = await readShare({ image: p.kind === 'image' ? p.dataUrl : null, text: p.kind === 'text' ? p.text : null, category, platform: p.platform || null });
      if (!r.quotes.length) setState({ busy: false, err: 'We couldn’t find a price in that. Try a screenshot that shows the item and its price, or your cart.', result: null });
      else setState({ busy: false, err: '', result: r });
    } catch (e) { setState({ busy: false, err: e.message || 'Couldn’t read that', result: null }); }
  }
  async function addAll() {
    // A price is shown under its category, so one the reader couldn't place goes where you shared it from (or the app's).
    const quotes = state.result.quotes.map((q) => ({ ...q, category: q.category || category || platformById(q.platform).category || 'food' }));
    const { offers } = state.result;
    for (const q of quotes) await saveQuote({ ...q, source: 'shared', offers: [...(q.offers || []), ...offers.filter((o) => o.platform === q.platform)] });
    toast(`${plural(quotes.length, 'price')} added to your comparison`, { tone: 'success', icon: 'check' });
    closeModal();
    const first = quotes[0];
    if (first && !(basket && fillsBasket(quotes))) navigate(`/deals?c=${first.category}&q=${encodeURIComponent(first.title)}`);
  }
  const result = state.result;
  return html`<${Modal} title="Read a screenshot" size="wide" onClose=${closeModal}
    footer=${result ? html`<${Button} variant="ghost" onClick=${() => { closeModal(); openModal('deal-price', { category: result.quotes[0].category || category, initial: { ...result.quotes[0], source: 'shared' }, basket }); }}>Edit first<//><${Button} icon="check" onClick=${addAll}>Add to comparison<//>`
      : html`<${Button} variant="ghost" onClick=${() => { closeModal(); openModal('deal-price', { category, basket }); }}>Type it instead<//>`}>
    <div class="col gap-12">
      ${!payload && html`<div class="drop" role="button" tabindex="0" onClick=${() => fileRef.current && fileRef.current.click()}
          onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current && fileRef.current.click(); } }}
          onDragOver=${(e) => e.preventDefault()} onDrop=${(e) => { e.preventDefault(); pick(e.dataTransfer.files[0]); }}>
        <${Icon} name="add_photo_alternate" />
        <p class="mt-8"><b>Drop a screenshot here or tap to choose</b></p>
        <p class="muted small mt-4">A product page, menu or cart from any app. You can also paste it (Ctrl+V).</p>
        <input ref=${fileRef} type="file" class="hidden" accept="image/*" onChange=${(e) => { pick(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
      </div>`}
      ${!payload && !canRead && html`<div class="callout info"><${Icon} name="info" /><span>${readProblem(status, s.mode === 'cloud')} Type the price instead — it takes a few seconds.</span></div>`}
      ${payload && html`<div class="share-preview">
        ${payload.kind === 'image' ? html`<img src=${payload.dataUrl} alt="Your screenshot" />` : html`<pre class="xs">${String(payload.text || '').slice(0, 600)}</pre>`}
        <div class="grow col gap-8">
          ${state.busy && html`<div class="row gap-8 small"><span class="spinner"></span>Reading prices and offers…</div>`}
          ${!canRead && html`<div class="callout info"><${Icon} name="info" /><span>${readProblem(status, s.mode === 'cloud')} Type the price instead — it takes a few seconds.</span></div>`}
          ${state.err && html`<span class="field-error" role="alert">${state.err}</span>`}
          ${result && result.quotes.map((q) => html`<div class="share-result">
            <${AppLogo} id=${q.platform} size=${28} />
            <div class="grow min0"><b class="small">${q.title}</b><div class="xs muted">${[platformById(q.platform).name, q.store].filter(Boolean).join(' · ')}</div>
              ${(q.offers || []).length > 0 && html`<div class="xs pos">${q.offers.map((o) => o.title).join(' · ')}</div>`}</div>
            <div class="dr-price"><b class="num">${q.price != null ? moneyExact(q.price) : '—'}</b>${q.fees && html`<small class="faint">+ ${moneyExact(Object.values(q.fees).reduce((a, v) => a + (Number(v) || 0), 0))} fees</small>`}</div>
          </div>`)}
          ${result && result.offers.length > 0 && html`<p class="xs muted">Offers spotted: ${result.offers.map((o) => o.title).join(' · ')}</p>`}
          ${payload && !state.busy && html`<button type="button" class="link-btn xs" onClick=${() => { setPayload(null); setState({ busy: false, err: '', result: null }); }}>Use a different screenshot</button>`}
        </div>
      </div>`}
      <p class="xs faint">Only the screenshot you share is sent, to your own Artha, to read the prices. It isn’t stored.</p>
    </div>
  <//>`;
}
