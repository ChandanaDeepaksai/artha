// Health file import: Samsung Health "Download personal data" CSVs (weight, steps) and simple spreadsheets
// with a date and a weight (and/or steps) column. Pure and Node-safe — the page reads the file, this parses it.

/** Minimal CSV parser (quotes, escaped quotes, commas / semicolons / tabs). */
export function parseCsv(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const first = src.split(/\r?\n/).find((l) => l.trim()) || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const norm = (h) => String(h || '').trim().toLowerCase().replace(/^.*\./, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const DATE_COLS = ['date', 'day', 'day_time', 'start_time', 'create_time', 'datetime', 'date_time', 'timestamp', 'time', 'measured_at', 'recorded_at'];
const KG_COLS = ['weight', 'weight_kg', 'kg', 'body_weight', 'bodyweight', 'mass'];
const LB_COLS = ['weight_lb', 'weight_lbs', 'lb', 'lbs', 'pounds'];
const FAT_COLS = ['body_fat', 'body_fat_percent', 'body_fat_pct', 'fat_percent', 'bodyfat', 'fat'];
const STEP_COLS = ['step_count', 'steps', 'step', 'total_steps'];

function pad(n) { return String(n).padStart(2, '0'); }
function isoFromParts(y, m, d) {
  const Y = Number(y); const M = Number(m); const D = Number(d);
  if (!(Y > 1990 && Y < 2100 && M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
  return `${Y}-${pad(M)}-${pad(D)}`;
}
/** Local date + minutes after midnight in `timeZone` for an epoch (ms). */
function zoned(ms, timeZone) {
  try {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
  } catch {
    const d = new Date(ms);
    return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
}
/** 'UTC+0530' / '+05:30' → minutes. */
function offsetMinutes(s) {
  const m = String(s || '').match(/([+-])(\d{1,2}):?(\d{2})?/);
  if (!m) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

/**
 * A date cell → { date: 'YYYY-MM-DD', min } (min = minutes after midnight, for picking the morning reading).
 * Handles epoch ms/s, ISO 'YYYY-MM-DD[ T]HH:MM', Samsung 'YYYY-MM-DD HH:MM:SS.sss' (UTC + time_offset), and day-first
 * 'DD/MM/YYYY' / 'DD-MM-YYYY' (India) — month-first only when the first number can't be a month.
 */
export function parseDateCell(v, { timeZone = 'Asia/Kolkata', offset = null } = {}) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) {
    const ms = s.length === 13 ? Number(s) : Number(s) * 1000;
    return zoned(ms, timeZone);
  }
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) {
    const date = isoFromParts(m[1], m[2], m[3]);
    if (!date) return null;
    const min = m[4] != null ? Number(m[4]) * 60 + Number(m[5]) : null;
    if (offset != null && min != null) {
      // Samsung exports UTC times plus a separate offset column.
      const ms = Date.parse(`${date}T${pad(Math.floor(min / 60))}:${pad(min % 60)}:00Z`) + offset * 60000;
      const d = new Date(ms);
      return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
    }
    if (min != null && /(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) {
      const ms = Date.parse(s.replace(' ', 'T'));
      if (Number.isFinite(ms)) return zoned(ms, timeZone);
    }
    return { date, min };
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:[ T,]+(\d{1,2}):(\d{2}))?/);
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3];
    let d = m[1];
    let mo = m[2];
    if (Number(mo) > 12 && Number(d) <= 12) [d, mo] = [mo, d];
    const date = isoFromParts(y, mo, d);
    return date ? { date, min: m[4] != null ? Number(m[4]) * 60 + Number(m[5]) : null } : null;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? zoned(ms, timeZone) : null;
}

const num = (v) => {
  const t = String(v == null ? '' : v).trim().replace(/,/g, '.').replace(/[^0-9.+-]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

/**
 * Parse a health CSV → { kind: 'weight'|'steps'|'mixed'|'unknown', body: [{ date, kg, body_fat? }], daily: [{ date, steps }],
 * rows, skipped, from, to, error? }. One weight per day (the earliest reading — usually the morning one) and the highest
 * step count per day (so several devices aren't double-counted).
 */
export function parseHealthCsv(text, { timeZone = 'Asia/Kolkata', fileName = '' } = {}) {
  const rows = parseCsv(text);
  const out = { kind: 'unknown', body: [], daily: [], rows: 0, skipped: 0, from: null, to: null };
  if (!rows.length) return { ...out, error: 'The file is empty' };
  // Samsung puts a metadata line ("com.samsung.health.weight,6313002,3") above the real header, so prefer a row that has
  // both a date column and a value column.
  const hasDate = (r) => r.map(norm).some((c) => DATE_COLS.includes(c));
  const hasValue = (r) => r.map(norm).some((c) => [...KG_COLS, ...LB_COLS, ...STEP_COLS, 'count'].includes(c));
  let h = rows.findIndex((r, i) => i < 4 && hasDate(r) && hasValue(r));
  if (h < 0) h = rows.findIndex((r, i) => i < 4 && (hasDate(r) || hasValue(r)));
  if (h < 0) return { ...out, error: 'Couldn’t find a date or weight column in this file' };
  const head = rows[h].map(norm);
  const col = (names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const iDate = col(DATE_COLS);
  const iKg = col(KG_COLS);
  const iLb = iKg < 0 ? col(LB_COLS) : -1;
  const iFat = col(FAT_COLS);
  const stepFile = /step|pedometer/i.test(fileName) || head.some((c) => /step/.test(c));
  const iSteps = col(STEP_COLS) >= 0 ? col(STEP_COLS) : stepFile ? head.indexOf('count') : -1;
  const iOff = head.indexOf('time_offset');
  if (iDate < 0) return { ...out, error: 'Couldn’t find a date column in this file' };
  if (iKg < 0 && iLb < 0 && iSteps < 0) return { ...out, error: 'Couldn’t find a weight or steps column in this file' };

  const weights = new Map();
  const steps = new Map();
  for (const r of rows.slice(h + 1)) {
    out.rows += 1;
    const when = parseDateCell(r[iDate], { timeZone, offset: iOff >= 0 ? offsetMinutes(r[iOff]) : null });
    if (!when) { out.skipped += 1; continue; }
    let used = false;
    let kg = iKg >= 0 ? num(r[iKg]) : iLb >= 0 && num(r[iLb]) != null ? num(r[iLb]) * 0.45359237 : null;
    if (kg != null && kg > 20 && kg < 350) {
      kg = Math.round(kg * 10) / 10;
      const fat = iFat >= 0 ? num(r[iFat]) : null;
      const prev = weights.get(when.date);
      const min = when.min == null ? 720 : when.min;
      if (!prev || min < prev.min) weights.set(when.date, { date: when.date, kg, ...(fat != null && fat > 2 && fat < 75 ? { body_fat: Math.round(fat * 10) / 10 } : {}), min });
      used = true;
    }
    const st = iSteps >= 0 ? num(r[iSteps]) : null;
    if (st != null && st >= 0 && st < 150000 && Number.isInteger(Math.round(st))) {
      steps.set(when.date, Math.max(steps.get(when.date) || 0, Math.round(st)));
      used = true;
    }
    if (!used) out.skipped += 1;
  }
  out.body = [...weights.values()].map(({ min, ...w }) => w).sort((a, b) => (a.date < b.date ? -1 : 1));
  out.daily = [...steps.entries()].filter(([, v]) => v > 0).map(([date, v]) => ({ date, steps: v })).sort((a, b) => (a.date < b.date ? -1 : 1));
  out.kind = out.body.length && out.daily.length ? 'mixed' : out.body.length ? 'weight' : out.daily.length ? 'steps' : 'unknown';
  const dates = [...out.body.map((b) => b.date), ...out.daily.map((d) => d.date)].sort();
  out.from = dates[0] || null;
  out.to = dates[dates.length - 1] || null;
  if (out.kind === 'unknown') out.error = 'No weights or step counts were found in this file';
  return out;
}
