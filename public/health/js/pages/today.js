// Today dashboard: 4 rings, connect nudge, next meal, workout prompt, medicines, coach tips.
import { html, RingChart, fmt } from '../kit.js';
import { useStore, addWater } from '../store.js';
import { coachTips } from '../coach.js';

export function Today({ navigate }) {
  const s = useStore();
  const { targets, intake, daily, selectedDate, plan, meds, doses } = s;
  const todayDaily = (daily || []).find((d) => d.date === selectedDate) || { water_ml: 0, steps: 0 };
  const tips = coachTips(s);

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Today</h1>
      <div class="h-card">
        <div class="h-rings">
          <${RingChart} value=${intake.kcal} max=${targets.kcal} color="#f59e0b" label="Calories" sublabel=${`${Math.round(intake.kcal)} / ${targets.kcal}`} />
          <${RingChart} value=${intake.protein} max=${targets.protein} color="#3b82f6" label="Protein" sublabel=${`${Math.round(intake.protein)}g / ${targets.protein}g`} />
          <${RingChart} value=${todayDaily.water_ml} max=${targets.water} color="#06b6d4" label="Water" sublabel=${fmt.ml(todayDaily.water_ml)} />
          <${RingChart} value=${todayDaily.steps} max=${targets.steps} color="#16a34a" label="Steps" sublabel=${fmt.steps(todayDaily.steps)} />
        </div>
        <div style="display:flex;gap:8px;justify-content:center;margin-top:8px">
          <button class="nu-btn" onClick=${() => addWater(250)}>+250ml water</button>
          <button class="nu-btn" onClick=${() => navigate('/food')}>+ Log food</button>
          <button class="nu-btn" onClick=${() => navigate('/train')}>+ Log workout</button>
        </div>
      </div>

      ${plan.length > 0 && html`
        <div class="h-card">
          <div class="h-card-title"><span>Next meal</span><a href="#/diet" onClick=${(e) => { e.preventDefault(); navigate('/diet'); }} class="nu-btn">View plan</a></div>
          <div><b>${plan[0].name}</b> · ${plan[0].time} · ${Math.round(plan[0].kcal)} kcal · ${Math.round(plan[0].protein)}g protein</div>
        </div>
      `}

      <div class="h-card">
        <div class="h-card-title"><span>What did you train today?</span><a href="#/train" onClick=${(e) => { e.preventDefault(); navigate('/train'); }} class="nu-btn">Open workouts</a></div>
        <p class="muted" style="margin:0;font-size:13.5px">Type sets like <code>bench 4x8 60kg</code> or pick from your split.</p>
      </div>

      ${meds.length > 0 && html`
        <div class="h-card">
          <div class="h-card-title"><span>Medicines</span><a href="#/meds" onClick=${(e) => { e.preventDefault(); navigate('/meds'); }} class="nu-btn">Manage</a></div>
          <p class="muted" style="margin:0;font-size:13.5px">${meds.length} active · ${doses.filter((d) => d.date === selectedDate && d.status === 'taken').length} taken today</p>
        </div>
      `}

      <div class="h-card">
        <div class="h-card-title"><span>Coach tips</span></div>
        ${tips.map((t) => html`<div class="h-coach-tip">${t}</div>`)}
      </div>
    </div>
  `;
}
