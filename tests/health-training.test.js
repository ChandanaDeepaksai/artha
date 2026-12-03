// Health training & body engine: exercise library, workout parser, strength maths, progression, splits, weight trend,
// adaptive TDEE, medicine schedule and the weekly insights.
import { eq, ok, near } from './assert.js';
import { addDays } from '../public/js/lib/dates.js';
import {
  MUSCLES, EXERCISES, EQUIPMENT_SETS, findExercise, matchExercise, exerciseById,
} from '../public/health/js/core/exercises.js';
import {
  parseWorkoutText, e1rm, workoutVolume, weeklyMuscleSets, personalRecords, prEvents, progressionAdvice, SPLITS, splitFor,
  suggestWorkout, analyzeTraining, nextLoad,
} from '../public/health/js/core/workouts.js';
import { trend, dailyWeights, weightStats, adaptiveTdee } from '../public/health/js/core/weight.js';
import {
  dosesForDate, doseStatus, adherence, refillInfo, nextDose, reminderSchedule, foodTimingWarnings,
} from '../public/health/js/core/meds.js';
import { healthScore, weeklyReport, weekendGap, restingHrChange, mostMissedDose } from '../public/health/js/core/insights.js';

const TODAY = '2026-11-30'; // a Monday
const set = (reps, kg = null, seconds = null) => ({ reps, kg, seconds });
const sets = (n, reps, kg = null) => Array.from({ length: n }, () => set(reps, kg));
const ex = (exerciseId, s) => ({ exerciseId, name: exerciseId, sets: s });
const wo = (date, exercises, extra = {}) => ({ id: `w-${date}-${exercises.map((e) => e.exerciseId).join('')}`, date, exercises, ...extra });
const one = (text) => parseWorkoutText(text).exercises[0];
const REQUIRED = ['bench_press', 'incline_db_press', 'ohp', 'lateral_raise', 'triceps_pushdown', 'pull_up', 'barbell_row', 'lat_pulldown', 'face_pull',
  'biceps_curl', 'squat', 'rdl', 'leg_press', 'leg_curl', 'calf_raise', 'deadlift', 'plank', 'push_up', 'dumbbell_row', 'hip_thrust'];

const tests = [
  // ---------------------------------------------------------------- exercise library
  { name: 'exercise library: ≥ 100 valid entries with every required id', fn() {
    ok(EXERCISES.length >= 100, `only ${EXERCISES.length}`);
    eq(new Set(EXERCISES.map((x) => x.id)).size, EXERCISES.length, 'ids are unique');
    for (const id of REQUIRED) ok(exerciseById(id), `missing ${id}`);
    const equipment = new Set(EQUIPMENT_SETS.gym);
    const patterns = new Set(['push', 'pull', 'squat', 'hinge', 'lunge', 'core', 'carry', 'isolation', 'cardio']);
    for (const x of EXERCISES) {
      ok(x.primary.length && [...x.primary, ...x.secondary].every((m) => MUSCLES.includes(m)), `${x.id} muscles`);
      ok(equipment.has(x.equipment) && patterns.has(x.pattern) && ['reps', 'time', 'distance'].includes(x.unit), `${x.id} enums`);
      ok(x.reps.length === 2 && x.reps[0] <= x.reps[1] && typeof x.compound === 'boolean' && Array.isArray(x.aliases), `${x.id} shape`);
    }
  } },
  { name: 'findExercise understands gym slang, plurals and typos', fn() {
    const cases = { bench: 'bench_press', 'db press': 'db_bench_press', ohp: 'ohp', rdl: 'rdl', 'lat pull down': 'lat_pulldown', 'pec dec': 'pec_deck',
      'smith squat': 'smith_squat', 'skull crushers': 'skull_crusher', 'hammer curl': 'hammer_curl', 'bb row': 'barbell_row', 'db row': 'dumbbell_row',
      pullups: 'pull_up', 'Pull-ups': 'pull_up', 'tricep pushdown': 'triceps_pushdown', squads: 'squat', 'romainian deadlift': 'rdl', dand: 'hindu_push_up',
      'cable leg curl': 'leg_curl', 'incline DB press': 'incline_db_press', 'military press': 'ohp' };
    for (const [q, id] of Object.entries(cases)) eq((findExercise(q) || {}).id, id, q);
    eq(findExercise('chest day'), null);
    eq(findExercise('Felt great today'), null);
    eq(findExercise(''), null);
  } },
  { name: 'matchExercise separates the same lift from a close variant', fn() {
    const a = matchExercise('flat barbell bench press');
    eq([a.exercise.id, a.strong], ['bench_press', true]);
    const b = matchExercise('Zercher squat');
    eq([b.exercise.id, b.strong], ['squat', false], 'variant → weak match');
  } },

  // ---------------------------------------------------------------- parser
  { name: 'parser: "Bench press 4x8 60kg" and "bench 60x8, 60x8, 62.5x6"', fn() {
    eq(parseWorkoutText('Bench press 4x8 60kg'),
      { exercises: [{ exerciseId: 'bench_press', name: 'Barbell bench press', sets: sets(4, 8, 60) }], unparsed: [] });
    eq(one('bench 60x8, 60x8, 62.5x6').sets, [set(8, 60), set(8, 60), set(6, 62.5)]);
    eq(one('squat 100x5,100x5,105x3').sets, [set(5, 100), set(5, 100), set(3, 105)]);
  } },
  { name: 'parser: "3 sets of 5 @100", "100kg 5 5 5", bare load and reps-then-sets wording', fn() {
    eq(one('Squat 3 sets of 5 @100').sets, sets(3, 5, 100));
    eq(one('squats 100kg 5 5 5').sets, sets(3, 5, 100));
    eq(one('squats 100 5 5 5').sets, sets(3, 5, 100));
    eq(one('Squat 5 reps x 3 sets 100kg').sets, sets(3, 5, 100));
    eq(one('bench 60 4x8').sets, sets(4, 8, 60));
    eq(one('Bench press: 60kg x 8, 8, 6').sets, [set(8, 60), set(8, 60), set(6, 60)], 'load carries to later sets');
  } },
  { name: 'parser: bodyweight, timed and cardio lines', fn() {
    const p = one('pullups 3x10');
    eq([p.exerciseId, p.sets], ['pull_up', sets(3, 10, null)]);
    eq(one('plank 3x60s').sets, [set(null, null, 60), set(null, null, 60), set(null, null, 60)]);
    eq(one('plank 3 x 1 min').sets[0], set(null, null, 60));
    eq(one('plank 1:30').sets, [set(null, null, 90)]);
    eq(one('running 20 min').sets, [set(null, null, 1200)]);
    eq(one('run 5 km 30 min').sets, [{ reps: null, kg: null, seconds: 1800, km: 5 }]);
    eq(one('pull ups 3x8 +10kg').sets, sets(3, 8, 10), 'weighted pull-ups');
    eq(one('dips 10x8, 10x8').sets, sets(2, 8, 10), 'two load × reps pairs, not 20 sets');
  } },
  { name: 'parser: triples "3 x 10 x 22.5" (sets × reps × kg) and "140 x 3 x 3" (kg × reps × sets)', fn() {
    const a = one('Incline DB press 3 x 10 x 22.5');
    eq([a.exerciseId, a.sets], ['incline_db_press', sets(3, 10, 22.5)]);
    eq(one('deadlift 140 x 3 x 3').sets, sets(3, 3, 140));
    eq(one('Squat 140kg x 3 x 3').sets, sets(3, 3, 140));
    eq(one('bench 4 x 8 x 60').sets, sets(4, 8, 60));
  } },
  { name: 'parser: "-" / ":" separators, numbered and bulleted lists, rep ranges, RPE', fn() {
    eq(one('Bench press - 4x8 - 60kg').sets, sets(4, 8, 60));
    eq(one('Squat: 3x5 @ 100 kg').sets, sets(3, 5, 100));
    eq(one('Bench — 4×8 — 60 kg').sets, sets(4, 8, 60));
    const list = parseWorkoutText('1. OHP 5x5 40kg\n- Squat 3x5 100\n• lat pull down 4x10 45kg');
    eq(list.exercises.map((e) => [e.exerciseId, e.sets.length, e.sets[0].kg]), [['ohp', 5, 40], ['squat', 3, 100], ['lat_pulldown', 4, 45]]);
    eq(one('Squat 3x8-10 @ 80').sets, sets(3, 8, 80));
    eq(one('Bench 100x5 @8').sets, [{ reps: 5, kg: 100, seconds: null, rpe: 8 }], '@8 after a load is RPE');
    eq(one('Bicep curls 3 x 12 (10kg)').sets, sets(3, 12, 10), 'load inside brackets');
  } },
  { name: 'parser: pounds are converted to kg', fn() {
    eq(one('bench 135x5, 135x5, 145x3 lbs').sets, [set(5, 61.2), set(5, 61.2), set(3, 65.8)]);
    eq(one('squat 3x5 @ 225 lbs').sets, sets(3, 5, 102.1));
    eq(one('Bench 135 lb x 5').sets, [set(5, 61.2)]);
  } },
  { name: 'parser: warm-up markers "w" are kept but excluded from volume', fn() {
    const a = one('squat w 60x5, 100x5, 100x5');
    eq(a.sets, [{ reps: 5, kg: 60, seconds: null, warmup: true }, set(5, 100), set(5, 100)]);
    eq(one('squat 60x5w, 100x5').sets[0].warmup, true);
    eq(one('Squat warmup 60x5, 100x5').sets.map((s) => !!s.warmup), [true, false]);
    eq(workoutVolume({ exercises: [a] }).sets, 2);
  } },
  { name: 'parser: unknown names are kept, chatter and headers are unparsed, continuation lines merge', fn() {
    const r = parseWorkoutText('Day 1 - Push\nZercher squat 3x8 60kg\nFelt great today\nBench press\n60x8\n60x8\nRest 2 min\nbench 62.5x6\n3x10 pullups');
    eq(r.unparsed, ['Day 1 - Push', 'Felt great today', 'Rest 2 min']);
    eq(r.exercises.map((e) => [e.exerciseId, e.name, e.sets.length]),
      [[null, 'Zercher squat', 3], ['bench_press', 'Barbell bench press', 3], ['pull_up', 'Pull-up', 3]]);
    eq(r.exercises[1].sets[2], set(6, 62.5));
    eq(one('Squat 5x5 (felt heavy)').notes, 'felt heavy');
  } },

  // ---------------------------------------------------------------- strength maths
  { name: 'e1rm uses Epley up to 12 reps', fn() {
    eq(e1rm(100, 5), 116.7);
    eq(e1rm(60, 8), 76);
    eq(e1rm(100, 1), 100);
    eq(e1rm(100, 13), null);
    eq(e1rm(null, 5), null);
  } },
  { name: 'workoutVolume: tonnage, primary 1 / secondary ½ sets, no warm-ups, cardio or walks', fn() {
    const v = workoutVolume(wo(TODAY, [ex('bench_press', [{ ...set(5, 40), warmup: true }, ...sets(3, 8, 60)]), ex('lateral_raise', sets(2, 15, 8)),
      ex('running', [set(null, null, 1200)])]));
    eq([v.sets, v.reps, v.tonnage, v.cardioMin], [5, 54, 1680, 20]);
    eq([v.byMuscle.chest, v.byMuscle.front_delts, v.byMuscle.triceps, v.byMuscle.side_delts, v.byMuscle.traps], [3, 1.5, 1.5, 2, 1]);
    eq(v.byMuscle.quads, undefined, 'running is not leg volume');
    eq(workoutVolume({ date: TODAY, title: 'Walking', source: 'health_connect', ext_id: 'hc:1', exercises: [] }),
      { sets: 0, reps: 0, tonnage: 0, byMuscle: {}, cardioMin: 0 });
  } },
  { name: 'weeklyMuscleSets averages hard sets per week against the 10–20 band', fn() {
    const ws = [wo('2026-11-18', [ex('bench_press', sets(10, 8, 60))]), wo('2026-11-25', [ex('bench_press', sets(14, 8, 60))]),
      wo('2026-11-10', [ex('squat', sets(9, 5, 100))])];
    const two = weeklyMuscleSets(ws, { today: TODAY, weeks: 2 });
    eq([two.byMuscle.chest, two.byMuscle.triceps, two.byMuscle.quads], [12, 6, 0]);
    eq([two.status.chest, two.status.triceps, two.targets], ['ok', 'low', { min: 10, max: 20 }]);
    eq(weeklyMuscleSets(ws, { today: TODAY }).byMuscle.chest, 14);
    eq(Object.keys(two.byMuscle).length, MUSCLES.length);
  } },
  { name: 'personalRecords and prEvents find bests (first session is not a PR)', fn() {
    const ws = [
      wo('2026-11-02', [ex('bench_press', [set(8, 60), set(6, 62.5)]), ex('pull_up', sets(3, 8))]),
      wo('2026-11-09', [ex('bench_press', [set(5, 70), set(12, 50)]), ex('pull_up', [set(10), set(8)])]),
      wo('2026-11-16', [ex('bench_press', [set(5, 70)])]),
    ];
    const pr = personalRecords(ws);
    eq(pr.bench_press.e1rm, { kg: 70, reps: 5, date: '2026-11-09', value: 81.7 });
    eq(pr.bench_press.heaviest, { kg: 70, reps: 5, date: '2026-11-09', value: 70 }, 'ties keep the first date');
    eq(pr.bench_press.mostReps, { kg: 50, reps: 12, date: '2026-11-09', value: 12 });
    eq([pr.pull_up.e1rm, pr.pull_up.mostReps.value], [null, 10]);
    eq(prEvents(ws).map((p) => [p.exerciseId, p.date, p.kind, p.value, p.previous]),
      [['bench_press', '2026-11-09', 'e1rm', 81.7, 76], ['pull_up', '2026-11-09', 'reps', 10, 8]]);
  } },

  // ---------------------------------------------------------------- progression
  { name: 'double progression: top of the range on every set → add the right jump', fn() {
    const ws = [
      wo('2026-11-20', [ex('bench_press', sets(3, 10, 60)), ex('squat', sets(3, 8, 100)), ex('incline_db_press', sets(3, 12, 22.5)),
        ex('lateral_raise', sets(3, 20, 8))]),
    ];
    const by = Object.fromEntries(progressionAdvice(ws, { today: TODAY }).map((a) => [a.exerciseId, a]));
    eq([by.bench_press.reason, by.bench_press.next], ['increase', { kg: 62.5, reps: 6 }], 'upper barbell +2.5');
    eq(by.squat.next, { kg: 105, reps: 5 }, 'lower barbell +5');
    eq(by.incline_db_press.next.kg, 25, 'next dumbbell up');
    eq(by.lateral_raise.next.kg, 9, 'light dumbbells +1 kg');
    eq([nextLoad(exerciseById('leg_press'), 100), nextLoad(exerciseById('leg_curl'), 30), nextLoad(exerciseById('biceps_curl'), 12)], [105, 32.5, 14]);
  } },
  { name: 'double progression: stay and add reps until every set reaches the top', fn() {
    const [a] = progressionAdvice([wo('2026-11-27', [ex('bench_press', [set(10, 60), set(9, 60), set(8, 60)])])], { today: TODAY });
    eq([a.reason, a.next, a.tone], ['add_reps', { kg: 60, reps: 9 }, 'info']);
    ok(/Stay at 60 kg/.test(a.message), a.message);
  } },
  { name: 'stall: no e1RM gain in 3+ sessions → deload −10% or a variation (but not while climbing back)', fn() {
    const ohp = [0, 7, 14, 21, 28].map((k) => wo(addDays('2026-10-26', k), [ex('ohp', sets(3, 5, 40))]));
    const [s] = progressionAdvice(ohp, { today: TODAY });
    eq([s.reason, s.next, s.sinceBest, s.variation.exerciseId], ['stall', { kg: 35, reps: 5 }, 4, 'db_shoulder_press']);
    ok(/lighter week at 35 kg/.test(s.message), s.message);
    ok(s.message.includes('(best 40 kg × 5 on 26 Oct)'), `friendly date: ${s.message}`);
    const curls = [0, 7, 14, 21].map((k) => wo(addDays('2026-11-02', k), [ex('biceps_curl', sets(3, 10, 12.5))]));
    eq(progressionAdvice(curls, { today: TODAY })[0].next, { kg: 10, reps: 8 }, 'deload rounds down to the next dumbbell');
    const climbing = [wo('2026-11-02', [ex('bench_press', sets(3, 10, 60))]), wo('2026-11-09', [ex('bench_press', sets(3, 7, 62.5))]),
      wo('2026-11-16', [ex('bench_press', sets(3, 7, 62.5))]), wo('2026-11-23', [ex('bench_press', sets(3, 8, 62.5))])];
    eq(progressionAdvice(climbing, { today: TODAY })[0].reason, 'add_reps');
  } },
  { name: 'regression warning and bodyweight / timed progressions', fn() {
    const drop = [wo('2026-11-10', [ex('squat', sets(3, 5, 100))]), wo('2026-11-17', [ex('squat', sets(3, 5, 100))]),
      wo('2026-11-24', [ex('squat', sets(3, 5, 90))])];
    const [r] = progressionAdvice(drop, { today: TODAY });
    eq([r.reason, r.tone, r.next], ['regression', 'warn', { kg: 90, reps: 5 }]);
    const bw = progressionAdvice([wo('2026-11-28', [ex('pull_up', sets(3, 12)), ex('plank', [set(null, null, 60), set(null, null, 65)])])], { today: TODAY });
    const by = Object.fromEntries(bw.map((a) => [a.exerciseId, a]));
    eq([by.pull_up.reason, by.pull_up.next], ['harder', { kg: null, reps: 13 }]);
    eq([by.plank.reason, by.plank.next, by.plank.harder.exerciseId], ['harder', { kg: null, reps: null, seconds: 75 }, 'ab_wheel']);
    eq(progressionAdvice(drop, { today: '2027-02-01' }), [], 'nothing trained in the last 28 days');
  } },

  // ---------------------------------------------------------------- splits & suggestions
  { name: 'SPLITS: four templates whose slots all point at real exercises', fn() {
    eq(Object.keys(SPLITS), ['ppl', 'upper_lower', 'full_body', 'bro']);
    for (const sp of Object.values(SPLITS)) {
      ok(sp.days.length >= 2 && sp.name, sp.key);
      for (const d of sp.days) {
        ok(d.slots.length >= 4 && d.slots.length <= 6 && d.muscles.every((m) => MUSCLES.includes(m)), `${sp.key}/${d.key}`);
        for (const s of d.slots) ok(s.options.every((id) => exerciseById(id)) && s.sets >= 2, `${sp.key}/${d.key} slot`);
      }
    }
    eq([splitFor({ daysPerWeek: 3 }).key, splitFor({ daysPerWeek: 4 }).key, splitFor({ daysPerWeek: 6 }).key, splitFor({ split: 'bro' }).key],
      ['full_body', 'upper_lower', 'ppl', 'bro']);
  } },
  { name: 'suggestWorkout: next day of the split with loads from history', fn() {
    const ws = [wo('2026-11-26', [ex('lat_pulldown', sets(3, 12, 45)), ex('barbell_row', sets(3, 8, 50))]), wo('2026-11-28', [ex('squat', sets(3, 5, 100))]),
      wo('2026-11-29', [ex('bench_press', sets(3, 8, 60)), ex('ohp', sets(3, 6, 40)), ex('triceps_pushdown', sets(3, 12, 25))])];
    const s = suggestWorkout(ws, { split: 'ppl', equipment: 'gym', today: TODAY });
    eq([s.title, s.dayKey, s.rest], ['Pull day', 'pull', false]);
    ok(s.exercises.length >= 4 && s.exercises.length <= 6, `${s.exercises.length} exercises`);
    const lp = s.exercises.find((e) => e.exerciseId === 'lat_pulldown');
    eq([lp.sets, lp.reps, lp.kg], [3, '8–12', 47.5], 'all sets at 12 → +2.5 kg');
    eq(s.exercises.find((e) => e.exerciseId === 'face_pull').kg, null, 'new exercise → no load yet');
    ok(/push day \(yesterday\)/.test(s.reason), s.reason);
  } },
  { name: 'suggestWorkout respects 48–72 h recovery and equipment', fn() {
    // yesterday was a back session with heavy squats → leg day is next in order but legs need ~72 h → push instead
    const ws = [wo('2026-11-29', [ex('lat_pulldown', sets(4, 10, 45)), ex('barbell_row', sets(4, 8, 50)), ex('biceps_curl', sets(3, 12, 10)),
      ex('squat', sets(3, 5, 100)), ex('leg_press', sets(3, 10, 120))])];
    const s = suggestWorkout(ws, { split: 'ppl', today: TODAY });
    eq(s.dayKey, 'push');
    ok(/Skipped leg day/.test(s.reason), s.reason);
    const bw = suggestWorkout([], { split: 'ppl', equipment: 'bodyweight', today: TODAY });
    ok(bw.exercises.length >= 4 && bw.exercises.every((e) => exerciseById(e.exerciseId).equipment === 'bodyweight'), 'bodyweight only');
    const home = suggestWorkout([], { split: 'upper_lower', equipment: 'home', today: TODAY });
    ok(home.exercises.every((e) => EQUIPMENT_SETS.home.includes(exerciseById(e.exerciseId).equipment)), 'home kit only');
    const full = [wo('2026-11-29', [ex('squat', sets(3, 5, 100)), ex('bench_press', sets(3, 8, 60)), ex('barbell_row', sets(3, 8, 50)),
      ex('lateral_raise', sets(2, 15, 8)), ex('rdl', sets(2, 8, 70))])];
    const rest = suggestWorkout(full, { split: 'full_body', today: TODAY });
    eq([rest.rest, rest.dayKey], [true, 'rest']);
    ok(rest.reason.startsWith('Your chest, lats, upper back, side delts and more were trained in the last 48 h'), rest.reason);
  } },

  // ---------------------------------------------------------------- analysis
  { name: 'analyzeTraining: sessions, streak, consistency, balance, notes (walks are not sessions)', fn() {
    const today = '2026-12-03'; // Thursday
    const push = (d) => wo(d, [ex('bench_press', sets(4, 8, 60)), ex('ohp', sets(3, 8, 35)), ex('triceps_pushdown', sets(3, 12, 25))]);
    const ws = [push('2026-11-10'), push('2026-11-17'), push('2026-11-19'), push('2026-11-24'), push('2026-11-26'), push('2026-11-30'), push('2026-12-02'),
      wo('2026-11-26', [ex('barbell_row', sets(3, 8, 50))]), { date: '2026-12-01', title: 'Walking', source: 'health_connect', ext_id: 'hc:9', exercises: [] }];
    const a = analyzeTraining(ws, { today, daysPerWeek: 3 });
    eq([a.sessionsThisWeek, a.streakWeeks], [2, 4]);
    eq([a.consistency.weeks, a.consistency.perWeek, a.consistency.pct], [[1, 2, 2, 2], 1.8, 60]);
    eq([a.balance.pushPull.status, a.balance.pushPull.pull, a.balance.upperLower.status, a.balance.upperLower.lower], ['more_push', 3, 'more_upper', 0]);
    ok(a.notes.some((n) => /more pushing than pulling/.test(n)) && a.notes.some((n) => /Legs got 0 sets/.test(n)), a.notes.join(' | '));
    for (const n of ['This week: 2 of 3 sessions so far.',
      'Your quads aren\'t getting any hard sets yet — 10–20 a week is the sweet spot for growth (Schoenfeld 2017).',
      'Your hamstrings aren\'t getting any hard sets yet — 10–20 a week is the sweet spot for growth (Schoenfeld 2017).']) {
      ok(a.notes.includes(n), `missing note "${n}" in ${a.notes.join(' | ')}`);
    }
    eq(a.lastWorkout.date, '2026-12-02');
  } },
  { name: 'analyzeTraining surfaces stalls and recent PRs', fn() {
    const ws = [0, 7, 14, 21].map((k) => wo(addDays('2026-11-02', k), [ex('ohp', sets(3, 5, 40)), ex('squat', sets(3, 5, 80 + 5 * k / 7))]));
    const a = analyzeTraining(ws, { today: TODAY });
    eq(a.stalls.map((s) => [s.exerciseId, s.deloadKg]), [['ohp', 35]]);
    eq(a.prs[0], { exerciseId: 'squat', name: 'Barbell back squat', date: '2026-11-23', kind: 'e1rm', value: 110.8, previous: 105, kg: 95, reps: 5,
      seconds: null });
    ok(a.notes.some((n) => /Overhead press: no progress/.test(n)), a.notes.join(' | '));
    ok(a.notes.includes('New best: Barbell back squat 95 kg × 5 (estimated max 111 kg) on 23 Nov.'), a.notes.join(' | '));
    ok(a.stalls[0].message.includes('(best 40 kg × 5 on 2 Nov)'), a.stalls[0].message);
  } },
  { name: 'coach copy: friendly dates (year only when different), plural muscle grammar, this-week wording', fn() {
    const ohp = [0, 7, 14, 21, 28].map((k) => wo(addDays('2026-10-26', k), [ex('ohp', sets(3, 5, 40))]));
    ok(progressionAdvice(ohp, { today: '2027-01-05', days: 90 })[0].message.includes('(best 40 kg × 5 on 26 Oct 2026)'), 'year shown for last year');
    const session = (d) => wo(d, [ex('bench_press', sets(2, 8, 60)), ex('barbell_row', sets(12, 8, 50)), ex('squat', sets(14, 5, 100)),
      ex('leg_press', sets(13, 10, 120)), ex('rdl', sets(12, 8, 80)), ex('lateral_raise', sets(3, 15, 8))]);
    const a = analyzeTraining([session('2026-11-20'), session('2026-11-27')], { today: TODAY, daysPerWeek: 4 });
    for (const n of ['This week: none yet — 4 planned.',
      'Your chest gets about 2 hard sets a week — 10–20 is the sweet spot for growth (Schoenfeld 2017).',
      'Your side delts get about 3 hard sets a week — 10–20 is the sweet spot for growth (Schoenfeld 2017).',
      'Your quads are at about 27 sets a week — more than 20 rarely adds much; watch recovery.']) {
      ok(a.notes.includes(n), `missing note "${n}" in ${a.notes.join(' | ')}`);
    }
    ok(!a.notes.some((n) => /1RM|\d{4}-\d{2}-\d{2}/.test(n)), 'no jargon or ISO dates in notes');
  } },

  // ---------------------------------------------------------------- weight
  { name: 'trend: EWMA α 0.1, one point per day, gaps interpolated', fn() {
    eq(trend([{ date: '2026-11-01', kg: 80 }, { date: '2026-11-02', kg: 81 }]).map((p) => p.trend), [80, 80.1]);
    eq(trend([{ date: '2026-11-04', kg: 83 }, { date: '2026-11-01', kg: 80 }]),
      [{ date: '2026-11-01', kg: 80, trend: 80 }, { date: '2026-11-04', kg: 83, trend: 80.56 }], '3-day gap filled before smoothing');
    eq(dailyWeights([{ date: '2026-11-01', kg: 80, created_at: '2026-11-01T07:10' }, { date: '2026-11-01', kg: 81, created_at: '2026-11-01T20:00' }]),
      [{ date: '2026-11-01', kg: 80 }], 'first (morning) reading wins when times are known');
    eq(dailyWeights([{ date: '2026-11-01', kg: 80 }, { date: '2026-11-01', kg: 81 }, { date: '2026-11-02', kg: 0 }]), [{ date: '2026-11-01', kg: 80.5 }]);
  } },
  { name: 'weightStats: changes, weekly rate, projection only toward the goal, BMI', fn() {
    const body = Array.from({ length: 40 }, (_, i) => ({ date: addDays('2026-10-21', i), kg: Math.round((90 - 0.1 * i) * 100) / 100 }));
    const s = weightStats(body, { today: TODAY, goalKg: 80, heightCm: 180 });
    eq([s.latest, s.points, s.direction, s.plateau], [{ date: '2026-11-29', kg: 86.1 }, 40, 'down', false]);
    near(s.change7, -0.68, 0.02);
    ok(s.ratePerWeek < -0.6 && s.ratePerWeek > -0.72, `rate ${s.ratePerWeek}`);
    ok(s.projection && s.projection.weeks > 8 && s.projection.date > TODAY, JSON.stringify(s.projection));
    eq([s.bmi, s.bmiCategory], [26.8, 'obese'], 'BMI on the trend weight (≈ 87 kg), Asian-Indian cut-offs');
    eq(weightStats(body, { today: TODAY, goalKg: 95 }).projection, null, 'moving away from the goal');
    eq(weightStats([], { today: TODAY }).latest, null);
    eq(weightStats(body.slice(0, 10), { today: TODAY }).ratePerWeek, null, 'needs 14+ days');
  } },
  { name: 'weightStats: plateau when the trend moves < 0.1 kg/week for 3+ weeks', fn() {
    const flat = Array.from({ length: 30 }, (_, i) => ({ date: addDays('2026-11-01', i), kg: 70 + (i % 2 ? 0.2 : -0.2) }));
    const s = weightStats(flat, { today: TODAY, goalKg: 65, heightCm: 175 });
    eq([s.plateau, s.plateauWeeks >= 3, s.projection, s.bmiCategory], [true, true, null, 'normal']);
    ok(Math.abs(s.ratePerWeek) < 0.1, `rate ${s.ratePerWeek}`);
  } },
  { name: 'adaptiveTdee recovers a known 500 kcal deficit within ±5%', fn() {
    const noise = [0.3, -0.2, 0.1, -0.3, 0.2, 0, -0.1, 0.25, -0.15, 0.05];
    const weights = [];
    const intake = {};
    for (let i = 0; i < 35; i++) {
      const d = addDays(TODAY, -35 + i);
      weights.push({ date: d, kg: Math.round((85 - (500 / 7700) * i + noise[i % 10]) * 100) / 100 });
      intake[d] = { kcal: 2000 + ((i % 3) - 1) * 100, protein: 120 };
    }
    const t = adaptiveTdee({ weights, intakeByDate: intake, today: TODAY });
    ok(Math.abs(t.tdee - 2500) <= 125, `tdee ${t.tdee}`);
    eq([t.confidence, t.days, t.loggedDays, t.weighIns, t.to], ['high', 21, 21, 21, '2026-11-29']);
    ok(t.trendChangeKg < -1.2 && t.trendChangeKg > -1.6, `change ${t.trendChangeKg}`);
    const sparse = Object.fromEntries(Object.entries(intake).filter((_, i) => i % 2));
    eq(adaptiveTdee({ weights, intakeByDate: sparse, today: TODAY }).confidence, 'low', '~50% of days logged');
    const two = Object.fromEntries(Object.entries(intake).filter((_, i) => i % 7 === 0 || i % 7 === 3));
    eq(adaptiveTdee({ weights, intakeByDate: two, today: TODAY }), null, 'fewer than 7 logged days');
    const mid = adaptiveTdee({ weights: weights.filter((_, i) => i % 3 === 0), intakeByDate: intake, today: TODAY, days: 14 });
    eq(mid.confidence, 'medium');
  } },

  // ---------------------------------------------------------------- medicines
  { name: 'dosesForDate honours weekdays, start/end dates, inactive meds and food rules', fn() {
    const meds = [
      { id: 'a', name: 'Metformin', dose: '500 mg', times: ['20:00', '8:00'], with_food: true },
      { id: 'b', name: 'Vitamin D3', dose: '60,000 IU', times: ['09:00'], days: [0], with_food: 'with' },
      { id: 'c', name: 'Antibiotic', times: ['10:00'], start_date: '2026-12-01', with_food: 'after' },
      { id: 'd', name: 'Cough syrup', times: ['12:00'], end_date: '2026-11-29' },
      { id: 'e', name: 'Old pill', times: ['07:00'], active: false },
    ];
    eq(dosesForDate(meds, '2026-11-29').map((d) => `${d.medId}@${d.time}`), ['a@08:00', 'b@09:00', 'd@12:00', 'a@20:00']);
    eq(dosesForDate(meds, TODAY).map((d) => `${d.medId}@${d.time}`), ['a@08:00', 'a@20:00']);
    eq(dosesForDate(meds, '2026-12-01').map((d) => `${d.medId}@${d.time}`), ['a@08:00', 'c@10:00', 'a@20:00']);
    const [d] = dosesForDate(meds, TODAY);
    eq([d.name, d.dose, d.withFood, d.foodNote, d.date], ['Metformin', '500 mg', 'with', 'with food', TODAY]);
  } },
  { name: 'doseStatus: grace windows — due ±60 min, late up to 3 h, then missed', fn() {
    const meds = [{ id: 'a', name: 'A', times: ['08:00', '13:00', '14:30', '16:00', '17:30', '21:00'] }, { id: 'b', name: 'B', times: ['12:00'] }];
    const logs = [{ med_id: 'a', date: TODAY, time: '08:00', status: 'taken' }, { med_id: 'b', date: TODAY, time: '12:00', status: 'skipped' }];
    const st = doseStatus(meds, logs, { date: TODAY, now: { date: TODAY, time: '16:30' } });
    eq(st.map((d) => `${d.medId}@${d.time}:${d.status}${d.late ? '+late' : ''}`),
      ['a@08:00:taken', 'b@12:00:skipped', 'a@13:00:missed+late', 'a@14:30:due+late', 'a@16:00:due', 'a@17:30:due', 'a@21:00:upcoming']);
    eq(st[0].log.status, 'taken');
    eq(doseStatus(meds, logs, { date: '2026-11-29', now: `${TODAY}T07:00` }).every((d) => d.status === 'missed'), true, 'yesterday, nothing logged');
  } },
  { name: 'adherence counts taken vs scheduled, leaving out doses not yet due', fn() {
    const meds = [{ id: 'a', name: 'A', times: ['08:00', '20:00'] }];
    const logs = [['2026-11-28', '08:00', 'taken'], ['2026-11-28', '20:00', 'taken'], ['2026-11-29', '08:00', 'taken'], ['2026-11-29', '20:00', 'skipped'],
      [TODAY, '08:00', 'taken']].map(([date, time, status]) => ({ med_id: 'a', date, time, status }));
    const all = adherence(meds, logs, { from: '2026-11-28', to: TODAY });
    eq([all.pct, all.taken, all.scheduled, all.skipped, all.missed], [67, 4, 6, 1, 1]);
    const now = adherence(meds, logs, { from: '2026-11-28', to: TODAY, now: `${TODAY}T12:00` });
    eq([now.pct, now.scheduled, now.byMed.a.pct, now.byMed.a.name], [80, 5, 80, 'A']);
    eq(adherence([], [], { from: '2026-11-28', to: TODAY }).pct, null);
  } },
  { name: 'refillInfo: days left, run-out date, refill flags and courses that end first', fn() {
    eq(refillInfo({ id: 'mv', times: ['13:30'], stock: 6, per_dose: 1, refill_at: 7 }, { today: TODAY }),
      { daysLeft: 6, runOutOn: '2026-12-06', needsRefill: true, dosesLeft: 6, perDay: 1, coversCourse: false });
    const t = refillInfo({ id: 't', times: ['07:00'], stock: 60 }, { today: TODAY });
    eq([t.daysLeft, t.runOutOn, t.needsRefill], [60, '2027-01-29', false]);
    const bid = refillInfo({ id: 'x', times: ['08:00', '20:00'], stock: 40, per_dose: 2 }, { today: TODAY });
    eq([bid.daysLeft, bid.dosesLeft, bid.perDay, bid.needsRefill], [10, 20, 4, false]);
    const weekly = refillInfo({ id: 'd3', times: ['09:00'], days: [0], stock: 4 }, { today: TODAY });
    eq([weekly.daysLeft, weekly.runOutOn, weekly.needsRefill], [34, '2027-01-03', true]);
    const course = refillInfo({ id: 'ab', times: ['08:00'], stock: 5, end_date: '2026-12-02' }, { today: TODAY });
    eq([course.coversCourse, course.needsRefill, course.runOutOn], [true, false, null]);
    eq(refillInfo({ id: 'n', times: ['08:00'] }, { today: TODAY }).daysLeft, null);
  } },
  { name: 'nextDose: due-now first, then later today, then tomorrow', fn() {
    const meds = [{ id: 'a', name: 'A', times: ['08:00', '20:00'] }];
    const logs = [{ med_id: 'a', date: TODAY, time: '08:00', status: 'taken' }];
    const n1 = nextDose(meds, logs, `${TODAY}T12:00`);
    eq([n1.date, n1.time, n1.status, n1.inMinutes], [TODAY, '20:00', 'upcoming', 480]);
    const n2 = nextDose(meds, logs, { date: TODAY, time: '21:30' });
    eq([n2.time, n2.status, n2.late], ['20:00', 'due', true]);
    const n3 = nextDose(meds, logs, `${TODAY}T23:30`);
    eq([n3.date, n3.time], ['2026-12-01', '08:00']);
    eq(nextDose([], [], `${TODAY}T08:00`), null);
  } },
  { name: 'reminderSchedule: med reminders plus explicit water, workout and weigh-in times', fn() {
    const meds = [{ id: 'mv', name: 'Multivitamin', dose: '1 tablet', times: ['13:30'], with_food: 'after' },
      { id: 'old', name: 'Old', times: ['07:00'], active: false }];
    const profile = { reminders: { water: { on: true, every: 120, from: '09:00', to: '21:00' }, workout: { on: true, time: '20:30' },
      weigh: { on: false, time: '07:30' } } };
    const r = reminderSchedule(meds, profile);
    eq(r.map((x) => x.id), ['med:mv', 'water', 'workout']);
    eq(r[0], { id: 'med:mv', kind: 'med', medId: 'mv', title: 'Time for Multivitamin', body: '1 tablet · take after food', times: ['13:30'],
      days: [0, 1, 2, 3, 4, 5, 6], start: null, end: null });
    eq(r[1].times, ['09:00', '11:00', '13:00', '15:00', '17:00', '19:00', '21:00']);
    eq([r[2].kind, r[2].times], ['workout', ['20:30']]);
    eq(reminderSchedule([], { reminders: { water: { on: true, every: 90, from: '10:00', to: '13:00' } } })[0].times, ['10:00', '11:30', '13:00']);
  } },
  { name: 'foodTimingWarnings: food-dependent doses outside the eating window or far from the one meal', fn() {
    const meds = [{ id: 'd3', name: 'Vitamin D3', times: ['08:00'], with_food: 'after' },
      { id: 'thy', name: 'Thyroxine', times: ['07:00'], with_food: 'empty' }, { id: 'pre', name: 'Pre-meal tablet', times: ['12:30'], with_food: 'before' }];
    eq(foodTimingWarnings(meds, { mealsPerDay: 2, eatingWindow: { from: '13:00', to: '21:00' } }), [{
      medId: 'd3', name: 'Vitamin D3', time: '08:00', rule: 'after',
      message: 'Vitamin D3 is meant to be taken after food at 08:00, but your first meal is at 13:00 — talk to your doctor before changing when you take it.',
    }]);
    const omad = foodTimingWarnings([{ id: 'mv', name: 'Multivitamin', times: ['13:00'], with_food: 'with' }],
      { mealsPerDay: 1, eatingWindow: { from: '12:00', to: '20:00' }, mealTime: '19:00' });
    eq(omad.map((w) => w.message),
      ['Multivitamin is meant to be taken with food at 13:00, but your one meal is at 19:00 — talk to your doctor before changing when you take it.']);
    eq(foodTimingWarnings([{ id: 'n', name: 'Night pill', times: ['22:30'], with_food: 'after' }], {})[0].message,
      'Night pill is meant to be taken after food at 22:30, but your eating window closes at 21:00 — talk to your doctor before changing when you take it.');
    eq(foodTimingWarnings(meds, {}), [], 'default 08:00–21:00 window: all fine');
  } },

  // ---------------------------------------------------------------- insights
  { name: 'healthScore re-weights over the parts that have data (missing data is not punished)', fn() {
    const daily = Array.from({ length: 8 }, (_, i) => ({ date: addDays(TODAY, -i), steps: 8000, sleep_min: 480 }));
    const a = healthScore({ profile: { stepsGoal: 8000 }, targets: {}, intakeByDate: {}, body: [], workouts: [], daily, meds: [], medLogs: [], today: TODAY });
    eq([a.score, a.available, a.grade], [100, 2, 'great']);
    eq(a.parts.filter((p) => p.missing).map((p) => p.key), ['calories', 'protein', 'training', 'weight', 'meds']);
    eq(a.parts.find((p) => p.key === 'steps'),
      { key: 'steps', label: 'Steps', score: 15, max: 15, pct: 100, note: 'Avg 8,000 steps a day vs your 8,000 goal.', missing: false });
    const old = [wo('2026-11-10', [ex('bench_press', sets(3, 8, 60))])];
    eq(healthScore({ profile: { trainingDays: 4 }, daily, workouts: old, today: TODAY }).score, 60, 'trained before, not this week → training counts as 0/20');
    eq(healthScore({ today: TODAY }).score, null);
  } },
  { name: 'healthScore: calories within ±10%, protein vs target, training vs planned days, meds adherence', fn() {
    const intake = {};
    for (let i = 1; i <= 7; i++) intake[addDays(TODAY, -i)] = i <= 4 ? { kcal: 2050, protein: 105 } : { kcal: 2600, protein: 50 };
    const workouts = [wo('2026-11-25', [ex('squat', sets(3, 5, 100))]), wo('2026-11-28', [ex('bench_press', sets(3, 8, 60))])];
    const meds = [{ id: 'a', name: 'A', times: ['08:00'] }];
    const medLogs = Array.from({ length: 7 }, (_, i) => ({ med_id: 'a', date: addDays(TODAY, -1 - i), time: '08:00', status: i < 5 ? 'taken' : 'skipped' }));
    const targets = { kcal: 2000, protein: { min: 60, target: 100, max: 150 } };
    const s = healthScore({ profile: { trainingDays: 4 }, targets, intakeByDate: intake, workouts, meds, medLogs, today: TODAY });
    const by = Object.fromEntries(s.parts.map((p) => [p.key, p]));
    eq([by.calories.pct, by.protein.pct, by.training.score, by.meds.pct], [57, 57, 10, 71]);
    eq(by.calories.note, 'On target (±10%) on 4 of 7 logged days · avg 2,286 vs 2,000 kcal.');
    eq(s.score, Math.round(((4 / 7) * 15 + (4 / 7) * 15 + 10 + (5 / 7) * 10) / 60 * 100));
  } },
  { name: 'weeklyReport compares the last 7 complete days with the week before', fn() {
    const intake = {};
    const daily = [];
    for (let i = 1; i <= 14; i++) {
      const d = addDays(TODAY, -i);
      intake[d] = i <= 7 ? { kcal: 2000, protein: 130 } : { kcal: 2400, protein: 90 };
      daily.push({ date: d, steps: i <= 7 ? 9000 : 6000, sleep_min: i <= 7 ? 360 : 420 });
    }
    const body = Array.from({ length: 21 }, (_, i) => ({ date: addDays(TODAY, -21 + i), kg: Math.round((80 - 0.05 * i) * 100) / 100 }));
    const workouts = [wo('2026-11-17', [ex('bench_press', sets(3, 8, 60))]), wo('2026-11-23', [ex('bench_press', sets(3, 8, 65))]),
      wo('2026-11-25', [ex('squat', sets(3, 5, 100))]), wo('2026-11-27', [ex('lat_pulldown', sets(3, 10, 45))])];
    const meds = [{ id: 'd3', name: 'Vitamin D3', times: ['09:00'], days: [0], with_food: 'with' }];
    const medLogs = [{ med_id: 'd3', date: '2026-11-29', time: '09:00', status: 'taken' }];
    const profile = { goal: 'lose', goalKg: 75, trainingDays: 3, stepsGoal: 8000 };
    const targets = { kcal: 2000, protein: { target: 120 } };
    const r = weeklyReport({ profile, targets, intakeByDate: intake, body, workouts, daily, meds, medLogs, today: TODAY });
    eq([r.from, r.to, r.workouts, r.sets, r.avgKcal, r.avgProtein, r.proteinDays, r.kcalDays, r.avgSleepMin, r.avgSteps, r.adherencePct],
      ['2026-11-23', '2026-11-29', 3, 9, 2000, 130, 7, 7, 360, 9000, 100]);
    eq([r.prev.workouts, r.prev.avgKcal, r.prev.proteinDays, r.prev.avgSteps], [1, 2400, 0, 6000]);
    ok(r.weightChange < 0, `weight change ${r.weightChange}`);
    const expected = ['Trained 3 times — you hit your 3-day goal.', 'New personal best: Barbell bench press 65 kg × 8.',
      'Protein target met on 7 of 7 logged days.', 'Took 100% of medicine doses as scheduled.'];
    for (const h of expected) ok(r.highlights.includes(h), `missing highlight "${h}" in ${JSON.stringify(r.highlights)}`);
    ok(r.highlights.some((h) => /Weight trend down/.test(h)) && r.highlights.some((h) => /Averaged 9,000 steps/.test(h)), JSON.stringify(r.highlights));
    ok(r.watch.some((w) => /Sleep averaged 6 h/.test(w)), JSON.stringify(r.watch));
  } },
  { name: 'analyzeTraining: the weekly bars are calendar weeks, so “This” matches “This week” (the average stays the last 28 days)', fn() {
    // Friday: Fri–Sun of last week and Mon–Tue of this week. A rolling 7 days would say 4 for "This".
    const ws = ['2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'].map((d) => wo(d, [ex('bench_press', sets(3, 8, 60))]));
    const a = analyzeTraining(ws, { today: '2026-12-04', daysPerWeek: 4 });
    eq([a.sessionsThisWeek, a.consistency.weeks, a.consistency.activeDays, a.consistency.perWeek], [2, [0, 0, 3, 2], 5, 1.3]);
    eq(a.consistency.weeks[3], a.sessionsThisWeek, 'last bar = this week so far');
  } },
  { name: 'healthScore with `to` (weekly report): every part covers the same 7 days as the report tiles', fn() {
    const daily = [{ date: TODAY, sleep_min: 300 }, ...Array.from({ length: 7 }, (_, i) => ({ date: addDays(TODAY, -1 - i), sleep_min: 480 }))];
    const workouts = [wo('2026-11-02', [ex('squat', sets(3, 5, 100))]), wo(TODAY, [ex('bench_press', sets(3, 8, 60))])];
    const data = { profile: { trainingDays: 3 }, daily, workouts, today: TODAY };
    const parts = (s) => Object.fromEntries(s.parts.map((p) => [p.key, p.note]));
    const live = parts(healthScore(data));
    eq([live.training, live.sleep.slice(0, 18)], ['1 of 3 planned sessions in the last 7 days.', 'Avg 7 h 34 min a n'], 'Today card: today counts');
    const rep = healthScore({ ...data, to: addDays(TODAY, -1) });
    eq([rep.from, rep.to], ['2026-11-23', '2026-11-29']);
    eq([parts(rep).training, parts(rep).sleep.slice(0, 14)], ['0 of 3 planned sessions in the last 7 days.', 'Avg 8 h a nigh']);
  } },
  { name: 'weeklyReport copy: sleep “in the 7–9 h range” only when it is, no “0 of 7 days”, honest walking maths', fn() {
    const week = (min) => Array.from({ length: 14 }, (_, i) => ({ date: addDays(TODAY, -1 - i), sleep_min: i < 7 ? min : 540, steps: 3000 }));
    const long = weeklyReport({ profile: { stepsGoal: 8000 }, daily: week(600), today: TODAY });
    ok(!long.highlights.some((h) => /7–9 h range|Sleep up/.test(h)), JSON.stringify(long.highlights));
    ok(weeklyReport({ daily: week(480), today: TODAY }).highlights.includes('Slept 8 h on average — right in the healthy 7–9 h range.'));
    ok(long.watch.includes('No food logged this week — log a few days to see your calories and protein here.'), JSON.stringify(long.watch));
    ok(!long.watch.some((w) => /only 0 of 7/.test(w)) && long.watch.some((w) => w.endsWith('a 15-minute walk after a meal adds about 1,500–2,000.')));
  } },
  { name: 'weekendGap + weeklyReport: weekends well above weekdays and the target are flagged (not when gaining)', fn() {
    const to = '2026-11-29'; // a Sunday: 14 days = two full weeks
    const intake = {};
    for (let i = 0; i < 14; i++) { const d = addDays(to, -i); intake[d] = { kcal: [0, 6].includes(new Date(`${d}T12:00:00Z`).getUTCDay()) ? 2600 : 2000, protein: 120 }; }
    eq(weekendGap(intake, to), { weekend: 2600, weekday: 2000, gap: 600, weekendDays: 4, weekdayDays: 10 });
    eq(weekendGap({ [to]: { kcal: 2600 }, '2026-11-27': { kcal: 2000 } }, to), null, 'too few days logged');
    const line = 'Weekends ran about 600 kcal a day above weekdays (2,600 vs 2,000 kcal, last 2 weeks) — planning Saturday’s and Sunday’s meals keeps that in check.';
    const rep = (goal, kcal) => weeklyReport({ profile: { goal }, targets: { kcal, protein: { target: 100 } }, intakeByDate: intake, today: addDays(to, 1) }).watch;
    ok(rep('lose', 2100).includes(line), JSON.stringify(rep('lose', 2100)));
    ok(!rep('gain', 2100).includes(line) && !rep('lose', 2500).some((w) => /Weekends ran/.test(w)), 'gaining, or weekends within 10% of the target');
  } },
  { name: 'restingHrChange + weeklyReport: resting heart rate vs your own usual (watch when up 5+, highlight when down 3+)', fn() {
    const to = '2026-11-29';
    const daily = (week, usual = 60) => Array.from({ length: 28 }, (_, i) => ({ date: addDays(to, -i), resting_hr: i < 7 ? week : usual }));
    eq(restingHrChange(daily(66), to), { avg: 66, usual: 60, change: 6 });
    eq(restingHrChange(daily(66).filter((r, i) => i === 0 || i === 1 || i > 6), to), null, 'needs 3 readings this week');
    const up = weeklyReport({ daily: daily(66), today: addDays(to, 1) });
    ok(up.watch.some((w) => w.startsWith('Resting heart rate averaged 66 bpm, 6 above your usual 60 — short sleep, stress, a cold or hard training')
      && /talk to a doctor/.test(w)), JSON.stringify(up.watch));
    const down = weeklyReport({ daily: daily(56), today: addDays(to, 1) });
    ok(down.highlights.includes('Resting heart rate 56 bpm, 4 below your usual 60 — often a sign of improving fitness.'), JSON.stringify(down.highlights));
    ok(!weeklyReport({ daily: daily(62), today: addDays(to, 1) }).watch.some((w) => /Resting heart rate/.test(w)), 'small changes are noise');
  } },
  { name: 'mostMissedDose + weeklyReport: names the dose that is missed most (skipped ≠ missed)', fn() {
    const to = '2026-11-29';
    const meds = [{ id: 't', name: 'Thyroxine', times: ['07:00'] }, { id: 'm', name: 'Multivitamin', times: ['13:30'] }];
    const days = Array.from({ length: 7 }, (_, i) => addDays(to, -i));
    const thy = days.map((d) => ({ med_id: 't', date: d, time: '07:00', status: 'taken' }));
    const multi = (n) => days.slice(0, n).map((d, i) => ({ med_id: 'm', date: d, time: '13:30', status: i === 0 ? 'skipped' : 'taken' }));
    eq(mostMissedDose(meds, [...thy, ...multi(4)], addDays(to, -6), to), { medId: 'm', name: 'Multivitamin', time: '13:30', missed: 3, scheduled: 7 });
    eq(mostMissedDose(meds, [...thy, ...multi(6)], addDays(to, -6), to), null, 'one miss is not a pattern');
    const low = weeklyReport({ meds, medLogs: [...thy, ...multi(4)], today: addDays(to, 1) });
    ok(low.watch.includes('4 medicine doses missed or skipped (71% taken) — most often Multivitamin at 1:30 pm.'), JSON.stringify(low.watch));
    const vit = { id: 'v', name: 'Vitamin D3', times: ['09:00'] };
    const ok80 = weeklyReport({ meds: [...meds, vit], medLogs: [...thy, ...multi(4).slice(1), ...days.map((d) => ({ med_id: 'v', date: d, time: '09:00', status: 'taken' }))],
      today: addDays(to, 1) });
    eq(ok80.adherencePct, 81, '17 of 21 doses taken');
    ok(ok80.watch.includes('Multivitamin at 1:30 pm wasn’t marked taken on 4 of 7 days — a phone reminder or keeping it where you’ll see it helps.'), JSON.stringify(ok80.watch));
  } },
];

export default { name: 'health-training', tests };
