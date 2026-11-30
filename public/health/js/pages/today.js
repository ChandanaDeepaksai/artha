// Today: your day at a glance — calories, protein, water and steps, the next meal, today's workout, medicines,
// weight, a nudge to connect Samsung Health / Health Connect and quick questions for the coach.
import { html, useState } from '../../../js/lib/ui.js';
import { navigate } from '../../../js/lib/router.js';
import { askAssistant } from '../../../js/components/assistant.js';
import { isAndroidApp, healthInfo } from '../../../js/lib/android.js';
import { Card, Icon, Button, Ring, fmtNum } from '../kit.js';
import { useH, today, addDays, targetsNow, intakeByDate, addWater, toast, openModal } from '../store.js';
import { coachSuggestions } from '../coach.js';
import { NutritionTodayCard, ProteinGapCard } from './food.js';
import { NextMealCard } from './diet.js';
import { WorkoutTodayCard } from './train.js';
import { WeightTodayCard } from './body.js';
import { MedsTodayCard } from './meds.js';
import { ActivityTodayCard } from './activity.js';
import { ScoreCard } from './insights.js';

function RingTile({ label, n, value, target, color, sub, action, test }) {
  const pct = target > 0 && Number.isFinite(Number(n)) ? Number(n) / target : 0;
  return html`<div class="h-ring-tile" data-test=${test}>
    <${Ring} value=${pct} size=${88} thickness=${9} color=${color}>
      <div class="h-ring-in"><b class="num">${pct >= 1 ? html`<${Icon} name="check" />` : `${Math.round(pct * 100)}%`}</b></div>
    <//>
    <div class="h-ring-text"><b class="small">${label}</b><div class="v num">${value}</div><div class="l">${sub}</div></div>
    ${action}
  </div>`;
}

function Rings() {
  const s = useH();
  const d = today();
  const t = targetsNow(d) || {};
  const eaten = intakeByDate()[d] || {};
  const day = s.daily.find((x) => x.date === d) || {};
  const kcal = Math.round(eaten.kcal || 0);
  const kcalT = Math.round(t.kcal || 0);
  const prot = Math.round(eaten.protein || 0);
  const protT = Math.round((t.protein && t.protein.target) || 0);
  const protMin = Math.round((t.protein && t.protein.min) || 0);
  const water = Math.round(day.water_ml || 0);
  const waterT = Math.round(t.waterMl || (s.profile.targets && s.profile.targets.waterMl) || 2500);
  const steps = Math.round(day.steps || 0);
  const stepsT = Math.round((s.profile.targets && s.profile.targets.steps) || s.profile.stepsGoal || 8000);
  const left = kcalT - kcal;
  const [busy, setBusy] = useState(false);
  async function glass() {
    setBusy(true);
    try { await addWater(250); toast('250 ml of water added', { icon: 'water_drop', tone: 'success' }); } catch { /* toast shown by the store */ }
    setBusy(false);
  }
  return html`<div class="h-today-hero">
    <${RingTile} test="ring-kcal" label="Calories" n=${kcal} value=${fmtNum(kcal)} target=${kcalT} color="#c2492a"
      sub=${kcalT ? (left >= 0 ? `${fmtNum(left)} left of ${fmtNum(kcalT)}` : `${fmtNum(-left)} over ${fmtNum(kcalT)}`) : 'Set your goal'}
      action=${html`<button class="btn btn-ghost btn-sm" onClick=${() => openModal('food-add', { date: d })}><${Icon} name="add" />Log food</button>`} />
    <${RingTile} test="ring-protein" label="Protein" n=${prot} value=${`${fmtNum(prot)} g`} target=${protT} color="#1a7a63"
      sub=${protT ? (prot < protMin ? `${fmtNum(protMin - prot)} g to your minimum` : prot < protT ? `${fmtNum(protT - prot)} g to target` : 'Target reached') : '—'}
      action=${html`<button class="btn btn-ghost btn-sm" onClick=${() => navigate('/food')}><${Icon} name="egg" />Foods</button>`} />
    <${RingTile} test="ring-water" label="Water" n=${water} value=${`${fmtNum(water)} ml`} target=${waterT} color="#3b7dd8"
      sub=${`of ${fmtNum(waterT)} ml`}
      action=${html`<button class="btn btn-ghost btn-sm" disabled=${busy} onClick=${glass} data-test="add-glass"><${Icon} name="water_drop" />+ 250 ml</button>`} />
    <${RingTile} test="ring-steps" label="Steps" n=${steps} value=${fmtNum(steps)} target=${stepsT} color="#c9952d"
      sub=${`of ${fmtNum(stepsT)}${day.source && day.source !== 'manual' ? ' · from your phone' : ''}`}
      action=${html`<button class="btn btn-ghost btn-sm" onClick=${() => navigate('/activity')}><${Icon} name="directions_walk" />Details</button>`} />
  </div>`;
}

/** Shown until health data arrives from a phone (Samsung Health / Health Connect / Apple Health). */
function ConnectNudge() {
  const s = useH();
  const recent = addDays(today(), -3);
  const synced = s.daily.some((d) => d.date >= recent && d.source && d.source !== 'manual');
  if (synced) return null;
  const info = isAndroidApp() ? healthInfo() : null;
  const inApp = !!(info && info.available);
  return html`<div class="h-nudge mt-16" data-test="connect-nudge">
    <${Icon} name="sync" />
    <div class="grow">
      <b>Bring in your steps, sleep and weight automatically</b>
      <div class="small">${inApp
        ? 'Allow Artha to read Health Connect — Samsung Health, Google Fit and most watches already sync into it.'
        : 'Connect Samsung Health (through Health Connect on Android) or Apple Health. It takes about a minute.'}</div>
      <${Button} size="sm" icon="link" onClick=${() => navigate('/connect')}>${inApp ? 'Connect now' : 'See how'}<//>
    </div>
  </div>`;
}

function CoachCard() {
  const tips = (coachSuggestions() || []).slice(0, 3);
  if (!tips.length) return null;
  return html`<${Card} title="Ask your coach" sub="Answers use your own food, training and weight data" class="h-coach-card">
    <div class="h-coach-tips">
      ${tips.map((t) => html`<button class=${`h-coach-tip ${t.tone || ''}`} onClick=${() => askAssistant(t.prompt || t.title)}>
        <${Icon} name=${t.icon || 'auto_awesome'} />
        <span class="grow"><b>${t.title}</b>${t.body && html`<span class="small muted">${t.body}</span>`}</span>
        <${Icon} name="chevron_right" class="faint" />
      </button>`)}
    </div>
  <//>`;
}

export default function Today() {
  return html`<div class="page h-today">
    <${Rings} />
    <${ConnectNudge} />
    <div class="grid mt-20">
      <div class="span-8 stack">
        <${NextMealCard} />
        <${WorkoutTodayCard} />
        <${NutritionTodayCard} />
      </div>
      <div class="span-4 stack">
        <${MedsTodayCard} />
        <${ProteinGapCard} />
        <${WeightTodayCard} />
        <${ActivityTodayCard} />
        <${ScoreCard} />
        <${CoachCard} />
      </div>
    </div>
  </div>`;
}
