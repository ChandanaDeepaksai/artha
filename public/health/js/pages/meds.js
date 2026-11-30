// Medicines page: Taken / Skip timeline, refill warnings, adherence.
import { html } from '../kit.js';
import { useStore, logDose } from '../store.js';
import { adherence, refillDays } from '../core/meds.js';

export function Meds() {
  const s = useStore();
  const { meds, doses, selectedDate } = s;

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Medicines</h1>
      <div class="md-timeline">
        ${meds.map((m) => (m.times || []).map((t) => {
          const logged = doses.find((d) => d.med_id === m.id && d.date === selectedDate && d.time === t);
          const status = logged ? logged.status : 'pending';
          const daysLeft = refillDays(m);
          return html`
            <div class=${'md-dose ' + status}>
              <span class="md-dose-time">${t}</span>
              <span class="md-dose-name">${m.name} ${daysLeft <= 7 ? html`<span class="muted">(Refill soon: ${daysLeft}d)</span>` : ''}</span>
              <div class="md-dose-actions">
                <button class="nu-btn primary" onClick=${() => logDose(m.id, t, 'taken')}>Taken</button>
                <button class="nu-btn" onClick=${() => logDose(m.id, t, 'skipped')}>Skip</button>
              </div>
            </div>
          `;
        }))}
      </div>

      <div class="h-card">
        <div class="h-card-title"><span>30-day adherence</span></div>
        ${meds.map((m) => html`<div class="nu-food-suggestion"><span>${m.name}</span><span>${Math.round(adherence(m, doses, 30) * 100)}%</span></div>`)}
      </div>
    </div>
  `;
}
