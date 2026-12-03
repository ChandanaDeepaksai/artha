// Deals insights: card caps, card advice, membership value, "Deals saved you ₹X" and price memory.
import { eq, ok } from './assert.js';
import {
  platformOfTransaction, rewardPeriod, rewardUsage, capFor, cardAdvice, MEMBERSHIP_PLANS, membershipValue,
  matchPicks, savingsSummary, itemKey, priceStats,
} from '../public/js/core/deal-insights.js';
import { CARD_REWARDS, catalogOffers, FEE_MODELS } from '../public/js/core/deal-catalog.js';
import { cardsFromAccounts } from '../public/js/core/deals.js';
import { generateDemo } from '../public/js/core/demo-data.js';

const TODAY = '2026-11-29';
const reward = (id) => CARD_REWARDS.find((r) => r.id === id);
const offer = (id) => catalogOffers().find((o) => o.id === id);
let seq = 0;
const tx = (date, merchant, amount, account_id = 'acc-bank', extra = {}) => ({
  id: `t${++seq}`, date, time: '13:00', amount, type: 'expense', category_id: null, account_id, merchant, method: account_id === 'acc-bank' ? 'upi' : 'card', app: null, raw: null, ...extra,
});
const ACC = {
  bank: { id: 'acc-bank', type: 'bank', name: 'HDFC Savings', institution: 'HDFC Bank' },
  swiggy: { id: 'acc-swiggy', type: 'credit_card', name: 'Swiggy HDFC Bank', institution: 'HDFC Bank', due_day: 22 },
  hsbc: { id: 'acc-hsbc', type: 'credit_card', name: 'HSBC Live+', institution: 'HSBC' },
  airtel: { id: 'acc-airtel', type: 'credit_card', name: 'Airtel Axis Bank', institution: 'Axis Bank', due_day: 12 },
  apay: { id: 'acc-apay', type: 'credit_card', name: 'Amazon Pay ICICI', institution: 'ICICI Bank', due_day: 5 },
};

const tests = [
  // ---------------------------------------------------------------- platformOfTransaction
  { name: 'platformOfTransaction reads merchants, legal names and families', fn() {
    const cases = {
      'Swiggy Instamart': 'instamart', Instamart: 'instamart', Swiggy: 'swiggy', 'Bundl Technologies Pvt Ltd': 'swiggy', 'Swiggy Dineout': 'swiggy',
      'Zomato Ltd': 'zomato', 'Bigtree Entertainment': 'bookmyshow', BookMyShow: 'bookmyshow', 'AMAZON PAY INDIA': 'amazon', Amazon: 'amazon',
      'Flipkart Internet': 'flipkart', 'Blink Commerce Pvt Ltd': 'blinkit', Blinkit: 'blinkit', 'KiranaKart Technologies': 'zepto', Zepto: 'zepto',
      BigBasket: 'bigbasket', 'Innovative Retail Concepts': 'bigbasket', Myntra: 'myntra', AJIO: 'ajio', Meesho: 'meesho', 'District by Zomato': 'district',
      'Uber India Systems': 'uber', Ola: 'ola', 'ANI Technologies': 'ola', Rapido: 'rapido', 'Roppen Transportation': 'rapido', 'Namma Yatri': 'namma_yatri',
      'Tata 1mg': 'tata1mg', PharmEasy: 'pharmeasy', 'Apollo Pharmacy': 'apollo247', Netmeds: 'netmeds', magicpin: 'magicpin', EatSure: 'eatsure',
      'Ola Electric': null, Motorola: null, 'Coca Cola': null, 'Meghana Foods': null, 'PVR INOX': null, 'Rahul Verma': null,
    };
    for (const [merchant, want] of Object.entries(cases)) eq(platformOfTransaction({ merchant }), want, merchant);
    eq(platformOfTransaction(null), null);
    eq(platformOfTransaction({}), null);
  } },
  { name: 'platformOfTransaction falls back to the SMS text, ignoring card names and payment apps', fn() {
    eq(platformOfTransaction({ merchant: 'Unknown', raw: 'Rs.450.00 spent on your Swiggy HDFC Bank Credit Card XX1234 at ZEPTO on 28-11-26' }), 'zepto');
    eq(platformOfTransaction({ merchant: '', raw: 'Your Amazon Pay ICICI Bank Credit Card XX1203 has been used for INR 640.00 at SWIGGY on 28-Nov-26' }), 'swiggy');
    eq(platformOfTransaction({ merchant: 'Unknown', raw: 'INR 250 debited via Amazon Pay UPI to Uber India' }), 'uber');
    eq(platformOfTransaction({ merchant: 'Unknown', raw: 'Flipkart Axis Bank card XX9 used for Rs 900' }), null, 'card name alone is not a merchant');
    eq(platformOfTransaction({ merchant: 'Rahul Verma', app: 'Amazon Pay' }), null, 'UPI app is not the merchant');
    eq(platformOfTransaction({ merchant: 'Unknown', app: 'Rapido' }), 'rapido');
  } },

  // ---------------------------------------------------------------- rewardPeriod
  { name: 'rewardPeriod: calendar month, statement cycle from due_day, statement quarter', fn() {
    eq(rewardPeriod(reward('card:millennia'), ACC.swiggy, TODAY), { start: '2026-11-01', end: '2026-11-30', label: 'Nov 2026', kind: 'month', statementDay: null });
    eq(rewardPeriod(reward('card:swiggy-hdfc'), ACC.swiggy, TODAY), { start: '2026-11-03', end: '2026-12-02', label: '3 Nov – 2 Dec', kind: 'cycle', statementDay: 2 });
    const apay = rewardPeriod(reward('card:sbi-cashback'), ACC.apay, TODAY); // due on the 5th → statement ≈ 15th
    eq([apay.start, apay.end, apay.statementDay], ['2026-11-16', '2026-12-15', 15]);
    eq(rewardPeriod(reward('card:flipkart-axis'), ACC.swiggy, TODAY), { start: '2026-09-03', end: '2026-12-02', label: '3 Sep – 2 Dec', kind: 'quarter', statementDay: 2 });
    eq(rewardPeriod(reward('card:amazon-icici'), ACC.apay, TODAY).label, 'Nov 2026', 'uncapped → calendar month');
  } },
  { name: 'rewardPeriod: no due_day → calendar month / quarter; statement day edges', fn() {
    eq(rewardPeriod(reward('card:hsbc-live'), ACC.hsbc, TODAY), { start: '2026-11-01', end: '2026-11-30', label: 'Nov 2026', kind: 'month', statementDay: null });
    eq(rewardPeriod(reward('card:swiggy-hdfc'), null, TODAY).start, '2026-11-01', 'no account → calendar month');
    eq(rewardPeriod(reward('card:flipkart-axis'), { due_day: null }, TODAY), { start: '2026-10-01', end: '2026-12-31', label: 'Oct–Dec 2026', kind: 'quarter', statementDay: null });
    const cyc = (today, due = 22) => { const p = rewardPeriod(reward('card:swiggy-hdfc'), { due_day: due }, today); return [p.start, p.end]; };
    eq(cyc('2026-12-02'), ['2026-11-03', '2026-12-02'], 'statement day is the last day of the cycle');
    eq(cyc('2026-12-03'), ['2026-12-03', '2027-01-02'], 'next cycle, across the year end');
    eq(cyc('2027-02-27', 20), ['2027-01-31', '2027-02-28'], 'statement day 30 clamps to February');
    eq(cyc('2027-03-01', 20), ['2027-03-01', '2027-03-30']);
    eq(rewardPeriod(reward('card:flipkart-axis'), { due_day: 22 }, '2027-01-10').start, '2026-12-03', 'quarter across the year end');
    eq(rewardPeriod({ id: 'card:swiggy-hdfc:instamart', max: 1500 }, ACC.swiggy, TODAY).kind, 'cycle', 'catalogue offer id → its reward');
    eq(rewardPeriod({ id: 'card:new', max: 500, terms: 'Capped at ₹500 per statement quarter.' }, null, TODAY).kind, 'quarter', 'period read from the terms');
    eq(rewardPeriod({ id: 'card:millennia', max: 1000, capPeriod: 'cycle' }, ACC.swiggy, TODAY).kind, 'cycle', 'explicit capPeriod wins');
  } },

  // ---------------------------------------------------------------- rewardUsage + capFor
  { name: 'rewardUsage counts this cycle\'s cashback on the card and capFor returns what is left', fn() {
    const accounts = [ACC.bank, ACC.swiggy];
    const card = cardsFromAccounts(accounts)[0];
    const txs = [
      tx('2026-11-02', 'Swiggy', 5000, 'acc-swiggy'), // previous cycle
      tx('2026-11-05', 'Swiggy', 6000, 'acc-swiggy'),
      tx('2026-11-12', 'Swiggy Instamart', 4000, 'acc-swiggy'),
      tx('2026-11-20', 'Swiggy Dineout', 3000, 'acc-swiggy'),
      tx('2026-11-25', 'Amazon', 2000, 'acc-swiggy'), // 5% online category, its own cap
      tx('2026-11-26', 'Swiggy', 1000), // UPI from the bank account: not this card
      tx('2026-11-27', 'Swiggy', 2500, 'acc-swiggy', { type: 'income' }), // refund, not spend
    ];
    const usage = rewardUsage({ accounts, transactions: txs, today: TODAY });
    const u = usage[`${card.id}|card:swiggy-hdfc`];
    eq([u.earned, u.cap, u.remaining, u.spend, u.orders, u.rate, u.capPeriod], [1300, 1500, 200, 13000, 3, 10, 'cycle']);
    eq([u.period.start, u.period.end], ['2026-11-03', '2026-12-02']);
    const online = usage[`${card.id}|card:swiggy-hdfc-online`];
    eq([online.earned, online.remaining], [100, 1400]);
    eq(capFor(usage, offer('card:swiggy-hdfc:instamart'), card), 200);
    eq(capFor(usage, offer('card:swiggy-hdfc-online:amazon'), card), 1400);
    eq(rewardUsage({ accounts, transactions: txs, today: TODAY, rewards: catalogOffers() }), usage, 'catalogue offer rows work as rewards');
    // One more order goes over the cap: nothing left.
    const after = rewardUsage({ accounts, transactions: [...txs, tx('2026-11-28', 'Swiggy', 4000, 'acc-swiggy')], today: TODAY });
    eq([after[`${card.id}|card:swiggy-hdfc`].earned, after[`${card.id}|card:swiggy-hdfc`].remaining], [1500, 0]);
    eq(capFor(after, offer('card:swiggy-hdfc:swiggy'), card), 0);
    eq(capFor(after, offer('card:swiggy-hdfc:swiggy'), { id: 'what-if', bank: 'HDFC Bank', name: 'Swiggy HDFC Bank', owned: false }), null, 'unknown card');
    eq(capFor(after, { id: 'swiggy:HDFC100', platform: 'swiggy' }, card), null, 'not a catalogue card reward');
    eq(capFor(null, offer('card:swiggy-hdfc:swiggy'), card), null);
  } },
  { name: 'rewardUsage: per-app caps, minimum orders, category rewards and memberships', fn() {
    const accounts = [ACC.bank, ACC.airtel, ACC.hsbc, ACC.apay];
    const [airtel, hsbc, apay] = cardsFromAccounts(accounts);
    const categories = [{ id: 'cat-eat', key: 'eating_out' }, { id: 'cat-shop', key: 'shopping' }];
    const txs = [
      tx('2026-11-03', 'Zomato', 800, 'acc-airtel'), tx('2026-11-08', 'Zomato', 900, 'acc-airtel'), tx('2026-11-15', 'Zomato', 700, 'acc-airtel'),
      tx('2026-11-16', 'Blinkit', 450, 'acc-airtel'), // below the ₹499 minimum
      tx('2026-11-18', 'Blinkit', 600, 'acc-airtel'),
      tx('2026-11-03', 'Zomato', 2000, 'acc-hsbc'),
      tx('2026-11-04', 'Truffles', 3000, 'acc-hsbc', { category_id: 'cat-eat' }), // a restaurant: counts only with categories
      tx('2026-11-06', 'Amazon', 1000, 'acc-hsbc', { category_id: 'cat-eat' }), // the app's category (shopping) wins
      tx('2026-10-30', 'Zomato', 5000, 'acc-hsbc'), // last month
      tx('2026-11-20', 'Amazon', 1000, 'acc-apay'),
      tx('2026-11-21', 'Amazon Prime', 1499, 'acc-apay'), // a membership fee, not an order
    ];
    const usage = rewardUsage({ accounts, transactions: txs, today: TODAY, categories });
    const a = usage[`${airtel.id}|card:airtel-axis`];
    eq([a.perApp, a.cap, a.remaining, a.earned, a.spend], [true, 200, null, 260, 3000]);
    eq(a.byPlatform.zomato, { earned: 200, remaining: 0, spend: 2400, orders: 3 });
    eq(a.byPlatform.blinkit, { earned: 60, remaining: 140, spend: 600, orders: 1 });
    eq(capFor(usage, offer('card:airtel-axis:zomato'), airtel), 0);
    eq(capFor(usage, offer('card:airtel-axis:blinkit'), airtel), 140);
    eq(capFor(usage, offer('card:airtel-axis:district'), airtel), 200, 'nothing spent on District yet');
    const h = usage[`${hsbc.id}|card:hsbc-live`];
    eq([h.earned, h.remaining, h.spend, h.period.label], [500, 500, 5000, 'Nov 2026']);
    eq(capFor(usage, offer('card:hsbc-live:food'), hsbc), 500);
    eq(rewardUsage({ accounts, transactions: txs, today: TODAY })[`${hsbc.id}|card:hsbc-live`].earned, 200, 'without categories only app spend counts');
    eq([usage[`${apay.id}|card:amazon-icici`].earned, usage[`${apay.id}|card:amazon-icici`].remaining], [30, null]);
    eq(usage[`${apay.id}|card:amazon-icici-prime`], undefined, 'Prime reward needs the membership');
    const prime = rewardUsage({ accounts, transactions: txs, today: TODAY, memberships: { amazon_prime: true } });
    eq([prime[`${apay.id}|card:amazon-icici-prime`].earned, prime[`${apay.id}|card:amazon-icici`].earned], [50, 0]);
    eq(capFor(prime, offer('card:amazon-icici-prime:amazon'), apay), null, 'uncapped');
  } },
  { name: 'rewardUsage links a saved card to its account and skips cards without one', fn() {
    const saved = [{ id: 'saved-1', bank: 'HDFC', name: 'Swiggy HDFC Bank Credit Card', type: 'credit', owned: true, accountId: null },
      { id: 'saved-2', bank: 'SBI Card', name: 'SBI Cashback', type: 'credit', owned: true, accountId: null }];
    const usage = rewardUsage({ cards: saved, accounts: [ACC.swiggy], transactions: [tx('2026-11-10', 'Swiggy', 700, 'acc-swiggy')], today: TODAY });
    eq(usage['saved-1|card:swiggy-hdfc'].earned, 70);
    eq(Object.keys(usage).some((k) => k.startsWith('saved-2|')), false, 'no account → no usage');
    eq(rewardUsage({ accounts: [], transactions: [], today: TODAY }), {});
    eq(rewardUsage(), {}, 'no arguments');
  } },

  // ---------------------------------------------------------------- cardAdvice
  { name: 'cardAdvice: best owned card per app, gain per year and cards that would earn more', fn() {
    const accounts = [ACC.bank, ACC.swiggy];
    const txs = [tx('2026-05-30', 'Rent · R. Mehta', 28000)]; // history starts here: 6 full months
    for (const m of ['06', '07', '08', '09', '10', '11']) {
      for (const d of ['03', '09', '15', '21']) txs.push(tx(`2026-${m}-${d}`, 'Swiggy', 500)); // ₹2,000 a month by UPI
      txs.push(tx(`2026-${m}-05`, 'Zomato', 600), tx(`2026-${m}-12`, 'Zomato', 400)); // ₹1,000 by UPI (one below ₹499)
      txs.push(tx(`2026-${m}-07`, 'Blinkit', 900)); // ₹900 by UPI
      txs.push(tx(`2026-${m}-10`, 'Amazon', 1200, 'acc-swiggy')); // ₹1,200 on the Swiggy HDFC card (5%)
    }
    const advice = cardAdvice({ accounts, transactions: txs, today: TODAY });
    eq(advice.months, 6);
    eq(advice.perApp.map((a) => [a.platform, a.monthlySpend, a.orders, a.gainPerYear]),
      [['swiggy', 2000, 24, 2400], ['amazon', 1200, 6, 0], ['zomato', 1000, 12, 0], ['blinkit', 900, 6, 0]]);
    const swiggy = advice.perApp[0];
    eq([swiggy.used.card, swiggy.used.rate, swiggy.used.share, swiggy.currentPerYear], [null, 0, 1, 0], 'paid by UPI');
    eq([swiggy.best.card.name, swiggy.best.rate, swiggy.best.yearly, swiggy.best.rewardId], ['Swiggy HDFC Bank', 10, 2400, 'card:swiggy-hdfc']);
    const amazon = advice.perApp[1];
    eq([amazon.used.card.name, amazon.used.rate, amazon.used.nominal, amazon.currentPerYear, amazon.best.yearly], ['Swiggy HDFC Bank', 5, 5, 720, 720]);
    eq(advice.perApp[2].best, { card: null, rate: 0, nominal: 0, yearly: 0, rewardId: null }, 'no owned card earns on Zomato');
    eq(advice.missing.map((m) => [m.card.name, m.yearly, m.total, m.apps]), [
      ['Live+', 2280, 4680, ['zomato', 'blinkit']],
      ['Airtel Axis Bank', 1800, 1800, ['blinkit', 'zomato']],
      ['SBI Cashback', 1140, 3060, ['zomato', 'blinkit']],
      ['Millennia', 600, 2520, ['zomato']],
    ]);
    ok(!advice.missing.some((m) => /swiggy/i.test(m.card.name)), 'owned card is not "missing"');
    ok(/annual/.test(advice.note) && /fees/.test(advice.note), 'note says before annual fees');
  } },
  { name: 'cardAdvice respects caps and short histories', fn() {
    const accounts = [ACC.bank, ACC.swiggy];
    const txs = [];
    for (const d of ['2026-10-30', '2026-11-05', '2026-11-12', '2026-11-19', '2026-11-26']) txs.push(tx(d, 'Swiggy', 4000, 'acc-swiggy'));
    const advice = cardAdvice({ accounts, transactions: txs, today: TODAY }); // 31 days of history → ~1 month, not 6
    const s = advice.perApp[0];
    eq(advice.months, 1);
    eq(s.monthlySpend, 19637, '₹20,000 over 31 days');
    eq(s.best.card.name, 'Swiggy HDFC Bank');
    eq(s.best.nominal, 10);
    ok(s.best.rate < 8 && s.best.rate > 7, `₹1,500 cap on ~₹19,600 a month → ~7.6%, got ${s.best.rate}`);
    eq(s.best.yearly, 18000, '₹1,500 a cycle × 12');
    eq([s.used.card.name, s.used.known, s.gainPerYear], ['Swiggy HDFC Bank', true, 0]);
    const empty = cardAdvice({ accounts, transactions: [], today: TODAY });
    eq([empty.perApp, empty.missing, empty.months], [[], [], 6]);
  } },
  { name: 'cardAdvice on the demo data: realistic advice for both demo cards', fn() {
    const demo = generateDemo(TODAY);
    const advice = cardAdvice({ accounts: demo.accounts, transactions: demo.transactions, today: TODAY });
    const by = Object.fromEntries(advice.perApp.map((a) => [a.platform, a]));
    for (const p of ['swiggy', 'zomato', 'instamart', 'amazon', 'uber']) ok(by[p] && by[p].orders > 0, `demo spends on ${p}`);
    eq([by.amazon.used.card.name, by.amazon.used.rate, by.amazon.used.share], ['Amazon Pay ICICI', 3, 1], 'Amazon groceries go on the Amazon Pay ICICI card');
    eq(by.amazon.best.card.name, 'Amazon Pay ICICI');
    eq(by.amazon.gainPerYear, 0);
    ok(by.swiggy.used.card === null || by.swiggy.used.card.name === 'HDFC Regalia Gold', 'Swiggy paid by UPI or the Regalia card');
    eq(by.swiggy.best.card, null, 'no demo card has a known Swiggy reward');
    ok(advice.missing.length >= 4, 'cards the demo user does not have');
    ok(advice.missing.every((m) => m.yearly > 0 && m.total >= m.yearly && m.apps.length), 'positive, explained gains');
    ok(advice.missing.every((m, i, a) => i === 0 || a[i - 1].yearly >= m.yearly), 'sorted by yearly gain');
    ok(!advice.missing.some((m) => m.card.name === 'Amazon Pay ICICI'), 'owned card is not missing');
    ok(advice.missing.some((m) => m.card.name === 'Swiggy HDFC Bank' && m.apps.includes('swiggy')), 'Swiggy HDFC for Swiggy');
    ok(advice.perApp.every((a, i, arr) => i === 0 || arr[i - 1].gainPerYear >= a.gainPerYear), 'perApp sorted by gain');
    const prime = cardAdvice({ accounts: demo.accounts, transactions: demo.transactions, today: TODAY, memberships: { amazon_prime: true } });
    eq(prime.perApp.find((a) => a.platform === 'amazon').used.rate, 5, 'Prime members get 5%');
  } },

  // ---------------------------------------------------------------- memberships
  { name: 'MEMBERSHIP_PLANS: verified prices, sources and delivery models', fn() {
    const ids = MEMBERSHIP_PLANS.map((p) => p.id);
    for (const id of ['swiggy_one', 'zomato_gold', 'amazon_prime']) ok(ids.includes(id), id);
    for (const p of MEMBERSHIP_PLANS) {
      ok(p.price > 0 && p.months > 0 && p.name && p.platforms.length, `${p.id} basics`);
      ok(/^https:\/\//.test(p.sourceUrl) && !/vertexaisearch|grounding/.test(p.sourceUrl), `${p.id} source`);
      eq(p.verifiedAt, '2026-11-29', p.id);
      ok(['swiggy_one', 'zomato_gold', 'amazon_prime'].includes(p.membership), `${p.id} membership key`);
      ok(p.delivery.length && p.delivery.every((d) => FEE_MODELS[d.category] && d.platforms.length && d.minOrder >= 0), `${p.id} delivery`);
      ok(p.benefits.length > 0, `${p.id} benefits`);
      ok(JSON.parse(JSON.stringify(p)).feeText === p.feeText, `${p.id} serialisable`);
    }
    eq(MEMBERSHIP_PLANS.find((p) => p.id === 'amazon_prime').price, 1499);
  } },
  { name: 'membershipValue: free delivery on qualifying orders vs the plan price', fn() {
    const plan = { id: 'club', membership: 'swiggy_one', name: 'Club', price: 90, months: 3, platforms: ['swiggy', 'instamart'], feeText: 'club\\s*membership',
      delivery: [{ platforms: ['swiggy'], category: 'food', minOrder: 149 }, { platforms: ['instamart'], category: 'groceries', minOrder: 99 }], sourceUrl: 'https://example.com/club', verifiedAt: TODAY };
    const txs = [tx('2026-08-30', 'Rent', 28000)]; // 3 full months of history
    for (let i = 0; i < 6; i++) txs.push(tx(`2026-${i % 2 ? '10' : '09'}-1${i}`, 'Swiggy', 300)); // ≥ ₹199: ₹25 fee saved
    for (let i = 0; i < 3; i++) txs.push(tx(`2026-11-0${i + 1}`, 'Swiggy', 120)); // below ₹149: no free delivery
    for (let i = 0; i < 3; i++) txs.push(tx(`2026-11-1${i}`, 'Swiggy Instamart', 150)); // ₹30 fee saved
    for (let i = 0; i < 3; i++) txs.push(tx(`2026-11-2${i}`, 'Swiggy Instamart', 400)); // free for everyone above ₹199
    const [v] = membershipValue({ transactions: txs, today: TODAY, plans: [plan] });
    eq([v.orders, v.eligibleOrders, v.avgOrder, v.perMonth, v.estSavingsPerMonth, v.verdict, v.owned], [15, 9, 254, 30, 80, 'worth', false], '₹400 Instamart orders save nothing');
    eq(v.note, 'Saves about ₹80 a month (delivery fees on 9 of 15 orders) vs ₹30 a month for the plan. Estimate: delivery fees only.');
    eq(membershipValue({ transactions: txs, today: TODAY, plans: [plan], prices: { club: 300 } })[0].verdict, 'close', '₹100 a month');
    eq(membershipValue({ transactions: txs, today: TODAY, plans: [plan], prices: { club: 600 } })[0].verdict, 'not-worth', '₹200 a month');
    const limited = { ...plan, delivery: [{ ...plan.delivery[0], freeOrders: 3 }, plan.delivery[1]] };
    eq(['estSavingsPerMonth', 'eligibleOrders'].map((k) => membershipValue({ transactions: txs, today: TODAY, plans: [limited] })[0][k]), [55, 6], '3 free food deliveries a term');
    const zomatoOnly = membershipValue({ transactions: txs, today: TODAY, plans: [{ ...plan, id: 'z', platforms: ['zomato'], delivery: [{ platforms: ['zomato'], category: 'food', minOrder: 99 }] }] })[0];
    eq([zomatoOnly.verdict, zomatoOnly.orders], ['no-data', 0]);
    eq(membershipValue({ transactions: [...txs, tx('2026-10-01', 'Club Membership', 90)], today: TODAY, plans: [plan] })[0].owned, true, 'fee found in transactions');
    eq(membershipValue({ transactions: txs, today: TODAY, plans: [plan], owned: { swiggy_one: true } })[0].owned, true, 'owned by membership id');
    eq(membershipValue({ transactions: [], today: TODAY, plans: [plan] })[0].verdict, 'no-data');
  } },
  { name: 'membershipValue counts the Amazon Pay ICICI uplift for Prime', fn() {
    const accounts = [ACC.bank, ACC.apay];
    const prime = MEMBERSHIP_PLANS.find((p) => p.id === 'amazon_prime');
    const txs = [tx('2026-08-30', 'Rent', 28000)];
    for (const d of ['2026-09-10', '2026-10-10', '2026-11-10']) txs.push(tx(d, 'Amazon', 300, 'acc-apay'), tx(d, 'Amazon', 1000)); // ₹40 fee below ₹499
    const [v] = membershipValue({ transactions: txs, today: TODAY, accounts, plans: [prime] });
    eq([v.orders, v.eligibleOrders, v.cardUpliftPerMonth, v.estSavingsPerMonth, v.perMonth, v.verdict], [6, 3, 6, 46, 124.92, 'not-worth']);
    ok(/delivery fees on 3 of 6 orders \+ ₹6 a month extra card cashback/.test(v.note) && /not counted: Prime Video/.test(v.note), v.note);
    const big = membershipValue({ transactions: txs.filter((t) => t.amount !== 300), today: TODAY, plans: [{ ...prime, cardUplift: null }] })[0];
    ok(big.estSavingsPerMonth === 0 && /^No delivery fees to save on your 3 orders/.test(big.note), big.note);
    eq(membershipValue({ transactions: txs, today: TODAY, plans: [prime] })[0].cardUpliftPerMonth, 0, 'no card → no uplift');
  } },
  { name: 'membershipValue on the demo data', fn() {
    const demo = generateDemo(TODAY);
    const rows = membershipValue({ transactions: demo.transactions, accounts: demo.accounts, today: TODAY });
    eq(rows.map((r) => r.id), MEMBERSHIP_PLANS.map((p) => p.id));
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    ok(by.swiggy_one.orders > 5 && by.zomato_gold.orders > 5 && by.amazon_prime.orders > 0, 'demo orders found');
    ok(rows.every((r) => ['worth', 'not-worth', 'close', 'no-data'].includes(r.verdict) && r.note && r.estSavingsPerMonth >= 0), 'verdicts');
    eq([by.amazon_prime.owned, by.amazon_prime_lite.owned], [true, false], 'the demo pays ₹1,499 for Prime');
    ok(by.amazon_prime.cardUpliftPerMonth > 0, 'Amazon groceries on the Amazon Pay ICICI card');
    eq(by.swiggy_one.perMonth, 99.67);
  } },

  // ---------------------------------------------------------------- matchPicks + savingsSummary
  { name: 'matchPicks: same app family, time window and amount tolerance', fn() {
    const picks = [
      { id: 'p1', at: '2026-11-20T13:00:00Z', platform: 'instamart', payNow: 412, final: 392, bill: 470, nextBest: { platform: 'blinkit', final: 430 }, status: 'pending' },
      { id: 'p2', at: '2026-11-21T07:00:00Z', platform: 'swiggy', payNow: 300, final: 300, bill: 360, nextBest: { platform: 'zomato', final: 320 }, status: 'pending' },
      { id: 'p3', at: '2026-11-21T07:00:00Z', platform: 'zomato', payNow: 338, status: 'pending' },
      { id: 'p4', at: '2026-11-22T14:00:00Z', platform: 'dineout', payNow: 1800, status: 'pending' },
    ];
    const txs = [
      { ...tx('2026-11-20', 'Swiggy Instamart', 412), id: 'i1', time: '18:41' }, // 18:30 IST pick → 11 min later
      { ...tx('2026-11-21', 'Swiggy', 350), id: 's1', time: '12:50' }, // ₹50 off a ₹300 pick: outside ±₹45
      { ...tx('2026-11-21', 'Swiggy', 338), id: 's2', time: '13:10' }, // within ±15% / ±₹40
      { ...tx('2026-11-21', 'Swiggy', 300), id: 's3', time: '16:00' }, // 3.5 h after: outside the window
      { ...tx('2026-11-22', 'Swiggy Dineout', 1650), id: 'd1', time: '20:15' }, // ₹150 below: within 15% of ₹1,800
    ];
    const out = matchPicks(picks, txs, { now: '2026-11-23T00:00:00Z' });
    eq(out.map((p) => [p.id, p.status, p.txId || null, p.paid || null]), [['p1', 'matched', 'i1', 412], ['p2', 'matched', 's2', 338], ['p3', 'pending', null, null], ['p4', 'matched', 'd1', 1650]]);
    eq(out[0].matchedAt, '2026-11-20T13:11:00.000Z');
    eq(out[0].accountId, 'acc-bank');
    eq(out[0].nextBest, picks[0].nextBest, 'pick fields kept');
    eq(matchPicks(picks, txs, { now: '2026-11-29T00:00:00Z' })[2].status, 'expired', 'unmatched after 3 days');
    eq(matchPicks(picks, txs, { windowHours: 4, now: '2026-11-23T00:00:00Z' })[1].txId, 's3', 'wider window: the exact amount 3.5 h later beats ₹38 more 40 min later');
  } },
  { name: 'matchPicks: one payment per pick, existing matches kept, date-only and early payments', fn() {
    const twins = [{ id: 'a', at: '2026-11-25T08:00:00Z', platform: 'zomato', payNow: 250 }, { id: 'b', at: '2026-11-25T08:05:00Z', platform: 'zomato', payNow: 250 }];
    const one = [{ ...tx('2026-11-25', 'Zomato', 250), id: 'z1', time: '13:45' }];
    eq(matchPicks(twins, one, { now: '2026-11-25T12:00:00Z' }).map((p) => p.status), ['matched', 'pending']);
    const kept = matchPicks([{ id: 'old', at: '2026-11-25T08:00:00Z', platform: 'zomato', payNow: 250, status: 'matched', txId: 'z1', paid: 250 }, twins[1]], one, { now: '2026-11-25T12:00:00Z' });
    eq([kept[0].txId, kept[1].status], ['z1', 'pending'], 'a matched transaction is not reused');
    const dateOnly = [{ ...tx('2026-11-22', 'Swiggy', 199), id: 'n1', time: null }];
    eq(matchPicks([{ id: 'c', at: '2026-11-22T10:00:00Z', platform: 'swiggy', payNow: 210 }], dateOnly, { now: '2026-11-22T12:00:00Z' })[0].txId, 'n1');
    const early = (time) => matchPicks([{ id: 'e', at: '2026-11-22T10:00:00Z', platform: 'swiggy', payNow: 210 }], [{ ...tx('2026-11-22', 'Swiggy', 210), id: 'x', time }], { now: '2026-11-22T12:00:00Z' })[0].status;
    eq([early('15:20'), early('15:00')], ['matched', 'pending'], '10 min before the pick is fine, 30 min is not');
    eq(matchPicks([{ id: 'u', at: '2026-11-22T10:00:00Z', platform: 'swiggy', payNow: 210 }], [{ ...tx('2026-11-22', 'Swiggy', 210, 'acc-bank', { type: 'income' }), time: '15:40' }], { now: '2026-11-22T12:00:00Z' })[0].status, 'pending', 'credits never match');
    eq(matchPicks(null, one), []);
  } },
  { name: 'savingsSummary: saved, vs next best, overpaid and the date range (IST)', fn() {
    const picks = [
      { id: 'p1', at: '2026-11-20T13:00:00Z', platform: 'instamart', title: 'Amul milk', payNow: 412, final: 392, bill: 470, nextBest: { platform: 'blinkit', final: 430 }, status: 'matched', txId: 'i1', paid: 412 },
      { id: 'p2', at: '2026-11-21T07:00:00Z', platform: 'swiggy', payNow: 300, final: 300, bill: 360, nextBest: { platform: 'zomato', final: 320 }, status: 'matched', txId: 's2', paid: 338 },
      { id: 'p3', at: '2026-11-20T20:00:00Z', platform: 'zomato', payNow: 250, final: 240, bill: 290, nextBest: null, status: 'matched', txId: 'z1', paid: 250 },
      { id: 'p4', at: '2026-11-22T09:00:00Z', platform: 'zomato', payNow: 200, status: 'pending' },
    ];
    const all = savingsSummary(picks);
    eq([all.saved, all.vsNextBest, all.overpaid, all.orders, all.matched], [150, 38, 38, 4, 3]);
    eq(all.list.map((x) => [x.id, x.saved, x.vsNextBest, x.overpaid]), [['p2', 22, 0, 38], ['p3', 50, 0, 0], ['p1', 78, 38, 0]], 'newest first');
    const late = savingsSummary(picks, { from: '2026-11-21', to: '2026-11-21' }); // p3 is 01:30 IST on the 21st
    eq([late.matched, late.orders, late.saved, late.list.map((x) => x.id)], [2, 2, 72, ['p2', 'p3']]);
    eq(savingsSummary([], {}), { saved: 0, vsNextBest: 0, overpaid: 0, orders: 0, matched: 0, list: [] });
  } },

  // ---------------------------------------------------------------- price memory
  { name: 'itemKey normalises case, punctuation, accents and units', fn() {
    eq(itemKey('food', 'Mushroom Biryani'), 'food:mushroom biryani');
    eq(itemKey('Food', '  Mushroom   BIRYANI!! '), 'food:mushroom biryani');
    eq(itemKey('groceries', 'Amul Taaza Milk 1L'), 'groceries:amul taaza milk 1 l');
    eq(itemKey('groceries', 'Amul Taaza Milk (1 Ltr)'), 'groceries:amul taaza milk 1 l');
    eq(itemKey('groceries', 'Aashirvaad Atta 5kg'), 'groceries:aashirvaad atta 5 kg');
    eq(itemKey('groceries', 'Coca-Cola 750ml'), 'groceries:coca cola 750 ml');
    eq(itemKey('groceries', 'Fortune Oil 1.5 Litre'), 'groceries:fortune oil 1.5 l');
    eq(itemKey('groceries', 'Paneer 200gm'), 'groceries:paneer 200 g');
    eq(itemKey('food', 'Mac & Cheese'), 'food:mac and cheese');
    eq(itemKey('food', 'Crème Brûlée'), 'food:creme brulee');
    eq(itemKey('food', '2 Garlic Breads'), 'food:2 garlic breads', 'not a unit');
    eq(itemKey('', 'Dr. Oetker'), 'other:dr oetker');
  } },
  { name: 'priceStats: median usual price, window, last and delta labels', fn() {
    const K = itemKey('food', 'Mushroom Biryani');
    const obs = [
      { item_key: K, platform: 'swiggy', store: 'Behrouz', price: 320, final: 300, seen_on: '2026-11-01' },
      { item_key: K, platform: 'zomato', store: 'Behrouz', price: 300, final: 280, seen_on: '2026-11-10' },
      { item_key: K, platform: 'swiggy', store: 'Behrouz', price: 340, final: 320, seen_on: '2026-11-20' },
      { item_key: K, platform: 'swiggy', store: 'Behrouz', price: 310, final: null, seen_on: '2026-11-25' }, // no final → price
      { item_key: K, platform: 'swiggy', store: 'Behrouz', price: 260, final: 260, seen_on: '2026-08-01' }, // older than 90 days
      { item_key: K, platform: 'swiggy', store: 'Behrouz', price: 100, final: 100, seen_on: '2026-12-05' }, // after today
      { item_key: itemKey('food', 'Paneer Tikka'), platform: 'swiggy', price: 250, final: 250, seen_on: '2026-11-20' },
    ];
    const s = priceStats(obs, K, { today: TODAY });
    eq([s.usual, s.count, s.min, s.max, s.last, s.firstSeen, s.lastSeen], [305, 4, 280, 320, 310, '2026-11-01', '2026-11-25']);
    eq([s.deltaFn(265), s.deltaFn(320)], [-40, 15]);
    eq([s.labelFn(265), s.labelFn(320), s.labelFn(306)], ['₹40 below your usual', '₹15 above your usual', 'Your usual price']);
    eq(priceStats(obs, K, { today: TODAY, days: 10 }).usual, 315, 'last 10 days only');
    const one = priceStats(obs.slice(0, 1), K, { today: TODAY });
    eq([one.usual, one.count, one.firstSeen, one.labelFn(250)], [300, 1, '2026-11-01', ''], 'one sighting is not a usual price');
    const none = priceStats(obs, 'food:nothing', { today: TODAY });
    eq([none.usual, none.count, none.min, none.last, none.firstSeen, none.deltaFn(100), none.labelFn(100)], [null, 0, null, null, null, null, '']);
  } },
];

export default { name: 'deal-insights', tests };
