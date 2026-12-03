// Calendar helpers. Every date in Artha is a plain 'YYYY-MM-DD' string in the
// user's local calendar. Internally we use UTC-noon Date objects so that
// time zones and daylight-saving changes can never shift a day.
// Pure module: safe to import from the browser and from Node (serverless API).

export const pad = (n) => String(n).padStart(2, '0');

export function toDate(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
}

export function fromDate(dt) {
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Current local date + time, optionally in a specific IANA time zone. */
export function nowParts(timeZone) {
  const opts = {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  };
  if (timeZone) opts.timeZone = timeZone;
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-GB', opts).formatToParts(new Date());
  } catch {
    delete opts.timeZone;
    parts = new Intl.DateTimeFormat('en-GB', opts).formatToParts(new Date());
  }
  const g = (t) => parts.find((p) => p.type === t)?.value || '00';
  const hour = g('hour') === '24' ? '00' : g('hour');
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${hour}:${g('minute')}` };
}

export const todayStr = (timeZone) => nowParts(timeZone).date;

export function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function addDays(s, n) {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDate(d);
}

export function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  const dim = daysInMonth(t.getUTCFullYear(), t.getUTCMonth() + 1);
  t.setUTCDate(Math.min(d, dim));
  return fromDate(t);
}

/** Whole days from a to b (b - a). */
export function diffDays(a, b) {
  return Math.round((toDate(b) - toDate(a)) / 86400000);
}

/** 0 = Sunday ... 6 = Saturday */
export const weekday = (s) => toDate(s).getUTCDay();
export const isWeekend = (s) => {
  const w = weekday(s);
  return w === 0 || w === 6;
};

/** Monday of the week containing s. */
export function startOfWeek(s) {
  return addDays(s, -((weekday(s) + 6) % 7));
}

export function minDate(a, b) { return a < b ? a : b; }
export function maxDate(a, b) { return a > b ? a : b; }

/**
 * Budget period (a "month" that can start on any day 1-28, e.g. salary day).
 * Returns { start, end, days, key }.
 */
export function periodFor(s, startDay = 1) {
  const sd = Math.min(Math.max(parseInt(startDay, 10) || 1, 1), 28);
  const [y, m, d] = s.split('-').map(Number);
  let sy = y;
  let sm = m;
  if (d < sd) {
    sm -= 1;
    if (sm === 0) { sm = 12; sy -= 1; }
  }
  const start = `${sy}-${pad(sm)}-${pad(sd)}`;
  const nextStart = addMonths(start, 1);
  const end = addDays(nextStart, -1);
  return { start, end, days: diffDays(start, end) + 1, key: start, startDay: sd };
}

export function shiftPeriod(period, n) {
  return periodFor(addMonths(period.start, n), period.startDay || 1);
}

export function eachDay(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const monthShort = (s) => MONTHS[Number(s.slice(5, 7)) - 1];
export const monthLong = (s) => MONTHS_LONG[Number(s.slice(5, 7)) - 1];
export const dayShort = (s) => DAYS[weekday(s)];

export function periodLabel(p, { short = false } = {}) {
  if ((p.startDay || 1) === 1) {
    return short ? `${monthShort(p.start)} ${p.start.slice(2, 4)}` : `${monthLong(p.start)} ${p.start.slice(0, 4)}`;
  }
  return `${Number(p.start.slice(8))} ${monthShort(p.start)} – ${Number(p.end.slice(8))} ${monthShort(p.end)}`;
}

/** '12 Nov' */
export const fmtDayMonth = (s) => `${Number(s.slice(8, 10))} ${monthShort(s)}`;
/** '12 Nov 2026' */
export const fmtFull = (s) => `${Number(s.slice(8, 10))} ${monthShort(s)} ${s.slice(0, 4)}`;
/** 'Thu, 12 Nov' */
export const fmtDayName = (s) => `${dayShort(s)}, ${fmtDayMonth(s)}`;
/** 'Nov 2026' */
export const fmtMonthYear = (s) => `${monthShort(s)} ${s.slice(0, 4)}`;

export function fmtRelative(s, today) {
  const diff = diffDays(s, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday(s)];
  if (s.slice(0, 4) !== today.slice(0, 4)) return fmtFull(s);
  return fmtDayName(s);
}

/** Short form for tight rows: 'Today', 'Yesterday', 'Wed', '12 Nov' ('12 Nov 2025' in another year). */
export function fmtRelativeShort(s, today) {
  const diff = diffDays(s, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff > 1 && diff < 7) return dayShort(s);
  if (s.slice(0, 4) !== today.slice(0, 4)) return fmtFull(s);
  return fmtDayMonth(s);
}

/** 'in 3 days', 'today', 'tomorrow', '2 days ago' */
export function fmtDue(s, today) {
  const d = diffDays(today, s);
  if (d === 0) return 'today';
  if (d === 1) return 'tomorrow';
  if (d === -1) return 'yesterday';
  if (d > 1) return `in ${d} days`;
  return `${-d} days ago`;
}

export function greeting(time) {
  const h = Number(String(time || '12:00').slice(0, 2));
  if (h < 5) return 'Good evening';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

/** Next date (>= from) that falls on dayOfMonth (clamped to month length). */
export function nextMonthlyDate(dayOfMonth, from) {
  const [y, m] = from.split('-').map(Number);
  const dim = daysInMonth(y, m);
  const cand = `${y}-${pad(m)}-${pad(Math.min(dayOfMonth, dim))}`;
  if (cand >= from) return cand;
  const nm = addMonths(`${y}-${pad(m)}-01`, 1);
  const [y2, m2] = nm.split('-').map(Number);
  return `${y2}-${pad(m2)}-${pad(Math.min(dayOfMonth, daysInMonth(y2, m2)))}`;
}

export function advanceByFrequency(s, frequency, dueDay) {
  switch (frequency) {
    case 'weekly': return addDays(s, 7);
    case 'quarterly': return clampToDay(addMonths(s, 3), dueDay);
    case 'yearly': return addMonths(s, 12);
    default: return clampToDay(addMonths(s, 1), dueDay);
  }
}

function clampToDay(s, dueDay) {
  if (!dueDay) return s;
  const [y, m] = s.split('-').map(Number);
  return `${y}-${pad(m)}-${pad(Math.min(dueDay, daysInMonth(y, m)))}`;
}
