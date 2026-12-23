// Shared app shell for Artha's 6 Life Suite sub-apps (Split, Tax, Vault, Focus, Travel, Home).
// Mirrors Artha Health & Artha Trade: same ivory/emerald theme, "← Back to Artha" pill, sidebar,
// mobile bottom nav, sign-in with red inline errors, modals, toasts and the AI assistant drawer.
import { html, render, useState, useEffect, cx, useKey } from '../js/lib/ui.js';
import { useRoute, navigate } from '../js/lib/router.js';
import { Brand, Icon, Button, Field, Modal, Logo, Avatar } from '../js/components/common.js';
import { Assistant, askAssistant } from '../js/components/assistant.js';
import { useL, getL, bootLife, openModal, closeModal, dismissToast, signIn, signOut, accessToken, resetDemo } from './store.js';

export function Kpi({ label, value, sub, icon, tone = '' }) {
  return html`<div class=${cx('l-kpi', tone)}>
    <div class="label"><span>${label}</span>${icon && html`<span class="l-ic"><${Icon} name=${icon} /></span>`}</div>
    <div class="v num">${value}</div>
    ${sub && html`<div class="sub">${sub}</div>`}
  </div>`;
}

function LifeToasts() {
  const s = useL();
  return html`<div class="toasts" aria-live="polite">
    ${s.toasts.map((t) => html`<div class=${cx('toast', t.tone)} key=${t.id}>
      <${Icon} name=${t.icon || ({ success: 'check_circle', error: 'error', warn: 'warning' }[t.tone] || 'info')} fill />
      <span class="grow">${t.message}</span>
      ${t.action && html`<button onClick=${() => { t.action.onClick(); dismissToast(t.id); }}>${t.action.label}</button>`}
    </div>`)}
  </div>`;
}

function LifeDialogHost() {
  const s = useL();
  const d = s.dialog;
  if (!d) return null;
  return html`<${Modal} title=${d.title} size="narrow" onClose=${() => d.resolve(false)}
    footer=${html`<${Button} variant="ghost" onClick=${() => d.resolve(false)}>${d.cancelLabel || 'Cancel'}<//>
      <${Button} variant=${d.tone === 'danger' ? 'danger-solid' : 'primary'} onClick=${() => d.resolve(true)}>${d.confirmLabel || 'Confirm'}<//>`}>
    <p class="muted" style="font-size:14px">${d.body}</p>
  <//>`;
}

export const SUITE_APPS = [
  { id: 'health', label: 'Health', icon: 'favorite', href: '../health/' },
  { id: 'trade', label: 'Trading', icon: 'candlestick_chart', href: '../trade/' },
  { id: 'split', label: 'Split', icon: 'call_split', href: '../split/' },
  { id: 'tax', label: 'Tax', icon: 'request_quote', href: '../tax/' },
  { id: 'vault', label: 'Vault', icon: 'verified_user', href: '../vault/' },
  { id: 'focus', label: 'Focus', icon: 'task_alt', href: '../focus/' },
  { id: 'travel', label: 'Travel', icon: 'flight', href: '../travel/' },
  { id: 'home', label: 'Home', icon: 'home', href: '../home/' },
  { id: 'jobs', label: 'Jobs', icon: 'work', href: '../jobs/' },
];

const withDemo = (href) => (getL().mode === 'demo' ? `${href}?demo` : href);

function BackToArtha({ compact = false }) {
  return html`<a class=${cx('app-back', compact && 'compact')} href=${withDemo('../')} title="Back to Artha — your money" aria-label="Back to Artha">
    <${Icon} name="arrow_back" /><span class="t">Back to Artha</span>
  </a>`;
}

function SignIn({ cfg }) {
  const s = useL();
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
  return html`<div class="auth l-auth"><form class="card l-auth-card" noValidate onSubmit=${submit}>
    <${Brand} href="#/" sub=${cfg.name} />
    <div><h1 class="page-title">Sign in to Artha ${cfg.name}</h1><p class="page-sub">Use your Artha account — your data stays private in your own Artha.</p></div>
    <${Field} label="Email" htmlFor="l-email" error=${errors.email}><input id="l-email" class="input" type="email" autocomplete="email" aria-invalid=${!!errors.email} placeholder="you@example.com" value=${email} onInput=${(e) => { setEmail(e.currentTarget.value); clear('email'); }} /><//>
    <${Field} label="Password" htmlFor="l-pw" error=${errors.pw}><input id="l-pw" class="input" type="password" autocomplete="current-password" aria-invalid=${!!errors.pw} placeholder="Enter your password" value=${pw} onInput=${(e) => { setPw(e.currentTarget.value); clear('pw'); }} /><//>
    <${Button} type="submit" block loading=${busy}>Sign in<//>
    <div class="row between small"><a href="../">← Back to Artha</a>${s.cloudEnabled && html`<a href="?demo">Explore the demo →</a>`}</div>
  </form></div>`;
}

function MoreSheet({ cfg }) {
  const s = useL();
  return html`<${Modal} title="More" onClose=${closeModal}>
    <div class="list">
      <a class="list-row clickable" href=${withDemo('../')} style="color:var(--ink)"><${Icon} name="arrow_back" /><b class="grow">Back to Artha</b><span class="xs muted">your money</span></a>
      ${cfg.routes.map((r) => html`<a class="list-row clickable" href=${'#' + r.path} onClick=${closeModal} style="color:var(--ink)"><${Icon} name=${r.icon} /><b class="grow">${r.label}</b><${Icon} name="chevron_right" class="faint" /></a>`)}
      <div class="divider"></div>
      <div class="xs muted" style="padding:2px 8px">Other Artha apps</div>
      ${SUITE_APPS.filter((a) => a.id !== cfg.id).map((a) => html`<a class="list-row clickable" href=${withDemo(a.href)} style="color:var(--ink)"><${Icon} name=${a.icon} /><b class="grow">${a.label}</b><${Icon} name="north_east" class="faint" /></a>`)}
      ${s.mode === 'demo' && html`<button class="list-row clickable l-sheet-row" onClick=${resetDemo}><${Icon} name="refresh" /><b class="grow">Restart the demo</b></button>`}
      <button class="list-row clickable l-sheet-row" onClick=${() => { closeModal(); signOut(); }}><${Icon} name="logout" /><b class="grow">${s.mode === 'demo' ? 'Leave the demo' : 'Sign out'}</b></button>
    </div>
  <//>`;
}

function Sidebar({ cfg, path }) {
  const s = useL();
  const name = ((s.bridge.money.profile || {}).name) || ((s.bridge.health.profile || {}).name) || 'Aarav';
  return html`<aside class="sidebar">
    <${Brand} href="#/" sub=${cfg.name} />
    <${BackToArtha} />
    <nav class="nav" aria-label="Main">
      <div class="nav-section label">${cfg.name}</div>
      ${cfg.routes.map((r) => html`<a href=${'#' + r.path} class=${path === r.path ? 'active' : ''} title=${r.label}>
        <${Icon} name=${r.icon} /><span class="t">${r.label}</span>
      </a>`)}
      <div class="l-apps-wrap">
        <div class="nav-section label">More apps</div>
        <div class="l-apps-grid">
          ${SUITE_APPS.map((a) => html`<a href=${a.id === cfg.id ? '#/' : withDemo(a.href)} class=${a.id === cfg.id ? 'active' : ''} title=${`Artha ${a.label}`}><${Icon} name=${a.icon} /><span>${a.label}</span></a>`)}
        </div>
      </div>
    </nav>
    <div class="sidebar-foot">
      ${s.mode === 'demo' && html`<nav class="nav"><a href="#reset" onClick=${(e) => { e.preventDefault(); resetDemo(); }} title="Reset sample data"><${Icon} name="refresh" /><span class="t">Reset demo</span></a></nav>`}
      <div class="user-card">
        <${Avatar} name=${name} />
        <div class="grow"><div class="name truncate">${name}</div><div class="email truncate">${s.mode === 'demo' ? 'Demo mode' : (s.user && s.user.email) || ''}</div></div>
        <button class="icon-btn sm" aria-label="Sign out" title="Sign out" onClick=${signOut}><${Icon} name="logout" /></button>
      </div>
    </div>
  </aside>`;
}

function BottomNav({ cfg, path }) {
  const picks = cfg.routes.slice(0, 3);
  const item = (r) => html`<a href=${'#' + r.path} class=${path === r.path ? 'active' : ''}><${Icon} name=${r.icon} /><span>${r.short || r.label}</span></a>`;
  return html`<nav class="bottom-nav" aria-label="Main">
    ${picks[0] && item(picks[0])}
    ${picks[1] && item(picks[1])}
    ${cfg.primaryAction
      ? html`<button class="bn bn-add" aria-label=${cfg.primaryAction.label} onClick=${() => cfg.primaryAction.run()}><span><${Icon} name=${cfg.primaryAction.icon || 'add'} /></span></button>`
      : picks[2] && item(picks[2])}
    ${cfg.primaryAction && picks[2] ? item(picks[2]) : cfg.routes[3] ? item(cfg.routes[3]) : html`<span></span>`}
    <button class="bn" onClick=${() => openModal('more')}><${Icon} name="menu" /><span>More</span></button>
  </nav>`;
}

function Shell({ cfg }) {
  const s = useL();
  const { path } = useRoute();
  const route = cfg.routes.find((r) => r.path === path) || cfg.routes[0];
  const Page = route.page;
  useEffect(() => { window.scrollTo(0, 0); }, [path]);
  useEffect(() => { document.title = `${route.label} · Artha ${cfg.name}`; }, [path]);
  useKey('n', (e) => {
    if (!s.modal && cfg.primaryAction) { e.preventDefault(); cfg.primaryAction.run(); }
  }, [s.modal]);

  const ModalComp = s.modal ? (s.modal.type === 'more' ? MoreSheet : (cfg.modals || {})[s.modal.type]) : null;
  const actions = route.actions ? route.actions(s) : null;

  return html`
    ${s.mode === 'demo' && html`<div class="demo-banner"><${Icon} name="science" size=${16} /><span><b>Demo mode</b> — sample ${cfg.name.toLowerCase()} data stored only in this browser, linked to your demo Money, Trade & Health data.</span>${s.cloudEnabled ? html`<button onClick=${signOut}>Sign in to use your own data</button>` : html`<span>Sign-in isn't available on this preview.</span>`}</div>`}
    <div class="app l-app">
      <${Sidebar} cfg=${cfg} path=${route.path} />
      <main class="main" id="main">
        <header class="topbar">
          <${BackToArtha} compact />
          <div class="titles"><h1 class="page-title">${route.title || route.label}</h1><p class="page-sub">${route.sub || ''}</p></div>
          <div class="topbar-actions">
            ${actions}
            ${cfg.primaryAction && html`<${Button} icon=${cfg.primaryAction.icon || 'add'} class="hide-sm" onClick=${() => cfg.primaryAction.run()} title=${`${cfg.primaryAction.label} (N)`}>${cfg.primaryAction.label}<span class="kbd">N</span><//>`}
            <button type="button" class="ai-top" aria-label=${`Ask Artha ${cfg.name} AI`} title=${`Ask Artha ${cfg.name} AI`} onClick=${() => askAssistant()}><${Icon} name="auto_awesome" /></button>
          </div>
        </header>
        <div class="page">
          <${Page} />
          ${cfg.disclaimer && html`<p class="l-disclaimer"><${Icon} name="info" size=${16} /><span>${cfg.disclaimer}</span></p>`}
        </div>
      </main>
    </div>
    <${BottomNav} cfg=${cfg} path=${route.path} />
    ${ModalComp && html`<${ModalComp} cfg=${cfg} ...${s.modal.props || {}} />`}
    <${LifeDialogHost} />
    <${LifeToasts} />
    <${Assistant}
      app=${cfg.id}
      title=${`Artha ${cfg.name} AI`}
      subtitle=${`Your ${cfg.name.toLowerCase()} assistant`}
      endpoint="../api/chat"
      getContext=${() => cfg.ai.context(getL())}
      getSuggestions=${() => cfg.ai.suggestions(getL())}
      getToken=${accessToken}
      localAnswerFn=${(q, ctx) => cfg.ai.answer(q, ctx)}
      prompts=${cfg.ai.prompts || []}
      placeholder=${cfg.ai.placeholder || `Ask about your ${cfg.name.toLowerCase()}…`}
      intro=${cfg.ai.intro || `Ask anything about your ${cfg.name.toLowerCase()} data.`}
      fine=${cfg.ai.footnote || ''}
      dockOnMobile
    />`;
}

function Boot({ name }) {
  return html`<div class="boot"><div class="boot-inner"><span class="brand-mark"><${Logo} size=${30} /></span><span class="small">Loading Artha ${name}…</span></div></div>`;
}

function Problem({ cfg }) {
  const s = useL();
  return html`<div class="boot"><div class="card" style="max-width:480px">
    <h2 class="card-title">${s.setupNeeded ? `Artha ${cfg.name} isn’t set up on this site yet` : `Couldn’t load Artha ${cfg.name}`}</h2>
    <p class="muted small mt-8">${s.setupNeeded ? 'Run supabase/life-schema.sql once in Supabase → SQL Editor, then reload. Your money data isn’t affected.' : s.error || 'Please check your connection and try again.'}</p>
    <div class="row gap-8 mt-16"><${Button} icon="refresh" onClick=${() => location.reload()}>Retry<//><a class="btn btn-secondary" href="?demo">Open demo</a><a class="btn btn-ghost" href="../">Back to Artha</a></div>
  </div></div>`;
}

function Root({ cfg }) {
  const s = useL();
  if (s.phase === 'boot') return html`<${Boot} name=${cfg.name} />`;
  if (s.phase === 'auth') return html`<${SignIn} cfg=${cfg} /><${LifeToasts} />`;
  if (s.phase === 'error') return html`<${Problem} cfg=${cfg} />`;
  return html`<${Shell} cfg=${cfg} />`;
}

export function mountLifeApp(cfg) {
  bootLife(cfg.id, cfg.seed);
  render(html`<${Root} cfg=${cfg} />`, document.getElementById('app'));
}
