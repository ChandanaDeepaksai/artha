// Artha Health — nutrition engine: food database, targets, protein gap, eating patterns, meal planner and pantry swaps.
import { eq, ok } from './assert.js';
import {
  INGREDIENTS, RECIPES, INGREDIENT_BY_ID, RECIPE_BY_ID, recipeNutrition, nutritionFor, searchFoods, dayTotals, matchIngredient,
  portionText, scaleServing, dietAllows, sameDish, weekdayOf, nonvegDaysOf, isVegDay, dietOn, profileOn, dietSummary,
} from '../public/health/js/core/foods.js';
import { bmr, ACTIVITY, targets, proteinGapFoods, eatingPatternInfo } from '../public/health/js/core/nutrition.js';
import { planDay, swapMeal, shoppingList, mealSlots, planKey } from '../public/health/js/core/meal-planner.js';
import { SUBSTITUTES, parseIngredientList, parseIngredientListDetailed, suggestFromPantry, swappedName } from '../public/health/js/core/pantry.js';

const REQ_RECIPES = ['masala_oats', 'idli_sambar', 'poha', 'egg_bhurji_toast', 'moong_chilla', 'paneer_paratha', 'dal_rice', 'rajma_chawal',
  'chicken_curry_rice', 'paneer_tikka', 'curd_rice', 'veg_pulao', 'chole_roti', 'palak_paneer_roti', 'grilled_fish', 'sprouts_salad',
  'greek_yogurt_fruit', 'boiled_eggs', 'roasted_chana', 'whey_shake', 'upma', 'dosa_chutney', 'egg_curry_rice', 'soya_chunks_curry'];
const REQ_INGREDIENTS = ['paneer', 'tofu', 'soya_chunks', 'egg', 'chicken_breast', 'curd', 'milk', 'whey', 'rice', 'atta', 'oats', 'poha',
  'moong_dal', 'toor_dal', 'chana', 'rajma', 'onion', 'tomato', 'spinach', 'potato', 'banana', 'peanuts', 'ghee', 'oil', 'salt', 'sugar', 'bread_brown'];
const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
const BASE = {
  sex: 'male', age: 30, heightCm: 175, startKg: 75, goal: 'maintain', activity: 'moderate', trainingDays: 4, cuisine: ['north', 'south'], mealsPerDay: 3,
};
const DEMO = {
  name: 'Aarav', sex: 'male', age: 29, heightCm: 176, startKg: 84, goal: 'lose', ratePerWeek: 0.5, activity: 'moderate', trainingDays: 6, diet: 'nonveg',
  cuisine: ['south', 'north'], allergies: [], dislikes: ['karela'], mealsPerDay: 3, eatingWindow: { from: '08:00', to: '21:00' }, cookingTime: 'normal',
};
const CARB_SIDES = ['roti_plain', 'rice_plain', 'paratha_side'];
const PROFILES = {
  veg: { ...BASE, diet: 'veg' },
  egg: { ...BASE, diet: 'egg', sex: 'female', heightCm: 160, startKg: 60, goal: 'lose', ratePerWeek: 0.5 },
  nonveg: { ...BASE, diet: 'nonveg', goal: 'gain' },
  vegan: { ...BASE, diet: 'vegan', allergies: ['peanut'] },
};
const dates = (n, start = 1) => Array.from({ length: n }, (_, i) => `2026-12-${String(start + i).padStart(2, '0')}`);
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
const planIngredients = (plan) => plan.meals.flatMap((m) => m.ingredients);
const within = (x, lo, hi, msg) => ok(x >= lo && x <= hi, `${msg}: ${x} not in [${lo}, ${hi}]`);
// No non-veg on Tuesdays and Thursdays (2026-12-01 is a Tuesday).
const TUE = '2026-12-01';
const WED = '2026-12-02';
const VEG_DAYS = { ...PROFILES.nonveg, nonvegDays: [2, 4] };
const breaks = (plan, diet) => planIngredients(plan).filter((x) => !dietAllows(diet, INGREDIENT_BY_ID[x.id].diet)).map((x) => x.id);

const tests = [
  { name: 'all required recipe and ingredient ids exist', fn() {
    for (const id of REQ_RECIPES) ok(RECIPE_BY_ID[id], 'recipe ' + id);
    for (const id of REQ_INGREDIENTS) ok(INGREDIENT_BY_ID[id], 'ingredient ' + id);
  } },
  { name: 'database size, unique ids and every recipe ingredient exists', fn() {
    ok(INGREDIENTS.length >= 150, 'ingredients ' + INGREDIENTS.length);
    ok(RECIPES.length >= 80, 'recipes ' + RECIPES.length);
    eq(new Set(INGREDIENTS.map((i) => i.id)).size, INGREDIENTS.length, 'unique ingredient ids');
    eq(new Set(RECIPES.map((r) => r.id)).size, RECIPES.length, 'unique recipe ids');
    const missing = RECIPES.flatMap((r) => r.ingredients.filter((x) => !INGREDIENT_BY_ID[x.id] || !(x.g > 0)).map((x) => r.id + ':' + x.id));
    eq(missing, [], 'unknown ingredient ids / zero grams');
  } },
  { name: 'ingredient rows are complete and kcal agrees with the macros', fn() {
    for (const it of INGREDIENTS) {
      ok(['IFCT 2017', 'USDA', 'label'].includes(it.source), it.id + ' source');
      ok(['vegan', 'veg', 'egg', 'nonveg'].includes(it.diet), it.id + ' diet');
      ok(Array.isArray(it.aliases) && Array.isArray(it.allergens) && it.units.length && it.units.every((u) => u.label && u.g > 0), it.id + ' fields');
      const p = it.per100;
      if (it.group === 'spice' || p.kcal <= 20) continue;
      const est = 4 * p.protein + 4 * p.carbs + 9 * p.fat + 2 * p.fiber;
      ok(Math.abs(est - p.kcal) <= Math.max(15, 0.15 * p.kcal), `${it.id}: ${p.kcal} kcal vs ${Math.round(est)} from macros`);
    }
    ok(['salt', 'oil', 'water'].every((id) => INGREDIENT_BY_ID[id].staple), 'salt/oil/water are staples');
    ok(!INGREDIENT_BY_ID.paneer.staple, 'paneer is not a staple');
  } },
  { name: 'Hindi / regional aliases resolve to ingredients', fn() {
    const cases = {
      dahi: 'curd', aloo: 'potato', pyaz: 'onion', tamatar: 'tomato', palak: 'spinach', anda: 'egg', besan: 'besan', sooji: 'sooji', rava: 'sooji',
      chawal: 'rice', haldi: 'turmeric',
    };
    for (const [word, id] of Object.entries(cases)) eq(matchIngredient(word), id, word);
  } },
  { name: 'recipe nutrition sits in honest ranges', fn() {
    within(recipeNutrition('idli_sambar').kcal, 250, 330, '2 idlis + sambar kcal');
    within(recipeNutrition('dal_rice').kcal, 400, 500, 'dal + rice kcal');
    within(recipeNutrition('boiled_eggs').kcal, 130, 160, '2 boiled eggs kcal');
    within(recipeNutrition('boiled_eggs').protein, 11, 14, '2 boiled eggs protein');
    ok(recipeNutrition('whey_shake').protein >= 28, 'whey shake protein');
    within(recipeNutrition('chicken_curry_rice').protein, 35, 50, 'chicken curry rice protein');
    for (const r of RECIPES) {
      within(recipeNutrition(r).kcal, 30, 900, r.id + ' kcal/serving');
      within(r.steps.length, 3, 6, r.id + ' steps');
      ok(r.minutes > 0 && r.meals.length && r.meals.every((m) => SLOTS.includes(m)), r.id + ' minutes/meals');
      ok(['south', 'north', 'west', 'east', 'any'].includes(r.region), r.id + ' region');
    }
  } },
  { name: 'recipe diet, Jain flag and allergens come from the ingredients', fn() {
    eq(RECIPE_BY_ID.egg_curry_rice.diet, 'egg');
    eq(RECIPE_BY_ID.chicken_curry_rice.diet, 'nonveg');
    eq(RECIPE_BY_ID.soya_chunks_curry.diet, 'vegan');
    eq(RECIPE_BY_ID.dal_rice.diet, 'veg', 'ghee makes it veg, not vegan');
    ok(RECIPE_BY_ID.greek_yogurt_fruit.allergens.includes('milk') && RECIPE_BY_ID.greek_yogurt_fruit.allergens.includes('tree_nut'), 'yogurt + almonds');
    ok(!RECIPE_BY_ID.paneer_tikka.jain, 'onion → not Jain');
    ok(RECIPE_BY_ID.khichdi.jain, 'khichdi is Jain-friendly');
  } },
  { name: 'recipeNutrition scales linearly and nutritionFor handles units, grams, recipes and custom foods', fn() {
    const one = recipeNutrition('poha');
    const half = recipeNutrition('poha', 1.5);
    ok(Math.abs(half.kcal - one.kcal * 1.5) <= 1 && Math.abs(half.protein - one.protein * 1.5) <= 0.2, 'linear');
    eq(nutritionFor(INGREDIENT_BY_ID.paneer, { grams: 100 }).protein, 18.3);
    const eggs = nutritionFor(INGREDIENT_BY_ID.egg, { qty: 2, unit: INGREDIENT_BY_ID.egg.units[0].label });
    eq([eggs.grams, eggs.kcal], [100, 143]);
    eq(nutritionFor('milk', { qty: 250, unit: 'ml' }).kcal, 145);
    eq(nutritionFor(RECIPE_BY_ID.dal_rice, { qty: 2 }).kcal, recipeNutrition('dal_rice', 2).kcal);
    eq(nutritionFor({ per100: { kcal: 200, protein: 10, carbs: 20, fat: 5, fiber: 2 } }, { grams: 50 }).kcal, 100);
    eq(nutritionFor({ perServing: { kcal: 200, protein: 10, grams: 100 } }, { grams: 150 }).protein, 15);
    eq(nutritionFor(null).kcal, 0);
  } },
  { name: 'dayTotals sums food-log rows safely', fn() {
    const rows = [{ kcal: 100.4, protein: 10.04, carbs: 5, fat: 2, fiber: 1 }, { kcal: '50', protein: null }, null];
    eq(dayTotals(rows), { kcal: 150, protein: 10, carbs: 5, fat: 2, fiber: 1 });
    eq(dayTotals([]), { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 });
  } },
  { name: 'searchFoods finds Hindi names and typos and filters by diet', fn() {
    eq(searchFoods('dahi')[0].id, 'curd');
    ok(searchFoods('paner').some((x) => x.id === 'paneer'), 'typo');
    eq(searchFoods('dal')[0].id, 'dal_cooked', 'cooked dal first for logging');
    const r = searchFoods('idli')[0];
    ok(r.kind && r.name && r.sub && r.units.length && r.ref, 'result shape');
    ok(searchFoods('chicken', { diet: 'veg' }).every((x) => dietAllows('veg', x.ref.diet)), 'veg filter');
    eq(searchFoods(''), []);
    ok(searchFoods('a', { limit: 5 }).length <= 5, 'limit');
  } },
  { name: 'bmr follows Mifflin-St Jeor and ACTIVITY has the standard factors', fn() {
    eq(bmr({ sex: 'male', age: 30, heightCm: 175, weightKg: 75 }), 1699);
    eq(bmr({ sex: 'female', age: 28, heightCm: 160, weightKg: 60 }), 1299);
    eq(ACTIVITY, { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, athlete: 1.9 });
  } },
  { name: 'targets: maintenance numbers, protein min vs target, fat/carbs/fibre/water', fn() {
    const t = targets(PROFILES.veg);
    eq([t.bmr, t.tdee, t.kcal], [1699, 2633, 2630]);
    eq(t.protein, { min: 62, target: 120, max: 165 }, 'RDA 0.83 g/kg vs 1.6 g/kg for lifters');
    eq([t.fat, t.carbs, t.fiber, t.waterMl], [82, 353, 39, 2650]);
    const sedentary = targets({ ...PROFILES.veg, trainingDays: 0, activity: 'sedentary' });
    eq(sedentary.protein.target, 75, 'non-lifters 1.0 g/kg');
    ok(sedentary.protein.target >= sedentary.protein.min, 'target never below the RDA minimum');
  } },
  { name: 'targets: cutting caps the deficit at 25% of TDEE and never goes below BMR', fn() {
    const cut = targets({ ...PROFILES.veg, goal: 'lose', ratePerWeek: 0.5 });
    eq(cut.kcal, 2080, '550 kcal/day deficit for 0.5 kg/week');
    eq(cut.protein.target, 150, '2.0 g/kg when cutting');
    const steep = targets({ sex: 'female', age: 28, heightCm: 160, startKg: 60, activity: 'sedentary', goal: 'lose', ratePerWeek: 1 });
    ok(steep.kcal >= steep.bmr, 'kcal floor at BMR');
    ok(steep.tdee - steep.kcal <= Math.round(steep.tdee * 0.25), 'deficit ≤ 25%');
    ok(steep.explain.some((l) => /25%|BMR/.test(l)), 'explains the cap');
  } },
  { name: 'targets: gaining adds 250–400 kcal; overrides and training days', fn() {
    eq(targets({ ...PROFILES.veg, goal: 'gain' }).kcal, 2630 + 300);
    eq(targets({ ...PROFILES.veg, goal: 'gain', ratePerWeek: 1 }).kcal, 2630 + 400);
    const o = targets({ ...PROFILES.veg, targets: { kcal: 2000, protein: 140, waterMl: 3000 } });
    eq([o.kcal, o.protein.target, o.waterMl], [2000, 140, 3000]);
    eq(targets(PROFILES.veg, { trainingDay: true }).waterMl, 3150, '+500 ml on training days');
    eq(targets(PROFILES.veg, { weightKg: 80 }).protein.target, 128, 'uses the passed (trend) weight');
  } },
  { name: 'targets: adaptive TDEE and plain-words explanations', fn() {
    const t = targets(PROFILES.veg, { adaptiveTdee: 2400 });
    eq([t.tdee, t.kcal], [2400, 2400]);
    ok(t.explain.length >= 5 && t.explain.every((l) => /\d/.test(l)), 'every line has numbers');
    ok(t.explain.some((l) => /logged food/.test(l)) && t.explain.some((l) => /0\.83/.test(l)), 'mentions adaptive TDEE and the RDA');
  } },
  { name: 'proteinGapFoods: 2–4 lean combos per diet that close the gap', fn() {
    for (const diet of ['veg', 'egg', 'nonveg', 'vegan']) {
      const list = proteinGapFoods(40, { diet });
      within(list.length, 2, 4, diet + ' count');
      for (const c of list) {
        ok(c.protein >= 34 && c.kcal > 0 && c.label && c.name && c.grams > 0, `${diet}: ${c.label}`);
        ok(c.items.every((x) => dietAllows(diet, INGREDIENT_BY_ID[x.id].diet)), `${diet} diet: ${c.label}`);
        ok(c.kcal / c.protein < 10, `${diet}: lean (${c.label})`);
      }
    }
    ok(proteinGapFoods(40, { diet: 'vegan' }).every((c) => c.items.every((x) => !INGREDIENT_BY_ID[x.id].allergens.includes('milk'))), 'vegan: no dairy');
    eq(proteinGapFoods(0, { diet: 'veg' }), []);
  } },
  { name: 'proteinGapFoods respects allergies and dislikes and uses what you have', fn() {
    const noMilk = proteinGapFoods(30, { diet: 'veg', allergies: ['milk'] });
    ok(noMilk.length >= 2 && noMilk.every((c) => c.items.every((x) => !INGREDIENT_BY_ID[x.id].allergens.includes('milk'))), 'milk allergy');
    ok(proteinGapFoods(30, { diet: 'vegan', dislikes: ['tofu'] }).every((c) => c.items.every((x) => x.id !== 'tofu')), 'dislike');
    const noSoy = proteinGapFoods(30, { diet: 'veg', allergies: ['soy'] });
    ok(noSoy.every((c) => c.items.every((x) => !INGREDIENT_BY_ID[x.id].allergens.includes('soy'))), 'soy allergy');
    ok(proteinGapFoods(30, { diet: 'veg', have: ['curd'] }).some((c) => c.items.some((x) => x.id === 'curd')), 'prefers foods at home');
    const powders = (c) => c.items.filter((x) => INGREDIENT_BY_ID[x.id].group === 'supplement').length;
    ok(proteinGapFoods(40, { diet: 'veg' }).every((c) => powders(c) <= 1), 'never two powders');
  } },
  { name: 'eatingPatternInfo: keys, balanced content and sources', fn() {
    const keys = [1, 2, 3, 4, 5, 6].map((n) => eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: n }).key);
    eq(keys, ['omad', 'two', 'three', 'three_snacks', 'small_frequent', 'small_frequent']);
    for (const n of [1, 2, 3, 4, 6]) {
      const e = eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: n });
      ok(e.title && e.summary && e.pros.length && e.cons.length && e.tips.length, 'content ' + n);
      ok(e.sources.length && e.sources.every((s) => s.label && /^https:\/\//.test(s.url)), 'sources ' + n);
    }
    eq(eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: 3 }).cautions, [], 'no personal flags for three meals');
  } },
  { name: 'eatingPatternInfo: personal cautions (lifter protein, BMI, diabetes, teens)', fn() {
    const lifter = eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: 1 });
    ok(lifter.cautions.some((c) => /120 g/.test(c) && /one sitting/.test(c)), 'protein in one sitting');
    ok(eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: 1, startKg: 50, trainingDays: 0 }).cautions.some((c) => /underweight/.test(c)), 'BMI < 18.5');
    const diabetic = eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: 2, medicalId: { conditions: 'Type 2 diabetes' } });
    ok(diabetic.cautions.some((c) => /diabetes/i.test(c) && /doctor/.test(c)), 'diabetes flag');
    ok(eatingPatternInfo({ ...PROFILES.veg, mealsPerDay: 1, age: 16 }).cautions.some((c) => /under 18/.test(c)), 'teen flag');
  } },
  { name: 'eatingPatternInfo food examples follow diet, Jain and allergies', fn() {
    const text = (prof) => [1, 2, 3, 4, 6].map((n) => {
      const e = eatingPatternInfo({ ...PROFILES.veg, ...prof, mealsPerDay: n });
      return [e.summary, ...e.pros, ...e.cons, ...e.tips].join(' ');
    }).join(' ');
    const has = (t, w) => new RegExp(`\\b${w}\\b`, 'i').test(t);
    const veganSoy = text({ diet: 'vegan', allergies: ['soy'] });
    ok(veganSoy.includes('dal, chana, rajma, peanuts or seeds'), 'vegan + soy allergy examples');
    for (const w of ['paneer', 'curd', 'eggs', 'chicken', 'fish', 'soya', 'tofu', 'whey', 'buttermilk']) ok(!has(veganSoy, w), 'vegan + soy: ' + w);
    ok(!/\{\w+\}/.test(veganSoy), 'no unfilled placeholders');
    const veg = text({ diet: 'veg' });
    ok(veg.includes('dal, paneer, curd, chana') && !has(veg, 'eggs') && !has(veg, 'chicken'), 'veg');
    ok(has(text({ diet: 'egg' }), 'eggs') && !has(text({ diet: 'egg' }), 'chicken'), 'egg adds eggs');
    const nonveg = text({ diet: 'nonveg' });
    ok(has(nonveg, 'chicken') && has(nonveg, 'fish'), 'nonveg adds chicken and fish');
    const jain = text({ diet: 'veg', jain: true, allergies: ['milk'] });
    ok(!has(jain, 'sprouts') && !has(jain, 'paneer') && !has(jain, 'buttermilk') && has(jain, 'dal'), 'Jain + milk allergy');
    ok(!has(text({ diet: 'veg', dislikes: ['paneer'] }), 'paneer'), 'dislikes respected');
  } },
  { name: 'mealSlots: exact count inside the eating window with labels', fn() {
    for (let n = 1; n <= 6; n++) {
      const s = mealSlots({ mealsPerDay: n, eatingWindow: { from: '12:00', to: '20:00' } });
      eq(s.length, n, 'count ' + n);
      ok(s.every((x) => SLOTS.includes(x.slot) && x.label && toMin(x.time) >= 720 && toMin(x.time) <= 1200), 'inside window ' + n);
      ok(s.every((x, i) => !i || toMin(x.time) > toMin(s[i - 1].time)), 'ordered ' + n);
      ok(Math.abs(s.reduce((a, x) => a + x.share, 0) - 1) < 1e-9, 'shares add up ' + n);
    }
    eq(mealSlots({ mealsPerDay: 1 })[0].label, 'Your one meal');
    eq(mealSlots({ mealsPerDay: 2 }).map((x) => x.label), ['Meal 1 of 2', 'Meal 2 of 2']);
    eq(mealSlots({}).map((x) => x.slot), ['breakfast', 'lunch', 'dinner'], 'default 3 meals');
  } },
  { name: 'planDay returns exactly 1/2/3/5/6 meals inside the window', fn() {
    for (const n of [1, 2, 3, 5, 6]) {
      const prof = { ...PROFILES.veg, mealsPerDay: n, eatingWindow: { from: '10:00', to: '19:00' } };
      const plan = planDay(prof, targets(prof), { date: '2026-12-01' });
      eq(plan.meals.length, n, 'meals ' + n);
      ok(plan.meals.every((m) => SLOTS.includes(m.slot) && m.label && toMin(m.time) >= 600 && toMin(m.time) <= 1140), 'window ' + n);
      ok(plan.meals.every((m) => m.items.length >= 1 && m.recipeId === m.items[0].recipeId && m.alternatives.length), 'items ' + n);
      eq(plan.pattern.mealsPerDay, n);
    }
  } },
  { name: 'planDay hits ±10% kcal and the protein target for veg/egg/nonveg/vegan over 14 days, no allergen leaks', fn() {
    for (const [key, prof] of Object.entries(PROFILES)) {
      const t = targets(prof);
      const history = [];
      for (const date of dates(14)) {
        const plan = planDay(prof, t, { date, history });
        history.push(plan);
        within(plan.totals.kcal / t.kcal, 0.9, 1.1, `${key} ${date} kcal`);
        ok(plan.totals.protein >= t.protein.target - 0.5, `${key} ${date} protein ${plan.totals.protein} < ${t.protein.target}`);
        for (const x of planIngredients(plan)) {
          const it = INGREDIENT_BY_ID[x.id];
          ok(dietAllows(prof.diet, it.diet), `${key}: ${x.id} breaks the diet`);
          ok(!(prof.allergies || []).some((a) => it.allergens.includes(a)), `${key}: allergen ${x.id}`);
        }
        ok(plan.meals.every((m) => m.items.every((i) => i.scale >= 0.5 && i.scale <= 2)), `${key} scales`);
      }
    }
  } },
  { name: 'one meal a day is one realistic plate that reaches ≥ 90% kcal', fn() {
    for (const prof of [PROFILES.veg, PROFILES.vegan, PROFILES.nonveg]) {
      const p = { ...prof, mealsPerDay: 1 };
      const t = targets(p);
      const plan = planDay(p, t, { date: '2026-12-02' });
      eq(plan.meals.length, 1);
      const m = plan.meals[0];
      ok(m.items.length >= 3, 'main + sides + protein add-on');
      ok(m.items.every((i) => i.scale <= 2), 'no item above 2×');
      ok(m.nutrition.kcal >= t.kcal * 0.9, `kcal ${m.nutrition.kcal}/${t.kcal}`);
      ok(m.nutrition.protein >= t.protein.target || plan.notes.some((n) => /protein/i.test(n)), 'protein reached or explained');
      eq(m.label, 'Your one meal');
    }
  } },
  { name: 'Jain plans never use onion, garlic, potato or other roots', fn() {
    const prof = { ...PROFILES.veg, jain: true };
    const t = targets(prof);
    const history = [];
    for (const date of dates(7)) {
      const plan = planDay(prof, t, { date, history });
      history.push(plan);
      const bad = planIngredients(plan).filter((x) => !INGREDIENT_BY_ID[x.id].jain || ['onion', 'garlic', 'potato', 'ginger', 'carrot'].includes(x.id));
      eq(bad.map((x) => x.id), [], date);
    }
  } },
  { name: 'planDay honours dislikes and quick cooking', fn() {
    const prof = { ...PROFILES.veg, dislikes: ['paneer'], cookingTime: 'quick' };
    const t = targets(prof);
    for (const date of dates(5)) {
      const plan = planDay(prof, t, { date });
      ok(!planIngredients(plan).some((x) => x.id === 'paneer'), 'no paneer');
      ok(plan.meals.every((m) => RECIPE_BY_ID[m.recipeId].minutes <= 20), 'quick mains');
    }
  } },
  { name: 'variety: no main dish repeats within 3 days of history', fn() {
    const t = targets(PROFILES.veg);
    const history = [];
    for (const date of dates(14)) {
      const plan = planDay(PROFILES.veg, t, { date, history });
      const recent = new Set(history.slice(-3).flatMap((p) => p.meals.map((m) => m.recipeId)));
      eq(plan.meals.filter((m) => recent.has(m.recipeId)).map((m) => m.recipeId), [], date);
      eq(new Set(plan.meals.map((m) => m.recipeId)).size, plan.meals.length, 'no duplicate mains in a day');
      history.push(plan);
    }
  } },
  { name: 'no dish family repeats in a day and protein sources vary across meals', fn() {
    ok(sameDish(RECIPE_BY_ID.chicken_curry_rice, RECIPE_BY_ID.chicken_roti), 'chicken curry + rice ≈ chicken curry + roti');
    ok(sameDish(RECIPE_BY_ID.dal_rice, RECIPE_BY_ID.jain_dal_roti) && sameDish(RECIPE_BY_ID.idli_sambar, RECIPE_BY_ID.sambar_rice), 'dal / sambar families');
    ok(!sameDish(RECIPE_BY_ID.egg_curry_rice, RECIPE_BY_ID.chicken_curry_rice), 'different protein, different dish');
    eq(RECIPE_BY_ID.chicken_curry_rice.protein, 'chicken_breast');
    for (const prof of [DEMO, ...Object.values(PROFILES)]) {
      const t = targets(prof);
      const history = [];
      let varied = 0;
      for (const date of dates(14)) {
        const plan = planDay(prof, t, { date, history });
        history.push(plan);
        const mains = plan.meals.map((m) => RECIPE_BY_ID[m.recipeId]);
        mains.forEach((a, i) => mains.slice(i + 1).forEach((b) => ok(!sameDish(a, b), `${prof.diet} ${date}: ${a.id} + ${b.id}`)));
        if (new Set(mains.map((r) => r.protein)).size === mains.length) varied++;
        within(plan.totals.kcal / t.kcal, 0.9, 1.1, `${prof.diet} ${date} kcal`);
        ok(plan.totals.protein >= t.protein.target - 0.5, `${prof.diet} ${date} protein`);
      }
      ok(varied >= 12, `${prof.diet}: a different protein at each meal on ${varied}/14 days`);
    }
  } },
  { name: 'one-meal plate: one main, one different protein side, salad and at most one carb side', fn() {
    for (const prof of [DEMO, PROFILES.veg, PROFILES.vegan, PROFILES.nonveg]) {
      const p = { ...prof, mealsPerDay: 1 };
      for (const date of dates(3)) {
        const m = planDay(p, targets(p), { date }).meals[0];
        const main = RECIPE_BY_ID[m.items[0].recipeId];
        const addons = m.items.filter((i) => i.role === 'addon').map((i) => RECIPE_BY_ID[i.recipeId]);
        ok(addons.length <= 1, `${prof.diet} ${date}: one protein add-on`);
        ok(addons.every((a) => a.protein !== main.protein && !sameDish(a, main)), `${prof.diet} ${date}: add-on differs from the main`);
        ok(m.items.filter((i) => CARB_SIDES.includes(i.recipeId)).length <= 1, `${prof.diet} ${date}: one carb side`);
        ok(m.items.some((i) => i.recipeId === 'green_salad'), `${prof.diet} ${date}: salad`);
        const proteinSides = m.items.filter((i) => i.role === 'side' && RECIPE_BY_ID[i.recipeId].tags.includes('high-protein'));
        eq(proteinSides.map((i) => i.recipeId), [], `${prof.diet} ${date}: no stacked protein sides`);
      }
    }
  } },
  { name: 'locked slots are kept and plans are deterministic', fn() {
    const t = targets(PROFILES.veg);
    const plan = planDay(PROFILES.veg, t, { date: '2026-12-05', locked: { lunch: 'rajma_chawal', dinner: { recipeId: 'dal_rice', scale: 1.5 } } });
    eq([plan.meals[1].recipeId, plan.meals[1].locked], ['rajma_chawal', true]);
    eq([plan.meals[2].recipeId, plan.meals[2].scale], ['dal_rice', 1.5]);
    eq(plan.meals[0].locked, false);
    const again = () => JSON.stringify(planDay(PROFILES.veg, t, { date: '2026-12-05' }));
    eq(again(), again(), 'same inputs → same plan');
    const a = dates(4).map((d) => planDay(PROFILES.veg, t, { date: d }).meals.map((m) => m.recipeId).join());
    ok(new Set(a).size > 1, 'different dates vary');
  } },
  { name: 'swapMeal swaps one meal, keeps the others and their locked flags', fn() {
    const t = targets(PROFILES.veg);
    const plan = planDay(PROFILES.veg, t, { date: '2026-12-06', locked: { dinner: 'dal_rice' } });
    const s = swapMeal(plan, 'lunch', PROFILES.veg, t);
    ok(s.meals[1].recipeId !== plan.meals[1].recipeId, 'lunch changed');
    const others = [plan.meals[0], plan.meals[2]].map((m) => RECIPE_BY_ID[m.recipeId]);
    const next = plan.meals[1].alternatives.find((id) => !others.some((o) => sameDish(o, RECIPE_BY_ID[id])));
    if (next) eq(s.meals[1].recipeId, next, 'takes the next alternative that is not a repeat');
    ok(!others.some((o) => sameDish(o, RECIPE_BY_ID[s.meals[1].recipeId])), 'swap never repeats a dish family of the day');
    eq([s.meals[0].recipeId, s.meals[2].recipeId], [plan.meals[0].recipeId, 'dal_rice'], 'others unchanged');
    eq([s.meals[0].locked, s.meals[2].locked], [false, true], 'locked flags preserved');
    const again = swapMeal(s, 1, PROFILES.veg, t, { exclude: [plan.meals[1].recipeId] });
    ok(![plan.meals[1].recipeId, s.meals[1].recipeId].includes(again.meals[1].recipeId), 'exclude + index slot');
    within(s.totals.kcal / t.kcal, 0.85, 1.15, 'swap keeps the day near target');
  } },
  { name: 'swapMeal keeps custom meals (no recipeId) and can replace one', fn() {
    const t = targets(PROFILES.veg);
    const plan = planDay(PROFILES.veg, t, { date: '2026-12-07' });
    const custom = {
      slot: 'snack', label: 'Chef idea', time: '17:00', name: 'Sprout bhel', nutrition: { kcal: 300, protein: 20, carbs: 30, fat: 10, fiber: 3 },
      items: [{ name: 'Sprout bhel' }], ingredients: [],
    };
    const withCustom = { ...plan, meals: [...plan.meals, custom] };
    const s = swapMeal(withCustom, 'lunch', PROFILES.veg, t);
    eq(s.meals.length, 4);
    eq(s.meals[3].name, 'Sprout bhel', 'custom meal kept as is');
    ok(s.meals[1].recipeId !== plan.meals[1].recipeId, 'lunch swapped');
    const r = swapMeal(withCustom, 3, PROFILES.veg, t);
    ok(RECIPE_BY_ID[r.meals[3].recipeId], 'custom slot replaced by a recipe');
    const lunch = { ...custom, slot: 'lunch', nutrition: { ...custom.nutrition, kcal: 900 } };
    const kept = planDay(PROFILES.veg, t, { date: '2026-12-07', locked: { lunch } });
    eq([kept.meals[1].name, kept.meals[1].locked, kept.meals.length], ['Sprout bhel', true, 3], 'locked custom meal kept by planDay');
    within(kept.totals.kcal / t.kcal, 0.9, 1.1, 'other meals adjust around it');
  } },
  { name: 'shoppingList aggregates, skips staples and what you have, labels units', fn() {
    const t = targets(PROFILES.veg);
    const plans = dates(2).map((d) => planDay(PROFILES.veg, t, { date: d }));
    const list = shoppingList(plans, { have: ['onion', 'tomatoes'] });
    ok(list.length > 3 && list.every((x) => x.id && x.name && x.g > 0 && x.label), 'shape');
    ok(!list.some((x) => INGREDIENT_BY_ID[x.id].staple), 'no staples');
    ok(!list.some((x) => ['onion', 'tomato'].includes(x.id)), 'skips have (fuzzy names)');
    const fake = { meals: [
      { ingredients: [{ id: 'whey', g: 30 }, { id: 'egg', g: 50 }, { id: 'paneer', g: 100 }, { id: 'salt', g: 2 }] },
      { ingredients: [{ id: 'paneer', g: 50 }] },
    ] };
    const f = Object.fromEntries(shoppingList(fake).map((x) => [x.id, x]));
    eq([f.whey.label, f.egg.label, f.paneer.g, f.salt], ['1 scoop', '1 egg', 150, undefined]);
  } },
  { name: 'parseIngredientList handles plurals, Hindi names and typos', fn() {
    eq(parseIngredientList('eggs, bread, pyaz, dahi, tamatr'), ['egg', 'bread_brown', 'onion', 'curd', 'tomato']);
    const d = parseIngredientListDetailed('2 kg aloo and paneer cubes; soya chunk, xyzzy');
    eq(d.ids, ['potato', 'paneer', 'soya_chunks']);
    eq(d.unknown, ['xyzzy']);
    eq(parseIngredientList(''), []);
  } },
  { name: 'SUBSTITUTES cover protein, grain, dairy, greens and pulse swaps', fn() {
    eq(SUBSTITUTES.paneer.slice(0, 3), ['tofu', 'soya_chunks', 'chana']);
    ok(['millet', 'quinoa', 'dalia'].every((x) => SUBSTITUTES.rice.includes(x)), 'rice');
    ok(['greek_yogurt', 'buttermilk'].every((x) => SUBSTITUTES.curd.includes(x)), 'curd');
    ok(SUBSTITUTES.spinach.includes('methi'), 'greens');
    ok(['moong_dal', 'masoor_dal'].every((x) => SUBSTITUTES.toor_dal.includes(x)), 'dal');
    ok(['fish', 'egg'].every((x) => SUBSTITUTES.chicken_breast.includes(x)), 'non-veg');
    ok(Object.entries(SUBSTITUTES).every(([k, v]) => INGREDIENT_BY_ID[k] && v.every((x) => INGREDIENT_BY_ID[x])), 'all ids exist');
  } },
  { name: 'suggestFromPantry never needs missing items and reports swaps', fn() {
    const prof = { ...PROFILES.veg, diet: 'egg' };
    const t = targets(prof);
    const list = suggestFromPantry({ have: ['tofu', 'eggs', 'atta', 'onion', 'tomato'], missing: ['paneer'], slot: 'dinner', profile: prof, tgts: t });
    within(list.length, 1, 6, 'count');
    for (const s of list) {
      ok(!s.ingredients.some((x) => x.id === 'paneer'), s.recipeId + ' uses paneer');
      ok(s.coverage >= 0 && s.coverage <= 1 && s.scale >= 0.5 && s.scale <= 2 && s.nutrition.kcal > 0, s.recipeId + ' shape');
      ok(Array.isArray(s.uses) && Array.isArray(s.swaps) && Array.isArray(s.stillNeed), s.recipeId + ' lists');
      const r = RECIPE_BY_ID[s.recipeId];
      ok(r.meals.includes('dinner') || (r.protein === 'egg' && r.meals.includes('breakfast')), s.recipeId + ' slot');
      ok(s.mainProtein !== 'paneer', s.recipeId + ': a paneer dish while paneer is missing');
    }
    const noPaneer = suggestFromPantry({ have: ['tofu', 'atta', 'onion', 'tomato'], slot: 'dinner', profile: prof, tgts: t, limit: 20 });
    const swapped = noPaneer.filter((s) => s.swaps.some((w) => w.from === 'Paneer' && w.to === 'Tofu (firm)'));
    ok(swapped.length > 0, 'paneer → tofu swap offered when paneer simply is not at home');
    const renamed = swapped.filter((s) => s.mainStatus === 'swapped');
    ok(renamed.every((s) => / \(instead of paneer\)$/.test(s.displayName)), 'renamed: ' + renamed.map((s) => s.displayName));
  } },
  { name: 'suggestFromPantry builds on proteins you have (eggs) instead of swapping a dish\'s main protein', fn() {
    const t = targets(DEMO);
    const ask = (slot, limit) => suggestFromPantry({ have: 'eggs, bread, pyaz, dahi', missing: ['chicken_breast'], slot, profile: DEMO, tgts: t, limit });
    const list = ask('lunch');
    eq(list.length, 6);
    ok(list.slice(0, 3).every((s) => s.mainProtein === 'egg' && s.mainStatus === 'have'), 'top ideas: ' + list.map((s) => s.displayName));
    ok(list.every((s) => s.mainProtein !== 'chicken_breast' && !s.ingredients.some((x) => x.id === 'chicken_breast')), 'no chicken dishes');
    ok(list.some((s) => !RECIPE_BY_ID[s.recipeId].meals.includes('lunch')), 'egg breakfast dishes are fine at lunch');
    const first = list.findIndex((s) => s.mainStatus === 'need' || s.mainStatus === 'swapped');
    ok(first === -1 || list.slice(first).every((s) => s.mainStatus !== 'have' || s.coverage < 0.4), 'dishes on proteins you have come first');
    const wide = ask('dinner', 30);
    ok(wide.some((s) => s.mainStatus === 'swapped'), 'some swaps still shown lower down');
    const swaps = wide.filter((s) => s.mainStatus === 'swapped');
    ok(swaps.every((s) => / \(instead of [a-z]+\)$/.test(s.displayName) && s.title === s.displayName), 'swaps renamed');
    ok(wide.filter((s) => s.mainStatus !== 'swapped').every((s) => s.displayName === s.name), 'other names unchanged');
    ok(wide.findIndex((s) => s.mainStatus === 'swapped') > wide.findIndex((s) => s.mainStatus === 'have'), 'swaps rank after have-dishes');
    eq(swappedName('Chicken curry with rice', 'chicken_breast', 'egg'), 'Egg curry with rice (instead of chicken)');
    const onlyEggs = suggestFromPantry({ have: ['egg'], missing: ['chicken_breast'], slot: 'lunch', profile: DEMO, tgts: t, limit: 30 });
    const chickenDishes = onlyEggs.filter((s) => s.mainProtein === 'chicken_breast');
    ok(!chickenDishes.length || onlyEggs.length - chickenDishes.length < 3, 'missing-protein dishes only when fewer than 3 others fit');
  } },
  { name: 'suggestFromPantry honours diet and allergies', fn() {
    const prof = { ...PROFILES.veg, diet: 'vegan', allergies: ['peanut'] };
    const list = suggestFromPantry({ have: ['paneer', 'rice', 'tofu', 'peanuts'], slot: 'lunch', profile: prof, tgts: targets(prof) });
    ok(list.length > 0, 'has ideas');
    const safe = (x) => INGREDIENT_BY_ID[x.id].diet === 'vegan' && !INGREDIENT_BY_ID[x.id].allergens.includes('peanut');
    for (const s of list) ok(s.ingredients.every(safe), s.recipeId);
  } },
  { name: 'portion text scales serving descriptions', fn() {
    eq(portionText(RECIPE_BY_ID.idli_sambar, 1.5), '1½ servings: 3 idlis + 1½ katori sambar');
    eq(portionText(RECIPE_BY_ID.dal_rice, 1), '1 serving: 1 katori dal + 1 katori rice');
    eq(scaleServing('1 scoop whey + 1 glass milk', 2), '2 scoops whey + 2 glasses milk');
    eq(scaleServing('2 rotis + 1 katori dal', 0.5), '1 roti + ½ katori dal');
    eq(scaleServing('8 tikka pieces (150 g paneer)', 1.25), '10 tikka pieces (190 g paneer)');
    eq(scaleServing('1½ katori curd rice', 2), '3 katori curd rice');
    eq(scaleServing('1 cup yogurt + ½ banana + 8 almonds', 2), '2 cups yogurt + 1 banana + 16 almonds');
  } },
  { name: 'milk + gluten allergies: plans stay safe and still reach targets', fn() {
    const prof = { ...PROFILES.veg, allergies: ['milk', 'gluten'] };
    const t = targets(prof);
    for (const date of dates(5)) {
      const plan = planDay(prof, t, { date });
      eq(planIngredients(plan).filter((x) => INGREDIENT_BY_ID[x.id].allergens.some((a) => a === 'milk' || a === 'gluten')).map((x) => x.id), [], date);
      eq(plan.meals.length, 3);
      within(plan.totals.kcal / t.kcal, 0.9, 1.1, date + ' kcal');
    }
  } },

  // ---------------------------------------------------------------- veg / non-veg: days without non-veg
  { name: 'weekdayOf reads the weekday from the date itself (0 = Sunday … 6 = Saturday)', fn() {
    eq([TUE, WED, '2026-12-05', '2026-12-06', '2026-11-30'].map(weekdayOf), [2, 3, 6, 0, 1], 'Tue, Wed, Sat, Sun, Mon');
    eq(['2026-12-31', '2027-01-01', '2028-02-29'].map(weekdayOf), [4, 5, 2], 'year end, new year, leap day');
    eq(weekdayOf('2026-12-01T23:30:00+05:30'), 2, 'only the date part counts, not the clock');
    eq([weekdayOf(''), weekdayOf(null), weekdayOf('next tuesday')], [null, null, null], 'no date → null');
    eq(nonvegDaysOf({ nonvegDays: [6, '2', 2, 9, -1, 2.5, null] }), [2, 6], 'cleaned: unique 0–6, ascending');
    eq(nonvegDaysOf({}), []);
  } },
  { name: 'dietOn / profileOn: a non-vegetarian’s chosen days are vegetarian (eggs only if allowed); other diets are unaffected', fn() {
    const p = { diet: 'nonveg', nonvegDays: [2, 4] };
    eq([dietOn(p, TUE), dietOn(p, WED), dietOn(p, '2026-12-03'), dietOn(p, '2026-12-06')], ['veg', 'nonveg', 'veg', 'nonveg']);
    eq(dietOn({ ...p, eggsOnVegDays: true }, TUE), 'egg', 'eggs are fine on those days');
    eq(dietOn({ diet: 'nonveg', nonvegDays: [0] }, '2026-12-06'), 'veg', 'Sunday is 0');
    eq([dietOn(p), dietOn(p, null), dietOn(p, 'soon')], ['nonveg', 'nonveg', 'nonveg'], 'no date → the profile’s diet');
    for (const diet of ['veg', 'egg', 'vegan']) eq(dietOn({ diet, nonvegDays: [2], eggsOnVegDays: true }, TUE), diet, `${diet} is unaffected`);
    eq(dietOn({ diet: 'nonveg' }, TUE), 'nonveg', 'no days chosen');
    eq([isVegDay(p, TUE), isVegDay(p, WED), isVegDay({ diet: 'veg', nonvegDays: [2] }, TUE), isVegDay(null, TUE)], [true, false, false, false]);
    const day = profileOn({ ...p, name: 'Aarav', allergies: ['peanut'] }, TUE);
    eq([day.diet, day.name, day.allergies, day.nonvegDays], ['veg', 'Aarav', ['peanut'], [2, 4]], 'the rest of the profile is kept');
    eq(p.diet, 'nonveg', 'the saved profile is not changed');
    eq(profileOn(p, WED).diet, 'nonveg');
    eq(profileOn(null, TUE).diet, undefined, 'no profile → no diet');
  } },
  { name: 'dietSummary says how you eat in plain words (older Jain profiles read as they behaved)', fn() {
    const cases = [
      [{ diet: 'veg' }, 'Vegetarian'], [{ diet: 'egg' }, 'Vegetarian + eggs'], [{ diet: 'vegan' }, 'Vegan'], [{ diet: 'veg', jain: true }, 'Vegetarian · Jain'],
      [{ diet: 'vegan', jain: true }, 'Vegan · Jain'], [{ diet: 'nonveg' }, 'Non-vegetarian'], [{ diet: 'nonveg', nonvegDays: [6, 2] }, 'Non-vegetarian · veg on Tue & Sat'],
      [{ diet: 'nonveg', nonvegDays: [0, 2, 4], eggsOnVegDays: true }, 'Non-vegetarian · veg on Tue, Thu & Sun (eggs OK)'],
      [{ diet: 'nonveg', nonvegDays: [0, 1, 2, 3, 4, 5, 6] }, 'Non-vegetarian · veg every day'],
      [{ diet: 'egg', jain: true }, 'Vegetarian · Jain'], [{ diet: 'nonveg', jain: true }, 'Vegetarian · Jain'], [{}, ''], [null, ''],
    ];
    for (const [p, want] of cases) eq(dietSummary(p), want, JSON.stringify(p));
  } },
  { name: 'planDay on a no-non-veg day: vegetarian, no eggs unless allowed, a note and vegDay; other days are unchanged', fn() {
    const t = targets(VEG_DAYS);
    const history = [];
    for (const date of dates(14)) {
      const plan = planDay(VEG_DAYS, t, { date, history });
      history.push(plan);
      const veg = [2, 4].includes(weekdayOf(date));
      eq([plan.vegDay, plan.weekday, plan.diet], [veg, ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekdayOf(date)],
        veg ? 'veg' : 'nonveg'], date);
      within(plan.totals.kcal / t.kcal, 0.9, 1.1, `${date} kcal`);
      ok(plan.totals.protein >= t.protein.target - 0.5, `${date} protein ${plan.totals.protein} < ${t.protein.target}`);
      if (!veg) { ok(!plan.notes.some((n) => /no-non-veg/.test(n)), `${date}: no veg-day note`); continue; }
      eq(breaks(plan, 'veg'), [], `${date}: no meat, fish or eggs`);
      eq(plan.notes[0], `${plan.weekday} is a no-non-veg day for you — the plan is vegetarian.`, `${date} note`);
    }
    const normal = planDay(PROFILES.nonveg, t, { date: WED });
    eq(JSON.stringify(planDay(VEG_DAYS, t, { date: WED }).meals), JSON.stringify(normal.meals), 'a normal day plans exactly as before');
    ok(dates(14).some((d) => breaks(planDay(VEG_DAYS, t, { date: d }), 'veg').length), 'non-veg days still get non-veg dishes');
    const eggs = { ...VEG_DAYS, eggsOnVegDays: true };
    for (const date of [TUE, '2026-12-03', '2026-12-08', '2026-12-10']) {
      const plan = planDay(eggs, targets(eggs), { date });
      eq([breaks(plan, 'egg'), plan.diet], [[], 'egg'], `${date}: eggs fine, still no meat or fish`);
      ok(/\(eggs are fine\)/.test(plan.notes[0]), `${date} egg note`);
    }
    const veg = { ...PROFILES.veg, nonvegDays: [2] };
    eq([planDay(veg, targets(veg), { date: TUE }).vegDay, planDay(veg, targets(veg), { date: TUE }).notes.some((n) => /no-non-veg/.test(n))], [false, false],
      'vegetarian profiles are unaffected');
  } },
  { name: 'planDay drops a locked dish that breaks the day’s diet; swapMeal keeps a no-non-veg day vegetarian', fn() {
    const t = targets(VEG_DAYS);
    const lockedChicken = planDay(VEG_DAYS, t, { date: TUE, locked: { lunch: 'chicken_curry_rice', dinner: 'dal_rice' } });
    ok(lockedChicken.meals[1].recipeId !== 'chicken_curry_rice' && !lockedChicken.meals[1].locked, 'no chicken curry kept on Tuesday');
    eq([lockedChicken.meals[2].recipeId, lockedChicken.meals[2].locked], ['dal_rice', true], 'a vegetarian lock stays');
    eq(planDay(VEG_DAYS, t, { date: WED, locked: { lunch: 'chicken_curry_rice' } }).meals[1].recipeId, 'chicken_curry_rice', 'fine on Wednesday');
    let plan = planDay(VEG_DAYS, t, { date: TUE });
    for (const slot of ['breakfast', 'lunch', 'dinner']) {
      const tried = [];
      for (let i = 0; i < 5; i++) {
        const before = plan.meals.find((m) => m.slot === slot).recipeId;
        tried.push(before);
        const next = swapMeal(plan, slot, VEG_DAYS, t, { exclude: tried });
        const now = next.meals.find((m) => m.slot === slot);
        ok(now.recipeId !== before, `${slot} swap ${i + 1} changed`);
        eq(breaks(next, 'veg'), [], `${slot} swap ${i + 1}: ${now.summary}`);
        eq([next.vegDay, next.date], [true, TUE], `${slot} swap ${i + 1}: still a veg day`);
        ok(/no-non-veg/.test(next.notes[0]), 'note kept');
        plan = next;
      }
    }
  } },
  { name: 'planKey follows the day’s diet: new no-non-veg days or eggs remake only those days; old keys are unchanged', fn() {
    const base = { ...DEMO };
    const old = JSON.stringify([3, { from: '08:00', to: '21:00' }, 'nonveg', false, [], ['karela']]);
    eq([planKey(base), planKey(base, TUE)], [old, old], 'profiles without no-non-veg days keep their old keys (saved plans survive)');
    const tue = { ...base, nonvegDays: [2] };
    ok(planKey(tue, TUE) !== planKey(base, TUE), 'choosing Tuesday remakes Tuesday plans');
    eq(planKey(tue, WED), planKey(base, WED), '…and keeps Wednesday’s saved plan');
    ok(planKey({ ...tue, eggsOnVegDays: true }, TUE) !== planKey(tue, TUE), 'eggs on those days remake them too');
    eq(planKey({ ...tue, eggsOnVegDays: true }, WED), planKey(base, WED));
    ok(planKey(tue) !== planKey(base) && planKey({ ...tue, eggsOnVegDays: true }) !== planKey(tue), 'without a date the days and eggs are in the key');
    eq(planKey({ ...PROFILES.veg, nonvegDays: [2] }, TUE), planKey(PROFILES.veg, TUE), 'vegetarians are unaffected');
    ok(planKey({ ...base, diet: 'egg' }, WED) !== planKey(base, WED), 'diet changes still remake plans');
  } },
  { name: 'pantry ideas and protein-gap foods follow the day’s diet (and Jain)', fn() {
    const t = targets(VEG_DAYS);
    const have = ['chicken_breast', 'egg', 'onion', 'tomato', 'rice', 'atta', 'curd'];
    const tue = suggestFromPantry({ have, slot: 'dinner', profile: VEG_DAYS, tgts: t, date: TUE, limit: 20 });
    ok(tue.length >= 3, `Tuesday ideas: ${tue.length}`);
    eq(tue.flatMap((s) => s.ingredients).filter((x) => !dietAllows('veg', INGREDIENT_BY_ID[x.id].diet)).map((x) => x.id), [], 'Tuesday: no chicken or eggs');
    const wed = suggestFromPantry({ have, slot: 'dinner', profile: VEG_DAYS, tgts: t, date: WED, limit: 20 });
    ok(wed.some((s) => s.ingredients.some((x) => x.id === 'chicken_breast')), 'Wednesday: the chicken you have is used');
    const eggDay = suggestFromPantry({ have, slot: 'dinner', profile: { ...VEG_DAYS, eggsOnVegDays: true }, tgts: t, date: TUE, limit: 20 });
    const eggIds = eggDay.flatMap((s) => s.ingredients.map((x) => x.id));
    ok(eggIds.includes('egg') && !eggIds.some((id) => INGREDIENT_BY_ID[id].diet === 'nonveg'), 'eggs on veg days: eggs yes, chicken no');
    eq(suggestFromPantry({ have, slot: 'dinner', profile: VEG_DAYS, tgts: t, limit: 20 }).length > 0, true, 'no date → the profile’s own diet');
    const gap = proteinGapFoods(40, { diet: dietOn(VEG_DAYS, TUE) });
    ok(gap.length >= 2 && gap.every((c) => c.items.every((x) => dietAllows('veg', INGREDIENT_BY_ID[x.id].diet))), 'gap foods: vegetarian on Tuesday');
    ok(proteinGapFoods(40, { diet: dietOn(VEG_DAYS, WED) }).some((c) => c.items.some((x) => ['chicken_breast', 'fish', 'egg', 'egg_white'].includes(x.id))),
      'gap foods: non-veg allowed on Wednesday');
    const jain = proteinGapFoods(40, { diet: 'veg', jain: true });
    ok(jain.length >= 2 && jain.every((c) => c.items.every((x) => INGREDIENT_BY_ID[x.id].jain && x.id !== 'moong_whole')), 'Jain: no sprouts or roots');
  } },
  { name: 'eatingPatternInfo: only medicines needing food trigger the with-food caution (not empty-stomach meds)', fn() {
    const p = { ...PROFILES.veg, mealsPerDay: 1 };
    const emptyOnly = eatingPatternInfo(p, { meds: [{ name: 'Thyroxine', with_food: 'empty', active: true }] });
    ok(!emptyOnly.cautions.some((c) => /medicines are taken with food/i.test(c)), 'empty-stomach med does not warn');
    const inactive = eatingPatternInfo(p, { meds: [{ name: 'Metformin', with_food: 'with', active: false }] });
    ok(!inactive.cautions.some((c) => /medicines are taken with food/i.test(c)), 'paused med does not warn');
    const withFood = eatingPatternInfo(p, { meds: [{ name: 'Metformin', with_food: 'with', active: true }] });
    ok(withFood.cautions.some((c) => /medicines are taken with food/i.test(c)), 'with-food med warns');
    const afterFood = eatingPatternInfo(p, { meds: [{ name: 'Vitamin D', with_food: 'after', active: true }] });
    ok(afterFood.cautions.some((c) => /medicines are taken with food/i.test(c)), 'after-food med warns');
  } },
];

export default { name: 'health-nutrition', tests };
