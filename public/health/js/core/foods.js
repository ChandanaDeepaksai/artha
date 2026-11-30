// Artha Health — food & recipe database and nutrition maths (pure, deterministic, Node-safe).
//
// Sources (per-100 g values, rounded; treat every number as an estimate — real foods vary ±10–20 %):
// - 'IFCT 2017': Longvah T, Ananthan R, Bhaskarachary K, Venkaiah K. Indian Food Composition Tables. National Institute of
//   Nutrition (ICMR-NIN), Hyderabad, 2017 — used for Indian cereals, pulses, flours and greens where available.
// - 'USDA': USDA FoodData Central (SR Legacy / Foundation Foods), fdc.nal.usda.gov — vegetables, fruit, nuts, eggs, meat, fish.
// - 'label': typical Indian pack labels (toned milk, curd, paneer, whey, soya chunks, roasted chana, masalas) — check your pack.
// Conventions: values are for the food as bought (raw / dry) unless the name says cooked. `carbs` is AVAILABLE carbohydrate
// (fibre listed separately, as IFCT reports it; fibre was subtracted from USDA totals). Recipes list RAW ingredient grams for
// ONE serving; nutrition is always computed from the ingredients (recipeNutrition), so scaling stays consistent.

import { ING_ROWS } from './food-data.js';
import { RECIPE_ROWS, RECIPE_FAMILIES } from './recipe-data.js';

const SRC = { I: 'IFCT 2017', U: 'USDA', L: 'label' };
export const DIET_RANK = { vegan: 0, veg: 1, egg: 2, nonveg: 3 };
const GROUP_DIET = { dairy: 'veg', egg: 'egg', meat: 'nonveg', fish: 'nonveg' };
const GROUP_ALLERGENS = { dairy: ['milk'], egg: ['egg'], fish: ['fish'], nut: ['tree_nut'] };

// ---------------------------------------------------------------- build tables

const parseUnits = (s) => {
  const units = String(s || '').split('|').filter(Boolean).map((p) => {
    const i = p.lastIndexOf(':');
    return { label: p.slice(0, i), g: Number(p.slice(i + 1)) };
  });
  if (!units.some((u) => u.label === '100 g')) units.push({ label: '100 g', g: 100 });
  return units;
};

function toIngredient([id, name, group, src, kcal, protein, carbs, fat, fiber, aliases = '', units = '', flags = '', allergens, diet]) {
  const d = diet || GROUP_DIET[group] || 'vegan';
  return {
    id, name, aliases: aliases ? aliases.split('|') : [], group,
    per100: { kcal, protein, carbs, fat, fiber },
    diet: d,
    allergens: allergens === '-' ? [] : allergens ? allergens.split(' ') : (GROUP_ALLERGENS[group] || []),
    staple: flags.includes('S'), minor: flags.includes('M'), jain: !flags.includes('N') && DIET_RANK[d] <= 1,
    units: parseUnits(units), source: SRC[src] || src,
  };
}

export const INGREDIENTS = ING_ROWS.map(toIngredient);
export const INGREDIENT_BY_ID = Object.fromEntries(INGREDIENTS.map((i) => [i.id, i]));

// Main protein source of a dish (largest protein contributor that isn't a grain/spice/oil/sweet/drink) and the words that
// describe the dish itself ("curry", "bhurji", "pulao" — not the protein or the carb), used to spot same-dish repeats in a day.
const NOT_PROTEIN_GROUPS = new Set(['grain', 'spice', 'oil', 'sweet', 'beverage', 'other']);
const PROTEIN_KIND = { chicken_thigh: 'chicken_breast', egg_white: 'egg', kala_chana: 'chana', chana_roasted: 'chana', moong_whole: 'moong_dal',
  milk_full: 'milk', skim_milk: 'milk', hung_curd: 'curd' };
const DISH_STOP = new Set(['with', 'and', 'rice', 'roti', 'rotis', 'chawal', 'toast', 'curd', 'chutney', 'plain', 'jain', 'bowl', 'the', 'veg',
  'vegetable', 'vegetables', 'masala', 'sabzi', 'style', 'fresh', 'thali', 'raita', 'glass', 'handful', 'cubes', 'two', 'small']);
const FAMILY_OF = {};
for (const [fam, ids] of Object.entries(RECIPE_FAMILIES || {})) for (const rid of ids) (FAMILY_OF[rid] || (FAMILY_OF[rid] = [])).push(fam);
function wordsOf(s) {
  const t = String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  return t.replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}
function dishInfo(name, ingredients) {
  let best = null;
  for (const x of ingredients) {
    const it = INGREDIENT_BY_ID[x.id];
    if (!it || it.staple || it.minor || NOT_PROTEIN_GROUPS.has(it.group)) continue;
    const p = (it.per100.protein * x.g) / 100;
    if (!best || p > best.p) best = { it, p };
  }
  const protein = best ? PROTEIN_KIND[best.it.id] || best.it.id : null;
  const pWords = new Set(best ? [best.it.name, best.it.id.replace(/_/g, ' '), ...best.it.aliases].flatMap(wordsOf) : []);
  return { protein, dishWords: [...new Set(wordsOf(name).filter((w) => w.length > 2 && !DISH_STOP.has(w) && !pWords.has(w)))] };
}

function toRecipe([id, name, meals, region, minutes, ings, serving, steps, tags, cooked]) {
  const ingredients = ings.split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
    const [iid, g] = p.split(/\s+/);
    return { id: iid, g: Number(g) };
  });
  const items = ingredients.map((x) => INGREDIENT_BY_ID[x.id]).filter(Boolean);
  const diet = items.reduce((d, it) => (DIET_RANK[it.diet] > DIET_RANK[d] ? it.diet : d), 'vegan');
  const allergens = [...new Set(items.flatMap((it) => it.allergens))];
  const { protein, dishWords } = dishInfo(name, ingredients);
  const families = FAMILY_OF[id] || [];
  return {
    id, name, meals: meals.split(' '), diet, protein, family: families[0] || null, families, dishWords,
    jain: DIET_RANK[diet] <= 1 && items.every((it) => it.jain), region, minutes,
    ingredients, serving, steps: steps.split(' | '), tags: tags ? tags.split(' ') : [], allergens, cooked: cooked || null,
    units: [{ label: '1 serving', g: cooked || ingredients.reduce((s, x) => s + x.g, 0) }, { label: '100 g', g: 100 }],
  };
}

export const RECIPES = RECIPE_ROWS.map(toRecipe);
/** Protein "kind" used for recipe.protein (chicken curry cut → chicken_breast, egg white → egg …). */
export const proteinKind = (id) => PROTEIN_KIND[id] || id;

/** Same dish for planning purposes: a shared family, or the same main protein plus a shared dish word ("curry", "bhurji"…). */
export function sameDish(a, b) {
  if (!a || !b) return false;
  if (a.id === b.id) return true;
  if ((a.families || []).some((f) => (b.families || []).includes(f))) return true;
  return !!a.protein && a.protein === b.protein && (a.dishWords || []).some((w) => (b.dishWords || []).includes(w));
}
export const RECIPE_BY_ID = Object.fromEntries(RECIPES.map((r) => [r.id, r]));
export const getIngredient = (id) => INGREDIENT_BY_ID[id] || null;
export const getRecipe = (id) => RECIPE_BY_ID[id] || null;

// ---------------------------------------------------------------- nutrition maths

const KEYS = ['kcal', 'protein', 'carbs', 'fat', 'fiber'];
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const zero = () => ({ kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, grams: 0 });
const roundN = (n) => ({
  kcal: Math.round(n.kcal), protein: r1(n.protein), carbs: r1(n.carbs), fat: r1(n.fat), fiber: r1(n.fiber), grams: Math.round(n.grams),
});

const baseCache = new Map();
function recipeBase(r) {
  const cached = RECIPE_BY_ID[r.id] === r ? baseCache.get(r.id) : null;
  if (cached) return cached;
  const out = zero();
  for (const { id, g } of r.ingredients || []) {
    const it = INGREDIENT_BY_ID[id];
    const grams = Number(g) || 0;
    out.grams += grams;
    if (!it) continue;
    for (const k of KEYS) out[k] += (it.per100[k] * grams) / 100;
  }
  if (RECIPE_BY_ID[r.id] === r) baseCache.set(r.id, out);
  return out;
}

/** Nutrition of a recipe (ONE serving × scale), computed from its raw ingredients. */
export function recipeNutrition(recipe, scale = 1) {
  const r = typeof recipe === 'string' ? RECIPE_BY_ID[recipe] : recipe;
  if (!r) return roundN(zero());
  const b = recipeBase(r);
  const s = isNum(scale) ? Number(scale) : 1;
  const out = {};
  for (const k of [...KEYS, 'grams']) out[k] = b[k] * s;
  return roundN(out);
}

function findUnit(item, unit) {
  if (!unit) return null;
  if (typeof unit === 'object' && isNum(unit.g)) return unit;
  const u = String(unit).trim().toLowerCase();
  if (['g', 'gm', 'gms', 'gram', 'grams', 'ml'].includes(u)) return { label: u, g: 1 };
  if (['kg', 'l', 'litre', 'liter'].includes(u)) return { label: u, g: 1000 };
  const list = item.units || [];
  if (u === 'serving' || u === 'servings') return list.find((x) => /serving/i.test(x.label)) || null;
  return list.find((x) => x.label.toLowerCase() === u) || list.find((x) => x.label.toLowerCase().startsWith(u)) || null;
}

/**
 * Nutrition for a logged amount. item = ingredient | recipe | custom { per100 } | { perServing: { kcal, …, grams? } } | id.
 * Ingredients: grams, or qty × unit (unit label from item.units, or 'g'/'ml'); qty alone means qty × 100 g.
 * Recipes: grams (of the cooked dish), or qty servings (unit '1 serving' / '100 g').
 */
export function nutritionFor(item, { grams, qty, unit } = {}) {
  const it = typeof item === 'string' ? (INGREDIENT_BY_ID[item] || RECIPE_BY_ID[item]) : item;
  if (!it) return roundN(zero());
  const q = isNum(qty) ? Number(qty) : 1;
  if (Array.isArray(it.ingredients)) {
    const servingG = it.cooked || recipeBase(it).grams || 1;
    let scale = q;
    if (isNum(grams)) scale = Number(grams) / servingG;
    else { const u = findUnit(it, unit); if (u) scale = (u.g / servingG) * q; }
    return { ...recipeNutrition(it, scale), grams: Math.round(servingG * scale) };
  }
  if (it.per100) {
    let g;
    if (isNum(grams)) g = Number(grams);
    else { const u = findUnit(it, unit); g = u ? u.g * q : 100 * q; }
    const out = { grams: g };
    for (const k of KEYS) out[k] = ((Number(it.per100[k]) || 0) * g) / 100;
    return roundN(out);
  }
  if (it.perServing) {
    const ps = it.perServing;
    const s = isNum(grams) && Number(ps.grams) > 0 ? Number(grams) / Number(ps.grams) : q;
    const out = { grams: isNum(grams) ? Number(grams) : (Number(ps.grams) || 0) * s };
    for (const k of KEYS) out[k] = (Number(ps[k]) || 0) * s;
    return roundN(out);
  }
  return roundN(zero());
}

/** Sum of food-log rows (each with kcal/protein/carbs/fat/fiber). */
export function dayTotals(rows) {
  const out = { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  for (const r of rows || []) for (const k of KEYS) out[k] += Number(r && r[k]) || 0;
  return { kcal: Math.round(out.kcal), protein: r1(out.protein), carbs: r1(out.carbs), fat: r1(out.fat), fiber: r1(out.fiber) };
}

// ---------------------------------------------------------------- names, search, diet & allergy helpers

export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();

export function editDistance(a, b, max = 3) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

const keysOf = (x) => [x.name, x.id.replace(/_/g, ' '), ...(x.aliases || [])].map(norm).filter(Boolean);
// Search keys with weights: the name and id rank above aliases ("dal" → Dal chawal before an obscure regional alias).
const weightedKeys = (x) => [[norm(x.name), 1], [norm(x.id.replace(/_/g, ' ')), 1], ...(x.aliases || []).map((a) => [norm(a), 0.9])].filter((k) => k[0]);
let ingKeyIndex = null;
function ingIndex() {
  if (ingKeyIndex) return ingKeyIndex;
  const exact = new Map();
  const all = [];
  for (const it of INGREDIENTS) {
    for (const k of keysOf(it)) {
      if (!exact.has(k)) exact.set(k, it.id);
      all.push([k, it.id]);
    }
    // "Onion" also matches "onions"; names with brackets also match their head ("Paneer", "Tofu").
    const head = norm(it.name.replace(/\(.*?\)/g, ''));
    if (head && !exact.has(head)) exact.set(head, it.id);
  }
  ingKeyIndex = { exact, all };
  return ingKeyIndex;
}

const FILLER = new RegExp('\\b(\\d+(\\.\\d+)?|g|gm|gms|grams?|kg|ml|l|litres?|liters?|cups?|tbsp|tsp|pcs?|pieces?|packets?|pack|dozen|bunch|' +
  'some|few|little|fresh|chopped|sliced|a|an|of|the|bit|lot|lots|kilo|half|one|two|three|four|five)\\b', 'g');
function singulars(t) {
  const out = [];
  if (t.endsWith('ies')) out.push(t.slice(0, -3) + 'y', t.slice(0, -3) + 'i');
  if (t.endsWith('oes')) out.push(t.slice(0, -2));
  if (t.endsWith('es')) out.push(t.slice(0, -2));
  if (t.endsWith('s') && !t.endsWith('ss')) out.push(t.slice(0, -1));
  return out;
}

/** Best ingredient id for a free-text name ("eggs", "pyaz", "tamatr", "brown bread") or null. */
export function matchIngredient(text) {
  const raw = norm(text);
  if (!raw) return null;
  const t = raw.replace(FILLER, ' ').replace(/\s+/g, ' ').trim() || raw;
  const { exact, all } = ingIndex();
  if (exact.has(t)) return exact.get(t);
  if (INGREDIENT_BY_ID[t.replace(/ /g, '_')]) return t.replace(/ /g, '_');
  const words = t.split(' ');
  for (const s of singulars(t)) if (exact.has(s)) return exact.get(s);
  if (words.length > 1) {
    const last = words[words.length - 1];
    for (const s of [last, ...singulars(last)]) if (exact.has(words.slice(0, -1).concat(s).join(' '))) return exact.get(words.slice(0, -1).concat(s).join(' '));
    // longest known key contained as whole words ("whole wheat brown bread" → "brown bread")
    let best = null;
    for (const [k, id] of all) if (k.includes(' ') || k.length >= 4) {
      if ((' ' + t + ' ').includes(' ' + k + ' ') && (!best || k.length > best[0].length)) best = [k, id];
    }
    if (best) return best[1];
  }
  const max = t.length >= 7 ? 2 : t.length >= 4 ? 1 : 0;
  if (!max) return null;
  let best = null;
  for (const [k, id] of all) {
    const d = editDistance(t, k, max);
    if (d <= max && (!best || d < best[0] || (d === best[0] && k.length < best[1].length))) best = [d, k, id];
  }
  return best ? best[2] : null;
}

/** Can someone on `userDiet` eat something tagged `itemDiet`? (vegan ⊂ veg ⊂ egg ⊂ nonveg) */
export function dietAllows(userDiet, itemDiet) {
  const u = DIET_RANK[userDiet];
  if (u === undefined) return true;
  return (DIET_RANK[itemDiet] ?? 0) <= u;
}

const ALLERGEN_WORDS = {
  milk: ['milk', 'dairy', 'lactose', 'casein', 'whey', 'doodh'], egg: ['egg', 'eggs', 'anda'],
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'nut', 'nuts'],
  tree_nut: ['tree nut', 'tree nuts', 'nut', 'nuts', 'almond', 'almonds', 'cashew', 'cashews', 'walnut', 'pistachio', 'kaju', 'badam'],
  gluten: ['gluten', 'wheat', 'celiac', 'coeliac', 'maida', 'atta'], soy: ['soy', 'soya', 'soybean', 'soyabean'],
  fish: ['fish', 'seafood'], shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'crab', 'lobster', 'seafood'],
  sesame: ['sesame', 'til', 'gingelly'], mustard: ['mustard', 'sarson', 'rai'],
};

/** { allergens: Set<key>, ids: Set<ingredient id> } blocked for these allergy / dislike words. */
export function blockSet(allergies = [], dislikes = []) {
  const allergens = new Set();
  const ids = new Set();
  for (const a of allergies || []) {
    const t = norm(a);
    if (!t) continue;
    let hit = false;
    for (const [key, words] of Object.entries(ALLERGEN_WORDS)) if (words.includes(t) || key === t.replace(/ /g, '_')) { allergens.add(key); hit = true; }
    const id = matchIngredient(t);
    if (id) ids.add(id);
    else if (!hit) for (const it of INGREDIENTS) if (keysOf(it).some((k) => k.includes(t) && t.length >= 4)) ids.add(it.id);
  }
  for (const d of dislikes || []) {
    const id = matchIngredient(d);
    if (id) ids.add(id);
  }
  return { allergens, ids };
}

export const ingredientBlocked = (id, block) => {
  const it = INGREDIENT_BY_ID[id];
  return !!block && (block.ids.has(id) || (!!it && it.allergens.some((a) => block.allergens.has(a))));
};

// ---------------------------------------------------------------- the day's diet (no-non-veg days)
// Many non-vegetarians in India skip meat, chicken and fish on set weekdays (often Tuesday, Thursday or Saturday):
// profile.nonvegDays = weekday numbers (0 = Sunday … 6 = Saturday), profile.eggsOnVegDays = eggs are still fine on them.

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Weekdays in the order Indian calendars print them (Monday first). */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Weekday of a 'YYYY-MM-DD' date (0 = Sunday … 6 = Saturday), worked out from the date itself (UTC) — never the device clock. */
export function weekdayOf(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date || ''));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d.getUTCDay();
}

/** profile.nonvegDays cleaned up: unique weekday numbers 0–6, ascending. */
export function nonvegDaysOf(profile) {
  const raw = profile && Array.isArray(profile.nonvegDays) ? profile.nonvegDays : [];
  const num = (x) => (typeof x === 'number' || (typeof x === 'string' && x.trim() !== '') ? Number(x) : NaN);
  return [...new Set(raw.map(num).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort((a, b) => a - b);
}

/** Is `date` one of a non-vegetarian's no-non-veg days? */
export function isVegDay(profile, date) {
  const p = profile || {};
  if (p.diet !== 'nonveg') return false;
  const wd = weekdayOf(date);
  return wd !== null && nonvegDaysOf(p).includes(wd);
}

/** The diet that applies on `date`: on a no-non-veg day a non-vegetarian eats vegetarian ('egg' if eggs are fine), else profile.diet. */
export function dietOn(profile, date) {
  const p = profile || {};
  if (!isVegDay(p, date)) return p.diet;
  return p.eggsOnVegDays ? 'egg' : 'veg';
}

/** The profile as it applies on `date` (diet = that day's diet) — what planners and suggestions for that day should use. */
export function profileOn(profile, date) {
  return { ...(profile || {}), diet: dietOn(profile, date) };
}

const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} & ${xs[xs.length - 1]}` : xs[0] || '');
/** Plain-words summary of how someone eats: 'Vegetarian + eggs', 'Vegan · Jain', 'Non-vegetarian · veg on Tue & Sat' ('' if not set). */
export function dietSummary(profile) {
  const p = profile || {};
  const jain = !!p.jain;
  if (p.diet === 'vegan') return jain ? 'Vegan · Jain' : 'Vegan';
  // Jain meals are always vegetarian without eggs (older profiles could pair Jain with eggs or non-veg; plans never did).
  if (p.diet === 'veg' || (jain && (p.diet === 'egg' || p.diet === 'nonveg'))) return jain ? 'Vegetarian · Jain' : 'Vegetarian';
  if (p.diet === 'egg') return 'Vegetarian + eggs';
  if (p.diet !== 'nonveg') return '';
  const days = nonvegDaysOf(p);
  if (!days.length) return 'Non-vegetarian';
  const when = days.length === 7 ? 'every day' : `on ${andList(WEEK_ORDER.filter((d) => days.includes(d)).map((d) => WEEKDAYS_SHORT[d]))}`;
  return `Non-vegetarian · veg ${when}${p.eggsOnVegDays ? ' (eggs OK)' : ''}`;
}

/** Does a recipe fit the profile (diet, Jain, allergies, dislikes)? */
export function recipeAllowed(recipe, profile = {}, block = blockSet(profile.allergies, profile.dislikes)) {
  if (!recipe) return false;
  if (!dietAllows(profile.diet, recipe.diet)) return false;
  if (profile.jain && !recipe.jain) return false;
  return !recipe.ingredients.some((x) => ingredientBlocked(x.id, block));
}

const searchKeys = new Map();
function scoreKeys(keys, q, qWords) {
  let best = 0;
  for (const [k, w] of keys) {
    let s = 0;
    if (k === q) s = 100;
    else if (k.startsWith(q)) s = 85 - Math.min(10, k.length - q.length);
    else if (k.split(' ').some((x) => x.startsWith(q))) s = 70;
    else if (qWords.length > 1 && qWords.every((x) => k.split(' ').some((kw) => kw.startsWith(x)))) s = 65;
    else if (q.length >= 3 && k.includes(q)) s = 50;
    else if (q.length >= 4) {
      const max = q.length >= 7 ? 2 : 1;
      if (editDistance(q, k, max) <= max || k.split(' ').some((x) => editDistance(q, x, max) <= max)) s = 35;
    }
    best = Math.max(best, s * w);
  }
  return best;
}

/** Food search across ingredients and recipes (aliases, Hindi names, small typos). */
export function searchFoods(query, { limit = 20, diet } = {}) {
  const q = norm(query);
  if (!q) return [];
  const qWords = q.split(' ');
  const hits = [];
  const consider = (kind, x) => {
    if (diet && !dietAllows(diet, x.diet)) return;
    const key = kind + ':' + x.id;
    if (!searchKeys.has(key)) searchKeys.set(key, weightedKeys(x));
    let s = scoreKeys(searchKeys.get(key), q, qWords);
    if (!s) return;
    if (kind === 'ingredient' && (x.staple || x.minor)) s -= 8;
    hits.push({ s, kind, x });
  };
  for (const r of RECIPES) consider('recipe', r);
  for (const it of INGREDIENTS) consider('ingredient', it);
  hits.sort((a, b) => b.s - a.s || a.x.name.length - b.x.name.length || a.x.name.localeCompare(b.x.name));
  return hits.slice(0, limit).map(({ kind, x }) => {
    if (kind === 'recipe') {
      const n = recipeNutrition(x);
      return { kind, id: x.id, name: x.name, sub: `${x.serving} · ${n.kcal} kcal · ${n.protein} g protein`, units: x.units, ref: x };
    }
    return { kind, id: x.id, name: x.name, sub: `${x.per100.kcal} kcal · ${x.per100.protein} g protein per 100 g`, units: x.units, ref: x };
  });
}

// ---------------------------------------------------------------- shared meal helpers (planner + pantry)

export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const MEAL_SPLIT = { breakfast: 0.25, lunch: 0.35, dinner: 0.30, snack: 0.10 };
export const SCALE_MIN = 0.5;
export const SCALE_MAX = 2;

/** Share of the day's calories for `slot`, renormalised over the slots actually planned. */
export function slotShare(slot, slots = MEAL_SLOTS) {
  const total = slots.reduce((s, x) => s + (MEAL_SPLIT[x] || 0), 0) || 1;
  return (MEAL_SPLIT[slot] || 0) / total;
}

export const roundScale = (s) => Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round((Number(s) || 1) * 4) / 4));

const FRAC = { 0.25: '¼', 0.5: '½', 0.75: '¾' };
/** 1.5 → '1½', 0.25 → '¼', 2 → '2'. */
export function fmtQty(x) {
  const r = Math.round(Number(x) * 4) / 4;
  const w = Math.floor(r);
  const f = r - w;
  return (w || !f ? String(w) : '') + (FRAC[f] || '');
}

const COUNTABLE = new RegExp('^(egg|roti|idli|dosa|paratha|chilla|slice|scoop|glass|cup|bowl|piece|banana|apple|toast|uttapam|thepla|puri|' +
  'chapati|plate|sandwich|fillet|cutlet|tikka|wrap|roll|ball|bhakri|litti)$');
/** Scales the numbers in a serving text: ('2 idlis + 1 katori sambar', 1.5) → '3 idlis + 1½ katori sambar'. */
export function scaleServing(serving, scale) {
  const s = Number(scale) || 1;
  if (Math.abs(s - 1) < 0.01 || !serving) return serving || '';
  const UNI = { '¼': 0.25, '½': 0.5, '¾': 0.75 };
  const val = (t) => (/[¼½¾]$/.test(t) ? Number(t.slice(0, -1) || 0) + UNI[t.slice(-1)] : Number(t));
  return String(serving).replace(/(\d+(?:\.\d+)?[¼½¾]?|[¼½¾])(-|\s*)(g\b|ml\b)?(\s*)([A-Za-z]+)?/g, (m, t, sep, unit, sp, word) => {
    const n = val(t);
    const v = n * s;
    if (unit) return `${Math.round(v / 5) * 5}${sep}${unit}${sp}${word || ''}`;
    let w = word || '';
    if (w && v <= 1 && n > 1 && /(ss)es$/.test(w)) w = w.slice(0, -2);
    else if (w && v <= 1 && n > 1 && /[^s]s$/.test(w)) w = w.slice(0, -1);
    else if (w && v > 1 && n <= 1 && COUNTABLE.test(w.toLowerCase())) w += /(s|sh|ch)$/i.test(w) ? 'es' : 's';
    return `${fmtQty(v)}${sep}${sp}${w}`;
  });
}

/** Human portion text: '1½ servings: 3 idlis + 1½ katori sambar'. */
export function portionText(recipe, scale = 1) {
  const s = Number(scale) || 1;
  const head = `${fmtQty(s)} serving${Math.abs(s - 1) < 0.01 || s < 1 ? '' : 's'}`;
  return recipe && recipe.serving ? `${head}: ${scaleServing(recipe.serving, s)}` : head;
}

const FOOD_ESTIMATES = [
  [/whey|protein\s*shake|protein\s*bar/i, { serving: '1 scoop / bar', kcal: 140, protein: 24, carbs: 6, fat: 2.5, fiber: 1, label: 'Protein supplement estimate' }],
  [/chicken.*biryani|mutton.*biryani/i, { serving: '1 plate', kcal: 650, protein: 30, carbs: 74, fat: 24, fiber: 3, label: 'Non-veg biryani estimate' }],
  [/biryani|pulao|fried\s*rice/i, { serving: '1 plate', kcal: 440, protein: 12, carbs: 68, fat: 13, fiber: 4, label: 'Rice dish estimate' }],
  [/chicken|tandoori|grilled\s*fish|fish\s*fry|prawns|mutton/i, { serving: '150 g serving', kcal: 290, protein: 32, carbs: 6, fat: 14, fiber: 1, label: 'Meat / fish dish estimate' }],
  [/paneer|tofu|soya/i, { serving: '1 katori / serving', kcal: 320, protein: 18, carbs: 14, fat: 20, fiber: 3, label: 'Paneer / soya dish estimate' }],
  [/egg|omelette|omlette|bhurji|anda/i, { serving: '2 eggs', kcal: 190, protein: 13, carbs: 2, fat: 14, fiber: 0, label: 'Egg dish estimate' }],
  [/momo|momos|dimsum|dumpling/i, { serving: '6 pieces', kcal: 290, protein: 11, carbs: 42, fat: 8, fiber: 3, label: 'Steamed momos estimate' }],
  [/dosa|uttapam|pesarattu|chilla/i, { serving: '1 piece', kcal: 210, protein: 6, carbs: 32, fat: 6, fiber: 3, label: 'South Indian / chilla estimate' }],
  [/paratha|kulcha|naan|bhature/i, { serving: '1 piece', kcal: 260, protein: 6, carbs: 36, fat: 10, fiber: 3, label: 'Stuffed flatbread estimate' }],
  [/roti|chapati|phulka|bhakri/i, { serving: '2 pieces', kcal: 200, protein: 6, carbs: 38, fat: 3, fiber: 5, label: 'Flatbread estimate' }],
  [/dal|sambar|rajma|chole|kadhi|curry|sabzi|subzi/i, { serving: '1 katori', kcal: 190, protein: 9, carbs: 24, fat: 6, fiber: 5, label: 'Indian curry / dal estimate' }],
  [/pizza/i, { serving: '2 slices', kcal: 520, protein: 20, carbs: 60, fat: 22, fiber: 3, label: 'Pizza estimate' }],
  [/burger|shawarma|wrap|roll|sandwich/i, { serving: '1 piece', kcal: 390, protein: 16, carbs: 44, fat: 16, fiber: 4, label: 'Wrap / burger / sandwich estimate' }],
  [/noodles|pasta|maggi|ramen/i, { serving: '1 bowl', kcal: 360, protein: 10, carbs: 56, fat: 11, fiber: 3, label: 'Noodles / pasta estimate' }],
  [/salad|sprouts|chaat/i, { serving: '1 bowl', kcal: 170, protein: 8, carbs: 24, fat: 4, fiber: 6, label: 'Salad / chaat estimate' }],
  [/oats|muesli|granola|porridge|poha|upma/i, { serving: '1 bowl', kcal: 300, protein: 10, carbs: 48, fat: 7, fiber: 6, label: 'Breakfast bowl estimate' }],
  [/smoothie|shake|lassi|milkshake/i, { serving: '1 glass', kcal: 240, protein: 9, carbs: 34, fat: 7, fiber: 2, label: 'Smoothie / lassi estimate' }],
  [/chai|tea|coffee|latte|cappuccino/i, { serving: '1 cup', kcal: 95, protein: 3, carbs: 11, fat: 4, fiber: 0, label: 'Tea / coffee estimate' }],
  [/sweet|mithai|ladoo|laddu|gulab|halwa|barfi|jalebi|cake|brownie|ice\s*cream|pastry|cookie|chocolate/i, { serving: '1 serving', kcal: 240, protein: 3, carbs: 34, fat: 10, fiber: 1, label: 'Dessert / sweet estimate' }],
  [/samosa|pakora|vada|kachori|fries|chips|namkeen/i, { serving: '1 serving', kcal: 270, protein: 5, carbs: 32, fat: 14, fiber: 3, label: 'Fried snack estimate' }],
];

/** Best-effort macro estimate for an unlisted food name (returns { serving, kcal, protein, carbs, fat, fiber, label } or null). */
export function estimateFoodMacros(name) {
  const s = String(name || '').trim();
  if (s.length < 3) return null;
  for (const [re, est] of FOOD_ESTIMATES) if (re.test(s)) return { ...est };
  return null;
}
