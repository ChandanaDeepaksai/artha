// Money accuracy: payment apps (Amazon Pay, Paytm, PhonePe…) never decide a category by their own name,
// credit card bills paid through any app are transfers (not spending), wallet top-ups are transfers,
// card-side payments pair with bank-side debits, and "Always categorise" is never offered (or switched
// on silently) where one rule can't be right.
import { eq, ok } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import {
  buildTransaction, categorize, recategorize, intermediaryOf, learnPolicy, paymentContext,
  linkCardPayments, findCardPaymentMatch, suggestTransaction, paymentAppOf, suspectCardBills, NOT_CARD_BILL_TAG, classifyPayment,
} from '../public/js/core/categorize.js';
import { parseSms } from '../public/js/core/sms-parser.js';
import { rowsToTransactions } from '../public/js/core/csv.js';

let n = 0;
const { categories, rules } = seedCategoriesAndRules(() => `m${++n}`);
const cat = (key) => categories.find((c) => c.key === key);
const keyOf = (id) => (categories.find((c) => c.id === id) || {}).key || null;
const accounts = [
  { id: 'hdfc', name: 'HDFC Savings', type: 'bank', institution: 'HDFC Bank', last4: '4521', balance: 10000 },
  { id: 'icici', name: 'ICICI Savings', type: 'bank', institution: 'ICICI Bank', last4: '0917', balance: 5000 },
  { id: 'amzcc', name: 'Amazon Pay ICICI', type: 'credit_card', institution: 'ICICI Bank', last4: '1203', balance: 14000, credit_limit: 150000 },
  { id: 'apay', name: 'Amazon Pay balance', type: 'wallet', subtype: 'Amazon Pay', institution: 'Amazon Pay', balance: 500 },
];
const RX = { receivedAt: Date.UTC(2026, 11, 1, 6, 0), timeZone: 'Asia/Kolkata' };
const build = (sms, extraRules = rules) => {
  const p = parseSms(sms, RX);
  ok(p, `parser returned null for: ${sms}`);
  return buildTransaction(p, { rules: extraRules, categories, accounts, defaultUpiApp: 'PhonePe', raw: sms });
};

// The user's case: a credit card bill paid in the Amazon Pay app, as different banks word the debit.
const AMAZON_PAY_DEBITS = [
  'Sent Rs.14000.00 From HDFC Bank A/C *4521 To AMAZON PAY On 01/12/26 Ref 433512345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808',
  'ICICI Bank Acct XX917 debited for Rs 14000.00 on 01-Dec-26; Amazon Pay credited. UPI:433512345678. Call 18002662 for dispute. SMS BLOCK 917 to 9215676766.',
  'Dear UPI user A/C X4521 debited by 14000.0 on date 01Dec26 trf to AMAZON PAY Refno 433512345678. If not u? call 1800111109. -SBI',
  'INR 14000.00 debited A/c no. XX4521 01-12-26, 10:32:11 UPI/P2M/433512345678/AMAZON PAY Not you? SMS BLOCKUPI to 919951860002 Axis Bank',
  'Sent Rs.14000.00 from Kotak Bank AC X4521 to amazonpay@apl on 01-12-26.UPI Ref 433512345678. Not you, https://kotak.com/KBANKT/Fraud',
];

const tests = [
  // ---------------------------------------------------------------- the reported bug
  { name: 'a credit card bill paid through Amazon Pay is never filed under groceries (5 bank formats)', fn: () => {
    for (const sms of AMAZON_PAY_DEBITS) {
      const t = build(sms);
      ok(keyOf(t.category_id) !== 'groceries', `${sms.slice(0, 40)}… → ${keyOf(t.category_id)}`);
      eq(t.merchant, 'Amazon Pay', `payee shown as the payment app: ${sms.slice(0, 30)}`);
      eq(t._via, 'Amazon Pay');
      eq(t.category_id, null, 'no confident wrong guess: it goes to Needs review');
    }
  } },
  { name: 'when the text says it is a card bill, it is a Credit Card Bill transfer immediately', fn: () => {
    const cases = [
      'Rs.14,000.00 debited from A/c XX4521 on 01-12-26 for Amazon Pay - Credit Card Bill Payment. UPI Ref 433512345678',
      'Dear Customer, Rs 14,000.00 has been debited from account **4521 towards AMAZON PAY - ICICI CREDIT CARD on 01-12-26. Ref 433512345678',
      'Your a/c XX4521 is debited for Rs.14,000.00 on 01-12-26 via Amazon Pay towards card bill payment. Avl Bal Rs.40,000.00',
    ];
    for (const sms of cases) {
      const t = build(sms);
      eq(keyOf(t.category_id), 'cc_bill', sms.slice(0, 50));
      eq(t.type, 'transfer', 'a card bill is a transfer, not spending');
      eq(t.account_id, 'hdfc', 'paid from the bank account');
    }
  } },
  { name: 'Amazon Pay used for bills, recharges, FASTag and insurance is read from the text', fn: () => {
    eq(keyOf(build('Rs.1,240.00 debited from A/c XX4521 on 01-12-26 to Amazon Pay for BESCOM electricity bill payment. UPI Ref 433512345678').category_id), 'bills');
    eq(keyOf(build('Sent Rs.299.00 From HDFC Bank A/C *4521 To AMAZON PAY On 01/12/26 for Jio prepaid recharge Ref 433512345679').category_id), 'bills');
    eq(keyOf(build('Sent Rs.500.00 From HDFC Bank A/C *4521 To AMAZON PAY On 01/12/26 FASTag recharge Ref 433512345680').category_id), 'transport');
    eq(keyOf(build('Rs.8,450.00 debited from A/c XX4521 on 01-12-26 to Amazon Pay towards health insurance premium. UPI Ref 433512345681').category_id), 'insurance');
  } },
  { name: 'adding money to Amazon Pay balance is a transfer into the wallet account', fn: () => {
    const t = build('Rs 2,000.00 debited from A/c XX4521 on 01-12-26 for adding money to Amazon Pay balance. UPI Ref 433512345682');
    eq([t.type, keyOf(t.category_id), t.account_id, t.to_account_id], ['transfer', 'self', 'hdfc', 'apay']);
  } },
  { name: 'an Amazon order paid with a card still follows your Amazon rule', fn: () => {
    const t = build('INR 1,299.00 spent using ICICI Bank Card XX1203 on 01-Dec-26 on AMAZON PAY IN. Avl Limit: INR 1,23,456.00.');
    eq(t.merchant, 'Amazon');
    eq(keyOf(t.category_id), 'groceries', 'Amazon → Food & Groceries, as configured');
    eq(t.account_id, 'amzcc');
  } },
  { name: 'the card-side "payment received" SMS stays a transfer into the card', fn: () => {
    const t = build('Payment of INR 14,000.00 received on your Amazon Pay ICICI Bank Credit Card XX1203 on 01-Dec-26. Thank you.');
    eq([t.type, keyOf(t.category_id), t.to_account_id, t.account_id], ['transfer', 'cc_bill', 'amzcc', null]);
  } },
  { name: 'a card spend that merely mentions "debited from your credit card account" is not a bill payment', fn: () => {
    const t = build('Rs.640.00 debited from your Credit Card account XX1203 at SWIGGY on 01-12-26. Avl Lmt Rs 49,360.');
    ok(keyOf(t.category_id) !== 'cc_bill', `got ${keyOf(t.category_id)}`);
    eq(t.type, 'expense');
  } },

  // ---------------------------------------------------------------- engine pieces
  { name: 'payment apps are recognised; real merchants are not', fn: () => {
    for (const m of ['Amazon Pay', 'Paytm', 'PhonePe', 'Google Pay', 'BillDesk', 'Razorpay', 'BBPS']) ok(intermediaryOf(m), m);
    for (const m of ['Amazon', 'Swiggy', 'Udupi Grand', 'Amazon Prime', '']) ok(!intermediaryOf(m), m || '(empty)');
  } },
  { name: 'payment context reader: card bill, wallet, bills — and a card spend is never a card bill', fn: () => {
    eq(paymentContext('payment towards ICICI credit card via Amazon Pay'), 'cc_bill');
    eq(paymentContext('added money to your Paytm wallet'), 'wallet');
    eq(paymentContext('FASTag recharge'), 'transport');
    eq(paymentContext('BESCOM bill payment'), 'bills');
    eq(paymentContext('spent on credit card at Amazon', { cardSpend: true }), null);
    eq(paymentContext('UPI payment to AMAZON PAY ref 4335'), null);
  } },
  { name: 'categorize(): the app name alone never matches the generic "amazon" rule; your own rule for it does', fn: () => {
    eq(categorize({ merchant: 'Amazon Pay', direction: 'debit', via: 'Amazon Pay' }, rules, categories), null);
    const mine = [...rules, { id: 'u1', pattern: 'amazon pay', category_id: cat('bills').id, priority: 10, is_default: false }];
    eq(categorize({ merchant: 'Amazon Pay', direction: 'debit', via: 'Amazon Pay' }, mine, categories).category.key, 'bills');
    eq(categorize({ merchant: 'Amazon', direction: 'debit' }, rules, categories).category.key, 'groceries', 'the store rule is untouched');
  } },
  { name: 'recategorize() leaves Amazon Pay UPI payments alone when an "amazon" rule is learnt', fn: () => {
    const txs = [
      { id: 't1', merchant: 'Amazon Pay', method: 'upi', type: 'expense', category_id: null, raw: 'Sent Rs.14000 To AMAZON PAY' },
      { id: 't2', merchant: 'Amazon', method: 'card', type: 'expense', category_id: null, raw: 'spent on AMAZON PAY IN' },
    ];
    const learnt = [...rules, { id: 'u2', pattern: 'amazon', category_id: cat('shopping').id, priority: 10, is_default: false }];
    const ch = recategorize(txs, learnt, categories, { onlyUncategorized: true });
    eq(ch.map((c) => c.id), ['t2']);
  } },

  // ---------------------------------------------------------------- pairing bank debits with card payments
  { name: 'a bank debit pairs with the card’s payment-received credit and becomes the card bill', fn: () => {
    const txs = [
      { id: 'card', type: 'transfer', category_id: cat('cc_bill').id, account_id: null, to_account_id: 'amzcc', amount: 14000, date: '2026-12-01', merchant: 'Credit Card Payment' },
      { id: 'bank', type: 'expense', category_id: null, account_id: 'hdfc', amount: 14000, date: '2026-12-01', merchant: 'Amazon Pay', method: 'upi' },
      { id: 'other', type: 'expense', category_id: cat('shopping').id, account_id: 'hdfc', amount: 14000, date: '2026-12-01', merchant: 'Croma', method: 'card' },
    ];
    const ch = linkCardPayments(txs, categories, accounts);
    eq(ch.length, 1);
    eq([ch[0].id, ch[0].patch.type, keyOf(ch[0].patch.category_id)], ['bank', 'transfer', 'cc_bill']);
    ok(/Amazon Pay ICICI/.test(ch[0].reason), ch[0].reason);
    eq(linkCardPayments(txs.map((t) => (t.id === 'bank' ? { ...t, amount: 13000 } : t)), categories, accounts).length, 0, 'different amount: no pair');
    eq(linkCardPayments(txs.map((t) => (t.id === 'bank' ? { ...t, date: '2026-11-20' } : t)), categories, accounts).length, 0, 'too far apart: no pair');
    ok(!findCardPaymentMatch({ id: 'x', type: 'expense', account_id: 'amzcc', amount: 14000, date: '2026-12-01' }, txs, categories, accounts), 'a card cannot pay a card bill');
  } },
  { name: 'suggestions: a paired debit is a confident card bill; an unexplained Amazon Pay debit asks instead of guessing groceries', fn: () => {
    const card = { id: 'card', type: 'transfer', category_id: cat('cc_bill').id, account_id: null, to_account_id: 'amzcc', amount: 14000, date: '2026-12-01' };
    const bank = { id: 'bank', type: 'expense', category_id: null, account_id: 'hdfc', amount: 14000, date: '2026-12-01', merchant: 'Amazon Pay', method: 'upi', raw: 'Sent Rs.14000 To AMAZON PAY' };
    const s1 = suggestTransaction(bank, categories, [card, bank], { accounts });
    eq([s1.category.key, s1.type, s1.confidence], ['cc_bill', 'transfer', 'high']);
    const pastAmazon = { id: 'p1', type: 'expense', merchant: 'Amazon', category_id: cat('groceries').id, amount: 800, date: '2026-11-20' };
    const s2 = suggestTransaction({ ...bank, amount: 640 }, categories, [pastAmazon], { accounts });
    eq([s2.category.key, s2.confidence], ['groceries', 'low'], 'small Amazon Pay payment: maybe an Amazon order, but only a low-confidence guess');
    const s3 = suggestTransaction({ ...bank, amount: 9000 }, categories, [pastAmazon], { accounts });
    eq([s3.category.key, s3.type, s3.confidence], ['cc_bill', 'transfer', 'low']);
  } },

  // ---------------------------------------------------------------- older rows, unknown cards, review queue
  { name: 'rows saved by the old version ("Amazon" + "AMAZON PAY" in the SMS) are recognised as payment-app payments', fn: () => {
    const legacy = { id: 'l1', type: 'expense', merchant: 'Amazon', method: 'upi', account_id: 'hdfc', raw: 'Sent Rs.14000.00 From HDFC Bank A/C *4521 To AMAZON PAY On 01/12/26' };
    eq(paymentAppOf(legacy, accounts) && paymentAppOf(legacy, accounts).name, 'Amazon Pay');
    eq(paymentAppOf({ ...legacy, method: 'card' }, accounts), null, 'a card purchase at "AMAZON PAY IN" is an order');
    eq(paymentAppOf({ ...legacy, account_id: 'amzcc', method: 'other' }, accounts), null, 'paid from a credit card: an order');
    eq(paymentAppOf({ ...legacy, raw: 'Sent Rs.799 To AMAZON' }, accounts), null, 'plain Amazon stays a store');
    eq(paymentAppOf({ ...legacy, type: 'income' }, accounts), null);
  } },
  { name: 'a card payment SMS for a card that is not set up in Artha still pairs (medium confidence)', fn: () => {
    const credit = { id: 'c', type: 'transfer', category_id: cat('cc_bill').id, account_id: null, to_account_id: null, amount: 5600, date: '2026-12-02', raw: 'Payment of Rs 5,600.00 received towards your SBI Card ending 9012. Thank you.' };
    const debit = { id: 'd', type: 'expense', category_id: null, account_id: 'hdfc', amount: 5600, date: '2026-12-01', merchant: 'BillDesk', method: 'netbanking' };
    const m = findCardPaymentMatch(debit, [credit, debit], categories, accounts);
    ok(m && m.credit.id === 'c' && m.card === null, JSON.stringify(m));
    eq(suggestTransaction(debit, categories, [credit, debit], { accounts }).confidence, 'medium');
    eq(linkCardPayments([credit, debit], categories, accounts).map((x) => x.id), ['d'], 'payment-app debit + card payment: safe to link');
    const notCredit = { ...credit, raw: 'Rs 5,600.00 debited from your HDFC a/c for card bill' };
    eq(findCardPaymentMatch(debit, [notCredit, debit], categories, accounts), null, 'a bank-side debit is not a card-side credit');
  } },
  { name: 'a card payment already explained by its own bank debit is not reused for an unrelated purchase', fn: () => {
    const credit = { id: 'c', type: 'transfer', category_id: cat('cc_bill').id, account_id: null, to_account_id: 'amzcc', amount: 3000, date: '2026-12-01' };
    const bankBill = { id: 'b', type: 'transfer', category_id: cat('cc_bill').id, account_id: 'hdfc', to_account_id: null, amount: 3000, date: '2026-12-01' };
    const order = { id: 'o', type: 'expense', category_id: null, account_id: 'icici', amount: 3000, date: '2026-12-02', merchant: 'Amazon Pay', method: 'upi' };
    eq(findCardPaymentMatch(order, [credit, bankBill, order], categories, accounts), null);
    eq(linkCardPayments([credit, bankBill, order], categories, accounts).length, 0);
  } },
  { name: 'suspectCardBills(): flags card bills counted as spending, newest data only, and respects "No, it was spending"', fn: () => {
    const g = cat('groceries').id;
    const txs = [
      { id: 'legacy', type: 'expense', merchant: 'Amazon', category_id: g, method: 'upi', account_id: 'hdfc', amount: 14000, date: '2026-12-01', raw: 'Sent Rs.14000.00 From HDFC Bank A/C *4521 To AMAZON PAY' },
      { id: 'small', type: 'expense', merchant: 'Amazon Pay', category_id: g, method: 'upi', account_id: 'hdfc', amount: 499, date: '2026-12-01', raw: 'Sent Rs.499 To AMAZON PAY' },
      { id: 'says', type: 'expense', merchant: 'HDFC', category_id: cat('bills').id, method: 'netbanking', account_id: 'hdfc', amount: 2300, date: '2026-11-30', raw: 'Rs 2300 debited from a/c XX4521 towards your HDFC credit card bill payment' },
      { id: 'card', type: 'expense', merchant: 'Amazon', category_id: g, method: 'card', account_id: 'amzcc', amount: 14000, date: '2026-12-01', raw: 'spent on AMAZON PAY IN' },
      { id: 'old', type: 'expense', merchant: 'Amazon Pay', category_id: g, method: 'upi', account_id: 'hdfc', amount: 9000, date: '2026-01-05', raw: 'Sent Rs.9000 To AMAZON PAY' },
      { id: 'told', type: 'expense', merchant: 'Amazon Pay', category_id: g, method: 'upi', account_id: 'hdfc', amount: 6000, date: '2026-12-01', raw: 'Sent Rs.6000 To AMAZON PAY', tags: [NOT_CARD_BILL_TAG] },
    ];
    const got = suspectCardBills(txs, categories, accounts, { today: '2026-12-02' });
    eq(got.map((x) => x.tx.id).sort(), ['legacy', 'says']);
    ok(/Food & Groceries/.test(got.find((x) => x.tx.id === 'legacy').reason), got[0].reason);
    eq(got.find((x) => x.tx.id === 'says').confidence, 'high');
  } },
  { name: 'statement (CSV) import tells Amazon Pay apart from Amazon orders too', fn: () => {
    const mapping = { date: 0, desc: 1, debit: 2, credit: 3, amount: -1, type: -1, ref: -1 };
    const rows = [
      ['01/12/2026', 'UPI/433512345678/AMAZON PAY/amazonpay@apl/Payment', '14000.00', ''],
      ['01/12/2026', 'UPI/433512345679/AMAZON PAY/amazonpay@apl/CC BILL PAYMENT', '5000.00', ''],
    ];
    const bank = rowsToTransactions(rows, { mapping, order: 'dmy', accountId: 'hdfc', accounts, rules, categories });
    eq(bank.map((t) => [t.merchant, keyOf(t.category_id), t.type]), [['Amazon Pay', null, 'expense'], ['Amazon Pay', 'cc_bill', 'transfer']]);
    const card = rowsToTransactions([['01/12/2026', 'AMAZON PAY IN GURGAON', '1299.00', '']], { mapping, order: 'dmy', accountId: 'amzcc', accounts, rules, categories });
    eq([card[0].merchant, keyOf(card[0].category_id)], ['Amazon', 'groceries'], 'an Amazon order on the card keeps the Amazon rule');
  } },
  { name: 'classifyPayment(): the shared decision used by SMS, email and statement import', fn: () => {
    const c1 = classifyPayment({ merchant: 'Amazon', merchantRaw: 'AMAZON PAY', text: 'Sent Rs.14000 To AMAZON PAY', direction: 'debit' }, { rules, categories });
    eq([c1.merchant, c1.category, c1.via && c1.via.name], ['Amazon Pay', null, 'Amazon Pay']);
    const c2 = classifyPayment({ merchant: 'Paytm', text: 'Rs 299 paid to Paytm for Airtel prepaid recharge', direction: 'debit' }, { rules, categories });
    eq(c2.category.key, 'bills');
    const c3 = classifyPayment({ merchant: 'Swiggy', text: 'Rs 450 to SWIGGY', direction: 'debit' }, { rules, categories });
    eq(c3.category.key, 'eating_out');
  } },

  // ---------------------------------------------------------------- "Always categorise" policy
  { name: '"Always categorise" is not offered for payment apps, and is off by default for marketplaces', fn: () => {
    eq(learnPolicy('Amazon Pay').allowed, false);
    ok(/payment app/.test(learnPolicy('Amazon Pay').why));
    eq([learnPolicy('Amazon').allowed, learnPolicy('Amazon').defaultOn], [true, false]);
    eq([learnPolicy('Udupi Grand').allowed, learnPolicy('Udupi Grand').defaultOn], [true, true]);
    eq(learnPolicy('9876543210@ybl').allowed, false);
    eq(learnPolicy('Unknown').allowed, false);
    eq(learnPolicy('Swiggy', { type: 'transfer' }).allowed, false);
  } },
];

export default { name: 'money-accuracy', tests };
