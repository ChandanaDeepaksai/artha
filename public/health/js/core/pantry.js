// Artha Health — "I don't have X, I have Y": substitutes, free-text ingredient parsing, pantry-based recipe suggestions and the
// meal-pattern slots shared with the planner (pure, deterministic, Node-safe).
import {
  INGREDIENT_BY_ID, RECIPES, recipeNutrition, recipeAllowed, blockSet, ingredientBlocked, matchIngredient, dietAllows, norm,
  roundScale, portionText, proteinKind, profileOn,
} from './foods.js';

// Swap groups: [basis, ...ids]. basis = how grams convert: 'protein' (same protein), 'kcal' (same energy), 'weight' (1:1).
// A trailing '>' makes the group one-way (only the first id gets the others). Ids not in the database are ignored.
const GROUPS = [
  ['protein', 'egg_white', 'egg'],
  ['protein', 'paneer', 'tofu', 'soya_chunks'],
  ['protein>', 'paneer', 'chana'], ['protein>', 'tofu', 'chana'], ['protein>', 'soya_chunks', 'chana'],
  ['protein', 'chicken_breast', 'fish', 'egg', 'prawns', 'chicken_thigh', 'mutton'],
  ['protein', 'egg', 'paneer', 'tofu'],
  ['protein', 'whey', 'plant_protein', 'skim_milk_powder', 'greek_yogurt'],
  ['protein', 'greek_yogurt', 'hung_curd', 'curd', 'paneer'],
  ['kcal', 'rice', 'brown_rice', 'millet', 'quinoa', 'dalia', 'jowar', 'ragi'],
  ['kcal', 'atta', 'multigrain_atta', 'jowar_atta', 'bajra_atta', 'ragi_flour'],
  ['kcal', 'oats', 'dalia', 'poha', 'sooji'],
  ['kcal', 'poha', 'oats', 'sooji', 'dalia'],
  ['kcal', 'sooji', 'dalia', 'oats', 'poha'],
  ['kcal', 'bread_brown', 'bread_white', 'multigrain_bread'],
  ['weight', 'curd', 'greek_yogurt', 'buttermilk', 'hung_curd', 'soy_curd'],
  ['weight', 'milk', 'soy_milk', 'almond_milk', 'oat_milk'],
  ['weight', 'spinach', 'methi', 'amaranth', 'mustard_greens', 'bathua', 'cabbage'],
  ['weight', 'toor_dal', 'moong_dal', 'masoor_dal', 'chana_dal', 'urad_dal'],
  ['weight', 'rajma', 'chana', 'lobia', 'kala_chana', 'moong_whole'],
  ['weight', 'moong_whole', 'moth', 'kala_chana', 'chana'],
  ['weight', 'potato', 'sweet_potato', 'raw_banana', 'arbi'],
  ['weight', 'mixed_veg', 'beans', 'carrot', 'peas', 'cauliflower', 'cabbage', 'capsicum', 'lauki'],
  ['weight', 'peas', 'beans', 'corn', 'mixed_veg'],
  ['weight', 'cauliflower', 'broccoli', 'cabbage'],
  ['weight', 'capsicum', 'zucchini', 'beans', 'mixed_veg'],
  ['weight', 'tomato', 'tomato_puree'],
  ['weight', 'onion', 'spring_onion', 'shallots'],
  ['weight', 'cucumber', 'carrot', 'tomato'],
  ['kcal', 'peanuts', 'almonds', 'cashews', 'walnuts', 'pumpkin_seeds', 'sesame'],
  ['kcal', 'coconut', 'chana_roasted', 'peanuts'],
  ['weight', 'banana', 'apple', 'papaya', 'guava', 'orange', 'pear', 'mango', 'pomegranate'],
  ['kcal', 'ghee', 'butter', 'oil'],
  ['weight', 'lemon', 'amchur', 'tamarind'],
];

export const SUBSTITUTES = {};
const BASIS = {};
for (const [kind, ...ids] of GROUPS) {
  const known = ids.filter((id) => INGREDIENT_BY_ID[id]);
  const basis = kind.replace('>', '');
  for (const a of kind.endsWith('>') ? known.slice(0, 1) : known) {
    const list = SUBSTITUTES[a] || (SUBSTITUTES[a] = []);
    for (const b of known) if (b !== a && !list.includes(b)) { list.push(b); BASIS[a + '>' + b] = basis; }
  }
}

/** Grams of `to` that replace `g` grams of `from` (same protein, same energy or same weight, by swap group). */
export function swapGrams(from, to, g) {
  const a = INGREDIENT_BY_ID[from];
  const b = INGREDIENT_BY_ID[to];
  const basis = BASIS[from + '>' + to] || 'weight';
  if (!a || !b) return g;
  let ratio = 1;
  if (basis === 'protein' && a.per100.protein > 0 && b.per100.protein > 0) ratio = a.per100.protein / b.per100.protein;
  else if (basis === 'kcal' && a.per100.kcal > 0 && b.per100.kcal > 0) ratio = a.per100.kcal / b.per100.kcal;
  ratio = Math.min(4, Math.max(0.25, ratio));
  return Math.round(g * ratio);
}

const SPLIT_RE = /[,;\n/+&]|\band\b|\baur\b|\bwith\b/i;
/** Free text → { ids, unknown }: "eggs, bread, pyaz, dahi and tamatr" → ids ['egg','bread_brown','onion','curd','tomato']. */
export function parseIngredientListDetailed(text) {
  const ids = [];
  const unknown = [];
  for (const tok of String(text || '').split(SPLIT_RE)) {
    const t = tok.trim();
    if (!norm(t)) continue;
    const id = matchIngredient(t);
    if (id) { if (!ids.includes(id)) ids.push(id); } else unknown.push(t);
  }
  return { ids, unknown };
}

/** Free text → ingredient ids (fuzzy names, Hindi/regional aliases, plurals, small typos). */
export function parseIngredientList(text) {
  return parseIngredientListDetailed(text).ids;
}

const toIds = (list) => {
  const arr = Array.isArray(list) ? list : typeof list === 'string' ? parseIngredientList(list) : [];
  return [...new Set(arr.map((x) => (INGREDIENT_BY_ID[x] ? x : matchIngredient(x))).filter(Boolean))];
};

// ---------------------------------------------------------------- meal pattern (shared with the planner)

const SPLITS = { 1: [1], 2: [0.45, 0.55], 3: [0.25, 0.4, 0.35], 4: [0.25, 0.35, 0.1, 0.3], 5: [0.2, 0.1, 0.3, 0.1, 0.3], 6: [0.2, 0.1, 0.25, 0.1, 0.25, 0.1] };
const KINDS = {
  3: ['breakfast', 'lunch', 'dinner'], 4: ['breakfast', 'lunch', 'snack', 'dinner'], 5: ['breakfast', 'snack', 'lunch', 'snack', 'dinner'],
  6: ['breakfast', 'snack', 'lunch', 'snack', 'dinner', 'snack'],
};
const toMin = (s, d) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  return m ? Math.min(1439, Number(m[1]) * 60 + Number(m[2])) : d;
};
const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const snackLabel = (m) => (m < 720 ? 'Mid-morning snack' : m < 960 ? 'Afternoon snack' : m < 1140 ? 'Evening snack' : 'Bedtime snack');

/** The day's meal slots for the profile: [{ slot, label, time, share }] — exactly mealsPerDay (1–6) entries inside eatingWindow. */
export function mealSlots(profile = {}) {
  const p = profile || {};
  const n = Math.min(6, Math.max(1, Math.round(Number(p.mealsPerDay) || 3)));
  const win = p.eatingWindow || {};
  let from = toMin(win.from, 480);
  let to = toMin(win.to, 1260);
  if (to - from < 60) { from = 480; to = 1260; }
  const span = to - from;
  const q15 = (m) => Math.min(to, Math.max(from, Math.round(m / 15) * 15));
  let times;
  if (n === 1) times = [q15(to <= 960 ? from + span / 2 : Math.max(from, to - 90))];
  else {
    const first = from + Math.min(30, span / 8);
    const last = to - Math.min(n >= 6 ? 30 : 60, span / 8);
    times = Array.from({ length: n }, (_, i) => q15(first + ((last - first) * i) / (n - 1)));
  }
  let kinds;
  if (n === 1) kinds = [times[0] < 960 ? 'lunch' : 'dinner'];
  else if (n === 2) kinds = [times[0] < 630 ? 'breakfast' : 'lunch', 'dinner'];
  else kinds = KINDS[n];
  return kinds.map((slot, i) => ({
    slot, time: hhmm(times[i]), share: SPLITS[n][i],
    label: n === 1 ? 'Your one meal' : n === 2 ? `Meal ${i + 1} of 2` : slot === 'snack' ? snackLabel(times[i]) : LABEL[slot],
  }));
}

/** Calorie share of a slot for this profile (first matching slot). */
export function slotShareFor(slot, profile = {}) {
  const s = mealSlots(profile).find((x) => x.slot === slot);
  return s ? s.share : slot === 'snack' ? 0.1 : 0.3;
}

// ---------------------------------------------------------------- suggestions from what's at home

/**
 * Recipes the user can make with `have` (staples assumed). Never needs anything in `missing` unless a substitute from `have`
 * exists (minor aromatics like garlic or coriander are simply skipped). Scaled to the slot's calorie share, protein kept close.
 */
const PROTEIN_GROUPS = new Set(['dairy', 'egg', 'meat', 'fish', 'pulse', 'nut', 'supplement']);
const shortWord = (id) => {
  const it = INGREDIENT_BY_ID[id];
  return it ? it.name.replace(/\s*\(.*?\)\s*/g, ' ').trim().split(/[\s/]+/)[0] : String(id);
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What you'd actually cook after swapping a dish's main protein: ('Chicken curry with rice', chicken → egg) → 'Egg curry with rice (instead of chicken)'. */
export function swappedName(name, fromId, toId) {
  const it = INGREDIENT_BY_ID[fromId];
  const from = shortWord(fromId);
  const to = shortWord(toId);
  for (const w of [...new Set([from, ...(it ? it.aliases : [])])].filter((x) => x && !x.includes(' '))) {
    const m = new RegExp(`\\b${escapeRe(w)}\\b`, 'i').exec(name);
    if (!m) continue;
    const word = m[0][0] === m[0][0].toUpperCase() ? to[0].toUpperCase() + to.slice(1).toLowerCase() : to.toLowerCase();
    return `${name.slice(0, m.index)}${word}${name.slice(m.index + m[0].length)} (instead of ${from.toLowerCase()})`;
  }
  return `${name} (${to.toLowerCase()} instead of ${from.toLowerCase()})`;
}

/** `date` (optional): ideas follow that day's diet — vegetarian on a non-vegetarian's no-non-veg days. */
export function suggestFromPantry({ have = [], missing = [], slot, profile, tgts, limit = 6, date = null } = {}) {
  const prof = date ? profileOn(profile, date) : profile || {};
  const haveSet = new Set(toIds(have));
  const missSet = new Set(toIds(missing));
  for (const id of missSet) haveSet.delete(id);
  const block = blockSet(prof.allergies, prof.dislikes);
  const okIng = (id) => {
    const it = INGREDIENT_BY_ID[id];
    return it && dietAllows(prof.diet, it.diet) && !ingredientBlocked(id, block) && (!prof.jain || it.jain);
  };
  const kcalT = (tgts && Number(tgts.kcal)) || 2000;
  const protT = (tgts && (tgts.protein && typeof tgts.protein === 'object' ? tgts.protein.target : tgts.protein)) || 90;
  const share = slot ? slotShareFor(slot, prof) : 0.3;
  const slotKcal = kcalT * share;
  const slotProt = protT * share;
  const haveKinds = new Set([...haveSet].map(proteinKind));
  const missKinds = new Set([...missSet].map(proteinKind));
  const out = [];
  for (const r of RECIPES) {
    const inSlot = !slot || r.meals.includes(slot);
    const quickSnack = slot === 'snack' && r.meals.includes('breakfast') && r.tags.includes('quick');
    const eggAnyTime = (slot === 'lunch' || slot === 'dinner') && r.protein === 'egg' && r.meals.includes('breakfast'); // eggs are fine at any meal
    if (!inSlot && !quickSnack && !eggAnyTime) continue;
    if (!recipeAllowed(r, prof, block) || (r.tags.includes('side') && slot !== 'snack')) continue;
    const uses = [], swaps = [], stillNeed = [], optional = [], skipped = [], ings = [];
    let blocked = false;
    for (const x of r.ingredients) {
      const it = INGREDIENT_BY_ID[x.id];
      if (!it) continue;
      if (it.staple && !missSet.has(x.id)) { ings.push(x); continue; }
      if (haveSet.has(x.id)) { uses.push(it.name); ings.push(x); continue; }
      const sub = (SUBSTITUTES[x.id] || []).find((s) => haveSet.has(s) && okIng(s));
      if (sub) {
        swaps.push({ from: it.name, to: INGREDIENT_BY_ID[sub].name, fromId: x.id, toId: sub });
        ings.push({ id: sub, g: swapGrams(x.id, sub, x.g) });
        continue;
      }
      if (missSet.has(x.id)) {
        if (it.minor || it.staple) { skipped.push(it.name); continue; }
        blocked = true;
        break;
      }
      if (it.minor) { optional.push(it.name); ings.push(x); continue; }
      stillNeed.push(it.name);
      ings.push(x);
    }
    if (blocked) continue;
    const got = uses.length + swaps.length;
    if (haveSet.size && !got) continue;
    const coverage = got + stillNeed.length ? got / (got + stillNeed.length) : 1;
    const variant = { ...r, id: r.id + '~pantry', ingredients: ings };
    const base = recipeNutrition(variant, 1);
    if (!inSlot && !quickSnack && (coverage < 0.75 || base.kcal * 2 < slotKcal * 0.5)) continue; // a breakfast egg dish must be a real meal
    const scale = roundScale(base.kcal > 0 ? slotKcal / base.kcal : 1);
    const n = recipeNutrition(variant, scale);
    // The dish's defining protein: something you have (best), swapped for something you have (the name changes), or still to buy.
    const mainSwap = r.protein ? swaps.find((w) => proteinKind(w.fromId) === r.protein && proteinKind(w.toId) !== r.protein) || null : null;
    const mainIng = r.protein && INGREDIENT_BY_ID[r.protein];
    const realProtein = !!mainIng && PROTEIN_GROUPS.has(mainIng.group); // a salad's "main protein" (tomato…) doesn't count
    const mainStatus = !realProtein ? null : mainSwap ? 'swapped' : haveKinds.has(r.protein) ? 'have' : 'need';
    const score = coverage * 100 - stillNeed.length * 12 - swaps.length * 3 - Math.max(0, slotProt - n.protein) * 0.8 +
      Math.min(10, Math.max(0, n.protein - slotProt) * 0.2) - (Math.abs(n.kcal - slotKcal) / slotKcal) * 20 +
      (mainStatus === 'have' ? 25 : mainStatus === 'swapped' ? -20 : mainStatus === 'need' ? -15 : 0);
    const displayName = mainSwap ? swappedName(r.name, mainSwap.fromId, mainSwap.toId) : r.name;
    out.push({
      recipeId: r.id, name: r.name, displayName, title: displayName, mainProtein: r.protein, mainStatus,
      coverage: Math.round(coverage * 100) / 100, uses, swaps, stillNeed, optional, skipped, scale, portion: portionText(r, scale), nutrition: n,
      minutes: r.minutes, score, fallback: !!mainSwap && missKinds.has(r.protein),
      ingredients: ings.map((x) => ({ id: x.id, name: INGREDIENT_BY_ID[x.id].name, g: Math.round(x.g * scale) })),
    });
  }
  // Dishes built on a protein you have (or with no main protein) that use a fair share of your pantry come first; swapped or
  // still-to-buy proteins after them.
  const tier = (x) => (x.mainStatus === 'need' || x.mainStatus === 'swapped' || x.coverage < 0.4 ? 1 : 0);
  out.sort((a, b) => tier(a) - tier(b) || b.score - a.score || a.recipeId.localeCompare(b.recipeId));
  // Dishes whose defining protein is the one you said you don't have (chicken curry made with egg…) only fill in when fewer than
  // 3 other ideas fit.
  const normal = out.filter((x) => !x.fallback);
  const list = normal.length >= 3 ? normal : [...normal, ...out.filter((x) => x.fallback)];
  return list.slice(0, limit).map(({ score, fallback, ...x }) => x);
}
