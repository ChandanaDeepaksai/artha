// Money insights: the rules behind the Insights page and the dashboard's "Insights for you" — fixes to the
// original rules (part-month maths, past-period wording, refunds, card bills, first month) and the newer ones:
// double charges, price rises, missed regular payments, fixed costs vs income, untracked cash, salary changes
// and the end-of-period savings projection. Each rule has positive and negative cases.
import { eq, ok } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { derive } from '../public/js/core/analytics.js';
import {
  generateInsights, findDuplicateCharges, findPriceRises, findMissedRecurring, fixedCostShare, cashGap, salaryChange,
  projectSpend, refundedIds, knownRecurring,
} from '../public/js/core/insights.js';
import { generateDemo } from '../public/js/core/demo-data.js';
import { setCurrency } from '../public/js/lib/format.js';
import { addMonths } from '../public/js/lib/dates.js';
import { byId } from '../public/js/lib/util.js';

let n = 0;
const { categories, rules } = seedCategoriesAndRules(() => `mi${++n}`);
const catMap = byId(categories);
const cat = (key) => categories.find((c) => c.key === key).id;
const accounts = [
  { id: 'hdfc', name: 'HDFC Savings', type: 'bank', balance: 200000 },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 1000 },
  { id: 'card', name: 'HDFC Regalia', type: 'credit_card', balance: 20000, credit_limit: 300000, due_day: 22 },
];
let seq = 0;
const tx = (date, amount, merchant, catKey, extra = {}) => ({
  id: `t${++seq}`, date, time: null, amount, type: 'expense', category_id: catKey ? cat(catKey) : null, account_id: 'hdfc', to_account_id: null,
  merchant, note: '', method: 'upi', app: null, source: 'sms', ref: null, raw: null, affects_balance: false, tags: [], ...extra,
});
const credit = (date, amount, merchant, catKey = 'salary', extra = {}) => tx(date, amount, merchant, catKey, { type: 'income', method: 'netbanking', ...extra });
const state = (transactions, extra = {}) => ({
  profile: { month_start_day: 1, settings: { savings_target: 0.2 } }, accounts, categories, rules, transactions, goals: [], bills: [], snapshots: [], ...extra,
});
const run = (s, today, offset = 0) => {
  const D = derive(s, today, offset);
  return { D, list: generateInsights(D, s) };
};
const byPrefix = (list, prefix) => list.filter((x) => x.id.startsWith(prefix));
const find = (list, id) => list.find((x) => x.id === id);
// "2026-06-" for the month k months before `today`.
const monthPrefix = (today, k) => addMonths(today, -k).slice(0, 8);
/** k = n…1 months before today: fn(prefix, k) → rows. */
const history = (today, nMonths, fn) => {
  const out = [];
  for (let k = nMonths; k >= 1; k--) out.push(...fn(monthPrefix(today, k), k));
  return out;
};
// Three ordinary past months (salary, rent, varied shopping) so averages exist; nothing in it repeats at the same
// merchant and amount except salary and rent.
const pastMonths = (today, salary = 100000, rent = 30000) => history(today, 3, (p, k) => [
  credit(`${p}01`, salary, 'Acme Technologies'),
  tx(`${p}02`, rent, 'Rent · R. Mehta', 'rent'),
  tx(`${p}15`, 30000 + k * 2311, `Store ${k}`, 'shopping'),
]);

const tests = [
  // ---------------------------------------------------------------- empty data / shape
  { name: 'no data: no crash, no insights; helpers handle empty input', fn() {
    const empty = { profile: null, accounts: [], categories: [], rules: [], transactions: [], goals: [], bills: [] };
    eq(run(empty, '2026-09-20').list, []);
    const fresh = state([], { accounts: [] });
    const { D, list } = run(fresh, '2026-09-20');
    eq(list, [], 'seeded categories, no transactions: nothing to say yet (not even "no income")');
    eq(findDuplicateCharges([]), []);
    eq(findDuplicateCharges(undefined), []);
    eq(findPriceRises([], { from: '2026-09-01', to: '2026-09-30' }), []);
    eq(salaryChange([], catMap, { from: '2026-09-01', to: '2026-09-30' }), null);
    eq(refundedIds(undefined).size, 0);
    eq(findMissedRecurring(D, {}), []);
    eq(fixedCostShare(D), null);
    eq(cashGap(D), null);
    eq(projectSpend(D).spend, 0);
    ok(knownRecurring(undefined, undefined)('Netflix') === false, 'nothing is known');
  } },
  { name: 'every insight has a title, body, tone and (when present) an in-app action', fn() {
    setCurrency('INR', 'en-IN');
    const demo = generateDemo('2026-12-20');
    for (const off of [0, -1, -7]) {
      for (const x of run(demo, '2026-12-20', off).list) {
        ok(typeof x.title === 'string' && x.title && typeof x.body === 'string' && x.body, `shape of ${x.id}`);
        ok(['alert', 'warn', 'tip', 'win', 'info'].includes(x.tone), `tone of ${x.id}`);
        ok(Number.isFinite(x.impact), `impact of ${x.id}`);
        ok(!x.action || (x.action.label && x.action.href.startsWith('/')), `action of ${x.id}`);
        ok(!/NaN|undefined|Infinity/.test(x.title + x.body), `no broken numbers in ${x.id}: ${x.title} ${x.body}`);
      }
    }
  } },

  // ---------------------------------------------------------------- possible double charges
  { name: 'duplicates: the same amount at the same merchant minutes apart is a possible double charge', fn() {
    setCurrency('INR', 'en-IN');
    const a = tx('2026-09-18', 1249, 'Croma', 'shopping', { time: '19:02' });
    const b = tx('2026-09-18', 1249, 'Croma', 'shopping', { time: '19:04' });
    const found = findDuplicateCharges([a, b], { catMap });
    eq(found.length, 1);
    eq([found[0].kind, found[0].minutes, found[0].a.id, found[0].b.id], ['double', 2, a.id, b.id]);
    const { list } = run(state([credit('2026-09-01', 90000, 'Acme Technologies'), a, b]), '2026-09-20');
    const x = find(list, `dup-${a.id}`);
    ok(x, 'shown as an insight');
    eq([x.tone, x.title, x.action.href], ['warn', 'Possible double charge at Croma', '/transactions?q=Croma']);
    ok(x.body.includes('₹1,249 was paid twice on 18 Sep, 2 minutes apart'), x.body);
  } },
  { name: 'duplicates: one payment recorded twice (two sources, or one bank reference) within a day', fn() {
    const sms = tx('2026-09-18', 1249.5, 'Croma', 'shopping', { time: '19:02' });
    const typed = tx('2026-09-18', 1249.5, 'Croma', 'shopping', { time: '21:30', source: 'manual' });
    const found = findDuplicateCharges([sms, typed], { catMap });
    eq([found.length, found[0].kind, found[0].sameRef], [1, 'twice', false]);
    const nextDay = tx('2026-09-19', 1249.5, 'Croma', 'shopping', { source: 'email' });
    eq(findDuplicateCharges([sms, nextDay], { catMap })[0].kind, 'twice', 'email copy a day later');
    const r1 = tx('2026-09-18', 700, 'Zepto', 'groceries', { time: '08:00', ref: '6330123' });
    const r2 = tx('2026-09-18', 700, 'Zepto', 'groceries', { time: '18:00', ref: '6330123' });
    const same = findDuplicateCharges([r1, r2], { catMap });
    eq([same.length, same[0].kind, same[0].sameRef], [1, 'twice', true]);
    const { list } = run(state([sms, typed]), '2026-09-20');
    const x = find(list, `dup-${sms.id}`);
    eq(x.title, 'Croma may be counted twice');
    ok(x.body.includes('Two ₹1,249.50 entries on 18 Sep came in from different sources'), x.body);
  } },
  { name: 'duplicates: ordinary repeats, people, payment apps, transfers, card bills, refunds and recurring are not flagged', fn() {
    const d = '2026-09-18';
    const at = (time, extra = {}) => tx(d, 1249, 'Croma', 'shopping', { time, ...extra });
    const none = (list, why, opts = {}) => eq(findDuplicateCharges(list, { catMap, ...opts }).length, 0, why);
    none([at('12:30'), at('20:15')], 'two purchases hours apart from the same source');
    none([at('19:02'), tx('2026-09-19', 1249, 'Croma', 'shopping', { time: '19:02' })], 'the same order on consecutive days');
    none([at('19:02'), at(null)], 'no time on one of them, same source');
    none([tx(d, 60, 'Chai Point', 'eating_out', { time: '10:00' }), tx(d, 60, 'Chai Point', 'eating_out', { time: '10:01' })], 'small amounts');
    none([tx(d, 2000, 'Amazon Pay', 'bills', { time: '10:00' }), tx(d, 2000, 'Amazon Pay', 'bills', { time: '10:02' })], 'a payment app pays many different bills');
    none([tx(d, 500, 'priya.n@okaxis', null, { time: '10:00' }), tx(d, 500, 'priya.n@okaxis', null, { time: '10:01' })], 'payments to a person');
    none([tx(d, 50000, 'Landlord', 'rent', { time: '10:00' }), tx(d, 50000, 'Landlord', 'rent', { time: '10:01' })], 'rent split over the UPI limit');
    none([at('19:02', { type: 'transfer' }), at('19:03', { type: 'transfer' })], 'transfers are not spending');
    none([at('19:02'), at('19:03', { amount: 1249.5 })], 'different amounts');
    const a = at('19:02');
    const b = at('19:03');
    none([a, b], 'a probable card bill', { skipIds: new Set([b.id]) });
    none([a, b], 'refunded', { refunded: new Set([a.id]) });
    none([a, b], 'a known regular payment', { isKnown: (m) => m === 'Croma' });
    none([a, b], 'outside the period', { from: '2026-10-01', to: '2026-10-31' });
    // Through generateInsights: refunded or tracked as a bill → nothing.
    const refund = credit('2026-09-19', 1249, 'Croma refund', 'shopping');
    eq(byPrefix(run(state([a, b, refund]), '2026-09-20').list, 'dup-').length, 0, 'a refund came back');
    eq(byPrefix(run(state([a, b], { bills: [{ id: 'b1', name: 'Croma', amount: 1249, active: true }] }), '2026-09-20').list, 'dup-').length, 0, 'tracked bill');
  } },
  { name: 'refundedIds: a refund marks the matching purchase (same merchant or category, same amount, within 45 days)', fn() {
    const buy = tx('2026-09-05', 2499, 'Myntra', 'shopping');
    const other = tx('2026-09-06', 2499, 'Zepto', 'groceries');
    const old = tx('2026-06-01', 2499, 'Myntra', 'shopping');
    const ids = refundedIds([buy, other, old, credit('2026-09-10', 2499, 'Myntra refund', 'shopping')], catMap);
    eq([...ids], [buy.id]);
    eq(refundedIds([buy, credit('2026-09-10', 2499, 'Refund', 'refund')], catMap).size, 0, 'no merchant or category in common');
    eq(refundedIds([buy, credit('2026-09-10', 1999, 'Myntra refund', 'shopping')], catMap).size, 0, 'partial refund');
    eq(refundedIds([buy, credit('2026-09-10', 2499, 'Acme', 'salary')], catMap).size, 0, 'income is not a refund');
  } },

  // ---------------------------------------------------------------- price rises
  { name: 'price rise: a stable monthly price that went up is flagged once, in the month it changed', fn() {
    setCurrency('INR', 'en-IN');
    const nf = (date, amount) => tx(date, amount, 'Netflix', 'subscriptions', { account_id: 'card', method: 'card' });
    const hist = [nf('2026-05-12', 649), nf('2026-06-12', 649), nf('2026-07-12', 649), nf('2026-08-12', 649), nf('2026-09-12', 799)];
    const rises = findPriceRises(hist, { from: '2026-09-01', to: '2026-09-30', catMap });
    eq(rises.length, 1);
    eq([rises[0].base, rises[0].amount, rises[0].rise, rises[0].months], [649, 799, 150, 3]);
    const { list } = run(state(hist), '2026-09-20');
    const x = find(list, `rise-${hist[4].id}`);
    eq([x.tone, x.title], ['warn', 'Netflix went up to ₹799']);
    ok(x.body.includes('It was ₹649 for the last 3 months — ₹150 more a month (₹1,800 a year). Check the plan'), x.body);
    // Next month the new price is the norm: no repeat. Looking back at September still shows it.
    const later = [...hist, nf('2026-10-12', 799)];
    eq(findPriceRises(later, { from: '2026-10-01', to: '2026-10-31', catMap }).length, 0, 'October: nothing new');
    eq(findPriceRises(later, { from: '2026-09-01', to: '2026-09-30', catMap }).length, 1, 'September viewed later');
  } },
  { name: 'price rise: variable bills, short history, big jumps, extra purchases, drops and small changes are not flagged', fn() {
    const rows = (merchant, catKey, amounts, day = 12) => amounts.map((a, i) => tx(`2026-${String(5 + i).padStart(2, '0')}-${day}`, a, merchant, catKey));
    const none = (list, why) => eq(findPriceRises(list, { from: '2026-09-01', to: '2026-09-30', catMap }).length, 0, why);
    none(rows('BESCOM Electricity', 'bills', [1350, 1800, 2100, 1700, 2300], 20), 'electricity varies every month');
    none(rows('Netflix', 'subscriptions', [649, 649, 799]).map((t, i) => ({ ...t, date: `2026-0${7 + i}-12` })), 'only two earlier months');
    none(rows('Netflix', 'subscriptions', [649, 649, 649, 649, 1499]), 'more than double: a different purchase');
    none([...rows('Apple Services', 'subscriptions', [129, 129, 129, 129, 149]), tx('2026-09-25', 199, 'Apple Services', 'subscriptions')], 'two charges this month');
    none(rows('Netflix', 'subscriptions', [649, 649, 649, 649, 499]), 'a price drop');
    none(rows('Netflix', 'subscriptions', [649, 649, 649, 649, 669]), 'a 3% change');
    none(rows('Mom', 'people', [5000, 5000, 5000, 5000, 6000]), 'money sent to family');
    const gap = rows('Netflix', 'subscriptions', [649, 649, 649, 649, 799]).filter((t) => !t.date.startsWith('2026-07'));
    none(gap, 'a skipped month breaks the monthly pattern');
  } },

  // ---------------------------------------------------------------- missed regular payments
  { name: 'missed payment: a regular charge that has not shown up is flagged (bills warn, subscriptions inform)', fn() {
    setCurrency('INR', 'en-IN');
    const nf = ['2026-06-12', '2026-07-12', '2026-08-12'].map((d) => tx(d, 649, 'Netflix', 'subscriptions'));
    const since = [tx('2026-09-14', 300, 'Blinkit', 'groceries'), tx('2026-09-16', 1200, 'BigBasket', 'groceries'), tx('2026-09-18', 2000, 'Myntra', 'shopping')];
    const { D, list } = run(state([...nf, ...since]), '2026-09-20');
    eq(findMissedRecurring(D, state([...nf, ...since])).map((m) => [m.r.merchant, m.late]), [['Netflix', 8]]);
    const x = find(list, 'missed-netflix');
    eq([x.tone, x.title], ['info', "Netflix hasn't charged you yet"]);
    ok(x.body.includes('~₹649 around the 12th (due 8 days ago)') && x.body.includes('cancelled'), x.body);
    const power = ['2026-06-20', '2026-07-20', '2026-08-20'].map((d, i) => tx(d, 1800 + i * 5, 'BESCOM Electricity', 'bills'));
    const after = [tx('2026-09-22', 300, 'Blinkit', 'groceries'), tx('2026-09-24', 1200, 'BigBasket', 'groceries'), tx('2026-09-26', 2000, 'Myntra', 'shopping')];
    const y = find(run(state([...power, ...after]), '2026-09-28').list, 'missed-bescom electricity');
    eq([y.tone, y.title], ['warn', 'No BESCOM Electricity payment yet']);
    ok(y.body.includes('around the 20th') && y.body.includes('late fee'), y.body);
  } },
  { name: 'missed payment: not flagged within the grace period, when paid another way, marked paid, or when capture was off', fn() {
    const nf = ['2026-06-12', '2026-07-12', '2026-08-12'].map((d) => tx(d, 649, 'Netflix', 'subscriptions'));
    const since = [tx('2026-09-14', 300, 'Blinkit', 'groceries'), tx('2026-09-16', 1200, 'BigBasket', 'groceries'), tx('2026-09-18', 2000, 'Myntra', 'shopping')];
    const missed = (rows, today, extra) => byPrefix(run(state(rows, extra), today).list, 'missed');
    const soon = [tx('2026-09-13', 300, 'Blinkit', 'groceries'), tx('2026-09-14', 1200, 'BigBasket', 'groceries'), tx('2026-09-15', 2000, 'Myntra', 'shopping')];
    eq(missed([...nf, ...soon], '2026-09-15').length, 0, '3 days late is within the grace period');
    eq(missed([...nf, ...soon], '2026-09-17').length, 1, '5 days late is not');
    eq(missed([...nf, ...since, tx('2026-09-13', 649, 'Google Play', 'subscriptions')], '2026-09-20').length, 0, 'paid through another merchant');
    eq(missed([...nf, ...since, tx('2026-09-13', 660, 'BBPS', null)], '2026-09-20').length, 0, 'paid through a payment app');
    eq(missed([...nf, ...since], '2026-09-20', { bills: [{ id: 'b', name: 'Netflix', amount: 649, frequency: 'monthly', next_due: '2026-10-12', active: true }] }).length, 0, 'tracked bill marked paid');
    eq(missed([...nf, ...since], '2026-09-20', { bills: [{ id: 'b', name: 'Netflix', amount: 649, frequency: 'monthly', next_due: '2026-09-12', active: false }] }).length, 0, 'tracked bill switched off');
    eq(missed(nf, '2026-09-20').length, 0, 'nothing recorded since it fell due: capture may have been off');
    eq(byPrefix(run(state([...nf, ...since]), '2026-10-05', -1).list, 'missed').length, 0, 'only for the current period');
  } },
  { name: 'missed payment: three or more at once become one insight', fn() {
    const rows = [];
    for (const [m, amt, day] of [['Netflix', 649, 12], ['Spotify', 119, 13], ['Cult.fit', 2000, 11]]) {
      for (const mon of ['06', '07', '08']) rows.push(tx(`2026-${mon}-${day}`, amt, m, m === 'Cult.fit' ? 'health' : 'subscriptions'));
    }
    rows.push(tx('2026-09-19', 300, 'Blinkit', 'groceries'), tx('2026-09-20', 1200, 'BigBasket', 'groceries'), tx('2026-09-21', 3100, 'Myntra', 'shopping'));
    const { list } = run(state(rows), '2026-09-22');
    eq(byPrefix(list, 'missed-').map((x) => x.id), ['missed-many']);
    const x = find(list, 'missed-many');
    eq(x.title, "3 regular payments haven't shown up");
    ok(x.body.startsWith('Cult.fit, Netflix, Spotify usually go out by now'), x.body);
  } },

  // ---------------------------------------------------------------- fixed costs vs income
  { name: 'fixed costs: rent + EMIs at 50%+ of income (median of the last complete months) is a warning', fn() {
    setCurrency('INR', 'en-IN');
    const today = '2026-09-20';
    const months = (rent, emi, income) => history(today, 3, (p) => [credit(`${p}01`, income, 'Acme Technologies'), tx(`${p}05`, rent, 'Rent · R. Mehta', 'rent'), ...(emi ? [tx(`${p}07`, emi, 'HDFC car loan EMI', 'emi')] : [])]);
    const { D, list } = run(state(months(25000, 8000, 60000)), today);
    eq(Math.round(fixedCostShare(D).share * 100), 55);
    const x = find(list, 'fixed-share');
    eq([x.tone, x.title, x.action.href], ['warn', 'Rent and EMIs take 55% of your income', '/planner']);
    ok(x.body.includes('About ₹33,000 of ₹60,000 a month') && x.body.includes('prepaying your costliest loan'), x.body);
    const rentOnly = find(run(state(months(33000, 0, 60000)), today).list, 'fixed-share');
    ok(rentOnly.title.startsWith('Rent takes 55%') && rentOnly.body.includes('a cheaper rent'), rentOnly.title);
    eq(find(run(state(months(25000, 8000, 80000)), today).list, 'fixed-share'), undefined, '41% is fine');
  } },
  { name: 'fixed costs: one deposit month does not trip it, and two complete months are needed', fn() {
    const today = '2026-09-20';
    const rows = history(today, 3, (p, k) => [credit(`${p}01`, 60000, 'Acme Technologies'), tx(`${p}05`, k === 2 ? 80000 : 20000, 'Rent · R. Mehta', 'rent'), tx(`${p}07`, 4000, 'HDFC car loan EMI', 'emi')]);
    const { D, list } = run(state(rows), today);
    eq(Math.round(fixedCostShare(D).share * 100), 40, 'median, not mean');
    eq(find(list, 'fixed-share'), undefined);
    const one = history(today, 1, (p) => [credit(`${p}01`, 60000, 'Acme Technologies'), tx(`${p}05`, 50000, 'Rent', 'rent')]);
    eq(fixedCostShare(derive(state(one), today)), null, 'one month of history');
  } },

  // ---------------------------------------------------------------- cash
  { name: 'cash: withdrawals with little logged cash spending are flagged', fn() {
    setCurrency('INR', 'en-IN');
    const atm = (date, amount, extra = {}) => tx(date, amount, 'ATM withdrawal', 'atm', { type: 'transfer', to_account_id: 'cash', method: 'atm', ...extra });
    const rows = [atm('2026-09-05', 5000), tx('2026-09-08', 500, 'Vegetables', 'groceries', { account_id: 'cash', method: 'cash' })];
    const { D, list } = run(state(rows), '2026-09-20');
    eq(cashGap(D), { withdrawn: 5000, tracked: 500, gap: 4500 });
    const x = find(list, 'cash-gap');
    eq([x.tone, x.title, x.action.href], ['tip', "₹4,500 of cash spending isn't tracked", '/transactions?add=expense']);
    ok(x.body.includes('You withdrew ₹5,000 in cash this period but logged only ₹500 of cash spends'), x.body);
    const none = (r, why, today = '2026-09-20') => eq(cashGap(derive(state(r), today)), null, why);
    none([atm('2026-09-05', 5000), tx('2026-09-08', 3000, 'Kirana', 'groceries', { method: 'cash' })], 'most of it is logged');
    none([atm('2026-09-19', 5000)], 'withdrawn yesterday: not spent yet');
    none([atm('2026-09-05', 1500)], 'small amounts');
    none([tx('2026-09-05', 5000, 'Cash deposit', 'atm', { type: 'transfer', account_id: 'cash', to_account_id: 'hdfc' })], 'a cash deposit is not a withdrawal');
    eq(cashGap(derive(state([atm('2026-08-30', 5000)]), '2026-09-02', -1)).gap, 5000, 'a past period counts every withdrawal');
  } },

  // ---------------------------------------------------------------- salary
  { name: 'salary: a raise (and a lower month) against a stable salary from the same payer', fn() {
    setCurrency('INR', 'en-IN');
    const pay = (date, amount, merchant = 'Acme Technologies') => credit(date, amount, merchant);
    const base = [pay('2026-06-01', 100000), pay('2026-07-01', 100000), pay('2026-08-01', 100500)];
    const up = salaryChange([...base, pay('2026-09-01', 112000)], catMap, { from: '2026-09-01', to: '2026-09-30' });
    eq([up.base, up.amount, up.diff], [100000, 112000, 12000]);
    const x = find(run(state([...base, pay('2026-09-01', 112000)]), '2026-09-20').list, 'salary-up');
    eq([x.tone, x.title], ['tip', 'Your salary went up by ₹12,000']);
    ok(x.body.includes('₹1,12,000 this period vs ₹1,00,000 before (+12%)') && x.body.includes('₹6,000 a month'), x.body);
    const y = find(run(state([...base, pay('2026-09-01', 85000)]), '2026-09-20').list, 'salary-down');
    eq([y.tone, y.title], ['info', 'Salary came in ₹15,000 lower']);
    eq(find(run(state([...base, pay('2026-09-01', 112000), pay('2026-10-01', 112000)]), '2026-10-20').list, 'salary-up'), undefined, 'not again next month');
  } },
  { name: 'salary: bonuses, split credits, unstable pay and small changes are not a raise', fn() {
    const pay = (date, amount, merchant = 'Acme Technologies') => credit(date, amount, merchant);
    const base = [pay('2026-06-01', 100000), pay('2026-07-01', 100000), pay('2026-08-01', 100000)];
    const none = (rows, why) => eq(salaryChange(rows, catMap, { from: '2026-09-01', to: '2026-09-30' }), null, why);
    none([...base, pay('2026-09-01', 100000), pay('2026-09-15', 60000)], 'a bonus from the same payer this month');
    none([...base, pay('2026-09-01', 100000), pay('2026-09-15', 60000, 'Acme Technologies – annual bonus')], 'a bonus under its own name');
    none([pay('2026-06-01', 95000), pay('2026-07-01', 100000), pay('2026-08-01', 110000), pay('2026-09-01', 120000)], 'pay already varies');
    none([...base, pay('2026-09-01', 103000)], '+3%');
    none([pay('2026-06-01', 100000), pay('2026-07-01', 50000), pay('2026-07-15', 50000), pay('2026-08-01', 100000), pay('2026-09-01', 120000)], 'a month paid in two parts');
    none([pay('2026-08-01', 100000), pay('2026-09-01', 120000)], 'not enough history');
    none([...base, credit('2026-09-01', 120000, 'Acme Technologies', 'business')], 'only salary credits count');
  } },

  // ---------------------------------------------------------------- savings: projected to the end of the period
  { name: 'savings: mid-period the rate is projected to the end of the period, not taken from spending so far', fn() {
    setCurrency('INR', 'en-IN');
    const today = '2026-09-20';
    const days = Array.from({ length: 20 }, (_, i) => tx(`2026-09-${String(i + 1).padStart(2, '0')}`, 1000, 'Blinkit', 'groceries'));
    // Cult.fit renews on the 25th: still to come this period.
    const gym = history(today, 3, (p) => [tx(`${p}25`, 2000, 'Cult.fit', 'health')]);
    const rows = [...pastMonths(today), ...gym, credit('2026-09-01', 100000, 'Acme Technologies'), tx('2026-09-02', 30000, 'Rent · R. Mehta', 'rent'), ...days];
    const { D, list } = run(state(rows), today);
    const p = projectSpend(D);
    eq([Math.round(p.spend), p.expected], [62000, 2000], '50,000 so far + 1,000 a day for 10 more days + the gym renewal');
    const x = find(list, 'savings');
    eq([x.tone, x.title], ['win', 'On track to save 38% of your income']);
    ok(x.body.includes('₹50,000 kept so far — about ₹38,000 by the end of the period'), x.body);
  } },
  { name: 'savings: heading for more spending than income is an early alert; one-offs are not extrapolated', fn() {
    setCurrency('INR', 'en-IN');
    const today = '2026-09-12';
    const days = (amt) => Array.from({ length: 12 }, (_, i) => tx(`2026-09-${String(i + 1).padStart(2, '0')}`, amt, 'Blinkit', 'groceries'));
    const over = [...pastMonths(today, 50000, 20000), credit('2026-09-01', 50000, 'Acme Technologies'), tx('2026-09-02', 30000, 'Rent · R. Mehta', 'rent'), ...days(1500)];
    const x = find(run(state(over), today).list, 'savings');
    eq([x.tone, x.title], ['alert', 'On track to spend ₹25,000 more than you earn']);
    ok(x.body.includes('about ₹75,000 this period against ₹50,000 of income'), x.body);
    const laptop = [...pastMonths(today), credit('2026-09-01', 100000, 'Acme Technologies'), tx('2026-09-02', 30000, 'Rent · R. Mehta', 'rent'), tx('2026-09-03', 40000, 'Croma', 'shopping'), ...days(800)];
    const { D, list } = run(state(laptop), today);
    eq(Math.round(projectSpend(D).spend), 94000, 'the ₹40,000 laptop counts once, not 2.5×');
    eq(find(list, 'savings'), undefined, 'not overspending; too early in the period for a rate');
  } },
  { name: 'savings: no verdict before day 10 or before the salary is in; past periods use what happened', fn() {
    setCurrency('INR', 'en-IN');
    const early = [...pastMonths('2026-09-08'), credit('2026-09-01', 100000, 'Acme Technologies'), tx('2026-09-02', 30000, 'Rent · R. Mehta', 'rent')];
    eq(find(run(state(early), '2026-09-08').list, 'savings'), undefined, 'day 8');
    const trickle = [...pastMonths('2026-09-12'), credit('2026-09-03', 300, 'Savings interest', 'interest'), tx('2026-09-04', 1200, 'Blinkit', 'groceries')];
    const { list } = run(state(trickle), '2026-09-12');
    eq(find(list, 'savings'), undefined, 'interest is not the month’s income');
    eq(find(list, 'no-income').title, 'Only ₹300 of income so far this period');
    const past = [credit('2026-08-01', 50000, 'Acme Technologies'), tx('2026-08-02', 30000, 'Rent · R. Mehta', 'rent'), tx('2026-08-10', 30000, 'Croma', 'shopping')];
    const y = find(run(state(past), '2026-09-12', -1).list, 'savings');
    eq([y.tone, y.title], ['alert', 'You spent ₹10,000 more than you earned']);
  } },

  // ---------------------------------------------------------------- fixes to the original rules
  { name: 'uncategorised: singular and plural wording', fn() {
    const one = find(run(state([tx('2026-09-05', 640, 'priya.n@okaxis', null)]), '2026-09-20').list, 'uncat');
    eq([one.title, one.body], ['1 transaction needs a category', 'Categorise it once and Artha will remember the merchant next time.']);
    const two = find(run(state([tx('2026-09-05', 640, 'a@ok', null), tx('2026-09-06', 120, 'b@ok', null)]), '2026-09-20').list, 'uncat');
    eq([two.title, two.body.startsWith('Categorise them once')], ['2 transactions need a category', true]);
  } },
  { name: 'month over month: past periods compare whole periods; refunds never make a fall over 100%; no noise in the first week', fn() {
    setCurrency('INR', 'en-IN');
    const rows = [
      tx('2026-07-10', 4000, 'Myntra', 'shopping'), tx('2026-07-12', 2000, 'Swiggy', 'eating_out'),
      tx('2026-08-10', 1000, 'Myntra', 'shopping'), credit('2026-08-20', 3000, 'Myntra refund', 'shopping'), tx('2026-08-12', 4000, 'Swiggy', 'eating_out'),
    ];
    const { list } = run(state(rows), '2026-09-12', -1);
    const up = byPrefix(list, 'mom-up-')[0];
    eq(up.title, 'Eating Out & Delivery is up 100% vs the month before');
    eq(up.body, '₹4,000 this period, compared with ₹2,000 the period before.');
    const down = byPrefix(list, 'mom-down-')[0];
    eq([down.title, down.body], ['Shopping is down 100%', 'You spent ₹4,000 less than the period before. Nice.']);
    const early = [tx('2026-08-02', 500, 'Swiggy', 'eating_out'), tx('2026-09-02', 3000, 'Swiggy', 'eating_out')];
    eq(byPrefix(run(state(early), '2026-09-03').list, 'mom-').length, 0, 'day 3 is too early to compare');
    const cur = find(run(state([tx('2026-08-05', 2000, 'Swiggy', 'eating_out'), tx('2026-09-05', 4000, 'Swiggy', 'eating_out')]), '2026-09-10').list, `mom-up-${cat('eating_out')}`);
    eq(cur.body, '₹4,000 so far, compared with ₹2,000 by this point last month.');
  } },
  { name: 'watchlist streak: days still needed to beat the best are counted correctly', fn() {
    const cats = categories.map((c) => (c.key === 'eating_out' ? { ...c, is_restricted: true } : c));
    const orders = ['2026-08-20', '2026-08-31', '2026-09-05', '2026-09-09', '2026-09-13'].map((d) => tx(d, 400, 'Swiggy', 'eating_out'));
    const x = find(run(state(orders, { categories: cats }), '2026-09-20').list, `streak-${cat('eating_out')}`);
    eq(x.title, '7-day streak without eating out');
    eq(x.body, 'Your best is 10 days — 4 more days to beat it.');
  } },
  { name: 'card due: a bill already paid this cycle is not chased again', fn() {
    const due = (rows) => find(run(state(rows), '2026-09-20').list, 'due-card');
    ok(due([]), 'due in 2 days with ₹20,000 outstanding');
    eq(due([tx('2026-09-15', 20000, 'HDFC Regalia bill', 'cc_bill', { type: 'transfer', to_account_id: 'card' })]), undefined, 'paid on the 15th');
    eq(due([tx('2026-09-16', 20000, 'Payment received', 'cc_bill', { type: 'transfer', account_id: null, to_account_id: 'card' })]), undefined, 'card-side payment SMS');
    ok(due([tx('2026-08-25', 20000, 'HDFC Regalia bill', 'cc_bill', { type: 'transfer', to_account_id: 'card' })]), 'last month’s payment does not count');
  } },
  { name: 'emergency fund and goals wait for a complete month of history', fn() {
    const first = [tx('2026-09-05', 2000, 'Blinkit', 'groceries')];
    const goal = { id: 'g1', name: 'Car', target_amount: 2000000, saved_amount: 0, target_date: '2027-09-01', archived: false };
    const { list } = run(state(first, { goals: [goal] }), '2026-09-20');
    eq(find(list, 'efund'), undefined, 'not "100 months of expenses" from five days of spending');
    eq(find(list, 'goal-g1'), undefined);
    const rows = [...pastMonths('2026-09-20', 100000, 60000), ...first];
    const later = run(state(rows, { goals: [goal] }), '2026-09-20').list;
    eq(find(later, 'efund').title, 'Cash covers 2.1 months of expenses');
    ok(find(later, 'goal-g1'), 'goal insight once there is history');
  } },
  { name: 'subscriptions: only payments you could cancel, not utilities, groceries or rent', fn() {
    setCurrency('INR', 'en-IN');
    const rows = [];
    for (const mon of ['06', '07', '08', '09']) {
      rows.push(tx(`2026-${mon}-12`, 649, 'Netflix', 'subscriptions'), tx(`2026-${mon}-15`, 119, 'Spotify', 'subscriptions'),
        tx(`2026-${mon}-08`, 1180, 'ACT Fibernet', 'bills'), tx(`2026-${mon}-02`, 1240, 'Country Delight', 'groceries'), tx(`2026-${mon}-05`, 25000, 'Rent', 'rent'));
    }
    const x = find(run(state(rows), '2026-09-20').list, 'subs');
    eq(x.title, '₹768/month across 2 subscriptions');
    eq(x.body, 'Netflix, Spotify — ₹9,216 a year. Cancel anything you no longer use.');
  } },
  { name: 'largest spend: skips refunded purchases, probable card bills and rent', fn() {
    setCurrency('INR', 'en-IN');
    const rows = [
      tx('2026-09-05', 12000, 'MakeMyTrip', 'travel'), credit('2026-09-09', 12000, 'MakeMyTrip refund', 'travel'),
      tx('2026-09-10', 23450, 'Amazon Pay', 'groceries'), tx('2026-09-02', 28000, 'Rent', 'rent'), tx('2026-09-07', 6000, 'Decathlon', 'shopping'),
    ];
    const x = find(run(state(rows), '2026-09-20').list, 'largest');
    eq([x.title, x.body], ['Largest spend: ₹6,000', 'Decathlon on 7 Sep · Shopping.']);
  } },
  { name: 'food mix: the monthly saving is scaled up from a part-month; cut-back opens the simulator on that category', fn() {
    setCurrency('INR', 'en-IN');
    const rows = [tx('2026-09-02', 1000, 'Swiggy', 'eating_out'), tx('2026-09-05', 1000, 'Zomato', 'eating_out'), tx('2026-09-08', 1000, 'Swiggy', 'eating_out'), tx('2026-09-06', 1000, 'Blinkit', 'groceries')];
    const { list } = run(state(rows), '2026-09-10');
    const x = find(list, 'foodmix');
    eq(x.title, 'Only 25% of food spend is groceries');
    ok(x.body.endsWith('could free up about ₹2,700 a month.'), x.body);
    eq(find(list, 'cutback').action.href, `/insights?sim=${encodeURIComponent(cat('eating_out'))}`);
  } },

  // ---------------------------------------------------------------- the demo stays free of false alarms
  { name: 'demo data: no false double charges, price rises, missed payments or fixed-cost warnings; the raise shows once', fn() {
    for (const today of ['2026-11-28', '2026-12-04', '2026-12-20']) {
      const demo = generateDemo(today);
      const { list } = run(demo, today);
      const bad = list.filter((x) => /^(dup-|rise-|missed|fixed-share|salary-)/.test(x.id));
      eq(bad.map((x) => x.title), [], `current period on ${today}`);
    }
    const demo = generateDemo('2026-12-04');
    const raises = [];
    for (let off = -1; off >= -11; off--) if (find(run(demo, '2026-12-04', off).list, 'salary-up')) raises.push(off);
    eq(raises, [-7], 'the April appraisal shows in May 2026 only');
  } },
  { name: 'every icon the insight engine uses is in the app’s icon font subset', async fn() {
    let fs;
    try { fs = await import('node:fs'); } catch { return; } // browser runner
    const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
    const names = new Set((/icon_names=([a-z0-9_,]+)/.exec(read('../public/index.html')) || [])[1].split(','));
    const used = [...read('../public/js/core/insights.js').matchAll(/icon: '([a-z0-9_]+)'/g)].map((m) => m[1]);
    ok(used.length > 15, 'found the icons');
    eq(used.filter((i) => !names.has(i)), [], 'missing from icon_names in public/index.html');
  } },
];

export default { name: 'money-insights', tests };
