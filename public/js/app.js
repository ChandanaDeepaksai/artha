// App shell: navigation, top bar, routing, global modals and shortcuts.
import { html, useEffect, useState, cx, useKey } from './lib/ui.js';
import { useRoute, navigate } from './lib/router.js';
import { Brand, Icon, Button, Toasts, DialogHost, PeriodSwitch, Modal, Spinner, Logo, Avatar } from './components/common.js';
import { TransactionModal } from './components/tx-modal.js';
import { ImportModal } from './components/import-modal.js';
import {
  CategoryEditor, RuleEditor, CategoryPickModal, AccountEditor, BalanceEditor, GoalEditor, ContributeModal, BillEditor,
} from './components/editors.js';
import { Dashboard, dashboardMeta } from './pages/dashboard.js';
import { Transactions } from './pages/transactions.js';
import { Budgets } from './pages/budgets.js';
import { Portfolio } from './pages/portfolio.js';
import { Goals } from './pages/goals.js';
import { Insights } from './pages/insights.js';
import { Recurring } from './pages/recurring.js';
import { Reports } from './pages/reports.js';
import { Planner } from './pages/planner.js';
import { Settings } from './pages/settings.js';
import { Deals, dealsMeta } from './pages/deals.js';
import { DealWatchModal, DealCouponModal } from './pages/deal-panels.js';
import { AuthPage } from './pages/auth.js';
import { useStore, useDerived, openModal, closeModal, signOut, setState, auth } from './data/store.js';
import { Assistant } from './components/assistant.js';
import { arthaContext, arthaSuggestions, arthaToken, refreshTradingForAssistant } from './data/assistant-context.js';

const ROUTES = {
  '/': { page: Dashboard, icon: 'space_dashboard', label: 'Overview', period: true },
  '/transactions': { page: Transactions, icon: 'receipt_long', label: 'Transactions', title: 'Transactions', sub: 'Every rupee in and out, from every app and card' },
  '/budgets': { page: Budgets, icon: 'donut_large', label: 'Budgets', title: 'Budgets', sub: 'Limits that keep you on track — with a diet mode for cut-backs', period: true },
  '/portfolio': { page: Portfolio, icon: 'account_balance', label: 'Portfolio', title: 'Portfolio', sub: 'Everything you own and owe, in one place' },
  '/goals': { page: Goals, icon: 'flag', label: 'Goals', title: 'Savings goals', sub: 'Turn plans into progress' },
  '/insights': { page: Insights, icon: 'insights', label: 'Insights', title: 'Insights', sub: 'Patterns, health score and what to do next', period: true },
  '/recurring': { page: Recurring, icon: 'event_repeat', label: 'Recurring', title: 'Recurring payments', sub: 'Bills, subscriptions, SIPs and EMIs' },
  '/planner': { page: Planner, icon: 'calculate', label: 'Planner', title: 'Planner', sub: 'Cash-flow forecast, debt payoff and financial freedom — from your real numbers' },
  '/reports': { page: Reports, icon: 'summarize', label: 'Reports', title: 'Reports', sub: 'Month in review, the year at a glance and anything unusual' },
  '/deals': { page: Deals, icon: 'local_offer', label: 'Deals', title: 'Deals', sub: 'Compare the final price you will actually pay across apps' },
  '/settings': { page: Settings, icon: 'settings', label: 'Settings', title: 'Settings', sub: 'Preferences, auto-capture, categories and data' },
};
const MAIN_NAV = ['/', '/transactions', '/budgets', '/portfolio', '/goals', '/planner', '/insights', '/reports', '/recurring', '/deals'];

function ModalHost() {
  const s = useStore();
  const m = s.modal;
  if (!m) return null;
  const p = m.props || {};
  switch (m.type) {
    case 'tx': return html`<${TransactionModal} key=${p.tx ? p.tx.id : 'new'} ...${p} />`;
    case 'import': return html`<${ImportModal} ...${p} />`;
    case 'category': return html`<${CategoryEditor} ...${p} />`;
    case 'rule': return html`<${RuleEditor} ...${p} />`;
    case 'pickCategory': return html`<${CategoryPickModal} ...${p} />`;
    case 'account': return html`<${AccountEditor} ...${p} />`;
    case 'balance': return html`<${BalanceEditor} ...${p} />`;
    case 'goal': return html`<${GoalEditor} ...${p} />`;
    case 'contribute': return html`<${ContributeModal} ...${p} />`;
    case 'bill': return html`<${BillEditor} ...${p} />`;
    case 'deal-watch': return html`<${DealWatchModal} ...${p} />`;
    case 'deal-coupon': return html`<${DealCouponModal} ...${p} />`;
    case 'more': return html`<${MoreSheet} />`;
    default: return null;
  }
}

function MoreSheet() {
  const s = useStore();
  const items = [['/goals', 'flag', 'Goals'], ['/planner', 'calculate', 'Planner'], ['/insights', 'insights', 'Insights'], ['/reports', 'summarize', 'Reports'], ['/recurring', 'event_repeat', 'Recurring'], ['/deals', 'local_offer', 'Deals'], ['/settings', 'settings', 'Settings']];
  return html`<${Modal} title="More" onClose=${closeModal}>
    <div class="list">
      ${items.map(([href, icon, label]) => html`<a class="list-row clickable" href=${'#' + href} onClick=${closeModal} style="color:var(--ink)"><${Icon} name=${icon} /><b class="grow">${label}</b><${Icon} name="chevron_right" class="faint" /></a>`)}
      <a class="list-row clickable" href=${s.mode === 'demo' ? 'trade/?demo' : 'trade/'} style="color:var(--ink)"><${Icon} name="candlestick_chart" /><b class="grow">Trading terminal</b><${Icon} name="north_east" class="faint" /></a>
      <a class="list-row clickable" href=${s.mode === 'demo' ? 'health/?demo' : 'health/'} target="_blank" rel="noopener" onClick=${closeModal} style="color:var(--ink)"><${Icon} name="favorite" /><b class="grow">Health</b><${Icon} name="north_east" class="faint" /></a>
      <button class="list-row clickable" style="border:0;background:none;width:100%;text-align:left" onClick=${() => { closeModal(); openModal('import'); }}><${Icon} name="download" /><b class="grow">Import transactions</b></button>
      <button class="list-row clickable" style="border:0;background:none;width:100%;text-align:left" onClick=${() => { closeModal(); signOut(); }}><${Icon} name="logout" /><b class="grow">Sign out</b></button>
    </div>
  <//>`;
}

function Sidebar({ path }) {
  const s = useStore();
  const D = useDerived();
  const over = D.progress.isCurrent ? D.totals.over.length : 0;
  const name = (s.profile && s.profile.name) || 'You';
  return html`<aside class="sidebar">
    <${Brand} />
    <nav class="nav" aria-label="Main">
      <div class="nav-section label">Money</div>
      ${MAIN_NAV.slice(0, 4).map((r) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}>
        <${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span>
        ${r === '/budgets' && over > 0 && html`<span class="count" title="Budgets over limit">${over}</span>`}
        ${r === '/transactions' && D.uncategorized > 0 && html`<span class="count" style="background:var(--bg-2);color:var(--muted)" title="Uncategorised">${D.uncategorized}</span>`}
      </a>`)}
      <div class="nav-section label">Plan</div>
      ${MAIN_NAV.slice(4).map((r) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}><${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span></a>`)}
      <div class="nav-section label">Markets</div>
      <a href=${s.mode === 'demo' ? 'trade/?demo' : 'trade/'} class="nav-trade" title="Trading terminal (Delta Exchange)"><${Icon} name="candlestick_chart" /><span class="t">Trading</span><${Icon} name="north_east" class="nav-ext" /></a>
      <div class="nav-section label">Wellbeing</div>
      <a href=${s.mode === 'demo' ? 'health/?demo' : 'health/'} target="_blank" rel="noopener" title="Artha Health"><${Icon} name="favorite" /><span class="t">Health</span><${Icon} name="north_east" class="nav-ext" /></a>
    </nav>
    <div class="sidebar-foot">
      <nav class="nav"><a href="#/settings" class=${path === '/settings' ? 'active' : ''} title="Settings"><${Icon} name="settings" /><span class="t">Settings</span></a></nav>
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
    ${item('/', 'Home')}
    ${item('/transactions', 'Activity')}
    <button class="bn bn-add" aria-label="Add transaction" onClick=${() => openModal('tx')}><span><${Icon} name="add" /></span></button>
    ${item('/budgets', 'Budgets')}
    <button class="bn" onClick=${() => openModal('more')}><${Icon} name="menu" /><span>More</span></button>
  </nav>`;
}

function Topbar({ path, route }) {
  const s = useStore();
  const meta = path === '/' ? dashboardMeta(s) : { title: route.title, sub: route.sub };
  return html`<header class="topbar">
    <div class="titles">
      <h1 class="page-title">${meta.title}</h1>
      <p class="page-sub">${meta.sub}</p>
    </div>
    <div class="topbar-actions">
      ${route.period && html`<${PeriodSwitch} />`}
      ${path === '/transactions' && html`<${Button} variant="secondary" icon="download" class="hide-sm" onClick=${() => openModal('import')}>Import<//>`}
      <${Button} icon="add" class="hide-sm" onClick=${() => openModal('tx')} title="Add transaction (N)">Add<span class="kbd">N</span><//>
    </div>
  </header>`;
}

function RecoveryModal() {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  async function save() {
    setBusy(true);
    setErr(null);
    try { await auth.updatePassword(pw); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }
  return html`<${Modal} title="Set a new password" size="narrow" onClose=${() => setState({ recovery: false })}
    footer=${html`<${Button} variant="ghost" onClick=${() => setState({ recovery: false })}>Later<//><${Button} icon="lock" loading=${busy} disabled=${pw.length < 8} onClick=${save}>Update password<//>`}>
    <div class="col gap-12">
      <p class="muted small">You opened a password-reset link. Choose a new password (at least 8 characters).</p>
      <input class="input" type="password" autocomplete="new-password" value=${pw} onInput=${(e) => setPw(e.currentTarget.value)} placeholder="New password" />
      ${err && html`<div class="callout neg"><${Icon} name="error" /><span>${err}</span></div>`}
    </div>
  <//>`;
}

function Shell() {
  const s = useStore();
  const { path } = useRoute();
  const route = ROUTES[path] || ROUTES['/'];
  const Page = route.page;

  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { refreshTradingForAssistant(); }, []);
  useEffect(() => { document.title = `${path === '/' ? 'Overview' : route.label} · Artha`; }, [path]);
  useKey('n', (e) => { if (!s.modal) { e.preventDefault(); openModal('tx'); } }, [s.modal]);
  useKey('/', (e) => { e.preventDefault(); if (path !== '/transactions') navigate('/transactions'); setTimeout(() => window.dispatchEvent(new Event('artha:search')), 50); }, [path]);

  return html`
    ${s.mode === 'demo' && html`<div class="demo-banner"><${Icon} name="science" size=${16} /><span><b>Demo mode</b> — sample data stored only in this browser.</span>${s.cloudEnabled ? html`<button onClick=${signOut}>Sign in to use your own data</button>` : html`<span>Connect Supabase to sync your real data (see README).</span>`}</div>`}
    <div class="app">
      <${Sidebar} path=${path} />
      <main class="main" id="main">
        <${Topbar} path=${path} route=${route} />
        <${Page} key=${path} />
      </main>
    </div>
    <${BottomNav} path=${path} />
    <${ModalHost} />
    ${s.recovery && s.mode === 'cloud' && html`<${RecoveryModal} />`}
    <${DialogHost} />
    <${Toasts} />
    <${Assistant} app="artha" title="Artha AI" endpoint="api/chat" getContext=${arthaContext} getSuggestions=${arthaSuggestions} getToken=${arthaToken} />`;
}

function Boot({ text = 'Loading your money…' }) {
  return html`<div class="boot"><div class="boot-inner"><span class="brand-mark"><${Logo} size=${30} /></span><span class="small">${text}</span></div></div>`;
}

export function App() {
  const s = useStore();
  if (s.phase === 'boot' || s.phase === 'loading') return html`<${Boot} />`;
  if (s.phase === 'auth') return html`<${AuthPage} /><${Toasts} />`;
  if (s.phase === 'error') {
    return html`<div class="boot"><div class="card" style="max-width:460px">
      <h2 class="card-title">Couldn't load your data</h2>
      <p class="muted small mt-8">${s.error}</p>
      <p class="muted small mt-8">If this is a fresh deployment, make sure you ran <code>supabase/schema.sql</code> in the Supabase SQL editor.</p>
      <div class="row gap-8 mt-16"><${Button} onClick=${() => location.reload()} icon="refresh">Retry<//><${Button} variant="secondary" onClick=${signOut}>Sign out<//></div>
    </div></div>`;
  }
  return html`<${Shell} />`;
}
