// Food database API: nutrition calculation, fuzzy search with Hindi/regional aliases, diet & allergy rules.
import { INGREDIENTS, INGREDIENT_MAP } from './food-data.js';
import { RECIPES, RECIPE_MAP } from './recipe-data.js';

export function itemNutrition(id, grams = 100) {
  const ing = typeof id === 'string' ? INGREDIENT_MAP.get(id) : id;
  if (!ing) return { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 };
  const k = Math.max(0, Number(grams) || 0) / 100;
  return {
    kcal: Math.round(ing.kcal * k),
    p: +(ing.p * k).toFixed(1),
    c: +(ing.c * k).toFixed(1),
    f: +(ing.f * k).toFixed(1),
    fiber: +((ing.fiber || 0) * k).toFixed(1),
  };
}

export function recipeNutrition(recipeOrId, scale = 1) {
  const r = typeof recipeOrId === 'string' ? RECIPE_MAP.get(recipeOrId) : recipeOrId;
  if (!r || !Array.isArray(r.items)) return { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 };
  const tot = { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 };
  for (const it of r.items) {
    const n = itemNutrition(it.id, (it.g || 0) * scale);
    tot.kcal += n.kcal;
    tot.p += n.p;
    tot.c += n.c;
    tot.f += n.f;
    tot.fiber += n.fiber;
  }
  return {
    kcal: Math.round(tot.kcal),
    p: +tot.p.toFixed(1),
    c: +tot.c.toFixed(1),
    f: +tot.f.toFixed(1),
    fiber: +tot.fiber.toFixed(1),
  };
}

export function dayTotals(entries = []) {
  const tot = { kcal: 0, p: 0, c: 0, f: 0, fiber: 0 };
  for (const e of entries) {
    tot.kcal += Number(e.kcal) || 0;
    tot.p += Number(e.protein_g ?? e.p) || 0;
    tot.c += Number(e.carbs_g ?? e.c) || 0;
    tot.f += Number(e.fat_g ?? e.f) || 0;
    tot.fiber += Number(e.fiber_g ?? e.fiber) || 0;
  }
  return {
    kcal: Math.round(tot.kcal),
    p: +tot.p.toFixed(1),
    c: +tot.c.toFixed(1),
    f: +tot.f.toFixed(1),
    fiber: +tot.fiber.toFixed(1),
  };
}

export function allowedByDiet(itemOrRecipe, diet = 'veg', jain = false) {
  if (!itemOrRecipe) return false;
  if (Array.isArray(itemOrRecipe.diet) && !itemOrRecipe.diet.includes(diet)) return false;
  if (jain) {
    if (itemOrRecipe.items) {
      return itemOrRecipe.items.every((it) => {
        const ing = INGREDIENT_MAP.get(it.id);
        return ing ? ing.jain !== false : true;
      });
    }
    if (itemOrRecipe.jain === false) return false;
  }
  return true;
}

export function containsAllergen(itemOrRecipe, allergies = []) {
  if (!allergies || !allergies.length) return false;
  const set = new Set(allergies.map((a) => String(a).toLowerCase()));
  if (itemOrRecipe.items) {
    return itemOrRecipe.items.some((it) => {
      const ing = INGREDIENT_MAP.get(it.id);
      return ing && Array.isArray(ing.allergens) && ing.allergens.some((a) => set.has(a.toLowerCase()));
    });
  }
  return Array.isArray(itemOrRecipe.allergens) && itemOrRecipe.allergens.some((a) => set.has(a.toLowerCase()));
}

export function searchFood(query, { diet, jain = false, allergies = [], limit = 15 } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const pool = [
    ...INGREDIENTS.map((i) => ({ kind: 'ingredient', id: i.id, name: i.name, aliases: i.aliases || [], item: i, ...itemNutrition(i, 100), unit: i.unit })),
    ...RECIPES.map((r) => ({ kind: 'recipe', id: r.id, name: r.name, aliases: [], item: r, ...recipeNutrition(r), unit: { name: 'serving', g: 1 } })),
  ];
  const filtered = pool.filter((x) => (!diet || allowedByDiet(x.item, diet, jain)) && !containsAllergen(x.item, allergies));
  if (!q) return filtered.slice(0, limit);
  const scored = [];
  for (const x of filtered) {
    const name = x.name.toLowerCase();
    const aliases = x.aliases.map((a) => a.toLowerCase());
    let score = 0;
    if (name === q || aliases.includes(q)) score = 100;
    else if (name.startsWith(q) || aliases.some((a) => a.startsWith(q))) score = 80;
    else if (name.includes(q) || aliases.some((a) => a.includes(q))) score = 60;
    if (score > 0) scored.push({ ...x, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

export function sameDish(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.family && b.family && a.family === b.family) return true;
  return false;
}
