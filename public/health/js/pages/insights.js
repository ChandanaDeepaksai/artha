// Weekly report: a 0–100 health score with what's behind it, the week's numbers next to your targets and last week,
// daily calories and protein, highlights and things to watch — with a week switcher and a button to ask the coach.
// A summary to motivate you, not a medical assessment.
import { html, useState, useMemo, cx } from '../../../js/lib/ui.js';
import { askAssistant } from '../../../js/components/assistant.js';
import { Card, CardLink, Icon, Button, IconButton, Segmented, Ring, fmtDate, fmtNum, fmtMin } from '../kit.js';
import { useH, today, addDays, targetsNow, intakeByDate } from '../store.js';
import { healthScore, weeklyReport } from '../core/insights.js';
import { DayBars } from './activity.js';

const MINUS = '\u2212';
const DAY1 = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const ASK = 'How did my week go and what should I focus on next week?';
const GRADE = { great: ['#13795b', 'Great week'], good: ['#1a7a63', 'Good week'], fair: ['#b0730f', 'Fair week'], 'needs work': ['#c2492a', 'Room to improve'] };
const PART_ICON = { calories: 'local_fire_department', protein: 'egg', training: 'fitness_center', sleep: 'bedtime', steps: 'directions_walk', weight: 'monitor_weight', meds: 'medication' };
function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { console.warn('[insights]', e); return fallback; }
}
const protTarget = (t) => (t && t.protein && typeof t.protein === 'object' ? t.protein.target : t && t.protein) || null;
const signed = (v, dp = 1, unit = '') => (v == null || !Number.isFinite(Number(v)) ? '—'
  : `${Number(v) > 0 ? '+' : Number(v) < 0 ? MINUS : '±'}${fmtNum(Math.abs(Number(v)), dp)}${unit}`);

function reportData(s, k) {
  const t = today();
  const day = addDays(t, -7 * k);
  return {
    profile: s.profile || {}, targets: targetsNow() || {}, intakeByDate: intakeByDate(), body: s.body, workouts: s.workouts, daily: s.daily,
    meds: s.meds, medLogs: s.medLogs, today: day, to: addDays(day, -1),
  };
}
function useReport(k) {
  const s = useH();
  return useMemo(() => {
    const data = reportData(s, k);
    return { data, rep: safe(() => weeklyReport(data)), score: safe(() => healthScore(data)) };
  }, [s.dataVersion, k, today()]);
}

/** Score ring with the grade colour. */
function ScoreRing({ score, size = 132 }) {
  const [color, label] = GRADE[score && score.grade] || ['#eeece6', 'Not enough data yet'];
  return html`<${Ring} value=${score && score.score != null ? score.score / 100 : 0} size=${size} thickness=${size > 110 ? 12 : 9} color=${color}>
    <span class="v num">${score && score.score != null ? score.score : '—'}</span><span class="l">${label}</span>
  <//>`;
}

function PartsList({ parts }) {
  return html`<div class="rp-parts" data-test="rp-parts">
    ${parts.map((p) => html`<div class=${cx('rp-part', p.missing && 'missing')}>
      <span class="rp-part-icon"><${Icon} name=${PART_ICON[p.key] || 'insights'} /></span>
      <div class="grow min0">
        <div class="row between gap-8"><b>${p.label}</b><span class="num small">${p.missing ? 'no data' : `${fmtNum(p.score, 1)} / ${p.max}`}</span></div>
        ${!p.missing && html`<div class=${`h-bar ${p.pct >= 80 ? 'done' : p.pct >= 50 ? 'ok' : 'low'}`}><i style=${`width:${p.pct}%`}></i></div>`}
        <div class="xs muted">${p.note}</div>
      </div>
    </div>`)}
  </div>`;
}

function Tile({ icon, label, value, sub, delta }) {
  return html`<div class="rp-tile">
    <div class="row between gap-8"><span class="label">${label}</span><${Icon} name=${icon} /></div>
    <div class="rp-tile-v num">${value}</div>
    ${sub && html`<div class="xs muted">${sub}</div>`}
    ${delta && html`<div class=${cx('xs', 'rp-delta', delta.tone)}>${delta.text}</div>`}
  </div>`;
}

function vsLast(cur, prev, { unit = '', dp = 0, good = 1, fmt } = {}) {
  if (cur == null || prev == null || (!cur && !prev)) return null; // nothing either week: "same as last week" says nothing
  const d = cur - prev;
  if (Math.abs(d) < (dp ? 0.05 : 0.5)) return { text: 'same as last week', tone: '' };
  return { text: `${fmt ? fmt(d) : signed(d, dp, unit)} vs last week`, tone: good === 0 ? '' : Math.sign(d) === good ? 'pos' : 'neg' };
}

function Tiles({ rep, targets, profile }) {
  const kT = targets.kcal ? Math.round(targets.kcal) : null;
  const pT = protTarget(targets) ? Math.round(protTarget(targets)) : null;
  const prev = rep.prev || {};
  const goal = profile.goal;
  const wTone = rep.weightChange == null || Math.abs(rep.weightChange) < 0.1 ? '' : goal === 'lose' ? (rep.weightChange < 0 ? 'pos' : 'neg') : goal === 'gain' ? (rep.weightChange > 0 ? 'pos' : 'neg') : '';
  return html`<div class="rp-tiles" data-test="rp-tiles">
    <${Tile} icon="monitor_weight" label="Weight trend" value=${rep.weightChange == null ? '—' : signed(rep.weightChange, 1, ' kg')}
      sub=${rep.weightChange == null ? 'Weigh in a few times a week' : 'change over the week'} delta=${wTone ? { text: wTone === 'pos' ? 'towards your goal' : 'away from your goal', tone: wTone } : null} />
    <${Tile} icon="local_fire_department" label="Calories" value=${rep.avgKcal == null ? '—' : fmtNum(rep.avgKcal)}
      sub=${`avg a day${kT ? ` · target ${fmtNum(kT)}` : ''} · ${rep.loggedDays || 0} of 7 days logged`} delta=${vsLast(rep.avgKcal, prev.avgKcal, { good: 0 })} />
    <${Tile} icon="egg" label="Protein" value=${rep.avgProtein == null ? '—' : `${fmtNum(rep.avgProtein)} g`}
      sub=${`avg a day${pT ? ` · target ${fmtNum(pT)} g` : ''}`} delta=${vsLast(rep.avgProtein, prev.avgProtein, { unit: ' g', good: 1 })} />
    <${Tile} icon="check_circle" label="Protein days" value=${`${fmtNum(rep.proteinDays || 0)} / ${fmtNum(rep.loggedDays || 0)}`}
      sub="logged days at your protein target" delta=${vsLast(rep.proteinDays, prev.proteinDays, { good: 1, fmt: (d) => signed(d, 0, d === 1 || d === -1 ? ' day' : ' days') })} />
    <${Tile} icon="fitness_center" label="Workouts" value=${`${fmtNum(rep.workouts || 0)}${profile.trainingDays ? ` / ${profile.trainingDays}` : ''}`}
      sub=${`${fmtNum(rep.sets || 0)} hard sets${rep.cardioMin ? ` · ${fmtNum(rep.cardioMin)} min cardio` : ''}`} delta=${vsLast(rep.workouts, prev.workouts, { good: 1 })} />
    <${Tile} icon="bedtime" label="Sleep" value=${rep.avgSleepMin == null ? '—' : fmtMin(rep.avgSleepMin)}
      sub="average a night" delta=${vsLast(rep.avgSleepMin, prev.avgSleepMin, { good: 1, fmt: (d) => `${d > 0 ? '+' : MINUS}${fmtNum(Math.abs(d))} min` })} />
    <${Tile} icon="directions_walk" label="Steps" value=${rep.avgSteps == null ? '—' : fmtNum(rep.avgSteps)}
      sub="average a day" delta=${vsLast(rep.avgSteps, prev.avgSteps, { good: 1 })} />
    <${Tile} icon="medication" label="Medicines" value=${rep.adherencePct == null ? '—' : `${rep.adherencePct}%`}
      sub=${rep.adherencePct == null ? 'No medicines scheduled' : `of doses taken${rep.missedDoses ? ` · ${rep.missedDoses} missed or skipped` : ''}`} delta=${vsLast(rep.adherencePct, prev.adherencePct, { unit: '%', good: 1 })} />
  </div>`;
}

function FoodWeek({ rep, data }) {
  const [what, setWhat] = useState('kcal');
  const days = Array.from({ length: 7 }, (_, i) => addDays(rep.from, i));
  const kT = data.targets.kcal ? Math.round(data.targets.kcal) : null;
  const pT = protTarget(data.targets) ? Math.round(protTarget(data.targets)) : null;
  const rows = days.map((x) => {
    const v = data.intakeByDate[x] || {};
    return { date: x, label: DAY1[new Date(`${x}T12:00:00Z`).getUTCDay()], title: fmtDate(x, { weekday: true }), value: Math.round(what === 'kcal' ? v.kcal || 0 : v.protein || 0) };
  });
  const any = rows.some((r) => r.value > 0);
  const kcalColor = (v) => (!kT ? '#e2a07f' : Math.abs(v - kT) <= kT * 0.1 ? '#1a7a63' : v > kT ? '#c2492a' : '#e8b89d');
  return html`<${Card} class="f-wrap-head" title="Food this week" sub=${what === 'kcal' ? 'Calories each day against your target' : 'Protein each day against your target'}
    action=${html`<${Segmented} value=${what} onChange=${setWhat} label="Show" options=${[{ value: 'kcal', label: 'Calories' }, { value: 'protein', label: 'Protein' }]} />`}>
    ${any ? html`<${DayBars} data=${rows} goal=${what === 'kcal' ? kT : pT} goalLabel=${what === 'kcal' ? (kT ? `${fmtNum(kT)} kcal` : '') : (pT ? `${pT} g` : '')}
        color="#8fc7b1" hitColor="#1a7a63" colorOf=${what === 'kcal' ? kcalColor : null} height=${180} aria=${what === 'kcal' ? 'Calories per day' : 'Protein per day'}
        format=${(v) => (what === 'kcal' ? fmtNum(v) : `${fmtNum(v)} g`)} tip=${(v) => (what === 'kcal' ? `${fmtNum(v)} kcal` : `${fmtNum(v)} g protein`)} />
      ${what === 'kcal' ? html`<div class="legend mt-8">
          <span><i style="background:#1a7a63"></i>On target (±10%)</span><span><i style="background:#c2492a"></i>Over</span>
          <span><i style="background:#e8b89d"></i>Under</span><span>Empty = not logged</span>
        </div>`
        : html`<div class="legend mt-8"><span><i style="background:#1a7a63"></i>Reached your protein target</span><span><i style="background:#8fc7b1"></i>Below it</span><span>Empty = not logged</span></div>`}`
    : html`<p class="small muted">No food logged this week. <a href="#/food">Log a meal</a> to see your calories and protein here.</p>`}
  <//>`;
}

function ListCard({ title, icon, tone, items, empty, test }) {
  return html`<${Card} title=${title} class=${`rp-list-card ${tone}`}>
    ${items.length ? html`<ul class="rp-list" data-test=${test}>${items.map((x) => html`<li><span class=${`rp-li-icon ${tone}`}><${Icon} name=${icon} /></span>
      <span class="grow">${typeof x === 'string' ? x : x.text || x.title || ''}</span></li>`)}</ul>` : html`<p class="small muted">${empty}</p>`}
  <//>`;
}

export default function Insights() {
  const s = useH();
  const [k, setK] = useState(0);
  const { data, rep, score } = useReport(k);
  if (!rep) return html`<div class="page"><${Card}><p class="muted small">The weekly report couldn’t be worked out — please try again in a moment.</p><//></div>`;
  const oldest = [s.body, s.workouts, s.daily, s.foods].flat().reduce((m, r) => (r && r.date && (!m || r.date < m) ? r.date : m), null);
  const canBack = k < 12 && oldest && oldest < rep.from;
  const label = k === 0 ? 'Last 7 days' : k === 1 ? 'The week before' : `${k} weeks back`;
  return html`<div class="page rp-page">
    <div class="rp-switch" data-test="rp-switch">
      <${IconButton} icon="chevron_left" label="Previous week" outlined disabled=${!canBack} onClick=${() => setK(k + 1)} />
      <div class="rp-range"><b>${label}</b><span class="small muted">${fmtDate(rep.from, { weekday: true })} – ${fmtDate(rep.to, { weekday: true, year: true })}</span></div>
      <${IconButton} icon="chevron_right" label="Next week" outlined disabled=${k === 0} onClick=${() => setK(k - 1)} />
      <span class="grow"></span>
      <${Button} icon="auto_awesome" variant="secondary" onClick=${() => askAssistant(ASK)} data-test="rp-ask">Ask the coach about my week<//>
    </div>
    <div class="grid mt-16">
      <div class="span-4 stack">
        <${Card} title="Health score" sub="Out of 100 — built from the parts below. Missing data doesn’t count against you." class="rp-score-card">
          <div class="rp-ring" data-test="rp-score"><${ScoreRing} score=${score} size=${150} /></div>
          ${score && score.available != null && html`<p class="xs muted center mt-8">Based on ${score.available} of ${(score.parts || []).length} parts</p>`}
          <${PartsList} parts=${(score && score.parts) || []} />
        <//>
      </div>
      <div class="span-8 stack">
        <${Tiles} rep=${rep} targets=${data.targets} profile=${data.profile} />
        <div class="grid rp-pair">
          <div class="span-6"><${ListCard} title="Highlights" icon="star" tone="pos" items=${rep.highlights || []} test="rp-highlights"
            empty="Log food, workouts and weigh-ins this week and your wins show up here." /></div>
          <div class="span-6"><${ListCard} title="Things to watch" icon="flag" tone="warn" items=${rep.watch || []} test="rp-watch"
            empty="Nothing to worry about this week — keep it up." /></div>
        </div>
        <${FoodWeek} rep=${rep} data=${data} />
        <div class="rp-coach">
          <${Icon} name="auto_awesome" />
          <div class="grow"><b>Want a plan for next week?</b><div class="small muted">The coach reads this report and suggests one or two things to focus on.</div></div>
          <${Button} icon="auto_awesome" onClick=${() => askAssistant(ASK)}>Ask the coach<//>
        </div>
      </div>
    </div>
    <p class="xs muted center mt-16">A summary to motivate you, not a medical assessment.</p>
  </div>`;
}

/** Today page: this week's score and the two parts with the most room to improve. */
export function ScoreCard() {
  const { score } = useReport(0);
  if (!score) return null;
  const improve = (score.parts || []).filter((p) => !p.missing && p.pct < 100).sort((a, b) => a.pct - b.pct).slice(0, 2);
  return html`<${Card} title="Health score" sub="Last 7 days" class="rp-today" action=${html`<${CardLink} href="/insights">Weekly report<//>`}>
    <div class="row gap-16 rp-today-row" data-test="rp-today">
      <${ScoreRing} score=${score} size=${100} />
      <div class="grow min0">
        ${score.score == null ? html`<p class="small muted">Log food, a workout and a few weigh-ins this week to get your score.</p>`
        : improve.length ? html`<div class="label">Most room to improve</div>
          ${improve.map((p) => html`<div class="rp-imp"><${Icon} name=${PART_ICON[p.key] || 'insights'} /><div class="min0"><b>${p.label}</b><div class="xs muted">${p.note}</div></div></div>`)}`
          : html`<p class="small">Every part is at full marks — brilliant week.</p>`}
      </div>
    </div>
  <//>`;
}

export const MODALS = {};
