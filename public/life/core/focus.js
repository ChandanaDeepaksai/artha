// Artha Focus — daily habits (manual + auto-completed from Artha Health and Artha Money),
// streak maths, Pomodoro focus metrics, and cross-app correlation insights (sleep × spending × workouts × trading). Pure.
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/**
 * Evaluate live auto-habits for `dateIso` straight from Artha Health & Artha Money data!
 * Each returns { key, title, source, icon, done, detail }.
 */
export function evaluateAutoHabits(dateIso, bridge = {}) {
  const h = bridge.health || {};
  const m = bridge.money || {};
  const day = (h.daily || []).find((x) => x.date === dateIso) || {};
  const stepsGoal = Number((h.profile && h.profile.stepsGoal) || 8000);
  const steps = Number(day.steps) || 0;

  const foodsToday = (h.foods || []).filter((f) => f.date === dateIso);
  const proteinToday = foodsToday.reduce((a, f) => a + (Number(f.protein) || 0), 0);
  const lastBody = (h.body || []).slice(-1)[0] || {};
  const kg = Number(lastBody.kg || lastBody.weight_kg || (h.profile && h.profile.startKg) || 75);
  const proteinMin = Math.round(kg * 0.83);

  const workedOut = (h.workouts || []).some((w) => w.date === dateIso);

  const activeMeds = (h.meds || []).filter((x) => x.active !== false);
  const takenToday = (h.medLogs || []).filter((l) => l.date === dateIso && l.status === 'taken');
  const medsDone = activeMeds.length > 0 && takenToday.length >= activeMeds.length;

  const txToday = (m.transactions || []).filter((t) => t.date === dateIso && t.type === 'expense');
  const deliveryToday = txToday.filter((t) => /swiggy|zomato|eatsure|dominos|blinkit.*snack|kfc|mcdonald/i.test(`${t.merchant || ''} ${t.note || t.notes || ''}`));
  const spendToday = txToday.reduce((a, t) => a + (Number(t.amount) || 0), 0);

  return [
    { key: 'auto_steps', title: `Walk ${stepsGoal.toLocaleString('en-IN')} steps`, source: 'Health', icon: 'directions_walk', done: steps >= stepsGoal, detail: `${steps.toLocaleString('en-IN')} / ${stepsGoal.toLocaleString('en-IN')} steps` },
    { key: 'auto_protein', title: `Hit minimum protein (${proteinMin} g+)`, source: 'Health', icon: 'egg', done: proteinToday >= proteinMin, detail: `${Math.round(proteinToday)} g logged today` },
    { key: 'auto_gym', title: 'Complete a workout', source: 'Health', icon: 'fitness_center', done: workedOut, detail: workedOut ? 'Workout logged today' : 'No session logged yet' },
    ...(activeMeds.length ? [{ key: 'auto_meds', title: 'Take all medicines on time', source: 'Health', icon: 'medication', done: medsDone, detail: `${takenToday.length} of ${activeMeds.length} doses taken` }] : []),
    { key: 'auto_nodelivery', title: 'Zero food-delivery day', source: 'Money', icon: 'no_meals', done: deliveryToday.length === 0, detail: deliveryToday.length === 0 ? 'Clean so far today' : `${deliveryToday.length} order${deliveryToday.length > 1 ? 's' : ''} (₹${Math.round(deliveryToday.reduce((a, x) => a + Number(x.amount || 0), 0))})` },
    { key: 'auto_spend', title: 'Stay under ₹1,500 daily spend', source: 'Money', icon: 'savings', done: spendToday <= 1500, detail: `₹${Math.round(spendToday).toLocaleString('en-IN')} spent today` },
  ];
}

/** Current & best streak for a habit given its completed ISO date array. */
export function habitStreak(dates = [], todayIso = new Date().toISOString().slice(0, 10)) {
  const set = new Set(dates || []);
  let current = 0;
  let cursor = set.has(todayIso) ? todayIso : addDays(todayIso, -1);
  while (set.has(cursor)) { current += 1; cursor = addDays(cursor, -1); }
  const sorted = [...set].sort();
  let best = 0;
  let run = 0;
  let prev = null;
  for (const d of sorted) {
    if (prev && addDays(prev, 1) === d) run += 1;
    else run = 1;
    if (run > best) best = run;
    prev = d;
  }
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(todayIso, i - 6);
    return { date: d, done: set.has(d) };
  });
  return { current, best, last7 };
}

/**
 * Cross-app correlation engine: combines Health daily sleep/workouts, Money daily/delivery spending,
 * and Trade closed trades by date to surface real behavioural insights!
 */
export function crossAppCorrelations(bridge = {}) {
  const h = bridge.health || {};
  const m = bridge.money || {};
  const tr = bridge.trade || {};
  const insights = [];

  // Map date -> sleepMin, workout, spend, deliverySpend, tradeWins/Count
  const byDate = {};
  const get = (d) => (byDate[d] || (byDate[d] = { sleepMin: null, workout: false, spend: 0, delivery: 0, trades: 0, wins: 0 }));

  for (const d of h.daily || []) if (d && d.date && Number(d.sleep_min) > 0) get(d.date).sleepMin = Number(d.sleep_min);
  for (const w of h.workouts || []) if (w && w.date) get(w.date).workout = true;
  for (const t of m.transactions || []) {
    if (!t || !t.date || t.type !== 'expense') continue;
    const row = get(t.date);
    const amt = Number(t.amount) || 0;
    row.spend += amt;
    if (/swiggy|zomato|eatsure|dominos|kfc|mcdonald|pizza|biryani/i.test(`${t.merchant || ''} ${t.note || t.notes || ''}`)) row.delivery += amt;
  }
  for (const p of tr.plans || []) {
    if (!p || p.status !== 'closed' || !p.closed_at) continue;
    const d = String(p.closed_at).slice(0, 10);
    const row = get(d);
    row.trades += 1;
    if ((Number(p.realized_pnl) || 0) > 0) row.wins += 1;
  }

  const rows = Object.values(byDate);
  const sleepRows = rows.filter((r) => r.sleepMin != null);
  const shortSleep = sleepRows.filter((r) => r.sleepMin < 390); // < 6.5 h
  const goodSleep = sleepRows.filter((r) => r.sleepMin >= 420); // >= 7 h

  if (shortSleep.length >= 2 && goodSleep.length >= 2) {
    const avgDelShort = shortSleep.reduce((a, r) => a + r.delivery, 0) / shortSleep.length;
    const avgDelGood = goodSleep.reduce((a, r) => a + r.delivery, 0) / goodSleep.length;
    if (avgDelShort > avgDelGood + 40) {
      const mult = avgDelGood > 0 ? `${r1(avgDelShort / avgDelGood)}×` : `₹${Math.round(avgDelShort)}/day`;
      insights.push({
        id: 'sleep-delivery',
        tone: 'warn',
        icon: 'bedtime',
        title: 'Short sleep drives food-delivery spend',
        body: `On days with under 6.5 h sleep, food delivery averages ₹${Math.round(avgDelShort)} vs ₹${Math.round(avgDelGood)} after 7 h+ (${mult}).`,
      });
    }
    const wkShort = shortSleep.filter((r) => r.workout).length / shortSleep.length;
    const wkGood = goodSleep.filter((r) => r.workout).length / goodSleep.length;
    if (wkGood > wkShort + 0.1) {
      insights.push({
        id: 'sleep-gym',
        tone: 'pos',
        icon: 'fitness_center',
        title: '7 h+ sleep boosts gym consistency',
        body: `You train on ${Math.round(wkGood * 100)}% of well-rested days vs ${Math.round(wkShort * 100)}% when sleep is under 6.5 h.`,
      });
    }
    const trShort = shortSleep.reduce((a, r) => a + r.trades, 0);
    const trGood = goodSleep.reduce((a, r) => a + r.trades, 0);
    if (trShort >= 2 && trGood >= 2) {
      const wrShort = shortSleep.reduce((a, r) => a + r.wins, 0) / trShort;
      const wrGood = goodSleep.reduce((a, r) => a + r.wins, 0) / trGood;
      if (Math.abs(wrGood - wrShort) >= 0.08) {
        insights.push({
          id: 'sleep-trade',
          tone: wrGood > wrShort ? 'pos' : 'info',
          icon: 'candlestick_chart',
          title: wrGood > wrShort ? 'Better sleep → sharper trading' : 'Sleep vs trading win rate',
          body: `Win rate is ${Math.round(wrGood * 100)}% on 7 h+ sleep days vs ${Math.round(wrShort * 100)}% on short-sleep days.`,
        });
      }
    }
  }

  const gymDays = rows.filter((r) => r.workout);
  const restDays = rows.filter((r) => !r.workout && (r.spend > 0 || r.sleepMin != null));
  if (gymDays.length >= 3 && restDays.length >= 3) {
    const spendGym = gymDays.reduce((a, r) => a + r.spend, 0) / gymDays.length;
    const spendRest = restDays.reduce((a, r) => a + r.spend, 0) / restDays.length;
    if (Math.abs(spendGym - spendRest) > 150) {
      insights.push({
        id: 'gym-spend',
        tone: spendGym < spendRest ? 'pos' : 'info',
        icon: 'insights',
        title: spendGym < spendRest ? 'Gym days are lower-spend days' : 'Spending pattern on training days',
        body: `Daily spend averages ₹${Math.round(spendGym).toLocaleString('en-IN')} on workout days vs ₹${Math.round(spendRest).toLocaleString('en-IN')} on rest days.`,
      });
    }
  }

  return insights;
}

/** Daily focus score (0–100) from habits completed, Pomodoro minutes and tasks done. */
export function focusScore({ habitsDone = 0, habitsTotal = 0, pomoMinutes = 0, tasksDone = 0, tasksTotal = 0 } = {}) {
  const hPart = habitsTotal > 0 ? (habitsDone / habitsTotal) * 55 : 30;
  const pPart = Math.min(25, (pomoMinutes / 90) * 25);
  const tPart = tasksTotal > 0 ? (tasksDone / tasksTotal) * 20 : 15;
  return Math.round(Math.min(100, hPart + pPart + tPart));
}
