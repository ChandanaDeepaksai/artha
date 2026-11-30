// Health score (7 re-weighted parts) and weekly report.
import { adherence } from './meds.js';

export function healthScore({ kcalRatio = 1, proteinRatio = 1, workoutsDone = 0, workoutsGoal = 4, stepsAvg = 0, stepsGoal = 8000, sleepAvg = 0, waterRatio = 1, medAdherence = 100 } = {}) {
  const calScore = Math.max(0, 100 - Math.abs(1 - kcalRatio) * 120);
  const protScore = Math.min(100, proteinRatio * 100);
  const trainScore = workoutsGoal > 0 ? Math.min(100, (workoutsDone / workoutsGoal) * 100) : 100;
  const stepScore = stepsGoal > 0 ? Math.min(100, (stepsAvg / stepsGoal) * 100) : 100;
  const sleepScore = sleepAvg > 0 ? Math.min(100, (sleepAvg / 7.5) * 100) : 70;
  const waterScore = Math.min(100, waterRatio * 100);
  const medScore = Math.min(100, medAdherence);

  const parts = [
    { key: 'protein', label: 'Protein', score: Math.round(protScore), weight: 20 },
    { key: 'calories', label: 'Calories', score: Math.round(calScore), weight: 15 },
    { key: 'training', label: 'Training', score: Math.round(trainScore), weight: 20 },
    { key: 'steps', label: 'Steps', score: Math.round(stepScore), weight: 15 },
    { key: 'sleep', label: 'Sleep', score: Math.round(sleepScore), weight: 10 },
    { key: 'water', label: 'Hydration', score: Math.round(waterScore), weight: 10 },
    { key: 'meds', label: 'Medicines', score: Math.round(medScore), weight: 10 },
  ];
  const total = Math.round(parts.reduce((s, p) => s + (p.score * p.weight) / 100, 0));
  const grade = total >= 85 ? 'Excellent' : total >= 70 ? 'Good' : total >= 50 ? 'Fair' : 'Needs focus';
  return { score: total, grade, parts };
}

export function weeklyReport({ foodDays = [], workouts = [], daily = [], meds = [], medLogs = [], targets = {} } = {}) {
  const avgKcal = foodDays.length ? Math.round(foodDays.reduce((s, d) => s + d.kcal, 0) / foodDays.length) : 0;
  const avgProtein = foodDays.length ? Math.round(foodDays.reduce((s, d) => s + d.p, 0) / foodDays.length) : 0;
  const stepsAvg = daily.length ? Math.round(daily.reduce((s, d) => s + (d.steps || 0), 0) / daily.length) : 0;
  const sleepAvg = daily.length ? +(daily.reduce((s, d) => s + (d.sleep_hours || 0), 0) / daily.length).toFixed(1) : 0;
  const medAdh = adherence(meds, medLogs, 7);
  const score = healthScore({
    kcalRatio: targets.kcal ? avgKcal / targets.kcal : 1,
    proteinRatio: targets.protein ? avgProtein / targets.protein : 1,
    workoutsDone: workouts.length,
    workoutsGoal: 4,
    stepsAvg,
    sleepAvg,
    medAdherence: medAdh,
  });
  return { avgKcal, avgProtein, workoutsDone: workouts.length, stepsAvg, sleepAvg, medAdh, score };
}
