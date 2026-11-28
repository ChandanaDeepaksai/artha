// Planner preferences — forecast length & buffer, debt rates/minimums, extra payment and the
// financial-freedom inputs. Kept per user in this browser (they are what-if settings, not data).
import { getState } from './store.js';

function keyFor() {
  const s = getState();
  return `artha.plan.${(s.user && s.user.id) || s.mode || 'local'}`;
}

export function loadPlanPrefs() {
  try {
    const v = JSON.parse(localStorage.getItem(keyFor()) || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Shallow-merge a patch into the saved preferences and return the result. */
export function savePlanPrefs(patch) {
  const next = { ...loadPlanPrefs(), ...(patch || {}) };
  try { localStorage.setItem(keyFor(), JSON.stringify(next)); } catch { /* storage full or blocked */ }
  return next;
}

/** Forecast options shared by the Planner, the dashboard card and the assistant. */
export function forecastPrefs(prefs = loadPlanPrefs()) {
  return { days: [30, 60, 90].includes(prefs.days) ? prefs.days : 60, buffer: Math.max(0, Number(prefs.buffer) || 0) };
}

export const FREEDOM_KEYS = ['annualExpenses', 'invested', 'monthlySavings', 'returnPct', 'inflationPct', 'swrPct', 'age'];

/** Financial-freedom inputs: defaults derived from data, overridden by what was set on the Planner. */
export function freedomPrefs(base, prefs = loadPlanPrefs()) {
  const saved = prefs.freedom && typeof prefs.freedom === 'object' ? prefs.freedom : {};
  const out = { ...base };
  for (const k of FREEDOM_KEYS) if (saved[k] != null && saved[k] !== '' && Number.isFinite(Number(saved[k]))) out[k] = Number(saved[k]);
  return out;
}
