// Medicine schedule, adherence, refill days, next dose, food timing warnings.
export function dosesPerDay(med) {
  return Array.isArray(med?.times) && med.times.length ? med.times.length : 1;
}

export function doseStatus(med, time, logs = [], date) {
  const log = logs.find((l) => l.med_id === med.id && l.date === date && l.scheduled_time === time);
  if (log) return log.status; // 'taken' | 'skipped'
  return 'pending';
}

export function adherence(meds = [], logs = [], days = 7) {
  const expected = meds.reduce((s, m) => s + dosesPerDay(m) * days, 0);
  if (!expected) return 100;
  const taken = logs.filter((l) => l.status === 'taken').length;
  return Math.min(100, Math.round((taken / expected) * 100));
}

export function refillDays(med) {
  const perDay = dosesPerDay(med);
  if (!(med?.stock_count > 0) || !perDay) return 0;
  return Math.floor(med.stock_count / perDay);
}

export function nextDose(meds = [], logs = [], date, nowHHMM = '12:00') {
  const pending = [];
  for (const m of meds) {
    for (const t of m.times || ['08:00']) {
      if (doseStatus(m, t, logs, date) === 'pending' && t >= nowHHMM) {
        pending.push({ med: m, time: t });
      }
    }
  }
  pending.sort((a, b) => (a.time < b.time ? -1 : 1));
  return pending[0] || null;
}

export function todayReminders(meds = [], logs = [], date) {
  const list = [];
  for (const m of meds) {
    for (const t of m.times || ['08:00']) {
      list.push({ med: m, time: t, status: doseStatus(m, t, logs, date) });
    }
  }
  return list.sort((a, b) => (a.time < b.time ? -1 : 1));
}

export function foodTimingWarning(med, windowStart = '08:00', windowEnd = '21:00') {
  if (!med || med.food_rule !== 'with_food') return null;
  const clash = (med.times || []).find((t) => t < windowStart || t > windowEnd);
  if (!clash) return null;
  return `${med.name} at ${clash} needs food, which is outside your ${windowStart}–${windowEnd} eating window.`;
}
