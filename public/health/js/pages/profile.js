// Profile & goals: about you, your goal and pace, activity, training, food, how many times you eat (with the eating
// window), your daily targets in plain words, reminders and a medical ID — plus the first-run Onboarding wizard.
// Saved with saveProfile(); targets come from core/nutrition.js and the eating-pattern notes from core/meal-planner.js.
import { html, useState, useEffect, useMemo, useRef, cx } from '../../../js/lib/ui.js';
import { useRoute } from '../../../js/lib/router.js';
import { Icon, Button, Field, Toggle, Badge, Brand, Stat, fmtNum, fmtKg } from '../kit.js';
import { useH, saveProfile, toast, currentWeight, adaptive, isTrainingDay, today } from '../store.js';
import { targets as computeTargets } from '../core/nutrition.js';
import { eatingPatternInfo } from '../core/meal-planner.js';
import { dietSummary, nonvegDaysOf, WEEKDAYS, WEEK_ORDER } from '../core/foods.js';

// ------------------------------------------------------------------ choices (shared with the diet plan)
export const PATTERNS = [
  { n: 1, label: '1 meal', title: 'One meal a day', line: 'One complete plate in a short window. Simple, but a lot of protein to fit in one sitting.' },
  { n: 2, label: '2 meals', title: 'Two meals (16:8)', line: 'Two proper meals inside about 8 hours, nothing but water, tea or coffee the other 16.' },
  { n: 3, label: '3 meals', title: 'Three meals', line: 'Breakfast, lunch and dinner — easy to fit around family, work and medicines.' },
  { n: 4, label: '3 + snack', title: 'Three meals + a snack', line: 'A planned snack on top — handy for closing a protein gap.' },
  { n: 5, label: '5 small', title: 'Five small meals', line: 'Smaller plates every 2–3 hours — good for a small appetite or for gaining.' },
  { n: 6, label: '6 small', title: 'Six small meals', line: 'Six mini-meals — lots of chances for protein, but lots of eating to plan.' },
];
/** The diet page's quick switcher (5–6 small meals share one button). */
export const PATTERN_SWITCH = [
  { n: 1, label: '1 meal' }, { n: 2, label: '2 meals (16:8)' }, { n: 3, label: '3 meals' }, { n: 4, label: '3 + snacks' }, { n: 5, label: '5–6 small meals' },
];
/** The question for the coach about a pattern (worded so the offline coach recognises it too). */
export function patternQuestion(n) {
  const k = Number(n) || 3;
  const what = k === 1 ? 'eating one meal a day' : k === 2 ? 'eating two meals a day (16:8)' : k === 3 ? 'eating three meals a day'
    : k === 4 ? 'eating three meals and snacks' : 'eating 5–6 small meals a day';
  return `What are the pros and cons of ${what} for me?`;
}
/** Shortest sensible eating window (hours) for each number of meals. */
export const WINDOW_MIN_H = { 1: 1, 2: 3, 3: 6, 4: 8, 5: 9, 6: 10 };
export const ALLERGY_OPTIONS = [
  { key: 'peanut', label: 'Peanuts' }, { key: 'tree_nut', label: 'Tree nuts' }, { key: 'milk', label: 'Milk & dairy' }, { key: 'egg', label: 'Eggs' },
  { key: 'gluten', label: 'Gluten (wheat)' }, { key: 'soy', label: 'Soy' }, { key: 'fish', label: 'Fish' }, { key: 'shellfish', label: 'Shellfish' },
  { key: 'sesame', label: 'Sesame' },
];
export const allergyLabel = (k) => (ALLERGY_OPTIONS.find((a) => a.key === k) || { label: String(k).replace(/_/g, ' ') }).label;
/** The saved diet keys (profile.diet) and their old titles — kept for anything that still shows a bare diet key. */
export const DIETS = [
  { key: 'veg', title: 'Vegetarian', line: 'Dairy, no eggs or meat' },
  { key: 'egg', title: 'Vegetarian + eggs', line: 'Vegetarian + eggs' },
  { key: 'nonveg', title: 'Non-vegetarian', line: 'Eggs, chicken, fish, meat' },
  { key: 'vegan', title: 'Vegan', line: 'No dairy, eggs or meat' },
];
export const dietLabel = (k) => (DIETS.find((x) => x.key === k) || { title: '' }).title;
/** How you eat, in plain words ('Vegetarian + eggs', 'Non-vegetarian · veg on Tue & Sat'…) — use this rather than dietLabel. */
export { dietSummary };
// The question itself: veg or non-veg first, then eggs / Jain / vegan, or the days without non-veg.
const DIET_TYPES = [
  { key: 'veg', title: 'Vegetarian', line: 'No meat, chicken or fish' },
  { key: 'nonveg', title: 'Non-vegetarian', line: 'Chicken, fish, meat and eggs' },
];
const EGG_CHOICES = [{ key: 'yes', label: 'Yes, I eat eggs' }, { key: 'no', label: 'No eggs' }];
const WEEK = WEEK_ORDER.map((n) => ({ n, short: WEEKDAYS[n].slice(0, 3), long: WEEKDAYS[n] }));
const SEXES = [{ key: 'female', label: 'Female' }, { key: 'male', label: 'Male' }];
const GOALS = [
  { key: 'lose', title: 'Lose fat', line: 'Eat a little less than you burn and keep your muscle', icon: 'trending_down' },
  { key: 'maintain', title: 'Stay where I am', line: 'Eat about what you burn — get fitter and stronger', icon: 'trending_flat' },
  { key: 'gain', title: 'Gain muscle', line: 'Eat a little more than you burn and train hard', icon: 'trending_up' },
];
const ACTIVITY = [
  { key: 'sedentary', title: 'Mostly sitting', line: 'Desk job, under 5,000 steps, little exercise' },
  { key: 'light', title: 'Lightly active', line: '5,000–7,000 steps or 1–3 workouts a week' },
  { key: 'moderate', title: 'Moderately active', line: '7,000–10,000 steps or 3–5 workouts a week' },
  { key: 'active', title: 'Very active', line: '10,000+ steps and hard training 6–7 days a week' },
  { key: 'athlete', title: 'Athlete or physical job', line: 'Manual work all day, or training twice a day' },
];
const SPLITS = [
  { key: 'full_body', title: 'Full body', line: 'The whole body each time — best for 2–3 days' },
  { key: 'upper_lower', title: 'Upper / lower', line: 'Upper body one day, legs the next — 4 days' },
  { key: 'ppl', title: 'Push / pull / legs', line: 'Chest & shoulders, back & arms, legs — 3–6 days' },
  { key: 'bro', title: 'One muscle a day', line: 'Chest day, back day, leg day… — 5–6 days' },
];
const EQUIPMENT = [{ key: 'gym', label: 'Gym' }, { key: 'home', label: 'Home (dumbbells)' }, { key: 'bodyweight', label: 'No equipment' }];
const CUISINES = [{ key: 'north', label: 'North Indian' }, { key: 'south', label: 'South Indian' },
  { key: 'west', label: 'Gujarati / Maharashtrian' }, { key: 'east', label: 'Bengali / Odia' }];
const COOKING = [{ key: 'quick', label: 'Quick (under 20 min)' }, { key: 'normal', label: 'I don’t mind cooking' }];
const BLOOD = ['', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const WATER_EVERY = [60, 90, 120, 180];
const ZONES = [
  ['Asia/Kolkata', 'India (IST)'], ['Asia/Dubai', 'Gulf (Dubai)'], ['Asia/Singapore', 'Singapore'], ['Europe/London', 'UK (London)'],
  ['Europe/Berlin', 'Central Europe'], ['America/New_York', 'US East'], ['America/Los_Angeles', 'US West'], ['Australia/Sydney', 'Australia (Sydney)'],
];

// ------------------------------------------------------------------ draft ⇄ profile
const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const inRange = (v, lo, hi) => v != null && v >= lo && v <= hi;
const r = (v, dp = 1) => (v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const toMin = (t) => (/^\d{1,2}:\d{2}$/.test(String(t || '')) ? Number(String(t).split(':')[0]) * 60 + Number(String(t).split(':')[1]) : null);
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
/** Hours between eatingWindow.from and .to (null if it doesn't make sense). */
export function windowHours(w) {
  const a = toMin(w && w.from);
  const b = toMin(w && w.to);
  return a == null || b == null || b <= a ? null : (b - a) / 60;
}

const DEFAULTS = {
  name: '', sex: '', age: '', heightCm: '', startKg: '', goal: '', goalKg: '', ratePerWeek: 0.5, activity: 'light',
  trainingDays: 3, split: 'full_body', equipment: 'gym', diet: '', jain: false, cuisine: ['north', 'south'], allergies: [], dislikes: [],
  mealsPerDay: 3, eatingWindow: { from: '08:00', to: '21:00' }, cookingTime: 'normal', targets: {}, stepsGoal: 8000, sleepGoalH: 8,
  reminders: { water: { on: false, every: 120, from: '09:00', to: '21:00' }, workout: { on: false, time: '19:00' }, weigh: { on: false, time: '07:30' } },
  medicalId: { bloodGroup: '', conditions: '', allergies: '', emergencyName: '', emergencyPhone: '' }, timezone: 'Asia/Kolkata',
  // draft-only answers behind profile.diet: veg / non-veg, eggs (yes / no / not answered yet) and vegan
  dietType: '', eggs: '', vegan: false, nonvegDays: [], eggsOnVegDays: false,
};
const str = (v) => (v == null ? '' : String(v));
/** profile.diet + jain → the "How you eat" answers. Older profiles load as they behaved: Jain was always vegetarian without eggs. */
function dietDraft(p) {
  const jain = !!p.jain;
  switch (p.diet) {
    case 'nonveg': return jain ? { dietType: 'veg', eggs: '', vegan: false, jain } : { dietType: 'nonveg', eggs: '', vegan: false, jain: false };
    case 'egg': return { dietType: 'veg', eggs: 'yes', vegan: false, jain };
    case 'veg': return { dietType: 'veg', eggs: 'no', vegan: false, jain };
    case 'vegan': return { dietType: 'veg', eggs: 'no', vegan: true, jain };
    default: return { dietType: '', eggs: '', vegan: false, jain };
  }
}
/** Jain and vegan meals have no eggs, so the egg question is answered for you. */
const eggsLocked = (d) => d.dietType === 'veg' && !!(d.jain || d.vegan);
/** The "How you eat" answers → profile.diet, jain, nonvegDays (0 = Sunday … 6 = Saturday) and eggsOnVegDays. */
function dietOut(d) {
  if (d.dietType === 'nonveg') {
    const days = nonvegDaysOf(d);
    return { diet: 'nonveg', jain: false, nonvegDays: days, eggsOnVegDays: days.length > 0 && !!d.eggsOnVegDays };
  }
  if (d.dietType === 'veg') {
    const diet = d.vegan ? 'vegan' : !eggsLocked(d) && d.eggs === 'yes' ? 'egg' : 'veg';
    return { diet, jain: !!d.jain, nonvegDays: [], eggsOnVegDays: false };
  }
  return { diet: null, jain: !!d.jain, nonvegDays: [], eggsOnVegDays: false };
}
/** A saved profile → the editable draft (inputs hold strings; nested objects always present). */
function toDraft(p = {}) {
  const rem = p.reminders || {};
  const t = p.targets || {};
  return {
    ...DEFAULTS, ...p, ...dietDraft(p), nonvegDays: p.diet === 'nonveg' ? nonvegDaysOf(p) : [], eggsOnVegDays: !!p.eggsOnVegDays,
    name: str(p.name), age: str(p.age), heightCm: str(p.heightCm), startKg: str(p.startKg), goalKg: str(p.goalKg),
    ratePerWeek: p.ratePerWeek > 0 ? p.ratePerWeek : DEFAULTS.ratePerWeek,
    trainingDays: p.trainingDays != null && p.trainingDays !== '' && Number.isFinite(Number(p.trainingDays)) ? Number(p.trainingDays) : DEFAULTS.trainingDays,
    split: p.split || DEFAULTS.split, equipment: p.equipment || DEFAULTS.equipment, activity: p.activity || DEFAULTS.activity,
    cookingTime: p.cookingTime || DEFAULTS.cookingTime,
    cuisine: Array.isArray(p.cuisine) ? p.cuisine : DEFAULTS.cuisine, allergies: Array.isArray(p.allergies) ? p.allergies : [],
    dislikes: Array.isArray(p.dislikes) ? p.dislikes : [], mealsPerDay: Math.min(6, Math.max(1, Number(p.mealsPerDay) || 3)),
    eatingWindow: { ...DEFAULTS.eatingWindow, ...(p.eatingWindow || {}) },
    targets: { kcal: str(t.kcal), protein: str(t.protein), waterMl: str(t.waterMl), steps: str(t.steps) },
    reminders: {
      water: { ...DEFAULTS.reminders.water, ...(rem.water || {}) }, workout: { ...DEFAULTS.reminders.workout, ...(rem.workout || {}) },
      weigh: { ...DEFAULTS.reminders.weigh, ...(rem.weigh || {}) },
    },
    medicalId: { ...DEFAULTS.medicalId, ...(p.medicalId || {}) },
    sleepGoalH: str(p.sleepGoalH ?? DEFAULTS.sleepGoalH), timezone: p.timezone || DEFAULTS.timezone,
  };
}
/** The draft → profile fields (numbers parsed, text trimmed, empty overrides dropped). */
function toProfile(d) {
  const t = {};
  for (const k of ['kcal', 'protein', 'waterMl', 'steps']) { const v = n(d.targets[k]); if (v != null) t[k] = Math.round(v); }
  const m = d.medicalId;
  return {
    name: str(d.name).trim(), sex: d.sex || null, age: r(n(d.age), 0), heightCm: r(n(d.heightCm)), startKg: r(n(d.startKg)), timezone: d.timezone,
    goal: d.goal || null, goalKg: r(n(d.goalKg)), ratePerWeek: d.goal === 'maintain' ? 0 : r(n(d.ratePerWeek), 2),
    activity: d.activity, sleepGoalH: r(n(d.sleepGoalH)) || 8,
    trainingDays: Number(d.trainingDays) || 0, split: d.split, equipment: d.equipment,
    ...dietOut(d), cuisine: [...d.cuisine], allergies: [...d.allergies], dislikes: [...d.dislikes], cookingTime: d.cookingTime,
    mealsPerDay: Number(d.mealsPerDay) || 3, eatingWindow: { from: d.eatingWindow.from, to: d.eatingWindow.to },
    targets: t, stepsGoal: t.steps || 8000,
    reminders: {
      water: { on: !!d.reminders.water.on, every: Number(d.reminders.water.every) || 120, from: d.reminders.water.from, to: d.reminders.water.to },
      workout: { on: !!d.reminders.workout.on, time: d.reminders.workout.time }, weigh: { on: !!d.reminders.weigh.on, time: d.reminders.weigh.time },
    },
    medicalId: {
      bloodGroup: m.bloodGroup || '', conditions: str(m.conditions).trim(), allergies: str(m.allergies).trim(),
      emergencyName: str(m.emergencyName).trim(), emergencyPhone: str(m.emergencyPhone).trim(),
    },
  };
}

// ------------------------------------------------------------------ validation (inline red errors)
const bmiOf = (kg, cm) => (kg && cm ? kg / ((cm / 100) ** 2) : null);
function maxRate(goal, kg) {
  if (goal === 'gain') return 0.5;
  return kg ? Math.max(0.25, Math.min(1, Math.floor((kg * 0.01) / 0.05) * 0.05)) : 1;
}
function paceOptions(goal, kg) {
  const all = goal === 'gain' ? [0.1, 0.25, 0.5] : [0.25, 0.5, 0.75, 1];
  const max = maxRate(goal, kg);
  return all.filter((x) => x <= max + 1e-9);
}
const V = {
  about(d) {
    const e = {};
    if (str(d.name).length > 40) e.name = 'Keep the name under 40 characters';
    if (!SEXES.some((o) => o.key === d.sex)) e.sex = 'Choose one — it changes how your calories are worked out';
    if (!inRange(n(d.age), 13, 100)) e.age = 'Enter your age (13–100)';
    if (!inRange(n(d.heightCm), 120, 230)) e.heightCm = 'Enter your height in cm (120–230)';
    if (!inRange(n(d.startKg), 30, 250)) e.startKg = 'Enter your weight in kg (30–250)';
    return e;
  },
  goal(d, ctx = {}) {
    const e = {};
    if (!GOALS.some((g) => g.key === d.goal)) { e.goal = 'Choose a goal'; return e; }
    const w = ctx.nowKg || n(d.startKg);
    const g = n(d.goalKg);
    if (d.goal === 'maintain') {
      if (g != null && !inRange(g, 30, 250)) e.goalKg = 'Enter a weight between 30 and 250 kg, or leave it empty';
      return e;
    }
    if (g == null) e.goalKg = 'Enter your goal weight in kg';
    else if (!inRange(g, 30, 250)) e.goalKg = 'Enter a goal weight between 30 and 250 kg';
    else if (d.goal === 'lose' && w && g >= w) e.goalKg = `To lose weight, pick a goal below ${fmtKg(w)}`;
    else if (d.goal === 'gain' && w && g <= w) e.goalKg = `To gain, pick a goal above ${fmtKg(w)}`;
    else if ((bmiOf(g, n(d.heightCm)) || 99) < 16) e.goalKg = 'That’s far below a healthy weight for your height — please pick a higher goal';
    if (!paceOptions(d.goal, w).includes(Number(d.ratePerWeek))) e.ratePerWeek = `Choose a pace — up to ${maxRate(d.goal, w)} kg a week is sensible for you`;
    return e;
  },
  activity(d) {
    const e = {};
    if (!ACTIVITY.some((a) => a.key === d.activity)) e.activity = 'Choose how active you are';
    if (!inRange(n(d.sleepGoalH), 5, 11)) e.sleepGoalH = 'Enter a sleep goal between 5 and 11 hours';
    return e;
  },
  training(d) {
    const e = {};
    if (!inRange(n(d.trainingDays), 0, 7)) e.trainingDays = 'Choose 0–7 days';
    return e;
  },
  food(d) {
    const e = {};
    if (!DIET_TYPES.some((x) => x.key === d.dietType)) e.diet = 'Choose how you eat';
    else if (d.dietType === 'veg' && !eggsLocked(d) && !EGG_CHOICES.some((x) => x.key === d.eggs)) e.eggs = 'Tell us if you eat eggs';
    else if (d.dietType === 'nonveg' && nonvegDaysOf(d).length === 7) e.nonvegDays = 'That’s every day — choose Vegetarian instead';
    if (d.dislikes.length > 30) e.dislikes = 'Keep it to 30 foods or fewer';
    return e;
  },
  pattern(d) {
    const e = {};
    const k = Number(d.mealsPerDay);
    if (!inRange(k, 1, 6)) e.mealsPerDay = 'Choose how many times you eat';
    const a = toMin(d.eatingWindow.from);
    const b = toMin(d.eatingWindow.to);
    if (a == null) e.windowFrom = 'Enter a start time';
    if (b == null) e.windowTo = 'Enter an end time';
    else if (a != null && b <= a) e.windowTo = 'End the window after it starts (same day)';
    else if (a != null && inRange(k, 1, 6) && (b - a) / 60 < WINDOW_MIN_H[k]) {
      const h = WINDOW_MIN_H[k];
      e.windowTo = `For ${k === 1 ? 'one meal' : `${k} meals`}, keep the window at least ${h} hour${h === 1 ? '' : 's'}`;
    }
    return e;
  },
  targets(d, ctx = {}) {
    const e = {};
    const t = d.targets;
    const kcal = n(t.kcal);
    if (str(t.kcal).trim() && !inRange(kcal, 1000, 6000)) e.kcal = 'Enter 1,000–6,000 kcal, or leave it empty for automatic';
    else if (kcal != null && ctx.bmr && kcal < ctx.bmr * 0.85) {
      e.kcal = `That’s well below what your body burns at rest (${fmtNum(ctx.bmr)} kcal) — talk to a doctor or dietitian before going that low`;
    }
    if (str(t.protein).trim() && !inRange(n(t.protein), 30, 400)) e.protein = 'Enter 30–400 g, or leave it empty for automatic';
    if (str(t.waterMl).trim() && !inRange(n(t.waterMl), 1000, 8000)) e.waterMl = 'Enter 1,000–8,000 ml, or leave it empty for automatic';
    if (str(t.steps).trim() && !inRange(n(t.steps), 1000, 50000)) e.steps = 'Enter 1,000–50,000 steps, or leave it empty';
    return e;
  },
  reminders(d) {
    const e = {};
    const w = d.reminders.water;
    if (w.on) {
      const a = toMin(w.from);
      const b = toMin(w.to);
      if (a == null || b == null || b <= a) e.waterTo = 'End the water reminders after they start';
    }
    if (d.reminders.workout.on && toMin(d.reminders.workout.time) == null) e.workoutTime = 'Enter a time';
    if (d.reminders.weigh.on && toMin(d.reminders.weigh.time) == null) e.weighTime = 'Enter a time';
    return e;
  },
  medical(d) {
    const e = {};
    const ph = str(d.medicalId.emergencyPhone).trim();
    if (ph && (!/^\+?[\d\s()-]{7,20}$/.test(ph) || ph.replace(/\D/g, '').length < 7)) e.emergencyPhone = 'Enter a phone number like +91 98765 43210';
    if (str(d.medicalId.conditions).length > 500) e.conditions = 'Keep this under 500 characters';
    if (str(d.medicalId.allergies).length > 300) e.medAllergies = 'Keep this under 300 characters';
    return e;
  },
};
/** Element id for an error key (some keys live in nested objects). */
const ERR_ID = { windowFrom: 'win-from', windowTo: 'win-to', waterTo: 'water-to', workoutTime: 'workout-time', weighTime: 'weigh-time',
  medAllergies: 'med-allergies', kcal: 't-kcal', protein: 't-protein', waterMl: 't-water', steps: 't-steps', nonvegDays: 'nonveg-days' };
function focusFirst(prefix, errors) {
  const k = Object.keys(errors)[0];
  if (!k) return;
  setTimeout(() => {
    const el = document.getElementById(`${prefix}-${ERR_ID[k] || k}`);
    if (!el) return;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    try { el.focus({ preventScroll: true }); } catch { el.focus(); }
  }, 20);
}

// ------------------------------------------------------------------ small form widgets
/** Single choice as Artha's segmented control (radio semantics). */
function Seg({ id, options, value, onChange, invalid, label, disabled = false }) {
  return html`<div id=${id} class=${cx('seg nu-seg', invalid && 'err', disabled && 'off')} role="radiogroup" aria-label=${label} aria-invalid=${!!invalid}
    aria-disabled=${disabled ? 'true' : null} tabindex="-1">
    ${options.map((o) => html`<button type="button" role="radio" aria-checked=${String(o.key) === String(value)}
      class=${String(o.key) === String(value) ? 'on' : ''} disabled=${disabled}
      onClick=${() => onChange(o.key)}>${o.label}</button>`)}
  </div>`;
}
/** Single choice as cards with a title and one line of explanation. */
function Options({ id, options, value, onChange, invalid, cols = 2, label }) {
  return html`<div id=${id} class=${cx('nu-opts', `c${cols}`, invalid && 'err')} role="radiogroup" aria-label=${label} aria-invalid=${!!invalid} tabindex="-1">
    ${options.map((o) => {
      const on = String(o.key) === String(value);
      return html`<button type="button" role="radio" aria-checked=${on} class=${cx('nu-opt', on && 'on')} onClick=${() => onChange(o.key)}>
        ${o.icon && html`<span class="nu-opt-icon"><${Icon} name=${o.icon} /></span>`}
        <span class="grow"><b>${o.title || o.label}</b>${o.line && html`<span>${o.line}</span>`}</span>
        <${Icon} name=${on ? 'check_circle' : 'radio_button_unchecked'} fill=${on} class="nu-opt-tick" />
      </button>`;
    })}
  </div>`;
}
/** Several choices as toggle chips. */
function MultiChips({ id, options, values, onChange, label }) {
  const toggle = (k) => onChange(values.includes(k) ? values.filter((x) => x !== k) : [...values, k]);
  return html`<div id=${id} class="nu-chipset" role="group" aria-label=${label}>
    ${options.map((o) => {
      const on = values.includes(o.key);
      return html`<button type="button" class=${cx('nu-pick', on && 'on')} aria-pressed=${on} onClick=${() => toggle(o.key)}>
        <${Icon} name=${on ? 'check' : 'add'} />${o.label}
      </button>`;
    })}
  </div>`;
}
/** Free words as removable chips (Enter or comma adds). */
function TagInput({ id, values, onChange, placeholder, max = 30, invalid }) {
  const [text, setText] = useState('');
  const add = (raw) => {
    const parts = String(raw).split(/[,;\n]+/).map((x) => x.trim().toLowerCase().slice(0, 30)).filter(Boolean);
    if (!parts.length) { setText(''); return; }
    onChange([...new Set([...values, ...parts])].slice(0, max));
    setText('');
  };
  return html`<div class=${cx('nu-tags', invalid && 'err')}>
    ${values.map((v) => html`<span class="nu-tag" key=${v}>${v}<button type="button" aria-label=${`Remove ${v}`}
      onClick=${() => onChange(values.filter((x) => x !== v))}><${Icon} name="close" /></button></span>`)}
    <input id=${id} value=${text} placeholder=${values.length ? 'Add another…' : placeholder} aria-invalid=${!!invalid} enterkeyhint="done"
      onInput=${(e) => { const v = e.currentTarget.value; if (/[,;]/.test(v)) add(v); else setText(v); }}
      onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); add(text);
        } else if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1)); }}
      onBlur=${() => add(text)} />
  </div>`;
}
function NumInput({ id, value, onInput, unit, min, max, step = 'any', invalid, placeholder }) {
  return html`<div class="nu-num">
    <input id=${id} class="input" type="number" inputmode="decimal" min=${min} max=${max} step=${step} placeholder=${placeholder}
      value=${value ?? ''} aria-invalid=${!!invalid} onInput=${(e) => onInput(e.currentTarget.value)} />
    ${unit && html`<span class="nu-num-unit">${unit}</span>`}
  </div>`;
}
function TimeInput({ id, value, onInput, invalid, label }) {
  return html`<input id=${id} class="input nu-time" type="time" value=${value || ''} aria-label=${label} aria-invalid=${!!invalid}
    onInput=${(e) => onInput(e.currentTarget.value)} />`;
}

// ------------------------------------------------------------------ field groups (Profile + Onboarding)
function AboutFields({ d, set, errors: e, p }) {
  const zones = ZONES.some(([z]) => z === d.timezone) ? ZONES : [[d.timezone, d.timezone], ...ZONES];
  const bz = browserZone();
  return html`<div class="form-grid">
    <${Field} label="Your name" htmlFor=${`${p}-name`} error=${e.name} hint="What your coach calls you (optional)">
      <input id=${`${p}-name`} class="input" autocomplete="given-name" maxlength="40" placeholder="e.g. Priya" value=${d.name}
        aria-invalid=${!!e.name} onInput=${(ev) => set({ name: ev.currentTarget.value })} />
    <//>
    <${Field} label="Sex" error=${e.sex} hint="Used in the calorie formula">
      <${Seg} id=${`${p}-sex`} label="Sex" options=${SEXES} value=${d.sex} invalid=${e.sex} onChange=${(v) => set({ sex: v })} />
    <//>
    <${Field} label="Age" htmlFor=${`${p}-age`} error=${e.age}>
      <${NumInput} id=${`${p}-age`} value=${d.age} unit="years" min="13" max="100" step="1" placeholder="e.g. 30" invalid=${e.age}
        onInput=${(v) => set({ age: v })} />
    <//>
    <${Field} label="Height" htmlFor=${`${p}-heightCm`} error=${e.heightCm}>
      <${NumInput} id=${`${p}-heightCm`} value=${d.heightCm} unit="cm" min="120" max="230" placeholder="e.g. 168" invalid=${e.heightCm}
        onInput=${(v) => set({ heightCm: v })} />
    <//>
    <${Field} label=${p === 'p' ? 'Starting weight' : 'Weight today'} htmlFor=${`${p}-startKg`} error=${e.startKg}
      hint=${p === 'p' ? 'Daily weigh-ins update your trend — this is where you started' : 'Roughly is fine — you can log daily weigh-ins later'}>
      <${NumInput} id=${`${p}-startKg`} value=${d.startKg} unit="kg" min="30" max="250" placeholder="e.g. 72" invalid=${e.startKg}
        onInput=${(v) => set({ startKg: v })} />
    <//>
    ${p === 'p' && html`<${Field} label="Time zone" htmlFor=${`${p}-timezone`} hint="Reminders and “today” follow this">
      <select id=${`${p}-timezone`} class="select" value=${d.timezone} onChange=${(ev) => set({ timezone: ev.currentTarget.value })}>
        ${zones.map(([z, l]) => html`<option value=${z}>${l}</option>`)}
        ${bz && !zones.some(([z]) => z === bz) && html`<option value=${bz}>${bz} (this device)</option>`}
      </select>
    <//>`}
  </div>`;
}

function GoalFields({ d, set, errors: e, p, nowKg }) {
  const w = nowKg || n(d.startKg);
  const g = n(d.goalKg);
  const paces = paceOptions(d.goal, w);
  const rate = Number(d.ratePerWeek);
  const toward = (d.goal === 'lose' && g < w) || (d.goal === 'gain' && g > w);
  const weeks = d.goal !== 'maintain' && w && g && rate > 0 && toward ? Math.ceil(Math.abs(w - g) / rate) : null;
  const bmi = bmiOf(g, n(d.heightCm));
  const paceHint = weeks ? `About ${weeks} week${weeks === 1 ? '' : 's'} to reach ${fmtKg(g)} at this pace`
    : d.goal === 'lose' ? 'Up to 1% of your weight a week keeps muscle' : 'Slow gains keep fat gain low';
  const goalHint = bmi && bmi < 18.5 ? html`<span class="warn-text">That’s under a healthy weight for your height (BMI ${r(bmi)}).</span>`
    : w ? `You’re at ${fmtKg(w)} now` : '';
  return html`<div class="col gap-16">
    <${Field} error=${e.goal}>
      <${Options} id=${`${p}-goal`} label="Goal" cols="3" options=${GOALS} value=${d.goal} invalid=${e.goal}
        onChange=${(v) => set({ goal: v, ratePerWeek: paceOptions(v, w).includes(rate) ? rate : (v === 'gain' ? 0.25 : 0.5) })} />
    <//>
    ${d.goal && d.goal !== 'maintain' && html`<div class="form-grid">
      <${Field} label="Goal weight" htmlFor=${`${p}-goalKg`} error=${e.goalKg}
        hint=${goalHint}>
        <${NumInput} id=${`${p}-goalKg`} value=${d.goalKg} unit="kg" min="30" max="250" placeholder=${d.goal === 'lose' ? 'e.g. 68' : 'e.g. 75'}
          invalid=${e.goalKg} onInput=${(v) => set({ goalKg: v })} />
      <//>
      <${Field} label="Pace" error=${e.ratePerWeek}
        hint=${paceHint}>
        <${Seg} id=${`${p}-ratePerWeek`} label="Pace per week" options=${paces.map((x) => ({ key: x, label: `${x} kg/wk` }))} value=${rate}
          invalid=${e.ratePerWeek} onChange=${(v) => set({ ratePerWeek: v })} />
      <//>
    </div>`}
    ${d.goal === 'maintain' && html`<div class="form-grid"><${Field} label="Weight to stay around (optional)" htmlFor=${`${p}-goalKg`} error=${e.goalKg}>
      <${NumInput} id=${`${p}-goalKg`} value=${d.goalKg} unit="kg" min="30" max="250" placeholder=${w ? String(w) : ''} invalid=${e.goalKg}
        onInput=${(v) => set({ goalKg: v })} />
    <//></div>`}
  </div>`;
}

function ActivityFields({ d, set, errors: e, p, sleep = true }) {
  return html`<div class="col gap-16">
    <${Field} error=${e.activity} hint="Count your normal day as well as workouts — it changes your calories">
      <${Options} id=${`${p}-activity`} label="Activity level" cols="1" options=${ACTIVITY} value=${d.activity} invalid=${e.activity}
        onChange=${(v) => set({ activity: v })} />
    <//>
    ${sleep && html`<div class="form-grid"><${Field} label="Sleep goal" htmlFor=${`${p}-sleepGoalH`} error=${e.sleepGoalH} hint="7–9 hours suits most adults">
      <${NumInput} id=${`${p}-sleepGoalH`} value=${d.sleepGoalH} unit="hours" min="5" max="11" step="0.5" invalid=${e.sleepGoalH}
        onInput=${(v) => set({ sleepGoalH: v })} />
    <//></div>`}
  </div>`;
}

function TrainingFields({ d, set, errors: e, p }) {
  const days = Number(d.trainingDays) || 0;
  const hint = days ? `${days} day${days === 1 ? '' : 's'} a week — training days get a little more food`
    : 'Not training yet? That’s fine — walking still counts';
  return html`<div class="col gap-16">
    <${Field} label="Workouts a week" error=${e.trainingDays} hint=${hint}>
      <${Seg} id=${`${p}-trainingDays`} label="Workouts a week" options=${[0, 1, 2, 3, 4, 5, 6, 7].map((x) => ({ key: x, label: String(x) }))}
        value=${days} invalid=${e.trainingDays} onChange=${(v) => set({ trainingDays: v })} />
    <//>
    ${days > 0 && html`<${Field} label="How you split your workouts">
        <${Options} id=${`${p}-split`} label="Split" options=${SPLITS} value=${d.split} onChange=${(v) => set({ split: v })} />
      <//>
      <${Field} label="Where you train">
        <${Seg} id=${`${p}-equipment`} label="Equipment" options=${EQUIPMENT} value=${d.equipment} onChange=${(v) => set({ equipment: v })} />
      <//>`}
  </div>`;
}

/** India's veg / non-veg food mark (green square + dot, brown square + triangle), drawn in CSS. size: '' | 'sm' | 'xs'. */
export function FoodMark({ kind = 'veg', size = '' }) {
  return html`<i class=${cx('nu-fmark', kind === 'nonveg' ? 'nonveg' : 'veg', size)} aria-hidden="true"></i>`;
}
/** "How you eat" as a badge with the food mark: 'Vegetarian + eggs', 'Non-vegetarian · veg on Tue & Sat'… (nothing if not set). */
export function DietBadge({ profile, tone }) {
  const p = profile || {};
  const text = dietSummary(p);
  if (!text) return null;
  return html`<span class=${cx('badge nu-dietbadge', tone)} data-test="diet-badge">
    <${FoodMark} kind=${p.diet === 'nonveg' && !p.jain ? 'nonveg' : 'veg'} size="xs" />${text}</span>`;
}
/** Vegetarian or non-vegetarian: two big cards with the food marks (radio semantics). */
function DietChoice({ id, value, onChange, invalid }) {
  return html`<div id=${id} class=${cx('nu-dietcards', invalid && 'err')} role="radiogroup" aria-label="How you eat" aria-invalid=${!!invalid}
    tabindex="-1">
    ${DIET_TYPES.map((o) => {
      const on = o.key === value;
      return html`<button type="button" role="radio" aria-checked=${on} class=${cx('nu-dietcard', o.key, on && 'on')}
        onClick=${() => onChange(o.key)} data-test=${`diet-${o.key}`}>
        <span class="nu-dietcard-top"><${FoodMark} kind=${o.key} />
          <${Icon} name=${on ? 'check_circle' : 'radio_button_unchecked'} fill=${on} class="nu-opt-tick" /></span>
        <b>${o.title}</b><span class="nu-dietcard-line">${o.line}</span>
      </button>`;
    })}
  </div>`;
}
/** Weekday chips, Monday first (values: 0 = Sunday … 6 = Saturday). */
function DayChips({ id, values, onChange, invalid, label }) {
  const toggle = (n) => onChange(values.includes(n) ? values.filter((x) => x !== n) : [...values, n].sort((a, b) => a - b));
  return html`<div id=${id} class=${cx('nu-days', invalid && 'err')} role="group" aria-label=${label} tabindex="-1">
    ${WEEK.map((w) => {
      const on = values.includes(w.n);
      return html`<button type="button" class=${cx('nu-day', on && 'on')} aria-pressed=${on} aria-label=${w.long} title=${w.long}
        onClick=${() => toggle(w.n)} data-test=${`day-${w.n}`}>${w.short}</button>`;
    })}
  </div>`;
}
const toggleLabel = (title, line) => html`<b>${title}</b> <span class="muted">— ${line}</span>`;

/** Veg or non-veg; for veg: eggs (must be answered), Jain, vegan; for non-veg: the days without non-veg (+ eggs on those days). */
function DietFields({ d, set, errors: e, p }) {
  const locked = eggsLocked(d);
  const days = nonvegDaysOf(d);
  // Non-veg leaves no room for Jain or vegan; back on veg, the egg question comes back as you last answered it.
  const choose = (v) => set(v === 'nonveg' ? { dietType: v, jain: false, vegan: false } : { dietType: v });
  const why = d.jain && d.vegan ? 'Jain and vegan' : d.jain ? 'Jain' : 'Vegan';
  return html`<div class="nu-diet">
    <${Field} label="How you eat" error=${e.diet}>
      <${DietChoice} id=${`${p}-diet`} value=${d.dietType} invalid=${e.diet} onChange=${choose} />
    <//>
    ${d.dietType === 'veg' && html`<div class="nu-dietsub veg" data-test="diet-more">
      <${Field} label="Do you eat eggs?" error=${e.eggs} hint=${locked ? `${why} meals have no eggs.` : ''}>
        <${Seg} id=${`${p}-eggs`} label="Do you eat eggs?" options=${EGG_CHOICES} value=${locked ? 'no' : d.eggs} invalid=${e.eggs}
          disabled=${locked} onChange=${(v) => set({ eggs: v })} />
      <//>
      <div class="nu-dietsub-toggles">
        <${Toggle} id=${`${p}-jain`} checked=${d.jain} onChange=${(v) => set({ jain: v })}
          label=${toggleLabel('Jain', 'no onion, garlic, potato or other root vegetables')} />
        <${Toggle} id=${`${p}-vegan`} checked=${d.vegan} onChange=${(v) => set({ vegan: v })}
          label=${toggleLabel('Vegan', 'no milk, curd, paneer or ghee either')} />
      </div>
    </div>`}
    ${d.dietType === 'nonveg' && html`<div class="nu-dietsub nonveg" data-test="diet-more">
      <${Field} label="Days you don’t eat non-veg" error=${e.nonvegDays}
        hint=${days.length ? `Plans for those days are vegetarian${d.eggsOnVegDays ? ' (eggs are fine)' : ''}.`
          : 'Optional — e.g. many people skip non-veg on Tuesdays, Thursdays or Saturdays.'}>
        <${DayChips} id=${`${p}-nonveg-days`} label="Days you don’t eat non-veg" values=${days} invalid=${e.nonvegDays}
          onChange=${(v) => set({ nonvegDays: v })} />
      <//>
      ${days.length > 0 && html`<div class="nu-dietsub-toggles">
        <${Toggle} id=${`${p}-eggs-veg-days`} checked=${d.eggsOnVegDays} onChange=${(v) => set({ eggsOnVegDays: v })}
          label="Eggs are fine on those days" />
      </div>`}
    </div>`}
  </div>`;
}

function FoodFields({ d, set, errors: e, p, compact = false }) {
  const known = (a) => ALLERGY_OPTIONS.some((o) => o.key === a);
  return html`<div class="col gap-16">
    <${DietFields} d=${d} set=${set} errors=${e} p=${p} />
    <${Field} label="Allergies" hint="Always left out of every plan and suggestion">
      <${MultiChips} id=${`${p}-allergies`} label="Allergies" options=${ALLERGY_OPTIONS} values=${d.allergies.filter(known)}
        onChange=${(v) => set({ allergies: [...v, ...d.allergies.filter((a) => !known(a))] })} />
    <//>
    ${!compact && html`<${Field} label="Other allergies" htmlFor=${`${p}-allergy-more`} hint="Type and press Enter, e.g. mushroom">
        <${TagInput} id=${`${p}-allergy-more`} values=${d.allergies.filter((a) => !known(a))} placeholder="Anything else you’re allergic to"
          onChange=${(v) => set({ allergies: [...d.allergies.filter(known), ...v] })} />
      <//>
      <${Field} label="Foods you don’t like" htmlFor=${`${p}-dislikes`} error=${e.dislikes} hint="We’ll avoid them where we can">
        <${TagInput} id=${`${p}-dislikes`} values=${d.dislikes} placeholder="e.g. karela, baingan" invalid=${e.dislikes}
          onChange=${(v) => set({ dislikes: v })} />
      <//>
      <${Field} label="Cuisines you like">
        <${MultiChips} id=${`${p}-cuisine`} label="Cuisines" options=${CUISINES} values=${d.cuisine} onChange=${(v) => set({ cuisine: v })} />
      <//>
      <${Field} label="Cooking time">
        <${Seg} id=${`${p}-cookingTime`} label="Cooking time" options=${COOKING} value=${d.cookingTime} onChange=${(v) => set({ cookingTime: v })} />
      <//>`}
  </div>`;
}

function patternInfoFor(d) {
  try { return eatingPatternInfo(toProfile(d)); } catch { return null; }
}

/** Pros / cons / for-you lists of an eating pattern (also used on the diet plan). */
export function ProsCons({ info, max = 3, tips = false }) {
  if (!info) return null;
  return html`<div class="nu-pc">
      <div><div class="nu-pc-h pos"><${Icon} name="thumb_up" />Pros</div><ul>${(info.pros || []).slice(0, max).map((x) => html`<li>${x}</li>`)}</ul></div>
      <div><div class="nu-pc-h neg"><${Icon} name="thumb_down" />Cons</div><ul>${(info.cons || []).slice(0, max).map((x) => html`<li>${x}</li>`)}</ul></div>
    </div>
    ${(info.cautions || []).length > 0 && html`<div class="callout warn nu-foryou"><${Icon} name="health_and_safety" />
      <div><b>For you</b><ul class="nu-plain">${info.cautions.slice(0, max + 1).map((x) => html`<li>${x}</li>`)}</ul></div>
    </div>`}
    ${tips && (info.tips || []).length > 0 && html`<div class="nu-tips">
      <div class="nu-pc-h"><${Icon} name="lightbulb" />Tips</div>
      <ul>${info.tips.slice(0, 4).map((x) => html`<li>${x}</li>`)}</ul>
    </div>`}`;
}

function PatternFields({ d, set, errors: e, p, preview = true }) {
  const k = Number(d.mealsPerDay) || 3;
  const hours = windowHours(d.eatingWindow);
  const info = preview ? patternInfoFor(d) : null;
  const setWin = (patch) => set({ eatingWindow: { ...d.eatingWindow, ...patch } });
  return html`<div class="col gap-16">
    <${Field} error=${e.mealsPerDay}>
      <div id=${`${p}-mealsPerDay`} class="nu-patterns" role="radiogroup" aria-label="How many times do you eat?" tabindex="-1">
        ${PATTERNS.map((o) => html`<button type="button" role="radio" aria-checked=${k === o.n} class=${cx('nu-pattern', k === o.n && 'on')}
          onClick=${() => set({ mealsPerDay: o.n })} data-test=${`pattern-${o.n}`}>
          <span class="nu-pattern-n num">${o.n}</span>
          <span class="grow"><b>${o.title}</b><span>${o.line}</span></span>
        </button>`)}
      </div>
    <//>
    <div>
      <div class="field-label nu-label">Eating window</div>
      <div class="nu-window-row">
        <${TimeInput} id=${`${p}-win-from`} label="Eating window starts" value=${d.eatingWindow.from} invalid=${e.windowFrom}
          onInput=${(v) => setWin({ from: v })} />
        <span class="muted">to</span>
        <${TimeInput} id=${`${p}-win-to`} label="Eating window ends" value=${d.eatingWindow.to} invalid=${e.windowTo} onInput=${(v) => setWin({ to: v })} />
        ${hours && html`<span class="small muted">${fmtNum(hours, 1)} h eating · ${fmtNum(24 - hours, 1)} h fasting</span>`}
      </div>
      ${(e.windowFrom || e.windowTo)
        ? html`<span class="field-error mt-4" role="alert">${e.windowFrom || e.windowTo}</span>`
        : html`<span class="xs muted">Meals are planned between these times${k === 2 ? ' — 12:00 to 20:00 is the classic 16:8' : ''}.</span>`}
    </div>
    ${info && html`<div class="nu-pattern-peek">
      <div class="row between wrap gap-8"><b>${info.title}</b><a class="small" href="#/diet">Your plan & the full pros and cons →</a></div>
      <p class="small muted mt-4">${info.summary}</p>
      <div class="mt-8"><${ProsCons} info=${info} /></div>
    </div>`}
  </div>`;
}

// ------------------------------------------------------------------ targets
/** Targets for the draft, worked out exactly like today's numbers elsewhere (weight trend, adaptive burn, training day). */
function useTargets(d, weightKg, { live = true } = {}) {
  const key = JSON.stringify(toProfile(d));
  return useMemo(() => {
    const prof = toProfile(d);
    let a = null;
    let trainingDay = false;
    if (live) {
      try { a = adaptive(); } catch { a = null; }
      try { trainingDay = isTrainingDay(today()); } catch { trainingDay = false; }
    }
    const opts = { weightKg, adaptiveTdee: a && a.confidence !== 'low' ? a.tdee : null, trainingDay };
    try {
      return { now: computeTargets(prof, opts), auto: computeTargets({ ...prof, targets: {} }, opts) };
    } catch (err) {
      console.warn('[profile] targets', err);
      return { now: null, auto: null };
    }
  }, [key, weightKg, live]);
}

function TargetTiles({ t, compact = false }) {
  if (!t || !t.kcal) return html`<p class="small muted">Fill in About you and Goal to see your targets.</p>`;
  const pr = t.protein || {};
  return html`<div class=${cx('h-stats nu-target-tiles', compact && 'compact')}>
    <${Stat} label="Calories" value=${fmtNum(t.kcal)} sub="kcal a day" icon="local_fire_department" />
    <${Stat} label="Protein" value=${`${fmtNum(pr.target)} g`} sub=${`minimum ${fmtNum(pr.min)} g`} icon="egg" />
    <${Stat} label="Carbs" value=${`${fmtNum(t.carbs)} g`} sub="for energy" icon="bakery_dining" />
    <${Stat} label="Fat" value=${`${fmtNum(t.fat)} g`} sub="for hormones & taste" icon="opacity" />
    <${Stat} label="Fibre" value=${`${fmtNum(t.fiber)} g`} sub="dal, veg, fruit" icon="eco" />
    <${Stat} label="Water" value=${`${fmtNum((t.waterMl || 0) / 1000, 1)} L`} sub=${`${fmtNum(t.waterMl)} ml`} icon="water_drop" />
  </div>`;
}

function Explain({ t }) {
  const lines = (t && t.explain) || [];
  if (!lines.length) return null;
  return html`<ul class="nu-explain">${lines.map((x) => html`<li><${Icon} name="lightbulb" /><span>${x}</span></li>`)}</ul>`;
}

function TargetFields({ d, set, errors: e, p, t, auto }) {
  const setT = (patch) => set({ targets: { ...d.targets, ...patch } });
  const ph = (v, unit = '') => (v ? `Auto: ${fmtNum(v)}${unit}` : 'Automatic');
  return html`<div class="col gap-16">
    <${TargetTiles} t=${t} />
    <${Explain} t=${t} />
    <div>
      <div class="label mb-8">Set your own (optional)</div>
      <div class="form-grid">
        <${Field} label="Calories a day" htmlFor=${`${p}-t-kcal`} error=${e.kcal}>
          <${NumInput} id=${`${p}-t-kcal`} value=${d.targets.kcal} unit="kcal" min="1000" max="6000" step="10" placeholder=${ph(auto && auto.kcal)}
            invalid=${e.kcal} onInput=${(v) => setT({ kcal: v })} />
        <//>
        <${Field} label="Protein a day" htmlFor=${`${p}-t-protein`} error=${e.protein}
          hint=${auto && auto.protein ? `Never below your minimum of ${fmtNum(auto.protein.min)} g` : ''}>
          <${NumInput} id=${`${p}-t-protein`} value=${d.targets.protein} unit="g" min="30" max="400"
            placeholder=${ph(auto && auto.protein && auto.protein.target)} invalid=${e.protein} onInput=${(v) => setT({ protein: v })} />
        <//>
        <${Field} label="Water a day" htmlFor=${`${p}-t-water`} error=${e.waterMl}>
          <${NumInput} id=${`${p}-t-water`} value=${d.targets.waterMl} unit="ml" min="1000" max="8000" step="50"
            placeholder=${ph(auto && auto.waterMl)} invalid=${e.waterMl} onInput=${(v) => setT({ waterMl: v })} />
        <//>
        <${Field} label="Steps a day" htmlFor=${`${p}-t-steps`} error=${e.steps}>
          <${NumInput} id=${`${p}-t-steps`} value=${d.targets.steps} unit="steps" min="1000" max="50000" step="500" placeholder="Auto: 8,000"
            invalid=${e.steps} onInput=${(v) => setT({ steps: v })} />
        <//>
      </div>
      <p class="xs muted mt-8">Leave a box empty to use the automatic number. Protein minimum: ICMR-NIN 2020 (0.83 g per kg of body weight). Calories:
        Mifflin-St Jeor formula and your activity, then adjusted to your real weight trend once there’s enough data.</p>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ reminders & medical ID
function ReminderFields({ d, set, errors: e, p }) {
  const rem = d.reminders;
  const put = (k, patch) => set({ reminders: { ...rem, [k]: { ...rem[k], ...patch } } });
  const every = (m) => (m % 60 ? `${m} min` : `${m / 60} h`);
  return html`<div class="list nu-rem">
    <div class="list-row">
      <${Icon} name="water_drop" />
      <div class="grow">
        <b>Drink water</b>
        ${rem.water.on && html`<div class="nu-rem-sub">
          <label class="small muted" for=${`${p}-water-every`}>Every</label>
          <select id=${`${p}-water-every`} class="select select-sm" value=${rem.water.every}
            onChange=${(ev) => put('water', { every: Number(ev.currentTarget.value) })}>
            ${WATER_EVERY.map((m) => html`<option value=${m}>${every(m)}</option>`)}
          </select>
          <span class="small muted">from</span><${TimeInput} id=${`${p}-water-from`} label="Water reminders from" value=${rem.water.from}
            onInput=${(v) => put('water', { from: v })} />
          <span class="small muted">to</span><${TimeInput} id=${`${p}-water-to`} label="Water reminders until" value=${rem.water.to}
            invalid=${e.waterTo} onInput=${(v) => put('water', { to: v })} />
        </div>`}
        ${e.waterTo && html`<span class="field-error" role="alert">${e.waterTo}</span>`}
      </div>
      <${Toggle} id=${`${p}-water-on`} checked=${rem.water.on} onChange=${(v) => put('water', { on: v })} />
    </div>
    <div class="list-row">
      <${Icon} name="fitness_center" />
      <div class="grow">
        <b>Workout</b>
        ${rem.workout.on && html`<div class="nu-rem-sub"><span class="small muted">at</span><${TimeInput} id=${`${p}-workout-time`}
          label="Workout reminder time" value=${rem.workout.time} invalid=${e.workoutTime}
          onInput=${(v) => put('workout', { time: v })} /><span class="xs muted">on your training days</span></div>`}
        ${e.workoutTime && html`<span class="field-error" role="alert">${e.workoutTime}</span>`}
      </div>
      <${Toggle} id=${`${p}-workout-on`} checked=${rem.workout.on} onChange=${(v) => put('workout', { on: v })} />
    </div>
    <div class="list-row">
      <${Icon} name="monitor_weight" />
      <div class="grow">
        <b>Morning weigh-in</b>
        ${rem.weigh.on && html`<div class="nu-rem-sub"><span class="small muted">at</span><${TimeInput} id=${`${p}-weigh-time`}
          label="Weigh-in reminder time" value=${rem.weigh.time} invalid=${e.weighTime}
          onInput=${(v) => put('weigh', { time: v })} /><span class="xs muted">after the bathroom, before breakfast</span></div>`}
        ${e.weighTime && html`<span class="field-error" role="alert">${e.weighTime}</span>`}
      </div>
      <${Toggle} id=${`${p}-weigh-on`} checked=${rem.weigh.on} onChange=${(v) => put('weigh', { on: v })} />
    </div>
  </div>
  <p class="xs muted mt-12">Reminders ring on your phone through the Artha Android app (medicine reminders are set on
    the <a href="#/meds">Medicines</a> page). Telegram messages and phone setup live in <a href="#/connect">Connections</a>.</p>`;
}

function MedicalFields({ d, set, errors: e, p }) {
  const m = d.medicalId;
  const put = (patch) => set({ medicalId: { ...m, ...patch } });
  return html`<div class="form-grid">
    <${Field} label="Blood group" htmlFor=${`${p}-blood`}>
      <select id=${`${p}-blood`} class="select" value=${m.bloodGroup} onChange=${(ev) => put({ bloodGroup: ev.currentTarget.value })}>
        ${BLOOD.map((b) => html`<option value=${b}>${b ? b.replace('-', '−') : 'Not sure'}</option>`)}
      </select>
    <//>
    <${Field} label="Allergies (medicines & other)" htmlFor=${`${p}-med-allergies`} error=${e.medAllergies}>
      <input id=${`${p}-med-allergies`} class="input" maxlength="300" placeholder="e.g. penicillin, none known" value=${m.allergies}
        aria-invalid=${!!e.medAllergies} onInput=${(ev) => put({ allergies: ev.currentTarget.value })} />
    <//>
    <${Field} label="Conditions" htmlFor=${`${p}-conditions`} error=${e.conditions} class="full"
      hint="Helps the coach add safety notes — e.g. diabetes, thyroid, pregnancy">
      <textarea id=${`${p}-conditions`} class="textarea" rows="2" maxlength="500" placeholder="e.g. Hypothyroidism (on thyroxine)"
        aria-invalid=${!!e.conditions} value=${m.conditions} onInput=${(ev) => put({ conditions: ev.currentTarget.value })}></textarea>
    <//>
    <${Field} label="Emergency contact" htmlFor=${`${p}-emergencyName`}>
      <input id=${`${p}-emergencyName`} class="input" maxlength="60" autocomplete="off" placeholder="Name (relation)" value=${m.emergencyName}
        onInput=${(ev) => put({ emergencyName: ev.currentTarget.value })} />
    <//>
    <${Field} label="Their phone" htmlFor=${`${p}-emergencyPhone`} error=${e.emergencyPhone}>
      <input id=${`${p}-emergencyPhone`} class="input" type="tel" inputmode="tel" maxlength="20" autocomplete="off" placeholder="+91 98765 43210"
        value=${m.emergencyPhone} aria-invalid=${!!e.emergencyPhone} onInput=${(ev) => put({ emergencyPhone: ev.currentTarget.value })} />
    <//>
  </div>
  <p class="xs muted mt-12">Shown only to you. Keep it handy for doctors and emergencies.</p>`;
}

// ------------------------------------------------------------------ Profile page
const SECTIONS = [
  { id: 'about', label: 'About you', icon: 'person', sub: 'Used to work out your calories and protein',
    keys: ['name', 'sex', 'age', 'heightCm', 'startKg', 'timezone'] },
  { id: 'goal', label: 'Goal', icon: 'flag', sub: 'Where you want to get to and how fast', keys: ['goal', 'goalKg', 'ratePerWeek'] },
  { id: 'activity', label: 'Activity level', icon: 'directions_walk', sub: 'How much you move on a normal day', keys: ['activity', 'sleepGoalH'] },
  { id: 'training', label: 'Training', icon: 'fitness_center', sub: 'Used for training-day food and workout ideas',
    keys: ['trainingDays', 'split', 'equipment'] },
  { id: 'food', label: 'Food', icon: 'restaurant', sub: 'What you eat, what you can’t and what you don’t like',
    keys: ['diet', 'jain', 'nonvegDays', 'eggsOnVegDays', 'cuisine', 'allergies', 'dislikes', 'cookingTime'], draft: ['dietType', 'eggs', 'vegan'] },
  { id: 'pattern', label: 'How many times you eat', icon: 'schedule', sub: 'Your diet plan suggests exactly this many meals',
    keys: ['mealsPerDay', 'eatingWindow'] },
  { id: 'targets', label: 'Your targets', icon: 'query_stats', sub: 'What to aim for each day, in plain words', keys: ['targets', 'stepsGoal'] },
  { id: 'reminders', label: 'Reminders', icon: 'notifications', sub: 'Water, workouts and weigh-ins on your phone', keys: ['reminders'] },
  { id: 'medical', label: 'Medical ID', icon: 'emergency', sub: 'Blood group, conditions and who to call', keys: ['medicalId'] },
];
const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));
const patchFor = (sec, d) => pick(toProfile(d), sec.keys);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** Draft fields of a section: its profile keys plus answers that only live in the form (e.g. "Do you eat eggs?"). */
const draftKeys = (sec) => [...sec.keys, ...(sec.draft || [])];

function ProfileSummary({ profile, t, nowKg }) {
  const p = profile || {};
  const facts = [p.sex && (p.sex === 'male' ? 'Male' : 'Female'), p.age && `${p.age} years`, p.heightCm && `${p.heightCm} cm`,
    nowKg && `${fmtKg(nowKg)} now`].filter(Boolean);
  const goal = p.goal === 'lose' ? `Lose to ${fmtKg(p.goalKg)} · ${p.ratePerWeek} kg a week`
    : p.goal === 'gain' ? `Gain to ${fmtKg(p.goalKg)} · ${p.ratePerWeek} kg a week`
      : p.goal === 'maintain' ? 'Stay where I am' : 'No goal yet';
  let info = null;
  try { info = eatingPatternInfo(p); } catch { info = null; }
  return html`<div class="card nu-psum">
    <div class="nu-psum-main">
      <span class="avatar nu-psum-av">${String(p.name || 'You').trim().slice(0, 1).toUpperCase()}</span>
      <div class="grow">
        <b class="nu-psum-name">${p.name || 'You'}</b>
        <div class="small muted">${facts.join(' · ') || 'Add a few details below'}</div>
        <div class="nu-psum-chips">
          <${Badge} tone="brand" icon="flag">${goal}<//>
          ${info && html`<${Badge} icon="schedule">${info.title}<//>`}
          ${p.diet && html`<${DietBadge} profile=${p} />`}
        </div>
      </div>
    </div>
    ${t && t.kcal && html`<div class="nu-psum-t">
      <div><span class="label">Calories</span><b class="num">${fmtNum(t.kcal)}</b></div>
      <div><span class="label">Protein</span><b class="num">${fmtNum(t.protein && t.protein.target)} g</b></div>
      <div><span class="label">Water</span><b class="num">${fmtNum((t.waterMl || 0) / 1000, 1)} L</b></div>
    </div>`}
  </div>`;
}

export default function Profile() {
  const s = useH();
  const { query } = useRoute();
  const sec = SECTIONS.find((x) => x.id === query.section) || SECTIONS[0];
  const base = useMemo(() => toDraft(s.profile), [s.profile]);
  const [d, setD] = useState(base);
  const [tried, setTried] = useState({});
  const [busy, setBusy] = useState(false);
  const nowKg = currentWeight();
  const prevBase = useRef(base);
  useEffect(() => {
    // Saved elsewhere (e.g. the diet page's pattern switch): refresh every section you haven't edited here.
    const old = prevBase.current;
    prevBase.current = base;
    if (old === base) return;
    setD((cur) => {
      const next = { ...cur };
      for (const x of SECTIONS) if (same(patchFor(x, cur), patchFor(x, old))) for (const k of draftKeys(x)) next[k] = base[k];
      return next;
    });
  }, [base]);
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const { now: t, auto } = useTargets(d, nowKg || n(d.startKg));
  const ctx = { nowKg, bmr: auto && auto.bmr };
  const errors = tried[sec.id] ? V[sec.id](d, ctx) : {};
  const dirty = (x) => !same(patchFor(x, d), patchFor(x, base));
  const isDirty = dirty(sec);

  async function save(e) {
    if (e) e.preventDefault();
    const errs = V[sec.id](d, ctx);
    setTried((x) => ({ ...x, [sec.id]: true }));
    if (Object.keys(errs).length) { focusFirst('p', errs); return; }
    setBusy(true);
    try {
      await saveProfile(patchFor(sec, d));
      setTried((x) => ({ ...x, [sec.id]: false }));
      toast(sec.id === 'pattern' ? 'Saved — your diet plan now follows this pattern' : sec.id === 'reminders' ? 'Reminders saved' : 'Saved',
        { tone: 'success', icon: 'check_circle' });
    } catch { /* the store shows what went wrong */ }
    setBusy(false);
  }
  function discard() {
    setD((cur) => { const next = { ...cur }; for (const k of draftKeys(sec)) next[k] = base[k]; return next; });
    setTried((x) => ({ ...x, [sec.id]: false }));
  }

  const props = { d, set, errors, p: 'p' };
  const body = {
    about: () => html`<${AboutFields} ...${props} />`,
    goal: () => html`<${GoalFields} ...${props} nowKg=${nowKg} />`,
    activity: () => html`<${ActivityFields} ...${props} />`,
    training: () => html`<${TrainingFields} ...${props} />`,
    food: () => html`<${FoodFields} ...${props} />`,
    pattern: () => html`<${PatternFields} ...${props} />`,
    targets: () => html`<${TargetFields} ...${props} t=${t} auto=${auto} />`,
    reminders: () => html`<${ReminderFields} ...${props} />`,
    medical: () => html`<${MedicalFields} ...${props} />`,
  }[sec.id]();

  return html`<div class="page nu-profile">
    <div class="settings-layout nu-profile-layout">
      <nav class="settings-nav" aria-label="Profile sections">
        ${SECTIONS.map((x) => html`<a href=${`#/profile?section=${x.id}`} class=${x.id === sec.id ? 'on' : ''} data-test=${`sec-${x.id}`}>
          <${Icon} name=${x.icon} /><span class="grow">${x.label}</span>${dirty(x) && html`<i class="nu-dot" title="Unsaved changes"></i>`}
        </a>`)}
      </nav>
      <div class="stack">
        <${ProfileSummary} profile=${s.profile} t=${t} nowKg=${nowKg} />
        <select class="select show-sm" aria-label="Profile section" value=${sec.id}
          onChange=${(e) => { location.hash = `#/profile?section=${e.currentTarget.value}`; }}>
          ${SECTIONS.map((x) => html`<option value=${x.id}>${x.label}${dirty(x) ? ' •' : ''}</option>`)}
        </select>
        <form class="card nu-sec" noValidate onSubmit=${save} data-test=${`form-${sec.id}`}>
          <div class="card-head"><div class="grow"><h3 class="card-title">${sec.label}</h3><p class="card-sub">${sec.sub}</p></div></div>
          ${body}
          <div class="nu-save-row">
            ${isDirty && html`<span class="small muted grow">You have unsaved changes</span>`}
            <${Button} variant="ghost" disabled=${!isDirty || busy} onClick=${discard}>Discard<//>
            <${Button} type="submit" icon="check" loading=${busy} disabled=${!isDirty} data-test="profile-save">Save<//>
          </div>
        </form>
      </div>
    </div>
  </div>`;
}

export const MODALS = {};

// ------------------------------------------------------------------ Onboarding (first run)
const STEPS = [
  { id: 'about', title: 'Let’s set up your plan', sub: 'A few basics so your calories and protein are right for you.', check: (d) => V.about(d) },
  { id: 'goal', title: 'What’s your goal?', sub: 'Pick one — you can change it any time.',
    check: (d) => ({ ...V.goal(d), ...V.activity({ ...d, sleepGoalH: d.sleepGoalH || 8 }) }) },
  { id: 'food', title: 'Food & how many times you eat', sub: 'Your plan follows this — one meal a day, two, three or more.',
    check: (d) => ({ ...V.food(d), ...V.pattern(d) }) },
  { id: 'training', title: 'Do you work out?', sub: 'Training days get a little more food and a workout suggestion.', check: (d) => V.training(d) },
  { id: 'plan', title: 'Your plan', sub: 'Here’s what to aim for each day — in plain words.', check: () => ({}) },
];

function PlanStep({ d }) {
  const prof = toProfile(d);
  const { now: t } = useTargets(d, prof.startKg, { live: false });
  const info = patternInfoFor(d);
  return html`<div class="col gap-16">
    <${TargetTiles} t=${t} compact />
    <${Explain} t=${t} />
    ${info && html`<div class="nu-pattern-peek">
      <div class="row gap-8"><${Icon} name="schedule" /><b>${info.title}</b></div>
      <p class="small muted mt-4">${info.summary}</p>
      <div class="mt-8"><${ProsCons} info=${info} /></div>
    </div>`}
    <p class="xs muted">General wellness guidance, not medical advice. If you have a medical condition, are pregnant or take regular medicines, check
      big diet changes with your doctor.</p>
  </div>`;
}

export function Onboarding() {
  const s = useH();
  const [step, setStep] = useState(0);
  const [d, setD] = useState(() => toDraft({ timezone: browserZone() || 'Asia/Kolkata', ...(s.profile || {}) }));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const cur = STEPS[step];
  const errors = tried ? cur.check(d) : {};
  const set = (patch) => setD((x) => ({ ...x, ...patch }));
  const props = { d, set, errors, p: 'ob' };

  function go(i) {
    setStep(i);
    setTried(false);
    window.scrollTo(0, 0);
  }
  async function next(e) {
    if (e) e.preventDefault();
    const errs = cur.check(d);
    if (Object.keys(errs).length) { setTried(true); focusFirst('ob', errs); return; }
    if (step < STEPS.length - 1) { go(step + 1); return; }
    setBusy(true);
    try {
      await saveProfile({ ...toProfile(d), complete: true, createdAt: (s.profile && s.profile.createdAt) || new Date().toISOString() });
      toast('You’re all set — here’s your day', { tone: 'success', icon: 'check_circle' });
    } catch {
      setBusy(false);
    }
  }

  return html`<div class="nu-ob">
    <div class="nu-ob-top">
      <${Brand} href="#/" sub="Health" />
      ${s.mode !== 'demo' && html`<a class="btn btn-ghost btn-sm" href="?demo" data-test="ob-demo"><${Icon} name="science" />Explore with sample data</a>`}
    </div>
    <form class="card nu-ob-card" noValidate onSubmit=${next} data-test=${`ob-${cur.id}`}>
      <div class="nu-ob-progress" aria-label=${`Step ${step + 1} of ${STEPS.length}`}>
        ${STEPS.map((x, i) => html`<i class=${cx(i === step && 'on', i < step && 'done')}></i>`)}
        <span class="xs muted">Step ${step + 1} of ${STEPS.length}</span>
      </div>
      <div>
        <h1 class="page-title nu-ob-title">${cur.title}</h1>
        <p class="page-sub">${cur.sub}</p>
      </div>
      ${cur.id === 'about' && html`<${AboutFields} ...${props} />`}
      ${cur.id === 'goal' && html`<${GoalFields} ...${props} />
        <div><div class="field-label nu-label">How active are you?</div><${ActivityFields} ...${props} sleep=${false} /></div>`}
      ${cur.id === 'food' && html`<${FoodFields} ...${props} compact />
        <div><div class="field-label nu-label">How many times do you eat?</div><${PatternFields} ...${props} preview=${false} /></div>`}
      ${cur.id === 'training' && html`<${TrainingFields} ...${props} />`}
      ${cur.id === 'plan' && html`<${PlanStep} d=${d} />`}
      <div class="nu-ob-nav">
        ${step > 0 ? html`<${Button} key="back" variant="ghost" icon="arrow_back" onClick=${() => go(step - 1)} data-test="ob-back">Back<//>` : html`<span key="back"></span>`}
        <${Button} key="next" type="submit" iconRight=${step < STEPS.length - 1 ? 'arrow_forward' : 'check'} loading=${busy} data-test="ob-next">
          ${step < STEPS.length - 1 ? 'Next' : 'Start my plan'}
        <//>
      </div>
    </form>
    <p class="nu-ob-fine"><${Icon} name="lock"
      size=${14} />${s.mode === 'demo' ? 'Demo — answers stay in this browser.' : 'Saved privately in your own Artha account.'} You can change
      everything later in Profile & goals.</p>
  </div>`;
}
