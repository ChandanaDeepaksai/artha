// Grocery Basket comparison view: list editor, recipe-to-basket, 7-app editable grid,
// and split-cart optimiser.
import { html, useState, useMemo } from '../lib/ui.js';
import { Card, Button, Badge, Field } from '../components/common.js';
import { money } from '../lib/format.js';
import { parseList, priceBasket, optimiseSplit, recipeItems, DEMO_GROCERIES, DEMO_RECIPES } from '../core/basket.js';

const GROCERY_APPS = ['instamart', 'blinkit', 'zepto', 'bigbasket', 'amazon_now', 'flipkart_minutes'];

export function BasketView({ ctx = {} }) {
  const [text, setText] = useState('milk 2\nbread 1\neggs 12 pack\natta 5 kg');
  const [dish, setDish] = useState('');
  const [grid, setGrid] = useState(DEMO_GROCERIES);

  const items = useMemo(() => parseList(text), [text]);
  const totals = useMemo(() => priceBasket(items, GROCERY_APPS, grid, ctx), [items, grid, ctx]);
  const split = useMemo(() => optimiseSplit(items, GROCERY_APPS, grid, ctx), [items, grid, ctx]);

  const applyRecipe = (name) => {
    const rec = recipeItems(name);
    if (rec.length) setText(rec.map((r) => `${r.name}${r.qty !== 1 ? ` ${r.qty}` : ''}${r.unit ? ` ${r.unit}` : ''}`).join('\n'));
  };

  const updateCell = (key, app, val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return;
    setGrid((g) => ({ ...g, [key]: { ...(g[key] || { name: key }), [app]: n } }));
  };

  return html`<div class="col gap-16">
    <${Card} title="Grocery basket" sub="Compare your whole list across apps with delivery fees & card cashback">
      <div class="grid">
        <div class="span-6">
          <${Field} label="Your list (one item per line)">
            <textarea class="input" rows="4" value=${text} onInput=${(e) => setText(e.currentTarget.value)}></textarea>
          <//>
        </div>
        <div class="span-6 col gap-8">
          <${Field} label="Or generate from a dish / recipe">
            <div class="row gap-8">
              <input class="input" value=${dish} onInput=${(e) => setDish(e.currentTarget.value)} placeholder="e.g. Paneer Butter Masala" />
              <${Button} size="sm" onClick=${() => applyRecipe(dish)}>Fill<//>
            </div>
          <//>
          <div class="row wrap gap-8">
            ${Object.keys(DEMO_RECIPES).map((k) => html`<${Button} size="sm" variant="ghost" onClick=${() => applyRecipe(k)}>${k}<//>`)}
          </div>
        </div>
      </div>
    <//>

    ${split && html`<div class="callout info">
      <span>Split-cart tip: Split between <b>${split.apps[0]}</b> and <b>${split.apps[1]}</b> to save <b>${money(split.saving)}</b> (total ${money(split.total)}).</span>
    </div>`}

    <${Card} title="App comparison" sub="Sorted by lowest effective total">
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Item</th>
              ${totals.map((t) => html`<th class="num">${t.app}</th>`)}
            </tr>
          </thead>
          <tbody>
            ${items.map((it) => html`<tr>
              <td><b>${it.name}</b> <span class="xs muted">×${it.qty}${it.unit ? ` ${it.unit}` : ''}</span></td>
              ${totals.map((t) => {
                const line = t.lines.find((l) => l.key === it.key);
                return html`<td class="num">
                  <input class="input" style="width:68px;text-align:right" type="number"
                    value=${line && line.unitPrice != null ? line.unitPrice : ''}
                    onChange=${(e) => updateCell(it.key, t.app, e.currentTarget.value)} />
                </td>`;
              })}
            </tr>`)}
            <tr>
              <td><b>Fees</b></td>
              ${totals.map((t) => html`<td class="num muted">${money(t.fees)}</td>`)}
            </tr>
            <tr>
              <td><b>Effective total</b></td>
              ${totals.map((t, idx) => html`<td class="num"><b>${money(t.effectivePrice)}</b> ${idx === 0 ? html`<${Badge} tone="good">Best<//>` : ''}</td>`)}
            </tr>
          </tbody>
        </table>
      </div>
    <//>
  </div>`;
}
