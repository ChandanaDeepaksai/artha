// Exercise library with muscles, equipment, patterns, and aliases.
export const MUSCLE_GROUPS = ['chest', 'back', 'shoulders', 'quads', 'hamstrings', 'glutes', 'biceps', 'triceps', 'calves', 'core'];

export const EXERCISES = [
  { id: 'bench_press', name: 'Barbell bench press', aliases: ['bench', 'bp', 'flat bench'], muscle: 'chest', secondary: ['triceps', 'shoulders'], equipment: 'barbell', pattern: 'push' },
  { id: 'incline_db_press', name: 'Incline dumbbell press', aliases: ['incline press', 'incline db'], muscle: 'chest', secondary: ['shoulders', 'triceps'], equipment: 'dumbbell', pattern: 'push' },
  { id: 'pushup', name: 'Push-ups', aliases: ['pushup', 'push ups'], muscle: 'chest', secondary: ['triceps', 'shoulders'], equipment: 'bodyweight', pattern: 'push' },
  { id: 'cable_fly', name: 'Cable chest fly', aliases: ['fly', 'pec deck'], muscle: 'chest', secondary: [], equipment: 'cable', pattern: 'push' },
  { id: 'ohp', name: 'Overhead press', aliases: ['ohp', 'shoulder press', 'military press'], muscle: 'shoulders', secondary: ['triceps'], equipment: 'barbell', pattern: 'push' },
  { id: 'lateral_raise', name: 'Dumbbell lateral raise', aliases: ['lateral raise', 'side raise'], muscle: 'shoulders', secondary: [], equipment: 'dumbbell', pattern: 'push' },
  { id: 'tricep_pushdown', name: 'Cable tricep pushdown', aliases: ['pushdown', 'triceps'], muscle: 'triceps', secondary: [], equipment: 'cable', pattern: 'push' },
  { id: 'overhead_tricep', name: 'Overhead tricep extension', aliases: ['skullcrusher', 'tricep ext'], muscle: 'triceps', secondary: [], equipment: 'dumbbell', pattern: 'push' },
  { id: 'barbell_row', name: 'Barbell bent-over row', aliases: ['row', 'bb row', 'bent row'], muscle: 'back', secondary: ['biceps'], equipment: 'barbell', pattern: 'pull' },
  { id: 'lat_pulldown', name: 'Lat pulldown', aliases: ['pulldown', 'lat pull'], muscle: 'back', secondary: ['biceps'], equipment: 'cable', pattern: 'pull' },
  { id: 'pullup', name: 'Pull-ups', aliases: ['pullup', 'chinup', 'chin-ups'], muscle: 'back', secondary: ['biceps'], equipment: 'bodyweight', pattern: 'pull' },
  { id: 'seated_row', name: 'Seated cable row', aliases: ['cable row', 'seated row'], muscle: 'back', secondary: ['biceps'], equipment: 'cable', pattern: 'pull' },
  { id: 'face_pull', name: 'Face pull', aliases: ['face pull', 'rear delt'], muscle: 'shoulders', secondary: ['back'], equipment: 'cable', pattern: 'pull' },
  { id: 'barbell_curl', name: 'Barbell bicep curl', aliases: ['curl', 'bicep curl', 'bb curl'], muscle: 'biceps', secondary: [], equipment: 'barbell', pattern: 'pull' },
  { id: 'hammer_curl', name: 'Dumbbell hammer curl', aliases: ['hammer curl'], muscle: 'biceps', secondary: [], equipment: 'dumbbell', pattern: 'pull' },
  { id: 'squat', name: 'Barbell back squat', aliases: ['squat', 'squats', 'back squat'], muscle: 'quads', secondary: ['glutes', 'core'], equipment: 'barbell', pattern: 'legs' },
  { id: 'leg_press', name: 'Leg press', aliases: ['leg press'], muscle: 'quads', secondary: ['glutes'], equipment: 'machine', pattern: 'legs' },
  { id: 'rdl', name: 'Romanian deadlift', aliases: ['rdl', 'romanian deadlift'], muscle: 'hamstrings', secondary: ['glutes', 'back'], equipment: 'barbell', pattern: 'legs' },
  { id: 'deadlift', name: 'Conventional deadlift', aliases: ['deadlift', 'dl'], muscle: 'hamstrings', secondary: ['glutes', 'back'], equipment: 'barbell', pattern: 'legs' },
  { id: 'leg_curl', name: 'Seated/lying leg curl', aliases: ['leg curl', 'hamstring curl'], muscle: 'hamstrings', secondary: [], equipment: 'machine', pattern: 'legs' },
  { id: 'calf_raise', name: 'Standing calf raise', aliases: ['calf raise', 'calves'], muscle: 'calves', secondary: [], equipment: 'machine', pattern: 'legs' },
  { id: 'plank', name: 'Plank', aliases: ['plank', 'core'], muscle: 'core', secondary: [], equipment: 'bodyweight', pattern: 'core' },
];

export const EXERCISE_MAP = new Map(EXERCISES.map((e) => [e.id, e]));

export function exerciseById(id) {
  return EXERCISE_MAP.get(id) || null;
}

export function searchExercise(query, limit = 10) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return EXERCISES.slice(0, limit);
  const scored = [];
  for (const e of EXERCISES) {
    const name = e.name.toLowerCase();
    const aliases = e.aliases.map((a) => a.toLowerCase());
    let score = 0;
    if (e.id === q || name === q || aliases.includes(q)) score = 100;
    else if (name.startsWith(q) || aliases.some((a) => a.startsWith(q))) score = 80;
    else if (name.includes(q) || aliases.some((a) => a.includes(q))) score = 60;
    if (score > 0) scored.push({ ...e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

export function weeklySetsByMuscle(workouts = []) {
  const counts = Object.fromEntries(MUSCLE_GROUPS.map((m) => [m, 0]));
  for (const w of workouts) {
    for (const ex of w.exercises || []) {
      const def = exerciseById(ex.exercise_id || ex.id);
      if (!def) continue;
      const sets = Array.isArray(ex.sets) ? ex.sets.length : Number(ex.sets) || 0;
      if (counts[def.muscle] !== undefined) counts[def.muscle] += sets;
      for (const sec of def.secondary || []) {
        if (counts[sec] !== undefined) counts[sec] += sets * 0.5;
      }
    }
  }
  return counts;
}
