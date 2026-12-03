// Reports maths: month in review, the year at a glance, unusual spends and spending habits.
// Pure: state / period / today in, plain objects out. Spending and income use the same rules as
// the rest of Artha (summarize → spendValue/incomeValue), so transfers, investments and refunds
// are treated identically everywhere.
import { summarize, inRange, merchantStats, monthlySeries, periodProgress } from './analytics.js';
import { shiftPeriod, periodLabel, addDays, diffDays, weekday, eachDay } from '../lib/dates.js';
import { byId, median, sum } from '../lib/util.js';
import { money, pct } from '../lib/format.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const change = (a, b) => (b > 0 ? a / b - 1 : null);
const keyOf = (s) => String(s || '').trim().toLowerCase();

// ---------------------------------------------------------------- unusual spends

/**
 * Expenses that stand out against their own history (prior payments only, within lookbackDays):
 *  - merchant: ≥ minSamples earlier payments there and amount > max(3 × median, median + 4 × MAD)
 *  - category: the merchant has too little history, but the category does and the same rule fires
 *  - new: a first-ever payment to a merchant that is large (≥ newMerchantMin and ≥ 4 × your
 *    median expense)
 * Only amounts ≥ minAmount are considered. Returns [{ tx, kind, typical, ratio, reason }] by amount.
 */
export function unusualSpends(txs, { from = null, to = null, catMap = new Map(), minAmount = 1000, newMerchantMin = 5000, minSamples = 3, lookbackDays = 365 } = {}) {
  const expenses = (txs || []).filter((t) => t && t.type === 'expense' && num(t.amount) > 0 && t.date)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const byMerchant = new Map();
  const byCat = new Map();
  for (const t of expenses) {
    const mk = keyOf(t.merchant);
    if (mk) {
      if (!byMerchant.has(mk)) byMerchant.set(mk, []);
      byMerchant.get(mk).push(t);
    }
    if (t.category_id) {
      if (!byCat.has(t.category_id)) byCat.set(t.category_id, []);
      byCat.get(t.category_id).push(t);
    }
  }
  const baseline = expenses.filter((t) => !from || t.date < from).map((t) => num(t.amount));
  const overallMedian = baseline.length >= 10 ? median(baseline) : 0;
  const prior = (list, t) => (list || []).filter((x) => x.date < t.date && x.date >= addDays(t.date, -lookbackDays)).map((x) => num(x.amount));
  const stats = (vals) => {
    const med = median(vals);
    const mad = median(vals.map((v) => Math.abs(v - med)));
    return { med, threshold: Math.max(3 * med, med + 4 * mad) };
  };
  const times = (r) => (r >= 10 ? Math.round(r) : Math.round(r * 10) / 10);
  const out = [];
  for (const t of expenses) {
    if ((from && t.date < from) || (to && t.date > to)) continue;
    const a = num(t.amount);
    if (a < minAmount) continue;
    const name = t.merchant || 'Unknown merchant';
    const mk = keyOf(t.merchant);
    const mPrior = mk ? prior(byMerchant.get(mk), t) : [];
    if (mPrior.length >= minSamples) {
      const s = stats(mPrior);
      if (s.med > 0 && a > s.threshold) out.push({ tx: t, kind: 'merchant', typical: r2(s.med), ratio: a / s.med, reason: `${times(a / s.med)}× your usual ${money(s.med)} at ${name}` });
      continue;
    }
    const cat = t.category_id ? catMap.get(t.category_id) : null;
    const cPrior = t.category_id ? prior(byCat.get(t.category_id), t) : [];
    const firstTime = mk ? !(byMerchant.get(mk) || []).some((x) => x.date < t.date) : false;
    if (cPrior.length >= minSamples) {
      const s = stats(cPrior);
      // Categories mix very different payments (rides and fuel), so it must also be a new high.
      if (s.med > 0 && a > s.threshold && a > Math.max(...cPrior)) {
        const what = `${times(a / s.med)}× your typical ${cat ? cat.name : 'category'} payment (${money(s.med)})`;
        out.push({ tx: t, kind: firstTime ? 'new' : 'category', typical: r2(s.med), ratio: a / s.med, reason: firstTime ? `First payment to ${name} — ${what}` : what });
        continue;
      }
    }
    if (firstTime && a >= Math.max(newMerchantMin, 4 * overallMedian)) {
      out.push({ tx: t, kind: 'new', typical: overallMedian ? r2(overallMedian) : null, ratio: overallMedian ? a / overallMedian : null, reason: `First payment to ${name}${cat ? ` (${cat.name})` : ''}` });
    }
  }
  return out.sort((x, y) => num(y.tx.amount) - num(x.tx.amount));
}

// ---------------------------------------------------------------- month in review

/**
 * Everything the "Month in review" shows for one budget period. With `today` inside the period
 * the report is partial: spending is compared with the previous period up to the same day and
 * with the average pace; income/savings deltas are left out until the period ends.
 */
export function monthReport(state, period, today = null) {
  const catMap = byId(state.categories);
  const txs = state.transactions || [];
  const inP = inRange(txs, period.start, period.end);
  const cur = summarize(inP, catMap);
  const pp = today ? periodProgress(period, today) : { isCurrent: false, elapsed: period.days, frac: 1 };
  const partial = pp.isCurrent;
  const frac = partial ? Math.max(pp.frac, 1 / period.days) : 1;
  const prevP = shiftPeriod(period, -1);
  const prevS = summarize(inRange(txs, prevP.start, prevP.end), catMap);
  const prevTD = partial ? summarize(inRange(txs, prevP.start, addDays(prevP.start, pp.elapsed - 1)), catMap) : null;

  // The three periods before this one that have any data (looking back at most six).
  const hist = [];
  for (let i = 1; i <= 6 && hist.length < 3; i++) {
    const p = shiftPeriod(period, -i);
    const s = summarize(inRange(txs, p.start, p.end), catMap);
    if (s.spend > 0 || s.income > 0) hist.push(s);
  }
  const avgByCat = new Map();
  const seen = new Map();
  for (const s of hist) {
    for (const [k, v] of s.byCat) {
      avgByCat.set(k, (avgByCat.get(k) || 0) + v / hist.length);
      if (v > 0) seen.set(k, (seen.get(k) || 0) + 1);
    }
  }
  const avgIncome = mean(hist.map((s) => s.income));
  const avgSpend = mean(hist.map((s) => s.spend));
  const avg = { months: hist.length, income: r2(avgIncome), spend: r2(avgSpend), saved: r2(avgIncome - avgSpend), rate: avgIncome > 0 ? (avgIncome - avgSpend) / avgIncome : null };

  const saved = cur.income - cur.spend;
  const rate = cur.income > 0 ? saved / cur.income : null;
  const deltas = {
    spendVsPrev: change(cur.spend, partial ? prevTD.spend : prevS.spend),
    incomeVsPrev: partial ? null : change(cur.income, prevS.income),
    savedVsPrev: partial ? null : r2(saved - prevS.net),
    spendVsAvg: avg.months ? change(cur.spend, avgSpend * frac) : null,
    incomeVsAvg: partial || !avg.months ? null : change(cur.income, avgIncome),
    savedVsAvg: partial || !avg.months ? null : r2(saved - avg.saved),
    rateVsAvg: partial || rate == null || avg.rate == null ? null : rate - avg.rate,
  };

  const categories = [];
  for (const k of new Set([...cur.byCat.keys(), ...avgByCat.keys()])) {
    const cat = k === 'none' ? null : catMap.get(k) || null;
    const value = Math.max(0, cur.byCat.get(k) || 0);
    const avgV = Math.max(0, avgByCat.get(k) || 0);
    if (value < 0.5 && avgV < 0.5) continue;
    const expected = avgV * frac;
    categories.push({
      id: k, cat, name: cat ? cat.name : 'Uncategorised', color: cat ? cat.color : '#B9BEC5', icon: cat ? cat.icon : 'help',
      value: r2(value), avg: r2(avgV), prev: r2(Math.max(0, prevS.byCat.get(k) || 0)),
      change: avg.months ? r2(value - expected) : null,
      changePct: avg.months && expected > 0 ? value / expected - 1 : null,
      share: cur.spend > 0 ? value / cur.spend : 0,
      count: cur.countByCat.get(k) || 0,
    });
  }
  categories.sort((a, b) => b.value - a.value || b.avg - a.avg);

  const rows = (state.categories || [])
    .filter((c) => c && c.type === 'expense' && !c.archived && num(c.monthly_limit) > 0)
    .map((c) => {
      const limit = num(c.monthly_limit);
      const spent = Math.max(0, cur.byCat.get(c.id) || 0);
      const projected = partial && pp.elapsed > 0 ? (spent / pp.elapsed) * period.days : spent;
      const status = spent > limit ? 'over' : partial && projected > limit * 1.05 ? 'pace' : 'within';
      return { id: c.id, cat: c, name: c.name, limit, spent: r2(spent), pct: spent / limit, left: r2(limit - spent), status };
    })
    .sort((a, b) => b.pct - a.pct);
  const budgets = { rows, within: rows.filter((r) => r.status !== 'over'), over: rows.filter((r) => r.status === 'over') };

  const largest = inP.filter((t) => t.type === 'expense').sort((a, b) => num(b.amount) - num(a.amount)).slice(0, 6);
  const unusual = unusualSpends(txs, { from: period.start, to: period.end, catMap });

  const wins = [];
  const watch = [];
  if (!partial && rate != null) {
    if (rate >= 0.2) wins.push(`You saved ${pct(rate)} of your income — above the 20% rule of thumb.`);
    else if (rate < 0) watch.push(`You spent ${money(-saved)} more than you earned.`);
    else if (rate < 0.1) watch.push(`Only ${pct(rate)} of your income was saved — 20% is a healthy target.`);
  }
  if (deltas.spendVsAvg != null) {
    const basis = `your ${avg.months === 1 ? 'previous period' : `${avg.months}-period average`}${partial ? ' pace' : ''}`;
    if (deltas.spendVsAvg <= -0.05) wins.push(`Spending was ${pct(-deltas.spendVsAvg)} below ${basis}.`);
    else if (deltas.spendVsAvg >= 0.1) watch.push(`Spending was ${pct(deltas.spendVsAvg)} above ${basis}.`);
  }
  const movers = categories.filter((c) => c.change != null && c.cat);
  const up = [...movers].sort((a, b) => b.change - a.change)[0];
  // A "win" only counts for categories you spend on every period (not last quarter's one-off trip).
  const down = movers.filter((c) => (seen.get(c.id) || 0) >= Math.max(2, hist.length)).sort((a, b) => a.change - b.change)[0];
  if (up && up.change >= 1000 && (up.changePct == null || up.changePct >= 0.25)) watch.push(`${up.name} was ${money(up.change)} above usual${up.changePct != null ? ` (+${pct(up.changePct)})` : ''}.`);
  if (down && down.change <= -1000 && down.changePct != null && down.changePct <= -0.2) {
    wins.push(down.value < 1 ? `Nothing spent on ${down.name}${partial ? ' so far' : ''} — usually ${money(down.avg)}.` : `${down.name} was ${money(-down.change)} below usual (−${pct(-down.changePct)}).`);
  }
  for (const c of categories) c.regular = (seen.get(c.id) || 0) >= Math.max(2, hist.length);
  if (rows.length && cur.spend > 0) {
    const pace = budgets.within.filter((b) => b.status === 'pace');
    if (budgets.over.length) watch.push(`Over budget on ${budgets.over.slice(0, 3).map((b) => `${b.name} (${money(b.spent)} of ${money(b.limit)})`).join(', ')}${budgets.over.length > 3 ? ` and ${budgets.over.length - 3} more` : ''}.`);
    if (pace.length) watch.push(`On pace to go over: ${pace.slice(0, 3).map((b) => b.name).join(', ')}.`);
    if (!budgets.over.length && !pace.length) {
      wins.push(partial ? `On track with ${rows.length === 1 ? 'your budget' : `all ${rows.length} budgets`} so far.` : rows.length === 1 ? 'Stayed within your budget.' : `Stayed within all ${rows.length} budgets.`);
    }
  }
  if (unusual.length) {
    const where = `${money(unusual[0].tx.amount)} at ${unusual[0].tx.merchant || 'an unknown merchant'}`;
    watch.push(unusual.length === 1 ? `One unusual payment: ${where}.` : `${unusual.length} unusual payments — the biggest was ${where}.`);
  }
  if (deltas.incomeVsAvg != null && deltas.incomeVsAvg <= -0.15) watch.push(`Income was ${pct(-deltas.incomeVsAvg)} lower than usual.`);
  if (deltas.incomeVsAvg != null && deltas.incomeVsAvg >= 0.1) wins.push(`Income was ${pct(deltas.incomeVsAvg)} higher than usual.`);

  return {
    period, label: periodLabel(period), partial, elapsed: pp.elapsed, frac,
    income: r2(cur.income), spend: r2(cur.spend), saved: r2(saved), rate, count: cur.count,
    prev: { period: prevP, label: periodLabel(prevP), income: r2(prevS.income), spend: r2(prevS.spend), saved: r2(prevS.net), rate: prevS.savingsRate },
    prevToDate: prevTD ? { income: r2(prevTD.income), spend: r2(prevTD.spend), saved: r2(prevTD.net) } : null,
    avg, deltas, categories, budgets,
    merchants: merchantStats(inP).slice(0, 8),
    largest, unusual, wins, watch,
  };
}

// ---------------------------------------------------------------- year at a glance

/** n periods ending with the current one: totals, best/worst, and a category × period matrix. */
export function yearOverview(state, today, n = 12, { topCategories = 8 } = {}) {
  const catMap = byId(state.categories);
  const startDay = (state.profile && state.profile.month_start_day) || 1;
  const monthly = monthlySeries(state.transactions || [], catMap, startDay, today, n);
  const rows = monthly.map((m) => ({
    period: m.period, label: m.label, longLabel: periodLabel(m.period),
    income: r2(m.income), spend: r2(m.spend), saved: r2(m.net), rate: m.rate, isCurrent: m.isCurrent,
    hasData: m.spend !== 0 || m.income !== 0,
  }));
  const withData = rows.filter((r) => r.hasData);
  const complete = withData.filter((r) => !r.isCurrent);
  const pick = (list, better) => list.reduce((a, r) => (a == null || better(r, a) ? r : a), null);
  const totals = { income: r2(sum(withData, (r) => r.income)), spend: r2(sum(withData, (r) => r.spend)) };
  totals.saved = r2(totals.income - totals.spend);
  totals.rate = totals.income > 0 ? totals.saved / totals.income : null;
  const average = complete.length
    ? { income: r2(mean(complete.map((r) => r.income))), spend: r2(mean(complete.map((r) => r.spend))), saved: r2(mean(complete.map((r) => r.saved))), months: complete.length }
    : { income: 0, spend: 0, saved: 0, months: 0 };
  const catTotals = new Map();
  for (const m of monthly) for (const [k, v] of m.byCat) if (v > 0) catTotals.set(k, (catTotals.get(k) || 0) + v);
  const top = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, topCategories);
  const cats = top.map(([k, total]) => {
    const cat = k === 'none' ? null : catMap.get(k) || null;
    return { id: k, cat, name: cat ? cat.name : 'Uncategorised', color: cat ? cat.color : '#B9BEC5', icon: cat ? cat.icon : 'help', total: r2(total), avg: r2(total / Math.max(1, withData.length)) };
  });
  const values = cats.map((c) => monthly.map((m) => r2(Math.max(0, m.byCat.get(c.id) || 0))));
  return {
    rows, totals, average,
    best: pick(complete, (r, a) => r.saved > a.saved),
    worst: pick(complete, (r, a) => r.saved < a.saved),
    peakSpend: pick(complete, (r, a) => r.spend > a.spend),
    lowSpend: pick(complete.filter((r) => r.spend > 0), (r, a) => r.spend < a.spend),
    matrix: { cats, labels: rows.map((r) => r.label), values, max: Math.max(0, ...values.flat()) },
  };
}

// ---------------------------------------------------------------- spending habits

const WEEK = [['Mon', 1], ['Tue', 2], ['Wed', 3], ['Thu', 4], ['Fri', 5], ['Sat', 6], ['Sun', 0]];
const TIMES = [
  { key: 'morning', label: 'Morning', range: '5 am – 12 pm', test: (h) => h >= 5 && h < 12 },
  { key: 'afternoon', label: 'Afternoon', range: '12 – 5 pm', test: (h) => h >= 12 && h < 17 },
  { key: 'evening', label: 'Evening', range: '5 – 10 pm', test: (h) => h >= 17 && h < 22 },
  { key: 'late', label: 'Late night', range: '10 pm – 5 am', test: (h) => h >= 22 || h < 5 },
];

/**
 * When you spend: expenses by weekday (total, count, average per calendar day) and — when
 * transactions carry a time — by time of day. opts: { from, to, exclude(tx) → true to skip }.
 */
export function spendingHabits(txs, { from = null, to = null, exclude = null } = {}) {
  const list = (txs || []).filter((t) => t && t.type === 'expense' && num(t.amount) > 0 && t.date && (!from || t.date >= from) && (!to || t.date <= to) && !(exclude && exclude(t)));
  const dates = list.map((t) => t.date).sort();
  const start = from || dates[0] || null;
  const end = to || dates[dates.length - 1] || null;
  const dayCount = [0, 0, 0, 0, 0, 0, 0];
  if (start && end && start <= end) for (const d of eachDay(start, end)) dayCount[weekday(d)] += 1;
  const total = sum(list, (t) => t.amount);
  const byW = [0, 0, 0, 0, 0, 0, 0];
  const cntW = [0, 0, 0, 0, 0, 0, 0];
  for (const t of list) {
    const w = weekday(t.date);
    byW[w] += num(t.amount);
    cntW[w] += 1;
  }
  const weekdays = WEEK.map(([label, w]) => ({
    label, weekday: w, total: r2(byW[w]), count: cntW[w], days: dayCount[w],
    perDay: dayCount[w] ? r2(byW[w] / dayCount[w]) : 0, share: total > 0 ? byW[w] / total : 0,
  }));
  const timed = list.filter((t) => /^\d{1,2}:\d{2}/.test(String(t.time || '')));
  const coverage = list.length ? timed.length / list.length : 0;
  let times = null;
  if (timed.length >= 5 && coverage >= 0.3) {
    const tTotal = sum(timed, (t) => t.amount);
    times = TIMES.map((b) => {
      const inB = timed.filter((t) => b.test(Number(String(t.time).split(':')[0])));
      const tot = sum(inB, (t) => t.amount);
      return { key: b.key, label: b.label, range: b.range, total: r2(tot), count: inB.length, share: tTotal > 0 ? tot / tTotal : 0, countShare: timed.length ? inB.length / timed.length : 0 };
    });
  }
  const active = weekdays.filter((w) => w.days > 0);
  const peakDay = active.length ? active.reduce((a, w) => (w.perDay > a.perDay ? w : a)) : null;
  const quietDay = active.length ? active.reduce((a, w) => (w.perDay < a.perDay ? w : a)) : null;
  const wkEnd = weekdays.filter((w) => w.weekday === 0 || w.weekday === 6);
  const wkDay = weekdays.filter((w) => w.weekday !== 0 && w.weekday !== 6);
  const perDayOf = (ws) => {
    const d = sum(ws, (w) => w.days);
    return d ? sum(ws, (w) => w.total) / d : 0;
  };
  const weekendPerDay = perDayOf(wkEnd);
  const weekdayPerDay = perDayOf(wkDay);
  return {
    from: start, to: end, days: start && end && start <= end ? diffDays(start, end) + 1 : 0,
    total: r2(total), count: list.length, avgTicket: list.length ? r2(total / list.length) : 0,
    weekdays, times, timeCoverage: coverage, peakDay, quietDay,
    weekendShare: total > 0 ? sum(wkEnd, (w) => w.total) / total : 0,
    weekendPerDay: r2(weekendPerDay), weekdayPerDay: r2(weekdayPerDay),
    weekendRatio: weekdayPerDay > 0 ? weekendPerDay / weekdayPerDay : null,
    peakTime: times ? times.reduce((a, b) => (b.total > a.total ? b : a)) : null,
  };
}

// ---------------------------------------------------------------- CSV export

const esc = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const n2 = (v) => (v == null || !Number.isFinite(Number(v)) ? '' : String(r2(v)));
const p1 = (v) => (v == null || !Number.isFinite(Number(v)) ? '' : `${(Number(v) * 100).toFixed(1)}%`);

/** Spreadsheet-friendly CSV of a monthReport (plain numbers, no currency symbols). */
export function monthReportCsv(report) {
  const r = report;
  const rows = [
    ['Artha month report', r.label + (r.partial ? ' (so far)' : '')],
    ['Period', r.period.start, r.period.end],
    [],
    ['Summary', 'This period', 'Previous period', `Average (${r.avg.months} periods)`],
    ['Income', n2(r.income), n2(r.prev.income), r.avg.months ? n2(r.avg.income) : ''],
    ['Spending', n2(r.spend), n2(r.prev.spend), r.avg.months ? n2(r.avg.spend) : ''],
    ['Saved', n2(r.saved), n2(r.prev.saved), r.avg.months ? n2(r.avg.saved) : ''],
    ['Savings rate', p1(r.rate), p1(r.prev.rate), p1(r.avg.rate)],
    [],
    ['Category', 'This period', 'Average', 'Change vs average', 'Share of spending', 'Payments'],
    ...r.categories.map((c) => [c.name, n2(c.value), n2(c.avg), n2(c.change), p1(c.share), c.count]),
  ];
  if (r.budgets.rows.length) {
    rows.push([], ['Budget', 'Limit', 'Spent', 'Status']);
    for (const b of r.budgets.rows) rows.push([b.name, n2(b.limit), n2(b.spent), b.status === 'over' ? 'Over' : b.status === 'pace' ? 'On pace to go over' : 'Within']);
  }
  if (r.merchants.length) {
    rows.push([], ['Merchant', 'Payments', 'Total']);
    for (const m of r.merchants) rows.push([m.merchant, m.count, n2(m.total)]);
  }
  if (r.largest.length) {
    rows.push([], ['Largest payments', 'Date', 'Amount']);
    for (const t of r.largest) rows.push([t.merchant || 'Unknown', t.date, n2(t.amount)]);
  }
  if (r.unusual.length) {
    rows.push([], ['Unusual payments', 'Date', 'Amount', 'Why']);
    for (const u of r.unusual) rows.push([u.tx.merchant || 'Unknown', u.tx.date, n2(u.tx.amount), u.reason]);
  }
  if (r.wins.length || r.watch.length) {
    rows.push([]);
    for (const w of r.wins) rows.push(['Win', w]);
    for (const w of r.watch) rows.push(['Watch-out', w]);
  }
  return rows.map((row) => row.map(esc).join(',')).join('\n');
}
