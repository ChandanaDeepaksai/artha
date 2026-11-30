// Workouts page: text parser, suggested session, weekly sets per muscle, records.
import { html, useState } from '../kit.js';
import { useStore, addWorkout } from '../store.js';
import { parseWorkout, suggestSession, analyzeTraining, weeklyVolume } from '../core/workouts.js';

export function Train() {
  const s = useStore();
  const [text, setText] = useState('');
  const parsed = text.trim() ? parseWorkout(text) : [];
  const suggestion = suggestSession(s.profile, s.workouts);
  const analysis = analyzeTraining(s.workouts, s.profile);
  const vol = weeklyVolume(s.workouts, 1);

  async function saveSession() {
    if (!parsed.length) return;
    await addWorkout({ text, exercises: parsed });
    setText('');
  }

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Workouts</h1>
      <div class="h-card">
        <div class="h-card-title"><span>What did you train today?</span></div>
        ${suggestion && html`<p class="muted" style="margin:0 0 10px;font-size:13.5px">Suggested today: <b>${suggestion.name}</b></p>`}
        <textarea class="wk-textarea" value=${text} onInput=${(e) => setText(e.target.value)} placeholder="e.g. bench 4x8 60kg, squats 5x5 100kg"></textarea>
        ${parsed.length > 0 && html`
          <div class="wk-preview">
            ${parsed.map((ex) => html`<div class="wk-set-row"><b>${ex.exercise}</b><span>${ex.sets.length} sets</span></div>`)}
            <button class="nu-btn primary" style="margin-top:10px" onClick=${saveSession}>Save workout</button>
          </div>
        `}
      </div>

      <div class="h-card">
        <div class="h-card-title"><span>Weekly sets per muscle (10–20 band)</span></div>
        ${Object.entries(vol).slice(0, 8).map(([muscle, sets]) => html`
          <div class="wk-muscle-band">
            <div class="wk-muscle-fill" style=${`width:${Math.min(100, (sets / 20) * 100)}%`}></div>
            <div class="wk-muscle-label">${muscle}: ${sets} sets</div>
          </div>
        `)}
        ${analysis?.stalls?.length > 0 && html`<p class="muted" style="margin-top:10px;font-size:13px">Stalled: ${analysis.stalls.join(', ')}</p>`}
      </div>
    </div>
  `;
}
