// Validators for phone / Apple Shortcuts capture (POST /api/health?token=<capture key>): daily totals from Apple
// Health / Health Connect and medicine doses ticked on a notification. Shortcuts send numbers as text and use 0 for
// "no data", so heart rate, sleep and weight treat 0 as missing; out-of-range values are skipped and reported back
// (the rest still saves). Pure ESM with no I/O.
import { isObj, round, text, num, isoDate, addDays, hhmm, isoTime } from './health-util.js';

/** health_daily columns and the request keys that fill them (camelCase first). */
export const DAILY_FIELDS = [
  { col: 'steps', keys: ['steps', 'stepCount'], lo: 0, hi: 200000, d: 0 },
  { col: 'distance_km', keys: ['distanceKm', 'distance_km'], lo: 0, hi: 500, d: 2 },
  { col: 'active_kcal', keys: ['activeKcal', 'active_kcal', 'activeEnergy'], lo: 0, hi: 20000, d: 0 },
  { col: 'total_kcal', keys: ['totalKcal', 'total_kcal'], lo: 0, hi: 30000, d: 0 },
  { col: 'sleep_min', keys: ['sleepMin', 'sleep_min', 'sleepMinutes'], lo: 1, hi: 1440, d: 0, zeroIsEmpty: true },
  { col: 'resting_hr', keys: ['restingHr', 'resting_hr', 'restingHeartRate'], lo: 20, hi: 250, d: 0, zeroIsEmpty: true },
  { col: 'avg_hr', keys: ['avgHr', 'avg_hr', 'heartRate'], lo: 20, hi: 250, d: 0, zeroIsEmpty: true },
  { col: 'water_ml', keys: ['waterMl', 'water_ml', 'hydrationMl'], lo: 0, hi: 20000, d: 0 },
];
const TIME_FIELDS = [{ col: 'sleep_start', keys: ['sleepStart', 'sleep_start'] }, { col: 'sleep_end', keys: ['sleepEnd', 'sleep_end'] }];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const present = (v) => v != null && v !== '';
const firstKey = (body, keys) => keys.find((k) => present(body[k]));

function captureDate(v, today, { back = 400 } = {}) {
  if (!present(v)) return { date: today };
  const date = isoDate(text(v, 10));
  if (!date) return { error: 'Send the date as YYYY-MM-DD.' };
  if (date > addDays(today, 1) || date < addDays(today, -back)) return { error: 'That date is too far from today.' };
  return { date };
}
export function sourceOf(v, fallback) {
  return text(v, 24).toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_.]+/g, '').replace(/^_+|_+$/g, '') || fallback;
}

/**
 * { kind: 'daily', … } → { date, row: { column: value } (only the fields sent), weight: { kg, body_fat? } | null,
 * source, ignored: [request keys that were invalid] } or { error }.
 */
export function cleanDaily(body, { today }) {
  const b = isObj(body) ? body : {};
  const d = captureDate(b.date, today);
  if (d.error) return d;
  const row = {};
  const ignored = [];
  for (const f of DAILY_FIELDS) {
    const key = firstKey(b, f.keys);
    if (!key) continue;
    const n = num(b[key]);
    if (n == null) { ignored.push(key); continue; }
    if (f.zeroIsEmpty && n === 0) continue;
    if (n < f.lo || n > f.hi) { ignored.push(key); continue; }
    row[f.col] = round(n, f.d);
  }
  for (const f of TIME_FIELDS) {
    const key = firstKey(b, f.keys);
    if (!key) continue;
    const t = isoTime(b[key]);
    if (t) row[f.col] = t;
    else ignored.push(key);
  }
  let weight = null;
  const wKey = firstKey(b, ['weightKg', 'weight_kg', 'weight']);
  const kg = wKey ? num(b[wKey]) : null;
  if (wKey && kg !== 0) {
    if (kg != null && kg >= 20 && kg <= 400) weight = { kg: round(kg, 2) };
    else ignored.push(wKey);
  }
  const fKey = firstKey(b, ['bodyFat', 'body_fat', 'bodyFatPct']);
  if (fKey) {
    let fat = num(b[fKey]);
    if (fat != null && fat > 0 && fat < 1) fat *= 100; // 0.18 → 18 %
    if (fat !== 0) {
      if (weight && fat != null && fat >= 2 && fat <= 75) weight.body_fat = round(fat, 1);
      else ignored.push(fKey); // body fat is saved with a weight reading
    }
  }
  return { date: d.date, row, weight, source: sourceOf(b.source, 'apple'), ignored };
}

/**
 * { kind: 'dose', medId, date, time, status, at? } → { medId, date, time, status, at, source } | { ignored } | { error }.
 * Accepts the Android reminder event shape too ({ id: 'med:<uuid>', action }); 'snoozed' is acknowledged and ignored.
 */
export function cleanDose(body, { today }) {
  const b = isObj(body) ? body : {};
  let medId = text(b.medId ?? b.med_id, 64);
  if (!medId && typeof b.id === 'string' && b.id.startsWith('med:')) medId = text(b.id.slice(4), 64);
  const status = text(b.status ?? b.action, 12).toLowerCase();
  if (status === 'snoozed' || status === 'snooze') return { ignored: 'snoozed' };
  if (!UUID.test(medId)) return { error: 'Send the medicine id (medId).' };
  const d = captureDate(b.date, today, { back: 60 });
  if (d.error) return d;
  const time = hhmm(b.time);
  if (!time) return { error: 'Send the dose time as HH:MM.' };
  if (status !== 'taken' && status !== 'skipped') return { error: 'Send status "taken" or "skipped".' };
  return { medId: medId.toLowerCase(), date: d.date, time, status, at: isoTime(b.at ?? b.takenAt ?? b.taken_at), source: sourceOf(b.source, 'reminder') };
}
