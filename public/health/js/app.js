// Artha Health shell: sidebar, top bar, routes, sign-in, quick add, modals, the AI coach and global overlays.
import { html, useEffect, useState, cx, useKey } from '../../js/lib/ui.js';
import { useRoute, navigate } from '../../js/lib/router.js';
import { Assistant, askAssistant } from '../../js/components/assistant.js';
import { Brand, Icon, Button, Field, Modal, Logo, Avatar, Toasts, DialogHost } from './kit.js';
import {
  useH, getH, openModal, closeModal, signIn, signOut, accessToken, addWater, toast, profileComplete, today, nowHm, resetDemo,
} from './store.js';
import { coachContext, coachSuggestions, COACH_PROMPTS, coachAnswer } from './coach.js';
import Today from './pages/today.js';
import Connect, { MODALS as CONNECT_MODALS } from './pages/connect.js';
import Diet, { MODALS as DIET_MODALS } from './pages/diet.js';
import Food, { MODALS as FOOD_MODALS } from './pages/food.js';
import Profile, { MODALS as PROFILE_MODALS, Onboarding } from './pages/profile.js';
import Train, { MODALS as TRAIN_MODALS } from './pages/train.js';
import Body, { MODALS as BODY_MODALS } from './pages/body.js';
import Meds, { MODALS as MEDS_MODALS } from './pages/meds.js';
import Activity, { MODALS as ACTIVITY_MODALS } from './pages/activity.js';
import Insights, { MODALS as INSIGHTS_MODALS } from './pages/insights.js';

const ROUTES = {
  '/': { page: Today, icon: 'space_dashboard', label: 'Today' },
  '/diet': { page: Diet, icon: 'restaurant_menu', label: 'Diet plan', title: 'Diet plan', sub: 'Meals planned around your goal, your taste and what’s in your kitchen' },
  '/food': { page: Food, icon: 'local_dining', label: 'Food log', title: 'Food log', sub: 'Calories, protein and everything you ate today' },
  '/train': { page: Train, icon: 'fitness_center', label: 'Workouts', title: 'Workouts', sub: 'Log your sets, see your progress and what to train next' },
  '/activity': { page: Activity, icon: 'directions_walk', label: 'Sleep & steps', title: 'Sleep, steps & water', sub: 'From Samsung Health, Health Connect, Apple Health or your own entries' },
  '/body': { page: Body, icon: 'monitor_weight', label: 'Weight & body', title: 'Weight & body', sub: 'Your daily weight, the real trend underneath it and where it’s heading' },
  '/meds': { page: Meds, icon: 'medication', label: 'Medicines', title: 'Medicines', sub: 'Reminders at the right time, doses taken and refills' },
  '/insights': { page: Insights, icon: 'insights', label: 'Weekly report', title: 'Weekly report', sub: 'How the week went and what to focus on next' },
  '/connect': { page: Connect, icon: 'sync', label: 'Connections', title: 'Connections', sub: 'Samsung Health, Health Connect, Apple Health and reminders' },
  '/profile': { page: Profile, icon: 'person', label: 'Profile & goals', title: 'Profile & goals', sub: 'About you, your goal and how you like to eat' },
};
const GROUPS = [['Eat', ['/diet', '/food']], ['Move', ['/train', '/activity']], ['Body & care', ['/body', '/meds']], ['Review', ['/insights']]];
const MODALS = {
  ...CONNECT_MODALS, ...DIET_MODALS, ...FOOD_MODALS, ...PROFILE_MODALS, ...TRAIN_MODALS, ...BODY_MODALS, ...MEDS_MODALS, ...ACTIVITY_MODALS, ...INSIGHTS_MODALS,
  quick: QuickSheet, more: MoreSheet,
};
const arthaHref = () => (getH().mode === 'demo' ? '../?demo' : '../');

function greeting() {
  const h = Number(nowHm().slice(0, 2)); // your timezone, like "today" and the meal times
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function ModalHost() {
  const s = useH();
  const m = s.modal;
  if (!m) return null;
  const C = MODALS[m.type];
  return C ? html`<${C} ...${m.props || {}} />` : null;
}

function QuickSheet() {
  const go = (path, modal, props) => { closeModal(); if (path) navigate(path); if (modal) setTimeout(() => openModal(modal, props || {}), 30); };
  const items = [
    ['restaurant', 'Log food', () => go('/food', 'food-add', { date: today() })],
    ['photo_camera', 'Snap a meal', () => go('/food', 'food-photo', { date: today() })],
    ['fitness_center', 'Log a workout', () => go('/train', 'workout-log', {})],
    ['monitor_weight', 'Add weight', () => go('/body', 'body-add', {})],
    ['medication', 'Medicines', () => go('/meds')],
    ['water_drop', 'Add a glass of water (250 ml)', async () => { closeModal(); await addWater(250); toast('250 ml of water added', { icon: 'water_drop', tone: 'success' }); }],
  ];
  return html`<${Modal} title="Add" onClose=${closeModal}>
    <div class="list">${items.map(([icon, label, fn]) => html`<button class="list-row clickable h-sheet-row" onClick=${fn}><${Icon} name=${icon} /><b class="grow">${label}</b><${Icon} name="chevron_right" class="faint" /></button>`)}</div>
  <//>`;
}

function MoreSheet() {
  const s = useH();
  const rows = ['/diet', '/food', '/train', '/activity', '/body', '/meds', '/insights', '/connect', '/profile'];
  return html`<${Modal} title="More" onClose=${closeModal}>
    <div class="list">
      <a class="list-row clickable" href=${arthaHref()} style="color:var(--ink)"><${Icon} name="arrow_back" /><b class="grow">Back to Artha</b><span class="xs muted">your money</span></a>
      ${rows.map((r) => html`<a class="list-row clickable" href=${'#' + r} onClick=${closeModal} style="color:var(--ink)"><${Icon} name=${ROUTES[r].icon} /><b class="grow">${ROUTES[r].label}</b><${Icon} name="chevron_right" class="faint" /></a>`)}
      ${s.mode === 'demo' && html`<button class="list-row clickable h-sheet-row" onClick=${resetDemo}><${Icon} name="refresh" /><b class="grow">Restart the demo</b></button>`}
      <button class="list-row clickable h-sheet-row" onClick=${() => { closeModal(); signOut(); }}><${Icon} name="logout" /><b class="grow">${s.mode === 'demo' ? 'Leave the demo' : 'Sign out'}</b></button>
    </div>
  <//>`;
}

/** The way back to the main Artha app — the same pill sits at the top of Artha Trade. */
export function BackToArtha({ compact = false }) {
  return html`<a class=${cx('app-back', compact && 'compact')} href=${arthaHref()} title="Back to Artha — your money" aria-label="Back to Artha">
    <${Icon} name="arrow_back" /><span class="t">Back to Artha</span>
  </a>`;
}

function Sidebar({ path }) {
  const s = useH();
  const name = (s.profile && s.profile.name) || 'You';
  const link = (r) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}><${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span></a>`;
  return html`<aside class="sidebar">
    <${Brand} href="#/" sub="Health" />
    <${BackToArtha} />
    <nav class="nav" aria-label="Main">
      ${link('/')}
      ${GROUPS.map(([label, list]) => html`<div class="nav-section label">${label}</div>${list.map(link)}`)}
    </nav>
    <div class="sidebar-foot">
      <nav class="nav">${link('/connect')}${link('/profile')}</nav>
      <div class="user-card">
        <${Avatar} name=${name} />
        <div class="grow"><div class="name truncate">${name}</div><div class="email truncate">${s.mode === 'demo' ? 'Demo mode' : (s.user && s.user.email) || ''}</div></div>
        <button class="icon-btn sm" aria-label="Sign out" title="Sign out" onClick=${signOut}><${Icon} name="logout" /></button>
      </div>
    </div>
  </aside>`;
}

function BottomNav({ path }) {
  const item = (r, label) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''}><${Icon} name=${ROUTES[r].icon} /><span>${label}</span></a>`;
  return html`<nav class="bottom-nav" aria-label="Main">
    ${item('/', 'Today')}
    ${item('/food', 'Food')}
    <button class="bn bn-add" aria-label="Add" onClick=${() => openModal('quick')}><span><${Icon} name="add" /></span></button>
    ${item('/train', 'Train')}
    <button class="bn" onClick=${() => openModal('more')}><${Icon} name="menu" /><span>More</span></button>
  </nav>`;
}

function Topbar({ path, route }) {
  const s = useH();
  const first = String((s.profile && s.profile.name) || '').split(' ')[0];
  const meta = path === '/' ? { title: `${greeting()}${first ? `, ${first}` : ''}`, sub: 'Here’s your day — food, training, medicines and more.' } : { title: route.title, sub: route.sub };
  return html`<header class="topbar">
    <${BackToArtha} compact />
    <div class="titles"><h1 class="page-title">${meta.title}</h1><p class="page-sub">${meta.sub}</p></div>
    <div class="topbar-actions">
      <${Button} variant="secondary" icon="photo_camera" class="hide-sm" onClick=${() => openModal('food-photo', { date: today() })}>Snap a meal<//>
      <${Button} icon="add" class="hide-sm" onClick=${() => openModal('quick')} title="Add (N)">Add<span class="kbd">N</span><//>
      <button type="button" class="ai-top" aria-label="Ask your Health coach" title="Ask your Health coach" onClick=${() => askAssistant()}><${Icon} name="auto_awesome" /></button>
    </div>
  </header>`;
}

function SignIn() {
  const s = useH();
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const clear = (k) => setErrors((x) => (x[k] ? { ...x, [k]: '' } : x));
  async function submit(e) {
    e.preventDefault();
    const next = {};
    const em = email.trim();
    if (!em) next.email = 'Type your email address';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) next.email = 'Enter a valid email address';
    if (!pw) next.pw = 'Type your password';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    try { await signIn(em, pw); } catch (x) { setErrors({ pw: (x && x.message) || 'Could not sign in' }); setBusy(false); }
  }
  return html`<div class="auth h-auth"><form class="card h-auth-card" noValidate onSubmit=${submit}>
    <${Brand} href="#/" sub="Health" />
    <div><h1 class="page-title">Sign in to Artha Health</h1><p class="page-sub">Use your Artha account — your health data stays in your own Artha.</p></div>
    <${Field} label="Email" htmlFor="h-email" error=${errors.email}><input id="h-email" class="input" type="email" autocomplete="email" aria-invalid=${!!errors.email} placeholder="you@example.com" value=${email} onInput=${(e) => { setEmail(e.currentTarget.value); clear('email'); }} /><//>
    <${Field} label="Password" htmlFor="h-pw" error=${errors.pw}><input id="h-pw" class="input" type="password" autocomplete="current-password" aria-invalid=${!!errors.pw} placeholder="Enter your password" value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); clear('pw'); }} /><//>
    <${Button} type="submit" block loading=${busy}>Sign in<//>
    <div class="row between small"><a href="../">← Back to Artha</a>${s.cloudEnabled && html`<a href="?demo">Explore the demo →</a>`}</div>
  </form></div>`;
}

function Boot({ text = 'Loading your health…' }) {
  return html`<div class="boot"><div class="boot-inner"><span class="brand-mark"><${Logo} size=${30} /></span><span class="small">${text}</span></div></div>`;
}

function Problem({ setup }) {
  const s = useH();
  return html`<div class="boot"><div class="card" style="max-width:480px">
    <h2 class="card-title">${setup ? 'Artha Health isn’t set up on this site yet' : 'Couldn’t load your health data'}</h2>
    <p class="muted small mt-8">${setup ? 'The owner of this site needs to finish one setup step. Your money data in Artha isn’t affected.' : 'Please check your internet connection and try again.'}</p>
    <details class="mt-12 small muted"><summary>Details for the site owner</summary>
      <p class="mt-8">${setup ? html`Run <code>supabase/health-schema.sql</code> in the Supabase SQL editor, then reload.` : s.error}</p></details>
    <div class="row gap-8 mt-16"><${Button} icon="refresh" onClick=${() => location.reload()}>Retry<//><a class="btn btn-secondary" href="?demo">Open the demo</a><a class="btn btn-ghost" href="../">Back to Artha</a></div>
  </div></div>`;
}

function Shell() {
  const s = useH();
  const { path } = useRoute();
  const route = ROUTES[path] || ROUTES['/'];
  const Page = route.page;
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { document.title = `${path === '/' ? 'Today' : route.label} · Artha Health`; }, [path]);
  useKey('n', (e) => { if (!s.modal) { e.preventDefault(); openModal('quick'); } }, [s.modal]);
  return html`
    ${s.mode === 'demo' && html`<div class="demo-banner"><${Icon} name="science" size=${16} /><span><b>Demo</b> — sample health data stored only in this browser.</span>${s.cloudEnabled ? html`<button onClick=${() => { location.href = './'; }}>Sign in to use your own</button>` : html`<span>Sign-in isn't available on this preview.</span>`}</div>`}
    <div class="app h-app">
      <${Sidebar} path=${path} />
      <main class="main" id="main">
        <${Topbar} path=${path} route=${route} />
        <${Page} key=${path} />
        <p class="h-disclaimer"><${Icon} name="health_and_safety" size=${15} />Artha Health gives general wellness guidance, not medical advice. Talk to your doctor about medicines, conditions and big diet changes.</p>
      </main>
    </div>
    <${BottomNav} path=${path} />
    <${ModalHost} />
    <${DialogHost} />
    <${Toasts} />
    <${Assistant} app="health" title="Health coach" endpoint="../api/chat" getContext=${coachContext} getSuggestions=${coachSuggestions} getToken=${accessToken}
      localAnswerFn=${coachAnswer} prompts=${COACH_PROMPTS} placeholder="Ask about your diet, protein, workouts, weight…"
      subtitle="Ask about food, training, weight or your plan" intro="I can see a summary of your food, protein, workouts, weight, sleep and medicines and answer in plain English."
      fine="AI can be wrong — this is general guidance, not medical advice. Your question and a summary of your health data go to your own AI provider." dockOnMobile />`;
}

export function App() {
  const s = useH();
  if (s.phase === 'boot' || s.phase === 'loading') return html`<${Boot} />`;
  if (s.phase === 'signin') return html`<${SignIn} /><${Toasts} />`;
  if (s.phase === 'setup') return html`<${Problem} setup />`;
  if (s.phase === 'error') return html`<${Problem} />`;
  if (!profileComplete()) return html`<div class="h-onboard"><${Onboarding} /></div><${DialogHost} /><${Toasts} />`;
  return html`<${Shell} />`;
}
