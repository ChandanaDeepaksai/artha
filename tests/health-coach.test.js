// Tests for the Artha Health coach (offline answers + the 'health' app in /api/chat), the health file importer and
// the demo data. No network.
import { eq, ok } from './assert.js';
import { createChatHandler, HEALTH_SYSTEM_PROMPT, ARTHA_SYSTEM_PROMPT, systemPromptFor, APPS } from '../api/chat.js';
import { localCoach, askedMeals, coachIntent } from '../public/health/js/core/coach-local.js';
import { parseCsv, parseHealthCsv, parseDateCell } from '../public/health/js/core/importers.js';
import { demoSeed, DEMO_PROFILE } from '../public/health/js/demo.js';

const has = (s, ...parts) => { for (const p of parts) ok(String(s).includes(p), `expected “${p}” in:\n${s}`); };
const hasNot = (s, ...parts) => { for (const p of parts) ok(!String(s).includes(p), `did not expect “${p}” in:\n${s}`); };

// ---------------------------------------------------------------- fixtures
const CTX = {
  today: '2026-11-30', now: '19:30',
  profile: { name: 'Aarav', sex: 'male', age: 29, goal: 'lose', goalKg: 75, ratePerWeek: 0.5, trainingDays: 5, diet: 'nonveg', mealsPerDay: 3, eatingWindow: { from: '08:00', to: '21:00' }, stepsGoal: 8000, sleepGoalH: 8, conditions: '' },
  targets: { kcal: 2150, tdee: 2700, protein: { min: 67, target: 146, max: 180 }, carbs: 220, fat: 65, fiber: 30, waterMl: 2800, explain: ['You burn about 2,700 kcal a day.', 'Eating 550 kcal less loses about 0.5 kg a week.'] },
  eaten: { kcal: 1050, protein: 45, carbs: 120, fat: 30, fiber: 12 },
  day: { steps: 6200, sleepMin: 410, waterMl: 1500, restingHr: 62 },
  last7: [
    { date: '2026-11-23', steps: 9000, sleepMin: 420 }, { date: '2026-11-24', steps: 7000, sleepMin: 380 }, { date: '2026-11-25', steps: 8000, sleepMin: 400 },
  ],
  plan: { meals: [
    { slot: 'breakfast', label: 'Breakfast', time: '08:30', name: 'Moong dal chilla', portion: '2 chillas', kcal: 300, protein: 18 },
    { slot: 'lunch', label: 'Lunch', time: '13:30', name: 'Chicken curry with rice', portion: '1 plate', kcal: 610, protein: 42 },
    { slot: 'dinner', label: 'Dinner', time: '20:30', name: 'Palak paneer with roti', portion: '1 katori + 2 rotis', kcal: 540, protein: 26 },
  ] },
  proteinIdeas: [{ label: '200 g paneer tikka', protein: 36, kcal: 520 }, { label: '1 scoop whey in water', protein: 24, kcal: 120 }],
  eatingPattern: { key: 'three', title: 'Three meals a day', summary: 'Breakfast, lunch and dinner.', pros: ['Easy to spread protein'], cons: ['More cooking'], cautions: [], tips: ['Protein in every meal'] },
  timingWarnings: [],
  weight: { latest: 80.9, trend: 80.6, change7: -0.4, change30: -1.7, ratePerWeek: -0.42, projection: { date: '2027-05-10', weeks: 23 }, plateau: false, bmi: 26 },
  adaptiveTdee: { tdee: 2610, confidence: 'medium' },
  training: {
    sessionsThisWeek: 1, streakWeeks: 6, workedOutToday: false, prs: ['Bench press 70 kg × 8 (new best)'], stalls: ['Overhead press stuck at 40 kg for 3 weeks'], notes: [],
    suggestion: { title: 'Pull — back and biceps', reason: 'Last session was push.', exercises: [{ name: 'Pull-up', sets: 4, reps: '6–9' }, { name: 'Barbell row', sets: 4, reps: '8', kg: 60 }] },
  },
  meds: [
    { name: 'Thyroxine', dose: '50 mcg', times: ['07:00'], withFood: 'empty', adherence30: 93, refill: { daysLeft: 34, needsRefill: false } },
    { name: 'Multivitamin', dose: '1 tablet', times: ['13:30'], withFood: 'after', adherence30: 88, refill: { daysLeft: 6, needsRefill: true } },
  ],
  medsToday: [
    { name: 'Thyroxine', dose: '50 mcg', time: '07:00', status: 'taken' },
    { name: 'Multivitamin', dose: '1 tablet', time: '13:30', status: 'missed' },
  ],
};
const withProfile = (patch) => ({ ...CTX, profile: { ...CTX.profile, ...patch } });

// ---------------------------------------------------------------- chat endpoint
const SB = 'https://unit-test.supabase.co';
const ENV = { SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key', LLM_API_KEY: 'llm-key' };
function fakeFetch() {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url.includes('/auth/v1/user')) return new Response(JSON.stringify({ id: 'u1', email: 'me@example.com' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.endsWith('/chat/completions')) {
      const text = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Hi' } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(new TextEncoder().encode(text), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  fn.llm = () => calls.filter((c) => c.url.endsWith('/chat/completions'));
  return fn;
}
function fakeRes() {
  return {
    statusCode: 200, headers: {}, chunks: [], ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, getHeader(k) { return this.headers[k.toLowerCase()]; },
    write(s) { this.chunks.push(String(s)); return true; }, end(s) { if (s != null) this.chunks.push(String(s)); this.ended = true; },
  };
}
async function chat(body) {
  const f = fakeFetch();
  const res = fakeRes();
  await createChatHandler({ fetchImpl: f, env: ENV })({ method: 'POST', body, headers: { authorization: 'Bearer tok', 'x-forwarded-for': '9.9.9.9' } }, res);
  return { res, system: f.llm()[0] && f.llm()[0].body.messages[0].content };
}

const tests = [
  { name: 'chat: app "health" uses the Health coach prompt with the context; unknown apps fall back to Artha', fn: async () => {
    ok(APPS.includes('artha') && APPS.includes('trade') && APPS.includes('health'));
    eq(systemPromptFor('health'), HEALTH_SYSTEM_PROMPT);
    const { res, system } = await chat({ app: 'health', messages: [{ role: 'user', content: 'Is one meal a day OK for me?' }], context: { today: '2026-11-30', profile: { mealsPerDay: 1 } } });
    eq(res.statusCode, 200);
    ok(system.startsWith('You are the Artha Health coach'), system.slice(0, 80));
    has(system, 'Today: 2026-11-30', '"mealsPerDay":1');
    const other = await chat({ app: 'nope', messages: [{ role: 'user', content: 'hi' }], context: {} });
    ok(other.system.startsWith(ARTHA_SYSTEM_PROMPT.slice(0, 40)), 'unknown app → Artha prompt');
  } },
  { name: 'chat: Health prompt asks for balanced pros AND cons, personal flags and safety lines', fn: () => {
    has(HEALTH_SYSTEM_PROMPT, 'pros AND cons', 'For you', 'mealsPerDay', 'timingWarnings', 'never suggest an allergen', '0.83 g per kg', '112', 'General guidance, not medical advice.');
    has(HEALTH_SYSTEM_PROMPT, 'If they eat once a day, plan one complete meal');
  } },

  // ---------------------------------------------------------------- offline coach
  { name: 'coach: which eating pattern a question is about', fn: () => {
    const cases = [
      ['Is OMAD good for fat loss?', 1], ['pros and cons of one meal a day', 1], ['should I try 16:8?', 2], ['Is intermittent fasting good?', 2],
      ['I eat two meals', 2], ['3 meals and snacks or not', 4], ['5 small meals a day', 5], ['three meals a day', 3], ['how much protein?', null],
    ];
    for (const [q, n] of cases) eq(askedMeals(q), n, q);
  } },
  { name: 'coach: intents', fn: () => {
    const cases = [
      ['How much protein do I need?', 'protein'], ['What should I train today?', 'train'], ['I missed my thyroxine', 'meds'],
      ['Why isn’t my weight going down?', 'weight'], ['How many calories today?', 'calories'], ['What should I eat for dinner?', 'meal'],
      ['How did I sleep?', 'activity'], ['hello', 'summary'], ['pros and cons of intermittent fasting', 'pattern'], ['Can I do OMAD with my medicines?', 'pattern'],
    ];
    for (const [q, intent] of cases) eq(coachIntent(q), intent, q);
  } },
  { name: 'coach: one-meal-a-day pros/cons for someone on 3 meals — balanced, personal, how to switch', fn: () => {
    const a = localCoach('What are the pros and cons of eating one meal a day for me?', CTX);
    has(a, '### One meal a day — pros and cons for you', '**Pros**', '**Cons**', '**For you**', '**Tips**');
    has(a, 'Protein: your target is about 146 g', 'minimum of 67 g');
    has(a, 'You train 5 days a week');
    has(a, 'Profile & goals → How many times do you eat', 'suggest one complete meal');
    has(a, 'total calories and protein across the day matter much more', 'not medical advice');
  } },
  { name: 'coach: uses the planner’s detailed notes for the asked pattern when available', fn: () => {
    let asked = null;
    const a = localCoach('Is 16:8 good for me?', CTX, { patternInfo: (n) => { asked = n; return { key: 'two', title: 'Two meals (16:8)', summary: 'Eight-hour window.', pros: ['Custom pro'], cons: ['Custom con'], cautions: ['Custom caution'], tips: ['Custom tip'] }; } });
    eq(asked, 2);
    has(a, '### Two meals (16:8) — pros and cons for you', '- Custom pro', '- Custom con', '- Custom caution', '- Custom tip', 'about 73 g per meal');
  } },
  { name: 'coach: current pattern, conditions and medicine timing are flagged', fn: () => {
    const omad = withProfile({ mealsPerDay: 1, conditions: 'Type 2 diabetes' });
    const a = localCoach('Is my eating pattern OK?', { ...omad, timingWarnings: ['Multivitamin is taken after food at 13:30, but your one meal is at 19:00.'] });
    has(a, 'One meal a day', 'This is your current pattern', 'one complete meal');
    has(a, 'talk to your doctor before you start fasting', 'Medicines: Multivitamin is taken after food');
  } },
  { name: 'coach: protein numbers, gap, per-meal split and foods', fn: () => {
    const a = localCoach('How much protein do I need?', CTX);
    has(a, '**Minimum:** 67 g', 'ICMR-NIN', '**Your target:** 146 g', '**101 g to go**', '22 g to your minimum', 'about 49 g per meal');
    has(a, '200 g paneer tikka — 36 g protein', '1 scoop whey in water — 24 g protein');
    has(localCoach('protein?', { ...CTX, profile: { ...CTX.profile, mealsPerDay: 1 } }), 'make that meal protein-first');
    has(localCoach('protein?', { profile: {} }), 'Finish your profile');
  } },
  { name: 'coach: what to eat uses today’s plan and what’s left', fn: () => {
    const a = localCoach('What should I eat for dinner?', CTX);
    has(a, '### Dinner · 20:30', '**Palak paneer with roti**', '1,100 kcal', '101 g protein', 'I don’t have these');
    const none = localCoach('what should I eat?', { ...CTX, plan: null });
    has(none, 'Open **Diet plan**');
  } },
  { name: 'coach: medicines — statuses, adherence, refill, missed-dose safety line', fn: () => {
    const a = localCoach('I forgot my multivitamin, what now?', CTX);
    has(a, '**07:00** Thyroxine (50 mcg) — taken ✓', '**13:30** Multivitamin (1 tablet) — missed', 'Thyroxine 93%', 'Multivitamin (6 days left)', 'don’t take a double dose', 'not medical advice');
    has(localCoach('my medicines', { profile: {} }), 'haven’t added any medicines');
  } },
  { name: 'coach: weight — trend, pace, projection; plateau tips; no data', fn: () => {
    const a = localCoach('Am I losing weight at a healthy pace?', CTX);
    has(a, '**Latest:** 80.9 kg', '**trend:** 80.6 kg', '−0.4 kg', '**Pace:** −0.4 kg per week', '10 May 2027', '2,610 kcal');
    has(localCoach('why is my weight stuck', { ...CTX, weight: { ...CTX.weight, plateau: true } }), 'Looks like a plateau', 'Add 2,000 steps');
    has(localCoach('my weight', { profile: {} }), 'Add a few weigh-ins');
    // Losing >1% of body weight/week (negative ratePerWeek) flags fast loss; gaining while goal=lose flags upward trend; gaining >0.5/wk flags fast gain.
    has(localCoach('Am I losing weight at a healthy pace?', { ...CTX, weight: { ...CTX.weight, ratePerWeek: -1.1 } }), 'faster than about 1%');
    has(localCoach('Am I losing weight at a healthy pace?', { ...CTX, weight: { ...CTX.weight, ratePerWeek: 0.3 } }), 'trend is going up while your goal is to lose');
    has(localCoach('Am I gaining weight at a healthy pace?', { ...CTX, profile: { ...CTX.profile, goal: 'gain' }, weight: { ...CTX.weight, ratePerWeek: 0.7 } }), 'faster than about 0.5 kg a week');
    // "What can I make with eggs..." routes to meal ideas, not protein numbers.
    const cook = localCoach('What can I make with eggs, onion and bread?', CTX);
    has(cook, 'Diet plan → I don’t have these');
    hasNot(cook, '### Protein');
  } },
  { name: 'coach: training — today’s suggestion, analysis with PRs and stalls', fn: () => {
    const a = localCoach('What should I train today?', CTX);
    has(a, '### Today: Pull — back and biceps', '**Pull-up** — 4 × 6–9', '**Barbell row** — 4 × 8 @ 60 kg', 'Log a workout');
    const b = localCoach('analyse my progress', CTX);
    has(b, '### Your training', '1 session of 5 planned', '6-week streak', 'Bench press 70 kg × 8', 'Overhead press stuck');
    hasNot(b, '### Today:');
  } },
  { name: 'coach: activity and the default summary', fn: () => {
    const a = localCoach('How is my sleep and steps?', CTX);
    has(a, '6,200 today', '8,000 a day on average', '6 h 40 min', '1,500 ml of 2,800 ml', '62 bpm');
    const s = localCoach('hi there', CTX);
    has(s, '### Today so far', '1,050 of 2,150 kcal', 'protein 45 of 146 g', 'suggested — Pull', '1 of 2 taken', 'Pros and cons of one meal a day');
  } },
  { name: 'coach: a no-non-veg day is mentioned in the protein, meal and summary answers (only on those days)', fn: () => {
    const veg = { ...CTX, vegDayToday: { weekday: 'Tuesday', eggs: false } };
    has(localCoach('How much protein do I need?', veg), '**Easy ways to close today’s gap**\nToday is a veg day for you (Tuesday), so these are all vegetarian.\n- 200 g paneer');
    has(localCoach('What should I eat for dinner?', veg), '**Palak paneer with roti**', 'Today is a veg day for you (Tuesday), so today’s plan is vegetarian.');
    has(localCoach('what should I eat?', { ...veg, plan: null }), 'Today is a veg day for you (Tuesday), so keep today’s meals vegetarian.');
    has(localCoach('hi', veg), '- **Veg day:** no meat, chicken or fish today');
    const eggs = { ...CTX, vegDayToday: { weekday: 'Saturday', eggs: true } };
    has(localCoach('How much protein do I need?', eggs), 'Today is a veg day for you (Saturday), so these are all vegetarian — eggs are fine.');
    has(localCoach('hi', eggs), 'no meat, chicken or fish today (eggs are fine)');
    for (const q of ['How much protein do I need?', 'What should I eat for dinner?', 'hi']) hasNot(localCoach(q, CTX), 'veg day', 'Veg day');
  } },

  // ---------------------------------------------------------------- file import
  { name: 'import: CSV parser handles quotes, escaped quotes and semicolons', fn: () => {
    eq(parseCsv('a,b\n"x, y","say ""hi"""\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
    eq(parseCsv('date;weight\r\n01/11/2026;80,5\r\n'), [['date', 'weight'], ['01/11/2026', '80,5']]);
  } },
  { name: 'import: dates — ISO, day-first India style, month-first only when needed, epoch', fn: () => {
    eq(parseDateCell('2026-11-03').date, '2026-11-03');
    eq(parseDateCell('03/11/2026').date, '2026-11-03');
    eq(parseDateCell('11/23/2026').date, '2026-11-23');
    eq(parseDateCell('3-11-26').date, '2026-11-03');
    eq(parseDateCell('1764460800').date, '2025-11-30'); // 2025-11-30T00:00:00Z → 05:30 IST same day
    eq(parseDateCell('2026-11-29 20:00:00.000', { offset: 330 }).date, '2026-11-30'); // Samsung UTC + offset
    eq(parseDateCell('nonsense'), null);
  } },
  { name: 'import: Samsung Health weight export (metadata line, prefixed columns, UTC + offset, morning reading kept)', fn: () => {
    const csv = [
      'com.samsung.health.weight,6313002,3',
      'com.samsung.health.weight.start_time,com.samsung.health.weight.time_offset,com.samsung.health.weight.weight,com.samsung.health.weight.body_fat',
      '2026-11-28 02:05:00.000,UTC+0530,80.9,22.1',
      '2026-11-28 14:30:00.000,UTC+0530,81.6,',
      '2026-11-29 01:58:00.000,UTC+0530,80.6,21.9',
      '2026-11-29 02:00:00.000,UTC+0530,,',
    ].join('\n');
    const r = parseHealthCsv(csv, { fileName: 'com.samsung.health.weight.20261130.csv' });
    eq(r.kind, 'weight');
    eq(r.body, [{ date: '2026-11-28', kg: 80.9, body_fat: 22.1 }, { date: '2026-11-29', kg: 80.6, body_fat: 21.9 }]);
    eq([r.rows, r.skipped, r.from, r.to], [4, 1, '2026-11-28', '2026-11-29']);
  } },
  { name: 'import: spreadsheet with Date + Weight (kg) or pounds; bad rows skipped', fn: () => {
    const r = parseHealthCsv('Date,Weight (kg),Notes\n01/11/2026,82.4,after gym\n02/11/2026,abc,\n03/11/2026,500,typo\n04/11/2026,"81,9",\n');
    eq(r.body, [{ date: '2026-11-01', kg: 82.4 }, { date: '2026-11-04', kg: 81.9 }]);
    eq(r.skipped, 2);
    const lb = parseHealthCsv('date,weight_lb\n2026-11-01,180\n');
    eq(lb.body, [{ date: '2026-11-01', kg: 81.6 }]);
  } },
  { name: 'import: Samsung pedometer day summary (epoch ms) keeps the highest count per day', fn: () => {
    const day = Date.parse('2026-11-28T00:00:00+05:30');
    const csv = `com.samsung.shealth.tracker.pedometer_day_summary,6315002,6\nday_time,step_count,source_type\n${day},8123,0\n${day},9450,-2\n${day + 86400000},12011,-2\n`;
    const r = parseHealthCsv(csv, { fileName: 'com.samsung.shealth.tracker.pedometer_day_summary.csv' });
    eq(r.kind, 'steps');
    eq(r.daily, [{ date: '2026-11-28', steps: 9450 }, { date: '2026-11-29', steps: 12011 }]);
  } },
  { name: 'import: friendly errors', fn: () => {
    ok(/empty/.test(parseHealthCsv('').error));
    ok(/date or weight/.test(parseHealthCsv('foo,bar\n1,2\n').error));
    ok(/date column/.test(parseHealthCsv('weight\n80\n').error));
    ok(/weight or steps/.test(parseHealthCsv('date,mood\n2026-11-01,good\n').error));
  } },

  // ---------------------------------------------------------------- demo data
  { name: 'demo: deterministic, complete profile, 3 meals, sensible rows', fn: () => {
    const now = new Date('2026-11-30T06:00:00Z'); // 11:30 in India, a Monday
    const a = demoSeed(now);
    eq(JSON.stringify(demoSeed(now)), JSON.stringify(a), 'same input → same data');
    eq([a.profile.complete, a.profile.mealsPerDay, a.profile.timezone, a.profile.diet], [true, 3, 'Asia/Kolkata', 'nonveg']);
    eq(DEMO_PROFILE.eatingWindow, { from: '08:00', to: '21:00' });
    ok(a.body.length > 40 && a.body.every((b) => b.kg > 75 && b.kg < 86 && b.date < '2026-11-30'), `weights (${a.body.length})`);
    ok(a.body[a.body.length - 1].kg < a.body[0].kg - 2, 'weight trends down');
    const todayFoods = a.foods.filter((f) => f.date === '2026-11-30');
    ok(todayFoods.length >= 1 && todayFoods.every((f) => f.meal === 'breakfast'), 'today: breakfast only');
    ok(a.foods.every((f) => ['breakfast', 'lunch', 'dinner', 'snack'].includes(f.meal) && f.kcal > 0), 'meal types are the 4 log values');
    const known = new Set(['bench_press', 'incline_db_press', 'ohp', 'lateral_raise', 'triceps_pushdown', 'pull_up', 'barbell_row', 'lat_pulldown', 'face_pull', 'biceps_curl', 'squat', 'rdl', 'leg_press', 'leg_curl', 'calf_raise', 'plank', 'hip_thrust']);
    ok(a.workouts.every((w) => w.source === 'health_connect' ? w.exercises.length === 0 && /^hc:/.test(w.ext_id) : w.exercises.every((e) => known.has(e.exerciseId))), 'exercise ids');
    eq(a.meds.map((m) => m.with_food), ['empty', 'with', 'after']);
    ok(a.medLogs.every((l) => a.meds.some((m) => m.id === l.med_id)), 'logs belong to meds');
    ok(!a.medLogs.some((l) => l.date === '2026-11-30' && l.time > '11:30'), 'no dose logged before its time today');
    ok(a.medLogs.some((l) => l.date === '2026-11-30' && l.time === '07:00' && l.status === 'taken'), 'this morning’s thyroxine taken');
    eq(a.daily.length, 30);
    eq(a.daily[a.daily.length - 1].water_ml, 750);
    eq(a.plans, []);
  } },
];

export default { name: 'health-coach', tests };
