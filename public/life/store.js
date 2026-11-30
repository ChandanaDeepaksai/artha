// Shared reactive store for Artha's Life Suite sub-apps (Split, Tax, Vault, Focus, Travel, Home).
// Uses Supabase `life_modules` (with RLS + realtime) when signed in, or localStorage `artha.life.<id>.v1` in demo mode.
import { useEffect, useReducer } from '../js/lib/ui.js';
import { loadDemoBridge, loadCloudBridge } from './bridge.js';

const listeners = new Set();
let sb = null;
let live = null;
let modId = null;
let seedFn = null;

const state = {
  phase: 'boot', // boot | auth | ready | error
  mode: null,    // demo | cloud
  cloudEnabled: false,
  setupNeeded: false,
  error: null,
  user: null,
  data: {},
  bridge: { money: { accounts: [], categories: [], transactions: [], goals: [], bills: [], profile: {} }, trade: { plans: [], settings: {} }, health: { profile: {}, body: [], foods: [], workouts: [], meds: [], medLogs: [], daily: [] } },
  modal: null,
  dialog: null,
  toasts: [],
  version: 0,
};

function notify() {
  state.version += 1;
  for (const fn of listeners) fn();
}
function setL(patch) { Object.assign(state, patch); notify(); }

export const getL = () => state;
export function useL() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => {
    listeners.add(force);
    if (state.version !== seen) force();
    return () => listeners.delete(force);
  }, []);
  return state;
}

const demoKey = () => `artha.life.${modId}.v1`;
function readDemo() {
  try {
    const raw = JSON.parse(localStorage.getItem(demoKey()) || 'null');
    if (raw && raw.version) return raw;
  } catch { /* ignore */ }
  const fresh = { version: 1, ...(seedFn ? seedFn(state.bridge) : {}) };
  try { localStorage.setItem(demoKey(), JSON.stringify(fresh)); } catch { /* quota */ }
  return fresh;
}
function writeDemo(data) {
  try { localStorage.setItem(demoKey(), JSON.stringify({ version: 1, ...data })); } catch { /* quota */ }
}

// ------------------------------------------------------------------ toasts, dialogs, modals
let seq = 0;
export function toast(message, opts = {}) {
  const id = ++seq;
  setL({ toasts: [...state.toasts.slice(-3), { id, message, tone: opts.tone || 'info', icon: opts.icon, action: opts.action }] });
  setTimeout(() => dismissToast(id), opts.duration || 4200);
}
export function dismissToast(id) {
  if (state.toasts.some((t) => t.id === id)) setL({ toasts: state.toasts.filter((t) => t.id !== id) });
}
export function confirmL(opts) {
  return new Promise((resolve) => setL({ dialog: { ...opts, resolve: (v) => { setL({ dialog: null }); resolve(v); } } }));
}
export const openModal = (type, props = {}) => setL({ modal: { type, props } });
export const closeModal = () => setL({ modal: null });

// ------------------------------------------------------------------ mutations
export async function updateData(updater, toastMsg) {
  const next = typeof updater === 'function' ? updater(JSON.parse(JSON.stringify(state.data))) : { ...state.data, ...updater };
  setL({ data: next });
  if (state.mode === 'demo') {
    writeDemo(next);
    if (toastMsg) toast(toastMsg, { tone: 'success', icon: 'check_circle' });
    return next;
  }
  try {
    const { error } = await sb.from('life_modules').upsert({ module: modId, data: next }, { onConflict: 'user_id,module' });
    if (error) throw error;
    if (toastMsg) toast(toastMsg, { tone: 'success', icon: 'check_circle' });
  } catch (e) {
    console.warn(`[life:${modId}] save`, e);
    toast('Couldn’t save — check your connection and try again', { tone: 'error' });
  }
  return next;
}

export function resetDemo() {
  try { localStorage.removeItem(demoKey()); } catch { /* ignore */ }
  location.reload();
}

// ------------------------------------------------------------------ auth & boot
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(s);
  });
}

let qrPromise = null;
export function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  if (!qrPromise) qrPromise = loadScript('../vendor/qrcode.js').then(() => window.qrcode);
  return qrPromise;
}

export function qrSvgData(qrcode, text, size = 168) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + q} ${r + q}h1v1h-1z`;
  return { viewBox: `0 0 ${n + q * 2} ${n + q * 2}`, d, size };
}

export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(/invalid login/i.test(error.message) ? 'Wrong email or password' : error.message);
}
export async function signOut() {
  if (state.mode === 'demo') { location.href = '../'; return; }
  await sb.auth.signOut();
}
export async function accessToken() {
  if (!sb) return null;
  try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}

async function startCloud(user) {
  setL({ phase: 'boot', mode: 'cloud', user, setupNeeded: false, error: null });
  try {
    const [rowRes, bridge] = await Promise.all([
      sb.from('life_modules').select('data').eq('module', modId).maybeSingle(),
      loadCloudBridge(sb),
    ]);
    if (rowRes.error) {
      const setup = /does not exist|schema cache|relation/i.test(String(rowRes.error.message || ''));
      setL({ phase: 'error', setupNeeded: setup, error: rowRes.error.message });
      return;
    }
    const existing = rowRes.data && rowRes.data.data;
    const data = existing && Object.keys(existing).length ? existing : (seedFn ? seedFn(bridge, { empty: true }) : {});
    setL({ data, bridge, phase: 'ready' });
    if (live) { try { sb.removeChannel(live); } catch { /* */ } live = null; }
    try {
      live = sb.channel(`artha-life-${modId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'life_modules', filter: `module=eq.${modId}` }, (p) => {
          if (p.new && p.new.data) setL({ data: p.new.data });
        }).subscribe();
    } catch { /* optional realtime */ }
  } catch (e) {
    setL({ phase: 'error', error: (e && e.message) || 'Could not load your data' });
  }
}

export async function bootLife(moduleId, seed) {
  modId = moduleId;
  seedFn = seed;
  const cfg = window.__ARTHA_CONFIG__ || {};
  const cloudEnabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  setL({ cloudEnabled });
  if (new URLSearchParams(location.search).has('demo') || !cloudEnabled) {
    const bridge = loadDemoBridge();
    setL({ bridge });
    const data = readDemo();
    setL({ mode: 'demo', user: { id: 'demo', email: 'demo@artha.local' }, data, phase: 'ready' });
    return;
  }
  try {
    if (!window.supabase) await loadScript('../vendor/supabase.js');
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    sb.auth.onAuthStateChange((ev, session) => {
      if (session && state.mode !== 'cloud') startCloud(session.user);
      if (ev === 'SIGNED_OUT' && state.mode === 'cloud') setL({ phase: 'auth', mode: null, user: null });
    });
    const { data } = await sb.auth.getSession();
    if (!data.session) { setL({ phase: 'auth' }); return; }
    await startCloud(data.session.user);
  } catch (e) {
    setL({ phase: 'error', error: (e && e.message) || 'Could not start' });
  }
}
