// What the AI assistant knows about you in Artha: a compact summary built from the store (never raw SMS).
import { getState, getDerived, tradingSource, getPortfolio, getQuotes } from './store.js';
import { loadTradingSummary } from './trading.js';
import { dealsAssistantContext } from './deals.js';
import { goalInfo } from '../core/analytics.js';
import { portfolioSummary } from '../core/holdings.js';
import { forecastCashflow, debtsFromAccounts, compareDebtStrategies, freedomInputs, freedomPlan } from '../core/planner.js';
import { loadPlanPrefs, forecastPrefs, freedomPrefs } from './plan-prefs.js';
import { money } from '../lib/format.js';
import { fmtDayMonth } from '../lib/dates.js';

const r0 = (n) => Math.round(Number(n) || 0);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
let trading = null;
let tradingAt = 0;

/** Refresh the trading summary (best effort) — called when the assistant opens. */
export async function refreshTradingForAssistant() {
  if (Date.now() - tradingAt < 60000) return;
  tradingAt = Date.now();
  try { trading = await loadTradingSummary(tradingSource()); } catch { trading = null; }
}

/** Supabase access token for /api/chat (null in demo mode → offline assistant). */
export async function arthaToken() {
  const { sb } = tradingSource();
  if (!sb) return null;
  try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}

export function arthaContext() {
  const s = getState();
  const D = getDerived();
  const catName = (id) => { const c = D.catMap.get(id); return c ? c.name : 'Uncategorised'; };
  const byBudget = new Map(D.budgets.map((b) => [b.cat.id, b]));
  const byRestricted = new Map(D.restricted.map((r) => [r.cat.id, r]));
  const categories = [...D.sum.byCat.entries()]
    .filter(([, amt]) => amt > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([id, amt]) => {
      const b = byBudget.get(id);
      const rs = byRestricted.get(id);
      return {
        name: catName(id), spent: r0(amt), budget: b ? r0(b.limit) : null, pct: b ? r2(b.pct) : null, state: b ? b.state : null,
        cutBack: !!(rs || (D.catMap.get(id) || {}).is_restricted), weeklyLimit: rs ? rs.stats.weekLimit : null, weeklyCount: rs ? rs.stats.weekCount : null,
        orders: rs ? rs.stats.monthCount : undefined,
      };
    });
  // Budgets with no spend yet still matter ("you have ₹X left for Shopping").
  for (const b of D.budgets) if (!categories.some((c) => c.name === b.cat.name)) categories.push({ name: b.cat.name, spent: r0(b.spent), budget: r0(b.limit), pct: r2(b.pct), state: b.state, cutBack: !!b.cat.is_restricted });
  const snaps = [...(s.snapshots || [])].sort((a, b) => (a.date < b.date ? -1 : 1));
  const monthAgo = snaps.filter((x) => x.date <= shiftDays(D.today, -30)).pop();
  const income = D.sum.income;
  const spend = D.sum.spend;
  const txs = (s.transactions || []).slice(0, 15).map((t) => ({ date: t.date, merchant: t.merchant || t.note || '—', amount: r0(t.amount), category: t.category_id ? catName(t.category_id) : 'Uncategorised', type: t.type }));
  const goals = (s.goals || []).filter((g) => !g.archived).map((g) => {
    const i = goalInfo(g, D.today);
    return { name: g.name, target: r0(i.target), saved: r0(i.saved), pct: r2(i.pct), monthlyNeeded: i.perMonth ? r0(i.perMonth) : null, due: g.target_date || null, status: i.status };
  });
  return {
    app: 'artha',
    today: D.today,
    currency: (s.profile && s.profile.currency) || 'INR',
    user: { name: (s.profile && s.profile.name) || null },
    month: {
      label: monthLabel(D.period.start), start: D.period.start, end: D.period.end,
      income: r0(income), spend: r0(spend), savings: r0(income - spend), savingsRate: D.sum.savingsRate == null ? null : r2(D.sum.savingsRate),
      daysLeft: D.progress.daysLeft, safeToSpendPerDay: r0(D.totals.perDay), budgetTotal: r0(D.totals.limit), budgetSpent: r0(D.totals.spent),
      avgMonthlySpend: r0(D.avg.spend), avgMonthlyIncome: r0(D.avg.income), lastMonthSpendToDate: r0(D.sumPrevToDate.spend),
    },
    categories,
    overBudget: D.totals.over.map((b) => b.cat.name),
    atRisk: D.totals.warn.map((b) => b.cat.name),
    netWorth: { net: r0(D.nw.net), assets: r0(D.nw.assets), liabilities: r0(D.nw.liabilities), liquid: r0(D.nw.liquid), change30d: monthAgo ? r0(D.nw.net - Number(monthAgo.net_worth)) : null },
    accounts: (s.accounts || []).filter((a) => !a.archived).slice(0, 20).map((a) => ({ name: a.name, type: a.type, balance: r0(a.balance) })),
    cards: D.cards.map((c) => ({ name: c.account.name, outstanding: r0(c.balance), utilisation: c.util == null ? null : r2(c.util), due: c.due || null })),
    goals,
    bills: D.upcoming.map((u) => ({ name: u.bill.name, amount: r0(u.bill.amount), due: u.bill.next_due, inDays: u.days })),
    recent: txs,
    topMerchants: D.merchants.slice(0, 8).map((m) => ({ merchant: m.merchant, amount: r0(m.total), count: m.count })),
    insights: (D.insights || []).slice(0, 8).map((i) => ({ title: i.title, body: i.body, tone: i.tone })),
    healthScore: D.health ? D.health.score : null,
    ...planContext(s, D),
    stocks: stocksContext(),
    deals: dealsAssistantContext(),
    trading: trading && trading.connected ? { equity: trading.equity, mode: trading.mode, todayPnl: trading.today, mtdPnl: trading.mtd, winRate: trading.winRate, open: trading.open, fx: trading.fx } : null,
  };
}

/** Stock holdings from the Stocks page (every connected broker), valued with the latest prices. Never throws. */
function stocksContext() {
  try {
    const pf = getPortfolio();
    if (!Object.keys(pf.brokers).length) return null;
    const q = getQuotes();
    const p = portfolioSummary(pf.brokers, q.quotes, q.resolved);
    if (!p.count) return null;
    const r4 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10000) / 10000); // fractions: 0.0123 = 1.23%
    return {
      value: r0(p.value), invested: r0(p.invested), pnl: r0(p.pnl), pnlPct: r4(p.pnlPct), today: r0(p.day), todayPct: r4(p.dayPct),
      livePrices: p.rows.some((r) => r.live), holdings: p.count,
      brokers: p.byBroker.map((b) => ({ name: b.meta.name || b.broker.name, value: r0(b.value), holdings: b.count, syncedAt: b.meta.synced_at || null })),
      top: p.combined.slice(0, 8).map((h) => ({ name: h.name, symbol: h.symbol || null, qty: h.qty, value: r0(h.value), pnlPct: r4(h.pnlPct), todayPct: r4(h.dayPct), weight: r4(h.weight) })),
    };
  } catch { return null; }
}

/** Planner summaries — cash-flow forecast, debt payoff, financial freedom. Best effort; never throws. */
function planContext(s, D) {
  const out = { forecast: null, debt: null, freedom: null };
  let prefs = {};
  try { prefs = loadPlanPrefs(); } catch { /* storage blocked */ }
  try {
    const f = forecastCashflow(s, D.today, forecastPrefs(prefs));
    if (f.hasData && f.assumptions.accounts.length) {
      out.forecast = {
        days: f.days, buffer: r0(f.buffer), startBalance: r0(f.startBalance),
        lowest: { date: f.lowest.date, balance: r0(f.lowest.balance) },
        firstBelowBuffer: f.firstBelow,
        periodEnd: f.monthEnd ? { date: f.monthEnd.date, balance: r0(f.monthEnd.balance) } : null,
        nextPayday: f.nextPayday ? { date: f.nextPayday.date, amount: r0(f.nextPayday.amount) } : null,
        safePerDay: r0(f.safePerDay), safeDays: f.safeDays, safeUntil: f.safeUntil, typicalDailySpend: r0(f.assumptions.burnPerDay),
        upcoming: f.events.slice(0, 6).map((e) => ({ date: e.date, name: e.label, amount: r0(e.amount) })),
      };
    }
  } catch { /* best effort */ }
  try {
    const debts = debtsFromAccounts(s.accounts, prefs.debts || {}, { bills: s.bills, transactions: s.transactions, today: D.today }).filter((d) => d.include);
    if (!debts.length) out.debt = { total: 0, debts: [] };
    else {
      const c = compareDebtStrategies(debts, { extra: Number(prefs.extra) || 0, start: D.today });
      const brief = (p) => ({ months: p.months, debtFreeDate: p.debtFreeDate, interest: p.neverPaysOff ? null : r0(p.totalInterest), neverPaysOff: p.neverPaysOff });
      const names = new Map(debts.map((d) => [d.id, d.name]));
      out.debt = {
        total: r0(c.total), monthlyPayment: r0(c.avalanche.monthlyPayment), extra: r0(c.avalanche.extra), interestPerMonth: r0(c.avalanche.interestPerMonth),
        debts: debts.map((d) => ({ name: d.name, kind: d.kind, balance: r0(d.balance), apr: r2(d.apr), minPayment: r0(d.minPayment) })),
        avalanche: brief(c.avalanche), snowball: brief(c.snowball), minimumOnly: brief(c.minimum),
        interestSavedVsMinimum: c.interestSaved == null ? null : r0(c.interestSaved),
        payoffOrder: c.avalanche.order.map((id) => names.get(id)),
      };
    }
  } catch { /* best effort */ }
  try {
    const inputs = freedomPrefs(freedomInputs(s, D.today), prefs);
    if (inputs.annualExpenses > 0) {
      const p = freedomPlan({ ...inputs, start: D.today });
      out.freedom = {
        fiNumber: r0(p.fiNumber), invested: r0(p.invested), progress: r2(p.progress), annualExpenses: r0(p.annualExpenses), monthlySavings: r0(p.monthlySavings),
        years: p.years, date: p.date, fiAge: p.fiAge, alreadyFI: p.alreadyFI, yearsSavedPer5kMore: p.sensitivity.yearsSaved,
        returnPct: p.returnPct, inflationPct: p.inflationPct, swrPct: p.swrPct,
      };
    }
  } catch { /* best effort */ }
  return out;
}

/** Proactive suggestions: a cash-flow warning when one is due, then the top insights, phrased as questions. */
export function arthaSuggestions() {
  const D = getDerived();
  const list = (D.insights || []).slice(0, 4).map((i) => ({
    title: i.title, body: i.body, tone: i.tone === 'alert' ? 'bad' : i.tone === 'warn' ? 'warn' : i.tone === 'good' || i.tone === 'pos' ? 'good' : 'info',
    prompt: `${i.title}. What should I do about it?`,
  }));
  try {
    const f = forecastCashflow(getState(), D.today, forecastPrefs());
    if (f.firstBelow && f.assumptions.accounts.length) {
      list.unshift({
        title: `Cash could run short around ${fmtDayMonth(f.firstBelow)}`,
        body: `Your projected balance dips to ${money(f.lowest.balance)} on ${fmtDayMonth(f.lowest.date)}${f.buffer > 0 ? ` — below the ${money(f.buffer)} you want to keep` : ''}.`,
        tone: 'bad', prompt: 'Will I run out of money before payday?',
      });
    }
  } catch { /* best effort */ }
  return list.slice(0, 4);
}

function monthLabel(start) {
  try { return new Date(`${start}T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }); } catch { return start; }
}
function shiftDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
