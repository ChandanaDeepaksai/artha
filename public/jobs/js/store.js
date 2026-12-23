// Artha Jobs store: jobs, LinkedIn notifications, résumés, applications and rules — in your own Supabase tables when signed
// in, or this browser in the demo. Jobs are judged here with the same code the server uses (core/), so what a page shows is
// exactly what auto-apply does.
import { useEffect, useReducer } from '../../js/lib/ui.js';
import { uuid } from '../../js/lib/util.js';
import { takeShared, onAndroid } from '../../js/lib/android.js';
import { cloudRepo, localRepo } from './repo.js';
import { demoSeed } from './demo.js';
import { fromB64, toB64 } from './files.js';
import { arr, companyKey, line, sameCompany, uniq } from './core/text.js';
import { bestMatch, matchJob } from './core/match.js';
import { cleanRules, decide, sendTime } from './core/autopilot.js';
import { applicationEmail } from './core/letters.js';
import { rowFrom, jobFrom, resumeFrom } from './core/rows.js';
import { followUps, isSent } from './core/insights.js';
import { currentEmployers } from './core/resume.js';
import { gmailScript, newKey, keyHash } from './core/gmail-script.js';

const state = {
  phase: 'boot', // boot | signin | loading | ready | setup | error
  mode: null, // 'demo' | 'cloud'
  cloudEnabled: false, user: null, error: null,
  settings: {}, connector: {}, hasConnector: false,
  resumes: [], jobs: [], applications: [], notices: [], contacts: [],
  status: null, // /api/jobs status (AI, Telegram, server) in cloud mode
  account: null, toasts: [], dialog: null, modal: null, version: 0,
};
const rev = { settings: 0, resumes: 0, jobs: 0, applications: 0, notices: 0, contacts: 0 };
const listeners = new Set();
let repo = null;
let sb = null;

function emit() { state.version += 1; for (const l of [...listeners]) l(); }
export function setJ(patch) { Object.assign(state, patch); emit(); }
function setData(patch) {
  for (const k of Object.keys(patch)) { const key = k === 'connector' || k === 'hasConnector' ? 'settings' : k; if (key in rev) rev[key] += 1; }
  memo.clear();
  setJ(patch);
}
export const getJ = () => state;
export function useJ() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => { listeners.add(force); if (state.version !== seen) force(); return () => listeners.delete(force); }, []);
  return state;
}

const memo = new Map();
const cached = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };

// ------------------------------------------------------------------ what you told Artha
export const profileNow = () => state.settings.profile || {};
export const rulesNow = () => cached('rules', () => cleanRules(state.settings.rules));
const deviceTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata'; } catch { return 'Asia/Kolkata'; } };
export const tzNow = () => state.settings.tz || deviceTz();
/** Your own résumés (not the versions made for one job). */
export const mainResumes = () => cached('main', () => state.resumes.filter((r) => !r.for_job));
export const matchResumes = () => cached('match', () => state.resumes.map(resumeFrom).filter((r) => r.active && r.parsed));
/** Name for greetings: your profile, else the résumé. */
export const myName = () => profileNow().name || ((mainResumes()[0] || {}).parsed || {}).name || '';

/** Gmail connection: off → waiting (script made, not run yet) → on → late (nothing heard for 3 hours). */
export function gmailState() {
  if (state.mode === 'demo') return { id: 'on', at: Date.now() - 4 * 60000 };
  const at = Date.parse(state.connector.last_sync_at || '') || null;
  if (!state.hasConnector) return { id: 'off', at };
  return { id: !at ? 'waiting' : Date.now() - at > 3 * 3600e3 ? 'late' : 'on', at };
}
export const canSend = () => ['on', 'late'].includes(gmailState().id);

// ------------------------------------------------------------------ jobs, judged
const byFirstWord = () => cached('people', () => { const m = new Map(); for (const c of state.contacts) { const w = (c.company_key || companyKey(c.company)).split(' ')[0]; if (w) { if (!m.has(w)) m.set(w, []); m.get(w).push(c); } } return m; });
/** People you know at a company, from your LinkedIn export. */
export const peopleAt = (company) => { const k = companyKey(company); return k ? arr(byFirstWord().get(k.split(' ')[0])).filter((c) => sameCompany(c.company, company)) : []; };
const applyRows = () => cached('applyRows', () => state.applications.filter((a) => a.kind !== 'follow'));
const appByJob = () => cached('appByJob', () => { const m = new Map(); for (const a of applyRows()) if (a.job_id && a.status !== 'cancelled' && !m.has(a.job_id)) m.set(a.job_id, a); return m; });

const views = new WeakMap();
/** Everything a page needs about one job: how well it fits, the résumé to use, the email, and what auto-apply does with it. */
export function viewOf(row) {
  const sig = `${rev.settings}|${rev.resumes}|${rev.applications}|${rev.contacts}`;
  const hit = views.get(row);
  if (hit && hit.sig === sig) return hit;
  const job = jobFrom(row);
  const rules = rulesNow();
  const profile = profileNow();
  const now = Date.now();
  const { best, all } = bestMatch(job, matchResumes(), profile, rules, now);
  const made = state.resumes.filter((r) => r.for_job === row.id && r.parsed).map((r) => matchJob(job, resumeFrom(r), profile, rules, now));
  const options = [...made, ...all];
  const match = (row.decision && row.decision.picked && options.find((m) => m.resumeId === row.resume_id)) || best;
  const resume = match ? state.resumes.find((r) => r.id === match.resumeId) : null;
  const letter = match && job.method === 'email' ? applicationEmail({ job, resume, profile, match, extraLine: rules.extraLine }) : null;
  const app = appByJob().get(row.id) || null;
  const decision = decide({ job, match, letter, rules, applications: applyRows(), now, tz: tzNow(), connected: canSend() });
  const view = { sig, row, job, match, options, resume, letter, app, decision, people: peopleAt(job.company) };
  views.set(row, view);
  return view;
}
export const allViews = () => cached('views', () => state.jobs.map(viewOf));
const open = (v) => ['new', 'saved'].includes(v.row.status) && !(v.app && !['failed'].includes(v.app.status));
const byScore = (a, b) => (b.match ? b.match.score : 0) - (a.match ? a.match.score : 0) || Date.parse(b.row.found_at) - Date.parse(a.row.found_at);
/** Jobs worth applying to that wait for you: `mail` can go out with one OK, `tap` need you on LinkedIn or a company site. */
export const waiting = () => cached('waiting', () => {
  const list = allViews().filter((v) => open(v) && ['review', 'send'].includes(v.decision.action)).sort(byScore);
  return { mail: list.filter((v) => v.job.method === 'email'), tap: list.filter((v) => v.job.method !== 'email') };
});
/** Nothing to look at first: only your OK (or the Gmail connection) is missing. "Approve all" covers just these. */
export const cleanMail = (v) => v.decision.action === 'send' || v.decision.reasons.every((r) => r.ok || ['ask', 'paused', 'not-connected'].includes(r.code));
export const queued = () => cached('queued', () => state.applications.filter((a) => ['queued', 'sending'].includes(a.status)).sort((a, b) => Date.parse(a.send_after || a.created_at) - Date.parse(b.send_after || b.created_at)));
export const sentApps = () => cached('sent', () => applyRows().filter(isSent));
export const dueFollowUps = () => cached('due', () => { const live = new Set(state.applications.filter((a) => a.kind === 'follow' && ['queued', 'sending'].includes(a.status)).map((a) => a.parent_id)); return followUps(applyRows(), { days: rulesNow().followUpDays }).filter((a) => !live.has(a.id)); });
/** LinkedIn messages and answers you haven't dealt with. */
export const needReply = () => cached('needReply', () => state.notices.filter((n) => n.important && !n.handled));
export const interviews = () => cached('interviews', () => applyRows().filter((a) => a.interview_at && Date.parse(a.interview_at) > Date.now() - 36e5).sort((a, b) => Date.parse(a.interview_at) - Date.parse(b.interview_at)));
export const jobById = (id) => state.jobs.find((j) => j.id === id) || null;
export const setupSteps = () => {
  const p = profileNow();
  return [
    { id: 'resume', done: mainResumes().length > 0, icon: 'description', title: 'Add your résumés', body: 'One for each kind of job', to: '/resumes' },
    { id: 'profile', done: !!(p.name && (p.phone || p.email) && p.noticeDays != null && p.noticeDays !== ''), icon: 'badge', title: 'Check your details', body: 'Notice period, cities, pay', to: '/profile' },
    { id: 'gmail', done: gmailState().id === 'on' || gmailState().id === 'late', icon: 'mail', title: 'Connect Gmail', body: 'Reads LinkedIn emails, sends applications', to: '/connect' },
    { id: 'mode', done: !!(state.settings.rules && state.settings.rules.mode), icon: 'bolt', title: 'Choose how to apply', body: 'By itself, or after your OK', to: '/autopilot' },
  ];
};

// ------------------------------------------------------------------ toasts, dialogs, modals
let seq = 0;
export function toast(message, opts = {}) {
  const id = ++seq;
  setJ({ toasts: [...state.toasts.slice(-1), { id, message, tone: opts.tone || 'info', icon: opts.icon, action: opts.action }] });
  setTimeout(() => dismissToast(id), opts.duration || 5000);
}
export function dismissToast(id) { if (state.toasts.some((t) => t.id === id)) setJ({ toasts: state.toasts.filter((t) => t.id !== id) }); }
export const confirmJ = (opts) => new Promise((resolve) => setJ({ dialog: { ...opts, resolve: (v) => { setJ({ dialog: null }); resolve(v); } } }));
export const openModal = (type, props = {}) => setJ({ modal: { type, props } });
export const closeModal = () => setJ({ modal: null });

const friendly = (e, msg) => (e && e.setup ? 'Jobs isn’t set up on this site yet' : e && e.code === '23505' ? 'You already applied to this job' : /already been sent/.test(String(e && e.message)) ? 'That email has already gone out' : msg || 'Couldn’t save — please try again');
function fail(e, msg) { console.warn('[jobs]', e); toast(friendly(e, msg), { tone: 'error' }); }

// ------------------------------------------------------------------ boot and sign-in
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.supabase && window.supabase.createClient) { resolve(); return; }
    const s = Object.assign(document.createElement('script'), { src, async: true, onload: () => resolve(), onerror: () => reject(new Error('Could not load the sign-in library')) });
    document.head.appendChild(s);
  });
}

export async function bootJobs() {
  const cfg = window.__ARTHA_CONFIG__ || {};
  const cloudEnabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  setJ({ cloudEnabled });
  if (new URLSearchParams(location.search).has('demo') || !cloudEnabled) return startDemo();
  try {
    await loadScript('../vendor/supabase.js');
    sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: true, autoRefreshToken: true } });
    sb.auth.onAuthStateChange((ev, session) => {
      if (session && state.mode !== 'cloud') startCloud(session.user);
      if (ev === 'SIGNED_OUT' && state.mode === 'cloud') setJ({ phase: 'signin', mode: null });
    });
    const { data } = await sb.auth.getSession();
    if (!data.session) { setJ({ phase: 'signin' }); return undefined; }
    await startCloud(data.session.user);
  } catch (e) {
    setJ({ phase: 'error', error: e.message });
  }
  return undefined;
}

async function startDemo() {
  repo = localRepo(() => demoSeed(new Date()));
  setJ({ mode: 'demo', user: { id: 'demo', email: 'demo' }, phase: 'loading' });
  setData({ ...(await repo.load()), phase: 'ready' });
  if (new URLSearchParams(location.search).has('demo')) history.replaceState(null, '', location.pathname + (location.hash || '#/'));
  // What the server does when a new job comes in: queue the ones your rules allow.
  for (const v of allViews()) if (!v.app && v.row.status === 'new' && v.decision.action === 'send') await queueEmail(v, { auto: true, quiet: true }).catch(() => {});
  setInterval(demoTick, 4000);
  afterLoad();
}

let loading = false;
async function startCloud(user) {
  if (loading || state.mode === 'cloud') return;
  loading = true;
  setJ({ phase: 'loading', mode: 'cloud', user });
  try {
    repo = cloudRepo(sb);
    setData({ ...(await repo.load()), phase: 'ready' });
    lastLoad = Date.now();
    subscribeLive();
    jobsApi({ action: 'status' }).then((status) => setJ({ status })).catch(() => setJ({ status: { ai: false, telegram: false, server: false } }));
    repo.account(user.id).then((account) => setJ({ account })).catch(() => {});
    afterLoad();
  } catch (e) {
    setJ({ phase: e.setup ? 'setup' : 'error', error: e.message });
  } finally { loading = false; }
}

let lastLoad = 0;
/** Reloads everything (coming back to the tab after a while, or when live updates aren't available). */
export async function refresh() {
  if (state.mode !== 'cloud' || !repo) return;
  lastLoad = Date.now();
  try { setData(await repo.load()); } catch (e) { console.warn('[jobs] refresh', e); }
}

function afterLoad() {
  setInterval(emit, 60000); // "goes out in 12 min" stays right
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - lastLoad > 3 * 60000) refresh(); });
  onAndroid((d) => { if (d && d.type === 'shared') openShared(); });
  openShared();
}

/** Live updates: new jobs, answers and sent emails appear without a reload. */
let live = null;
function subscribeLive() {
  if (live || !sb || typeof sb.channel !== 'function') return;
  const keyOf = { job_posts: 'jobs', job_applications: 'applications', job_notices: 'notices' };
  const apply = (table, p) => {
    const key = keyOf[table];
    const row = p && p.new && Object.keys(p.new).length ? p.new : null;
    if (table === 'job_settings') { if (row) setData({ settings: row.data || {}, connector: row.connector || {}, hasConnector: !!row.connector_hash }); return; }
    const list = state[key];
    if (p.eventType === 'DELETE' || !row) { const old = p && p.old; if (old && old.id) setData({ [key]: list.filter((x) => x.id !== old.id) }); return; }
    const i = list.findIndex((x) => x.id === row.id);
    setData({ [key]: i >= 0 ? list.map((x, j) => (j === i ? { ...x, ...row } : x)) : [row, ...list] });
  };
  try {
    live = sb.channel('artha-jobs');
    for (const table of ['job_settings', ...Object.keys(keyOf)]) live = live.on('postgres_changes', { event: '*', schema: 'public', table }, (p) => apply(table, p));
    live.subscribe();
  } catch (e) { console.warn('[jobs] live updates', e); }
}

export async function signIn(email, password) {
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(/invalid login/i.test(error.message) ? 'Wrong email or password' : error.message);
}
export async function signOut() { if (state.mode === 'demo') { location.href = '../'; return; } await sb.auth.signOut(); }
export async function accessToken() {
  if (!sb) return null;
  try { const { data } = await sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}
export function resetDemo() { if (repo && repo.reset) repo.reset(); location.reload(); }

/** POST ../api/jobs with your sign-in. Throws an Error with a friendly message. */
export async function jobsApi(body) {
  if (state.mode === 'demo') throw Object.assign(new Error('This works once you’re signed in — the demo doesn’t contact any server.'), { status: 401 });
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('Sign in to use this'), { status: 401 });
  let r;
  try { r = await fetch('../api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); } catch { throw Object.assign(new Error('You seem to be offline'), { status: 0 }); }
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  if (!r.ok) throw Object.assign(new Error((data && data.error) || ([404, 405, 501].includes(r.status) ? 'This isn’t set up on this site yet' : `Something went wrong (${r.status})`)), { status: r.status, data });
  return data || {};
}
/** Can AI features be used right now? (They're optional: everything has a built-in version.) */
export const aiReady = () => !!(state.status && state.status.ai);

// ------------------------------------------------------------------ saving, with the screen updated first
async function insertRow(key, row) {
  const id = uuid();
  const full = { created_at: new Date().toISOString(), ...row, id };
  setData({ [key]: [full, ...state[key]] });
  try {
    const [saved] = await repo.insert(key, [{ ...row, id }]);
    if (saved) setData({ [key]: state[key].map((x) => (x.id === id ? { ...full, ...saved } : x)) });
    return saved || full;
  } catch (e) { setData({ [key]: state[key].filter((x) => x.id !== id) }); throw e; }
}
async function updateRow(key, id, patch) {
  const before = state[key].find((r) => r.id === id);
  if (!before) return;
  setData({ [key]: state[key].map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  try { await repo.update(key, id, patch); } catch (e) { setData({ [key]: state[key].map((r) => (r.id === id ? before : r)) }); throw e; }
}
async function removeRow(key, id) {
  const prev = state[key];
  setData({ [key]: prev.filter((r) => r.id !== id) });
  try { await repo.remove(key, id); } catch (e) { setData({ [key]: prev }); throw e; }
}

export async function saveSettings(patch) {
  const prev = state.settings;
  const settings = { ...prev, tz: prev.tz || deviceTz(), ...patch };
  setData({ settings });
  try { await repo.saveSettings(settings); } catch (e) { setData({ settings: prev }); fail(e, 'Couldn’t save your settings'); throw e; }
}
export const saveProfile = (patch) => saveSettings({ profile: { ...profileNow(), ...patch } });
export const saveRules = (patch) => saveSettings({ rules: { ...(state.settings.rules || {}), ...patch } });

// ------------------------------------------------------------------ résumés
const files = new Map();
/** The original file of a résumé → { bytes, name, mime }. */
export async function resumeFile(r) {
  if (!files.has(r.id)) { const data = await repo.file(r.id); if (!data) throw new Error('This résumé’s file is missing — upload it again.'); files.set(r.id, fromB64(data)); }
  return { bytes: files.get(r.id), name: r.file_name || `${r.label}.pdf`, mime: r.mime || 'application/pdf' };
}

/** Saves a résumé read by files.js. The first one also fills in the parts of your profile that are still empty. */
export async function addResume({ parsed, bytes, name, mime, info = {} }, { label, parentId = null, forJob = null }) {
  const row = { label: line(label, 80) || 'Résumé', file_name: line(name, 120), mime, size: bytes.length, file_info: info, parsed, active: true, parent_id: parentId, for_job: forJob };
  let saved;
  try { saved = await repo.saveResume(row, toB64(bytes)); } catch (e) { fail(e, 'Couldn’t save that résumé'); throw e; }
  files.set(saved.id, bytes);
  setData({ resumes: [...state.resumes, saved] });
  if (!forJob) await fillProfile(parsed).catch(() => {});
  return saved;
}
/** Fills only what you haven't set: name, contact details, city, graduation year and your current employers. */
export async function fillProfile(parsed) {
  const p = profileNow();
  const patch = {};
  const take = (k, v) => { if ((p[k] == null || p[k] === '') && v) patch[k] = v; };
  take('name', parsed.name); take('email', parsed.email); take('phone', parsed.phone); take('location', parsed.location);
  take('linkedin', parsed.linkedin); take('github', parsed.github); take('website', parsed.website); take('gradYear', parsed.gradYear);
  if (!arr(p.cities).length && (p.location || parsed.location)) patch.cities = [p.location || parsed.location];
  const known = arr(p.employers);
  const more = currentEmployers(parsed).filter((c) => !known.some((k) => sameCompany(k, c)) && !arr(p.notEmployers).includes(c));
  if (more.length) patch.employers = [...known, ...more];
  if (Object.keys(patch).length) await saveProfile(patch);
  return patch;
}
export async function updateResume(id, patch) { try { await updateRow('resumes', id, patch); } catch (e) { fail(e); } }
/** A newer file for the same résumé: its name, history and statistics stay. */
export async function replaceResume(r, { parsed, bytes, name, mime, info = {} }) {
  try { await repo.saveFile(r.id, toB64(bytes)); files.set(r.id, bytes); await updateRow('resumes', r.id, { parsed, mime, file_name: line(name, 120), size: bytes.length, file_info: info, updated_at: new Date().toISOString() }); } catch (e) { fail(e, 'Couldn’t replace the file'); throw e; }
}
export async function removeResume(r) { try { await removeRow('resumes', r.id); files.delete(r.id); toast(`“${r.label}” removed`, { icon: 'delete' }); } catch (e) { fail(e, 'Couldn’t remove it — please try again'); } }

// ------------------------------------------------------------------ jobs
export async function loadDescription(row) {
  if (row.description !== undefined) return row.description;
  const description = await repo.description(row.id);
  const now = jobById(row.id);
  if (now) setData({ jobs: state.jobs.map((j) => (j.id === row.id ? { ...j, description } : j)) });
  return description;
}

/**
 * Adds a job you pasted, shared or typed in, then does what your rules say. found: { text, title, company, location, url,
 * applyUrl }. → { row, view, existed, queued }
 */
export async function addJob(found, { source = 'manual', status = 'new', act = true } = {}) {
  const { row } = rowFrom(found, { source, resumes: matchResumes() });
  if (!row.title) throw Object.assign(new Error('Couldn’t tell which job this is — type the job title.'), { field: 'title' });
  const twin = state.jobs.find((j) => j.key === row.key || (row.linkedin_id && j.linkedin_id === row.linkedin_id));
  if (twin) {
    // Seen before, perhaps only as a title in an alert: add what this text tells us.
    const better = row.facts.full && !(twin.facts && twin.facts.full);
    const patch = better || (row.method === 'email' && twin.method !== 'email') ? { description: row.description, facts: row.facts, method: row.method, apply_to: row.apply_to, apply_url: row.apply_url || twin.apply_url, ...(twin.status === 'skipped' ? { status: 'new' } : {}) } : null;
    if (patch) { try { await updateRow('jobs', twin.id, patch); } catch (e) { fail(e); throw e; } }
    const view = viewOf(jobById(twin.id));
    return { row: view.row, view, existed: true, improved: !!patch, queued: act && patch ? await autoQueue(view) : null };
  }
  let saved;
  try { saved = await insertRow('jobs', { ...row, status }); } catch (e) { fail(e, 'Couldn’t add that job'); throw e; }
  const view = viewOf(jobById(saved.id) || saved);
  const app = act ? await autoQueue(view) : null;
  const patch = { score: view.match ? view.match.score : null, resume_id: view.match ? view.match.resumeId : null, needs_review: view.decision.action === 'review', decision: { action: view.decision.action, reasons: view.decision.reasons.slice(0, 8), at: new Date().toISOString() } };
  await updateRow('jobs', saved.id, patch).catch(() => {});
  return { row: jobById(saved.id), view: viewOf(jobById(saved.id)), existed: false, queued: app };
}
const autoQueue = async (view) => (view.decision.action === 'send' && !view.app ? queueEmail(view, { auto: true, quiet: true }).catch(() => null) : null);

/** Adds the description you copied from the job page to a job known only by its title. */
export async function completeJob(row, text) {
  const job = jobFrom(row);
  const { row: r } = rowFrom({ text, title: job.title, company: job.company, location: (row.facts || {}).location, url: row.url, applyUrl: row.apply_url || undefined, linkedinId: row.linkedin_id }, { source: row.source });
  // A post Google found, now with its whole text from you: treat it like one you shared.
  await updateJob(row, { description: r.description, facts: r.facts, method: r.method, apply_to: r.apply_to, apply_url: r.apply_url, ...(row.source === 'search' ? { source: 'share' } : {}) });
  const view = viewOf(jobById(row.id));
  return { view, queued: await autoQueue(view) };
}

export async function setJobStatus(row, status, { quiet = false } = {}) {
  const before = row.status;
  try { await updateRow('jobs', row.id, { status, ...(status === 'skipped' ? { needs_review: false } : {}) }); } catch (e) { fail(e); return; }
  if (!quiet && status === 'skipped') toast(`Skipped ${row.title}`, { icon: 'block', action: { label: 'Undo', onClick: () => setJobStatus(row, before, { quiet: true }) } });
  if (!quiet && status === 'saved') toast('Saved for later', { icon: 'bookmark', tone: 'success' });
}
export async function updateJob(row, patch) { try { await updateRow('jobs', row.id, patch); } catch (e) { fail(e); throw e; } }
/** Use this résumé (or a tailored version) for one job. */
export const pickResume = (row, resumeId) => updateJob(row, { resume_id: resumeId, decision: { ...(row.decision || {}), picked: true } });
export async function removeJob(row) { try { await removeRow('jobs', row.id); toast('Job removed', { icon: 'delete' }); } catch (e) { fail(e, 'Couldn’t remove it — please try again'); } }

// ------------------------------------------------------------------ applying
const event = (type, text, extra = {}) => ({ at: new Date().toISOString(), type, text, ...extra });
const addEvent = (a, e) => [...arr(a.events), e].slice(-40);

/** When an email you approve goes out: your sending hours, spaced out, within the daily limit. */
export const nextSend = (undoMin = 5) => new Date(sendTime(Date.now(), { ...rulesNow(), undoMin }, state.applications.filter((a) => a.method === 'email').map((a) => ({ ...a, auto: true })), tzNow())).toISOString();

/** Puts an application email in the outbox. The Gmail connection sends it (the demo only pretends to). */
export async function queueEmail(view, { to, subject, body, now = false, auto = false, quiet = false } = {}) {
  const { row, job, match, letter } = view;
  const sendAfter = auto ? view.decision.sendAfter || nextSend(rulesNow().undoMin) : now ? new Date().toISOString() : nextSend();
  const app = {
    kind: 'apply', job_id: row.id, resume_id: match ? match.resumeId : null, title: job.title, company: job.company, method: 'email', auto, status: 'queued', stage: 'applied',
    to_email: (to || (letter && letter.to) || '').trim().toLowerCase(), subject: line(subject || (letter && letter.subject), 300), body: body || (letter && letter.body) || '', send_after: sendAfter,
    events: [event('queued', auto ? `Queued by your auto-apply rules (${match ? match.score : 0}% match)` : 'Approved by you')],
  };
  try {
    const saved = await insertRow('applications', app);
    updateRow('jobs', row.id, { needs_review: false }).catch(() => {});
    if (!quiet) toast(now ? 'On its way — it goes out within 10 minutes' : `Going out ${whenText(sendAfter)}`, { icon: 'schedule_send', tone: 'success', action: { label: 'Undo', onClick: () => cancelApplication(saved, { quiet: true }) } });
    return saved;
  } catch (e) { fail(e); throw e; }
}
/** Approves several at once, spaced out over your sending hours. */
export async function approveAll(list) {
  let n = 0;
  for (const v of list) { try { await queueEmail(viewOf(jobById(v.row.id) || v.row), { quiet: true }); n++; } catch { /* a toast says why */ } }
  if (n) toast(`${n} application${n === 1 ? '' : 's'} going out from ${whenText(queued()[0].send_after)}`, { icon: 'schedule_send', tone: 'success', duration: 7000 });
}
export async function cancelApplication(app, { quiet = false } = {}) {
  try {
    await updateRow('applications', app.id, { status: 'cancelled', events: addEvent(app, event('cancelled', 'Cancelled before it was sent')) });
    if (app.job_id && jobById(app.job_id)) updateRow('jobs', app.job_id, { needs_review: true }).catch(() => {});
    if (!quiet) toast('Cancelled — nothing was sent', { icon: 'undo' });
  } catch (e) { fail(e, 'Couldn’t cancel — it may have just been sent'); }
}
export async function sendNow(app) { try { await updateRow('applications', app.id, { status: 'queued', error: null, send_after: new Date().toISOString(), auto: false }); toast('On its way — it goes out within 10 minutes', { icon: 'send', tone: 'success' }); } catch (e) { fail(e); } }
export async function editQueued(app, patch) { try { await updateRow('applications', app.id, { ...patch, auto: false }); toast('Saved', { tone: 'success' }); } catch (e) { fail(e); throw e; } }

/** Records an application you sent yourself (LinkedIn, a company site, or your own email). */
export async function markApplied(view, { method, note = '' } = {}) {
  const { row, job, match } = view;
  const m = method || (['email', 'site', 'form', 'linkedin'].includes(job.method) ? job.method : 'other');
  try {
    const saved = await insertRow('applications', { kind: 'apply', job_id: row.id, resume_id: match ? match.resumeId : null, title: job.title, company: job.company, method: m, auto: false, status: 'done', stage: 'applied', to_email: m === 'email' ? job.applyTo || null : null, subject: '', body: '', note, sent_at: new Date().toISOString(), events: [event('applied', 'You applied')] });
    await updateRow('jobs', row.id, { status: 'applied', needs_review: false });
    toast('Marked as applied', { icon: 'check_circle', tone: 'success', action: { label: 'Undo', onClick: async () => { await removeRow('applications', saved.id).catch(() => {}); await setJobStatus(jobById(row.id) || row, 'new', { quiet: true }); } } });
    return saved;
  } catch (e) { fail(e); throw e; }
}
/** An application made before you used Artha, or somewhere Artha can't see. */
export async function addApplication({ title, company, method = 'other', date, resumeId = null, quiet = false }) {
  const at = date ? new Date(`${date}T10:00:00`).toISOString() : new Date().toISOString();
  try { return await insertRow('applications', { kind: 'apply', job_id: null, resume_id: resumeId, title: line(title, 160), company: line(company, 120), method, auto: false, status: 'done', stage: 'applied', subject: '', body: '', sent_at: at, created_at: at, events: [{ at, type: 'applied', text: 'You applied' }] }); } catch (e) { if (!quiet) fail(e); throw e; }
}
export async function setStage(app, stage, label) {
  try { await updateRow('applications', app.id, { stage, events: addEvent(app, event('stage', `Moved to ${label}`, { stage })) }); } catch (e) { fail(e); }
}
export async function updateApplication(app, patch, text) { try { await updateRow('applications', app.id, { ...patch, ...(text ? { events: addEvent(app, event('note', text)) } : {}) }); } catch (e) { fail(e); throw e; } }
export async function removeApplication(app) { try { await removeRow('applications', app.id); toast('Removed', { icon: 'delete' }); } catch (e) { fail(e); } }

/** A nudge in the same email thread (goes out within ten minutes). */
export async function queueFollowUp(app, { subject, body }) {
  try {
    const saved = await insertRow('applications', { kind: 'follow', parent_id: app.id, job_id: null, resume_id: null, title: app.title, company: app.company, method: 'email', auto: false, status: 'queued', stage: 'applied', to_email: app.to_email, subject: line(subject, 300), body, send_after: new Date(Date.now() + 2 * 60000).toISOString(), events: [event('queued', 'Follow-up written')] });
    toast('Follow-up goes out in a few minutes', { icon: 'schedule_send', tone: 'success', action: { label: 'Undo', onClick: () => cancelApplication(saved, { quiet: true }) } });
    return saved;
  } catch (e) { fail(e); throw e; }
}
export const markFollowed = (app) => updateApplication(app, { followed_up_at: new Date().toISOString(), events: addEvent(app, event('follow', 'You followed up')) }).catch(() => {});

/** The demo's stand-in for the Gmail script: queued emails "leave" when they're due. No real email is ever sent. */
async function demoTick() {
  for (const a of state.applications.filter((x) => x.status === 'sending')) {
    await updateRow('applications', a.id, { status: 'sent', sent_at: new Date().toISOString(), events: addEvent(a, event('sent', `Emailed to ${a.to_email}`)) });
    if (a.kind === 'follow') { const p = state.applications.find((x) => x.id === a.parent_id); if (p) await updateRow('applications', p.id, { followed_up_at: new Date().toISOString(), events: addEvent(p, event('follow', 'Follow-up sent')) }); } else if (a.job_id && jobById(a.job_id)) await updateRow('jobs', a.job_id, { status: 'applied', needs_review: false });
    toast(`${a.kind === 'follow' ? 'Follow-up sent' : 'Applied'}: ${a.title}${a.company ? ` at ${a.company}` : ''} (demo — no real email was sent)`, { icon: 'mark_email_read', tone: 'success', duration: 7000 });
  }
  for (const a of state.applications.filter((x) => x.status === 'queued' && Date.parse(x.send_after || 0) <= Date.now())) await updateRow('applications', a.id, { status: 'sending' });
}

// ------------------------------------------------------------------ LinkedIn notices, contacts
export async function setHandled(id, handled = true) { try { await updateRow('notices', id, { handled }); } catch (e) { fail(e); } }

/** Saves the parts of a LinkedIn data export you chose. → counts */
export async function saveImport(data, want) {
  const out = { contacts: 0, applied: 0, saved: 0, skills: 0 };
  try {
    if (want.contacts && data.contacts.length) {
      const seen = new Set();
      const rows = data.contacts.filter((c) => { const k = `${c.name}|${c.company_key}`; return !seen.has(k) && seen.add(k); });
      for (let i = 0; i < rows.length; i += 500) await repo.upsert('contacts', rows.slice(i, i + 500), 'user_id,name,company_key');
      out.contacts = rows.length;
    }
    if (want.applied) {
      const have = applyRows();
      const fresh = data.applied.filter((a) => !have.some((x) => sameCompany(x.company, a.company) && x.title.toLowerCase() === a.title.toLowerCase()));
      for (const a of fresh.slice(0, 300)) { await addApplication({ title: a.title, company: a.company, method: 'linkedin', date: a.date, quiet: true }); out.applied++; }
    }
    if (want.saved) for (const j of data.saved.slice(0, 100)) { const r = await addJob({ title: j.title, company: j.company, url: j.url, linkedinId: j.linkedinId, postedAt: j.date }, { source: 'import', status: 'saved', act: false }); if (!r.existed) out.saved++; }
    if (want.skills && data.skills.length) { const skills = uniq([...arr(profileNow().skills), ...data.skills]); out.skills = skills.length - arr(profileNow().skills).length; await saveProfile({ skills }); }
    if (out.contacts) { const all = await repo.load(); setData({ contacts: all.contacts }); }
    return out;
  } catch (e) { fail(e, 'Some of it couldn’t be saved — please try again'); throw e; }
}
export async function clearContacts() { try { await repo.clear('contacts'); setData({ contacts: [] }); toast('Connections removed', { icon: 'delete' }); } catch (e) { fail(e); } }

// ------------------------------------------------------------------ Gmail connection
/** Makes a new private script. The key exists only inside it; Artha keeps a fingerprint, so an old script stops working. */
export async function makeScript() {
  const key = newKey();
  const script = gmailScript({ url: `${location.origin}/api/jobs`, key });
  try { await repo.saveConnector(await keyHash(key)); setData({ hasConnector: true, connector: {} }); } catch (e) { fail(e, 'Couldn’t create the connection'); throw e; }
  return script;
}
export async function disconnectGmail() { try { await repo.saveConnector(null); setData({ hasConnector: false, connector: {} }); toast('Gmail disconnected. You can delete the script in Google too.', { icon: 'link_off' }); } catch (e) { fail(e); } }
/** Looks for the first sync while the setup steps are open (live updates may be off). */
export async function checkConnector() { if (state.mode !== 'cloud') return; try { const c = await repo.connector(); if (JSON.stringify(c.connector) !== JSON.stringify(state.connector) || c.hasConnector !== state.hasConnector) setData(c); } catch { /* try again on the next tick */ } }

// ------------------------------------------------------------------ shared from another app
let sharing = false;
/** A post or screenshot shared to Artha from LinkedIn (the Android app, or the installed web app). */
async function openShared() {
  if (sharing || state.phase !== 'ready') return;
  sharing = true;
  try {
    let got = null;
    const s = takeShared();
    if (s) got = s.kind === 'image' ? { image: s.dataUrl } : { text: [s.subject, s.text].filter(Boolean).join('\n') };
    else if ('caches' in window && /[?&]shared=/.test(location.hash)) {
      const cache = await caches.open('artha-share');
      const t = await cache.match('/jobs/share-target/text');
      const f = await cache.match('/jobs/share-target/file');
      if (f) { const blob = await f.blob(); got = { image: await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); }) }; } else if (t) { const v = await t.json(); got = { text: uniq([v.title, v.text, v.url].filter(Boolean)).join('\n') }; }
      await Promise.all([cache.delete('/jobs/share-target/text'), cache.delete('/jobs/share-target/file')]);
      history.replaceState(null, '', `${location.pathname}#/jobs`);
    }
    if (got) openModal('add-job', { ...got, source: 'share' });
  } catch (e) { console.warn('[jobs] shared', e); } finally { sharing = false; }
}

// ------------------------------------------------------------------ words for times
const dateIn = (d, o) => new Intl.DateTimeFormat('en-IN', { timeZone: tzNow(), ...o }).format(d);
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v));
/** "in 12 min", "today at 6:10 pm", "tomorrow at 9:30 am", "on Mon, 28 Dec at 9:30 am" */
export function whenText(iso) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return '';
  const min = Math.round((t - Date.now()) / 60000);
  if (min <= 1) return min < -15 ? agoText(iso) : 'in a few minutes';
  if (min < 60) return `in ${min} min`;
  const day = (x) => dateIn(new Date(x), { year: 'numeric', month: '2-digit', day: '2-digit' });
  const at = dateIn(new Date(t), { hour: 'numeric', minute: '2-digit', hour12: true });
  if (day(t) === day(Date.now())) return `today at ${at}`;
  if (day(t) === day(Date.now() + 864e5)) return `tomorrow at ${at}`;
  return `on ${dateIn(new Date(t), { weekday: 'short', day: 'numeric', month: 'short' })} at ${at}`;
}
/** "just now", "3 h ago", "yesterday", "12 Dec" */
export function agoText(iso) {
  const t = ms(iso);
  if (!Number.isFinite(t)) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d === 1 ? 'yesterday' : d < 14 ? `${d} days ago` : dateIn(new Date(t), { day: 'numeric', month: 'short', ...(d > 300 ? { year: 'numeric' } : {}) });
}
