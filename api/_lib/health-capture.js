// Validates daily totals and dose reports from phones / Apple Shortcuts.
import { cleanNum, cleanText } from './health-util.js';

export function validateCapture(body) {
  if (!body || typeof body !== 'object') return { error: 'Invalid body' };
  if (body.kind === 'dose') {
    return {
      kind: 'dose',
      med_id: cleanText(body.med_id, 64),
      date: cleanText(body.date, 16),
      time: cleanText(body.time, 8),
      status: ['taken', 'skipped'].includes(body.status) ? body.status : 'taken',
    };
  }
  return {
    kind: 'daily',
    date: cleanText(body.date, 16),
    steps: cleanNum(body.steps, 0, 200000),
    sleep_min: cleanNum(body.sleep_min, 0, 1440),
    water_ml: cleanNum(body.water_ml, 0, 20000),
  };
}
