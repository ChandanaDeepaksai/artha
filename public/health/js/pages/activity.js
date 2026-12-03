// Sleep, steps & water: steps against your goal, how long and how regularly you sleep, resting heart rate, and water
// today and this week — from Samsung Health via Health Connect, Apple Health or your own entries.
import { html, useState, useMemo, useWidth, cx } from '../../../js/lib/ui.js';
import { Card, CardLink, Icon, Button, Modal, Field, Segmented, AreaChart, ProgressBar, fmtDate, fmtNum, fmtMin } from '../kit.js';
import { useH, today, addDays, addWater, upsertDaily, targetsNow, toast, openModal, closeModal } from '../store.js';

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const blank = (v) => String(v ?? '').trim() === '';
const DAY1 = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const dowOf = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
const SOURCE_TEXT = { health_connect: 'Samsung Health via Health Connect', apple_health: 'Apple Health', manual: 'you', import: 'an imported file', phone: 'your phone' };
export const sourceText = (src) => SOURCE_TEXT[src] || (src ? String(src).replace(/_/g, ' ') : 'you');
const stepsGoalOf = (p) => Number((p.targets && p.targets.steps) || p.stepsGoal) || 8000;
const waterGoalOf = (p) => Number((targetsNow() || {}).waterMl || (p.targets && p.targets.waterMl)) || 2500;
const lastDays = (d, n) => Array.from({ length: n }, (_, i) => addDays(d, i - n + 1));
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}
/** Minutes since 6 pm for an ISO time in your timezone (so 11:30 pm and 12:30 am sit next to each other). */
function eveningMin(iso, tz) {
  if (!iso) return null;
  try {
    const t = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    return (m - 18 * 60 + 1440) % 1440;
  } catch { return null; }
}
const clock = (eveMin) => {
  const m = Math.round(eveMin + 18 * 60) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};

// ------------------------------------------------------------------ bar chart with a goal line (values, not money)
/** data: [{ date, label, value, title? }] — bars at/over `goal` use `hitColor` (or `colorOf(value)` decides); tooltips use `tip(value)`. */
export function DayBars({ data, height = 190, goal = null, goalLabel = '', color = '#c9952d', hitColor = '#1a7a63', colorOf = null, format = (v) => fmtNum(v), tip = (v) => fmtNum(v), aria = 'Bar chart' }) {
  const [ref, width] = useWidth(600);
  const [hover, setHover] = useState(null);
  const padL = 44;
  const padR = 8;
  const padT = 14;
  const padB = 24;
  const w = Math.max(width, 220);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const top = Math.max(...data.map((x) => x.value || 0), goal || 0) * 1.06;
  const step = niceStep(top / 4);
  const maxY = Math.max(step, Math.ceil(top / step) * step);
  const ticks = [];
  for (let v = 0; v <= maxY + step / 1000; v += step) ticks.push(v);
  const y = (v) => padT + innerH - (Math.max(0, v) / maxY) * innerH;
  const gw = innerW / Math.max(1, data.length);
  const bw = Math.max(4, Math.min(26, gw * 0.62));
  const every = Math.max(1, Math.ceil(data.length / (w < 440 ? 7 : 15)));
  const bar = (x0, v) => {
    const top = y(v);
    const h = y(0) - top;
    if (h <= 0.5) return '';
    const r = Math.min(5, bw / 2, h);
    return `M${x0},${top + h}V${top + r}Q${x0},${top} ${x0 + r},${top}H${x0 + bw - r}Q${x0 + bw},${top} ${x0 + bw},${top + r}V${top + h}Z`;
  };
  const hv = hover != null ? data[hover] : null;
  return html`<div class="chart f-bars" ref=${ref}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label=${aria}>
      ${ticks.map((t) => html`<g><line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(t)} y2=${y(t)} />
        <text class="axis" x=${padL - 8} y=${y(t) + 4} text-anchor="end">${format(t)}</text></g>`)}
      ${data.map((x, i) => {
        const cx0 = padL + i * gw + gw / 2;
        return html`<g opacity=${hover != null && hover !== i ? 0.5 : 1}>
          ${hover === i && html`<rect x=${padL + i * gw + 1} y=${padT} width=${gw - 2} height=${innerH} rx="8" fill="#f4f2ec" />`}
          <path d=${bar(cx0 - bw / 2, x.value || 0)} fill=${colorOf ? colorOf(x.value || 0) : goal && x.value >= goal ? hitColor : color} />
          ${(i % every === 0 || i === data.length - 1) && (i === data.length - 1 || data.length - 1 - i >= every) && html`<text class="axis" x=${cx0} y=${height - 6} text-anchor="middle">${x.label}</text>`}
          <rect x=${padL + i * gw} y="0" width=${gw} height=${height} fill="transparent" onPointerEnter=${() => setHover(i)} onPointerDown=${() => setHover(i)} onPointerLeave=${() => setHover(null)} />
        </g>`;
      })}
      ${goal > 0 && html`<g pointer-events="none"><line x1=${padL} x2=${w - padR} y1=${y(goal)} y2=${y(goal)} stroke="#b0730f" stroke-width="1.25" stroke-dasharray="5 5" opacity="0.85" />
        <text x=${w - padR} y=${y(goal) - 6} text-anchor="end" class="f-goal-label">${goalLabel}</text></g>`}
    </svg>
    ${hv && html`<div class="chart-tip" style=${`left:${((padL + hover * gw + gw / 2) / w) * 100}%;top:${y(hv.value || 0)}px`}>
      <div class="tt">${hv.title || hv.label}</div><div class="tr"><span>${hv.value ? tip(hv.value) : 'No data'}</span></div>
    </div>`}
  </div>`;
}

/** Sleep windows: one bar per night from falling asleep to waking up (6 pm → noon), to show how regular bedtime is. */
function SleepWindows({ nights }) {
  const [ref, width] = useWidth(500);
  const list = nights.filter((n) => n.start != null && n.end != null);
  if (list.length < 3) return html`<div ref=${ref}></div>`;
  const height = 150;
  const padL = 52;
  const padR = 8;
  const padT = 8;
  const padB = 20;
  const w = Math.max(width, 220);
  const innerW = w - padL - padR;
  const innerH = height - padT - padB;
  const lo = Math.max(0, Math.floor((Math.min(...list.map((n) => n.start)) - 30) / 60) * 60);
  const hi = Math.min(18 * 60, Math.ceil((Math.max(...list.map((n) => n.end)) + 30) / 60) * 60);
  const y = (m) => padT + ((m - lo) / Math.max(60, hi - lo)) * innerH;
  const gw = innerW / nights.length;
  const bw = Math.max(4, Math.min(16, gw * 0.5));
  const ticks = [];
  for (let m = lo; m <= hi; m += hi - lo > 600 ? 180 : 120) ticks.push(m);
  return html`<div class="chart ac-windows" ref=${ref}>
    <svg width=${w} height=${height} viewBox=${`0 0 ${w} ${height}`} role="img" aria-label="Bedtime and wake-up time per night">
      ${ticks.map((m) => html`<g><line class="grid-line" x1=${padL} x2=${w - padR} y1=${y(m)} y2=${y(m)} />
        <text class="axis" x=${padL - 6} y=${y(m) + 4} text-anchor="end">${clock(m).replace(':00', '')}</text></g>`)}
      ${nights.map((n, i) => n.start != null && n.end != null && html`<rect x=${padL + i * gw + (gw - bw) / 2} y=${y(n.start)} width=${bw} height=${Math.max(3, y(n.end) - y(n.start))} rx=${bw / 2} fill="#7d8fd6">
        <title>${`${fmtDate(n.date, { weekday: true })}: ${clock(n.start)} → ${clock(n.end)}`}</title></rect>`)}
      ${nights.map((n, i) => (i % Math.ceil(nights.length / 7) === 0) && html`<text class="axis" x=${padL + i * gw + gw / 2} y=${height - 5} text-anchor="middle">${DAY1[dowOf(n.date)]}</text>`)}
    </svg>
  </div>`;
}

// ------------------------------------------------------------------ cards
function SourceStrip({ rows }) {
  const latest = [...rows].filter((r) => r.source).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  return html`<div class="ac-source" data-test="ac-source">
    <${Icon} name=${latest && latest.source === 'health_connect' ? 'sync' : latest && latest.source === 'apple_health' ? 'favorite' : 'edit'} />
    <span class="grow small">${latest
      ? html`From <b>${sourceText(latest.source)}</b> · latest day ${latest.date === today() ? 'today' : fmtDate(latest.date, { weekday: true })}`
      : 'No phone connected yet — numbers you add yourself show up here.'}
      ${(!latest || latest.source === 'manual') && html` · <a href="#/connect">Connect Samsung Health or Apple Health</a>`}</span>
    <${Button} size="sm" variant="secondary" icon="edit" onClick=${() => openModal('activity-add', {})} data-test="ac-add">Add or fix a day<//>
  </div>`;
}

function StepsCard({ by, d, p }) {
  const [n, setN] = useState(14);
  const goal = stepsGoalOf(p);
  const days = lastDays(d, n);
  const data = days.map((x) => ({ date: x, value: Number((by.get(x) || {}).steps) || 0, label: n <= 14 ? DAY1[dowOf(x)] : String(Number(x.slice(8))), title: fmtDate(x, { weekday: true }) }));
  const past = data.filter((x) => x.date < d && x.value > 0);
  const avg = past.length ? past.reduce((a, x) => a + x.value, 0) / past.length : null;
  const hit = past.filter((x) => x.value >= goal).length;
  const best = past.reduce((b, x) => (!b || x.value > b.value ? x : b), null);
  const todayV = (data[data.length - 1] || {}).value || 0;
  const range = html`<${Segmented} value=${n} onChange=${setN} label="Days" options=${[{ value: 14, label: '14 days' }, { value: 30, label: '30 days' }]} />`;
  return html`<${Card} class="f-wrap-head" title="Steps" sub=${`Your goal: ${fmtNum(goal)} a day`} action=${range}>
    <div data-test="ac-steps">
      <div class="f-mini-stats mb-12">
        <div><b class="num">${fmtNum(todayV)}</b><span>today so far</span></div>
        <div><b class="num">${avg == null ? '—' : fmtNum(avg)}</b><span>daily average</span></div>
        <div><b class="num">${fmtNum(hit)}/${fmtNum(past.length)}</b><span>days at goal</span></div>
        <div><b class="num">${best ? fmtNum(best.value) : '—'}</b><span>best${best ? ` · ${fmtDate(best.date)}` : ''}</span></div>
      </div>
      <${DayBars} data=${data} goal=${goal} goalLabel=${`Goal ${fmtNum(goal)}`} color="#d9b25f" hitColor="#1a7a63" aria=${`Steps for the last ${n} days`}
        format=${(v) => (v >= 1000 ? `${fmtNum(v / 1000, 1)}k` : fmtNum(v))} tip=${(v) => `${fmtNum(v)} steps`} />
      <p class="xs muted mt-8">${avg != null && avg < goal
        ? `About ${fmtNum(Math.max(0, goal - avg))} more steps a day reaches your goal — a 15-minute walk after a meal adds roughly 1,500–2,000.`
        : avg != null ? 'You’re averaging above your goal — great for heart health and appetite control.' : 'Steps arrive from your phone or watch once it’s connected.'}</p>
    </div>
  <//>`;
}

function SleepCard({ by, d, p, tz }) {
  const goalH = Number(p.sleepGoalH) || 8;
  const days = lastDays(d, 14);
  const rows = days.map((x) => by.get(x) || {});
  const data = days.map((x, i) => ({ date: x, value: rows[i].sleep_min ? Math.round((rows[i].sleep_min / 60) * 10) / 10 : 0, label: DAY1[dowOf(x)], title: `Night before ${fmtDate(x, { weekday: true })}` }));
  const mins = rows.map((r) => Number(r.sleep_min) || 0).filter((v) => v > 0);
  const avg = mins.length ? mins.reduce((a, b) => a + b, 0) / mins.length : null;
  const good = mins.filter((v) => v >= 420).length;
  const nights = days.map((x, i) => {
    const r = rows[i];
    const start = eveningMin(r.sleep_start, tz);
    let end = eveningMin(r.sleep_end, tz);
    if (start != null && end != null && end < start) end += 1440;
    return { date: x, start, end };
  });
  const starts = nights.map((n) => n.start).filter((v) => v != null);
  const mean = starts.length ? starts.reduce((a, b) => a + b, 0) / starts.length : null;
  const sd = starts.length > 2 ? Math.sqrt(starts.reduce((a, b) => a + (b - mean) ** 2, 0) / starts.length) : null;
  const regular = sd == null ? null : sd <= 30 ? ['pos', 'Very regular bedtime'] : sd <= 60 ? ['', 'Fairly regular bedtime'] : ['warn-text', 'Bedtime moves around a lot'];
  return html`<${Card} title="Sleep" sub=${`Last 14 nights · your goal ${goalH} h (7–9 h is healthy for adults)`}>
    <div data-test="ac-sleep">
      <div class="f-mini-stats mb-12">
        <div><b class="num">${avg == null ? '—' : fmtMin(avg)}</b><span>average a night</span></div>
        <div><b class="num">${fmtNum(good)}/${fmtNum(mins.length)}</b><span>nights with 7 h+</span></div>
        <div><b class="num">${mean == null ? '—' : clock(mean)}</b><span>usual bedtime</span></div>
      </div>
      ${mins.length ? html`<${DayBars} data=${data} goal=${goalH} goalLabel=${`${goalH} h`} color="#a9b4e6" hitColor="#5b6fc9" height=${170} aria="Hours of sleep per night"
        format=${(v) => `${fmtNum(v, 1)} h`} tip=${(v) => fmtMin(v * 60)} />` : html`<p class="small muted">Sleep comes in from Samsung Health, a watch or Apple Health — or add it yourself with “Add or fix a day”.</p>`}
      ${regular && html`<div class="mt-16"><div class="row between wrap gap-8"><span class="label">Bedtime & wake-up</span><span class=${cx('small', regular[0])}><b>${regular[1]}</b></span></div>
        <${SleepWindows} nights=${nights} />
        <p class="xs muted mt-4">You usually fall asleep around ${clock(mean)} (give or take ${fmtNum(sd)} min). Going to bed at about the same time every night — weekends too — helps you sleep better.</p></div>`}
    </div>
  <//>`;
}

function HeartCard({ list, d }) {
  const days = lastDays(d, 30);
  const by = new Map(list.map((r) => [r.date, r]));
  const values = days.map((x) => { const v = Number((by.get(x) || {}).resting_hr); return v > 0 ? v : null; });
  const have = values.filter((v) => v != null);
  if (have.length < 3) {
    return html`<${Card} title="Resting heart rate"><p class="small muted" data-test="ac-heart">Comes in from a watch or fitness band through Samsung Health, Health Connect or Apple Health.</p><//>`;
  }
  const first = have.slice(0, 7);
  const lastW = have.slice(-7);
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const delta = Math.round(avg(lastW) - avg(first));
  const latest = have[have.length - 1];
  return html`<${Card} title="Resting heart rate" sub="Beats per minute at rest · last 30 days">
    <div data-test="ac-heart">
      <div class="f-mini-stats mb-12">
        <div><b class="num">${fmtNum(latest)}</b><span>latest (bpm)</span></div>
        <div><b class="num">${fmtNum(avg(have))}</b><span>30-day average</span></div>
        <div><b class=${cx('num', delta < 0 && 'pos')}>${delta > 0 ? '+' : delta < 0 ? '\u2212' : '±'}${fmtNum(Math.abs(delta))}</b><span>vs the first week</span></div>
      </div>
      <${AreaChart} labels=${days.map((x) => fmtDate(x))} series=${[{ name: 'Resting heart rate', color: '#c2492a', values, area: true }]} height=${170} autoMin xTicks=${5}
        format=${(v) => fmtNum(v)} fmtTip=${(v) => `${fmtNum(v)} bpm`} />
      <p class="xs muted mt-8">${delta <= -2 ? 'Trending down — a lower resting heart rate usually goes with better fitness.'
        : 'A lower resting heart rate usually goes with better fitness.'} If it’s often unusually high or low and you feel unwell, talk to a doctor.</p>
    </div>
  <//>`;
}

function WaterCard({ by, d, p }) {
  const [ml, setMl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const goal = waterGoalOf(p);
  const water = Number((by.get(d) || {}).water_ml) || 0;
  const days = lastDays(d, 7);
  const data = days.map((x) => ({ date: x, value: Number((by.get(x) || {}).water_ml) || 0, label: DAY1[dowOf(x)], title: fmtDate(x, { weekday: true }) }));
  async function add(v) {
    setBusy(true);
    try {
      await addWater(v);
      toast(v > 0 ? `${fmtNum(v)} ml of water added` : `${fmtNum(-v)} ml taken off`, { tone: 'success', icon: 'water_drop' });
    } catch { /* toast shown by the store */ }
    setBusy(false);
  }
  async function custom() {
    const v = num(ml);
    if (!(v >= 10 && v <= 3000)) { setErr('Enter between 10 and 3,000 ml'); return; }
    await add(Math.round(v));
    setMl('');
  }
  return html`<${Card} title="Water" sub=${`Goal ${fmtNum(goal)} ml today`} class="ac-water">
    <div data-test="ac-water">
      <div class="ac-water-big num">${fmtNum(water)}<small> ml</small></div>
      <${ProgressBar} value=${water} target=${goal} color="#3b7dd8" />
      <div class="row wrap gap-6 mt-12">
        <${Button} size="sm" icon="water_drop" disabled=${busy} onClick=${() => add(250)} data-test="ac-w250">+ 250 ml<//>
        <${Button} size="sm" variant="secondary" disabled=${busy} onClick=${() => add(500)} data-test="ac-w500">+ 500 ml<//>
        ${water > 0 && html`<${Button} size="sm" variant="ghost" disabled=${busy} onClick=${() => add(-Math.min(250, water))} title="Take off 250 ml">− 250<//>`}
      </div>
      <div class="row gap-6 mt-8">
        <div class="f-in grow"><input class="input" inputmode="numeric" placeholder="Other amount" aria-label="Other amount of water in ml" aria-invalid=${!!err} value=${ml}
          onInput=${(e) => { setMl(e.currentTarget.value); setErr(''); }} onKeyDown=${(e) => { if (e.key === 'Enter') custom(); }} data-test="ac-wcustom" /><span>ml</span></div>
        <${Button} size="sm" variant="secondary" disabled=${busy} onClick=${custom}>Add<//>
      </div>
      ${err && html`<span class="field-error mt-4" role="alert">${err}</span>`}
      <div class="label mt-16">Last 7 days</div>
      <${DayBars} data=${data} goal=${goal} goalLabel="" color="#a8c8f0" hitColor="#3b7dd8" height=${130} aria="Water per day, last 7 days"
        format=${(v) => (v >= 1000 ? `${fmtNum(v / 1000, 1)} L` : fmtNum(v))} tip=${(v) => `${fmtNum(v)} ml`} />
    </div>
  <//>`;
}

// ------------------------------------------------------------------ 'activity-add' modal
function ActivityAddModal({ date }) {
  const s = useH();
  const [day, setDay] = useState(date || today());
  const rowFor = (x) => s.daily.find((r) => r.date === x) || {};
  const fill = (r) => ({
    steps: r.steps ? String(Math.round(r.steps)) : '', h: r.sleep_min ? String(Math.floor(r.sleep_min / 60)) : '',
    m: r.sleep_min ? String(Math.round(r.sleep_min % 60)) : '', water: r.water_ml ? String(Math.round(r.water_ml)) : '',
  });
  const [f, setF] = useState(() => fill(rowFor(day)));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrs((x) => (x[k] || x.all ? { ...x, [k]: '', all: '' } : x)); };
  const existing = rowFor(day);
  async function save() {
    const next = {};
    if (!day) next.day = 'Pick a date';
    else if (day > today()) next.day = 'Pick today or an earlier date';
    if (!blank(f.steps) && !(Number.isInteger(num(f.steps)) && num(f.steps) >= 0 && num(f.steps) <= 100000)) next.steps = 'Enter steps between 0 and 100,000';
    if (!blank(f.h) && !(num(f.h) >= 0 && num(f.h) <= 16)) next.h = 'Enter hours between 0 and 16';
    if (!blank(f.m) && !(Number.isInteger(num(f.m)) && num(f.m) >= 0 && num(f.m) <= 59)) next.m = 'Enter minutes between 0 and 59';
    if (!blank(f.water) && !(num(f.water) >= 0 && num(f.water) <= 10000)) next.water = 'Enter ml between 0 and 10,000';
    if ([f.steps, f.h, f.m, f.water].every(blank)) next.all = 'Enter at least one number — steps, sleep or water';
    setErrs(next);
    if (Object.values(next).some(Boolean)) return;
    const row = { date: day, source: 'manual' };
    if (!blank(f.steps)) row.steps = Math.round(num(f.steps));
    if (!blank(f.h) || !blank(f.m)) row.sleep_min = Math.round((num(f.h) || 0) * 60 + (num(f.m) || 0));
    if (!blank(f.water)) row.water_ml = Math.round(num(f.water));
    setBusy(true);
    try {
      await upsertDaily([row]);
      toast(`Saved for ${day === today() ? 'today' : fmtDate(day)}`, { tone: 'success', icon: 'check_circle' });
      closeModal();
    } catch {
      setBusy(false);
    }
  }
  const inp = (k, unit, props = {}) => html`<div class="f-in"><input id=${`ac-${k}`} class="input" inputmode="numeric" value=${f[k]} aria-invalid=${!!errs[k]}
    onInput=${(e) => set(k, e.currentTarget.value)} ...${props} /><span>${unit}</span></div>`;
  return html`<${Modal} title="Add or fix a day" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save} data-test="ac-save">Save<//>`}>
    <div class="form-grid">
      <${Field} label="Date" htmlFor="ac-day" error=${errs.day} class="full">
        <input id="ac-day" class="input" type="date" max=${today()} value=${day} aria-invalid=${!!errs.day}
          onInput=${(e) => { const v = e.currentTarget.value; setDay(v); setErrs({}); if (v) setF(fill(rowFor(v))); }} />
      <//>
      <${Field} label="Steps" htmlFor="ac-steps" error=${errs.steps} class="full">${inp('steps', 'steps', { placeholder: 'e.g. 8000', 'data-test': 'ac-steps-in' })}<//>
      <${Field} label="Sleep — hours" htmlFor="ac-h" error=${errs.h}>${inp('h', 'h', { placeholder: '7', inputmode: 'decimal' })}<//>
      <${Field} label="and minutes" htmlFor="ac-m" error=${errs.m}>${inp('m', 'min', { placeholder: '30' })}<//>
      <${Field} label="Water" htmlFor="ac-water" error=${errs.water} class="full">${inp('water', 'ml', { placeholder: 'e.g. 2500' })}<//>
    </div>
    ${errs.all && html`<span class="field-error mt-8" role="alert">${errs.all}</span>`}
    <p class="xs muted mt-12">${existing.source && existing.source !== 'manual'
      ? `This day came from ${sourceText(existing.source)} — what you save here replaces those numbers.` : 'Numbers you enter are marked as yours.'}</p>
  <//>`;
}

// ------------------------------------------------------------------ page + Today card
export default function Activity() {
  const s = useH();
  const d = today();
  const p = s.profile || {};
  const tz = p.timezone || 'Asia/Kolkata';
  const by = useMemo(() => new Map(s.daily.map((r) => [r.date, r])), [s.dataVersion]);
  return html`<div class="page ac-page">
    <${SourceStrip} rows=${s.daily} />
    <div class="grid mt-16">
      <div class="span-8"><${StepsCard} by=${by} d=${d} p=${p} /></div>
      <div class="span-4"><${WaterCard} by=${by} d=${d} p=${p} /></div>
      <div class="span-6"><${SleepCard} by=${by} d=${d} p=${p} tz=${tz} /></div>
      <div class="span-6"><${HeartCard} list=${s.daily} d=${d} /></div>
    </div>
  </div>`;
}

/** Today page: steps so far, last night's sleep and resting heart rate. */
export function ActivityTodayCard() {
  const s = useH();
  const d = today();
  const p = s.profile || {};
  const tz = p.timezone || 'Asia/Kolkata';
  const row = s.daily.find((r) => r.date === d) || {};
  const latestHr = [...s.daily].filter((r) => Number(r.resting_hr) > 0).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const goal = stepsGoalOf(p);
  const start = eveningMin(row.sleep_start, tz);
  const end = eveningMin(row.sleep_end, tz);
  return html`<${Card} title="Sleep & steps" class="ac-today" action=${html`<${CardLink} href="/activity">Details<//>`}>
    <div data-test="ac-today">
      <${ProgressBar} label="Steps" value=${Math.round(row.steps || 0)} target=${goal} color="#c9952d" />
      <div class="ac-today-row mt-12">
        <${Icon} name="bedtime" />
        <div class="grow"><div class="xs muted">Last night</div><b>${row.sleep_min ? fmtMin(row.sleep_min) : '—'}</b>
          ${start != null && end != null && html`<span class="xs muted"> · ${clock(start)} → ${clock(end)}</span>`}</div>
      </div>
      <div class="ac-today-row">
        <${Icon} name="monitor_heart" />
        <div class="grow"><div class="xs muted">Resting heart rate</div><b>${latestHr ? `${fmtNum(latestHr.resting_hr)} bpm` : '—'}</b>
          ${latestHr && latestHr.date !== d && html`<span class="xs muted"> · ${fmtDate(latestHr.date)}</span>`}</div>
      </div>
      <p class="xs muted mt-8">${row.source ? `From ${sourceText(row.source)}` : html`Nothing from your phone yet · <a href="#/connect">connect</a>`}</p>
    </div>
  <//>`;
}

export const MODALS = { 'activity-add': ActivityAddModal };
