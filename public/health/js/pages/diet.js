// Diet plan page: Today / Tomorrow / 7 days, N meals, eating-pattern pros/cons, pantry swap.
import { html, useState } from '../kit.js';
import { useStore, addFood } from '../store.js';
import { eatingPatternInfo } from '../core/nutrition.js';
import { planDay, shoppingList } from '../core/meal-planner.js';
import { parseIngredients, rankByAvailable } from '../core/pantry.js';
import { RECIPES } from '../core/recipe-data.js';

export function Diet() {
  const s = useStore();
  const [tab, setTab] = useState('today');
  const [showPantry, setShowPantry] = useState(false);
  const [pantryText, setPantryText] = useState('eggs, bread, pyaz, dahi');
  const meals = planDay(s.profile || { mealsPerDay: 3 }, s.selectedDate);
  const patternInfo = eatingPatternInfo(s.profile?.mealsPerDay || 3, s.profile);
  const shop = shoppingList(meals);
  const parsedPantry = parseIngredients(pantryText);
  const pantryMatches = rankByAvailable(parsedPantry.known, RECIPES, s.profile).slice(0, 5);

  return html`
    <div>
      <h1 style="margin:0 0 12px;font-size:24px;font-weight:800">Diet plan</h1>
      <div class="nu-tabs">
        <button class=${'nu-tab' + (tab === 'today' ? ' active' : '')} onClick=${() => setTab('today')}>Today</button>
        <button class=${'nu-tab' + (tab === 'shop' ? ' active' : '')} onClick=${() => setTab('shop')}>Shopping list</button>
      </div>

      ${tab === 'today' && html`
        <div>
          ${meals.map((m) => html`
            <div class="nu-meal">
              <div class="nu-meal-header">
                <span class="nu-meal-name">${m.name}</span>
                <span class="nu-meal-time">${m.time}</span>
              </div>
              <div class="nu-meal-macros">
                <div><span>${Math.round(m.kcal)}</span> kcal</div>
                <div><span>${Math.round(m.protein)}g</span> P</div>
                <div><span>${Math.round(m.carbs)}g</span> C</div>
                <div><span>${Math.round(m.fat)}g</span> F</div>
              </div>
              <div class="nu-meal-actions">
                <button class="nu-btn primary" onClick=${() => addFood({ name: m.name, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat, meal: m.mealIndex })}>Log meal</button>
                <button class="nu-btn" onClick=${() => setShowPantry(!showPantry)}>I don't have these</button>
              </div>
            </div>
          `)}

          ${showPantry && html`
            <div class="h-card nu-pantry">
              <div class="h-card-title"><span>Swap what you don't have</span><button class="nu-btn" onClick=${() => setShowPantry(false)}>Close</button></div>
              <input class="nu-input" value=${pantryText} onInput=${(e) => setPantryText(e.target.value)} placeholder="Type ingredients you have..." />
              <div style="margin:10px 0">
                ${parsedPantry.known.map((k) => html`<span class="nu-pantry-known">${k}</span>`)}
                ${parsedPantry.unknown.map((u) => html`<span class="nu-pantry-unknown">${u}</span>`)}
              </div>
              ${pantryMatches.map((r) => html`<div class="nu-food-suggestion"><b>${r.name}</b><span class="muted">${r.kcalPerServing} kcal · ${r.proteinPerServing}g P</span></div>`)}
            </div>
          `}

          <div class="nu-pattern">
            <div class="nu-pattern-title">${patternInfo.name}</div>
            <div class="nu-pattern-pros"><b>Pros:</b> ${patternInfo.pros.join('; ')}</div>
            <div class="nu-pattern-cons" style="margin-top:6px"><b>Cons:</b> ${patternInfo.cons.join('; ')}</div>
            ${patternInfo.forYou?.length > 0 && html`<div style="margin-top:6px;font-size:13px"><b>For you:</b> ${patternInfo.forYou.join(' ')}</div>`}
          </div>
        </div>
      `}

      ${tab === 'shop' && html`
        <div class="h-card">
          <div class="h-card-title"><span>Shopping list</span><a class="nu-btn primary" href="../#/deals">Send to Deals Basket</a></div>
          ${shop.map((item) => html`<div class="nu-shop-item"><span>${item.name}</span><span>${item.grams}g</span></div>`)}
        </div>
      `}
    </div>
  `;
}
