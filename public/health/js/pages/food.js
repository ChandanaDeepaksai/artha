// Food log: what you ate, grouped by meal (labels follow your eating pattern), with calories, protein (and your
// minimum), carbs, fat and fibre against your targets; edit or delete entries, copy yesterday's meal and re-add
// favourites. Modals: add food (Indian names and aliases, units, custom food, barcode), snap a meal (AI estimate) and
// edit an entry. Today widgets: food so far, and the protein gap with foods to close it.
import { html, useState, useMemo, useEffect, useRef, cx } from '../../../js/lib/ui.js';
import { useRoute } from '../../../js/lib/router.js';
import { Card, Icon, Button, IconButton, Badge, Modal, Field, Ring, ProgressBar, fmtNum, fmtDate } from '../kit.js';
import {
  useH, today, addDays, nowHm, targetsNow, intakeByDate, addFood, updateFood, removeFood, copyMeal, toast, openModal, closeModal, healthApi,
} from '../store.js';
import { searchFoods, nutritionFor, getIngredient, getRecipe, INGREDIENT_BY_ID, fmtQty, profileOn, isVegDay, estimateFoodMacros } from '../core/foods.js';
import { mealSlots } from '../core/meal-planner.js';
import { planFor, gapIdeas, loadPantry } from './diet.js';

const r1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const toMin = (t) => (/^\d{1,2}:\d{2}$/.test(String(t || '')) ? Number(String(t).split(':')[0]) * 60 + Number(String(t).split(':')[1]) : null);
const shortName = (name) => String(name || '').replace(/\s*\(.*?\)\s*/g, ' ').trim();
const MEAL_ORDER = ['breakfast', 'lunch', 'snack', 'dinner'];
const MEAL_NAME = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };
const MEAL_TIME = { breakfast: '08:30', lunch: '13:30', snack: '17:00', dinner: '20:30' };
const COLORS = { kcal: '#c2492a', protein: '#1a7a63', carbs: '#c9952d', fat: '#8667D0', fiber: '#3F9B68' };
const SOURCE = { plan: ['restaurant_menu', 'From your plan'], ai: ['auto_awesome', 'AI estimate'], barcode: ['barcode_scanner', 'Barcode'],
  manual: ['edit_note', 'Your entry'], db: ['local_dining', ''] };

// ------------------------------------------------------------------ meal types (labels follow your eating pattern)
function slotsOf(profile) {
  try { return mealSlots(profile || {}); } catch { return []; }
}
/** [{ meal, label, time, planned }] in eating order: your pattern's meals (snacks merged), then other types you logged. */
export function mealGroups(profile, rows = []) {
  const out = [];
  for (const s of slotsOf(profile)) {
    const g = out.find((x) => x.meal === s.slot);
    if (g) { if (s.slot === 'snack') g.label = 'Snacks'; continue; }
    out.push({ meal: s.slot, label: s.label, time: s.time, planned: true });
  }
  for (const m of MEAL_ORDER) if (!out.some((x) => x.meal === m) && rows.some((r) => r.meal === m)) out.push({ meal: m, label: MEAL_NAME[m],
    time: null, planned: false });
  return out.sort((a, b) => (a.time || MEAL_TIME[a.meal]).localeCompare(b.time || MEAL_TIME[b.meal]));
}
/** The meal type you're most likely logging now (nearest planned meal time). */
export function defaultMeal(profile, hm = nowHm()) {
  const slots = slotsOf(profile);
  const now = toMin(hm) ?? 720;
  if (!slots.length) return now < 660 ? 'breakfast' : now < 960 ? 'lunch' : now < 1110 ? 'snack' : 'dinner';
  return slots.reduce((best, s) => (Math.abs(toMin(s.time) - now) < Math.abs(toMin(best.time) - now) ? s : best), slots[0]).slot;
}
/** Short names for the meal picker (all four types, in your eating order). */
function mealOptions(profile) {
  const slots = slotsOf(profile);
  const n = slots.length;
  const label = (m) => {
    const i = slots.findIndex((s) => s.slot === m);
    if (i < 0) return MEAL_NAME[m];
    if (n === 1) return 'Your meal';
    if (n === 2) return `Meal ${i + 1}`;
    return MEAL_NAME[m];
  };
  const time = (m) => (slots.find((s) => s.slot === m) || {}).time || MEAL_TIME[m];
  return [...MEAL_ORDER].sort((a, b) => time(a).localeCompare(time(b))).map((m) => ({ key: m, label: label(m), planned: slots.some((s) => s.slot === m) }));
}
function MealPicker({ value, onChange, profile, id = 'nu-meal' }) {
  const opts = mealOptions(profile);
  return html`<div id=${id} class="seg nu-seg nu-meal-pick" role="radiogroup" aria-label="Meal">
    ${opts.map((o) => html`<button type="button" role="radio" aria-checked=${value === o.key}
      class=${cx(value === o.key && 'on', !o.planned && 'off-plan')} onClick=${() => onChange(o.key)}>${o.label}</button>`)}
  </div>`;
}

// ------------------------------------------------------------------ helpers
function qtyText(row) {
  const q = Number(row.qty) || 1;
  if (row.unit === 'g' || row.unit === 'ml') return `${fmtNum(q)} ${row.unit}`;
  const unit = row.unit || 'serving';
  return Math.abs(q - 1) < 0.01 ? unit : `${fmtQty(q)} × ${unit}`;
}
/** Your most logged foods in the last 30 days (most frequent first). */
export function recentFoods(foods, { days = 30, limit = 10 } = {}) {
  const from = addDays(today(), -days);
  const map = new Map();
  for (const f of foods || []) {
    if (!f || !f.name || f.date < from) continue;
    const k = `${f.name.toLowerCase()}|${f.unit || ''}|${Number(f.qty) || 1}`;
    const cur = map.get(k);
    const at = `${f.date}|${f.created_at || ''}`;
    if (cur) { cur.count += 1; if (at > cur.at) { cur.last = f; cur.at = at; } } else map.set(k, { key: k, count: 1, last: f, at });
  }
  return [...map.values()].sort((a, b) => b.count - a.count || b.at.localeCompare(a.at)).slice(0, limit);
}
function copyRow(row, date, meal) {
  const { id, created_at, user_id, ...r } = row;
  return { ...r, date, meal: meal || r.meal, source: r.source === 'plan' ? 'db' : r.source || 'manual' };
}
async function quickAdd(row, date, meal) {
  try {
    const [saved] = await addFood(copyRow(row, date, meal));
    toast(`${row.name} added — ${fmtNum(row.kcal)} kcal`, { tone: 'success', icon: 'check_circle',
      action: saved ? { label: 'Undo', onClick: () => removeFood(saved.id).catch(() => {}) } : undefined });
  } catch { /* the store shows what went wrong */ }
}
async function deleteRow(row) {
  try {
    await removeFood(row.id);
    toast(`Removed ${row.name}`, { icon: 'delete', action: { label: 'Undo', onClick: () => addFood({ ...row }).catch(() => {}) } });
  } catch { /* the store shows what went wrong */ }
}
function proteinState(eaten, pr) {
  if (!pr || !pr.target) return 'ok';
  return eaten >= pr.target ? 'done' : eaten >= (pr.min || 0) ? 'ok' : 'low';
}

// ------------------------------------------------------------------ day totals
function MacroBars({ totals, t, compact = false }) {
  const pr = (t && t.protein) || {};
  const p = Math.round(totals.protein || 0);
  return html`<div class=${cx('h-macros nu-bars', compact && 'compact')}>
    <${ProgressBar} label="Protein" value=${p} target=${Math.round(pr.target || 0)} min=${pr.min ? Math.round(pr.min) : null} unit=" g"
      color=${COLORS.protein} state=${proteinState(p, pr)} />
    <${ProgressBar} label="Carbs" value=${Math.round(totals.carbs || 0)} target=${Math.round((t && t.carbs) || 0)} unit=" g" color=${COLORS.carbs} />
    <${ProgressBar} label="Fat" value=${Math.round(totals.fat || 0)} target=${Math.round((t && t.fat) || 0)} unit=" g" color=${COLORS.fat} />
    ${!compact && html`<${ProgressBar} label="Fibre" value=${Math.round(totals.fiber || 0)} target=${Math.round((t && t.fiber) || 0)} unit=" g"
      color=${COLORS.fiber} />`}
  </div>`;
}
function KcalRing({ kcal, target, size = 132 }) {
  const pct = target > 0 ? kcal / target : 0;
  return html`<${Ring} value=${Math.min(1, pct)} size=${size} thickness=${size > 110 ? 12 : 10} color=${pct > 1.1 ? '#a83a1d' : COLORS.kcal}>
    <span class="v num nu-ring-v">${fmtNum(kcal)}</span><span class="l">of ${fmtNum(target)} kcal</span>
  <//>`;
}
function DayTotals({ date, totals, t }) {
  const kcal = Math.round(totals.kcal || 0);
  const kt = Math.round((t && t.kcal) || 0);
  const left = kt - kcal;
  const pr = (t && t.protein) || {};
  const sub = !kt ? 'Set up your profile to see targets'
    : left >= 0 ? `${fmtNum(left)} kcal left of ${fmtNum(kt)}` : `${fmtNum(-left)} kcal over your ${fmtNum(kt)}`;
  return html`<${Card} class="nu-totals" title=${date === today() ? 'Today so far' : fmtDate(date, { weekday: true })} sub=${sub}>
    <div class="nu-totals-grid" data-test="day-totals" data-kcal=${kcal} data-protein=${Math.round(totals.protein || 0)}>
      <div class="nu-ring-col"><${KcalRing} kcal=${kcal} target=${kt} /></div>
      <div class="grow">
        <${MacroBars} totals=${totals} t=${t} />
        ${pr.min && html`<p class="xs muted mt-8 nu-min-note"><i class="nu-min-tick"></i>Minimum protein ${fmtNum(pr.min)} g (ICMR-NIN, 0.83 g per kg)
          · your target ${fmtNum(pr.target)} g</p>`}
      </div>
    </div>
  <//>`;
}

// ------------------------------------------------------------------ log list
function FoodRow({ row }) {
  const [icon, label] = SOURCE[row.source] || SOURCE.db;
  const grams = row.grams ? ` · ${fmtNum(row.grams)} g` : '';
  const src = label ? html` · <span class=${cx(row.source === 'ai' && 'nu-ai')}>${label}</span>` : '';
  return html`<div class="list-row nu-food-row" data-test="food-row">
    <span class=${cx('nu-src', row.source)} title=${label || 'Food'}><${Icon} name=${icon} /></span>
    <div class="grow">
      <b class="nu-food-name">${row.name}</b>
      <div class="xs muted">${qtyText(row)}${grams}${src}</div>
    </div>
    <div class="right nu-food-n">
      <b class="num">${fmtNum(row.kcal)}</b><span class="xs muted"> kcal</span>
      <div class="xs muted num">${fmtNum(row.protein, 1)} g protein</div>
    </div>
    <div class="nu-row-btns">
      <${IconButton} icon="edit" label=${`Edit ${row.name}`} size="sm" onClick=${() => openModal('food-edit', { id: row.id })} />
      <${IconButton} icon="delete" label=${`Delete ${row.name}`} size="sm" onClick=${() => deleteRow(row)} />
    </div>
  </div>`;
}

function MealGroup({ date, group, rows, yesterday }) {
  const tot = rows.reduce((a, r) => ({ kcal: a.kcal + (Number(r.kcal) || 0), protein: a.protein + (Number(r.protein) || 0) }), { kcal: 0, protein: 0 });
  const prevRows = yesterday.filter((r) => r.meal === group.meal);
  const [busy, setBusy] = useState(false);
  async function copyPrev() {
    setBusy(true);
    try {
      const saved = await copyMeal(addDays(date, -1), date, group.meal);
      if (saved && saved.length) toast(`Copied ${saved.length} item${saved.length === 1 ? '' : 's'} from yesterday`,
        { tone: 'success', icon: 'content_copy', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) } });
    } catch { /* shown by the store */ }
    setBusy(false);
  }
  const sub = [group.label !== MEAL_NAME[group.meal] && group.label !== 'Snacks' ? MEAL_NAME[group.meal].toLowerCase() : '',
    group.time ? `planned ${group.time}` : 'not in your pattern'].filter(Boolean).join(' · ');
  return html`<section class="card nu-mealgroup" data-test="meal-group" data-meal=${group.meal}>
    <div class="nu-mg-head">
      <div class="grow"><h3 class="card-title">${group.label}</h3><div class="xs muted">${sub}</div></div>
      ${rows.length > 0 && html`<span class="small num nu-mg-tot"><b>${fmtNum(tot.kcal)}</b> kcal · <b>${fmtNum(tot.protein)}</b> g protein</span>`}
    </div>
    ${rows.length ? html`<div class="list">${rows.map((r) => html`<${FoodRow} key=${r.id}
      row=${r} />`)}</div>` : html`<p class="small muted nu-mg-empty">Nothing logged yet.</p>`}
    <div class="nu-mg-actions">
      <${Button} size="sm" variant="ghost" icon="add" onClick=${() => openModal('food-add', { date, meal: group.meal })} data-test="group-add">Add food<//>
      ${prevRows.length > 0 && html`<${Button} size="sm" variant="ghost" icon="content_copy" loading=${busy} onClick=${copyPrev}
        data-test="copy-yesterday">Copy yesterday’s (${prevRows.length})<//>`}
    </div>
  </section>`;
}

function QuickAddCard({ date }) {
  const s = useH();
  const list = useMemo(() => recentFoods(s.foods, { limit: 8 }), [s.dataVersion]);
  if (!list.length) return null;
  return html`<${Card} title="Quick add" sub="Your most logged foods — tap + to add again" class="nu-quick">
    <div class="list">${list.map(({ key, last, count }) => html`<div class="list-row nu-quick-row" key=${key}>
      <div class="grow"><b class="nu-food-name">${last.name}</b><div class="xs muted">${qtyText(last)} · ${fmtNum(last.kcal)} kcal
        · ${fmtNum(last.protein, 1)} g protein</div></div>
      ${count > 1 && html`<span class="xs muted num">×${count}</span>`}
      <${IconButton} icon="add" label=${`Add ${last.name}`} size="sm" outlined onClick=${() => quickAdd(last, date, defaultMeal(s.profile))}
        data-test="quick-add" />
    </div>`)}</div>
  <//>`;
}

function DateSwitch({ date, setDate }) {
  const t0 = today();
  const ref = useRef(null);
  const label = date === t0 ? 'Today' : date === addDays(t0, -1) ? 'Yesterday' : fmtDate(date, { weekday: true });
  const openPicker = () => { const el = ref.current; if (!el) return; try { el.showPicker(); } catch { el.focus(); } };
  return html`<div class="period-switch nu-dateswitch" role="group" aria-label="Day">
    <${IconButton} icon="chevron_left" label="Previous day" onClick=${() => setDate(addDays(date, -1))} data-test="day-prev" />
    <button type="button" class="p-label nu-date-btn" onClick=${openPicker} data-test="day-label">${label}
      <input ref=${ref} type="date" class="nu-date-input" value=${date} max=${t0} aria-label="Pick a day" tabindex="-1"
        onChange=${(e) => { const v = e.currentTarget.value; if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v <= t0) setDate(v); }} />
    </button>
    <${IconButton} icon="chevron_right" label="Next day" disabled=${date >= t0} onClick=${() => setDate(addDays(date, 1))} data-test="day-next" />
  </div>`;
}

export default function Food() {
  const s = useH();
  const { query } = useRoute();
  const t0 = today();
  const [date, setDate] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(query.date || '') && query.date <= t0 ? query.date : t0));
  const rows = s.foods.filter((f) => f.date === date).sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const yesterday = s.foods.filter((f) => f.date === addDays(date, -1));
  const totals = intakeByDate()[date] || { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  const t = targetsNow(date) || {};
  const groups = mealGroups(s.profile, rows);
  const [busy, setBusy] = useState(false);
  async function copyDay() {
    setBusy(true);
    try {
      const saved = await copyMeal(addDays(date, -1), date);
      if (saved && saved.length) toast(`Copied ${saved.length} item${saved.length === 1 ? '' : 's'} from yesterday`,
        { tone: 'success', icon: 'content_copy', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) } });
    } catch { /* shown by the store */ }
    setBusy(false);
  }
  return html`<div class="page nu-food" data-test="food-page" data-date=${date}>
    <div class="nu-toolbar">
      <${DateSwitch} date=${date} setDate=${setDate} />
      <span class="grow"></span>
      <${Button} variant="secondary" icon="photo_camera" class=${date === t0 ? 'nu-sm-only' : ''} onClick=${() => openModal('food-photo', { date })}
        data-test="open-photo">Snap a meal<//>
      <${Button} icon="add" onClick=${() => openModal('food-add', { date })} data-test="open-add">Log food<//>
    </div>
    <div class="grid mt-16">
      <div class="span-8 stack">
        <${DayTotals} date=${date} totals=${totals} t=${t} />
        ${!rows.length && yesterday.length > 0 && html`<div class="callout brand nu-copyday"><${Icon} name="content_copy" />
          <div class="grow"><b>Nothing logged ${date === t0 ? 'yet today' : 'for this day'}.</b> Ate the same as the day before?</div>
          <${Button} size="sm" variant="secondary" loading=${busy} onClick=${copyDay} data-test="copy-day">Copy all ${yesterday.length}<//>
        </div>`}
        ${groups.map((g) => html`<${MealGroup} key=${g.meal} date=${date} group=${g} rows=${rows.filter((r) => r.meal === g.meal)} yesterday=${yesterday} />`)}
      </div>
      <div class="span-4 stack">
        <${ProteinGapCard} date=${date} />
        <${QuickAddCard} date=${date} />
      </div>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ Today widgets
export function NutritionTodayCard() {
  const s = useH();
  const d = today();
  const t = targetsNow(d) || {};
  const tot = intakeByDate()[d] || { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  const rows = s.foods.filter((f) => f.date === d);
  const groups = mealGroups(s.profile, rows);
  const kt = Math.round(t.kcal || 0);
  const left = kt - Math.round(tot.kcal || 0);
  return html`<${Card} class="nu-today" title="Food today" sub=${kt ? (left >= 0 ? `${fmtNum(left)} kcal left` : `${fmtNum(-left)} kcal over`) : ''}
    action=${html`<a class="card-link" href="#/food">Food log<${Icon} name="chevron_right" /></a>`}>
    <div class="nu-nt" data-test="nutrition-today">
      <${KcalRing} kcal=${Math.round(tot.kcal || 0)} target=${kt} size=${104} />
      <div class="grow"><${MacroBars} totals=${tot} t=${t} compact /></div>
    </div>
    <div class="nu-nt-meals">${groups.map((g) => {
      const list = rows.filter((r) => r.meal === g.meal);
      const kcal = list.reduce((a, r) => a + (Number(r.kcal) || 0), 0);
      return html`<span class=${cx('nu-nt-meal', list.length && 'done')}><${Icon} name=${list.length ? 'check_circle' : 'radio_button_unchecked'}
        fill=${!!list.length} />
        ${g.label}${list.length ? html` · <b class="num">${fmtNum(kcal)}</b> kcal` : html` <span class="faint">· ${g.time || 'not yet'}</span>`}</span>`;
    })}</div>
    <div class="row wrap gap-8 mt-12">
      <${Button} size="sm" icon="add" onClick=${() => openModal('food-add', { date: d })}>Log food<//>
      <${Button} size="sm" variant="secondary" icon="photo_camera" onClick=${() => openModal('food-photo', { date: d })}>Snap a meal<//>
    </div>
  <//>`;
}

function gapRows(idea, date, meal) {
  return (idea.items || []).map((it) => {
    const ing = INGREDIENT_BY_ID[it.id];
    const n = ing ? nutritionFor(ing, { grams: it.g }) : { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
    return {
      date, meal, name: shortName(ing ? ing.name : it.name), food_id: it.id || null, qty: 1, unit: it.label || `${Math.round(it.g)} g`,
        grams: Math.round(it.g) || null,
      kcal: n.kcal, protein: n.protein, carbs: n.carbs, fat: n.fat, fiber: n.fiber, source: 'db',
    };
  });
}

/** Protein today vs your minimum and target, the gap and foods to close it (Today page + Food log). Today, the planned
 * meals you haven't eaten yet count towards it, so the ideas cover only what the plan won't. */
export function ProteinGapCard({ date: dateProp } = {}) {
  const s = useH();
  const date = dateProp || today();
  const p = s.profile || {};
  const t = targetsNow(date) || {};
  const pr = t.protein || {};
  const eaten = Math.round((intakeByDate()[date] || {}).protein || 0);
  const target = Math.round(pr.target || 0);
  const min = Math.round(pr.min || 0);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(null);
  let left = [];
  if (date === today()) {
    const rows = s.foods.filter((f) => f.date === date);
    const plan = planFor(date);
    left = ((plan && plan.meals) || []).filter((m) => !rows.some((r) => r.meal === m.slot));
  }
  const planned = Math.round(left.reduce((a, m) => a + (Number(m.nutrition && m.nutrition.protein) || 0), 0));
  const raw = Math.max(0, target - eaten);
  const short = Math.max(0, target - eaten - planned);
  const covered = raw > 0 && short < 8 && left.length > 0;
  const want = covered ? (more ? raw : 0) : short;
  const day = profileOn(p, date); // that day's diet: only vegetarian ideas on a no-non-veg day
  const { ask, ideas } = useMemo(() => (want < 8 ? { ask: 0, ideas: [] } : gapIdeas(want, day, loadPantry().ids)),
    [want, day.diet, !!p.jain, JSON.stringify(p.allergies || []), JSON.stringify(p.dislikes || [])]);
  if (!target) return null;
  const meal = (Number(p.mealsPerDay) || 3) <= 2 ? defaultMeal(p) : 'snack';
  async function add(idea) {
    setBusy(idea.id);
    try {
      const saved = await addFood(gapRows(idea, date, meal));
      toast(`Added ${idea.label} — +${fmtNum(idea.protein)} g protein`,
        { tone: 'success', icon: 'egg', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) } });
    } catch { /* shown by the store */ }
    setBusy(null);
  }
  const st = eaten >= target ? 'done' : eaten >= min ? 'ok' : 'low';
  const badge = { done: ['pos', 'check_circle', 'Done'], ok: ['brand', 'trending_up', 'Above minimum'], low: ['warn', 'warning', 'Below minimum'] }[st];
  const names = left.map((m) => m.label.toLowerCase().replace(/^your one meal$/, 'your meal'));
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] || '';
  const sub = st === 'done' ? 'Target reached — nice work'
    : covered ? `On track — your planned ${list} bring${left.length === 1 ? 's' : ''} about ${fmtNum(planned)} g more`
      : left.length ? `${fmtNum(short)} g short even after your planned ${list}`
        : st === 'ok' ? `${fmtNum(raw)} g to your target` : `${fmtNum(min - eaten)} g to your minimum`;
  return html`<${Card} class="nu-gap" title=${date === today() ? 'Protein today' : 'Protein'} sub=${sub}>
    <div data-test="protein-gap" data-gap=${short} data-raw=${raw}>
      <div class="nu-gap-top"><b class="num nu-gap-v">${fmtNum(eaten)} g</b><span class="muted small">of ${fmtNum(target)} g target</span>
        <${Badge} tone=${badge[0]} icon=${badge[1]}>${badge[2]}<//>
      </div>
      <${ProgressBar} value=${eaten} target=${target} min=${min} color=${COLORS.protein} state=${st} />
      <p class="xs muted mt-8"><i class="nu-min-tick"></i>Minimum ${fmtNum(min)} g — ICMR-NIN 0.83 g per kg ·
        target ${fmtNum(target)} g${t.perKg ? ` (${t.perKg} g/kg)` : ''}</p>
      ${ideas.length > 0 && html`<div class="label mt-16 mb-8">Foods to fulfil it${ask < want ? ` · about ${fmtNum(ask)} g at a time` : ''}</div>
        <div class="nu-gap-list">${ideas.map((x) => html`<div class="nu-gap-row" data-test="gap-idea">
          <div class="grow"><b>${x.label}</b><div class="xs muted">+${fmtNum(x.protein)} g protein
            · ${fmtNum(x.kcal)} kcal${x.have ? ' · you have these' : ''}</div></div>
          <${Button} size="sm" variant="secondary" icon="add" loading=${busy === x.id} onClick=${() => add(x)} data-test="gap-add">Add<//>
        </div>`)}</div>
        <p class="xs muted mt-8">Adds to ${meal === 'snack' ? 'your snacks' : `your ${MEAL_NAME[meal].toLowerCase()}`}. Lowest-calorie options first;
          your allergies are left out.${isVegDay(p, date) ? ' All vegetarian — it’s a veg day for you.' : ''}</p>`}
      ${covered && !more && html`<button type="button" class="link-btn small mt-12" onClick=${() => setMore(true)}
        data-test="gap-more">Not eating the plan? Show protein foods</button>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------ add food (search · custom · barcode)
const unitsWithGrams = (units) => {
  const list = (units || []).filter((u) => u && u.label && Number(u.g) > 0);
  return list.some((u) => u.label === 'g') ? list : [...list, { label: 'g', g: 1 }];
};
function itemFromSearch(hit) {
  return { name: hit.name, sub: hit.sub, ref: hit.ref, food_id: hit.id, units: unitsWithGrams(hit.units), source: 'db', kind: hit.kind };
}
function itemFromRecent(row) {
  const q = Number(row.qty) || 1;
  const per = { kcal: (Number(row.kcal) || 0) / q, protein: (Number(row.protein) || 0) / q, carbs: (Number(row.carbs) || 0) / q,
    fat: (Number(row.fat) || 0) / q, fiber: (Number(row.fiber) || 0) / q, grams: (Number(row.grams) || 0) / q };
  const ref = row.food_id && (getRecipe(row.food_id) || getIngredient(row.food_id));
  if (ref && (row.unit === 'g' || (ref.units || []).some((u) => u.label === row.unit))) {
    return { name: row.name, sub: 'From your log', ref, food_id: row.food_id, units: unitsWithGrams(ref.units),
      source: row.source === 'plan' ? 'db' : row.source || 'db', unit: row.unit, qty: q };
  }
  const units = [{ label: row.unit && row.unit !== 'g' ? row.unit : 'serving', g: per.grams || 0 }];
  return { name: row.name, sub: 'From your log', ref: { perServing: per }, food_id: row.food_id || null,
    units: per.grams ? [...units, { label: 'g', g: 1 }] : units, source: row.source === 'plan' ? 'db' : row.source || 'manual', qty: q };
}
function itemFromProduct(p) {
  const brand = p.brand && !String(p.name || '').toLowerCase().includes(String(p.brand).toLowerCase()) ? `(${p.brand})` : '';
  const name = [p.name, brand].filter(Boolean).join(' ') || 'Packaged food';
  const units = Number(p.servingG) > 0 ? [{ label: `1 serving (${Math.round(p.servingG)} g)`, g: Number(p.servingG) },
    { label: 'g', g: 1 }] : [{ label: 'g', g: 1 }];
  return { name, sub: `Barcode ${p.code}${p.quantity ? ` · ${p.quantity}` : ''}`, ref: { per100: p.per100 || {} }, food_id: `barcode:${p.code}`,
    units, source: 'barcode', incomplete: p.complete === false };
}
function calc(item, qty, unit) {
  if (!item) return null;
  const q = num(qty);
  if (!(q > 0)) return null;
  return unit.label === 'g' ? nutritionFor(item.ref, { grams: q }) : nutritionFor(item.ref, { qty: q, unit });
}
function NutriLine({ n }) {
  if (!n) return html`<p class="small muted">Enter an amount to see the nutrition.</p>`;
  return html`<div class="nu-live" data-test="live-nutrition">
    <span><b class="num">${fmtNum(n.kcal)}</b> kcal</span><span><b class="num">${fmtNum(n.protein, 1)} g</b> protein</span>
    <span><b class="num">${fmtNum(n.carbs, 1)} g</b> carbs</span><span><b class="num">${fmtNum(n.fat,
      1)} g</b> fat</span><span><b class="num">${fmtNum(n.fiber, 1)} g</b> fibre</span>
    ${n.grams ? html`<span class="muted">≈ ${fmtNum(n.grams)} g</span>` : ''}
  </div>`;
}
function Portion({ item, qty, setQty, unitIdx, setUnitIdx, error, onChange }) {
  const unit = item.units[unitIdx] || item.units[0];
  const n = calc(item, qty, unit);
  return html`<div class="nu-portion" data-test="portion">
    <div class="row between gap-8 start">
      <div class="grow"><b>${item.name}</b><div class="xs muted">${item.sub}</div></div>
      ${onChange && html`<button type="button" class="link-btn small" onClick=${onChange}>Change</button>`}
    </div>
    ${item.incomplete && html`<p class="xs warn-text mt-4">Some values are missing from this product’s data — check the pack.</p>`}
    <div class="form-grid mt-12">
      <${Field} label="How much" htmlFor="nu-qty" error=${error}>
        <input id="nu-qty" class="input" type="number" inputmode="decimal" min="0" step=${unit.label === 'g' ? 10 : 0.5} value=${qty} aria-invalid=${!!error}
          onInput=${(e) => setQty(e.currentTarget.value)} data-test="qty" />
      <//>
      <${Field} label="Unit" htmlFor="nu-unit">
        <select id="nu-unit" class="select" value=${unitIdx} onChange=${(e) => { const i = Number(e.currentTarget.value);
          const was = item.units[unitIdx]; setUnitIdx(i);
          if (item.units[i].label === 'g' && was.label !== 'g') setQty(String(Math.round((num(qty) || 1) * (was.g || 100)) || 100));
          else if (was.label === 'g' && item.units[i].label !== 'g') setQty('1'); }} data-test="unit">
          ${item.units.map((u, i) => html`<option value=${i}>${u.label === 'g' ? 'grams' : u.label}</option>`)}
        </select>
      <//>
    </div>
    <${NutriLine} n=${n} />
  </div>`;
}

const DETECT_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
async function readBarcode(file) {
  const BD = window.BarcodeDetector;
  let det;
  try {
    const sup = BD.getSupportedFormats ? await BD.getSupportedFormats() : DETECT_FORMATS;
    const use = DETECT_FORMATS.filter((f) => sup.includes(f));
    det = new BD(use.length ? { formats: use } : undefined);
  } catch { det = new BD(); }
  const bmp = await createImageBitmap(file);
  try {
    const codes = await det.detect(bmp);
    return codes && codes[0] ? String(codes[0].rawValue || '').replace(/\D/g, '') : '';
  } finally { if (bmp.close) bmp.close(); }
}

function FoodAddModal({ date, meal }) {
  const s = useH();
  const d = date || today();
  const [tab, setTab] = useState('search');
  const [mealType, setMealType] = useState(meal || defaultMeal(s.profile));
  const [q, setQ] = useState('');
  const [item, setItem] = useState(null);
  const [qty, setQty] = useState('1');
  const [unitIdx, setUnitIdx] = useState(0);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [custom, setCustom] = useState({ name: '', serving: '', qty: '1', kcal: '', protein: '', carbs: '', fat: '', fiber: '' });
  const [bc, setBc] = useState({ code: '', busy: false, err: '', note: '', notFound: false });
  const results = useMemo(() => (q.trim() ? searchFoods(q, { limit: 20 }) : []), [q]);
  const recent = useMemo(() => recentFoods(s.foods, { limit: 8 }), [s.dataVersion]);
  const searchRef = useRef(null);
  useEffect(() => { if (tab === 'search' && !item && searchRef.current) setTimeout(() => searchRef.current && searchRef.current.focus(), 60); }, [tab, item]);
  const canDetect = typeof window !== 'undefined' && 'BarcodeDetector' in window;

  function choose(it) {
    const units = it.units;
    let ui = 0;
    if (it.unit) ui = Math.max(0, units.findIndex((u) => u.label === it.unit));
    setItem(it);
    setUnitIdx(ui);
    setQty(String(it.qty && units[ui] && units[ui].label !== 'g' ? it.qty : units[ui] && units[ui].label === 'g' ? (it.qty || 100) : 1));
    setErrors({});
  }
  function setCustomField(k, v) { setCustom((c) => ({ ...c, [k]: v })); setErrors((e) => { const n = { ...e }; delete n[k]; return n; }); }

  async function lookup(codeArg) {
    const code = String(codeArg != null ? codeArg : bc.code).replace(/[\s-]/g, '');
    if (!/^\d{8}$|^\d{12,14}$/.test(code)) { setBc((b) => ({ ...b, code, err: 'Enter the 8, 12 or 13 digits under the barcode', note: '',
      notFound: false })); return; }
    if (s.mode !== 'cloud') { setBc((b) => ({ ...b, code, err: '',
      note: 'Sign in to look up barcodes — the demo can’t reach the product database. You can add the food by hand instead.', notFound: true })); return; }
    setBc((b) => ({ ...b, code, busy: true, err: '', note: '', notFound: false }));
    try {
      const res = await healthApi({ action: 'barcode', code });
      if (!res.product) throw Object.assign(new Error('Not found in Open Food Facts — add it by hand.'), { status: 404 });
      setBc((b) => ({ ...b, busy: false }));
      choose(itemFromProduct(res.product));
    } catch (e) {
      setBc((b) => ({ ...b, busy: false, err: (e && e.message) || 'Couldn’t look that up — please try again', notFound: !!(e && e.status === 404) }));
    }
  }
  async function scanPhoto(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!f) return;
    setBc((b) => ({ ...b, busy: true, err: '', note: '' }));
    try {
      const code = await readBarcode(f);
      if (!code) { setBc((b) => ({ ...b, busy: false,
        err: 'Couldn’t read a barcode in that photo — try again closer and in good light, or type the number' })); return; }
      setBc((b) => ({ ...b, busy: false, code }));
      lookup(code);
    } catch {
      setBc((b) => ({ ...b, busy: false, err: 'Couldn’t read that photo — type the number under the barcode instead' }));
    }
  }

  async function save() {
    let rows;
    if (tab === 'custom') {
      const e = {};
      const name = custom.name.trim();
      const kcal = num(custom.kcal);
      const protein = num(custom.protein);
      const qn = num(custom.qty);
      if (!name) e.name = 'Give the food a name';
      else if (name.length > 60) e.name = 'Keep the name under 60 characters';
      if (kcal == null || kcal < 0 || kcal > 3000) e.kcal = 'Enter calories per serving (0–3,000)';
      if (protein == null || protein < 0 || protein > 300) e.protein = 'Enter protein per serving in grams (0–300)';
      for (const [k, max] of [['carbs', 500], ['fat', 300], ['fiber',
        100]]) if (custom[k] !== '' && (num(custom[k]) == null || num(custom[k]) < 0 || num(custom[k]) > max)) e[k] = `Enter 0–${max} g or leave it empty`;
      if (!(qn > 0 && qn <= 20)) e.qty = 'Enter how many servings (e.g. 1 or 1.5)';
      setErrors(e);
      if (Object.keys(e).length) { const k = Object.keys(e)[0]; const el = document.getElementById(`nu-c-${k}`); if (el) el.focus(); return; }
      const per = (v) => (custom[v] === '' ? null : num(custom[v]));
      rows = [{
        date: d, meal: mealType, name, food_id: null, qty: qn, unit: custom.serving.trim() || 'serving', grams: null, kcal: Math.round(kcal * qn),
          protein: r1(protein * qn),
        carbs: per('carbs') == null ? null : r1(per('carbs') * qn), fat: per('fat') == null ? null : r1(per('fat') * qn),
          fiber: per('fiber') == null ? null : r1(per('fiber') * qn), source: 'manual',
      }];
    } else {
      if (!item) { setErrors({ pick: tab === 'barcode' ? 'Look up a barcode first' : 'Pick a food from the list first' }); return; }
      const unit = item.units[unitIdx] || item.units[0];
      const n = calc(item, qty, unit);
      const qn = num(qty);
      if (!n || !(qn > 0) || (unit.label === 'g' ? qn > 3000 : qn > 50)) {
        setErrors({ qty: unit.label === 'g' ? 'Enter grams between 1 and 3,000' : 'Enter an amount like 1, 2 or 0.5' });
        return;
      }
      rows = [{ date: d, meal: mealType, name: item.name, food_id: item.food_id || null, qty: qn, unit: unit.label, grams: n.grams || null,
        kcal: n.kcal, protein: n.protein, carbs: n.carbs, fat: n.fat, fiber: n.fiber, source: item.source || 'db' }];
    }
    setBusy(true);
    try {
      const saved = await addFood(rows);
      toast(`${rows[0].name} added — ${fmtNum(rows[0].kcal)} kcal, ${fmtNum(rows[0].protein, 1)} g protein`,
        { tone: 'success', icon: 'check_circle', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) } });
      closeModal();
    } catch { setBusy(false); }
  }

  const tabs = [{ value: 'search', label: 'Search', icon: 'search' }, { value: 'custom', label: 'Custom food', icon: 'edit_note' },
    { value: 'barcode', label: 'Barcode', icon: 'barcode_scanner' }];
  const portion = item && html`<${Portion} item=${item} qty=${qty} setQty=${(v) => { setQty(v); setErrors({}); }} unitIdx=${unitIdx}
    setUnitIdx=${setUnitIdx} error=${errors.qty} onChange=${() => { setItem(null); setErrors({}); }} />`;
  return html`<${Modal} title="Log food" onClose=${closeModal}
    footer=${html`<span class="xs muted left">${fmtDate(d, { weekday: true })}</span><${Button} variant="ghost" onClick=${closeModal}>Cancel<//>
      <${Button} icon="check" loading=${busy} disabled=${tab !== 'custom' && !item} onClick=${save} data-test="add-save">Add to log<//>`}>
    <div class="nu-add" data-test="food-add">
      <div class="field"><span class="field-label">Meal</span><${MealPicker} value=${mealType} onChange=${setMealType} profile=${s.profile} /></div>
      <div class="seg block nu-tabs mt-12" role="tablist" aria-label="How to add">
        ${tabs.map((x) => html`<button type="button" role="tab" aria-selected=${tab === x.value} class=${tab === x.value ? 'on' : ''}
          onClick=${() => { setTab(x.value); setItem(null); setErrors({}); }} data-test=${`tab-${x.value}`}><${Icon} name=${x.icon} />${x.label}</button>`)}
      </div>

      ${tab === 'search' && html`<div class="mt-12">
        ${item ? portion : html`
          <div class="input-group"><${Icon} name="search" />
            <input ref=${searchRef} class="input" type="search" placeholder="Search — dahi, paneer, 2 roti, anda, poha…" value=${q}
              onInput=${(e) => setQ(e.currentTarget.value)} aria-label="Search foods" data-test="food-search" />
          </div>
          ${errors.pick && html`<span class="field-error mt-4" role="alert">${errors.pick}</span>`}
          ${q.trim()
            ? html`<div class="list nu-results mt-8" data-test="search-results">
                ${results.map((h) => html`<button type="button" class="list-row clickable nu-result" onClick=${() => choose(itemFromSearch(h))}
                  data-test="search-hit">
                  <span class="nu-src db"><${Icon} name=${h.kind === 'recipe' ? 'restaurant' : 'nutrition'} /></span>
                  <span class="grow"><b>${h.name}</b><span class="xs muted">${h.sub}</span></span>
                  <span class="badge">${h.kind === 'recipe' ? 'Dish' : 'Food'}</span>
                </button>`)}
                ${!results.length && html`<p class="small muted nu-nores">No match for “${q.trim()}”. <button type="button" class="link-btn"
                  onClick=${() => { setTab('custom'); setCustom((c) => ({ ...c, name: q.trim() })); }}>Add it as a custom food</button></p>`}
              </div>`
            : recent.length > 0 && html`<div class="mt-12"><div class="label mb-8">Recent</div><div class="list nu-results">
                ${recent.map(({ key, last }) => html`<button type="button" class="list-row clickable nu-result" key=${key}
                  onClick=${() => choose(itemFromRecent(last))} data-test="recent-hit">
                  <span class="nu-src ${last.source || 'db'}"><${Icon} name="history" /></span>
                  <span class="grow"><b>${last.name}</b><span class="xs muted">${qtyText(last)} · ${fmtNum(last.kcal)} kcal
                    · ${fmtNum(last.protein, 1)} g protein</span></span>
                </button>`)}
              </div></div>`}
          <p class="xs muted mt-12">Nutrition from IFCT 2017 (ICMR-NIN), USDA and typical pack labels — estimates.</p>`}
      </div>`}

      ${tab === 'custom' && (() => {
        const est = estimateFoodMacros(custom.name);
        const applyEst = () => est && setCustom((c) => ({
          ...c, serving: c.serving || est.serving, kcal: String(est.kcal), protein: String(est.protein),
          carbs: String(est.carbs), fat: String(est.fat), fiber: String(est.fiber),
        }));
        return html`<div class="form-grid mt-12" data-test="custom-form">
        <${Field} label="Food name" htmlFor="nu-c-name" error=${errors.name} class="full">
          <input id="nu-c-name" class="input" maxlength="60" placeholder="e.g. Amma’s sambar rice" value=${custom.name} aria-invalid=${!!errors.name}
            onInput=${(e) => setCustomField('name', e.currentTarget.value)} data-test="c-name" />
        <//>
        ${est && !custom.kcal && !custom.protein && html`<div class="callout pos full" data-test="custom-est">
          <${Icon} name="auto_awesome" />
          <div class="grow"><b>${est.label}: ~${est.kcal} kcal · ${est.protein} g protein</b><div class="xs muted">Typical ${est.serving} — edit if you know the exact numbers</div></div>
          <${Button} size="sm" icon="check" onClick=${applyEst}>Fill estimate<//>
        </div>`}
        <${Field} label="One serving is" htmlFor="nu-c-serving" hint="e.g. 1 plate, 1 bowl, 1 piece">
          <input id="nu-c-serving" class="input" maxlength="40" placeholder="1 plate" value=${custom.serving}
            onInput=${(e) => setCustomField('serving', e.currentTarget.value)} />
        <//>
        <${Field} label="Servings you ate" htmlFor="nu-c-qty" error=${errors.qty}>
          <input id="nu-c-qty" class="input" type="number" inputmode="decimal" min="0" step="0.5" value=${custom.qty} aria-invalid=${!!errors.qty}
            onInput=${(e) => setCustomField('qty', e.currentTarget.value)} />
        <//>
        <${Field} label="Calories per serving" htmlFor="nu-c-kcal" error=${errors.kcal}>
          <div class="nu-num"><input id="nu-c-kcal" class="input" type="number" inputmode="decimal" min="0" value=${custom.kcal}
            aria-invalid=${!!errors.kcal} onInput=${(e) => setCustomField('kcal', e.currentTarget.value)}
            data-test="c-kcal" /><span class="nu-num-unit">kcal</span></div>
        <//>
        <${Field} label="Protein per serving" htmlFor="nu-c-protein" error=${errors.protein}>
          <div class="nu-num"><input id="nu-c-protein" class="input" type="number" inputmode="decimal" min="0" value=${custom.protein}
            aria-invalid=${!!errors.protein} onInput=${(e) => setCustomField('protein', e.currentTarget.value)}
            data-test="c-protein" /><span class="nu-num-unit">g</span></div>
        <//>
        ${[['carbs', 'Carbs'], ['fat', 'Fat'], ['fiber', 'Fibre']].map(([k,
          l]) => html`<${Field} label=${`${l} (optional)`} htmlFor=${`nu-c-${k}`} error=${errors[k]}>
          <div class="nu-num"><input id=${`nu-c-${k}`} class="input" type="number" inputmode="decimal" min="0" value=${custom[k]}
            aria-invalid=${!!errors[k]} onInput=${(e) => setCustomField(k, e.currentTarget.value)} /><span class="nu-num-unit">g</span></div>
        <//>`)}
        <p class="xs muted full">Tip: the pack’s “per serving” numbers work best. Saved only to your log.</p>
      </div>`;
      })()}

      ${tab === 'barcode' && html`<div class="mt-12" data-test="barcode-tab">
        ${item ? portion : html`
          ${canDetect
            ? html`<label class="drop nu-bc-drop" for="nu-bc-file">
                <${Icon} name="barcode_scanner" /><b>Take a photo of the barcode</b>
                <span class="small muted">Fill the frame with the stripes, in good light</span>
                <input id="nu-bc-file" type="file" accept="image/*" capture="environment" class="sr-only" onChange=${scanPhoto} data-test="bc-file" />
              </label>`
            : html`<p class="small muted">This browser can’t read barcodes from photos — type the number printed under the stripes.</p>`}
          <${Field} class="mt-12" label="Barcode number" htmlFor="nu-bc" error=${bc.err} hint="The 8, 12 or 13 digits under the stripes">
            <div class="row gap-8">
              <input id="nu-bc" class="input grow" inputmode="numeric" autocomplete="off" placeholder="e.g. 8901058851229" value=${bc.code}
                aria-invalid=${!!bc.err}
                onInput=${(e) => setBc((b) => ({ ...b, code: e.currentTarget.value, err: '', note: '', notFound: false }))}
                  onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } }} data-test="bc-code" />
              <${Button} variant="secondary" icon="search" loading=${bc.busy} onClick=${() => lookup()} data-test="bc-lookup">Look up<//>
            </div>
          <//>
          ${bc.note && html`<div class="callout info mt-12" data-test="bc-note"><${Icon} name="info" /><span>${bc.note}</span></div>`}
          ${bc.notFound && html`<div class="mt-8"><${Button} size="sm" variant="secondary" icon="edit_note"
            onClick=${() => { setTab('custom'); setErrors({}); }} data-test="bc-manual">Add it by hand<//></div>`}
          ${errors.pick && html`<span class="field-error mt-4" role="alert">${errors.pick}</span>`}
          <p class="xs muted mt-12">Product data from Open Food Facts (open database, ODbL) — check the pack.</p>`}
      </div>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------ edit an entry
function FoodEditModal({ id }) {
  const s = useH();
  const row = s.foods.find((f) => f.id === id);
  const [qty, setQty] = useState(() => String((row && row.qty) || 1));
  const [mealType, setMealType] = useState(() => (row && row.meal) || 'snack');
  const ref = row && row.food_id ? getRecipe(row.food_id) || getIngredient(row.food_id) : null;
  const known = !!(ref && row && (row.unit === 'g' || (ref.units || []).some((u) => u.label === row.unit)));
  const units = known ? unitsWithGrams(ref.units) : [{ label: (row && row.unit) || 'serving', g: 0 }];
  const [unitIdx, setUnitIdx] = useState(() => Math.max(0, units.findIndex((u) => u.label === (row && row.unit))));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!row) return html`<${Modal} title="Edit food" onClose=${closeModal}><p class="muted">That entry isn’t in your log any more.</p><//>`;
  const unit = units[unitIdx] || units[0];
  const q = num(qty);
  let n = null;
  if (q > 0) {
    if (known) n = unit.label === 'g' ? nutritionFor(ref, { grams: q }) : nutritionFor(ref, { qty: q, unit });
    else {
      const f = q / (Number(row.qty) || 1);
      n = { kcal: Math.round((Number(row.kcal) || 0) * f), protein: r1((Number(row.protein) || 0) * f),
        carbs: row.carbs == null ? null : r1(row.carbs * f), fat: row.fat == null ? null : r1(row.fat * f),
        fiber: row.fiber == null ? null : r1(row.fiber * f), grams: row.grams ? Math.round(row.grams * f) : null };
    }
  }
  async function save() {
    if (!n || !(q > 0) || (unit.label === 'g' ? q > 3000 : q > 50)) {
      setErr(unit.label === 'g' ? 'Enter grams between 1 and 3,000' : 'Enter an amount like 1, 1.5 or 0.5');
      return;
    }
    setBusy(true);
    try {
      await updateFood(row.id, { qty: q, unit: unit.label, meal: mealType, grams: n.grams || null, kcal: n.kcal, protein: n.protein, carbs: n.carbs,
        fat: n.fat, fiber: n.fiber });
      toast('Updated', { tone: 'success', icon: 'check_circle' });
      closeModal();
    } catch { setBusy(false); }
  }
  async function del() {
    closeModal();
    await deleteRow(row);
  }
  return html`<${Modal} title="Edit food" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="danger" icon="delete" class="left" onClick=${del} data-test="edit-delete">Delete<//><${Button} variant="ghost"
      onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${save} data-test="edit-save">Save<//>`}>
    <div class="col gap-12" data-test="food-edit">
      <div><b>${row.name}</b><div class="xs muted">${fmtDate(row.date, { weekday: true })}${row.source === 'ai' ? ' · AI estimate' : ''}</div></div>
      <div class="field"><span class="field-label">Meal</span><${MealPicker} id="nu-edit-meal" value=${mealType} onChange=${setMealType}
        profile=${s.profile} /></div>
      <div class="form-grid">
        <${Field} label=${known ? 'How much' : 'How many'} htmlFor="nu-e-qty" error=${err}>
          <input id="nu-e-qty" class="input" type="number" inputmode="decimal" min="0" step=${unit.label === 'g' ? 10 : 0.25} value=${qty}
            aria-invalid=${!!err} onInput=${(e) => { setQty(e.currentTarget.value); setErr(''); }} data-test="edit-qty" />
        <//>
        <${Field} label="Unit" htmlFor="nu-e-unit">
          ${known
            ? html`<select id="nu-e-unit" class="select" value=${unitIdx}
              onChange=${(e) => { const i = Number(e.currentTarget.value); const was = units[unitIdx]; setUnitIdx(i);
              if (units[i].label === 'g' && was.label !== 'g') setQty(String(Math.round((q || 1) * (was.g || 100))));
              else if (was.label === 'g' && units[i].label !== 'g') setQty('1'); }}>
                ${units.map((u, i) => html`<option value=${i}>${u.label === 'g' ? 'grams' : u.label}</option>`)}</select>`
            : html`<div class="input nu-static" id="nu-e-unit">${unit.label}</div>`}
        <//>
      </div>
      <${NutriLine} n=${n} />
    </div>
  <//>`;
}

// ------------------------------------------------------------------ snap a meal (AI estimate)
const SAMPLE = {
  title: 'Dal, rice, roti and salad',
  items: [
    { name: 'Dal tadka', grams: 180, kcal: 200, protein: 10.5, carbs: 25, fat: 6.5, fiber: 5.5, confidence: 0.8 },
    { name: 'Steamed rice', grams: 150, kcal: 195, protein: 4, carbs: 42, fat: 0.4, fiber: 0.6, confidence: 0.85 },
    { name: 'Roti (2)', grams: 80, kcal: 230, protein: 7, carbs: 40, fat: 5, fiber: 6, confidence: 0.7 },
    { name: 'Cucumber & onion salad', grams: 80, kcal: 20, protein: 0.8, carbs: 4, fat: 0.1, fiber: 1, confidence: 0.55 },
  ],
};
/** A photo → JPEG data URL, longest side ≤ max px (onload rather than decode(): some WebViews never settle decode()). */
async function downscale(file, max = 1024) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), 20000);
      img.onload = () => { clearTimeout(t); res(); };
      img.onerror = () => { clearTimeout(t); rej(new Error('decode')); };
      img.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}
const confLabel = (c) => (c >= 0.75 ? ['High', 'pos'] : c >= 0.5 ? ['Medium', 'warn'] : ['Low', 'neg']);
const toEditable = (it) => {
  const g = Number(it.grams) || 0;
  return {
    name: String(it.name || ''), grams: String(Math.round(g) || ''), kcal: String(Math.round(Number(it.kcal) || 0)), protein: String(r1(it.protein) ?? 0),
    carbs: String(r1(it.carbs) ?? 0), fat: String(r1(it.fat) ?? 0), fiber: r1(it.fiber) ?? 0, confidence: it.confidence ?? null,
    per: g > 0 ? { kcal: (Number(it.kcal) || 0) / g, protein: (Number(it.protein) || 0) / g, carbs: (Number(it.carbs) || 0) / g,
      fat: (Number(it.fat) || 0) / g, fiber: (Number(it.fiber) || 0) / g } : null,
  };
};

function FoodPhotoModal({ date, meal }) {
  const s = useH();
  const d = date || today();
  const [img, setImg] = useState(null);
  const [mealType, setMealType] = useState(meal || defaultMeal(s.profile));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [res, setRes] = useState(null);
  const [rowErr, setRowErr] = useState({});
  const aiOff = s.mode !== 'cloud' || (s.status && s.status.ai === false);
  const notice = !aiOff ? 'Your photo is sent to this site’s AI provider to estimate the food — nothing else is shared.'
    : s.mode !== 'cloud' ? 'Demo: you’ll see a sample result — nothing is sent anywhere.'
      : 'The AI isn’t switched on for this site, so you’ll see a sample result.';
  const sampleWhy = s.mode !== 'cloud' ? 'sign in to get a real estimate from your own photo' : 'switch on the AI for this site to read your own photo';

  async function pick(e) {
    const f = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = '';
    if (!f) return;
    if (!/^image\//.test(f.type || 'image/')) { setErr('Choose a photo (JPEG or PNG)'); return; }
    if (f.size > 25 * 1024 * 1024) { setErr('That photo is very large — choose one under 25 MB'); return; }
    setBusy('photo');
    setErr('');
    setRes(null);
    try { setImg(await downscale(f)); } catch { setErr('Couldn’t open that photo — try a JPEG or PNG'); }
    setBusy('');
  }
  async function estimate() {
    if (!img) { setErr('Add a photo of your meal first'); return; }
    setErr('');
    if (aiOff) {
      setRes({ title: SAMPLE.title, items: SAMPLE.items.map(toEditable), sample: true, note: '' });
      return;
    }
    setBusy('ai');
    try {
      const r = await healthApi({ action: 'photo', image: img, meal: mealType, note: note.trim() || undefined });
      const items = (r.items || []).map(toEditable);
      if (!items.length) throw new Error('Couldn’t make out the food — try a clearer photo from above');
      setRes({ title: r.title || '', items, note: r.note || '', sample: false });
    } catch (e2) {
      setErr((e2 && e2.message) || 'Couldn’t read that photo — please try again');
    }
    setBusy('');
  }
  function edit(i, k, v) {
    setRes((x) => {
      const items = x.items.map((it, j) => {
        if (j !== i) return it;
        const next = { ...it, [k]: v };
        if (k === 'grams' && it.per && num(v) > 0) {
          const g = num(v);
          next.kcal = String(Math.round(it.per.kcal * g));
          next.protein = String(r1(it.per.protein * g));
          next.carbs = String(r1(it.per.carbs * g));
          next.fat = String(r1(it.per.fat * g));
          next.fiber = r1(it.per.fiber * g);
        }
        return next;
      });
      return { ...x, items };
    });
    setRowErr((e) => { const n = { ...e }; delete n[i]; return n; });
  }
  const addRow = () => setRes((x) => ({ ...x, items: [...x.items, { name: '', grams: '', kcal: '', protein: '', carbs: '', fat: '', fiber: 0,
    confidence: null, per: null }] }));
  const delRow = (i) => setRes((x) => ({ ...x, items: x.items.filter((_, j) => j !== i) }));
  const totals = res ? res.items.reduce((a, it) => ({ kcal: a.kcal + (num(it.kcal) || 0), protein: a.protein + (num(it.protein) || 0) }),
    { kcal: 0, protein: 0 }) : null;

  async function save() {
    const e = {};
    res.items.forEach((it, i) => {
      if (!it.name.trim()) e[i] = 'Add a name';
      else if (!(num(it.grams) > 0 && num(it.grams) <= 2000)) e[i] = 'Enter grams (1–2,000)';
      else if (num(it.kcal) == null || num(it.kcal) < 0 || num(it.kcal) > 3000) e[i] = 'Enter calories (0–3,000)';
      else if (num(it.protein) == null || num(it.protein) < 0 || num(it.protein) > 300) e[i] = 'Enter protein in grams';
    });
    if (!res.items.length) { setErr('Add at least one item'); return; }
    setRowErr(e);
    if (Object.keys(e).length) return;
    const rows = res.items.map((it) => ({
      date: d, meal: mealType, name: it.name.trim().slice(0, 80), food_id: null, qty: 1, unit: `${Math.round(num(it.grams))} g`,
        grams: Math.round(num(it.grams)),
      kcal: Math.round(num(it.kcal)), protein: r1(num(it.protein)) ?? 0, carbs: r1(num(it.carbs)), fat: r1(num(it.fat)), fiber: r1(it.fiber), source: 'ai',
    }));
    setBusy('save');
    try {
      const saved = await addFood(rows);
      toast(`${rows.length} item${rows.length === 1 ? '' : 's'} logged — ${fmtNum(totals.kcal)} kcal (AI estimate)`,
        { tone: 'success', icon: 'auto_awesome', action: { label: 'Undo', onClick: () => saved.forEach((x) => removeFood(x.id).catch(() => {})) } });
      closeModal();
    } catch { setBusy(''); }
  }

  return html`<${Modal} title="Snap a meal" onClose=${closeModal}
    footer=${res
      ? html`<${Button} variant="ghost" class="left" icon="arrow_back" onClick=${() => setRes(null)}>Back<//><${Button} variant="ghost"
        onClick=${closeModal}>Cancel<//>
          <${Button} icon="check" loading=${busy === 'save'} onClick=${save} data-test="photo-save">Save to log<//>`
      : html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="auto_awesome" loading=${busy === 'ai'} disabled=${!img}
        onClick=${estimate} data-test="photo-estimate">Estimate<//>`}>
    <div class="nu-photo" data-test="food-photo">
      ${!res && html`
        <label class=${cx('drop nu-photo-drop', img && 'has')} for="nu-photo-file">
          ${img ? html`<img src=${img} alt="Your meal" class="nu-photo-img" />` : html`<${Icon} name="add_a_photo" /><b>Take or choose a photo</b>
            <span class="small muted">From above, the whole plate in view</span>`}
          ${busy === 'photo' && html`<span class="spinner"></span>`}
          <input id="nu-photo-file" type="file" accept="image/*" capture="environment" class="sr-only" onChange=${pick} data-test="photo-file" />
        </label>
        ${img && html`<button type="button" class="link-btn small mt-4"
          onClick=${() => document.getElementById('nu-photo-file').click()}>Use another photo</button>`}
        ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
        <div class="field mt-12"><span class="field-label">Meal</span><${MealPicker} id="nu-photo-meal" value=${mealType} onChange=${setMealType}
          profile=${s.profile} /></div>
        <${Field} class="mt-12" label="Anything the photo can’t show? (optional)" htmlFor="nu-photo-note"
          hint="e.g. 2 rotis with ghee, less oil, half the rice">
          <input id="nu-photo-note" class="input" maxlength="300" value=${note} onInput=${(e) => setNote(e.currentTarget.value)} />
        <//>
        <p class="xs muted mt-12 nu-notice"><${Icon} name="info" size=${14} />${notice}</p>`}
      ${res && html`<div data-test="photo-result">
        ${res.sample && html`<div class="callout warn" data-test="photo-sample"><${Icon} name="science" />
          <span><b>Sample result</b> — ${sampleWhy}. You can still edit and save it to try the flow.</span></div>`}
        <div class="row between wrap gap-8 mt-12">
          <b>${res.title || 'Your meal'}</b><span class="badge info"><${Icon} name="auto_awesome" />AI estimate</span>
        </div>
        <p class="xs muted mt-4">Check the portions — change the grams and the rest follows.</p>
        <div class="nu-ai-items mt-12">${res.items.map((it, i) => {
          const [cl, tone] = it.confidence != null ? confLabel(it.confidence) : [null, null];
          return html`<div class=${cx('nu-ai-item', rowErr[i] && 'err')} data-test="ai-item">
            <div class="row gap-8">
              <input class="input grow" aria-label="Food name" placeholder="Food name" value=${it.name} aria-invalid=${!!rowErr[i] && !it.name.trim()}
                onInput=${(e) => edit(i, 'name', e.currentTarget.value)} />
              ${cl && html`<span class=${`badge ${tone}`} title="How sure the AI is">${cl}</span>`}
              <${IconButton} icon="close" label="Remove item" size="sm" onClick=${() => delRow(i)} />
            </div>
            <div class="nu-ai-nums">
              ${[['grams', 'g'], ['kcal', 'kcal'], ['protein', 'protein g'], ['carbs', 'carbs g'],
                ['fat', 'fat g']].map(([k, l]) => html`<label class="nu-ai-num"><span class="xs muted">${l}</span>
                <input class="input" type="number" inputmode="decimal" min="0" value=${it[k]} aria-label=${`${l} for ${it.name || 'item'}`}
                  onInput=${(e) => edit(i, k, e.currentTarget.value)} data-test=${`ai-${k}`} /></label>`)}
            </div>
            ${rowErr[i] && html`<span class="field-error" role="alert">${rowErr[i]}</span>`}
          </div>`;
        })}</div>
        <button type="button" class="link-btn small mt-8" onClick=${addRow}>+ Add an item</button>
        ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
        <div class="nu-ai-total mt-12"><span>Total</span><b class="num">${fmtNum(totals.kcal)} kcal · ${fmtNum(totals.protein, 1)} g protein</b></div>
        ${res.note && html`<p class="xs muted mt-8">${res.note}</p>`}
      </div>`}
    </div>
  <//>`;
}

export const MODALS = { 'food-add': FoodAddModal, 'food-photo': FoodPhotoModal, 'food-edit': FoodEditModal };
