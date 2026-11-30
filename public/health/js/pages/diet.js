// Diet plan: today's meals (or tomorrow / the next 7 days) for your eating pattern — exactly as many meals as you eat —
// with portions, macros, ingredients and steps. Log, swap or lock a meal; "I don't have these" finds alternatives from
// what's in your kitchen (or asks the AI chef); the eating-pattern card explains the pros and cons for you; and the
// shopping list opens in Artha Deals to compare grocery prices. Plans are generated on the fly and saved once you change them.
import { html, useState, useMemo, useEffect, cx } from '../../../js/lib/ui.js';
import { useRoute, setQuery } from '../../../js/lib/router.js';
import { askAssistant } from '../../../js/components/assistant.js';
import { Card, Icon, Button, Badge, Segmented, Modal, Field, MacroBar, useCopy, fmtNum, fmtDate } from '../kit.js';
import {
  useH, getH, today, addDays, nowHm, targetsNow, saveProfile, savePlan, addFood, removeFood, toast, confirmH, openModal, closeModal, healthApi,
} from '../store.js';
import {
  planDay, swapMeal, shoppingList, eatingPatternInfo, parseIngredientListDetailed, suggestFromPantry, mealSlots, planKey as planKeyFor, dietOn, profileOn,
} from '../core/meal-planner.js';
import { RECIPE_BY_ID, INGREDIENT_BY_ID, recipeNutrition, portionText, roundScale, nutritionFor } from '../core/foods.js';
import { proteinGapFoods } from '../core/nutrition.js';
import { PATTERN_SWITCH, WINDOW_MIN_H, patternQuestion, windowHours, allergyLabel, DietBadge, FoodMark, ProsCons } from './profile.js';

const r1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const toMin = (t) => (/^\d{1,2}:\d{2}$/.test(String(t || '')) ? Number(String(t).split(':')[0]) * 60 + Number(String(t).split(':')[1]) : null);
const NKEYS = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'grams'];
const activeMeds = () => getH().meds.filter((m) => m.active !== false);

// ------------------------------------------------------------------ plans: saved, or generated for your profile
/** What a saved plan for `date` depends on: if any of it changes, the plan is made again (allergies always win). The diet part is
 * that day's diet, so a new no-non-veg day remakes the plans for that weekday only (see core/meal-planner.js). */
export function planKey(p = {}, date = null) {
  return planKeyFor(p, date);
}
const memo = new Map();
let memoAt = -1;
function remember(key, fn) {
  const v = getH().dataVersion;
  if (memoAt !== v) { memo.clear(); memoAt = v; }
  if (!memo.has(key)) memo.set(key, fn());
  return memo.get(key);
}
function savedPlan(date) {
  const s = getH();
  const p = s.plans[date];
  if (!(p && Array.isArray(p.meals) && p.meals.length && p.key === planKey(s.profile, date))) return null;
  return p.totals ? p : withTotals(p);
}
/** Recipes of the 3 days before `date` (plans + what you logged), so the planner doesn't repeat them. */
function historyFor(date) {
  const s = getH();
  const t0 = today();
  const out = [];
  for (let i = 1; i <= 3; i++) {
    const d = addDays(date, -i);
    const pl = d >= t0 ? planFor(d) : savedPlan(d);
    if (pl) out.push({ date: d, meals: pl.meals });
  }
  const from = addDays(date, -3);
  for (const f of s.foods) if (f.food_id && RECIPE_BY_ID[f.food_id] && f.date >= from && f.date < date) out.push({ date: f.date, recipeId: f.food_id });
  return out;
}
function makePlan(date, { locked = {}, avoid = [] } = {}) {
  try {
    return planDay(getH().profile, targetsNow(date) || {}, { date, history: [...historyFor(date), ...avoid], locked });
  } catch (e) {
    console.warn('[diet] plan', e);
    return null;
  }
}
/** The plan for a date: the one you saved (if it still fits your profile), else a fresh one — deterministic per day. On a
 * non-vegetarian's no-non-veg day (e.g. Tuesday) the plan is vegetarian and has vegDay: true. */
export function planFor(date) {
  return savedPlan(date) || remember(`plan|${date}|${planKey(getH().profile, date)}`, () => makePlan(date));
}
export const isSaved = (date) => !!savedPlan(date);

function sumN(list) {
  const o = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, grams: 0 };
  for (const n of list) for (const k of NKEYS) o[k] += Number(n && n[k]) || 0;
  return { kcal: Math.round(o.kcal), protein: r1(o.protein), carbs: r1(o.carbs), fat: r1(o.fat), fiber: r1(o.fiber), grams: Math.round(o.grams) };
}
const scaleN = (n, f) => Object.fromEntries(NKEYS.map((k) => [k,
  n && n[k] != null ? (k === 'kcal' || k === 'grams' ? Math.round(n[k] * f) : r1(n[k] * f)) : null]));
/** Rebuild a meal's totals from its items (after replacing one). */
function rebuildMeal(meal, items) {
  const ing = new Map();
  for (const x of items.flatMap((i) => i.ingredients || [])) {
    const k = x.id || `name:${x.name}`;
    const cur = ing.get(k);
    if (cur && cur.g != null && x.g != null) cur.g = r1(cur.g + x.g); else if (!cur) ing.set(k, { ...x });
  }
  const main = items[0];
  return {
    ...meal, items, recipeId: main.recipeId || null, name: main.name, scale: main.scale || 1, portion: main.portion,
      summary: items.map((i) => i.name).join(' + '),
    nutrition: sumN(items.map((i) => i.nutrition)), ingredients: [...ing.values()],
      minutes: Math.max(0, ...items.map((i) => Number(i.minutes) || (RECIPE_BY_ID[i.recipeId] || {}).minutes || 0)),
  };
}
function withTotals(plan) {
  const totals = sumN(plan.meals.map((m) => m.nutrition));
  delete totals.grams;
  const K = (plan.targets && plan.targets.kcal) || 2000;
  const P = (plan.targets && plan.targets.protein) || 90;
  return { ...plan, totals, fit: { kcalPct: Math.round((totals.kcal / K) * 100), proteinPct: Math.round((totals.protein / P) * 100) } };
}
async function persist(date, plan) {
  await savePlan(date, { ...plan, date, key: planKey(getH().profile, date), savedAt: new Date().toISOString() });
}
/** Replace meal `i` (or, on a one-plate day, its main dish) with `item`. */
function replaceMeal(plan, i, item) {
  const meal = plan.meals[i];
  const plate = (meal.items || []).length > 1;
  const items = plate ? [item, ...meal.items.slice(1)] : [item];
  const meals = plan.meals.map((m, j) => (j === i ? { ...rebuildMeal(meal, items), locked: false, custom: !item.recipeId } : m));
  return withTotals({ ...plan, meals });
}
function scaledIngredients(r, scale) {
  return r.ingredients.filter((x) => INGREDIENT_BY_ID[x.id]).map((x) => ({ id: x.id, name: INGREDIENT_BY_ID[x.id].name, g: r1(x.g * scale) }));
}
function itemFromRecipe(r, scale) {
  return { recipeId: r.id, name: r.name, scale, portion: portionText(r, scale), nutrition: recipeNutrition(r, scale),
    ingredients: scaledIngredients(r, scale), role: 'main' };
}
/** A pantry suggestion as a plan item; `scale` rescales it (e.g. to the old main dish's calories on a one-plate day). */
function itemFromSuggestion(sug, scale = sug.scale) {
  const f = scale / (sug.scale || 1);
  const r = RECIPE_BY_ID[sug.recipeId];
  return {
    recipeId: sug.recipeId,
    // A swapped main protein already renames the dish ("Egg curry with rice (instead of chicken)"); smaller swaps get "(with …)".
    name: sug.displayName && sug.displayName !== sug.name ? sug.displayName : sug.swaps.length
      ? `${sug.name} (with ${sug.swaps.map((x) => x.to.replace(/\s*\(.*?\)/g, '').toLowerCase()).join(', ')})` : sug.name,
    scale, portion: r ? portionText(r, scale) : sug.portion, nutrition: scaleN(sug.nutrition, f),
    ingredients: sug.ingredients.map((x) => ({ ...x, g: r1(x.g * f) })), role: 'main', swaps: sug.swaps,
  };
}
/** A protein-gap combo ("1 scoop whey + 200 g curd") as an add-on item for a meal. */
function itemFromGap(idea) {
  const parts = (idea.items || []).filter((it) => INGREDIENT_BY_ID[it.id]);
  return {
    recipeId: null, name: idea.label.charAt(0).toUpperCase() + idea.label.slice(1), scale: 1, portion: idea.label, role: 'addon',
    nutrition: sumN(parts.map((it) => nutritionFor(INGREDIENT_BY_ID[it.id], { grams: it.g }))),
    ingredients: parts.map((it) => ({ id: it.id, name: INGREDIENT_BY_ID[it.id].name, g: Math.round(it.g) })),
  };
}
const needText = (idea) => (idea.ingredients || []).map((x) => `${x.name}${x.qty ? ` (${x.qty})` : ''}`).join(', ');
function itemFromIdea(idea) {
  return {
    recipeId: null, name: idea.title, scale: 1, portion: '1 serving', role: 'main', ai: true, minutes: idea.minutes || null,
    nutrition: { kcal: Math.round(Number(idea.kcal) || 0), protein: r1(Number(idea.protein) || 0), carbs: null, fat: null, fiber: null, grams: null },
    ingredients: (idea.ingredients || []).map((x) => ({ id: null, name: x.name, qty: x.qty || '' })), steps: idea.steps || [],
  };
}

// ------------------------------------------------------------------ logging a planned meal
export function mealRows(meal, date) {
  const parts = meal.items && meal.items.length ? meal.items : [meal];
  return parts.map((it) => {
    const n = it.nutrition || {};
    return {
      date, meal: meal.slot, name: it.name, food_id: it.recipeId || null, qty: 1, unit: it.portion || '1 serving', grams: n.grams ? Math.round(n.grams) : null,
      kcal: Math.round(Number(n.kcal) || 0), protein: r1(n.protein) ?? 0, carbs: r1(n.carbs), fat: r1(n.fat), fiber: r1(n.fiber), source: 'plan',
    };
  });
}
/** Food-log rows that came from this planned meal on `date`. */
export function mealLogged(date, meal) {
  const names = new Set((meal.items && meal.items.length ? meal.items : [meal]).map((x) => x.name));
  return getH().foods.filter((f) => f.date === date && f.source === 'plan' && f.meal === meal.slot && names.has(f.name));
}
export async function logMeal(meal, date) {
  const rows = mealRows(meal, date);
  try {
    const saved = await addFood(rows);
    const n = meal.nutrition || {};
    toast(`${meal.label} logged — ${fmtNum(n.kcal)} kcal, ${fmtNum(n.protein)} g protein`, {
      tone: 'success', icon: 'check_circle', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) },
    });
  } catch { /* the store shows what went wrong */ }
}
async function unlogMeal(meal, date) {
  for (const f of mealLogged(date, meal)) await removeFood(f.id).catch(() => {});
  toast(`${meal.label} removed from your food log`, { icon: 'undo' });
}
export async function swapPlanMeal(date, i) {
  const s = getH();
  const plan = planFor(date);
  const meal = plan && plan.meals[i];
  if (!meal) return;
  const t = targetsNow(date) || {};
  const tried = [...new Set([...((plan.swapped && plan.swapped[i]) || []), meal.recipeId].filter(Boolean))];
  const attempt = (exclude) => {
    try {
      const next = swapMeal(plan, i, s.profile, t, { exclude });
      return next && next !== plan && next.meals[i] && next.meals[i].recipeId && next.meals[i].recipeId !== meal.recipeId ? next : null;
    } catch (e) {
      console.warn('[diet] swap', e);
      return null;
    }
  };
  let used = tried;
  let next = attempt(tried);
  if (!next && tried.length > 1) { used = [meal.recipeId]; next = attempt(used); } // tried them all: start the cycle again
  let swapped;
  if (next) {
    // The planner treats the other meals as fixed; keep them exactly as they were (and your own locks).
    swapped = withTotals({ ...plan, ...next, meals: plan.meals.map((m, j) => (j === i ? { ...next.meals[i], locked: false } : m)) });
  } else {
    const alt = (meal.alternatives || []).map((id) => RECIPE_BY_ID[id]).find((r) => r && !used.includes(r.id));
    if (!alt) { toast('No other good match for this meal — try “I don’t have these”', { icon: 'info' }); return; }
    const kcal = ((meal.items && meal.items[0]) || meal).nutrition.kcal || 400;
    swapped = replaceMeal(plan, i, itemFromRecipe(alt, roundScale(kcal / Math.max(1, recipeNutrition(alt, 1).kcal))));
  }
  try {
    await persist(date, { ...swapped, avoid: plan.avoid || [], swapped: { ...(plan.swapped || {}), [i]: used } });
    toast(`Swapped to ${swapped.meals[i].name}`, { icon: 'swap_horiz', tone: 'success',
      action: { label: 'Undo', onClick: () => persist(date, plan).catch(() => {}) } });
  } catch { /* the store shows what went wrong */ }
}
async function toggleLock(date, i) {
  const plan = planFor(date);
  const meals = plan.meals.map((m, j) => (j === i ? { ...m, locked: !m.locked } : m));
  try {
    await persist(date, { ...plan, meals });
    toast(meals[i].locked ? `${meals[i].label} locked — it stays when you make a new plan` : `${meals[i].label} unlocked`,
      { icon: meals[i].locked ? 'lock' : 'lock_open' });
  } catch { /* shown by the store */ }
}
async function regenerate(date) {
  const plan = planFor(date);
  if (!plan) return;
  const locked = {};
  plan.meals.forEach((m, i) => { if (m.locked && RECIPE_BY_ID[m.recipeId]) locked[i] = { recipeId: m.recipeId, scale: m.scale }; });
  const avoid = [...new Set([...(plan.avoid || []),
    ...plan.meals.filter((m) => !m.locked).flatMap((m) => (m.items || []).map((x) => x.recipeId))].filter(Boolean))].slice(-24);
  const fresh = makePlan(date, { locked, avoid });
  if (!fresh) { toast('Couldn’t make a new plan — please try again', { tone: 'error' }); return; }
  const meals = fresh.meals.map((m, i) => (plan.meals[i] && plan.meals[i].locked && plan.meals.length === fresh.meals.length ? plan.meals[i] : { ...m,
    locked: false }));
  try {
    await persist(date, { ...withTotals({ ...fresh, meals }), avoid });
    toast('Here’s a new plan', { icon: 'refresh', tone: 'success', action: { label: 'Undo', onClick: () => persist(date, plan).catch(() => {}) } });
  } catch { /* shown by the store */ }
}

// ------------------------------------------------------------------ what's in your kitchen (remembered for 2 weeks)
const PANTRY_KEY = 'artha.health.pantry.v1';
export function loadPantry() {
  try {
    const v = JSON.parse(localStorage.getItem(PANTRY_KEY) || 'null');
    if (v && Array.isArray(v.ids) && Date.now() - (Number(v.at) || 0) < 14 * 86400000) return v;
  } catch { /* ignore */ }
  return { ids: [], text: '', at: 0 };
}
function savePantry(v) {
  try { localStorage.setItem(PANTRY_KEY, JSON.stringify({ ids: v.ids || [], text: v.text || '', at: Date.now() })); } catch { /* storage blocked */ }
  window.dispatchEvent(new Event('artha:pantry'));
}
function usePantry() {
  const [v, setV] = useState(loadPantry);
  useEffect(() => {
    const on = () => setV(loadPantry());
    window.addEventListener('artha:pantry', on);
    return () => window.removeEventListener('artha:pantry', on);
  }, []);
  return v;
}

// ------------------------------------------------------------------ small pieces
const LIQUID = new Set(['milk', 'soy_milk', 'buttermilk', 'water', 'almond_milk', 'oat_milk', 'coconut_milk', 'toned_milk']);
function amount(x) {
  if (x.qty != null && x.g == null) return String(x.qty || '');
  const g = Number(x.g) || 0;
  if (x.id === 'egg') { const n = Math.max(1, Math.round(g / 50)); return `${n} egg${n === 1 ? '' : 's'}`; }
  return `${g >= 10 ? Math.round(g) : r1(g)} ${LIQUID.has(x.id) ? 'ml' : 'g'}`;
}
const shortName = (name) => String(name || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
const ROLE = { addon: 'Protein add-on', side: 'Side' };
function dayLabel(date) {
  const t = today();
  return date === t ? 'Today' : date === addDays(t, 1) ? 'Tomorrow' : fmtDate(date, { weekday: true });
}
function MacroChips({ n, compact = false }) {
  if (!n) return null;
  return html`<div class=${cx('nu-macro-chips', compact && 'compact')}>
    <span class="nu-mc kcal"><b class="num">${fmtNum(n.kcal)}</b> kcal</span>
    <span class="nu-mc prot"><b class="num">${fmtNum(n.protein)} g</b> protein</span>
    ${!compact && n.carbs != null && html`<span class="nu-mc"><b class="num">${fmtNum(n.carbs)} g</b> carbs</span>`}
    ${!compact && n.fat != null && html`<span class="nu-mc"><b class="num">${fmtNum(n.fat)} g</b> fat</span>`}
  </div>`;
}
function Ingredients({ meal }) {
  const list = meal.ingredients || [];
  const main = list.filter((x) => !(INGREDIENT_BY_ID[x.id] && (INGREDIENT_BY_ID[x.id].staple || INGREDIENT_BY_ID[x.id].minor)));
  const extra = list.filter((x) => INGREDIENT_BY_ID[x.id] && (INGREDIENT_BY_ID[x.id].staple || INGREDIENT_BY_ID[x.id].minor));
  return html`<div>
    <div class="label mb-8">Ingredients</div>
    <ul class="nu-ings">${main.map((x) => html`<li><span>${shortName(x.name)}</span><b class="num">${amount(x)}</b></li>`)}</ul>
    ${extra.length > 0 && html`<p class="xs muted mt-8">Also: ${extra.map((x) => shortName(x.name).toLowerCase()).join(', ')}</p>`}
  </div>`;
}
function Steps({ meal }) {
  const parts = (meal.items || [meal]).map((it) => ({ name: it.name,
    steps: it.steps || (RECIPE_BY_ID[it.recipeId] || {}).steps || [] })).filter((x) => x.steps.length);
  if (!parts.length) return null;
  return html`<div>
    <div class="label mb-8">How to make it</div>
    ${parts.map((p) => html`<div class="nu-steps-part">
      ${parts.length > 1 && html`<b class="small">${p.name}</b>`}
      <ol class="nu-steps">${p.steps.map((x) => html`<li>${x}</li>`)}</ol>
    </div>`)}
  </div>`;
}
function PlateItems({ meal }) {
  if (!(meal.items && meal.items.length > 1)) return null;
  return html`<ul class="nu-plate" aria-label="Everything on the plate">
    ${meal.items.map((it) => html`<li>
      <span class=${`nu-plate-dot r-${it.role || 'main'}`}></span>
      <div class="grow"><b>${it.name}</b>${ROLE[it.role] && html` <span class="badge">${ROLE[it.role]}</span>`}<div class="xs muted">${it.portion}</div></div>
      <span class="small num nu-plate-n">${fmtNum(it.nutrition && it.nutrition.kcal)} kcal · ${fmtNum(it.nutrition && it.nutrition.protein)} g</span>
    </li>`)}
  </ul>`;
}

/** Name, portion, macros, the full plate on one-meal days, ingredients & steps (expandable). */
export function MealBody({ meal, open = false, steps = true, onePlate = false }) {
  const plate = onePlate && (meal.items || []).length > 1;
  const sub = plate ? `A complete plate · ${meal.items.length} items` : meal.portion;
  return html`<div class="nu-meal-body">
    <h3 class="nu-meal-name">${meal.name}${meal.custom && html` <span class="badge info">AI chef</span>`}</h3>
    <div class="small muted">${sub}${meal.minutes ? ` · ${meal.minutes} min` : ''}</div>
    <${MacroChips} n=${meal.nutrition} />
    <${PlateItems} meal=${meal} />
    ${steps && html`<details class="nu-more" open=${open}>
      <summary><${Icon} name="expand_more" class="nu-chev" />Ingredients & steps</summary>
      <div class="nu-more-body"><${Ingredients} meal=${meal} /><${Steps} meal=${meal} /></div>
    </details>`}
  </div>`;
}

function MealActions({ date, plan, index, compact = false, openPlan = false }) {
  const meal = plan.meals[index];
  const [busy, setBusy] = useState('');
  const logged = mealLogged(date, meal).length > 0;
  const future = date > today();
  const run = (k, fn) => async () => { setBusy(k); try { await fn(); } finally { setBusy(''); } };
  return html`<div class="nu-meal-actions">
    ${future ? null : logged
      ? html`<${Button} size="sm" variant="secondary" icon="undo" loading=${busy === 'log'} onClick=${run('log', () => unlogMeal(meal, date))}
        data-test="meal-unlog">Undo eaten<//>`
      : html`<${Button} size="sm" icon="check" loading=${busy === 'log'} onClick=${run('log', () => logMeal(meal, date))}
        data-test="meal-log">Log as eaten<//>`}
    <${Button} size="sm" variant="secondary" icon="swap_horiz" disabled=${meal.locked}
      title=${meal.locked ? 'Unlock it to swap' : 'Swap for the next best meal'} loading=${busy === 'swap'}
      onClick=${run('swap', () => swapPlanMeal(date, index))} data-test="meal-swap">Swap<//>
    ${!compact && html`<${Button} size="sm" variant="ghost" icon=${meal.locked ? 'lock' : 'lock_open'} aria-pressed=${!!meal.locked}
      onClick=${run('lock', () => toggleLock(date, index))} data-test="meal-lock">${meal.locked ? 'Locked' : 'Lock'}<//>`}
    <${Button} size="sm" variant="ghost" icon="kitchen" onClick=${() => openModal('diet-pantry', { date, index })}
      data-test="meal-pantry">I don’t have these<//>
    ${openPlan && html`<a class="btn btn-ghost btn-sm" href="#/diet"><${Icon} name="restaurant_menu" />Open plan</a>`}
  </div>`;
}

function MealCard({ date, plan, index }) {
  const meal = plan.meals[index];
  const logged = mealLogged(date, meal).length > 0;
  return html`<article class=${cx('card nu-meal', meal.locked && 'locked', logged && 'eaten')} data-test="meal-card" data-slot=${meal.slot}>
    <div class="nu-meal-head">
      <div class="nu-meal-time"><b class="num">${meal.time}</b></div>
      <div class="grow"><span class="label">${meal.label}</span></div>
      ${logged && html`<${Badge} tone="pos" icon="check_circle">Eaten<//>`}
      ${meal.locked && html`<${Badge} tone="gold" icon="lock">Locked<//>`}
    </div>
    <${MealBody} meal=${meal} onePlate=${plan.meals.length === 1} />
    <${MealActions} date=${date} plan=${plan} index=${index} />
  </article>`;
}

// ------------------------------------------------------------------ day & week views
/** Protein-gap combos for `gap` g; when nothing practical covers that much at once (e.g. vegan + soy allergy), smaller
 * steps. Pass the profile as it applies that day (profileOn) so a no-non-veg day only gets vegetarian ideas. → { ask, ideas } */
export function gapIdeas(gap, profile = {}, have = []) {
  for (const ask of [Math.min(60, gap), 40, 25, 15]) {
    if (ask < 8 || ask > gap) continue;
    let ideas = [];
    try {
      ideas = proteinGapFoods(ask, { diet: profile.diet, jain: !!profile.jain, allergies: profile.allergies || [], dislikes: profile.dislikes || [], have });
    } catch { ideas = []; }
    if (ideas.length) return { ask, ideas };
  }
  return { ask: 0, ideas: [] };
}
/** When the plan falls short of your protein target: 2–3 foods that close the gap, added to a meal in one tap. */
function PlanProteinTip({ date, plan, t }) {
  const p = getH().profile || {};
  const day = profileOn(p, date); // that day's diet: vegetarian ideas on a no-non-veg day
  const target = Math.round((t && t.protein && t.protein.target) || (plan.targets && plan.targets.protein) || 0);
  const gap = Math.round(target - ((plan.totals && plan.totals.protein) || 0));
  const [busy, setBusy] = useState('');
  const ideas = useMemo(() => (gap < 8 ? [] : gapIdeas(gap, day, loadPantry().ids).ideas.slice(0, 3)),
    [gap, day.diet, !!p.jain, JSON.stringify(p.allergies || []), JSON.stringify(p.dislikes || [])]);
  if (!ideas.length) return null;
  const order = plan.meals.map((m, i) => i);
  const i = [...order].reverse().find((j) => plan.meals[j].slot !== 'snack' && !plan.meals[j].locked) ?? order[order.length - 1];
  const meal = plan.meals[i];
  async function add(idea) {
    setBusy(idea.id);
    const items = [...(meal.items && meal.items.length ? meal.items : []), itemFromGap(idea)];
    const meals = plan.meals.map((m, j) => (j === i ? rebuildMeal(m, items) : m));
    try {
      await persist(date, withTotals({ ...plan, meals }));
      toast(`Added ${idea.label} to ${meal.label.toLowerCase()} — +${fmtNum(idea.protein)} g protein`,
        { tone: 'success', icon: 'egg', action: { label: 'Undo', onClick: () => persist(date, plan).catch(() => {}) } });
    } catch { /* shown by the store */ }
    setBusy('');
  }
  return html`<div class="nu-ptip" data-test="plan-protein-tip">
    <span class="nu-ptip-icon"><${Icon} name="egg" /></span>
    <div class="grow">
      <b>${fmtNum(gap)} g short of your ${fmtNum(target)} g protein target</b>
      <div class="xs muted">Add one of these to ${meal.label.toLowerCase()}:</div>
      <div class="nu-chipset mt-8">${ideas.map((x) => html`<button type="button" class="nu-pick" disabled=${!!busy} onClick=${() => add(x)}
        data-test="plan-protein-add">
        <${Icon} name="add" />${x.label}<span class="nu-ptip-g">+${fmtNum(x.protein)} g</span>
      </button>`)}</div>
    </div>
  </div>`;
}

function AvoidChips({ profile }) {
  const p = profile || {};
  const chips = [...(p.allergies || []).map(allergyLabel)];
  return html`<div class="nu-avoid">
    ${p.diet && html`<${DietBadge} profile=${p} tone="brand" />`}
    ${chips.length > 0 && html`<span class="nu-avoid-chips" data-test="avoid-chips">
      <span class="xs muted">Always avoided:</span>${chips.map((c) => html`<span class="chip nu-allergy"><${Icon} name="block" />${c}</span>`)}
    </span>`}
    ${(p.dislikes || []).length > 0 && html`<span class="xs muted">Left out when possible: ${p.dislikes.join(', ')}</span>`}
  </div>`;
}

/** "Veg day" — the plan is for one of a non-vegetarian's no-non-veg days (e.g. Tuesday). */
export function VegDayBadge({ plan }) {
  const day = (plan && plan.weekday) || 'This';
  return html`<span class="badge nu-vegday" title=${`${day} is a no-non-veg day for you`} data-test="veg-day"><${FoodMark} size="xs" />Veg day</span>`;
}

function DaySummary({ date, plan, t }) {
  const s = useH();
  const [busy, setBusy] = useState(false);
  const eaten = plan.meals.filter((m) => mealLogged(date, m).length > 0).length;
  const win = (s.profile && s.profile.eatingWindow) || { from: '08:00', to: '21:00' };
  const lbl = dayLabel(date);
  async function again() {
    if (isSaved(date) && !(await confirmH({ title: 'Make a new plan?',
      body: `New meals for ${/^(Today|Tomorrow)$/.test(lbl) ? lbl.toLowerCase() : lbl}. Locked meals stay as they are, and you can undo.`,
      confirmLabel: 'New plan' }))) return;
    setBusy(true);
    await regenerate(date);
    setBusy(false);
  }
  const title = /^(Today|Tomorrow)$/.test(lbl) ? `${lbl}’s plan` : `Plan for ${lbl}`;
  return html`<${Card} class="nu-day" title=${plan.vegDay ? html`${title}<${VegDayBadge} plan=${plan} />` : title}
    sub=${`${plan.pattern ? plan.pattern.title : ''} · eating window ${win.from}–${win.to}${eaten ? ` · ${eaten} of ${plan.meals.length} eaten` : ''}`}
    action=${html`<div class="row gap-8">
      ${isSaved(date) ? html`<${Badge} tone="pos" icon="check">Saved<//>` : html`<${Badge} icon="auto_awesome">Suggested<//>`}
      <${Button} size="sm" variant="secondary" icon="refresh" loading=${busy} onClick=${again} data-test="plan-regenerate">New plan<//>
    </div>`}>
    <${MacroBar} totals=${plan.totals} targets=${t} />
    ${(plan.notes || []).length > 0 && html`<ul class="nu-notes">${plan.notes.map((n, i) => (plan.vegDay && i === 0
      ? html`<li class="veg" data-test="veg-day-note"><${FoodMark} size="sm" /><span>${n}</span></li>`
      : html`<li><${Icon} name="info" /><span>${n}</span></li>`))}</ul>`}
    <${PlanProteinTip} date=${date} plan=${plan} t=${t} />
    <${AvoidChips} profile=${s.profile} />
  <//>`;
}

function DayView({ date }) {
  const s = useH();
  const plan = planFor(date);
  const t = targetsNow(date);
  if (!plan || !plan.meals || !plan.meals.length) {
    return html`<${Card}><div class="empty"><div class="e-icon"><${Icon} name="restaurant_menu" /></div><h3>No plan yet</h3>
      <p>Finish your profile (diet and how many times you eat) and we’ll plan your meals.</p><div class="mt-8"><a class="btn btn-primary btn-sm"
        href="#/profile?section=food">Open profile</a></div></div><//>`;
  }
  return html`<div class="stack" data-test="day-view" data-meals=${plan.meals.length} data-version=${s.version}>
    <${DaySummary} date=${date} plan=${plan} t=${t} />
    ${plan.meals.map((m, i) => html`<${MealCard} key=${`${date}-${i}-${m.recipeId || m.name}`} date=${date} plan=${plan} index=${i} />`)}
  </div>`;
}

function WeekView({ onOpen }) {
  useH();
  const t0 = today();
  const days = Array.from({ length: 7 }, (_, i) => addDays(t0, i));
  return html`<div class="stack" data-test="week-view">
    ${days.map((d) => {
      const plan = planFor(d);
      if (!plan) return null;
      const t = targetsNow(d) || {};
      const prot = (t.protein && t.protein.target) || 0;
      return html`<section class="card nu-weekday" data-test="week-day" data-date=${d} data-veg-day=${plan.vegDay ? 'true' : null}>
        <div class="row between wrap gap-8">
          <div><h3 class="card-title">${dayLabel(d)}${plan.vegDay && html`<${VegDayBadge} plan=${plan} />`}</h3>
            <div class="xs muted">${fmtDate(d, { weekday: true })}${isSaved(d) ? ' · saved' : ''}</div></div>
          <div class="row gap-8">
            <span class="small num"><b>${fmtNum(plan.totals.kcal)}</b> / ${fmtNum(t.kcal)} kcal
              · <b>${fmtNum(plan.totals.protein)}</b> / ${fmtNum(prot)} g protein</span>
            <${Button} size="sm" variant="secondary" iconRight="chevron_right" onClick=${() => onOpen(d)}>Open<//>
          </div>
        </div>
        <ul class="nu-week-meals">${plan.meals.map((m) => html`<li>
          <span class="num muted">${m.time}</span><span class="label">${m.label}</span>
          <span class="grow truncate">${m.summary || m.name}</span><span class="small num muted">${fmtNum(m.nutrition.kcal)} kcal
            · ${fmtNum(m.nutrition.protein)} g</span>
        </li>`)}</ul>
      </section>`;
    })}
  </div>`;
}

// ------------------------------------------------------------------ eating pattern
function PatternCard() {
  const s = useH();
  const p = s.profile || {};
  const k = Math.min(6, Math.max(1, Number(p.mealsPerDay) || 3));
  const sel = k >= 5 ? 5 : k;
  let info = null;
  try { info = eatingPatternInfo(p, { meds: activeMeds() }); } catch { info = null; }
  const win = p.eatingWindow || { from: '08:00', to: '21:00' };
  const hours = windowHours(win);
  const winText = hours ? ` · ${fmtNum(hours, 1)} h eating, ${fmtNum(24 - hours, 1)} h fasting` : '';
  const [busy, setBusy] = useState(false);
  async function choose(n) {
    if (n === sel || busy) return;
    const opt = PATTERN_SWITCH.find((x) => x.n === n);
    let nextWin = null;
    if (n === 2 && (!hours || hours > 9)) nextWin = { from: '12:00', to: '20:00' };
    else if (!hours || hours < WINDOW_MIN_H[n]) nextWin = { from: '08:00', to: '21:00' };
    const what = n === 1 ? 'one complete meal' : n >= 5 ? '5 small meals' : `${n} meals`;
    const winText = nextWin ? `, and your eating window becomes ${nextWin.from}–${nextWin.to}` : '';
    const ok = await confirmH({
      title: `Switch to ${opt.label.replace('meals', 'meals a day').replace('1 meal', 'one meal a day')}?`,
      body: `Your diet plan will suggest ${what} a day${winText}. You can switch back any time.`,
      confirmLabel: 'Switch',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await saveProfile({ mealsPerDay: n, ...(nextWin ? { eatingWindow: nextWin } : {}) });
      toast(`Done — your plan now has ${n === 1 ? 'one meal' : `${n} meals`} a day`, { tone: 'success', icon: 'check_circle' });
    } catch { /* shown by the store */ }
    setBusy(false);
  }
  return html`<${Card} class="nu-pattern-card" id="eating-pattern" title="Your eating pattern" sub="How many times you eat — your plan follows it">
    <div class="nu-pattern-switch" role="radiogroup" aria-label="How many times do you eat?">
      ${PATTERN_SWITCH.map((o) => html`<button type="button" role="radio" aria-checked=${sel === o.n} class=${cx('nu-pchip', sel === o.n && 'on')}
        disabled=${busy} onClick=${() => choose(o.n)} data-test=${`switch-${o.n}`}>${o.label}</button>`)}
    </div>
    ${info && html`<div class="nu-pattern-now mt-12">
      <b data-test="pattern-title">${info.title}</b>
      <p class="small muted mt-4">${info.summary}</p>
      <p class="xs mt-8 nu-window"><${Icon} name="schedule" size=${15} />Eating window <b>${win.from}–${win.to}</b>${winText} · <a
        href="#/profile?section=pattern">Change</a></p>
    </div>`}
    ${info && html`<div class="mt-12"><${ProsCons} info=${info} max=${4} tips /></div>`}
    <div class="row wrap gap-8 mt-16">
      <${Button} size="sm" icon="auto_awesome" onClick=${() => askAssistant(patternQuestion(k))} data-test="ask-coach">Ask the coach about this<//>
    </div>
    ${info && (info.sources || []).length > 0 && html`<details class="nu-sources mt-12"><summary class="xs">Where this comes from</summary>
      <ul>${info.sources.map((x) => html`<li><a href=${x.url} target="_blank" rel="noopener noreferrer">${x.label}</a></li>`)}</ul></details>`}
    <p class="xs muted mt-8">General guidance, not medical advice — what matters most is the calories and protein across the whole day.</p>
  <//>`;
}

// ------------------------------------------------------------------ shopping list → Artha Deals basket
const BASKET_MAX = 30;
const shopLabel = (x) => String(x.label || '').replace(/^1 (scoop|egg)s\b/, '1 $1');
function shopLine(x) {
  if (x.id === 'egg') return `eggs ${parseInt(x.label, 10) || Math.ceil(x.g / 50)}`;
  if (/scoops?$/.test(x.label)) return shortName(x.name).toLowerCase();
  return `${shortName(x.name).toLowerCase()} ${x.label}`;
}
function ShoppingCard() {
  const s = useH();
  const pantry = usePantry();
  const [days, setDays] = useState(1);
  const [copied, copy] = useCopy();
  const t0 = today();
  const list = useMemo(() => {
    const plans = Array.from({ length: days }, (_, i) => planFor(addDays(t0, i))).filter(Boolean);
    try { return shoppingList(plans, { have: pantry.ids }); } catch (e) { console.warn('[diet] shopping', e); return []; }
  }, [days, s.dataVersion, pantry.at, t0, planKey(s.profile)]);
  const lines = list.map(shopLine);
  const haveText = pantry.ids.map((id) => shortName((INGREDIENT_BY_ID[id] || { name: id }).name).toLowerCase()).join(', ');
  const text = lines.slice(0, BASKET_MAX).join('\n');
  const dealsHref = `${s.mode === 'demo' ? '../?demo' : '../'}#/deals?c=groceries&view=basket`;
  const toDeals = () => {
    try { localStorage.setItem('artha.deals.basket', JSON.stringify({ v: 1, text, lines: [] })); } catch { /* storage blocked */ }
  };
  return html`<${Card} class="nu-shop" title="Shopping list" sub="For your plan — salt, oil and spices left out">
    <${Segmented} block value=${days} onChange=${setDays} label="Days"
      options=${[{ value: 1, label: 'Today' }, { value: 3, label: '3 days' }, { value: 7, label: '7 days' }]} />
    ${pantry.ids.length > 0 && html`<p class="xs muted mt-8">Leaving out what you have: ${haveText} · <button class="link-btn"
      onClick=${() => savePantry({ ids: [], text: '' })}>Clear</button></p>`}
    ${list.length
      ? html`<ul class="nu-shop-list" data-test="shop-list">
          ${list.map((x) => html`<li><span>${shortName(x.name)}</span><b class="num">${shopLabel(x)}</b></li>`)}
        </ul>`
      : html`<p class="small muted mt-12">Nothing to buy — you have everything for this plan.</p>`}
    ${list.length > BASKET_MAX && html`<p class="xs muted">The first ${BASKET_MAX} items go to Deals.</p>`}
    <div class="row wrap gap-8 mt-12">
      ${list.length
        ? html`<a class="btn btn-primary btn-sm" href=${dealsHref} target="_blank" rel="noopener" onClick=${toDeals}
          data-test="to-deals"><${Icon} name="shopping_cart" />Compare prices in Deals<${Icon} name="open_in_new" /></a>`
        : html`<${Button} size="sm" icon="shopping_cart" disabled>Compare prices in Deals<//>`}
      <${Button} size="sm" variant="secondary" icon=${copied ? 'check' : 'content_copy'} disabled=${!list.length}
        onClick=${() => copy(lines.join('\n'))}>${copied ? 'Copied' : 'Copy list'}<//>
    </div>
    <p class="xs muted mt-8">Opens Artha Deals in a new tab with this list in the grocery basket, to compare apps.</p>
  <//>`;
}

// ------------------------------------------------------------------ page
export default function Diet() {
  const s = useH();
  const { query } = useRoute();
  const t0 = today();
  const view = query.view === 'week' ? 'week' : 'day';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(query.date || '') && query.date >= t0 ? query.date : t0;
  const seg = view === 'week' ? 'week' : date === t0 ? 'today' : date === addDays(t0, 1) ? 'tomorrow' : 'other';
  const pick = (v) => {
    if (v === 'week') setQuery({ view: 'week', date: null });
    else setQuery({ view: null, date: v === 'tomorrow' ? addDays(t0, 1) : null });
  };
  return html`<div class="page nu-diet" data-test="diet-page">
    <div class="nu-toolbar">
      <${Segmented} value=${seg} onChange=${pick} label="Which day" options=${[{ value: 'today', label: 'Today' },
        { value: 'tomorrow', label: 'Tomorrow' }, { value: 'week', label: 'Next 7 days' }]} />
      ${seg === 'other' && html`<span class="chip nu-daychip"><${Icon} name="today" />${fmtDate(date, { weekday: true })}<button class="link-btn"
        aria-label="Back to today" onClick=${() => pick('today')}><${Icon} name="close" /></button></span>`}
      <span class="grow"></span>
      <a class="btn btn-ghost btn-sm" href="#/food"><${Icon} name="local_dining" />Food log</a>
    </div>
    <div class="grid mt-16">
      <div class="span-8 stack">
        ${view === 'week' ? html`<${WeekView} onOpen=${(d) => setQuery({ view: null, date: d })} />` : html`<${DayView} date=${date} key=${date} />`}
      </div>
      <div class="span-4 stack">
        <${PatternCard} />
        <${ShoppingCard} />
      </div>
    </div>
    <span hidden>${s.version}</span>
  </div>`;
}

// ------------------------------------------------------------------ Today widget: the next meal
export function NextMealCard() {
  const s = useH();
  const d = today();
  const plan = planFor(d);
  if (!plan || !plan.meals || !plan.meals.length) return null;
  const now = toMin(nowHm()) || 0;
  const logged = s.foods.filter((f) => f.date === d);
  const rows = plan.meals.map((m, i) => ({ m, i, at: toMin(m.time) || 0,
    done: mealLogged(d, m).length > 0 || (m.slot !== 'snack' && logged.some((f) => f.meal === m.slot)) }));
  const late = rows.find((x) => !x.done && x.at <= now && now - x.at <= 90);
  const next = late || rows.find((x) => !x.done && x.at > now);
  if (!next) {
    const allDone = rows.every((x) => x.done);
    const tomorrow = planFor(addDays(d, 1));
    const first = tomorrow && tomorrow.meals[0];
    return html`<${Card} title=${allDone ? 'All meals logged today' : 'That’s all for today'}
      sub=${allDone ? 'Nice — every planned meal is in your food log' : 'Your planned meals for today are over'} class="nu-next"
      action=${html`<a class="card-link" href="#/diet">Plan<${Icon} name="chevron_right" /></a>`}>
      ${first && html`<div class="nu-next-tomorrow"><span class="label">Tomorrow
        · ${first.time} · ${first.label}</span><b>${first.summary || first.name}</b></div>`}
    <//>`;
  }
  const mins = next.at - now;
  const when = late ? 'Now' : mins < 60 ? `In ${mins} min` : `In ${Math.round(mins / 60)} h`;
  return html`<${Card} class="nu-next" title=${plan.vegDay ? html`Next meal<${VegDayBadge} plan=${plan} />` : 'Next meal'}
    sub=${`${next.m.label} · ${next.m.time} · ${when}`}
    action=${html`<a class="card-link" href="#/diet" data-test="open-plan">Open plan<${Icon} name="chevron_right" /></a>`}>
    <div data-test="next-meal" data-version=${s.version}>
      <${MealBody} meal=${next.m} steps=${false} onePlate=${plan.meals.length === 1} />
      <${MealActions} date=${d} plan=${plan} index=${next.i} compact />
    </div>
  <//>`;
}

// ------------------------------------------------------------------ "I don't have these" → alternatives (+ the AI chef)
function PantryModal({ date, index = 0 }) {
  const s = useH();
  const plan = planFor(date || today());
  const meal = plan && plan.meals[index];
  const t = targetsNow(date) || {};
  const [missing, setMissing] = useState([]);
  const [text, setText] = useState(() => loadPantry().text || '');
  const [results, setResults] = useState(null);
  const [err, setErr] = useState('');
  const [chef, setChef] = useState({ busy: false, ideas: null, err: '', note: '' });
  const parsed = useMemo(() => parseIngredientListDetailed(text), [text]);
  if (!meal) return html`<${Modal} title="I don’t have these" onClose=${closeModal}><p class="muted">That meal isn’t in the plan any more.</p><//>`;
  const keep = (x) => x.id && INGREDIENT_BY_ID[x.id] && !INGREDIENT_BY_ID[x.id].staple && !INGREDIENT_BY_ID[x.id].minor;
  const own = [...new Map((meal.ingredients || []).filter(keep).map((x) => [x.id, x])).values()];
  const typed = text.trim().length > 0;
  const haveIds = typed ? parsed.ids : own.map((x) => x.id).filter((id) => !missing.includes(id));
  const slotInfo = (() => { try { return mealSlots(s.profile)[index]; } catch { return null; } })();
  const share = (slotInfo && slotInfo.share) || 0.3;
  const plate = (meal.items || []).length > 1;
  const toggle = (id) => { setMissing((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id])); setErr(''); };

  function find() {
    if (!missing.length && !parsed.ids.length) {
      setErr(typed
        ? 'None of those matched a food we know — try simpler names like “eggs, onion, bread”'
        : 'Tick what you don’t have, or type what you do have');
      return null;
    }
    setErr('');
    if (typed) savePantry({ ids: parsed.ids, text });
    let list = [];
    try {
      // The dish you're replacing only comes back when something in it can be swapped for what you have. Ideas follow that day's
      // diet (vegetarian on a no-non-veg day).
      list = suggestFromPantry({ have: haveIds, missing, slot: meal.slot, profile: s.profile, date: date || today(), tgts: t, limit: 7 })
        .filter((x) => x.recipeId !== meal.recipeId || x.swaps.length).slice(0, 6);
    } catch (e) { console.warn('[diet] pantry', e); }
    setResults(list);
    return list;
  }
  async function use(sug) {
    const oldMain = (meal.items && meal.items[0]) || meal;
    const item = plate ? itemFromSuggestion(sug, roundScale((oldMain.nutrition.kcal || sug.nutrition.kcal) / Math.max(1,
      sug.nutrition.kcal / (sug.scale || 1)))) : itemFromSuggestion(sug);
    try {
      await persist(date, { ...replaceMeal(plan, index, item), avoid: plan.avoid || [], swapped: plan.swapped || {} });
      closeModal();
      toast(`${meal.label}: ${item.name}`, { tone: 'success', icon: 'check_circle',
        action: { label: 'Undo', onClick: () => persist(date, plan).catch(() => {}) } });
    } catch { /* shown by the store */ }
  }
  async function askChef() {
    const haveNames = [...haveIds.map((id) => shortName(INGREDIENT_BY_ID[id].name).toLowerCase()), ...(typed ? parsed.unknown : [])];
    if (!haveNames.length) { setChef({ busy: false, ideas: null, err: 'Type a few things you have first — e.g. eggs, bread, onion', note: '' }); return; }
    if (s.mode !== 'cloud') {
      setChef({ busy: false, ideas: null, err: '',
        note: 'The AI chef works when you’re signed in to your own Artha. Here are ideas from the recipe book instead.' });
      find();
      return;
    }
    if (s.status && s.status.ai === false) {
      setChef({ busy: false, ideas: null, err: '', note: 'The AI chef isn’t switched on for this site yet. Here are ideas from the recipe book instead.' });
      find();
      return;
    }
    setChef({ busy: true, ideas: null, err: '', note: '' });
    const p = s.profile || {};
    try {
      const res = await healthApi({
        action: 'chef', have: haveNames, missing: missing.map((id) => shortName(INGREDIENT_BY_ID[id].name).toLowerCase()), slot: meal.slot,
          diet: dietOn(p, date || today()), jain: !!p.jain,
        targets: { kcal: Math.round((t.kcal || 2000) * share), protein: Math.round(((t.protein && t.protein.target) || 90) * share) },
        cuisine: p.cuisine || [], avoid: [...(p.allergies || []), ...(p.dislikes || [])], allergies: p.allergies || [],
          minutes: p.cookingTime === 'quick' ? 20 : undefined,
      });
      setChef({ busy: false, ideas: Array.isArray(res.ideas) ? res.ideas : [], err: '', note: res.note || '' });
    } catch (e) {
      setChef({ busy: false, ideas: null, err: (e && e.message) || 'The AI chef didn’t answer — please try again', note: '' });
    }
  }
  async function addIdea(idea) {
    try {
      await persist(date, { ...replaceMeal(plan, index, itemFromIdea(idea)), avoid: plan.avoid || [], swapped: plan.swapped || {} });
      closeModal();
      toast(`${meal.label}: ${idea.title}`, { tone: 'success', icon: 'check_circle',
        action: { label: 'Undo', onClick: () => persist(date, plan).catch(() => {}) } });
    } catch { /* shown by the store */ }
  }
  async function logIdea(idea) {
    try {
      await addFood({ date, meal: meal.slot, name: idea.title, food_id: null, qty: 1, unit: '1 serving', grams: null,
        kcal: Math.round(Number(idea.kcal) || 0), protein: r1(Number(idea.protein) || 0) ?? 0, carbs: null, fat: null, fiber: null, source: 'ai' });
      toast(`${idea.title} logged (AI estimate)`, { tone: 'success', icon: 'check_circle' });
    } catch { /* shown by the store */ }
  }

  return html`<${Modal} title="Swap what you don’t have" size="wide" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Close<//>`}>
    <div class="nu-pantry" data-test="pantry-modal">
      <p class="small muted">${meal.label} · ${meal.time} — <b class="ink">${meal.summary || meal.name}</b></p>
      <div class="mt-16">
        <div class="field-label nu-label">Which of these don’t you have?</div>
        <div class="nu-chipset mt-8" role="group" aria-label="Ingredients of this meal">
          ${own.map((x) => html`<button type="button" class=${cx('nu-pick', missing.includes(x.id) && 'miss')} aria-pressed=${missing.includes(x.id)}
            onClick=${() => toggle(x.id)} data-test="miss-chip">
            <${Icon} name=${missing.includes(x.id) ? 'close' : 'check'} />${shortName(x.name)}
          </button>`)}
        </div>
      </div>
      <${Field} class="mt-16" label="What do you have?" htmlFor="nu-have" error=${err}
        hint=${typed ? '' : 'Leave empty and we’ll assume you have the rest of this meal'}>
        <input id="nu-have" class="input" placeholder="eggs, bread, pyaz, dahi" value=${text} aria-invalid=${!!err} autocomplete="off"
          onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}
            onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} data-test="have-input" />
      <//>
      ${typed && (parsed.ids.length > 0 || parsed.unknown.length > 0) && html`<div class="nu-parsed">
        ${parsed.ids.map((id) => html`<span class="chip nu-have-chip"><${Icon} name="check" />${shortName(INGREDIENT_BY_ID[id].name)}</span>`)}
        ${parsed.unknown.length > 0 && html`<span class="field-error" role="alert"
          data-test="unknown-words">Didn’t recognise: ${parsed.unknown.join(', ')} — try another
          name${haveIds.length ? '; the AI chef can still use them' : ''}</span>`}
      </div>`}
      <div class="row wrap gap-8 mt-16">
        <${Button} icon="search" onClick=${find} data-test="pantry-find">Find alternatives<//>
        <${Button} variant="secondary" icon="auto_awesome" loading=${chef.busy} onClick=${askChef} data-test="ask-chef">Ask the AI chef<//>
      </div>

      ${results && html`<div class="mt-16" data-test="pantry-results">
        <div class="label mb-8">${results.length ? `You could make` : 'No good match'}</div>
        ${!results.length && html`<p class="small muted">Nothing in the recipe book fits — untick a few items, add more of what you have, or ask the
          AI chef.</p>`}
        <div class="nu-sugs">${results.map((x) => html`<div class="nu-sug" data-test="pantry-sug">
          <div class="row between gap-8 start">
            <div class="grow"><b>${x.displayName || x.name}</b><div class="xs muted">${x.portion}${x.minutes ? ` · ${x.minutes} min` : ''}</div></div>
            <${Badge} tone=${x.coverage >= 0.8 ? 'pos' : x.coverage >= 0.5 ? 'warn' : ''}>${Math.round(x.coverage * 100)}% at home<//>
          </div>
          <${MacroChips} n=${x.nutrition} compact />
          ${x.uses.length > 0 && html`<div class="small"><span class="muted">Uses:</span> ${x.uses.map(shortName).join(', ')}</div>`}
          ${x.swaps.length > 0 && html`<div class="nu-swaps">${x.swaps.map((w) => html`<span class="chip nu-swap">
            <${Icon} name="swap_horiz" />${shortName(w.from)} → ${shortName(w.to)}</span>`)}</div>`}
          ${x.stillNeed.length > 0 && html`<div class="small warn-text">Still need: ${x.stillNeed.map(shortName).join(', ')}</div>`}
          <div><${Button} size="sm" icon="check" onClick=${() => use(x)} data-test="pantry-use">Use this<//></div>
        </div>`)}</div>
      </div>`}

      ${(chef.err || chef.note || chef.ideas) && html`<div class="nu-chef mt-16" data-test="chef-box">
        <div class="row gap-8"><${Icon} name="auto_awesome" /><b>AI chef</b></div>
        ${chef.err && html`<span class="field-error mt-8" role="alert">${chef.err}</span>`}
        ${chef.note && !chef.ideas && html`<p class="small muted mt-8" data-test="chef-note">${chef.note}</p>`}
        ${chef.ideas && html`<div class="nu-sugs mt-8">${chef.ideas.map((idea) => html`<div class="nu-sug">
          <div class="row between gap-8 start"><b class="grow">${idea.title}</b>${idea.minutes && html`<span class="xs muted">${idea.minutes} min</span>`}</div>
          ${idea.why && html`<p class="small muted">${idea.why}</p>`}
          <div class="nu-macro-chips compact">
            <span class="nu-mc kcal"><b class="num">${fmtNum(idea.kcal)}</b> kcal</span>
            <span class="nu-mc prot"><b class="num">${fmtNum(idea.protein)} g</b> protein</span>
            <span class="badge info">AI estimate</span>
          </div>
          ${(idea.ingredients || []).length > 0 && html`<div class="small"><span class="muted">You need:</span> ${needText(idea)}</div>`}
          ${(idea.needs || []).length > 0 && html`<div class="small warn-text">Also needs: ${idea.needs.join(', ')}</div>`}
          ${(idea.steps || []).length > 0 && html`<details class="nu-more"><summary><${Icon} name="expand_more"
            class="nu-chev" />Steps</summary><ol class="nu-steps">${idea.steps.map((x) => html`<li>${x}</li>`)}</ol></details>`}
          <div class="row wrap gap-8"><${Button} size="sm" icon="check" onClick=${() => addIdea(idea)}>Add to plan<//><${Button} size="sm"
            variant="secondary" icon="add" onClick=${() => logIdea(idea)}>Log it<//></div>
        </div>`)}</div>`}
        ${chef.ideas && chef.note && html`<p class="xs muted mt-8">${chef.note}</p>`}
        <p class="xs muted mt-8">The AI chef gets only the ingredient names, your diet and what to avoid — sent to this site’s AI provider.</p>
      </div>`}
    </div>
  <//>`;
}

export const MODALS = { 'diet-pantry': PantryModal };

// For the food log and the coach: your pattern's meal labels without making a plan.
export function slotLabels(profile) {
  try { return mealSlots(profile || getH().profile); } catch { return []; }
}
