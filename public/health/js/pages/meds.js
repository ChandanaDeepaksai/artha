// Medicines: today's doses on a timeline with Take / Skip, your medicines with refills (buy on Artha Deals), adherence,
// food-timing checks against how you eat, and how reminders reach you. Artha only reminds — follow your doctor's
// prescription; nothing here is medical advice.
import { html, useState, useEffect, useMemo, cx } from '../../../js/lib/ui.js';
import { isAndroidApp, phoneReminderInfo } from '../../../js/lib/android.js';
import { Card, CardLink, Icon, Button, IconButton, Badge, Empty, Modal, Field, Segmented, Toggle, fmtDate, fmtNum } from '../kit.js';
import { useH, today, nowHm, addDays, saveMed, removeMed, logDose, toast, confirmH, openModal, closeModal, FOOD_WORDS } from '../store.js';
import { doseStatus, adherence, refillInfo, nextDose, foodTimingWarnings } from '../core/meds.js';
import { whenNext } from './connect.js';

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MON_FIRST = [1, 2, 3, 4, 5, 6, 0];
const FORMS = [['tablet', 'Tablet'], ['capsule', 'Capsule'], ['syrup', 'Syrup'], ['drops', 'Drops'], ['sachet', 'Sachet / powder'], ['injection', 'Injection'],
  ['inhaler', 'Inhaler'], ['cream', 'Cream / gel'], ['other', 'Other']];
const FOOD = [['', 'Any time'], ['empty', 'Empty stomach'], ['before', 'Before food'], ['with', 'With food'], ['after', 'After food']];
const PRESETS = [['Morning', '08:00'], ['Afternoon', '14:00'], ['Night', '21:00']];
const NOT_ADVICE = 'Follow your doctor’s prescription — Artha only reminds you, it isn’t medical advice.';

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const blank = (v) => String(v ?? '').trim() === '';
function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { console.warn('[meds]', e); return fallback; }
}
const hm = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
/** '07:00' → '7:00 am' */
export function fmtTime(t) {
  const v = hm(t);
  if (!v) return t || '';
  const h = Number(v.slice(0, 2));
  return `${h % 12 || 12}:${v.slice(3)} ${h < 12 ? 'am' : 'pm'}`;
}
function clockOf(iso, tz) {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso)); } catch { return ''; }
}
const foodWords = (w) => (w ? FOOD_WORDS[w] || '' : '');
export function daysText(days) {
  const d = (Array.isArray(days) && days.length ? days : ALL_DAYS).map(Number);
  const set = new Set(d);
  if (set.size === 7) return 'Every day';
  if (set.size === 1) return `Every ${DAY_LONG[d[0]]}`;
  if ([1, 2, 3, 4, 5].every((x) => set.has(x)) && set.size === 5) return 'Weekdays';
  if (set.has(0) && set.has(6) && set.size === 2) return 'Weekends';
  return MON_FIRST.filter((x) => set.has(x)).map((x) => DAY[x]).join(', ');
}
const inText = (min) => (min < 60 ? `in ${min} min` : `in ${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);
const lateText = (min) => (min < 60 ? `${min} min late` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''} late`);
const dealsHref = (name, demo) => `../${demo ? '?demo' : ''}#/deals?c=medicines&q=${encodeURIComponent(name)}`;

/** Re-renders every 30 s so 'due now' / 'missed' stay right while the page is open. */
function useClock() {
  const [, setT] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setT((x) => x + 1), 30000);
    return () => clearInterval(id);
  }, []);
  return { date: today(), time: nowHm() };
}

// ------------------------------------------------------------------ today's doses
function StatusBadge({ dose, tz }) {
  if (dose.status === 'taken') {
    const at = clockOf(dose.log && dose.log.taken_at, tz);
    return html`<${Badge} tone="pos" icon="check">Taken${at ? ` ${fmtTime(at)}` : ''}<//>`;
  }
  if (dose.status === 'skipped') return html`<${Badge}>Skipped<//>`;
  if (dose.status === 'missed') return html`<${Badge} tone="neg" icon="error">Missed<//>`;
  if (dose.status === 'due') return html`<${Badge} tone=${dose.late ? 'warn' : 'brand'} icon="alarm">${dose.late ? `Due · ${lateText(dose.minutesLate)}` : 'Due now'}<//>`;
  return html`<span class="xs muted">${dose.minutesLate < 0 ? inText(-dose.minutesLate) : 'Later'}</span>`;
}

function DoseActions({ dose, compact }) {
  const [busy, setBusy] = useState('');
  async function mark(status) {
    if (dose.status === status) return;
    setBusy(status);
    try {
      await logDose({ medId: dose.medId, date: dose.date, time: dose.time, status });
      toast(status === 'taken' ? `${dose.name} marked as taken` : `${dose.name} skipped`, { tone: status === 'taken' ? 'success' : 'info', icon: status === 'taken' ? 'check_circle' : 'medication' });
    } catch { /* toast shown by the store */ }
    setBusy('');
  }
  const taken = dose.status === 'taken';
  const skipped = dose.status === 'skipped';
  return html`<div class=${cx('md-acts', compact && 'compact')}>
    <button type="button" class=${cx('md-act take', taken && 'on')} aria-pressed=${taken} disabled=${!!busy} onClick=${() => mark('taken')} data-test="md-take"
      title=${taken ? 'Taken — tap Skip to change' : `Mark ${dose.name} as taken`}>
      ${busy === 'taken' ? html`<span class="spinner"></span>` : html`<${Icon} name="check" />`}${compact ? '' : taken ? 'Taken' : 'Take'}
    </button>
    ${!compact && html`<button type="button" class=${cx('md-act skip', skipped && 'on')} aria-pressed=${skipped} disabled=${!!busy} onClick=${() => mark('skipped')} data-test="md-skip"
      title=${skipped ? 'Skipped — tap Take to change' : `Skip this dose of ${dose.name}`}>
      ${busy === 'skipped' ? html`<span class="spinner"></span>` : html`<${Icon} name="close" />`}${skipped ? 'Skipped' : 'Skip'}
    </button>`}
  </div>`;
}

function DoseTimeline({ doses, tz }) {
  return html`<ol class="md-tl" data-test="md-timeline">
    ${doses.map((x) => html`<li class=${cx('md-dose', x.status)} key=${`${x.medId}|${x.time}`} data-status=${x.status}>
      <span class="md-time num">${fmtTime(x.time)}</span>
      <span class="md-dot" aria-hidden="true"></span>
      <div class="md-body grow">
        <div class="row wrap gap-8"><b>${x.name}</b><${StatusBadge} dose=${x} tz=${tz} /></div>
        <div class="small muted">${[x.dose, foodWords(x.withFood) || 'any time'].filter(Boolean).join(' · ')}</div>
      </div>
      <${DoseActions} dose=${x} />
    </li>`)}
  </ol>`;
}

function NextLine({ next }) {
  if (!next) return null;
  const when = next.date === today() ? (next.status === 'due' ? 'now' : `${fmtTime(next.time)} (${inText(next.inMinutes)})`)
    : `${next.date === addDays(today(), 1) ? 'tomorrow' : fmtDate(next.date, { weekday: true })} at ${fmtTime(next.time)}`;
  return html`<div class=${cx('md-next', next.status === 'due' && 'due')} data-test="md-next">
    <${Icon} name="alarm" />
    <div class="grow"><div class="xs muted">Next dose</div><b>${next.name}</b> <span>${when}</span>
      ${(next.dose || next.withFood) && html`<div class="xs muted">${[next.dose, foodWords(next.withFood)].filter(Boolean).join(' · ')}</div>`}</div>
  </div>`;
}

// ------------------------------------------------------------------ reminders + food timing
function ReminderStatus() {
  const s = useH();
  const inApp = isAndroidApp();
  const [phone, setPhone] = useState(() => (inApp ? phoneReminderInfo() : null));
  useEffect(() => {
    if (!inApp) return undefined;
    const id = setInterval(() => setPhone(phoneReminderInfo()), 10000);
    return () => clearInterval(id);
  }, []);
  const p = s.profile || {};
  let text;
  let warn = '';
  if (inApp && !phone) text = 'Update the Artha app to version 1.3 to get medicine alarms on this phone.';
  else if (inApp) {
    text = s.mode !== 'cloud' ? 'The demo’s sample medicines don’t ring on your phone — sign in to get alarms for your own.'
      : `Your phone rings at the exact time · ${fmtNum(phone.count || 0)} reminders set${phone.next ? ` · next ${whenNext(phone.next)}` : ''}`;
    if (phone.notifications === false) warn = 'Notifications are off for Artha — turn them on in Android Settings → Apps → Artha → Notifications.';
    else if (phone.exact === false) warn = 'Allow “Alarms & reminders” for Artha (Android Settings → Apps → Artha) so reminders ring exactly on time.';
  } else {
    const on = p.browserReminders && typeof Notification !== 'undefined' && Notification.permission === 'granted';
    text = on ? 'Reminders pop up in this browser while Artha Health is open in a tab.'
      : 'Reminders pop up here while Artha Health is open. For an alarm at the exact time — even when the app is closed — use the Artha Android app.';
  }
  return html`<div class="md-remind" data-test="md-remind">
    <${Icon} name=${inApp ? 'phone_android' : 'notifications_active'} />
    <div class="grow small">${text}${warn && html`<span class="field-error" role="alert">${warn}</span>`}</div>
    <a class="small md-remind-link" href="#/connect">Reminder settings</a>
  </div>`;
}

function FoodWarnings({ meds, profile }) {
  const list = safe(() => foodTimingWarnings(meds, profile), []) || [];
  if (!list.length) return null;
  return html`<div class="stack md-warns" data-test="md-food-warn">
    ${list.map((w) => html`<div class="callout warn"><${Icon} name="restaurant" /><div><b>Check the timing of ${w.name}</b><div class="small">${w.message}</div></div></div>`)}
  </div>`;
}

// ------------------------------------------------------------------ medicines list
function stockText(r) {
  if (r.dosesLeft == null) return 'Add how many you have to get refill reminders';
  const left = `${fmtNum(r.dosesLeft)} dose${r.dosesLeft === 1 ? '' : 's'} left`;
  if (r.coversCourse) return `${left} — enough to finish the course`;
  return r.daysLeft != null ? `${left} · runs out around ${fmtDate(r.runOutOn)}` : left;
}
function MedRow({ m, d, demo }) {
  const r = safe(() => refillInfo(m, { today: d }), {}) || {};
  const paused = m.active === false;
  const ended = m.end_date && m.end_date < d;
  return html`<div class=${cx('md-med', paused && 'paused')} data-test="md-med">
    <span class="md-med-icon"><${Icon} name="medication" /></span>
    <div class="grow">
      <div class="row wrap gap-8"><b>${m.name}</b>${paused && html`<${Badge}>Paused<//>`}${ended && html`<${Badge}>Course finished<//>`}
        ${r.needsRefill && !paused && html`<${Badge} tone="warn" icon="shopping_cart">Refill soon<//>`}</div>
      <div class="small muted">${[m.dose, (m.times || []).map(fmtTime).join(', '), daysText(m.days), foodWords(m.with_food)].filter(Boolean).join(' · ')}</div>
      <div class="xs muted mt-4">${stockText(r)}${m.end_date && !ended ? ` · course ends ${fmtDate(m.end_date)}` : ''}</div>
      ${r.needsRefill && !paused && html`<a class="btn btn-soft btn-sm mt-8" href=${dealsHref(m.name, demo)} target="_blank" rel="noopener" data-test="md-deals">
        <${Icon} name="shopping_cart" />Buy on Deals<${Icon} name="open_in_new" /></a>`}
    </div>
    <${IconButton} icon="edit" size="sm" label=${`Edit ${m.name}`} onClick=${() => openModal('med-edit', { id: m.id })} />
  </div>`;
}

// ------------------------------------------------------------------ adherence
function AdherenceCard({ meds, logs, now }) {
  const d = now.date;
  const a7 = safe(() => adherence(meds, logs, { from: addDays(d, -6), to: d, now }), null);
  const a30 = safe(() => adherence(meds, logs, { from: addDays(d, -29), to: d, now }), null);
  const days = Array.from({ length: 14 }, (_, i) => addDays(d, i - 13));
  const cells = days.map((x) => {
    const list = safe(() => doseStatus(meds, logs, { date: x, now }), []) || [];
    const done = list.filter((z) => z.status !== 'upcoming' && z.status !== 'due');
    const taken = done.filter((z) => z.status === 'taken').length;
    const cls = !list.length ? 'none' : !done.length ? 'pending' : taken === done.length ? (done.length === list.length ? 'all' : 'pending') : taken ? 'some' : 'miss';
    return { x, cls, taken, total: list.length };
  });
  if (!a30 || !a30.scheduled) {
    return html`<${Card} title="How regularly you take them"><p class="small muted">Once you’ve marked a few doses, you’ll see how many you took on time.</p><//>`;
  }
  const byMed = Object.entries(a30.byMed || {});
  const pctTone = (v) => (v == null ? '' : v >= 90 ? 'pos' : v >= 75 ? 'warn-text' : 'neg');
  return html`<${Card} title="How regularly you take them" sub="Doses marked taken (not-yet-due doses aren’t counted)">
    <div data-test="md-adherence">
      <div class="md-adh-big">
        <div><b class=${cx('num', pctTone(a7 && a7.pct))}>${a7 && a7.pct != null ? `${a7.pct}%` : '—'}</b><span>last 7 days</span></div>
        <div><b class=${cx('num', pctTone(a30.pct))}>${a30.pct != null ? `${a30.pct}%` : '—'}</b><span>last 30 days</span></div>
        <div><b class="num">${fmtNum(a30.missed || 0)}</b><span>missed or not marked · 30 days</span></div>
      </div>
      <div class="md-strip mt-16" aria-label="Last 14 days">
        ${cells.map((c) => html`<span class=${cx('md-cell', c.cls, c.x === d && 'today')} title=${`${fmtDate(c.x, { weekday: true })}: ${c.total ? `${c.taken} of ${c.total} taken` : 'no doses'}`}>
          <small>${DAY[new Date(`${c.x}T12:00:00Z`).getUTCDay()].slice(0, 1)}</small></span>`)}
      </div>
      <div class="row wrap gap-12 xs muted mt-8 md-strip-legend">
        <span><i class="all"></i>All taken</span><span><i class="some"></i>Some</span><span><i class="miss"></i>Missed</span><span><i class="none"></i>No doses</span>
      </div>
      ${byMed.length > 0 && html`<div class="md-bymed mt-16">
        ${byMed.map(([id, b]) => html`<div class="md-bymed-row">
          <span class="truncate">${b.name || (meds.find((m) => m.id === id) || {}).name || 'Medicine'}</span>
          <div class=${`h-bar ${b.pct >= 90 ? 'done' : b.pct >= 75 ? 'ok' : 'low'}`}><i style=${`width:${b.pct || 0}%`}></i></div>
          <b class="num">${b.pct ?? '—'}%</b>
        </div>`)}
      </div>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------ 'med-edit' modal
function MedEditModal({ id, med: given }) {
  const s = useH();
  const med = given || (id ? s.meds.find((m) => m.id === id) : null) || null;
  const days0 = (med && Array.isArray(med.days) && med.days.length ? med.days : ALL_DAYS).map(Number);
  const [f, setF] = useState(() => ({
    name: (med && med.name) || '', dose: (med && med.dose) || '', form: (med && med.form) || 'tablet',
    times: (med && (med.times || []).length ? med.times.map(hm).filter(Boolean) : ['08:00']),
    mode: days0.length === 7 ? 'daily' : days0.length === 1 ? 'weekly' : 'pick', days: days0, weekday: days0.length === 1 ? days0[0] : 0,
    food: (med && med.with_food) || '', start: (med && med.start_date) || today(), end: (med && med.end_date) || '',
    stock: med && med.stock != null ? String(med.stock) : '', per: String((med && med.per_dose) ?? 1), refill: String((med && med.refill_at) ?? 5),
    notes: (med && med.notes) || '', active: !med || med.active !== false,
  }));
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: typeof v === 'function' ? v(x[k]) : v })); setErrs((x) => (x[k] ? { ...x, [k]: '' } : x)); };
  const setTime = (i, v) => set('times', (list) => list.map((t, j) => (j === i ? v : t)));
  const addTime = (t) => set('times', (list) => (list.includes(t) ? list : [...list, t].sort()));
  const toggleDay = (dd) => set('days', (list) => (list.includes(dd) ? list.filter((x) => x !== dd) : [...list, dd].sort()));

  async function save() {
    const next = {};
    const times = [...new Set(f.times.map(hm).filter(Boolean))].sort();
    const days = f.mode === 'daily' ? ALL_DAYS : f.mode === 'weekly' ? [Number(f.weekday)] : [...f.days].sort();
    if (!f.name.trim()) next.name = 'Enter the medicine name';
    else if (f.name.trim().length > 80) next.name = 'Keep the name under 80 characters';
    if (!times.length) next.times = 'Add at least one time';
    else if (times.length !== f.times.filter(Boolean).length) next.times = 'Each time should be different';
    if (!days.length) next.days = 'Pick at least one day';
    if (!f.start) next.start = 'Pick the day you start';
    if (f.end && f.start && f.end < f.start) next.end = 'The end date can’t be before the start date';
    if (!blank(f.stock) && !(num(f.stock) >= 0 && num(f.stock) <= 10000)) next.stock = 'Enter how many you have (0 or more)';
    if (!(num(f.per) > 0 && num(f.per) <= 100)) next.per = 'Enter how many you take each time — e.g. 1';
    if (!(num(f.refill) >= 0 && num(f.refill) <= 1000)) next.refill = 'Enter a number, 0 or more';
    setErrs(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try {
      await saveMed({
        ...(med ? { id: med.id } : {}), name: f.name.trim(), dose: f.dose.trim() || null, form: f.form, times, days, with_food: f.food || null,
        start_date: f.start, end_date: f.end || null, stock: blank(f.stock) ? null : num(f.stock), per_dose: num(f.per), refill_at: num(f.refill),
        notes: f.notes.trim() || null, active: f.active,
      });
      toast(med ? `${f.name.trim()} updated` : `${f.name.trim()} added — reminders at ${times.map(fmtTime).join(', ')}`, { tone: 'success', icon: 'medication' });
      closeModal();
    } catch {
      setBusy(false);
    }
  }
  async function del() {
    const ok = await confirmH({
      title: `Delete ${med.name}?`, confirmLabel: 'Delete', tone: 'danger',
      body: 'Its reminders and dose history will be removed too. To stop for a while instead, switch “Remind me” off.',
    });
    if (!ok) return;
    try { await removeMed(med.id); toast(`${med.name} deleted`, { icon: 'delete' }); closeModal(); } catch { /* toast shown by the store */ }
  }
  const input = (k, props = {}) => html`<input id=${`md-${k}`} class="input" value=${f[k]} aria-invalid=${!!errs[k]} onInput=${(e) => set(k, e.currentTarget.value)} ...${props} />`;
  return html`<${Modal} title=${med ? 'Edit medicine' : 'Add a medicine'} onClose=${closeModal}
    footer=${html`${med && html`<${Button} variant="danger" class="left" icon="delete" onClick=${del} data-test="md-delete">Delete<//>`}
      <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save} data-test="md-save">Save<//>`}>
    <div class="form-grid">
      <${Field} label="Medicine name" htmlFor="md-name" error=${errs.name} class="full">${input('name', { placeholder: 'e.g. Thyroxine', 'data-test': 'md-name', maxLength: 90 })}<//>
      <${Field} label="Dose" htmlFor="md-dose" hint="As on your prescription">${input('dose', { placeholder: 'e.g. 50 mcg · 1 tablet' })}<//>
      <${Field} label="Form" htmlFor="md-form">
        <select id="md-form" class="select" value=${f.form} onChange=${(e) => set('form', e.currentTarget.value)}>${FORMS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
      <//>
    </div>

    <div class="field mt-16">
      <span class="field-label">Times</span>
      <div class="md-times" data-test="md-times">
        ${f.times.map((t, i) => html`<div class="md-time-row">
          <input class="input" type="time" value=${t} aria-label=${`Time ${i + 1}`} aria-invalid=${!!errs.times} onInput=${(e) => setTime(i, e.currentTarget.value)} />
          ${f.times.length > 1 && html`<${IconButton} icon="close" size="sm" label=${`Remove time ${i + 1}`} onClick=${() => set('times', (list) => list.filter((_, j) => j !== i))} />`}
        </div>`)}
      </div>
      <div class="row wrap gap-6 mt-8">
        ${PRESETS.map(([l, t]) => html`<button type="button" class=${cx('chip', f.times.includes(t) && 'sel')} style="--c:#0e5a4a" onClick=${() => addTime(t)}>${l} · ${fmtTime(t)}</button>`)}
        <button type="button" class="chip dashed" onClick=${() => set('times', (list) => [...list, ''])}><${Icon} name="add" />Another time</button>
      </div>
      ${errs.times && html`<span class="error" role="alert">${errs.times}</span>`}
    </div>

    <div class="field mt-16">
      <span class="field-label">Which days</span>
      <${Segmented} block label="Which days" value=${f.mode} onChange=${(v) => set('mode', v)}
        options=${[{ value: 'daily', label: 'Every day' }, { value: 'pick', label: 'Pick days' }, { value: 'weekly', label: 'Once a week' }]} />
      ${f.mode === 'pick' && html`<div class="md-days mt-8">${MON_FIRST.map((dd) => html`<button type="button" class=${cx('md-day', f.days.includes(dd) && 'on')}
        aria-pressed=${f.days.includes(dd)} onClick=${() => toggleDay(dd)}>${DAY[dd]}</button>`)}</div>`}
      ${f.mode === 'weekly' && html`<select class="select mt-8" aria-label="Day of the week" value=${String(f.weekday)} onChange=${(e) => set('weekday', Number(e.currentTarget.value))}>
        ${MON_FIRST.map((dd) => html`<option value=${String(dd)}>${DAY_LONG[dd]}</option>`)}</select>`}
      ${errs.days && html`<span class="error" role="alert">${errs.days}</span>`}
    </div>

    <div class="field mt-16">
      <span class="field-label">Food</span>
      <div class="row wrap gap-6" role="radiogroup" aria-label="When to take it">
        ${FOOD.map(([v, l]) => html`<button type="button" role="radio" aria-checked=${f.food === v} class=${cx('chip', f.food === v && 'sel')} style="--c:#0e5a4a" onClick=${() => set('food', v)}>${l}</button>`)}
      </div>
      <span class="hint">Follow what your doctor or the label says.</span>
    </div>

    <div class="form-grid mt-16">
      <${Field} label="Start date" htmlFor="md-start" error=${errs.start}>${input('start', { type: 'date' })}<//>
      <${Field} label="End date" htmlFor="md-end" error=${errs.end} hint="Leave empty if there’s no end">${input('end', { type: 'date', min: f.start || undefined })}<//>
      <${Field} label="How many you have" htmlFor="md-stock" error=${errs.stock} hint="For refill reminders">${input('stock', { inputmode: 'decimal', placeholder: 'e.g. 30' })}<//>
      <${Field} label="Per dose" htmlFor="md-per" error=${errs.per}>${input('per', { inputmode: 'decimal' })}<//>
      <${Field} label="Remind me to refill at" htmlFor="md-refill" error=${errs.refill} hint="Doses left">${input('refill', { inputmode: 'numeric' })}<//>
      <div class="field md-active"><span class="field-label">Remind me</span><${Toggle} id="md-active" checked=${f.active} onChange=${(v) => set('active', v)} label=${f.active ? 'On' : 'Paused'} /></div>
      <${Field} label="Notes" htmlFor="md-notes" class="full">
        <textarea id="md-notes" class="textarea" rows="2" placeholder="e.g. with water, 30 minutes before breakfast" value=${f.notes} onInput=${(e) => set('notes', e.currentTarget.value)}></textarea>
      <//>
    </div>
    <p class="xs muted mt-12">${NOT_ADVICE}</p>
  <//>`;
}

// ------------------------------------------------------------------ page
export default function Meds() {
  const s = useH();
  const now = useClock();
  const d = now.date;
  const tz = (s.profile && s.profile.timezone) || 'Asia/Kolkata';
  const meds = s.meds || [];
  const active = meds.filter((m) => m.active !== false);
  const doses = useMemo(() => safe(() => doseStatus(meds, s.medLogs, { date: d, now }), []) || [], [s.dataVersion, d, now.time]);
  const next = useMemo(() => safe(() => nextDose(meds, s.medLogs, now)), [s.dataVersion, d, now.time]);
  if (!meds.length) {
    return html`<div class="page md-page"><${Card}>
      <${Empty} icon="medication" title="Never miss a dose" action=${html`<${Button} icon="add" onClick=${() => openModal('med-edit', {})} data-test="md-add">Add a medicine<//>`}>
        Add your medicines with the times your doctor gave you. Artha reminds you at the right time, keeps track of what you took and tells you when to refill.
      <//>
      <p class="xs muted center">${NOT_ADVICE}</p>
    <//></div>`;
  }
  const done = doses.filter((x) => x.status === 'taken').length;
  const list = [...meds].sort((a, b) => (a.active === false) - (b.active === false) || String(a.name).localeCompare(String(b.name)));
  return html`<div class="page md-page">
    <div class="grid">
      <div class="span-7 stack">
        <${Card} title="Today" sub=${doses.length ? `${done} of ${doses.length} doses taken · ${fmtDate(d, { weekday: true })}` : 'No doses today'}
          action=${html`<${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('med-edit', {})} data-test="md-add">Add<//>`}>
          ${doses.length ? html`<${DoseTimeline} doses=${doses} tz=${tz} />`
            : html`<p class="small muted">Nothing scheduled for today${active.length ? ` — ${active.map((m) => `${m.name}: ${daysText(m.days).toLowerCase()}`).join('; ')}` : ''}.</p>`}
        <//>
        <${Card} title="Your medicines" sub="Tap the pencil to change times, days or stock">
          <div class="md-meds">${list.map((m) => html`<${MedRow} key=${m.id} m=${m} d=${d} demo=${s.mode === 'demo'} />`)}</div>
        <//>
      </div>
      <div class="span-5 stack">
        <${Card} title="Reminders" class="md-rem-card">
          <${NextLine} next=${next} />
          <${ReminderStatus} />
        <//>
        <${FoodWarnings} meds=${meds} profile=${s.profile} />
        <${AdherenceCard} meds=${meds} logs=${s.medLogs} now=${now} />
      </div>
    </div>
    <p class="md-not-advice"><${Icon} name="health_and_safety" size=${15} />${NOT_ADVICE}</p>
  </div>`;
}

/** Today page: today's doses with Take buttons and the next dose. */
export function MedsTodayCard() {
  const s = useH();
  const now = useClock();
  const d = now.date;
  const meds = s.meds || [];
  const doses = useMemo(() => safe(() => doseStatus(meds, s.medLogs, { date: d, now }), []) || [], [s.dataVersion, d, now.time]);
  const next = useMemo(() => safe(() => nextDose(meds, s.medLogs, now)), [s.dataVersion, d, now.time]);
  if (!meds.length) {
    return html`<${Card} title="Medicines" action=${html`<${CardLink} href="/meds">Open<//>`}>
      <p class="small muted">Add your medicines and Artha reminds you at the right time.</p>
      <${Button} size="sm" variant="secondary" icon="add" class="mt-12" onClick=${() => openModal('med-edit', {})}>Add a medicine<//>
    <//>`;
  }
  const open = doses.filter((x) => x.status !== 'taken' && x.status !== 'skipped');
  const done = doses.length - open.length;
  return html`<${Card} title="Medicines" sub=${doses.length ? `${done} of ${doses.length} done today` : 'Nothing due today'} class="md-today" action=${html`<${CardLink} href="/meds">All<//>`}>
    <div data-test="md-today">
      ${doses.length > 0 && !open.length && html`<div class="callout pos"><${Icon} name="check_circle" /><span>All of today’s doses are done.</span></div>`}
      <div class="md-mini">
        ${doses.map((x) => html`<div class=${cx('md-mini-row', x.status)} key=${`${x.medId}|${x.time}`}>
          <span class="md-mini-time num">${fmtTime(x.time)}</span>
          <div class="grow min0"><b class="truncate">${x.name}</b><div class="xs muted truncate">${foodWords(x.withFood) || x.dose || 'any time'}</div></div>
          ${x.status === 'taken' || x.status === 'skipped' ? html`<${StatusBadge} dose=${x} tz=${(s.profile && s.profile.timezone) || 'Asia/Kolkata'} />`
            : html`${x.status === 'missed' ? html`<${Badge} tone="neg">Missed<//>` : x.status === 'due' ? html`<${Badge} tone="brand">Due<//>` : ''}<${DoseActions} dose=${x} compact />`}
        </div>`)}
      </div>
      ${next && next.date !== d && html`<p class="xs muted mt-8">Next: ${next.name}, ${next.date === addDays(d, 1) ? 'tomorrow' : fmtDate(next.date, { weekday: true })} at ${fmtTime(next.time)}</p>`}
      <p class="xs muted mt-8">Follow your doctor’s prescription — not medical advice.</p>
    </div>
  <//>`;
}

export const MODALS = { 'med-edit': MedEditModal };
