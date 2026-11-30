// Workout parser, e1RM, volume, records, double progression, splits, suggestions, analysis.
import { searchExercise, exerciseById, weeklySetsByMuscle } from './exercises.js';

export const SPLITS = {
  ppl: { name: 'Push / Pull / Legs (6d)', days: ['push', 'pull', 'legs', 'push', 'pull', 'legs'] },
  upper_lower: { name: 'Upper / Lower (4d)', days: ['upper', 'lower', 'upper', 'lower'] },
  full_body: { name: 'Full Body (3d)', days: ['full', 'full', 'full'] },
};

export function e1rm(weight, reps) {
  const w = Number(weight) || 0;
  const r = Number(reps) || 0;
  if (w <= 0 || r <= 0) return 0;
  if (r === 1) return w;
  return Math.round(w * (1 + r / 30)); // Epley
}

export function sessionVolume(workout) {
  let vol = 0;
  for (const ex of workout?.exercises || []) {
    for (const s of ex.sets || []) {
      vol += (Number(s.kg) || 0) * (Number(s.reps) || 0);
    }
  }
  return Math.round(vol);
}

export function weeklyVolume(workouts = []) {
  return workouts.reduce((sum, w) => sum + sessionVolume(w), 0);
}

export function parseWorkout(text = '') {
  const parts = String(text).split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  const exercises = [];
  for (const p of parts) {
    const m = p.match(/^(.+?)\s+(\d+)\s*[x×]\s*(\d+)(?:\s*[@at]*\s*(\d+(?:\.\d+)?)\s*(?:kg|kgs)?)?$/i);
    if (!m) continue;
    const [, rawName, setsStr, repsStr, kgStr] = m;
    const match = searchExercise(rawName.trim(), 1)[0];
    const setsCount = Math.min(12, Math.max(1, Number(setsStr)));
    const reps = Math.min(50, Math.max(1, Number(repsStr)));
    const kg = kgStr ? Number(kgStr) : 0;
    exercises.push({
      exercise_id: match ? match.id : rawName.trim().toLowerCase().replace(/\s+/g, '_'),
      name: match ? match.name : rawName.trim(),
      sets: Array.from({ length: setsCount }, () => ({ reps, kg })),
    });
  }
  return exercises;
}

export function getRecords(workouts = []) {
  const best = new Map();
  for (const w of workouts) {
    for (const ex of w.exercises || []) {
      const id = ex.exercise_id || ex.id;
      for (const s of ex.sets || []) {
        const est = e1rm(s.kg, s.reps);
        const prev = best.get(id);
        if (!prev || est > prev.e1rm) {
          best.set(id, { exercise_id: id, name: ex.name || exerciseById(id)?.name || id, e1rm: est, kg: s.kg, reps: s.reps, date: w.date });
        }
      }
    }
  }
  return Array.from(best.values()).sort((a, b) => b.e1rm - a.e1rm);
}

export function progressionAdvice(exerciseId, workouts = [], { repMin = 8, repMax = 12 } = {}) {
  const history = [];
  for (const w of workouts) {
    const ex = (w.exercises || []).find((e) => (e.exercise_id || e.id) === exerciseId);
    if (ex && ex.sets && ex.sets.length) history.push({ date: w.date, sets: ex.sets });
  }
  if (!history.length) return { status: 'new', message: 'Log this exercise to start tracking progression.' };
  const last = history[history.length - 1];
  const allHitMax = last.sets.every((s) => (Number(s.reps) || 0) >= repMax);
  if (allHitMax) {
    const topKg = Math.max(...last.sets.map((s) => Number(s.kg) || 0));
    return { status: 'increase', message: `Hit ${repMax} reps on all sets — add 2.5 kg next time (${topKg + 2.5} kg).` };
  }
  if (history.length >= 3) {
    const recent3 = history.slice(-3).map((h) => Math.max(...h.sets.map((s) => e1rm(s.kg, s.reps))));
    if (recent3[2] <= recent3[0]) {
      return { status: 'stall', message: 'Stalled for 3 sessions — consider a lighter deload week (−15% weight).' };
    }
  }
  return { status: 'keep', message: `Keep ${last.sets[0].kg || 0} kg and aim for +1 rep per set toward ${repMax}.` };
}

export function suggestSession(splitKey = 'ppl', workouts = []) {
  const split = SPLITS[splitKey] || SPLITS.ppl;
  const idx = workouts.length % split.days.length;
  const focus = split.days[idx];
  const templates = {
    push: ['bench_press', 'incline_db_press', 'ohp', 'lateral_raise', 'tricep_pushdown'],
    pull: ['barbell_row', 'lat_pulldown', 'face_pull', 'barbell_curl', 'hammer_curl'],
    legs: ['squat', 'rdl', 'leg_press', 'leg_curl', 'calf_raise'],
    upper: ['bench_press', 'barbell_row', 'ohp', 'lat_pulldown', 'barbell_curl'],
    lower: ['squat', 'rdl', 'leg_press', 'calf_raise', 'plank'],
    full: ['squat', 'bench_press', 'barbell_row', 'ohp', 'plank'],
  };
  const ids = templates[focus] || templates.full;
  return {
    focus,
    label: `${focus.charAt(0).toUpperCase() + focus.slice(1)} day`,
    exercises: ids.map((id) => exerciseById(id)).filter(Boolean),
  };
}

export function analyzeTraining(workouts = []) {
  const sets = weeklySetsByMuscle(workouts.slice(-6));
  const low = Object.entries(sets).filter(([, v]) => v > 0 && v < 10).map(([k]) => k);
  const optimal = Object.entries(sets).filter(([, v]) => v >= 10 && v <= 20).map(([k]) => k);
  return { totalWorkouts: workouts.length, sets, low, optimal, volume: weeklyVolume(workouts.slice(-6)) };
}
