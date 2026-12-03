// Weight & body: your daily weigh-ins with the smoothed trend underneath, where it's heading, plateaus, how many calories
// you really burn (from your weigh-ins and food log), measurements and history. Daily weight jumps with water — the trend
// line is what matters.
import { html, useState, useMemo, useWidth, cx } from '../../../js/lib/ui.js';
import { diffDays } from '../../../js/lib/dates.js';
import { monotonePath } from '../../../js/components/charts.js';
import {
  Card, CardLink, Icon, Button, IconButton, Badge, Empty, Modal, Field, Segmented, Sparkline, Stat, ProgressBar, fmtDate, fmtNum, fmtKg,
} from '../kit.js';
import { useH, today, addDays, weightTrend, adaptive, targetsNow, addBody, removeBody, toast, confirmH, openModal, closeModal } from '../store.js';
import { weightStats } from '../core/weight.js';
import { ACTIVITY, KCAL_PER_KG } from '../core/nutrition.js';

const MINUS = '\u2212';
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const blank = (v) => String(v ?? '').trim() === '';
/** +0.4 kg / −1.2 kg / ±0 kg */
export const signedKg = (v, dp = 1, unit = ' kg') => (v == null || !Number.isFinite(Number(v)) ? '—'
  : `${Number(v) > 0 ? '+' : Number(v) < 0 ? MINUS : '±'}${fmtNum(Math.abs(Number(v)), dp)}${unit}`);
function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { console.warn('[body]', e); return fallback; }
}
/** 'pos' when a change moves you toward your goal, 'neg' when away, '' when it's too small to matter. */
function toneFor(goal, v) {
  if (v == null || Math.abs(v) < 0.1) return '';
  if (goal === 'lose') return v < 0 ? 'pos' : 'neg';
  if (goal === 'gain') return v > 0 ? 'pos' : 'neg';
  return Math.abs(v) < 0.3 ? 'pos' : 'neg';
}
const SOURCE = { manual: '', health_connect: 'Phone', import: 'Imported', apple_health: 'Apple Health' };
const MEASURES = [['waist_cm', 'Waist', 'cm', -1], ['chest_cm', 'Chest', 'cm', 1], ['hips_cm', 'Hips', 'cm', -1], ['arm_cm', 'Arm', 'cm', 1],
  ['thigh_cm', 'Thigh', 'cm', 0], ['neck_cm', 'Neck', 'cm', -1], ['body_fat', 'Body fat', '%', -1]];
const WATER_NOTE = 'Your weight can jump 1–2 kg from one day to the next because of water, salt, carbs and digestion. '
  + 'The trend line smooths that out — judge progress by the trend, not a single weigh-in.';
const BMI_WORDS = { underweight: 'Under the healthy range', normal: 'In the healthy range', overweight: 'A little above the healthy range', obese: 'Above the healthy range' };

function useWeightData() {
  const s = useH();
  const d = today();
  const p = s.profile || {};
  const weights = useMemo(() => s.body.filter((b) => b && Number(b.kg) > 0), [s.dataVersion]);
  const st = useMemo(() => safe(() => weightStats(weights, { today: d, goalKg: p.goalKg, heightCm: p.heightCm })), [s.dataVersion, d, p.goalKg, p.heightCm]);
  return { s, d, p, weights, st, pts: weightTrend() };
}

// ------------------------------------------------------------------ chart: daily dots + trend line (+ goal when it's in view)
function niceStep(raw) {
  for (const v of [0.2, 0.5, 1, 2, 2.5, 5, 10, 20]) if (v >= raw) return v;
  return 50;
}
function WeightChart({ points, from, to, goalKg, height = 270 }) {
  const [ref, width] = useWidth(640);
  const [hover, setHover] = useState(null);
  const pts = points.filter((p) => p.date >= from && p.date <= to);
  if (pts.length < 2) return html`<div ref=${ref} class="bd-chart-empty small muted">Weigh in on a few more days to see your chart.</div>`;
  const padL = 40;
  const padR = 14;
  const padT = 16;
  const padB = 26;
  const w = Math.max(width, 260);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const span = Math.max(1, diffDays(from, to));
  const x = (date) => padL + (diffDays(from, date) / span) * innerW;
  const vals = pts.flatMap((p) => [p.kg, p.trend]).filter((v) => v != null);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const goalIn = goalKg > 0 && goalKg >= lo - 2 && goalKg <= hi + 2;
  if (goalIn) { lo = Math.min(lo, goalKg); hi = Math.max(hi, goalKg); }
  const step = niceStep((hi - lo) / 4 || 0.5);
  lo = Math.floor((lo - step * 0.3) / step) * step;
  hi = Math.ceil((hi + step * 0.3) / step) * step;
  const y = (v) => padT + innerH - ((v - lo) / (hi - lo)) * innerH;
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 10) / 10);
  const labels = [0, 0.25, 0.5, 0.75, 1].map((f) => addDays(from, Math.round(span * f)));
  const line = monotonePath(pts.map((p) => [x(p.date), y(p.trend)]));
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = padL + ((e.clientX - r.left) / r.width) * innerW;
    let best = 0;
    pts.forEach((p, i) => { if (Math.abs(x(p.date) - mx) < Math.abs(x(pts[best].date) - mx)) best = i; });
    setHover(best);
  };
  const hp = hover != null ? pts[hover] : null;
  const last = pts[pts.length - 1];
  return html`<div class="chart bd-chart" ref=${ref} data-test="bd-chart">
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label=${`Weight chart — trend ${fmtKg(last.trend)} on ${fmtDate(last.date)}`}>
      ${ticks.map((t) => html`<g><line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(t)} y2=${y(t)} />
        <text class="axis" x=${padL - 8} y=${y(t) + 4} text-anchor="end">${fmtNum(t, 1)}</text></g>`)}
      ${labels.map((l, i) => html`<text class="axis" x=${x(l)} y=${height - 6} text-anchor=${i === 0 ? 'start' : i === 4 ? 'end' : 'middle'}>${fmtDate(l)}</text>`)}
      ${goalIn && html`<g><line x1=${padL} x2=${w - padR} y1=${y(goalKg)} y2=${y(goalKg)} stroke="#b0730f" stroke-width="1.25" stroke-dasharray="5 5" opacity="0.85" />
        <text x=${w - padR} y=${y(goalKg) - 6} text-anchor="end" class="bd-goal-label">Goal ${fmtKg(goalKg)}</text></g>`}
      ${pts.map((p) => p.kg != null && html`<circle cx=${x(p.date)} cy=${y(p.kg)} r=${pts.length > 150 ? 2 : 3} class="bd-dot" />`)}
      <path d=${line} fill="none" stroke="#0e5a4a" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
      ${hp ? html`<g><line class="hover-line" x1=${x(hp.date)} x2=${x(hp.date)} y1=${padT} y2=${padT + innerH} />
          ${hp.kg != null && html`<circle cx=${x(hp.date)} cy=${y(hp.kg)} r="4.5" fill="#c9952d" stroke="#fff" stroke-width="1.5" />`}
          <circle cx=${x(hp.date)} cy=${y(hp.trend)} r="4.5" fill="#fff" stroke="#0e5a4a" stroke-width="2" /></g>`
        : html`<g><circle cx=${x(last.date)} cy=${y(last.trend)} r="7" fill="#0e5a4a" opacity="0.15" />
          <circle cx=${x(last.date)} cy=${y(last.trend)} r="3.8" fill="#fff" stroke="#0e5a4a" stroke-width="2" /></g>`}
      <rect x=${padL} y="0" width=${innerW} height=${height} fill="transparent" style="cursor:crosshair"
        onPointerMove=${onMove} onPointerDown=${onMove} onPointerLeave=${() => setHover(null)} />
    </svg>
    ${hp && html`<div class="chart-tip" style=${`left:${(x(hp.date) / w) * 100}%;top:${Math.min(y(hp.trend), hp.kg != null ? y(hp.kg) : Infinity)}px`}>
      <div class="tt">${fmtDate(hp.date, { weekday: true })}</div>
      ${hp.kg != null && html`<div class="tr"><span><i style="background:#c9952d"></i> Weigh-in</span><b>${fmtKg(hp.kg)}</b></div>`}
      <div class="tr"><span><i style="background:#0e5a4a"></i> Trend</span><b>${fmtKg(hp.trend)}</b></div>
    </div>`}
    <div class="legend mt-8"><span><i class="f-legend-dot" style="background:#c9952d"></i>Daily weigh-in</span><span><i style="background:#0e5a4a;height:3px"></i>Trend</span>
      ${goalIn ? html`<span><i class="dash" style="background:#b0730f"></i>Goal</span>`
        : goalKg > 0 && html`<span>Goal ${fmtKg(goalKg)} is ${goalKg < lo ? 'below' : 'above'} this range</span>`}</div>
  </div>`;
}

// ------------------------------------------------------------------ 'body-add' modal
const FIELDS = ['kg', 'body_fat', 'waist_cm', 'chest_cm', 'hips_cm', 'arm_cm', 'thigh_cm', 'neck_cm'];
const manualOn = (body, day) => body.find((b) => b.date === day && (b.source || 'manual') === 'manual') || null;
const fillFrom = (row) => Object.fromEntries(FIELDS.map((k) => [k, row && row[k] != null ? String(row[k]) : '']));

function BodyAddModal({ date, measure }) {
  const s = useH();
  const [day, setDay] = useState(date || today());
  const existing = manualOn(s.body, day);
  const [f, setF] = useState(() => fillFrom(existing));
  const [open, setOpen] = useState(() => !!measure || (existing && MEASURES.some(([k]) => existing[k] != null)));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrs((x) => (x[k] ? { ...x, [k]: '' } : x)); };
  function pickDay(v) {
    setDay(v);
    setErrs((x) => ({ ...x, day: '' }));
    const row = manualOn(s.body, v);
    if (row) setF(fillFrom(row));
  }
  async function save() {
    const next = {};
    if (!day) next.day = 'Pick a date';
    else if (day > today()) next.day = 'Pick today or an earlier date';
    const kg = num(f.kg);
    if (!(kg >= 20 && kg <= 350)) next.kg = 'Enter your weight in kg (20–350)';
    if (!blank(f.body_fat) && !(num(f.body_fat) >= 3 && num(f.body_fat) <= 70)) next.body_fat = 'Body fat should be between 3 and 70%';
    for (const [k] of MEASURES) if (k !== 'body_fat' && !blank(f[k]) && !(num(f[k]) >= 10 && num(f[k]) <= 250)) next[k] = 'Enter centimetres between 10 and 250';
    setErrs(next);
    if (Object.keys(next).length) {
      if (MEASURES.some(([k]) => next[k])) setOpen(true);
      return;
    }
    setBusy(true);
    try {
      const row = { date: day, source: 'manual' };
      for (const k of FIELDS) if (!blank(f[k])) row[k] = Math.round(num(f[k]) * 10) / 10;
      await addBody(row);
      toast(`Saved ${fmtKg(kg)} for ${day === today() ? 'today' : fmtDate(day)}`, { tone: 'success', icon: 'monitor_weight' });
      closeModal();
    } catch {
      setBusy(false);
    }
  }
  const cm = (k, label) => html`<${Field} label=${label} htmlFor=${`bd-${k}`} error=${errs[k]}>
    <div class="f-in">
      <input id=${`bd-${k}`} class="input" inputmode="decimal" placeholder="—" value=${f[k]} aria-invalid=${!!errs[k]} onInput=${(e) => set(k, e.currentTarget.value)} />
      <span>${k === 'body_fat' ? '%' : 'cm'}</span>
    </div>
  <//>`;
  return html`<${Modal} title="Add weight" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save} data-test="bd-save">Save<//>`}>
    <div class="bd-kg-field">
      <input id="bd-kg" inputmode="decimal" placeholder="0.0" aria-label="Weight in kg" aria-invalid=${!!errs.kg} value=${f.kg} data-test="bd-kg" autofocus
        onInput=${(e) => set('kg', e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === 'Enter') save(); }} />
      <span>kg</span>
    </div>
    ${errs.kg ? html`<span class="field-error bd-center" role="alert">${errs.kg}</span>`
      : existing && existing.kg ? html`<p class="xs muted bd-center">You logged ${fmtKg(existing.kg)} on this day — saving replaces it.</p>`
        : html`<p class="xs muted bd-center">Best: first thing in the morning, after the toilet, before breakfast.</p>`}
    <div class="form-grid mt-16">
      <${Field} label="Date" htmlFor="bd-date" error=${errs.day}>
        <input id="bd-date" class="input" type="date" max=${today()} value=${day} aria-invalid=${!!errs.day} onInput=${(e) => pickDay(e.currentTarget.value)} />
      <//>
      ${cm('body_fat', 'Body fat (optional)')}
    </div>
    <button type="button" class="link-btn small mt-16 bd-more" aria-expanded=${open} onClick=${() => setOpen(!open)}>
      <${Icon} name=${open ? 'expand_less' : 'expand_more'} />${open ? 'Hide measurements' : 'Add measurements (optional)'}
    </button>
    ${open && html`<div class="form-grid mt-12 bd-measure">
      ${cm('waist_cm', 'Waist')}${cm('hips_cm', 'Hips')}${cm('chest_cm', 'Chest')}${cm('arm_cm', 'Arm')}${cm('thigh_cm', 'Thigh')}${cm('neck_cm', 'Neck')}
      <p class="xs muted full">Measure at the same spot each time, relaxed, tape snug but not tight. Waist: at the belly button.</p>
    </div>`}
  <//>`;
}

// ------------------------------------------------------------------ page cards
function StatsCard({ st, p }) {
  if (!st) return null;
  const goal = p.goal;
  const latest = st.latest;
  return html`<${Card} title="Where you are" sub=${latest ? `Last weigh-in ${latest.date === today() ? 'today' : fmtDate(latest.date, { weekday: true })}` : ''}
    action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('body-add', {})} data-test="bd-add">Add weight<//>`}>
    <div class="bd-stats" data-test="bd-stats">
      <${Stat} label="Latest" value=${latest ? fmtKg(latest.kg) : '—'} sub="Your last weigh-in" />
      <${Stat} label="Trend" value=${fmtKg(st.trendNow)} sub="Smoothed — the real number" />
      <${Stat} label="7-day change" value=${signedKg(st.change7)} tone=${toneFor(goal, st.change7)} sub="Trend vs a week ago" />
      <${Stat} label="30-day change" value=${signedKg(st.change30)} tone=${toneFor(goal, st.change30)} sub="Trend vs a month ago" />
      <${Stat} label="Pace" value=${st.ratePerWeek == null ? '—' : signedKg(st.ratePerWeek, 2, '')} tone=${toneFor(goal, st.ratePerWeek)}
        sub=${st.ratePerWeek == null ? 'Needs 2 weeks of weigh-ins' : `kg a week${p.ratePerWeek && goal !== 'maintain' ? ` · plan ${goal === 'gain' ? '+' : MINUS}${fmtNum(p.ratePerWeek, 2)}` : ''}`} />
      <${Stat} label="BMI" value=${st.bmi ? fmtNum(st.bmi, 1) : '—'} sub=${st.bmi ? `${BMI_WORDS[st.bmiCategory] || ''} · a rough guide` : 'Add your height in Profile'} />
    </div>
  <//>`;
}

const PLATEAU_TIPS = [
  'Weigh or measure your food for a few days — portions quietly creep up.',
  'Look at weekends: two big days can undo five careful ones.',
  'Keep protein high and keep lifting, so what you lose is fat, not muscle.',
  'Add 1,500–2,000 steps a day — about a 15-minute walk.',
  'Sleep 7+ hours — short sleep makes you hungrier.',
  'Been dieting for months? A week or two at maintenance can help you restart.',
];

function GoalCard({ st, p, pts }) {
  const goalKg = Number(p.goalKg) || null;
  if (!goalKg) {
    return html`<${Card} title="Your goal"><p class="small muted">Set a goal weight in <a href="#/profile">Profile & goals</a> and you’ll see when you’re likely to get there.</p><//>`;
  }
  const now = st && st.trendNow;
  const start = Number(p.startKg) || (pts[0] && pts[0].kg) || now;
  const total = Math.abs(start - goalKg);
  const doneKg = now != null && Math.sign(goalKg - start) === Math.sign(now - start) ? Math.min(total, Math.abs(now - start)) : 0;
  const left = st && st.toGoal != null ? Math.abs(st.toGoal) : null;
  const rate = st ? st.ratePerWeek : null;
  const tooFast = p.goal === 'lose' && rate != null && rate < 0 && now && Math.abs(rate) / now > 0.01;
  let msg;
  if (st && st.projection && st.projection.weeks === 0) msg = html`<b>You’re at your goal</b> — well done. Keep the habits that got you here.`;
  else if (st && st.projection) {
    const when = fmtDate(st.projection.date, { year: true });
    const weeks = fmtNum(Math.ceil(st.projection.weeks));
    msg = html`At your current pace (${signedKg(rate, 2)} a week) you’ll reach <b>${fmtKg(goalKg)}</b> around <b>${when}</b> — about ${weeks} weeks.`;
  } else if (rate == null) msg = 'Weigh in a few times a week for two weeks and you’ll see when you’re likely to reach your goal.';
  else msg = `Your trend isn’t moving towards ${fmtKg(goalKg)} right now (${signedKg(rate, 2)} a week). Small, steady changes to food and steps will turn it around.`;
  return html`<${Card} title="Your goal" sub=${`${fmtKg(start)} → ${fmtKg(goalKg)}`}>
    <div data-test="bd-goal">
      <div class="row between xs"><span class="muted">Progress</span><b class="num">${fmtNum(doneKg, 1)} <span class="muted">of ${fmtNum(total, 1)} kg</span></b></div>
      <div class="mt-4"><${ProgressBar} value=${Math.round(doneKg * 10) / 10} target=${Math.round(total * 10) / 10} /></div>
      <p class="small mt-12">${left != null ? html`<b class="num">${fmtKg(left)}</b> to go. ` : ''}${msg}</p>
      ${tooFast && html`<div class="callout warn mt-12"><${Icon} name="warning" /><span>You’re losing faster than about 1% of your weight a week — that can cost muscle. Eating a little more is fine.</span></div>`}
      ${st && st.plateau && html`<div class="callout info mt-12" data-test="bd-plateau"><${Icon} name="trending_flat" />
        <div><b>Your trend has been flat for about ${fmtNum(st.plateauWeeks)} weeks.</b> That’s normal and it happens to everyone. A few things that help:
          <ul class="bd-tips">${PLATEAU_TIPS.map((t) => html`<li>${t}</li>`)}</ul></div></div>`}
    </div>
  <//>`;
}

const CONF = { high: ['pos', 'Solid estimate'], medium: ['info', 'Good estimate'], low: ['warn', 'Rough estimate'] };
function TdeeCard() {
  const s = useH();
  const a = adaptive();
  const t = targetsNow() || {};
  const p = s.profile || {};
  const formula = t.bmr && ACTIVITY[p.activity] ? Math.round((t.bmr * ACTIVITY[p.activity]) / 10) * 10 : null;
  if (!a) {
    return html`<${Card} title="Calories you really burn" sub="Worked out from your own weigh-ins and food log">
      <p class="small muted" data-test="bd-tdee">Log your food and weigh in on most days for about 3 weeks — then Artha works out how many calories you really burn a day.
        ${formula ? ` Until then your target uses the standard formula (age, height, weight and activity): about ${fmtNum(formula)} kcal a day.` : ''}</p>
    <//>`;
  }
  const [tone, label] = CONF[a.confidence] || CONF.low;
  const moved = Math.abs(a.trendChangeKg) < 0.05 ? 'stayed about the same' : `${a.trendChangeKg < 0 ? 'went down' : 'went up'} ${fmtKg(Math.abs(a.trendChangeKg))}`;
  // Your own pace (Profile), with the same 25% cap as your calorie target — not a fixed 0.5 kg / 550 kcal.
  const rate = Number(p.ratePerWeek) > 0 ? Number(p.ratePerWeek) : 0.5;
  const cut = Math.round(Math.min((rate * KCAL_PER_KG) / 7, a.tdee * 0.25) / 10) * 10;
  return html`<${Card} title="Calories you really burn" sub="Worked out from your own weigh-ins and food log" action=${html`<${Badge} tone=${tone}>${label}<//>`}>
    <div data-test="bd-tdee">
      <div class="bd-tdee num">${fmtNum(a.tdee)}<small> kcal a day</small></div>
      <p class="small mt-8">From your weigh-ins and food log, you burn about <b>${fmtNum(a.tdee)} kcal a day</b>.</p>
      <p class="small muted mt-8">Over the last ${a.days} days you ate about ${fmtNum(a.avgIntake)} kcal a day (food logged on ${a.loggedDays ?? '—'} days) and your weight ${moved}.
        ${formula ? ` The standard formula (age, height, weight and activity) guessed ${fmtNum(formula)} kcal.` : ''}</p>
      <p class="xs muted mt-8">${a.confidence !== 'low' ? 'Your daily calorie target now uses this number.' : 'Once this estimate firms up, your calorie target will use it.'}
        ${p.goal === 'lose' ? ` To lose about ${fmtNum(rate, 2)} kg a week, eat roughly ${fmtNum(cut)} kcal less than this.` : ''} It’s an estimate — log consistently and it gets sharper.</p>
    </div>
  <//>`;
}

function MeasurementsCard() {
  const s = useH();
  const rows = MEASURES.map(([k, label, unit, good]) => {
    const list = s.body.filter((b) => b && num(b[k]) > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!list.length) return null;
    const first = list[0];
    const last = list[list.length - 1];
    const change = list.length > 1 ? Math.round((num(last[k]) - num(first[k])) * 10) / 10 : null;
    const tone = change == null || Math.abs(change) < 0.1 || !good ? '' : Math.sign(change) === good ? 'pos' : 'warn-text';
    return { k, label, unit, first, last, change, tone };
  }).filter(Boolean);
  return html`<${Card} title="Measurements" sub="Waist and body fat often move when the scale doesn’t"
    action=${html`<${Button} size="sm" variant="secondary" icon="straighten" onClick=${() => openModal('body-add', { measure: true })}>Add<//>`}>
    ${!rows.length ? html`<p class="small muted">Add your waist, hips, chest or arm every couple of weeks — it shows fat loss and muscle gain the scale can hide.</p>`
    : html`<div class="table-wrap"><table class="table bd-table" data-test="bd-measure">
      <thead><tr><th>Measure</th><th class="num">Latest</th><th class="num">Change</th><th class="hide-sm">Since</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr>
        <td><b>${r.label}</b></td>
        <td class="num">${fmtNum(r.last[r.k], 1)} ${r.unit}<div class="xs muted">${fmtDate(r.last.date)}</div></td>
        <td class=${cx('num', r.tone)}>${r.change == null ? '—' : signedKg(r.change, 1, ` ${r.unit}`)}</td>
        <td class="hide-sm xs muted">${r.change == null ? 'first entry' : fmtDate(r.first.date, { year: true })}</td>
      </tr>`)}</tbody>
    </table></div>`}
  <//>`;
}

function HistoryCard() {
  const s = useH();
  const [all, setAll] = useState(false);
  const list = s.body.filter((b) => b && b.date).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const shown = all ? list : list.slice(0, 12);
  async function del(b) {
    const phone = b.source && b.source !== 'manual';
    const ok = await confirmH({
      title: 'Delete this entry?', confirmLabel: 'Delete', tone: 'danger',
      body: `${b.kg ? fmtKg(b.kg) : 'Measurements'} on ${fmtDate(b.date, { weekday: true, year: true })} will be removed.`
        + (phone ? ' It came from your phone or a file, so it may come back the next time they sync.' : ''),
    });
    if (!ok) return;
    try { await removeBody(b.id); toast('Entry deleted', { icon: 'delete' }); } catch { /* toast shown by the store */ }
  }
  return html`<${Card} title="History" sub="Every weigh-in — tap the bin to remove a wrong one">
    <div class="list bd-hist" data-test="bd-history">
      ${shown.map((b, i) => {
        const prev = list.slice(i + 1).find((x) => Number(x.kg) > 0);
        const ch = Number(b.kg) > 0 && prev ? Math.round((b.kg - prev.kg) * 10) / 10 : null;
        const extra = [b.body_fat ? `${fmtNum(b.body_fat, 1)}% fat` : '', MEASURES.some(([k]) => k !== 'body_fat' && b[k]) ? 'measurements' : ''].filter(Boolean).join(' · ');
        return html`<div class="list-row bd-hist-row" key=${b.id}>
          <div class="grow"><b>${fmtDate(b.date, { weekday: true })}</b>${extra && html`<span class="xs muted"> · ${extra}</span>`}
            ${SOURCE[b.source] && html` <${Badge}>${SOURCE[b.source]}<//>`}</div>
          <span class="num bd-hist-kg">${b.kg ? fmtKg(b.kg) : '—'}</span>
          <span class="num xs muted bd-hist-ch">${ch == null ? '' : signedKg(ch)}</span>
          <${IconButton} icon="delete" size="sm" label=${`Delete ${fmtDate(b.date)}`} onClick=${() => del(b)} />
        </div>`;
      })}
    </div>
    ${list.length > 12 && html`<button type="button" class="link-btn small mt-8" onClick=${() => setAll(!all)}>${all ? 'Show less' : `Show all ${list.length}`}</button>`}
  <//>`;
}

const RANGES = [{ value: 30, label: '30 days' }, { value: 90, label: '90 days' }, { value: 180, label: '6 months' }, { value: 365, label: '1 year' }];

export default function Body() {
  const { d, p, weights, st, pts } = useWeightData();
  const [range, setRange] = useState(90);
  if (!weights.length) {
    return html`<div class="page bd-page"><${Card}>
      <${Empty} icon="monitor_weight" title="Track your weight" action=${html`<${Button} icon="add" onClick=${() => openModal('body-add', {})} data-test="bd-add">Add your first weigh-in<//>`}>
        Weigh yourself most mornings. Artha draws the trend underneath the daily ups and downs, shows when you’ll reach your goal and works out how many calories you really burn.
      <//><//></div>`;
  }
  const first = pts.length ? pts[0].date : d;
  const from = addDays(d, -range + 1) < first ? first : addDays(d, -range + 1);
  return html`<div class="page bd-page">
    <div class="grid">
      <div class="span-8">
        <${Card} class="f-wrap-head" title="Your weight" sub="Dots are your daily weigh-ins; the line is the trend underneath — the real change"
          action=${html`<${Segmented} value=${range} onChange=${setRange} label="Range" options=${RANGES} />`}>
          <${WeightChart} points=${pts} from=${from} to=${d} goalKg=${Number(p.goalKg) || null} />
          <div class="callout info mt-12"><${Icon} name="water_drop" /><span>${WATER_NOTE}</span></div>
        <//>
      </div>
      <div class="span-4"><${StatsCard} st=${st} p=${p} /></div>
      <div class="span-4"><${GoalCard} st=${st} p=${p} pts=${pts} /></div>
      <div class="span-4"><${TdeeCard} /></div>
      <div class="span-4"><${MeasurementsCard} /></div>
      <div class="span-12"><${HistoryCard} /></div>
    </div>
  </div>`;
}

/** Today page: today's weigh-in (or a quick “step on the scale” box), the trend, the 7-day change and a sparkline. */
export function WeightTodayCard() {
  const { s, d, p, st, pts } = useWeightData();
  const todayRow = s.body.find((b) => b.date === d && Number(b.kg) > 0 && (b.source || 'manual') === 'manual') || s.body.find((b) => b.date === d && Number(b.kg) > 0);
  const [kg, setKg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    const v = num(kg);
    if (!(v >= 20 && v <= 350)) { setErr('Enter your weight in kg (20–350)'); return; }
    setBusy(true);
    try {
      await addBody({ date: d, kg: Math.round(v * 10) / 10 });
      toast(`Saved ${fmtKg(v)} for today`, { tone: 'success', icon: 'monitor_weight' });
      setKg('');
    } catch { /* toast shown by the store */ }
    setBusy(false);
  }
  const recent = pts.slice(-30).map((x) => x.trend);
  // Placeholder: your last weigh-in, else the starting weight from your profile (not someone else's 70 kg).
  const hint = st && st.latest ? fmtNum(st.latest.kg, 1) : Number(p.startKg) > 0 ? fmtNum(p.startKg, 1) : '70.0';
  return html`<${Card} title="Weight" class="bd-today-card" action=${html`<${CardLink} href="/body">Trend<//>`}>
    <div data-test="bd-today">
      ${todayRow ? html`<div class="row between gap-8">
          <div><div class="label">Today</div><div class="bd-today-kg num">${fmtKg(todayRow.kg)}</div></div>
          <${Button} size="sm" variant="ghost" icon="edit" onClick=${() => openModal('body-add', { date: d })}>Change<//>
        </div>`
        : html`<label class="label" for="bd-quick">Step on the scale</label>
        <div class="row gap-8 mt-4">
          <div class="f-in grow"><input id="bd-quick" class="input" inputmode="decimal" placeholder=${hint} value=${kg}
            aria-invalid=${!!err} data-test="bd-quick" onInput=${(e) => { setKg(e.currentTarget.value); setErr(''); }} onKeyDown=${(e) => { if (e.key === 'Enter') save(); }} /><span>kg</span></div>
          <${Button} loading=${busy} onClick=${save} data-test="bd-quick-save">Save<//>
        </div>
        ${err && html`<span class="field-error mt-4" role="alert">${err}</span>`}`}
      ${st && st.trendNow != null && html`<div class="row between wrap gap-8 mt-12 small">
        <span>Trend <b class="num">${fmtKg(st.trendNow)}</b></span>
        <span class=${cx('num', toneFor(p.goal, st.change7))}>${st.change7 == null ? 'Needs a week of data' : `${signedKg(st.change7)} this week`}</span>
      </div>`}
      ${recent.length > 1 && html`<div class="mt-8"><${Sparkline} values=${recent} color="#0e5a4a" height=${44} /></div>`}
      <p class="xs muted mt-8">Daily weight jumps with water and salt — the trend is what counts.</p>
    </div>
  <//>`;
}

export const MODALS = { 'body-add': BodyAddModal };
