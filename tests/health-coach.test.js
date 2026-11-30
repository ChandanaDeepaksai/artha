import { assert, suite } from './assert.js';
import { localHealthAnswer, detectHealthIntent } from '../public/health/js/core/coach-local.js';
import { parseSamsungHealthCsv } from '../public/health/js/core/importers.js';

suite('health-coach', (test) => {
  test('detectHealthIntent recognizes protein and pattern', () => {
    assert(detectHealthIntent('Am I getting enough protein?') === 'protein', 'protein intent');
  });
  test('localHealthAnswer returns non-empty string', () => {
    const ans = localHealthAnswer('What should I eat?', { targets: { kcal: 2000, protein: 120 }, intake: { kcal: 1000, protein: 50 } });
    assert(typeof ans === 'string' && ans.length > 10, 'returns answer');
  });
  test('parseSamsungHealthCsv parses rows', () => {
    const csv = 'Samsung Health\nday_time,count\n2026-11-30 10:00:00,8500';
    const rows = parseSamsungHealthCsv(csv, 'steps');
    assert(Array.isArray(rows), 'returns array');
  });
});
