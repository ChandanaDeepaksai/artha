// Profile & goals + 5-step onboarding wizard.
import { html, useState } from '../kit.js';
import { useStore, saveProfile } from '../store.js';

export function Profile() {
  const s = useStore();
  const [form, setForm] = useState(s.profile || {
    name: '', age: 28, sex: 'M', height: 170, weight: 72, goalWeight: 68,
    goal: 'lose', activity: 'moderately', diet: 'veg', allergies: [],
    mealsPerDay: 3, eatingWindow: '08:00-21:00', split: 'ppl',
  });
  const [saved, setSaved] = useState(false);

  async function onSave(e) {
    e.preventDefault();
    await saveProfile(form);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return html`
    <div>
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:800">Profile & goals</h1>
      <form class="h-card" onSubmit=${onSave}>
        <div class="nu-section">
          <div class="nu-section-title">You & body</div>
          <div class="nu-field"><label class="nu-label">Name</label><input class="nu-input" value=${form.name || ''} onInput=${(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div class="nu-field"><label class="nu-label">Weight (kg)</label><input class="nu-input" type="number" value=${form.weight} onInput=${(e) => setForm({ ...form, weight: +e.target.value })} /></div>
          <div class="nu-field"><label class="nu-label">Goal weight (kg)</label><input class="nu-input" type="number" value=${form.goalWeight} onInput=${(e) => setForm({ ...form, goalWeight: +e.target.value })} /></div>
        </div>
        <div class="nu-section">
          <div class="nu-section-title">Food & eating pattern</div>
          <div class="nu-field">
            <label class="nu-label">Diet</label>
            <select class="nu-input" value=${form.diet} onChange=${(e) => setForm({ ...form, diet: e.target.value })}>
              <option value="veg">Vegetarian</option>
              <option value="egg">Eggetarian</option>
              <option value="non-veg">Non-Vegetarian</option>
              <option value="vegan">Vegan</option>
              <option value="jain">Jain</option>
            </select>
          </div>
          <div class="nu-field">
            <label class="nu-label">How many times do you eat? (1–6)</label>
            <input class="nu-input" type="number" min="1" max="6" value=${form.mealsPerDay} onInput=${(e) => setForm({ ...form, mealsPerDay: +e.target.value })} />
          </div>
          <div class="nu-field">
            <label class="nu-label">Eating window</label>
            <input class="nu-input" value=${form.eatingWindow || '08:00-21:00'} onInput=${(e) => setForm({ ...form, eatingWindow: e.target.value })} />
          </div>
        </div>
        <button class="nu-btn primary" type="submit">${saved ? 'Saved!' : 'Save profile'}</button>
      </form>
    </div>
  `;
}

export function Onboarding() {
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({ name: '', age: 28, sex: 'M', height: 170, weight: 72, goalWeight: 68, diet: 'veg', mealsPerDay: 3, eatingWindow: '08:00-21:00' });

  return html`
    <div class="nu-onboard">
      <div class="nu-onboard-step">Step ${step} of 5</div>
      <h2>Set up Artha Health</h2>
      ${step === 1 && html`<div class="nu-field"><label class="nu-label">Your name</label><input class="nu-input" value=${form.name} onInput=${(e) => setForm({ ...form, name: e.target.value })} /></div>`}
      ${step === 2 && html`<div class="nu-field"><label class="nu-label">Current weight (kg)</label><input class="nu-input" type="number" value=${form.weight} onInput=${(e) => setForm({ ...form, weight: +e.target.value })} /></div>`}
      ${step === 3 && html`<div>
        <div class="nu-field"><label class="nu-label">Meals per day (1–6)</label><input class="nu-input" type="number" min="1" max="6" value=${form.mealsPerDay} onInput=${(e) => setForm({ ...form, mealsPerDay: +e.target.value })} /></div>
        <div class="nu-field"><label class="nu-label">Eating window</label><input class="nu-input" value=${form.eatingWindow} onInput=${(e) => setForm({ ...form, eatingWindow: e.target.value })} /></div>
      </div>`}
      ${step === 4 && html`<div class="nu-field"><label class="nu-label">Goal weight (kg)</label><input class="nu-input" type="number" value=${form.goalWeight} onInput=${(e) => setForm({ ...form, goalWeight: +e.target.value })} /></div>`}
      ${step === 5 && html`<p class="muted">Ready to start! Click Finish to open your dashboard.</p>`}
      <div style="display:flex;justify-content:space-between;margin-top:20px">
        ${step > 1 ? html`<button class="nu-btn" onClick=${() => setStep(step - 1)}>Back</button>` : html`<span></span>`}
        ${step < 5 ? html`<button class="nu-btn primary" onClick=${() => setStep(step + 1)}>Next</button>` : html`<button class="nu-btn primary" onClick=${() => saveProfile(form)}>Finish</button>`}
      </div>
    </div>
  `;
}
