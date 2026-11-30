// Rules-based insight engine: turns the derived model into plain-language advice.
import { money, pct, plural } from '../lib/format.js';
import { fmtDayMonth, fmtDue, isWeekend, fmtMonthYear } from '../lib/dates.js';
import { sum } from '../lib/util.js';
import { goalInfo } from './analytics.js';

const TONE_ORDER = { alert: 0, warn: 1, tip: 2, win: 3, info: 4 };

/**
 * Returns [{ id, tone: 'alert'|'warn'|'tip'|'win'|'info', icon, title, body, action?: {label, href}, impact }]
 */
export function generateInsights(D, state) {
  const out = [];
  const add = (x) => out.push({ impact: 0, ...x });
  const { budgets, progress, sum: S, sumPrevToDate: P, catMap } = D;
  const goals = (state.goals || []).filter((g) => !g.archived);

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
        body: stats.bestStreak > stats.streak ? `Your best is ${stats.bestStreak} days — ${stats.bestStreak - stats.streak} more to beat it.` : 'This is your best streak yet. Keep going!',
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
        add({
          id: 'foodmix', tone: 'tip', icon: 'nutrition',
          title: `Only ${pct(share)} of food spend is groceries`,
          body: `You spent ${money(e)} eating out vs ${money(g)} on groceries. Shifting more meals home could free up about ${money(Math.round(e * 0.3))} a month.`,
          impact: e * 0.3,
        });
      }
    }
  }

  // 4. Month-over-month changes (same point in the month)
  const changes = [];
  for (const [k, v] of S.byCat) {
    if (k === 'none') continue;
    const prev = P.byCat.get(k) || 0;
    const cat = catMap.get(k);
    if (!cat || cat.key === 'rent') continue;
    changes.push({ cat, cur: v, prev, diff: v - prev, ratio: prev > 0 ? v / prev - 1 : null });
  }
  const up = changes.filter((c) => c.diff >= 1000 && c.ratio != null && c.ratio >= 0.25).sort((a, b) => b.diff - a.diff)[0];
  if (up) {
    add({
      id: `mom-up-${up.cat.id}`, tone: 'warn', icon: 'trending_up',
      title: `${up.cat.name} is up ${pct(up.ratio)} vs last month`,
      body: `${money(up.cur)} so far, compared with ${money(up.prev)} by this point last month.`,
      action: { label: 'See transactions', href: `/transactions?category=${up.cat.id}` }, impact: up.diff,
    });
  }
  const down = changes.filter((c) => c.diff <= -1000 && c.ratio != null && c.ratio <= -0.2).sort((a, b) => a.diff - b.diff)[0];
  if (down) {
    add({ id: `mom-down-${down.cat.id}`, tone: 'win', icon: 'trending_down', title: `${down.cat.name} is down ${pct(-down.ratio)}`, body: `You've spent ${money(-down.diff)} less than at this point last month. Nice.`, impact: -down.diff / 2 });
  }

  // 5. Savings rate
  if (S.income > 0 && progress.frac > 0.5) {
    const target = (state.profile && state.profile.settings && state.profile.settings.savings_target) || 0.2;
    if (S.savingsRate >= target) {
      add({ id: 'savings', tone: 'win', icon: 'savings', title: `You've saved ${pct(S.savingsRate)} of your income`, body: `${money(S.net)} kept this period — above your ${pct(target)} target.`, impact: 30 });
    } else {
      const gap = target * S.income - S.net;
      add({ id: 'savings', tone: 'warn', icon: 'savings', title: `Savings rate is ${pct(Math.max(0, S.savingsRate))}`, body: `Aim for ${pct(target)}: that's ${money(gap)} more to set aside this period.`, impact: gap });
    }
  } else if (S.income === 0 && progress.isCurrent && progress.elapsed > 7) {
    add({ id: 'no-income', tone: 'info', icon: 'info', title: 'No income recorded yet this period', body: 'Add your salary or connect SMS capture so your savings rate stays accurate.', action: { label: 'Add income', href: '/transactions?add=income' } });
  }

  // 6. Subscriptions & recurring
  const subs = D.recurring.filter((r) => r.amount < 5000);
  if (subs.length >= 2) {
    const monthly = sum(subs, (r) => r.amount);
    add({
      id: 'subs', tone: 'tip', icon: 'subscriptions',
      title: `${money(monthly)}/month across ${subs.length} recurring payments`,
      body: `${subs.slice(0, 4).map((s) => s.merchant).join(', ')}${subs.length > 4 ? '…' : ''} — ${money(monthly * 12)} a year. Cancel anything you no longer use.`,
      action: { label: 'Review recurring', href: '/recurring' }, impact: monthly,
    });
  }

  // 7. Small leaks
  const small = D.txPeriod.filter((t) => t.type === 'expense' && t.amount < 200);
  if (small.length >= 12) {
    const total = sum(small, (t) => t.amount);
    add({ id: 'leaks', tone: 'tip', icon: 'water_drop', title: `${small.length} small payments added up to ${money(total)}`, body: 'Payments under ₹200 feel harmless but add up. Batch them or set a weekly cap.', impact: total * 0.5 });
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
      add({ id: `due-${c.account.id}`, tone: c.daysToDue <= 2 ? 'alert' : 'warn', icon: 'event', title: `${c.account.name} bill due ${fmtDue(c.due, D.today)}`, body: `Outstanding ${money(c.balance)}. Pay in full to avoid ~42% annual interest.`, action: { label: 'Portfolio', href: '/portfolio' }, impact: c.balance });
    }
    if (c.util != null && c.util > 0.3) {
      add({ id: `util-${c.account.id}`, tone: 'warn', icon: 'credit_card', title: `${c.account.name} is at ${pct(c.util)} utilisation`, body: 'Keeping it under 30% of your limit helps your credit score.', impact: c.balance * 0.1 });
    }
  }

  // 11. Emergency fund
  if (D.avg.spend > 0) {
    const months = D.nw.liquid / D.avg.spend;
    if (months < 3) {
      add({ id: 'efund', tone: 'warn', icon: 'shield', title: `Cash covers ${months.toFixed(1)} months of expenses`, body: `Build towards 6 months (${money(D.avg.spend * 6)}) in a liquid account before taking more risk.`, action: { label: 'Create a goal', href: '/goals?new=emergency' }, impact: D.avg.spend });
    } else if (months >= 6) {
      add({ id: 'efund', tone: 'win', icon: 'shield', title: `${months.toFixed(1)} months of expenses in the bank`, body: 'Your emergency fund is solid. Consider investing surplus cash beyond 6 months.', impact: 5 });
    }
  }

  // 12. Goals that need attention
  for (const g of goals) {
    const info = goalInfo(g, D.today);
    if (info.status === 'active' && info.perMonth > 0 && D.avg.income > 0 && info.perMonth > (D.avg.income - D.avg.spend) * 0.6) {
      add({ id: `goal-${g.id}`, tone: 'tip', icon: 'flag', title: `${g.name} needs ${money(info.perMonth)}/month`, body: `To reach ${money(info.target)} by ${fmtMonthYear(g.target_date)}. Automate a monthly transfer on salary day.`, action: { label: 'Goals', href: '/goals' }, impact: info.perMonth / 4 });
    }
  }

  // 13. Uncategorised
  if (D.uncategorized > 0) {
    add({ id: 'uncat', tone: 'info', icon: 'label', title: `${plural(D.uncategorized, 'transaction')} need a category`, body: 'Categorise them once and Artha will remember the merchant next time.', action: { label: 'Review', href: '/transactions?category=none' }, impact: 5 });
  }

  // 14. Largest spend
  const big = D.txPeriod.filter((t) => t.type === 'expense').sort((a, b) => b.amount - a.amount)[0];
  if (big && big.amount >= 5000) {
    const cat = catMap.get(big.category_id);
    if (!cat || (cat.key !== 'rent' && cat.key !== 'emi')) {
      add({ id: 'largest', tone: 'info', icon: 'receipt_long', title: `Largest spend: ${money(big.amount)}`, body: `${big.merchant} on ${fmtDayMonth(big.date)}${cat ? ` · ${cat.name}` : ''}.`, impact: 1 });
    }
  }

  // 15. Cut-back simulation for the biggest discretionary category
  const wants = D.breakdown.filter((r) => r.cat && r.cat.bucket === 'wants').sort((a, b) => b.value - a.value)[0];
  if (wants && wants.value > 1500) {
    const yearly = (wants.value / Math.max(progress.frac, 0.3)) * 12 * 0.5;
    const goal = goals.find((g) => goalInfo(g, D.today).remaining <= yearly && goalInfo(g, D.today).remaining > 0);
    add({
      id: 'cutback', tone: 'tip', icon: 'content_cut',
      title: `Halving ${wants.name} saves ~${money(yearly, { compact: true })}/year`,
      body: goal ? `That alone would fully fund "${goal.name}".` : 'Try the what-if simulator in Insights to see the impact on your goals.',
      action: { label: 'Simulate', href: '/insights' }, impact: yearly / 12,
    });
  }

  return out.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || b.impact - a.impact);
}

function shortName(name) {
  return name.split('&')[0].trim().toLowerCase();
}
