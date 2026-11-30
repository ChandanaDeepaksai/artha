// Weight & body page: EWMA trend, pace, projection, adaptive TDEE.
import { html, useState, fmt } from '../kit.js';
import { useStore, addWeight } from '../store.js';
import { weightStats } from '../core/weight.js';

export function Body() {
  const s = useStore();
  const [kg, setKg] = useState('');
  const stats = weightStats(s.weights, s.profile);

  async function save(e) {
    e.preventDefault();
    if (!kg) return;
    await addWeight(+kg);
    setKg('');
  }

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Weight & body</h1>
      <div class="h-card">
        <form onSubmit=${save} style="display:flex;gap:8px">
          <input class="nu-input" type="number" step="0.1" value=${kg} onInput=${(e) => setKg(e.target.value)} placeholder="Today's weight (kg)" />
          <button class="nu-btn primary" type="submit">Log</button>
        </form>
      </div>

      <div class="bd-stat-row">
        <div class="bd-stat-box"><div class="lbl">7-day change</div><div class="val">${stats.trend7 ? `${stats.trend7.toFixed(1)} kg` : '—'}</div></div>
        <div class="bd-stat-box"><div class="lbl">Real calorie burn</div><div class="val">${s.realTdee ? fmt.kcal(s.realTdee) : '—'}</div></div>
        <div class="bd-stat-box"><div class="lbl">BMI</div><div class="val">${stats.bmi ? stats.bmi.toFixed(1) : '—'}</div></div>
      </div>

      <div class="h-card">
        <div class="h-card-title"><span>Recent weigh-ins</span></div>
        ${(s.weightTrend || []).slice(0, 10).map((w) => html`
          <div class="nu-food-suggestion"><span>${w.date}</span><span><b>${w.kg} kg</b> (trend ${w.trend?.toFixed(1)})</span></div>
        `)}
      </div>
    </div>
  `;
}
