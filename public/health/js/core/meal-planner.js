// Artha Health — daily meal planner: exactly mealsPerDay meals (1–6) inside the eating window, portions scaled to the calorie
// target, protein topped up with practical add-ons, sides for big single meals, variety from history, swaps and shopping list.
// Pure and deterministic: the "random" variety comes from a hash of the date + profile. A plan follows the diet of its own
// date (dietOn), so a non-vegetarian's no-non-veg days (e.g. Tuesdays) get vegetarian plans.
import {
  RECIPES, RECIPE_BY_ID, INGREDIENT_BY_ID, recipeNutrition, recipeAllowed, blockSet, portionText, roundScale, matchIngredient, sameDish,
  dietAllows, dietOn, profileOn, isVegDay, weekdayOf, nonvegDaysOf, WEEKDAYS,
} from './foods.js';
import { mealSlots, SUBSTITUTES, parseIngredientList, parseIngredientListDetailed, suggestFromPantry } from './pantry.js';
import { eatingPatternInfo, amountLabel } from './nutrition.js';

export { SUBSTITUTES, parseIngredientList, parseIngredientListDetailed, suggestFromPantry, mealSlots, eatingPatternInfo, amountLabel };
export { dietOn, profileOn, isVegDay };

const KEYS = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'grams'];
const r1 = (n) => Math.round(n * 10) / 10;
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
const dayNum = (d) => Math.floor(Date.parse(String(d).slice(0, 10) + 'T00:00:00Z') / 86400000);
const toIds = (list) => [...new Set((Array.isArray(list) ? list : []).map((x) => (INGREDIENT_BY_ID[x] ? x : matchIngredient(x))).filter(Boolean))];
const proteinTarget = (t) => Number(t && (t.protein && typeof t.protein === 'object' ? t.protein.target : t.protein)) || 90;
const maxItems = (n) => (n === 1 ? 7 : n === 2 ? 4 : 3);
const maxAddons = () => 1; // one protein add-on per meal (a one-meal plate = main + one different protein side + salad + one carb)

/** Main recipe ids eaten in the 3 days before `date` (history = plans, { date, recipeId } rows or bare ids). */
function recentMains(history, date) {
  const ids = new Set();
  const today = date ? dayNum(date) : null;
  for (const h of history || []) {
    if (!h) continue;
    if (typeof h === 'string') { ids.add(h); continue; }
    if (h.date && today !== null) { const gap = today - dayNum(h.date); if (!(gap >= 1 && gap <= 3)) continue; }
    if (h.recipeId) ids.add(h.recipeId);
    for (const m of h.meals || []) if (m && m.recipeId) ids.add(m.recipeId);
  }
  return ids;
}

/** What a saved plan for `date` depends on: if any of it changes, the plan is made again (allergies always win). The diet part is
 * that day's diet, so making Tuesday a no-non-veg day remakes Tuesday plans and leaves the other days' plans alone. Without a
 * date the no-non-veg days themselves are part of the key. Profiles without them keep the keys they always had. */
export function planKey(profile = {}, date = null) {
  const p = profile || {};
  const parts = [Number(p.mealsPerDay) || 3, p.eatingWindow || null, (date ? dietOn(p, date) : p.diet) || null, !!p.jain,
    [...(p.allergies || [])].sort(), [...(p.dislikes || [])].sort()];
  const days = nonvegDaysOf(p);
  if (!date && p.diet === 'nonveg' && days.length) parts.push(days, !!p.eggsOnVegDays);
  return JSON.stringify(parts);
}

function context(profile, tgts, { date, history = [], pantry = null } = {}) {
  const p = profileOn(profile, date); // the day's diet: vegetarian on a non-vegetarian's no-non-veg days
  const vegDay = isVegDay(profile, date) ? { weekday: WEEKDAYS[weekdayOf(date)], eggs: p.diet === 'egg' } : null;
  const block = blockSet(p.allergies, p.dislikes);
  const allowed = RECIPES.filter((r) => recipeAllowed(r, p, block));
  const cuisine = Array.isArray(p.cuisine) ? p.cuisine : p.cuisine ? [p.cuisine] : [];
  const K = Number(tgts && tgts.kcal) || 2000;
  const P = proteinTarget(tgts);
  const have = new Set(toIds(Array.isArray(pantry) ? pantry : pantry && pantry.have));
  const seed = [date || '', p.diet, p.jain ? 'j' : '', p.sex, p.age, p.goal, cuisine.join(','), p.name].join('|');
  const n = mealSlots(p).length;
  return {
    p, K, P, need: (P * 4) / K, allowed, cuisine, quick: p.cookingTime === 'quick', recent: recentMains(history, date), have, seed,
    addonMax: n <= 2 ? 2 : 1.5, vegDay,
  };
}

const base = (r) => recipeNutrition(r, 1);
const dens = (r) => { const b = base(r); return (b.protein * 4) / Math.max(1, b.kcal); };
const isSide = (r) => r.tags.includes('side');
const isSupp = (r) => r.ingredients.some((x) => INGREDIENT_BY_ID[x.id] && INGREDIENT_BY_ID[x.id].group === 'supplement');
const isCarbSide = (r) => {
  if (!isSide(r)) return false;
  let top = null;
  for (const x of r.ingredients) {
    const it = INGREDIENT_BY_ID[x.id];
    if (it && (!top || it.per100.kcal * x.g > top.k)) top = { k: it.per100.kcal * x.g, group: it.group };
  }
  return !!top && top.group === 'grain';
};
const sameProtein = (a, b) => !!a.protein && a.protein === b.protein;

function mainScore(ctx, r, info, idx, needNow, dayMains = []) {
  const b = base(r);
  let s = hash(ctx.seed + '|' + idx + '|' + r.id) * 2.5;
  const ratio = dens(r) / Math.max(0.06, needNow);
  s += Math.min(1.1, ratio) * (needNow > 0.2 ? 5 : 3.5) - Math.max(0, ratio - 1.3) * 3;
  s += ctx.cuisine.length ? (ctx.cuisine.includes(r.region) ? 1.2 : r.region === 'any' ? 0.7 : 0) : 0.6;
  if (ctx.quick && r.minutes > 20) s -= 3;
  const raw = (ctx.K * info.share) / Math.max(1, b.kcal);
  if (raw > 2) s -= Math.min(3, (raw - 2) * 1.5);
  if (raw < 0.5) s -= Math.min(3, (0.5 - raw) * 6);
  if (ctx.recent.has(r.id)) s -= 6;
  if (dayMains.some((m) => sameDish(m, r))) s -= 8; // never the same dish family twice in a day while alternatives exist
  else if (dayMains.some((m) => sameProtein(m, r))) s -= 2.5; // prefer a different protein source at each meal
  if (info.slot !== 'snack' && isSupp(r)) s -= 4;
  if (ctx.have.size) {
    const need = r.ingredients.filter((x) => INGREDIENT_BY_ID[x.id] && !INGREDIENT_BY_ID[x.id].staple && !INGREDIENT_BY_ID[x.id].minor);
    s += need.length ? (need.filter((x) => ctx.have.has(x.id)).length / need.length) * 2 : 0;
  }
  return s;
}

function candidates(ctx, info, idx, used, needNow = ctx.need, dayMains = []) {
  return ctx.allowed.filter((r) => r.meals.includes(info.slot) && (!isSide(r) || info.slot === 'snack') && !used.has(r.id))
    .map((r) => ({ r, s: mainScore(ctx, r, info, idx, needNow, dayMains) })).sort((a, b) => b.s - a.s || (a.r.id < b.r.id ? -1 : 1)).map((x) => x.r);
}

const item = (r, scale, role, fixed = false) => ({ r, scale, role, fixed, base: base(r) });
const mealN = (m, k) => m.items.reduce((s, x) => s + x.base[k] * x.scale, m.fixedN ? Number(m.fixedN[k]) || 0 : 0);
const dayN = (st, k) => st.meals.reduce((s, m) => s + mealN(m, k), 0);
const maxScale = (x, ctx) => (x.role === 'main' ? 2 : ctx.addonMax);

/** Nudges portions in ¼-serving steps (0.5–2.0×; add-ons ≤ 1.5×) toward the day's calories, protecting protein. */
function rebalance(st, ctx) {
  for (let guard = 0; guard < 80; guard++) {
    const diff = ctx.K - dayN(st, 'kcal');
    if (Math.abs(diff) <= ctx.K * 0.02) return;
    const prot = dayN(st, 'protein');
    const pw = prot < ctx.P ? 6 : prot > ctx.P * 1.1 ? -2 : 1;
    const d = diff > 0 ? 0.25 : -0.25;
    let best = null;
    for (const m of st.meals) for (const x of m.items) {
      if (x.fixed || (d > 0 && x.role === 'addon' && prot >= ctx.P)) continue; // once protein is met, extra kcal come from mains/sides
      const s2 = x.scale + d;
      if (s2 < 0.5 - 1e-9 || s2 > maxScale(x, ctx) + 1e-9) continue;
      const nd = Math.abs(diff - x.base.kcal * d);
      if (nd >= Math.abs(diff)) continue;
      const dev = Math.abs(mealN(m, 'kcal') + x.base.kcal * d - ctx.K * m.info.share) / ctx.K;
      const pd = (x.base.protein * 4) / Math.max(1, x.base.kcal);
      const pen = (nd / ctx.K) * 10 + dev * 3 + (x.role === 'main' ? 0 : 0.3) + (d < 0 ? 1 : -1) * pd * pw;
      if (!best || pen < best.pen) best = { x, s2, pen };
    }
    if (!best) return;
    best.x.scale = best.s2;
  }
}

/** Moves ¼ servings from low-protein to high-protein items while protein is short, keeping calories within ±6%. */
function proteinShift(st, ctx) {
  const all = st.meals.flatMap((m) => m.items).filter((x) => !x.fixed);
  for (let guard = 0; guard < 40 && dayN(st, 'protein') < ctx.P; guard++) {
    const kcal = dayN(st, 'kcal');
    let best = null;
    for (const up of all) for (const dn of [null, ...all]) {
      if (up === dn || up.scale + 0.25 > maxScale(up, ctx) + 1e-9 || (dn && dn.scale - 0.25 < 0.5 - 1e-9)) continue;
      const dk = 0.25 * (up.base.kcal - (dn ? dn.base.kcal : 0));
      const dp = 0.25 * (up.base.protein - (dn ? dn.base.protein : 0));
      if (dp <= 0 || Math.abs(kcal + dk - ctx.K) > ctx.K * 0.06) continue;
      const score = dp - Math.abs(kcal + dk - ctx.K) / 40;
      if (!best || score > best.score) best = { up, dn, score };
    }
    if (!best) return;
    best.up.scale += 0.25;
    if (best.dn) best.dn.scale -= 0.25;
  }
}

/** Best protein add-on for `meal`: lean, not the same dish or protein as anything on that plate, ideally new for the day. */
function addonFor(ctx, st, meal) {
  const used = new Set(st.meals.flatMap((m) => m.items.map((x) => x.r.id)));
  const supp = st.meals.some((m) => m.items.some((x) => isSupp(x.r)));
  const plate = meal.items.map((x) => x.r);
  const dayMains = st.meals.filter((m) => m !== meal && m.items.length).map((m) => m.items[0].r);
  const suppPenalty = st.meals.length <= 2 ? 0.5 : 0.12; // a one/two-meal plate gets real food before a shake
  return ctx.allowed
    .filter((r) => r.tags.includes('high-protein') && (r.meals.includes('snack') || isSide(r)) && !used.has(r.id) && !(supp && isSupp(r)) &&
      !plate.some((x) => sameDish(x, r) || sameProtein(x, r)))
    .map((r) => ({ r, s: dens(r) - (isSupp(r) ? suppPenalty : 0) - (dayMains.some((m) => sameDish(m, r) || sameProtein(m, r)) ? 0.15 : 0) +
      hash(ctx.seed + '|addon|' + r.id) * 0.08 }))
    .sort((a, b) => b.s - a.s || (a.r.id < b.r.id ? -1 : 1)).map((x) => x.r)[0] || null;
}

function proteinFix(st, ctx) {
  const n = st.meals.length;
  for (let round = 0; round < 4; round++) {
    rebalance(st, ctx);
    proteinShift(st, ctx);
    const gap = ctx.P - dayN(st, 'protein');
    if (gap <= 0) break;
    const targets = st.meals.filter((m) => !m.locked && m.items.length < maxItems(n) && m.items.filter((x) => x.role === 'addon').length < maxAddons(n))
      .map((m) => ({ m, lack: ctx.P * m.info.share - mealN(m, 'protein') + (m.info.slot === 'snack' ? 5 : 0) })).sort((a, b) => b.lack - a.lack);
    const pick = targets.map(({ m }) => ({ m, r: addonFor(ctx, st, m) })).find((x) => x.r);
    if (!pick) break;
    pick.m.items.push(item(pick.r, Math.min(ctx.addonMax, roundScale((gap * 1.1) / Math.max(1, base(pick.r).protein))), 'addon'));
  }
  rebalance(st, ctx);
  proteinShift(st, ctx);
}

function sideFix(st, ctx) {
  const cap = maxItems(st.meals.length);
  for (let round = 0; round < 4; round++) {
    rebalance(st, ctx);
    if (dayN(st, 'kcal') >= ctx.K * 0.95) break;
    const used = new Set(st.meals.flatMap((m) => m.items.map((x) => x.r.id)));
    const proteinOk = dayN(st, 'protein') >= ctx.P;
    const m = st.meals.filter((x) => !x.locked && x.items.length < cap).map((x) => ({ x, lack: ctx.K * x.info.share - mealN(x, 'kcal') }))
      .sort((a, b) => b.lack - a.lack)[0];
    if (!m) break;
    const want = Math.min(m.lack, ctx.K - dayN(st, 'kcal'));
    const hasCarb = m.x.items.some((x) => isCarbSide(x.r));
    const hasAddon = m.x.items.some((x) => x.role === 'addon');
    const side = ctx.allowed.filter((r) => isSide(r) && !used.has(r.id) && !((proteinOk || hasAddon) && r.tags.includes('high-protein')) &&
      !(hasCarb && isCarbSide(r)) && !m.x.items.some((x) => sameDish(x.r, r) || (r.tags.includes('high-protein') && sameProtein(x.r, r))))
      .sort((a, b) => Math.abs(base(a).kcal * 1.5 - want) - Math.abs(base(b).kcal * 1.5 - want) || (a.id < b.id ? -1 : 1))[0];
    if (!side) break;
    m.x.items.push(item(side, 1, 'side'));
  }
  rebalance(st, ctx);
  proteinShift(st, ctx);
}

function scaledIngredients(r, scale) {
  return r.ingredients.filter((x) => INGREDIENT_BY_ID[x.id])
    .map((x) => ({ id: x.id, name: INGREDIENT_BY_ID[x.id].name, g: Math.round(x.g * scale * 10) / 10 }));
}
function sumNut(list) {
  const o = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, grams: 0 };
  for (const n of list) for (const k of KEYS) o[k] += Number(n[k]) || 0;
  return { kcal: Math.round(o.kcal), protein: r1(o.protein), carbs: r1(o.carbs), fat: r1(o.fat), fiber: r1(o.fiber), grams: Math.round(o.grams) };
}

function mealOut(m) {
  if (m.passthrough) return { ...m.passthrough };
  const items = m.items.map((x) => ({
    recipeId: x.r.id, name: x.r.name, scale: x.scale, portion: portionText(x.r, x.scale), nutrition: recipeNutrition(x.r, x.scale),
    ingredients: scaledIngredients(x.r, x.scale), role: x.role,
  }));
  const ing = new Map();
  for (const x of items.flatMap((i) => i.ingredients)) {
    const cur = ing.get(x.id);
    if (cur) cur.g = Math.round((cur.g + x.g) * 10) / 10; else ing.set(x.id, { ...x });
  }
  const main = items[0];
  return {
    slot: m.info.slot, label: m.info.label, time: m.info.time, recipeId: main.recipeId, name: main.name, scale: main.scale, portion: main.portion,
    summary: items.map((i) => i.name).join(' + '), nutrition: sumNut(items.map((i) => i.nutrition)), ingredients: [...ing.values()], items,
    alternatives: m.alternatives || [], minutes: Math.max(...m.items.map((x) => x.r.minutes || 0)), locked: !!m.userLocked,
  };
}

/** The note on a no-non-veg day's plan: 'Tuesday is a no-non-veg day for you — the plan is vegetarian.' */
export function vegDayNote(weekday, eggs = false) {
  return `${weekday || 'This'} is a no-non-veg day for you — the plan is vegetarian${eggs ? ' (eggs are fine)' : ''}.`;
}

function finish(st, ctx, date) {
  const meals = st.meals.map(mealOut);
  const totals = sumNut(meals.map((m) => m.nutrition));
  delete totals.grams;
  const notes = [];
  const n = meals.length;
  if (ctx.vegDay) notes.push(vegDayNote(ctx.vegDay.weekday, ctx.vegDay.eggs));
  if (totals.protein < ctx.P * 0.95) {
    const got = Math.round(totals.protein);
    notes.push(n === 1 ? `One sitting can't comfortably fit ${ctx.P} g protein — this plate gets ${got} g. Consider two meals, or a protein shake later.`
      : `Protein reaches ${got} g of your ${ctx.P} g target — see the protein ideas to close the gap.`);
  }
  if (Math.abs(totals.kcal - ctx.K) > ctx.K * 0.1) {
    const few = n <= 2 ? ' — it\'s hard to eat that much in so few meals' : '';
    notes.push(totals.kcal < ctx.K ? `This plan is ${ctx.K - totals.kcal} kcal under your target${few}.`
      : `This plan is ${totals.kcal - ctx.K} kcal over your target because of locked or minimum portions.`);
  }
  if (n === 1) notes.push('One big plate: start with the protein and vegetables, then the carbs; eat slowly. Not medical advice.');
  if (!ctx.allowed.length) notes.push('No recipes match your diet, allergies and dislikes — log your own meals or relax a filter.');
  const info = eatingPatternInfo({ ...ctx.p, mealsPerDay: n || mealSlots(ctx.p).length });
  const wd = weekdayOf(date);
  return {
    date: date || null, pattern: { key: info.key, mealsPerDay: n, title: info.title }, meals, totals,
    fit: { kcalPct: Math.round((totals.kcal / ctx.K) * 100), proteinPct: Math.round((totals.protein / ctx.P) * 100) },
    targets: { kcal: ctx.K, protein: ctx.P }, notes,
    weekday: wd === null ? null : WEEKDAYS[wd], vegDay: !!ctx.vegDay, diet: ctx.p.diet || null,
  };
}

/** locked[index] or locked[slot] → { r, scale } for a recipe, { custom } for a custom meal (kept as is), or null. */
function lockedFor(locked, info, i, seen) {
  const v = locked && (locked[i] !== undefined ? locked[i] : !seen.has(info.slot) ? locked[info.slot] : undefined);
  if (!v) return null;
  const r = RECIPE_BY_ID[typeof v === 'string' ? v : v.recipeId];
  if (r) return { r, scale: typeof v === 'object' && Number(v.scale) > 0 ? Number(v.scale) : null };
  return typeof v === 'object' && v.nutrition ? { custom: v } : null;
}

/** One day's plan: { date, weekday, pattern, meals: [...], totals, fit: { kcalPct, proteinPct }, targets, notes, vegDay, diet }. */
export function planDay(profile, tgts, { date, history = [], locked = {}, pantry = null } = {}) {
  const ctx = context(profile, tgts, { date, history, pantry });
  const slots = mealSlots(ctx.p);
  const seen = new Set();
  const locks = slots.map((info, i) => {
    let l = lockedFor(locked, info, i, seen);
    seen.add(info.slot);
    // A locked dish never breaks the day's diet (no chicken curry kept on a no-non-veg Tuesday).
    if (l && l.r && (!dietAllows(ctx.p.diet, l.r.diet) || (ctx.p.jain && !l.r.jain))) l = null;
    return l;
  });
  // Locked dishes count as already chosen, so earlier meals don't repeat them (no chicken curry at lunch if dinner is locked to it).
  const dayMains = locks.filter((l) => l && l.r).map((l) => l.r);
  const used = new Set(dayMains.map((r) => r.id));
  const st = { meals: [] };
  let kcalSoFar = 0;
  let protSoFar = 0;
  slots.forEach((info, i) => {
    const lock = locks[i];
    if (lock && lock.custom) {
      const c = lock.custom;
      const meal = { info, locked: true, items: [], fixedN: c.nutrition,
        passthrough: { ...c, slot: c.slot || info.slot, label: c.label || info.label, time: c.time || info.time, locked: true } };
      st.meals.push(meal);
      kcalSoFar += mealN(meal, 'kcal');
      protSoFar += mealN(meal, 'protein');
      return;
    }
    const needNow = (Math.max(0, ctx.P - protSoFar) * 4) / Math.max(200, ctx.K - kcalSoFar);
    const list = candidates(ctx, info, i, used, needNow, lock ? dayMains.filter((m) => m !== lock.r) : dayMains);
    const r = lock ? lock.r : list[0] || ctx.allowed.find((x) => !isSide(x) && !used.has(x.id)) || ctx.allowed.find((x) => !isSide(x));
    if (!r) return; // nothing fits the diet/allergies (noted below) — never fall back to a recipe that breaks them
    used.add(r.id);
    if (!dayMains.includes(r)) dayMains.push(r);
    const scale = lock && lock.scale ? lock.scale : roundScale((ctx.K * info.share) / Math.max(1, base(r).kcal));
    const meal = {
      info, locked: !!lock, userLocked: !!lock, items: [item(r, scale, 'main', !!(lock && lock.scale))],
      alternatives: list.filter((x) => x.id !== r.id && !dayMains.some((m) => m !== r && sameDish(m, x))).slice(0, 3).map((x) => x.id),
    };
    st.meals.push(meal);
    kcalSoFar += mealN(meal, 'kcal');
    protSoFar += mealN(meal, 'protein');
  });
  if (slots.length <= 2 && st.meals.length) {
    const salad = ctx.allowed.find((r) => r.id === 'green_salad');
    const m = st.meals.filter((x) => !x.locked).slice(-1)[0];
    if (salad && m) m.items.push(item(salad, 1, 'side'));
  }
  proteinFix(st, ctx);
  sideFix(st, ctx);
  return finish(st, ctx, date);
}

/** Replaces one meal (slot name or meal index) with the next best alternative; returns a new plan. */
export function swapMeal(plan, slot, profile, tgts, { exclude = [] } = {}) {
  if (!plan || !Array.isArray(plan.meals)) return plan;
  const idx = typeof slot === 'number' ? slot : plan.meals.findIndex((m) => m.slot === slot || m.label === slot);
  if (idx < 0 || idx >= plan.meals.length) return plan;
  const ctx = context(profile, tgts, { date: plan.date });
  const slots = mealSlots(ctx.p);
  const old = plan.meals[idx];
  const share = (slots[idx] && slots[idx].share) || 0.3;
  const info = { slot: old.slot, label: old.label, time: old.time, share };
  const others = plan.meals.filter((_, i) => i !== idx);
  const used = new Set([old.recipeId, ...exclude, ...others.map((m) => m.recipeId)]);
  const rest = others.reduce((s, m) => s + ((m.nutrition && m.nutrition.kcal) || 0), 0);
  const restP = others.reduce((s, m) => s + ((m.nutrition && m.nutrition.protein) || 0), 0);
  const want = Math.max(ctx.K * share * 0.6, ctx.K - rest);
  const dayMains = others.map((m) => RECIPE_BY_ID[m.recipeId]).filter(Boolean);
  const scored = candidates({ ...ctx, seed: ctx.seed + '|swap' }, info, idx, used, (Math.max(0, ctx.P - restP) * 4) / Math.max(200, want), dayMains);
  const alts = (old.alternatives || []).map((id) => scored.find((r) => r.id === id)).filter((r) => r && !dayMains.some((m) => sameDish(m, r)));
  const list = [...alts, ...scored.filter((r) => !alts.includes(r))];
  if (!list.length) return plan;
  const r = list[0];
  const toState = (m) => {
    const raw = m.items && m.items.length ? m.items : [{ recipeId: m.recipeId, scale: m.scale, role: 'main' }];
    const info = { slot: m.slot, label: m.label, time: m.time, share: 0 };
    // Custom meals (e.g. an AI-chef idea or a manual entry) are kept exactly as they are.
    if (!raw.every((x) => x && RECIPE_BY_ID[x.recipeId])) return { info, locked: true, items: [], fixedN: m.nutrition || {}, passthrough: m };
    return { info, locked: true, userLocked: !!m.locked, alternatives: m.alternatives,
      items: raw.map((x) => item(RECIPE_BY_ID[x.recipeId], Number(x.scale) || 1, x.role || 'main', true)) };
  };
  const st = { meals: plan.meals.map((m, i) => (i === idx ? null : toState(m))) };
  st.meals[idx] = { info: { ...info, share: want / ctx.K }, locked: false, items: [item(r, roundScale(want / Math.max(1, base(r).kcal)), 'main')],
    alternatives: list.slice(1, 4).map((x) => x.id) };
  proteinFix(st, ctx);
  if (plan.meals.length <= 2) sideFix(st, ctx);
  return finish(st, ctx, plan.date);
}

const GROUP_ORDER = ['veg', 'fruit', 'dairy', 'egg', 'meat', 'fish', 'pulse', 'grain', 'nut', 'oil', 'supplement', 'sweet', 'beverage', 'other', 'spice'];
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
function shopLabel(id, g) {
  if (id === 'egg') return count(Math.ceil(g / 50), 'egg', 'eggs');
  if (id === 'egg_white') return count(Math.ceil(g / 33), 'egg white', 'egg whites');
  if (id === 'whey' || id === 'plant_protein') return count(Math.ceil(g / 30), 'scoop', 'scoops');
  if (['milk', 'milk_full', 'skim_milk', 'soy_milk', 'buttermilk'].includes(id)) return g >= 1000 ? `${r1(g / 1000)} L` : `${Math.ceil(g / 50) * 50} ml`;
  if (g >= 1000) return `${r1(g / 1000)} kg`;
  return `${Math.max(10, Math.ceil(g / 10) * 10)} g`;
}

/** Aggregated ingredients for one or more plans (staples and what you already have excluded). */
export function shoppingList(plans, { have = [] } = {}) {
  const list = Array.isArray(plans) ? plans : plans ? [plans] : [];
  const haveSet = new Set(toIds(have));
  const agg = new Map();
  for (const plan of list) for (const m of (plan && plan.meals) || []) for (const x of m.ingredients || []) {
    const it = INGREDIENT_BY_ID[x.id];
    if (!it || it.staple || haveSet.has(x.id)) continue;
    agg.set(x.id, (agg.get(x.id) || 0) + (Number(x.g) || 0));
  }
  return [...agg].map(([id, g]) => ({ id, name: INGREDIENT_BY_ID[id].name, g: Math.round(g), label: shopLabel(id, g), group: INGREDIENT_BY_ID[id].group }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name));
}
