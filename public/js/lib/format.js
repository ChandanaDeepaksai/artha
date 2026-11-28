// Number & money formatting (Indian grouping by default: ₹12,48,560 / ₹12.5L).
// Pure module: safe for browser and Node.

let CURRENCY = 'INR';
let LOCALE = 'en-IN';
const cache = new Map();

export function setCurrency(code = 'INR', locale) {
  CURRENCY = code || 'INR';
  LOCALE = locale || (CURRENCY === 'INR' ? 'en-IN' : 'en-US');
  cache.clear();
}

export const getCurrency = () => CURRENCY;

function nf(key, opts) {
  const k = `${LOCALE}|${CURRENCY}|${key}`;
  if (!cache.has(k)) {
    try {
      cache.set(k, new Intl.NumberFormat(LOCALE, opts));
    } catch {
      cache.set(k, new Intl.NumberFormat('en-IN', { ...opts, currency: opts.currency ? 'INR' : undefined }));
    }
  }
  return cache.get(k);
}

export function currencySymbol() {
  try {
    const parts = nf('sym', { style: 'currency', currency: CURRENCY, maximumFractionDigits: 0 }).formatToParts(0);
    return parts.find((p) => p.type === 'currency')?.value || '₹';
  } catch {
    return '₹';
  }
}

const trimZeros = (s) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

function compactNumber(n) {
  const a = Math.abs(n);
  if (CURRENCY === 'INR') {
    if (a >= 1e7) return trimZeros((a / 1e7).toFixed(a >= 1e9 ? 0 : 2)) + 'Cr';
    if (a >= 1e5) return trimZeros((a / 1e5).toFixed(a >= 1e6 ? 1 : 2)) + 'L';
    if (a >= 1e3) return trimZeros((a / 1e3).toFixed(a >= 1e4 ? 0 : 1)) + 'K';
    return String(Math.round(a));
  }
  if (a >= 1e9) return trimZeros((a / 1e9).toFixed(1)) + 'B';
  if (a >= 1e6) return trimZeros((a / 1e6).toFixed(1)) + 'M';
  if (a >= 1e3) return trimZeros((a / 1e3).toFixed(a >= 1e4 ? 0 : 1)) + 'K';
  return String(Math.round(a));
}

const MINUS = '\u2212';

/**
 * money(124856) -> '₹1,24,856'
 * money(-500, { sign: true }) -> '−₹500'; money(500, { sign: true }) -> '+₹500'
 * money(1250000, { compact: true }) -> '₹12.5L'
 */
export function money(value, { decimals = 0, sign = false, compact = false, symbol = true } = {}) {
  const n = Number(value) || 0;
  const neg = n < 0;
  let body;
  if (compact) {
    body = (symbol ? currencySymbol() : '') + compactNumber(n);
  } else if (symbol) {
    body = nf(`c${decimals}`, {
      style: 'currency', currency: CURRENCY,
      minimumFractionDigits: decimals, maximumFractionDigits: decimals,
    }).format(Math.abs(n));
  } else {
    body = nf(`n${decimals}`, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Math.abs(n));
  }
  if (neg) return MINUS + body;
  if (sign && n > 0) return '+' + body;
  return body;
}

/** Smart precision: show paise only when the amount has them. */
export function moneyExact(value, opts = {}) {
  const n = Number(value) || 0;
  const hasPaise = Math.abs(n % 1) > 0.004;
  return money(n, { ...opts, decimals: hasPaise ? 2 : 0 });
}

/** Split for styled hero numbers: { sign, symbol, int, dec } */
export function moneyParts(value, decimals = 0) {
  const n = Number(value) || 0;
  const symbol = currencySymbol();
  const int = nf('int', { maximumFractionDigits: 0 }).format(Math.trunc(Math.abs(n)));
  const dec = decimals ? '.' + Math.abs(n).toFixed(decimals).split('.')[1] : '';
  return { sign: n < 0 ? MINUS : '', symbol, int, dec };
}

export function num(value, decimals = 0) {
  return nf(`num${decimals}`, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(Number(value) || 0);
}

export function pct(ratio, decimals = 0) {
  const v = (Number(ratio) || 0) * 100;
  return `${v.toFixed(decimals)}%`;
}

export function signedPct(ratio, decimals = 0) {
  const v = (Number(ratio) || 0) * 100;
  if (Math.abs(v) < 0.5 / 10 ** decimals) return '0%';
  return `${v > 0 ? '+' : MINUS}${Math.abs(v).toFixed(decimals)}%`;
}

export const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : (many || one + 's')}`;

export function initials(name = '') {
  const parts = String(name).replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '·';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Parse user-entered amounts like '1,23,456.50' or '₹ 500'. */
export function parseMoneyInput(str) {
  if (typeof str === 'number') return str;
  const cleaned = String(str || '').replace(/[^0-9.\-]/g, '');
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

export function titleCase(s = '') {
  return String(s).toLowerCase().replace(/(^|[\s\-/(&.])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
}
