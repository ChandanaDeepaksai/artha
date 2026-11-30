// Sample data for the Artha Health demo (/health/?demo): one person with ~60 days of weigh-ins, three weeks of meals,
// eight weeks of push/pull/legs training, three medicines and a month of steps and sleep from the phone.
// Deterministic for a given day (seeded), stored only in this browser.
import { rng } from '../../js/lib/util.js';

const TZ = 'Asia/Kolkata';
const OFFSET = '+05:30';

function nowInIndia(now) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}
function addDays(date, n) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = Sunday
const hm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(Math.round(min) % 60).padStart(2, '0')}`;
const at = (date, min) => `${date}T${hm(min)}:00${OFFSET}`;
const r1 = (n) => Math.round(n * 10) / 10;

// name, portion, grams, kcal, protein, carbs, fat, fibre (one serving, home-style estimates)
const FOODS = {
  masala_oats: ['Masala oats', '1 bowl', 250, 300, 11, 46, 8, 7],
  idli_sambar: ['Idli with sambar', '2 idlis + 1 katori sambar', 330, 290, 11, 54, 3.5, 6],
  poha: ['Poha', '1 plate', 220, 320, 7, 54, 9, 4],
  egg_bhurji_toast: ['Egg bhurji with toast', '2 eggs + 2 slices', 230, 390, 21, 32, 19, 5],
  moong_chilla: ['Moong dal chilla', '2 chillas', 200, 300, 18, 38, 8, 7],
  upma: ['Rava upma', '1 plate', 230, 300, 8, 46, 9, 4],
  dosa_chutney: ['Dosa with chutney', '2 dosas', 260, 360, 9, 58, 10, 4],
  dal_rice: ['Dal rice', '1 katori dal + 1 cup rice', 400, 440, 16, 76, 8, 8],
  rajma_chawal: ['Rajma chawal', '1 katori rajma + 1 cup rice', 420, 500, 18, 85, 9, 12],
  chicken_curry_rice: ['Chicken curry with rice', '150 g chicken + 1 cup rice', 450, 610, 42, 68, 18, 3],
  chole_roti: ['Chole with roti', '1 katori chole + 2 rotis', 330, 510, 19, 76, 14, 13],
  curd_rice: ['Curd rice', '1 bowl', 300, 370, 11, 58, 10, 2],
  egg_curry_rice: ['Egg curry with rice', '2 eggs + 1 cup rice', 400, 540, 24, 68, 18, 4],
  veg_pulao: ['Veg pulao with raita', '1 plate', 350, 430, 11, 70, 12, 6],
  palak_paneer_roti: ['Palak paneer with roti', '1 katori + 2 rotis', 330, 540, 26, 48, 26, 8],
  grilled_fish: ['Grilled fish with vegetables', '150 g fish + vegetables', 320, 360, 36, 14, 17, 5],
  soya_chunks_curry: ['Soya chunks curry with roti', '1 katori + 2 rotis', 340, 470, 33, 58, 11, 11],
  paneer_tikka: ['Paneer tikka', '150 g', 180, 390, 27, 12, 25, 3],
  greek_yogurt_fruit: ['Greek yogurt with fruit', '1 cup', 200, 180, 15, 22, 3, 2],
  boiled_eggs: ['Boiled eggs', '2 eggs', 100, 140, 12, 1, 10, 0],
  roasted_chana: ['Roasted chana', '1 handful (40 g)', 40, 150, 8, 23, 2.5, 7],
  whey_shake: ['Whey protein shake', '1 scoop in water', 30, 120, 24, 3, 1.5, 0],
  sprouts_salad: ['Sprouts salad', '1 bowl', 150, 150, 10, 22, 2, 6],
  banana: ['Banana', '1 medium', 120, 105, 1.3, 27, 0.4, 3],
  masala_chai: ['Masala chai', '1 cup', 150, 90, 3, 12, 3.5, 0],
  roti: ['Roti', '2 rotis', 80, 200, 6, 36, 4, 6],
  curd: ['Curd', '1 katori', 150, 90, 5, 7, 4, 0],
  restaurant_biryani: ['Chicken biryani (restaurant)', '1 plate', 450, 780, 34, 92, 30, 3],
  masala_dosa_out: ['Masala dosa (restaurant)', '1 dosa', 300, 480, 10, 66, 19, 5],
};
const MENU = {
  breakfast: ['masala_oats', 'idli_sambar', 'poha', 'egg_bhurji_toast', 'moong_chilla', 'upma', 'dosa_chutney', 'egg_bhurji_toast'],
  lunch: ['dal_rice', 'rajma_chawal', 'chicken_curry_rice', 'chole_roti', 'curd_rice', 'egg_curry_rice', 'veg_pulao', 'chicken_curry_rice'],
  dinner: ['palak_paneer_roti', 'grilled_fish', 'soya_chunks_curry', 'paneer_tikka', 'chicken_curry_rice', 'palak_paneer_roti'],
  snack: ['greek_yogurt_fruit', 'boiled_eggs', 'roasted_chana', 'sprouts_salad', 'banana'],
};

function foodRow(date, meal, id, { qty = 1, source = 'db', n = 0 } = {}) {
  const [name, unit, g, kcal, protein, carbs, fat, fiber] = FOODS[id];
  const known = !/restaurant|_out$|masala_chai/.test(id);
  return {
    id: `demo-f-${date}-${meal}-${n}`, date, meal, name, food_id: known ? id : null, qty, unit, grams: Math.round(g * qty),
    kcal: Math.round(kcal * qty), protein: r1(protein * qty), carbs: r1(carbs * qty), fat: r1(fat * qty), fiber: r1(fiber * qty),
    source, created_at: at(date, { breakfast: 8 * 60 + 40, lunch: 13 * 60 + 30, snack: 17 * 60, dinner: 20 * 60 + 45 }[meal] + n),
  };
}

// Double progression, the way most people really train: the reps climb from lo to hi at one weight, then the weight goes
// up and the reps start again (the last set is usually one rep short). `n` = sessions of this kind done before.
function dp(n, { kg, step, lo, hi, sets: k }) {
  const span = hi - lo + 1;
  const w = Math.round((kg + step * Math.floor(n / span)) * 10) / 10;
  const r = lo + (n % span);
  return Array.from({ length: k }, (_, i) => ({ reps: i === k - 1 && r > lo ? r - 1 : r, kg: w }));
}
const ex = (exerciseId, name, sets) => ({ exerciseId, name, sets });
const SESSION = {
  push: {
    title: 'Push — chest, shoulders, triceps',
    build: (n) => [
      ex('bench_press', 'Barbell bench press', dp(n, { kg: 60, step: 2.5, lo: 6, hi: 8, sets: 4 })),
      // Overhead press stalls at 40 kg for the last few weeks (so the app has a real plateau to spot).
      ex('ohp', 'Overhead press', n < 6 ? dp(n, { kg: 35, step: 2.5, lo: 5, hi: 7, sets: 3 }) : [5, 5, 4].map((reps) => ({ reps, kg: 40 }))),
      ex('incline_db_press', 'Incline dumbbell press', dp(n, { kg: 20, step: 2, lo: 8, hi: 12, sets: 3 })),
      ex('lateral_raise', 'Lateral raise', dp(n, { kg: 8, step: 1, lo: 12, hi: 20, sets: 3 })),
      ex('triceps_pushdown', 'Triceps pushdown', dp(n, { kg: 25, step: 2.5, lo: 10, hi: 15, sets: 3 })),
    ],
  },
  pull: {
    title: 'Pull — back and biceps',
    build: (n) => {
      const r = Math.min(12, 6 + Math.floor(n / 2));
      return [
        ex('pull_up', 'Pull-up', [r, r, r - 1, r - 2].map((reps) => ({ reps, kg: 0 }))),
        ex('barbell_row', 'Barbell row', dp(n, { kg: 50, step: 2.5, lo: 6, hi: 10, sets: 4 })),
        ex('lat_pulldown', 'Lat pulldown', dp(n, { kg: 45, step: 2.5, lo: 8, hi: 12, sets: 3 })),
        ex('face_pull', 'Face pull', dp(n, { kg: 15, step: 2.5, lo: 12, hi: 20, sets: 3 })),
        ex('biceps_curl', 'Dumbbell biceps curl', dp(n, { kg: 10, step: 1, lo: 8, hi: 12, sets: 3 })),
      ];
    },
  },
  legs: {
    title: 'Legs — quads, hamstrings, glutes',
    build: (n) => [
      ex('squat', 'Barbell back squat', dp(n, { kg: 80, step: 5, lo: 5, hi: 8, sets: 4 })),
      ex('rdl', 'Romanian deadlift', dp(n, { kg: 70, step: 5, lo: 6, hi: 10, sets: 3 })),
      ex('leg_press', 'Leg press', dp(n, { kg: 140, step: 10, lo: 8, hi: 12, sets: 4 })),
      ex('hip_thrust', 'Hip thrust', dp(n, { kg: 60, step: 10, lo: 8, hi: 12, sets: 3 })),
      ex('leg_curl', 'Leg curl', dp(n, { kg: 35, step: 2.5, lo: 10, hi: 15, sets: 3 })),
      ex('calf_raise', 'Calf raise', dp(n, { kg: 60, step: 5, lo: 10, hi: 15, sets: 4 })),
      ex('plank', 'Plank', Array.from({ length: 3 }, () => ({ seconds: Math.min(120, 40 + 5 * n) }))),
    ],
  },
};
// Six-day push / pull / legs (Mon–Sat), a walk on Sundays.
const DAY_PLAN = { 1: 'push', 2: 'pull', 3: 'legs', 4: 'push', 5: 'pull', 6: 'legs' };
const TRAIN_DAYS = [1, 2, 3, 4, 5, 6];

export const DEMO_PROFILE = {
  name: 'Aarav', sex: 'male', age: 29, heightCm: 176, startKg: 84, goal: 'lose', goalKg: 75, ratePerWeek: 0.5, activity: 'moderate',
  trainingDays: 6, split: 'ppl', equipment: 'gym', diet: 'nonveg', jain: false, cuisine: ['south', 'north'], allergies: [], dislikes: ['karela'],
  mealsPerDay: 3, eatingWindow: { from: '08:00', to: '21:00' }, cookingTime: 'normal', targets: {}, stepsGoal: 8000, sleepGoalH: 8,
  reminders: { water: { on: true, every: 120, from: '09:00', to: '21:00' }, workout: { on: true, time: '19:00' }, weigh: { on: true, time: '07:30' } },
  telegram: false,
  medicalId: { bloodGroup: 'B+', conditions: 'Hypothyroidism (on thyroxine)', allergies: 'None known', emergencyName: 'Meera (sister)', emergencyPhone: '+91 90000 00000' },
  timezone: TZ, complete: true,
};

/** The whole demo dataset: { profile, body, foods, workouts, meds, medLogs, daily, plans }. */
export function demoSeed(now = new Date()) {
  const { date: today, time: nowTime } = nowInIndia(now);
  const nowMin = Number(nowTime.slice(0, 2)) * 60 + Number(nowTime.slice(3, 5));
  const R = rng(20261130);
  const profile = { ...DEMO_PROFILE, createdAt: `${addDays(today, -60)}T09:00:00${OFFSET}`, updatedAt: `${addDays(today, -2)}T21:10:00${OFFSET}` };

  // ---- weight: 84 → ~80.5 kg over 60 days, daily noise, a little "weekend water" on Mondays, some days skipped
  const body = [];
  for (let i = 59; i >= 1; i--) {
    const date = addDays(today, -i);
    const noise = R.next() * 0.8 - 0.4;
    if (i > 3 && R.chance(0.13)) continue;
    const base = 84 - (3.5 * (59 - i)) / 58;
    const row = { id: `demo-b-${date}`, date, kg: r1(base + noise + (dow(date) === 1 ? 0.35 : 0)), source: 'manual', created_at: at(date, 7 * 60 + 35) };
    if (dow(date) === 0) row.body_fat = r1(24.2 - (2 * (59 - i)) / 58 + (R.next() * 0.4 - 0.2));
    if (i % 14 === 3) Object.assign(row, { waist_cm: r1(92 - (3.5 * (59 - i)) / 58), chest_cm: 101, arm_cm: r1(34.5 + (0.6 * (59 - i)) / 58), hips_cm: 99, thigh_cm: 58, neck_cm: 39 });
    body.push(row);
  }

  // ---- food: three full weeks + today's breakfast
  const foods = [];
  for (let i = 21; i >= 0; i--) {
    const date = addDays(today, -i);
    const d = dow(date);
    const pick = (meal) => MENU[meal][(i * 7 + { breakfast: 1, lunch: 3, dinner: 5, snack: 2 }[meal] * (d + 1)) % MENU[meal].length];
    const src = () => (R.chance(0.35) ? 'plan' : 'db');
    foods.push(foodRow(date, 'breakfast', pick('breakfast'), { source: src() }));
    if (R.chance(0.7)) foods.push(foodRow(date, 'breakfast', 'masala_chai', { n: 1 }));
    if (i === 0) break; // today: only breakfast so far
    foods.push(foodRow(date, 'lunch', pick('lunch'), { source: src(), qty: 1.25 }));
    if (R.chance(0.5)) foods.push(foodRow(date, 'lunch', 'curd', { n: 1 }));
    foods.push(foodRow(date, 'snack', pick('snack')));
    if (TRAIN_DAYS.includes(d)) foods.push(foodRow(date, 'snack', 'whey_shake', { n: 1, source: 'barcode' }));
    if (R.chance(0.6)) foods.push(foodRow(date, 'snack', 'banana', { n: 3 }));
    if (d === 6) foods.push(foodRow(date, 'dinner', 'restaurant_biryani', { source: 'ai' }));
    else if (d === 0) foods.push(foodRow(date, 'dinner', 'masala_dosa_out', { source: 'ai' }));
    else {
      foods.push(foodRow(date, 'dinner', pick('dinner'), { source: src(), qty: 1.25 }));
      if (R.chance(0.3)) foods.push(foodRow(date, 'dinner', 'roti', { n: 1 }));
    }
    if (R.chance(0.25)) foods.push(foodRow(date, 'snack', 'boiled_eggs', { n: 2 }));
  }

  // ---- workouts: 8 weeks of push / pull / legs on Mon, Tue, Wed, Fri, Sat (+ Sunday walks from the phone)
  const workouts = [];
  const done = { push: 0, pull: 0, legs: 0 };
  for (let i = 56; i >= 1; i--) {
    const date = addDays(today, -i);
    const d = dow(date);
    const wk = Math.floor((56 - i) / 7);
    if (d === 0) {
      const mins = R.int(38, 55);
      workouts.push({ id: `demo-w-walk-${date}`, date, title: 'Walk', started_at: at(date, 7 * 60 + R.int(0, 40)), duration_min: mins, exercises: [], kcal: Math.round(mins * 4.2), source: 'health_connect', ext_id: `hc:demo-walk-${date}`, notes: null, created_at: at(date, 9 * 60) });
      continue;
    }
    const kind = DAY_PLAN[d];
    if (!kind) continue;
    if (R.chance(0.07)) continue; // missed session
    const start = 18 * 60 + 30 + R.int(0, 75);
    const note = kind === 'push' && wk >= 5 && R.chance(0.4) ? 'Shoulder felt a bit tight on overhead press' : R.chance(0.15) ? 'Felt strong today' : null;
    const exercises = SESSION[kind].build(done[kind]);
    done[kind] += 1;
    workouts.push({ id: `demo-w-${date}`, date, title: SESSION[kind].title, started_at: at(date, start), duration_min: R.int(52, 78), exercises, kcal: null, source: 'manual', ext_id: null, notes: note, created_at: at(date, start + 80) });
  }

  // ---- medicines
  const meds = [
    { id: 'demo-med-thyroxine', name: 'Thyroxine', dose: '50 mcg · 1 tablet', form: 'tablet', times: ['07:00'], days: [0, 1, 2, 3, 4, 5, 6], with_food: 'empty', start_date: addDays(today, -180), end_date: null, stock: 34, per_dose: 1, refill_at: 7, active: true, notes: 'With water, 30–60 minutes before breakfast', created_at: at(addDays(today, -60), 600) },
    { id: 'demo-med-vitd', name: 'Vitamin D3', dose: '60,000 IU · 1 sachet', form: 'sachet', times: ['09:00'], days: [0], with_food: 'with', start_date: addDays(today, -35), end_date: addDays(today, 21), stock: 3, per_dose: 1, refill_at: 1, active: true, notes: 'Once a week for 8 weeks, with breakfast', created_at: at(addDays(today, -35), 600) },
    { id: 'demo-med-multi', name: 'Multivitamin', dose: '1 tablet', form: 'tablet', times: ['13:30'], days: [0, 1, 2, 3, 4, 5, 6], with_food: 'after', start_date: addDays(today, -60), end_date: null, stock: 6, per_dose: 1, refill_at: 7, active: true, notes: 'After lunch', created_at: at(addDays(today, -60), 610) },
  ];
  const medLogs = [];
  for (let i = 30; i >= 0; i--) {
    const date = addDays(today, -i);
    for (const m of meds) {
      if (date < m.start_date || (m.end_date && date > m.end_date) || !m.days.includes(dow(date))) continue;
      for (const time of m.times) {
        const tMin = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
        if (i === 0 && tMin > nowMin) continue;
        const roll = R.next();
        if (roll > 0.93 && i > 0) continue; // missed (not marked)
        const status = roll > 0.9 && i > 0 ? 'skipped' : 'taken';
        medLogs.push({ id: `demo-ml-${m.id}-${date}-${time}`, med_id: m.id, date, time, status, taken_at: status === 'taken' ? at(date, tMin + R.int(1, 25)) : null, source: R.chance(0.6) ? 'phone' : 'app', created_at: at(date, tMin + 25) });
      }
    }
  }

  // ---- daily numbers from the phone (Samsung Health → Health Connect)
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const date = addDays(today, -i);
    const d = dow(date);
    const steps = i === 0 ? Math.round(Math.min(1, Math.max(0.05, (nowMin - 7 * 60) / (14 * 60))) * 8200) : d === 0 ? R.int(10800, 13200) : d === 6 ? R.int(5200, 8000) : R.int(6800, 10600);
    const sleep = R.int(385, 475);
    const sleepStartMin = 23 * 60 + R.int(-20, 70);
    const sleepStart = sleepStartMin >= 24 * 60 ? at(date, sleepStartMin - 24 * 60) : at(addDays(date, -1), sleepStartMin);
    const endMin = (sleepStartMin + sleep) % (24 * 60);
    const active = Math.round(steps * 0.042 + (TRAIN_DAYS.includes(d) && i > 0 ? 260 : 0));
    daily.push({
      date, steps, distance_km: r1(steps * 0.00072), active_kcal: active, total_kcal: 1770 + active, sleep_min: sleep,
      sleep_start: sleepStart, sleep_end: at(date, endMin), resting_hr: Math.round(66 - (5 * (29 - i)) / 29 + (R.next() * 2 - 1)),
      avg_hr: R.int(76, 84), water_ml: i === 0 ? 750 : R.int(7, 12) * 250, source: 'health_connect', updated_at: at(date, i === 0 ? nowMin : 22 * 60),
    });
  }

  return { profile, body, foods, workouts, meds, medLogs, daily, plans: [] };
}
