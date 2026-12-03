// The Health coach: what the AI sees (a compact summary of your own data), personal suggestions for the Today page and
// the assistant, quick prompts, and the offline answers used when the online AI isn't available.
import { getH, today, nowHm, addDays, targetsNow, intakeByDate, currentWeight, adaptive, isTrainingDay } from './store.js';
import { eatingPatternInfo } from './core/meal-planner.js';
import { proteinGapFoods } from './core/nutrition.js';
import { dietOn, isVegDay, nonvegDaysOf, weekdayOf, WEEKDAYS } from './core/foods.js';
import { weightStats } from './core/weight.js';
import { analyzeTraining, suggestWorkout } from './core/workouts.js';
import { doseStatus, adherence, refillInfo, foodTimingWarnings } from './core/meds.js';
import { localCoach } from './core/coach-local.js';
import { planFor } from './pages/diet.js';

const MAX_CONTEXT = 12000;
const r0 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const r1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const tryOr = (fn, fallback = null) => { try { const v = fn(); return v == null ? fallback : v; } catch (e) { console.warn('[coach]', e); return fallback; } };
const short = (x) => (x == null ? '' : typeof x === 'string' ? x : x.message || x.text || x.note || x.name || '');

export const COACH_PROMPTS = [
  'How much protein do I need?',
  'What should I eat for dinner?',
  'Pros and cons of one meal a day for me',
  'What should I train today?',
  'Why isn’t my weight going down?',
  'Which medicines are left today?',
];

function profileSummary(p) {
  const vegDays = p.diet === 'nonveg' ? nonvegDaysOf(p).map((d) => WEEKDAYS[d]) : [];
  return {
    name: p.name || null, sex: p.sex, age: p.age, heightCm: p.heightCm, goal: p.goal, goalKg: p.goalKg, ratePerWeek: p.ratePerWeek,
    activity: p.activity, trainingDays: p.trainingDays, split: p.split, equipment: p.equipment, diet: p.diet, jain: !!p.jain,
    ...(vegDays.length ? { noNonvegDays: vegDays, eggsOnNoNonvegDays: !!p.eggsOnVegDays } : {}),
    cuisine: p.cuisine, allergies: p.allergies, dislikes: p.dislikes, mealsPerDay: Number(p.mealsPerDay) || 3, eatingWindow: p.eatingWindow,
    stepsGoal: p.stepsGoal, sleepGoalH: p.sleepGoalH, conditions: (p.medicalId && p.medicalId.conditions) || '',
  };
}

/** The summary the coach answers from (also sent with your question to the site's AI). Kept small on purpose. */
export function coachContext() {
  const s = getH();
  const d = today();
  const p = s.profile || {};
  const t = targetsNow(d) || {};
  const intake = intakeByDate();
  const eaten = intake[d] || {};
  const dayRow = s.daily.find((x) => x.date === d) || {};
  const foodsToday = {};
  for (const f of s.foods.filter((x) => x.date === d)) (foodsToday[f.meal] = foodsToday[f.meal] || []).push(`${f.name}${f.unit ? ` (${f.qty && f.qty !== 1 ? `${f.qty} × ` : ''}${f.unit})` : ''} ${r0(f.kcal)} kcal/${r0(f.protein)} g`);
  const last7 = [];
  for (let i = 7; i >= 1; i--) {
    const dd = addDays(d, -i);
    const it = intake[dd];
    const dy = s.daily.find((x) => x.date === dd) || {};
    const w = s.body.find((b) => b.date === dd && Number(b.kg) > 0);
    last7.push({ date: dd, kcal: it ? r0(it.kcal) : null, protein: it ? r0(it.protein) : null, steps: dy.steps || null, sleepMin: dy.sleep_min || null, kg: w ? Number(w.kg) : null });
  }
  const plan = tryOr(() => planFor(d)) || s.plans[d]; // today's plan as the Diet page shows it (saved or generated)
  const gap = t.protein ? Math.max(0, (t.protein.target || 0) - (eaten.protein || 0)) : 0;
  const dietToday = dietOn(p, d); // vegetarian on a non-vegetarian's no-non-veg days
  const vegDayToday = isVegDay(p, d) ? { weekday: WEEKDAYS[weekdayOf(d)], eggs: dietToday === 'egg' } : null;
  const pattern = tryOr(() => eatingPatternInfo(p));
  const ws = tryOr(() => weightStats(s.body.filter((b) => Number(b.kg) > 0), { today: d, goalKg: p.goalKg, heightCm: p.heightCm }), {});
  const lifting = s.workouts.filter((w) => w.source !== 'health_connect' || (w.exercises || []).length);
  const tr = tryOr(() => analyzeTraining(lifting, { today: d }), {});
  const sug = tryOr(() => suggestWorkout(lifting, { split: p.split, daysPerWeek: p.trainingDays, equipment: p.equipment, today: d }));
  const activeMeds = s.meds.filter((m) => m.active !== false);
  const adh = tryOr(() => adherence(activeMeds, s.medLogs, { from: addDays(d, -30), to: addDays(d, -1) }), { byMed: {} });
  const ctx = {
    today: d, now: nowHm(), mode: s.mode,
    profile: profileSummary(p),
    dietToday: dietToday || null, vegDayToday,
    targets: t.kcal ? { kcal: r0(t.kcal), tdee: r0(t.tdee), bmr: r0(t.bmr), protein: t.protein && { min: r0(t.protein.min), target: r0(t.protein.target), max: r0(t.protein.max) }, carbs: r0(t.carbs), fat: r0(t.fat), fiber: r0(t.fiber), waterMl: r0(t.waterMl), explain: (t.explain || []).slice(0, 4) } : null,
    trainingDay: isTrainingDay(d),
    eaten: { kcal: r0(eaten.kcal) || 0, protein: r0(eaten.protein) || 0, carbs: r0(eaten.carbs) || 0, fat: r0(eaten.fat) || 0, fiber: r0(eaten.fiber) || 0 },
    foodsToday,
    day: { steps: dayRow.steps ?? null, sleepMin: dayRow.sleep_min ?? null, waterMl: dayRow.water_ml ?? 0, restingHr: dayRow.resting_hr ?? null },
    last7,
    plan: plan && Array.isArray(plan.meals) ? { meals: plan.meals.map((m) => ({ slot: m.slot, label: m.label, time: m.time, name: m.name, portion: m.portion, kcal: r0(m.nutrition && m.nutrition.kcal), protein: r0(m.nutrition && m.nutrition.protein), items: (m.items || []).length > 1 ? m.items.map((i) => i.name) : undefined })) } : null,
    proteinIdeas: gap > 10 ? tryOr(() => proteinGapFoods(gap, { diet: dietToday, jain: !!p.jain, allergies: p.allergies || [], dislikes: p.dislikes || [] }), []).slice(0, 4).map((x) => ({ label: x.label || x.name, protein: r0(x.protein), kcal: r0(x.kcal) })) : [],
    eatingPattern: pattern && { key: pattern.key, title: pattern.title, summary: pattern.summary, pros: (pattern.pros || []).slice(0, 5), cons: (pattern.cons || []).slice(0, 5), cautions: (pattern.cautions || []).slice(0, 5), tips: (pattern.tips || []).slice(0, 4) },
    timingWarnings: tryOr(() => foodTimingWarnings(activeMeds, p), []).map((w) => short(w)).filter(Boolean).slice(0, 4),
    weight: { latest: r1(ws.latest && ws.latest.kg != null ? ws.latest.kg : ws.latest), trend: r1(ws.trendNow ?? currentWeight()), change7: r1(ws.change7), change30: r1(ws.change30), ratePerWeek: r1(ws.ratePerWeek), projection: ws.projection || null, plateau: !!ws.plateau, bmi: r1(ws.bmi), goalKg: p.goalKg },
    adaptiveTdee: tryOr(() => { const a = adaptive(); return a && a.tdee ? { tdee: r0(a.tdee), confidence: a.confidence } : null; }),
    training: {
      sessionsThisWeek: tr.sessionsThisWeek ?? null, streakWeeks: tr.streakWeeks ?? null, workedOutToday: s.workouts.some((w) => w.date === d && w.source !== 'health_connect'),
      lastWorkout: tryOr(() => { const w = [...lifting].sort((a, b) => (a.date < b.date ? 1 : -1))[0]; return w ? { date: w.date, title: w.title } : null; }),
      prs: (tr.prs || []).slice(0, 4).map(short).filter(Boolean), stalls: (tr.stalls || []).slice(0, 4).map(short).filter(Boolean), notes: (tr.notes || []).slice(0, 4).map(short).filter(Boolean),
      suggestion: sug && { title: sug.title, reason: sug.reason, exercises: (sug.exercises || []).slice(0, 8).map((e) => ({ name: e.name, sets: e.sets, reps: e.reps, kg: e.kg ?? null })) },
    },
    meds: activeMeds.map((m) => ({ name: m.name, dose: m.dose, times: m.times, withFood: m.with_food || null, adherence30: ((adh.byMed || {})[m.id] || {}).pct ?? null, refill: tryOr(() => refillInfo(m, { today: d })) })),
    medsToday: tryOr(() => doseStatus(activeMeds, s.medLogs, { date: d, now: { date: d, time: nowHm() } }), []).map((x) => ({ name: x.name, dose: x.dose, time: x.time, status: x.status, withFood: x.withFood })),
  };
  // Keep the payload small: drop the least useful details first.
  const size = () => JSON.stringify(ctx).length;
  if (size() > MAX_CONTEXT) ctx.foodsToday = Object.fromEntries(Object.entries(ctx.foodsToday).map(([k, v]) => [k, v.slice(0, 3)]));
  if (size() > MAX_CONTEXT) delete ctx.plan;
  if (size() > MAX_CONTEXT) ctx.last7 = ctx.last7.slice(-3);
  if (size() > MAX_CONTEXT && ctx.eatingPattern) ctx.eatingPattern = { key: ctx.eatingPattern.key, title: ctx.eatingPattern.title, pros: ctx.eatingPattern.pros.slice(0, 3), cons: ctx.eatingPattern.cons.slice(0, 3), cautions: ctx.eatingPattern.cautions.slice(0, 3) };
  return ctx;
}

/** Personal suggestions (Today page + the assistant's welcome): [{ title, body, tone, prompt, icon }]. */
export function coachSuggestions() {
  const c = tryOr(() => coachContext(), null);
  if (!c) return [];
  const out = [];
  const t = c.targets;
  if (t && t.protein && t.protein.target) {
    const gap = t.protein.target - c.eaten.protein;
    if (gap > 15 && c.now >= '11:00') out.push({ icon: 'egg', title: `${Math.round(gap)} g of protein to go today`, body: c.vegDayToday ? 'Vegetarian foods to close the gap — today is a veg day' : 'Easy foods to close the gap with what you eat', prompt: `How can I get ${Math.round(gap)} g more protein today?`, tone: 'warn' });
  }
  const meals = c.profile.mealsPerDay;
  out.push(meals === 1
    ? { icon: 'restaurant', title: 'One meal a day — is it right for you?', body: 'Pros, cons and what to watch with your goal', prompt: 'What are the pros and cons of eating one meal a day for me?' }
    : { icon: 'restaurant', title: `${meals} meals a day — pros and cons`, body: 'Or ask about one meal a day or 16:8', prompt: `What are the pros and cons of eating ${meals} meals a day for me?` });
  if (c.training.suggestion && c.training.suggestion.title && !c.training.workedOutToday && c.trainingDay) {
    out.push({ icon: 'fitness_center', title: `Today: ${c.training.suggestion.title}`, body: 'Exercises, sets and weights to aim for', prompt: 'What should I train today?' });
  }
  if (c.weight.plateau) out.push({ icon: 'trending_flat', title: 'Your weight has stalled', body: 'What usually helps in your situation', prompt: 'Why isn’t my weight going down?', tone: 'warn' });
  else if (c.weight.ratePerWeek != null) {
    const r = c.weight.ratePerWeek;
    const goal = c.profile.goal;
    out.push({ icon: 'monitor_weight', title: `Weight trend: ${r > 0 ? '+' : r < 0 ? '\u2212' : ''}${Math.abs(r)} kg a week`, body: 'Is that a healthy pace for you?',
      prompt: goal === 'gain' ? 'Am I gaining weight at a healthy pace?' : goal === 'lose' ? 'Am I losing weight at a healthy pace?' : 'Is my weight steady enough?' });
  }
  const due = (c.medsToday || []).filter((m) => m.status === 'due' || m.status === 'missed');
  if (due.length) out.push({ icon: 'medication', title: `${due.length} medicine${due.length === 1 ? '' : 's'} not marked yet`, body: due.map((m) => `${m.time} ${m.name}`).join(' · '), prompt: 'Which medicines are left today?', tone: 'warn' });
  if (c.timingWarnings.length) out.push({ icon: 'schedule', title: 'Medicine timing vs your meals', body: c.timingWarnings[0], prompt: 'Do my medicine times fit my eating pattern?', tone: 'warn' });
  return out.slice(0, 5);
}

/** Offline answers (no AI available): uses the planner for pros/cons of any eating pattern you ask about. */
export function coachAnswer(question, context) {
  const s = getH();
  return localCoach(question, context || coachContext(), {
    patternInfo: (n) => eatingPatternInfo({ ...(s.profile || {}), mealsPerDay: n }),
  });
}
