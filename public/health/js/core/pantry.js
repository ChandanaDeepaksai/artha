// Pantry & "I don't have these, I have these" engine.
import { INGREDIENTS, INGREDIENT_MAP } from './food-data.js';
import { RECIPES } from './recipe-data.js';
import { allowedByDiet, containsAllergen, recipeNutrition } from './foods.js';

const SUBSTITUTES = {
  paneer: ['tofu', 'soy_chunks', 'greek_yogurt'],
  tofu: ['paneer', 'soy_chunks'],
  chicken_breast: ['paneer', 'tofu', 'soy_chunks', 'egg'],
  egg: ['paneer', 'tofu', 'besan'],
  dahi: ['greek_yogurt', 'chaas'],
  rice: ['brown_rice', 'quinoa', 'poha'],
  atta: ['oats', 'besan', 'bread'],
  onion: ['tomato', 'capsicum'],
};

export function parseIngredients(text = '') {
  const tokens = String(text).split(/[,;\n]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const matched = [];
  const unknown = [];
  for (const tok of tokens) {
    const found = INGREDIENTS.find(
      (i) => i.id === tok || i.name.toLowerCase().includes(tok) || (i.aliases || []).some((a) => a.toLowerCase() === tok || a.toLowerCase().includes(tok))
    );
    if (found) matched.push(found.id);
    else unknown.push(tok);
  }
  return { matched: [...new Set(matched)], unknown };
}

export function getSubstitutes(ingredientId, { diet = 'veg', allergies = [] } = {}) {
  const subs = SUBSTITUTES[ingredientId] || [];
  return subs
    .map((id) => INGREDIENT_MAP.get(id))
    .filter((ing) => ing && allowedByDiet(ing, diet) && !containsAllergen(ing, allergies));
}

export function rankByAvailable(haveIds = [], { diet = 'veg', jain = false, allergies = [], missingIds = [] } = {}) {
  const have = new Set(haveIds);
  const missing = new Set(missingIds);
  return RECIPES
    .filter((r) => allowedByDiet(r, diet, jain) && !containsAllergen(r, allergies))
    .filter((r) => !r.items.some((it) => missing.has(it.id)))
    .map((r) => {
      const req = r.items.map((it) => it.id).filter((id) => id !== 'oil' && id !== 'ghee');
      const haveCount = req.filter((id) => have.has(id)).length;
      const need = req.filter((id) => !have.has(id)).map((id) => INGREDIENT_MAP.get(id)?.name || id);
      const score = req.length ? haveCount / req.length : 0;
      return { recipe: r, score, haveCount, need, ...recipeNutrition(r) };
    })
    .sort((a, b) => b.score - a.score || a.need.length - b.need.length);
}

export function getMealSlots() {
  return ['breakfast', 'lunch', 'snack', 'dinner'];
}
