// Tests for categorisation, transaction building, analytics, balances, CSV, formatting and demo data.
import { eq, ok, near } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { categorize, buildTransaction, matchAccount, recategorize, testPattern } from '../public/js/core/categorize.js';
import { parseSms } from '../public/js/core/sms-parser.js';
import { summarize, budgetRows, netWorth, detectRecurring, derive, spendValue } from '../public/js/core/analytics.js';
import { generateInsights } from '../public/js/core/insights.js';
import { generateDemo } from '../public/js/core/demo-data.js';
import { applyBalanceEffect } from '../public/js/data/balance.js';
import { parseCSV, detectHeader, guessMapping, parseDateFlexible, rowsToTransactions, detectDateOrder } from '../public/js/core/csv.js';
import { money, setCurrency } from '../public/js/lib/format.js';
import { periodFor, addMonths, nextMonthlyDate, startOfWeek, shiftPeriod } from '../public/js/lib/dates.js';
import { byId } from '../public/js/lib/util.js';

let n = 0;
const seed = () => seedCategoriesAndRules(() => `id${++n}`);
const { categories, rules } = seed();
const cat = (key) => categories.find((c) => c.key === key);
const catOf = (merchant, direction = 'debit', text = '') => {
  const m = categorize({ merchant, text, direction }, rules, categories);
  return m ? m.category.key : null;
};
const accounts = [
  { id: 'hdfc', name: 'HDFC Savings', type: 'bank', institution: 'HDFC Bank', last4: '4521', balance: 10000 },
  { id: 'icici', name: 'ICICI Savings', type: 'bank', institution: 'ICICI Bank', last4: '0917', balance: 5000 },
  { id: 'cash', name: 'Cash', type: 'cash', balance: 500 },
  { id: 'regalia', name: 'HDFC Regalia', type: 'credit_card', institution: 'HDFC Bank', last4: '7788', balance: 2000, credit_limit: 100000 },
  { id: 'groww', name: 'Groww MF', type: 'investment', institution: 'Groww', balance: 50000 },
  { id: 'car', name: 'Car loan', type: 'loan', balance: 300000 },
];
const RX = { receivedAt: Date.UTC(2026, 10, 26, 8, 0), timeZone: 'Asia/Kolkata' };
const build = (sms, extraRules = rules) => {
  const p = parseSms(sms, RX);
  ok(p, `parser returned null for: ${sms}`);
  return buildTransaction(p, { rules: extraRules, categories, accounts, defaultUpiApp: 'PhonePe', raw: sms });
};

const tests = [
  // ---------------------------------------------------------------- categorisation
  { name: 'Swiggy / Zomato → Eating Out', fn: () => { eq(catOf('Swiggy'), 'eating_out'); eq(catOf('ZOMATO LTD'), 'eating_out'); eq(catOf('BUNDL TECHNOLOGIES'), 'eating_out'); } },
  { name: 'Instamart beats Swiggy (longest keyword wins)', fn: () => eq(catOf('Swiggy Instamart'), 'groceries') },
  { name: 'Amazon → Food & Groceries (as requested)', fn: () => { eq(catOf('Amazon'), 'groceries'); eq(catOf('AMAZON PAY IN'), 'groceries'); } },
  { name: 'Amazon Prime → Subscriptions', fn: () => eq(catOf('Amazon Prime'), 'subscriptions') },
  { name: 'BookMyShow / BMS / Bigtree → Entertainment', fn: () => { eq(catOf('BookMyShow'), 'entertainment'); eq(catOf('BMS'), 'entertainment'); eq(catOf('BIGTREE ENTERTAINMENT'), 'entertainment'); } },
  { name: 'Short keywords match whole words only', fn: () => { eq(catOf('Uber'), 'transport'); eq(catOf('Ola Cabs'), 'transport'); ok(catOf('Motorola store') !== 'transport', 'motorola is not Ola'); ok(catOf('Credit Suisse') !== 'cc_bill', 'credit is not CRED'); eq(catOf('CRED'), 'cc_bill'); } },
  { name: 'JioMart (groceries) vs Jio (bills)', fn: () => { eq(catOf('JioMart'), 'groceries'); eq(catOf('Jio Prepaid'), 'bills'); } },
  { name: 'Investments are transfers', fn: () => { eq(catOf('Zerodha'), 'invest'); eq(cat('invest').type, 'transfer'); } },
  { name: 'User rule (priority 10) beats built-in', fn: () => {
    const mine = [...rules, { id: 'u1', pattern: 'amazon', category_id: cat('shopping').id, priority: 10 }];
    eq(categorize({ merchant: 'Amazon', direction: 'debit' }, mine, categories).category.key, 'shopping');
  } },
  { name: 'Credits: refund keyword when no merchant rule', fn: () => eq(catOf('Some shop', 'credit', 'Refund of Rs 499 credited'), 'refund') },
  { name: 'Credits: merchant refund stays in expense category', fn: () => eq(catOf('Swiggy', 'credit'), 'eating_out') },
  { name: 'Salary keyword in SMS text', fn: () => eq(catOf('Acme Corp', 'credit', 'Salary credited by NEFT'), 'salary') },
  { name: 'testPattern helper', fn: () => { eq(testPattern('swiggy|zomato', 'ZOMATO MEDIA'), 'zomato'); eq(testPattern('ola', 'motorola'), null); } },

  // ---------------------------------------------------------------- SMS → transaction
  { name: 'HDFC UPI SMS → expense, Eating Out, HDFC account, UPI', fn: () => {
    const t = build('Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808');
    eq(t.type, 'expense'); eq(t.amount, 450); eq(t.category_id, cat('eating_out').id); eq(t.account_id, 'hdfc'); eq(t.method, 'upi'); eq(t.app, 'PhonePe'); eq(t.ref, '633012345678'); eq(t.date, '2026-11-26');
  } },
  { name: 'Card spend at BIGTREE → Entertainment on the credit card', fn: () => {
    const t = build('ALERT: You\'ve spent Rs.1,299.00 on CREDIT Card xx7788 at BIGTREE ENTERTAINMENT on 2026-11-22:21:05:44. Avl bal - Rs.98,701.00, curr o/s - Rs.12,299.00. Not you? Call 18002586161.');
    eq(t.type, 'expense'); eq(t.account_id, 'regalia'); eq(t.category_id, cat('entertainment').id); eq(t.method, 'card');
  } },
  { name: 'ATM withdrawal → transfer bank → cash', fn: () => {
    const t = build('Rs.5000.00 withdrawn from A/c XX4521 at ATM on 25-11-26. Avl Bal Rs.12,345.00');
    eq(t.type, 'transfer'); eq(t.account_id, 'hdfc'); eq(t.to_account_id, 'cash'); eq(t.category_id, cat('atm').id);
  } },
  { name: 'Card bill payment (card side) → transfer into card', fn: () => {
    const t = build('Payment of Rs 23,450.00 has been received towards your HDFC Bank Credit Card ending 7788 on 15-11-2026. Thank you.');
    eq(t.type, 'transfer'); eq(t.to_account_id, 'regalia'); eq(t.account_id, null); eq(t.category_id, cat('cc_bill').id);
  } },
  { name: 'Dedupe ref falls back to a stable hash', fn: () => {
    const sms = 'Spent INR 1,299\nAxis Bank Card no. XX3344\n12-11-26 14:22:10 IST\nMYNTRA DESIGNS\nAvl Limit: INR 98,701';
    const a = build(sms); const b = build(sms);
    ok(a.ref && a.ref === b.ref, 'same SMS → same ref');
  } },
  { name: 'matchAccount uses last digits (ICICI shows 3)', fn: () => eq(matchAccount({ accountLast4: '917', isCard: false }, accounts).id, 'icici') },
  { name: 'recategorize applies new rules to uncategorised rows', fn: () => {
    const txs = [{ id: 't1', type: 'expense', merchant: 'Swiggy', category_id: null }, { id: 't2', type: 'expense', merchant: 'Unknown Person', category_id: null }];
    const ch = recategorize(txs, rules, categories);
    eq(ch.length, 1); eq(ch[0].id, 't1'); eq(ch[0].category_id, cat('eating_out').id);
  } },

  // ---------------------------------------------------------------- balances
  { name: 'Balance effects mirror the database trigger', fn: () => {
    const acc = JSON.parse(JSON.stringify(accounts));
    applyBalanceEffect(acc, { type: 'expense', amount: 100, account_id: 'hdfc' });
    applyBalanceEffect(acc, { type: 'expense', amount: 300, account_id: 'regalia' });
    applyBalanceEffect(acc, { type: 'transfer', amount: 1000, account_id: 'hdfc', to_account_id: 'regalia' });
    applyBalanceEffect(acc, { type: 'income', amount: 50, account_id: 'icici' });
    applyBalanceEffect(acc, { type: 'expense', amount: 999, account_id: 'hdfc', affects_balance: false });
    eq(acc.find((a) => a.id === 'hdfc').balance, 8900);
    eq(acc.find((a) => a.id === 'regalia').balance, 1300);
    eq(acc.find((a) => a.id === 'icici').balance, 5050);
    applyBalanceEffect(acc, { type: 'expense', amount: 100, account_id: 'hdfc' }, -1);
    eq(acc.find((a) => a.id === 'hdfc').balance, 9000, 'reversal');
  } },
  { name: 'Net worth subtracts cards and loans', fn: () => {
    const nw = netWorth(accounts);
    eq(nw.assets, 65500); eq(nw.liabilities, 302000); eq(nw.net, -236500); eq(nw.liquid, 15500);
  } },

  // ---------------------------------------------------------------- analytics
  { name: 'Refunds reduce category spend; transfers are ignored', fn: () => {
    const catMap = byId(categories);
    const txs = [
      { type: 'expense', amount: 1000, category_id: cat('shopping').id, date: '2026-11-02' },
      { type: 'income', amount: 300, category_id: cat('shopping').id, date: '2026-11-03' },
      { type: 'income', amount: 50000, category_id: cat('salary').id, date: '2026-11-01' },
      { type: 'transfer', amount: 15000, category_id: cat('invest').id, date: '2026-11-05' },
    ];
    const s = summarize(txs, catMap);
    eq(s.spend, 700); eq(s.income, 50000); eq(s.byCat.get(cat('shopping').id), 700); near(s.savingsRate, 0.986, 0.001);
    eq(spendValue(txs[3], catMap), 0);
  } },
  { name: 'Budget states: ok / warn / over / pace', fn: () => {
    const cats = [
      { id: 'a', type: 'expense', monthly_limit: 1000, alert_at: 80 },
      { id: 'b', type: 'expense', monthly_limit: 1000, alert_at: 80 },
      { id: 'c', type: 'expense', monthly_limit: 1000, alert_at: 80 },
      { id: 'd', type: 'expense', monthly_limit: 1000, alert_at: 80 },
    ];
    const summary = { byCat: new Map([['a', 100], ['b', 850], ['c', 1200], ['d', 600]]), countByCat: new Map() };
    const p = periodFor('2026-11-10', 1);
    const rows = Object.fromEntries(budgetRows(cats, summary, p, '2026-11-10').map((r) => [r.cat.id, r.state]));
    eq([rows.a, rows.b, rows.c, rows.d], ['ok', 'warn', 'over', 'pace']);
  } },
  { name: 'Recurring detection finds Netflix, ignores frequent Swiggy', fn: () => {
    const txs = [];
    for (const m of ['07', '08', '09', '10', '11']) {
      txs.push({ type: 'expense', merchant: 'Netflix', amount: 649, date: `2026-${m}-12`, category_id: 'x' });
      for (const d of ['03', '09', '17', '24']) txs.push({ type: 'expense', merchant: 'Swiggy', amount: 300 + Number(d), date: `2026-${m}-${d}` });
    }
    const r = detectRecurring(txs, '2026-11-28');
    eq(r.map((x) => x.merchant), ['Netflix']); eq(r[0].amount, 649); eq(r[0].next, '2026-12-12');
  } },

  // ---------------------------------------------------------------- dates & formatting
  { name: 'Salary-day periods (start day 25)', fn: () => {
    eq(periodFor('2026-11-28', 25), { start: '2026-11-25', end: '2026-12-24', days: 30, key: '2026-11-25', startDay: 25 });
    eq(periodFor('2026-11-10', 25).start, '2026-10-25');
    eq(shiftPeriod(periodFor('2026-01-15', 1), -1).start, '2025-12-01');
  } },
  { name: 'Date helpers', fn: () => {
    eq(addMonths('2026-01-31', 1), '2026-02-28'); eq(nextMonthlyDate(5, '2026-11-28'), '2026-12-05'); eq(nextMonthlyDate(31, '2026-02-10'), '2026-02-28'); eq(startOfWeek('2026-11-28'), '2026-11-23');
  } },
  { name: 'Indian money formatting', fn: () => {
    setCurrency('INR', 'en-IN');
    eq(money(124856), '₹1,24,856'); eq(money(1250000, { compact: true }), '₹12.5L'); eq(money(10000000, { compact: true }), '₹1Cr'); eq(money(4500, { compact: true }), '₹4.5K'); eq(money(-500), '\u2212₹500'); eq(money(250, { sign: true }), '+₹250');
  } },

  // ---------------------------------------------------------------- CSV import
  { name: 'CSV statement import (HDFC-style)', fn: () => {
    const csv = 'HDFC BANK Ltd.\nStatement of account\n\nDate,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance\n'
      + '02/11/26,UPI-SWIGGY-swiggy@icici-ICIC0000001-633012345678-Payment,0000633012345678,02/11/26,"1,250.00",,"98,750.00"\n'
      + '01/11/26,"NEFT CR-HDFC0000001-ACME TECHNOLOGIES PVT LTD-SALARY NOV",0000N12345,01/11/26,,"1,45,000.00","1,00,000.00"\n';
    const rows = parseCSV(csv);
    const hi = detectHeader(rows);
    eq(rows[hi][0], 'Date');
    const mapping = guessMapping(rows[hi]);
    eq([mapping.date, mapping.desc, mapping.debit, mapping.credit], [0, 1, 4, 5]);
    const body = rows.slice(hi + 1);
    eq(detectDateOrder(body.map((r) => r[0])), 'dmy');
    const txs = rowsToTransactions(body, { mapping, order: 'dmy', accountId: 'hdfc', rules, categories });
    eq(txs.length, 2);
    eq([txs[0].type, txs[0].amount, txs[0].category_id, txs[0].date], ['expense', 1250, cat('eating_out').id, '2026-11-02']);
    eq([txs[1].type, txs[1].amount, txs[1].category_id], ['income', 145000, cat('salary').id]);
  } },
  { name: 'Flexible date parsing', fn: () => {
    eq(parseDateFlexible('05-Nov-2026'), '2026-11-05'); eq(parseDateFlexible('2026-11-05'), '2026-11-05'); eq(parseDateFlexible('11/05/2026', 'mdy'), '2026-11-05'); eq(parseDateFlexible('5 November 26'), '2026-11-05');
  } },

  // ---------------------------------------------------------------- demo + derived model
  { name: 'Demo data builds a complete, consistent model', fn: () => {
    const demo = generateDemo('2026-11-28');
    const ids = new Set(demo.categories.map((c) => c.id));
    ok(demo.transactions.length > 150, 'plenty of transactions');
    ok(demo.transactions.every((t) => !t.category_id || ids.has(t.category_id)), 'valid category ids');
    ok(demo.transactions.every((t) => t.date <= '2026-11-28'), 'no future transactions');
    const D = derive(demo, '2026-11-28', 0);
    ok(D.sum.spend > 0 && D.sum.income > 0, 'spend & income');
    ok(D.budgets.some((b) => b.cat.key === 'eating_out' && b.state === 'over'), 'eating-out budget is over in the demo');
    ok(D.health.score > 0 && D.health.score <= 100, 'health score in range');
    const ins = generateInsights(D, demo);
    ok(ins.length >= 5, `insights generated (${ins.length})`);
    ok(ins.every((x) => x.title && x.body && x.tone), 'insight shape');
  } },
];

export default { name: 'core', tests };
