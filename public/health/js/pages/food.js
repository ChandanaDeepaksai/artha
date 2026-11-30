// Food log page: rings, protein gap card with ICMR-NIN minimum, food search, add/delete.
import { html, useState, ProgressBar } from '../kit.js';
import { useStore, addFood, deleteFood } from '../store.js';
import { searchFood, itemNutrition } from '../core/foods.js';
import { proteinGapFoods } from '../core/nutrition.js';

export function Food() {
  const s = useStore();
  const { targets, intake, todayFood, profile } = s;
  const [query, setQuery] = useState('');
  const results = query.trim().length > 1 ? searchFood(query, profile).slice(0, 8) : [];
  const minProtein = Math.round((profile?.weight || 70) * 0.83);
  const gap = Math.max(0, Math.round(targets.protein - intake.protein));
  const gapFoods = gap > 0 ? proteinGapFoods(gap, profile) : [];

  function logItem(item) {
    const n = itemNutrition(item, 100);
    addFood({ name: item.name, kcal: n.kcal, protein: n.protein, carbs: n.carbs, fat: n.fat, grams: 100 });
    setQuery('');
  }

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Food log</h1>
      <div class="h-card">
        <div class="h-card-title"><span>Calories: ${Math.round(intake.kcal)} / ${targets.kcal} kcal</span></div>
        <${ProgressBar} value=${intake.kcal} max=${targets.kcal} color="#f59e0b" />
        <div class="h-card-title" style="margin-top:16px"><span>Protein: ${Math.round(intake.protein)}g / ${targets.protein}g (min ${minProtein}g)</span></div>
        <${ProgressBar} value=${intake.protein} max=${targets.protein} min=${minProtein} color="#3b82f6" />
      </div>

      ${gap > 0 && html`
        <div class="nu-protein-gap">
          <div class="nu-protein-gap-title">Protein gap: ${gap}g to target</div>
          ${gapFoods.map((f) => html`
            <div class="nu-food-suggestion">
              <span><b>${f.name}</b> (+${f.protein}g P, ${f.kcal} kcal)</span>
              <button class="nu-btn" onClick=${() => addFood({ name: f.name, kcal: f.kcal, protein: f.protein, carbs: 0, fat: 0 })}>Add</button>
            </div>
          `)}
        </div>
      `}

      <div class="nu-search">
        <input value=${query} onInput=${(e) => setQuery(e.target.value)} placeholder="Search Indian foods (dahi, anda, roti, paneer...)" />
        ${results.length > 0 && html`
          <div class="nu-results">
            ${results.map((r) => html`
              <div class="nu-result-item" onClick=${() => logItem(r)}>
                <span>${r.name}</span>
                <span class="muted">${r.kcal} kcal · ${r.protein}g P / 100g</span>
              </div>
            `)}
          </div>
        `}
      </div>

      <div class="h-card">
        <div class="h-card-title"><span>Logged today</span></div>
        ${todayFood.length === 0 && html`<p class="muted">Nothing logged yet.</p>`}
        ${todayFood.map((f) => html`
          <div class="nu-food-suggestion">
            <div><b>${f.name}</b> <span class="muted">${Math.round(f.kcal)} kcal · ${Math.round(f.protein)}g P</span></div>
            <button class="nu-btn" onClick=${() => deleteFood(f.id)}>Remove</button>
          </div>
        `)}
      </div>
    </div>
  `;
}
