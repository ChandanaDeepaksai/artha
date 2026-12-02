// Analytics: everything the dashboards show is derived here from raw rows.
import { sum, groupBy, median, clamp, byId } from '../lib/util.js';
import {
  periodFor, shiftPeriod, addDays, addMonths, diffDays, eachDay, startOfWeek, isWeekend,
  minDate, periodLabel, nextMonthlyDate,
} from '../lib/dates.js';
import { ACCOUNT_TYPES, isLiability } from './defaults.js';
import { suspectCardBills } from './categorize.js';

/** Contribution of a transaction to spending (refunds into an expense category are negative). */
export function spendValue(tx, catMap) {
  if (tx.type === 'expense') return Number(tx.amount) || 0;
  if (tx.type === 'income') {
    const cat = tx.category_id ? catMap.get(tx.category_id) : null;
    return cat && cat.type === 'expense' ? -(Number(tx.amount) || 0) : 0;
  }
  return 0;
}

export function incomeValue(tx, catMap) {
  if (tx.type !== 'income') return 0;
  const cat = tx.category_id ? catMap.get(tx.category_id) : null;
  return cat && cat.type === 'expense' ? 0 : Number(tx.amount) || 0;
}

export const inRange = (txs, start, end) => txs.filter((t) => t.date >= start && t.date <= end);

export function summarize(txs, catMap) {
  let spend = 0;
  let income = 0;
  let count = 0;
  const byCat = new Map();
  const countByCat = new Map();
  for (const t of txs) {
    const s = spendValue(t, catMap);
    if (s !== 0) {
      const k = t.category_id || 'none';
      byCat.set(k, (byCat.get(k) || 0) + s);
      if (t.type === 'expense') {
        countByCat.set(k, (countByCat.get(k) || 0) + 1);
        count += 1;
      }
      spend += s;
    }
    income += incomeValue(t, catMap);
  }
  return { spend, income, net: income - spend, savingsRate: income > 0 ? (income - spend) / income : null, byCat, countByCat, count };
}

export function periodProgress(period, today) {
  const isCurrent = today >= period.start && today <= period.end;
  const isPast = today > period.end;
  const elapsed = isPast ? period.days : isCurrent ? diffDays(period.start, today) + 1 : 0;
  const daysLeft = isCurrent ? period.days - elapsed + 1 : 0; // including today
  return { isCurrent, isPast, elapsed, daysLeft, frac: elapsed / period.days };
}

export function budgetRows(categories, summary, period, today) {
  const pp = periodProgress(period, today);
  return categories
    .filter((c) => c.type === 'expense' && !c.archived && Number(c.monthly_limit) > 0)
    .map((c) => {
      const limit = Number(c.monthly_limit);
      const spent = Math.max(0, summary.byCat.get(c.id) || 0);
      const pct = spent / limit;
      const projected = pp.isCurrent && pp.elapsed > 0 ? (spent / pp.elapsed) * period.days : spent;
      const alertAt = (Number(c.alert_at) || 80) / 100;
      let state = 'ok';
      if (pct >= 1) state = 'over';
      else if (pct >= alertAt) state = 'warn';
      else if (pp.isCurrent && pp.frac >= 0.25 && projected > limit * 1.05) state = 'pace';
      const remaining = limit - spent;
      return {
        cat: c, limit, spent, pct, projected, state, remaining,
        expectedPct: pp.frac,
        perDay: pp.daysLeft > 0 ? Math.max(0, remaining) / pp.daysLeft : 0,
        count: summary.countByCat.get(c.id) || 0,
      };
    })
    .sort((a, b) => b.pct - a.pct);
}

export function budgetTotals(rows, period, today) {
  const pp = periodProgress(period, today);
  const limit = sum(rows, (r) => r.limit);
  const spent = sum(rows, (r) => r.spent);
  const left = sum(rows, (r) => Math.max(0, r.remaining));
  return {
    limit, spent, pct: limit ? spent / limit : 0, left,
    perDay: pp.daysLeft > 0 ? left / pp.daysLeft : 0,
    over: rows.filter((r) => r.state === 'over'),
    warn: rows.filter((r) => r.state === 'warn' || r.state === 'pace'),
    daysLeft: pp.daysLeft,
  };
}

export function dailyCumulative(txs, period, catMap, upTo) {
  const byDay = new Map();
  for (const t of txs) {
    if (t.date < period.start || t.date > period.end) continue;
    const s = spendValue(t, catMap);
    if (s) byDay.set(t.date, (byDay.get(t.date) || 0) + s);
  }
  let cum = 0;
  return eachDay(period.start, period.end).map((d, i) => {
    if (upTo && d > upTo) return { date: d, i, value: null, cum: null };
    const v = byDay.get(d) || 0;
    cum += v;
    return { date: d, i, value: v, cum };
  });
}

export function dailyTotals(txs, start, end, catMap) {
  const m = new Map();
  for (const t of txs) {
    if (t.date < start || t.date > end) continue;
    const s = spendValue(t, catMap);
    if (s > 0) m.set(t.date, (m.get(t.date) || 0) + s);
  }
  return m;
}

export function breakdown(summary, catMap) {
  const rows = [];
  for (const [k, v] of summary.byCat) {
    if (v <= 0) continue;
    const cat = k === 'none' ? null : catMap.get(k);
    rows.push({
      id: k, cat,
      name: cat ? cat.name : 'Uncategorised',
      color: cat ? cat.color : '#B9BEC5',
      icon: cat ? cat.icon : 'help',
      value: v, count: summary.countByCat.get(k) || 0,
    });
  }
  const total = sum(rows, (r) => r.value) || 1;
  return rows.map((r) => ({ ...r, share: r.value / total })).sort((a, b) => b.value - a.value);
}

export function monthlySeries(txs, catMap, startDay, today, n = 12) {
  const cur = periodFor(today, startDay);
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = shiftPeriod(cur, -i);
    const s = summarize(inRange(txs, p.start, p.end), catMap);
    out.push({ period: p, label: periodLabel(p, { short: true }), spend: s.spend, income: s.income, net: s.net, rate: s.savingsRate, byCat: s.byCat, isCurrent: i === 0 });
  }
  return out;
}

/** Average spend/income across the last n complete periods that have data. */
export function averages(monthly, n = 3) {
  const complete = monthly.filter((m) => !m.isCurrent && (m.spend > 0 || m.income > 0)).slice(-n);
  if (!complete.length) {
    const cur = monthly[monthly.length - 1];
    return { spend: cur ? cur.spend : 0, income: cur ? cur.income : 0, months: 0 };
  }
  return { spend: sum(complete, (m) => m.spend) / complete.length, income: sum(complete, (m) => m.income) / complete.length, months: complete.length };
}

export function merchantStats(txs) {
  const m = new Map();
  for (const t of txs) {
    if (t.type !== 'expense') continue;
    const name = (t.merchant || 'Unknown').trim();
    const key = name.toLowerCase();
    let e = m.get(key);
    if (!e) m.set(key, (e = { merchant: name, count: 0, total: 0, last: t.date, category_id: t.category_id }));
    e.count += 1;
    e.total += Number(t.amount) || 0;
    if (t.date > e.last) e.last = t.date;
  }
  return [...m.values()].map((e) => ({ ...e, avg: e.total / e.count })).sort((a, b) => b.total - a.total);
}

export function netWorth(accounts) {
  const groups = { cash: 0, invest: 0, asset: 0, credit: 0, loan: 0 };
  for (const a of accounts || []) {
    if (a.archived || a.include_in_networth === false) continue;
    const meta = ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.bank;
    groups[meta.group] += Number(a.balance) || 0;
  }
  const assets = groups.cash + groups.invest + groups.asset;
  const liabilities = groups.credit + groups.loan;
  return { assets, liabilities, net: assets - liabilities, groups, liquid: groups.cash };
}

export function allocation(accounts) {
  const m = new Map();
  for (const a of accounts || []) {
    if (a.archived || a.include_in_networth === false || isLiability(a)) continue;
    const v = Number(a.balance) || 0;
    if (v <= 0) continue;
    let label;
    if (a.type === 'investment') label = a.subtype || 'Investments';
    else if (a.type === 'asset') label = a.subtype || 'Other assets';
    else label = 'Cash & bank';
    m.set(label, (m.get(label) || 0) + v);
  }
  const palette = {
    'Cash & bank': '#2E86C1', Stocks: '#0E6B57', 'Mutual funds': '#3F9B68', 'Fixed deposit': '#D99A29', PPF: '#8667D0',
    EPF: '#5B6CDB', NPS: '#18A0A8', Gold: '#C9A23A', 'Gold & jewellery': '#C9A23A', Crypto: '#E2734F', Bonds: '#66758A',
    'Real estate': '#8D6A55', Vehicle: '#9AA1A9',
  };
  const extra = ['#C06BB0', '#E05666', '#6B9E3A', '#3B5BA5'];
  let x = 0;
  const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
  return [...m.entries()]
    .map(([label, value]) => ({ label, value, share: value / total, color: palette[label] || extra[x++ % extra.length] }))
    .sort((a, b) => b.value - a.value);
}

export function creditCards(accounts, today) {
  return (accounts || [])
    .filter((a) => a.type === 'credit_card' && !a.archived)
    .map((a) => {
      const limit = Number(a.credit_limit) || 0;
      const bal = Number(a.balance) || 0;
      const due = a.due_day ? nextMonthlyDate(Number(a.due_day), today) : null;
      return { account: a, limit, balance: bal, util: limit > 0 ? bal / limit : null, due, daysToDue: due ? diffDays(today, due) : null };
    });
}

export function detectRecurring(txs, today, bills = []) {
  const since = addMonths(today, -4);
  const recent = txs.filter((t) => t.type === 'expense' && t.date >= since && t.merchant);
  const groups = groupBy(recent, (t) => t.merchant.trim().toLowerCase());
  const known = new Set((bills || []).map((b) => String(b.name || '').trim().toLowerCase()));
  const out = [];
  for (const [key, list] of groups) {
    const months = new Set(list.map((t) => t.date.slice(0, 7)));
    if (months.size < 3 || list.length > months.size * 1.4) continue;
    const med = median(list.map((t) => Number(t.amount)));
    // Subscriptions & bills repeat with (almost) the same amount around the same day each month.
    const consistent = list.filter((t) => Math.abs(t.amount - med) <= Math.max(med * 0.05, 10));
    if (consistent.length < 3 || new Set(consistent.map((t) => t.date.slice(0, 7))).size < 3) continue;
    const days = consistent.map((t) => Number(t.date.slice(8, 10)));
    if (Math.max(...days) - Math.min(...days) > 6) continue;
    const last = list.reduce((a, t) => (t.date > a.date ? t : a), list[0]);
    const day = Number(last.date.slice(8, 10));
    out.push({
      key, merchant: last.merchant, amount: Math.round(med), day, last: last.date,
      next: nextMonthlyDate(day, addDays(last.date, 20)),
      category_id: last.category_id, account_id: last.account_id, count: list.length,
      known: known.has(key) || [...known].some((k) => k && (k.includes(key) || key.includes(k))),
    });
  }
  return out.sort((a, b) => b.amount - a.amount);
}

export function restrictedStats(txs, cat, today, period) {
  const list = txs.filter((t) => t.category_id === cat.id && t.type === 'expense').sort((a, b) => (a.date < b.date ? 1 : -1));
  const last = list[0] ? list[0].date : null;
  const weekStart = startOfWeek(today);
  const week = list.filter((t) => t.date >= weekStart && t.date <= today);
  const inPeriod = list.filter((t) => t.date >= period.start && t.date <= period.end);
  const monthSpend = sum(inPeriod, (t) => t.amount);
  const late = inPeriod.filter((t) => t.time && (t.time >= '22:00' || t.time < '04:00')).length;
  const weekend = inPeriod.filter((t) => isWeekend(t.date)).length;
  const endShown = minDate(period.end, today);
  const days = endShown >= period.start
    ? eachDay(period.start, endShown).map((d) => ({ date: d, count: inPeriod.filter((t) => t.date === d).length }))
    : [];
  // Longest order-free gap in the last 120 days.
  const recentDates = [...new Set(list.filter((t) => t.date >= addDays(today, -120)).map((t) => t.date))].sort();
  let best = 0;
  for (let i = 1; i < recentDates.length; i++) best = Math.max(best, diffDays(recentDates[i - 1], recentDates[i]) - 1);
  const streak = last ? Math.max(0, diffDays(last, today)) : null;
  best = Math.max(best, streak || 0);
  return {
    last, streak, bestStreak: best,
    weekCount: week.length, weekSpend: sum(week, (t) => t.amount), weekLimit: Number(cat.weekly_limit) || null,
    monthCount: inPeriod.length, monthSpend, avgOrder: inPeriod.length ? monthSpend / inPeriod.length : 0,
    late, weekend, days, cleanDays: days.filter((d) => d.count === 0).length,
  };
}

export function goalInfo(goal, today) {
  const target = Number(goal.target_amount) || 0;
  const saved = Number(goal.saved_amount) || 0;
  const pct = target > 0 ? saved / target : 0;
  const remaining = Math.max(0, target - saved);
  let monthsLeft = null;
  let perMonth = null;
  let status = 'no_date';
  if (pct >= 1) status = 'done';
  else if (goal.target_date) {
    const days = diffDays(today, goal.target_date);
    monthsLeft = Math.max(0, days / 30.44);
    if (days < 0) status = 'overdue';
    else {
      perMonth = remaining / Math.max(1, monthsLeft);
      status = 'active';
    }
  }
  return { target, saved, pct, remaining, monthsLeft, perMonth, status };
}

export function upcomingBills(bills, today, horizon = 14) {
  return (bills || [])
    .filter((b) => b.active !== false && b.next_due)
    .map((b) => ({ bill: b, days: diffDays(today, b.next_due) }))
    .filter((x) => x.days <= horizon)
    .sort((a, b) => a.days - b.days);
}

export function healthScore({ avg, budgets, nw, cards }) {
  const rate = avg.income > 0 ? (avg.income - avg.spend) / avg.income : null;
  const sr = rate == null ? 0.4 : clamp(rate / 0.3, 0, 1);
  const stateScore = { ok: 1, pace: 0.6, warn: 0.5, over: 0 };
  const adh = budgets.length ? sum(budgets, (b) => stateScore[b.state]) / budgets.length : 0.6;
  const months = avg.spend > 0 ? nw.liquid / avg.spend : nw.liquid > 0 ? 6 : 0;
  const ef = clamp(months / 6, 0, 1);
  const limits = sum(cards.filter((c) => c.limit > 0), (c) => c.limit);
  const util = limits > 0 ? sum(cards.filter((c) => c.limit > 0), (c) => c.balance) / limits : 0;
  const cu = util <= 0.1 ? 1 : util >= 0.75 ? 0 : 1 - (util - 0.1) / 0.65;
  const dr = nw.assets > 0 ? nw.liabilities / nw.assets : nw.liabilities > 0 ? 1 : 0;
  const dd = dr <= 0.1 ? 1 : dr >= 0.6 ? 0 : 1 - (dr - 0.1) / 0.5;
  const factors = [
    { key: 'savings', label: 'Savings rate', score: sr * 30, max: 30, value: rate, hint: 'Save 30%+ of income for full marks' },
    { key: 'budgets', label: 'Budget discipline', score: adh * 25, max: 25, value: adh, hint: 'Stay within your category limits' },
    { key: 'emergency', label: 'Emergency fund', score: ef * 20, max: 20, value: months, hint: '6 months of expenses in cash & bank' },
    { key: 'credit', label: 'Credit utilisation', score: cu * 15, max: 15, value: util, hint: 'Keep card balances under 30% of limits' },
    { key: 'debt', label: 'Debt load', score: dd * 10, max: 10, value: dr, hint: 'Liabilities under 10% of assets' },
  ];
  const score = Math.round(sum(factors, (f) => f.score));
  const grade = score >= 80 ? 'Excellent' : score >= 65 ? 'Good' : score >= 45 ? 'Fair' : 'Needs attention';
  return { score, grade, factors, rate, months, util, dr };
}

/** One-stop derived model used by every page. */
export function derive(state, today, periodOffset = 0) {
  const startDay = (state.profile && state.profile.month_start_day) || 1;
  const catMap = byId(state.categories);
  const accMap = byId(state.accounts);
  const txs = state.transactions || [];
  const curPeriod = periodFor(today, startDay);
  const period = periodOffset ? shiftPeriod(curPeriod, periodOffset) : curPeriod;
  const prevPeriod = shiftPeriod(period, -1);
  const progress = periodProgress(period, today);
  const txPeriod = inRange(txs, period.start, period.end);
  const txPrev = inRange(txs, prevPeriod.start, prevPeriod.end);
  const sumCur = summarize(txPeriod, catMap);
  const sumPrev = summarize(txPrev, catMap);
  // Same-day-of-period comparison for a fair "vs last month" delta.
  const prevSameDay = progress.isCurrent ? addDays(prevPeriod.start, progress.elapsed - 1) : prevPeriod.end;
  const sumPrevToDate = summarize(inRange(txs, prevPeriod.start, prevSameDay), catMap);
  const budgets = budgetRows(state.categories, sumCur, period, today);
  const monthly = monthlySeries(txs, catMap, startDay, today, 12);
  const avg = averages(monthly, 3);
  const nw = netWorth(state.accounts);
  const cards = creditCards(state.accounts, today);
  const cardBillChecks = suspectCardBills(txs, state.categories, state.accounts, { today });
  const checkIds = new Set(cardBillChecks.map((c) => c.tx.id));
  const restricted = state.categories
    .filter((c) => c.is_restricted && !c.archived && c.type === 'expense')
    .map((c) => ({ cat: c, stats: restrictedStats(txs, c, today, period) }));
  return {
    today, startDay, catMap, accMap, curPeriod, period, prevPeriod, progress,
    txPeriod, txPrev, sum: sumCur, sumPrev, sumPrevToDate,
    budgets, totals: budgetTotals(budgets, period, today),
    daily: dailyCumulative(txs, period, catMap, progress.isCurrent ? today : null),
    dailyPrev: dailyCumulative(txs, prevPeriod, catMap, null),
    breakdown: breakdown(sumCur, catMap),
    merchants: merchantStats(txPeriod),
    monthly, avg, nw, cards, restricted,
    allocation: allocation(state.accounts),
    recurring: detectRecurring(txs, today, state.bills),
    upcoming: upcomingBills(state.bills, today, 14),
    health: healthScore({ avg, budgets, nw, cards }),
    uncategorized: txs.filter((t) => !t.category_id && t.type !== 'transfer').length,
    unlinkedAccounts: txs.filter((t) => !t.account_id && !t.to_account_id && t.affects_balance !== false).length,
    // Spending that looks like a credit card bill (e.g. a card bill paid in the Amazon Pay app).
    cardBillChecks,
    // Transactions the Quick review queue will show (each counted once).
    reviewCount: txs.filter((t) => (!t.category_id && t.type !== 'transfer') || (!t.account_id && !t.to_account_id && t.affects_balance !== false) || checkIds.has(t.id)).length,
  };
}
