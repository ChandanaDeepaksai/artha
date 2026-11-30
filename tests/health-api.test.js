import { assert, suite } from './assert.js';
import { isValidBarcode, mapOpenFoodFacts } from '../api/_lib/health-food.js';
import { validateCapture } from '../api/_lib/health-capture.js';
import { filterByDietAndAllergies } from '../api/_lib/health-ai.js';

suite('health-api', (test) => {
  test('isValidBarcode validates EAN-13 and UPC-A', () => {
    assert(isValidBarcode('8901058000115'), 'valid EAN-13');
    assert(!isValidBarcode('123'), 'invalid short code');
  });
  test('mapOpenFoodFacts maps product', () => {
    const p = mapOpenFoodFacts({ product: { product_name: 'Oats', nutriments: { 'energy-kcal_100g': 380, proteins_100g: 13 } } });
    assert(p.name === 'Oats' && p.kcal === 380, 'mapped');
  });
  test('validateCapture validates dose', () => {
    const d = validateCapture({ kind: 'dose', med_id: 'm1', date: '2026-11-30', time: '08:00', status: 'taken' });
    assert(d.kind === 'dose' && d.status === 'taken', 'valid dose');
  });
  test('filterByDietAndAllergies blocks allergens and non-veg for veg', () => {
    const ideas = [{ name: 'Chicken Curry' }, { name: 'Dal Tadka' }, { name: 'Peanut Chikki' }];
    const out = filterByDietAndAllergies(ideas, { diet: 'veg', allergies: ['peanut'] });
    assert(out.length === 1 && out[0].name === 'Dal Tadka', 'filtered');
  });
});
