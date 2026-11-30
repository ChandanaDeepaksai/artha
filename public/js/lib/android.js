// Thin wrapper around the Android WebView bridge (window.ArthaAndroid).
const bridge = () => (typeof window !== 'undefined' ? window.ArthaAndroid || null : null);

function callJson(method, ...args) {
  const b = bridge();
  if (!b || typeof b[method] !== 'function') return null;
  try {
    const raw = b[method](...args);
    return typeof raw === 'string' && raw ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

export const isAndroid = () => Boolean(bridge());

export function healthInfo() {
  return callJson('healthInfo') || { supported: false, connected: false, permissions: [] };
}

export function requestHealth() {
  const b = bridge();
  if (!b || typeof b.requestHealth !== 'function') return Promise.resolve({ granted: false });
  return Promise.resolve(b.requestHealth());
}

export function readHealth(days = 7) {
  return Promise.resolve(callJson('readHealth', days) || { days: [], workouts: [] });
}

export function openHealthSettings() {
  const b = bridge();
  if (b && typeof b.openHealthSettings === 'function') b.openHealthSettings();
}

export function setReminders(list) {
  const b = bridge();
  if (!b || typeof b.setReminders !== 'function') return false;
  b.setReminders(JSON.stringify(list || []));
  return true;
}

export function reminderInfo() {
  return callJson('reminderInfo') || { scheduled: 0, exactAlarm: false };
}

export function takeReminderEvents() {
  return callJson('takeReminderEvents') || [];
}

export function setOfferSms(enabled) {
  const b = bridge();
  if (!b || typeof b.setOfferSms !== 'function') return Promise.resolve(false);
  return Promise.resolve(Boolean(b.setOfferSms(Boolean(enabled))));
}
