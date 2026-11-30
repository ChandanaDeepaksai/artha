// Health coach context, personal tips, and offline/online prompt helpers.
import { eatingPatternInfo } from './core/nutrition.js';
import { localHealthAnswer, HEALTH_PROMPTS } from './core/coach-local.js';

export function buildHealthContext(state) {
  const { profile, targets, intake, weights, workouts, meds, doses, daily, plan } = state;
  const ctx = {
    today: new Date().toISOString().slice(0, 10),
    profile: profile ? {
      goal: profile.goal,
      diet: profile.diet,
      allergies: profile.allergies,
      mealsPerDay: profile.mealsPerDay,
      window: profile.eatingWindow,
    } : null,
    targets,
    todayIntake: intake,
    planSummary: plan ? plan.map((m) => ({ name: m.name, time: m.time, kcal: m.kcal, protein: m.protein })) : [],
    eatingPattern: profile ? eatingPatternInfo(profile.mealsPerDay || 3, profile) : null,
    recentWeight: (weights || []).slice(0, 7),
    recentWorkouts: (workouts || []).slice(0, 5),
    meds: (meds || []).map((m) => ({ name: m.name, times: m.times, foodRule: m.foodRule, stock: m.stock })),
    recentDoses: (doses || []).slice(0, 10),
    recentDaily: (daily || []).slice(0, 7),
  };
  return JSON.stringify(ctx).slice(0, 12000);
}

export function coachTips(state) {
  const tips = [];
  const { intake, targets, meds, profile } = state;
  if (targets && intake) {
    const gap = Math.round((targets.protein || 100) - (intake.protein || 0));
    if (gap > 25) tips.push(`You are ${gap}g short of your protein target today. Add dahi, paneer, or eggs.`);
    if (intake.kcal > targets.kcal * 1.1) tips.push('Calories are slightly above target today — keep dinner light.');
  }
  if (profile && profile.mealsPerDay === 1) {
    tips.push('On 1 meal/day, aim for at least 40–50g protein in your single plate.');
  }
  if (meds && meds.some((m) => m.stock !== undefined && m.stock <= 5)) {
    tips.push('One of your medicines is running low on stock. Refill soon via Deals.');
  }
  if (!tips.length) tips.push('You are on track today. Keep hydrating and hit your step goal.');
  return tips;
}

export function healthSuggestions() {
  return HEALTH_PROMPTS;
}

export function offlineHealthAnswer(question, state) {
  return localHealthAnswer(question, state);
}
