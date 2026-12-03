// Health score and weekly report for Artha Health. Pure and deterministic — `today` is passed in; no DOM; safe in Node.
// A summary to motivate, not a medical assessment. Missing data is never punished: parts without enough data are shown as
// "missing" and the score is re-weighted over the parts that do have data.
//
// Guidelines behind each part:
// - Calories within ±10% of the day's target, protein at or above target (targets from nutrition.js: ICMR-NIN 2020 RDA as
//   the floor, ~1.6 g/kg for people who lift — Morton et al. 2018, Br J Sports Med).
// - Training sessions vs the user's planned training days (WHO 2020: muscle-strengthening on ≥ 2 days a week).
// - Sleep 7–9 h for adults (AASM/SRS consensus, Watson et al. 2015).
// - Steps vs the user's goal (default 8,000; benefits plateau ~7,000–10,000/day for adults — Paluch et al., Lancet Public Health 2022).
// - Weight trend moving in the goal's direction at a sustainable pace (≤ ~1% of body weight a week when losing).
// - Medicine doses taken as scheduled.
// Weekly-report extras (only shown with enough data): weekend vs weekday calories (last 2 weeks), resting heart rate vs your
// own previous three weeks, and the medicine dose that is missed most often.
import { addDays } from '../../../js/lib/dates.js';
import { weightStats, dailyTrend } from './weight.js';
import { adherence, dosesForDate, hhmm } from './meds.js';
import { workoutVolume, isTrainingSession, prEvents } from './workouts.js';

export const SCORE_WEIGHTS = { calories: 15, protein: 15, training: 20, sleep: 15, steps: 15, weight: 10, meds: 10 };
const LABELS = { calories: 'Calories', protein: 'Protein', training: 'Training', sleep: 'Sleep', steps: 'Steps', weight: 'Weight trend', meds: 'Medicines' };

const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const int = (n) => Math.round(n).toLocaleString('en-IN');
const hm = (min) => {
  const m = Math.round(min);
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
};
const range = (from, to) => {
  const out = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
};
const kcalTarget = (t) => (Number(t && t.kcal) > 0 ? Number(t.kcal) : null);
const proteinTarget = (t) => {
  const p = t && t.protein;
  const v = p && typeof p === 'object' ? p.target : p;
  return Number(v) > 0 ? Number(v) : null;
};
const sleepOf = (r) => Number(r && (r.sleep_min ?? r.sleepMin)) || 0;
const stepsOf = (r) => Number(r && r.steps) || 0;
const stepsGoalOf = (profile, targets) => Number(profile.stepsGoal) || Number(profile.targets && profile.targets.steps) ||
  Number(targets && targets.steps) || 8000;

function goalDirection(profile, trendNow) {
  if (['lose', 'gain', 'maintain'].includes(profile.goal)) return profile.goal;
  const g = Number(profile.goalKg);
  if (g > 0 && trendNow) return g < trendNow - 0.5 ? 'lose' : g > trendNow + 0.5 ? 'gain' : 'maintain';
  return 'maintain';
}

/** Sleep night score: 7–9.5 h full marks; < 7 h falls to 0 at 5 h; long sleep (> 9.5 h) eases off to 0.6. */
const nightScore = (h) => (h >= 7 && h <= 9.5 ? 1 : h < 7 ? clamp((h - 5) / 2, 0, 1) : Math.max(0.6, 1 - (h - 9.5) * 0.2));

/**
 * 0–100 score for the last 7 days from up to seven parts (calories, protein, training, sleep, steps, weight trend, medicines).
 * Food, steps and medicines use the 7 complete days before today; training and sleep (last night) include today. With
 * `to` (the weekly report) every part covers the same 7 days ending on `to`, so the score agrees with the report's numbers.
 * data = { profile, targets, intakeByDate, body, workouts, daily, meds, medLogs, today, to? }
 * → { score|null, grade, parts: [{ key, label, score|null, max, pct|null, note, missing }], available, from, to }
 */
export function healthScore(data = {}) {
  const { profile = {}, targets = {}, intakeByDate = {}, body = [], workouts = [], daily = [], meds = [], medLogs = [], today, to } = data;
  const end = to || addDays(today, -1);
  const complete = range(addDays(end, -6), end);
  const week = to ? complete : range(addDays(today, -6), today);
  const last = to || today;
  const dailyBy = new Map((daily || []).filter(Boolean).map((r) => [r.date, r]));
  const parts = [];
  const add = (key, frac, note) => parts.push({
    key, label: LABELS[key], score: r1(frac * SCORE_WEIGHTS[key]), max: SCORE_WEIGHTS[key], pct: Math.round(frac * 100), note, missing: false, frac,
  });
  const miss = (key, note) => parts.push({ key, label: LABELS[key], score: null, max: SCORE_WEIGHTS[key], pct: null, note, missing: true });

  const logged = complete.map((d) => intakeByDate[d]).filter((v) => v && Number(v.kcal) > 0);
  const kT = kcalTarget(targets);
  if (!kT) miss('calories', 'Set up your goals to get a calorie target.');
  else if (logged.length < 3) miss('calories', 'Log your meals on at least 3 days to include calories.');
  else {
    const fr = logged.map((v) => {
      const dev = Math.abs(v.kcal - kT) / kT;
      return dev <= 0.1 ? 1 : dev >= 0.3 ? 0 : (0.3 - dev) / 0.2;
    });
    const hit = logged.filter((v) => Math.abs(v.kcal - kT) <= kT * 0.1).length;
    add('calories', mean(fr), `On target (±10%) on ${hit} of ${logged.length} logged days · avg ${int(mean(logged.map((v) => v.kcal)))} vs ${int(kT)} kcal.`);
  }
  const pT = proteinTarget(targets);
  if (!pT) miss('protein', 'Set up your goals to get a protein target.');
  else if (logged.length < 3) miss('protein', 'Log your meals on at least 3 days to include protein.');
  else {
    const fr = logged.map((v) => clamp(((Number(v.protein) || 0) / pT - 0.5) / 0.5, 0, 1));
    const hit = logged.filter((v) => (Number(v.protein) || 0) >= pT).length;
    const avgP = Math.round(mean(logged.map((v) => Number(v.protein) || 0)));
    add('protein', mean(fr), `Hit ${Math.round(pT)} g on ${hit} of ${logged.length} logged days · avg ${avgP} g.`);
  }

  const goalDays = Number(profile.trainingDays);
  const everTrained = (workouts || []).some(isTrainingSession);
  if (profile.trainingDays !== undefined && profile.trainingDays !== null && goalDays === 0) miss('training', 'No training days planned.');
  else if (!everTrained) miss('training', 'Log a workout to include training.');
  else {
    const target = clamp(goalDays || 3, 1, 7);
    const sessions = new Set(workouts.filter((w) => isTrainingSession(w) && w.date >= week[0] && w.date <= week[week.length - 1]).map((w) => w.date)).size;
    add('training', Math.min(1, sessions / target), `${sessions} of ${target} planned sessions in the last 7 days.`);
  }

  const nights = week.map((d) => sleepOf(dailyBy.get(d))).filter((m) => m > 0);
  const sleepGoal = Number(profile.sleepGoalH) || 8;
  if (nights.length < 3) miss('sleep', 'Connect a sleep tracker or log sleep on 3+ nights to include sleep.');
  else {
    add('sleep', mean(nights.map((m) => nightScore(m / 60))), `Avg ${hm(mean(nights))} a night (your goal ${sleepGoal} h; 7–9 h is healthy for adults).`);
  }

  const steps = complete.map((d) => stepsOf(dailyBy.get(d))).filter((s) => s > 0);
  const stepsGoal = stepsGoalOf(profile, targets);
  if (steps.length < 3) miss('steps', 'Connect your phone or watch to include steps.');
  else add('steps', Math.min(1, mean(steps) / stepsGoal), `Avg ${int(mean(steps))} steps a day vs your ${int(stepsGoal)} goal.`);

  const ws = weightStats(body, { today: last, goalKg: profile.goalKg });
  if (ws.ratePerWeek === null) miss('weight', 'Weigh in a few times a week for 2 weeks to include your weight trend.');
  else {
    const dir = goalDirection(profile, ws.trendNow);
    const rate = ws.ratePerWeek;
    const fast = ws.trendNow ? Math.abs(rate) / ws.trendNow > 0.01 : false;
    let frac;
    let note;
    if (dir === 'lose') {
      frac = rate <= -0.1 ? (fast ? 0.7 : 1) : rate < 0.1 ? 0.5 : 0.2;
      note = rate <= -0.1
        ? `Losing ${Math.abs(rate)} kg a week${fast ? ' — faster than ~1% of body weight a week; eat a little more to protect muscle' : ' — steady'}.`
        : rate < 0.1 ? 'Weight trend is flat this fortnight.' : `Trend is up ${rate} kg a week while your goal is to lose.`;
    } else if (dir === 'gain') {
      frac = rate >= 0.1 ? (rate > 0.5 ? 0.7 : 1) : rate > -0.1 ? 0.5 : 0.2;
      note = rate >= 0.1 ? `Gaining ${rate} kg a week${rate > 0.5 ? ' — faster than ~0.5 kg a week adds more fat than muscle' : ' — steady'}.`
        : rate > -0.1 ? 'Weight trend is flat — eat a little more to gain.' : `Trend is down ${Math.abs(rate)} kg a week while your goal is to gain.`;
    } else {
      frac = Math.abs(rate) <= 0.2 ? 1 : Math.abs(rate) <= 0.4 ? 0.6 : 0.3;
      note = Math.abs(rate) <= 0.2 ? 'Weight is stable — right where you want it.'
        : `Weight is moving ${rate > 0 ? 'up' : 'down'} ${Math.abs(rate)} kg a week.`;
    }
    add('weight', frac, note);
  }

  const ad = adherence(meds, medLogs, { from: complete[0], to: complete[complete.length - 1] });
  if (!ad.scheduled) miss('meds', 'No medicines scheduled.');
  else add('meds', ad.pct / 100, `Took ${ad.taken} of ${ad.scheduled} scheduled doses (${ad.pct}%).`);

  const have = parts.filter((p) => !p.missing);
  const max = have.reduce((a, p) => a + p.max, 0);
  const score = max ? Math.round((have.reduce((a, p) => a + p.frac * p.max, 0) / max) * 100) : null;
  for (const p of parts) delete p.frac;
  const grade = score === null ? null : score >= 80 ? 'great' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'needs work';
  return { score, grade, parts, available: have.length, from: complete[0], to: last };
}

function trendAt(series, date) {
  let v = null;
  for (const p of series) {
    if (p.date > date) break;
    v = p.trend;
  }
  return v;
}

function period(data, from, to) {
  const { targets = {}, intakeByDate = {}, body = [], workouts = [], daily = [], meds = [], medLogs = [] } = data;
  const days = range(from, to);
  const logged = days.map((d) => intakeByDate[d]).filter((v) => v && Number(v.kcal) > 0);
  const kT = kcalTarget(targets);
  const pT = proteinTarget(targets);
  const inRange = (workouts || []).filter((w) => w && w.date >= from && w.date <= to);
  const train = inRange.filter(isTrainingSession);
  let cardioMin = 0;
  let sets = 0;
  for (const w of inRange) {
    const v = workoutVolume(w);
    if (isTrainingSession(w)) sets += v.sets;
    cardioMin += v.cardioMin || (!isTrainingSession(w) ? Number(w.duration_min) || 0 : 0);
  }
  const dailyBy = new Map((daily || []).filter(Boolean).map((r) => [r.date, r]));
  const sleep = days.map((d) => sleepOf(dailyBy.get(d))).filter((m) => m > 0);
  const steps = days.map((d) => stepsOf(dailyBy.get(d))).filter((s) => s > 0);
  const ad = adherence(meds, medLogs, { from, to });
  const series = dailyTrend(body);
  const recent = series.some((p) => !p.interpolated && p.date >= addDays(from, -3) && p.date <= to);
  const a = trendAt(series, addDays(from, -1));
  const b = trendAt(series, to);
  return {
    weightChange: recent && a !== null && b !== null ? r2(b - a) : null,
    trendKg: b,
    avgKcal: logged.length ? Math.round(mean(logged.map((v) => Number(v.kcal)))) : null,
    avgProtein: logged.length ? Math.round(mean(logged.map((v) => Number(v.protein) || 0))) : null,
    loggedDays: logged.length,
    proteinDays: pT ? logged.filter((v) => (Number(v.protein) || 0) >= pT).length : 0,
    kcalDays: kT ? logged.filter((v) => Math.abs(v.kcal - kT) <= kT * 0.1).length : 0,
    overDays: kT ? logged.filter((v) => v.kcal > kT * 1.1).length : 0,
    underDays: kT ? logged.filter((v) => v.kcal < kT * 0.9).length : 0,
    workouts: new Set(train.map((w) => w.date)).size,
    sets,
    cardioMin: Math.round(cardioMin),
    avgSleepMin: sleep.length ? Math.round(mean(sleep)) : null,
    avgSteps: steps.length ? Math.round(mean(steps)) : null,
    adherencePct: ad.pct,
    missedDoses: ad.scheduled - ad.taken,
  };
}

const isWeekend = (d) => new Date(`${d}T12:00:00Z`).getUTCDay() % 6 === 0; // Sunday 0, Saturday 6
/** '13:30' → '1:30 pm' */
const clock12 = (t) => {
  const h = Number(String(t).slice(0, 2));
  return `${h % 12 || 12}:${String(t).slice(3, 5)} ${h < 12 ? 'am' : 'pm'}`;
};

/**
 * Weekend vs weekday eating over the 14 days ending `to`: average logged calories on Saturdays and Sundays vs Monday–Friday.
 * → { weekend, weekday, gap, weekendDays, weekdayDays } | null (needs ≥ 2 logged weekend days and ≥ 4 logged weekdays).
 */
export function weekendGap(intakeByDate = {}, to) {
  if (!to) return null;
  const end = [];
  const work = [];
  for (const d of range(addDays(to, -13), to)) {
    const kcal = Number(intakeByDate && intakeByDate[d] && intakeByDate[d].kcal);
    if (kcal > 0) (isWeekend(d) ? end : work).push(kcal);
  }
  if (end.length < 2 || work.length < 4) return null;
  const weekend = Math.round(mean(end));
  const weekday = Math.round(mean(work));
  return { weekend, weekday, gap: weekend - weekday, weekendDays: end.length, weekdayDays: work.length };
}

/**
 * Resting heart rate in the 7 days ending `to` vs your own usual (the 21 days before), from Health Connect / Apple Health.
 * → { avg, usual, change } in bpm (1 dp) | null (needs ≥ 3 readings this week and ≥ 7 before).
 */
export function restingHrChange(daily = [], to) {
  if (!to) return null;
  const by = new Map((daily || []).filter(Boolean).map((r) => [r.date, Number(r.resting_hr ?? r.restingHr) || 0]));
  const pick = (from, until) => range(from, until).map((d) => by.get(d) || 0).filter((v) => v >= 25 && v <= 150);
  const week = pick(addDays(to, -6), to);
  const before = pick(addDays(to, -27), addDays(to, -7));
  if (week.length < 3 || before.length < 7) return null;
  return { avg: r1(mean(week)), usual: r1(mean(before)), change: r1(mean(week) - mean(before)) };
}

/**
 * The scheduled dose (medicine + time) most often left unmarked — neither Taken nor Skipped — between from and to.
 * → { medId, name, time, missed, scheduled } | null (null unless some dose was missed at least twice).
 */
export function mostMissedDose(meds = [], medLogs = [], from, to) {
  if (!from || !to) return null;
  const marked = new Set((medLogs || []).filter(Boolean).map((l) => `${l.med_id ?? l.medId}|${l.date}|${hhmm(l.time)}`));
  const by = new Map();
  for (const d of range(from, to)) {
    for (const dose of dosesForDate(meds, d)) {
      const k = `${dose.medId}|${dose.time}`;
      const b = by.get(k) || { medId: dose.medId, name: dose.name, time: dose.time, missed: 0, scheduled: 0 };
      b.scheduled += 1;
      if (!marked.has(`${dose.medId}|${d}|${dose.time}`)) b.missed += 1;
      by.set(k, b);
    }
  }
  const worst = [...by.values()].sort((a, b) => b.missed - a.missed || b.missed / b.scheduled - a.missed / a.scheduled)[0];
  return worst && worst.missed >= 2 ? worst : null;
}

/**
 * Last 7 complete days (to = data.to or yesterday) vs the 7 before, with plain-words highlights and things to watch.
 * → { from, to, weightChange, avgKcal, avgProtein, loggedDays, proteinDays, kcalDays, overDays, underDays, workouts, sets, cardioMin,
 *     avgSleepMin, avgSteps, adherencePct, missedDoses, prs, prev: {...same numbers}, weekend, restingHr, missedDose, highlights: [], watch: [] }
 * missedDoses = scheduled doses not marked taken (missed or skipped); weekend / restingHr / missedDose: see the helpers above.
 */
export function weeklyReport(data = {}) {
  const { profile = {}, targets = {}, workouts = [], today } = data;
  const to = data.to || addDays(today, -1);
  const from = addDays(to, -6);
  const cur = period(data, from, to);
  const prev = period(data, addDays(from, -7), addDays(from, -1));
  const prs = prEvents(workouts, { from, to });
  const kT = kcalTarget(targets);
  const pT = proteinTarget(targets);
  const goalDays = Number(profile.trainingDays) || 0;
  const stepsGoal = stepsGoalOf(profile, targets);
  const dir = goalDirection(profile, cur.trendKg);
  const weekend = weekendGap(data.intakeByDate, to);
  const restingHr = restingHrChange(data.daily, to);
  const missedDose = mostMissedDose(data.meds, data.medLogs, from, to);
  const highlights = [];
  const watch = [];

  if (cur.workouts && goalDays && cur.workouts >= goalDays) highlights.push(`Trained ${cur.workouts} times — you hit your ${goalDays}-day goal.`);
  else if (cur.workouts > prev.workouts) highlights.push(`${cur.workouts} workout${cur.workouts > 1 ? 's' : ''}, up from ${prev.workouts} the week before.`);
  for (const p of prs.slice(0, 2)) {
    highlights.push(p.kind === 'e1rm' || p.kind === 'weight' ? `New personal best: ${p.name} ${r2(p.kg)} kg × ${p.reps}.`
      : p.kind === 'reps' ? `New rep record: ${p.name} × ${p.value}.` : `Longest ${p.name.toLowerCase()} yet: ${p.value} s.`);
  }
  if (pT && cur.loggedDays >= 3 && cur.proteinDays >= Math.max(3, cur.loggedDays - 1)) {
    highlights.push(`Protein target met on ${cur.proteinDays} of ${cur.loggedDays} logged days.`);
  }
  if (kT && cur.loggedDays >= 3 && cur.kcalDays >= Math.max(3, cur.loggedDays - 2)) highlights.push(`Calories on target on ${cur.kcalDays} days.`);
  if (cur.weightChange !== null) {
    const c = cur.weightChange;
    if (dir === 'lose' && c <= -0.1) highlights.push(`Weight trend down ${Math.abs(c)} kg this week — steady progress.`);
    if (dir === 'gain' && c >= 0.1) highlights.push(`Weight trend up ${c} kg this week — on the way to your goal.`);
    if (dir === 'maintain' && Math.abs(c) < 0.3) highlights.push('Weight held steady this week.');
  }
  // 7–9 h is the adult range (AASM/SRS): a 10-hour average isn't "right in" it.
  if (cur.avgSleepMin !== null && cur.avgSleepMin >= 420 && cur.avgSleepMin <= 540) {
    highlights.push(`Slept ${hm(cur.avgSleepMin)} on average — right in the healthy 7–9 h range.`);
  } else if (cur.avgSleepMin !== null && cur.avgSleepMin < 420 && prev.avgSleepMin !== null && cur.avgSleepMin - prev.avgSleepMin >= 20) {
    highlights.push(`Sleep up ${Math.round(cur.avgSleepMin - prev.avgSleepMin)} min a night vs last week.`);
  }
  if (cur.avgSteps !== null && cur.avgSteps >= stepsGoal) highlights.push(`Averaged ${int(cur.avgSteps)} steps — above your ${int(stepsGoal)} goal.`);
  if (restingHr && restingHr.change <= -3) {
    highlights.push(`Resting heart rate ${int(restingHr.avg)} bpm, ${int(-restingHr.change)} below your usual ${int(restingHr.usual)} — ` +
      'often a sign of improving fitness.');
  }
  if (cur.adherencePct !== null && cur.adherencePct >= 90) highlights.push(`Took ${cur.adherencePct}% of medicine doses as scheduled.`);

  if (!cur.loggedDays) watch.push('No food logged this week — log a few days to see your calories and protein here.');
  else if (cur.loggedDays < 4) watch.push(`Food logged on only ${cur.loggedDays} of 7 days — the nutrition numbers are rough.`);
  if (pT && cur.loggedDays >= 3 && cur.proteinDays <= cur.loggedDays / 2) {
    watch.push(`Protein short on ${cur.loggedDays - cur.proteinDays} of ${cur.loggedDays} days (avg ${cur.avgProtein} g vs ${Math.round(pT)} g) — ` +
      'add a protein food to each meal.');
  }
  if (kT && dir !== 'gain' && cur.overDays >= 3) watch.push(`Calories over target on ${cur.overDays} days.`);
  if (kT && dir === 'gain' && cur.underDays >= 3) watch.push(`Calories under target on ${cur.underDays} days — hard to gain without eating enough.`);
  // Weekend eating: only when the weekends are clearly higher and (with a target) above it — the classic "5 good days, 2 big ones".
  if (weekend && dir !== 'gain' && weekend.gap >= 300 && (!kT || weekend.weekend > kT * 1.1)) {
    watch.push(`Weekends ran about ${int(weekend.gap)} kcal a day above weekdays (${int(weekend.weekend)} vs ${int(weekend.weekday)} kcal, last 2 weeks) — ` +
      'planning Saturday’s and Sunday’s meals keeps that in check.');
  }
  if (goalDays && cur.workouts < goalDays) {
    watch.push(cur.workouts ? `${cur.workouts} of ${goalDays} planned workouts — book the next one in your calendar.`
      : 'No workouts this week — even one short session keeps the habit going.');
  }
  if (cur.avgSleepMin !== null && cur.avgSleepMin < 420) {
    watch.push(`Sleep averaged ${hm(cur.avgSleepMin)} — under 7 h makes hunger, recovery and mood harder.`);
  }
  if (restingHr && restingHr.change >= 5) {
    watch.push(`Resting heart rate averaged ${int(restingHr.avg)} bpm, ${int(restingHr.change)} above your usual ${int(restingHr.usual)} — short sleep, ` +
      'stress, a cold or hard training can raise it, so an easier few days may help. If it stays high and you feel unwell, talk to a doctor.');
  }
  if (cur.avgSteps !== null && cur.avgSteps < stepsGoal * 0.7) {
    watch.push(`Steps averaged ${int(cur.avgSteps)} — a 15-minute walk after a meal adds about 1,500–2,000.`);
  }
  if (cur.adherencePct !== null && cur.adherencePct < 80) {
    watch.push(`${cur.missedDoses} medicine dose${cur.missedDoses === 1 ? '' : 's'} missed or skipped (${cur.adherencePct}% taken)` +
      `${missedDose ? ` — most often ${missedDose.name} at ${clock12(missedDose.time)}` : ''}.`);
  } else if (missedDose && missedDose.missed >= 3) {
    watch.push(`${missedDose.name} at ${clock12(missedDose.time)} wasn’t marked taken on ${missedDose.missed} of ${missedDose.scheduled} days — ` +
      'a phone reminder or keeping it where you’ll see it helps.');
  }
  if (cur.weightChange !== null) {
    const c = cur.weightChange;
    if (dir === 'lose' && c >= 0.3) watch.push(`Weight trend up ${c} kg this week while your goal is to lose — check portions and snacks.`);
    if (dir === 'gain' && c <= -0.3) watch.push(`Weight trend down ${Math.abs(c)} kg this week while your goal is to gain — add a snack.`);
  }
  return { from, to, ...cur, prs, prev, weekend, restingHr, missedDose, highlights, watch };
}
