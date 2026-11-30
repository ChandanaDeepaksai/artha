// Morning briefing and medicine reminders for /api/health (Telegram, opt-in). Pure composition from the user's own rows:
// today's doses, yesterday's food against the target, the weight trend, yesterday's steps / sleep, today's training
// day (from the split and the last session) and refills. Plain text (no Markdown), short, and the briefing always ends
// with "not medical advice". No I/O.
import { isObj, arr, round, text, num, rangeNum, isoDate, addDays, weekdayOf, dayNumber, hhmm, minutesOf, localNow } from './health-util.js';

/** health_meds.with_food → words for messages ('any' / null say nothing). */
export const FOOD_TIMING = { empty: 'on an empty stomach', before: 'before food', with: 'with food', after: 'after food' };
export const timingOf = (v) => (v === true ? FOOD_TIMING.with : FOOD_TIMING[String(v ?? '').toLowerCase()] || '');

/** Training-day rotation per split; `re` recognises a past session's title. */
export const SPLIT_DAYS = {
  ppl: [
    { label: 'Push day', muscles: 'chest, shoulders, triceps', re: /\bpush|chest|shoulder|tricep/i },
    { label: 'Pull day', muscles: 'back, biceps', re: /\bpull|back|bicep|\brows?\b/i },
    { label: 'Leg day', muscles: 'quads, hamstrings, glutes, calves', re: /\blegs?\b|squat|lower|glute|hamstring|quad/i },
  ],
  upper_lower: [
    { label: 'Upper body', muscles: 'chest, back, shoulders, arms', re: /upper|chest|shoulder|\barms?\b/i },
    { label: 'Lower body', muscles: 'quads, hamstrings, glutes, calves', re: /lower|\blegs?\b|squat|glute|hamstring/i },
  ],
  full_body: [{ label: 'Full body', muscles: 'all major muscle groups', re: /full|total/i }],
  bro: [
    { label: 'Chest day', muscles: 'chest', re: /chest/i },
    { label: 'Back day', muscles: 'back', re: /back/i },
    { label: 'Shoulder day', muscles: 'shoulders', re: /shoulder|delt/i },
    { label: 'Leg day', muscles: 'legs', re: /\blegs?\b|squat/i },
    { label: 'Arm day', muscles: 'biceps, triceps', re: /\barms?\b|bicep|tricep/i },
  ],
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayTitle = (date) => `${WEEKDAYS[weekdayOf(date)]}, ${Number(date.slice(8, 10))} ${MONTHS[Number(date.slice(5, 7)) - 1]}`;
export const fmtInt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const signed = (n) => (n > 0 ? `+${n.toFixed(1)}` : n < 0 ? `−${Math.abs(n).toFixed(1)}` : '±0.0');
const sleepText = (min) => { const h = Math.floor(min / 60); const m = Math.round(min % 60); return m ? `${h} h ${m} min` : `${h} h`; };
const dateOf = (v) => isoDate(String(v ?? '').slice(0, 10));

// ---------------------------------------------------------------- doses

/** Scheduled doses of active medicines on `date`: [{ medId, name, dose, time, timing }] sorted by time. */
export function dosesOn(meds, date) {
  const wd = weekdayOf(date);
  const out = [];
  for (const m of arr(meds)) {
    if (!isObj(m) || !m.id || m.active === false) continue;
    const start = dateOf(m.start_date);
    const end = dateOf(m.end_date);
    if ((start && date < start) || (end && date > end)) continue;
    const days = arr(m.days).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
    if (days.length && !days.includes(wd)) continue; // no days set = every day
    for (const time of new Set(arr(m.times).map(hhmm).filter(Boolean))) {
      out.push({ medId: String(m.id), name: text(m.name, 60) || 'Medicine', dose: text(m.dose, 40), time, timing: timingOf(m.with_food) });
    }
  }
  return out.sort((a, b) => a.time.localeCompare(b.time) || a.name.localeCompare(b.name));
}

/**
 * Doses scheduled in the last `windowMin` minutes (wall clock in `tz`, across midnight) that have no taken / skipped
 * log: [{ …dose, date }].
 */
export function dueDoses(meds, logs, { now, tz, windowMin = 10 }) {
  const local = localNow(now, tz);
  const nowAbs = dayNumber(local.date) * 1440 + local.minutes;
  const logged = new Set(arr(logs).filter(isObj).map((l) => `${l.med_id}|${dateOf(l.date)}|${hhmm(l.time)}`));
  const out = [];
  for (const date of [addDays(local.date, -1), local.date]) {
    for (const d of dosesOn(meds, date)) {
      const at = dayNumber(date) * 1440 + minutesOf(d.time);
      if (at > nowAbs - windowMin && at <= nowAbs && !logged.has(`${d.medId}|${date}|${d.time}`)) out.push({ ...d, date });
    }
  }
  return out;
}

const doseLabel = (d) => `${d.time} ${d.name}${d.dose ? ` ${d.dose}` : ''}${d.timing ? ` (${d.timing})` : ''}`;

/** Medicines whose stock (units) is at or below their refill_at: [{ name, stock, daysLeft }]. */
export function refillsDue(meds, today) {
  const out = [];
  for (const m of arr(meds)) {
    if (!isObj(m) || m.active === false) continue;
    const stock = num(m.stock);
    const end = dateOf(m.end_date);
    if (stock == null || stock < 0 || (end && end < today)) continue;
    if (stock > (num(m.refill_at) ?? 5)) continue;
    const per = num(m.per_dose) > 0 ? num(m.per_dose) : 1;
    const times = new Set(arr(m.times).map(hhmm).filter(Boolean)).size;
    const days = new Set(arr(m.days).map(Number).filter((d) => d >= 0 && d <= 6)).size || 7;
    const perDay = (per * times * days) / 7;
    out.push({ name: text(m.name, 60) || 'Medicine', stock, daysLeft: perDay > 0 ? Math.floor(stock / perDay) : null });
  }
  return out;
}

// ---------------------------------------------------------------- food, weight, training

export function intakeOf(rows) {
  const out = { kcal: 0, protein: 0, count: 0 };
  for (const r of arr(rows)) {
    if (!isObj(r)) continue;
    out.kcal += Math.max(0, num(r.kcal) || 0);
    out.protein += Math.max(0, num(r.protein) || 0);
    out.count += 1;
  }
  return { kcal: Math.round(out.kcal), protein: Math.round(out.protein), count: out.count };
}

/**
 * The day's targets: profile.targets overrides win; otherwise a simple estimate (Mifflin-St Jeor × activity, goal
 * adjusted; protein 1.6 g/kg for people who train — 1.8 when losing — else 1.0 g/kg). → { kcal, protein, estimated }
 */
const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, athlete: 1.9 };
export function estimateTargets(profile, weightKg) {
  const p = isObj(profile) ? profile : {};
  const o = isObj(p.targets) ? p.targets : {};
  let kcal = rangeNum(o.kcal, 800, 6000);
  let protein = rangeNum(o.protein, 20, 400);
  const estimated = { kcal: kcal == null, protein: protein == null };
  const w = rangeNum(weightKg, 20, 400, 1) ?? rangeNum(p.startKg, 20, 400, 1);
  const age = rangeNum(p.age, 10, 110);
  const h = rangeNum(p.heightCm, 100, 250);
  if (kcal == null && w && age && h) {
    const bmr = 10 * w + 6.25 * h - 5 * age + (p.sex === 'female' ? -161 : 5);
    const tdee = bmr * (ACTIVITY[p.activity] || ACTIVITY.light);
    const rate = rangeNum(p.ratePerWeek, 0.1, 1.5, 2) ?? 0.5;
    const goal = p.goal === 'lose' ? Math.max(bmr, tdee - Math.min((rate * 7700) / 7, 0.25 * tdee)) : p.goal === 'gain' ? tdee + 300 : tdee;
    kcal = Math.round(goal / 10) * 10;
  }
  if (protein == null && w) protein = Math.round(w * ((num(p.trainingDays) || 0) >= 2 ? (p.goal === 'lose' ? 1.8 : 1.6) : 1.0));
  return kcal == null && protein == null ? null : { kcal, protein, estimated };
}

/** Latest weight and the change vs last week (3-day mean now vs the mean 5–9 days before). → { latest, date, change } */
export function weightTrend(rows, today) {
  const byDate = new Map();
  for (const r of arr(rows)) {
    const date = isObj(r) ? dateOf(r.date) : null;
    const kg = isObj(r) ? rangeNum(r.kg, 20, 400, 2) : null;
    if (!date || kg == null || date > today) continue;
    const cur = byDate.get(date) || { manual: null, all: [] };
    if (!r.source || r.source === 'manual') cur.manual = kg; // a manual weigh-in beats synced ones that day
    cur.all.push(kg);
    byDate.set(date, cur);
  }
  if (!byDate.size) return null;
  const value = (d) => { const c = byDate.get(d); return c.manual ?? c.all.reduce((s, x) => s + x, 0) / c.all.length; };
  const dates = [...byDate.keys()].sort();
  const last = dates[dates.length - 1];
  const mean = (from, to) => {
    const ds = dates.filter((d) => d >= from && d <= to);
    return ds.length ? ds.reduce((s, d) => s + value(d), 0) / ds.length : null;
  };
  const recent = mean(addDays(last, -2), last);
  const past = mean(addDays(last, -9), addDays(last, -5));
  return { latest: round(value(last), 1), date: last, change: recent != null && past != null ? round(recent - past, 1) : null };
}

/**
 * Today's session from profile.split: the day after the most recent recognisable session, or a rest day once this
 * week's (Mon–Sun) sessions reach profile.trainingDays. → { kind: 'train', label, muscles } | { kind: 'rest', done, perWeek } | null
 */
export function trainingToday(profile, workouts, today) {
  const p = isObj(profile) ? profile : {};
  const days = SPLIT_DAYS[p.split];
  if (!days) return null;
  const past = arr(workouts).filter((w) => isObj(w) && dateOf(w.date) && dateOf(w.date) < today)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const perWeek = rangeNum(p.trainingDays, 1, 7);
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const done = new Set(past.filter((w) => dateOf(w.date) >= monday).map((w) => dateOf(w.date))).size;
  if (perWeek && done >= perWeek) return { kind: 'rest', done, perWeek };
  let next = 0;
  for (const w of past) {
    const i = days.findIndex((d) => d.re.test(String(w.title || '')));
    if (i >= 0) { next = (i + 1) % days.length; break; }
  }
  return { kind: 'train', label: days[next].label, muscles: days[next].muscles };
}

// ---------------------------------------------------------------- messages

/**
 * The 07:00 briefing, or null when there is nothing to say. Inputs are the user's rows: meds (active), foods
 * (yesterday), body (last 3 weeks), workouts (last 2 weeks), daily (yesterday's health_daily row or null).
 */
export function briefingText({ profile, today, meds = [], foods = [], body = [], workouts = [], daily = null, origin = '' }) {
  const p = isObj(profile) ? profile : {};
  const lines = [];
  const doses = dosesOn(meds, today);
  if (doses.length) lines.push(`💊 Medicines today: ${doses.slice(0, 6).map(doseLabel).join(' · ')}${doses.length > 6 ? ` · +${doses.length - 6} more` : ''}`);
  const weight = weightTrend(body, today);
  const intake = intakeOf(foods);
  if (intake.count) {
    const t = estimateTargets(p, weight && weight.latest);
    const of = (v, est, unit = '') => (v ? ` of ${est ? '~' : ''}${fmtInt(v)}${unit}` : '');
    let protein = `protein ${fmtInt(intake.protein)} g${of(t && t.protein, t && t.estimated.protein, ' g')}`;
    if (t && t.protein) protein += intake.protein >= t.protein ? ' ✓' : ` (${fmtInt(t.protein - intake.protein)} g short)`;
    lines.push(`🍽️ Yesterday: ${fmtInt(intake.kcal)} kcal${of(t && t.kcal, t && t.estimated.kcal)} · ${protein}`);
  }
  if (weight && weight.date >= addDays(today, -14)) {
    lines.push(`⚖️ Weight: ${weight.latest.toFixed(1)} kg${weight.change != null ? ` (${signed(weight.change)} kg vs last week)` : ''}`);
  }
  if (isObj(daily)) {
    const steps = rangeNum(daily.steps, 1, 200000);
    const sleep = rangeNum(daily.sleep_min, 1, 1440);
    const parts = [steps ? `${fmtInt(steps)} steps` : '', sleep ? `${sleepText(sleep)} sleep` : ''].filter(Boolean);
    if (parts.length) lines.push(`👣 Yesterday: ${parts.join(' · ')}`);
  }
  const training = trainingToday(p, workouts, today);
  if (training && training.kind === 'rest') {
    lines.push(`🛌 Rest day — ${training.done} of ${training.perWeek} workouts done this week. A walk or a stretch helps recovery.`);
  } else if (training) lines.push(`🏋️ Today: ${training.label} — ${training.muscles}`);
  const refills = refillsDue(meds, today);
  if (refills.length) {
    const left = (r) => (r.daysLeft != null ? `about ${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'} left` : `${fmtInt(r.stock)} left`);
    lines.push(`🔔 Refill soon: ${refills.slice(0, 3).map((r) => `${r.name} (${left(r)})`).join(' · ')}`);
  }
  if (!lines.length) return null;
  const name = text(p.name, 40).split(' ')[0];
  return [
    `☀️ Good morning${name ? `, ${name}` : ''}! · ${dayTitle(today)}`,
    ...lines,
    ...(origin ? [`Open Artha Health: ${origin}/health/`] : []),
    'Reminders only — not medical advice.',
  ].join('\n');
}

/** One Telegram message for the doses due now. */
export function reminderText(doses, { origin = '' } = {}) {
  return [
    `💊 Medicine reminder${doses.length > 1 ? 's' : ''}`,
    ...doses.map((d) => `• ${d.time} ${d.name}${d.dose ? ` ${d.dose}` : ''}${d.timing ? ` — ${d.timing}` : ''}`),
    ...(origin ? [`Mark ${doses.length > 1 ? 'them' : 'it'} in Artha Health: ${origin}/health/#/meds`] : []),
  ].join('\n');
}
