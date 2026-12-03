// QA fixes in the main money app: compact amounts never round up into "100K" / "100L" (they move to the next
// unit, ₹1L / ₹1Cr), the month report names a single unusual payment plainly, and Recent activity's short day labels.
import { eq, ok } from './assert.js';
import { money, setCurrency } from '../public/js/lib/format.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { monthReport } from '../public/js/core/reports.js';
import { periodFor, fmtRelativeShort } from '../public/js/lib/dates.js';

let n = 0;
const { categories } = seedCategoriesAndRules(() => `qm${++n}`);
const C = Object.fromEntries(categories.map((c) => [c.key, c.id]));
const tx = (date, amount, merchant, catKey) => ({ id: `qt${++n}`, date, time: null, amount, type: 'expense', category_id: C[catKey], merchant, account_id: 'bank', to_account_id: null });
const compact = (v) => money(v, { compact: true });

/** Four ~₹400 café payments in September, then October's ₹2,000 there stands out (plus any extra rows). */
function cafeState(extra = []) {
  const txs = [['2026-09-01', 400], ['2026-09-08', 420], ['2026-09-15', 380], ['2026-09-22', 410]].map(([d, a]) => tx(d, a, 'Cafe', 'eating_out'));
  txs.push(tx('2026-10-05', 2000, 'Cafe', 'eating_out'), ...extra);
  return { profile: { month_start_day: 1 }, categories, accounts: [], bills: [], transactions: txs };
}

const tests = [
  { name: 'compact money: rounding up moves to the next Indian unit (₹1K, ₹1L, ₹1Cr), never "₹1000", "₹100K" or "₹100L"', fn() {
    setCurrency('INR', 'en-IN');
    eq([compact(999.4), compact(999.6), compact(4500), compact(99499), compact(99500), compact(99999), compact(125000)],
      ['₹999', '₹1K', '₹4.5K', '₹99K', '₹1L', '₹1L', '₹1.25L']);
    eq([compact(1250000), compact(9994999), compact(9995000), compact(9999999), compact(15500000), compact(-99999)],
      ['₹12.5L', '₹99.9L', '₹1Cr', '₹1Cr', '₹1.55Cr', '\u2212₹1L']);
  } },
  { name: 'compact money: other currencies move up to M / B the same way', fn() {
    setCurrency('USD', 'en-US');
    try {
      eq([compact(999.6), compact(99999), compact(999999), compact(999999999), compact(2.5e9)], ['$1K', '$100K', '$1M', '$1B', '$2.5B']);
    } finally {
      setCurrency('INR', 'en-IN');
    }
  } },
  { name: 'month report: one unusual payment is named plainly, several name the biggest', fn() {
    setCurrency('INR', 'en-IN');
    const oct = periodFor('2026-10-10', 1);
    const one = monthReport(cafeState(), oct, '2026-11-15');
    eq(one.unusual.length, 1);
    ok(one.watch.includes('One unusual payment: ₹2,000 at Cafe.'), `watch: ${JSON.stringify(one.watch)}`);
    const two = monthReport(cafeState([tx('2026-10-07', 25000, 'Tanishq', 'shopping')]), oct, '2026-11-15');
    eq(two.unusual.length, 2);
    ok(two.watch.includes('2 unusual payments — the biggest was ₹25,000 at Tanishq.'), `watch: ${JSON.stringify(two.watch)}`);
  } },
  { name: 'short relative day for Recent activity: Today, Yesterday, weekday, then the date', fn() {
    const today = '2026-12-04'; // a Friday
    eq([fmtRelativeShort('2026-12-04', today), fmtRelativeShort('2026-12-03', today), fmtRelativeShort('2026-12-02', today), fmtRelativeShort('2026-11-28', today)],
      ['Today', 'Yesterday', 'Wed', 'Sat']);
    eq([fmtRelativeShort('2026-11-27', today), fmtRelativeShort('2025-12-30', '2026-01-10'), fmtRelativeShort('2026-12-06', today)], ['27 Nov', '30 Dec 2025', '6 Dec']);
  } },
];

export default { name: 'qa-money', tests };
