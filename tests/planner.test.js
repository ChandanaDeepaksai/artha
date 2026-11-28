// Tests for the Planner maths: cash-flow forecast, debt payoff, financial independence (+ assistant hooks).
import { eq, ok, near } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import {
  forecastCashflow, detectIncome, dailyBurn, debtPlan, debtsFromAccounts, compareDebtStrategies, emiFor,
  freedomPlan, freedomInputs, liquidAccounts, sameMerchant,
} from '../public/js/core/planner.js';
import { addDays } from '../public/js/lib/dates.js';
import { byId } from '../public/js/lib/util.js';
import { localAnswer, detectIntent, QUICK_PROMPTS } from '../public/js/core/assistant-local.js';

const has = (text, ...parts) => { for (const p of parts) ok(String(text).includes(p), `missing "${p}" in:\n${text}`); };
/** The planner block arthaContext() adds (same shape, compact numbers). */
const PLAN_CTX = {
  app: 'artha', today: '2026-11-28', currency: 'INR', month: { label: 'November 2026', income: 145000, spend: 67770 },
  categories: [{ name: 'Food & Groceries', spent: 6240, budget: 9000, pct: 0.69 }, { name: 'Eating Out & Delivery', spent: 4820, budget: 4000, pct: 1.2 }],
  forecast: {
    days: 60, buffer: 0, startBalance: 252600, lowest: { date: '2026-11-30', balance: 251896 }, firstBelowBuffer: null,
    periodEnd: { date: '2026-11-30', balance: 251896 }, nextPayday: { date: '2026-12-01', amount: 145000 }, safePerDay: 126300, safeUntil: '2026-12-01', typicalDailySpend: 713,
    upcoming: [{ date: '2026-12-01', name: 'Salary', amount: 145000 }, { date: '2026-12-05', name: 'Rent', amount: -28000 }, { date: '2026-12-07', name: 'Car loan EMI', amount: -11400 }],
  },
  debt: {
    total: 352370, monthlyPayment: 13073, extra: 0, interestPerMonth: 3474,
    debts: [{ name: 'HDFC Regalia Gold', kind: 'card', balance: 23450, apr: 42, minPayment: 1173 }, { name: 'Car loan', kind: 'loan', balance: 320000, apr: 8.75, minPayment: 11400 }],
    avalanche: { months: 32, debtFreeDate: '2029-07-28', interest: 61925, neverPaysOff: false }, snowball: { months: 32, debtFreeDate: '2029-07-28', interest: 61925, neverPaysOff: false },
    minimumOnly: { months: 35, debtFreeDate: '2029-10-28', interest: 62236, neverPaysOff: false }, interestSavedVsMinimum: 311, payoffOrder: ['HDFC Regalia Gold', 'Car loan'],
  },
  freedom: { fiNumber: 25980000, invested: 1647000, progress: 0.06, annualExpenses: 909693, monthlySavings: 72009, years: 17, date: '2043-12-28', fiAge: null, alreadyFI: false, yearsSavedPer5kMore: 0.7, returnPct: 11, inflationPct: 6, swrPct: 3.5 },
};

let n = 0;
const { categories } = seedCategoriesAndRules(() => `pc${++n}`);
const C = Object.fromEntries(categories.map((c) => [c.key, c.id]));
const catMap = byId(categories);
const tx = (date, amount, type, catKey, merchant, extra = {}) => ({ id: `pt${++n}`, date, time: null, amount, type, category_id: catKey ? C[catKey] : null, merchant, account_id: 'bank', to_account_id: null, ...extra });

/** Salary ₹80k on the 1st, rent ₹20k on the 5th (also a bill), SIP transfers, and ₹300 of coffee every day. */
function forecastState({ billDue = '2026-12-05', extraTx = [] } = {}) {
  const txs = [];
  for (const m of ['07', '08', '09', '10', '11']) txs.push(tx(`2026-${m}-01`, 80000, 'income', 'salary', 'Acme'));
  for (const m of ['09', '10', '11']) txs.push(tx(`2026-${m}-05`, 20000, 'expense', 'rent', 'Rent'));
  for (const m of ['09', '10', '11']) txs.push(tx(`2026-${m}-10`, 5000, 'transfer', 'invest', 'Groww SIP', { to_account_id: 'inv' }));
  for (let d = '2026-08-22'; d <= '2026-11-19'; d = addDays(d, 1)) txs.push(tx(d, 300, 'expense', 'eating_out', 'Cafe'));
  return {
    profile: { month_start_day: 1 },
    categories,
    accounts: [
      { id: 'bank', name: 'Bank', type: 'bank', balance: 50000 },
      { id: 'cash', name: 'Cash', type: 'cash', balance: 2000 },
      { id: 'card', name: 'Card', type: 'credit_card', balance: 10000, credit_limit: 100000, due_day: 25 },
      { id: 'inv', name: 'MF', type: 'investment', balance: 100000 },
      { id: 'old', name: 'Old bank', type: 'bank', balance: 999, archived: true },
    ],
    bills: [{ id: 'b1', name: 'Rent', amount: 20000, frequency: 'monthly', due_day: 5, next_due: billDue, active: true, category_id: C.rent }],
    transactions: [...txs, ...extraTx],
  };
}

const tests = [
  // ---------------------------------------------------------------- forecast
  { name: 'forecast: start = liquid balances only; events = card due, salary, rent bill', fn() {
    const f = forecastCashflow(forecastState(), '2026-11-20', { days: 30 });
    eq(f.startBalance, 52000, 'bank + cash (no card, investment or archived)');
    eq(liquidAccounts(forecastState().accounts).map((a) => a.id), ['bank', 'cash']);
    eq(f.events.map((e) => [e.date, e.kind, e.amount]), [['2026-11-25', 'card', -10000], ['2026-12-01', 'income', 80000], ['2026-12-05', 'rent', -20000]]);
    eq(f.series.length, 31);
    eq(f.assumptions.burnPerDay, 300, 'rent (a bill) and SIP transfers are not day-to-day spending');
    eq(f.assumptions.weekdayFactors, [1, 1, 1, 1, 1, 1, 1], 'flat spending → flat weekday weights');
    eq(f.assumptions.income.map((s) => [s.amount, s.day, s.next]), [[80000, 1, '2026-12-01']]);
    eq([f.totals.inflow, f.totals.outflow, f.totals.burn], [80000, 30000, 9000]);
  } },
  { name: 'forecast: day-by-day balance, lowest point, month end and payday', fn() {
    const f = forecastCashflow(forecastState(), '2026-11-20', { days: 30 });
    const at = (d) => f.series.find((p) => p.date === d).balance;
    eq([at('2026-11-20'), at('2026-11-24'), at('2026-11-25'), at('2026-11-30'), at('2026-12-01'), at('2026-12-05'), at('2026-12-20')],
      [52000, 50800, 40500, 39000, 118700, 97500, 93000]);
    eq(f.lowest, { date: '2026-11-30', balance: 39000, inDays: 10 });
    eq(f.monthEnd, { date: '2026-11-30', balance: 39000 });
    eq(f.nextPayday, { date: '2026-12-01', amount: 80000, label: 'Salary · Acme' });
    eq(f.firstBelow, null);
    eq(f.endBalance, 93000);
  } },
  { name: 'forecast: safe-per-day until payday covers the card due first; buffer moves firstBelow', fn() {
    const f = forecastCashflow(forecastState(), '2026-11-20', { days: 30 });
    eq([f.safeUntil, f.safeDays, f.safeBasis], ['2026-12-01', 11, 'payday']);
    near(f.safePerDay, 42000 / 11, 0.01, '(52,000 − 10,000 card due) over 11 days');
    const b = forecastCashflow(forecastState(), '2026-11-20', { days: 30, buffer: 40000 });
    eq(b.firstBelow, '2026-11-27');
    near(b.safePerDay, 2000 / 11, 0.01);
    const none = forecastCashflow(forecastState(), '2026-11-20', { days: 30, buffer: 200000 });
    eq([none.firstBelow, none.safePerDay], ['2026-11-20', 0], 'never negative');
  } },
  { name: 'forecast: safe-per-day also protects later dips (post-payday bills)', fn() {
    // A ₹1.3L bill right after payday: spending the pre-payday cash would leave it short.
    const s = forecastState();
    s.bills.push({ id: 'b2', name: 'School fees', amount: 130000, frequency: 'yearly', next_due: '2026-12-02', active: true, category_id: C.education });
    const f = forecastCashflow(s, '2026-11-20', { days: 30 });
    // Lowest later balance = 93,000 − 130,000 = −37,000 → nothing is safe to spend.
    eq(f.safePerDay, 0);
    eq(f.firstBelow, '2026-12-02');
  } },
  { name: 'forecast: overdue bills are assumed paid today unless a payment is seen', fn() {
    const f = forecastCashflow(forecastState({ billDue: '2026-11-15' }), '2026-11-20', { days: 30 });
    const od = f.events.find((e) => e.overdue);
    ok(od && od.date === '2026-11-20' && od.amount === -20000 && /overdue/.test(od.label), 'overdue rent today');
    eq(f.assumptions.overdue, 1);
    const paid = forecastCashflow(forecastState({ billDue: '2026-11-15', extraTx: [tx('2026-11-16', 20000, 'expense', 'rent', 'Rent')] }), '2026-11-20', { days: 30 });
    ok(!paid.events.some((e) => e.overdue), 'a matching payment clears it');
  } },
  { name: 'forecast: weekday weighting, refunds net off, transfers ignored', fn() {
    const txs = [tx('2026-08-30', 1000, 'income', 'salary', 'Acme')]; // history starts on day one of the window
    for (let d = '2026-08-30'; d <= '2026-11-21'; d = addDays(d, 1)) if (new Date(`${d}T12:00:00Z`).getUTCDay() === 6) txs.push(tx(d, 700, 'expense', 'shopping', 'Mall'));
    txs.push(tx('2026-10-01', 9000, 'transfer', 'cc_bill', 'Card bill', { to_account_id: 'card' }));
    const b = dailyBurn(txs, catMap, '2026-11-22', { lookbackDays: 84 });
    eq([b.days, b.perDay, b.weighted], [84, 100, true]);
    eq(b.factors[6], 5.5, 'Saturday: 1 + (7 − 1) × 12/16');
    eq(b.factors[2], 0.25);
    near(b.factors.reduce((a, x) => a + x, 0) / 7, 1, 0.001, 'normalised');
    const r = dailyBurn([...txs, tx('2026-11-14', 700, 'income', 'shopping', 'Mall refund')], catMap, '2026-11-22', { lookbackDays: 84, weekdays: false });
    near(r.perDay, 100 - 700 / 84, 0.01, 'refund cancels that Saturday');
    const cap = dailyBurn([tx('2026-11-01', 100, 'expense', 'misc', 'X'), ...Array.from({ length: 20 }, (_, i) => tx(addDays('2026-11-02', i), 100, 'expense', 'misc', 'X')), tx('2026-11-21', 50000, 'expense', 'travel', 'Flight')], catMap, '2026-11-22', { lookbackDays: 30 });
    eq(cap.perDay, 100, 'one-off splurge capped at the 90th percentile day');
  } },
  { name: 'forecast: salary detection — late pay, month-end wrap, irregular credits ignored', fn() {
    const late = detectIncome([tx('2026-09-01', 50000, 'income', 'salary', 'Acme'), tx('2026-10-01', 50000, 'income', 'salary', 'Acme')], catMap, '2026-11-04');
    eq([late[0].next, late[0].late], ['2026-11-04', true], 'three days late → still expected today');
    const wrap = detectIncome(['2026-07-31', '2026-09-01', '2026-09-30', '2026-10-31'].map((d) => tx(d, 90000, 'income', 'salary', 'Acme')), catMap, '2026-11-10');
    eq([wrap[0].day, wrap[0].next], [31, '2026-11-30']);
    const odd = detectIncome([tx('2026-09-03', 4000, 'income', 'business', 'Client A'), tx('2026-10-21', 9000, 'income', 'business', 'Client A'), tx('2026-11-02', 1000, 'income', 'interest', 'Bank')], catMap, '2026-11-10');
    eq(odd, []);
    ok(sameMerchant('Rent', 'Rent · R. Mehta') && !sameMerchant('Rent', 'Parents') && sameMerchant('HDFC car loan EMI', 'Car loan EMI'), 'whole-word matching');
  } },
  { name: 'forecast: sparse data never crashes', fn() {
    const empty = forecastCashflow({ categories, accounts: [], transactions: [], bills: [] }, '2026-11-20', { days: 30 });
    eq([empty.hasData, empty.startBalance, empty.lowest.balance, empty.series.length, empty.nextPayday, empty.safeBasis], [false, 0, 0, 31, null, 'days']);
    ok(empty.assumptions.notes.length >= 2, 'explains what is missing');
    const flat = forecastCashflow({ categories, accounts: [{ id: 'a', name: 'A', type: 'bank', balance: 1000 }], transactions: [], bills: [] }, '2026-11-20', { days: 60 });
    eq([flat.hasData, flat.endBalance, flat.safePerDay, flat.safeDays], [true, 1000, 33.33, 30]);
  } },

  // ---------------------------------------------------------------- debt
  { name: 'debt: hand-computed single debt (₹1,000 at 12%, ₹600/month)', fn() {
    const p = debtPlan([{ id: 'a', name: 'A', balance: 1000, apr: 12, minPayment: 600 }], { start: '2026-11-28' });
    // Month 1: 1000 + 10.00 − 600 = 410. Month 2: 410 + 4.10 = 414.10 paid → 14.10 interest.
    eq([p.months, p.totalInterest, p.totalPaid, p.debtFreeDate, p.neverPaysOff], [2, 14.1, 1014.1, '2027-01-28', false]);
    eq(p.series.map((s) => s.total), [1000, 410, 0]);
  } },
  { name: 'debt: avalanche vs snowball ordering and interest (hand-computed)', fn() {
    const debts = [{ id: 'd1', name: 'Card', balance: 1000, apr: 24, minPayment: 100 }, { id: 'd2', name: 'Loan', balance: 500, apr: 12, minPayment: 100 }];
    const av = debtPlan(debts, { extra: 300, strategy: 'avalanche' });
    const sb = debtPlan(debts, { extra: 300, strategy: 'snowball' });
    eq([av.order, sb.order], [['d1', 'd2'], ['d2', 'd1']]);
    eq([av.months, sb.months, av.monthlyPayment], [4, 4, 500]);
    near(av.totalInterest, 49.68, 0.006); // 20 + 12.40 + 4.648 + 5 + 4.05 + 3.0905 + 0.4919
    near(sb.totalInterest, 56.45, 0.006); // 20 + 18.40 + 10.889 + 1.1068 + 5 + 1.05
    eq([av.debts[0].payoffMonth, av.debts[1].payoffMonth, sb.debts[1].payoffMonth], [3, 4, 2]);
    near(av.debts[0].interest, 37.05, 0.006);
    const mn = debtPlan(debts, { extra: 300, strategy: 'minimum' });
    eq([mn.months, mn.extra, mn.monthlyPayment, mn.order], [12, 0, 200, ['d2', 'd1']]);
    const cmp = compareDebtStrategies(debts, { extra: 300 });
    ok(cmp.interestSaved > 0 && cmp.monthsSaved === 8, 'avalanche beats minimums');
    near(cmp.snowballExtraInterest, 6.77, 0.01);
  } },
  { name: 'debt: payments that never cover interest are flagged', fn() {
    const d = [{ id: 'cc', name: 'Card', balance: 100000, apr: 42, minPayment: 2000 }];
    const p = debtPlan(d, { strategy: 'avalanche' });
    eq([p.neverPaysOff, p.months, p.debtFreeDate, p.stuck, p.interestPerMonth], [true, null, null, ['cc'], 3500]);
    const fixed = debtPlan(d, { extra: 2000, strategy: 'avalanche' });
    ok(!fixed.neverPaysOff && fixed.months === 61, `₹4,000/month clears it in 61 months (got ${fixed.months})`);
    const cmp = compareDebtStrategies(d, { extra: 2000 });
    eq([cmp.minimum.neverPaysOff, cmp.interestSaved], [true, null]);
    eq(debtPlan([], {}).months, 0);
  } },
  { name: 'debt: defaults from accounts (card 42% / 5% or ₹500; loan EMI from Recurring) + overrides', fn() {
    const accounts = [
      { id: 'c1', name: 'Regalia', type: 'credit_card', balance: 23450 },
      { id: 'c2', name: 'Amazon card', type: 'credit_card', balance: 6000 },
      { id: 'c0', name: 'Paid card', type: 'credit_card', balance: 0 },
      { id: 'l1', name: 'Car loan', type: 'loan', subtype: 'Car loan', balance: 320000, interest_rate: 8.75 },
      { id: 'l2', name: 'Personal loan', type: 'loan', balance: 500000 },
      { id: 'b', name: 'Bank', type: 'bank', balance: 9000 },
    ];
    const bills = [{ id: 'x', name: 'Car loan EMI', amount: 11400, frequency: 'monthly', active: true }, { id: 'y', name: 'Netflix', amount: 649, active: true }];
    const txs = [tx('2026-10-22', 20000, 'transfer', 'cc_bill', 'Card bill', { to_account_id: 'c1' }), tx('2026-11-22', 23000, 'transfer', 'cc_bill', 'Card bill', { to_account_id: 'c1' })];
    const d = debtsFromAccounts(accounts, {}, { bills, transactions: txs, today: '2026-11-28' });
    const by = Object.fromEntries(d.map((x) => [x.id, x]));
    eq(d.map((x) => x.id), ['c1', 'c2', 'l2', 'l1'], 'cards first, then loans by balance');
    eq([by.c1.apr, by.c1.minPayment, by.c1.minSource, by.c1.paysMonthly], [42, 1173, 'rule', true]);
    eq([by.c2.minPayment, by.c2.paysMonthly], [500, false]);
    eq([by.l1.apr, by.l1.aprSource, by.l1.minPayment, by.l1.minSource], [8.75, 'account', 11400, 'bill']);
    eq([by.l2.apr, by.l2.minSource, by.l2.minPayment], [10.5, 'estimate', emiFor(500000, 10.5, 60)]);
    near(emiFor(500000, 10.5, 60), 10747, 1);
    const o = debtsFromAccounts(accounts, { c1: { apr: 36, min: '2500', include: false }, l2: { apr: '' } }, { bills });
    const c1 = o.find((x) => x.id === 'c1');
    eq([c1.apr, c1.minPayment, c1.include, c1.aprSource, c1.minSource], [36, 2500, false, 'custom', 'custom']);
    eq(o.find((x) => x.id === 'l2').apr, 10.5, 'blank override keeps the default');
    eq(debtPlan(o, {}).debts.map((x) => x.id).includes('c1'), false, 'excluded debts are skipped');
  } },

  // ---------------------------------------------------------------- financial independence
  { name: 'freedom: FI number, zero real return and sensitivity (hand-computed)', fn() {
    const p = freedomPlan({ annualExpenses: 600000, invested: 3000000, monthlySavings: 100000, returnPct: 6, inflationPct: 6, swrPct: 4, age: 30, start: '2026-11-28' });
    eq([p.fiNumber, p.realReturnPct, p.months, p.years, p.date, p.fiAge], [15000000, 0, 120, 10, '2036-11-28', 40]);
    near(p.progress, 0.2, 1e-9);
    eq([p.sensitivity.months, p.sensitivity.yearsSaved], [115, 0.4]); // ⌈12,000,000 / 105,000⌉ = 115
    eq(p.series[0].balance, 3000000);
    eq(p.series[10].balance, 15000000);
  } },
  { name: 'freedom: compounding at 1%/month, unreachable and already-FI cases', fn() {
    const p = freedomPlan({ annualExpenses: 36000, invested: 0, monthlySavings: 1000, returnPct: (1.01 ** 12 - 1) * 100, inflationPct: 0, swrPct: 4 });
    // 1000 × (1.01^m − 1) / 0.01 ≥ 900,000 ⇔ 1.01^m ≥ 10 ⇔ m ≥ 231.4
    eq([p.fiNumber, p.months], [900000, 232]);
    near(p.monthlyRealRate, 0.01, 1e-9);
    const never = freedomPlan({ annualExpenses: 1200000, invested: 0, monthlySavings: 1000, returnPct: 6, inflationPct: 6, swrPct: 4, start: '2026-11-28' });
    eq([never.months, never.years, never.date, never.reachable, never.sensitivity.yearsSaved], [null, null, null, false, null]);
    const done = freedomPlan({ annualExpenses: 400000, invested: 20000000, monthlySavings: 0 });
    eq([done.months, done.alreadyFI, done.progress], [0, true, 1]);
  } },
  { name: 'freedom: inputs from data (complete periods only; transfers are not spending)', fn() {
    const s = {
      profile: { month_start_day: 1, settings: { age: 31 } },
      categories,
      accounts: [{ id: 'mf', name: 'MF', type: 'investment', balance: 400000 }, { id: 'pf', name: 'EPF', type: 'investment', balance: 100000 }, { id: 'x', name: 'Old', type: 'investment', balance: 5, archived: true }, { id: 'bank', name: 'Bank', type: 'bank', balance: 70000 }],
      transactions: [
        tx('2026-09-01', 100000, 'income', 'salary', 'Acme'), tx('2026-09-05', 40000, 'expense', 'rent', 'Rent'), tx('2026-09-10', 20000, 'transfer', 'invest', 'SIP'),
        tx('2026-10-01', 100000, 'income', 'salary', 'Acme'), tx('2026-10-05', 50000, 'expense', 'rent', 'Rent'),
        tx('2026-11-01', 100000, 'income', 'salary', 'Acme'), tx('2026-11-02', 90000, 'expense', 'travel', 'Trip (current period, ignored)'),
      ],
    };
    const f = freedomInputs(s, '2026-11-15');
    eq([f.annualExpenses, f.monthlySavings, f.invested, f.months, f.basis, f.age], [540000, 55000, 500000, 2, 'history', 31]);
    const fresh = freedomInputs({ categories, accounts: [], transactions: [] }, '2026-11-15');
    eq([fresh.annualExpenses, fresh.invested, fresh.basis], [0, 0, 'none']);
  } },

  // ---------------------------------------------------------------- offline assistant: planner intents
  { name: 'assistant: run-out-of-money, debt-free and FIRE questions get planner intents', fn() {
    for (const [q, intent] of [
      ['Will I run out of money before payday?', 'forecast'], ['will i make it to payday', 'forecast'], ['show my cash flow forecast', 'forecast'], ['am I going broke', 'forecast'],
      ['When will I be debt free?', 'debt'], ['how do i pay off my credit cards', 'debt'], ['avalanche or snowball?', 'debt'], ['when will my loan end', 'debt'],
      ['When can I retire?', 'freedom'], ['What is my FIRE number?', 'freedom'], ['how far am I from financial independence', 'freedom'],
    ]) eq(detectIntent(q, PLAN_CTX), intent, q);
    // Existing behaviour is untouched.
    eq(QUICK_PROMPTS.artha.map((q) => detectIntent(q, PLAN_CTX)), ['month', 'budget', 'category', 'biggest', 'bills', 'save']);
    eq([detectIntent('what are my debts', PLAN_CTX), detectIntent("what's my salary", PLAN_CTX), detectIntent('how much can i spend per day', PLAN_CTX)], ['networth', 'income', 'safe']);
  } },
  { name: 'assistant: planner answers quote the context numbers', fn() {
    has(localAnswer('Will I run out of money?', PLAN_CTX), "**You shouldn't run out:**", 'lowest point is ₹2,51,896 on 30 Nov', 'Next payday: 1 Dec (about ₹1,45,000)', '**₹1,26,300/day** until payday', 'Rent ₹28,000 on 5 Dec');
    const tight = { ...PLAN_CTX, forecast: { ...PLAN_CTX.forecast, buffer: 260000, firstBelowBuffer: '2026-11-29' } };
    has(localAnswer('am i going to run short of cash', tight), '**Heads up — your balance could fall below your ₹2,60,000 buffer around 29 Nov.**');
    has(localAnswer('when am i debt free', PLAN_CTX), '**Debt: ₹3,52,370** across 2 balances', '**debt-free by Jul 2029** (32 months)', '₹311 less interest', 'Order: HDFC Regalia Gold → Car loan', 'costs about 42% a year');
    const stuck = { ...PLAN_CTX, debt: { ...PLAN_CTX.debt, avalanche: { months: null, neverPaysOff: true }, minimumOnly: { neverPaysOff: true } } };
    has(localAnswer('when will i be debt-free', stuck), 'never gets paid off', 'about ₹3,474/month');
    has(localAnswer('when am i debt free', { ...PLAN_CTX, debt: { total: 0, debts: [] } }), '**Nothing to pay off**');
    has(localAnswer('what is my FIRE number', PLAN_CTX), '**Your FI number: about ₹2,59,80,000**', '3.5% safe withdrawal', 'about 17 years', 'Dec 2043', 'about 0.7 years closer', 'Not financial advice');
    has(localAnswer('when can i retire', { ...PLAN_CTX, freedom: { ...PLAN_CTX.freedom, years: null, date: null } }), 'more than 60 years away');
  } },
  { name: 'assistant: planner intents never crash or print junk on missing/malformed context', fn() {
    const qs = ['Will I run out of money?', 'when am i debt free', 'what is my FIRE number', 'cash flow forecast', 'pay off my loans', 'retire early'];
    const ctxs = [undefined, null, {}, 'junk', { app: 'artha' }, { app: 'artha', forecast: 5, debt: 'x', freedom: [] },
      { app: 'artha', forecast: { lowest: { balance: 'abc' }, upcoming: [null, 1] }, debt: { debts: [null, {}], avalanche: 3 }, freedom: { fiNumber: -1 } },
      { app: 'artha', forecast: { lowest: { balance: 10, date: 7 }, nextPayday: { amount: 5 }, periodEnd: { balance: 2 } }, debt: { debts: [{ apr: 'x' }], avalanche: { months: 3 } }, freedom: { fiNumber: 100, years: 'x' } }];
    for (const c of ctxs) for (const q of qs) {
      const a = localAnswer(q, c);
      ok(typeof a === 'string' && a.trim().length > 0, `empty answer for ${q}`);
      ok(!/NaN|undefined|\[object Object\]|null/.test(a), `bad text for ${q} / ${JSON.stringify(c)}:\n${a}`);
    }
    has(localAnswer('Will I run out of money?', { app: 'artha' }), "I don't have a cash-flow forecast yet");
  } },
];

export default { name: 'planner', tests };
