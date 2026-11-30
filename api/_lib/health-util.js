// Small pure helpers shared by /api/health and its _lib modules: value cleaning, dates, clock times and time zones.
// No I/O and no Node-only APIs, so the browser test suite can import this file directly.

export const DEFAULT_TZ = 'Asia/Kolkata';
export const DAY_MS = 24 * 3600 * 1000;

export const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export const arr = (v) => (Array.isArray(v) ? v : []);
export const round = (n, d = 0) => { const f = 10 ** d; return Math.round(n * f) / f; };

/** Single-line trimmed text of at most `max` characters ('' when missing). */
export function text(v, max = 200) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Finite number from a number or a numeric string: "8,123" and "1,00,000" (thousands), "72,4" (decimal comma),
 * "72.4 kg" (leading number). null when there is none.
 */
export function num(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = /^\s*([-+]?(?:\d[\d,]*(?:\.\d+)?|\.\d+))/.exec(v);
  if (!m) return null;
  const s = /^[-+]?\d+,\d{1,2}$/.test(m[1]) ? m[1].replace(',', '.') : m[1].replace(/,/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Number clamped into [lo, hi] and rounded to `d` decimals; null when missing. */
export function clampNum(v, lo, hi, d = 0) {
  const n = num(v);
  return n == null ? null : round(Math.min(hi, Math.max(lo, n)), d);
}

/** Number inside [lo, hi] rounded to `d` decimals; null when missing or out of range. */
export function rangeNum(v, lo, hi, d = 0) {
  const n = num(v);
  return n == null || n < lo || n > hi ? null : round(n, d);
}

/** Lower-case words list from an array or a comma / newline separated string (deduped, capped). */
export function wordList(v, { max = 40, len = 40 } = {}) {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,;\n]+/) : [];
  const out = [];
  for (const x of raw) {
    const s = text(isObj(x) ? x.name : x, len).toLowerCase();
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------- dates and clock times

/** 'YYYY-MM-DD' when `v` is a real calendar date, else null. */
export function isoDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v ? v : null;
}

export const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** 0 = Sunday … 6 = Saturday (like Date#getDay). */
export const weekdayOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const dayNumber = (date) => Math.round(Date.parse(`${date}T00:00:00Z`) / DAY_MS);

/** 'HH:MM' (24 h) from '8:05', '08:05:00', '8.05', '8:05 pm'; '' when invalid. */
export function hhmm(v) {
  const m = /^\s*(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(?:([ap])\.?\s*m\.?)?\s*$/i.exec(String(v ?? ''));
  if (!m) return '';
  let h = Number(m[1]);
  const mi = Number(m[2]);
  if (m[3]) {
    if (h < 1 || h > 12) return '';
    h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0);
  }
  return h < 24 && mi < 60 ? `${String(h).padStart(2, '0')}:${m[2]}` : '';
}

export const minutesOf = (t) => { const s = hhmm(t); return s ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3)) : null; };

/** ISO timestamp from an ISO 8601 string or epoch seconds / milliseconds (2000–2100); null otherwise. */
export function isoTime(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  let t = NaN;
  if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) {
    const n = Number(v);
    t = n < 1e12 ? n * 1000 : n;
  } else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v.trim())) {
    t = Date.parse(v.trim().replace(' ', 'T'));
  }
  return Number.isFinite(t) && t > Date.UTC(2000, 0, 1) && t < Date.UTC(2100, 0, 1) ? new Date(t).toISOString() : null;
}

// ---------------------------------------------------------------- time zones

const formatters = new Map();
function formatter(tz) {
  let f = formatters.get(tz);
  if (!f) {
    const parts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, ...parts });
    formatters.set(tz, f);
  }
  return f;
}

/** A valid IANA time zone name, else Asia/Kolkata. */
export function validTz(tz) {
  const s = text(tz, 64);
  if (!s) return DEFAULT_TZ;
  try {
    formatter(s);
    return s;
  } catch {
    return DEFAULT_TZ;
  }
}

/** Wall-clock parts of the instant `ms` in `tz`: { date: 'YYYY-MM-DD', time: 'HH:MM', minutes, weekday }. */
export function localNow(ms, tz = DEFAULT_TZ) {
  const p = {};
  for (const part of formatter(validTz(tz)).formatToParts(new Date(ms))) p[part.type] = part.value;
  const hour = p.hour === '24' ? '00' : p.hour;
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, time: `${hour}:${p.minute}`, minutes: Number(hour) * 60 + Number(p.minute), weekday: weekdayOf(date) };
}

// ---------------------------------------------------------------- secrets

/** Removes every known secret (API keys, tokens) from a message before it is logged or returned. */
export function redact(message, secrets = []) {
  let s = String(message ?? '');
  for (const k of secrets) if (typeof k === 'string' && k.length >= 8) s = s.split(k).join('[redacted]');
  return s;
}
