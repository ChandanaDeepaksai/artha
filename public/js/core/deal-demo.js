// Deterministic demo data for Deals: sample comparisons, price history, picks & transactions.
import { compareAll } from './deals.js';
import { DEMO_GROCERIES } from './basket.js';

export const DEMO_PICKS = [
  { id: 'pk1', app: 'swiggy', title: 'Mushroom Biryani', payNow: 268, effectivePrice: 241, saved: 85, vsNextBest: 42, date: '2026-11-24', ts: Date.parse('2026-11-24T13:10:00+05:30') },
  { id: 'pk2', app: 'zepto', title: 'Weekly Groceries', payNow: 412, effectivePrice: 412, saved: 64, vsNextBest: 31, date: '2026-11-26', ts: Date.parse('2026-11-26T18:20:00+05:30') },
  { id: 'pk3', app: 'bookmyshow', title: 'Movie Tickets (2)', payNow: 460, effectivePrice: 460, saved: 200, vsNextBest: 150, date: '2026-11-28', ts: Date.parse('2026-11-28T19:00:00+05:30') },
];

export const DEMO_TRANSACTIONS = [
  { id: 'dt1', type: 'expense', merchant: 'Bundl Technologies (Swiggy)', amount: 268, date: '2026-11-24', ts: Date.parse('2026-11-24T13:25:00+05:30'), category_id: 'eating_out' },
  { id: 'dt2', type: 'expense', merchant: 'KiranaKart Zepto', amount: 412, date: '2026-11-26', ts: Date.parse('2026-11-26T18:35:00+05:30'), category_id: 'groceries' },
  { id: 'dt3', type: 'expense', merchant: 'Bigtree Entertainment', amount: 460, date: '2026-11-28', ts: Date.parse('2026-11-28T19:15:00+05:30'), category_id: 'entertainment' },
];

export function getDemoDeals(category = 'food', ctx = {}) {
  if (category === 'movies') {
    return compareAll([
      { app: 'bookmyshow', category: 'movies', title: 'Pushpa 2 (2 tickets)', price: 300, qty: 2 },
      { app: 'district', category: 'movies', title: 'Pushpa 2 (2 tickets)', price: 300, qty: 2 },
    ], ctx);
  }
  if (category === 'groceries') {
    const m = DEMO_GROCERIES.milk;
    return compareAll([
      { app: 'zepto', category: 'groceries', title: m.name, price: m.zepto, qty: 1 },
      { app: 'bigbasket', category: 'groceries', title: m.name, price: m.bigbasket, qty: 1 },
      { app: 'instamart', category: 'groceries', title: m.name, price: m.instamart, qty: 1 },
      { app: 'blinkit', category: 'groceries', title: m.name, price: m.blinkit, qty: 1 },
    ], ctx);
  }
  return compareAll([
    { app: 'swiggy', category: 'food', title: 'Mushroom Biryani', price: 289, qty: 1, coupons: [{ code: 'TREAT125', type: 'flat', value: 125, minSpend: 299 }] },
    { app: 'zomato', category: 'food', title: 'Mushroom Biryani', price: 295, qty: 1, coupons: [{ code: 'ZOMSAVE', type: 'flat', value: 75, minSpend: 249 }] },
  ], ctx);
}

export function demoPriceHistory(key = 'mushroom-biryani') {
  const base = key.includes('milk') ? 58 : key.includes('movie') ? 520 : 275;
  return [
    { date: '2026-10-15', price: base + 12 },
    { date: '2026-10-28', price: base + 5 },
    { date: '2026-11-08', price: base - 4 },
    { date: '2026-11-18', price: base + 8 },
    { date: '2026-11-25', price: base },
  ];
}
