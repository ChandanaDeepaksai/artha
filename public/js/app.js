// App shell: navigation, top bar, routing, global modals and shortcuts.
import { html, useEffect, useState, useRef, cx, useKey } from './lib/ui.js';
import { useRoute, navigate, setQuery } from './lib/router.js';
import { Brand, Icon, Button, Field, Toasts, DialogHost, PeriodSwitch, Modal, Spinner, Logo, Avatar } from './components/common.js';
import { TransactionModal } from './components/tx-modal.js';
import { ReviewQueueModal } from './components/review-modal.js';
import { ImportModal } from './components/import-modal.js';
import {
  CategoryEditor, RuleEditor, CategoryPickModal, AccountEditor, BalanceEditor, GoalEditor, ContributeModal, BillEditor,
} from './components/editors.js';
import { Dashboard, dashboardMeta } from './pages/dashboard.js';
import { Transactions } from './pages/transactions.js';
import { Budgets } from './pages/budgets.js';
import { Portfolio } from './pages/portfolio.js';
import { Stocks, BrokerModal, refreshHoldingsInBackground } from './pages/stocks.js';
import { Deals, DealCardModal, DealOfferModal, DealPriceModal, DealShareModal } from './pages/deals.js';
import { DealWatchModal, DealCouponModal } from './pages/deal-panels.js';
import { Goals } from './pages/goals.js';
import { Insights } from './pages/insights.js';
import { Recurring } from './pages/recurring.js';
import { Reports } from './pages/reports.js';
import { Planner } from './pages/planner.js';
import { Settings } from './pages/settings.js';
import { AuthPage } from './pages/auth.js';
import { useStore, useDerived, openModal, closeModal, signOut, setState, auth, confirmDialog, toast, importFromPhone } from './data/store.js';
import { isAndroidApp, androidInfo, onAndroid, connectAndroid, isConnectedTo } from './lib/android.js';
import { Assistant } from './components/assistant.js';
import { arthaContext, arthaSuggestions, arthaToken, refreshTradingForAssistant } from './data/assistant-context.js';

const ROUTES = {
  '/': { page: Dashboard, icon: 'space_dashboard', label: 'Overview', period: true },
  '/transactions': { page: Transactions, icon: 'receipt_long', label: 'Transactions', title: 'Transactions', sub: 'Every rupee in and out, from every app and card' },
  '/budgets': { page: Budgets, icon: 'donut_large', label: 'Budgets', title: 'Budgets', sub: 'Limits that keep you on track — plus optional cut-back watchlists you choose', period: true },
  '/portfolio': { page: Portfolio, icon: 'account_balance', label: 'Accounts', title: 'Accounts & portfolio', sub: 'Bank accounts, cards, investments and loans — everything you own and owe' },
  '/stocks': { page: Stocks, icon: 'monitoring', label: 'Stocks', title: 'Stocks', sub: 'Your holdings from every broker, valued live' },
  '/deals': { page: Deals, icon: 'sell', label: 'Deals', title: 'Deals', sub: 'The lowest final price across apps — with every coupon and card offer applied' },
  '/goals': { page: Goals, icon: 'flag', label: 'Goals', title: 'Savings goals', sub: 'Turn plans into progress' },
  '/insights': { page: Insights, icon: 'insights', label: 'Insights', title: 'Insights', sub: 'Patterns, health score and what to do next', period: true },
  '/recurring': { page: Recurring, icon: 'event_repeat', label: 'Recurring', title: 'Recurring payments', sub: 'Bills, subscriptions, SIPs and EMIs' },
  '/planner': { page: Planner, icon: 'calculate', label: 'Planner', title: 'Planner', sub: 'Cash-flow forecast, debt payoff and financial freedom — from your real numbers' },
  '/reports': { page: Reports, icon: 'summarize', label: 'Reports', title: 'Reports', sub: 'Month in review, the year at a glance and anything unusual' },
  '/settings': { page: Settings, icon: 'settings', label: 'Settings', title: 'Settings', sub: 'Preferences, auto-capture, categories and data' },
};
const MAIN_NAV = ['/', '/transactions', '/budgets', '/portfolio', '/deals', '/goals', '/planner', '/insights', '/reports', '/recurring'];
const MONEY_NAV = 5; // first entries of MAIN_NAV shown under "Money"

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
    case 'review': return html`<${ReviewQueueModal} ...${p} />`;
    case 'account': return html`<${AccountEditor} ...${p} />`;
    case 'balance': return html`<${BalanceEditor} ...${p} />`;
    case 'goal': return html`<${GoalEditor} ...${p} />`;
    case 'contribute': return html`<${ContributeModal} ...${p} />`;
    case 'bill': return html`<${BillEditor} ...${p} />`;
    case 'broker': return html`<${BrokerModal} key=${p.brokerId || 'pick'} ...${p} />`;
    case 'deal-card': return html`<${DealCardModal} ...${p} />`;
    case 'deal-offer': return html`<${DealOfferModal} ...${p} />`;
    case 'deal-price': return html`<${DealPriceModal} ...${p} />`;
    case 'deal-share': return html`<${DealShareModal} ...${p} />`;
    case 'deal-watch': return html`<${DealWatchModal} ...${p} />`;
    case 'deal-coupon': return html`<${DealCouponModal} ...${p} />`;
    case 'more': return html`<${MoreSheet} />`;
    case 'add': return html`<${AddSheet} />`;
    default: return null;
  }
}

const LIFE_APPS = [
  { id: 'jobs', label: 'LinkedIn jobs', detail: 'résumés, matches, auto-apply', icon: 'work', title: 'Artha Jobs — your LinkedIn notifications, the right résumé for each job, auto-apply and follow-ups', group: 'life', cls: 'nav-trade' },
  { id: 'health', label: 'Health', detail: 'diet, workouts, medicines', icon: 'favorite', title: 'Artha Health — diet, workouts, weight and medicines', group: 'life', cls: 'nav-trade nav-health' },
  { id: 'focus', label: 'Focus', detail: 'habits, Pomodoro, journal', icon: 'timer', title: 'Artha Focus — habits, Pomodoro timer and daily journal', group: 'life', cls: 'nav-trade' },
  { id: 'split', label: 'Split', detail: 'shared bills & UPI settle-up', icon: 'group', title: 'Artha Split — split bills, simplify debts and UPI QR settle-up', group: 'life', cls: 'nav-trade' },
  { id: 'travel', label: 'Travel', detail: 'trips, lounges & forex', icon: 'flight_takeoff', title: 'Artha Travel — trips, card lounges, forex and packing', group: 'life', cls: 'nav-trade' },
  { id: 'home', label: 'Home', detail: 'fuel, bills & appliance care', icon: 'home_work', title: 'Artha Home — vehicle mileage, fuel log, utilities and appliance service', group: 'life', cls: 'nav-trade' },
  { id: 'tax', label: 'Tax', detail: 'regimes, STCG/LTCG & VDA', icon: 'receipt', title: 'Artha Tax — Old vs New regime, capital gains and crypto VDA', group: 'wealth', cls: 'nav-trade' },
  { id: 'vault', label: 'Vault', detail: 'policies, warranties & ICE binder', icon: 'shield', title: 'Artha Vault — policies, warranties, renewals and ICE binder', group: 'wealth', cls: 'nav-trade' },
];

function MoreSheet() {
  const s = useStore();
  const q = s.mode === 'demo' ? '?demo' : '';
  const items = [['/portfolio', 'account_balance', 'Accounts & portfolio'], ['/stocks', 'monitoring', 'Stocks'], ['/deals', 'sell', 'Deals'], ['/goals', 'flag', 'Goals'], ['/planner', 'calculate', 'Planner'], ['/insights', 'insights', 'Insights'], ['/reports', 'summarize', 'Reports'], ['/recurring', 'event_repeat', 'Recurring'], ['/settings', 'settings', 'Settings']];
  return html`<${Modal} title="More" onClose=${closeModal}>
    <div class="list">
      ${items.map(([href, icon, label]) => html`<a class="list-row clickable" href=${'#' + href} onClick=${closeModal} style="color:var(--ink)"><${Icon} name=${icon} /><b class="grow">${label}</b><${Icon} name="chevron_right" class="faint" /></a>`)}
      <a class="list-row clickable" href=${`trade/${q}`} style="color:var(--ink)"><${Icon} name="candlestick_chart" /><b class="grow">Trading terminal</b><${Icon} name="north_east" class="faint" /></a>
      ${LIFE_APPS.map((a) => html`<a class="list-row clickable" key=${a.id} href=${`${a.id}/${q}`} style="color:var(--ink)"><${Icon} name=${a.icon} /><b class="grow">${a.label}<span class="more-app-detail"> — ${a.detail}</span></b><${Icon} name="north_east" class="faint" /></a>`)}
      <button class="list-row clickable" style="border:0;background:none;width:100%;text-align:left" onClick=${() => { closeModal(); openModal('account'); }}><${Icon} name="add_card" /><b class="grow">Add bank account or card</b></button>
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
  const q = s.mode === 'demo' ? '?demo' : '';
  return html`<aside class="sidebar">
    <${Brand} />
    <nav class="nav" aria-label="Main">
      <div class="nav-section label">Money</div>
      ${MAIN_NAV.slice(0, MONEY_NAV).map((r) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}>
        <${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span>
        ${r === '/budgets' && over > 0 && html`<span class="count" title="Budgets over limit">${over}</span>`}
        ${r === '/transactions' && D.uncategorized > 0 && html`<span class="count" style="background:var(--bg-2);color:var(--muted)" title="Uncategorised">${D.uncategorized}</span>`}
      </a>`)}
      <div class="nav-section label">Plan</div>
      ${MAIN_NAV.slice(MONEY_NAV).map((r) => html`<a href=${'#' + r} class=${path === r ? 'active' : ''} title=${ROUTES[r].label}><${Icon} name=${ROUTES[r].icon} /><span class="t">${ROUTES[r].label}</span></a>`)}
      <div class="nav-section label">Markets</div>
      <a href=${`trade/${q}`} class="nav-trade" title="Trading terminal (Delta Exchange)"><${Icon} name="candlestick_chart" /><span class="t">Trading</span><${Icon} name="north_east" class="nav-ext" /></a>
      <a href="#/stocks" class=${path === '/stocks' ? 'active' : ''} title="Stocks — your broker holdings"><${Icon} name="monitoring" /><span class="t">Stocks</span></a>
      <div class="nav-section label">Life</div>
      ${LIFE_APPS.filter((a) => a.group === 'life').map((a) => html`<a key=${a.id} href=${`${a.id}/${q}`} class=${a.cls} title=${a.title}><${Icon} name=${a.icon} /><span class="t">${a.label}</span><${Icon} name="north_east" class="nav-ext" /></a>`)}
      <div class="nav-section label">Wealth & Tools</div>
      ${LIFE_APPS.filter((a) => a.group === 'wealth').map((a) => html`<a key=${a.id} href=${`${a.id}/${q}`} class=${a.cls} title=${a.title}><${Icon} name=${a.icon} /><span class="t">${a.label}</span><${Icon} name="north_east" class="nav-ext" /></a>`)}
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
    <button class="bn bn-add" aria-label="Add a transaction, bank account, goal…" onClick=${() => openModal('add')}><span><${Icon} name="add" /></span></button>
    ${item('/budgets', 'Budgets')}
    <button class="bn" onClick=${() => openModal('more')}><${Icon} name="menu" /><span>More</span></button>
  </nav>`;
}

/** Everything you can add, in one place: the top bar's "Add" menu and the phone's + button. */
const ADD_ITEMS = [
  { icon: 'receipt_long', label: 'Transaction', sub: 'An expense, income or transfer', kbd: 'N', go: () => openModal('tx') },
  { icon: 'add_card', label: 'Bank account or card', sub: 'Savings, credit card, wallet, loan or investment', go: () => openModal('account') },
  { icon: 'upload_file', label: 'Import transactions', sub: 'Bank statement, CSV or SMS backup', go: () => openModal('import') },
  { icon: 'flag', label: 'Savings goal', sub: 'Emergency fund, trip, home…', go: () => openModal('goal') },
  { icon: 'event_repeat', label: 'Recurring payment', sub: 'Rent, SIP, subscription or EMI', go: () => openModal('bill') },
];

function AddSheet() {
  return html`<${Modal} title="Add" onClose=${closeModal}>
    <div class="list">${ADD_ITEMS.map((it) => html`<button class="list-row clickable plain-row" key=${it.label} onClick=${() => { closeModal(); setTimeout(it.go, 30); }}>
      <${Icon} name=${it.icon} /><span class="grow"><b>${it.label}</b><span class="xs muted" style="display:block">${it.sub}</span></span><${Icon} name="chevron_right" class="faint" />
    </button>`)}</div>
  <//>`;
}

function AddMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return html`<div class="add-menu hide-sm" ref=${ref}>
    <${Button} icon="add" iconRight="expand_more" class="am-btn" onClick=${() => setOpen(!open)} aria-haspopup="menu" aria-expanded=${open} title="Add a transaction (N), bank account, goal…">Add<//>
    ${open && html`<div class="am-pop" role="menu" aria-label="Add">
      ${ADD_ITEMS.map((it) => html`<button type="button" role="menuitem" class="am-item" key=${it.label} onClick=${() => { setOpen(false); it.go(); }}>
        <span class="am-ic"><${Icon} name=${it.icon} /></span>
        <span class="grow"><b>${it.label}</b><small>${it.sub}</small></span>
        ${it.kbd && html`<span class="kbd">${it.kbd}</span>`}
      </button>`)}
    </div>`}
  </div>`;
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
      ${path === '/portfolio' && html`<${Button} variant="secondary" icon="add_card" class="hide-sm" onClick=${() => openModal('account')}>Add account<//>`}
      <${AddMenu} />
      <button type="button" class="ai-top" aria-label="Ask Artha AI" title="Ask Artha AI" onClick=${() => window.dispatchEvent(new CustomEvent('artha:ask'))}><${Icon} name="auto_awesome" /></button>
    </div>
  </header>`;
}

function RecoveryModal() {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  async function save(e) {
    if (e) e.preventDefault();
    if (!pw) { setErr('Type a new password'); return; }
    if (pw.length < 8) { setErr('Use at least 8 characters'); return; }
    setBusy(true);
    setErr('');
    try { await auth.updatePassword(pw); } catch (x) { setErr((x && x.message) || 'Could not update the password'); } finally { setBusy(false); }
  }
  return html`<${Modal} title="Set a new password" size="narrow" onClose=${() => setState({ recovery: false })}
    footer=${html`<${Button} variant="ghost" onClick=${() => setState({ recovery: false })}>Later<//><${Button} icon="lock" loading=${busy} onClick=${save}>Update password<//>`}>
    <form class="col gap-12" noValidate onSubmit=${save}>
      <p class="muted small">You opened a password-reset link. Choose a new password (at least 8 characters).</p>
      <${Field} label="New password" htmlFor="rec-pw" error=${err}>
        <input class="input" id="rec-pw" type="password" autocomplete="new-password" aria-invalid=${!!err} value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); setErr(''); }} placeholder="At least 8 characters" />
      <//>
    </form>
  <//>`;
}

/** Inside the Android app: connect SMS capture to this account automatically and offer a one-tap history import. */
function useAndroidCapture(s) {
  const token = s.profile && s.profile.ingest_token;
  const prevReceive = useRef(null);
  useEffect(() => {
    if (!isAndroidApp() || s.mode !== 'cloud' || !token) return undefined;
    const info = androidInfo() || {};
    prevReceive.current = !!(info.sms && info.sms.receive);
    if (!isConnectedTo(info, token)) connectAndroid(token);
    const offerHistory = () => {
      const now = androidInfo() || {};
      if (!(now.sms && now.sms.receive && now.sms.read) || localStorage.getItem('artha.android.historyOffered')) return false;
      localStorage.setItem('artha.android.historyOffered', '1');
      confirmDialog({
        title: 'Auto-capture is on',
        body: 'Every bank or card SMS on this phone will now be recorded automatically. Bring in your bank SMS from the last 90 days too? You review them before anything is saved.',
        confirmLabel: 'Import last 90 days', cancelLabel: 'Not now',
      }).then((ok) => { if (ok) importFromPhone(90); });
      return true;
    };
    return onAndroid((d) => {
      if (d.type === 'connected') { offerHistory(); return; }
      if (d.type !== 'permission' || !d.sms) return;
      const on = !!d.sms.receive;
      if (on && !prevReceive.current && !offerHistory()) toast('Auto-capture is on for this phone', { tone: 'success', icon: 'bolt' });
      if (!on && prevReceive.current !== false) toast('SMS access is off, so capture is paused. Turn it on in Settings → Auto-capture (SMS & email).', { tone: 'warn', icon: 'sms', duration: 7000 });
      prevReceive.current = on;
    });
  }, [s.mode, token]);
}

function Shell() {
  const s = useStore();
  const { path } = useRoute();
  useAndroidCapture(s);
  useEffect(() => { refreshHoldingsInBackground(); }, [s.mode]);
  // A screenshot shared to the Android app from another app opens Deals, which reads it.
  useEffect(() => (isAndroidApp() ? onAndroid((d) => {
    if (!d || d.type !== 'shared') return;
    if (/^#\/deals/.test(location.hash)) setQuery({ shared: 'android' }); // keep the search you're on
    else navigate('/deals?shared=android');
  }) : undefined), []);
  const route = ROUTES[path] || ROUTES['/'];
  const Page = route.page;

  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { refreshTradingForAssistant(); }, []);
  useEffect(() => { document.title = `${path === '/' ? 'Overview' : route.label} · Artha`; }, [path]);
  useKey('n', (e) => { if (!s.modal) { e.preventDefault(); openModal('tx'); } }, [s.modal]);
  useKey('/', (e) => { e.preventDefault(); if (path !== '/transactions') navigate('/transactions'); setTimeout(() => window.dispatchEvent(new Event('artha:search')), 50); }, [path]);

  return html`
    ${s.mode === 'demo' && html`<div class="demo-banner"><${Icon} name="science" size=${16} /><span><b>Demo mode</b> — sample data stored only in this browser.</span>${s.cloudEnabled ? html`<button onClick=${signOut}>Sign in to use your own data</button>` : html`<span>Sign-in isn't available on this preview.</span>`}</div>`}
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
    <${Assistant} app="artha" title="Artha AI" endpoint="api/chat" getContext=${arthaContext} getSuggestions=${arthaSuggestions} getToken=${arthaToken} dockOnMobile />`;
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
      <p class="muted small mt-8">Please check your internet connection and try again. If it keeps happening, sign out and back in.</p>
      <details class="mt-12 small muted"><summary>Details for the site owner</summary><p class="mt-8">${s.error}</p><p class="mt-8">On a new deployment, run <code>supabase/schema.sql</code> in the Supabase SQL editor.</p></details>
      <div class="row gap-8 mt-16"><${Button} onClick=${() => location.reload()} icon="refresh">Retry<//><${Button} variant="secondary" onClick=${signOut}>Sign out<//></div>
    </div></div>`;
  }
  return html`<${Shell} />`;
}
