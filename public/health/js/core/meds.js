// Medicine schedule engine for Artha Health: which doses are due today, taken/missed status with grace windows,
// adherence, refill forecasts, phone-reminder schedules and food-timing checks against the user's eating pattern.
// Pure and deterministic — dates/times are passed in ('YYYY-MM-DD', 'HH:MM' in the profile's timezone); safe in Node.
// Reminder helper only — not medical advice: the app never changes doses or timings, it only reminds and flags.
//
// Med rows (health_meds): { id, name, dose, form, times: ['08:00'], days: [0..6] (0 = Sunday), with_food: 'empty' | 'before' |
//   'with' | 'after' | null/'any', start_date, end_date, stock, per_dose (default 1), refill_at (doses, default 5), active }.
// Log rows (health_med_logs): { med_id, date, time, status: 'taken' | 'skipped', taken_at }. camelCase twins are accepted too.
import { addDays, diffDays, weekday } from '../../../js/lib/dates.js';

/** Grace windows (minutes): 'due' from 60 min before to 60 min after the dose time; 'missed' once > 3 h late and not logged. */
export const GRACE = { earlyMin: 60, dueMin: 60, missedAfterMin: 180 };
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const pad = (n) => String(n).padStart(2, '0');
const r2 = (n) => Math.round(n * 100) / 100;

/** 'HH:MM' (accepts '8:00', '08:00:00', '8 pm', '8:30 am') or null. */
export function hhmm(t) {
  const m = String(t ?? '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/);
  if (!m || (!m[2] && !m[3])) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] || 0);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return h > 23 || mi > 59 ? null : `${pad(h)}:${pad(mi)}`;
}
const mins = (t) => {
  const v = hhmm(t);
  return v ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : null;
};
const fromMins = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;

export const FOOD_LABEL = { empty: 'on an empty stomach', before: 'before food', with: 'with food', after: 'after food' };
/** Normalise with_food → 'empty' | 'before' | 'with' | 'after' | null (any time). true → 'with'. */
export function foodRule(v) {
  if (v === true) return 'with';
  if (v === false || v === null || v === undefined) return null;
  const s = String(v).toLowerCase().replace(/[\s_-]+/g, ' ').trim();
  if (!s || s === 'any' || s === 'anytime' || s === 'none') return null;
  if (/empty/.test(s)) return 'empty';
  if (/before/.test(s)) return 'before';
  if (/after/.test(s)) return 'after';
  return /with|food|meal/.test(s) ? 'with' : null;
}

const medTimes = (m) => [...new Set(((m && m.times) || []).map(hhmm).filter(Boolean))].sort();
const medDays = (m) => {
  const d = Array.isArray(m && m.days) ? m.days.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6) : [];
  return d.length ? [...new Set(d)].sort() : ALL_DAYS;
};
const startOf = (m) => (m && (m.start_date || m.startDate)) || null;
const endOf = (m) => (m && (m.end_date || m.endDate)) || null;
const perDoseOf = (m) => (Number(m && (m.per_dose ?? m.perDose)) > 0 ? Number(m.per_dose ?? m.perDose) : 1);
const isActive = (m) => !!m && m.active !== false;

/**
 * Scheduled doses on a date (active meds, matching weekday, inside start/end), sorted by time.
 * → [{ medId, name, dose, time, withFood, foodNote, form, perDose, date }]
 */
export function dosesForDate(meds, date) {
  if (!date) return [];
  const wd = weekday(date);
  const out = [];
  for (const m of meds || []) {
    if (!isActive(m) || !medDays(m).includes(wd)) continue;
    const start = startOf(m);
    const end = endOf(m);
    if ((start && date < start) || (end && date > end)) continue;
    const rule = foodRule(m.with_food ?? m.withFood);
    for (const time of medTimes(m)) {
      out.push({ medId: m.id, name: m.name, dose: m.dose || '', time, withFood: rule, foodNote: rule ? FOOD_LABEL[rule] : '', form: m.form || null,
        perDose: perDoseOf(m), date });
    }
  }
  return out.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : String(a.name).localeCompare(String(b.name))));
}

const logKey = (medId, date, time) => `${medId}|${date}|${hhmm(time)}`;
function indexLogs(logs) {
  const idx = new Map();
  for (const l of logs || []) if (l) idx.set(logKey(l.med_id ?? l.medId, l.date, l.time), l);
  return idx;
}

/** now → { date, min }. Accepts { date, time }, 'YYYY-MM-DDTHH:MM', 'HH:MM' (on `date`), a Date (local clock) or nothing (end of `date`). */
function parseNow(now, date) {
  if (now === undefined || now === null || now === '') return { date, min: 24 * 60 };
  if (now instanceof Date) {
    return { date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, min: now.getHours() * 60 + now.getMinutes() };
  }
  if (typeof now === 'object') return { date: now.date || date, min: mins(now.time) ?? 24 * 60 };
  const s = String(now);
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}:\d{2}))?/);
  if (m) return { date: m[1], min: m[2] ? mins(m[2]) : 0 };
  return { date, min: mins(s) ?? 24 * 60 };
}

function statusOf(d, log, n) {
  const late = diffDays(d.date, n.date) * 1440 + n.min - mins(d.time); // minutes after the scheduled time (negative = early)
  const base = { ...d, minutesLate: late };
  if (log) return { ...base, status: log.status === 'skipped' ? 'skipped' : 'taken', log, late: false };
  if (late > GRACE.missedAfterMin) return { ...base, status: 'missed', log: null, late: true };
  if (late >= -GRACE.earlyMin) return { ...base, status: 'due', log: null, late: late > GRACE.dueMin };
  return { ...base, status: 'upcoming', log: null, late: false };
}

/**
 * Doses on `date` with a status as of `now`: 'taken' | 'skipped' (logged), 'due' (from 60 min before to 3 h after — `late: true`
 * once more than 60 min past), 'missed' (> 3 h late, not logged) or 'upcoming'. `minutesLate` is negative before the time.
 * → [{ ...dose, status, log, late, minutesLate }]
 */
export function doseStatus(meds, logs, { date, now } = {}) {
  const n = parseNow(now, date);
  const idx = indexLogs(logs);
  return dosesForDate(meds, date).map((d) => statusOf(d, idx.get(logKey(d.medId, d.date, d.time)) || null, n));
}

/**
 * Share of scheduled doses taken between from and to (inclusive). Pass `now` to leave out doses that aren't due yet
 * (still inside the 3-hour window and not logged). → { pct|null, taken, scheduled, skipped, missed, byMed: { [id]: {...} } }
 */
export function adherence(meds, logs, { from, to, now } = {}) {
  const idx = indexLogs(logs);
  const n = now === undefined ? null : parseNow(now, to);
  const byMed = {};
  const tot = { taken: 0, scheduled: 0, skipped: 0, missed: 0 };
  if (!from || !to || from > to) return { pct: null, ...tot, byMed };
  let d = from;
  for (let i = 0; i < 400 && d <= to; i++, d = addDays(d, 1)) {
    for (const dose of dosesForDate(meds, d)) {
      const log = idx.get(logKey(dose.medId, dose.date, dose.time)) || null;
      if (n && !log && diffDays(dose.date, n.date) * 1440 + n.min - mins(dose.time) <= GRACE.missedAfterMin) continue;
      const b = byMed[dose.medId] || (byMed[dose.medId] = { name: dose.name, pct: null, taken: 0, scheduled: 0, skipped: 0, missed: 0 });
      const k = !log ? 'missed' : log.status === 'skipped' ? 'skipped' : 'taken';
      b.scheduled++;
      tot.scheduled++;
      b[k]++;
      tot[k]++;
    }
  }
  for (const b of Object.values(byMed)) b.pct = b.scheduled ? Math.round((b.taken / b.scheduled) * 100) : null;
  return { pct: tot.scheduled ? Math.round((tot.taken / tot.scheduled) * 100) : null, ...tot, byMed };
}

/**
 * Stock forecast from `today`: walks the schedule (weekdays, end date) until the stock can't cover a day's doses.
 * needsRefill when ≤ refill_at doses remain or ≤ 7 days are left (never for inactive meds or when the course ends first).
 * → { daysLeft|null, runOutOn|null, needsRefill, dosesLeft|null, perDay|null, coversCourse }
 */
export function refillInfo(med, { today } = {}) {
  const none = { daysLeft: null, runOutOn: null, needsRefill: false, dosesLeft: null, perDay: null, coversCourse: false };
  if (!med || med.stock === null || med.stock === undefined || med.stock === '' || !Number.isFinite(Number(med.stock))) return none;
  const stock = Math.max(0, Number(med.stock));
  const perDose = perDoseOf(med);
  const dosesLeft = Math.floor(stock / perDose + 1e-9);
  const refillAt = Number(med.refill_at ?? med.refillAt ?? 5);
  const times = medTimes(med);
  const perDay = times.length ? r2(((times.length * medDays(med).length) / 7) * perDose) : null;
  const active = isActive(med);
  if (!times.length || !today) return { ...none, dosesLeft, perDay, needsRefill: active && dosesLeft <= refillAt };
  const sim = { ...med, active: true };
  const end = endOf(med);
  let remaining = stock;
  let runOutOn = null;
  let coversCourse = false;
  for (let i = 0; i < 1000; i++) {
    const d = addDays(today, i);
    if (end && d > end) { coversCourse = true; break; }
    const need = dosesForDate([sim], d).length * perDose;
    if (!need) continue;
    if (remaining + 1e-9 < need) { runOutOn = d; break; }
    remaining -= need;
  }
  const daysLeft = runOutOn ? diffDays(today, runOutOn) : null;
  const needsRefill = active && !coversCourse && (dosesLeft <= refillAt || (daysLeft !== null && daysLeft <= 7));
  return { daysLeft, runOutOn, needsRefill, dosesLeft, perDay, coversCourse };
}

/**
 * The next dose to take at or after `now` (a dose that is due right now — even up to 3 h late — comes first), looking up to
 * 7 days ahead. `now`: { date, time } | 'YYYY-MM-DDTHH:MM' | Date. → { ...dose, status, minutesLate, inMinutes }|null
 */
export function nextDose(meds, logs, now) {
  const n = parseNow(now, null);
  if (!n.date) return null;
  const idx = indexLogs(logs);
  for (let i = 0; i < 8; i++) {
    const date = addDays(n.date, i);
    for (const d of dosesForDate(meds, date)) {
      const s = statusOf(d, idx.get(logKey(d.medId, d.date, d.time)) || null, n);
      if (s.status === 'due' || s.status === 'upcoming') return { ...s, inMinutes: Math.max(0, -s.minutesLate) };
    }
  }
  return null;
}

/**
 * Phone/Telegram reminder schedule (for ArthaAndroid.setReminders): one entry per active med with times, plus water
 * (every N minutes between from and to, as explicit times), workout and weigh-in from profile.reminders.
 * → [{ id: 'med:<id>' | 'water' | 'workout' | 'weigh', kind, title, body, times: ['HH:MM'], days: [0-6], start, end, medId? }]
 */
export function reminderSchedule(meds, profile) {
  const out = [];
  for (const m of meds || []) {
    const times = medTimes(m);
    if (!isActive(m) || !times.length) continue;
    const rule = foodRule(m.with_food ?? m.withFood);
    const perDose = perDoseOf(m);
    const amount = m.dose ? String(m.dose) : perDose !== 1 ? `${perDose} ${m.form || 'doses'}` : '';
    out.push({
      id: `med:${m.id}`, kind: 'med', medId: m.id, title: `Time for ${m.name}`,
      body: [amount, rule ? `take ${FOOD_LABEL[rule]}` : ''].filter(Boolean).join(' · ') || 'Tap to mark it as taken.',
      times, days: medDays(m), start: startOf(m), end: endOf(m),
    });
  }
  const r = (profile && profile.reminders) || {};
  const water = r.water || {};
  if (water.on) {
    const every = Math.min(480, Math.max(15, Number(water.every) || 120));
    const from = mins(water.from) ?? mins('09:00');
    const to = mins(water.to) ?? mins('21:00');
    const times = [];
    for (let t = from; t <= to && times.length < 48; t += every) times.push(fromMins(t));
    if (times.length) {
      out.push({ id: 'water', kind: 'water', title: 'Drink water', body: 'Time for a glass of water (about 250 ml).', times, days: ALL_DAYS,
        start: null, end: null });
    }
  }
  if (r.workout && r.workout.on) {
    out.push({ id: 'workout', kind: 'workout', title: 'Time to train', body: 'Your session for today is ready — log your sets in Artha Health.',
      times: [hhmm(r.workout.time) || '20:30'], days: Array.isArray(r.workout.days) && r.workout.days.length ? r.workout.days : ALL_DAYS,
      start: null, end: null });
  }
  if (r.weigh && r.weigh.on) {
    out.push({ id: 'weigh', kind: 'weigh', title: 'Morning weigh-in',
      body: 'Weigh yourself after the bathroom and before breakfast — same time each day keeps the trend honest.',
      times: [hhmm(r.weigh.time) || '07:30'], days: Array.isArray(r.weigh.days) && r.weigh.days.length ? r.weigh.days : ALL_DAYS, start: null, end: null });
  }
  return out;
}

/**
 * Doses that need food ('with' / 'after', or 'before' = shortly before a meal) but fall outside profile.eatingWindow
 * (default 08:00–21:00; a 'before' dose may sit up to 60 min before the window opens), or — with one meal a day — far
 * (> 60 min) from that meal (profile.mealTime / mealTimes[0], else the window start). 'empty' / any-time doses are fine.
 * → [{ medId, name, time, rule, message }] — the message always says to talk to a doctor before changing timings.
 */
export function foodTimingWarnings(meds, profile) {
  const p = profile || {};
  const win = p.eatingWindow || {};
  const from = hhmm(win.from) || '08:00';
  const to = hhmm(win.to) || '21:00';
  const f = mins(from);
  const t = mins(to);
  const overnight = f > t;
  const inWindow = (x, early = 0) => (overnight ? x >= f - early || x <= t : x >= f - early && x <= t);
  const one = Number(p.mealsPerDay) === 1;
  const meal = hhmm(p.mealTime) || hhmm(Array.isArray(p.mealTimes) ? p.mealTimes[0] : null) || from;
  const out = [];
  for (const m of meds || []) {
    if (!isActive(m)) continue;
    const rule = foodRule(m.with_food ?? m.withFood);
    if (!['with', 'after', 'before'].includes(rule)) continue;
    for (const time of medTimes(m)) {
      const x = mins(time);
      const early = rule === 'before' ? 60 : 0;
      let why = null;
      if (!inWindow(x, early)) why = !overnight && x < f - early ? `your first meal is at ${from}` : `your eating window closes at ${to}`;
      else if (one) {
        const target = rule === 'before' ? mins(meal) - 30 : mins(meal);
        if (Math.abs(x - target) > 60) why = `your one meal is at ${meal}`;
      }
      if (why) {
        out.push({ medId: m.id, name: m.name, time, rule,
          message: `${m.name} is meant to be taken ${FOOD_LABEL[rule]} at ${time}, but ${why} — talk to your doctor before changing when you take it.` });
      }
    }
  }
  return out;
}
