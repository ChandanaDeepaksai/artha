// Tiny assertion helpers for the browser test runner. Each throws on failure.

const show = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));

export function eq(actual, expected, msg) {
  const norm = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
  const a = norm(actual);
  const e = norm(expected);
  if (a === e || (Number.isNaN(a) && Number.isNaN(e))) return;
  throw new Error(`${msg ? msg + ': ' : ''}expected ${show(expected)}, got ${show(actual)}`);
}

export function ok(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

export function near(a, b, eps = 0.01, msg) {
  if (typeof a !== 'number' || typeof b !== 'number' || !(Math.abs(a - b) <= eps)) {
    throw new Error(`${msg ? msg + ': ' : ''}expected ${show(b)} ± ${eps}, got ${show(a)}`);
  }
}
