import { assert, suite } from './assert.js';
import { parseWorkout, e1rm, suggestSession } from '../public/health/js/core/workouts.js';
import { ewmaTrend, bmiCategory } from '../public/health/js/core/weight.js';
import { healthScore } from '../public/health/js/core/insights.js';

suite('health-training', (test) => {
  test('parseWorkout parses sets, reps, weight', () => {
    const res = parseWorkout('bench 4x8 60kg');
    assert(res.length === 1 && res[0].sets.length === 4, 'parsed 4 sets');
  });
  test('e1rm calculates Brzycki', () => {
    assert(Math.round(e1rm(60, 8)) > 70, 'e1RM > weight');
  });
  test('ewmaTrend smooths weights', () => {
    const t = ewmaTrend([{ date: '2026-11-01', kg: 72 }, { date: '2026-11-02', kg: 71.5 }]);
    assert(t.length === 2 && typeof t[1].trend === 'number', 'has trend');
  });
  test('bmiCategory uses Asian cut-offs', () => {
    assert(bmiCategory(24) === 'overweight', '24 is overweight');
  });
  test('healthScore returns 0-100', () => {
    const res = healthScore({ intake: { kcal: 2000, protein: 120 }, targets: { kcal: 2000, protein: 120 }, workouts: [], weights: [], daily: [], doses: [], meds: [] });
    assert(res.score >= 0 && res.score <= 100, 'score in range');
  });
  test('suggestSession returns a session', () => {
    const s = suggestSession({ split: 'ppl' }, []);
    assert(s && s.name, 'has session name');
  });
});
