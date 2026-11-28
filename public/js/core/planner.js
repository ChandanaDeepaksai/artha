// Planner maths: cash-flow forecast, debt payoff and financial independence.
// Pure and deterministic — `today` is always passed in; no DOM, storage or randomness.
// Money is classified exactly like the rest of Artha: spendValue/incomeValue decide what counts
// as spending or income, so transfers, investments and refunds behave the same here.
import { sum, median, byId } from '../lib/util.js';
import { addDays, addMonths, diffDays, weekday, nextMonthlyDate, advanceByFrequency, periodFor, eachDay } from '../lib/dates.js';
import { spendValue, incomeValue, creditCards, detectRecurring, monthlySeries, periodProgress } from './analytics.js';
import { ACCOUNT_TYPES } from './defaults.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const num = (v, d = 0) => {
  const n = Number(v);
  return v !== null && v !== '' && Number.isFinite(n) ? n : d;
};
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const keyOf = (s) => String(s || '').trim().toLowerCase();
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const FREQS = ['weekly', 'monthly', 'quarterly', 'yearly'];

// ---------------------------------------------------------------- matching helpers

const reCache = new Map();
/** `needle` appears in `hay` as whole word(s): "rent" matches "Rent · R. Mehta" but not "Parents". */
function wordIncludes(hay, needle) {
  if (!hay || !needle) return false;
  if (hay === needle) return true;
  let re = reCache.get(needle);
  if (!re) {
    re = new RegExp(`(^|[^a-z0-9])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`);
    if (reCache.size > 500) reCache.clear();
    reCache.set(needle, re);
  }
  return re.test(hay);
}

/** Loose merchant ↔ bill-name match in either direction ("Car loan EMI" ↔ "HDFC car loan EMI"). */
export function sameMerchant(a, b) {
  const x = keyOf(a);
  const y = keyOf(b);
  return !!x && !!y && (wordIncludes(x, y) || wordIncludes(y, x));
}

/**
 * Predicate for "fixed" payments: merchants that match a recurring payment set up in Recurring, or
 * that Artha detected repeating monthly. Used to keep fixed costs out of day-to-day spending.
 */
export function recurringMatcher(txs, bills, today) {
  const all = (bills || []).filter((b) => b && b.name);
  const keys = new Set(detectRecurring(txs || [], today, all).map((r) => r.key));
  const memo = new Map();
  return (t) => {
    const k = keyOf(t && t.merchant);
    if (!k) return false;
    if (keys.has(k)) return true;
    if (!memo.has(k)) memo.set(k, all.some((b) => sameMerchant(b.name, k)));
    return memo.get(k);
  };
}

/** Bank, cash and wallet accounts — the same "liquid" rule net worth uses. */
export function liquidAccounts(accounts) {
  return (accounts || []).filter((a) => a && !a.archived && a.include_in_networth !== false && (ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.bank).group === 'cash');
}

function billKind(bill, cat) {
  const key = (cat && cat.key) || '';
  const name = keyOf(bill.name);
  if (key === 'cc_bill' || /credit card|card bill/.test(name)) return 'card';
  if (key === 'invest' || /\bsip\b|mutual fund|recurring deposit|\bppf\b|\bnps\b/.test(name)) return 'sip';
  if (key === 'emi' || /\bemi\b|\bloan\b/.test(name)) return 'emi';
  if (key === 'subscriptions') return 'subscription';
  if (key === 'rent') return 'rent';
  if (key === 'insurance' || /insurance|premium|\blic\b/.test(name)) return 'insurance';
  return 'bill';
}

function paidSince(txs, bill, from, today) {
  return (txs || []).some((t) => t && t.date >= from && t.date <= today && (t.type === 'expense' || t.type === 'transfer') && sameMerchant(t.merchant, bill.name));
}

// ---------------------------------------------------------------- income & daily spend

function usualDay(days) {
  const spread = (xs) => Math.max(...xs) - Math.min(...xs);
  // Pay that lands around month-end (30, 31, 1, 2) is one cluster, not two.
  const shifted = days.map((d) => (d <= 15 ? d + 31 : d));
  const use = spread(shifted) < spread(days) ? shifted : days;
  let d = Math.round(median(use));
  if (d > 31) d -= 31;
  return Math.min(31, Math.max(1, d));
}

/**
 * Regular monthly income (salary first) detected from past credits.
 * A stream needs ≥2 pay events (≥3 when it isn't in a salary category) roughly a month apart,
 * the latest within 45 days. Credits within 5 days of each other count as one pay event.
 * Returns [{ key, label, salary, amount, day, count, last, next, late, category_id }] by amount.
 */
export function detectIncome(txs, catMap, today, { lookbackDays = 200 } = {}) {
  const since = addDays(today, -lookbackDays);
  const groups = new Map();
  for (const t of txs || []) {
    if (!t || !t.date || t.date < since || t.date > today) continue;
    const v = incomeValue(t, catMap);
    if (!(v > 0)) continue;
    const cat = t.category_id ? catMap.get(t.category_id) : null;
    const salary = !!cat && (cat.key === 'salary' || /salary|payroll|stipend|wage/i.test(cat.name || ''));
    const key = salary ? `cat:${cat.id}` : `m:${keyOf(t.merchant) || 'unknown'}`;
    if (!groups.has(key)) groups.set(key, { key, salary, cat, list: [] });
    groups.get(key).list.push({ date: t.date, amount: v, merchant: t.merchant || '' });
  }
  const out = [];
  for (const g of groups.values()) {
    const list = g.list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const occ = [];
    for (const t of list) {
      const prev = occ[occ.length - 1];
      if (prev && diffDays(prev.date, t.date) <= 5) {
        prev.amount += t.amount;
        if (t.merchant) prev.merchant = t.merchant;
      } else occ.push({ ...t });
    }
    if (occ.length < (g.salary ? 2 : 3)) continue;
    const gap = median(occ.slice(1).map((o, i) => diffDays(occ[i].date, o.date)));
    if (gap < 24 || gap > 38) continue;
    const last = occ[occ.length - 1];
    if (diffDays(last.date, today) > 45) continue;
    const amount = median(occ.slice(-3).map((o) => o.amount));
    const day = usualDay(occ.slice(-6).map((o) => Number(o.date.slice(8, 10))));
    let next = nextMonthlyDate(day, addDays(last.date, 15));
    let late = false;
    if (next < today) {
      // A few days late: still expected. Much later: don't count the missed one.
      if (diffDays(next, today) <= 7) { next = today; late = true; } else next = nextMonthlyDate(day, today);
    }
    const label = g.salary ? (last.merchant ? `Salary · ${last.merchant}` : (g.cat && g.cat.name) || 'Salary') : last.merchant || 'Income';
    out.push({ key: g.key, label, salary: g.salary, amount: r2(amount), day, count: occ.length, last: last.date, next, late, category_id: g.cat ? g.cat.id : null });
  }
  return out.sort((a, b) => b.amount - a.amount || (a.key < b.key ? -1 : 1));
}

/**
 * Typical discretionary spend per day from recent history: daily spendValue totals (refunds net
 * off; transfers and investments never count) excluding fixed/recurring payments, with the biggest
 * 10% of days capped so one-off splurges don't dominate. Optional weekday weighting, shrunk
 * towards 1 when there are few samples per weekday and normalised so a week still averages out.
 */
export function dailyBurn(txs, catMap, today, { lookbackDays = 90, isRecurring = () => false, weekdays = true } = {}) {
  const end = addDays(today, -1);
  let start = addDays(today, -lookbackDays);
  let first = null;
  for (const t of txs || []) if (t && t.date && (first == null || t.date < first)) first = t.date;
  if (first && first > start) start = first;
  const n = first && start <= end ? diffDays(start, end) + 1 : 0;
  const factors = [1, 1, 1, 1, 1, 1, 1];
  if (n < 7) return { perDay: 0, days: n, start, end, cap: 0, weighted: false, factors, enough: false };
  const byDay = new Map();
  for (const t of txs) {
    if (!t || t.date < start || t.date > end) continue;
    const v = spendValue(t, catMap);
    if (!v || isRecurring(t)) continue;
    byDay.set(t.date, (byDay.get(t.date) || 0) + v);
  }
  const days = eachDay(start, end);
  const raw = days.map((d) => Math.max(0, byDay.get(d) || 0));
  const sorted = [...raw].sort((a, b) => a - b);
  const cap = sorted[Math.max(0, Math.ceil(0.9 * sorted.length) - 1)];
  const vals = raw.map((v) => Math.min(v, cap));
  const perDay = mean(vals);
  let weighted = false;
  if (weekdays && n >= 28 && perDay > 0) {
    const sums = [0, 0, 0, 0, 0, 0, 0];
    const counts = [0, 0, 0, 0, 0, 0, 0];
    days.forEach((d, i) => {
      const w = weekday(d);
      sums[w] += vals[i];
      counts[w] += 1;
    });
    const f = sums.map((s, w) => {
      if (!counts[w]) return 1;
      const k = counts[w] / (counts[w] + 4);
      return 1 + (s / counts[w] / perDay - 1) * k;
    });
    const avgF = mean(f);
    for (let w = 0; w < 7; w++) factors[w] = avgF > 0 ? Math.round((f[w] / avgF) * 1000) / 1000 : 1;
    weighted = true;
  }
  return { perDay: r2(perDay), days: n, start, end, cap: r2(cap), weighted, factors, enough: true };
}

// ---------------------------------------------------------------- cash-flow forecast

/**
 * Day-by-day projection of liquid money (bank, cash, wallets).
 *  - start: today's liquid balances
 *  - scheduled: active bills/subscriptions/SIPs/EMIs (frequency + next_due/due_day), repeating
 *    payments detected in history but not yet set up, regular income (usual day + typical amount)
 *    and today's credit-card balances paid in full on each card's due date
 *  - discretionary: a robust typical daily spend (see dailyBurn), from tomorrow onwards
 * Card spending is counted on the day it happens, so only today's card balances appear as dues.
 */
export function forecastCashflow(state, today, { days = 90, buffer = 0, lookbackDays = 90, weekdays = true } = {}) {
  const H = Math.max(1, Math.min(366, Math.round(num(days, 90))));
  const buf = Math.max(0, num(buffer, 0));
  const end = addDays(today, H);
  const catMap = byId(state.categories);
  const txs = state.transactions || [];
  const allBills = (state.bills || []).filter((b) => b && b.name);
  const bills = allBills.filter((b) => b.active !== false && num(b.amount) > 0);
  const startDay = (state.profile && state.profile.month_start_day) || 1;
  const notes = [];

  const liquid = liquidAccounts(state.accounts);
  const startBalance = r2(sum(liquid, (a) => a.balance));

  const events = [];
  const add = (date, label, amount, kind, extra = {}) => {
    if (date >= today && date <= end && amount) events.push({ date, label, amount: r2(amount), kind, ...extra });
  };

  // Credit-card dues: today's outstanding, paid in full on the due date.
  const cards = creditCards(state.accounts, today).filter((c) => c.balance > 0);
  for (const c of cards) add(c.due || addDays(today, 20), `${c.account.name} bill`, -c.balance, 'card', { account_id: c.account.id, assumed: !c.due });
  if (cards.some((c) => !c.due)) notes.push('Cards without a due day are assumed to be due in 20 days.');

  // Bills, subscriptions, SIPs and EMIs.
  let billCount = 0;
  let overdueCount = 0;
  for (const b of bills) {
    const cat = b.category_id ? catMap.get(b.category_id) : null;
    const kind = billKind(b, cat);
    if (kind === 'card' && cards.length) continue; // the card's real outstanding is already scheduled
    const freq = FREQS.includes(b.frequency) ? b.frequency : 'monthly';
    const dueDay = num(b.due_day) || null;
    let d = b.next_due || (dueDay ? nextMonthlyDate(dueDay, today) : null);
    if (!d) continue;
    const before = events.length;
    let overdue = null;
    let guard = 0;
    while (d < today && guard++ < 600) {
      overdue = d;
      d = advanceByFrequency(d, freq, dueDay);
    }
    if (overdue && diffDays(overdue, today) <= 31 && !paidSince(txs, b, addDays(overdue, -5), today)) {
      add(today, `${b.name} (overdue)`, -num(b.amount), kind, { bill_id: b.id, category_id: b.category_id || null, overdue: true });
      overdueCount += 1;
    }
    while (d <= end && guard++ < 1200) {
      add(d, b.name, -num(b.amount), kind, { bill_id: b.id, category_id: b.category_id || null });
      d = advanceByFrequency(d, freq, dueDay);
    }
    if (events.length > before) billCount += 1;
  }
  if (overdueCount) notes.push(`${overdueCount === 1 ? 'One overdue payment is' : `${overdueCount} overdue payments are`} assumed to be paid today.`);

  // Repeating payments spotted in history but not set up in Recurring.
  const recurring = detectRecurring(txs, today, allBills);
  let detectedCount = 0;
  for (const r of recurring) {
    if (r.known || allBills.some((b) => sameMerchant(b.name, r.merchant)) || diffDays(r.last, today) > 45) continue;
    let d = r.next;
    let guard = 0;
    while (d < today && guard++ < 24) d = nextMonthlyDate(r.day, addDays(d, 15));
    let any = false;
    while (d <= end && guard++ < 48) {
      add(d, r.merchant, -r.amount, 'detected', { category_id: r.category_id || null });
      any = true;
      d = nextMonthlyDate(r.day, addDays(d, 15));
    }
    if (any) detectedCount += 1;
  }

  // Regular income.
  const income = detectIncome(txs, catMap, today);
  for (const s of income) {
    let d = s.next;
    let guard = 0;
    while (d <= end && guard++ < 48) {
      add(d, s.late && d === s.next ? `${s.label} (expected)` : s.label, s.amount, 'income', { category_id: s.category_id });
      d = nextMonthlyDate(s.day, addDays(d, 15));
    }
  }
  if (!income.length) notes.push('No regular income spotted yet, so no paydays are projected.');

  // Typical day-to-day spending (fixed payments excluded — they're scheduled above).
  const recKeys = new Set(recurring.map((r) => r.key));
  const memo = new Map();
  const isRecurring = (t) => {
    const k = keyOf(t.merchant);
    if (!k) return false;
    if (recKeys.has(k)) return true;
    if (!memo.has(k)) memo.set(k, allBills.some((b) => sameMerchant(b.name, k)));
    return memo.get(k);
  };
  const burn = dailyBurn(txs, catMap, today, { lookbackDays, isRecurring, weekdays });
  if (!burn.enough) notes.push('Not enough spending history yet, so only scheduled payments are included.');
  else if (burn.days < 30) notes.push(`Only ${burn.days} days of spending history, so the daily estimate is rough.`);

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.amount - a.amount));
  const byDate = new Map();
  for (const e of events) {
    if (!byDate.has(e.date)) byDate.set(e.date, []);
    byDate.get(e.date).push(e);
  }

  const series = [];
  let bal = startBalance;
  let burnTotal = 0;
  for (let i = 0; i <= H; i++) {
    const date = addDays(today, i);
    const evs = byDate.get(date) || [];
    const b = i === 0 ? 0 : burn.perDay * burn.factors[weekday(date)];
    bal += sum(evs, (e) => e.amount) - b;
    burnTotal += b;
    series.push({ date, balance: r2(bal), burn: r2(b), events: evs });
  }

  let lowest = series[0];
  for (const p of series) if (p.balance < lowest.balance) lowest = p;
  const below = series.find((p) => p.balance < buf) || null;
  const periodEnd = periodFor(today, startDay).end;
  const pe = series.find((p) => p.date === periodEnd) || null;
  const incomes = events.filter((e) => e.kind === 'income');
  const payday = incomes[0] || null;
  const nextPay = incomes.find((e) => e.date > today) || null;

  // Most you can spend per day from today until payday without the balance dipping below the
  // buffer — neither before payday (bills due first come first) nor later in the horizon, assuming
  // your usual day-to-day spending after payday.
  const until = nextPay ? nextPay.date : addDays(today, Math.min(30, H));
  const span = Math.max(1, Math.min(H, diffDays(today, until)));
  let run = startBalance - buf;
  let safe = Infinity;
  for (let j = 0; j < span; j++) {
    run += sum(byDate.get(addDays(today, j)) || [], (e) => e.amount);
    safe = Math.min(safe, run / (j + 1));
  }
  const burnBefore = sum(series.slice(1, span), (p) => p.burn);
  for (let t = span; t <= H; t++) safe = Math.min(safe, (series[t].balance + burnBefore - buf) / span);

  return {
    today, days: H, buffer: buf, startBalance,
    series, events,
    lowest: { date: lowest.date, balance: lowest.balance, inDays: diffDays(today, lowest.date) },
    firstBelow: below ? below.date : null,
    monthEnd: pe ? { date: pe.date, balance: pe.balance } : null,
    endBalance: series[series.length - 1].balance,
    nextPayday: payday ? { date: payday.date, amount: payday.amount, label: payday.label } : null,
    safePerDay: r2(Math.max(0, safe)), safeUntil: until, safeDays: span, safeBasis: nextPay ? 'payday' : 'days',
    totals: {
      inflow: r2(sum(events.filter((e) => e.amount > 0), (e) => e.amount)),
      outflow: r2(-sum(events.filter((e) => e.amount < 0), (e) => e.amount)),
      burn: r2(burnTotal),
    },
    hasData: liquid.length > 0 || txs.length > 0,
    assumptions: {
      accounts: liquid.map((a) => ({ id: a.id, name: a.name, balance: r2(a.balance) })),
      burnPerDay: burn.perDay, burnDays: burn.days, burnCap: burn.cap, burnEnough: burn.enough,
      weekdayWeighted: burn.weighted, weekdayFactors: burn.factors,
      income: income.map((s) => ({ label: s.label, amount: s.amount, day: s.day, count: s.count, next: s.next, late: s.late })),
      bills: billCount, detected: detectedCount, cards: cards.length, overdue: overdueCount,
      cardTiming: 'spend-day',
      notes,
    },
  };
}

// ---------------------------------------------------------------- debt payoff

export const CARD_APR = 42; // ≈ 3.5% a month, typical for Indian credit cards
export const LOAN_APR = 10.5;
export const LOAN_TERM_MONTHS = 60;

/** Standard EMI (rounded up to the rupee). */
export function emiFor(principal, aprPct, months) {
  const P = Math.max(0, num(principal));
  const n = Math.max(1, Math.round(num(months, 1)));
  const r = num(aprPct) / 1200;
  if (r <= 0) return Math.ceil(P / n);
  const f = (1 + r) ** n;
  return Math.ceil((P * r * f) / (f - 1));
}

const GENERIC = new Set(['loan', 'loans', 'the', 'bank', 'ltd', 'emi', 'and', 'other', 'account', 'a/c']);
function findEmiBill(account, bills) {
  const words = keyOf(`${account.name || ''} ${account.subtype || ''}`).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC.has(w));
  let best = null;
  for (const b of bills || []) {
    if (!b || b.active === false || !(num(b.amount) > 0) || (b.frequency && b.frequency !== 'monthly')) continue;
    const name = keyOf(b.name);
    const loanish = /\bemi\b|\bloan\b|instal/.test(name);
    if (b.account_id === account.id || (loanish && words.some((w) => wordIncludes(name, w)))) {
      if (!best || num(b.amount) > num(best.amount)) best = b;
    }
  }
  return best;
}

function paysEveryMonth(id, txs, today) {
  const since = addDays(today, -75);
  const months = new Set();
  for (const t of txs || []) if (t && t.type === 'transfer' && t.to_account_id === id && t.date >= since && t.date <= today) months.add(t.date.slice(0, 7));
  return months.size >= 2;
}

/**
 * Debts from Portfolio accounts with editable defaults:
 *  - credit cards: account interest rate, else 42% a year (≈3.5%/month); minimum = 5% of the
 *    balance or ₹500, whichever is more
 *  - loans: account interest rate, else 10.5%; minimum = a matching EMI in Recurring, else the
 *    EMI that clears the balance in 5 years
 * overrides: { [accountId]: { apr, min, include } }.
 */
export function debtsFromAccounts(accounts, overrides = {}, { bills = [], transactions = [], today = null } = {}) {
  const ov = overrides && typeof overrides === 'object' ? overrides : {};
  const out = [];
  for (const a of accounts || []) {
    if (!a || a.archived || (a.type !== 'credit_card' && a.type !== 'loan')) continue;
    const balance = r2(num(a.balance));
    if (!(balance > 0)) continue;
    const card = a.type === 'credit_card';
    const o = (ov[a.id] && typeof ov[a.id] === 'object' ? ov[a.id] : {});
    const rate = num(a.interest_rate);
    const defaultApr = rate > 0 ? rate : card ? CARD_APR : LOAN_APR;
    let defaultMin;
    let minSource;
    if (card) {
      defaultMin = Math.min(balance, Math.max(500, Math.round(balance * 0.05)));
      minSource = 'rule';
    } else {
      const emi = findEmiBill(a, bills);
      if (emi) {
        defaultMin = r2(num(emi.amount));
        minSource = 'bill';
      } else {
        defaultMin = Math.min(balance, emiFor(balance, defaultApr, LOAN_TERM_MONTHS));
        minSource = 'estimate';
      }
    }
    out.push({
      id: a.id, name: a.name || (card ? 'Credit card' : 'Loan'), kind: card ? 'card' : 'loan', balance,
      apr: isNum(o.apr) ? Math.min(100, Math.max(0, num(o.apr))) : defaultApr,
      minPayment: isNum(o.min) ? Math.max(0, num(o.min)) : defaultMin,
      defaultApr, defaultMin,
      aprSource: isNum(o.apr) ? 'custom' : rate > 0 ? 'account' : 'default',
      minSource: isNum(o.min) ? 'custom' : minSource,
      include: o.include !== false,
      paysMonthly: card && today ? paysEveryMonth(a.id, transactions, today) : false,
    });
  }
  return out.sort((x, y) => (x.kind === y.kind ? y.balance - x.balance : x.kind === 'card' ? -1 : 1));
}

const STRATEGIES = ['avalanche', 'snowball', 'minimum'];
function priority(strategy) {
  return strategy === 'snowball'
    ? (a, b) => a.bal - b.bal || b.apr - a.apr || a.idx - b.idx
    : (a, b) => b.apr - a.apr || a.bal - b.bal || a.idx - b.idx;
}

/**
 * Month-by-month payoff. Each month interest is added (balance × APR / 12), every debt gets its
 * minimum, and — for avalanche (highest rate first) and snowball (smallest balance first) — the
 * extra payment plus the minimums of debts already cleared go to the current target. 'minimum'
 * pays only each debt's own minimum. Minimums are held fixed.
 * neverPaysOff: some balance is still left after maxMonths (payments don't outpace interest).
 * stuck: debts whose own minimum doesn't even cover their first month's interest.
 */
export function debtPlan(debts, { extra = 0, strategy = 'avalanche', start = null, maxMonths = 600 } = {}) {
  const strat = STRATEGIES.includes(strategy) ? strategy : 'avalanche';
  const list = (debts || []).filter((d) => d && d.include !== false && num(d.balance) > 0).map((d, idx) => ({
    id: d.id != null ? String(d.id) : `debt-${idx + 1}`, name: d.name || `Debt ${idx + 1}`,
    apr: Math.max(0, num(d.apr)), min: Math.max(0, num(d.minPayment != null ? d.minPayment : d.min)),
    startBalance: num(d.balance), bal: num(d.balance), interest: 0, paid: 0, payoffMonth: null, idx,
  }));
  const extraPay = strat === 'minimum' ? 0 : Math.max(0, num(extra));
  const committed = sum(list, (d) => d.min) + extraPay;
  const interestPerMonth = sum(list, (d) => (d.bal * d.apr) / 1200);
  const stuck = list.filter((d) => d.min <= (d.bal * d.apr) / 1200 + 1e-9).map((d) => d.id);
  const cmp = priority(strat);
  const EPS = 0.005;
  const snap = (month) => ({ month, total: r2(sum(list, (d) => d.bal)), balances: Object.fromEntries(list.map((d) => [d.id, r2(d.bal)])) });
  const series = [snap(0)];
  const order = [];
  let month = 0;
  let totalInterest = 0;
  while (list.some((d) => d.bal > EPS) && month < maxMonths) {
    month += 1;
    for (const d of list) {
      if (d.bal <= EPS) continue;
      const i = (d.bal * d.apr) / 1200;
      d.bal += i;
      d.interest += i;
      totalInterest += i;
    }
    let pool = strat === 'minimum' ? Infinity : committed;
    for (const d of list) {
      if (d.bal <= EPS) continue;
      const p = Math.min(d.min, d.bal, pool);
      d.bal -= p;
      d.paid += p;
      pool -= p;
    }
    if (strat !== 'minimum') {
      for (const d of list.filter((x) => x.bal > EPS).sort(cmp)) {
        if (pool <= EPS) break;
        const p = Math.min(pool, d.bal);
        d.bal -= p;
        d.paid += p;
        pool -= p;
      }
    }
    for (const d of list.filter((x) => x.payoffMonth == null && x.bal <= EPS).sort(cmp)) {
      d.bal = 0;
      d.payoffMonth = month;
      order.push(d.id);
    }
    series.push(snap(month));
  }
  const never = list.some((d) => d.bal > EPS);
  const months = never ? null : month;
  const dateOf = (m) => (start && m != null ? addMonths(start, m) : null);
  return {
    strategy: strat, extra: extraPay, monthlyPayment: r2(committed),
    months, debtFreeDate: dateOf(months), neverPaysOff: never,
    totalInterest: r2(totalInterest), totalPaid: r2(sum(list, (d) => d.paid)),
    interestPerMonth: r2(interestPerMonth), stuck, order,
    debts: list.map((d) => ({
      id: d.id, name: d.name, apr: d.apr, minPayment: d.min, startBalance: r2(d.startBalance),
      payoffMonth: d.payoffMonth, payoffDate: dateOf(d.payoffMonth), interest: r2(d.interest), paid: r2(d.paid), remaining: r2(d.bal),
    })),
    series,
  };
}

/** Avalanche vs snowball vs minimum-only for the same debts and extra payment. */
export function compareDebtStrategies(debts, { extra = 0, start = null } = {}) {
  const avalanche = debtPlan(debts, { extra, strategy: 'avalanche', start });
  const snowball = debtPlan(debts, { extra, strategy: 'snowball', start });
  const minimum = debtPlan(debts, { strategy: 'minimum', start });
  const both = (a, b) => !a.neverPaysOff && !b.neverPaysOff;
  return {
    avalanche, snowball, minimum,
    total: r2(sum((debts || []).filter((d) => d && d.include !== false && num(d.balance) > 0), (d) => d.balance)),
    interestSaved: both(avalanche, minimum) ? r2(minimum.totalInterest - avalanche.totalInterest) : null,
    monthsSaved: both(avalanche, minimum) ? minimum.months - avalanche.months : null,
    snowballExtraInterest: both(avalanche, snowball) ? r2(snowball.totalInterest - avalanche.totalInterest) : null,
  };
}

// ---------------------------------------------------------------- financial independence

/**
 * Years to financial independence, in today's rupees.
 * FI number = annual expenses ÷ safe withdrawal rate. The corpus compounds monthly at the real
 * return ((1 + return) / (1 + inflation) − 1) and grows by the monthly savings (assumed to rise
 * with inflation). Unreachable within maxYears → months/years/date are null.
 */
export function freedomPlan({ annualExpenses, invested, monthlySavings, returnPct = 11, inflationPct = 6, swrPct = 3.5, age = null, start = null, maxYears = 60, step = 5000 } = {}) {
  const E = Math.max(0, num(annualExpenses));
  const ret = num(returnPct, 11);
  const infl = num(inflationPct, 6);
  const swr = Math.max(0.5, num(swrPct, 3.5));
  const fiNumber = r2(E / (swr / 100));
  const realAnnual = (1 + ret / 100) / (1 + infl / 100) - 1;
  const rm = (1 + realAnnual) ** (1 / 12) - 1;
  const B0 = Math.max(0, num(invested));
  const S = Math.max(0, num(monthlySavings));
  const maxM = Math.round(num(maxYears, 60) * 12);
  const monthsTo = (s) => {
    if (B0 >= fiNumber) return 0;
    let b = B0;
    for (let m = 1; m <= maxM; m++) {
      b = b * (1 + rm) + s;
      if (b >= fiNumber - 1e-6) return m;
    }
    return null;
  };
  const months = monthsTo(S);
  const more = monthsTo(S + step);
  const ageN = isNum(age) && num(age) > 0 ? num(age) : null;
  const horizon = Math.min(num(maxYears, 60), months == null ? 30 : Math.max(10, Math.ceil(months / 12) + 5));
  const series = [{ year: 0, age: ageN, balance: r2(B0) }];
  let b = B0;
  for (let m = 1; m <= horizon * 12; m++) {
    b = b * (1 + rm) + S;
    if (m % 12 === 0) series.push({ year: m / 12, age: ageN != null ? ageN + m / 12 : null, balance: r2(b) });
  }
  return {
    fiNumber, annualExpenses: E, monthlyExpenses: r2(E / 12), invested: B0, monthlySavings: S,
    returnPct: ret, inflationPct: infl, swrPct: swr, realReturnPct: r2(realAnnual * 100), monthlyRealRate: rm,
    progress: fiNumber > 0 ? Math.min(1, B0 / fiNumber) : 1,
    alreadyFI: B0 >= fiNumber,
    months, years: months == null ? null : r1(months / 12), reachable: months != null,
    date: start && months != null ? addMonths(start, months) : null,
    fiAge: ageN != null && months != null ? r1(ageN + months / 12) : null,
    series,
    sensitivity: {
      step, months: more, years: more == null ? null : r1(more / 12),
      yearsSaved: months != null && more != null ? r1((months - more) / 12) : null,
      unlocks: months == null && more != null,
    },
  };
}

/**
 * Freedom-plan defaults from real data: average monthly spend and income over the last 6–12
 * complete periods (spendValue, so transfers and investments are excluded), investment-account
 * balances, and the average monthly surplus as savings.
 */
export function freedomInputs(state, today) {
  const catMap = byId(state.categories);
  const startDay = (state.profile && state.profile.month_start_day) || 1;
  const monthly = monthlySeries(state.transactions || [], catMap, startDay, today, 13);
  const complete = monthly.filter((m) => !m.isCurrent && (m.spend > 0 || m.income > 0)).slice(-12);
  let spend = 0;
  let income = 0;
  let basis = 'none';
  if (complete.length) {
    spend = mean(complete.map((m) => m.spend));
    income = mean(complete.map((m) => m.income));
    basis = 'history';
  } else {
    const cur = monthly[monthly.length - 1];
    if (cur && (cur.spend > 0 || cur.income > 0)) {
      const pp = periodProgress(cur.period, today);
      spend = cur.spend / Math.max(pp.frac, 0.25);
      income = cur.income;
      basis = 'current';
    }
  }
  const investments = (state.accounts || []).filter((a) => a && !a.archived && a.include_in_networth !== false && a.type === 'investment');
  const settings = (state.profile && state.profile.settings) || {};
  return {
    annualExpenses: Math.round(Math.max(0, spend) * 12),
    monthlySpend: Math.round(Math.max(0, spend)),
    monthlyIncome: Math.round(income),
    monthlySavings: Math.max(0, Math.round(income - spend)),
    invested: r2(sum(investments, (a) => a.balance)),
    investments: investments.map((a) => ({ id: a.id, name: a.name, subtype: a.subtype || null, balance: r2(a.balance) })),
    months: complete.length, basis,
    returnPct: 11, inflationPct: 6, swrPct: 3.5,
    age: num(settings.age) > 0 ? Math.round(num(settings.age)) : null,
  };
}
