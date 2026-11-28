// Tests for the Reports maths: month in review, year at a glance, unusual spends, habits and CSV.
import { eq, ok, near } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { monthReport, yearOverview, unusualSpends, spendingHabits, monthReportCsv } from '../public/js/core/reports.js';
import { periodFor } from '../public/js/lib/dates.js';
import { byId } from '../public/js/lib/util.js';
import { setCurrency } from '../public/js/lib/format.js';

let n = 0;
const { categories: seeded } = seedCategoriesAndRules(() => `rc${++n}`);
const categories = seeded.map((c) => ({ ...c, monthly_limit: c.key === 'groceries' ? 10000 : c.key === 'shopping' ? 6000 : null }));
const C = Object.fromEntries(categories.map((c) => [c.key, c.id]));
const catMap = byId(categories);
const tx = (date, amount, type, catKey, merchant, extra = {}) => ({ id: `rt${++n}`, date, time: null, amount, type, category_id: catKey ? C[catKey] : null, merchant, account_id: 'bank', to_account_id: null, ...extra });

/** Jul–Sep: ₹1L salary, groceries 10k/12k/8k, shopping 5k/3k/7k. October: a raise, a shopping spree, a refund and a SIP. */
function reportState(extra = []) {
  const txs = [];
  for (const [m, g, s] of [['07', 10000, 5000], ['08', 12000, 3000], ['09', 8000, 7000]]) {
    txs.push(tx(`2026-${m}-01`, 100000, 'income', 'salary', 'Acme'), tx(`2026-${m}-04`, g, 'expense', 'groceries', 'BigBasket'), tx(`2026-${m}-12`, s, 'expense', 'shopping', 'Myntra'));
  }
  txs.push(
    tx('2026-10-01', 110000, 'income', 'salary', 'Acme'),
    tx('2026-10-04', 9000, 'expense', 'groceries', 'BigBasket'),
    tx('2026-10-12', 15000, 'expense', 'shopping', 'Myntra'),
    tx('2026-10-14', 1000, 'income', 'shopping', 'Myntra refund'),
    tx('2026-10-10', 20000, 'transfer', 'invest', 'Groww SIP', { to_account_id: 'mf' }),
  );
  return { profile: { month_start_day: 1 }, categories, accounts: [], bills: [], transactions: [...txs, ...extra] };
}
const OCT = periodFor('2026-10-10', 1);

const tests = [
  { name: 'month report: totals treat refunds and transfers like the rest of Artha', fn() {
    setCurrency('INR', 'en-IN');
    const r = monthReport(reportState(), OCT, '2026-11-15');
    eq([r.label, r.partial, r.income, r.spend, r.saved, r.count], ['October 2026', false, 110000, 23000, 87000, 2]);
    near(r.rate, 87000 / 110000, 1e-9);
    eq([r.prev.label, r.prev.spend, r.prev.income], ['September 2026', 15000, 100000]);
    eq([r.avg.months, r.avg.spend, r.avg.income, r.avg.saved], [3, 15000, 100000, 85000]);
  } },
  { name: 'month report: deltas vs previous period and the 3-period average', fn() {
    const d = monthReport(reportState(), OCT, '2026-11-15').deltas;
    near(d.spendVsPrev, 23000 / 15000 - 1, 1e-9);
    near(d.incomeVsPrev, 0.1, 1e-9);
    eq([d.savedVsPrev, d.savedVsAvg], [2000, 2000]);
    near(d.spendVsAvg, 23000 / 15000 - 1, 1e-9);
    near(d.incomeVsAvg, 0.1, 1e-9);
    near(d.rateVsAvg, 87000 / 110000 - 0.85, 1e-9);
  } },
  { name: 'month report: category change table, budgets hit/missed, merchants and largest', fn() {
    const r = monthReport(reportState(), OCT, '2026-11-15');
    const [shop, groc] = r.categories;
    eq([shop.name, shop.value, shop.avg, shop.prev, shop.change, shop.count], ['Shopping', 14000, 5000, 7000, 9000, 1]);
    near(shop.changePct, 1.8, 1e-9);
    near(shop.share, 14000 / 23000, 1e-9);
    eq([groc.name, groc.value, groc.avg, groc.change], ['Food & Groceries', 9000, 10000, -1000]);
    eq([r.budgets.over.map((b) => b.name), r.budgets.within.map((b) => b.name)], [['Shopping'], ['Food & Groceries']]);
    eq(r.merchants.map((m) => [m.merchant, m.total]), [['Myntra', 15000], ['BigBasket', 9000]]);
    eq(r.largest.map((t) => t.amount), [15000, 9000]);
    eq(r.unusual, []);
  } },
  { name: 'month report: wins and watch-outs are short, data-backed sentences', fn() {
    const r = monthReport(reportState(), OCT, '2026-11-15');
    eq(r.wins, ['You saved 79% of your income — above the 20% rule of thumb.', 'Income was 10% higher than usual.']);
    eq(r.watch, ['Spending was 53% above your 3-period average.', 'Shopping was ₹9,000 above usual (+180%).', 'Over budget on Shopping (₹14,000 of ₹6,000).']);
  } },
  { name: 'month report: a partial period compares spending to the same day and the average pace', fn() {
    const r = monthReport(reportState(), OCT, '2026-10-15');
    eq([r.partial, r.elapsed, r.prevToDate.spend], [true, 15, 15000]);
    near(r.deltas.spendVsPrev, 23000 / 15000 - 1, 1e-9);
    near(r.deltas.spendVsAvg, 23000 / (15000 * 15 / 31) - 1, 1e-9);
    eq([r.deltas.incomeVsPrev, r.deltas.savedVsPrev, r.deltas.incomeVsAvg, r.deltas.rateVsAvg], [null, null, null, null]);
    ok(!r.wins.some((w) => /saved \d+% of your income/.test(w)), 'no savings-rate verdict mid-period');
    const empty = monthReport({ categories, transactions: [] }, OCT, '2026-11-15');
    eq([empty.spend, empty.income, empty.rate, empty.avg.months, empty.deltas.spendVsAvg, empty.categories, empty.wins, empty.watch], [0, 0, null, 0, null, [], [], []]);
  } },
  { name: 'unusual spends: merchant outlier, big first-time merchant, category new high', fn() {
    const txs = [
      ...[['2026-09-01', 400], ['2026-09-08', 420], ['2026-09-15', 380], ['2026-09-22', 410]].map(([d, a]) => tx(d, a, 'expense', 'eating_out', 'Cafe')),
      ...[['2026-09-02', 200, 'Uber'], ['2026-09-09', 250, 'Ola'], ['2026-09-16', 220, 'Rapido'], ['2026-09-23', 180, 'Namma Yatri']].map(([d, a, m]) => tx(d, a, 'expense', 'transport', m)),
      ...['2026-09-03', '2026-09-10', '2026-09-17'].map((d) => tx(d, 20, 'expense', 'misc', 'Chai')),
      tx('2026-10-05', 2000, 'expense', 'eating_out', 'Cafe'), // > max(3 × 405, 405 + 4 × 10) = 1,215
      tx('2026-10-06', 1100, 'expense', 'eating_out', 'Cafe'), // < 1,230 with the new sample
      tx('2026-10-07', 25000, 'expense', 'shopping', 'Tanishq'), // first time, big
      tx('2026-10-08', 500, 'expense', 'misc', 'Chai'), // 25× but under ₹1,000
      tx('2026-10-09', 1800, 'expense', 'transport', 'HP Petrol'), // first fuel: new high for the category
      tx('2026-11-09', 1700, 'expense', 'transport', 'Shell'), // fuel again: not a new high
      tx('2026-10-20', 60000, 'transfer', 'invest', 'Zerodha'), // transfers never count
    ];
    const u = unusualSpends(txs, { from: '2026-10-01', to: '2026-10-31', catMap });
    eq(u.map((x) => [x.tx.merchant, x.kind]), [['Tanishq', 'new'], ['Cafe', 'merchant'], ['HP Petrol', 'new']]);
    eq(u[1].typical, 405);
    eq(u[1].reason, '4.9× your usual ₹405 at Cafe');
    eq(u[0].reason, 'First payment to Tanishq (Shopping)');
    eq(u[2].reason, 'First payment to HP Petrol — 8.6× your typical Transport & Fuel payment (₹210)');
    eq(unusualSpends(txs, { from: '2026-11-01', to: '2026-11-30', catMap }), []);
    eq(unusualSpends([], {}), []);
  } },
  { name: 'year overview: rows, totals, best/worst and the category × period matrix', fn() {
    const y = yearOverview(reportState(), '2026-11-15', 4);
    eq(y.rows.map((r) => [r.label, r.spend, r.saved, r.hasData, r.isCurrent]), [['Aug 26', 15000, 85000, true, false], ['Sep 26', 15000, 85000, true, false], ['Oct 26', 23000, 87000, true, false], ['Nov 26', 0, 0, false, true]]);
    eq([y.totals.income, y.totals.spend, y.totals.saved, y.average.months], [310000, 53000, 257000, 3]);
    eq([y.best.label, y.worst.label, y.peakSpend.label, y.lowSpend.label], ['Oct 26', 'Aug 26', 'Oct 26', 'Aug 26']);
    eq(y.matrix.cats.map((c) => [c.name, c.total]), [['Food & Groceries', 29000], ['Shopping', 24000]]);
    eq([y.matrix.values[0], y.matrix.values[1], y.matrix.max, y.matrix.labels.length], [[12000, 8000, 9000, 0], [3000, 7000, 14000, 0], 14000, 4]);
  } },
  { name: 'year overview: salary-day periods (start day 25) split months correctly', fn() {
    const s = { profile: { month_start_day: 25 }, categories, transactions: [tx('2026-11-24', 500, 'expense', 'groceries', 'Zepto'), tx('2026-11-26', 700, 'expense', 'groceries', 'Zepto')] };
    const y = yearOverview(s, '2026-11-28', 2);
    eq(y.rows.map((r) => [r.period.start, r.spend, r.longLabel]), [['2026-10-25', 500, '25 Oct – 24 Nov'], ['2026-11-25', 700, '25 Nov – 24 Dec']]);
    const r = monthReport(s, periodFor('2026-11-28', 25), '2026-11-28');
    eq([r.spend, r.prev.spend, r.partial], [700, 500, true]);
  } },
  { name: 'spending habits: weekday averages, time of day, exclusions', fn() {
    const txs = [
      tx('2026-11-23', 100, 'expense', 'eating_out', 'Cafe', { time: '09:00' }),
      tx('2026-11-25', 50, 'expense', 'eating_out', 'Cafe', { time: '08:00' }),
      tx('2026-11-28', 500, 'expense', 'eating_out', 'Swiggy', { time: '23:30' }),
      tx('2026-11-28', 300, 'expense', 'shopping', 'Mall', { time: '13:00' }),
      tx('2026-11-29', 200, 'expense', 'entertainment', 'PVR', { time: '19:00' }),
      tx('2026-11-26', 5000, 'expense', 'rent', 'Rent', { time: '10:00' }),
      tx('2026-11-24', 1000, 'transfer', 'atm', 'ATM'), tx('2026-11-24', 9000, 'income', 'salary', 'Acme'),
    ];
    const h = spendingHabits(txs, { from: '2026-11-23', to: '2026-11-29', exclude: (t) => t.merchant === 'Rent' });
    eq(h.weekdays.map((w) => [w.label, w.total, w.days]), [['Mon', 100, 1], ['Tue', 0, 1], ['Wed', 50, 1], ['Thu', 0, 1], ['Fri', 0, 1], ['Sat', 800, 1], ['Sun', 200, 1]]);
    eq([h.total, h.count, h.peakDay.label, h.quietDay.label, h.weekendPerDay, h.weekdayPerDay], [1150, 5, 'Sat', 'Tue', 500, 30]);
    near(h.weekendShare, 1000 / 1150, 1e-9);
    eq(h.times.map((t) => [t.key, t.total, t.count]), [['morning', 150, 2], ['afternoon', 300, 1], ['evening', 200, 1], ['late', 500, 1]]);
    eq(h.peakTime.key, 'late');
    eq(spendingHabits(txs, { from: '2026-11-23', to: '2026-11-29' }).peakDay.label, 'Thu', 'rent dominates without the filter');
    const untimed = spendingHabits(txs.map((t) => ({ ...t, time: null })));
    eq([untimed.times, untimed.timeCoverage], [null, 0]);
    eq(spendingHabits([]).peakDay, null);
  } },
  { name: 'CSV export: sections, plain numbers and proper escaping', fn() {
    const csv = monthReportCsv(monthReport(reportState(), OCT, '2026-11-15'));
    const lines = csv.split('\n');
    eq(lines.slice(0, 4), ['Artha month report,October 2026', 'Period,2026-10-01,2026-10-31', '', 'Summary,This period,Previous period,Average (3 periods)']);
    for (const l of ['Income,110000,100000,100000', 'Spending,23000,15000,15000', 'Saved,87000,85000,85000', 'Savings rate,79.1%,85.0%,85.0%',
      'Shopping,14000,5000,9000,60.9%,1', 'Food & Groceries,9000,10000,-1000,39.1%,1', 'Shopping,6000,14000,Over', 'Food & Groceries,10000,9000,Within', 'Myntra,1,15000']) ok(lines.includes(l), `missing line: ${l}`);
    ok(lines.filter((l) => !/^(Win|Watch-out),/.test(l)).every((l) => !/₹/.test(l)), 'numbers are plain (no currency symbols)');
    const odd = monthReportCsv(monthReport({ categories, transactions: [tx('2026-10-03', 1234.5, 'expense', 'misc', 'Foo, "Bar" Ltd')] }, OCT));
    ok(odd.includes('"Foo, ""Bar"" Ltd",1,1234.5'), odd);
  } },
];

export default { name: 'reports', tests };
