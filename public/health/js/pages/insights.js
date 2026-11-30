// Weekly report & health score page.
import { html } from '../kit.js';
import { useStore } from '../store.js';
import { healthScore } from '../core/insights.js';

export function Insights() {
  const s = useStore();
  const res = healthScore(s);

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Weekly report</h1>
      <div class="h-card">
        <div class="rp-score-ring">
          <div class="rp-score-val">${Math.round(res.score)}</div>
          <div class="muted">Health score / 100</div>
        </div>
        <div class="rp-parts">
          ${Object.entries(res.parts || {}).map(([k, v]) => html`<div class="rp-part"><span>${k}</span><b>${Math.round(v)}</b></div>`)}
        </div>
      </div>
    </div>
  `;
}
