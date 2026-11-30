import { eq, ok } from './assert.js';
import { parseValidUntil, priceQuote, compareAll, FEE_MODELS, capFor } from '../public/js/core/deals.js';
import { APPS, CARDS, COUPON_PATTERNS } from '../public/js/core/deal-catalog.js';

const tests = [
  { name: 'FEE_MODELS has food, groceries, movies, shopping', fn() {
    ok(FEE_MODELS.food && FEE_MODELS.groceries && FEE_MODELS.movies && FEE_MODELS.shopping);
  } },
  { name: 'APPS has 14 apps', fn() { eq(APPS.length, 14); } },
  { name: 'CARDS has 15 cards', fn() { eq(CARDS.length, 15); } },
  { name: 'COUPON_PATTERNS matches code, flat, percent, minSpend', fn() {
    ok(COUPON_PATTERNS.code.test('Use code SAVE50'));
    ok(COUPON_PATTERNS.flat.test('Flat ₹100 off'));
    ok(COUPON_PATTERNS.percent.test('20% off up to ₹150'));
    ok(COUPON_PATTERNS.minSpend.test('Min order ₹299'));
  } },
  { name: 'parseValidUntil: ISO date', fn() {
    eq(parseValidUntil('Valid till 2026-12-31'), '2026-12-31');
  } },
  { name: 'parseValidUntil: DD/MM/YYYY', fn() {
    eq(parseValidUntil('Expires 15/12/2026'), '2026-12-15');
  } },
  { name: 'parseValidUntil: 30 Nov', fn() {
    eq(parseValidUntil('Valid till 30 Nov 2026'), '2026-11-30');
  } },
  { name: 'parseValidUntil: today only', fn() {
    eq(parseValidUntil('Valid today only', new Date('2026-11-30T10:00:00Z')), '2026-11-30');
  } },
  { name: 'parseValidUntil: valid for 3 days', fn() {
    eq(parseValidUntil('Valid for 3 days', new Date('2026-11-27T10:00:00Z')), '2026-11-30');
  } },
  { name: 'parseValidUntil: null on no date', fn() {
    eq(parseValidUntil('No expiry mentioned'), null);
  } },
  { name: 'priceQuote: flat coupon', fn() {
    const q = priceQuote({ app: 'swiggy', category: 'food', price: 300, qty: 1, coupons: [{ type: 'flat', value: 100, minSpend: 250 }] });
    eq(q.couponDiscount, 100);
    eq(q.payNow, 300 + q.fees - 100);
  } },
  { name: 'priceQuote: percent coupon with max cap', fn() {
    const q = priceQuote({ app: 'zomato', category: 'food', price: 500, qty: 1, coupons: [{ type: 'percent', value: 50, max: 120 }] });
    eq(q.couponDiscount, 120);
  } },
  { name: 'priceQuote: minSpend not met -> 0 discount', fn() {
    const q = priceQuote({ app: 'swiggy', category: 'food', price: 200, qty: 1, coupons: [{ type: 'flat', value: 100, minSpend: 300 }] });
    eq(q.couponDiscount, 0);
  } },
  { name: 'priceQuote: bogo movie tickets (2 tickets)', fn() {
    const q = priceQuote({ app: 'bookmyshow', category: 'movies', price: 300, qty: 2 }, { cards: [CARDS.find((c) => c.id === 'indusind_legend')] });
    eq(q.cardDiscount, 200);
  } },
  { name: 'priceQuote: bogo requires qty >= 2', fn() {
    const q = priceQuote({ app: 'bookmyshow', category: 'movies', price: 300, qty: 1 }, { cards: [CARDS.find((c) => c.id === 'indusind_legend')] });
    eq(q.cardDiscount, 0);
  } },
  { name: 'priceQuote: percent_nth (25% off 2nd ticket)', fn() {
    const q = priceQuote({ app: 'bookmyshow', category: 'movies', price: 400, qty: 2 }, { cards: [CARDS.find((c) => c.id === 'icici_coral')] });
    eq(q.cardDiscount, 100);
  } },
  { name: 'priceQuote: minQty enforced', fn() {
    const q = priceQuote({ app: 'swiggy', category: 'food', price: 200, qty: 1, coupons: [{ type: 'flat', value: 50, minQty: 2 }] });
    eq(q.couponDiscount, 0);
  } },
  { name: 'capFor: trims cashback when cap exhausted', fn() {
    const swiggyCard = CARDS.find((c) => c.id === 'hdfc_swiggy');
    eq(capFor({ ...swiggyCard.rewards[0], cardId: 'hdfc_swiggy' }, { hdfc_swiggy: 1500 }), 0);
    const q = priceQuote({ app: 'swiggy', category: 'food', price: 300, qty: 1 }, { cards: [swiggyCard], cardUsage: { hdfc_swiggy: 1500 } });
    eq(q.cashback, 0);
    eq(q.capped, true);
    ok(q.capNote && q.capNote.includes('used up'));
  } },
  { name: 'priceQuote: minSpend on card reward', fn() {
    const sapphiro = CARDS.find((c) => c.id === 'icici_sapphiro');
    const qLow = priceQuote({ app: 'bookmyshow', category: 'movies', price: 300, qty: 2 }, { cards: [sapphiro], cardSpend: { icici_sapphiro: 10000 } });
    eq(qLow.cardDiscount, 0);
    const qOk = priceQuote({ app: 'bookmyshow', category: 'movies', price: 300, qty: 2 }, { cards: [sapphiro], cardSpend: { icici_sapphiro: 30000 } });
    eq(qOk.cardDiscount, 300);
  } },
  { name: 'compareAll sorts lowest effectivePrice first', fn() {
    const res = compareAll([
      { app: 'zomato', category: 'food', price: 350 },
      { app: 'swiggy', category: 'food', price: 250 },
    ]);
    eq(res[0].app, 'swiggy');
    eq(res[1].app, 'zomato');
  } },
];

export default { name: 'deals', tests };
