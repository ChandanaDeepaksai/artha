// Training engine for Artha Health: free-text workout parser, volume per muscle, personal records, double-progression
// advice with stall/regression detection, split templates, "what should I train today" and a training analysis.
// Pure and deterministic — `today` is always passed in ('YYYY-MM-DD'); no DOM, storage or randomness; safe in Node.
//
// Evidence used (guidance, not medical advice):
// - Volume: 10–20 hard sets per muscle per week is a well-supported range for hypertrophy — dose-response meta-analysis by
//   Schoenfeld, Ogborn & Krieger 2017 (J Sports Sci 35:1073), echoed by later reviews (Baz-Valle 2022). Primary muscles count
//   1 set, synergists ½ set (a common "fractional set" convention, Pelland et al. 2024 meta-regression).
// - Estimated 1RM: Epley 1985, 1RM = w × (1 + reps/30); reasonable up to ~10–12 reps, unreliable beyond (we return null).
// - Progression: "double progression" — keep the load until every working set reaches the top of the rep range, then add
//   the smallest sensible jump (≈2.5 kg upper / 5 kg lower barbell; smaller for dumbbells). Stall = no e1RM gain in 3+
//   sessions → deload ~10% for a week or change the variation (NSCA Essentials of S&C, 4th ed., ch. 17 periodisation).
// - Recovery: a muscle trained hard usually needs ~48–72 h before the next hard session (Schoenfeld 2016 frequency
//   meta-analysis supports training each muscle ~2×/week).
// Health Connect walks (source 'health_connect', no exercises) count as activity only, never as sets/volume/stalls.
import { addDays, diffDays, startOfWeek, fmtDayMonth, fmtFull } from '../../../js/lib/dates.js';
import {
  EXERCISES, MUSCLES, MUSCLE_LABELS, exerciseById, findExercise, matchExercise, inferMuscleGroup, regionOf, isLowerBody, equipmentList, normName,
} from './exercises.js';

export { EXERCISES, MUSCLES, findExercise };

const LB_TO_KG = 0.45359237;
const MILE_KM = 1.609344;
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const fmt = (n) => (n === null || n === undefined ? '' : String(r2(n)));
const DASH = '–';
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

// ---------------------------------------------------------------- user-facing copy helpers
/** '2026-11-02' → '2 Nov'; the year is added only when it isn't `today`'s year ('2 Nov 2025'). */
const dayText = (date, today) => (today && String(date).slice(0, 4) !== String(today).slice(0, 4) ? fmtFull(date) : fmtDayMonth(date));
// Plural muscle names take plural verbs: "Your quads get…", "Your chest gets…".
const PLURAL_MUSCLES = new Set(['lats', 'traps', 'front_delts', 'side_delts', 'rear_delts', 'biceps', 'triceps', 'forearms', 'quads', 'hamstrings',
  'glutes', 'calves', 'abs', 'obliques']);
const muscleText = (m) => (MUSCLE_LABELS[m] || m).toLowerCase();
const verbFor = (m, one, many) => (PLURAL_MUSCLES.has(m) ? many : one);
const listText = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// ---------------------------------------------------------------- exercise resolution & set helpers

const resolveCache = new Map();
function matchCached(name) {
  const key = String(name || '').toLowerCase().trim();
  if (!key) return null;
  if (!resolveCache.has(key)) {
    if (resolveCache.size > 500) resolveCache.clear();
    resolveCache.set(key, matchExercise(key));
  }
  return resolveCache.get(key);
}
/** Exercise used for muscle maths: by id, else the closest match by name (variants count for their parent lift). */
function exOf(e) {
  if (!e) return null;
  const byId = exerciseById(e.exerciseId);
  if (byId) return byId;
  const m = matchCached(e.name);
  return m ? m.exercise : null;
}
/** Exercise identity for records/progression: by id, else only a confident name match (variants are tracked on their own). */
function idOf(e) {
  const byId = exerciseById(e && e.exerciseId);
  if (byId) return byId;
  const m = matchCached(e && e.name);
  return m && m.strong ? m.exercise : null;
}

/** A set that counts: not a warm-up and has some work recorded. */
export const isWorkingSet = (s) => !!s && !s.warmup && (num(s.reps) > 0 || num(s.seconds) > 0 || num(s.km) > 0 || num(s.kg) > 0);

/** Health Connect activity rows (walks etc.) without exercises are activity, not training sessions. */
export function isTrainingSession(w) {
  if (!w) return false;
  if ((w.exercises || []).some((e) => (e.sets || []).some(isWorkingSet))) return true;
  const hc = w.source === 'health_connect' || String(w.ext_id || '').startsWith('hc:');
  if (hc) return /strength|weight|gym|crossfit|calisthenics|functional|hiit|circuit/i.test(String(w.title || ''));
  return (w.exercises || []).length > 0 || !!w.title;
}

const latestDate = (workouts) => (workouts || []).reduce((m, w) => (w && w.date > m ? w.date : m), '');

// ---------------------------------------------------------------- free-text parser

const NUM = '(\\d+(?:\\.\\d+)?)';
const RE_TRIPLE = new RegExp(`${NUM}\\s*(kg|lb)?\\s*x\\s*${NUM}\\s*(reps)?\\s*x\\s*${NUM}\\s*(kg|lb|sets|reps)?(?![a-z])`, 'g');
const RE_PAIR = new RegExp(`${NUM}\\s*(kg|lb|sets)?\\s*x\\s*${NUM}\\s*(kg|lb|reps|s|min|h|km|mi|m)?(?![a-z])`, 'g');
const KEYWORDS = new Set(['x', 'of', 'at', 'for', 'with', 'and', 'then', 'each', 'side', 'sides', 'per', 'total', 'reps', 'sets', 'kg', 'lb',
  's', 'min', 'h', 'km', 'm', 'mi', 'k', 'bw', 'w', 'rpe', 'amrap', 'failure', 'to', 'in', 'a', 'an', 'the', 'done', 'did', 'plus', 'added',
  'extra', 'weight', 'weights', 'approx', 'about', 'around', 'hold', 'holds', 'set', 'rep', 'only', 'more', 'last', 'first']);
const HEADER_WORDS = new Set(['day', 'week', 'session', 'workout', 'push', 'pull', 'legs', 'leg', 'chest', 'back', 'shoulders', 'shoulder', 'arms',
  'arm', 'upper', 'lower', 'full', 'body', 'core', 'cardio', 'abs', 'rest', 'a', 'b', 'c', 'warm', 'warmup', 'up', 'cool', 'down', 'cooldown',
  'today', 'morning', 'evening', 'gym', 'routine', 'split', 'plan', 'and', 'my', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
  'saturday', 'sunday', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'notes', 'note', 'done', 'program', 'block']);

const toKg = (v, unit, lineUnit) => (v === null ? null : (unit || lineUnit) === 'lb' ? r1(v * LB_TO_KG) : r2(v));
const timeSec = (v, unit) => (unit === 'h' ? v * 3600 : unit === 'min' ? v * 60 : v);

function normSpec(s) {
  return ` ${s} `
    .replace(/(?<![a-z])(kgs|kilos?|kilograms?)(?![a-z])/g, 'kg')
    .replace(/(?<![a-z])(lbs|pounds?)(?![a-z])/g, 'lb')
    .replace(/(?<![a-z])(seconds?|secs?)(?![a-z])/g, 's')
    .replace(/(?<![a-z])(minutes?|mins?)(?![a-z])/g, 'min')
    .replace(/(?<![a-z])(hours?|hrs?)(?![a-z])/g, 'h')
    .replace(/(?<![a-z])(kilomet(?:er|re)s?|kms)(?![a-z])/g, 'km')
    .replace(/(?<![a-z])miles?(?![a-z])/g, 'mi')
    .replace(/(?<![a-z])(met(?:er|re)s?|mtrs?)(?![a-z])/g, 'm')
    .replace(/(?<![a-z])(repetitions?|reps?|rounds?)(?![a-z])/g, 'reps')
    .replace(/(?<![a-z])sets?(?![a-z])/g, 'sets')
    .replace(/(?<![a-z])(warm[\s-]?ups?|wu)(?![a-z])/g, ' w ')
    .replace(/(?<![a-z])(body\s?weight|bw)(?![a-z])\s*\+?/g, ' bw ')
    .replace(/\/\s*(side|leg|arm|hand)(?![a-z])/g, ' each ')
    .replace(/(?<![a-z])w\/\s*/g, ' with ')
    // clock times: 1:30 → 90 s, 1:05:00 → 3900 s
    .replace(/(\d{1,2}):(\d{2})(?::(\d{2}))?/g, (m, a, b, c) => ` ${c !== undefined ? a * 3600 + b * 60 + Number(c) : a * 60 + Number(b)}s `)
    // rep ranges in plans (no spaces around the dash): "3x8-10" → 3x8, "8-10 reps" → 8 reps
    .replace(/x\s*(\d+)-\d+(?![\d.]*\s*(?:kg|lb))/g, 'x$1').replace(/(\d+)-\d+\s*reps/g, '$1 reps')
    // "10 reps x 3 sets" → 3x10 ; "3 sets of 5", "3 sets x 10 reps", "3 sets 10 reps" → 3x5 (not "3 sets 100kg")
    .replace(/(\d+)\s*reps\s*(?:x|of|,)?\s*(\d+)\s*sets/g, ' $2x$1 ')
    .replace(/(\d+)\s*sets\s*(?:of|x)?\s*(\d+(?:\.\d+)?)(?![\d.]*\s*(?:kg|lb))/g, ' $1x$2')
    .replace(/[-:=]/g, ' ');
}

function parseSegment(seg, ctx) {
  let s = ` ${seg} `;
  const out = { triples: [], pairs: [], xReps: [], reps: [], setsCount: null, weight: null, weightUnit: null, at: [], seconds: 0, km: 0,
    bare: [], warm: false, rpe: null, words: [], bw: false };
  const cut = (re, fn) => { s = s.replace(re, (...m) => { fn(...m); return ' '; }); };
  cut(/(?:^|\s)w(?=\s|\d)|(?<=\d)w(?![a-z])/g, () => { out.warm = true; });
  cut(new RegExp(`@?\\s*rpe\\s*${NUM}|${NUM}\\s*rpe(?![a-z])`, 'g'), (m, a, b) => { out.rpe = Number(a || b); });
  cut(/(?<![a-z])bw(?![a-z])/g, () => { out.bw = true; });
  cut(/(\d+)\s*steps?(?![a-z])/g, (m, a) => { out.words.push(`${a} steps`); });
  cut(RE_TRIPLE, (m, a, ua, b, ub, c, uc) => out.triples.push({
    a: Number(a), ua, b: Number(b), c: Number(c), uc, aDec: a.includes('.'), cDec: c.includes('.'),
  }));
  cut(RE_PAIR, (m, a, ua, b, ub) => out.pairs.push({ a: Number(a), ua, b: Number(b), ub, aDec: a.includes('.') }));
  cut(/(?:^|\s)x\s*(\d+)(?![\d.])/g, (m, a) => out.xReps.push(Number(a)));
  cut(/(\d+)\s*sets(?![a-z])/g, (m, a) => { out.setsCount = Number(a); });
  cut(/(\d+)\s*reps(?![a-z])/g, (m, a) => out.reps.push(Number(a)));
  cut(new RegExp(`@\\s*${NUM}\\s*(kg|lb)?`, 'g'), (m, a, u) => out.at.push({ v: Number(a), u }));
  const setWeight = (a, u) => {
    if (out.weight === null) { out.weight = Number(a); out.weightUnit = u; }
  };
  cut(new RegExp(`(?<![a-z])(?:at|with)\\s+${NUM}\\s*(kg|lb)?(?![a-z])`, 'g'), (m, a, u) => setWeight(a, u));
  cut(new RegExp(`${NUM}\\s*(kg|lb)(?![a-z])`, 'g'), (m, a, u) => setWeight(a, u));
  cut(new RegExp(`${NUM}\\s*(h|min|s)(?![a-z])`, 'g'), (m, a, u) => { out.seconds += timeSec(Number(a), u); });
  cut(new RegExp(`${NUM}\\s*m(?![a-z])`, 'g'), (m, a) => {
    const v = Number(a);
    if (v >= 100 || (ctx.x && ctx.x.pattern === 'carry')) out.km += v / 1000; else out.seconds += v * 60;
  });
  cut(new RegExp(`${NUM}\\s*(km|mi|k)(?![a-z])`, 'g'), (m, a, u) => { out.km += u === 'mi' ? Number(a) * MILE_KM : Number(a); });
  cut(new RegExp(`(?<![\\d.])${NUM}(?![\\d.])`, 'g'), (m, a) => out.bare.push({ v: Number(a), dec: a.includes('.') }));
  for (const w of s.match(/[a-z][a-z']*/g) || []) if (!KEYWORDS.has(w)) out.words.push(w);
  // "@ 8" after a weight is RPE (RTS style); "@ 100" is a weight.
  for (const a of out.at) {
    const heavy = ctx.x && ['barbell', 'smith', 'machine'].includes(ctx.x.equipment);
    const hasWeight = out.weight !== null || out.pairs.some((p) => p.ua === 'kg' || p.ua === 'lb') || ctx.anyWeight;
    if (!a.u && a.v <= 10 && (hasWeight || heavy)) out.rpe = a.v;
    else if (out.weight === null) { out.weight = a.v; out.weightUnit = a.u; }
  }
  return out;
}

/** How to read an "A x B" pair without units. */
function pairMeaning(p, { w, multi, x }) {
  if (w !== null) return { sets: p.a, reps: p.b, kg: w };
  if (p.aDec || !Number.isInteger(p.a)) return { sets: 1, reps: p.b, kgRaw: p.a };
  const eq = x ? x.equipment : null;
  const heavy = eq === 'barbell' || eq === 'smith';
  let limit = eq === 'bodyweight' || heavy ? 10 : 6;
  if (multi) limit = eq === 'bodyweight' || heavy ? 6 : 0; // "bench 60x8, 60x8" / "dips 10x8, 10x8" are load × reps
  if (p.a >= 1 && p.a <= limit) return { sets: p.a, reps: p.b, kg: null };
  return { sets: 1, reps: p.b, kgRaw: p.a };
}

function setsFromLine(spec, x, lineUnit) {
  const isTime = x && x.unit === 'time';
  const cardio = x && x.pattern === 'cardio';
  const segs = normSpec(spec).split(/\s*(?:[,;|/+]|(?<![a-z])(?:then|and)(?![a-z]))\s*/).map((t) => t.trim()).filter(Boolean);
  const ctx = { x, anyWeight: false };
  const parsed = segs.map((t) => {
    const p = parseSegment(t, ctx);
    if (p.weight !== null) ctx.anyWeight = true;
    return p;
  });
  const multi = parsed.reduce((n, p) => n + p.pairs.filter((q) => !q.ua && !['kg', 'lb', 's', 'min', 'h', 'km', 'mi', 'm'].includes(q.ub)).length, 0) >= 2;
  const weightOnly = (p) => p.weight !== null && !p.triples.length && !p.pairs.length && !p.xReps.length && !p.reps.length && !p.bare.length &&
    !p.setsCount && !p.seconds && !p.km;
  const lineW = parsed.filter(weightOnly).map((p) => toKg(p.weight, p.weightUnit, lineUnit))[0] ?? null;
  const sets = [];
  const words = [];
  let carry = null;
  for (const p of parsed) {
    words.push(...p.words);
    if (weightOnly(p)) continue;
    const before = sets.length;
    const push = (n, set) => { for (let i = 0; i < Math.min(Math.max(1, n || 1), 20); i++) sets.push({ ...set }); };
    // explicit load for this segment (pairs read "4x8" as sets × reps when a load is given elsewhere)
    let w = p.weight !== null ? toKg(p.weight, p.weightUnit, lineUnit) : lineW;
    // a lone bare number next to "3x8" is the weight ("bench 60 4x8")
    if (w === null && (p.pairs.length || p.setsCount) && p.bare.length === 1 && (p.bare[0].dec || p.bare[0].v > 10) && !isTime) {
      w = toKg(p.bare.shift().v, null, lineUnit);
    }
    const sec = p.seconds ? Math.round(p.seconds) : null;
    const km = p.km ? r2(p.km) : null;
    const mk = (reps, kg, seconds = sec) => {
      const o = { reps: reps ?? null, kg: kg ?? null, seconds: seconds ?? null };
      if (km) o.km = km;
      return o;
    };
    for (const t of p.triples) {
      const unit = t.ua || (t.uc === 'kg' || t.uc === 'lb' ? t.uc : null);
      let weightFirst;
      if (t.ua || t.uc === 'sets') weightFirst = true;
      else if (t.cDec && !t.aDec) weightFirst = false;
      else if (t.aDec && !t.cDec) weightFirst = true;
      else weightFirst = t.a >= t.c; // the bigger end is the load: "140 x 3 x 3", "3 x 10 x 22.5", "100x5x3 lbs"
      if (weightFirst) push(t.c, mk(t.b, toKg(t.a, unit, lineUnit), null));
      else push(t.a, mk(t.b, toKg(t.c, unit, lineUnit), null));
    }
    for (const q of p.pairs) {
      if (['s', 'min', 'h'].includes(q.ub)) push(q.a, mk(null, w, Math.round(timeSec(q.b, q.ub))));
      else if (['km', 'mi', 'm'].includes(q.ub)) {
        const d = q.ub === 'mi' ? q.b * MILE_KM : q.ub === 'm' ? q.b / 1000 : q.b;
        push(q.a, { reps: null, kg: w, seconds: sec, km: r2(d) });
      } else if (q.ua === 'kg' || q.ua === 'lb') push(p.setsCount || 1, mk(q.b, toKg(q.a, q.ua, lineUnit), null));
      else if (q.ub === 'kg' || q.ub === 'lb') {
        // "145x3 lbs" → the unit names the load; "8 x 60kg" → 8 reps at 60 kg
        if (q.a > q.b) push(p.setsCount || 1, mk(q.b, toKg(q.a, q.ub, lineUnit), null));
        else push(1, mk(q.a, toKg(q.b, q.ub, lineUnit), null));
      } else if (q.ua === 'sets') push(q.a, mk(q.b, w, null));
      else if (isTime && !q.ub) push(q.a, mk(null, w, Math.round(q.b * (cardio ? 60 : 1))));
      else {
        const m = pairMeaning(q, { w, multi, x });
        const kg = m.kgRaw !== undefined ? toKg(m.kgRaw, null, lineUnit) : m.kg;
        push(m.sets === 1 && p.setsCount ? p.setsCount : m.sets, mk(m.reps, kg, null));
      }
    }
    if (!p.triples.length && !p.pairs.length) {
      const reps = [...p.xReps, ...p.reps];
      let bare = p.bare;
      let wb = w ?? carry;
      if (isTime) {
        for (const b of bare) push(1, mk(null, wb, Math.round(b.v * (cardio ? 60 : 1))));
        bare = [];
      } else if (wb === null && bare.length >= 2 && (bare[0].dec || bare[0].v > 30) && bare.slice(1).every((b) => b.v <= 30 && !b.dec)) {
        wb = toKg(bare[0].v, null, lineUnit);
        bare = bare.slice(1);
      }
      for (const b of bare) {
        if (b.v <= 50 && !b.dec) reps.push(b.v);
        else if (wb === null) wb = toKg(b.v, null, lineUnit);
      }
      if (p.setsCount && reps.length <= 1) push(p.setsCount, mk(reps[0] ?? null, wb));
      else if (reps.length) for (const r of reps) push(1, mk(r, wb, reps.length === 1 ? sec : null));
      else if (sec || km) push(1, mk(null, wb));
      else if (wb !== null && p.weight === null && !isTime && bare.length) push(1, mk(null, wb, null));
    }
    const lastKg = sets.slice(before).reverse().find((t) => t.kg !== null && t.reps !== null);
    if (p.weight !== null) carry = toKg(p.weight, p.weightUnit, lineUnit);
    else if (lastKg) carry = lastKg.kg;
    for (let i = before; i < sets.length; i++) {
      if (p.warm) sets[i].warmup = true;
      if (p.rpe !== null) sets[i].rpe = p.rpe;
      if (sets[i].kg === null && lineW !== null && !isTime && sets[i].reps !== null) sets[i].kg = lineW;
    }
  }
  // a weight-only line ("bench 60kg") still records one set
  if (!sets.length && lineW !== null) sets.push({ reps: null, kg: lineW, seconds: null });
  return { sets, words };
}

function cleanName(s) {
  return String(s || '').replace(/[([{].*$/, '').replace(/(?:\s+[x@])+[\s:=\-|,.#]*$/i, '').replace(/[\s:=\-|,.#@]+$/, '')
    .replace(/^[\s:=\-|,.#]+/, '').replace(/\s+/g, ' ').trim();
}
const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * Free text → structured sets. One exercise per line; many real formats per line:
 *   "Bench press 4x8 60kg", "bench 60x8, 60x8, 62.5x6", "Squat 3 sets of 5 @100", "squats 100kg 5 5 5", "pullups 3x10",
 *   "plank 3x60s", "running 20 min", "Incline DB press 3 x 10 x 22.5", "deadlift 140 x 3 x 3", "Squat: w 60x5, 100x5",
 *   "bench 135x5 lbs" (→ kg), lines with "-" or ":" separators, numbered/bulleted lists, "Bench press" + "60x8" on the next line.
 * → { exercises: [{ exerciseId|null, name, sets: [{ reps, kg, seconds, km?, warmup?, rpe? }], notes? }], unparsed: [lines] }
 * Bodyweight moves without a load get kg null. Unknown names are kept with exerciseId null (as long as sets were found).
 */
export function parseWorkoutText(text) {
  const exercises = [];
  const unparsed = []; // [lineIndex, text] so the output keeps the input order
  const pending = new Map(); // exercise entry → [lineIndex, text] (name-only unknown lines)
  let last = null;
  for (const [lineNo, raw] of String(text || '').split(/\r?\n/).entries()) {
    const original = raw.replace(/[×✕✖＊*]/g, 'x').replace(/[–—−]/g, '-').replace(/＠/g, '@').replace(/\t/g, ' ').trim();
    let line = original.replace(/^(?:[-•·▪►✓✔>]+\s*|\d{1,2}[.)]\s+)/, '').trim();
    if (!line) continue;
    let notes = [];
    line = line.replace(/\(\s*(w|wu|warm[\s-]?up)\s*\)/gi, ' w ').replace(/[([{]([^)\]}]*)[)\]}]/g, (m, t) => {
      if (/\d\s*(kg|lb|x|reps?|sets?|s\b|sec|min)/i.test(t)) return ` ${t} `; // "(10kg)" is part of the sets
      if (t.trim()) notes.push(t.trim());
      return ' ';
    });
    const lower = line.toLowerCase();
    const letters = lower.replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
    const hasSpec = /\d/.test(lower);
    const header = letters.length && letters.every((w) => HEADER_WORDS.has(w)) && !/\d\s*(x|kg|lb|reps|sets|s\b|min)/.test(lower);
    const plain = letters.filter((w) => !KEYWORDS.has(w));
    if (header || (plain.length && plain.every((w) => ['rest', 'break', 'pause'].includes(w)))) { unparsed.push([lineNo, original]); continue; }
    const idx = lower.search(/\d|@/);
    let namePart = idx < 0 ? line : line.slice(0, idx);
    let spec = idx < 0 ? '' : lower.slice(idx);
    let nameWarm = false;
    namePart = namePart.replace(/(?:^|\s)(w|wu|warm[\s-]?ups?)[\s:=\-]*$/i, () => { nameWarm = true; return ''; });
    let name = cleanName(namePart);
    let m = name ? matchCached(name) : null;
    const lineUnit = /(?<![a-z])(lbs?|pounds?)(?![a-z])/.test(lower) && !/(?<![a-z])(kgs?|kilos?)(?![a-z])/.test(lower) ? 'lb' : 'kg';
    if (!name && spec) {
      // name after the numbers: "3x10 pullups", "100kg squat 5x5"
      const probe = setsFromLine(spec, null, lineUnit);
      const nameWords = probe.words.filter((w) => !/^\d/.test(w));
      const guess = nameWords.join(' ');
      const gm = guess ? matchCached(guess) : null;
      if (guess && (gm || probe.sets.length)) {
        name = guess;
        m = gm;
        spec = spec.replace(new RegExp(`(?<![a-z])(${nameWords.map((w) => w.replace(/[^a-z']/g, '')).join('|')})(?![a-z])`, 'g'), ' ');
      }
    }
    const x = m ? m.exercise : null; // hint for reading the numbers (equipment, timed or not)
    const strong = !!(m && m.strong);
    const { sets, words } = spec ? setsFromLine(spec, x || (last && !name ? last.x : null), lineUnit) : { sets: [], words: [] };
    if (nameWarm && sets.length) sets[0].warmup = true;
    notes = [...notes, ...words.filter((w) => name.toLowerCase().indexOf(w) < 0)];
    if (!name) {
      if (last && sets.length) { last.entry.sets.push(...sets); continue; }
      unparsed.push([lineNo, original]);
      continue;
    }
    if (!sets.length && !strong) {
      if (hasSpec) { unparsed.push([lineNo, original]); continue; }
      // a bare unknown name may be followed by its sets on the next lines
      const entry = { exerciseId: null, name: capitalise(name), sets: [] };
      exercises.push(entry);
      pending.set(entry, [lineNo, original]);
      last = { entry, x };
      continue;
    }
    const id = strong ? x.id : null;
    const display = strong ? x.name : capitalise(name);
    if (last && ((id && last.entry.exerciseId === id) || (!id && !last.entry.exerciseId && last.entry.name.toLowerCase() === display.toLowerCase()))) {
      last.entry.sets.push(...sets);
      pending.delete(last.entry);
      if (notes.length) last.entry.notes = [last.entry.notes, notes.join(', ')].filter(Boolean).join('; ');
      continue;
    }
    const entry = { exerciseId: id, name: display, sets };
    if (notes.length) entry.notes = notes.join(', ');
    exercises.push(entry);
    last = { entry, x };
  }
  // unknown names that never got any sets are not exercises ("Felt great today")
  const kept = exercises.filter((e) => {
    if (pending.has(e) && !e.sets.length) { unparsed.push(pending.get(e)); return false; }
    return true;
  });
  return { exercises: kept, unparsed: unparsed.sort((a, b) => a[0] - b[0]).map((u) => u[1]) };
}

// ---------------------------------------------------------------- strength maths

/** Epley estimated one-rep max (kg, 0.1 kg). 1 rep → the weight itself; null beyond 12 reps or without a load. */
export function e1rm(kg, reps) {
  const k = num(kg);
  const r = num(reps);
  if (!(k > 0) || !(r >= 1) || r > 12) return null;
  return r === 1 ? r1(k) : r1(k * (1 + r / 30));
}

// Uncapped Epley used only to compare sessions of the same exercise (monotonic in load and reps).
const perfOf = (kg, reps) => (kg > 0 && reps > 0 ? kg * (1 + Math.min(reps, 20) / 30) : 0);

/** Volume of one workout: working sets (no warm-ups, no cardio), reps, tonnage (kg × reps) and sets per muscle. */
export function workoutVolume(workout) {
  const byMuscle = {};
  let sets = 0;
  let reps = 0;
  let tonnage = 0;
  let cardioMin = 0;
  for (const e of (workout && workout.exercises) || []) {
    const x = exOf(e);
    for (const s of (e.sets || []).filter(isWorkingSet)) {
      if (x && x.pattern === 'cardio') { cardioMin += (num(s.seconds) || 0) / 60; continue; }
      sets++;
      const rp = num(s.reps) || 0;
      reps += rp;
      tonnage += (num(s.kg) || 0) * rp;
      if (e.muscle === 'none') continue;
      if (!e.exerciseId && e.muscle && MUSCLE_LABELS[e.muscle]) {
        byMuscle[e.muscle] = (byMuscle[e.muscle] || 0) + 1;
        continue;
      }
      if (!x) {
        const cm = inferMuscleGroup(e.name);
        if (cm && MUSCLE_LABELS[cm]) byMuscle[cm] = (byMuscle[cm] || 0) + 1;
        continue;
      }
      for (const m of x.primary) byMuscle[m] = (byMuscle[m] || 0) + 1;
      for (const m of x.secondary) byMuscle[m] = (byMuscle[m] || 0) + 0.5;
    }
  }
  return { sets, reps, tonnage: Math.round(tonnage), byMuscle, cardioMin: Math.round(cardioMin) };
}

/**
 * Average hard sets per muscle per week over the last `weeks` weeks (rolling 7-day windows ending `today`).
 * Target band 10–20 sets/week (Schoenfeld et al. 2017 dose-response). → { byMuscle, targets, status, from, to, weeks }
 */
export function weeklyMuscleSets(workouts, { today, weeks = 1 } = {}) {
  const w = Math.max(1, Math.round(Number(weeks) || 1));
  const to = today || latestDate(workouts);
  const from = addDays(to, -7 * w + 1);
  const total = Object.fromEntries(MUSCLES.map((m) => [m, 0]));
  for (const wk of workouts || []) {
    if (!wk || wk.date < from || wk.date > to) continue;
    for (const [m, n] of Object.entries(workoutVolume(wk).byMuscle)) if (m in total) total[m] += n;
  }
  const byMuscle = {};
  const status = {};
  for (const m of MUSCLES) {
    byMuscle[m] = r1(total[m] / w);
    status[m] = byMuscle[m] < 10 ? 'low' : byMuscle[m] > 20 ? 'high' : 'ok';
  }
  return { byMuscle, targets: { min: 10, max: 20 }, status, from, to, weeks: w };
}

/** Per-exercise chronological sessions (working sets only). Key = exercise id or 'custom:<name>'. */
function histories(workouts, { to } = {}) {
  const map = new Map();
  for (const w of [...(workouts || [])].filter((w) => w && w.date && (!to || w.date <= to)).sort(byDate)) {
    for (const e of w.exercises || []) {
      const sets = (e.sets || []).filter(isWorkingSet);
      if (!sets.length) continue;
      const xi = idOf(e);
      const key = xi ? xi.id : `custom:${normName(e.name)}`;
      if (key === 'custom:') continue;
      const h = map.get(key) || map.set(key, {
        key, x: xi || exOf(e), exerciseId: xi ? xi.id : null, name: xi ? xi.name : capitalise(String(e.name).trim()), sessions: [],
      }).get(key);
      const lastS = h.sessions[h.sessions.length - 1];
      if (lastS && lastS.date === w.date) lastS.sets.push(...sets);
      else h.sessions.push({ date: w.date, sets: [...sets] });
    }
  }
  for (const h of map.values()) {
    for (const s of h.sessions) {
      s.perf = Math.max(0, ...s.sets.map((t) => perfOf(num(t.kg) || 0, num(t.reps) || 0)));
      s.e1rm = Math.max(0, ...s.sets.map((t) => e1rm(t.kg, t.reps) || 0)) || null;
      s.top = Math.max(0, ...s.sets.map((t) => num(t.kg) || 0)) || null;
      s.maxReps = Math.max(0, ...s.sets.map((t) => num(t.reps) || 0)) || null;
      s.maxSec = Math.max(0, ...s.sets.map((t) => num(t.seconds) || 0)) || null;
    }
  }
  return map;
}

/**
 * Best sets per exercise. → { [exerciseId | 'custom:<name>']: { exerciseId, name, e1rm, heaviest, mostReps, longest } }
 * each record { kg, reps, date, value } (longest: { seconds, date, value }); null when not applicable (e.g. bodyweight e1rm).
 * Ties keep the first date the record was reached.
 */
export function personalRecords(workouts) {
  const out = {};
  for (const h of histories(workouts).values()) {
    const rec = { exerciseId: h.exerciseId, name: h.name, e1rm: null, heaviest: null, mostReps: null, longest: null };
    for (const s of h.sessions) {
      for (const t of s.sets) {
        const kg = num(t.kg);
        const reps = num(t.reps);
        const sec = num(t.seconds);
        const v = e1rm(kg, reps);
        if (v && (!rec.e1rm || v > rec.e1rm.value)) rec.e1rm = { kg, reps, date: s.date, value: v };
        if (kg > 0 && (!rec.heaviest || kg > rec.heaviest.value || (kg === rec.heaviest.value && (reps || 0) > (rec.heaviest.reps || 0)))) {
          rec.heaviest = { kg, reps: reps ?? null, date: s.date, value: kg };
        }
        if (reps > 0 && (!rec.mostReps || reps > rec.mostReps.value || (reps === rec.mostReps.value && (kg || 0) > (rec.mostReps.kg || 0)))) {
          rec.mostReps = { kg: kg ?? null, reps, date: s.date, value: reps };
        }
        if (sec > 0 && (!rec.longest || sec > rec.longest.value)) rec.longest = { seconds: sec, date: s.date, value: sec };
      }
    }
    out[h.key] = rec;
  }
  return out;
}

/**
 * New bests in date order (skips each exercise's first session). kind: 'e1rm' | 'weight' | 'reps' | 'time'.
 * → [{ exerciseId, name, date, kind, value, previous, kg, reps, seconds }]
 */
export function prEvents(workouts, { from, to } = {}) {
  const out = [];
  for (const h of histories(workouts, { to }).values()) {
    const x = h.x;
    if (x && x.pattern === 'cardio') continue;
    let best = null;
    for (const s of h.sessions) {
      const cur = { e1rm: s.e1rm || 0, top: s.top || 0, reps: s.maxReps || 0, sec: s.maxSec || 0 };
      if (best && (!from || s.date >= from)) {
        const bestSet = (fn) => s.sets.reduce((b, t) => (fn(t) > fn(b) ? t : b), s.sets[0]);
        let ev = null;
        if (cur.e1rm > best.e1rm + 0.05 && best.e1rm > 0) {
          const t = bestSet((q) => e1rm(q.kg, q.reps) || 0);
          ev = { kind: 'e1rm', value: cur.e1rm, previous: best.e1rm, kg: num(t.kg), reps: num(t.reps), seconds: null };
        } else if (cur.top > best.top && best.top > 0) {
          const t = bestSet((q) => num(q.kg) || 0);
          ev = { kind: 'weight', value: cur.top, previous: best.top, kg: num(t.kg), reps: num(t.reps), seconds: null };
        } else if (!cur.top && !best.top && cur.reps > best.reps && best.reps > 0) {
          ev = { kind: 'reps', value: cur.reps, previous: best.reps, kg: null, reps: cur.reps, seconds: null };
        } else if (x && x.unit === 'time' && cur.sec > best.sec && best.sec > 0) {
          ev = { kind: 'time', value: cur.sec, previous: best.sec, kg: null, reps: null, seconds: cur.sec };
        }
        if (ev) out.push({ exerciseId: h.exerciseId, name: h.name, date: s.date, ...ev });
      }
      best = best ? {
        e1rm: Math.max(best.e1rm, cur.e1rm), top: Math.max(best.top, cur.top), reps: Math.max(best.reps, cur.reps), sec: Math.max(best.sec, cur.sec),
      } : cur;
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// ---------------------------------------------------------------- progression advice

/** Smallest sensible load jump: barbell/machine 2.5 kg upper, 5 kg lower compounds; dumbbells the next dumbbell up. */
export function nextLoad(x, kg) {
  const k = num(kg) || 0;
  const eq = x ? x.equipment : null;
  if (eq === 'dumbbell') {
    let next = k + (k < 10 ? 1 : 2);
    if (Math.abs(k / 2.5 - Math.round(k / 2.5)) < 1e-9) next = Math.ceil(next / 2.5 - 1e-9) * 2.5; // gyms with 2.5 kg steps
    return r2(next);
  }
  if (eq === 'kettlebell') return r2(k + 4);
  return r2(k + (x && isLowerBody(x) && x.compound ? 5 : 2.5));
}

/** About −10% for a lighter week, rounded down to a load that exists (2.5 kg steps; 1 kg for light dumbbells) and always lighter. */
function lighterLoad(x, top) {
  const step = x && x.equipment === 'dumbbell' && top <= 10 ? 1 : 2.5;
  let kg = Math.floor((top * 0.9) / step + 1e-9) * step;
  if (kg >= top) kg = top - step;
  return Math.max(step, r2(kg));
}

const HARDER = {
  knee_push_up: 'push_up', incline_push_up: 'push_up', push_up: 'decline_push_up', assisted_pull_up: 'pull_up', inverted_row: 'pull_up',
  chin_up: 'pull_up', bodyweight_squat: 'bulgarian_split_squat', bodyweight_lunge: 'bulgarian_split_squat', jump_squat: 'pistol_squat',
  lying_leg_raise: 'hanging_leg_raise', crunch: 'cable_crunch', bench_dip: 'dip', plank: 'ab_wheel', glute_bridge: 'hip_thrust',
  band_row: 'inverted_row', band_chest_press: 'push_up', single_leg_calf_raise: 'calf_raise', side_plank: 'pallof_press',
};
const VARIATION = {
  bench_press: 'incline_bench_press', squat: 'front_squat', deadlift: 'trap_bar_deadlift', ohp: 'db_shoulder_press', barbell_row: 'dumbbell_row',
  rdl: 'db_rdl', pull_up: 'chin_up', lat_pulldown: 'close_grip_pulldown', leg_press: 'hack_squat', hip_thrust: 'glute_bridge',
  incline_db_press: 'incline_bench_press', db_bench_press: 'bench_press', biceps_curl: 'hammer_curl', triceps_pushdown: 'overhead_triceps_extension',
  lateral_raise: 'cable_lateral_raise', dumbbell_row: 'seated_cable_row', seated_cable_row: 'chest_supported_row', leg_curl: 'seated_leg_curl',
  leg_extension: 'bulgarian_split_squat', face_pull: 'rear_delt_fly', db_shoulder_press: 'arnold_press', calf_raise: 'seated_calf_raise',
};
/** A sensible swap when a lift stalls: same main muscle and pattern, preferably different equipment. */
export function variationFor(x) {
  if (!x) return null;
  if (VARIATION[x.id]) return exerciseById(VARIATION[x.id]);
  const same = EXERCISES.filter((y) => y.id !== x.id && y.pattern === x.pattern && y.primary[0] === x.primary[0] && y.pattern !== 'cardio');
  return same.find((y) => y.equipment !== x.equipment) || same[0] || null;
}

const TONE = { increase: 'success', harder: 'success', add_reps: 'info', add_time: 'info', too_heavy: 'warn', stall: 'warn', regression: 'warn' };
const PRIORITY = { regression: 0, stall: 1, increase: 2, harder: 3, too_heavy: 4, add_reps: 5, add_time: 6 };

function adviseOne(h, today) {
  const x = h.x;
  const [lo, hi] = x ? x.reps : [8, 12];
  const n = h.sessions.length;
  const last = h.sessions[n - 1];
  const base = (reason, message, next, extra = {}) => ({
    exerciseId: h.exerciseId, name: h.name, message, next, reason, tone: TONE[reason], lastDate: last.date, sessions: n,
    last: { kg: last.top, reps: last.sets.map((t) => num(t.reps)).filter((v) => v !== null), seconds: last.maxSec }, ...extra,
  });
  const secs = last.sets.map((t) => num(t.seconds)).filter((v) => v > 0);
  const timed = (x && x.unit === 'time') || (!x && secs.length && !last.sets.some((t) => num(t.reps) > 0));
  if (timed) {
    if (!secs.length) return null;
    const min = Math.min(...secs);
    const harder = exerciseById(HARDER[h.exerciseId]);
    if (min >= hi) {
      return base('harder', `You held ${hi}+ s on every set — add 10–15 s per set${harder ? ` or try ${harder.name.toLowerCase()}` : ''}.`,
        { kg: null, reps: null, seconds: hi + 15 }, harder ? { harder: { exerciseId: harder.id, name: harder.name } } : {});
    }
    return base('add_time', `Build up to ${hi} s on every set — add about 5–10 s next time.`, { kg: null, reps: null, seconds: Math.min(hi, min + 10) });
  }
  const perf = h.sessions.map((s) => (s.top ? s.perf : s.maxReps || 0));
  let bestIdx = 0;
  perf.forEach((p, i) => { if (p > perf[bestIdx] + 1e-9) bestIdx = i; });
  const sinceBest = n - 1 - bestIdx;
  // stall: no new best e1RM in 3+ sessions and not climbing back right now (e.g. rebuilding reps after a weight jump)
  const climbing = n >= 2 && perf[n - 1] > perf[n - 2] + 1e-9;
  const stalled = n >= 4 && sinceBest >= 3 && !climbing;
  const best = h.sessions[bestIdx];
  const prev = perf.slice(Math.max(0, n - 4), n - 1);
  const prevBest = prev.length ? Math.max(...prev) : 0;
  const drop = prevBest > 0 ? 1 - perf[n - 1] / prevBest : 0;
  const variation = variationFor(x);
  const varExtra = variation ? { variation: { exerciseId: variation.id, name: variation.name } } : {};
  if (!last.top) {
    // bodyweight: progress reps, then make it harder
    const reps = last.sets.map((t) => num(t.reps)).filter((v) => v > 0);
    if (!reps.length) return null;
    const minR = Math.min(...reps);
    const harder = exerciseById(HARDER[h.exerciseId]);
    if (minR >= hi) {
      return base('harder', `You hit ${hi}+ reps on every set — make it harder: add a little weight (backpack or belt, 2.5–5 kg), ` +
        `slow the lowering to 3 seconds${harder ? `, or move to ${harder.name.toLowerCase()}` : ''}.`, { kg: null, reps: minR + 1 },
      harder ? { harder: { exerciseId: harder.id, name: harder.name } } : {});
    }
    if (stalled) {
      return base('stall', `Stuck around ${best.maxReps} reps for ${sinceBest} sessions — try a slower 3-second lowering, one extra set, ` +
        `or a few easier sets with a band or a bench for support.`, { kg: null, reps: Math.min(hi, (best.maxReps || minR) + 1) }, { ...varExtra, sinceBest });
    }
    return base('add_reps', `Add a rep where you can — once every set reaches ${hi}, make it harder.`, { kg: null, reps: Math.min(hi, minR + 1) });
  }
  const top = last.top;
  const topReps = last.sets.filter((t) => num(t.kg) === top).map((t) => num(t.reps) || 0);
  const minR = Math.min(...topReps);
  const bestSet = best.sets.reduce((b, t) => (perfOf(num(t.kg) || 0, num(t.reps) || 0) > perfOf(num(b.kg) || 0, num(b.reps) || 0) ? t : b), best.sets[0]);
  if (n >= 2 && drop >= 0.075) {
    const pct = Math.round(drop * 100);
    return base('regression', `Down about ${pct}% from your recent best. Repeat ${fmt(top)} kg next time; if it keeps slipping, look at sleep, ` +
      'food (protein and calories) and stress — or take a lighter week.', { kg: top, reps: lo });
  }
  if (minR >= hi) {
    const next = nextLoad(x, top);
    return base('increase', `All ${topReps.length} set${topReps.length > 1 ? 's' : ''} hit ${hi}+ reps at ${fmt(top)} kg — move up to ${fmt(next)} kg ` +
      `next time and build back up from ${lo} reps.`, { kg: next, reps: lo });
  }
  if (stalled) {
    const deload = lighterLoad(x, top);
    const bestText = `${fmt(num(bestSet.kg))} kg × ${num(bestSet.reps)} on ${dayText(best.date, today)}`;
    return base('stall', `No progress in your last ${sinceBest} sessions (best ${bestText}). ` +
      `Take a lighter week at ${fmt(deload)} kg (about −10%), then build back up` +
      `${variation ? ` — or switch to ${variation.name.toLowerCase()} for 3–4 weeks` : ''}.`,
    { kg: deload, reps: lo }, { ...varExtra, sinceBest, deloadKg: deload, best: { kg: num(bestSet.kg), reps: num(bestSet.reps), date: best.date } });
  }
  if (topReps.filter((r) => r < lo).length > topReps.length / 2) {
    const lighter = lighterLoad(x, top);
    return base('too_heavy', `Reps fell below ${lo} — stay at ${fmt(top)} kg until every set gets ${lo}+, or drop to ${fmt(lighter)} kg if form is slipping.`,
      { kg: minR < lo - 2 ? lighter : top, reps: lo });
  }
  return base('add_reps', `Stay at ${fmt(top)} kg and add a rep where you can — once every set reaches ${hi} reps, add weight.`,
    { kg: top, reps: Math.min(hi, minR + 1) });
}

/**
 * Double-progression coaching for every exercise trained in the last `days` (default 28) days.
 * → [{ exerciseId, name, message, next: { kg, reps, seconds? }, reason, tone, lastDate, sessions, last, variation?, harder? }]
 * reason: 'regression' | 'stall' | 'increase' | 'harder' | 'too_heavy' | 'add_reps' | 'add_time' (sorted in that order, then most recent).
 */
export function progressionAdvice(workouts, { today, days = 28 } = {}) {
  const to = today || latestDate(workouts);
  if (!to) return [];
  const from = addDays(to, -days + 1);
  const out = [];
  for (const h of histories(workouts, { to }).values()) {
    if (h.x && h.x.pattern === 'cardio') continue;
    if (h.sessions[h.sessions.length - 1].date < from) continue;
    const a = adviseOne(h, to);
    if (a) out.push(a);
  }
  return out.sort((a, b) => PRIORITY[a.reason] - PRIORITY[b.reason] || (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : 0));
}

// ---------------------------------------------------------------- splits & "what to train today"

const S = (options, sets, reps = null) => ({ options, sets, reps });
const PUSH = ['chest', 'front_delts', 'side_delts', 'triceps'];
const PULL = ['lats', 'upper_back', 'rear_delts', 'biceps', 'traps'];
const LEGS = ['quads', 'hamstrings', 'glutes', 'calves'];

/** Split templates. Each slot lists options in order of preference; the first one the user's equipment allows is used. */
export const SPLITS = {
  ppl: {
    key: 'ppl', name: 'Push · Pull · Legs', daysPerWeek: [3, 6], bestFor: '3 or 6 days a week; each muscle twice a week on 6 days.',
    days: [
      { key: 'push', title: 'Push day', muscles: PUSH, slots: [
        S(['bench_press', 'db_bench_press', 'smith_bench_press', 'chest_press_machine', 'push_up'], 4),
        S(['incline_db_press', 'incline_bench_press', 'smith_incline_press', 'decline_push_up'], 3),
        S(['ohp', 'db_shoulder_press', 'machine_shoulder_press', 'pike_push_up'], 3),
        S(['lateral_raise', 'cable_lateral_raise', 'band_lateral_raise'], 3),
        S(['triceps_pushdown', 'overhead_triceps_extension', 'db_overhead_extension', 'diamond_push_up', 'bench_dip'], 3),
        S(['cable_fly', 'pec_deck', 'db_fly', 'hindu_push_up'], 2)] },
      { key: 'pull', title: 'Pull day', muscles: PULL, slots: [
        S(['lat_pulldown', 'pull_up', 'assisted_pull_up', 'inverted_row'], 3),
        S(['barbell_row', 'dumbbell_row', 'seated_cable_row', 'band_row', 'inverted_row'], 4),
        S(['seated_cable_row', 'chest_supported_row', 'dumbbell_row', 'machine_row', 'band_row'], 3),
        S(['face_pull', 'rear_delt_fly', 'reverse_pec_deck', 'band_pull_apart'], 3),
        S(['biceps_curl', 'barbell_curl', 'cable_curl', 'band_curl', 'chin_up'], 3),
        S(['hammer_curl', 'db_shrug', 'superman'], 2)] },
      { key: 'legs', title: 'Leg day', muscles: LEGS, slots: [
        S(['squat', 'hack_squat', 'leg_press', 'goblet_squat', 'bodyweight_squat'], 4),
        S(['rdl', 'db_rdl', 'single_leg_rdl', 'glute_bridge'], 3),
        S(['leg_press', 'bulgarian_split_squat', 'lunge', 'bodyweight_lunge'], 3),
        S(['leg_curl', 'seated_leg_curl', 'nordic_curl', 'single_leg_rdl'], 3),
        S(['calf_raise', 'seated_calf_raise', 'single_leg_calf_raise'], 3),
        S(['hanging_leg_raise', 'cable_crunch', 'plank'], 3)] },
    ],
  },
  upper_lower: {
    key: 'upper_lower', name: 'Upper / Lower', daysPerWeek: [4, 4], bestFor: '4 days a week; every muscle twice a week.',
    days: [
      { key: 'upper', title: 'Upper body', muscles: [...PUSH, ...PULL], slots: [
        S(['bench_press', 'db_bench_press', 'chest_press_machine', 'push_up'], 4),
        S(['barbell_row', 'dumbbell_row', 'seated_cable_row', 'inverted_row', 'band_row'], 4),
        S(['ohp', 'db_shoulder_press', 'machine_shoulder_press', 'pike_push_up'], 3),
        S(['lat_pulldown', 'pull_up', 'chin_up', 'assisted_pull_up'], 3),
        S(['lateral_raise', 'cable_lateral_raise', 'face_pull', 'band_pull_apart'], 3),
        S(['biceps_curl', 'hammer_curl', 'triceps_pushdown', 'diamond_push_up'], 2)] },
      { key: 'lower', title: 'Lower body', muscles: [...LEGS, 'lower_back', 'abs'], slots: [
        S(['squat', 'leg_press', 'hack_squat', 'goblet_squat', 'bodyweight_squat'], 4),
        S(['rdl', 'db_rdl', 'single_leg_rdl', 'glute_bridge'], 3),
        S(['bulgarian_split_squat', 'lunge', 'leg_press', 'bodyweight_lunge'], 3),
        S(['leg_curl', 'seated_leg_curl', 'nordic_curl'], 3),
        S(['calf_raise', 'seated_calf_raise', 'single_leg_calf_raise'], 3),
        S(['plank', 'hanging_leg_raise', 'ab_wheel'], 3)] },
    ],
  },
  full_body: {
    key: 'full_body', name: 'Full body', daysPerWeek: [2, 3], bestFor: '2–3 days a week; great for beginners and busy weeks.',
    days: [
      { key: 'full_a', title: 'Full body A', muscles: ['quads', 'glutes', 'chest', 'upper_back', 'lats', 'side_delts'], slots: [
        S(['squat', 'goblet_squat', 'leg_press', 'bodyweight_squat'], 3),
        S(['bench_press', 'db_bench_press', 'push_up'], 3),
        S(['barbell_row', 'dumbbell_row', 'seated_cable_row', 'inverted_row', 'band_row'], 3),
        S(['leg_curl', 'single_leg_rdl', 'glute_bridge'], 2),
        S(['lateral_raise', 'cable_lateral_raise', 'band_lateral_raise', 'pike_push_up'], 2),
        S(['plank', 'dead_bug'], 2)] },
      { key: 'full_b', title: 'Full body B', muscles: ['hamstrings', 'glutes', 'front_delts', 'lats', 'biceps', 'triceps'], slots: [
        S(['deadlift', 'rdl', 'db_rdl', 'kettlebell_swing', 'glute_bridge'], 3),
        S(['ohp', 'db_shoulder_press', 'pike_push_up'], 3),
        S(['lat_pulldown', 'pull_up', 'assisted_pull_up', 'inverted_row'], 3),
        S(['lunge', 'bulgarian_split_squat', 'bodyweight_lunge'], 2),
        S(['biceps_curl', 'hammer_curl', 'band_curl'], 2),
        S(['triceps_pushdown', 'db_overhead_extension', 'diamond_push_up', 'bench_dip'], 2)] },
      { key: 'full_c', title: 'Full body C', muscles: ['quads', 'glutes', 'chest', 'upper_back', 'rear_delts', 'abs'], slots: [
        S(['leg_press', 'front_squat', 'goblet_squat', 'bulgarian_split_squat', 'bodyweight_squat'], 3),
        S(['incline_db_press', 'incline_bench_press', 'decline_push_up'], 3),
        S(['seated_cable_row', 'chest_supported_row', 'dumbbell_row', 'inverted_row'], 3),
        S(['hip_thrust', 'glute_bridge', 'single_leg_rdl'], 3),
        S(['face_pull', 'rear_delt_fly', 'band_pull_apart'], 2),
        S(['hanging_leg_raise', 'lying_leg_raise', 'crunch'], 2)] },
    ],
  },
  bro: {
    key: 'bro', name: 'Body-part split', daysPerWeek: [5, 5], bestFor: '5 days a week; one muscle group per day.',
    days: [
      { key: 'chest', title: 'Chest day', muscles: ['chest'], slots: [
        S(['bench_press', 'db_bench_press', 'smith_bench_press', 'push_up'], 4),
        S(['incline_db_press', 'incline_bench_press', 'smith_incline_press', 'decline_push_up'], 3),
        S(['chest_press_machine', 'dip', 'decline_db_press', 'hindu_push_up'], 3),
        S(['cable_fly', 'db_fly', 'incline_db_fly'], 3),
        S(['pec_deck', 'incline_db_fly', 'push_up'], 2)] },
      { key: 'back', title: 'Back day', muscles: ['lats', 'upper_back', 'traps', 'lower_back'], slots: [
        S(['deadlift', 'rack_pull', 'trap_bar_deadlift', 'superman'], 3),
        S(['pull_up', 'lat_pulldown', 'assisted_pull_up', 'inverted_row'], 3),
        S(['barbell_row', 't_bar_row', 'dumbbell_row', 'band_row'], 3),
        S(['seated_cable_row', 'machine_row', 'chest_supported_row', 'dumbbell_row'], 3),
        S(['straight_arm_pulldown', 'db_pullover'], 2),
        S(['back_extension', 'superman'], 2)] },
      { key: 'shoulders', title: 'Shoulder day', muscles: ['front_delts', 'side_delts', 'rear_delts', 'traps'], slots: [
        S(['ohp', 'db_shoulder_press', 'machine_shoulder_press', 'pike_push_up'], 4),
        S(['lateral_raise', 'cable_lateral_raise', 'band_lateral_raise'], 4),
        S(['arnold_press', 'landmine_press', 'front_raise'], 3),
        S(['rear_delt_fly', 'reverse_pec_deck', 'face_pull', 'band_pull_apart'], 3),
        S(['shrug', 'db_shrug'], 3)] },
      { key: 'legs', title: 'Leg day', muscles: LEGS, slots: [
        S(['squat', 'hack_squat', 'goblet_squat', 'bodyweight_squat'], 4),
        S(['leg_press', 'bulgarian_split_squat', 'lunge', 'bodyweight_lunge'], 3),
        S(['rdl', 'db_rdl', 'single_leg_rdl', 'glute_bridge'], 3),
        S(['leg_extension', 'step_up', 'jump_squat'], 3),
        S(['leg_curl', 'seated_leg_curl', 'nordic_curl'], 3),
        S(['calf_raise', 'seated_calf_raise', 'single_leg_calf_raise'], 3)] },
      { key: 'arms', title: 'Arm day', muscles: ['biceps', 'triceps', 'forearms'], slots: [
        S(['barbell_curl', 'ez_bar_curl', 'biceps_curl', 'band_curl'], 3),
        S(['close_grip_bench', 'skull_crusher', 'diamond_push_up', 'bench_dip'], 3),
        S(['hammer_curl', 'incline_db_curl', 'chin_up'], 3),
        S(['triceps_pushdown', 'overhead_triceps_extension', 'db_overhead_extension', 'band_pushdown'], 3),
        S(['preacher_curl', 'cable_curl', 'concentration_curl'], 2),
        S(['wrist_curl', 'reverse_curl', 'dead_hang'], 2)] },
    ],
  },
};

/** Split for a profile: explicit choice, else by days per week (≤3 full body, 4 upper/lower, 5–6 push/pull/legs). */
export function splitFor({ split, daysPerWeek } = {}) {
  if (SPLITS[split]) return SPLITS[split];
  const d = Number(daysPerWeek) || 3;
  return d <= 3 ? SPLITS.full_body : d === 4 ? SPLITS.upper_lower : SPLITS.ppl;
}

function classifyDay(workout, split) {
  const v = workoutVolume(workout).byMuscle;
  const total = Object.values(v).reduce((a, b) => a + b, 0);
  if (total < 2) return null;
  const ids = new Set((workout.exercises || []).map((e) => (exOf(e) || {}).id).filter(Boolean));
  let best = null;
  for (const d of split.days) {
    const overlap = d.muscles.reduce((a, m) => a + (v[m] || 0), 0) / total;
    const exHits = d.slots.reduce((a, s) => a + (s.options.some((o) => ids.has(o)) ? 1 : 0), 0);
    const score = overlap + 0.05 * exHits;
    if (!best || score > best.score) best = { day: d, score };
  }
  return best && best.score >= 0.4 ? best.day : null;
}

const LEG_HEAVY = new Set(['quads', 'hamstrings', 'glutes', 'lower_back']);
/** Days since each muscle last got ≥ 2 sets, and whether it is recovered (48 h; 72 h after ≥ 6 heavy leg sets). */
function muscleRecovery(workouts, today) {
  const out = {};
  for (const w of [...(workouts || [])].filter((w) => w && w.date && w.date <= today).sort(byDate)) {
    for (const [m, n] of Object.entries(workoutVolume(w).byMuscle)) {
      if (n >= 2) out[m] = { date: w.date, sets: n };
    }
  }
  const res = {};
  for (const m of MUSCLES) {
    const o = out[m];
    if (!o) { res[m] = { daysSince: null, recovered: true }; continue; }
    const daysSince = diffDays(o.date, today);
    const need = LEG_HEAVY.has(m) && o.sets >= 6 ? 3 : 2;
    res[m] = { daysSince, recovered: daysSince >= need, sets: o.sets };
  }
  return res;
}

const rel = (days) => (days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`);
const repText = (x, reps) => {
  const [lo, hi] = reps || x.reps;
  if (x.unit === 'time') return `${lo}${DASH}${hi} ${x.pattern === 'cardio' ? 'min' : 's'}`;
  return `${lo}${DASH}${hi}`;
};

/**
 * What to train next. Picks the next day of the split after the last recognisable session, skipping days whose main
 * muscles haven't had ~48–72 h to recover; filters by equipment ('gym' | 'home' | 'bodyweight' | [..]); 4–6 exercises
 * with sets × rep range and a suggested load from the user's history (null when new or bodyweight).
 * → { title, muscles, exercises: [{ exerciseId, name, sets, reps: '8–10', kg|null, last, note }], reason, dayKey, split, rest }
 */
export function suggestWorkout(workouts, { split, daysPerWeek, equipment, today } = {}) {
  const to = today || latestDate(workouts) || '2000-01-01';
  const sp = splitFor({ split, daysPerWeek });
  const allowed = new Set(equipmentList(equipment));
  const past = (workouts || []).filter((w) => w && w.date && w.date <= to && isTrainingSession(w)).sort(byDate);
  const rec = muscleRecovery(past, to);
  let lastDay = null;
  let lastW = null;
  for (let i = past.length - 1; i >= 0 && !lastDay; i--) {
    lastDay = classifyDay(past[i], sp);
    if (lastDay) lastW = past[i];
  }
  const startIdx = lastDay ? (sp.days.indexOf(lastDay) + 1) % sp.days.length : 0;
  const order = sp.days.map((_, i) => sp.days[(startIdx + i) % sp.days.length]);
  const readiness = (d) => d.muscles.filter((m) => rec[m].recovered).length / d.muscles.length;
  const day = order.find((d) => readiness(d) >= 0.75);
  const weekStart = startOfWeek(to);
  const weekSessions = new Set(past.filter((w) => w.date >= weekStart).map((w) => w.date)).size;
  const hist = histories(past, { to });
  if (!day) {
    const tired = MUSCLES.filter((m) => !rec[m].recovered && rec[m].daysSince !== null);
    const named = tired.slice(0, 4).map(muscleText);
    const who = tired.length > 4 ? `${named.join(', ')} and more` : listText(named);
    const were = tired.length > 1 || PLURAL_MUSCLES.has(tired[0]) ? 'were' : 'was';
    const pick = (id, sets, reps) => {
      const x = exerciseById(id);
      return { exerciseId: id, name: x.name, sets, reps: reps || repText(x), kg: null, last: null, note: '' };
    };
    return {
      title: 'Rest or active recovery', muscles: [], dayKey: 'rest', split: sp.key, rest: true,
      exercises: [pick('walking', 1, `30${DASH}45 min`), pick('plank', 2), pick('dead_bug', 2), pick('yoga', 1, `10${DASH}15 min`)],
      reason: `Your ${who} ${were} trained in the last ` +
        '48 h — muscles usually need about 48–72 h between hard sessions. An easy walk and some core work today; train again tomorrow.',
    };
  }
  const recentCount = (id) => {
    const h = hist.get(id);
    return h ? h.sessions.filter((s) => diffDays(s.date, to) <= 56).length : 0;
  };
  const chosen = [];
  for (const slot of day.slots) {
    const opts = slot.options.map(exerciseById).filter((x) => x && allowed.has(x.equipment) && !chosen.some((c) => c.x.id === x.id));
    if (!opts.length) continue;
    const used = opts.filter((x) => recentCount(x.id) > 0).sort((a, b) => recentCount(b.id) - recentCount(a.id));
    chosen.push({ x: used[0] || opts[0], slot });
    if (chosen.length >= 6) break;
  }
  if (chosen.length < 4) {
    const extra = EXERCISES.filter((x) => allowed.has(x.equipment) && x.pattern !== 'cardio' && x.primary.some((m) => day.muscles.includes(m)) &&
      !chosen.some((c) => c.x.id === x.id)).sort((a, b) => Number(b.compound) - Number(a.compound));
    for (const x of extra) {
      if (chosen.length >= 4) break;
      chosen.push({ x, slot: S([x.id], 3) });
    }
  }
  const exercises = chosen.map(({ x, slot }) => {
    const h = hist.get(x.id);
    let kg = null;
    let last = null;
    let note = 'New for you — start light and stop with 2–3 reps in the tank.';
    if (h) {
      const ls = h.sessions[h.sessions.length - 1];
      const reps = ls.sets.map((t) => num(t.reps)).filter((v) => v > 0);
      last = ls.top ? `${fmt(ls.top)} kg × ${reps.join(', ')}` : reps.length ? `${reps.join(', ')} reps` : ls.maxSec ? `${ls.maxSec} s` : null;
      const adv = adviseOne(h, to);
      kg = adv && adv.next && adv.next.kg > 0 ? adv.next.kg : ls.top || null;
      note = adv ? adv.message : '';
    } else if (x.equipment === 'bodyweight') note = 'Bodyweight — stop 1–2 reps before failure.';
    if (x.equipment === 'bodyweight' && !(h && h.sessions[h.sessions.length - 1].top)) kg = null;
    return { exerciseId: x.id, name: x.name, sets: slot.sets, reps: repText(x, slot.reps), kg, last, note };
  });
  const parts = [];
  if (lastDay && lastW) parts.push(`Last session: ${lastDay.title.toLowerCase()} (${rel(diffDays(lastW.date, to))}).`);
  else parts.push(`No recent sessions logged — starting ${sp.name} from the top.`);
  const ds = day.muscles.map((m) => rec[m].daysSince).filter((v) => v !== null);
  parts.push(ds.length ? `${day.title} muscles last worked ${rel(Math.min(...ds))} — recovered (48–72 h rule).` : `${day.title} muscles are fresh.`);
  if (day !== order[0]) parts.push(`Skipped ${order[0].title.toLowerCase()} because those muscles are still recovering.`);
  if (allowed.size < 8) parts.push(allowed.size === 1 ? 'Bodyweight-only moves.' : 'Using home equipment (dumbbells, bands, kettlebell, bodyweight).');
  const target = Number(daysPerWeek) || 0;
  if (target && weekSessions >= target) {
    parts.push(`You've already done ${weekSessions} sessions this week (goal ${target}) — this one is optional; rest is fine too.`);
  }
  if (past.some((w) => w.date === to)) parts.push('You trained today already — this is for your next session.');
  return { title: day.title, muscles: day.muscles, exercises, reason: parts.join(' '), dayKey: day.key, split: sp.key, rest: false };
}

// ---------------------------------------------------------------- analysis

/**
 * Training overview. → { sessionsThisWeek, streakWeeks, consistency: { weeks: [4 counts, oldest→newest], perWeek, target, pct, activeDays },
 *   balance: { pushPull: { push, pull, ratio, status }, upperLower: { upper, lower, ratio, status } }, stalls, prs, regressions,
 *   weeklySets, notes, lastWorkout }
 * consistency.weeks are calendar weeks (Mon–Sun) like the streak and "This week" — the last one is this week so far —
 * while perWeek averages the last 28 days (a part-done week doesn't drag it down).
 * status: 'balanced' | 'more_push' | 'more_pull' | 'more_upper' | 'more_lower' | 'no_data'. Sessions = distinct training days.
 */
export function analyzeTraining(workouts, { today, daysPerWeek } = {}) {
  const to = today || latestDate(workouts);
  const all = (workouts || []).filter((w) => w && w.date && w.date <= to);
  const train = all.filter(isTrainingSession);
  const days = (from, until = to) => new Set(train.filter((w) => w.date >= from && w.date <= until).map((w) => w.date)).size;
  const weekStart = startOfWeek(to);
  const sessionsThisWeek = days(weekStart);
  let streakWeeks = 0;
  let ws = sessionsThisWeek ? weekStart : addDays(weekStart, -7);
  for (let i = 0; i < 520; i++) {
    if (!days(ws, addDays(ws, 6))) break;
    streakWeeks++;
    ws = addDays(ws, -7);
  }
  const weeks = [3, 2, 1, 0].map((k) => days(addDays(weekStart, -7 * k), k ? addDays(weekStart, 6 - 7 * k) : to));
  const activeDays = days(addDays(to, -27));
  const perWeek = r1(activeDays / 4);
  const target = Number(daysPerWeek) || null;
  const consistency = { weeks, perWeek, target, pct: target ? Math.round(Math.min(1, perWeek / target) * 100) : null, activeDays };
  const from4 = addDays(to, -27);
  const sides = { push: 0, pull: 0, legs: 0, core: 0 };
  for (const w of train.filter((w) => w.date >= from4)) {
    for (const e of w.exercises || []) {
      const x = exOf(e);
      const region = regionOf(x);
      if (!region || region === 'cardio') continue;
      sides[region] += (e.sets || []).filter(isWorkingSet).length;
    }
  }
  const ratio = (a, b) => (b ? r2(a / b) : null);
  const pp = ratio(sides.push, sides.pull);
  const upper = sides.push + sides.pull;
  const ul = ratio(upper, sides.legs);
  const pushPull = { push: sides.push, pull: sides.pull, ratio: pp,
    status: sides.push + sides.pull < 6 ? 'no_data' : !sides.pull || pp > 1.5 ? 'more_push' : pp < 0.67 ? 'more_pull' : 'balanced' };
  const upperLower = { upper, lower: sides.legs, ratio: ul,
    status: upper + sides.legs < 6 ? 'no_data' : !sides.legs || ul > 2.5 ? 'more_upper' : ul < 0.67 ? 'more_lower' : 'balanced' };
  const advice = progressionAdvice(all, { today: to });
  const stalls = advice.filter((a) => a.reason === 'stall').map((a) => ({ exerciseId: a.exerciseId, name: a.name, message: a.message, next: a.next,
    lastDate: a.lastDate, sessions: a.sessions, sinceBest: a.sinceBest, deloadKg: a.deloadKg ?? null, variation: a.variation || null, best: a.best || null }));
  const regressions = advice.filter((a) => a.reason === 'regression').map((a) => ({ exerciseId: a.exerciseId, name: a.name, message: a.message }));
  const prs = prEvents(all, { from: from4, to }).slice(0, 10);
  const weeklySets = weeklyMuscleSets(all, { today: to, weeks: 2 });
  const lastW = [...train].sort(byDate).pop() || null;
  const notes = [];
  if (!train.length) notes.push('No workouts logged yet — log your first session to start tracking progress.');
  else {
    if (target) {
      notes.push(!sessionsThisWeek ? `This week: none yet — ${target} planned.`
        : sessionsThisWeek >= target ? `This week: ${sessionsThisWeek} of ${target} sessions — goal reached.`
          : `This week: ${sessionsThisWeek} of ${target} sessions so far.`);
    }
    if (!days(addDays(to, -6))) notes.push(`No training in the last 7 days — even a 30-minute full-body session keeps the habit alive.`);
    notes.push(`Averaging ${perWeek} sessions a week over the last 4 weeks.`);
    if (pushPull.status === 'more_push') {
      notes.push(`You're doing ${pp ? `${pp}×` : 'far'} more pushing than pulling — add rows, pulldowns or face pulls to keep shoulders healthy.`);
    }
    if (pushPull.status === 'more_pull') notes.push('Much more pulling than pushing — add a pressing movement (bench, push-ups or overhead press).');
    if (upperLower.status === 'more_upper') {
      notes.push(`Legs got ${sides.legs} sets vs ${upper} for upper body in 4 weeks — add a leg day or squats/RDLs to your sessions.`);
    }
    if (upperLower.status === 'more_lower') notes.push('Upper body is getting far less work than legs — add a push and a pull movement.');
    const recentSessions = days(addDays(to, -13));
    if (recentSessions >= 2) {
      const major = ['chest', 'lats', 'upper_back', 'quads', 'hamstrings', 'glutes', 'side_delts'];
      const low = major.filter((m) => weeklySets.byMuscle[m] < 10).sort((a, b) => weeklySets.byMuscle[a] - weeklySets.byMuscle[b]).slice(0, 2);
      for (const m of low) {
        const n = Math.round(weeklySets.byMuscle[m]);
        notes.push(n ? `Your ${muscleText(m)} ${verbFor(m, 'gets', 'get')} about ${n} hard sets a week — 10–20 is the sweet spot for growth (Schoenfeld 2017).`
          : `Your ${muscleText(m)} ${verbFor(m, "isn't", "aren't")} getting any hard sets yet — 10–20 a week is the sweet spot for growth ` +
            '(Schoenfeld 2017).');
      }
      const high = MUSCLES.filter((m) => weeklySets.byMuscle[m] > 24).slice(0, 1);
      for (const m of high) {
        const n = Math.round(weeklySets.byMuscle[m]);
        notes.push(`Your ${muscleText(m)} ${verbFor(m, 'is', 'are')} at about ${n} sets a week — more than 20 rarely adds much; watch recovery.`);
      }
    }
    for (const s of stalls.slice(0, 2)) {
      notes.push(`${s.name}: no progress in ${s.sinceBest} sessions — try a lighter week${s.deloadKg ? ` at ${fmt(s.deloadKg)} kg` : ''}` +
        `${s.variation ? ` or switch to ${s.variation.name.toLowerCase()} for a few weeks` : ''}.`);
    }
    if (stalls.length >= 3) notes.push('Several lifts stalled at once — a classic sign you need a lighter (deload) week.');
    for (const r of regressions.slice(0, 1)) notes.push(`${r.name} dropped vs your recent best — check sleep, food and stress.`);
    for (const p of prs.slice(0, 2)) {
      const on = dayText(p.date, to);
      notes.push(p.kind === 'e1rm' ? `New best: ${p.name} ${fmt(p.kg)} kg × ${p.reps} (estimated max ${Math.round(p.value)} kg) on ${on}.`
        : p.kind === 'weight' ? `Heaviest ever: ${p.name} ${fmt(p.value)} kg on ${on}.`
          : p.kind === 'reps' ? `Rep record: ${p.name} ${p.value} reps on ${on}.` : `Longest hold: ${p.name} ${p.value} s on ${on}.`);
    }
  }
  return {
    sessionsThisWeek, streakWeeks, consistency, balance: { pushPull, upperLower }, stalls, prs, regressions, weeklySets, notes,
    lastWorkout: lastW ? { date: lastW.date, title: lastW.title || null, daysAgo: diffDays(lastW.date, to) } : null,
  };
}
