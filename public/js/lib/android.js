// Bridge to the Artha Android app. The app opens this website in a WebView and injects
// `window.ArthaAndroid` (see android/README.md for the contract). Native → web events arrive as
// `window` CustomEvents named 'artha-android' with { type, ... } in `detail`.
import { useEffect, useState } from './ui.js';

const listeners = new Set();
let listening = false;

function onEvent(e) {
  const d = (e && e.detail) || {};
  for (const l of [...listeners]) {
    try { l(d); } catch (err) { console.warn('[artha-android]', err); }
  }
}

export function isAndroidApp() {
  return typeof window !== 'undefined' && !!window.ArthaAndroid && typeof window.ArthaAndroid.getInfo === 'function';
}

/** Parsed `ArthaAndroid.getInfo()` or null outside the app. */
export function androidInfo() {
  if (!isAndroidApp()) return null;
  try { return JSON.parse(window.ArthaAndroid.getInfo() || '{}'); } catch { return null; }
}

/** Subscribe to native events. Returns an unsubscribe function. */
export function onAndroid(cb) {
  if (!listening && typeof window !== 'undefined') {
    window.addEventListener('artha-android', onEvent);
    listening = true;
  }
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Calls a bridge method if it exists. Returns false when not inside the app. */
export function androidCall(method, ...args) {
  if (!isAndroidApp() || typeof window.ArthaAndroid[method] !== 'function') return false;
  try {
    window.ArthaAndroid[method](...args);
    return true;
  } catch (e) {
    console.warn('[artha-android]', method, e);
    return false;
  }
}

/** 'android-app' | 'android' | 'ios' | 'desktop' */
export function platform() {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  if (isAndroidApp() || /ArthaAndroid\//.test(ua)) return 'android-app';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
  return 'desktop';
}

/** The private capture URL the phone posts bank SMS to. */
export const captureUrl = (token) => `${location.origin}/api/ingest?token=${token}`;

/** True when the app is already forwarding SMS with this capture key. */
export function isConnectedTo(info, token) {
  return !!(info && info.connected && token && info.endpointId && info.endpointId === String(token).slice(-6));
}

/** Connects the Android app to this account (it asks for SMS permission the first time). */
export function connectAndroid(token) {
  if (!token) return false;
  return androidCall('connect', captureUrl(token));
}

/**
 * A screenshot or text the user shared to the app from another app (Deals), taken once:
 * { kind: 'image', dataUrl, mime, name } | { kind: 'text', text, subject } | null.
 */
export function takeShared() {
  if (!isAndroidApp() || typeof window.ArthaAndroid.takeShared !== 'function') return null;
  try {
    const raw = window.ArthaAndroid.takeShared();
    const data = raw ? JSON.parse(raw) : null;
    return data && (data.dataUrl || data.text) ? data : null;
  } catch (e) {
    console.warn('[artha-android] takeShared', e);
    return null;
  }
}

/** Asks the app for bank SMS from the last `days` days → Promise<[{ text, sender, date }]>. */
export function readSmsHistory(days = 90, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    if (!isAndroidApp()) { reject(new Error('Open Artha in the Android app to import messages from this phone')); return; }
    let off = () => {};
    const timer = setTimeout(() => { off(); reject(new Error('Reading messages took too long — please try again')); }, timeoutMs);
    off = onAndroid((d) => {
      if (d.type !== 'sms-history') return;
      clearTimeout(timer);
      off();
      if (d.error) reject(new Error(d.error === 'permission' ? 'Allow SMS access to import your past bank messages' : String(d.error)));
      else resolve(Array.isArray(d.items) ? d.items : []);
    });
    if (!androidCall('readSmsHistory', days)) {
      clearTimeout(timer);
      off();
      reject(new Error('This version of the app cannot import messages'));
    }
  });
}

/** Live `getInfo()` that refreshes on native events, when the app returns to the foreground and every 15 s. */
export function useAndroid() {
  const [info, setInfo] = useState(() => androidInfo());
  useEffect(() => {
    if (!isAndroidApp()) return undefined;
    const refresh = () => setInfo(androidInfo());
    const off = onAndroid(refresh);
    const onVis = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVis);
    const id = setInterval(refresh, 15000);
    return () => { off(); document.removeEventListener('visibilitychange', onVis); clearInterval(id); };
  }, []);
  return info;
}

/**
 * Brand-SMS coupons (opt-in): the app forwards promo messages from Swiggy, Zomato, Amazon… to your Artha.
 * Resolves with the app's resulting state (it stays off while the phone isn't connected).
 */
export function setOfferSms(on, timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (!isAndroidApp()) { resolve(false); return; }
    let off = () => {};
    const timer = setTimeout(() => { off(); const i = androidInfo(); resolve(!!(i && i.offerSms)); }, timeoutMs);
    off = onAndroid((d) => {
      if (d.type !== 'offerSms') return;
      clearTimeout(timer);
      off();
      resolve(!!d.on);
    });
    if (!androidCall('setOfferSms', !!on)) { clearTimeout(timer); off(); resolve(false); }
  });
}

// ------------------------------------------------------------------ Artha Health (app 1.3.0+): Health Connect + reminders
function bridgeJson(method, fallback = null) {
  if (!isAndroidApp() || typeof window.ArthaAndroid[method] !== 'function') return fallback;
  try { const raw = window.ArthaAndroid[method](); return raw ? JSON.parse(raw) : fallback; } catch (e) { console.warn('[artha-android]', method, e); return fallback; }
}

/** { available, reason?, sdk, granted: [types], missing: [types], history } or null when the app can't read Health Connect. */
export const healthInfo = () => bridgeJson('healthInfo', null);

/** Wait for one native event of `type` after calling `method(...args)`. Rejects on timeout or when the call isn't supported. */
function callAndWait(method, args, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (!isAndroidApp() || typeof window.ArthaAndroid[method] !== 'function') { reject(new Error('Update the Artha app to connect Health Connect')); return; }
    let off = () => {};
    const timer = setTimeout(() => { off(); reject(new Error('The phone took too long to answer — please try again')); }, timeoutMs);
    off = onAndroid((d) => {
      if (!d || d.type !== type) return;
      clearTimeout(timer);
      off();
      if (d.error) reject(new Error(String(d.error))); else resolve(d);
    });
    if (!androidCall(method, ...args)) { clearTimeout(timer); off(); reject(new Error('This version of the app can’t do that yet')); }
  });
}

/** Ask for Health Connect access → { granted, missing }. */
export const requestHealth = () => callAndWait('requestHealth', [], 'health-permission', 180000);
/** Daily summaries from Health Connect for the last `days` days → { from, to, days: [...] }. */
export const readHealthData = (days = 30) => callAndWait('readHealth', [Math.max(1, Math.min(90, Math.round(days)))], 'health-data', 60000);
export const openHealthSettings = () => androidCall('openHealthSettings');

/** Schedule phone reminders (medicines, water, workout log, weigh-in). Returns false outside the app or on old versions. */
export function setPhoneReminders(list) {
  if (!isAndroidApp() || typeof window.ArthaAndroid.setReminders !== 'function') return false;
  return androidCall('setReminders', JSON.stringify(Array.isArray(list) ? list : []));
}
/** { exact, notifications, count, next } or null. */
export const phoneReminderInfo = () => bridgeJson('reminderInfo', null);
/** Notification actions taken while Artha Health wasn't open: [{ id, kind, date, time, action, at }] (the queue is cleared). */
export const takeReminderEvents = () => { const v = bridgeJson('takeReminderEvents', []); return Array.isArray(v) ? v : []; };

// ------------------------------------------------------------------ Artha Jobs (app 1.4.0+): LinkedIn notifications
/** { on, access, connected } — switched on in Artha, allowed in Android's notification access, app linked to your account. */
export const linkedInInfo = () => bridgeJson('linkedInInfo', null);
export const setLinkedInAlerts = (on) => androidCall('setLinkedInAlerts', !!on);
/** Opens Android's "Device & app notifications" list, where Artha has to be allowed. */
export const openNotificationAccess = () => androidCall('openNotificationAccess');
