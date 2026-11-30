// Realistic, deterministic demo data (an imaginary Bengaluru professional).
import { rng, uuid, randomToken, sum } from '../lib/util.js';
import { periodFor, shiftPeriod, minDate, addDays, addMonths, pad, nextMonthlyDate, diffDays } from '../lib/dates.js';
import { seedCategoriesAndRules } from './defaults.js';

// [symbol, qty, avg cost, last price, previous close, name, kind] — Σ qty × last price = ₹3,45,000.
export const DEMO_HOLDINGS = [
  ['RELIANCE', 40, 1210, 1382.6, 1396.2, 'Reliance Industries'],
  ['INFY', 35, 1420, 1610, 1598, 'Infosys'],
  ['ITC', 120, 410, 405, 408, 'ITC'],
  ['TCS', 15, 3550, 3120, 3098, 'Tata Consultancy Services'],
  ['BHARTIARTL', 20, 1150, 2050, 2061, 'Bharti Airtel'],
  ['LT', 10, 3300, 3950, 3922, 'Larsen & Toubro'],
  ['HDFCBANK', 30, 790, 1003.5, 998.4, 'HDFC Bank'],
  ['NIFTYBEES', 100, 240, 273.41, 272.1, 'Nippon India ETF Nifty 50 BeES', 'etf'],
];

export function generateDemo(today) {
  const R = rng(20261128);
  const { categories, rules } = seedCategoriesAndRules(uuid);
  const C = Object.fromEntries(categories.map((c) => [c.key, c.id]));

  const accountDefs = [
    ['hdfc', { name: 'HDFC Savings', type: 'bank', subtype: 'Savings', institution: 'HDFC Bank', last4: '4521', balance: 184350 }],
    ['icici', { name: 'ICICI Savings', type: 'bank', subtype: 'Savings', institution: 'ICICI Bank', last4: '0917', balance: 62800 }],
    ['cash', { name: 'Cash in wallet', type: 'cash', balance: 4200 }],
    ['apay', { name: 'Amazon Pay balance', type: 'wallet', subtype: 'Amazon Pay', institution: 'Amazon Pay', balance: 1250 }],
    ['regalia', { name: 'HDFC Regalia Gold', type: 'credit_card', institution: 'HDFC Bank', last4: '7788', balance: 23450, credit_limit: 300000, due_day: 22 }],
    ['amzcc', { name: 'Amazon Pay ICICI', type: 'credit_card', institution: 'ICICI Bank', last4: '1203', balance: 8920, credit_limit: 150000, due_day: 5 }],
    ['zerodha', { name: 'Zerodha stocks', type: 'investment', subtype: 'Stocks', institution: 'Zerodha', balance: 345000 }],
    ['groww', { name: 'Groww mutual funds', type: 'investment', subtype: 'Mutual funds', institution: 'Groww', balance: 512000 }],
    ['ppf', { name: 'Public Provident Fund', type: 'investment', subtype: 'PPF', institution: 'SBI', balance: 210000 }],
    ['epf', { name: 'Employee PF', type: 'investment', subtype: 'EPF', institution: 'EPFO', balance: 380000 }],
    ['fd', { name: 'HDFC Fixed Deposit', type: 'investment', subtype: 'Fixed deposit', institution: 'HDFC Bank', balance: 200000, interest_rate: 7.1 }],
    ['gold', { name: 'Gold & jewellery', type: 'asset', subtype: 'Gold & jewellery', balance: 125000 }],
    ['car', { name: 'Car loan', type: 'loan', subtype: 'Car loan', institution: 'HDFC Bank', balance: 320000, interest_rate: 8.75 }],
  ];
  const A = {};
  const accounts = accountDefs.map(([ref, a], i) => {
    const row = { id: uuid(), archived: false, include_in_networth: true, sort: i, last4: null, credit_limit: null, due_day: null, interest_rate: null, institution: null, subtype: null, notes: '', ...a };
    A[ref] = row.id;
    return row;
  });

  const transactions = [];
  const tx = (date, time, amount, type, catKey, merchant, acc, method, app = null, extra = {}) => {
    if (!date || date > today) return;
    transactions.push({
      id: uuid(), date, time, amount: Math.round(amount * 100) / 100, type,
      category_id: catKey ? C[catKey] : null, account_id: acc ? A[acc] : null, to_account_id: null,
      merchant, note: '', method, app, source: 'demo', ref: null, raw: null, affects_balance: false, tags: [],
      created_at: `${date}T${time || '12:00'}:00+05:30`, ...extra,
    });
  };
  const transfer = (date, time, amount, catKey, merchant, from, to, method) => tx(date, time, amount, 'transfer', catKey, merchant, from, method, null, { to_account_id: to ? A[to] : null });

  const cur = periodFor(today, 1);

  /** One month of activity, k periods back, drawing all randomness from `R`. */
  const month = (k, R) => {
    const lateTime = () => `${pad(R.int(22, 23))}:${pad(R.int(0, 59))}`;
    const mealTime = () => R.pick([`${pad(R.int(12, 14))}:${pad(R.int(0, 59))}`, `${pad(R.int(19, 21))}:${pad(R.int(0, 59))}`]);
    const dayTime = () => `${pad(R.int(9, 20))}:${pad(R.int(0, 59))}`;
    const upi = () => R.pick([['hdfc', 'PhonePe'], ['hdfc', 'Google Pay'], ['icici', 'Google Pay'], ['hdfc', 'PhonePe']]);
    const p = shiftPeriod(cur, -k);
    const last = minDate(p.end, today);
    const D = (day) => {
      const d = `${p.start.slice(0, 8)}${pad(Math.min(day, p.days))}`;
      return d <= last ? d : null;
    };
    const elapsed = diffDays(p.start, last) + 1;
    const frac = elapsed / p.days;
    const randDay = () => `${p.start.slice(0, 8)}${pad(R.int(1, elapsed))}`;
    const isNow = k === 0;

    // Fixed monthly items (the April appraisal took salary from ₹1.32L to ₹1.45L)
    tx(D(1), '09:12', k >= 8 ? 132000 : 145000, 'income', 'salary', 'Acme Technologies', 'hdfc', 'netbanking');
    tx(D(1), '06:30', 2000, 'expense', 'health', 'Cult.fit', 'regalia', 'card');
    tx(D(2), '07:45', 1240, 'expense', 'groceries', 'Country Delight', 'icici', 'upi', 'Google Pay');
    transfer(D(3), '18:20', 3000, 'atm', 'ATM withdrawal', 'hdfc', 'cash', 'atm');
    tx(D(5), '10:05', 28000, 'expense', 'rent', 'Rent · R. Mehta', 'hdfc', 'upi', 'PhonePe');
    tx(D(7), '07:00', 11400, 'expense', 'emi', 'HDFC car loan EMI', 'hdfc', 'auto_debit');
    tx(D(8), '11:20', 1180, 'expense', 'bills', 'ACT Fibernet', 'icici', 'upi', 'Google Pay');
    transfer(D(10), '08:00', 15000, 'invest', 'Groww SIP', 'hdfc', 'groww', 'auto_debit');
    tx(D(12), '00:10', 649, 'expense', 'subscriptions', 'Netflix', 'regalia', 'card');
    tx(D(15), '09:00', 119, 'expense', 'subscriptions', 'Spotify', 'icici', 'upi', 'Google Pay');
    tx(D(18), '19:40', 999, 'expense', 'bills', 'Airtel Postpaid', 'amzcc', 'card');
    tx(D(20), '13:15', R.amount(1350, 2150, 10), 'expense', 'bills', 'BESCOM Electricity', 'hdfc', 'upi', 'PhonePe');
    transfer(D(22), '10:30', R.amount(18000, 31000, 10), 'cc_bill', 'HDFC Regalia bill', 'hdfc', 'regalia', 'netbanking');
    transfer(D(5), '09:30', R.amount(6000, 12000, 10), 'cc_bill', 'Amazon Pay ICICI bill', 'icici', 'amzcc', 'netbanking');

    // Eating out & delivery
    const eatTarget = isNow ? 4000 * 1.14 * frac : R.amount(3500, 5200, 10) * frac;
    let eatSum = 0;
    const eats = [];
    let guard = 0;
    while (eatSum < eatTarget && guard++ < 40) {
      const r = R.next();
      const [merchant, lo, hi] = r < 0.45 ? ['Swiggy', 220, 640] : r < 0.85 ? ['Zomato', 240, 680] : R.pick([['Truffles', 900, 2200], ['Third Wave Coffee', 260, 520], ['Meghana Foods', 700, 1600], ['Starbucks', 380, 760]]);
      const amt = R.amount(lo, hi, 1);
      eatSum += amt;
      eats.push([merchant, amt]);
    }
    eats.forEach(([merchant, amt], i) => {
      let date = randDay();
      if (isNow && i < 3) date = addDays(today, -[1, 2, 4][i]);
      if (date < p.start) date = p.start;
      const late = merchant === 'Swiggy' || merchant === 'Zomato' ? R.chance(0.42) : false;
      const [acc, app] = R.chance(0.7) ? upi() : ['regalia', null];
      tx(date, late ? lateTime() : mealTime(), amt, 'expense', 'eating_out', merchant, acc, acc === 'regalia' ? 'card' : 'upi', app);
    });

    // Groceries (Amazon included, as configured) — kept comfortably within budget
    const groceryTarget = 9000 * (isNow ? 0.76 : 0.68 + R.next() * 0.26) * frac - 1240;
    let grocerySum = 0;
    let g = 0;
    while (grocerySum < groceryTarget && g++ < 30) {
      const [merchant, lo, hi] = R.pick([['Blinkit', 250, 900], ['Zepto', 220, 760], ['BigBasket', 1200, 2400], ['Amazon', 400, 1600], ['Swiggy Instamart', 260, 820], ['Licious', 450, 900]]);
      const amt = Math.min(R.amount(lo, hi, 1), Math.max(180, Math.round(groceryTarget - grocerySum + 150)));
      grocerySum += amt;
      const [acc, app] = merchant === 'Amazon' ? ['amzcc', null] : upi();
      tx(randDay(), dayTime(), amt, 'expense', 'groceries', merchant, acc, acc === 'amzcc' ? 'card' : 'upi', app);
    }

    // Transport
    tx(D(R.int(4, 14)), '08:40', R.amount(1500, 2200, 10), 'expense', 'transport', R.pick(['HPCL Petrol', 'Shell', 'Indian Oil']), 'regalia', 'card');
    const rideTarget = 4000 * (isNow ? 0.78 : 0.6 + R.next() * 0.32) * frac - 1900;
    let rideSum = 0;
    let rides = 0;
    while (rideSum < rideTarget && rides++ < 30) {
      const [merchant, lo, hi] = R.pick([['Uber', 160, 460], ['Ola', 140, 400], ['Rapido', 60, 160], ['Namma Yatri', 90, 260]]);
      const amt = R.amount(lo, hi, 1);
      rideSum += amt;
      const [acc, app] = upi();
      tx(randDay(), dayTime(), amt, 'expense', 'transport', merchant, acc, 'upi', app);
    }

    // Shopping
    const shopTarget = isNow ? 6000 * 0.86 * frac : R.amount(2400, 7200, 10);
    let shopSum = 0;
    let s = 0;
    while (shopSum < shopTarget && s++ < 8) {
      const [merchant, lo, hi] = R.pick([['Myntra', 800, 3200], ['Flipkart', 500, 4200], ['Nykaa', 400, 1600], ['Decathlon', 1200, 3600], ['Uniqlo', 1500, 3990]]);
      const amt = Math.min(R.amount(lo, hi, 1), Math.max(300, shopTarget - shopSum + 200));
      shopSum += amt;
      tx(randDay(), dayTime(), amt, 'expense', 'shopping', merchant, R.chance(0.6) ? 'regalia' : 'amzcc', 'card');
    }

    // Entertainment, health, personal care
    tx(D(R.int(6, 26)), '18:45', R.amount(480, 1250, 1), 'expense', 'entertainment', 'BookMyShow', 'regalia', 'card');
    if (R.chance(0.5)) tx(D(R.int(2, 27)), '21:10', R.amount(350, 900, 1), 'expense', 'entertainment', 'PVR INOX', 'hdfc', 'upi', 'PhonePe');
    if (R.chance(0.7)) tx(D(R.int(2, 27)), '11:30', R.amount(220, 950, 1), 'expense', 'health', 'Apollo Pharmacy', 'hdfc', 'upi', 'Google Pay');
    if (R.chance(0.5)) tx(D(R.int(2, 27)), '16:00', R.amount(650, 1600, 10), 'expense', 'personal', 'Urban Company', 'icici', 'upi', 'Google Pay');

    // Friends & family (P2P) — the newest ones are left uncategorised on purpose
    tx(D(R.int(3, 26)), '22:05', R.amount(300, 900, 10), 'expense', isNow ? null : 'people', 'Rahul Verma', 'hdfc', 'upi', 'PhonePe');
    if (isNow) tx(addDays(today, -3), '20:15', 640, 'expense', null, 'priya.n@okaxis', 'icici', 'upi', 'Google Pay');

    // One-offs that make insights interesting
    if (k === 4) tx(D(14), '22:30', 6850, 'expense', 'travel', 'IndiGo', 'regalia', 'card');
    if (k === 2) {
      tx(D(9), '23:05', 12400, 'expense', 'travel', 'MakeMyTrip', 'regalia', 'card');
      tx(D(10), '12:00', 1850, 'expense', 'travel', 'IRCTC', 'hdfc', 'upi', 'PhonePe');
    }
    if (k === 1) {
      tx(D(17), '19:30', 1499, 'expense', 'gifts', 'Ferns N Petals', 'regalia', 'card');
      tx(D(21), '10:12', 1299, 'income', 'shopping', 'Myntra refund', 'regalia', 'card');
      tx(D(25), '14:05', 1499, 'expense', 'subscriptions', 'Amazon Prime', 'amzcc', 'card');
    }
    if (k === 5 || k === 2) tx(D(30), '06:00', R.amount(1900, 2400, 1), 'income', 'interest', 'Savings interest', 'hdfc', 'netbanking');
    if (k === 3) tx(D(26), '15:20', 18500, 'income', 'business', 'Freelance – design project', 'icici', 'netbanking');
    // Older history: a year-end trip, the yearly term-insurance premium, and the March bonus + ELSS top-up.
    if (k === 11) {
      tx(D(26), '06:40', 9400, 'expense', 'travel', 'IndiGo', 'regalia', 'card');
      tx(D(27), '14:10', 11200, 'expense', 'travel', 'Airbnb', 'regalia', 'card');
    }
    if (k === 10) tx(D(14), '11:00', 24500, 'expense', 'insurance', 'LIC term premium', 'hdfc', 'netbanking');
    if (k === 8) {
      tx(D(15), '10:05', 60000, 'income', 'salary', 'Acme Technologies – annual bonus', 'hdfc', 'netbanking');
      transfer(D(18), '09:40', 25000, 'invest', 'ELSS tax saver', 'hdfc', 'groww', 'netbanking');
    }
  };

  for (let k = 6; k >= 0; k--) month(k, R);
  // A full year for the Reports page. These older months draw from their own seed, so the seven
  // recent months above are exactly what they always were.
  const older = rng(20251128);
  for (let k = 11; k >= 7; k--) month(k, older);

  transactions.sort((a, b) => (a.date === b.date ? (b.time || '').localeCompare(a.time || '') : a.date < b.date ? 1 : -1));

  const goals = [
    { name: 'Emergency fund', target_amount: 600000, saved_amount: 390000, target_date: addMonths(today, 7), icon: 'shield', color: '#0E6B57', account_id: A.icici },
    { name: 'Goa with friends', target_amount: 60000, saved_amount: 22000, target_date: addMonths(today, 4), icon: 'beach_access', color: '#18A0A8' },
    { name: 'New MacBook Pro', target_amount: 200000, saved_amount: 95000, target_date: addMonths(today, 9), icon: 'laptop_mac', color: '#5B6CDB' },
    { name: 'Home down payment', target_amount: 2500000, saved_amount: 450000, target_date: addMonths(today, 37), icon: 'home', color: '#C9A23A' },
  ].map((g) => ({ id: uuid(), archived: false, account_id: null, ...g }));

  const billDefs = [
    ['Rent', 28000, 'rent', 'hdfc', 5, false],
    ['Car loan EMI', 11400, 'emi', 'hdfc', 7, true],
    ['ACT Fibernet', 1180, 'bills', 'icici', 8, false],
    ['Groww SIP', 15000, 'invest', 'hdfc', 10, true],
    ['Netflix', 649, 'subscriptions', 'regalia', 12, true],
    ['Spotify', 119, 'subscriptions', 'icici', 15, true],
    ['Airtel Postpaid', 999, 'bills', 'amzcc', 18, true],
    ['BESCOM Electricity', 1800, 'bills', 'hdfc', 20, false],
    ['Cult.fit membership', 2000, 'health', 'regalia', 1, true],
  ];
  const bills = billDefs.map(([name, amount, catKey, acc, day, autopay]) => ({
    id: uuid(), name, amount, category_id: C[catKey], account_id: A[acc], frequency: 'monthly', due_day: day,
    next_due: nextMonthlyDate(day, addDays(today, 1)), autopay, active: true, last_paid: null, notes: '',
  }));
  bills.push({ id: uuid(), name: 'LIC term premium', amount: 24500, category_id: C.insurance, account_id: A.hdfc, frequency: 'yearly', due_day: 14, next_due: addMonths(today, 2).slice(0, 8) + '14', autopay: false, active: true, last_paid: null, notes: '' });

  // Net-worth history: 12 monthly snapshots trending up with some noise.
  const netNow = sum(accounts, (a) => (a.type === 'credit_card' || a.type === 'loan' ? -a.balance : a.balance));
  const snapshots = [];
  for (let i = 12; i >= 1; i--) {
    const date = addMonths(cur.start, -i + 1);
    const t = (12 - i) / 12;
    const net = Math.round(netNow * (0.76 + 0.24 * t) + (R.next() - 0.5) * 26000);
    const liabilities = Math.round(352000 + i * 9000 + (R.next() - 0.5) * 8000);
    snapshots.push({ id: uuid(), date, assets: net + liabilities, liabilities, net_worth: net });
  }

  // Stocks page: sample Zerodha holdings worth exactly the "Zerodha stocks" balance at their last prices.
  const holdings = DEMO_HOLDINGS.map(([symbol, qty, avg, ltp, prev, name, kind = 'equity']) => ({ symbol, exchange: 'NSE', isin: null, name, qty, avg, ltp, prev, kind }));
  const profile = {
    id: 'demo', name: 'Aarav', currency: 'INR', locale: 'en-IN', month_start_day: 1,
    default_upi_app: 'PhonePe', ingest_token: randomToken(), telegram_chat_id: null, seeded: true,
    settings: {
      timezone: 'Asia/Kolkata', savings_target: 0.25, onboarding_dismissed: true,
      portfolio: { brokers: { zerodha: { name: 'Zerodha', method: 'file', account_id: A.zerodha, synced_at: `${today}T09:30:00+05:30`, holdings } } },
    },
  };

  return { profile, accounts, categories, rules, transactions, goals, bills, snapshots };
}
