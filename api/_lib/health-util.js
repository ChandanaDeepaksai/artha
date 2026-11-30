// Health server utilities: cleaning, IST dates/times, secret redaction.
export function cleanText(v, max = 200) {
  return String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function cleanNum(v, min = 0, max = 1e6) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
}

export function istDate(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

export function istTime(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(11, 16);
}

export function redactSecrets(s) {
  return String(s || '').replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
}
