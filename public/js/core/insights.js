// Rules-based insight engine: turns the derived model into plain-language advice.
import { money, moneyExact, pct, plural } from '../lib/format.js';
import { fmtDayMonth, fmtDue, isWeekend, fmtMonthYear, addDays, addMonths, diffDays } from '../lib/dates.js';
import { sum, median, groupBy } from '../lib/util.js';
import { goalInfo } from './analytics.js';
import { intermediaryOf } from './categorize.js';

const TONE_ORDER = { alert: 0, warn: 1, tip: 2, win: 3, info: 4 };

const num = (v) => Number(v) || 0;
// Same merchant key as detectRecurring / merchantStats in analytics.js.
const mkey = (s) => String(s || '').trim().toLowerCase();
// UPI IDs and phone numbers are people, not shops: repeat payments to them are normal.
const PERSON_RE = /@|^\+?\d[\d\s-]{6,}$/;
// Recurring payments you can't simply cancel (utilities, rent, loans, insurance, groceries, school fees, commuting).
const ESSENTIAL_KEYS = new Set(['rent', 'emi', 'insurance', 'bills', 'groceries', 'education', 'transport']);
// Missing one of these can cost a late fee.
const DUE_KEYS = new Set(['rent', 'emi', 'insurance', 'bills', 'education']);
// A single expense this large is a one-off: it isn't extrapolated when projecting the period.
const ONE_OFF = 5000;

/**
 * Returns [{ id, tone: 'alert'|'warn'|'tip'|'win'|'info', icon, title, body, action?: {label, href}, impact }]
 */
export function generateInsights(D, state) {
  const out = [];
  const add = (x) => out.push({ impact: 0, ...x });
  const { budgets, progress, sum: S, sumPrevToDate: P, catMap } = D;
  const goals = (state.goals || []).filter((g) => !g.archived);
  const txs = state.transactions || [];
  const catKey = (id) => (id ? (catMap.get(id) || {}).key : null);
  // Spending that is probably a credit card bill (the review queue asks about it) and payments that were refunded.
  const billIds = new Set((D.cardBillChecks || []).map((c) => c.tx.id));
  const refunded = refundedIds(txs, catMap);

  // 1. Over budget / pace warnings
  for (const b of budgets) {
    if (b.state === 'over') {
      const over = b.spent - b.limit;
      add({
        id: `over-${b.cat.id}`, tone: 'alert', icon: 'error',
        title: `${b.cat.name} is over budget`,
        body: `${money(b.spent)} spent of ${money(b.limit)} — ${money(over)} over${progress.isCurrent && progress.daysLeft > 1 ? ` with ${plural(progress.daysLeft - 1, 'day')} to go` : ''}.${b.cat.is_restricted ? ' Pause it for the rest of the month to reset the habit.' : ''}`,
        action: { label: 'Review budget', href: '/budgets' }, impact: over,
      });
    } else if (b.state === 'warn' && progress.isCurrent) {
      add({
        id: `warn-${b.cat.id}`, tone: 'warn', icon: 'warning',
        title: `${pct(b.pct)} of ${b.cat.name} used`,
        body: `${money(Math.max(0, b.remaining))} left for ${plural(progress.daysLeft, 'day')} — about ${money(b.perDay)} a day.`,
        action: { label: 'See budgets', href: '/budgets' }, impact: b.spent,
      });
    } else if (b.state === 'pace' && progress.isCurrent) {
      add({
        id: `pace-${b.cat.id}`, tone: 'warn', icon: 'speed',
        title: `${b.cat.name} is trending high`,
        body: `At this pace you'll spend ${money(b.projected)} against a ${money(b.limit)} limit. Keep it under ${money(b.perDay)}/day to land on target.`,
        action: { label: 'See budgets', href: '/budgets' }, impact: b.projected - b.limit,
      });
    }
  }

  // 2. Cut-back / watchlist categories (user-selected)
  for (const { cat, stats } of D.restricted) {
    if (stats.weekLimit && stats.weekCount > stats.weekLimit) {
      add({
        id: `week-${cat.id}`, tone: 'alert', icon: 'track_changes',
        title: `${stats.weekCount} ${cat.name.toLowerCase()} payments this week`,
        body: `Your weekly cap is ${stats.weekLimit}. Pausing non-essential buys for a few days brings the streak back on track.`,
        action: { label: 'Open watchlist', href: '/budgets' }, impact: stats.weekSpend,
      });
    }
    if (stats.streak != null && stats.streak >= 3) {
      add({
        id: `streak-${cat.id}`, tone: 'win', icon: 'local_fire_department',
        title: `${stats.streak}-day streak without ${shortName(cat.name)}`,
        body: stats.bestStreak > stats.streak ? `Your best is ${stats.bestStreak} days — ${plural(stats.bestStreak - stats.streak + 1, 'more day')} to beat it.` : 'This is your best streak yet. Keep going!',
        impact: 50,
      });
    }
    if (stats.monthCount >= 4 && stats.late / stats.monthCount >= 0.3) {
      add({
        id: `late-${cat.id}`, tone: 'tip', icon: 'bedtime',
        title: `${stats.late} of ${stats.monthCount} spends in ${shortName(cat.name)} were after 10 pm`,
        body: 'Late-night transactions are often impulse buys. Try a cool-off rule after 10 pm to curb them easily.',
        action: { label: 'Open watchlist', href: '/budgets' }, impact: stats.monthSpend * 0.3,
      });
    }
    if (stats.monthCount >= 4 && stats.weekend / stats.monthCount >= 0.5) {
      add({
        id: `wkend-${cat.id}`, tone: 'tip', icon: 'weekend',
        title: `Weekends drive your ${shortName(cat.name).toLowerCase()} spends`,
        body: `${stats.weekend} of ${stats.monthCount} payments this month happened on weekends. Setting a weekend spend cap can break the pattern.`,
        impact: stats.monthSpend * 0.2,
      });
    }
  }

  // 3. Food mix: groceries vs eating out
  const eatOut = [...catMap.values()].find((c) => c.key === 'eating_out');
  const groceries = [...catMap.values()].find((c) => c.key === 'groceries');
  if (eatOut && groceries) {
    const e = Math.max(0, S.byCat.get(eatOut.id) || 0);
    const g = Math.max(0, S.byCat.get(groceries.id) || 0);
    if (e + g > 2000) {
      const share = g / (e + g);
      if (share >= 0.6) {
        add({ id: 'foodmix', tone: 'win', icon: 'nutrition', title: `${pct(share)} of food spend is groceries`, body: 'Groceries make up most of your food spend — keeping dining out costs well in check.', impact: 40 });
      } else {
        // Part-way through the period, scale eating out to a full month before quoting a monthly saving.
        const perMonth = progress.isCurrent ? e / Math.max(progress.frac, 0.3) : e;
        add({
          id: 'foodmix', tone: 'tip', icon: 'nutrition',
          title: `Only ${pct(share)} of food spend is groceries`,
          body: `You spent ${money(e)} eating out vs ${money(g)} on groceries. Shifting more meals home could free up about ${money(Math.round(perMonth * 0.3))} a month.`,
          impact: perMonth * 0.3,
        });
      }
    }
  }

  // 4. Month-over-month changes (same point in the month; a past period is compared with the whole period before it)
  const changes = [];
  // The first days of a period are too noisy to compare (one grocery run doubles a category).
  if (!progress.isCurrent || progress.elapsed >= 7) {
    for (const [k, v] of S.byCat) {
      if (k === 'none') continue;
      const prev = P.byCat.get(k) || 0;
      const cat = catMap.get(k);
      if (!cat || cat.key === 'rent') continue;
      // Refunds can push a category below zero: it can't fall by more than everything.
      const cur = Math.max(0, v);
      changes.push({ cat, cur, prev, diff: cur - prev, ratio: prev > 0 ? cur / prev - 1 : null });
    }
  }
  const up = changes.filter((c) => c.diff >= 1000 && c.ratio != null && c.ratio >= 0.25).sort((a, b) => b.diff - a.diff)[0];
  if (up) {
    add({
      id: `mom-up-${up.cat.id}`, tone: 'warn', icon: 'trending_up',
      title: `${up.cat.name} is up ${pct(up.ratio)} vs ${progress.isCurrent ? 'last month' : 'the month before'}`,
      body: progress.isCurrent
        ? `${money(up.cur)} so far, compared with ${money(up.prev)} by this point last month.`
        : `${money(up.cur)} this period, compared with ${money(up.prev)} the period before.`,
      action: { label: 'See transactions', href: `/transactions?category=${up.cat.id}` }, impact: up.diff,
    });
  }
  const down = changes.filter((c) => c.diff <= -1000 && c.ratio != null && c.ratio <= -0.2).sort((a, b) => a.diff - b.diff)[0];
  if (down) {
    add({
      id: `mom-down-${down.cat.id}`, tone: 'win', icon: 'trending_down', title: `${down.cat.name} is down ${pct(-down.ratio)}`,
      body: progress.isCurrent ? `You've spent ${money(-down.diff)} less than at this point last month. Nice.` : `You spent ${money(-down.diff)} less than the period before. Nice.`,
      impact: -down.diff / 2,
    });
  }

  // 5. Savings rate. The current period is projected to its end (fixed payments still due + the day-to-day pace),
  // so half a month of spending against a whole salary doesn't look like a great savings rate.
  const target = (state.profile && state.profile.settings && state.profile.settings.savings_target) || 0.2;
  const cur = progress.isCurrent;
  // A trickle of interest isn't the month's income: wait for at least half the usual amount before judging.
  const incomeIn = S.income > 0 && (!cur || !(D.avg.months > 0) || S.income >= D.avg.income * 0.5);
  if (incomeIn && (!cur || progress.elapsed >= 10)) {
    const spend = cur ? projectSpend(D, billIds).spend : S.spend;
    const net = S.income - spend;
    const rate = net / S.income;
    if (net < 0) {
      add({
        id: 'savings', tone: 'alert', icon: 'savings',
        title: cur ? `On track to spend ${money(-net)} more than you earn` : `You spent ${money(-net)} more than you earned`,
        body: cur
          ? `At this pace you'll spend about ${money(spend)} this period against ${money(S.income)} of income. Ease off on wants for the rest of the period.`
          : `${money(spend)} went out against ${money(S.income)} of income. Start with the biggest categories next period.`,
        action: { label: 'See budgets', href: '/budgets' }, impact: -net,
      });
    } else if (!cur || progress.frac > 0.5) {
      if (rate >= target) {
        add({
          id: 'savings', tone: 'win', icon: 'savings',
          title: cur ? `On track to save ${pct(rate)} of your income` : `You've saved ${pct(rate)} of your income`,
          body: cur ? `${money(S.net)} kept so far — about ${money(net)} by the end of the period at this pace, above your ${pct(target)} target.` : `${money(S.net)} kept this period — above your ${pct(target)} target.`,
          impact: 30,
        });
      } else {
        const gap = target * S.income - net;
        add({
          id: 'savings', tone: 'warn', icon: 'savings',
          title: cur ? `On track to save only ${pct(rate)}` : `Savings rate is ${pct(rate)}`,
          body: `Aim for ${pct(target)}: that's ${money(gap)} more to set aside ${cur ? 'before the period ends' : 'this period'}.`,
          impact: gap,
        });
      }
    }
  } else if (cur && progress.elapsed > 7 && !incomeIn && D.txPeriod.length) {
    add(S.income === 0
      ? { id: 'no-income', tone: 'info', icon: 'info', title: 'No income recorded yet this period', body: 'Add your salary or connect SMS capture so your savings rate stays accurate.', action: { label: 'Add income', href: '/transactions?add=income' } }
      : { id: 'no-income', tone: 'info', icon: 'info', title: `Only ${money(S.income)} of income so far this period`, body: `You usually get about ${money(D.avg.income)}. If your salary lands in an account Artha doesn't track, add it so your savings rate stays accurate.`, action: { label: 'Add income', href: '/transactions?add=income' } });
  }

  // 6. Subscriptions: recurring payments you could cancel (not rent, EMIs, utilities, groceries or people)
  const subs = D.recurring.filter((r) => r.amount < 5000 && !ESSENTIAL_KEYS.has(catKey(r.category_id)) && catKey(r.category_id) !== 'people' && !PERSON_RE.test(r.merchant));
  if (subs.length >= 2) {
    const monthly = sum(subs, (r) => r.amount);
    add({
      id: 'subs', tone: 'tip', icon: 'subscriptions',
      title: `${money(monthly)}/month across ${plural(subs.length, 'subscription')}`,
      body: `${subs.slice(0, 4).map((s) => s.merchant).join(', ')}${subs.length > 4 ? '…' : ''} — ${money(monthly * 12)} a year. Cancel anything you no longer use.`,
      action: { label: 'Review recurring', href: '/recurring' }, impact: monthly,
    });
  }

  // 7. Small leaks
  const small = D.txPeriod.filter((t) => t.type === 'expense' && num(t.amount) < 200);
  if (small.length >= 12) {
    const total = sum(small, (t) => t.amount);
    add({ id: 'leaks', tone: 'tip', icon: 'water_drop', title: `${small.length} small payments added up to ${money(total)}`, body: `Payments under ${money(200)} feel harmless but add up. Batch them or set a weekly cap.`, impact: total * 0.5 });
  }

  // 8. Weekend vs weekday
  const exp = D.txPeriod.filter((t) => t.type === 'expense' && t.amount < 15000);
  if (exp.length > 15 && progress.elapsed >= 10) {
    const days = D.daily.filter((d) => d.value != null);
    const we = days.filter((d) => isWeekend(d.date));
    const wd = days.filter((d) => !isWeekend(d.date));
    const weSum = sum(exp.filter((t) => isWeekend(t.date)), (t) => t.amount);
    const wdSum = sum(exp.filter((t) => !isWeekend(t.date)), (t) => t.amount);
    const weAvg = we.length ? weSum / we.length : 0;
    const wdAvg = wd.length ? wdSum / wd.length : 0;
    if (wdAvg > 0 && weAvg / wdAvg >= 1.5) {
      add({ id: 'weekend', tone: 'info', icon: 'weekend', title: `Weekends cost you ${(weAvg / wdAvg).toFixed(1)}× more`, body: `${money(weAvg)} per weekend day vs ${money(wdAvg)} on weekdays (excluding big-ticket items).`, impact: (weAvg - wdAvg) * 4 });
    }
  }

  // 9. Top merchant
  const top = D.merchants[0];
  if (top && top.count >= 3) {
    add({ id: 'top-merchant', tone: 'info', icon: 'storefront', title: `${top.merchant} is your top merchant`, body: `${plural(top.count, 'payment')} totalling ${money(top.total)} this period (avg ${money(top.avg)}).`, action: { label: 'View', href: `/transactions?q=${encodeURIComponent(top.merchant)}` }, impact: 10 });
  }

  // 10. Credit cards: utilisation + due dates
  for (const c of D.cards) {
    if (c.balance > 0 && c.daysToDue != null && c.daysToDue <= 5) {
      // Money into the card since about its statement date (~20 days before the due date) means this bill is paid;
      // what's outstanding now is new spending that falls due next cycle.
      const since = addDays(c.due, -20);
      const paid = txs.some((t) => t.type === 'transfer' && t.to_account_id === c.account.id && t.date >= since && t.date <= D.today);
      if (!paid) add({ id: `due-${c.account.id}`, tone: c.daysToDue <= 2 ? 'alert' : 'warn', icon: 'event', title: `${c.account.name} bill due ${fmtDue(c.due, D.today)}`, body: `Outstanding ${money(c.balance)}. Pay in full to avoid ~42% annual interest.`, action: { label: 'Portfolio', href: '/portfolio' }, impact: c.balance });
    }
    if (c.util != null && c.util > 0.3) {
      add({ id: `util-${c.account.id}`, tone: 'warn', icon: 'credit_card', title: `${c.account.name} is at ${pct(c.util)} utilisation`, body: 'Keeping it under 30% of your limit helps your credit score.', impact: c.balance * 0.1 });
    }
  }

  // 11. Emergency fund (needs at least one complete month: a few days of spending says nothing about a month)
  if (D.avg.spend > 0 && D.avg.months > 0) {
    const months = D.nw.liquid / D.avg.spend;
    if (months < 3) {
      add({ id: 'efund', tone: 'warn', icon: 'shield', title: `Cash covers ${months.toFixed(1)} months of expenses`, body: `Build towards 6 months (${money(D.avg.spend * 6)}) in a liquid account before taking more risk.`, action: { label: 'Create a goal', href: '/goals?new=emergency' }, impact: D.avg.spend });
    } else if (months >= 6) {
      add({ id: 'efund', tone: 'win', icon: 'shield', title: `${months.toFixed(1)} months of expenses in the bank`, body: 'Your emergency fund is solid. Consider investing surplus cash beyond 6 months.', impact: 5 });
    }
  }

  // 12. Goals that need attention (judged against complete months only)
  for (const g of goals) {
    const info = goalInfo(g, D.today);
    if (info.status === 'active' && info.perMonth > 0 && D.avg.income > 0 && D.avg.months > 0 && info.perMonth > (D.avg.income - D.avg.spend) * 0.6) {
      add({ id: `goal-${g.id}`, tone: 'tip', icon: 'flag', title: `${g.name} needs ${money(info.perMonth)}/month`, body: `To reach ${money(info.target)} by ${fmtMonthYear(g.target_date)}. Automate a monthly transfer on salary day.`, action: { label: 'Goals', href: '/goals' }, impact: info.perMonth / 4 });
    }
  }

  // 13. Uncategorised
  if (D.uncategorized > 0) {
    const one = D.uncategorized === 1;
    add({ id: 'uncat', tone: 'info', icon: 'label', title: `${plural(D.uncategorized, 'transaction')} ${one ? 'needs' : 'need'} a category`, body: `Categorise ${one ? 'it' : 'them'} once and Artha will remember the merchant next time.`, action: { label: 'Review', href: '/transactions?category=none' }, impact: 5 });
  }

  // 14. Largest spend (not rent or an EMI, not a probable card bill, not something refunded)
  const big = D.txPeriod.filter((t) => t.type === 'expense' && catKey(t.category_id) !== 'rent' && catKey(t.category_id) !== 'emi' && !billIds.has(t.id) && !refunded.has(t.id))
    .sort((a, b) => num(b.amount) - num(a.amount))[0];
  if (big && num(big.amount) >= 5000) {
    const cat = catMap.get(big.category_id);
    add({ id: 'largest', tone: 'info', icon: 'receipt_long', title: `Largest spend: ${money(big.amount)}`, body: `${big.merchant} on ${fmtDayMonth(big.date)}${cat ? ` · ${cat.name}` : ''}.`, impact: 1 });
  }

  // 15. Cut-back simulation for the biggest discretionary category
  const wants = D.breakdown.filter((r) => r.cat && r.cat.bucket === 'wants').sort((a, b) => b.value - a.value)[0];
  if (wants && wants.value > 1500) {
    const yearly = (wants.value / Math.max(progress.frac, 0.3)) * 12 * 0.5;
    const goal = goals.find((g) => goalInfo(g, D.today).remaining <= yearly && goalInfo(g, D.today).remaining > 0);
    add({
      id: 'cutback', tone: 'tip', icon: 'content_cut',
      title: `Halving ${wants.name} saves ~${money(yearly, { compact: true })}/year`,
      body: goal ? `That alone would fully fund "${goal.name}".` : 'Try the what-if simulator to see what it does for your goals.',
      action: { label: 'Simulate', href: `/insights?sim=${encodeURIComponent(wants.id)}` }, impact: yearly / 12,
    });
  }

  // 16. Possible double charges / payments recorded twice
  const isKnown = knownRecurring(D.recurring, state.bills);
  const dups = findDuplicateCharges(txs, { from: D.period.start, to: D.period.end, catMap, skipIds: billIds, refunded, isKnown });
  for (const d of dups.slice(0, 3)) {
    const name = d.a.merchant;
    const amt = moneyExact(d.a.amount);
    const when = d.a.date === d.b.date ? fmtDayMonth(d.a.date) : `${fmtDayMonth(d.a.date)} and ${fmtDayMonth(d.b.date)}`;
    add(d.kind === 'double'
      ? {
        id: `dup-${d.a.id}`, tone: 'warn', icon: 'content_copy', title: `Possible double charge at ${name}`,
        body: `${amt} was paid twice on ${when}, ${d.minutes ? `${plural(d.minutes, 'minute')} apart` : 'at the same minute'}. If you meant to pay once, ask ${name} or your bank to refund one — or delete the extra entry if it's the same payment.`,
        action: { label: 'Review payments', href: `/transactions?q=${encodeURIComponent(name)}` }, impact: num(d.a.amount),
      }
      : {
        id: `dup-${d.a.id}`, tone: 'warn', icon: 'content_copy', title: `${name} may be counted twice`,
        body: `Two ${amt} entries on ${when}${d.sameRef ? ' share one bank reference' : ' came in from different sources'}. If it's one payment, delete the extra entry so it isn't counted twice.`,
        action: { label: 'Review payments', href: `/transactions?q=${encodeURIComponent(name)}` }, impact: num(d.a.amount),
      });
  }

  // 17. A regular payment that got more expensive
  for (const r of findPriceRises(txs, { from: D.period.start, to: D.period.end, catMap, skipIds: billIds, refunded }).slice(0, 2)) {
    const plan = ['subscriptions', 'entertainment'].includes(catKey(r.tx.category_id));
    add({
      id: `rise-${r.tx.id}`, tone: 'warn', icon: 'trending_up', title: `${r.tx.merchant} went up to ${moneyExact(r.amount)}`,
      body: `It was ${moneyExact(r.base)} for the last ${r.months} months — ${moneyExact(r.rise)} more a month (${money(r.rise * 12)} a year). ${plan ? 'Check the plan is still worth it, or switch to a cheaper one.' : "If you didn't expect it, check why."}`,
      action: { label: 'See payments', href: `/transactions?q=${encodeURIComponent(r.tx.merchant)}` }, impact: r.rise * 12,
    });
  }

  // 18. A regular payment that hasn't shown up (current period only)
  const missed = progress.isCurrent ? findMissedRecurring(D, state) : [];
  if (missed.length > 2) {
    add({
      id: 'missed-many', tone: 'warn', icon: 'event_repeat', title: `${missed.length} regular payments haven't shown up`,
      body: `${missed.slice(0, 3).map((m) => m.r.merchant).join(', ')}${missed.length > 3 ? '…' : ''} usually go out by now. If they're paid from an account Artha doesn't track, add it; otherwise check they didn't fail.`,
      action: { label: 'Review recurring', href: '/recurring' }, impact: sum(missed, (m) => m.r.amount),
    });
  } else {
    for (const { r } of missed) {
      const usual = `~${money(r.amount)} around the ${ordinal(r.day)}`;
      add(DUE_KEYS.has(catKey(r.category_id))
        ? {
          id: `missed-${r.key}`, tone: 'warn', icon: 'event_repeat', title: `No ${r.merchant} payment yet`,
          body: `It's usually ${usual} and was due ${fmtDue(r.next, D.today)}. If you paid it another way, ignore this — if not, pay it to avoid a late fee.`,
          action: { label: 'Review recurring', href: '/recurring' }, impact: r.amount,
        }
        : {
          id: `missed-${r.key}`, tone: 'info', icon: 'event_repeat', title: `${r.merchant} hasn't charged you yet`,
          body: `It usually charges ${usual} (due ${fmtDue(r.next, D.today)}). If you cancelled it, you're all set — otherwise check the payment didn't fail.`,
          action: { label: 'Review recurring', href: '/recurring' }, impact: r.amount / 4,
        });
    }
  }

  // 19. Fixed obligations: rent + EMIs as a share of income (last complete months)
  const fixed = fixedCostShare(D);
  if (fixed && fixed.share >= 0.5) {
    const what = fixed.rent > 0 && fixed.emi > 0 ? 'Rent and EMIs take' : fixed.rent > 0 ? 'Rent takes' : 'EMIs take';
    add({
      id: 'fixed-share', tone: 'warn', icon: 'home_work', title: `${what} ${pct(fixed.share)} of your income`,
      body: `About ${money(fixed.rent + fixed.emi)} of ${money(fixed.income)} a month is spoken for before anything else. Above 50%, a pay cut or a surprise bill leaves little room — ${fixed.emi > 0 ? 'prepaying your costliest loan' : 'a cheaper rent'} frees up the most.`,
      action: { label: 'Open planner', href: '/planner' }, impact: (fixed.share - 0.4) * fixed.income,
    });
  }

  // 20. Cash withdrawn but not tracked
  const cash = cashGap(D);
  if (cash) {
    add({
      id: 'cash-gap', tone: 'tip', icon: 'local_atm', title: `${money(cash.gap)} of cash spending isn't tracked`,
      body: `You withdrew ${money(cash.withdrawn)} in cash this period${cash.tracked > 0 ? ` but logged only ${money(cash.tracked)} of cash spends` : ' and logged no cash spends'}. Add the bigger ones so budgets and your savings rate see them.`,
      action: { label: 'Add a cash spend', href: '/transactions?add=expense' }, impact: cash.gap * 0.25,
    });
  }

  // 21. Salary went up / came in lower
  const pay = salaryChange(txs, catMap, { from: D.period.start, to: D.period.end });
  if (pay && pay.diff > 0) {
    add({
      id: 'salary-up', tone: 'tip', icon: 'work', title: `Your salary went up by ${money(pay.diff)}`,
      body: `${money(pay.amount)} this period vs ${money(pay.base)} before (+${pct(pay.ratio)}). Send at least half the raise — ${money(pay.diff / 2)} a month — to your SIP or goals before it quietly turns into spending.`,
      action: { label: 'Goals', href: '/goals' }, impact: pay.diff / 2,
    });
  } else if (pay) {
    add({
      id: 'salary-down', tone: 'info', icon: 'work', title: `Salary came in ${money(-pay.diff)} lower`,
      body: `${money(pay.amount)} this period vs your usual ${money(pay.base)}. If it's a one-off (leave, tax, a deduction), fine — otherwise trim this period's budgets to match.`,
      action: { label: 'See budgets', href: '/budgets' }, impact: -pay.diff / 4,
    });
  }

  return out.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || b.impact - a.impact);
}

function shortName(name) {
  return name.split('&')[0].trim().toLowerCase();
}

function ordinal(n) {
  const v = n % 100;
  return `${n}${v >= 11 && v <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
}

const sortWhen = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.time || '').localeCompare(String(b.time || '')));
const minutesOf = (t) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t.time || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
// Words a refund's description adds around the merchant's name ("Myntra refund", "UPI reversal - Swiggy").
const REFUND_WORDS = new Set(['refund', 'refunded', 'reversal', 'reversed', 'rev', 'cashback', 'chargeback', 'upi', 'imps', 'neft', 'credit', 'cr', 'from', 'by', 'of', 'for', 'to', 'the', 'payment', 'txn']);
const stemOf = (merchant) => mkey(merchant).split(/[^a-z0-9]+/).filter((w) => w && !REFUND_WORDS.has(w))[0] || '';

/**
 * Ids of expenses that were refunded in full: a later credit (income into an expense category, or a Refunds
 * credit) of the same amount (±₹1) within 45 days, from the same merchant or in the same category.
 */
export function refundedIds(txs, catMap = new Map()) {
  const out = new Set();
  const refunds = (txs || []).filter((t) => {
    if (!t || t.type !== 'income' || !t.date) return false;
    const cat = t.category_id ? catMap.get(t.category_id) : null;
    return !!cat && (cat.type === 'expense' || cat.key === 'refund');
  });
  if (!refunds.length) return out;
  const expenses = (txs || []).filter((t) => t && t.type === 'expense' && t.date).sort((a, b) => (a.date < b.date ? 1 : -1));
  for (const r of refunds) {
    const stem = stemOf(r.merchant);
    const match = expenses.find((t) => !out.has(t.id) && t.date <= r.date && t.date >= addDays(r.date, -45)
      && Math.abs(num(t.amount) - num(r.amount)) <= 1 && ((stem && stemOf(t.merchant) === stem) || (t.category_id && t.category_id === r.category_id)));
    if (match) out.add(match.id);
  }
  return out;
}

/** A matcher for merchants that are known regular payments: detected as recurring, or a tracked bill's name. */
export function knownRecurring(recurring = [], bills = []) {
  const keys = new Set((recurring || []).map((r) => r.key));
  const names = (bills || []).map((b) => mkey(b.name)).filter((n) => n.length >= 3);
  return (merchant) => {
    const k = mkey(merchant);
    return keys.has(k) || names.some((n) => k.includes(n) || n.includes(k));
  };
}

/**
 * Expenses that look like the same payment twice: same merchant and the same amount to the paisa, and either minutes
 * apart on the same day (a double debit or double swipe), or within a day from two different sources / with the same
 * bank reference (one payment recorded twice, e.g. typed in by hand and also captured from SMS). Skips transfers,
 * card bills (skipIds), refunded payments, small amounts, payments to people or through payment apps, rent, EMIs,
 * and known regular payments. Returns [{ a, b, kind: 'double'|'twice', minutes, sameRef }], newest first.
 */
export function findDuplicateCharges(txs, { from = null, to = null, catMap = new Map(), skipIds = new Set(), refunded = new Set(), isKnown = () => false, minAmount = 100, maxMinutes = 10 } = {}) {
  const skipCats = new Set(['rent', 'emi', 'people']);
  const groups = new Map();
  for (const t of txs || []) {
    if (!t || t.type !== 'expense' || !t.date || !t.merchant || num(t.amount) < minAmount) continue;
    if ((from && t.date < from) || (to && t.date > to) || skipIds.has(t.id) || refunded.has(t.id)) continue;
    const name = String(t.merchant).trim();
    if (PERSON_RE.test(name) || intermediaryOf(name) || isKnown(name) || skipCats.has((catMap.get(t.category_id) || {}).key)) continue;
    const k = `${mkey(name)}|${Math.round(num(t.amount) * 100)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const out = [];
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort(sortWhen);
    const used = new Set();
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (used.has(a.id)) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const days = diffDays(a.date, b.date);
        if (days > 1) break;
        if (used.has(b.id)) continue;
        const ma = minutesOf(a);
        const mb = minutesOf(b);
        const minutes = ma != null && mb != null ? Math.abs(days * 1440 + mb - ma) : null;
        const sameRef = !!(a.ref && b.ref && a.ref === b.ref);
        let kind = null;
        if (sameRef || (a.source || 'manual') !== (b.source || 'manual')) kind = 'twice';
        else if (days === 0 && minutes != null && minutes <= maxMinutes) kind = 'double';
        if (!kind) continue;
        used.add(a.id);
        used.add(b.id);
        out.push({ a, b, kind, minutes, sameRef });
        break;
      }
    }
  }
  return out.sort((x, y) => (x.b.date !== y.b.date ? (x.b.date < y.b.date ? 1 : -1) : num(y.a.amount) - num(x.a.amount)));
}

/**
 * Regular monthly payments whose latest charge (inside from…to) is higher than a stable earlier price: at least three
 * earlier charges in the four months before, one a month, within 2% of each other, about a month apart. A rise must be
 * ≥ 5% and ≥ ₹10, and at most double (beyond that it's more likely a different purchase at the same shop).
 * Returns [{ tx, base, amount, rise, ratio, months }] by yearly impact.
 */
export function findPriceRises(txs, { from, to, catMap = new Map(), skipIds = new Set(), refunded = new Set() } = {}) {
  const groups = new Map();
  for (const t of txs || []) {
    if (!t || t.type !== 'expense' || !t.date || !t.merchant || !(num(t.amount) > 0) || skipIds.has(t.id) || refunded.has(t.id)) continue;
    const name = String(t.merchant).trim();
    if (PERSON_RE.test(name) || intermediaryOf(name) || (catMap.get(t.category_id) || {}).key === 'people') continue;
    const k = mkey(name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  const monthOf = (t) => t.date.slice(0, 7);
  const out = [];
  for (const all of groups.values()) {
    // Judge the latest charge up to the end of the period being viewed.
    const list = all.sort(sortWhen).filter((t) => !to || t.date <= to);
    if (list.length < 4) continue;
    const last = list[list.length - 1];
    if (from && last.date < from) continue;
    if (list.filter((t) => monthOf(t) === monthOf(last)).length !== 1) continue;
    const prior = list.filter((t) => t.date < last.date && t.date >= addMonths(last.date, -4));
    const perMonth = groupBy(prior, monthOf);
    if (perMonth.size < 3 || [...perMonth.values()].some((x) => x.length > 1)) continue;
    const p = prior.slice(-3);
    const seq = [...p, last];
    if (seq.slice(1).some((t, i) => { const gap = diffDays(seq[i].date, t.date); return gap < 20 || gap > 45; })) continue;
    const amounts = p.map((t) => num(t.amount));
    const base = median(amounts);
    if (Math.max(...amounts) - Math.min(...amounts) > Math.max(2, base * 0.02)) continue;
    const amount = num(last.amount);
    const rise = amount - base;
    if (rise >= 10 && rise >= base * 0.05 && amount <= base * 2) out.push({ tx: last, base, amount, rise, ratio: rise / base, months: p.length });
  }
  return out.sort((a, b) => b.rise - a.rise);
}

/**
 * Detected recurring payments that are overdue by at least `grace` days (and at most ~25), unless: a tracked bill for
 * it was marked paid or skipped, it was paid another way (same category or through a payment app, similar amount),
 * or Artha may simply not have seen it (fewer than 3 other expenses recorded since it fell due).
 * Returns [{ r, late }], biggest first.
 */
export function findMissedRecurring(D, state, { grace = 5 } = {}) {
  const txs = (state && state.transactions) || [];
  const bills = (state && state.bills) || [];
  const out = [];
  for (const r of D.recurring || []) {
    if (!r.next) continue;
    const late = diffDays(r.next, D.today);
    if (late < grace || late > 25) continue;
    const bill = bills.find((b) => {
      const n = mkey(b.name);
      return n.length >= 3 && (n === r.key || r.key.includes(n) || n.includes(r.key));
    });
    if (bill && (bill.active === false || (bill.next_due && bill.next_due > r.next) || (bill.last_paid && bill.last_paid >= addDays(r.next, -grace)))) continue;
    const since = addDays(r.next, -grace);
    const recent = txs.filter((t) => t.type === 'expense' && t.date >= since && t.date <= D.today);
    const paidElsewhere = recent.some((t) => Math.abs(num(t.amount) - r.amount) <= Math.max(r.amount * 0.15, 20) && ((r.category_id && t.category_id === r.category_id) || intermediaryOf(t.merchant)));
    if (paidElsewhere) continue;
    if (recent.filter((t) => t.date > r.next).length < 3) continue;
    out.push({ r, late });
  }
  return out.sort((a, b) => b.r.amount - a.r.amount);
}

/** Rent + EMIs as a share of income: the median over the last (up to) three complete months with income. */
export function fixedCostShare(D) {
  const ids = { rent: [], emi: [] };
  for (const c of D.catMap.values()) if (c.key === 'rent' || c.key === 'emi') ids[c.key].push(c.id);
  const months = (D.monthly || []).filter((m) => !m.isCurrent && m.income > 0).slice(-3);
  if (months.length < 2) return null;
  const rows = months.map((m) => {
    const rent = sum(ids.rent, (id) => Math.max(0, m.byCat.get(id) || 0));
    const emi = sum(ids.emi, (id) => Math.max(0, m.byCat.get(id) || 0));
    return { rent, emi, income: m.income, share: (rent + emi) / m.income };
  });
  return {
    share: median(rows.map((r) => r.share)), rent: median(rows.map((r) => r.rent)), emi: median(rows.map((r) => r.emi)),
    income: median(rows.map((r) => r.income)), months: rows.length,
  };
}

/**
 * Cash withdrawn this period (ATM / bank → cash transfers, settled for 3 days in the current period) against cash
 * spends that were logged (paid in cash or from a cash account). Returns { withdrawn, tracked, gap } when at least
 * half of it (and ₹2,000) is unaccounted for, else null.
 */
export function cashGap(D, { minGap = 2000, settleDays = 3 } = {}) {
  const isCash = (id) => !!id && (D.accMap.get(id) || {}).type === 'cash';
  const atm = new Set([...D.catMap.values()].filter((c) => c.key === 'atm').map((c) => c.id));
  const until = D.progress.isCurrent ? addDays(D.today, -settleDays) : D.period.end;
  let withdrawn = 0;
  let tracked = 0;
  for (const t of D.txPeriod) {
    if (t.type === 'transfer' && !isCash(t.account_id) && (atm.has(t.category_id) || isCash(t.to_account_id))) {
      if (t.date <= until) withdrawn += num(t.amount);
    } else if (t.type === 'expense' && (t.method === 'cash' || isCash(t.account_id))) {
      tracked += num(t.amount);
    }
  }
  const gap = withdrawn - tracked;
  return withdrawn >= minGap && gap >= Math.max(minGap, withdrawn * 0.5) ? { withdrawn, tracked, gap } : null;
}

/**
 * The latest salary credit in from…to against the same payer's stable salary before it (three earlier months, one
 * credit each, within 3% of each other). Returns { tx, base, amount, diff, ratio } for a rise of 5%+ or a drop of
 * 10%+, else null.
 */
export function salaryChange(txs, catMap = new Map(), { from = null, to = null } = {}) {
  const salary = new Set([...catMap.values()].filter((c) => c.key === 'salary').map((c) => c.id));
  if (!salary.size) return null;
  const credits = (txs || []).filter((t) => t && t.type === 'income' && salary.has(t.category_id) && t.date && t.merchant && num(t.amount) > 0);
  const monthOf = (t) => t.date.slice(0, 7);
  let best = null;
  for (const all of groupBy(credits, (t) => mkey(t.merchant)).values()) {
    const list = all.sort(sortWhen).filter((t) => !to || t.date <= to);
    if (!list.length) continue;
    const last = list[list.length - 1];
    if (from && last.date < from) continue;
    if (list.filter((t) => monthOf(t) === monthOf(last)).length !== 1) continue;
    const prior = list.filter((t) => t.date < last.date && t.date >= addMonths(last.date, -4));
    const perMonth = groupBy(prior, monthOf);
    if (perMonth.size < 3 || [...perMonth.values()].some((x) => x.length > 1)) continue;
    const amounts = prior.slice(-3).map((t) => num(t.amount));
    const base = median(amounts);
    if (!(base > 0) || Math.max(...amounts) - Math.min(...amounts) > base * 0.03) continue;
    const amount = num(last.amount);
    const ratio = amount / base - 1;
    if ((ratio >= 0.05 || ratio <= -0.1) && (!best || amount > best.amount)) best = { tx: last, base, amount, diff: amount - base, ratio };
  }
  return best;
}

/**
 * Spending by the end of the current period: spent so far + regular payments still expected this period + the
 * day-to-day pace for the days left. Rent, EMIs, regular payments, one-offs (≥ ₹5,000, or a tenth of an average
 * month) and probable card bills are not extrapolated. Returns { spend, expected } (a past period: what was spent).
 */
export function projectSpend(D, skipIds = new Set()) {
  const { progress: pp, period } = D;
  if (!pp.isCurrent) return { spend: D.sum.spend, expected: 0 };
  const keys = new Set((D.recurring || []).map((r) => r.key));
  const oneOff = Math.max(ONE_OFF, num(D.avg && D.avg.spend) * 0.1);
  let fixed = 0;
  for (const t of D.txPeriod) {
    if (t.type !== 'expense') continue;
    const key = (D.catMap.get(t.category_id) || {}).key;
    if (keys.has(mkey(t.merchant)) || key === 'rent' || key === 'emi' || skipIds.has(t.id) || num(t.amount) >= oneOff) fixed += num(t.amount);
  }
  const daily = Math.max(0, D.sum.spend - fixed) / Math.max(1, pp.elapsed);
  // Regular payments due this period that haven't happened yet (including late ones).
  const expected = sum((D.recurring || []).filter((r) => r.last < period.start && r.next >= period.start && r.next <= period.end), (r) => r.amount);
  return { spend: D.sum.spend + daily * (period.days - pp.elapsed) + expected, expected };
}
