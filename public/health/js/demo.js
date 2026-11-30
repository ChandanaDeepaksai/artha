// Deterministic demo data: Priya, 28F, 72 kg -> 65 kg, vegetarian, PPL 6d/wk, 60 days data.
function isoDaysAgo(days) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

export function buildDemoData() {
  const today = isoDaysAgo(0);
  const profile = {
    name: 'Priya',
    age: 28,
    sex: 'female',
    height_cm: 163,
    weight_kg: 68.4,
    goal_weight_kg: 65,
    goal_type: 'lose',
    activity_level: 'moderate',
    diet_type: 'veg',
    jain: false,
    allergies: [],
    meals_per_day: 3,
    window_start: '08:00',
    window_end: '21:00',
    training_days: 6,
    split: 'ppl',
    onboarding_done: true,
  };

  const weights = Array.from({ length: 60 }, (_, idx) => {
    const i = 59 - idx;
    const w = +(72.0 - idx * 0.06 + Math.sin(idx * 0.7) * 0.25).toFixed(2);
    return { id: `w_${i}`, date: isoDaysAgo(i), weight_kg: w, source: 'demo' };
  });

  const foodLogs = [
    { id: 'f1', date: today, meal_slot: 'breakfast', name: 'Moong dal chilla with paneer', kcal: 390, protein_g: 24, carbs_g: 36, fat_g: 16 },
    { id: 'f2', date: today, meal_slot: 'lunch', name: 'Toor dal, rice & dahi', kcal: 540, protein_g: 21, carbs_g: 82, fat_g: 12 },
  ];

  const workouts = [
    { id: 'wk1', date: isoDaysAgo(3), name: 'Push day', exercises: [{ exercise_id: 'bench_press', name: 'Barbell bench press', sets: [{ reps: 8, kg: 40 }, { reps: 8, kg: 40 }, { reps: 8, kg: 40 }] }] },
    { id: 'wk2', date: isoDaysAgo(2), name: 'Pull day', exercises: [{ exercise_id: 'lat_pulldown', name: 'Lat pulldown', sets: [{ reps: 10, kg: 45 }, { reps: 10, kg: 45 }, { reps: 10, kg: 45 }] }] },
    { id: 'wk3', date: isoDaysAgo(1), name: 'Legs day', exercises: [{ exercise_id: 'squat', name: 'Barbell back squat', sets: [{ reps: 8, kg: 60 }, { reps: 8, kg: 60 }, { reps: 8, kg: 60 }] }] },
  ];

  const meds = [
    { id: 'm1', name: 'Vitamin D3 2000 IU', dose: '1 cap', times: ['08:30'], food_rule: 'with_food', stock_count: 18 },
    { id: 'm2', name: 'Iron + Folic Acid', dose: '1 tab', times: ['14:00'], food_rule: 'empty_stomach', stock_count: 4 },
  ];

  const medLogs = [
    { id: 'ml1', med_id: 'm1', date: today, scheduled_time: '08:30', status: 'taken' },
  ];

  const daily = Array.from({ length: 30 }, (_, idx) => {
    const i = 29 - idx;
    return {
      date: isoDaysAgo(i),
      steps: 7200 + ((idx * 537) % 3800),
      sleep_hours: +(6.8 + ((idx % 5) * 0.3)).toFixed(1),
      water_ml: 2000 + ((idx % 4) * 250),
      resting_hr: 62 + (idx % 4),
      source: 'health_connect',
    };
  });

  return { profile, weights, foodLogs, workouts, meds, medLogs, daily };
}
