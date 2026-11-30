// Meal planner: planDay for 1-6 meals inside eating window, swapMeal, shoppingList.
import { RECIPES, RECIPE_MAP } from './recipe-data.js';
import { INGREDIENT_MAP } from './food-data.js';
import { allowedByDiet, containsAllergen, recipeNutrition, sameDish } from './foods.js';
import { dailyTargets } from './nutrition.js';

const SPLITS = {
  1: [{ label: 'One meal', pct: 1.0, slot: 'dinner' }],
  2: [{ label: 'Meal 1', pct: 0.45, slot: 'lunch' }, { label: 'Meal 2', pct: 0.55, slot: 'dinner' }],
  3: [{ label: 'Breakfast', pct: 0.25, slot: 'breakfast' }, { label: 'Lunch', pct: 0.40, slot: 'lunch' }, { label: 'Dinner', pct: 0.35, slot: 'dinner' }],
  4: [{ label: 'Breakfast', pct: 0.22, slot: 'breakfast' }, { label: 'Lunch', pct: 0.35, slot: 'lunch' }, { label: 'Snack', pct: 0.13, slot: 'snack' }, { label: 'Dinner', pct: 0.30, slot: 'dinner' }],
  5: [{ label: 'Breakfast', pct: 0.20, slot: 'breakfast' }, { label: 'Mid-morning', pct: 0.12, slot: 'snack' }, { label: 'Lunch', pct: 0.30, slot: 'lunch' }, { label: 'Evening snack', pct: 0.13, slot: 'snack' }, { label: 'Dinner', pct: 0.25, slot: 'dinner' }],
  6: [{ label: 'Breakfast', pct: 0.18, slot: 'breakfast' }, { label: 'Mid-morning', pct: 0.12, slot: 'snack' }, { label: 'Lunch', pct: 0.26, slot: 'lunch' }, { label: 'Pre-workout', pct: 0.12, slot: 'snack' }, { label: 'Dinner', pct: 0.22, slot: 'dinner' }, { label: 'Bedtime', pct: 0.10, slot: 'snack' }],
};

function toMinutes(hhmm = '08:00') {
  const [h, m] = String(hhmm).split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function fmtMinutes(min) {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function spreadTimes(count, start = '08:00', end = '21:00') {
  const s = toMinutes(start);
  const e = Math.max(s + 30, toMinutes(end));
  if (count <= 1) return [fmtMinutes(s + (e - s) / 2)];
  const step = (e - s) / (count - 1);
  return Array.from({ length: count }, (_, i) => fmtMinutes(s + i * step));
}

export function planDay(profile = {}, { locked = {}, seed = 0 } = {}) {
  const n = Math.max(1, Math.min(6, Number(profile.meals_per_day) || 3));
  const targets = dailyTargets(profile);
  const diet = profile.diet_type || 'veg';
  const jain = !!profile.jain;
  const allergies = profile.allergies || [];
  const eligible = RECIPES.filter((r) => allowedByDiet(r, diet, jain) && !containsAllergen(r, allergies));
  const slots = SPLITS[n] || SPLITS[3];
  const times = spreadTimes(slots.length, profile.window_start || '08:00', profile.window_end || '21:00');
  const used = [];
  const meals = [];

  slots.forEach((s, idx) => {
    const lockedId = locked[idx];
    let pick = lockedId ? RECIPE_MAP.get(lockedId) : null;
    if (pick && (!allowedByDiet(pick, diet, jain) || containsAllergen(pick, allergies))) pick = null;
    if (!pick) {
      const candidates = eligible.filter((r) => (!r.slot || r.slot.includes(s.slot)) && !used.some((u) => sameDish(u, r)));
      const pool = candidates.length ? candidates : eligible.filter((r) => !used.some((u) => sameDish(u, r)));
      if (pool.length) pick = pool[(seed + idx) % pool.length];
    }
    if (!pick) return;
    used.push(pick);
    const base = recipeNutrition(pick);
    const targetKcal = Math.round(targets.kcal * s.pct);
    const scale = base.kcal > 0 ? Math.max(0.6, Math.min(2.2, +(targetKcal / base.kcal).toFixed(2))) : 1;
    const macros = recipeNutrition(pick, scale);
    meals.push({ index: idx, label: s.label, slot: s.slot, time: times[idx], recipe: pick, scale, ...macros, locked: !!lockedId });
  });

  return { meals, targets };
}

export function swapMeal(plan, index, profile = {}) {
  const diet = profile.diet_type || 'veg';
  const jain = !!profile.jain;
  const allergies = profile.allergies || [];
  const current = plan.meals[index];
  if (!current) return plan;
  const used = plan.meals.filter((_, i) => i !== index).map((m) => m.recipe);
  const candidates = RECIPES.filter(
    (r) => allowedByDiet(r, diet, jain) && !containsAllergen(r, allergies) && !sameDish(r, current.recipe) && !used.some((u) => sameDish(u, r))
  );
  if (!candidates.length) return plan;
  const next = candidates[0];
  const base = recipeNutrition(next);
  const scale = base.kcal > 0 ? Math.max(0.6, Math.min(2.2, +(current.kcal / base.kcal).toFixed(2))) : 1;
  const macros = recipeNutrition(next, scale);
  const meals = plan.meals.map((m, i) => (i === index ? { ...m, recipe: next, scale, ...macros, locked: false } : m));
  return { ...plan, meals };
}

export function shoppingList(plans = []) {
  const totals = new Map();
  for (const plan of plans) {
    for (const m of plan.meals || []) {
      for (const it of m.recipe.items || []) {
        const prev = totals.get(it.id) || 0;
        totals.set(it.id, prev + (it.g || 0) * (m.scale || 1));
      }
    }
  }
  return Array.from(totals.entries())
    .map(([id, g]) => {
      const ing = INGREDIENT_MAP.get(id);
      return { id, name: ing ? ing.name : id, cat: ing ? ing.cat : 'other', grams: Math.round(g) };
    })
    .sort((a, b) => a.cat.localeCompare(b.cat) || a.name.localeCompare(b.name));
}
