// Artha Trade store: market feed, cloud (Supabase + worker) or demo engine, commands, toasts.
import { useEffect, useReducer } from '../../js/lib/ui.js';
import { createFeed } from './market.js';
import { createDemoEngine } from './demo-engine.js';
import { mergeRisk, DEFAULT_RISK } from './core/risk.js';
import { loadAppearance, saveAppearance, applyAppearance } from './theme.js';
import { createAlertEngine, chime } from './alerts.js';
import { mergeAlerts, newLevel, markTriggered, pruneLevels, activeLevels, MAX_LEVELS } from './core/alerts.js';
import { MARKETS } from './core/markets.js';
import { analyzeAll } from './core/news.js';
import { normalizeRules } from './core/rules.js';
import { normalizeQuant, QUANT_MIGRATION } from './core/quant/settings.js';

const ALERTS_KEY = 'artha.trade.alerts.v1';
const NEWS_SEEN_KEY = 'artha.trade.news.seen.v1';
const NEWS_EVERY = 5 * 60000;
function loadAlerts() { try { return JSON.parse(localStorage.getItem(ALERTS_KEY) || '[]'); } catch { return []; } }

const state = {
  phase: 'boot', mode: null, cloudEnabled: false, user: null, error: null,
  settings: null, wstate: null, plans: [], tweets: [], events: [], equity: [], quant: null, quantMissing: false,
  tickers: {}, feed: 'connecting', selected: 'BTC', resolution: '15m',
  toasts: [], dialog: null, modal: null, pretrade: null, version: 0,
  appearance: loadAppearance(), theme: 'dark', themeKey: 'dark:jakarta',
  alerts: loadAlerts(), priceAlert: null,
  news: { items: [], status: 'idle', updatedAt: null, nextAt: null, sources: [], brief: null, briefAt: null, error: null },
};
const listeners = new Set();
let sb = null;
let demo = null;
let feed = null;
const candleListeners = new Set();

function emit() {
  state.version += 1;
  for (const l of [...listeners]) l();
}
export function setT(patch) {
  Object.assign(state, patch);
  emit();
}
export const getT = () => state;
export function useT() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => {
    listeners.add(force);
    if (state.version !== seen) force();
    return () => listeners.delete(force);
  }, []);
  return state;
}

// ------------------------------------------------------------------ appearance
export function initAppearance() {
  const t = applyAppearance(state.appearance);
  state.theme = t;
  state.themeKey = `${t}:${state.appearance.font}`;
  try {
    matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (state.appearance.theme === 'system') setAppearance({}); });
  } catch { /* old browsers */ }
}
export function setAppearance(patch) {
  const a = { ...state.appearance, ...patch };
  saveAppearance(a);
  const t = applyAppearance(a);
  setT({ appearance: a, theme: t, themeKey: `${t}:${a.font}` });
}

export const prices = () => Object.fromEntries(Object.entries(state.tickers).map(([a, t]) => [a, t.mark || t.last]));
export const onCandle = (fn) => { candleListeners.add(fn); return () => candleListeners.delete(fn); };
/** Account equity: the worker's live figure, or the paper balance before the worker has reported. */
export const equityNow = () => (state.wstate && state.wstate.equity != null ? Number(state.wstate.equity) || 0 : state.settings && state.settings.mode !== 'live' ? Number(state.settings.paper_equity) || 0 : 0);
export const workerOnline = () => state.mode === 'demo' || !!(state.wstate && Date.now() - Date.parse(state.wstate.heartbeat_at) < 30000);

// ------------------------------------------------------------------ toasts & dialogs
let seq = 0;
export function toast(message, opts = {}) {
  const id = ++seq;
  setT({ toasts: [...state.toasts.slice(-3), { id, message, tone: opts.tone || 'info', icon: opts.icon }] });
  setTimeout(() => dismissToast(id), opts.duration || 4500);
}
export function dismissToast(id) {
  if (state.toasts.some((t) => t.id === id)) setT({ toasts: state.toasts.filter((t) => t.id !== id) });
}
export function confirmT(opts) {
  return new Promise((resolve) => setT({ dialog: { ...opts, resolve: (v) => { setT({ dialog: null }); resolve(v); } } }));
}
/**
 * Pre-trade check: past-mistake warnings + your rules as a checklist. Resolves true only when every checklist
 * rule is ticked and no auto-checked rule is broken (see components/pretrade.js).
 * opts: { title, body, evals, warnings, confirmLabel, danger, requireText }
 */
export function preTradeT(opts) {
  return new Promise((resolve) => setT({ pretrade: { ...opts, resolve: (v) => { setT({ pretrade: null }); resolve(v); } } }));
}
export const openModal = (type, props = {}) => setT({ modal: { type, props } });
export const closeModal = () => setT({ modal: null });
export const selectAsset = (asset) => setT({ selected: asset });

// ------------------------------------------------------------------ alerts (price moves, big candles, news)
let alertSeq = Date.now();
export const alertSettings = () => mergeAlerts(state.settings && state.settings.alerts);

// ------------------------------------------------------------------ your price alerts (levels)
const levelsNow = () => alertSettings().levels;
async function saveLevels(levels) {
  await saveSettings({ alerts: { ...alertSettings(), levels: pruneLevels(levels) } });
}
export async function addPriceAlert({ asset, price, note }) {
  const p = Number(price);
  if (!MARKETS[asset] || !(p > 0)) throw new Error('Pick a coin and a price above zero.');
  if (activeLevels(levelsNow()).length >= MAX_LEVELS) throw new Error(`You can keep up to ${MAX_LEVELS} active price alerts.`);
  const level = newLevel({ asset, price: p, ref: prices()[asset], note });
  await saveLevels([...levelsNow(), level]);
  return level;
}
export const removePriceAlert = (id) => saveLevels(levelsNow().filter((l) => l.id !== id));
export const openPriceAlert = (asset, price) => setT({ priceAlert: { asset: asset || state.selected, price: price || null } });
export const closePriceAlert = () => setT({ priceAlert: null });
function levelFired(id) {
  // With the worker online it records fired alerts (and sends Telegram); otherwise the browser does.
  if (state.mode === 'cloud' && workerOnline()) return;
  saveLevels(markTriggered(levelsNow(), [id])).catch(() => {});
}
export function pushAlert(a) {
  const now = Date.now();
  const s = alertSettings();
  // The worker and the browser can both spot the same move — keep one per asset/kind/direction per cooldown.
  const dup = state.alerts.find((x) => x.asset === a.asset && x.kind === a.kind && x.direction === a.direction && x.title === a.title && now - Date.parse(x.at) < s.cooldown_min * 60000);
  if (dup) return;
  const item = { id: ++alertSeq, at: new Date(now).toISOString(), read: false, ...a };
  setT({ alerts: [item, ...state.alerts].slice(0, 60) });
  try { localStorage.setItem(ALERTS_KEY, JSON.stringify(state.alerts)); } catch { /* quota */ }
  const icon = a.kind === 'news' ? 'newspaper' : a.kind === 'level' ? 'notifications_active' : a.direction === 'up' ? 'trending_up' : a.direction === 'down' ? 'trending_down' : 'notifications_active';
  toast(a.message, { tone: a.kind === 'news' ? 'info' : a.direction === 'up' ? 'good' : 'warn', icon, duration: 9000 });
  if (s.browser && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try { new Notification(a.kind === 'news' ? 'Market news' : `${a.asset} alert`, { body: a.message, tag: `${a.asset}-${a.kind}-${a.direction}`, icon: '../icons/icon-192.png' }); } catch { /* unsupported */ }
  }
  if (s.sound) chime(a.direction);
}
export function markAlertsRead() {
  if (!state.alerts.some((a) => !a.read)) return;
  setT({ alerts: state.alerts.map((a) => ({ ...a, read: true })) });
  try { localStorage.setItem(ALERTS_KEY, JSON.stringify(state.alerts)); } catch { /* quota */ }
}
export function clearAlerts() { setT({ alerts: [] }); try { localStorage.removeItem(ALERTS_KEY); } catch { /* */ } }
export async function requestNotifications() {
  if (typeof Notification === 'undefined') throw new Error('This browser does not support notifications');
  if (Notification.permission === 'granted') return true;
  const p = await Notification.requestPermission();
  if (p !== 'granted') throw new Error('Notifications were blocked — allow them in the browser’s site settings');
  return true;
}

// ------------------------------------------------------------------ news (refreshed every 5 minutes)
let newsSeen = null;
export async function refreshNews() {
  setT({ news: { ...state.news, status: state.news.items.length ? 'refreshing' : 'loading' } });
  try {
    let data = window.__NEWS_FIXTURE__ || null;
    if (!data) {
      const r = await fetch('../api/news?brief=1', { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(r.status === 404 ? 'Live news isn\u2019t available on this preview' : `Couldn\u2019t load the news (${r.status}) — retrying shortly`);
      data = await r.json();
    }
    const items = analyzeAll(data.items || []);
    const at = Date.now();
    setT({ news: { items, status: 'ready', updatedAt: data.updatedAt || new Date(at).toISOString(), nextAt: at + NEWS_EVERY, sources: data.sources || [], brief: data.brief || null, briefAt: data.briefAt || null, error: null } });
    newsAlerts(items);
  } catch (e) {
    setT({ news: { ...state.news, status: state.news.items.length ? 'ready' : 'error', error: e.message, nextAt: Date.now() + NEWS_EVERY } });
  }
}
function newsAlerts(items) {
  let firstEver = false;
  if (newsSeen == null) {
    let raw = null;
    try { raw = localStorage.getItem(NEWS_SEEN_KEY); } catch { /* */ }
    firstEver = raw == null;
    try { newsSeen = new Set(JSON.parse(raw || '[]')); } catch { newsSeen = new Set(); }
  }
  const fresh = items.filter((n) => !newsSeen.has(n.id));
  for (const n of items) newsSeen.add(n.id);
  try { localStorage.setItem(NEWS_SEEN_KEY, JSON.stringify([...newsSeen].slice(-400))); } catch { /* quota */ }
  const s = alertSettings();
  if (firstEver) return; // first visit: don't flood with everything already published
  if (!s.enabled || !s.news) return;
  const allowed = new Set(((state.settings && state.settings.risk && state.settings.risk.allowed_assets) || ['BTC', 'ETH', 'XRP', 'SOL']));
  for (const n of fresh.filter((x) => x.impact === 'high' && Date.now() - Date.parse(x.published || 0) < 45 * 60000).slice(0, 3)) {
    const assets = (n.assets || []).filter((a) => allowed.has(a));
    pushAlert({ kind: 'news', asset: assets[0] || 'Market', direction: n.sentimentLabel === 'bullish' ? 'up' : n.sentimentLabel === 'bearish' ? 'down' : 'flat', title: n.title, message: `${n.sentimentLabel === 'bullish' ? '▲' : n.sentimentLabel === 'bearish' ? '▼' : '•'} ${n.title} — ${n.effect || n.source}`, link: n.link });
  }
}

let background = false;
function startBackground() {
  if (background) return;
  background = true;
  createAlertEngine({ getSettings: () => state.settings && state.settings.alerts, getPrices: prices, onAlert: pushAlert, onLevelHit: levelFired }).start();
  refreshNews();
  setInterval(refreshNews, NEWS_EVERY);
}
export const setResolution = (r) => setT({ resolution: r });

// ------------------------------------------------------------------ market feed
let pending = {};
let flushTimer = null;
function startFeed() {
  feed = createFeed({
    onTicker: (asset, tk) => {
      pending[asset] = { ...(state.tickers[asset] || {}), ...Object.fromEntries(Object.entries(tk).filter(([, v]) => v != null)) };
      if (!flushTimer) flushTimer = setTimeout(() => { flushTimer = null; setT({ tickers: { ...state.tickers, ...pending } }); pending = {}; }, 300);
    },
    onCandle: (c) => { for (const l of candleListeners) l(c); },
    onStatus: (s) => { if (state.feed !== s) setT({ feed: s }); },
  });
}
export const watchCandles = (symbol, res) => feed && feed.setCandles(symbol, res);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.supabase && window.supabase.createClient) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load Supabase client'));
    document.head.appendChild(s);
  });
}

// ------------------------------------------------------------------ boot
export async function bootTrade() {
  startFeed();
  const cfg = window.__ARTHA_CONFIG__ || {};
  const cloudEnabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  setT({ cloudEnabled });
  if (new URLSearchParams(location.search).has('demo') || !cloudEnabled) return startDemo();
  try {
    await loadScript('../vendor/supabase.js');
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    sb.auth.onAuthStateChange((ev, session) => {
      if (session && state.mode !== 'cloud') startCloud(session.user);
      if (ev === 'SIGNED_OUT' && state.mode === 'cloud') setT({ phase: 'signin', mode: null });
    });
    const { data } = await sb.auth.getSession();
    if (!data.session) return setT({ phase: 'signin' });
    await startCloud(data.session.user);
  } catch (e) {
    setT({ phase: 'error', error: e.message });
  }
}

export function startDemo() {
  demo = createDemoEngine({
    getPrices: prices,
    onUpdate: (patch) => setT(patch),
    toast,
  });
  setT({ mode: 'demo', user: { id: 'demo', email: 'demo' }, ...demo.snapshot(), phase: 'ready' });
  demo.start();
  startBackground();
  if (!new URLSearchParams(location.search).has('demo')) return;
  history.replaceState(null, '', location.pathname + (location.hash || '#/'));
}

/** Supabase access token for calling our own API functions (AI chat), or null in demo mode. */
export async function accessToken() {
  if (!sb) return null;
  try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}

export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(error.message);
}
export async function signOut() {
  if (state.mode === 'demo') { location.href = '../'; return; }
  await sb.auth.signOut();
}

const check = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

let loading = false;
async function startCloud(user) {
  if (loading || state.mode === 'cloud') return;
  loading = true;
  setT({ phase: 'loading', mode: 'cloud', user });
  try {
    let settings = check(await sb.from('trade_settings').select('*').eq('user_id', user.id).maybeSingle());
    if (!settings) settings = check(await sb.from('trade_settings').insert({ user_id: user.id, risk: DEFAULT_RISK }).select().single());
    // The strategies' row needs its own migration; without it the rest of the app works as before.
    const strategies = sb.from('trade_quant').select('*').eq('user_id', user.id).maybeSingle().then(({ data, error }) => ({ data: data || null, missing: !!error }));
    const [st, plans, tweets, events, equity, quant] = await Promise.all([
      sb.from('trade_state').select('*').eq('user_id', user.id).maybeSingle().then(check),
      sb.from('trade_plans').select('*').order('created_at', { ascending: false }).limit(400).then(check),
      sb.from('trade_tweets').select('*').order('created_at', { ascending: false }).limit(150).then(check),
      sb.from('trade_events').select('*').order('created_at', { ascending: false }).limit(200).then(check),
      sb.from('trade_equity').select('*').order('date', { ascending: true }).limit(800).then(check),
      strategies,
    ]);
    setT({ settings: { ...settings, risk: mergeRisk(settings.risk) }, wstate: st || null, plans: plans || [], tweets: tweets || [], events: events || [], equity: equity || [], quant: quant.data, quantMissing: quant.missing, phase: 'ready' });
    subscribe(user.id);
    startBackground();
  } catch (e) {
    console.error('[artha-trade] load failed — has supabase/trade-schema.sql been run?', e);
    setT({ phase: 'error', error: "Trading isn't set up for your account yet, or the connection failed. Try again, or open the demo." });
  } finally {
    loading = false;
  }
}

function upsertList(key, payload, max = 400) {
  const row = payload.new;
  const list = state[key];
  if (payload.eventType === 'DELETE') return setT({ [key]: list.filter((x) => x.id !== (payload.old && payload.old.id)) });
  const i = list.findIndex((x) => x.id === row.id);
  if (i >= 0) { const next = list.slice(); next[i] = row; setT({ [key]: next }); }
  else setT({ [key]: [row, ...list].slice(0, max) });
}

function subscribe(uid) {
  const f = `user_id=eq.${uid}`;
  sb.channel(`trade-${uid}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'trade_plans', filter: f }, (p) => upsertList('plans', p))
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'trade_tweets', filter: f }, (p) => {
      upsertList('tweets', p, 150);
      toast(`@${p.new.author}: ${(p.new.analysis && p.new.analysis.summary) || String(p.new.text).slice(0, 80)}`, { icon: 'bolt' });
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'trade_events', filter: f }, (p) => {
      upsertList('events', p, 200);
      const d = p.new.data || {};
      if (p.new.kind === 'alert' || p.new.kind === 'news') pushAlert({ kind: d.kind || (p.new.kind === 'news' ? 'news' : 'move'), asset: d.asset || 'Market', direction: d.direction || 'flat', title: d.title, message: p.new.message, link: d.link, source: 'worker' });
      else if (['fill', 'close', 'risk', 'error'].includes(p.new.kind)) toast(p.new.message, { tone: p.new.kind === 'error' || p.new.kind === 'risk' ? 'bad' : 'good' });
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'trade_state', filter: f }, (p) => setT({ wstate: p.new }))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'trade_settings', filter: f }, (p) => setT({ settings: { ...p.new, risk: mergeRisk(p.new.risk) } }))
    .subscribe();
  // Its own channel: on a database without the Quant lab migration a missing table must not take the others down.
  if (!state.quantMissing) {
    sb.channel(`trade-quant-${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trade_quant', filter: f }, (p) => { if (p.new && p.new.user_id) setT({ quant: p.new }); })
      .subscribe();
  }
  // Safety net if realtime is unavailable
  setInterval(async () => {
    try {
      const st = check(await sb.from('trade_state').select('*').eq('user_id', uid).maybeSingle());
      if (st) setT({ wstate: st });
    } catch { /* ignore */ }
  }, 15000);
}

// ------------------------------------------------------------------ actions
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function command(type, payload = {}) {
  if (state.mode === 'demo') return demo.command(type, payload);
  const row = check(await sb.from('trade_commands').insert({ user_id: state.user.id, type, payload }).select().single());
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    await sleep(700);
    const r = check(await sb.from('trade_commands').select('status,result').eq('id', row.id).single());
    if (r.status === 'done') return r.result;
    if (r.status === 'error') throw new Error((r.result && r.result.error) || 'Command failed');
  }
  throw new Error('The autopilot server didn\u2019t respond — check its status on the Setup page.');
}

export async function saveSettings(patch) {
  if (state.mode === 'demo') {
    demo.saveSettings(patch);
    return;
  }
  const next = check(await sb.from('trade_settings').update({ ...patch, updated_at: new Date().toISOString() }).eq('user_id', state.user.id).select().single());
  setT({ settings: { ...next, risk: mergeRisk(next.risk) } });
}

export const RULES_MIGRATION = 'supabase/migrations/20261207_trade_rules.sql';
/** Save your trading rules (cleaned and bounded the same way the worker reads them). */
export async function saveRules(rules) {
  const clean = normalizeRules(rules);
  try {
    await saveSettings({ rules: clean });
  } catch (e) {
    const m = String((e && e.message) || '');
    if (/rules/i.test(m) && /(column|schema|permission|denied|does not exist)/i.test(m)) {
      throw new Error(`Saving rules needs a one-time database update: run ${RULES_MIGRATION} in the Supabase SQL editor, then try again.`);
    }
    throw e;
  }
  return clean;
}

/** Read the strategies' row again (after a command, or where realtime isn't available). */
export async function refreshQuant() {
  if (state.mode !== 'cloud' || !sb) return;
  const { data, error } = await sb.from('trade_quant').select('*').eq('user_id', state.user.id).maybeSingle();
  if (!error && data) setT({ quant: data, quantMissing: false });
}

/** Save the Quant lab settings (cleaned the same way the server reads them). */
export async function saveQuant(patch) {
  const next = normalizeQuant({ ...normalizeQuant(state.settings && state.settings.quant), ...patch });
  try {
    await saveSettings({ quant: next });
  } catch (e) {
    const m = String((e && e.message) || '');
    if (/quant/i.test(m) && /(column|schema|permission|denied|does not exist)/i.test(m)) {
      throw new Error(`The Quant lab needs a one-time database update: run ${QUANT_MIGRATION} in the Supabase SQL editor, then try again.`);
    }
    throw e;
  }
  return next;
}

export const KILL_SWITCH_CONFIRM = {
  title: 'Activate the kill switch?',
  body: 'Closes every trade ARTHA opened (at market), cancels ARTHA\u2019s resting orders and blocks new trades until you release it. Positions and orders you opened yourself on Delta are not touched \u2014 close those on Delta.',
  confirmLabel: 'Stop ARTHA trading',
  danger: true,
};

/** Turn the kill switch on and tell the user exactly what is still exposed. */
export async function activateKillSwitch() {
  const res = await runCommand('kill_switch', { on: true });
  const left = (res && Array.isArray(res.unresolved)) ? res.unresolved : [];
  if (left.length) {
    const list = left.map((u) => `${u.asset} ${u.side} (${u.reason})`).join('; ');
    toast(`Kill switch ON, but ${left.length} ARTHA trade(s) could not be closed: ${list}. Close them on Delta now.`, { tone: 'bad', duration: 15000 });
  } else {
    toast('Kill switch on \u2014 all ARTHA trades closed or cancelled. Your own Delta positions were not touched.', { tone: 'good' });
  }
  return res;
}

export async function runCommand(type, payload, { success, quiet } = {}) {
  try {
    const res = await command(type, payload);
    if (success) toast(success, { tone: 'good' });
    return res;
  } catch (e) {
    if (!quiet) toast(e.message, { tone: 'bad', duration: 7000 });
    throw e;
  }
}
