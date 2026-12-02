// Artha Trade — when does the market move? The average hourly range (high − low as a % of the open) by weekday × hour in
// India time (IST = UTC+5:30, no daylight saving), the busiest and quietest hours, weekend vs weekday, and plain-English
// take-aways for the Markets page.
//
// Pure ES module (no DOM, no network, no clock) — runs in the browser and in Node.
// Conventions
//   • candles: { time /* unix seconds of the bar's open */, open, high, low, close } in any order (duplicates dropped).
//   • A candle is filed under the weekday and hour of its open in IST: a bar opening 03:30 UTC → 09:00 IST → hour 9.
//     Delta's hourly bars open on the UTC hour, i.e. at :30 IST, so `minute` (30) tells the UI how to label them.
//   • Ranges are fractions (0.006 = 0.6 %). Nothing throws on short or malformed input.

export const IST_OFFSET_MIN = 330;
export const WEEKDAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const avgOf = (g) => (g.n ? g.sum / g.n : null);
const andList = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** Weekday (0 = Monday … 6 = Sunday), hour and minute of a unix-seconds time at a fixed UTC offset (IST by default). */
export function zonedParts(sec, offsetMin = IST_OFFSET_MIN) {
  const d = new Date((Number(sec) + offsetMin * 60) * 1000);
  return { day: (d.getUTCDay() + 6) % 7, hour: d.getUTCHours(), minute: d.getUTCMinutes() };
}

/** High − low as a fraction of the open, or null for a malformed candle. */
export function candleRange(c) {
  if (!c) return null;
  const o = Number(c.open);
  const h = Number(c.high);
  const l = Number(c.low);
  if (!(o > 0) || !isNum(h) || !isNum(l) || h < l) return null;
  return (h - l) / o;
}

/** 'HH:MM' for an hour bucket that starts `minute` past the hour. */
export const hhmm = (hour, minute = 0) => `${String(((hour % 24) + 24) % 24).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/** Hour buckets as readable spans: [18, 19, 20] → '18:30–21:30', [3, 9] → '03:30–04:30 and 09:30–10:30' (23 → 0 wraps). */
export function hoursText(hours, minute = 0) {
  const hs = [...new Set((hours || []).filter((h) => isNum(h) && h >= 0 && h < 24))].sort((a, b) => a - b);
  if (!hs.length) return '';
  const groups = [];
  for (const h of hs) {
    const g = groups[groups.length - 1];
    if (g && h === g[g.length - 1] + 1) g.push(h); else groups.push([h]);
  }
  if (groups.length > 1 && groups[0][0] === 0 && groups[groups.length - 1][groups[groups.length - 1].length - 1] === 23) {
    groups[0] = [...groups.pop(), ...groups[0]];
  }
  return andList(groups.map((g) => `${hhmm(g[0], minute)}–${hhmm(g[g.length - 1] + 1, minute)}`));
}

/**
 * Average hourly range by weekday × hour (IST by default).
 * opts: { offsetMin = 330, days } — `days` keeps only candles opening within that many days of the newest one.
 * → { cells: [7][24] { day, hour, avg, n }, byHour: [24] { hour, avg, n }, byDay: [7] { day, avg, n },
 *     overall, weekday, weekend, weekendRatio (weekend ÷ weekday), min, max (over filled cells), busiest / quietest
 *     (3 hours each, by byHour), peak { day, hour, avg }, count, from, to, days, minute }
 */
export function hourlyRanges(candles, { offsetMin = IST_OFFSET_MIN, days = null } = {}) {
  const list = (candles || []).filter((c) => c && isNum(Number(c.time)));
  let newest = -Infinity;
  for (const c of list) newest = Math.max(newest, Number(c.time));
  const since = days > 0 ? newest - days * 86400 : -Infinity;
  const cells = WEEKDAYS.map((_, day) => Array.from({ length: 24 }, (__, hour) => ({ day, hour, sum: 0, n: 0 })));
  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, sum: 0, n: 0 }));
  const byDay = WEEKDAYS.map((_, day) => ({ day, sum: 0, n: 0 }));
  const wk = { sum: 0, n: 0 };
  const we = { sum: 0, n: 0 };
  const all = { sum: 0, n: 0 };
  const minutes = new Map();
  const seen = new Set();
  let from = Infinity;
  let to = -Infinity;
  for (const c of list) {
    const t = Number(c.time);
    if (t <= since || seen.has(t)) continue;
    const r = candleRange(c);
    if (r == null) continue;
    seen.add(t);
    const { day, hour, minute } = zonedParts(t, offsetMin);
    for (const g of [cells[day][hour], byHour[hour], byDay[day], day >= 5 ? we : wk, all]) { g.sum += r; g.n += 1; }
    minutes.set(minute, (minutes.get(minute) || 0) + 1);
    from = Math.min(from, t);
    to = Math.max(to, t);
  }
  let minute = 0;
  let best = -1;
  for (const [m, n] of minutes) if (n > best || (n === best && m < minute)) { minute = m; best = n; }
  const fin = (g) => { const { sum, ...rest } = g; return { ...rest, avg: avgOf(g) }; };
  const outCells = cells.map((row) => row.map(fin));
  const hours = byHour.map(fin);
  const filled = outCells.flat().filter((c) => c.n);
  const ranked = hours.filter((h) => h.n).sort((a, b) => b.avg - a.avg || a.hour - b.hour);
  const quiet = hours.filter((h) => h.n).sort((a, b) => a.avg - b.avg || a.hour - b.hour);
  const peak = filled.length ? filled.reduce((m, c) => (c.avg > m.avg ? c : m)) : null;
  const weekday = avgOf(wk);
  const weekend = avgOf(we);
  return {
    cells: outCells, byHour: hours, byDay: byDay.map(fin),
    overall: avgOf(all), weekday, weekend, weekendRatio: weekday > 0 && weekend != null ? weekend / weekday : null,
    min: filled.length ? Math.min(...filled.map((c) => c.avg)) : null,
    max: filled.length ? Math.max(...filled.map((c) => c.avg)) : null,
    busiest: ranked.slice(0, 3).map((h) => h.hour), quietest: quiet.slice(0, 3).map((h) => h.hour),
    peak: peak ? { day: peak.day, hour: peak.hour, avg: peak.avg, n: peak.n } : null,
    count: all.n, from: all.n ? from : null, to: all.n ? to : null,
    days: all.n ? Math.round(((to - from) / 86400 + 1 / 24) * 10) / 10 : 0,
    minute,
  };
}

/** 0.00824 → '0.82%'. */
export const rangePct = (x) => (isNum(x) ? `${(x * 100).toFixed(2)}%` : '—');

/**
 * Colour scale for the heatmap: lo = the quietest slot, hi = the `clip` quantile of filled slots (a couple of spiky
 * hours would otherwise wash every other cell out). level(v) → 0…1, saturating above hi. null without data.
 */
export function heatScale(st, { clip = 0.92 } = {}) {
  const vals = st && st.cells ? st.cells.flat().filter((c) => c.n && isNum(c.avg)).map((c) => c.avg).sort((a, b) => a - b) : [];
  if (!vals.length) return null;
  const h = (vals.length - 1) * clip;
  const i = Math.floor(h);
  const hiQ = vals[i] + ((vals[Math.min(vals.length - 1, i + 1)] - vals[i]) * (h - i));
  const lo = vals[0];
  const hi = hiQ > lo ? hiQ : vals[vals.length - 1];
  const span = hi - lo;
  return { lo, hi, max: vals[vals.length - 1], clipped: hi < vals[vals.length - 1], level: (v) => (span > 0 ? Math.min(1, Math.max(0, (v - lo) / span)) : 0.5) };
}

/** "Weekends move 35% less" — null when either side is missing. */
export function weekendText(st) {
  const r = st && st.weekendRatio;
  if (!isNum(r)) return null;
  const d = Math.round((1 - r) * 100);
  if (Math.abs(d) < 5) return 'Weekends move about as much as weekdays';
  return d > 0 ? `Weekends move ${d}% less than weekdays` : `Weekends move ${-d}% more than weekdays`;
}

/** Share of the average in words: 0.5 → 'half', 0.62 → '62% of'. */
function shareText(x) {
  if (!isNum(x)) return '';
  if (Math.abs(x - 0.5) < 0.04) return 'about half';
  if (Math.abs(x - 1 / 3) < 0.03) return 'about a third of';
  if (Math.abs(x - 0.25) < 0.03) return 'about a quarter of';
  return `${Math.round(x * 100)}% of`;
}

/**
 * Take-aways for the Markets panel: [{ id, icon, tone, text }] — busiest hours, quietest hours, weekend vs weekday,
 * the single busiest slot and what it means. `tz` is only the label shown.
 */
export function seasonalityNotes(st, { tz = 'IST' } = {}) {
  if (!st || !st.count || !(st.overall > 0)) return [];
  const notes = [];
  const m = st.minute;
  const mean = (hs) => { const v = hs.map((h) => st.byHour[h].avg).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const busy = mean(st.busiest);
  const quiet = mean(st.quietest);
  if (busy != null) {
    notes.push({ id: 'busy', icon: 'local_fire_department', tone: 'warn', text: `Busiest: ${hoursText(st.busiest, m)} ${tz} — a typical hourly candle there spans ${rangePct(busy)}, ${(busy / st.overall).toFixed(1)}× the all-day average of ${rangePct(st.overall)}.` });
  }
  if (quiet != null) {
    notes.push({ id: 'quiet', icon: 'dark_mode', tone: '', text: `Quietest: ${hoursText(st.quietest, m)} ${tz} — about ${rangePct(quiet)} an hour, ${shareText(quiet / st.overall)} the average.` });
  }
  const wt = weekendText(st);
  if (wt) notes.push({ id: 'weekends', icon: 'calendar_month', tone: st.weekendRatio < 0.95 ? 'good' : st.weekendRatio > 1.05 ? 'warn' : '', text: `${wt} (${rangePct(st.weekend)} vs ${rangePct(st.weekday)} per hour).` });
  if (st.peak) notes.push({ id: 'peak', icon: 'bolt', tone: '', text: `Single busiest slot: ${WEEKDAYS[st.peak.day][1]} ${hhmm(st.peak.hour, m)} ${tz}, averaging ${rangePct(st.peak.avg)}.` });
  notes.push({ id: 'meaning', icon: 'info', tone: '', text: 'What this means: a stop that survives a quiet hour can be knocked out by ordinary noise in a busy one — the hour you trade matters as much as the setup.' });
  return notes;
}
