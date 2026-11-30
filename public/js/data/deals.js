// Deals data store & helpers: pricing context, coupons, picks, usuals, watches, alerts,
// membership overrides, offer SMS toggle, and assistant context.
import { useState, useEffect, useMemo } from '../lib/ui.js';
import { useStore, updateSettings, toast } from './store.js';
import { CARDS, COUPON_PATTERNS } from '../core/deal-catalog.js';
import { parseValidUntil } from '../core/deals.js';
import {
  rewardUsage, cardAdvice, membershipValue, matchPicks, savingsSummary, itemKey, priceStats,
} from '../core/deal-insights.js';
import { getDemoDeals, demoPriceHistory, DEMO_PICKS, DEMO_TRANSACTIONS } from '../core/deal-demo.js';

const LS_KEY = 'artha_deals_v2';

function readLocal() {
  try {
    if (typeof localStorage === 'undefined') return {};
    return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function writeLocal(patch) {
  try {
    if (typeof localStorage === 'undefined') return;
    const cur = readLocal();
    localStorage.setItem(LS_KEY, JSON.stringify({ ...cur, ...patch }));
  } catch { /* ignore */ }
}

/**
 * Parse a pasted coupon/promo SMS or text into a structured coupon object.
 */
export function parseCouponText(text = '', appHint = null) {
  const s = String(text || '').trim();
  if (!s) return null;
  const codeM = COUPON_PATTERNS.code.exec(s) || /\b([A-Z0-9]{5,14})\b/.exec(s);
  const flatM = COUPON_PATTERNS.flat.exec(s);
  const pctM = COUPON_PATTERNS.percent.exec(s);
  const minM = COUPON_PATTERNS.minSpend.exec(s);
  const validUntil = parseValidUntil(s);

  let app = appHint;
  if (!app) {
    if (/swiggy/i.test(s)) app = 'swiggy';
    else if (/zomato/i.test(s)) app = 'zomato';
    else if (/blinkit/i.test(s)) app = 'blinkit';
    else if (/zepto/i.test(s)) app = 'zepto';
    else if (/bigbasket/i.test(s)) app = 'bigbasket';
    else if (/amazon/i.test(s)) app = 'amazon';
    else if (/flipkart/i.test(s)) app = 'flipkart';
    else if (/myntra/i.test(s)) app = 'myntra';
    else if (/bookmyshow/i.test(s)) app = 'bookmyshow';
  }

  const type = pctM ? 'percent' : 'flat';
  const value = pctM ? Number(pctM[1]) : flatM ? Number(flatM[1].replace(/,/g, '')) : 0;
  const max = pctM && pctM[2] ? Number(pctM[2]) : null;
  const minSpend = minM ? Number(minM[1] || minM[2]) : 0;

  return {
    id: `cpn_${Date.now()}`,
    app: app || 'swiggy',
    code: codeM ? codeM[1].toUpperCase() : 'SAVE',
    type,
    value,
    max,
    minSpend,
    validUntil,
    raw: s,
  };
}

export function pricingContext(state = {}, extra = {}) {
  const txns = state.transactions && state.transactions.length ? state.transactions : DEMO_TRANSACTIONS;
  const cards = extra.cards || CARDS.slice(0, 4);
  const cardUsage = rewardUsage(txns, cards);
  const cardSpend = {};
  for (const [k, v] of Object.entries(cardUsage)) cardSpend[k] = v.spend;
  const local = readLocal();
  const coupons = [...(local.coupons || []), ...(extra.coupons || [])];
  return {
    cards,
    cardUsage,
    cardSpend,
    coupons,
    memberships: extra.memberships || local.memberships || {},
  };
}

export function addPick(pick) {
  const local = readLocal();
  const picks = [
    { ...pick, id: pick.id || `pk_${Date.now()}`, ts: pick.ts || Date.now(), date: pick.date || new Date().toISOString().slice(0, 10) },
    ...(local.picks || []),
  ].slice(0, 60);
  writeLocal({ picks });
  return picks;
}

export function dealSavings(state = {}) {
  const local = readLocal();
  const picks = local.picks && local.picks.length ? local.picks : DEMO_PICKS;
  const txns = state.transactions && state.transactions.length ? state.transactions : DEMO_TRANSACTIONS;
  const matched = matchPicks(picks, txns);
  return { ...savingsSummary(matched), matched };
}

export function addUsual(usual) {
  const local = readLocal();
  const usuals = [{ ...usual, id: usual.id || `us_${Date.now()}` }, ...(local.usuals || [])].slice(0, 30);
  writeLocal({ usuals });
  return usuals;
}

export async function importUsualsFromSwiggy() {
  try {
    const r = await fetch('/api/deals?action=usuals');
    if (!r.ok) return [];
    const data = await r.json();
    const list = Array.isArray(data.usuals) ? data.usuals : [];
    for (const u of list) addUsual(u);
    return list;
  } catch {
    return [];
  }
}

export function checkUsual(usual, ctx = {}) {
  const quotes = getDemoDeals(usual.category || 'food', ctx);
  const best = quotes[0];
  return {
    ...usual,
    bestApp: best ? best.app : usual.app,
    bestPrice: best ? best.effectivePrice : usual.price,
    saving: best && usual.price ? Math.max(0, usual.price - best.effectivePrice) : 0,
  };
}

export function setMembershipPrice(planId, price) {
  const local = readLocal();
  const membershipPrices = { ...(local.membershipPrices || {}), [planId]: Number(price) };
  writeLocal({ membershipPrices });
  return membershipPrices;
}

export async function setOfferSms(enabled) {
  writeLocal({ offerSms: !!enabled });
  if (typeof window !== 'undefined' && window.ArthaAndroid && typeof window.ArthaAndroid.setOfferSms === 'function') {
    await window.ArthaAndroid.setOfferSms(!!enabled);
  }
  return !!enabled;
}

export function dealsAssistantContext(state = {}) {
  const ctx = pricingContext(state);
  const sav = dealSavings(state);
  const txns = state.transactions && state.transactions.length ? state.transactions : DEMO_TRANSACTIONS;
  const advice = cardAdvice(txns, ctx.cards, CARDS);
  const local = readLocal();
  const memberships = membershipValue(txns, local.membershipPrices || {}, ctx.cards);
  return {
    savings: { count: sav.count, saved: sav.saved, vsNextBest: sav.vsNextBest },
    bestCards: advice.perApp.slice(0, 4).map((a) => ({ app: a.app, card: a.bestOwned?.name || null, monthlySpend: a.monthlySpend })),
    missingCards: advice.missingCards.slice(0, 3).map((m) => ({ card: m.card.name, extraAnnual: m.extraAnnual })),
    memberships: memberships.map((m) => ({ name: m.name, worthIt: m.worthIt, net: m.net })),
    couponsCount: (local.coupons || []).length,
    watchesCount: (local.watches || []).length,
    usualsCount: (local.usuals || []).length,
  };
}

export function useDealsData() {
  const state = useStore();
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((t) => t + 1);
  const local = useMemo(() => readLocal(), [tick]);

  const ctx = useMemo(() => pricingContext(state), [state, tick]);
  const savings = useMemo(() => dealSavings(state), [state, tick]);
  const txns = state.transactions && state.transactions.length ? state.transactions : DEMO_TRANSACTIONS;
  const advice = useMemo(() => cardAdvice(txns, ctx.cards, CARDS), [txns, ctx.cards]);
  const memberships = useMemo(() => membershipValue(txns, local.membershipPrices || {}, ctx.cards), [txns, local.membershipPrices, ctx.cards]);

  const addCoupon = (c) => {
    const cur = readLocal().coupons || [];
    writeLocal({ coupons: [c, ...cur].slice(0, 50) });
    refresh();
  };
  const addWatch = (w) => {
    const cur = readLocal().watches || [];
    writeLocal({ watches: [{ ...w, id: `wt_${Date.now()}` }, ...cur].slice(0, 30) });
    refresh();
  };

  return {
    ctx,
    savings,
    advice,
    memberships,
    coupons: local.coupons || [],
    watches: local.watches || [],
    alerts: local.alerts || [],
    usuals: local.usuals || [],
    offerSms: !!local.offerSms,
    addCoupon,
    addWatch,
    refresh,
    priceStatsFor: (name, price) => priceStats(demoPriceHistory(itemKey(name)), price),
  };
}
