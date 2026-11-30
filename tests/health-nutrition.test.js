import { assert, suite } from './assert.js';
import { bmr, tdee, calorieTarget, proteinTarget, eatingPatternInfo } from '../public/health/js/core/nutrition.js';
import { planDay, shoppingList } from '../public/health/js/core/meal-planner.js';

suite('health-nutrition', (test) => {
  test('bmr calculates Mifflin-St Jeor', () => {
    const val = bmr({ sex: 'M', weight: 70, height: 175, age: 30 });
    assert(val > 1600 && val < 1700, 'male BMR in expected range');
  });
  test('calorieTarget respects BMR floor', () => {
    const p = { sex: 'F', weight: 60, height: 160, age: 28, activity: 'lightly', goal: 'lose' };
    assert(calorieTarget(p) >= bmr(p), 'never below BMR');
  });
  test('proteinTarget meets ICMR-NIN minimum 0.83g/kg', () => {
    const p = { weight: 70 };
    assert(proteinTarget(p) >= 70 * 0.83, 'meets 0.83g/kg');
  });
  test('planDay returns exact mealsPerDay count', () => {
    assert(planDay({ mealsPerDay: 1, diet: 'veg' }, '2026-11-30').length === 1, '1 meal');
    assert(planDay({ mealsPerDay: 3, diet: 'veg' }, '2026-11-30').length === 3, '3 meals');
  });
  test('eatingPatternInfo returns pros and cons', () => {
    const info = eatingPatternInfo(1, { diet: 'veg' });
    assert(info.pros.length > 0 && info.cons.length > 0, 'has pros and cons');
  });
  test('shoppingList groups ingredients', () => {
    const meals = planDay({ mealsPerDay: 2, diet: 'veg' }, '2026-11-30');
    assert(Array.isArray(shoppingList(meals)), 'returns array');
  });
});
