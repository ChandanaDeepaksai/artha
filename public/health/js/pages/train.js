// Workouts: log what you trained (type it the way you'd text a friend, or pick exercises and sets), today's suggested
// session, progression advice, a training analysis, weekly sets per muscle, personal records, a consistency calendar and
// your history. Walks and runs from the phone (Health Connect) are shown as activities — never counted as gym sets.
import { html, useState, useMemo, cx, useMediaQuery } from '../../../js/lib/ui.js';
import { startOfWeek, eachDay } from '../../../js/lib/dates.js';
import {
  Card, CardLink, Icon, Button, IconButton, Badge, Empty, Modal, Field, Segmented, AreaChart, fmtDate, fmtNum,
} from '../kit.js';
import {
  useH, getH, today, addDays, isTrainingDay, startedOn, saveWorkout, removeWorkout, toast, confirmH, openModal, closeModal, healthApi,
} from '../store.js';
import {
  parseWorkoutText, workoutVolume, weeklyMuscleSets, personalRecords, prEvents, progressionAdvice, suggestWorkout, analyzeTraining, e1rm,
} from '../core/workouts.js';
import { MUSCLES, MUSCLE_LABELS, MUSCLE_REGION, exerciseById, findExercise, searchExercises, inferMuscleGroup, normName } from '../core/exercises.js';

// ------------------------------------------------------------------ helpers
const isPhone = (w) => !!w && (w.source === 'health_connect' || String(w.ext_id || '').startsWith('hc:'));
const mine = (list) => (list || []).filter((w) => w && !isPhone(w));
const phoneActs = (list) => (list || []).filter(isPhone);
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const kgText = (kg) => `${fmtNum(kg, 2)} kg`;
const plural = (n, one, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`;
const working = (sets) => (sets || []).filter((t) => t && !t.warmup);
const newestFirst = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : String(b.created_at || '').localeCompare(String(a.created_at || '')));
const EQUIP = { barbell: 'Barbell', dumbbell: 'Dumbbells', machine: 'Machine', cable: 'Cable', bodyweight: 'Bodyweight', band: 'Band', kettlebell: 'Kettlebell', smith: 'Smith machine' };
const POPULAR = ['bench_press', 'squat', 'deadlift', 'ohp', 'pull_up', 'barbell_row', 'lat_pulldown', 'leg_press', 'incline_db_press', 'biceps_curl', 'triceps_pushdown', 'plank'];

function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { console.warn('[train]', e); return fallback; }
}
/** 'cardio' (minutes / km), 'time' (holds in seconds) or 'reps'. */
function kindOf(e, x = exerciseById(e && e.exerciseId)) {
  if (x) return x.pattern === 'cardio' ? 'cardio' : x.unit === 'time' ? 'time' : 'reps';
  const sets = (e && e.sets) || [];
  return sets.length && sets.every((t) => num(t.seconds) && !num(t.reps)) ? 'time' : 'reps';
}
/** Sets in gym shorthand: "4 × 8 @ 60 kg", "8, 8, 7, 6 @ 60 kg · 1 × 3 @ 65 kg", "3 × 60 s", "25 min · 3.2 km". */
export function setsText(sets, kind = 'reps') {
  const all = sets || [];
  const work = working(all);
  const warm = all.length - work.length;
  const warmTxt = warm ? ` (+${warm} warm-up)` : '';
  if (!work.length) return warm ? `${plural(warm, 'warm-up set')}` : 'No sets yet';
  if (kind === 'cardio') {
    const min = work.reduce((a, t) => a + (num(t.seconds) || 0), 0) / 60;
    const km = work.reduce((a, t) => a + (num(t.km) || 0), 0);
    return [min ? `${fmtNum(min)} min` : '', km ? `${fmtNum(km, 2)} km` : ''].filter(Boolean).join(' · ') || plural(work.length, 'round');
  }
  const key = kind === 'time' ? 'seconds' : 'reps';
  const unit = kind === 'time' ? ' s' : '';
  const groups = [];
  for (const t of work) {
    const kg = num(t.kg) || 0;
    const g = groups[groups.length - 1];
    if (g && g.kg === kg) g.vals.push(num(t[key])); else groups.push({ kg, vals: [num(t[key])] });
  }
  return groups.map((g) => {
    const at = g.kg ? ` @ ${kgText(g.kg)}` : '';
    if (g.vals.every((v) => v == null)) return `${plural(g.vals.length, 'set')}${at}`;
    const vals = g.vals.map((v) => (v == null ? '?' : fmtNum(v)));
    const same = vals.every((v) => v === vals[0]);
    return `${same ? `${vals.length} × ${vals[0]}` : vals.join(', ')}${unit}${at}`;
  }).join(' · ') + warmTxt;
}
const exText = (e) => setsText(e.sets, kindOf(e));

/** A title from the muscles worked: "Push — chest, front delts, triceps", "Legs — quads, glutes, hamstrings". */
export function autoTitle(exercises) {
  const score = {};
  let cardio = null;
  for (const e of exercises || []) {
    const x = exerciseById(e.exerciseId);
    if (!x) continue;
    if (x.pattern === 'cardio') { cardio = cardio || x; continue; }
    const n = Math.max(1, working(e.sets).length);
    for (const m of x.primary) score[m] = (score[m] || 0) + n;
  }
  const top = Object.entries(score).sort((a, b) => b[1] - a[1]).map(([m]) => m);
  if (!top.length) return cardio ? cardio.name : ((exercises || [])[0] || {}).name || 'Workout';
  const regions = new Set(top.slice(0, 4).map((m) => MUSCLE_REGION[m]).filter((r) => r && r !== 'core'));
  const label = regions.has('legs') && (regions.has('push') || regions.has('pull')) ? 'Full body'
    : regions.has('push') && regions.has('pull') ? 'Upper body'
      : regions.has('push') ? 'Push' : regions.has('pull') ? 'Pull' : regions.has('legs') ? 'Legs' : 'Core';
  return `${label} — ${top.slice(0, 3).map((m) => MUSCLE_LABELS[m].toLowerCase()).join(', ')}`;
}

/** "bench 4x8 60kg, squats 5x5 100" → one exercise per line (commas inside one exercise, like "60x8, 62.5x6", stay). */
export function splitLines(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    let cur = '';
    for (const seg of raw.split(/[;,]/)) {
      const t = seg.trim();
      if (!t) continue;
      const lead = (t.match(/^[a-z][a-z\s'-]*/i) || [''])[0].trim();
      if (cur && lead.length >= 2 && findExercise(lead)) { out.push(cur); cur = t; } else cur = cur ? `${cur}, ${t}` : t;
    }
    if (cur) out.push(cur);
  }
  return out.join('\n');
}
function readText(text) {
  const t = splitLines(text);
  if (!t.trim()) return { exercises: [], unparsed: [] };
  return safe(() => parseWorkoutText(t), { exercises: [], unparsed: t.split('\n') });
}

const volumeOf = (list) => list.reduce((acc, w) => {
  const v = safe(() => workoutVolume(w), { sets: 0, tonnage: 0, cardioMin: 0 });
  return { sets: acc.sets + v.sets, tonnage: acc.tonnage + v.tonnage, cardioMin: acc.cardioMin + (v.cardioMin || 0) };
}, { sets: 0, tonnage: 0, cardioMin: 0 });

function prText(p) {
  if (p.kind === 'e1rm') return `${p.name}: ${kgText(p.kg)} × ${p.reps} — strongest yet`;
  if (p.kind === 'weight') return `${p.name}: ${kgText(p.value)} — heaviest ever`;
  if (p.kind === 'reps') return `${p.name}: ${fmtNum(p.value)} reps — most ever`;
  return `${p.name}: ${fmtNum(p.value)} s — longest hold`;
}
function nextText(n) {
  if (!n) return '';
  if (n.kg) return `${kgText(n.kg)} × ${n.reps}`;
  if (n.seconds) return `${fmtNum(n.seconds)} s`;
  return n.reps ? `${n.reps} reps` : '';
}
const ACT_ICON = [[/run|jog/i, 'directions_run'], [/walk|hike|step/i, 'directions_walk'], [/cycl|bike|ride/i, 'directions_bike'], [/swim/i, 'pool'],
  [/yoga|stretch|pilates/i, 'self_improvement'], [/strength|weight|gym/i, 'fitness_center']];
const actIcon = (t) => (ACT_ICON.find(([re]) => re.test(String(t || ''))) || [null, 'sports_gymnastics'])[1];

/** The most recent session of an exercise: { date, sets } (by id, or by name for your own exercises). */
function lastSessionOf(workouts, e, { excludeId, onOrBefore } = {}) {
  const nm = String(e.name || '').trim().toLowerCase();
  const list = mine(workouts).filter((w) => w.id !== excludeId && (!onOrBefore || w.date <= onOrBefore)).sort(newestFirst);
  for (const w of list) {
    const hit = (w.exercises || []).find((x) => (e.exerciseId ? x.exerciseId === e.exerciseId : String(x.name || '').trim().toLowerCase() === nm) && (x.sets || []).length);
    if (hit) return { date: w.date, sets: hit.sets };
  }
  return null;
}
/** Exercises you've done most in the last 8 weeks (for the picker). */
function usualExercises(workouts, d) {
  const from = addDays(d, -56);
  const count = new Map();
  for (const w of mine(workouts)) {
    if (w.date < from) continue;
    for (const e of w.exercises || []) if (e.exerciseId) count.set(e.exerciseId, (count.get(e.exerciseId) || 0) + 1);
  }
  const ids = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return (ids.length ? ids : POPULAR).map(exerciseById).filter(Boolean).slice(0, 12);
}
/** Sessions of one exercise with the best estimated max, heaviest set, most reps and longest hold per day. */
function exerciseSessions(workouts, id, name) {
  const nm = String(name || '').trim().toLowerCase();
  const out = [];
  for (const w of mine(workouts).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
    const sets = (w.exercises || []).filter((e) => (id ? e.exerciseId === id : String(e.name || '').trim().toLowerCase() === nm)).flatMap((e) => working(e.sets));
    if (!sets.length) continue;
    const last = out[out.length - 1];
    if (last && last.date === w.date) last.sets.push(...sets); else out.push({ date: w.date, sets: [...sets], workoutId: w.id });
  }
  for (const ss of out) {
    ss.e1rm = Math.max(0, ...ss.sets.map((t) => e1rm(t.kg, t.reps) || 0)) || null;
    ss.top = Math.max(0, ...ss.sets.map((t) => num(t.kg) || 0)) || null;
    ss.maxReps = Math.max(0, ...ss.sets.map((t) => num(t.reps) || 0)) || null;
    ss.maxSec = Math.max(0, ...ss.sets.map((t) => num(t.seconds) || 0)) || null;
  }
  return out;
}

// ------------------------------------------------------------------ the set editor (form state uses strings)
let kseq = 0;
const k = () => `k${++kseq}`;
const blankSet = () => ({ key: k(), reps: '', kg: '', seconds: '', min: '', km: '' });
const str = (v) => (v == null || v === 0 ? '' : String(v));
function toFormSet(t, kind) {
  const sec = num(t.seconds);
  return {
    key: k(), reps: kind === 'reps' ? str(t.reps) : '', kg: str(num(t.kg)), seconds: kind === 'time' ? str(sec) : '',
    min: kind === 'cardio' && sec ? String(Math.round(sec / 6) / 10) : '', km: str(num(t.km)), warmup: !!t.warmup, rpe: t.rpe ?? null,
  };
}
function toForm(exercises) {
  return (exercises || []).map((e) => {
    const kind = kindOf(e);
    const sets = (e.sets && e.sets.length ? e.sets : [{}]).map((t) => toFormSet(t, kind));
    const name = e.name || (exerciseById(e.exerciseId) || {}).name || 'Exercise';
    const muscle = e.exerciseId ? null : (e.muscle || inferMuscleGroup(name) || 'none');
    return { key: k(), exerciseId: e.exerciseId || null, name, kind, sets, muscle, notes: e.notes || '' };
  });
}
/** Suggested session → exercises with sets pre-filled: the advice's next target where there is one (e.g. "add a rep" →
 * last reps + 1, "add weight" → the new weight × the bottom of the range), else the bottom of the rep range. */
function fromSuggestion(sg, advice = []) {
  return (sg.exercises || []).map((e) => {
    const x = exerciseById(e.exerciseId);
    const lo = parseInt(String(e.reps || ''), 10) || null;
    const n = Math.min(10, Math.max(1, Number(e.sets) || 3));
    const kind = kindOf(e, x);
    const next = ((advice || []).find((a) => a.exerciseId && a.exerciseId === e.exerciseId) || {}).next || {};
    const set = kind === 'cardio' ? { seconds: lo ? lo * 60 : null } : kind === 'time' ? { seconds: next.seconds || lo }
      : { reps: next.reps || lo, kg: e.kg ?? next.kg ?? null };
    return { exerciseId: e.exerciseId || null, name: e.name, sets: Array.from({ length: kind === 'cardio' ? 1 : n }, () => ({ ...set })) };
  });
}
function prefillExercises(prefill, advice) {
  if (!prefill) return [];
  if (Array.isArray(prefill)) return prefill;
  const list = prefill.exercises || [];
  return list.length && !Array.isArray(list[0].sets) ? fromSuggestion(prefill, advice) : list;
}
const blank = (v) => String(v ?? '').trim() === '';
/** Validate the editor → { errs: { [setKey|exerciseKey|'all']: message }, exercises } (fully blank set rows are ignored). */
function checkForm(items) {
  const errs = {};
  const out = [];
  if (!items.length) errs.all = 'Add at least one exercise — search above or pick one of your usual ones';
  for (const e of items) {
    const sets = [];
    for (const t of e.sets) {
      const fields = [t.reps, t.kg, t.seconds, t.min, t.km];
      if (fields.every(blank)) continue;
      const reps = num(t.reps);
      const kg = num(t.kg);
      const km = num(t.km);
      const sec = e.kind === 'time' ? num(t.seconds) : e.kind === 'cardio' && num(t.min) != null ? Math.round(num(t.min) * 60) : null;
      let msg = '';
      if (fields.some((v) => !blank(v) && num(v) == null)) msg = 'use numbers only';
      else if (e.kind === 'reps' && !(reps >= 1)) msg = 'enter the reps';
      else if (e.kind === 'reps' && (reps > 100 || !Number.isInteger(reps))) msg = 'reps should be a whole number up to 100';
      else if (e.kind === 'time' && !(sec >= 1)) msg = 'enter the seconds';
      else if (e.kind === 'time' && sec > 3600) msg = 'enter up to 3,600 seconds';
      else if (e.kind === 'cardio' && !(sec >= 60) && !(km > 0)) msg = 'enter the minutes or the distance';
      else if (e.kind === 'cardio' && (sec > 6 * 3600 || km > 200)) msg = 'that looks too long — check the minutes and km';
      else if (kg != null && (kg < 0 || kg > 500)) msg = 'enter a weight between 0 and 500 kg';
      if (msg) { errs[t.key] = msg; continue; }
      const set = { reps: e.kind === 'reps' ? reps : null, kg: kg || null, seconds: sec || null };
      if (km) set.km = km;
      if (t.warmup) set.warmup = true;
      if (t.rpe != null) set.rpe = t.rpe;
      sets.push(set);
    }
    if (!sets.length && !e.sets.some((t) => errs[t.key])) errs[e.key] = `Add at least one set for ${e.name}`;
    out.push({ exerciseId: e.exerciseId || null, name: e.name, sets, ...(!e.exerciseId && e.muscle ? { muscle: e.muscle } : {}), ...(e.notes ? { notes: e.notes } : {}) });
  }
  return { errs, exercises: out };
}

function SetRow({ item, t, i, err, onSet, onDup, onDel }) {
  const lab = (what) => `${item.name} set ${i + 1} ${what}`;
  const inp = (field, unit, mode, ph) => html`<label class="wk-in">
    <input class="input" inputmode=${mode} placeholder=${ph} aria-label=${lab(unit)} aria-invalid=${!!err} value=${t[field]}
      onInput=${(e) => onSet(i, { [field]: e.currentTarget.value })} />
    <span>${unit}</span>
  </label>`;
  return html`<div class=${cx('wk-set', t.warmup && 'warm')}>
    <span class="wk-set-n" title=${t.warmup ? 'Warm-up set' : `Set ${i + 1}`}>${t.warmup ? 'W' : i + 1}</span>
    ${item.kind === 'reps' && html`${inp('reps', 'reps', 'numeric', '8')}${inp('kg', 'kg', 'decimal', 'kg')}`}
    ${item.kind === 'time' && html`${inp('seconds', 'sec', 'numeric', '60')}${inp('kg', 'kg', 'decimal', 'kg')}`}
    ${item.kind === 'cardio' && html`${inp('min', 'min', 'decimal', '20')}${inp('km', 'km', 'decimal', 'km')}`}
    <span class="wk-set-act">
      <${IconButton} icon="content_copy" size="sm" label=${`Duplicate set ${i + 1}`} onClick=${() => onDup(i)} />
      <${IconButton} icon="close" size="sm" label=${`Remove set ${i + 1}`} onClick=${() => onDel(i)} />
    </span>
  </div>
  ${err && html`<span class="field-error wk-set-err" role="alert">Set ${i + 1}: ${err}</span>`}`;
}

function ExerciseBlock({ item, index, count, errs, last, onChange, onRemove, onMove }) {
  const x = exerciseById(item.exerciseId);
  // Functional updates, so two quick edits in a row never overwrite each other.
  const sets = (fn) => onChange((it) => ({ ...it, sets: fn(it.sets) }));
  const setT = (i, patch) => sets((list) => list.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const addSet = () => sets((list) => [...list, list.length ? { ...list[list.length - 1], key: k(), warmup: false } : blankSet()]);
  const dup = (i) => sets((list) => [...list.slice(0, i + 1), { ...list[i], key: k() }, ...list.slice(i + 1)]);
  const del = (i) => sets((list) => (list.length > 1 ? list.filter((_, j) => j !== i) : [blankSet()]));
  const sameAsLast = () => sets(() => last.sets.map((t) => toFormSet(t, item.kind)));
  return html`<div class="wk-ex" data-test="wk-ex">
    <div class="wk-ex-head">
      <div class="grow">
        <b>${item.name}</b>
        ${x
          ? html`<div class="xs muted">${x.primary.map((m) => MUSCLE_LABELS[m]).join(', ')} · ${EQUIP[x.equipment] || x.equipment}</div>`
          : html`<div class="row gap-6 wrap mt-4 xs muted">
              <span>Custom exercise · count toward:</span>
              <select class="select select-sm" style="width:auto;height:26px;font-size:12px;padding:0 24px 0 8px" aria-label=${`Target muscle for ${item.name}`}
                value=${item.muscle || 'none'} onChange=${(e) => onChange((it) => ({ ...it, muscle: e.currentTarget.value }))}>
                <option value="none">Don’t count per muscle</option>
                ${MUSCLES.map((m) => html`<option value=${m}>${MUSCLE_LABELS[m]}</option>`)}
              </select>
            </div>`}
      </div>
      ${count > 1 && html`<${IconButton} icon="expand_less" size="sm" label=${`Move ${item.name} up`} disabled=${index === 0} onClick=${() => onMove(-1)} />
        <${IconButton} icon="expand_more" size="sm" label=${`Move ${item.name} down`} disabled=${index === count - 1} onClick=${() => onMove(1)} />`}
      <${IconButton} icon="delete" size="sm" label=${`Remove ${item.name}`} onClick=${onRemove} />
    </div>
    <div class="wk-sets">
      ${item.sets.map((t, i) => html`<${SetRow} key=${t.key} item=${item} t=${t} i=${i} err=${errs[t.key]} onSet=${setT} onDup=${dup} onDel=${del} />`)}
    </div>
    ${errs[item.key] && html`<span class="field-error" role="alert">${errs[item.key]}</span>`}
    <div class="row wrap gap-6 mt-8">
      <${Button} size="sm" variant="soft" icon="add" onClick=${addSet}>Add set<//>
      ${last && html`<${Button} size="sm" variant="ghost" icon="history" onClick=${sameAsLast} title=${`${fmtDate(last.date)}: ${setsText(last.sets, item.kind)}`}>Same as last time<//>`}
      ${last && html`<span class="xs muted wk-last">Last time (${fmtDate(last.date)}): ${setsText(last.sets, item.kind)}</span>`}
    </div>
  </div>`;
}

function ExercisePicker({ usual, onPick }) {
  const [q, setQ] = useState('');
  const query = q.trim();
  const results = useMemo(() => (query ? safe(() => searchExercises(query, { limit: 8 }), []).map((r) => r.exercise) : usual), [query, usual]);
  const pick = (x) => { onPick(x); setQ(''); };
  const custom = () => { onPick({ custom: query.replace(/^\w/, (c) => c.toUpperCase()) }); setQ(''); };
  return html`<div class="wk-picker">
    <div class="input-group">
      <${Icon} name="search" />
      <input class="input" placeholder="Add an exercise — bench, squat, lat pulldown…" value=${q} aria-label="Search exercises" data-test="wk-search"
        onInput=${(e) => setQ(e.currentTarget.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); if (results[0]) pick(results[0]); else if (query) custom(); } }} />
    </div>
    <div class="label mt-12">${query ? 'Matches' : 'Your usual exercises'}</div>
    <div class="wk-pick-list">
      ${results.map((x) => html`<button type="button" class="wk-pick" onClick=${() => pick(x)} data-test="wk-pick">
        <b>${x.name}</b><span>${x.primary.map((m) => MUSCLE_LABELS[m]).join(', ')}</span>
      </button>`)}
      ${query && html`<button type="button" class="wk-pick custom" onClick=${custom}><b>+ Add “${query}”</b><span>as your own exercise</span></button>`}
    </div>
  </div>`;
}

function ParsedPreview({ parsed, compact }) {
  const list = parsed.exercises || [];
  const bad = parsed.unparsed || [];
  if (!list.length && !bad.length) return null;
  return html`<div class=${cx('wk-preview', compact && 'compact')} data-test="wk-preview">
    ${list.map((e) => html`<div class=${cx('wk-prev-row', !(e.sets || []).length && 'warn')}>
      <${Icon} name=${e.exerciseId ? 'check_circle' : 'info'} />
      <div class="grow">
        <b>${e.name}</b> <span class="muted num">${(e.sets || []).length ? exText(e) : 'no sets — add them like “3x10”'}</span>
        ${!e.exerciseId && (() => {
          const gm = e.muscle && e.muscle !== 'none' ? e.muscle : inferMuscleGroup(e.name);
          return html`<div class="xs muted">${gm && MUSCLE_LABELS[gm] ? `Custom exercise — auto-counted toward ${MUSCLE_LABELS[gm]} (editable in list view).` : 'Custom exercise — pick a target muscle in list view to count it in weekly volume.'}</div>`;
        })()}
      </div>
    </div>`)}
    ${bad.map((l) => html`<div class="wk-prev-row bad">
      <${Icon} name="error" />
      <div class="grow"><span class="wk-line">${l}</span>
        <span class="field-error" role="alert">Couldn’t read this line — write it like “bench 4x8 60kg” or “plank 3x60s”.</span></div>
    </div>`)}
  </div>`;
}

// ------------------------------------------------------------------ 'workout-log' modal
function WorkoutLogModal({ date, workout, prefill, text: startText }) {
  const s = useH();
  const editing = !!(workout && workout.id);
  const [tab, setTab] = useState(workout || prefill ? 'pick' : 'type');
  const [text, setText] = useState(startText || '');
  const [ai, setAi] = useState(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const [aiErr, setAiErr] = useState('');
  const [items, setItems] = useState(() => toForm(workout ? workout.exercises
    : prefillExercises(prefill, prefill && !Array.isArray(prefill) ? safe(() => progressionAdvice(s.workouts, { today: today() }), []) : [])));
  const [day, setDay] = useState((workout && workout.date) || date || today());
  const [title, setTitle] = useState(editing ? workout.title || '' : '');
  const [dur, setDur] = useState(workout && workout.duration_min ? String(workout.duration_min) : '');
  const [notes, setNotes] = useState((workout && workout.notes) || '');
  const [errs, setErrs] = useState({});
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => readText(text), [text]);
  const shown = ai || parsed;
  const usual = useMemo(() => usualExercises(s.workouts, today()), [s.dataVersion]);
  const ready = tab === 'type' ? (shown.exercises || []).filter((e) => (e.sets || []).length) : checkForm(items).exercises.filter((e) => e.sets.length);
  const clear = (key) => setErrs((x) => (x[key] ? { ...x, [key]: '' } : x));

  function addExercise(x) {
    const e = x.custom ? { exerciseId: null, name: x.custom } : { exerciseId: x.id, name: x.name };
    const last = lastSessionOf(s.workouts, e, { excludeId: workout && workout.id, onOrBefore: day });
    const kind = kindOf(e, x.custom ? null : x);
    const sets = last ? last.sets.map((t) => toFormSet(t, kind)) : Array.from({ length: kind === 'cardio' ? 1 : 3 }, blankSet);
    const muscle = e.exerciseId ? null : (inferMuscleGroup(e.name) || 'none');
    setItems((list) => [...list, { key: k(), exerciseId: e.exerciseId, name: e.name, kind, sets, muscle, notes: '' }]);
    clear('all');
  }
  const update = (key, next) => setItems((list) => list.map((e) => (e.key === key ? (typeof next === 'function' ? next(e) : next) : e)));
  const remove = (key) => setItems((list) => list.filter((e) => e.key !== key));
  const move = (i, dir) => setItems((list) => {
    const j = i + dir;
    if (j < 0 || j >= list.length) return list;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  });
  function toList() {
    const list = (shown.exercises || []).filter((e) => (e.sets || []).length || e.exerciseId);
    if (!list.length) { setErrs((x) => ({ ...x, text: 'Nothing to move yet — type an exercise like “bench 4x8 60kg” first' })); return; }
    setItems(toForm(list));
    setTab('pick');
  }
  async function aiRead() {
    setAiNote('');
    setAiErr('');
    clear('text');
    if (!text.trim()) { setErrs((x) => ({ ...x, text: 'Type what you did first' })); return; }
    if (s.mode !== 'cloud') { setAiNote('AI reading works when you’re signed in. In the demo, write one exercise per line — like “bench 4x8 60kg” or “plank 3x60s”.'); return; }
    if (s.status && s.status.ai === false) { setAiNote('AI isn’t switched on for this site yet — write one exercise per line, like “bench 4x8 60kg”.'); return; }
    setAiBusy(true);
    try {
      const r = await healthApi({ action: 'parse-workout', text });
      const list = (r.exercises || []).filter((e) => e && e.name).map((e) => {
        const x = findExercise(e.name);
        return { exerciseId: x ? x.id : null, name: x ? x.name : String(e.name), sets: (e.sets || []).map((t) => ({ reps: num(t.reps), kg: num(t.kg), seconds: num(t.seconds) })) };
      });
      if (!list.length) setAiErr('The AI couldn’t find any exercises in that — try one exercise per line.');
      else setAi({ exercises: list, unparsed: [] });
    } catch (e) {
      setAiErr((e && e.message) || 'Couldn’t reach the AI — please try again');
    }
    setAiBusy(false);
  }
  async function save() {
    const next = {};
    if (!day) next.day = 'Pick a date';
    else if (day > today()) next.day = 'Pick today or an earlier date';
    const dn = num(dur);
    if (!blank(dur) && !(dn >= 1 && dn <= 600)) next.dur = 'Enter minutes between 1 and 600';
    let exercises = [];
    if (tab === 'type') {
      exercises = (shown.exercises || []).filter((e) => (e.sets || []).length);
      if (!text.trim()) next.text = 'Type what you did — for example “bench 4x8 60kg”';
      else if (!exercises.length) next.text = 'We couldn’t find any exercise with sets — try “bench 4x8 60kg” on its own line, or tap “Let AI read it”.';
    } else {
      const r = checkForm(items);
      Object.assign(next, r.errs);
      exercises = r.exercises;
    }
    setErrs(next);
    if (Object.values(next).some(Boolean)) return;
    setBusy(true);
    try {
      const row = {
        ...(editing ? { id: workout.id } : {}), date: day, title: title.trim() || autoTitle(exercises), duration_min: dn || null,
        notes: notes.trim() || null, exercises, source: (workout && workout.source) || 'manual',
      };
      await saveWorkout(row);
      const prs = safe(() => prEvents(getH().workouts, { from: day, to: day }), []);
      toast(prs.length ? `Saved — ${plural(prs.length, 'new personal best')}! ${prs[0].name}` : editing ? 'Workout updated' : 'Workout saved',
        { tone: 'success', icon: prs.length ? 'emoji_events' : 'fitness_center' });
      closeModal();
    } catch {
      setBusy(false); // the store already showed what went wrong
    }
  }
  async function del() {
    const ok = await confirmH({
      title: 'Delete this workout?', confirmLabel: 'Delete', tone: 'danger',
      body: `“${workout.title || 'Workout'}” on ${fmtDate(workout.date, { weekday: true })} will be removed for good.`,
    });
    if (!ok) return;
    try { await removeWorkout(workout.id); toast('Workout deleted', { icon: 'delete' }); closeModal(); } catch { /* toast shown by the store */ }
  }

  const n = ready.length;
  const footer = html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${del} data-test="wk-delete">Delete<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//>
    <${Button} icon="check" loading=${busy} onClick=${save} data-test="wk-save">${n ? `Save ${plural(n, 'exercise')}` : 'Save workout'}<//>`;
  return html`<${Modal} title=${editing ? 'Edit workout' : 'Log a workout'} onClose=${closeModal} footer=${footer}>
    <${Segmented} block label="How to log" value=${tab} onChange=${setTab}
      options=${[{ value: 'type', label: 'Type it', icon: 'edit_note' }, { value: 'pick', label: 'Pick exercises', icon: 'fitness_center' }]} />
    ${tab === 'type' ? html`<div class="mt-16" data-test="wk-type">
      <${Field} label="What did you do?" htmlFor="wk-text" error=${errs.text} hint="One exercise per line or separated by commas — sets × reps and the weight, any order.">
        <textarea id="wk-text" class="textarea wk-text" rows="5" aria-invalid=${!!errs.text} value=${text} data-test="wk-text"
          placeholder=${'bench 4x8 60kg\nsquat 100x5, 100x5, 105x3\npullups 3x10\nplank 3x60s'}
          onInput=${(e) => { setText(e.currentTarget.value); setAi(null); clear('text'); setAiNote(''); setAiErr(''); }}></textarea>
      <//>
      ${ai && html`<div class="callout info mt-12"><${Icon} name="auto_awesome" /><span>Read by AI — check the numbers before you save.</span></div>`}
      <${ParsedPreview} parsed=${shown} />
      ${aiNote && html`<div class="callout mt-12" data-test="wk-ai-note"><${Icon} name="info" /><span>${aiNote}</span></div>`}
      ${aiErr && html`<span class="field-error mt-8" role="alert">${aiErr}</span>`}
      <div class="row wrap gap-8 mt-12">
        <${Button} size="sm" variant="secondary" icon="auto_awesome" loading=${aiBusy} onClick=${aiRead} data-test="wk-ai">Let AI read it<//>
        <${Button} size="sm" variant="ghost" icon="tune" onClick=${toList}>Edit as a list<//>
      </div>
    </div>` : html`<div class="mt-16" data-test="wk-pick-tab">
      ${items.map((it, i) => html`<${ExerciseBlock} key=${it.key} item=${it} index=${i} count=${items.length} errs=${errs}
        last=${lastSessionOf(s.workouts, it, { excludeId: workout && workout.id, onOrBefore: day })}
        onChange=${(next) => update(it.key, next)} onRemove=${() => remove(it.key)} onMove=${(dir) => move(i, dir)} />`)}
      <${ExercisePicker} usual=${usual} onPick=${addExercise} />
      ${errs.all && html`<span class="field-error mt-8" role="alert">${errs.all}</span>`}
    </div>`}
    <div class="form-grid mt-20 wk-details">
      <${Field} label="Date" htmlFor="wk-date" error=${errs.day}>
        <input id="wk-date" class="input" type="date" max=${today()} value=${day} aria-invalid=${!!errs.day} onInput=${(e) => { setDay(e.currentTarget.value); clear('day'); }} />
      <//>
      <${Field} label="Duration (minutes)" htmlFor="wk-dur" error=${errs.dur} hint="Optional">
        <input id="wk-dur" class="input" inputmode="numeric" placeholder="60" value=${dur} aria-invalid=${!!errs.dur} onInput=${(e) => { setDur(e.currentTarget.value); clear('dur'); }} />
      <//>
      <${Field} label="Title" htmlFor="wk-title" class="full" hint="Leave empty and we’ll name it from the muscles you trained">
        <input id="wk-title" class="input" placeholder=${autoTitle(ready)} value=${title} maxLength="80" onInput=${(e) => setTitle(e.currentTarget.value)} />
      <//>
      <${Field} label="Notes" htmlFor="wk-notes" class="full">
        <textarea id="wk-notes" class="textarea" rows="2" placeholder="How did it feel? Anything to remember next time?" value=${notes} onInput=${(e) => setNotes(e.currentTarget.value)}></textarea>
      <//>
    </div>
  <//>`;
}

// ------------------------------------------------------------------ workout & exercise detail modals
function WorkoutModal({ id }) {
  const s = useH();
  const w = s.workouts.find((x) => x.id === id);
  if (!w) return html`<${Modal} title="Workout" onClose=${closeModal}><p class="muted small">This workout isn’t there any more.</p><//>`;
  async function del() {
    const ok = await confirmH({
      title: isPhone(w) ? 'Remove this activity?' : 'Delete this workout?',
      body: isPhone(w) ? 'It came from your phone, so it may come back the next time your phone syncs.' : `“${w.title || 'Workout'}” on ${fmtDate(w.date, { weekday: true })} will be removed for good.`,
      confirmLabel: 'Delete', tone: 'danger',
    });
    if (!ok) return;
    try { await removeWorkout(w.id); toast('Deleted', { icon: 'delete' }); closeModal(); } catch { /* toast shown by the store */ }
  }
  if (isPhone(w)) {
    return html`<${Modal} title=${w.title || 'Activity'} size="narrow" onClose=${closeModal}
      footer=${html`<${Button} variant="danger" class="left" icon="delete" onClick=${del}>Remove<//><${Button} onClick=${closeModal}>Done<//>`}>
      <div class="row gap-12"><span class="wk-act-icon"><${Icon} name=${actIcon(w.title)} /></span>
        <div><b>${fmtDate(w.date, { weekday: true, year: true })}</b>
          <div class="small muted">${[w.duration_min ? `${w.duration_min} min` : '', w.kcal ? `${fmtNum(w.kcal)} kcal` : ''].filter(Boolean).join(' · ')
            || 'No details'}</div></div></div>
      <p class="small muted mt-12">From your phone (Health Connect). It counts as activity — not as gym sets or volume.</p>
    <//>`;
  }
  const v = safe(() => workoutVolume(w), { sets: 0, tonnage: 0, byMuscle: {} });
  const prs = safe(() => prEvents(s.workouts, { from: w.date, to: w.date }), []);
  const muscles = Object.entries(v.byMuscle || {}).sort((a, b) => b[1] - a[1]).filter(([, n]) => n >= 1);
  return html`<${Modal} title=${w.title || 'Workout'} onClose=${closeModal}
    footer=${html`<${Button} variant="danger" class="left" icon="delete" onClick=${del} data-test="wk-detail-delete">Delete<//>
      <${Button} variant="secondary" icon="edit" onClick=${() => openModal('workout-log', { workout: w })} data-test="wk-detail-edit">Edit<//>
      <${Button} onClick=${closeModal}>Done<//>`}>
    <p class="small muted">${fmtDate(w.date, { weekday: true, year: true })}${w.duration_min ? ` · ${w.duration_min} min` : ''}</p>
    <div class="wk-mini-stats mt-12">
      <div><b class="num">${fmtNum((w.exercises || []).length)}</b><span>exercises</span></div>
      <div><b class="num">${fmtNum(v.sets)}</b><span>sets</span></div>
      <div><b class="num">${fmtNum(v.tonnage)}</b><span>kg lifted</span></div>
    </div>
    ${prs.length > 0 && html`<div class="wk-prs mt-12">${prs.map((p) => html`<${Badge} tone="gold" icon="emoji_events">${prText(p)}<//>`)}</div>`}
    <div class="list mt-12">
      ${(w.exercises || []).map((e) => html`<button type="button" class="list-row clickable wk-detail-row" onClick=${() => openModal('exercise-detail', { id: e.exerciseId, name: e.name })}>
        <div class="grow"><b>${e.name}</b><div class="small muted num">${exText(e)}</div>${e.notes && html`<div class="xs muted">${e.notes}</div>`}</div>
        <${Icon} name="chevron_right" class="faint" />
      </button>`)}
    </div>
    ${muscles.length > 0 && html`<div class="mt-12"><div class="label">Muscles worked (sets)</div>
      <div class="h-chips mt-8">${muscles.map(([m, n]) => html`<span class="chip" style="--c:#1a7a63">${MUSCLE_LABELS[m] || m} · ${fmtNum(n, 1)}</span>`)}</div></div>`}
    ${w.notes && html`<div class="callout mt-12"><${Icon} name="edit_note" /><span>${w.notes}</span></div>`}
  <//>`;
}

function ExerciseModal({ id, name }) {
  const s = useH();
  const x = exerciseById(id);
  const title = (x && x.name) || name || 'Exercise';
  const sessions = useMemo(() => exerciseSessions(s.workouts, id, name), [s.dataVersion, id, name]);
  const kind = kindOf({ exerciseId: id, sets: sessions.flatMap((ss) => ss.sets) }, x);
  const weighted = sessions.some((ss) => ss.top > 0);
  const adv = useMemo(() => safe(() => progressionAdvice(s.workouts, { today: today() }), []).find((a) => (id ? a.exerciseId === id : a.name === title)), [s.dataVersion, id]);
  const recs = useMemo(() => safe(() => personalRecords(s.workouts), {}), [s.dataVersion]);
  const rec = recs[id || `custom:${normName(name)}`] || null;
  const chart = sessions.length >= 2 && (weighted
    ? { series: [{ name: 'Estimated max (1 rep)', color: '#1a7a63', values: sessions.map((ss) => ss.e1rm), area: true },
      { name: 'Heaviest set', color: '#c9952d', values: sessions.map((ss) => ss.top), dashed: true }], unit: 'kg' }
    : kind === 'time' ? { series: [{ name: 'Longest hold', color: '#1a7a63', values: sessions.map((ss) => ss.maxSec), area: true }], unit: 's' }
      : { series: [{ name: 'Most reps', color: '#1a7a63', values: sessions.map((ss) => ss.maxReps), area: true }], unit: 'reps' });
  const lastS = sessions[sessions.length - 1];
  const logIt = () => openModal('workout-log', { prefill: [{ exerciseId: id || null, name: title, sets: lastS ? lastS.sets : [{}] }] });
  return html`<${Modal} title=${title} onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Close<//><${Button} icon="add" onClick=${logIt}>Log this exercise<//>`}>
    <p class="small muted">${x ? [x.primary.map((m) => MUSCLE_LABELS[m]).join(', '),
      x.secondary.length ? ` (also ${x.secondary.map((m) => MUSCLE_LABELS[m].toLowerCase()).join(', ')})` : '',
      ` · ${EQUIP[x.equipment] || x.equipment}`].join('') : 'Your own exercise'}</p>
    ${rec && html`<div class="wk-mini-stats mt-12">
      ${rec.e1rm && html`<div><b class="num">${kgText(rec.e1rm.value)}</b><span>best estimated max</span></div>`}
      ${rec.heaviest && html`<div><b class="num">${kgText(rec.heaviest.value)}</b><span>heaviest${rec.heaviest.reps ? ` × ${rec.heaviest.reps}` : ''}</span></div>`}
      ${!rec.heaviest && rec.mostReps && html`<div><b class="num">${fmtNum(rec.mostReps.value)}</b><span>most reps</span></div>`}
      ${rec.longest && html`<div><b class="num">${fmtNum(rec.longest.value)} s</b><span>longest hold</span></div>`}
      <div><b class="num">${fmtNum(sessions.length)}</b><span>sessions</span></div>
    </div>`}
    ${chart ? html`<div class="mt-16">
      <${AreaChart} labels=${sessions.map((ss) => fmtDate(ss.date))} series=${chart.series} height=${190} autoMin xTicks=${5}
        format=${(v) => fmtNum(v)} fmtTip=${(v) => `${fmtNum(v, 1)} ${chart.unit}`} />
      <div class="legend mt-8">${chart.series.map((sr) => html`<span><i class=${sr.dashed ? 'dash' : ''} style=${`background:${sr.color}`}></i>${sr.name}</span>`)}</div>
      ${weighted && html`<p class="xs muted mt-4">Estimated max = the most you could lift once, worked out from your sets (Epley formula, up to 12 reps).</p>`}
    </div>` : html`<p class="small muted mt-16">Log this exercise twice to see your progress chart.</p>`}
    ${adv && html`<div class=${`callout mt-16 ${adv.tone === 'warn' ? 'warn' : adv.tone === 'success' ? 'pos' : 'info'}`}><${Icon} name="lightbulb" />
      <div><b>Next time${adv.next && nextText(adv.next) ? `: ${nextText(adv.next)}` : ''}</b><div class="small">${adv.message}</div></div></div>`}
    ${sessions.length > 0 && html`<div class="mt-16"><div class="label">Recent sessions</div>
      <div class="list mt-4">${sessions.slice(-6).reverse().map((ss) => html`<div class="list-row wk-sess-row">
        <span class="wk-sess-date">${fmtDate(ss.date, { weekday: true })}</span><span class="grow small num">${setsText(ss.sets, kind)}</span>
      </div>`)}</div></div>`}
  <//>`;
}

// ------------------------------------------------------------------ Today card
function SuggestedSession({ sg, compact, restDay }) {
  if (!sg || !(sg.exercises || []).length) return null;
  const list = compact ? sg.exercises.slice(0, 5) : sg.exercises;
  const more = sg.exercises.length - list.length;
  const head = sg.rest ? 'Today: rest and recover' : restDay ? 'Planned rest day — or, if you feel like training' : compact ? 'Today’s suggested session' : 'Up next';
  return html`<div class="wk-suggest" data-test="wk-suggest">
    <div class="row between wrap gap-8">
      <div class="grow"><div class="label">${head}</div><h4 class="wk-sg-title">${sg.rest ? html`<${Icon} name="self_improvement" /> ` : ''}${sg.title}</h4></div>
      <${Button} size="sm" icon=${sg.rest ? 'add' : 'fitness_center'} variant=${sg.rest ? 'secondary' : 'primary'} data-test="wk-start"
        onClick=${() => openModal('workout-log', { prefill: sg })}>${sg.rest ? 'Log it' : 'Start this workout'}<//>
    </div>
    ${sg.reason && html`<p class="small muted mt-4">${sg.reason}</p>`}
    <ol class="wk-sg-list">
      ${list.map((e) => html`<li>
        <div class="row between gap-8"><b class="truncate">${e.name}</b><span class="num wk-sg-sets">${e.sets} × ${e.reps}${e.kg ? ` @ ${kgText(e.kg)}` : ''}</span></div>
        ${!compact && e.note && html`<div class="xs muted">${e.note}</div>`}
      </li>`)}
    </ol>
    ${more > 0 && html`<p class="xs muted">+ ${plural(more, 'more exercise')}</p>`}
  </div>`;
}

function TodayAsk({ sg, restDay }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => readText(text), [text]);
  const ok = (parsed.exercises || []).filter((e) => (e.sets || []).length);
  async function log() {
    if (!text.trim()) { setErr('Type what you did — e.g. “bench 4x8 60kg, squats 5x5 100”'); return; }
    if (!ok.length) { setErr('Couldn’t read that — try “bench 4x8 60kg” (one exercise per line, or separate them with commas)'); return; }
    setBusy(true);
    try {
      await saveWorkout({ date: today(), title: autoTitle(ok), exercises: ok, source: 'manual' });
      const prs = safe(() => prEvents(getH().workouts, { from: today(), to: today() }), []);
      toast(prs.length ? `Logged — ${plural(prs.length, 'new personal best')}!` : `Logged ${plural(ok.length, 'exercise')} — nice work`, { tone: 'success', icon: prs.length ? 'emoji_events' : 'fitness_center' });
      setText('');
    } catch { /* toast shown by the store */ }
    setBusy(false);
  }
  return html`<${Card} title="What did you train today?" sub="Type it like you’d text a friend — Artha reads the sets for you" class="wk-today" action=${html`<${CardLink} href="/train">Workouts<//>`}>
    <div data-test="wk-today-ask">
      <textarea class="textarea wk-quick" rows="2" aria-label="What did you train today?" aria-invalid=${!!err} value=${text} data-test="wk-quick"
        placeholder="bench 4x8 60kg, squats 5x5 100, pullups 3x10"
        onInput=${(e) => { setText(e.currentTarget.value); setErr(''); }}
        onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) log(); }}></textarea>
      ${err && html`<span class="field-error mt-4" role="alert">${err}</span>`}
      ${text.trim() && html`<${ParsedPreview} parsed=${parsed} compact />`}
      <div class="row wrap gap-8 mt-12">
        <${Button} icon="check" loading=${busy} onClick=${log} data-test="wk-quick-log">${ok.length ? `Log ${plural(ok.length, 'exercise')}` : 'Log'}<//>
        <${Button} variant="ghost" icon="tune" onClick=${() => openModal('workout-log', { text })}>More options<//>
      </div>
    </div>
    ${sg && html`<hr class="divider" /><${SuggestedSession} sg=${sg} compact restDay=${restDay} />`}
  <//>`;
}

function TodayDone({ list, sg }) {
  const s = useH();
  const d = today();
  const v = volumeOf(list);
  const prs = useMemo(() => safe(() => prEvents(s.workouts, { from: d, to: d }), []), [s.dataVersion, d]);
  const exercises = list.flatMap((w) => w.exercises || []);
  const minutes = list.reduce((a, w) => a + (Number(w.duration_min) || 0), 0);
  return html`<${Card} title="Today’s workout" sub=${list.map((w) => w.title || 'Workout').join(' + ')} class="wk-today" action=${html`<${CardLink} href="/train">Progress<//>`}>
    <div data-test="wk-today-done">
      <div class="wk-mini-stats">
        <div><b class="num">${fmtNum(exercises.length)}</b><span>exercises</span></div>
        <div><b class="num">${fmtNum(v.sets)}</b><span>sets</span></div>
        <div><b class="num">${fmtNum(v.tonnage)}</b><span>kg lifted</span></div>
        ${minutes > 0 && html`<div><b class="num">${fmtNum(minutes)}</b><span>minutes</span></div>`}
      </div>
      ${prs.length > 0 && html`<div class="wk-prs mt-12">${prs.slice(0, 3).map((p) => html`<${Badge} tone="gold" icon="emoji_events">${prText(p)}<//>`)}</div>`}
      <ul class="wk-done-list">
        ${exercises.slice(0, 6).map((e) => html`<li><b>${e.name}</b><span class="muted num">${exText(e)}</span></li>`)}
        ${exercises.length > 6 && html`<li class="muted">+ ${plural(exercises.length - 6, 'more exercise')}</li>`}
      </ul>
      <div class="row wrap gap-8 mt-12">
        <${Button} size="sm" variant="secondary" icon="edit" onClick=${() => openModal('workout-log', { workout: list[list.length - 1] })}>Add or change<//>
        <${Button} size="sm" variant="ghost" icon="add" onClick=${() => openModal('workout-log', { date: d })}>Another session<//>
      </div>
      ${sg && !sg.rest && html`<p class="small muted mt-12">Next time: <b class="ink">${sg.title}</b> — ${sg.exercises.slice(0, 3).map((e) => e.name.toLowerCase()).join(', ')}…</p>`}
    </div>
  <//>`;
}

/** Today page: asks what you trained (free text) and shows today's suggested session, or today's summary once logged. */
export function WorkoutTodayCard() {
  const s = useH();
  const d = today();
  const p = s.profile || {};
  const done = mine(s.workouts).filter((w) => w.date === d);
  const sg = useMemo(() => safe(() => suggestWorkout(s.workouts, { split: p.split, daysPerWeek: p.trainingDays, equipment: p.equipment, today: d })), [s.dataVersion, d]);
  if (done.length) return html`<${TodayDone} list=${done} sg=${sg} />`;
  return html`<${TodayAsk} sg=${sg} restDay=${!isTrainingDay(d)} />`;
}

// ------------------------------------------------------------------ page cards
function WeekCard({ d, an }) {
  const s = useH();
  const p = s.profile || {};
  const ws = startOfWeek(d);
  const days = eachDay(ws, addDays(ws, 6));
  const list = mine(s.workouts).filter((w) => w.date >= ws && w.date <= d);
  const doneDays = new Set(list.map((w) => w.date)).size;
  const target = Number(p.trainingDays) || 0;
  const v = volumeOf(list);
  const since = startedOn(); // planned days before you set up Artha Health aren't "missed"
  return html`<${Card} title="This week" sub=${target ? `${doneDays} of ${target} planned sessions done` : `${plural(doneDays, 'session')} so far`}
    action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('workout-log', {})} data-test="wk-log">Log a workout<//>`}>
    <div class="wk-week" data-test="wk-week">
      ${days.map((x) => {
        const ws2 = list.filter((w) => w.date === x);
        const done = ws2.length > 0;
        const future = x > d;
        const before = !!since && x < since && x < d;
        const planned = !done && isTrainingDay(x);
        const state = done ? 'done' : x === d ? 'today' : future ? (planned ? 'planned' : 'rest') : planned && !before ? 'missed' : 'rest';
        const label = done ? (ws2[0].title || 'Workout').split(/\s+[—–-]\s+/)[0] : before ? '—'
          : state === 'planned' ? 'Planned' : state === 'missed' ? 'Missed' : state === 'today' ? (planned ? 'Today' : 'Rest') : 'Rest';
        const click = done ? () => openModal('workout-detail', { id: ws2[0].id }) : !future ? () => openModal('workout-log', { date: x }) : null;
        return html`<button type="button" class=${cx('wk-day', state, x === d && 'is-today')} disabled=${!click} onClick=${click}
          title=${`${fmtDate(x, { weekday: true })} — ${done ? ws2.map((w) => w.title).join(' + ') : before ? 'before you started' : label}`}>
          <span class="wk-day-n">${fmtDate(x, { weekday: true }).slice(0, 3)}</span>
          <span class="wk-day-dot">${done ? html`<${Icon} name="check" />` : new Date(`${x}T12:00:00Z`).getUTCDate()}</span>
          <span class="wk-day-t truncate">${label}</span>
        </button>`;
      })}
    </div>
    <div class="wk-mini-stats mt-16">
      <div><b class="num">${fmtNum(v.sets)}</b><span>sets this week</span></div>
      <div><b class="num">${fmtNum(v.tonnage)}</b><span>kg lifted</span></div>
      <div><b class="num">${an ? fmtNum(an.streakWeeks) : '—'}</b><span>week streak</span></div>
      <div><b class="num">${an && an.consistency ? fmtNum(an.consistency.perWeek, 1) : '—'}</b><span>sessions / week (4 wks)</span></div>
    </div>
  <//>`;
}

function NextCard({ sg }) {
  if (!sg) return null;
  return html`<${Card} title="Suggested next workout" sub="Picked from your split, what you trained last and how recovered each muscle is" class="wk-next">
    <${SuggestedSession} sg=${sg} />
  <//>`;
}

const ADV_ICON = { increase: ['trending_up', 'pos'], harder: ['trending_up', 'pos'], add_reps: ['add', 'info'], add_time: ['timer', 'info'],
  too_heavy: ['warning', 'warn'], stall: ['trending_flat', 'warn'], regression: ['trending_down', 'neg'] };
function AdviceCard({ advice }) {
  const [all, setAll] = useState(false);
  const list = all ? advice : advice.slice(0, 6);
  return html`<${Card} title="What to do next time" sub="Per exercise, from your last sessions — add weight once every set reaches the top of the rep range" class="wk-advice">
    ${!advice.length ? html`<p class="small muted">Log a few sessions and you’ll get advice for each exercise here — like “add 2.5 kg to bench next time”.</p>`
    : html`<div class="list" data-test="wk-advice">
      ${list.map((a) => {
        const [icon, tone] = ADV_ICON[a.reason] || ['lightbulb', 'info'];
        return html`<button type="button" class="list-row clickable wk-adv-row" onClick=${() => openModal('exercise-detail', { id: a.exerciseId, name: a.name })}>
          <span class=${`wk-adv-icon ${tone}`}><${Icon} name=${icon} /></span>
          <div class="grow"><div class="row between gap-8 wrap"><b>${a.name}</b>${nextText(a.next) && html`<${Badge} tone=${tone === 'neg' ? 'warn' : tone}>Next: ${nextText(a.next)}<//>`}</div>
            <div class="small muted">${a.message}</div></div>
        </button>`;
      })}
    </div>
    ${advice.length > 6 && html`<button type="button" class="link-btn small mt-8" onClick=${() => setAll(!all)}>${all ? 'Show less' : `Show all ${advice.length}`}</button>`}`}
  <//>`;
}

function BalanceBar({ a, b, la, lb, status, text }) {
  const total = a + b;
  const pa = total ? Math.round((a / total) * 100) : 50;
  return html`<div class="wk-bal">
    <div class="row between xs"><span><b>${la}</b> ${fmtNum(a)} sets</span><span>${fmtNum(b)} sets <b>${lb}</b></span></div>
    <div class=${cx('wk-bal-bar', status)}><i style=${`width:${pa}%`}></i></div>
    <div class=${cx('xs', status === 'balanced' ? 'pos' : status === 'no_data' ? 'muted' : 'warn-text')}>${text}</div>
  </div>`;
}
const PP_TEXT = { balanced: 'Nicely balanced', more_push: 'More pushing than pulling — add rows, pulldowns or face pulls for healthy shoulders',
  more_pull: 'More pulling than pushing — add a press (bench, push-ups or overhead press)', no_data: 'Not enough sets in the last 4 weeks yet' };
const UL_TEXT = { balanced: 'Upper and lower body both get work', more_upper: 'Legs are getting much less work — add squats, RDLs or a leg day',
  more_lower: 'Upper body is getting much less work — add a push and a pull movement', no_data: 'Not enough sets in the last 4 weeks yet' };

function AnalysisCard({ an }) {
  if (!an) return null;
  const c = an.consistency || {};
  const weeks = c.weeks || [];
  const top = Math.max(1, c.target || 0, ...weeks);
  const pp = (an.balance && an.balance.pushPull) || { push: 0, pull: 0, status: 'no_data' };
  const ul = (an.balance && an.balance.upperLower) || { upper: 0, lower: 0, status: 'no_data' };
  const stalls = an.stalls || [];
  const notes = (an.notes || []).filter((n) => !stalls.some((st) => n.startsWith(st.name)));
  return html`<${Card} title="How your training is going" sub="Last 4 weeks" class="wk-analysis">
    <div data-test="wk-analysis">
      <div class="row between gap-12 wrap">
        <div><div class="label">Consistency</div>
          <div class="wk-big num">${fmtNum(c.perWeek || 0, 1)}<small> / week</small></div>
          <div class="xs muted">${c.target ? `Goal ${c.target} · ${c.pct ?? 0}% of plan` : 'sessions on average'}</div></div>
        <div class="wk-weeks" aria-label="Sessions per week, last 4 weeks">
          ${weeks.map((n, i) => html`<div class="wk-wk"><i style=${`height:${Math.max(4, (n / top) * 100)}%`} class=${c.target && n >= c.target ? 'hit' : ''}></i>
            <span>${i === weeks.length - 1 ? 'This' : `−${weeks.length - 1 - i}w`}</span><b class="num">${n}</b></div>`)}
        </div>
      </div>
      <div class="row gap-8 mt-12 small"><${Icon} name="local_fire_department" class="wk-flame" /><span>${an.streakWeeks
        ? html`<b>${plural(an.streakWeeks, 'week')}</b> in a row with at least one session`
        : 'Train this week to start a streak'}</span></div>
      <div class="label mt-16">Balance</div>
      <${BalanceBar} a=${pp.push} b=${pp.pull} la="Push" lb="Pull" status=${pp.status} text=${PP_TEXT[pp.status] || ''} />
      <${BalanceBar} a=${ul.upper} b=${ul.lower} la="Upper" lb="Legs" status=${ul.status} text=${UL_TEXT[ul.status] || ''} />
      ${stalls.length > 0 && html`<div class="label mt-16">Stuck lifts</div>
        ${stalls.slice(0, 3).map((st) => html`<button type="button" class="callout warn wk-stall mt-8" onClick=${() => openModal('exercise-detail', { id: st.exerciseId, name: st.name })}>
          <${Icon} name="trending_flat" /><div class="grow"><b>${st.name}</b><div class="small">${st.message}</div></div></button>`)}
        ${stalls.length > 3 && html`<p class="xs muted mt-8">+ ${plural(stalls.length - 3, 'more stuck lift')} — see “What to do next time”.</p>`}`}
      ${notes.length > 0 && html`<div class="label mt-16">What we noticed</div>
        <ul class="wk-notes">${notes.map((n) => html`<li>${n}</li>`)}</ul>`}
    </div>
  <//>`;
}

const MAJOR = ['chest', 'front_delts', 'side_delts', 'triceps', 'lats', 'upper_back', 'rear_delts', 'biceps', 'quads', 'hamstrings', 'glutes', 'calves', 'abs'];
function MuscleSetsCard({ d }) {
  const s = useH();
  const [weeks, setWeeks] = useState(1);
  const data = useMemo(() => safe(() => weeklyMuscleSets(s.workouts, { today: d, weeks }), null), [s.dataVersion, d, weeks]);
  if (!data) return null;
  const by = data.byMuscle || {};
  const lo = (data.targets && data.targets.min) || 10;
  const hi = (data.targets && data.targets.max) || 20;
  const rows = MUSCLES.filter((m) => MAJOR.includes(m) || (by[m] || 0) > 0);
  const max = Math.max(hi + 4, ...rows.map((m) => by[m] || 0));
  const pct = (v) => Math.min(100, (v / max) * 100);
  const low = rows.filter((m) => MAJOR.includes(m) && (by[m] || 0) < lo).length;
  const total = rows.reduce((a, m) => a + (by[m] || 0), 0);
  if (!total) {
    return html`<${Card} title="Weekly sets per muscle" sub=${`${lo}–${hi} hard sets a week per muscle is the sweet spot for growth`}>
      <p class="small muted" data-test="wk-musc-empty">${`${weeks === 1 ? 'No sets in the last 7 days.' : 'No sets in the last 4 weeks.'} Log a workout and `
        + 'you’ll see how much work each muscle gets — and which ones need more.'}</p>
    <//>`;
  }
  return html`<${Card} class="f-wrap-head" title="Weekly sets per muscle" sub=${`Hard sets (warm-ups don’t count; helper muscles count half). ${lo}–${hi} a week is the sweet spot for growth.`}
    action=${html`<${Segmented} value=${weeks} onChange=${setWeeks} label="Period" options=${[{ value: 1, label: 'Last 7 days' }, { value: 4, label: '4-week avg' }]} />`}>
    <div class="wk-musc" data-test="wk-musc">
      ${rows.map((m) => {
        const v = by[m] || 0;
        const st = v < lo ? 'low' : v > hi ? 'high' : 'ok';
        return html`<div class="wk-musc-row" title=${`${MUSCLE_LABELS[m]}: ${fmtNum(v, 1)} sets a week`}>
          <span class="wk-musc-name">${MUSCLE_LABELS[m]}</span>
          <div class="wk-musc-track"><span class="wk-band" style=${`left:${pct(lo)}%;width:${pct(hi) - pct(lo)}%`}></span><i class=${st} style=${`width:${pct(v)}%`}></i></div>
          <b class=${cx('num', st)}>${fmtNum(v, 1)}</b>
        </div>`;
      })}
    </div>
    <div class="legend mt-12">
      <span><i class="wk-lg-band"></i>${lo}–${hi} sets: the sweet spot</span>
      <span><i style="background:#d9a640"></i>Below ${lo}</span>
      <span><i style="background:#1a7a63"></i>In range</span>
      <span><i style="background:#0b4a3d"></i>Above ${hi}</span>
    </div>
    <p class="xs muted mt-8">${low ? `${plural(low, 'main muscle')} below ${lo} sets — fine on a lighter week, but add a few sets if you want them to grow.`
      : 'Every main muscle is in range — great balance.'} Guideline: Schoenfeld et al. 2017.</p>
  <//>`;
}

function RecordsCard({ records }) {
  const [all, setAll] = useState(false);
  const list = Object.values(records || {}).filter((r) => r && (r.e1rm || r.heaviest || r.mostReps || r.longest))
    .sort((a, b) => ((b.e1rm && b.e1rm.value) || 0) - ((a.e1rm && a.e1rm.value) || 0) || ((b.mostReps && b.mostReps.value) || 0) - ((a.mostReps && a.mostReps.value) || 0));
  const shown = all ? list : list.slice(0, 7);
  return html`<${Card} title="Personal records" sub="Your best sets so far" class="wk-records">
    ${!list.length ? html`<p class="small muted">Your best lifts show up here as you log workouts.</p>` : html`<div class="list" data-test="wk-records">
      ${shown.map((r) => {
        const main = r.heaviest ? `${kgText(r.heaviest.value)}${r.heaviest.reps ? ` × ${r.heaviest.reps}` : ''}` : r.mostReps ? `${fmtNum(r.mostReps.value)} reps` : r.longest ? `${fmtNum(r.longest.value)} s` : '—';
        const when = (r.e1rm || r.heaviest || r.mostReps || r.longest).date;
        return html`<button type="button" class="list-row clickable wk-rec-row" onClick=${() => openModal('exercise-detail', { id: r.exerciseId, name: r.name })}>
          <span class="wk-rec-icon"><${Icon} name="emoji_events" /></span>
          <div class="grow"><b class="truncate">${r.name}</b><div class="xs muted">${r.e1rm ? `Estimated max ${kgText(r.e1rm.value)} · ` : ''}${fmtDate(when)}</div></div>
          <b class="num">${main}</b>
        </button>`;
      })}
    </div>
    ${list.length > 7 && html`<button type="button" class="link-btn small mt-8" onClick=${() => setAll(!all)}>${all ? 'Show less' : `Show all ${list.length}`}</button>`}`}
  <//>`;
}

function CalendarCard({ d }) {
  const s = useH();
  const small = useMediaQuery('(max-width: 760px)');
  const weeks = small ? 13 : 20;
  const first = addDays(startOfWeek(d), -7 * (weeks - 1));
  const days = eachDay(first, addDays(startOfWeek(d), 6));
  const by = useMemo(() => {
    const m = new Map();
    for (const w of s.workouts) {
      if (!w || w.date < first || w.date > d) continue;
      const o = m.get(w.date) || { sets: 0, titles: [], acts: [] };
      if (isPhone(w)) o.acts.push(`${w.title || 'Activity'}${w.duration_min ? ` ${w.duration_min} min` : ''}`);
      else { o.sets += safe(() => workoutVolume(w).sets, 0); o.titles.push(w.title || 'Workout'); }
      m.set(w.date, o);
    }
    return m;
  }, [s.dataVersion, first, d]);
  const lvl = (o) => (!o ? '' : o.sets >= 22 ? 'l4' : o.sets >= 15 ? 'l3' : o.sets >= 6 ? 'l2' : 'l1');
  const trained = [...by.values()].filter((o) => o.titles.length).length;
  return html`<${Card} title="Consistency" sub=${`${plural(trained, 'training day')} in the last ${weeks} weeks · darker = more sets`}>
    <div class="heat-wrap wk-heat" data-test="wk-heat">
      <div class="heat-days"><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span>Sun</span></div>
      <div class="heat" style=${`grid-template-columns:repeat(${weeks}, minmax(10px, 30px))`}>
        ${days.map((x) => {
          const o = by.get(x);
          const fut = x > d;
          const what = o ? [o.titles.length ? `${o.titles.join(' + ')} · ${plural(o.sets, 'set')}` : '', o.acts.join(', ')].filter(Boolean).join(' · ') : fut ? 'Coming up' : 'Rest day';
          return html`<span class=${cx('cell', fut ? 'future' : lvl(o), x === d && 'today')} title=${`${fmtDate(x, { weekday: true })} — ${what}`}></span>`;
        })}
      </div>
    </div>
    <div class="row gap-6 xs muted mt-12 wk-heat-legend">Less <i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i> More<span class="grow"></span>Light green = a walk or a light day</div>
  <//>`;
}

function HistoryCard({ d, prDates }) {
  const s = useH();
  const [shownWeeks, setShownWeeks] = useState(6);
  const list = mine(s.workouts).sort(newestFirst);
  const groups = [];
  for (const w of list) {
    const ws = startOfWeek(w.date);
    const g = groups[groups.length - 1];
    if (g && g.ws === ws) g.items.push(w); else groups.push({ ws, items: [w] });
  }
  const thisW = startOfWeek(d);
  const label = (ws) => (ws === thisW ? 'This week' : ws === addDays(thisW, -7) ? 'Last week' : `${fmtDate(ws)} – ${fmtDate(addDays(ws, 6))}`);
  return html`<${Card} title="Workout history" sub="Tap a workout to see it, edit it or delete it">
    ${!groups.length ? html`<${Empty} icon="fitness_center" title="No workouts yet" action=${html`<${Button} icon="add" onClick=${() => openModal('workout-log', {})}>Log your first workout<//>`}>
      Type what you did — “bench 4x8 60kg” — or pick exercises from the list.<//>`
    : html`<div class="wk-hist" data-test="wk-history">
      ${groups.slice(0, shownWeeks).map((g) => {
        const v = volumeOf(g.items);
        return html`<div class="wk-hist-week">
          <div class="wk-hist-head"><b>${label(g.ws)}</b><span class="xs muted">${plural(new Set(g.items.map((w) => w.date)).size, 'session')} · ${plural(v.sets, 'set')} · ${fmtNum(v.tonnage)} kg</span></div>
          ${g.items.map((w) => {
            const wv = safe(() => workoutVolume(w), { sets: 0, tonnage: 0 });
            return html`<button type="button" class="list-row clickable wk-hist-row" onClick=${() => openModal('workout-detail', { id: w.id })} data-test="wk-hist-row">
              <span class="wk-date-chip"><small>${fmtDate(w.date, { weekday: true }).slice(0, 3)}</small><b>${new Date(`${w.date}T12:00:00Z`).getUTCDate()}</b></span>
              <div class="grow"><b class="truncate">${w.title || 'Workout'}</b>
                <div class="xs muted">${[plural((w.exercises || []).length, 'exercise'), plural(wv.sets, 'set'),
                  wv.tonnage ? `${fmtNum(wv.tonnage)} kg` : '', w.duration_min ? `${w.duration_min} min` : ''].filter(Boolean).join(' · ')}</div></div>
              ${prDates.has(w.date) && html`<${Badge} tone="gold" icon="emoji_events">Best<//>`}
              <${Icon} name="chevron_right" class="faint" />
            </button>`;
          })}
        </div>`;
      })}
      ${groups.length > shownWeeks && html`<button type="button" class="link-btn small" onClick=${() => setShownWeeks(shownWeeks + 6)}>Show older weeks</button>`}
    </div>`}
  <//>`;
}

function ActivitiesCard() {
  const s = useH();
  const acts = phoneActs(s.workouts).sort(newestFirst).slice(0, 8);
  return html`<${Card} title="From your phone" sub="Walks, runs and rides from Samsung Health / Health Connect — counted as activity, not gym sets">
    ${!acts.length ? html`<p class="small muted">Walks, runs and rides from Samsung Health show up here once your phone is connected. <a href="#/connect">Connect your phone</a></p>`
    : html`<div class="list" data-test="wk-acts">${acts.map((w) => html`<button type="button" class="list-row clickable wk-act-row" onClick=${() => openModal('workout-detail', { id: w.id })}>
      <span class="wk-act-icon"><${Icon} name=${actIcon(w.title)} /></span>
      <div class="grow"><b>${w.title || 'Activity'}</b>
        <div class="xs muted">${[fmtDate(w.date, { weekday: true }), w.duration_min ? `${w.duration_min} min` : '', w.kcal ? `${fmtNum(w.kcal)} kcal` : '']
          .filter(Boolean).join(' · ')}</div></div>
    </button>`)}</div>`}
  <//>`;
}

export default function Train() {
  const s = useH();
  const d = today();
  const p = s.profile || {};
  const data = useMemo(() => {
    const ws = s.workouts;
    return {
      sg: safe(() => suggestWorkout(ws, { split: p.split, daysPerWeek: p.trainingDays, equipment: p.equipment, today: d })),
      advice: safe(() => progressionAdvice(ws, { today: d }), []) || [],
      an: safe(() => analyzeTraining(ws, { today: d, daysPerWeek: p.trainingDays })),
      records: safe(() => personalRecords(ws), {}),
      prDates: new Set((safe(() => prEvents(ws), []) || []).map((e) => e.date)),
    };
  }, [s.dataVersion, d]);
  return html`<div class="page wk-page">
    <div class="grid">
      <div class="span-8 stack">
        <${WeekCard} d=${d} an=${data.an} />
        <${AdviceCard} advice=${data.advice} />
        <${MuscleSetsCard} d=${d} />
      </div>
      <div class="span-4 stack">
        <${NextCard} sg=${data.sg} />
        <${AnalysisCard} an=${data.an} />
        <${RecordsCard} records=${data.records} />
      </div>
      <div class="span-12"><${CalendarCard} d=${d} /></div>
      <div class="span-8"><${HistoryCard} d=${d} prDates=${data.prDates} /></div>
      <div class="span-4"><${ActivitiesCard} /></div>
    </div>
  </div>`;
}

export const MODALS = { 'workout-log': WorkoutLogModal, 'workout-detail': WorkoutModal, 'exercise-detail': ExerciseModal };
