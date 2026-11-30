import { eq, ok } from './assert.js';
import {
  platformOfTransaction, rewardPeriod, rewardUsage, cardAdvice,
  MEMBERSHIP_PLANS, membershipValue, matchPicks, savingsSummary, itemKey, priceStats,
} from '../public/js/core/deal-insights.js';
import { CARDS } from '../public/js/core/deal-catalog.js';

const tests = [
  { name: 'platformOfTransaction: Swiggy & Bundl Technologies', fn() {
    eq(platformOfTransaction({ merchant: 'Bundl Technologies' }), 'swiggy');
    eq(platformOfTransaction({ merchant: 'Swiggy Instamart' }), 'instamart');
  } },
  { name: 'platformOfTransaction: strips co-brand card name', fn() {
    eq(platformOfTransaction({ merchant: 'Swiggy HDFC Bank Card' }), null);
  } },
  { name: 'platformOfTransaction: BookMyShow & Bigtree', fn() {
    eq(platformOfTransaction({ merchant: 'Bigtree Entertainment' }), 'bookmyshow');
  } },
  { name: 'platformOfTransaction: Blinkit, Zepto, BigBasket, Ola', fn() {
    eq(platformOfTransaction({ merchant: 'Blink Commerce' }), 'blinkit');
    eq(platformOfTransaction({ merchant: 'KiranaKart' }), 'zepto');
    eq(platformOfTransaction({ merchant: 'Innovative Retail' }), 'bigbasket');
    eq(platformOfTransaction({ merchant: 'ANI Technologies' }), 'ola');
  } },
  { name: 'rewardPeriod: calendar month', fn() {
    const p = rewardPeriod({ cycle: 'calendar' }, '2026-11-15');
    eq(p.start, '2026-11-01');
    eq(p.end, '2026-11-30');
  } },
  { name: 'rewardPeriod: billing cycle (due_day 23 -> day 3)', fn() {
    const p = rewardPeriod({ cycle: 'billing', due_day: 23 }, '2026-11-15');
    eq(p.start, '2026-11-03');
  } },
  { name: 'rewardPeriod: quarterly', fn() {
    const p = rewardPeriod({ cycle: 'quarterly' }, '2026-11-15');
    eq(p.start, '2026-10-01');
    eq(p.end, '2026-12-31');
  } },
  { name: 'rewardUsage: sums cashback in period', fn() {
    const card = CARDS.find((c) => c.id === 'hdfc_swiggy');
    const txns = [{ type: 'expense', merchant: 'Swiggy', amount: 1000, date: '2026-11-15' }];
    const u = rewardUsage(txns, [card], '2026-11-20');
    eq(u.hdfc_swiggy.used, 100);
    eq(u.hdfc_swiggy.remaining, 1400);
  } },
  { name: 'cardAdvice: recommends best owned & missing cards', fn() {
    const owned = [CARDS.find((c) => c.id === 'hdfc_millennia')];
    const txns = Array.from({ length: 6 }, () => ({ type: 'expense', merchant: 'Swiggy', amount: 2000, date: '2026-11-10' }));
    const adv = cardAdvice(txns, owned, CARDS);
    ok(adv.perApp.length > 0);
    eq(adv.perApp[0].app, 'swiggy');
    ok(adv.missingCards.some((m) => m.card.id === 'hdfc_swiggy'));
  } },
  { name: 'MEMBERSHIP_PLANS has 6 plans', fn() { eq(MEMBERSHIP_PLANS.length, 6); } },
  { name: 'membershipValue: worth it with enough orders', fn() {
    const txns = Array.from({ length: 12 }, () => ({ type: 'expense', merchant: 'Swiggy', amount: 300, date: '2026-11-10' }));
    const res = membershipValue(txns);
    const swOne = res.find((r) => r.id === 'swiggy_one');
    eq(swOne.worthIt, true);
  } },
  { name: 'membershipValue: custom price override', fn() {
    const txns = [{ type: 'expense', merchant: 'Zomato', amount: 300, date: '2026-11-10' }];
    const res = membershipValue(txns, { zomato_gold: 19 });
    const zg = res.find((r) => r.id === 'zomato_gold');
    eq(zg.price, 19);
    eq(zg.worthIt, true);
  } },
  { name: 'matchPicks: matches same family within window & tolerance', fn() {
    const picks = [{ id: 'p1', app: 'instamart', payNow: 400, saved: 50, ts: 1000000 }];
    const txns = [{ id: 't1', type: 'expense', merchant: 'Bundl Technologies', amount: 410, ts: 1000000 + 600000 }];
    const m = matchPicks(picks, txns);
    eq(m[0].matched, true);
    eq(m[0].overpaid, true);
  } },
  { name: 'matchPicks: rejects outside time window', fn() {
    const picks = [{ id: 'p1', app: 'swiggy', payNow: 400, ts: 1000000 }];
    const txns = [{ id: 't1', type: 'expense', merchant: 'Swiggy', amount: 400, ts: 1000000 + 4 * 3600000 }];
    const m = matchPicks(picks, txns);
    eq(m[0].matched, false);
  } },
  { name: 'savingsSummary: totals matched picks', fn() {
    const s = savingsSummary([
      { matched: true, saved: 80, vsNextBest: 40, overpaid: false },
      { matched: false, saved: 100, vsNextBest: 50, overpaid: false },
    ]);
    eq(s.count, 1);
    eq(s.saved, 80);
    eq(s.vsNextBest, 40);
  } },
  { name: 'itemKey normalises names', fn() {
    eq(itemKey('Mushroom Biryani (Full)'), 'mushroom-biryani-full');
  } },
  { name: 'priceStats: median and below-usual badge', fn() {
    const st = priceStats([{ price: 300 }, { price: 310 }, { price: 320 }], 260);
    eq(st.median, 310);
    ok(st.badge && st.badge.includes('below your usual'));
  } },
  { name: 'priceStats: above-usual badge', fn() {
    const st = priceStats([{ price: 200 }, { price: 210 }, { price: 220 }], 260);
    ok(st.badge && st.badge.includes('above usual'));
  } },
  { name: 'priceStats: empty history', fn() {
    const st = priceStats([]);
    eq(st.median, null);
    eq(st.badge, null);
  } },
];

export default { name: 'deal-insights', tests };
