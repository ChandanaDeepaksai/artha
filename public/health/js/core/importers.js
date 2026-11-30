// CSV importers: Samsung Health exports & generic spreadsheets.
export function parseGenericCsv(text = '') {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  return lines.slice(1).map((line) => {
    const cols = line.split(',').map((c) => c.trim());
    const row = {};
    headers.forEach((h, i) => { row[h] = cols[i] ?? ''; });
    return row;
  });
}

export function parseSamsungHealthCsv(text = '') {
  const lines = String(text).trim().split(/\r?\n/).filter(Boolean);
  // Samsung Health CSVs often start with a metadata line before the header
  const startIdx = lines[0] && lines[0].includes('com.samsung.') && lines.length > 2 ? 1 : 0;
  return parseGenericCsv(lines.slice(startIdx).join('\n'));
}

export function extractMorningWeight(rows = []) {
  const byDate = new Map();
  for (const r of rows) {
    const date = (r.date || r.start_time || '').slice(0, 10);
    let w = Number(r.weight_kg || r.weight || r['com.samsung.health.weight.weight']);
    if (!date || !(w > 0)) continue;
    if (String(r.unit || '').toLowerCase() === 'lb') w = +(w * 0.453592).toFixed(2);
    if (!byDate.has(date)) byDate.set(date, { date, weight_kg: +w.toFixed(2) });
  }
  return Array.from(byDate.values()).sort((a, b) => (a.date < b.date ? -1 : 1));
}

export function extractDailySteps(rows = []) {
  const byDate = new Map();
  for (const r of rows) {
    const date = (r.date || r.day_time || '').slice(0, 10);
    const steps = Number(r.steps || r.count || r['com.samsung.health.step_count.count']);
    if (!date || !(steps >= 0)) continue;
    const prev = byDate.get(date) || 0;
    if (steps > prev) byDate.set(date, Math.round(steps));
  }
  return Array.from(byDate.entries()).map(([date, steps]) => ({ date, steps })).sort((a, b) => (a.date < b.date ? -1 : 1));
}
