// Artha Jobs shell: sidebar, top bar, routes, sign-in, modals, the jobs coach and global overlays.
import { html, useEffect, useState, cx, useKey } from '../../js/lib/ui.js';
import { useRoute } from '../../js/lib/router.js';
import { Assistant, askAssistant } from '../../js/components/assistant.js';
import { Brand, Icon, Button, Field, Modal, Logo, Avatar, Toasts, DialogHost } from './kit.js';
import { useJ, getJ, openModal, closeModal, signIn, signOut, accessToken, resetDemo, waiting, needReply, myName, tzNow } from './store.js';
import { jobsContext, jobsSuggestions, jobsAnswer, JOBS_PROMPTS } from './coach.js';
import Today from './pages/today.js';
import Jobs, { MODALS as JOBS_MODALS } from './pages/jobs.js';
import Job, { MODALS as JOB_MODALS } from './pages/job.js';
import Queue from './pages/queue.js';
import LinkedIn, { MODALS as LINKEDIN_MODALS } from './pages/linkedin.js';
import Applications, { MODALS as APPLICATION_MODALS } from './pages/applications.js';
import Resumes, { ResumePage, MODALS as RESUME_MODALS } from './pages/resumes.js';
import Autopilot from './pages/autopilot.js';
import Insights from './pages/insights.js';
import Connect, { MODALS as CONNECT_MODALS } from './pages/connect.js';
import Profile from './pages/profile.js';

const ROUTES = {
  '/': { page: Today, icon: 'space_dashboard', label: 'Today' },
  '/jobs': { page: Jobs, icon: 'work', label: 'Jobs', title: 'Jobs', sub: 'From your LinkedIn emails, posts you share and company sites — best matches first' },
  '/job': { page: Job, nav: '/jobs', back: ['/jobs', 'All jobs'], label: 'Job' },
  '/queue': { page: Queue, icon: 'touch_app', label: 'Apply now', title: 'Apply now', sub: 'One job at a time, with your résumé and answers ready to use' },
  '/linkedin': { page: LinkedIn, icon: 'notifications', label: 'LinkedIn', title: 'LinkedIn', sub: 'Your messages, job alerts, application updates and network news in one place' },
  '/applications': { page: Applications, icon: 'assignment_turned_in', label: 'Applications', title: 'Applications', sub: 'What went out, who answered and what to do next' },
  '/resumes': { page: Resumes, icon: 'description', label: 'Résumés', title: 'Résumés', sub: 'Keep one for each kind of job — Artha sends the best fit' },
  '/resume': { page: ResumePage, nav: '/resumes', back: ['/resumes', 'All résumés'], label: 'Résumé' },
  '/autopilot': { page: Autopilot, icon: 'bolt', label: 'Auto-apply', title: 'Auto-apply', sub: 'You decide what may go out by itself, and when' },
  '/insights': { page: Insights, icon: 'insights', label: 'Insights', title: 'Insights', sub: 'What gets you answers, and what to learn next' },
  '/connect': { page: Connect, icon: 'cable', label: 'Connections', title: 'Connections', sub: 'Gmail, your phone, your LinkedIn data and companies to watch' },
  '/profile': { page: Profile, icon: 'badge', label: 'Profile & answers', title: 'Profile & answers', sub: 'The details job posts and forms keep asking for — type them once' },
};
const GROUPS = [['Find', ['/jobs', '/linkedin']], ['Apply', ['/queue', '/applications', '/resumes', '/autopilot']], ['Review', ['/insights']]];
const MODALS = { ...JOBS_MODALS, ...JOB_MODALS, ...LINKEDIN_MODALS, ...APPLICATION_MODALS, ...RESUME_MODALS, ...CONNECT_MODALS, more: MoreSheet };
const arthaHref = () => (getJ().mode === 'demo' ? '../?demo' : '../');

const counts = () => { const w = waiting(); return { '/jobs': w.mail.length, '/queue': w.tap.length, '/linkedin': needReply().length }; };

function greeting() {
  let h = new Date().getHours();
  try { h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tzNow(), hour: '2-digit', hourCycle: 'h23' }).format(new Date())); } catch { /* the device's own clock will do */ }
  return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

function ModalHost() {
  const { modal: m } = useJ();
  const C = m && MODALS[m.type];
  return C ? html`<${C} ...${m.props || {}} />` : null;
}

function MoreSheet() {
  const s = useJ();
  const n = counts();
  return html`<${Modal} title="More" onClose=${closeModal}>
    <div class="list">
      <a class="list-row clickable" href=${arthaHref()} style="color:var(--ink)"><${Icon} name="arrow_back" /><b class="grow">Back to Artha</b><span class="xs muted">your money</span></a>
      ${['/queue', '/linkedin', '/resumes', '/autopilot', '/insights', '/connect', '/profile'].map((r) => html`<a class="list-row clickable" key=${r} href=${`#${r}`} onClick=${closeModal} style="color:var(--ink)"><${Icon} name=${ROUTES[r].icon} /><b class="grow">${ROUTES[r].label}</b>${n[r] > 0 && html`<span class="badge warn">${n[r]}</span>`}<${Icon} name="chevron_right" class="faint" /></a>`)}
      ${s.mode === 'demo' && html`<button class="list-row clickable j-sheet-row" onClick=${resetDemo}><${Icon} name="refresh" /><b class="grow">Restart the demo</b></button>`}
      <button class="list-row clickable j-sheet-row" onClick=${() => { closeModal(); signOut(); }}><${Icon} name="logout" /><b class="grow">${s.mode === 'demo' ? 'Leave the demo' : 'Sign out'}</b></button>
    </div>
  <//>`;
}

/** The way back to the main Artha app — the same pill as in Artha Health and Artha Trade. */
const BackToArtha = ({ compact = false }) => html`<a class=${cx('app-back', compact && 'compact')} href=${arthaHref()} title="Back to Artha — your money" aria-label="Back to Artha"><${Icon} name="arrow_back" /><span class="t">Back to Artha</span></a>`;

function Sidebar({ path }) {
  const s = useJ();
  const name = myName() || 'You';
  const n = counts();
  const link = (r) => html`<a href=${`#${r}`} key=${r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}><${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span>${n[r] > 0 && html`<span class="count">${n[r]}</span>`}</a>`;
  return html`<aside class="sidebar">
    <${Brand} href="#/" sub="Jobs" />
    <${BackToArtha} />
    <nav class="nav" aria-label="Main">${link('/')}${GROUPS.map(([label, list]) => html`<div class="nav-section label" key=${label}>${label}</div>${list.map(link)}`)}</nav>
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
  const item = (r, label) => html`<a href=${`#${r}`} class=${path === r ? 'active' : ''}><${Icon} name=${ROUTES[r].icon} /><span>${label}</span></a>`;
  return html`<nav class="bottom-nav" aria-label="Main">
    ${item('/', 'Today')}${item('/jobs', 'Jobs')}
    <button class="bn bn-add" aria-label="Add a job" onClick=${() => openModal('add-job')}><span><${Icon} name="add" /></span></button>
    ${item('/applications', 'Applied')}
    <button class="bn" onClick=${() => openModal('more')}><${Icon} name="menu" /><span>More</span></button>
  </nav>`;
}

function Topbar({ path, route }) {
  const first = myName().split(' ')[0];
  const meta = path === '/' ? { title: `${greeting()}${first ? `, ${first}` : ''}`, sub: 'Your job search today — new matches, answers and what needs you.' } : route;
  return html`<header class="topbar">
    ${!route.back && html`<${BackToArtha} compact />`}
    <div class="titles">${route.back
    ? html`<a class="j-back" href=${`#${route.back[0]}`}><${Icon} name="arrow_back" />${route.back[1]}</a>`
    : html`<h1 class="page-title">${meta.title}</h1><p class="page-sub">${meta.sub}</p>`}</div>
    <div class="topbar-actions">
      <${Button} icon="add" class="hide-sm" onClick=${() => openModal('add-job')} title="Add a job (N)" data-test="add-job">Add a job<span class="kbd">N</span><//>
      <button type="button" class="ai-top" aria-label="Ask your jobs coach" title="Ask your jobs coach" onClick=${() => askAssistant()}><${Icon} name="auto_awesome" /></button>
    </div>
  </header>`;
}

function SignIn() {
  const s = useJ();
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
  return html`<div class="auth j-auth"><form class="card j-auth-card" noValidate onSubmit=${submit}>
    <${Brand} href="#/" sub="Jobs" />
    <div><h1 class="page-title">Sign in to Artha Jobs</h1><p class="page-sub">Use your Artha account — your résumés and applications stay in your own Artha.</p></div>
    <${Field} label="Email" htmlFor="j-email" error=${errors.email}><input id="j-email" class="input" type="email" autocomplete="email" aria-invalid=${!!errors.email} placeholder="you@example.com" value=${email} onInput=${(e) => { setEmail(e.currentTarget.value); clear('email'); }} /><//>
    <${Field} label="Password" htmlFor="j-pw" error=${errors.pw}><input id="j-pw" class="input" type="password" autocomplete="current-password" aria-invalid=${!!errors.pw} placeholder="Enter your password" value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); clear('pw'); }} /><//>
    <${Button} type="submit" block loading=${busy}>Sign in<//>
    <div class="row between small"><a href="../">← Back to Artha</a>${s.cloudEnabled && html`<a href="?demo">Explore the demo →</a>`}</div>
  </form></div>`;
}

const Boot = () => html`<div class="boot"><div class="boot-inner"><span class="brand-mark"><${Logo} size=${30} /></span><span class="small">Loading your jobs…</span></div></div>`;

function Problem({ setup }) {
  const s = useJ();
  return html`<div class="boot"><div class="card" style="max-width:480px">
    <h2 class="card-title">${setup ? 'Artha Jobs isn’t set up on this site yet' : 'Couldn’t load your jobs'}</h2>
    <p class="muted small mt-8">${setup ? 'The owner of this site needs to finish one setup step. Your money data in Artha isn’t affected.' : 'Please check your internet connection and try again.'}</p>
    <details class="mt-12 small muted"><summary>Details for the site owner</summary><p class="mt-8">${setup ? html`Run <code>supabase/jobs-schema.sql</code> once in Supabase → SQL Editor, then reload.` : s.error}</p></details>
    <div class="row wrap gap-8 mt-16"><${Button} icon="refresh" onClick=${() => location.reload()}>Retry<//><a class="btn btn-secondary" href="?demo">Open the demo</a><a class="btn btn-ghost" href="../">Back to Artha</a></div>
  </div></div>`;
}

function Shell() {
  const s = useJ();
  const { path, query } = useRoute();
  const route = ROUTES[path] || ROUTES['/'];
  const Page = route.page;
  const at = route.nav || (ROUTES[path] ? path : '/');
  useEffect(() => { window.scrollTo(0, 0); }, [path, query.id]);
  useEffect(() => { document.title = `${path === '/' ? 'Today' : route.label} · Artha Jobs`; }, [path]);
  useKey('n', (e) => { if (!s.modal) { e.preventDefault(); openModal('add-job'); } }, [s.modal]);
  return html`
    ${s.mode === 'demo' && html`<div class="demo-banner"><${Icon} name="science" size=${16} /><span><b>Demo</b> — made-up data, no email is ever sent.</span>${s.cloudEnabled ? html`<button onClick=${() => { location.href = './'; }}>Sign in to use your own</button>` : html`<span>Sign-in isn't available on this preview.</span>`}</div>`}
    <div class="app j-app">
      <${Sidebar} path=${at} />
      <main class="main" id="main">
        <${Topbar} path=${path} route=${route} />
        <${Page} key=${`${path}${query.id || ''}`} query=${query} />
        <p class="j-foot"><${Icon} name="lock" size=${15} />Artha never opens or controls LinkedIn. It reads what LinkedIn sends you, and applies only by email, with your résumé and your rules.</p>
      </main>
    </div>
    <${BottomNav} path=${at} />
    <${ModalHost} />
    <${DialogHost} />
    <${Toasts} />
    <${Assistant} app="jobs" title="Jobs coach" endpoint="../api/chat" getContext=${jobsContext} getSuggestions=${jobsSuggestions} getToken=${accessToken}
      localAnswerFn=${jobsAnswer} prompts=${JOBS_PROMPTS} placeholder="Ask about your jobs, résumés, interviews…"
      subtitle="Ask about matches, answers or your next step" intro="I can see a summary of your jobs, applications, résumés and rules, and answer in plain English."
      fine="AI can be wrong — check before you send. Your question and a summary of your job search go to your own AI provider." dockOnMobile />`;
}

export function App() {
  const s = useJ();
  if (s.phase === 'boot' || s.phase === 'loading') return html`<${Boot} />`;
  if (s.phase === 'signin') return html`<${SignIn} /><${Toasts} />`;
  if (s.phase === 'setup') return html`<${Problem} setup />`;
  if (s.phase === 'error') return html`<${Problem} />`;
  return html`<${Shell} />`;
}
