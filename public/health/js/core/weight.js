// Body-weight engine for Artha Health: one reading per day, an exponentially smoothed trend line (like The Hacker's Diet),
// weekly rate, projection to goal, plateau detection, BMI and an "adaptive TDEE" (what you actually burn, from food logs +
// weight change). Pure and deterministic — `today` is passed in; no DOM; safe in Node. Estimates, not medical advice.
//
// Sources:
// - Trend: exponentially weighted moving average with α = 0.1 (John Walker, "The Hacker's Diet", 1991). Missing days are
//   filled by linear interpolation between readings before smoothing, so weekly weighers get a trend in calendar time.
// - Energy density of weight change ≈ 7,700 kcal per kg (the classic 3,500 kcal/lb, Wishnofsky 1958; real-world change is
//   less linear — Hall 2008 — which is why the adaptive estimate is refreshed continuously and labelled with a confidence).
// - BMI cut-offs for Asian Indians: normal 18.5–22.9, overweight 23–24.9, obese ≥ 25 (WHO expert consultation, Lancet
//   2004; Misra et al., JAPI 2009 consensus) — lower than the global 25/30 because risk rises at lower BMI.
import { addDays, diffDays } from '../../../js/lib/dates.js';

export const KCAL_PER_KG = 7700;
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/** Least-squares slope of ys against xs (per x unit); 0 when undefined. */
function slope(xs, ys) {
  const n = xs.length;
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    den += (xs[i] - mx) ** 2;
  }
  return den ? num / den : 0;
}

/**
 * One reading per day → [{ date, kg }] (sorted). Several readings on a day: the first one (morning) when every reading has a
 * time (`time`, `at`, `taken_at` or `created_at`), otherwise their average.
 */
export function dailyWeights(entries) {
  const by = new Map();
  for (const e of entries || []) {
    const kg = Number(e && (e.kg ?? e.weightKg));
    if (!e || !e.date || !(kg > 0) || kg > 500) continue;
    const date = String(e.date).slice(0, 10);
    const at = e.time || e.at || e.taken_at || e.created_at || null;
    (by.get(date) || by.set(date, []).get(date)).push({ kg, at: at ? String(at) : null });
  }
  return [...by.entries()].map(([date, xs]) => {
    const kg = xs.length > 1 && xs.every((x) => x.at) ? [...xs].sort((a, b) => (a.at < b.at ? -1 : 1))[0].kg
      : xs.reduce((a, b) => a + b.kg, 0) / xs.length;
    return { date, kg: r2(kg) };
  }).sort(byDate);
}

/**
 * Trend for every calendar day from the first to the last reading: [{ date, kg|null, trend, interpolated }].
 * Gaps are filled by straight-line interpolation before smoothing (kg null on those days).
 */
export function dailyTrend(entries, { alpha = 0.1 } = {}) {
  const pts = dailyWeights(entries);
  const out = [];
  let t = null;
  pts.forEach((p, i) => {
    if (i === 0) {
      t = p.kg;
      out.push({ date: p.date, kg: p.kg, trend: t, interpolated: false });
      return;
    }
    const prev = pts[i - 1];
    const gap = diffDays(prev.date, p.date);
    for (let d = 1; d <= gap; d++) {
      t += alpha * (prev.kg + ((p.kg - prev.kg) * d) / gap - t);
      out.push(d === gap ? { date: p.date, kg: p.kg, trend: t, interpolated: false } : { date: addDays(prev.date, d), kg: null, trend: t, interpolated: true });
    }
  });
  return out.map((o) => ({ ...o, trend: r2(o.trend) }));
}

/** Body rows (with kg) → [{ date, kg, trend }], one point per day that has a reading. */
export function trend(entries, { alpha = 0.1 } = {}) {
  return dailyTrend(entries, { alpha }).filter((p) => !p.interpolated).map(({ date, kg, trend: t }) => ({ date, kg, trend: t }));
}

/** BMI band with Asian-Indian cut-offs. */
export function bmiCategory(bmi) {
  if (!(bmi > 0)) return null;
  return bmi < 18.5 ? 'underweight' : bmi < 23 ? 'normal' : bmi < 25 ? 'overweight' : 'obese';
}

const rateOver = (series, days) => {
  const tail = series.slice(-days - 1);
  return slope(tail.map((_, i) => i), tail.map((p) => p.trend)) * 7;
};

/**
 * Weight summary as of `today` (readings after today are ignored).
 * → { latest: { date, kg }|null, trendNow, change7, change30, ratePerWeek, projection: { date, weeks }|null, plateau, plateauWeeks,
 *     bmi, bmiCategory, toGoal, direction: 'down'|'up'|'flat'|null, daysSinceLast, points }
 * change7/change30 compare the trend at the last reading with the trend 7/30 days earlier (null if the data doesn't reach back).
 * ratePerWeek = regression slope of the daily trend over the last 14–28 days (null with < 14 days of data).
 * projection only when the trend is moving toward goalKg (≥ 0.05 kg/week, ≤ 3 years); { weeks: 0 } once within 0.25 kg.
 * plateau = |rate| < 0.1 kg/week over the last 3+ weeks.
 */
export function weightStats(entries, { today, goalKg, heightCm } = {}) {
  const rows = (entries || []).filter((e) => e && e.date && (!today || String(e.date).slice(0, 10) <= today));
  const series = dailyTrend(rows);
  const empty = { latest: null, trendNow: null, change7: null, change30: null, ratePerWeek: null, projection: null, plateau: false, plateauWeeks: 0,
    bmi: null, bmiCategory: null, toGoal: null, direction: null, daysSinceLast: null, points: 0 };
  if (!series.length) return empty;
  const last = series[series.length - 1];
  const first = series[0];
  const span = diffDays(first.date, last.date);
  const trendNow = last.trend;
  const at = (back) => {
    const i = series.length - 1 - back;
    return i >= 0 ? series[i].trend : null;
  };
  const ch = (back) => (at(back) === null ? null : r2(trendNow - at(back)));
  const ratePerWeek = span >= 14 ? r2(rateOver(series, Math.min(28, span))) : null;
  let plateauWeeks = 0;
  for (let w = 3; w <= 12 && span >= 7 * w; w++) {
    if (Math.abs(rateOver(series, 7 * w)) < 0.1) plateauWeeks = w;
    else break;
  }
  const goal = Number(goalKg) > 0 ? Number(goalKg) : null;
  const anchor = today || last.date;
  let projection = null;
  if (goal !== null && ratePerWeek !== null) {
    const diff = goal - trendNow;
    if (Math.abs(diff) < 0.25) projection = { date: anchor, weeks: 0 };
    else if (Math.sign(diff) === Math.sign(ratePerWeek) && Math.abs(ratePerWeek) >= 0.05) {
      const weeks = diff / ratePerWeek;
      if (weeks <= 156) projection = { date: addDays(anchor, Math.round(weeks * 7)), weeks: r1(weeks) };
    }
  }
  const h = Number(heightCm) / 100;
  const bmi = h > 0.5 ? r1(trendNow / (h * h)) : null;
  return {
    latest: { date: last.date, kg: last.kg }, trendNow, change7: ch(7), change30: ch(30), ratePerWeek, projection,
    plateau: plateauWeeks >= 3, plateauWeeks, bmi, bmiCategory: bmiCategory(bmi), toGoal: goal !== null ? r2(goal - trendNow) : null,
    direction: ratePerWeek === null ? null : ratePerWeek <= -0.1 ? 'down' : ratePerWeek >= 0.1 ? 'up' : 'flat',
    daysSinceLast: today ? diffDays(last.date, today) : 0, points: series.filter((p) => !p.interpolated).length,
  };
}

/**
 * What you really burn per day, from what you ate and how your weight moved (the method used by apps like MacroFactor):
 *   TDEE = average logged intake − (trend change in kg × 7,700 kcal/kg ÷ days)
 * over the `days` (default 21, ≥ 7) complete days before `today`. The trend change is the least-squares fit through the
 * weigh-ins in the window (immune to the EWMA's lag), so a known deficit is recovered accurately.
 * confidence: 'high' (≥ 21 days, ≥ 90% of days logged, weigh-ins on ≥ 50% of days), 'medium' (≥ 14 days, ≥ 80% logged,
 * weigh-ins ≥ 2 a week), else 'low'. null when there's too little data (< 7 logged days or < 3 weigh-ins over < 7 days).
 * → { tdee, confidence, days, avgIntake, trendChangeKg, loggedDays, weighIns, ratePerWeek, from, to, note }|null
 */
export function adaptiveTdee({ weights, intakeByDate, today, days = 21 } = {}) {
  if (!today) return null;
  const n = Math.max(7, Math.round(Number(days) || 21));
  const to = addDays(today, -1);
  const from = addDays(to, -(n - 1));
  let logged = 0;
  let sum = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const v = intakeByDate ? intakeByDate[d] : null;
    const kcal = Number(v && typeof v === 'object' ? v.kcal : v);
    if (kcal > 0) {
      logged++;
      sum += kcal;
    }
  }
  const pts = dailyWeights(weights).filter((p) => p.date >= from && p.date <= to);
  if (logged < 7 || pts.length < 3 || diffDays(pts[0].date, pts[pts.length - 1].date) < 7) return null;
  const perDay = slope(pts.map((p) => diffDays(from, p.date)), pts.map((p) => p.kg));
  const trendChangeKg = perDay * n;
  const avgIntake = sum / logged;
  const raw = avgIntake - (trendChangeKg * KCAL_PER_KG) / n;
  if (raw < 800 || raw > 7000) return null;
  const loggedPct = logged / n;
  const weighPct = pts.length / n;
  let confidence = n >= 21 && loggedPct >= 0.9 && weighPct >= 0.5 ? 'high' : n >= 14 && loggedPct >= 0.8 && weighPct >= 2 / 7 ? 'medium' : 'low';
  if (raw < 1200 || raw > 4500) confidence = 'low';
  const tdee = Math.round(raw / 10) * 10;
  const moved = Math.abs(trendChangeKg) < 0.05 ? 'stayed about the same' : `${trendChangeKg < 0 ? 'fell' : 'rose'} ${Math.abs(r1(trendChangeKg))} kg`;
  return {
    tdee, confidence, days: n, avgIntake: Math.round(avgIntake), trendChangeKg: r2(trendChangeKg), loggedDays: logged, weighIns: pts.length,
    ratePerWeek: r2(perDay * 7), from, to,
    note: `Food logged on ${logged} of ${n} days (avg ${Math.round(avgIntake)} kcal) and ${pts.length} weigh-ins: your weight ${moved}, ` +
      `so you burn about ${tdee} kcal a day. Estimate — it sharpens as you keep logging.`,
  };
}
