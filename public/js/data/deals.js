// Deals data: your cards, extra offers and saved prices (kept in profile.settings.deals), plus calls to /api/deals
// for official app connections (Swiggy, Zomato), reading shared screenshots and refreshing public card offers.
// v2 adds price/offer alerts, coupons, price memory, picks ("Deals saved you ₹X") and usual orders.
import { useEffect, useReducer } from '../lib/ui.js';
import { getState, updateSettings, toast, tradingSource, today } from './store.js';
import { randomToken } from '../lib/util.js';
import { addDays, addMonths } from '../lib/dates.js';
import { setOfferSms as androidSetOfferSms } from '../lib/android.js';
import { demoQuotes, demoPriceHistory } from '../core/deal-demo.js';
import { catalogOffers, categoryById, platformById, CARD_REWARDS } from '../core/deal-catalog.js';
import { mergeCards, normalizeOffer, matchesQuery, parseValidUntil, rankQuotes, appliedSummary, DEFAULT_MAX_ADDON, MAX_ADDON_LIMIT } from '../core/deals.js';
import { rewardUsage, capFor as capLeftFor, itemKey, matchPicks, savingsSummary, cardAdvice, membershipValue } from '../core/deal-insights.js';

const SAVED_MAX = 80;
const SAVED_DAYS = 30;
const PICKS_MAX = 60;
const USUALS_MAX = 20;
const OAUTH_KEY = 'artha.deals.oauth';
const OFFERS_KEY = 'artha.deals.offers';
const USUALS_LAST_KEY = 'artha.deals.usualsLast';

function raw() {
  const s = getState();
  return (s.profile && s.profile.settings && s.profile.settings.deals) || {};
}

/** Your Deals settings with defaults. */
export function getDeals() {
  const d = raw();
  return {
    cards: Array.isArray(d.cards) ? d.cards : [],
    hiddenCards: Array.isArray(d.hiddenCards) ? d.hiddenCards : [],
    offers: Array.isArray(d.offers) ? d.offers : [],
    saved: Array.isArray(d.saved) ? d.saved : [],
    maxAddOn: Number.isFinite(Number(d.maxAddOn)) ? Number(d.maxAddOn) : DEFAULT_MAX_ADDON,
    memberships: d.memberships && typeof d.memberships === 'object' ? d.memberships : {},
    newUser: !!d.newUser,
    picks: Array.isArray(d.picks) ? d.picks : [],
    usuals: Array.isArray(d.usuals) ? d.usuals : [],
    membershipPrices: d.membershipPrices && typeof d.membershipPrices === 'object' ? d.membershipPrices : {},
    offerSms: !!d.offerSms,
  };
}

async function save(patch) {
  await updateSettings({ deals: { ...raw(), ...patch } });
}

/** Cards to compare: ones you added + credit cards from your accounts (minus any you hid). */
export function allCards() {
  const d = getDeals();
  return mergeCards(d.cards, getState().accounts || []).filter((c) => !d.hiddenCards.includes(c.id));
}

export async function addCard({ bank, name, network, owned = true }) {
  const card = { id: `card:${randomToken(6)}`, bank: String(bank || '').trim(), name: String(name || '').trim(), network: network || null, type: 'credit', owned: !!owned };
  await save({ cards: [...getDeals().cards, card] });
  toast(owned ? `${card.name} added to your cards` : `${card.name} added to compare`, { tone: 'success', icon: 'credit_card' });
  return card;
}

export async function removeCard(card) {
  const d = getDeals();
  if (card.accountId) await save({ hiddenCards: [...new Set([...d.hiddenCards, card.id])] });
  else await save({ cards: d.cards.filter((c) => c.id !== card.id) });
}

export async function setCardOwned(card, owned) {
  const d = getDeals();
  await save({ cards: d.cards.map((c) => (c.id === card.id ? { ...c, owned: !!owned } : c)) });
}

export async function restoreHiddenCards() {
  await save({ hiddenCards: [] });
}

export async function setMaxAddOn(value) {
  const n = Math.round(Number(value));
  await save({ maxAddOn: Number.isFinite(n) ? Math.min(MAX_ADDON_LIMIT, Math.max(0, n)) : DEFAULT_MAX_ADDON });
}

export async function setMembership(id, on) {
  await save({ memberships: { ...getDeals().memberships, [id]: !!on } });
}

export async function setNewUser(on) {
  await save({ newUser: !!on });
}

/** Save an offer you saw in an app (text like "Flat ₹100 off above ₹399"). Returns the offer, or null if unreadable. */
export async function addCustomOffer({ platform, text }) {
  const offer = normalizeOffer({ id: `user:${platform}:${randomToken(4)}`, platform, title: String(text || '').trim(), source: 'user' });
  if (!offer) return null;
  await save({ offers: [offer, ...getDeals().offers].slice(0, 60) });
  return offer;
}

export async function removeCustomOffer(id) {
  await save({ offers: getDeals().offers.filter((o) => o.id !== id) });
}

/** Keep a price you shared or typed so it shows up in later comparisons (30 days, newest first). */
export async function saveQuote(quote) {
  const cutoff = Date.now() - SAVED_DAYS * 86400000;
  const keep = getDeals().saved.filter((q) => q.id !== quote.id && Date.parse(q.capturedAt || 0) > cutoff);
  await save({ saved: [{ ...quote, capturedAt: quote.capturedAt || new Date().toISOString() }, ...keep].slice(0, SAVED_MAX) });
}

export async function removeSavedQuote(id) {
  await save({ saved: getDeals().saved.filter((q) => q.id !== id) });
}

// ------------------------------------------------------------------ server calls
const isCloud = () => getState().mode === 'cloud';

async function accessToken() {
  if (!isCloud()) return null;
  try {
    const { sb } = tradingSource();
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data.session ? data.session.access_token : null;
  } catch { return null; }
}

/** POST /api/deals. Throws an Error with a friendly message (and `.status`, `.data`). */
export async function dealsApi(body) {
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('Sign in to use live prices'), { status: 401 });
  let r;
  try {
    r = await fetch('api/deals', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('You seem to be offline'), { status: 0 });
  }
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) {
    const msg = (data && data.error) || ([404, 405, 501].includes(r.status) ? 'Live deals aren’t available on this site yet' : `Something went wrong (${r.status})`);
    throw Object.assign(new Error(msg), { status: r.status, data });
  }
  return data || {};
}

let statusCache = { at: 0, value: null };
/** Which official connections exist / are connected, and whether AI reading is on. Cached for a minute. */
export async function dealsStatus({ force = false } = {}) {
  if (!isCloud()) return { demo: true, ai: false, grounding: false, platforms: {} };
  if (!force && statusCache.value && Date.now() - statusCache.at < 60000) return statusCache.value;
  try {
    const value = await dealsApi({ action: 'status' });
    statusCache = { at: Date.now(), value: { ai: !!value.ai, grounding: !!value.grounding, platforms: value.platforms || {} } };
  } catch (e) {
    statusCache = { at: Date.now(), value: { ai: false, grounding: false, platforms: {}, error: e.message, unavailable: [404, 405, 501].includes(e.status) } };
  }
  return statusCache.value;
}
export const cachedDealsStatus = () => statusCache.value;

/** Offers refreshed from public sources (shared cache), stored locally between visits. */
export function aiOffers() {
  try {
    const c = JSON.parse(localStorage.getItem(OFFERS_KEY) || 'null');
    if (c && Array.isArray(c.offers) && Date.now() - c.at < 7 * 86400000) return c;
  } catch { /* ignore */ }
  return { offers: [], at: 0 };
}

export async function refreshOffers(platforms) {
  const data = await dealsApi({ action: 'offers', platforms, cards: allCards().map(({ bank, name, network, type }) => ({ bank, name, network, type })) });
  const entry = {
    offers: (data.offers || []).map((o) => ({ ...o, source: 'ai' })), at: Date.now(), refreshedAt: data.refreshedAt || null,
    // Gemini's grounding terms: the Google Search suggestions must be shown alongside grounded results.
    suggestions: data.searchSuggestions && typeof data.searchSuggestions.html === 'string' ? data.searchSuggestions.html : null,
    warning: data.warning || null,
  };
  try { localStorage.setItem(OFFERS_KEY, JSON.stringify(entry)); } catch { /* full */ }
  return entry;
}

/** Every offer we know about: card rewards, offers you added, your coupons and offers refreshed from public sources. */
export function knownOffers() {
  return [...catalogOffers(), ...getDeals().offers, ...couponOffers(), ...aiOffers().offers];
}

let usageCache = { key: '', value: {} };
/** Card cashback already earned this cycle / month / quarter (from your card transactions), per card reward. */
export function cardUsage() {
  const s = getState();
  const t = today();
  const key = `${s.dataVersion}|${t}`;
  if (usageCache.key !== key) {
    let value = {};
    try { value = rewardUsage({ cards: allCards(), accounts: s.accounts || [], transactions: s.transactions || [], rewards: CARD_REWARDS, today: t, memberships: getDeals().memberships, categories: s.categories || null }) || {}; } catch (e) { console.warn('[deals] reward usage', e); }
    usageCache = { key, value };
  }
  return usageCache.value;
}

let spendCache = { key: '', map: new Map() };
/** What you spent on a card in the last `months` months (from its account's payments); null when the card has no account. */
export function cardSpend(card, months = 3) {
  if (!card || card.accountId == null) return null;
  const s = getState();
  const t = today();
  const key = `${s.dataVersion}|${t}`;
  if (spendCache.key !== key) spendCache = { key, map: new Map() };
  const k = `${card.accountId}|${months}`;
  if (!spendCache.map.has(k)) {
    const since = addMonths(t, -months);
    let total = 0;
    for (const tx of s.transactions || []) if (tx.account_id === card.accountId && tx.type === 'expense' && tx.date > since && tx.date <= t) total += Number(tx.amount) || 0;
    spendCache.map.set(k, Math.round(total));
  }
  return spendCache.map.get(k);
}

/** Everything the price engine needs: offers, your cards, memberships, top-up limit, card caps and card spend. */
export function pricingContext(extraOffers = []) {
  const d = getDeals();
  const usage = cardUsage();
  return {
    offers: [...knownOffers(), ...(extraOffers || [])], cards: allCards(), memberships: d.memberships, newUser: d.newUser, maxAddOn: d.maxAddOn,
    today: today(), usage, capFor: (offer, card) => capLeftFor(usage, offer, card), spendFor: cardSpend,
  };
}

/**
 * Search one category. Live results come from connected official apps; the demo uses sample prices. Prices you
 * shared or typed for the same search are always included.
 */
export async function searchDeals(category, query) {
  const out = { quotes: [], offers: [], errors: {}, live: [], sample: false };
  const cat = categoryById(category);
  if (!cat || !String(query || '').trim()) return out;
  if (!isCloud()) {
    out.quotes.push(...demoQuotes(category, query));
    out.sample = true;
  } else {
    const st = await dealsStatus();
    const live = cat.platforms.filter((p) => { const l = platformById(p).live; return l && st.platforms && st.platforms[p] && st.platforms[p].connected; });
    if (live.length) {
      try {
        const data = await dealsApi({ action: 'search', category, query: String(query).trim(), platforms: live });
        out.quotes.push(...(data.quotes || []));
        out.offers.push(...(data.offers || []));
        Object.assign(out.errors, data.errors || {});
        out.live = live.filter((p) => !(data.errors || {})[p]);
      } catch (e) {
        for (const p of live) out.errors[p] = e.message;
      }
    }
  }
  const saved = getDeals().saved.filter((q) => q.category === category && matchesQuery(q, query));
  out.quotes.push(...saved);
  return out;
}

/** Exact bill for a live result (builds a real cart). Throws with `.data.needsConfirm` when your cart isn't empty. */
export async function exactQuote(quote, { replaceCart = false } = {}) {
  const data = await dealsApi({ action: 'quote', platform: quote.platform, quote, replaceCart });
  return data.quote || null;
}

// ------------------------------------------------------------------ official connections (OAuth 2.1 + PKCE)
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function startDealConnect(platform) {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = b64url(verifierBytes);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = `deal-${platform}.${randomToken(12)}`;
  const redirectUri = `${location.origin}/connect/`;
  try { localStorage.setItem(OAUTH_KEY, JSON.stringify({ platform, verifier, state, redirectUri, at: Date.now() })); } catch { /* private mode */ }
  const data = await dealsApi({ action: 'connect', platform, redirectUri, codeChallenge: challenge, state });
  if (!data.url) throw new Error('Could not start the login');
  location.href = data.url;
}

/** Back from the app's login page on #/deals?connect=…&code=…&state=… */
export async function finishDealConnect(query) {
  const platform = String(query.connect || '');
  const name = platformById(platform).name;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(OAUTH_KEY) || 'null'); localStorage.removeItem(OAUTH_KEY); } catch { saved = null; }
  if (query.error || !query.code) {
    toast(`${name} connection didn’t finish${query.error ? ` — ${String(query.error).slice(0, 80)}` : ''}`, { tone: 'warn', icon: 'link_off', duration: 6000 });
    return false;
  }
  if (!saved || saved.state !== query.state || Date.now() - saved.at > 20 * 60 * 1000) {
    toast(`That ${name} login link expired. Please connect again.`, { tone: 'warn', icon: 'link_off', duration: 6000 });
    return false;
  }
  try {
    await dealsApi({ action: 'finish', platform: saved.platform, code: query.code, codeVerifier: saved.verifier, redirectUri: saved.redirectUri });
    statusCache = { at: 0, value: null };
    toast(`${name} connected — live prices are on`, { tone: 'success', icon: 'link' });
    return true;
  } catch (e) {
    toast(e.message || `Couldn’t connect ${name}`, { tone: 'error', icon: 'error', duration: 7000 });
    return false;
  }
}

export async function disconnectDeal(platform) {
  await dealsApi({ action: 'disconnect', platform });
  statusCache = { at: 0, value: null };
  toast(`${platformById(platform).name} disconnected`, { icon: 'link_off' });
}

/** Read a shared screenshot or text with AI → { quotes, offers }. */
export async function readShare({ image = null, text = null, category = null, platform = null }) {
  const data = await dealsApi({ action: 'read', image, text, category, platform });
  return { quotes: data.quotes || [], offers: data.offers || [] };
}

/** Shrink an image file to a JPEG data URL (≤ 1600 px) before sending it. */
export function imageToDataUrl(file, max = 1600) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type || '')) { reject(new Error('Pick an image (a screenshot)')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Couldn’t open that image')); };
    img.src = url;
  });
}

// ================================================================== v2: alerts, coupons, price memory, picks, usuals
// Signed in, these live in your Supabase tables (deal_watches, deal_alerts, deal_user_offers, deal_prices) behind
// row-level security; the demo keeps the same rows in this browser. Picks and usual orders sit in settings.deals.
const LS_KEYS = { watches: 'artha.deals.watches', alerts: 'artha.deals.alerts', coupons: 'artha.deals.coupons', prices: 'artha.deals.prices' };
const TABLES = { watches: 'deal_watches', alerts: 'deal_alerts', coupons: 'deal_user_offers', prices: 'deal_prices' };
const PRICE_DAYS = 120;
const PRICE_MAX = 1500;
const lc = (s) => String(s || '').toLowerCase().trim();
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

let dd = { owner: '', loaded: false, loading: null, missing: false, watches: [], alerts: [], coupons: [], prices: [], version: 0 };
const ddListeners = new Set();
function ddSet(patch) {
  dd = { ...dd, ...patch, version: dd.version + 1 };
  for (const fn of [...ddListeners]) fn();
}
const ownerKey = () => { const s = getState(); return s.mode === 'cloud' ? `cloud:${(s.user && s.user.id) || ''}` : s.mode ? 'demo' : ''; };
const sbClient = () => (isCloud() ? tradingSource().sb : null);
function lsRead(kind) { try { const v = JSON.parse(localStorage.getItem(LS_KEYS[kind]) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } }
function lsWrite(kind, rows) { try { localStorage.setItem(LS_KEYS[kind], JSON.stringify(rows)); } catch { /* storage full */ } }
function friendly(error) {
  return new Error(/does not exist|schema cache|relation/i.test(String(error && error.message)) ? 'Alerts aren’t set up on this site yet' : 'Couldn’t save that — please try again');
}

/** Current alerts / coupons / price memory (synchronous snapshot). */
export const dealsData = () => dd;

/** Load watches, alerts, coupons and recent prices once per account. */
export async function loadDealsData({ force = false } = {}) {
  const owner = ownerKey();
  if (!owner) return dd;
  if (!force && dd.loaded && dd.owner === owner) return dd;
  if (dd.loading && dd.owner === owner) return dd.loading;
  const since = addDays(today(), -PRICE_DAYS);
  const run = (async () => {
    if (!isCloud()) {
      ddSet({ owner, loaded: true, loading: null, missing: false, watches: lsRead('watches'), alerts: lsRead('alerts'), coupons: lsRead('coupons'), prices: lsRead('prices').filter((p) => p.seen_on >= since) });
      return dd;
    }
    const sb = sbClient();
    if (!sb) { ddSet({ owner, loaded: true, loading: null }); return dd; }
    const safe = (fn) => { try { return Promise.resolve(fn()).then((r) => r || {}, (error) => ({ error })); } catch (error) { return Promise.resolve({ error }); } };
    const [w, a, c, p] = await Promise.all([
      safe(() => sb.from(TABLES.watches).select('*').order('created_at', { ascending: false })),
      safe(() => sb.from(TABLES.alerts).select('*').order('created_at', { ascending: false }).limit(60)),
      safe(() => sb.from(TABLES.coupons).select('*').order('created_at', { ascending: false }).limit(100)),
      safe(() => sb.from(TABLES.prices).select('item_key,category,platform,store,title,price,final,source,seen_on').gte('seen_on', since).order('seen_on', { ascending: false }).limit(PRICE_MAX)),
    ]);
    if (ownerKey() !== owner) return dd;
    ddSet({ owner, loaded: true, loading: null, missing: [w, a, c, p].some((r) => r.error), watches: w.data || [], alerts: a.data || [], coupons: c.data || [], prices: p.data || [] });
    return dd;
  })();
  dd = { ...dd, owner, loading: run };
  return run;
}

/** React hook: re-renders when alerts, coupons or price memory change. */
export function useDealsData() {
  const [, force] = useReducer((x) => x + 1, 0);
  const owner = ownerKey();
  useEffect(() => {
    ddListeners.add(force);
    return () => ddListeners.delete(force);
  }, []);
  useEffect(() => { loadDealsData(); }, [owner]);
  return dd;
}

// ------------------------------------------------------------------ price & offer alerts (watches)
/** kind 'price': tell me when <query> drops to ₹target · kind 'offer': tell me about new offers on <platform> (for <bank>). */
export async function addWatch({ kind = 'price', category = null, query = '', platform = null, store = null, target = null, bank = null, cardName = null }) {
  const row = {
    kind, category: category || null, query: String(query || '').trim().slice(0, 120) || null, platform: platform || null, store: store || null,
    target: target != null && target !== '' && Number(target) > 0 ? Math.round(Number(target)) : null, bank: bank || null, card_name: cardName || null, active: true,
  };
  if (isCloud()) {
    const sb = sbClient();
    const { data, error } = await sb.from(TABLES.watches).insert(row).select().single();
    if (error) throw friendly(error);
    ddSet({ watches: [data, ...dd.watches] });
    return data;
  }
  const local = { ...row, id: `w:${randomToken(6)}`, created_at: new Date().toISOString(), last_value: null, last_checked: null, last_alerted: null };
  const next = [local, ...dd.watches];
  lsWrite('watches', next);
  ddSet({ watches: next });
  return local;
}

async function patchWatch(id, patch) {
  if (isCloud()) {
    const { error } = await sbClient().from(TABLES.watches).update(patch).eq('id', id);
    if (error) throw friendly(error);
  }
  const next = dd.watches.map((w) => (w.id === id ? { ...w, ...patch } : w));
  if (!isCloud()) lsWrite('watches', next);
  ddSet({ watches: next });
}

export const toggleWatch = (id, active) => patchWatch(id, { active: !!active });

export async function removeWatch(id) {
  if (isCloud()) {
    const { error } = await sbClient().from(TABLES.watches).delete().eq('id', id);
    if (error) throw friendly(error);
  }
  const next = dd.watches.filter((w) => w.id !== id);
  if (!isCloud()) lsWrite('watches', next);
  ddSet({ watches: next });
}

function pushLocalAlert(alert) {
  const row = { id: `a:${randomToken(6)}`, created_at: new Date().toISOString(), read_at: null, link: null, watch_id: null, ...alert };
  const next = [row, ...dd.alerts].slice(0, 60);
  if (!isCloud()) lsWrite('alerts', next);
  ddSet({ alerts: next });
  return row;
}

/**
 * Check your price alerts now (the server also checks them every morning). Returns [{ watch, best, hit }].
 * Signed in, alerts found here show as a message; the daily check also sends them to Telegram.
 */
export async function checkWatchesNow() {
  const out = [];
  const now = new Date().toISOString();
  for (const w of dd.watches.filter((x) => x.active !== false && x.kind === 'price' && x.category && x.query)) {
    const r = await searchDeals(w.category, w.query);
    const rows = rankQuotes(r.quotes, pricingContext(r.offers)).filter((x) => x.pricing.available && (!w.platform || x.quote.platform === w.platform));
    const best = rows[0] || null;
    const value = best ? best.pricing.final : null;
    const hit = !!(best && w.target && value <= w.target);
    try { await patchWatch(w.id, { last_value: value, last_checked: now, ...(hit ? { last_alerted: now } : {}) }); } catch { /* keep going */ }
    if (hit && !isCloud()) {
      const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
      pushLocalAlert({ watch_id: w.id, kind: 'price', title: `${best.quote.title} is ${inr(value)} now`, body: `On ${platformById(best.quote.platform).name}${best.quote.store ? ` (${best.quote.store})` : ''} — your target was ${inr(w.target)}.`, link: `#/deals?c=${w.category}&q=${encodeURIComponent(w.query)}` });
    }
    out.push({ watch: w, best, hit });
  }
  return out;
}

export async function markAlertsRead(ids = null) {
  const now = new Date().toISOString();
  const target = dd.alerts.filter((a) => !a.read_at && (!ids || ids.includes(a.id)));
  if (!target.length) return;
  if (isCloud()) {
    const { error } = await sbClient().from(TABLES.alerts).update({ read_at: now }).in('id', target.map((a) => a.id));
    if (error) return;
  }
  const next = dd.alerts.map((a) => (target.some((t) => t.id === a.id) ? { ...a, read_at: now } : a));
  if (!isCloud()) lsWrite('alerts', next);
  ddSet({ alerts: next });
}

export async function removeAlert(id) {
  if (isCloud()) {
    const { error } = await sbClient().from(TABLES.alerts).delete().eq('id', id);
    if (error) throw friendly(error);
  }
  const next = dd.alerts.filter((a) => a.id !== id);
  if (!isCloud()) lsWrite('alerts', next);
  ddSet({ alerts: next });
}

export const unreadAlerts = () => dd.alerts.filter((a) => !a.read_at).length;

// ------------------------------------------------------------------ coupons (pasted promo texts + brand SMS from the Android app)
const BRAND_WORDS = [
  ['instamart', 'instamart'], ['swiggy', 'swiggy'], ['zomato', 'zomato'], ['blinkit', 'blinkit'], ['zepto', 'zepto'], ['bigbasket', 'bigbasket'],
  ['amazon', 'amazon'], ['flipkart', 'flipkart'], ['myntra', 'myntra'], ['ajio', 'ajio'], ['bookmyshow', 'bookmyshow'], ['district', 'district'],
  ['uber', 'uber'], ['ola', 'ola'], ['rapido', 'rapido'], ['1mg', 'tata1mg'], ['pharmeasy', 'pharmeasy'], ['apollo', 'apollo247'], ['netmeds', 'netmeds'],
  ['magicpin', 'magicpin'], ['eatsure', 'eatsure'], ['dineout', 'dineout'],
];
const CODE_RE = /\b(?:use\s+(?:code|coupon)?|code|coupon|promo)\s*[:\-–]?\s*["“']?([A-Z0-9]{4,16})\b/;

/** Read a promo message (“Flat ₹125 off above ₹399. Use code TREAT125. Valid till 30 Nov -Swiggy”). Null if no offer. */
export function parseCouponText(text, platformHint = null) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const low = t.toLowerCase();
  const brand = BRAND_WORDS.find(([w]) => new RegExp(`\\b${w}\\b`).test(low));
  const platform = platformHint || (brand ? brand[1] : 'any');
  const codeHit = CODE_RE.exec(t);
  const code = codeHit && /[A-Z]/.test(codeHit[1]) ? codeHit[1] : null;
  const validUntil = parseValidUntil(t, today());
  const offer = normalizeOffer({ id: `coupon:${platform}:${code || randomToken(4)}`, platform, title: t.slice(0, 200), code, validUntil, source: 'user', kind: 'coupon' });
  if (!offer) return null;
  return { offer: { ...offer, code: code || offer.code || null, validUntil: validUntil || offer.validUntil || null }, code, validUntil: validUntil || offer.validUntil || null, platform };
}

/** Save a promo you got (pasted text). Returns the coupon row, or null when no offer could be read. */
export async function addCoupon({ text, platform = null }) {
  const parsed = parseCouponText(text, platform);
  if (!parsed) return null;
  const row = { id: `user:${parsed.platform}:${parsed.code || randomToken(6)}`, offer: parsed.offer, source: 'user', sender: null, valid_until: parsed.validUntil ? String(parsed.validUntil).slice(0, 10) : null };
  if (isCloud()) {
    const { data, error } = await sbClient().from(TABLES.coupons).upsert(row, { onConflict: 'user_id,id' }).select().single();
    if (error) throw friendly(error);
    ddSet({ coupons: [data, ...dd.coupons.filter((c) => c.id !== data.id)] });
    return data;
  }
  const local = { ...row, created_at: new Date().toISOString(), reminded_at: null };
  const next = [local, ...dd.coupons.filter((c) => c.id !== local.id)].slice(0, 100);
  lsWrite('coupons', next);
  ddSet({ coupons: next });
  return local;
}

export async function removeCoupon(id) {
  if (isCloud()) {
    const { error } = await sbClient().from(TABLES.coupons).delete().eq('id', id);
    if (error) throw friendly(error);
  }
  const next = dd.coupons.filter((c) => c.id !== id);
  if (!isCloud()) lsWrite('coupons', next);
  ddSet({ coupons: next });
}

/** Coupons that haven't expired, as offers for the price engine. */
export function couponOffers() {
  const t = today();
  const out = [];
  for (const c of dd.coupons || []) {
    const o = c && c.offer && typeof c.offer === 'object' ? c.offer : null;
    if (!o) continue;
    const until = c.valid_until || o.validUntil || null;
    if (until && String(until).slice(0, 10) < t) continue;
    out.push({ ...o, id: c.id, platform: o.platform || 'any', validUntil: until, source: c.source === 'sms' ? 'sms' : 'user', kind: o.kind || 'coupon' });
  }
  return out;
}

/** Turn brand-SMS coupons on/off in the Android app (and remember the choice). Resolves with the resulting state. */
export async function setOfferSms(on) {
  const state = await androidSetOfferSms(on);
  await save({ offerSms: !!state });
  return state;
}

// ------------------------------------------------------------------ price memory ("₹40 below your usual")
const priceKey = (r) => `${r.item_key}|${r.platform || ''}|${r.store || ''}|${r.seen_on}`;

/** Remember today's final prices for the options you looked at (one row per item, app, store and day). */
export async function recordPrices(rows) {
  const t = today();
  const clean = [];
  const seen = new Set(dd.prices.filter((p) => p.seen_on === t).map(priceKey));
  for (const r of rows || []) {
    if (!r || !r.title || !(Number(r.final) > 0)) continue;
    const row = { item_key: r.item_key || itemKey(r.category, r.title), category: r.category || null, platform: r.platform || '', store: r.store || '', title: String(r.title).slice(0, 120), price: r2(r.price), final: r2(r.final), source: r.source || null, seen_on: t };
    if (!row.item_key || seen.has(priceKey(row))) continue;
    seen.add(priceKey(row));
    clean.push(row);
  }
  if (!clean.length) return;
  if (isCloud()) {
    if (dd.missing) return;
    const { error } = await sbClient().from(TABLES.prices).upsert(clean, { onConflict: 'user_id,item_key,platform,store,seen_on', ignoreDuplicates: true });
    if (error) return;
    ddSet({ prices: [...clean, ...dd.prices].slice(0, PRICE_MAX) });
    return;
  }
  // Demo: give new items a few weeks of sample history so the comparison has something to show.
  const known = new Set(dd.prices.map((p) => p.item_key));
  const history = [];
  for (const key of new Set(clean.map((r) => r.item_key))) if (!known.has(key)) history.push(...demoPriceHistory(clean.filter((r) => r.item_key === key), t));
  const next = [...clean, ...history, ...dd.prices].slice(0, PRICE_MAX);
  lsWrite('prices', next);
  ddSet({ prices: next });
}

export const priceHistory = () => dd.prices;

// ------------------------------------------------------------------ picks (what you chose → "Deals saved you ₹X")
/** Remember the option you opened, to match it with the payment SMS later. Same app + search within 30 min replaces. */
export async function addPick(p) {
  const now = Date.now();
  const pick = { id: `pick:${randomToken(6)}`, at: new Date(now).toISOString(), status: 'pending', ...p };
  const keep = getDeals().picks.filter((x) => now - Date.parse(x.at || 0) < 120 * 86400000
    && !(x.status !== 'matched' && x.platform === pick.platform && lc(x.query) === lc(pick.query) && now - Date.parse(x.at || 0) < 30 * 60000));
  await save({ picks: [pick, ...keep].slice(0, PICKS_MAX) });
  return pick;
}

export async function removePick(id) {
  await save({ picks: getDeals().picks.filter((x) => x.id !== id) });
}

/** Your picks matched with the payments that followed, and the savings between two dates (default: this month). */
export function dealSavings({ from = null, to = null } = {}) {
  const s = getState();
  const t = today();
  let picks = getDeals().picks;
  try { picks = matchPicks(picks, s.transactions || [], { windowHours: 3 }) || picks; } catch (e) { console.warn('[deals] match picks', e); }
  let summary = { saved: 0, vsNextBest: 0, overpaid: 0, orders: 0, matched: 0, list: [] };
  try { summary = { ...summary, ...savingsSummary(picks, { from: from || `${t.slice(0, 7)}-01`, to: to || t }) }; } catch (e) { console.warn('[deals] savings', e); }
  summary.overpaidOrders = (summary.list || []).filter((x) => x && x.overpaid > 0).length;
  // Headline: per order, the bigger of "off the bill with offers" and "less than the next cheapest app" (no double counting).
  summary.total = r2((summary.list || []).reduce((a, x) => a + Math.max(0, Number(x && x.saved) || 0, Number(x && x.vsNextBest) || 0), 0));
  return { picks, summary };
}

// ------------------------------------------------------------------ usual orders (re-priced weekly)
const usualKey = (u) => `${u.category}|${lc(u.query)}|${lc(u.store)}`;

export async function addUsual({ category, query, title = null, store = null, platform = null, price = null }) {
  const d = getDeals();
  const u = { id: `u:${randomToken(5)}`, category, query: String(query || title || '').trim(), title: title || query, store: store || null, platform: platform || null, price: Number(price) > 0 ? r2(price) : null, addedAt: new Date().toISOString() };
  if (!u.query || !categoryById(category)) return null;
  if (d.usuals.some((x) => usualKey(x) === usualKey(u))) return d.usuals.find((x) => usualKey(x) === usualKey(u));
  await save({ usuals: [u, ...d.usuals].slice(0, USUALS_MAX) });
  return u;
}

export async function removeUsual(id) {
  await save({ usuals: getDeals().usuals.filter((u) => u.id !== id) });
}

/** Add your most-ordered Swiggy dishes (from your Swiggy order history) as usual orders. Returns how many were added. */
export async function importUsualsFromSwiggy() {
  const data = await dealsApi({ action: 'usuals' });
  const list = (data.usuals || []).filter((u) => u && u.title).sort((a, b) => (b.count || 0) - (a.count || 0)).slice(0, 8);
  const d = getDeals();
  const have = new Set(d.usuals.map(usualKey));
  const fresh = list.map((u) => ({ id: `u:${randomToken(5)}`, category: 'food', query: u.title, title: u.title, store: u.store || null, platform: u.platform || 'swiggy', price: Number(u.price) > 0 ? r2(u.price) : null, count: u.count || null, addedAt: new Date().toISOString(), from: 'swiggy' }))
    .filter((u) => !have.has(usualKey(u)));
  if (fresh.length) await save({ usuals: [...d.usuals, ...fresh].slice(0, USUALS_MAX) });
  return fresh.length;
}

/** Last “check my usuals” results: { [usualId]: { at, best:{ platform, store, title, final }, yours:{ platform, final }|null, saving } }. */
export function usualsLast() {
  try { const v = JSON.parse(localStorage.getItem(USUALS_LAST_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/** Price one usual order now: the cheapest option, and what your usual app / restaurant costs today. */
export async function checkUsual(u) {
  const r = await searchDeals(u.category, u.query);
  const ranked = rankQuotes(r.quotes, pricingContext(r.offers)).filter((x) => x.pricing.available);
  // Compare like with like: options with the same dish / item name first (not a "Mini" or a different pack).
  const same = ranked.filter((x) => itemKey(u.category, x.quote.title) === itemKey(u.category, u.title || u.query));
  const rows = same.length ? same : ranked;
  const best = rows[0] || null;
  const mine = rows.find((x) => (!u.platform || x.quote.platform === u.platform) && (!u.store || lc(x.quote.store) === lc(u.store))) || null;
  const entry = {
    at: Date.now(),
    best: best ? { platform: best.quote.platform, store: best.quote.store || null, title: best.quote.title, final: best.pricing.final } : null,
    yours: mine ? { platform: mine.quote.platform, store: mine.quote.store || null, final: mine.pricing.final } : null,
  };
  entry.saving = entry.best && entry.yours ? r2(entry.yours.final - entry.best.final) : 0;
  const all = { ...usualsLast(), [u.id]: entry };
  try { localStorage.setItem(USUALS_LAST_KEY, JSON.stringify(all)); } catch { /* full */ }
  return entry;
}

// ------------------------------------------------------------------ memberships
export async function setMembershipPrice(id, price) {
  const n = Math.round(Number(price));
  const next = { ...getDeals().membershipPrices };
  if (Number.isFinite(n) && n > 0) next[id] = n; else delete next[id];
  await save({ membershipPrices: next });
}

// ------------------------------------------------------------------ assistant context (what the AI assistant knows about Deals)
let lastSearch = null;
const r0 = (n) => Math.round(Number(n) || 0);
const appTitle = (id) => (id ? platformById(id).name : null);
const pctOf = (rate) => { const n = Number(rate); return Number.isFinite(n) ? Math.round(n * 10) / 10 : null; }; // insights rates are already %

/** Remember the latest comparison so the assistant can answer “what's the cheapest …?”. */
export function rememberSearch(category, query, rows) {
  const top = (rows || []).filter((r) => r && r.pricing && r.pricing.available).slice(0, 3).map((r) => ({
    app: appTitle(r.quote.platform), store: r.quote.store || null, title: r.quote.title, final: r0(r.pricing.final), payNow: r0(r.pricing.payNow),
    offers: appliedSummary(r.pricing), card: r.pricing.card ? r.pricing.card.name : null, feesEstimated: !r.pricing.exact,
  }));
  lastSearch = top.length ? { category, query, at: Date.now(), top } : lastSearch;
}

/** Compact Deals summary for the assistant (never throws; null when there's nothing). */
export function dealsAssistantContext() {
  try {
    const s = getState();
    const d = getDeals();
    const t = today();
    const { summary } = dealSavings();
    const cards = allCards();
    let advice = { perApp: [], missing: [] };
    try { advice = cardAdvice({ cards, accounts: s.accounts || [], transactions: s.transactions || [], rewards: CARD_REWARDS, today: t, months: 6, memberships: d.memberships }) || advice; } catch { /* best effort */ }
    let members = [];
    try { members = membershipValue({ transactions: s.transactions || [], today: t, months: 3, owned: d.memberships, prices: d.membershipPrices, cards, accounts: s.accounts || [] }) || []; } catch { /* best effort */ }
    const last = usualsLast();
    return {
      savedThisMonth: r0(summary.total), offersSaved: r0(summary.saved), ordersThisMonth: summary.matched || 0, dealsOpenedThisMonth: summary.orders || 0, vsNextBest: r0(summary.vsNextBest), overpaid: r0(summary.overpaid),
      cards: cards.filter((c) => c.owned !== false).map((c) => c.name).slice(0, 6), comparing: cards.filter((c) => c.owned === false).map((c) => c.name).slice(0, 3),
      bestCardByApp: (advice.perApp || []).slice(0, 6).map((a) => ({
        app: appTitle(a.platform), card: a.best && a.best.card ? a.best.card.name : null, rate: a.best ? pctOf(a.best.rate) : null, monthlySpend: r0(a.monthlySpend),
        usedCard: a.used && a.used.card ? a.used.card.name : null, gainPerYear: r0(a.gainPerYear),
      })),
      missingCards: (advice.missing || []).slice(0, 3).map((m) => ({ card: m.card && m.card.name, bank: m.card && m.card.bank, yearly: r0(m.yearly), apps: (m.apps || []).slice(0, 5).map(appTitle) })),
      memberships: members.filter((m) => m.verdict !== 'no-data' || m.owned).slice(0, 4).map((m) => ({ name: m.name, verdict: m.verdict, savingsPerMonth: r0(m.estSavingsPerMonth), costPerMonth: r0(m.perMonth), have: !!m.owned })),
      coupons: couponOffers().slice(0, 5).map((o) => ({ app: o.platform && o.platform !== 'any' ? appTitle(o.platform) : null, code: o.code || null, title: String(o.title || '').slice(0, 80), validUntil: o.validUntil || null })),
      watches: dd.watches.filter((w) => w.active !== false).slice(0, 5).map((w) => ({ kind: w.kind, query: w.query, target: w.target, app: appTitle(w.platform), lastValue: w.last_value })),
      usuals: d.usuals.slice(0, 5).map((u) => {
        const r = last[u.id];
        return { title: u.title || u.query, app: appTitle(u.platform), store: u.store || null, cheapest: r && r.best ? { app: appTitle(r.best.platform), final: r0(r.best.final) } : null, saving: r ? r0(r.saving) : null };
      }),
      lastSearch: lastSearch && Date.now() - lastSearch.at < 6 * 3600000 ? lastSearch : null,
      topUpLimit: d.maxAddOn,
    };
  } catch { return null; }
}
