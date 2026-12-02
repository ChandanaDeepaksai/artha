// Calendar-day boundaries in the user's time zone (daily loss limits are per local trading day,
// not per UTC day: in India the UTC day starts at 05:30 local time).
export const DEFAULT_DAY_TZ = 'Asia/Kolkata';

/** ISO timestamp (UTC) of local midnight that starts the day containing `date` in `timeZone`. */
export function startOfDayIso(date, timeZone = DEFAULT_DAY_TZ) {
  const d = date instanceof Date ? date : new Date(date);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(d);
    const get = (type) => Number((parts.find((p) => p.type === type) || {}).value);
    const y = get('year');
    const mo = get('month');
    const day = get('day');
    const localAsUtc = Date.UTC(y, mo - 1, day, get('hour'), get('minute'), get('second'));
    if (![y, mo, day].every(Number.isFinite) || !Number.isFinite(localAsUtc)) throw new Error('bad parts');
    const offset = localAsUtc - Math.floor(d.getTime() / 1000) * 1000; // local minus UTC, in ms
    return new Date(Date.UTC(y, mo - 1, day) - offset).toISOString();
  } catch {
    return `${d.toISOString().slice(0, 10)}T00:00:00.000Z`;
  }
}
