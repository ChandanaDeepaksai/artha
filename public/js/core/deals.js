// Deals engine (pure, no DOM): reads offer text, works out the final price of every option with the best
// coupon + card offer, suggests "add ₹X to unlock an offer" top-ups and ranks options from low to high.
//
//   parseOfferText('60% OFF UPTO ₹120 on orders above ₹159') → { type:'percent', value:60, max:120, minOrder:159, … }
//   priceQuote(quote, { offers, cards, memberships, newUser, whatIf }) → { final, payNow, cashback, applied, locked, … }
//   addOnSuggestions(quote, pricing, { maxAddOn: 50, … }) → [{ offer, gap, add, item, finalAfter, extra }]
//   rankQuotes(quotes, ctx) → [{ quote, pricing, suggestions, badges }] cheapest first
//   ctx.capFor(offer, card) → ₹ left under a card reward's monthly/cycle cap (from deal-insights rewardUsage), or null
//
// Shapes are documented in README (Deals) and match /api/deals: Quote, Offer, Card.
import { platformById, estimatedFees, normalizeBank } from './deal-catalog.js';

export const DEFAULT_MAX_ADDON = 50;
export const MAX_ADDON_LIMIT = 500;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, '').replace(/^rs\.?/i, ''));
  return Number.isFinite(n) ? n : null;
};
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };
const lc = (s) => String(s || '').toLowerCase();
const isoToday = () => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------ parsing
const RUPEE = '(?:₹|rs\\.?|inr)\\s?';
const AMOUNT = '(\\d[\\d,]*(?:\\.\\d{1,2})?)';
const amountOf = (s) => { const n = Number(String(s).replace(/,/g, '')); return Number.isFinite(n) ? n : null; };

/** "₹1,299", "Rs. 99", "INR 150.50" → number (null if none). */
export function parseRupees(text) {
  const m = new RegExp(`${RUPEE}${AMOUNT}`, 'i').exec(String(text || ''));
  return m ? amountOf(m[1]) : null;
}

const WALLETS = [
  [/amazon\s*pay(?!\s*icici)/, 'wallet:amazonpay', 'Amazon Pay'], [/\bpaytm\b/, 'wallet:paytm', 'Paytm'], [/mobikwik/, 'wallet:mobikwik', 'MobiKwik'],
  [/freecharge/, 'wallet:freecharge', 'Freecharge'], [/phonepe/, 'wallet:phonepe', 'PhonePe'], [/\bcred\b/, 'wallet:cred', 'CRED'],
  [/\bsimpl\b/, 'wallet:simpl', 'Simpl'], [/lazypay/, 'wallet:lazypay', 'LazyPay'], [/\bupi\b/, 'upi', 'UPI'],
];
const CO_BRANDS = [[/swiggy\s*hdfc/, 'Swiggy'], [/amazon\s*pay\s*icici/, 'Amazon Pay'], [/flipkart\s*axis/, 'Flipkart'], [/airtel\s*axis/, 'Airtel'],
  [/tata\s*neu/, 'Tata Neu'], [/millennia/, 'Millennia'], [/sbi\s*cashback/, 'Cashback'], [/live\s*\+|live\s*plus/, 'Live+']];
const NETWORK_RE = [[/\bvisa\b/, 'Visa'], [/master\s*card/, 'Mastercard'], [/\brupay\b/, 'RuPay'], [/\bamex\b|american express/, 'American Express'], [/\bdiners\b/, 'Diners Club']];
const NOT_CODES = new Set(['FLAT', 'GET', 'FREE', 'OFF', 'UPTO', 'SAVE', 'EXTRA', 'NEW', 'BANK', 'CARD', 'CARDS', 'HDFC', 'ICICI', 'AXIS', 'SBI', 'KOTAK', 'DEAL', 'OFFER', 'ITEMS', 'ONLY', 'BEST', 'MORE']);

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad2 = (n) => String(n).padStart(2, '0');
/**
 * "valid till 30 Nov", "till 30/11", "expires 30-Nov-26", "valid today / till midnight" → 'YYYY-MM-DD' (or null).
 * A date without a year is this year's, or next year's if it passed more than a week ago.
 */
export function parseValidUntil(text, today = isoToday()) {
  const t = lc(text);
  if (!/(valid|till|until|expir|ends?|upto|up to|last date|use by|before)/.test(t)) return null;
  if (/(valid|only) today|till (midnight|tonight)|ends? tonight|today only/.test(t)) return today;
  const [ty, tm] = today.split('-').map(Number);
  const pick = (y, m, d) => {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
    let year = y ? (y < 100 ? 2000 + y : y) : ty;
    const iso = `${year}-${pad2(m)}-${pad2(d)}`;
    if (!y && iso < today && (Date.parse(today) - Date.parse(iso)) / 86400000 > 7) year += 1;
    return `${year}-${pad2(m)}-${pad2(d)}`;
  };
  const near = '(?:valid\\s*(?:till|until|upto|up to|through)?|till|until|expir\\w*(?:\\s*on)?|ends?(?:\\s*on)?|last date|use by|before)\\s*:?\\s*';
  let m = new RegExp(`${near}(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.]*(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*[\\s\\-/.,']*(\\d{2,4})?`).exec(t);
  if (m) return pick(m[3] ? Number(m[3]) : null, MONTHS[m[2]], Number(m[1]));
  m = new RegExp(`${near}(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\s*(\\d{1,2})(?:st|nd|rd|th)?[\\s,']*(\\d{2,4})?`).exec(t);
  if (m) return pick(m[3] ? Number(m[3]) : null, MONTHS[m[1]], Number(m[2]));
  m = new RegExp(`${near}(\\d{1,2})[\\-/.](\\d{1,2})(?:[\\-/.](\\d{2,4}))?`).exec(t);
  if (m) return pick(m[3] ? Number(m[3]) : null, Number(m[2]), Number(m[1]));
  void tm;
  return null;
}

/**
 * Coupon / bank-offer text → partial Offer, or null when it isn't a price offer we can model
 * (e.g. "Free dessert"). Buy-1-get-1 and "% off the 2nd ticket" are modelled (types bogo / percent_nth).
 */
export function parseOfferText(text, ctx = {}) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return null;
  const t = lc(raw).replace(/\bupto\b/g, 'up to').replace(/₹\s+/g, '₹');
  const re = (src) => new RegExp(src, 'i');
  const out = { title: raw.length > 140 ? `${raw.slice(0, 139)}…` : raw };
  const cashback = /cash\s*back|cashpoints|neucoins|value[- ]?back|back as|reward points?|\bback\b/.test(t) && !/\bget back to\b/.test(t);

  // Minimum order first, so its amount isn't mistaken for a discount.
  const minRe = re(`(?:above|over|min(?:imum)?\\.?(?:\\s*(?:order|cart|spend|purchase|transaction|txn|booking))?(?:\\s*(?:value|amount))?(?:\\s*of)?|orders?\\s*(?:above|over|of|worth)|(?:order|cart|purchase|booking)s?\\s*(?:value\\s*)?(?:of|above|over|worth)|mov)\\s*${RUPEE}${AMOUNT}`);
  const plusRe = re(`${RUPEE}${AMOUNT}\\s*\\+`);
  const minM = minRe.exec(t) || plusRe.exec(t);
  if (minM) out.minOrder = amountOf(minM[1]);

  const pctM = /(\d{1,2}(?:\.\d{1,2})?)\s*%\s*(off|discount|instant discount|instant|cash\s*back|back|savings?|value[- ]?back)?/.exec(t);
  const upM = re(`(?:up\\s*to|max(?:imum)?(?:\\s*(?:discount|cash\\s*back|benefit|savings?))?(?:\\s*of)?|capped at)\\s*${RUPEE}${AMOUNT}`).exec(t);
  const flatM = re(`(?:flat|get|save|extra|instant)?\\s*${RUPEE}${AMOUNT}\\s*(?:\\/-\\s*)?(off|discount|instant discount|cash\\s*back|back|savings?)`).exec(t);
  // "Up to ₹150 off" without a rate is a ceiling, not a price we can count on.
  const vagueFlat = !pctM && flatM && /up\s*to\s*$/.test(t.slice(0, flatM.index + flatM[0].search(/₹|rs|inr/)));

  const nthM = /(\d{1,3})\s*%\s*off\s*(?:on\s*)?(?:the\s*|your\s*)?(2nd|second|3rd|third)\s*(ticket|item|unit|seat|product|order item)?/.exec(t);
  if (/\bbuy\s*(?:1|one)\s*get\s*(?:1|one)\b|\bbogo\b|\bb1g1\b|(?:2nd|second)\s*(?:ticket|item|seat|unit)\s*(?:is\s*)?free/.test(t)) {
    out.type = 'bogo';
    if (upM) out.max = amountOf(upM[1]);
  } else if (nthM) {
    out.type = 'percent_nth';
    out.value = Number(nthM[1]);
    out.nth = /3rd|third/.test(nthM[2]) ? 3 : 2;
    if (upM) out.max = amountOf(upM[1]);
  } else if (/free\s+delivery|zero delivery fee|no delivery fee|₹0 delivery/.test(t) && !pctM && !flatM) {
    out.type = 'free_delivery';
    out.kind = 'delivery';
  } else if (pctM && (pctM[2] || /off|discount|cash\s*back|back/.test(t))) {
    out.type = cashback || /back/.test(pctM[2] || '') ? 'cashback_percent' : 'percent';
    out.value = Number(pctM[1]);
    if (upM) out.max = amountOf(upM[1]);
  } else if (flatM && !vagueFlat && !(minM && flatM[1] === minM[1] && flatM.index === minM.index)) {
    out.type = cashback || /back/.test(flatM[2]) ? 'cashback_flat' : 'flat';
    out.value = amountOf(flatM[1]);
  } else {
    return null; // "up to ₹150 off" without a rate, BOGO, freebies: shown as text only
  }
  if (out.type !== 'free_delivery' && out.type !== 'bogo' && !(out.value > 0)) return null;
  const twice = /(\d+)\s*(?:times|tickets?|units?)\s*(?:per|a|each)\s*(?:month|transaction|order|booking)/.exec(t);
  if ((out.type === 'bogo' || out.type === 'percent_nth') && twice) out.maxUnits = Math.min(10, Number(twice[1]));
  const until = parseValidUntil(raw, ctx.today || isoToday());
  if (until) out.validUntil = until;

  // Who it's for.
  const bankM = /\b(hdfc|icici|sbi|axis|kotak|idfc|indusind|yes bank|rbl|au bank|au small finance|hsbc|standard chartered|federal bank|bank of baroda|bobcard|american express|amex|onecard)\b/.exec(t);
  const bank = bankM && /(card|bank)/.test(t) ? normalizeBank(bankM[1]) : null;
  if (bank) {
    out.kind = 'bank';
    const card = { bank, network: null, type: /debit/.test(t) && !/credit/.test(t) ? 'debit' : /credit/.test(t) ? 'credit' : null, cardName: null };
    for (const [r, name] of CO_BRANDS) if (r.test(t)) card.cardName = name;
    for (const [r, name] of NETWORK_RE) if (r.test(t)) card.network = name;
    out.card = card;
  } else {
    for (const [r, id] of WALLETS) if (r.test(t)) { out.kind = 'wallet'; out.payment = id; break; }
    if (!out.card) for (const [r, name] of NETWORK_RE) if (r.test(t) && /card/.test(t)) { out.kind = 'bank'; out.card = { bank: null, network: name, type: null, cardName: null }; break; }
  }
  if (!out.kind) out.kind = 'coupon';
  if (/new user|first order|1st order|first \d+ orders|new customers?|first[- ]time/.test(t)) out.newUsersOnly = true;
  if (/swiggy one|one members?|one lite/.test(t)) out.membership = 'swiggy_one';
  else if (/zomato gold|gold members?/.test(t)) out.membership = 'zomato_gold';
  else if (/prime members?|for prime\b/.test(t)) out.membership = 'amazon_prime';
  if (/on (?:the )?(?:total )?bill|on total amount|on final amount/.test(t)) out.appliesTo = 'bill';

  const codeM = /\b(?:use\s+)?code[:\s]+([a-z0-9]{4,16})\b/i.exec(raw);
  const lead = /^([A-Z][A-Z0-9]{3,15})\b/.exec(raw);
  if (codeM) out.code = codeM[1].toUpperCase();
  else if (lead && /\d|[A-Z]{5,}/.test(lead[1]) && !NOT_CODES.has(lead[1])) out.code = lead[1];
  if (ctx.platform && !out.platform) out.platform = ctx.platform;
  return out;
}

// ------------------------------------------------------------------ normalising offers & cards
const OFFER_TYPES = new Set(['percent', 'flat', 'free_delivery', 'cashback_percent', 'cashback_flat', 'bogo', 'percent_nth']);
const OFFER_KINDS = new Set(['coupon', 'bank', 'wallet', 'membership', 'delivery']);

/** Any offer-like object (live coupon, AI result, catalogue entry, user entry) → a complete Offer, or null. */
export function normalizeOffer(o, ctx = {}) {
  if (!o || typeof o !== 'object') return null;
  const hasNumbers = OFFER_TYPES.has(o.type) && (o.type === 'free_delivery' || o.type === 'bogo' || pos(o.value) != null);
  const text = [o.title, o.subtitle, o.description, typeof o.terms === 'string' ? o.terms : ''].filter(Boolean).join(' · ');
  const parsed = hasNumbers ? {} : parseOfferText(text, ctx) || null;
  if (!hasNumbers && !parsed) return null;
  const pick = (k, fallback = null) => (o[k] != null && o[k] !== '' ? o[k] : parsed && parsed[k] != null ? parsed[k] : fallback);
  const type = hasNumbers ? o.type : parsed.type;
  const card = o.card || (parsed && parsed.card) || null;
  const kindRaw = pick('kind', card ? 'bank' : 'coupon');
  const kind = OFFER_KINDS.has(kindRaw) ? kindRaw : 'coupon';
  const platform = o.platform || ctx.platform || 'any';
  const code = pick('code') ? String(pick('code')).toUpperCase().slice(0, 24) : null;
  const title = String(o.title || (parsed && parsed.title) || 'Offer').slice(0, 160);
  const out = {
    id: String(o.id || `${platform}:${code || title.slice(0, 60)}`),
    platform,
    category: o.category || null,
    title,
    code,
    kind, type,
    value: type === 'free_delivery' || type === 'bogo' ? null : pos(pick('value')),
    nth: type === 'percent_nth' ? Math.max(2, Math.round(num(pick('nth')) || 2)) : null,
    maxUnits: type === 'bogo' || type === 'percent_nth' ? Math.max(1, Math.round(num(pick('maxUnits')) || 1)) : null,
    max: pos(pick('max')),
    maxPerUnit: pos(pick('maxPerUnit')), // "25% off each ticket, up to ₹100 a ticket"
    minQty: pos(pick('minQty')) ? Math.round(pos(pick('minQty'))) : null, // "on 2 or more tickets"
    // Spend-unlocked card offers ("₹25,000 card spend in the last 3 months"): checked against your card's payments.
    minSpend: o.minSpend && pos(o.minSpend.amount) ? { amount: pos(o.minSpend.amount), months: Math.max(1, Math.round(num(o.minSpend.months) || 3)) } : null,
    minOrder: pos(pick('minOrder')),
    appliesTo: pick('appliesTo', 'items') === 'bill' ? 'bill' : 'items',
    card: card ? { bank: normalizeBank(card.bank), network: card.network || null, type: card.type || null, cardName: card.cardName || null } : null,
    payment: pick('payment'),
    newUsersOnly: !!pick('newUsersOnly', false),
    membership: pick('membership'),
    stacks: typeof o.stacks === 'boolean' ? o.stacks : null,
    validUntil: o.validUntil || (parsed && parsed.validUntil) || null,
    days: Array.isArray(o.days) && o.days.length ? o.days.map(Number).filter((d) => d >= 0 && d <= 6) : null,
    source: o.source || 'user',
    sourceUrl: o.sourceUrl || null,
    verifiedAt: o.verifiedAt || null,
    terms: typeof o.terms === 'string' ? o.terms.slice(0, 600) : '',
    storeId: o.storeId != null && o.storeId !== '' ? String(o.storeId) : null, // restaurant/store-specific coupon
  };
  if (out.type !== 'free_delivery' && out.type !== 'bogo' && !(out.value > 0)) return null;
  if ((out.type === 'percent' || out.type === 'cashback_percent' || out.type === 'percent_nth') && out.value > 100) return null;
  return out;
}

/** Does this offer combine with a coupon on this platform? Card cashback and membership perks do; instant
 * bank discounts do on shopping sites (Amazon, Flipkart…) but are coupons themselves on food/grocery apps. */
export function stacksWithCoupon(offer, platform) {
  if (typeof offer.stacks === 'boolean') return offer.stacks;
  if (offer.type === 'cashback_percent' || offer.type === 'cashback_flat') return offer.kind !== 'coupon';
  if (offer.kind === 'membership' || (offer.kind === 'delivery' && offer.membership)) return true;
  if (offer.kind === 'bank' || offer.kind === 'wallet') return !!platformById(platform).bankStacks;
  return false;
}

const NETWORK_KEY = (n) => { const k = lc(n).replace(/[^a-z]/g, ''); return k === 'americanexpress' ? 'amex' : k === 'dinersclub' ? 'diners' : k; };
const sameNetwork = (a, b) => NETWORK_KEY(a) === NETWORK_KEY(b);

/** Does `card` satisfy an offer's card requirement? */
export function cardMatches(card, req) {
  if (!card || !req) return false;
  const bank = normalizeBank(req.bank);
  if (bank && normalizeBank(card.bank) !== bank) return false;
  if (req.cardName && !lc(`${card.name || ''} ${card.bank || ''}`).includes(lc(req.cardName))) return false;
  if (req.network && card.network && !sameNetwork(card.network, req.network)) return false;
  if (req.type && card.type && card.type !== req.type) return false;
  return !!(bank || req.network || req.cardName);
}

/** Credit-card accounts already in Artha → cards the user owns. */
export function cardsFromAccounts(accounts = []) {
  return (accounts || []).filter((a) => a && a.type === 'credit_card' && !a.archived).map((a) => ({
    id: `acct:${a.id}`, bank: normalizeBank(a.institution || a.name), name: String(a.name || '').trim() || 'Credit card',
    network: a.network || null, type: 'credit', owned: true, accountId: a.id, last4: a.last4 || null,
  }));
}

/** Saved cards + account cards, without duplicates (saved entries win). */
export function mergeCards(saved = [], accounts = []) {
  const out = [];
  const key = (c) => `${normalizeBank(c.bank) || ''}|${lc(c.name).replace(/\b(credit|card|bank)\b/g, '').replace(/[^a-z0-9+]/g, '')}`;
  const seen = new Set();
  for (const c of [...(saved || []), ...cardsFromAccounts(accounts)]) {
    if (!c) continue;
    const k = key(c);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...c, bank: normalizeBank(c.bank), owned: c.owned !== false });
  }
  return out;
}

// ------------------------------------------------------------------ pricing
const FEE_KEYS = ['delivery', 'packaging', 'platform', 'taxes', 'other'];
function normalizeFees(f) {
  const out = {};
  for (const k of FEE_KEYS) out[k] = Math.max(0, r2(num(f && f[k]) || 0));
  return out;
}
const sumFees = (f) => r2(FEE_KEYS.reduce((a, k) => a + (f[k] || 0), 0));

function appliesTo(offer, quote, category) {
  if (offer.storeId && String(quote.storeId ?? '') !== offer.storeId) return false; // another restaurant's coupon
  if (offer.platform === quote.platform) return true;
  if (offer.platform !== 'any') return false;
  return !offer.category || offer.category === category;
}

function eligibility(o, { items, cards, memberships, newUser, today, qty = 1 }) {
  if (o.validUntil && String(o.validUntil).slice(0, 10) < today) return { ok: false, reason: 'expired' };
  if (o.minQty && qty < o.minQty) return { ok: false, reason: 'qty' };
  if (o.days && !o.days.includes(new Date(`${today}T12:00:00Z`).getUTCDay())) return { ok: false, reason: 'day' };
  if (o.newUsersOnly && !newUser) return { ok: false, reason: 'new-users' };
  if (o.membership && !memberships[o.membership]) return { ok: false, reason: 'membership' };
  let matched = null;
  if (o.card) {
    matched = cards.filter((c) => cardMatches(c, o.card));
    if (!matched.length) return { ok: false, reason: 'card' };
  }
  if (o.minOrder && items < o.minOrder) return { ok: false, reason: 'min', gap: r2(o.minOrder - items), cards: matched };
  return { ok: true, cards: matched };
}

function offerAmount(o, { items, bill, fees, payNow, qty, unit, capLeft }) {
  const limit = Math.min(o.max || Infinity, capLeft == null ? Infinity : capLeft);
  const capped = (x) => r2(Math.min(x, limit));
  switch (o.type) {
    case 'bogo': {
      const free = Math.min(Math.floor(qty / 2), o.maxUnits || 1);
      return { instant: free > 0 ? capped(unit * free) : 0, cashback: 0 };
    }
    case 'percent_nth': {
      const units = Math.min(Math.floor(qty / (o.nth || 2)), o.maxUnits || 1);
      return { instant: units > 0 ? capped((unit * units * o.value) / 100) : 0, cashback: 0 };
    }
    case 'percent': {
      const perUnit = o.maxPerUnit ? o.maxPerUnit * qty : Infinity;
      return { instant: capped(Math.min(perUnit, ((o.appliesTo === 'bill' ? bill : items) * o.value) / 100)), cashback: 0 };
    }
    case 'flat': return { instant: r2(Math.min(o.value, o.appliesTo === 'bill' ? bill : items)), cashback: 0 };
    case 'free_delivery': return { instant: r2(fees.delivery || 0), cashback: 0, delivery: true };
    case 'cashback_percent': return { instant: 0, cashback: capped(((o.kind === 'coupon' ? items : payNow) * o.value) / 100) };
    case 'cashback_flat': return { instant: 0, cashback: r2(Math.min(o.value, limit)) };
    default: return { instant: 0, cashback: 0 };
  }
}

/** One card that can pay for every card-bound offer in the selection (null if impossible; undefined if none needed). */
function commonCard(selection) {
  const bound = selection.filter((s) => s.offer.card);
  const wallets = new Set(selection.filter((s) => s.offer.payment).map((s) => s.offer.payment));
  if (wallets.size > 1 || (wallets.size && bound.length)) return null;
  if (!bound.length) return undefined;
  let pool = bound[0].cards;
  for (const s of bound.slice(1)) pool = pool.filter((c) => s.cards.some((d) => d.id === c.id || (d.bank === c.bank && d.name === c.name)));
  if (!pool.length) return null;
  return pool.find((c) => c.owned) || pool[0];
}

function evaluate(selection, base, card, capFor) {
  const { items, fees, bill, qty, unit } = base;
  const order = { percent: 0, flat: 0, bogo: 0, percent_nth: 0, free_delivery: 1, cashback_percent: 2, cashback_flat: 2 };
  const sorted = [...selection].sort((a, b) => order[a.offer.type] - order[b.offer.type]);
  let instant = 0;
  let cashback = 0;
  let deliveryUsed = false;
  const applied = [];
  for (const s of sorted) {
    const payNow = Math.max(0, bill - instant);
    const capLeft = s.offer.card && card && capFor ? capFor(s.offer, card) : null;
    const amt = offerAmount(s.offer, { items, bill, fees, payNow, qty, unit, capLeft });
    if (amt.delivery) {
      if (deliveryUsed || !(amt.instant > 0)) continue;
      deliveryUsed = true;
    }
    const inst = Math.min(amt.instant, Math.max(0, bill - instant));
    instant = r2(instant + inst);
    cashback = r2(cashback + amt.cashback);
    if (inst > 0 || amt.cashback > 0) applied.push({ offer: s.offer, instant: r2(inst), cashback: r2(amt.cashback) });
  }
  const payNow = r2(Math.max(0, bill - instant));
  return { applied, instant, cashback, payNow, final: r2(Math.max(0, payNow - cashback)) };
}

/**
 * Final price of one quote. ctx: { offers, cards, memberships, newUser, whatIf, today }.
 * whatIf=false uses only cards the user owns; true also counts cards they've added to compare.
 */
export function priceQuote(quote, ctx = {}) {
  const q = quote || {};
  const items = pos(q.price);
  if (items == null) return { available: false, reason: 'no-price', applied: [], locked: [] };
  const category = q.category || platformById(q.platform).category || 'shopping';
  const exact = !!(q.fees && typeof q.fees === 'object');
  const fees = normalizeFees(exact ? q.fees : estimatedFees(category, items));
  const feesTotal = sumFees(fees);
  const bill = r2(items + feesTotal);
  const today = ctx.today || isoToday();
  const cards = (ctx.cards || []).filter((c) => c && (ctx.whatIf || c.owned !== false));
  const seen = new Set();
  const offers = [];
  for (const raw of [...(q.offers || []), ...(ctx.offers || [])]) {
    const o = normalizeOffer(raw, { platform: q.platform });
    if (!o || seen.has(o.id) || !appliesTo(o, q, category)) continue;
    seen.add(o.id);
    offers.push(o);
  }
  const usable = [];
  const locked = [];
  const capped = [];
  const capFor = typeof ctx.capFor === 'function' ? ctx.capFor : null;
  const spendFor = typeof ctx.spendFor === 'function' ? ctx.spendFor : null;
  const qty = Math.max(1, Math.round(num(q.qty) || 1));
  for (const o of offers) {
    const e = eligibility(o, { items, cards, memberships: ctx.memberships || {}, newUser: !!ctx.newUser, today, qty });
    let ok = e.ok;
    let matched = e.cards || [];
    if (ok && o.card && o.minSpend && spendFor) {
      // Spend-unlocked offers count only for cards whose recent payments qualify (unknown spend → assumed fine).
      matched = matched.filter((c) => { const sp = spendFor(c, o.minSpend.months); return sp == null || sp >= o.minSpend.amount; });
      ok = matched.length > 0;
    }
    if (ok && o.card && capFor) {
      // Card rewards whose monthly / cycle cap is already used up don't count (for that card).
      const left = matched.filter((c) => { const r = capFor(o, c); return r == null || r > 0.5; });
      for (const c of matched) if (!left.includes(c)) capped.push({ offer: o, card: c, remaining: 0 });
      matched = left;
      ok = left.length > 0;
    }
    if (ok) usable.push({ offer: o, cards: matched });
    else if (e.reason === 'min') locked.push({ offer: o, gap: e.gap });
  }
  const unit = pos(q.unitPrice) || items / qty;
  const base = { items, fees, bill, qty, unit };
  const exclusive = usable.filter((u) => !stacksWithCoupon(u.offer, q.platform));
  const stacking = usable.filter((u) => stacksWithCoupon(u.offer, q.platform));
  // A card earns one reward rate per purchase (e.g. Amazon Pay ICICI: 5% with Prime *instead of* 3%), so two of the
  // catalogue's card rewards never add up in one order.
  const cardRewards = (sel) => sel.filter((s) => s.offer.source === 'catalog' && s.offer.card && (s.offer.type === 'cashback_percent' || s.offer.type === 'cashback_flat')).length;
  let best = { ...evaluate([], base, undefined, capFor), card: undefined };
  const better = (r, b) => r.final < b.final - 0.004 || (Math.abs(r.final - b.final) <= 0.004 && (r.cashback < b.cashback - 0.004 || (Math.abs(r.cashback - b.cashback) <= 0.004 && r.applied.length < b.applied.length)));
  for (const a of [null, ...exclusive]) {
    for (let i = -1; i < stacking.length; i++) {
      for (let j = i; j < stacking.length; j++) {
        const sel = [a, i >= 0 ? stacking[i] : null, j > i ? stacking[j] : null].filter(Boolean);
        if (cardRewards(sel) > 1) continue;
        const card = commonCard(sel);
        if (card === null) continue;
        const r = evaluate(sel, base, card, capFor);
        if (better(r, best)) best = { ...r, card };
      }
    }
  }
  return {
    available: true, exact, category, items, fees, feesTotal, bill,
    instant: best.instant, cashback: best.cashback, payNow: best.payNow, final: best.final,
    saved: r2(bill - best.final), applied: best.applied, card: best.card || null,
    locked: locked.sort((x, y) => x.gap - y.gap), offersConsidered: offers.length, capped,
  };
}

/** Cheapest add-on item that covers the gap (or null). */
function addOnFor(addOns, gap, cap) {
  const fits = (addOns || []).map((a) => ({ ...a, price: pos(a && a.price) })).filter((a) => a.price && a.price >= gap && a.price <= cap && a.name);
  fits.sort((a, b) => a.price - b.price);
  return fits[0] || null;
}

/**
 * "Add ₹20 more to unlock ₹50 off": for every offer that's only blocked by its minimum order, if the gap is within
 * maxAddOn (default ₹50), price the order again with the top-up. Uses a real item from the same store when we know
 * one, else a generic top-up of the gap.
 */
export function addOnSuggestions(quote, pricing, ctx = {}) {
  if (!pricing || !pricing.available) return [];
  const cap = Math.min(MAX_ADDON_LIMIT, Math.max(0, num(ctx.maxAddOn) ?? DEFAULT_MAX_ADDON));
  const out = [];
  const tried = new Set();
  for (const l of pricing.locked || []) {
    if (!(l.gap > 0 && l.gap <= cap) || tried.has(l.offer.id)) continue;
    tried.add(l.offer.id);
    const item = addOnFor(quote.addOns, l.gap, cap);
    const add = item ? item.price : Math.ceil(l.gap);
    const bumped = { ...quote, price: r2(Number(quote.price) + add) };
    if (quote.fees && typeof quote.fees === 'object' && quote.price > 0) {
      bumped.fees = { ...quote.fees, taxes: r2((num(quote.fees.taxes) || 0) * (bumped.price / Number(quote.price))) };
    }
    const after = priceQuote(bumped, ctx);
    if (!after.available || !after.applied.some((a) => a.offer.id === l.offer.id)) continue;
    const extra = r2(after.final - pricing.final);
    if (extra >= add) continue; // the offer doesn't actually help
    out.push({ offer: l.offer, gap: l.gap, add, item, finalBefore: pricing.final, finalAfter: after.final, extra, free: extra <= 0, pricing: after });
  }
  return out.sort((a, b) => a.extra - b.extra || a.add - b.add).slice(0, 2);
}

/** Price, suggest and sort a list of quotes (cheapest first; options without a price go last). */
export function rankQuotes(quotes, ctx = {}) {
  const hasWhatIf = (ctx.cards || []).some((c) => c && c.owned === false);
  const rows = (quotes || []).filter(Boolean).map((quote) => {
    const pricing = priceQuote(quote, { ...ctx, whatIf: false });
    if (pricing.available && hasWhatIf) {
      const any = priceQuote(quote, { ...ctx, whatIf: true });
      if (any.available && any.card && any.final < pricing.final - 0.5) pricing.whatIf = { final: any.final, saving: r2(pricing.final - any.final), card: any.card, applied: any.applied };
    }
    return { quote, pricing, suggestions: addOnSuggestions(quote, pricing, { ...ctx, whatIf: false }), badges: [] };
  });
  rows.sort((a, b) => {
    if (a.pricing.available !== b.pricing.available) return a.pricing.available ? -1 : 1;
    if (!a.pricing.available) return (Number(b.quote.rating) || 0) - (Number(a.quote.rating) || 0);
    return a.pricing.final - b.pricing.final || (Number(b.quote.rating) || 0) - (Number(a.quote.rating) || 0);
  });
  const priced = rows.filter((r) => r.pricing.available);
  if (priced.length > 1) {
    priced[0].badges.push('cheapest');
    const mins = (r) => etaMinutes(r.quote.eta);
    const fastest = [...priced].sort((a, b) => mins(a) - mins(b))[0];
    if (fastest && mins(fastest) < Infinity && fastest !== priced[0]) fastest.badges.push('fastest');
    const top = [...priced].sort((a, b) => (Number(b.quote.rating) || 0) - (Number(a.quote.rating) || 0))[0];
    if (top && Number(top.quote.rating) >= 4 && top !== priced[0] && top !== fastest) top.badges.push('top-rated');
  }
  return rows;
}

/**
 * Why one priced option is cheaper than another (priceQuote results): the gap in final price split into item price,
 * fees and offers. The three parts add up to the gap (final = items + fees − saved); positive parts favour `best`.
 *   priceGap(cheapest, runnerUp) → { gap: 135.6, items: 172, fees: 22, offers: -58.4, main: 'items' }
 * main = the biggest part in `best`'s favour ('items' | 'fees' | 'offers'), or null when none is at least ₹1.
 * Null unless both options have a price.
 */
export function priceGap(best, other) {
  if (!best || !other || !best.available || !other.available) return null;
  const items = r2(other.items - best.items);
  const fees = r2(other.feesTotal - best.feesTotal);
  const offers = r2((best.saved || 0) - (other.saved || 0));
  const main = [['items', items], ['fees', fees], ['offers', offers]].filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1])[0];
  return { gap: r2(other.final - best.final), items, fees, offers, main: main ? main[0] : null };
}

/** "25–30 min" → 25; "Tomorrow 7–9 am" or "In 2 days" → Infinity (not comparable in minutes). */
export function etaMinutes(eta) {
  const m = /(\d+)\s*(?:(?:–|-|to)\s*\d+\s*)?(?:min|mins|minutes)\b/i.exec(String(eta || ''));
  if (m) return Number(m[1]);
  const h = /(\d+)\s*(?:(?:–|-|to)\s*\d+\s*)?(?:hr|hrs|hour|hours)\b/i.exec(String(eta || ''));
  return h ? Number(h[1]) * 60 : Infinity;
}

/** Plain-words summary of what was applied ("TRYNEW −₹120 · HDFC cashback ₹25"). */
export function appliedSummary(pricing) {
  if (!pricing || !pricing.applied || !pricing.applied.length) return '';
  return pricing.applied.map((a) => `${a.offer.code || a.offer.title}${a.instant ? ` −₹${Math.round(a.instant)}` : ''}${a.cashback ? ` · ₹${Math.round(a.cashback)} back` : ''}`).join(' · ');
}

const inr = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
/**
 * One offer in plain words, for "Understood: …" previews and coupon lists: "₹1,500 off on orders above ₹4,999",
 * "10% (up to ₹100) off with HDFC Bank credit cards", "Buy 1 Get 1 (up to ₹200 off)", "50% off the 2nd ticket",
 * "₹75 cashback with Amazon Pay".
 */
export function describeOffer(o) {
  const upTo = o.max ? ` (up to ${inr(o.max)})` : '';
  const what = o.type === 'bogo' ? `Buy 1 Get 1${o.max ? ` (up to ${inr(o.max)} off)` : ''}`
    : o.type === 'percent_nth' ? `${o.value}% off the ${o.nth === 3 ? '3rd' : '2nd'} ticket${upTo}`
      : o.type === 'free_delivery' ? 'free delivery'
        : o.type === 'cashback_percent' ? `${o.value}%${upTo} cashback`
          : o.type === 'cashback_flat' ? `${inr(o.value)} cashback`
            : o.type === 'percent' ? `${o.value}%${upTo} off` : `${inr(o.value)} off`;
  const wallet = o.payment ? (WALLETS.find((w) => w[1] === o.payment) || [])[2] || String(o.payment).replace('wallet:', '') : '';
  const cardName = o.card ? [o.card.bank, o.card.cardName].filter(Boolean).join(' ') || o.card.network || 'bank' : '';
  const who = o.card ? ` with ${cardName} ${o.card.type === 'debit' ? 'debit' : 'credit'} cards` : wallet ? ` with ${wallet}` : '';
  return `${what}${who}${o.minOrder ? ` on orders above ${inr(o.minOrder)}` : ''}${o.newUsersOnly ? ' (first order)' : ''}`;
}

/** Does a quote match a free-text query? Used for demo data and saved shares. */
export function matchesQuery(quote, query) {
  const words = lc(query).split(/[^a-z0-9]+/).filter((w) => w.length > 1);
  if (!words.length) return true;
  const hay = lc(`${quote.title} ${quote.store} ${quote.unit || ''}`);
  return words.every((w) => hay.includes(w) || (w.length > 4 && hay.includes(w.slice(0, -1))));
}

/** A quote the user typed in (or corrected). */
export function manualQuote({ platform, category, title, store, price, delivery, packaging, platformFee, taxes, other, offersText, link, qty }) {
  const p = pos(price);
  if (!p) return null;
  const anyFee = [delivery, packaging, platformFee, taxes, other].some((v) => num(v) != null);
  const offers = String(offersText || '').split(/\n|;|•/).map((s) => s.trim()).filter(Boolean)
    .map((s, i) => normalizeOffer({ id: `manual:${platform}:${i}:${s.slice(0, 30)}`, title: s, platform, source: 'user' })).filter(Boolean);
  return {
    id: `manual:${platform}:${Date.now().toString(36)}`, platform, category: category || platformById(platform).category, source: 'manual',
    title: String(title || 'Item').trim().slice(0, 120), store: String(store || '').trim().slice(0, 80) || null, storeId: null, itemId: null,
    qty: pos(qty) || 1, unit: null, price: r2(p), mrp: null,
    fees: anyFee ? { delivery: num(delivery) || 0, packaging: num(packaging) || 0, platform: num(platformFee) || 0, taxes: num(taxes) || 0, other: num(other) || 0 } : null,
    feesExact: anyFee, offers, addOns: [], rating: null, eta: null, distanceKm: null, veg: null, image: null,
    link: link || null, capturedAt: new Date().toISOString(), note: '',
  };
}
