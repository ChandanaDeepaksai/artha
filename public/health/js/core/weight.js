// Weight trend (EWMA), stats, Asian BMI cutoffs, plateau detection, adaptive TDEE.
export function ewmaTrend(entries = [], alpha = 0.25) {
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : 1));
  let trend = null;
  return sorted.map((e) => {
    const w = Number(e.weight_kg);
    trend = trend == null ? w : trend + alpha * (w - trend);
    return { ...e, weight_kg: w, trend: +trend.toFixed(2) };
  });
}

export function bmiCategory(weightKg, heightCm, asian = true) {
  const h = (Number(heightCm) || 165) / 100;
  const bmi = +(Number(weightKg) / (h * h)).toFixed(1);
  if (asian) {
    if (bmi < 18.5) return { bmi, label: 'Underweight' };
    if (bmi < 23.0) return { bmi, label: 'Normal' };
    if (bmi < 25.0) return { bmi, label: 'Overweight' };
    return { bmi, label: 'Obese' };
  }
  if (bmi < 18.5) return { bmi, label: 'Underweight' };
  if (bmi < 25.0) return { bmi, label: 'Normal' };
  if (bmi < 30.0) return { bmi, label: 'Overweight' };
  return { bmi, label: 'Obese' };
}

export function detectPlateau(trendSeries = [], days = 14) {
  if (trendSeries.length < days) return false;
  const slice = trendSeries.slice(-days);
  const diff = Math.abs(slice[slice.length - 1].trend - slice[0].trend);
  return diff < 0.2;
}

export function weightStats(entries = [], goalKg = null) {
  const series = ewmaTrend(entries);
  if (!series.length) return { current: null, trend: null, change7d: null, change30d: null, paceKgWeek: null, projectedDate: null, plateau: false };
  const last = series[series.length - 1];
  const at7 = series.length >= 7 ? series[series.length - 7] : series[0];
  const at30 = series.length >= 30 ? series[series.length - 30] : series[0];
  const change7d = +(last.trend - at7.trend).toFixed(2);
  const change30d = +(last.trend - at30.trend).toFixed(2);
  const spanDays = Math.max(1, Math.round((new Date(last.date) - new Date(at30.date)) / 86400000));
  const paceKgWeek = +((change30d / spanDays) * 7).toFixed(2);
  let projectedDate = null;
  if (goalKg && paceKgWeek !== 0) {
    const remaining = goalKg - last.trend;
    if ((remaining < 0 && paceKgWeek < 0) || (remaining > 0 && paceKgWeek > 0)) {
      const weeks = remaining / paceKgWeek;
      if (weeks > 0 && weeks < 260) {
        const d = new Date(last.date);
        d.setDate(d.getDate() + Math.round(weeks * 7));
        projectedDate = d.toISOString().slice(0, 10);
      }
    }
  }
  return {
    current: last.weight_kg,
    trend: last.trend,
    change7d,
    change30d,
    paceKgWeek,
    projectedDate,
    plateau: detectPlateau(series),
    series,
  };
}

export function adaptiveTdee(avgKcal, weeklyWeightChangeKg) {
  if (!(avgKcal > 0)) return null;
  // 1 kg body weight ≈ 7700 kcal
  const dailyDelta = (Number(weeklyWeightChangeKg) || 0) * 7700 / 7;
  return Math.round(avgKcal - dailyDelta);
}
