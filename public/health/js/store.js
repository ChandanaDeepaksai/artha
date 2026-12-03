// Artha Health store: profile, logs and reminders — in your own Supabase tables when signed in, or this browser in the
// demo. Pages read `useH()` and call the actions below; everything updates instantly and is saved in the background.
import { useEffect, useReducer } from '../../js/lib/ui.js';
import { uuid } from '../../js/lib/util.js';
import {
  isAndroidApp, onAndroid, healthInfo, readHealthData, setPhoneReminders, takeReminderEvents,
} from '../../js/lib/android.js';
import { cloudRepo, localRepo } from './repo.js';
import { demoSeed } from './demo.js';
import { targets as nutritionTargets } from './core/nutrition.js';
import { dayTotals } from './core/foods.js';
import { trend, adaptiveTdee } from './core/weight.js';
import { reminderSchedule, doseStatus } from './core/meds.js';

const state = {
  phase: 'boot', // boot | signin | loading | ready | setup | error
  mode: null, // 'demo' | 'cloud'
  cloudEnabled: false,
  user: null,
  error: null,
  profile: {},
  body: [], foods: [], workouts: [], meds: [], medLogs: [], daily: [], plans: {},
  toasts: [], dialog: null, modal: null,
  status: null, // /api/health status (AI, barcode, Telegram) in cloud mode
  lastSync: null, // last Health Connect sync (ms)
  version: 0, dataVersion: 0,
};
const listeners = new Set();
let repo = null;
let sb = null;

function emit() {
  state.version += 1;
  for (const l of [...listeners]) l();
}
export function setH(patch) {
  Object.assign(state, patch);
  emit();
}
function setData(patch) {
  Object.assign(state, patch);
  state.dataVersion += 1;
  memo.clear();
  emit();
}
export const getH = () => state;
export function useH() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => {
    listeners.add(force);
    if (state.version !== seen) force();
    return () => listeners.delete(force);
  }, []);
  return state;
}

// ------------------------------------------------------------------ dates & derived numbers
const memo = new Map();
function cached(key, fn) {
  const k = `${key}|${state.dataVersion}`;
  if (!memo.has(k)) memo.set(k, fn());
  return memo.get(k);
}
const tz = () => (state.profile && state.profile.timezone) || 'Asia/Kolkata';
/** Today as 'YYYY-MM-DD' in your timezone (India by default). */
export function today() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}
/** Current time as 'HH:MM' in your timezone. */
export function nowHm() {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  } catch {
    return new Date().toTimeString().slice(0, 5);
  }
}
export function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** The day you set up Artha Health ('YYYY-MM-DD' in your timezone), or null for profiles saved before that was kept. */
export function startedOn() {
  const at = new Date((state.profile && state.profile.createdAt) || NaN);
  if (Number.isNaN(at.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** { [date]: { kcal, protein, carbs, fat, fiber, count } } from your food log. */
export function intakeByDate() {
  return cached('intake', () => {
    const by = {};
    for (const r of state.foods) (by[r.date] = by[r.date] || []).push(r);
    const out = {};
    for (const [d, rows] of Object.entries(by)) out[d] = { ...dayTotals(rows), count: rows.length };
    return out;
  });
}
/** Daily weight points with the smoothed trend: [{ date, kg, trend }]. */
export function weightTrend() {
  return cached('trend', () => {
    try { return trend(state.body.filter((b) => Number(b.kg) > 0)); } catch { return []; }
  });
}
/** Your trend weight (kg), else the latest weigh-in, else the starting weight from your profile. */
export function currentWeight() {
  const t = weightTrend();
  if (t.length) return Math.round(t[t.length - 1].trend * 10) / 10;
  const latest = [...state.body].filter((b) => Number(b.kg) > 0).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return latest ? Number(latest.kg) : Number(state.profile.startKg) || null;
}
/** Calories burned per day estimated from your own intake and weight trend (null until there's enough data). */
export function adaptive() {
  return cached('adaptive', () => {
    try { return adaptiveTdee({ weights: state.body.filter((b) => Number(b.kg) > 0), intakeByDate: intakeByDate(), today: today() }); } catch { return null; }
  });
}
/** Training day? (a workout logged, or the profile's planned days: Mon–Sat style, by count). */
export function isTrainingDay(date = today()) {
  if (state.workouts.some((w) => w.date === date && w.source !== 'health_connect')) return true;
  const days = Number(state.profile.trainingDays) || 0;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  const plan = { 7: [0, 1, 2, 3, 4, 5, 6], 6: [1, 2, 3, 4, 5, 6], 5: [1, 2, 3, 4, 5], 4: [1, 2, 4, 5], 3: [1, 3, 5], 2: [2, 5], 1: [3] }[Math.min(7, days)] || [];
  return plan.includes(dow);
}
/** Today's targets: calories, protein (minimum and target), macros, fibre and water. */
export function targetsNow(date = today()) {
  return cached(`targets:${date}`, () => {
    const a = adaptive();
    try {
      return nutritionTargets(state.profile, { weightKg: currentWeight(), adaptiveTdee: a && a.confidence !== 'low' ? a.tdee : null, trainingDay: isTrainingDay(date) });
    } catch (e) {
      console.warn('[health] targets', e);
      return null;
    }
  });
}
export const profileComplete = () => !!(state.profile && state.profile.complete);

// ------------------------------------------------------------------ toasts, dialogs, modals
let seq = 0;
export function toast(message, opts = {}) {
  const id = ++seq;
  setH({ toasts: [...state.toasts.slice(-3), { id, message, tone: opts.tone || 'info', icon: opts.icon, action: opts.action }] });
  setTimeout(() => dismissToast(id), opts.duration || 4500);
}
export function dismissToast(id) {
  if (state.toasts.some((t) => t.id === id)) setH({ toasts: state.toasts.filter((t) => t.id !== id) });
}
export function confirmH(opts) {
  return new Promise((resolve) => setH({ dialog: { ...opts, resolve: (v) => { setH({ dialog: null }); resolve(v); } } }));
}
export const openModal = (type, props = {}) => setH({ modal: { type, props } });
export const closeModal = () => setH({ modal: null });

function fail(e, msg) {
  console.warn('[health]', e);
  toast(e && e.setup ? 'Health isn’t set up on this site yet' : msg || 'Couldn’t save — please try again', { tone: 'error' });
}

// ------------------------------------------------------------------ boot & auth
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.supabase && window.supabase.createClient) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the sign-in library'));
    document.head.appendChild(s);
  });
}

export async function bootHealth() {
  const cfg = window.__ARTHA_CONFIG__ || {};
  const cloudEnabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  setH({ cloudEnabled });
  if (new URLSearchParams(location.search).has('demo') || !cloudEnabled) return startDemo();
  try {
    await loadScript('../vendor/supabase.js');
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    sb.auth.onAuthStateChange((ev, session) => {
      if (session && state.mode !== 'cloud') startCloud(session.user);
      if (ev === 'SIGNED_OUT' && state.mode === 'cloud') setH({ phase: 'signin', mode: null });
    });
    const { data } = await sb.auth.getSession();
    if (!data.session) { setH({ phase: 'signin' }); return undefined; }
    await startCloud(data.session.user);
  } catch (e) {
    setH({ phase: 'error', error: e.message });
  }
  return undefined;
}

async function startDemo() {
  repo = localRepo(() => demoSeed(new Date()));
  setH({ mode: 'demo', user: { id: 'demo', email: 'demo' }, phase: 'loading' });
  const data = await repo.load();
  setData({ ...normalize(data), phase: 'ready' });
  if (new URLSearchParams(location.search).has('demo')) history.replaceState(null, '', location.pathname + (location.hash || '#/'));
  afterLoad();
}

let loading = false;
async function startCloud(user) {
  if (loading || state.mode === 'cloud') return;
  loading = true;
  setH({ phase: 'loading', mode: 'cloud', user });
  try {
    repo = cloudRepo(sb);
    const data = await repo.load();
    setData({ ...normalize(data), phase: 'ready' });
    afterLoad();
    subscribeLive();
    healthApi({ action: 'status' }).then((st) => setH({ status: st })).catch(() => setH({ status: { ai: false, barcode: false } }));
  } catch (e) {
    setH({ phase: e.setup ? 'setup' : 'error', error: e.message });
  } finally {
    loading = false;
  }
}

/** Live updates: a dose ticked on the phone, Apple Health / Health Connect totals and weigh-ins appear without a reload. */
let live = null;
function subscribeLive() {
  if (live || !sb || typeof sb.channel !== 'function') return;
  const keyOf = { health_med_logs: 'medLogs', health_daily: 'daily', health_body: 'body' };
  const apply = (table, p) => {
    const key = keyOf[table];
    const row = p && (p.new && Object.keys(p.new).length ? p.new : null);
    const old = p && p.old;
    const list = state[key];
    const same = (x, r) => (key === 'daily' ? x.date === r.date : x.id === r.id);
    if (p.eventType === 'DELETE' || (!row && old)) {
      if (old && (old.id || old.date)) setData({ [key]: list.filter((x) => !same(x, old)) });
      return;
    }
    if (!row) return;
    const i = list.findIndex((x) => same(x, row));
    setData({ [key]: i >= 0 ? list.map((x, j) => (j === i ? { ...x, ...row } : x)) : [...list, row] });
  };
  try {
    live = sb.channel('artha-health');
    for (const table of Object.keys(keyOf)) live = live.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => apply(table, p));
    live.subscribe();
  } catch (e) {
    console.warn('[health] live updates', e);
  }
}

function normalize(d) {
  const plans = {};
  for (const p of d.plans || []) if (p && p.date) plans[p.date] = p.plan;
  return {
    profile: d.profile || {}, body: d.body || [], foods: d.foods || [], workouts: d.workouts || [], meds: d.meds || [],
    medLogs: d.medLogs || [], daily: d.daily || [], plans,
  };
}

export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(/invalid login/i.test(error.message) ? 'Wrong email or password' : error.message);
}
export async function signOut() {
  if (state.mode === 'demo') { location.href = '../'; return; }
  await sb.auth.signOut();
}
export async function accessToken() {
  if (!sb) return null;
  try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}
/** Start the demo again from fresh sample data. */
export function resetDemo() {
  if (repo && repo.reset) repo.reset();
  location.reload();
}

// ------------------------------------------------------------------ profile
export async function saveProfile(patch) {
  const profile = { ...state.profile, ...patch, updatedAt: new Date().toISOString() };
  const prev = state.profile;
  setData({ profile });
  try {
    await repo.saveProfile(profile);
    syncReminders();
  } catch (e) {
    setData({ profile: prev });
    fail(e, 'Couldn’t save your profile');
    throw e;
  }
}

// ------------------------------------------------------------------ generic optimistic helpers
async function insertRows(key, rows) {
  const full = rows.map((r) => ({ id: r.id || uuid(), created_at: new Date().toISOString(), ...r }));
  const prev = state[key];
  setData({ [key]: [...prev, ...full] });
  try {
    await repo.insert(key, full);
    return full;
  } catch (e) {
    setData({ [key]: prev });
    fail(e);
    throw e;
  }
}
async function updateRow(key, id, patch) {
  const prev = state[key];
  setData({ [key]: prev.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  try {
    await repo.update(key, id, patch);
  } catch (e) {
    setData({ [key]: prev });
    fail(e);
    throw e;
  }
}
async function removeRow(key, id) {
  const prev = state[key];
  setData({ [key]: prev.filter((r) => r.id !== id) });
  try {
    await repo.remove(key, id);
  } catch (e) {
    setData({ [key]: prev });
    fail(e, 'Couldn’t delete — please try again');
    throw e;
  }
}
/** Upsert rows on `cols` (excluding user_id) into state, then storage. Whole merged rows are sent, so a partial update
 * (e.g. water for a day that already has steps) never blanks the other columns. */
async function upsertRows(key, rows, onConflict, { quiet = false } = {}) {
  const cols = onConflict.split(',').map((c) => c.trim()).filter((c) => c !== 'user_id');
  const same = (a, b) => cols.every((c) => String(a[c] ?? '') === String(b[c] ?? ''));
  const prev = state[key];
  const next = [...prev];
  const sent = [];
  for (const r of rows) {
    const i = next.findIndex((x) => same(x, r));
    let merged;
    if (i >= 0) merged = next[i] = { ...next[i], ...r };
    else {
      merged = key === 'daily' ? { ...r } : { id: r.id || uuid(), created_at: new Date().toISOString(), ...r };
      next.push(merged);
    }
    const { user_id, ...out } = merged;
    if (key === 'daily') delete out.id;
    sent.push(out);
  }
  setData({ [key]: next });
  try {
    await repo.upsert(key, sent, onConflict);
  } catch (e) {
    setData({ [key]: prev });
    if (!quiet) fail(e);
    throw e;
  }
}

// ------------------------------------------------------------------ body (weight & measurements)
/** One manual entry per day (re-entering replaces it). */
export async function addBody(row) {
  const r = { source: 'manual', ...row };
  for (const k of ['kg', 'body_fat', 'waist_cm', 'chest_cm', 'hips_cm', 'arm_cm', 'thigh_cm', 'neck_cm']) {
    if (r[k] === '' || r[k] == null) delete r[k]; else r[k] = Number(r[k]);
  }
  await upsertRows('body', [r], 'user_id,date,source');
}
export const removeBody = (id) => removeRow('body', id);

// ------------------------------------------------------------------ food log
export async function addFood(rowOrRows) {
  const rows = (Array.isArray(rowOrRows) ? rowOrRows : [rowOrRows]).map((r) => ({ source: 'manual', ...r }));
  return insertRows('foods', rows);
}
export const updateFood = (id, patch) => updateRow('foods', id, patch);
export const removeFood = (id) => removeRow('foods', id);
export async function copyMeal(fromDate, toDate, meal) {
  const rows = state.foods.filter((f) => f.date === fromDate && (!meal || f.meal === meal))
    .map(({ id, created_at, user_id, ...r }) => ({ ...r, date: toDate }));
  if (!rows.length) { toast('Nothing to copy from that day', { icon: 'info' }); return []; }
  return insertRows('foods', rows);
}

// ------------------------------------------------------------------ workouts
export async function saveWorkout(w) {
  const row = { source: 'manual', exercises: [], ...w };
  if (row.id && state.workouts.some((x) => x.id === row.id)) {
    const { id, created_at, user_id, ...patch } = row;
    await updateRow('workouts', id, patch);
    return state.workouts.find((x) => x.id === id);
  }
  const [saved] = await insertRows('workouts', [row]);
  return saved;
}
export const removeWorkout = (id) => removeRow('workouts', id);

// ------------------------------------------------------------------ medicines
export async function saveMed(m) {
  const row = { active: true, per_dose: 1, refill_at: 5, days: [0, 1, 2, 3, 4, 5, 6], times: [], ...m };
  if (row.id && state.meds.some((x) => x.id === row.id)) {
    const { id, created_at, user_id, ...patch } = row;
    await updateRow('meds', id, patch);
  } else {
    await insertRows('meds', [row]);
  }
  syncReminders();
}
export async function removeMed(id) {
  const logs = state.medLogs.filter((l) => l.med_id === id);
  await removeRow('meds', id);
  setData({ medLogs: state.medLogs.filter((l) => l.med_id !== id) });
  // The database deletes a medicine's doses with it; the demo's browser storage needs telling.
  if (state.mode === 'demo') for (const l of logs) await repo.remove('medLogs', l.id).catch(() => {});
  syncReminders();
}
/**
 * Record a dose as taken or skipped (tapping again changes it). Taken doses come off the stock count exactly once:
 * rows written here ('app' = a tap in Artha Health, 'phone' = a notification action applied by this page) have been
 * counted; rows the server wrote from the Android app's report while the page was closed ('reminder') have not.
 */
export async function logDose({ medId, date, time, status, source = 'app' }) {
  const med = state.meds.find((m) => m.id === medId);
  const before = state.medLogs.find((l) => l.med_id === medId && l.date === date && l.time === time);
  const takenAt = status === 'taken' ? (before && before.status === 'taken' && before.taken_at) || new Date().toISOString() : null;
  await upsertRows('medLogs', [{ med_id: medId, date, time, status, taken_at: takenAt, source }], 'user_id,med_id,date,time');
  if (med && med.stock != null && med.stock !== '') {
    const per = Number(med.per_dose) || 1;
    const counted = !!before && before.status === 'taken' && before.source !== 'reminder';
    const delta = (status === 'taken' ? -per : 0) + (counted ? per : 0);
    if (delta) await updateRow('meds', med.id, { stock: Math.max(0, Number(med.stock) + delta) }).catch(() => {});
  }
}

// ------------------------------------------------------------------ daily (water, steps, sleep)
export async function addWater(ml, date = today()) {
  const row = state.daily.find((d) => d.date === date) || {};
  const water = Math.max(0, Math.round((Number(row.water_ml) || 0) + Number(ml || 0)));
  await upsertRows('daily', [{ date, water_ml: water, updated_at: new Date().toISOString() }], 'user_id,date');
}
export async function upsertDaily(rows, opts) {
  if (!rows.length) return;
  await upsertRows('daily', rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })), 'user_id,date', opts);
}

// ------------------------------------------------------------------ meal plans
export async function savePlan(date, plan) {
  const prev = state.plans;
  setData({ plans: { ...prev, [date]: plan } });
  try {
    await repo.upsert('plans', [{ date, plan, updated_at: new Date().toISOString() }], 'user_id,date');
  } catch (e) {
    setData({ plans: prev });
    fail(e, 'Couldn’t save the plan');
    throw e;
  }
}

// ------------------------------------------------------------------ server calls
/** POST ../api/health with your sign-in. Throws an Error with a friendly message. */
export async function healthApi(body) {
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('Sign in to use this'), { status: 401 });
  let r;
  try {
    r = await fetch('../api/health', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('You seem to be offline'), { status: 0 });
  }
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) {
    const msg = (data && data.error) || ([404, 405, 501].includes(r.status) ? 'This isn’t set up on this site yet' : `Something went wrong (${r.status})`);
    throw Object.assign(new Error(msg), { status: r.status, data });
  }
  return data || {};
}

// ------------------------------------------------------------------ phone: reminders + Health Connect
/** Send medicine / water / workout / weigh-in reminders to the Android app (exact alarms on the phone). */
export function syncReminders() {
  // Only your own medicines: the demo's sample medicines never ring on a real phone.
  if (!isAndroidApp() || state.mode !== 'cloud') return false;
  try { return setPhoneReminders(reminderSchedule(state.meds.filter((m) => m.active !== false), state.profile)); } catch (e) { console.warn('[health] reminders', e); return false; }
}

/** Doses marked from a notification (Taken / Skip) while this page was closed. */
function applyReminderEvents(events) {
  for (const ev of events || []) {
    if (!ev || ev.kind !== 'med' || !/^med:/.test(String(ev.id))) continue;
    const medId = String(ev.id).slice(4);
    if (!state.meds.some((m) => m.id === medId) || !['taken', 'skipped'].includes(ev.action)) continue;
    logDose({ medId, date: ev.date, time: ev.time, status: ev.action, source: 'phone' }).catch(() => {});
  }
}

const SYNC_KEY = 'artha.health.lastSync';
/** Read the last `days` days from Health Connect (Samsung Health, Google Fit, Fitbit… write into it) and save them. */
const HC_ERRORS = {
  sdk: 'Health Connect sync needs Android 14 or newer',
  unavailable: 'Health Connect isn’t available on this phone right now',
  permission: 'Allow Artha to read Health Connect first — tap Connect',
  background: 'Keep Artha Health open on your phone while it syncs',
  'rate-limit': 'Health Connect asked Artha to slow down — try again in a few minutes',
  busy: 'Health Connect is busy — try again in a moment',
  timeout: 'Health Connect took too long — please try again',
  failed: 'Couldn’t read Health Connect — please try again',
};
const prettyType = (t) => String(t || 'Workout').replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export async function syncHealthConnect({ days = 30, quiet = false } = {}) {
  const info = healthInfo();
  if (!info || !info.available) throw new Error(HC_ERRORS[info && info.reason] || HC_ERRORS.unavailable);
  let res;
  try {
    res = await readHealthData(days);
  } catch (e) {
    throw new Error(HC_ERRORS[String(e && e.message)] || (e && e.message) || HC_ERRORS.failed);
  }
  const list = Array.isArray(res.days) ? res.days : [];
  const dailyRows = [];
  const bodyRows = [];
  const workoutRows = [];
  for (const d of list) {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date))) continue;
    const mine = state.daily.find((x) => x.date === d.date) || {};
    const row = { date: d.date, source: 'health_connect' };
    const put = (k, v) => { if (v != null && Number.isFinite(Number(v)) && Number(v) > 0) row[k] = Math.round(Number(v) * 10) / 10; };
    put('steps', d.steps); put('distance_km', d.distanceKm); put('active_kcal', d.activeKcal); put('total_kcal', d.totalKcal);
    put('resting_hr', d.restingHr); put('avg_hr', d.avgHr); put('sleep_min', d.sleepMin);
    if (d.sleepStart) row.sleep_start = d.sleepStart;
    if (d.sleepEnd) row.sleep_end = d.sleepEnd;
    if (!(Number(mine.water_ml) > 0) && Number(d.hydrationMl) > 0) row.water_ml = Math.round(Number(d.hydrationMl));
    if (Object.keys(row).length > 2) dailyRows.push(row);
    if (Number(d.weightKg) > 0) bodyRows.push({ date: d.date, kg: Math.round(Number(d.weightKg) * 10) / 10, body_fat: Number(d.bodyFat) > 0 ? Math.round(Number(d.bodyFat) * 10) / 10 : null, source: 'health_connect' });
    for (const ex of d.exercises || []) {
      if (!ex || !ex.id) continue;
      const ext = `hc:${ex.id}`;
      if (state.workouts.some((w) => w.ext_id === ext)) continue;
      const mins = ex.start && ex.end ? Math.round((Date.parse(ex.end) - Date.parse(ex.start)) / 60000) : null;
      workoutRows.push({ date: d.date, title: ex.title || prettyType(ex.type), started_at: ex.start || null, duration_min: mins, kcal: Number(ex.kcal) > 0 ? Math.round(ex.kcal) : null, exercises: [], source: 'health_connect', ext_id: ext });
    }
  }
  if (dailyRows.length) await upsertDaily(dailyRows, { quiet });
  if (bodyRows.length) await upsertRows('body', bodyRows, 'user_id,date,source', { quiet });
  if (workoutRows.length) await insertRows('workouts', workoutRows);
  const at = Date.now();
  try { localStorage.setItem(SYNC_KEY, String(at)); } catch { /* ignore */ }
  setH({ lastSync: at });
  return { days: dailyRows.length, weights: bodyRows.length, workouts: workoutRows.length };
}

function afterLoad() {
  let last = null;
  try { last = Number(localStorage.getItem(SYNC_KEY)) || null; } catch { last = null; }
  setH({ lastSync: last });
  if (!isAndroidApp()) { startDoseWatch(); return; }
  syncReminders();
  applyReminderEvents(takeReminderEvents());
  onAndroid((d) => { if (d && d.type === 'reminder-action') applyReminderEvents([d]); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') applyReminderEvents(takeReminderEvents()); });
  // Fresh numbers from Samsung Health / Health Connect when the app opens (at most hourly).
  const info = healthInfo();
  if (info && info.available && (info.granted || []).length && (!last || Date.now() - last > 3600000)) {
    syncHealthConnect({ days: last ? 7 : 30, quiet: true }).catch(() => {});
  }
}

// ------------------------------------------------------------------ in-tab medicine reminders (web; the Android app rings natively)
export const FOOD_WORDS = { empty: 'on an empty stomach', before: 'before food', with: 'with food', after: 'after food' };
const toMin = (t) => Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5));
const notified = new Set();
function checkDoses() {
  if (state.phase !== 'ready' || !state.meds.length) return;
  const d = today();
  const hmNow = nowHm();
  let list = [];
  try { list = doseStatus(state.meds, state.medLogs, { date: d, now: { date: d, time: hmNow } }); } catch { return; }
  for (const dose of list) {
    if (dose.log || dose.time > hmNow) continue;
    if (toMin(hmNow) - toMin(dose.time) > 30) continue; // nudge only in the first half hour
    const key = `${dose.medId}|${d}|${dose.time}`;
    if (notified.has(key)) continue;
    notified.add(key);
    const body = [dose.dose, FOOD_WORDS[dose.withFood]].filter(Boolean).join(' · ');
    toast(`Time for ${dose.name}${body ? ` — ${body}` : ''}`, {
      icon: 'medication', duration: 60000,
      action: { label: 'Taken', onClick: () => logDose({ medId: dose.medId, date: d, time: dose.time, status: 'taken' }).catch(() => {}) },
    });
    if (state.profile.browserReminders && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { new Notification(`Time for ${dose.name}`, { body: body || 'Open Artha Health to mark it taken', tag: key, icon: '../icons/icon-192.png' }); } catch { /* needs a service worker on some browsers */ }
    }
  }
}
let doseTimer = null;
function startDoseWatch() {
  if (doseTimer) return;
  checkDoses();
  doseTimer = setInterval(checkDoses, 30000);
}

// ------------------------------------------------------------------ your Artha account (shared with the money app) + file import
/** { ingest_token, telegram_chat_id } from your Artha profile (signed in only; null in the demo). */
export async function arthaAccount() {
  if (state.mode !== 'cloud' || !sb || !state.user) return null;
  const { data, error } = await sb.from('profiles').select('ingest_token, telegram_chat_id').eq('id', state.user.id).maybeSingle();
  if (error) throw new Error('Couldn’t read your Artha account');
  return data || {};
}

/** Save weights / steps from an imported file. Imported steps never replace numbers your phone already sent. */
export async function importHealthRows({ body = [], daily = [] } = {}) {
  const b = body.filter((r) => r && r.date && Number(r.kg) > 0)
    .map((r) => ({ date: r.date, kg: Number(r.kg), ...(r.body_fat != null ? { body_fat: Number(r.body_fat) } : {}), source: 'import' }));
  const have = new Map(state.daily.map((x) => [x.date, x]));
  const d = daily.filter((r) => r && r.date && Number(r.steps) > 0 && !(Number((have.get(r.date) || {}).steps) > 0))
    .map((r) => ({ date: r.date, steps: Math.round(Number(r.steps)), source: (have.get(r.date) || {}).source || 'import' }));
  for (let i = 0; i < b.length; i += 500) await upsertRows('body', b.slice(i, i + 500), 'user_id,date,source');
  for (let i = 0; i < d.length; i += 500) await upsertDaily(d.slice(i, i + 500));
  return { weights: b.length, days: d.length };
}
