// Sleep, steps & water page.
import { html, fmt } from '../kit.js';
import { useStore, addWater } from '../store.js';

export function Activity() {
  const s = useStore();
  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Sleep, steps & water</h1>
      <div class="h-card">
        <div class="h-card-title"><span>Quick water</span><button class="nu-btn primary" onClick=${() => addWater(250)}>+250 ml</button></div>
        <span class="ac-source">Source: Health Connect / Manual</span>
      </div>
      <div class="h-card">
        <div class="h-card-title"><span>Last 7 days</span></div>
        ${(s.daily || []).slice(0, 7).map((d) => html`
          <div class="nu-food-suggestion">
            <span>${d.date}</span>
            <span>${fmt.steps(d.steps || 0)} steps · ${fmt.min(d.sleep_min || 0)} sleep · ${fmt.ml(d.water_ml || 0)}</span>
          </div>
        `)}
      </div>
    </div>
  `;
}
